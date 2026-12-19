/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/router.ts
 *	@Date: 2026-07-07T00:24:51-07:00 (1783409091)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-18T17:07:45-08:00 (1797642465)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { OtpRefusal } from "./types.ts";
import type { Caller, Config, OtpAudit, OtpGate, SecretStore, TokenResolver, ToolRule } from "./types.ts";
import type { AppAuth } from "./appauth.ts";
import { indexTools } from "./config.ts";
import { audit } from "./audit.ts";
import { unavailableReason, type Capability } from "./availability.ts";
import { otpSetupProblem } from "./otp/policy.ts";
import { permissivePolicy } from "./manifest.ts";
import { OTP_ARG, OTP_STATUS, SCRUB_LOCK_EXEMPT, SCRUB_TOOL, isGated } from "./otp/policy.ts";
// The dispatch layer (custom verbs, augmented forwards) is the library-facing router
// core (src/router-core.ts, design #175 §1's split row); this wrapper owns the
// allowlist, the gate, owner resolution and every audit row, and calls the core.
import { type GhcrVerbs, type MergeDispatchNotes, type RouteDeps, type ScrubVerbs, type Upstream } from "./router-core.ts";
import { ScrubRefusal } from "./scrub/service.ts";
// The daemon's per-owner merge pacer (issue #322): the daemon builds one per process and
// hands it to this Router, which injects it into the dispatch layer's RouteDeps. src/core
// holds no state and reads no clock of its own.
import { MergePacer } from "./merge-pacer.ts";
// The owner-extraction + input-validation helpers are library surface (invoke shares them,
// and router.ts must not be on the library's import path) — they live in the router core
// (src/router-core.ts) and are re-exported here so the old import path keeps working.
import { creationOwner, dispatchCall, extractOwner, refuseLogDeletion, REPO_CREATING } from "./router-core.ts";

// The interface moved to the library-facing seams module (src/router-core.ts); re-exported
// so the old import path keeps working.
export type { Upstream } from "./router-core.ts";
// The owner-extraction + input-validation helpers moved with it; re-exported so the old
// import path keeps working.
export { creationOwner, extractOwner, refuseLogDeletion, REPO_CREATING } from "./router-core.ts";

const GHCR_TOOLS = new Set(["ghcr_push", "ghcr_push_status", "ghcr_tags"]);

/**
 * The daemon host's {@link TokenResolver} (design #175 §2a) — the owner+mode→PAT lookup
 * over `config.owners` + the {@link SecretStore}. This is the only credential path the
 * routing logic sees: the routing code never reads the store or `config.owners` for a
 * token, it asks here, honoring the owner and the EFFECTIVE mode it was handed (a
 * host-narrowed mode is what gets requested). Per call, never cached; `null` means no
 * access and the caller turns it into the typed no-access error (fail closed).
 *
 * The `person` is irrelevant to owner resolution (the catalog's schema fetch passes
 * NO_PERSON for it) and is ignored here. `kind: "npm"` is not per-owner and not
 * mode-scoped — one granular token. `kind: "ghcr"` has no router path yet (the ghcr
 * verbs run on GhcrService's own store, host-side) and fails closed.
 */
export function hostTokenResolver(config: Config, secrets: SecretStore): TokenResolver {
	return async ({ owner, mode, kind }) => {
		if (kind === "npm") return config.npm ? secrets.resolve(config.npm.token) : null;
		// The scrub credential (design #291 §7): the scrub-only PAT, not per-owner and not
		// mode-scoped, like the npm token.
		if (kind === "scrub") return config.scrub ? secrets.resolve(config.scrub.credential) : null;
		if (kind === "ghcr") return null;
		// Object.hasOwn: "constructor"/"toString" must hit the prototype, not resolve a token.
		const creds = owner && Object.hasOwn(config.owners, owner) ? config.owners[owner] : undefined;
		if (!creds) return null;
		return secrets.resolve(mode === "write" ? creds.write : creds.read);
	};
}

/**
 * Enforces the default-deny allowlist, resolves the (owner, mode) → PAT, and either
 * forwards to the hosted MCP or dispatches a custom verb. The token never leaves here.
 */
