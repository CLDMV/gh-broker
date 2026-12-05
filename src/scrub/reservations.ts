/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/reservations.ts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796208000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The reservation math (design #291 §3/§3b), pure: the scrub token's hash, the
 * step-boundary a reserve waits for, the budgets' session length (the fixed waits, the
 * margin and the clamp), the session's share of the broker-wide write cap, the keep-alive,
 * the destruction-set growth and summary, and the reserve result's first lines. No store,
 * no GitHub, no clock of its own — everything takes what it needs as an argument.
 */

import { createHash } from "node:crypto";
import { STEP_SECONDS } from "@cldmv/lib-otp";
import { SCRUB_DEFAULTS } from "../core/config.ts";
import type { ChainRecord, DestructionSet, ScrubState, ScrubReservation, SessionRecord } from "./types.ts";
import { keysOf } from "./narrow.ts";

/** One step, in ms. */
export const STEP_MS = STEP_SECONDS * 1000;

/** The config's scrub numbers (design #291 §7): every field has a default. */
export interface ScrubLimits {
	pacingSeconds: number;
	hourlyWriteCap: number;
	marginPercent: number;
	minSeconds: number;
	maxSeconds: number;
	maxOps: number;
	reservationSeconds: number;
	cooldownSeconds: number;
	onboardingAllowanceSeconds: number;
}

/** The limits a config (or nothing) yields: every omitted numeric field takes its default. */
export function scrubLimits(config?: Partial<Record<keyof ScrubLimits, unknown>>): ScrubLimits {
	const out: ScrubLimits = { ...SCRUB_DEFAULTS };
	if (config)
		for (const key of keysOf(SCRUB_DEFAULTS)) {
			const value = config[key];
			if (typeof value === "number") out[key] = value;
		}
	return out;
}

