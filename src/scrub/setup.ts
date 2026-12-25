/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/setup.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796198400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub composition (design #291 §1/§3/§7): the daemon wires it once at startup —
 * the service over its store, and the availability closure the router and catalog read.
 *
 * The cheap facts (config.otp present — the hard lock is shared with the OTP gate — the
 * credential and scrub seed stored and decodable, and the two seeds being different keys)
 * are checked synchronously; a failure leaves scrub unavailable from the first call. The
 * id resolution is a set of GitHub reads, so it runs in the BACKGROUND once the sockets
 * are up (repos in parallel, each bounded by the daemon's signal): until it lands, scrub
 * is unavailable with "resolving repo ids", and afterwards the resolved ids
 * ({@link ScrubRepoIds}) are what the service works by (design #291 §3 — repos are
 * identified by id, never by name). Fails closed throughout: an unresolved name, an
 * unstored credential, an undecodable seed or an unusable state folder leaves scrub
 * unavailable with the reason instead of taking the daemon down.
 */

import type { Config, SecretStore } from "../types.ts";
import { base32Decode } from "../otp/totp.ts";
import { SCRUB_DEFAULTS } from "../core/config.ts";
import { ScrubService, type ScrubServiceOptions } from "./service.ts";
import { ScrubStore, busyReading } from "./store.ts";
import { scrubStatePath } from "./paths.ts";
import type { ScrubGithub } from "./github.ts";
import { grantLive, scrubLimits } from "./reservations.ts";
import { effectiveNow } from "./types.ts";
import { errMessage } from "./narrow.ts";

/**
 * The id seam (design #291 §7): a full name ("owner/repo") to its numeric repo id, or
 * undefined when no such repo exists. Tests mock it; the daemon backs it with
 * repoIdentity (src/core/verbs/scrub/repo-id.ts) over the scrub credential.
 */
export type RepoIdResolver = (fullName: string) => Promise<number | undefined>;

/**
 * The login seam (design #291 §4c, B3): the scrub credential's own GitHub login, or
 * undefined when the read fails. The daemon backs it with authenticatedLogin over the
 * scrub credential; the adoption of a rebuild/placeholder marker requires the issue's
 * author to be this login.
 */
export type RepoLoginResolver = () => Promise<string | undefined>;

/** The resolved identities (design #291 §3): the holding repo's id, the protected repos' by id, and the scrub credential's own login. */
export interface ScrubRepoIds {
	holdingId: number;
	protectedIds: ReadonlySet<number>;
	/** The scrub PAT's login: the author the marker adoption requires (§4c, B3). */
	scrubLogin: string;
}

/**
 * What the daemon wires: the service, the two availability closures, and the background
 * settle. The LISTING decision (the catalog's availability) uses the static facts only —
 * the config, OTP, the credential and seed — never the id state: the catalog is built
 * once at startup, before the background check lands, and no tools/list_changed follows
 * it. The id state instead gates the CALLS: the service refuses every action but help
 * while the ids are resolving or after the check failed, with the reason.
 */
export interface ScrubWiring {
	service: ScrubService | undefined;
	/** Why scrub can't run right now, or undefined — "resolving repo ids" until the id check lands, then the failure if it did. */
	problem: () => string | undefined;
	/** Why scrub can't be LISTED, or undefined: the static facts only, never the id state. */
	listingProblem: () => string | undefined;
	/**
	 * Resolve the protected/holding repos to ids (in parallel) and settle the call-time
	 * state. Never throws; the daemon fires it once the sockets are up.
	 */
	settleIds: () => Promise<void>;
}

/** The scrub credential that isn't stored, with the command that stores it. */
function missingCredential(ref: string): string {
	const name = ref.replace(/^cred:/, "");
	return `its credential "${name}" is not stored (store it with the installer's --secret flag: sudo gh-broker install --secret ${name}=<PAT>)`;
}

/** The scrub seed that isn't stored, with the command that generates it. */
function missingSeed(ref: string): string {
	return `its OTP seed credential "${ref.replace(/^cred:/, "")}" is not stored (run: sudo gh-broker otp setup --scrub)`;
}

/** The synchronously checkable facts. Undefined when scrub may run its store and wait for ids. */
export function cheapScrubProblem(config: Config, secrets: SecretStore): string | undefined {
	const scrub = config.scrub;
	if (!scrub) return undefined; // no config: availability reports "not configured" itself
	// The hard lock is shared with the OTP gate (design #291 §1): without the OTP gate
	// there is no lock state to share, so scrub is unavailable like the gated tools are.
	if (!config.otp)
		return "scrub shares the OTP gate's hard lock, but OTP is not set up on this broker (no config.otp); set OTP up first (re-run the installer)";
	if (!secrets.has(scrub.credential)) return missingCredential(scrub.credential);
	if (!secrets.has(scrub.otpSeed)) return missingSeed(scrub.otpSeed);
	let scrubKey: Buffer;
	try {
		scrubKey = base32Decode(secrets.resolve(scrub.otpSeed).trim());
		if (scrubKey.length === 0) throw new Error("empty seed");
	} catch {
		return `the stored scrub OTP seed "${scrub.otpSeed.replace(/^cred:/, "")}" is not valid base32 (run: sudo gh-broker otp setup --scrub to replace it)`;
	}
	if (config.otp && secrets.has(config.otp.seed)) {
		try {
			if (base32Decode(secrets.resolve(config.otp.seed).trim()).equals(scrubKey)) {
				return `the scrub OTP seed "${scrub.otpSeed.replace(/^cred:/, "")}" holds the same key as config.otp.seed ("${config.otp.seed.replace(/^cred:/, "")}") — the two gates must have separate seeds (run: sudo gh-broker otp setup --scrub)`;
			}
		} catch {
			// A broken main seed is the main gate's availability problem (otpSetupProblem), not scrub's.
		}
	}
	return undefined;
}

/** The names the id check resolves: every protected repo, plus the holding repo. */
export function scrubRepoNames(config: Config): string[] {
	const scrub = config.scrub;
	if (!scrub) return [];
	return [...(scrub.protectedRepos ?? []), ...(scrub.holdingRepo ? [scrub.holdingRepo] : [])];
}

/** Wire the scrub integration. A state-folder failure leaves scrub unavailable; the awaited
 * startup revocation is awaited before anything reads (should-fix 8): a store that
 * cannot record the grant revocations leaves scrub UNAVAILABLE with the reason — the
 * rest of the broker starts, and scrub fails closed for every action. */
export async function createScrub(
	config: Config,
	secrets: SecretStore,
	resolveId: RepoIdResolver,
	deps: {
		gate?: ScrubServiceOptions["gate"];
		github?: ScrubGithub;
		resolveLogin?: RepoLoginResolver;
		/** The GitHub calls' timeout (design #291 §4, PC): the create attempt's window bound. */
		timeoutMs?: number;
	} = {}
): Promise<ScrubWiring> {
	const idle = { service: undefined, problem: () => undefined, listingProblem: () => undefined, settleIds: async () => {} };
	const cheap = cheapScrubProblem(config, secrets);
	if (!config.scrub) return idle;
	if (cheap) return { service: undefined, problem: () => cheap, listingProblem: () => cheap, settleIds: async () => {} };
	let store: ScrubStore;
	try {
		store = new ScrubStore(scrubStatePath(config), Date.now, config.scrub.cooldownSeconds ?? SCRUB_DEFAULTS.cooldownSeconds);
	} catch (err) {
		const problem = `its state folder could not be created (${errMessage(err)})`;
		return { service: undefined, problem: () => problem, listingProblem: () => problem, settleIds: async () => {} };
	}
	let repoIds: ScrubRepoIds | undefined;
	let state: string | undefined = "resolving repo ids";
	const service = new ScrubService(
		store,
		() => repoIds,
		() => state,
		{
			gate: deps.gate,
			github: deps.github,
			limits: scrubLimits(config.scrub),
			holdingRepo: config.scrub.holdingRepo,
			dispatch: config.scrub.dispatch,
			createTimeoutMs: deps.timeoutMs
		}
	);
	// A restart ends every grant (design #291 §3c): the connections they were bound to
	// are gone, so the grants are revoked at startup, before anything reads them — the
	// design's value is `connection`, the same reason a socket close uses (should-fix 8).
	// The write is one section, AWAITED so the revocation really runs before anything
	// reads; a failure leaves scrub UNAVAILABLE with the reason (fail closed for scrub
	// only) — the rest of the broker starts, and the grants stay live on disk for root's
	// import to restore, but scrub refuses every action until the store is fixed.
	try {
		await store.run(() => {
			const read = store.read();
			// A file that couldn't be read now is read again later, so its grants must not be left live.
			if (!read.ok && read.busy !== undefined) throw new Error(busyReading(read.busy));
			if (!read.ok) return;
			const now = effectiveNow(read.state, Date.now());
			const grants = read.state.grants.map((g) => (grantLive(g, now) ? { ...g, revoked: "connection" as const } : g));
			if (grants.some((g, i) => g !== read.state.grants[i])) store.write({ ...read.state, grants });
		});
	} catch (err) {
		const problem = `its state store refused the startup grant revocation (${errMessage(err)}) — fix the store, then restart`;
		return { service: undefined, problem: () => problem, listingProblem: () => problem, settleIds: async () => {} };
	}
	return {
		service,
		problem: () => state,
		listingProblem: () => undefined,
		settleIds: async () => {
			// Repos in parallel (design #291 §11's background check): one slow name must not
			// stretch the whole check, and one failure must not hide the others. The scrub
			// credential's own login resolves alongside (design #291 §4c, B3: the marker
			// adoption needs it).
			const names = scrubRepoNames(config);
			const [repos, login] = await Promise.all([
				Promise.all(
					names.map(async (name): Promise<{ name: string; id: number | undefined }> => {
						try {
							return { name, id: await resolveId(name) };
						} catch {
							return { name, id: undefined };
						}
					})
				),
				(async (): Promise<string | undefined> => {
					try {
						return await deps.resolveLogin?.();
					} catch {
						return undefined;
					}
				})()
			]);
			const unresolved = repos.filter((r) => r.id === undefined).map((r) => r.name);
			if (unresolved.length > 0) {
				state = `these protected/holding repos could not be resolved to repo ids: ${unresolved.join(", ")} — check the names and the scrub credential's access, then restart the broker`;
			} else if (typeof login !== "string" || !login) {
				state =
					"the scrub credential's GitHub login could not be resolved — the marker adoption needs it; check the credential's access, then restart the broker";
			} else {
				// The protected set is the config's own list, by id — the holding repo is often in
				// it too (it is protected like any other repo), and both sets carry it. The ids
				// resolved above, so the guards here cannot trip (fail closed if they do).
				const scrub = config.scrub;
				if (!scrub) {
					state = "the scrub config vanished while the ids resolved — refusing fail closed";
				} else {
					const holding = repos.find((r) => r.name === scrub.holdingRepo);
					if (!holding || holding.id === undefined) {
						state = "the holding repo's id is missing from the settled list — refusing fail closed";
					} else {
						const protectedNames = new Set(scrub.protectedRepos ?? []);
						const ids = repos.map((r) => (protectedNames.has(r.name) ? r.id : undefined));
						if (ids.some((id) => id === undefined)) {
							state = "a protected repo's id is missing from the settled list — refusing fail closed";
						} else {
							repoIds = {
								holdingId: holding.id,
								protectedIds: new Set(ids.filter((id): id is number => id !== undefined)),
								scrubLogin: login
							};
							state = undefined;
						}
					}
				}
			}
			if (state) console.error(`gh-broker: scrub is not exposed: ${state}`);
		}
	};
}