export class Router {
	private readonly config: Config;
	private readonly secrets: SecretStore;
	private readonly upstream: Upstream;
	private readonly appAuth?: AppAuth;
	private readonly rules: Map<string, ToolRule>;
	/** The daemon host's resolver (design §2a): the only credential path the routing asks. */
	private readonly resolveToken: TokenResolver;
	/** What the dispatch layer (src/router-core.ts) runs with — fixed for the Router's lifetime. */
	private readonly routeDeps: RouteDeps;
	/** GHCR verbs run on config.ghcr's own credential, not the owner's GitHub PAT — the injected GhcrVerbs seam. */
	private ghcr?: GhcrVerbs;
	/** The OTP gate (#143), the injected OtpGate seam. Inert without config.otp. */
	private readonly otp: OtpGate;
	/** The scrub tool's dispatcher (design #291 §1), the injected ScrubVerbs seam. Absent on a Router built without the scrub service. */
	private readonly scrub?: ScrubVerbs;
	/**
	 * Why the scrub tool can't run (design #291 §7) — the host's id-resolution facts,
	 * injected: the Router checks the config and credential presence itself, but resolving
	 * the protected/holding repos to ids is a GitHub read the daemon does once at startup.
	 */
	private readonly scrubProblem?: () => string | undefined;
	/** The host's availability facts (design §2a), fixed for the Router's lifetime. */
	private readonly capability: Capability;

	/**
	 * `gate` is the OtpGate SEAM (src/types.ts, design #175 §2e), `ghcr` the GhcrVerbs
	 * SEAM (src/router-core.ts, §2f) and `scrub` the ScrubVerbs SEAM (design #291 §1) —
	 * all INJECTED, never default-constructed (the parent's slice-5 directive): the daemon
	 * composition (src/index.ts) constructs the daemon's own implementations and passes
	 * them, so this class imports no daemon host module. Any implementation of a seam is
	 * accepted — the seam, not the class, is the contract. A Router without a gate cannot
	 * route (the gate is consulted on every call); one without ghcr verbs fails closed on
	 * the ghcr tools, and one without a scrub dispatcher fails closed on scrub calls.
	 */
	constructor(
		config: Config,
		secrets: SecretStore,
		upstream: Upstream,
		appAuth: AppAuth | undefined,
		otp: OtpGate,
		ghcr?: GhcrVerbs,
		resolveToken?: TokenResolver,
		scrub?: ScrubVerbs,
		scrubProblem?: () => string | undefined,
		mergePacer?: MergePacer
	) {
		this.config = config;
		this.secrets = secrets;
		this.upstream = upstream;
		this.appAuth = appAuth;
		// The effective rules (design #175 §2h): the daemon serves the permissive policy
		// explicitly — config.json keeps today's authority, so the effective mode equals
		// the config's mode today. Routing asks the resolver for the rule's EFFECTIVE
		// mode, so a host-narrowed mode is what the credential lookup honors.
		this.rules = indexTools(permissivePolicy(config.tools).tools);
		// The 7th parameter lets a host (or a test spy) supply the resolver — the daemon
		// omits it and gets hostTokenResolver. Additive; no existing call site changes.
		this.resolveToken = resolveToken ?? hostTokenResolver(config, secrets);
		// The merge pacer (issue #322) is the 10th parameter: the daemon creates one per
		// process (src/index.ts, from config.merge.pacing) and passes it here; a Router
		// without one paces nothing.
		this.routeDeps = {
			resolveToken: this.resolveToken,
			upstream,
			...(config.npm ? { npm: config.npm } : {}),
			...(mergePacer ? { merge: { pacing: mergePacer } } : {})
		};
		this.otp = otp;
		this.ghcr = ghcr;
		this.scrub = scrub;
		this.scrubProblem = scrubProblem;
		// The daemon's availability facts (design §2a's capability object): ref presence
		// over the store, plus the OTP setup check (which decodes the stored seed, so it
		// stays a host-side function over the store) — and, for scrub, the injected
		// id-resolution facts.
		this.capability = {
			has: (ref) => this.secrets.has(ref),
			otpProblem: () => otpSetupProblem(config, this.secrets),
			...(scrubProblem ? { scrubProblem } : {})
		};
	}

	private readonly unavailable = (rule: ToolRule): string | undefined => unavailableReason(rule, this.config, this.capability);

	/** Tools advertised to the agent (used to build tools/list). */
	advertisedTools(): ToolRule[] {
		return this.config.tools.filter((rule) => !this.unavailable(rule));
	}