/** SHA-256 hex of a scrub token — the only form the store ever holds (design #291 §3). */
export function hashToken(token: string): string {
	return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * The next 30 s step boundary strictly after `now` (design #291 §3b, H2): the
 * reservation's `createdAt`. `reserve` returns only once this boundary has started, so any
 * code the user generates after seeing the result has `stepStart >= createdAt` and
 * `notBefore` never refuses it in normal use.
 */
export function nextStepBoundary(now: number): number {
	return (Math.floor(now / STEP_MS) + 1) * STEP_MS;
}

/**
 * The next session's share of the broker-wide hourly write cap (design #291 §3): the cap
 * MINUS the shares the live sessions already hold, fixed at reserve. A later session gets
 * what is left over — so earlier sessions never slow below the rate their length assumed,
 * and the sum of the live shares never exceeds the cap. `undefined` (and the reserve's
 * refusal, round-2 review item 9) when too little is left: `minShare` is the session's
 * OWN floor — the share that fits its declared writes within `maxSeconds`
 * (round-3 item 8) — not a global constant.
 */
export function globalShare(hourlyWriteCap: number, liveShares: number[], minShare: number): number | undefined {
	const taken = liveShares.reduce((a, b) => a + b, 0);
	const left = hourlyWriteCap - taken;
	if (left < minShare) return undefined;
	return left;
}

/**
 * The shares the store's live sessions hold (design #291 §3), for globalShare. A session
 * opened before the share existed carries none — it predates the cap's bookkeeping and
 * counts as holding the FULL cap (round-3 item 8), so a new reserve finds nothing left.
 * One chain's own sessions can be excluded (`exclude`): a continuation of that chain
 * supersedes them — it is the same work resuming, not a competitor for the cap — so the
 * chain does not count its own committed share against its continuation. The exclusion
 * is by SCRUB ID plus chain id (round-3 item 3): a second cycle's chain at the same
 * repo, in another scrub or later in the same one, is a different chain and never
 * inherits the exclusion.
 */
export function liveShares(state: ScrubState, now: number, cap: number, exclude?: { scrubId: string; chainOldId: number }): number[] {
	const shares: number[] = [];
	for (const scrub of Object.values(state.scrubs))
		for (const chain of scrub.chains) {
			// The exclusion removes the RESERVING chain's own share from the cap count. A
			// retired chain sharing the old id contributes nothing anyway: its sessions are
			// never live (sessionIsLive's terminal-chain guard, round-5 H1), so the match
			// by old id alone is safe here (round-7 X10, commented round-8).
			if (exclude && scrub.scrubId === exclude.scrubId && chain.oldId === exclude.chainOldId) continue;
			for (const session of chain.sessions) if (sessionIsLive(chain, session, state, now)) shares.push(session.globalShare ?? cap);
		}
	return shares;
}

/** Close a chain's open sessions (design #291 §3): an aborted or finished chain's
 * sessions stop being live, freeing their share of the cap for the next chain. The
 * caller stamps them with the moment the chain reached its terminal state. */
export function closeOpenSessions(chain: ChainRecord, closedAt: string): SessionRecord[] {
	return chain.sessions.map((s) => (s.closedAt === undefined ? { ...s, closedAt } : s));
}

/**
 * How many reservations the chain still has to make (design #291 §3 Length's fixed waits):
 * its delete until one is confirmed, its npm ack until one is recorded — a first open has
 * no chain yet and counts both. A finished or aborted chain needs no more reservations.
 */
export function remainingReservations(chain: ChainRecord | undefined): number {
	if (!chain) return 2;
	if (chain.phase === "finished" || chain.phase === "aborted") return 0;
	let n = 0;
	if (chain.delete.confirmed === null) n++;
	if (chain.npmAck === null) n++;
	return n;
}

/**
 * The session length the budgets buy (design #291 §3, review 4):
 * `ceil((max(sum × pacingSeconds, sum ÷ share × 3600) + fixedWaits) × (1 + margin/100))`,
 * clamped to `[minSeconds, maxSeconds]`. `fixedWaits` counts the reservations the chain
 * still needs (each costs its cooldown, its hold and one step of slack) plus the
 * onboarding allowance.
 */
export function sessionLengthSeconds(
	budgets: Record<string, number>,
	remainingReservations: number,
	share: number,
	limits: ScrubLimits
): number {
	const sum = Object.values(budgets).reduce((a, b) => a + b, 0);
	const pacingSeconds = sum * limits.pacingSeconds;
	// A share of zero cannot happen (the cap and the live count are positive), but divide
	// defensively: no cap constraint at all.
	const capSeconds = share > 0 ? (sum / share) * 3600 : Number.POSITIVE_INFINITY;
	const fixedWaits = remainingReservations * (limits.cooldownSeconds + limits.reservationSeconds + 30) + limits.onboardingAllowanceSeconds;
	const raw = (Math.max(pacingSeconds, capSeconds) + fixedWaits) * (1 + limits.marginPercent / 100);
	return Math.min(limits.maxSeconds, Math.max(limits.minSeconds, Math.ceil(raw)));
}

/** Whether a pending reservation targets `chain`'s repo (§3b): by name, the only thing a reservation carries. */
function reservationTargetsChain(reservation: ScrubReservation, chain: ChainRecord): boolean {
	return `${reservation.owner}/${reservation.repo}`.toLowerCase() === chain.oldName.toLowerCase();
}

/**
 * A pending reservation's keep-alive for `chain` (design #291 §3, Kept alive): only a
 * `delete` or `npm_ack` reservation for the chain keeps its session alive, extending the
 * expiry to the reservation's — never beyond it. Open reservations keep nothing alive.
 */
export function keepAliveUntil(chain: ChainRecord, state: ScrubState): number | undefined {
	const reservation = state.reservation;
	if (!reservation || (reservation.kind !== "delete" && reservation.kind !== "npm_ack")) return undefined;
	if (!reservationTargetsChain(reservation, chain)) return undefined;
	return Date.parse(reservation.expiresAt);
}

/** The instant `session` stops being live: its own fixed expiry, extended by a keep-alive —
 * unless `session_close` closed it first (a closed session is never live again). */
export function sessionLiveUntil(chain: ChainRecord, session: SessionRecord, state: ScrubState): number {
	if (session.closedAt !== undefined) return 0;
	return Math.max(Date.parse(session.expiresAt), keepAliveUntil(chain, state) ?? 0);
}

/** Whether `session` is live right now (a closed session stays in the record as history). */
export function sessionIsLive(chain: ChainRecord, session: SessionRecord, state: ScrubState, now: number): boolean {
	// A session on a terminal chain is history (round-5 H1): a retired or finished chain's
	// sessions hold no share, block no action, and never make a second cycle's chain the
	// second live one.
	if (chain.phase === "finished" || chain.phase === "aborted") return false;
	return sessionLiveUntil(chain, session, state) > now;
}

/** Live sessions across every scrub of the store (design #291 §3: the write cap is broker-wide). */
export function countLiveSessions(state: ScrubState, now: number): number {
	let n = 0;
	for (const scrub of Object.values(state.scrubs))
		for (const chain of scrub.chains) for (const session of chain.sessions) if (sessionIsLive(chain, session, state, now)) n++;
	return n;
}

const DESTRUCTION_COUNTS = [
	"forks",
	"pullRequests",
	"discussions",
	"projects",
	"releases",
	"releaseAssets",
	"packages",
	"actionsArtifacts",
	"securityAdvisories",
	"deployKeys",
	"stars",
	"watchers"
] as const;

const DESTRUCTION_FLAGS = ["wiki", "pages"] as const;

const DESTRUCTION_LABELS: Record<string, string> = {
	forks: "forks",
	pullRequests: "pull requests",
	discussions: "discussions",
	projects: "projects",
	releases: "releases",
	releaseAssets: "release assets",
	packages: "packages",
	actionsArtifacts: "Actions artifacts",
	securityAdvisories: "security advisories",
	deployKeys: "deploy keys",
	stars: "stars",
	watchers: "watchers",
	"secrets.repo": "repo secrets",
	"secrets.environment": "environment secrets",
	"secrets.dependabot": "Dependabot secrets",
	"secrets.codespaces": "Codespaces secrets"
};

/**
 * Whether the live destruction set grew since the reservation (design #291 §3b): a count
 * that rose, or a flag that turned on. A count that CHANGED between readable and unread
 * counts as grown too — a field that became unreadable (or capped) may be hiding growth,
 * and a field that became readable may have brought it into the open — so it voids the
 * reservation like any other growth.
 */
export function destructionGrown(before: DestructionSet, after: DestructionSet): boolean {
	for (const key of DESTRUCTION_COUNTS) {
		const a = before[key];
		const b = after[key];
		if (a === null || b === null) {
			if (a !== b) return true;
		} else if (b > a) return true;
	}
	for (const key of DESTRUCTION_FLAGS) if (!before[key] && after[key]) return true;
	for (const key of keysOf(before.secrets)) {
		const a = before.secrets[key];
		const b = after.secrets[key];
		if (a === null || b === null) {
			if (a !== b) return true;
		} else if (b > a) return true;
	}
	return false;
}

/**
 * Whether the walk is done (design #291 §4c, the walked definition): every number up to
 * the highest the chain must preserve is consumed, every moved-out node is transferred
 * back or rebuilt (pending or done), and no placeholder remains. Shared by the service's
 * walk writes and the CLI's resume, which must reach walked the same way.
 */
export function walkComplete(chain: ChainRecord): boolean {
	const highestMovedOut = Math.max(0, ...Object.values(chain.movedOut).map((m) => m.originalNumber));
	const bound = Math.max(chain.maxNumber, highestMovedOut) + chain.offset;
	if (chain.nextNumber <= bound) return false;
	if (chain.placeholders.length > 0) return false;
	return Object.values(chain.movedOut).every((m) => m.resolution !== "in-holding");
}

/** The label for a destruction field (every field has one). */
function label(key: string): string {
	return DESTRUCTION_LABELS[key] ?? key;
}

/** The destruction-set summary line (design #291 §3b, R1): the counts read, and the rest marked. */
export function destructionSummary(set: DestructionSet): string {
	const parts: string[] = [];
	for (const key of DESTRUCTION_COUNTS) {
		const n = set[key];
		if (n === null) continue;
		parts.push(`${n} ${label(key)}`);
	}
	for (const key of keysOf(set.secrets)) {
		const n = set.secrets[key];
		if (n === null) continue;
		parts.push(`${n} ${label(`secrets.${key}`)}`);
	}
	const flags = DESTRUCTION_FLAGS.map((key) => `${label(key)} ${set[key] ? "kept" : "none"}`).join(", ");
	const unread: string[] = [];
	for (const key of DESTRUCTION_COUNTS) if (set[key] === null) unread.push(label(key));
	for (const key of keysOf(set.secrets)) if (set.secrets[key] === null) unread.push(label(`secrets.${key}`));
	const read = parts.length > 0 ? parts.join(", ") : "nothing counted";
	const marked = unread.length > 0 ? ` Not yet read: ${unread.join(", ")}.` : "";
	return `Lost if the repo is deleted: ${read}; ${flags}.${marked}`;
}

/** The expiry shown to the user, in Pacific time with the zone abbreviation (design #291 §3b, R1). */
const PACIFIC = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Los_Angeles",
	month: "short",
	day: "numeric",
	year: "numeric",
	hour: "numeric",
	minute: "2-digit",
	second: "2-digit",
	timeZoneName: "short"
});

