/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/types.ts
 *	@Date: 2026-07-07T00:24:51-07:00 (1783409091)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-18T16:08:10-08:00 (1797638890)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Config + internal types for gh-broker.
 *
 * The on-disk config holds no secrets — only the tool allowlist and, per owner,
 * the *names* of the credentials to use. Actual PAT values are resolved at
 * runtime from a separate, agent-unreadable secrets store (see secrets.ts and
 * docs/deploy-architecture.md). Keeping the config token-free is what makes it
 * safe to copy between machines.
 */

import type { GhcrConfig } from "./verbs/ghcr/config.ts";

export type Mode = "read" | "write";

/**
 * One entry in the default-deny allowlist. `custom` verbs are handled locally, not
 * proxied. `augment` tools ARE proxied (forwarded to the hosted MCP) but the router
 * post-processes the response afterward — gh-broker's own MCP contract for a proxied
 * tool is not required to match the hosted MCP's exact schema/response verbatim (see
 * router.ts's dispatchAugmented). `custom` and `augment` are mutually exclusive.
 */
export interface ToolRule {
	name: string;
	mode: Mode;
	custom?: boolean;
	augment?: boolean;
	/**
	 * Whether the tool needs a broker OTP (#143). Overrides the built-in default in either
	 * direction; omitted means the default (src/otp/policy.ts). Never allowed on otp_status.
	 */
	otp?: boolean;
	/**
	 * Whether the tool is served. Overrides the built-in default (src/availability.ts, where a few
	 * shipped tools start disabled) in either direction; omitted means the default. A disabled tool
	 * is hidden and refused like an unlisted one. Never false on otp_status.
	 */
	enabled?: boolean;
}

/** Credential *references* (e.g. "cred:cldmv-read"), resolved via the SecretStore. */
export interface OwnerCreds {
	read: string;
	write: string;
	/**
	 * GitHub App installation id for this owner. Required only for verbs that need
	 * an App token (currently `link_issue` → addClosingIssueReference, which is not
	 * available to fine-grained PATs). Omit if the owner has no App installed.
	 */
	installationId?: number;
}

/** GitHub App config — for App-token-only operations (`link_issue`). Optional. */
export interface AppConfig {
	appId: number;
	/** Credential reference (e.g. "cred:gh-app-key") for the App's PEM private key. */
	privateKey: string;
}

/**
 * Where the actual token values live — chosen at install time. A provider seam:
 *   - "systemd-creds" (default): encrypted, host-bound `.cred` files via
 *     LoadCredentialEncrypted → $CREDENTIALS_DIRECTORY (encrypted at rest, not portable).
 *   - "file": a JSON `{ "<name>": "<token>" }` map at an agent-unreadable path
 *     (plaintext at rest, portable, platform-neutral).
 * Further providers (OS keychain, DPAPI, encrypted vault) can be added here
 * without touching call sites. Omit to use the systemd-creds provider.
 */
export interface SecretsConfig {
	provider?: "systemd-creds" | "file";
	/** For provider "file": path to the JSON secrets file. Defaults to <configDir>/secrets.json. */
	path?: string;
}

/**
 * npm integration for `npm_scaffold`. Optional: without it the verb refuses. The token is a
 * granular access token created by the installer without 2FA bypass, so every write it makes
 * still needs a user-supplied one-time password.
 */
export interface NpmConfig {
	/** Credential reference (e.g. "cred:npm-token") for the granular access token. */
	token: string;
	/** Scopes the verb may create packages in, e.g. ["@cldmv"]. Empty when only unscoped names are approved. */
	scopes: string[];
	/** Approved unscoped package names the verb may create, e.g. ["polyfillme"]. Optional. */
	packages?: string[];
	/** Registry base URL. Defaults to https://registry.npmjs.org. */
	registry?: string;
	/** Installer only: npm orgs the token is also granted org read-write on when it is created. */
	tokenOrgs?: string[];
	/** Installer only: a rotation requests read-write on all of the account's packages, not a selected grant. */
	tokenPackagesAll?: boolean;
}

/**
 * The OTP gate (#143). Optional: without it, or while its seed isn't stored, every gated
 * tool is unavailable and everything else runs as before. Defaults in src/otp/policy.ts.
 */
