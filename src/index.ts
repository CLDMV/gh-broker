/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/index.ts
 *	@Date: 2026-07-07T00:24:51-07:00 (1783409091)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-18T16:08:12-08:00 (1797638892)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { loadConfig } from "./config.ts";
import { loadSecretStore } from "./secrets.ts";
import { UpstreamPool } from "./upstream.ts";
import { Router } from "./router.ts";
import { AppAuth } from "./appauth.ts";
import { OtpGate } from "./otp/gate.ts";
import { GhcrService } from "./verbs/ghcr_push.ts";
import { audit } from "./audit.ts";
import { permissivePolicy } from "./manifest.ts";
import { startServer, daemonCatalog } from "./server.ts";
import { resolveConfigPath } from "./paths.ts";
import { Octokit } from "@octokit/core";
import { authenticatedLogin, repoIdentity } from "./core/verbs/scrub/repo-id.ts";
import { createScrub } from "./scrub/setup.ts";
import { packagesCredential, packagesReader } from "./scrub/packages.ts";
import { TokenEnds, watchScrubClient } from "./scrub/token-end.ts";
import { testHooksEnabled } from "./scrub/crash.ts";
import { scrubGithub, parseTimeout } from "./scrub/github.ts";
import { DEFAULT_MERGE_PACING_MS, MergePacer } from "./merge-pacer.ts";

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
	// The scrub integration (design #291 §1): wired once here — the service over its store
	// (the config's cooldown), and the availability closure the router and catalog read.
	// The id resolution is a set of GitHub reads, so it runs in the BACKGROUND after the
	// sockets are up (repos in parallel, each bounded so a black-holed network cannot hang
	// startup): until it lands scrub is unavailable with "resolving repo ids", and
	// afterwards the service works by the resolved ids (design #291 §3). Fails closed: an
	// unresolved name, unstored credential, undecodable seed or an unusable state folder
	// leaves scrub unavailable with the reason, never a daemon that won't start.
	// The scrub seams' GitHub API base: the crash/e2e harness points it at its fake
	// GitHub (127.0.0.1 in-pod only). The override is a TEST HOOK (round-2 review item 6):
	// it applies only when the harness arms GH_BROKER_SCRUB_TEST_HOOKS, which the
	// installed service never sets; production keeps api.github.com whatever the
	// environment carries.
	const scrubApiBaseUrl = testHooksEnabled() ? process.env.GH_BROKER_SCRUB_API_BASE_URL : undefined;
	const tokenEnds = new TokenEnds();
	const scrubOctokit = (scrub: NonNullable<typeof config.scrub>): Octokit =>
		watchScrubClient(
			new Octokit({ auth: secrets.resolve(scrub.credential), ...(scrubApiBaseUrl ? { baseUrl: scrubApiBaseUrl } : {}) }),
			tokenEnds
		);
	// No scrub block (issue #421): nothing is wired, and the GitHub seams below are never built.
	const scrubBlock = config.scrub;
	const timeoutSetting = (name: string): number => parseTimeout(name, scrubBlock ? process.env[name] : undefined);
	// The bound on each of the scrub service's GitHub calls.
	const requestTimeout = timeoutSetting("GH_BROKER_SCRUB_TIMEOUT_MS");
	const idTimeoutMs = timeoutSetting("GH_BROKER_SCRUB_ID_TIMEOUT_MS");
	const scrubWiring = scrubBlock
		? await createScrub(
				config,
				secrets,
				async (fullName) => {
					// The id seam's daemon implementation: a GET through the scrub credential (every scrub
					// call uses it, except the packages reads).
					const octokit = scrubOctokit(scrubBlock);
					return (await repoIdentity(octokit, fullName, { signal: AbortSignal.timeout(idTimeoutMs) }))?.id;
				},
				{
					// The single-use gate (design #291 §2) and the GitHub reads (design #291 §3b/§4a):
					// the consuming actions spend a code through the gate, and reserve/open read the
					// destruction set, the chain identity and the holding lock through the scrub PAT.
					gate,
					// The service's GitHub reads are bounded like the id seam's: a hung request must
					// not wedge the store mutex other sessions' ops queue behind.
					github: scrubGithub(() => scrubOctokit(scrubBlock), scrubBlock.holdingRepo, {
						timeoutMs: requestTimeout,
						// Packages are read with the owner's image upload token, or with scrub's own where one is configured.
						packages: packagesReader({
							credential: (owner) => {
								const found = packagesCredential(config, owner, (ref) => secrets.has(ref));
								return "why" in found ? found : { token: secrets.resolve(found.ref) };
							},
							scrubOctokit: () => scrubOctokit(scrubBlock),
							seen: (headers, answered) => tokenEnds.note("packages", headers, answered),
							timeoutMs: requestTimeout,
							...(scrubApiBaseUrl ? { baseUrl: scrubApiBaseUrl } : {})
						})
					}),
					// The marker adoption needs the scrub credential's own login (design #291 §4c, B3):
					// a pasted marker on a squatter's issue is refused by the author, not just the HMAC.
					resolveLogin: async () => {
						const octokit = scrubOctokit(scrubBlock);
						return await authenticatedLogin(octokit, { signal: AbortSignal.timeout(idTimeoutMs) });
					},
					// The create attempt's window (design #291 §4, PC) runs to the attempt's time
					// plus THIS timeout — the same value the GitHub seam calls with.
					timeoutMs: requestTimeout,
					tokenEnds
				}
			)
		: await createScrub(config, secrets, async () => undefined);
	// The merge pacer (issue #322): one per process, from config.merge.pacing — the
	// minimum gap in milliseconds between one merge_pull_request finishing and the next
	// starting for the same owner (default 8000; 0 turns pacing off). The daemon passes
	// it to the Router, which injects it into the dispatch layer's RouteDeps.
	const mergePacingMs = config.merge?.pacing ?? DEFAULT_MERGE_PACING_MS;
	const router = new Router(
		config,
		secrets,
		upstream,
		appAuth,
		gate,
		ghcr,
		undefined,
		scrubWiring.service,
		config.scrub ? scrubWiring.listingProblem : undefined,
		mergePacingMs > 0 ? new MergePacer(mergePacingMs) : undefined
	);
	// The daemon picks the permissive policy explicitly (design #175 §2h): config.json keeps
	// today's authority, so a config that widens a manifest tool's mode or turns off its OTP
	// gate is served as configured — never refused — but each such fact warns here at startup.
	const { warnings } = permissivePolicy(config.tools);
	for (const warning of warnings) console.error(`gh-broker: ${warning}`);

	// The catalog wiring (capability facts + catalog + per-agent split, extracted from this
	// path into daemonCatalog so it is testable on its own): scrub is listed on the STATIC
	// facts only (design #291 §3) — the closure passed here is wiring.listingProblem, never
	// wiring.problem, because the catalog is built once, before the background id check
	// lands, and no tools/list_changed follows it. The id state gates the calls instead.
	const {
		catalog,
		shared: sharedCatalog,
		extraToolsFor
	} = await daemonCatalog(config, secrets, upstream, config.scrub ? scrubWiring.listingProblem : undefined);
	const agents = await startServer(config, router, sharedCatalog, {
		extraToolsFor,
		// The agent groups come from /etc/group; the harness's override is a TEST HOOK
		// (round-2 review item 6), armed only under GH_BROKER_SCRUB_TEST_HOOKS.
		groupFile: testHooksEnabled() ? process.env.GH_BROKER_GROUP_FILE : undefined,
		// A closing socket ends the scrub grants bound to it (design #291 §3c).
		onConnectionClose: (connectionId) => void scrubWiring.service?.revokeGrantsForConnection(connectionId)
	});
	// The sockets are up: the id check settles in the background, so it can never block
	// another tool's first call. It never throws.
	scrubWiring.start();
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