export function pacificStamp(iso: string): string {
	return PACIFIC.format(new Date(iso));
}

/** A connection id's displayable short form — never the id itself (design #291 §3b). */
export function shortConnection(connectionId: string): string {
	return connectionId.slice(0, 4);
}

/** The reserve result (design #291 §3b, R1): the three first lines, then the detail. */
export function reserveResult(input: {
	reservation: ScrubReservation;
	identity: { id: number; fullName: string };
	budgets?: Record<string, number>;
	chainPhase?: string;
}): { summary: [string, string, string]; detail: Record<string, unknown> } {
	const { reservation, identity } = input;
	const kind = reservation.kind.toUpperCase();
	const line1 = `SCRUB ${kind} ${identity.fullName} (id ${identity.id}) — reservation ${reservation.id} — session ${reservation.session} (self-reported), connection ${shortConnection(reservation.connectionId)}`;
	const openLine = reservation.kind === "open" ? " point of no return: the first issue transfer out. Abort renumbers returned issues." : "";
	const line2 = `${destructionSummary(reservation.destructionSet)}${openLine}`;
	const line3 = `Give ONE code from the gh-broker SCRUB authenticator entry, only in reply to this call, before ${pacificStamp(reservation.expiresAt)}.`;
	const detail: Record<string, unknown> = {
		kind: reservation.kind,
		repo: identity.fullName,
		repoId: identity.id,
		reservation: { id: reservation.id, createdAt: reservation.createdAt, expiresAt: reservation.expiresAt },
		session: reservation.session,
		destructionSet: reservation.destructionSet
	};
	if (reservation.kind === "open") {
		detail.scrubId = reservation.scrubId;
		detail.budgets = input.budgets;
		detail.sessionLengthSeconds = reservation.sessionLengthSeconds;
		detail.globalShare = reservation.globalShare;
		detail.continuation = reservation.continuation;
		detail.chainPhase = input.chainPhase ?? null;
	}
	if (reservation.kind === "delete") {
		detail.issueCount = reservation.issueCount;
		detail.npmProvenance = reservation.npmProvenance;
	}
	if (reservation.kind === "npm_ack") {
		detail.packages = [...reservation.packages];
	}
	return { summary: [line1, line2, line3], detail };
}