export interface OtpConfig {
	/** Credential reference (e.g. "cred:otp-seed") for the base32 TOTP seed. */
	seed: string;
	/** How long a window stays open after its code first passes. Default 300. */
	windowSeconds?: number;
	/** Bad codes before a short lockout. Default 5. */
	maxFailures?: number;
	/** Length of a short lockout. Default 600. */
	lockoutSeconds?: number;
	/** Short lockouts in a rolling 24 h before the hard lock. Default 3. */
	maxLockouts?: number;
	/** The persistent state file. Default /var/lib/gh-broker/otp-state.json. */
	statePath?: string;
}

/**
 * One configured workflow a scrub session may dispatch (design #291 §7): the repo,
 * workflow, phase and input allowlist are the config's — a call can never name a workflow
 * or an input the config doesn't list.
 */
export interface ScrubDispatchEntry {
	/** The repo to dispatch in; the placeholder "<session>" means the session repo. */
	repo: string;
	/** The workflow file name. */
	workflow: string;
	/** The chain phase the entry runs in. */
	phase: "walked" | "actions-on";
	/** The dispatch input that names the session repo, or null when there is none. */
	repoInput: string | null;
	/** The allowlisted values per input name; an input outside its allowlist refuses the dispatch. */
	inputs: Record<string, string[]>;
}

/**
 * The repo-scrub integration (design #291 §7). Optional: without it the scrub tool is
 * unavailable and nothing else changes. Credential and seed are required refs; the id
 * fields resolve at startup (unresolvable ones make scrub unavailable — see
 * availability.ts). Every numeric field is a positive integer.
 */
export interface ScrubConfig {
	/** The agent users the scrub tool is served to (per-agent catalog). */
	agents: string[];
	/** Credential reference (e.g. "cred:scrub-pat") for the scrub-only PAT. */
	credential: string;
	/** Credential reference (e.g. "cred:scrub-otp-seed") for the separate scrub TOTP seed. */
	otpSeed: string;
	/** A token of its own for reading packages (#390). Without it scrub uses the owner's config.ghcr credential. */
	packages?: { credential: string };
	/** The holding repo (owner/name) the issues move through. Required. */
	holdingRepo: string;
	/** Repos the scrub may never touch (owner/name), resolved to ids at startup. Required. */
	protectedRepos: string[];
	pacingSeconds?: number;
	hourlyWriteCap?: number;
	marginPercent?: number;
	minSeconds?: number;
	onboardingAllowanceSeconds?: number;
	maxSeconds?: number;
	maxOps?: number;
	/** How long a reservation is held pending. Default 900 (15 minutes). */
	reservationSeconds?: number;
	/** How long the slot stays claimed after a lapse, void, consume or cancel. Default 120. */
	cooldownSeconds?: number;
	dispatch?: ScrubDispatchEntry[];
}

/**
 * Merge pacing (issue #322's production data): a merge that starts within a few seconds
 * of the previous merge_pull_request on the same account finishing hangs ~11 s and comes
 * back 502/504. `pacing` is the minimum gap, in milliseconds, between one merge finishing
 * and the next starting for the same owner — whatever the previous one returned. The
 * daemon runs the default (8000) without this section; `pacing: 0` turns pacing off.
 * Daemon-only: the library paces nothing (its pacer is injected).
 */
export interface MergeConfig {
	/** Milliseconds between one merge finishing and the next starting, per owner. Default 8000; 0 turns it off. */
	pacing: number;
}