	/** Run `tool` for `caller`, the agent user whose socket the call came in on. */
	async call(tool: string, rawArgs: Record<string, unknown>, caller: Caller): Promise<CallToolResult> {
		const user = caller.user;
		const rule = this.rules.get(tool);
		if (!rule) {
			audit({ tool, user, decision: "deny", detail: "not in allowlist" });
			throw new Error(`tool "${tool}" is not allowed`);
		}
		// The caller's OTP hard lock blocks every tool except otp_status — and, on scrub, the
		// two state-reporting actions (design #291 §1), which run under a lock like otp_status
		// so a locked agent can still see what is pending. The action comes off the raw args
		// before anything below strips them.
		const scrubAction = tool === SCRUB_TOOL && typeof rawArgs.action === "string" ? rawArgs.action : undefined;
		const lockExempt = tool === OTP_STATUS || (tool === SCRUB_TOOL && scrubAction !== undefined && SCRUB_LOCK_EXEMPT.has(scrubAction));
		if (!lockExempt) {
			const locked = this.otp.hardLockRefusal(user);
			if (locked) {
				audit({ tool, user, decision: "deny", detail: "otp hard lock", ...locked.audit });
				throw locked;
			}
		}
		// The scrub tool never goes through the generic gate (design #291 §1): a code there
		// would open a general 5-minute window. It is handed, with `otp` intact, to the
		// injected scrub service, which runs its own single-use gate. This sits before the
		// `otp` strip below and before owner resolution — scrub's actions name their own repos.
		if (tool === SCRUB_TOOL) return this.callScrub(rawArgs, rule, user, caller);
		// `otp` is the broker's own gate argument: it never reaches the upstream or a verb.
		let args = rawArgs;
		let code: unknown;
		if (Object.hasOwn(rawArgs, OTP_ARG)) {
			const { [OTP_ARG]: given, ...rest } = rawArgs;
			code = given;
			args = rest;
		}
		// An optional integration that isn't set up hides its tools: refuse them the same way.
		const unavailable = this.unavailable(rule);
		if (unavailable) {
			audit({ tool, user, decision: "deny", detail: `unavailable: ${unavailable}` });
			throw new Error(`tool "${tool}" is not available on this broker: ${unavailable}`);
		}
		// The scrub's guard against other tools (design #291 §4c, N2/M4): while a chain is
		// unfinished, non-scrub writes touching a chain's name or holding are refused. It sits
		// BEFORE the gate, so a refused write never asks for a code, and reads pass through.
		if (this.scrub && rule.mode === "write") {
			const refusal = await this.scrub.guardWrite(tool, args);
			if (refusal) {
				audit({ tool, user, decision: "deny", detail: "scrub guard" });
				throw new Error(refusal);
			}
		}
		// otp_status needs no owner and no PAT.
		if (tool === OTP_STATUS) {
			audit({ tool, user, mode: rule.mode, decision: "custom", ok: true });
			return {
				content: [
					{
						type: "text",
						text: JSON.stringify({
							...(this.otp.status(user) as Record<string, unknown>),
							// The caller's scrub sessions (design #291 §8): the same per-chain view
							// session_status gives, so a locked-out agent can still see where a scrub stands.
							// Absent on a broker without a scrub (or whose store is unreadable), so the gate's
							// report is unchanged there.
							...(this.scrub ? { scrubSessions: this.scrub.scrubSessionCounts(user) } : {})
						})
					}
				]
			};
		}
		// The GHCR verbs authenticate with config.ghcr's own credential, never an owner's
		// GitHub PAT, so they don't need (or touch) a config.owners entry. Only the
		// MISSING-SERVICE refusal moves ahead of the gate: a Router built without
		// GhcrVerbs refuses here, with an audit row, and no code is spent on a call that
		// can't run. The dispatch itself stays AFTER the gate — config.json can gate a ghcr
		// tool ("otp": true; validation only rejects that on otp_status), and a gated ghcr
		// call must still be asked for a code.
		if (GHCR_TOOLS.has(tool) && !this.ghcr) {
			audit({ tool, user, decision: "error", detail: "no ghcr service" });
			throw new Error(`tool "${tool}" runs on the daemon's GHCR service, but no GhcrVerbs implementation was injected into this Router`);
		}
		// Checked before the gate, so a call that can't run never asks for a code.
		let createdIn: string | undefined;
		if (REPO_CREATING.has(tool) || tool === "actions_run_trigger") {
			try {
				if (tool === "actions_run_trigger") refuseLogDeletion(args);
				else createdIn = creationOwner(tool, args, this.config.owners);
			} catch (err) {
				const requested = typeof args.organization === "string" ? args.organization : extractOwner(args);
				audit({
					tool,
					user,
					mode: rule.mode,
					...(requested ? { owner: requested.toLowerCase() } : {}),
					decision: "error",
					detail: (err as Error).message
				});
				throw err;
			}
		}
		let otp: OtpAudit | undefined;
		if (isGated(rule)) {
			try {
				otp = this.otp.authorize(tool, code, user);
			} catch (err) {
				audit({ tool, user, decision: "deny", detail: "otp", ...(err as OtpRefusal).audit });
				throw err;
			}
		}
		// The GHCR dispatch stays after the gate (a gated ghcr tool must be asked for a
		// code) but BEFORE owner resolution — ghcr calls authenticate with config.ghcr's
		// own credential and never touch an owner's GitHub PAT, exactly as on next.
		if (GHCR_TOOLS.has(tool)) return this.callGhcr(tool, args, rule, user, otp);

		// Owner-less reads (global advisory DB, get_me, notifications) fall back to
		// the configured defaultOwner's READ PAT. Writes never fall back — a write
		// must always name the owner it targets. The config.owners read here is the
		// ROUTING presence check (is defaultOwner configured at all), not a credential
		// read: an unconfigured defaultOwner must fall through to "no owner in args",
		// exactly as before — the token itself still comes only from the resolver.
		let owner = createdIn ?? extractOwner(args);
		if (!owner && rule.mode === "read" && this.config.defaultOwner && Object.hasOwn(this.config.owners, this.config.defaultOwner)) {
			owner = this.config.defaultOwner.toLowerCase();
		}
		if (!owner) {
			audit({ tool, user, decision: "error", detail: "no owner in args" });
			throw new Error(`tool "${tool}": could not determine repo owner from arguments`);
		}
		// The token comes from the resolver (design §2a) — the owner+mode→PAT lookup lives
		// there, not here. null (unconfigured owner) is the typed no-access refusal below.
		const signal = caller.signal;
		const token = await this.resolveToken({ person: user, owner, mode: rule.mode, kind: "github", ...(signal ? { signal } : {}) });
		if (token === null) {
			audit({ tool, user, owner, decision: "error", detail: "no creds for owner" });
			throw new Error(`no credentials configured for owner "${owner}" — add it to config.owners + creds`);
		}
		const repoName = tool === "create_repository" ? args.name : args.repo;
		const repo = typeof repoName === "string" ? `${owner}/${repoName}` : owner;
		// A fork's audit line also names what was forked; owner/repo above are the new copy.
		const forked = tool === "fork_repository" ? { source: `${String(args.owner)}/${String(args.repo)}` } : {};

		const decision = rule.custom ? "custom" : rule.augment ? "augment" : "forward";
		// The merge dispatch reports a pacing wait here (issue #322), so a slow batch is
		// explainable afterwards. Per call, never shared state. The wait is the whole time
		// from the call's arrival to its forward, queueing behind an earlier same-owner
		// merge included; a wait under 50 ms is noise and records nothing.
		const notes: MergeDispatchNotes = {};
		const pacedDetail = (): string | undefined => {
			const ms = notes.paced;
			return ms !== undefined && ms >= 50 ? `paced ${(ms / 1000).toFixed(1)} s` : undefined;
		};
		try {
			// The call's own deps: a per-call copy carrying the caller's signal (issue #329), so the
			// shared routeDeps is never mutated. Without a signal it is the shared object itself.
			const deps = signal ? { ...this.routeDeps, signal } : this.routeDeps;
			const out = await dispatchCall(deps, rule, tool, args, owner, token, user, notes);
			const paced = pacedDetail();
			audit({ tool, user, owner, mode: rule.mode, repo, ...forked, decision, ok: true, ...(paced ? { detail: paced } : {}), ...otp });
			return out;
		} catch (thrown) {
			// Anything thrown becomes an Error with a message, so the audit detail is never undefined.
			const err = thrown instanceof Error ? thrown : new Error(String(thrown));
			const paced = pacedDetail();
			audit({
				tool,
				user,
				owner,
				mode: rule.mode,
				repo,
				...forked,
				decision,
				ok: false,
				detail: paced ? `${paced}; ${err.message}` : err.message,
				...otp
			});
			throw err;
		}
	}

