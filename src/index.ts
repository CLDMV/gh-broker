/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/index.ts
 *	@Date: 2026-07-07T00:24:51-07:00 (1783409091)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:00:00-08:00 (1796191200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { loadConfig } from "./config.ts";
import { loadSecretStore } from "./secrets.ts";
import { UpstreamPool } from "./upstream.ts";
import { Router, hostTokenResolver } from "./router.ts";
import { AppAuth } from "./appauth.ts";
import { OtpGate } from "./otp/gate.ts";
import { GhcrService } from "./verbs/ghcr_push.ts";
import { audit } from "./audit.ts";
import { unavailableReason } from "./availability.ts";
import { otpSetupProblem, SCRUB_TOOL } from "./otp/policy.ts";
import { buildCatalog } from "./catalog.ts";
import { permissivePolicy } from "./manifest.ts";
import { startServer } from "./server.ts";
import { resolveConfigPath } from "./paths.ts";
import { Octokit } from "@octokit/core";
import { repoIdentity } from "./core/verbs/scrub/repo-id.ts";
import { scrubStatePath } from "./scrub/paths.ts";
import { ScrubStore } from "./scrub/store.ts";
import { ScrubService } from "./scrub/service.ts";
import { scrubSetupProblem } from "./scrub/setup.ts";

function argConfig(): string {
	const i = process.argv.indexOf("--config");
	if (i >= 0) {
		// Fail fast on `--config` with no value (or a flag as the "value") rather than
		// silently falling back to env/default and hiding the operator's mistake.
		const explicit = process.argv[i + 1];
		if (!explicit || explicit.startsWith("-")) throw new Error("--config requires a path argument");
		return resolveConfigPath(explicit);
	}
	return resolveConfigPath(undefined);
}

async function main(): Promise<void> {
	const configPath = argConfig();

	// --print-paths: emit the resolved config + secrets paths and exit. The
	// installer uses this so there is one path resolver (src/paths.ts), no drift.
	// Honor a deployed config's secrets.path override when the config already exists
	// (upgrades); fall back to the default when it doesn't (first install) or is
	// unparseable — this must not require a valid config to run.
	if (process.argv.includes("--print-paths")) {
		const { resolveSecretsPath } = await import("./paths.ts");
		let secretsOverride: string | undefined;
		try {
			secretsOverride = loadConfig(configPath).secrets?.path;
		} catch {
			secretsOverride = undefined;
		}
		console.log(JSON.stringify({ config: configPath, secrets: resolveSecretsPath(secretsOverride) }));
		return;
	}

	const config = loadConfig(configPath);

	// --check: validate the config parses (and, where possible, that credentials
	// resolve), then exit WITHOUT starting the server. The installer runs this to
	// fail an install/upgrade early. The file provider validates here; the
	// systemd-creds provider can only resolve under systemd (needs
	// $CREDENTIALS_DIRECTORY), so it's checked at service start / by the smoke test.
	if (process.argv.includes("--check")) {
		const provider = config.secrets?.provider ?? "systemd-creds";
		// Truthy, not just "defined": the systemd-creds store treats an empty
		// $CREDENTIALS_DIRECTORY as unset (if (!dir)), so --check must too — otherwise
		// it would attempt secret resolution and fail where it should report unchecked.
		const secretsChecked = provider === "file" || Boolean(process.env.CREDENTIALS_DIRECTORY);
		if (secretsChecked) loadSecretStore(config);
		console.log(
			JSON.stringify({
				event: "config-ok",
				config: configPath,
				provider,
				secretsChecked,
				owners: Object.keys(config.owners),
				tools: config.tools.length
			})
		);
		return;
	}

	const secrets = loadSecretStore(config); // eagerly validates every referenced credential
	const upstream = new UpstreamPool(config);

	// Optional GitHub App (for link_issue). Non-fatal: a misconfigured App disables
	// link_issue but never takes down the read/write path.
	let appAuth: AppAuth | undefined;
	if (config.app) {
		try {
			appAuth = new AppAuth(config, secrets);
		} catch (err) {
			console.error(`gh-broker: app-auth disabled (link_issue unavailable): ${(err as Error).message}`);
		}
	}

	// The OTP gate and the ghcr verbs are composed host-side and injected (design #175
	// §2e/§2f): the Router consumes the OtpGate and GhcrVerbs seams, so the daemon
	// constructs both here and passes them in. (The Router still defaults to the daemon
	// implementations when omitted — the suite's Router call sites rely on that — but the
	// composition is explicit.) onJobDone receives the async ghcr completion row and
	// writes today's exact audit fields; the enqueue row stays inside the service.
	const gate = new OtpGate(config, secrets);
	const ghcr = new GhcrService(config.ghcr, secrets, { onJobDone: (entry) => audit(entry) });
	// The scrub integration (design #291 §1): its store beside the OTP state file, its
	// service as the Router's ScrubVerbs, and its availability facts — which resolve the
	// protected/holding repos to ids through the scrub credential, once at startup (the
	// config reload re-runs this; the daemon has no reload today). Fails closed: an
	// unresolved name, unstored credential, undecodable seed or an unusable state folder
	// leaves scrub unavailable — the store is only constructed once scrub is otherwise
	// ready, so a folder problem can never take the whole daemon down with it.
	let scrub: ScrubService | undefined;
	let scrubProblem: string | undefined;
	if (config.scrub) {
		const idTimeoutMs = Number(process.env.GH_BROKER_SCRUB_ID_TIMEOUT_MS ?? 10_000);
		scrubProblem = await scrubSetupProblem(config, secrets, async (fullName) => {
			// The id seam's daemon implementation: a GET through the scrub credential (the
			// only credential kind the scrub calls use), bounded so a black-holed network
			// cannot hang startup.
			const octokit = new Octokit({ auth: secrets.resolve(config.scrub!.credential) });
			return (await repoIdentity(octokit, fullName, { signal: AbortSignal.timeout(idTimeoutMs) }))?.id;
		});
		if (!scrubProblem) {
			try {
				scrub = new ScrubService(new ScrubStore(scrubStatePath(config)));
			} catch (err) {
				scrubProblem = `its state folder could not be created (${(err as Error).message})`;
			}
		}
		if (scrubProblem) console.error(`gh-broker: scrub is not exposed: ${scrubProblem}`);
	}
	const router = new Router(
		config,
		secrets,
		upstream,
		appAuth,
		gate,
		ghcr,
		undefined,
		scrub,
		config.scrub ? () => scrubProblem : undefined
	);
	// The availability facts over the store (design §2a's capability object): ref presence
	// plus the OTP setup check, which decodes the stored seed and so stays host-side — and,
	// for scrub, the id-resolution check above.
	const capability = {
		has: (ref: string) => secrets.has(ref),
		otpProblem: () => otpSetupProblem(config, secrets),
		...(config.scrub ? { scrubProblem: () => scrubProblem } : {})
	};
	// The daemon picks the permissive policy explicitly (design #175 §2h): config.json keeps
	// today's authority, so a config that widens a manifest tool's mode or turns off its OTP
	// gate is served as configured — never refused — but each such fact warns here at startup.
	const { warnings } = permissivePolicy(config.tools);
	for (const warning of warnings) console.error(`gh-broker: ${warning}`);

	// The catalog's credentials come through the real per-call resolver (design #175
	// §2a/§2g, src/router.ts's hostTokenResolver): the schema fetch requests the first
	// configured owner's read PAT with the NO_PERSON marker, and the resolver honors the
	// owner it is asked for — no person-ignoring wrapper needed, the resolver ignores
	// person by design. The other catalog opts are today's exact daemon behavior spelled
	// out: the env-derived timeout (NaN included, pinned as-is), stderr (journald) for
	// catalog messages, and the availability predicate over the store.
	const catalog = await buildCatalog(config, hostTokenResolver(config, secrets), upstream, {
		upstreamTimeoutMs: Number(process.env.GH_BROKER_CATALOG_TIMEOUT_MS ?? 10000),
		log: (message) => console.error(message),
		unavailable: (rule) => unavailableReason(rule, config, capability)
	});
	// The scrub tool is served per agent (design #291 §1): split out of the shared catalog
	// and appended only on the sockets of the users config.scrub.agents lists. When scrub is
	// unavailable the catalog already omits it, so the extras list is empty.
	const scrubTool = catalog.filter((t) => t.name === SCRUB_TOOL);
	const sharedCatalog = catalog.filter((t) => t.name !== SCRUB_TOOL);
	const agents = await startServer(config, router, sharedCatalog, {
		extraToolsFor: (user) => (config.scrub?.agents.includes(user) ? scrubTool : [])
	});
	console.log(
		JSON.stringify({
			ts: new Date().toISOString(),
			event: "listening",
			listen: config.listen,
			agents,
			owners: Object.keys(config.owners),
			app: appAuth ? "enabled" : "none",
			tools: catalog.map((t) => t.name)
		})
	);
}

main().catch((err: unknown) => {
	console.error(`gh-broker: fatal: ${(err as Error).message}`);
	process.exit(1);
});