export interface Config {
	/**
	 * "agents:<abs dir>", e.g. "agents:/run/gh-broker/agents": one socket per registered agent
	 * user, `<dir>/<user>.sock` (see src/agents.ts).
	 */
	listen: string;
	/** GitHub hosted MCP base URL, e.g. "https://api.githubcopilot.com/mcp/" */
	upstream: string;
	tools: ToolRule[];
	owners: Record<string, OwnerCreds>;
	/**
	 * Owner whose READ PAT handles calls that carry no owner in their args —
	 * the genuinely global/identity reads (global security-advisory DB, `get_me`,
	 * `list_notifications`). Must be a key of `owners`. Applies to `mode: "read"`
	 * only; write calls always require an explicit owner. Omit to reject every
	 * owner-less call (the stricter original behaviour).
	 */
	defaultOwner?: string;
	/**
	 * Optional GitHub App, reserved for `link_issue` (an App-token-only mutation).
	 * `link_issue` is currently deferred — it is neither advertised nor dispatched —
	 * so providing this does not enable any verb today.
	 */
	app?: AppConfig;
	/** Optional secret-store backend selection. Defaults to the systemd-creds provider. */
	secrets?: SecretsConfig;
	/** Optional npm integration (`npm_scaffold`). */
	npm?: NpmConfig;
	/** Optional GHCR push policy + credentials for the ghcr_* verbs (src/verbs/ghcr/config.ts). */
	ghcr?: GhcrConfig;
	/** Optional OTP gate for risky tools (src/otp/). */
	otp?: OtpConfig;
	/** Per-owner pacing between merge_pull_request calls (issue #322). */
	merge?: MergeConfig;
	/** Optional repo-scrub integration (design #291). */
	scrub?: ScrubConfig;
}

/** Who made a call: the agent user whose socket it arrived on. */
export interface Caller {
	user: string;
	/**
	 * The broker connection's own random id, assigned when the socket connection was
	 * accepted (src/server.ts) and never returned to the agent. A scrub call that consumes
	 * a reservation is bound to it (design #291 §3b); every other call ignores it.
	 * Optional: hosts that don't track connections omit it, and a consuming scrub call
	 * without one is refused.
	 */
	connection?: string;
	/**
	 * The call's cancellation signal (issue #329): the daemon passes the MCP request's own
	 * `extra.signal`, which fires when the agent cancels the request or its client times
	 * out. Router.call puts it in the call's route deps, so the merge pacing wait, the 5xx
	 * recovery polling, the credential lookup and the upstream forward (plain, write and
	 * augmented) and the npm_scaffold registry calls stop at once. The scrub and GHCR tools do not honour it yet. Optional: a
	 * Caller without one dispatches without a signal, as a library host without one does.
	 */
	signal?: AbortSignal;
}

/** Resolves a "cred:<name>" reference to a token, never logging it. */
export interface SecretStore {
	resolve(ref: string): string;
	/** Whether an optional credential is stored (non-empty). Never throws for a missing one. */
	has(ref: string): boolean;
}

/**
 * What a library call needs a credential for (design #175 §2a). `owner` is optional for
 * `kind: "npm"` (the npm token is not per-owner); `person` is the agent user the call
 * runs for — a resolver may ignore it (the daemon's catalog schema fetch does).
 */
export interface TokenRequest {
	person: string;
	owner?: string;
	mode: Mode;
	/** "scrub" is the scrub-only PAT (config.scrub.credential, design #291 §7) — not
	 * per-owner and not mode-scoped, like the npm token. */
	kind: "github" | "ghcr" | "npm" | "scrub";
	/** The call's cancellation signal (design #175 §2b), for resolvers that fetch. The
	 * daemon's resolver ignores it (its store reads are local). */
	signal?: AbortSignal;
}

/**
 * The library's ONLY credential path: resolved per call, never cached by the library,
 * and nothing token-shaped may appear in a result or an error. `null` = no access —
 * the library turns it into a typed error.
 */
export type TokenResolver = (req: TokenRequest) => Promise<string | null>;

/**
 * The person field's no-person marker (design #175 §2a/§2g): the catalog's schema fetch
 * is owner-independent — any valid read token works — so it requests a token with this
 * marker in TokenRequest.person and a resolver ignores it (the daemon's resolver does).
 * Not a valid agent user: agent users are non-empty names (src/agents.ts), so "" can
 * never collide with a real person.
 */
export const NO_PERSON = "";

/**
 * Structured audit log. One JSON line per decision/call to stdout (journald
 * captures it). NEVER include token values or OTP codes — only tool, owner, mode, repo, result.
 */