	/**
	 * The scrub tool's path (design #291 §1). The checks run in this order, all before any
	 * OTP handling: the agent user must be in config.scrub.agents — first, so the
	 * availability detail (which can name config facts) never reaches the users the
	 * per-agent catalog hides the tool from — then the availability check (config.scrub
	 * present, its credential and scrub seed stored and decodable, the protected/holding
	 * repos resolvable), then the injected service must exist. The dispatch carries the raw
	 * args — the `otp` argument stays put, since the service's consuming actions authorize
	 * with it via authorizeOnce.
	 */
	private async callScrub(rawArgs: Record<string, unknown>, rule: ToolRule, user: string, caller: Caller): Promise<CallToolResult> {
		const action = typeof rawArgs.action === "string" ? rawArgs.action : undefined;
		// Membership first, before any availability detail: the availability reason can name
		// config facts (which protected/holding repos exist), and it must not reach the users
		// the per-agent catalog hides the tool from. A listed user gets the real reason.
		if (!this.config.scrub?.agents.includes(user)) {
			audit({ tool: SCRUB_TOOL, user, decision: "deny", detail: "user not in scrub.agents" });
			throw new Error(`scrub is not enabled for user "${user}" on this broker`);
		}
		const unavailable = this.unavailable(rule);
		if (unavailable) {
			audit({ tool: SCRUB_TOOL, user, decision: "deny", detail: `unavailable: ${unavailable}` });
			throw new Error(`tool "${SCRUB_TOOL}" is not available on this broker: ${unavailable}`);
		}
		if (!this.scrub) {
			audit({ tool: SCRUB_TOOL, user, decision: "error", detail: "no scrub service" });
			throw new Error(
				`tool "${SCRUB_TOOL}" runs on the daemon's scrub service, but no ScrubVerbs implementation was injected into this Router`
			);
		}
		try {
			// The outcome carries the result and the call's own audit context (design #291 §8):
			// per call, never shared state, so the row always names the call that produced it.
			const { result, audit: scrub, otp: otpAudit } = await this.scrub.handle(rawArgs, caller);
			// The row keeps the gate's own outcome on a consuming call: otp: "single-use".
			audit({
				tool: SCRUB_TOOL,
				user,
				decision: "custom",
				ok: true,
				...(action ? { detail: action } : {}),
				...(scrub ? { scrub } : {}),
				...(otpAudit ?? {})
			});
			return { content: [{ type: "text", text: JSON.stringify(result) }] };
		} catch (err) {
			// A scrub refusal the single-use gate produced carries its own audit fields
			// (otp: "single-use", design #291 §2); a dispatcher refusal carries its scrub
			// context. A repeat refusal (the same connection, within a minute) is COALESCED:
			// one row per minute, so a retry loop cannot flood the log (design #291 §3b).
			if (err instanceof ScrubRefusal && err.coalesced) throw err;
			const otp = err instanceof OtpRefusal ? err.audit : err instanceof ScrubRefusal ? err.otp : undefined;
			const scrub = err instanceof ScrubRefusal ? err.scrub : undefined;
			audit({
				tool: SCRUB_TOOL,
				user,
				decision: otp || scrub ? "deny" : "error",
				ok: false,
				detail: (err as Error).message,
				...otp,
				...(scrub ? { scrub } : {})
			});
			throw err;
		}
	}

	/** GHCR verbs: config.ghcr checks the owner and image itself; no GitHub PAT is resolved. */
	private async callGhcr(
		tool: string,
		args: Record<string, unknown>,
		rule: ToolRule,
		user: string,
		otp: OtpAudit | undefined
	): Promise<CallToolResult> {
		const owner = extractOwner(args) ?? "";
		const repo = typeof args.image === "string" ? `${owner}/${args.image}` : owner;
		try {
			// The wrapper's pre-gate check already refused a Router without GhcrVerbs, so the
			// service is present here; the assertion keeps that single source of truth.
			const ghcr = this.ghcr!;
			const out = tool === "ghcr_push" ? await ghcr.push(args) : tool === "ghcr_tags" ? await ghcr.tags(args) : ghcr.status(args);
			audit({ tool, user, owner, mode: rule.mode, repo, decision: "custom", ok: true, ...otp });
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		} catch (err) {
			audit({ tool, user, owner, mode: rule.mode, repo, decision: "custom", ok: false, detail: (err as Error).message, ...otp });
			throw err;
		}
	}
}