export interface AuditEntry {
	tool: string;
	/** The agent user whose socket the call came in on. */
	user?: string;
	owner?: string;
	mode?: "read" | "write";
	repo?: string;
	/** fork_repository only: the repo that was forked (owner/repo are the new copy). */
	source?: string;
	decision: "forward" | "custom" | "augment" | "deny" | "error";
	ok?: boolean;
	detail?: string;
	/** OTP gate outcome, on gated and hard-locked calls (src/otp/gate.ts). "single-use" is
	 * the scrub tool's own gate (design #291 §2): one code from the separate SCRUB seed,
	 * spent at once, never a window. */
	otp?: "window" | "opened" | "refused" | "locked" | "hard-locked" | "lockout" | "hard-lock" | "single-use";
	/** When a window opened by this call closes, or when a short lockout started by it ends. */
	until?: string;
	/** Window id (an HMAC of the code under a per-process key), for window/opened. Never the code. */
	window?: string;
	/** The scrub tool's audit context (design #291 §8): the action, its scrub/chain/session and target. */
	scrub?: { action: string; scrubId?: string; chain?: string; session?: string; target?: string };
}

/**
 * A security-relevant OTP event, distinct from the per-call {@link AuditEntry}: the OTP
 * machine's audit surface is one optional sink carrying these (design #175 §2c). Type-only
 * for now — the slices that rebuild the gate and the router wire the sink.
 */
export type SecurityEvent =
	| { kind: "code-bad"; tool: string; person: string; failures: number }
	| { kind: "lock"; tool: string; person: string; until: string }
	| { kind: "hard-lock"; tool: string; person: string; since: string; lockouts: number }
	| { kind: "unlock"; person: string; by: string }
	| { kind: "refused-mode"; tool: string; person: string; mode: Mode }
	| { kind: "protected-write"; tool: string; person: string; detail: string };

/**
 * The library's optional audit surface (design #175 §2c): security events only, one
 * injected sink. The per-call rows stay the host's — the library emits none. With no
 * sink, nothing happens.
 */
export interface AuditSink {
	security(event: SecurityEvent): void;
}

/** The audit fields a gated (or hard-locked) call adds to its log line (src/otp/gate.ts). */
export type OtpOutcome = "window" | "opened" | "refused" | "locked" | "hard-locked" | "single-use";

export interface OtpAudit {
	otp: OtpOutcome;
	window?: string;
	/** When the window closes, on "opened". */
	until?: string;
}

/** A call the gate refused. Its message is safe to return to the agent. */
export class OtpRefusal extends Error {
	readonly audit: OtpAudit;
	/** True when the code was not looked at because another process held the state lock: the code is unused and may be sent again. */
	readonly busy: boolean;
	constructor(message: string, audit: OtpAudit, opts: { busy?: boolean } = {}) {
		super(message);
		this.name = "OtpRefusal";
		this.audit = audit;
		this.busy = opts.busy ?? false;
	}
}

/**
 * The OTP gate seam (design #175 §2e): what the Router consumes. The daemon's concrete
 * implementation is src/otp/gate.ts's OtpGate class (host code over @cldmv/lib-otp +
 * LockStateStore); the Router takes any implementation through its unchanged constructor.
 * Same name as the concrete class on purpose — the class structurally satisfies this.
 */
export interface OtpGate {
	/** Whether config.otp is present. Inert when false. The seed's presence and decodability
	 * are availability's check (otpSetupProblem), not this flag's — a corrupt seed keeps
	 * enabled true and fails at authorize time. */
	enabled: boolean;
	/** The refusal that blocks every tool for a hard-locked user, or undefined. */
	hardLockRefusal(user: string): OtpRefusal | undefined;
	/** Check a gated call's code; throws OtpRefusal when the code is refused. */
	authorize(tool: string, code: unknown, user: string): OtpAudit;
	/**
	 * The scrub tool's own single-use gate (design #291 §2), against the separate scrub
	 * seed: one code, spent at once, no window. Optional on the seam — a host without the
	 * scrub integration's gate omits it, and the scrub dispatcher refuses fail closed.
	 */
	authorizeOnce?(tool: string, code: unknown, user: string, notBefore: number): OtpAudit;
	/**
	 * The scrub seed's last accepted step (design #291 §3a), for the chain's accepted-steps
	 * record after a successful consume. Optional on the seam; a gate without it leaves the
	 * record empty. Undefined when the gate has no scrub half or its state is unreadable.
	 */
	lastScrubStep?(): number | undefined;
	/** The otp_status payload for a user. */
	status(user: string): unknown;
}
