/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/reservations.ts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:30-08:00 (1796802570)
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

import { covers } from "./compare.ts";
import { createHash } from "node:crypto";
import { STEP_SECONDS } from "@cldmv/lib-otp";
import { SCRUB_DEFAULTS } from "../core/config.ts";
import { PACKAGE_NAME_RE, SESSION_RE, isPackageName } from "../core/verbs/scrub/names.ts";
import { immutableTagsText } from "../core/verbs/scrub/repo-id.ts";
import type {
	IssueLock,
	BatchGrantRecord,
	BatchGrantItem,
	BatchRevocation,
	ChainRecord,
	ChainSnapshot,
	DestructionSet,
	PullsWord,
	Said,
	Stands,
	ScrubState,
	ScrubReservation,
	SessionRecord
} from "./types.ts";
import { effectiveNow } from "./types.ts";
import type { LinkedPackage, LinkedPackages, LookedName } from "../core/verbs/scrub/destruction.ts";
import { sentName } from "../core/verbs/scrub/destruction.ts";
import type { PullState } from "../core/verbs/scrub/snapshot.ts";
import { keysOf, secondOf } from "./narrow.ts";
import { escapeText, namedUpTo } from "../escape-text.ts";
import { shellQuote } from "../shell-quote.ts";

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
	/** Batched reservations (§3c): the list cap (at most 50) and the fixed grant expiry
	 * (at most 48 h). */
	batchMaxRepos: number;
	batchGrantSeconds: number;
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

/** A finished or aborted chain: nothing more happens on it. */
export function chainOver(chain: ChainRecord): boolean {
	return chain.phase === "finished" || chain.phase === "aborted";
}

/** The record of the same chain in `state`: the same scrub, old id and nonce. A later chain of the same repo is another one. */
export function sameChain(state: ScrubState, scrubId: string, chain: Pick<ChainRecord, "oldId" | "nonce">): ChainRecord | undefined {
	return state.scrubs[scrubId]?.chains.find((c) => c.oldId === chain.oldId && c.nonce === chain.nonce);
}

/** End every grant `which` names that isn't revoked yet. Expired ones too: with the clock ahead a live one looks expired. */
export function endGrants(
	grants: BatchGrantRecord[],
	revoked: BatchRevocation,
	which: (grant: BatchGrantRecord) => boolean = () => true
): BatchGrantRecord[] {
	return grants.map((g) => (g.revoked === undefined && which(g) ? { ...g, revoked } : g));
}

/** Close a chain's open sessions (design #291 §3): an aborted or finished chain's
 * sessions stop being live, freeing their share of the cap for the next chain. The
 * caller stamps them with the moment the chain reached its terminal state. */
export function closeOpenSessions(chain: ChainRecord, closedAt: string): SessionRecord[] {
	return chain.sessions.map((s) => (s.closedAt === undefined ? { ...s, closedAt } : s));
}

/**
 * The chain as it ends, its open sessions closed with it. Every end is stamped here, with the time the retention
 * sweep measures with ({@link effectiveNow}), so what it leaves behind is kept the full retention time.
 */
export function endChain(chain: ChainRecord, phase: "finished" | "aborted", state: ScrubState, now: number): ChainRecord {
	return endChainAt(chain, phase, new Date(effectiveNow(state, now)).toISOString());
}

/** {@link endChain} where the time of the end is already worked out. */
export function endChainAt(chain: ChainRecord, phase: "finished" | "aborted", at: string): ChainRecord {
	const stamp = phase === "finished" ? { finishedAt: at } : { abortedAt: at };
	return { ...chain, sessions: closeOpenSessions(chain, at), phase, ...stamp };
}

/** The moved-out records of issues that are or may be in holding: moved out, a transfer with no recorded outcome
 * (`pending:`), or rebuilt while the original is still there. */
export function issuesInHolding(chain: ChainRecord): Array<[string, ChainRecord["movedOut"][string]]> {
	return Object.entries(chain.movedOut).filter(([, m]) => m.resolution === "in-holding" || m.resolution === "rebuilt-pending");
}

/** What a refusal ends with where only root can end the chain. */
export function retireWay(chain: ChainRecord, lead = "To go on"): string {
	return `. ${lead}, retire the chain: sudo gh-broker scrub retire ${shellQuote(chain.oldName)} (it lists what stays behind, gives the --strand number and prints the steps by hand)`;
}

/** The lock an issue is to carry: the one the broker took off, or else the one the snapshot saw. */
export function lockOf(chain: ChainRecord, number: number): IssueLock | undefined {
	const known = chain.unlocked?.[String(number)] ?? chain.locks?.[String(number)];
	if (known) return { reason: known.reason };
	const seen = chain.snapshot?.issueState[String(number)];
	return seen?.locked ? { reason: seen.activeLockReason } : undefined;
}

/**
 * The chain before issue `number` is moved: `seen` is the lock read on it just now, which is the newest word. An
 * issue with none that the broker already owes one keeps it, also under the new number of one that came back.
 */
export function owing(chain: ChainRecord, number: number, seen: IssueLock | undefined): ChainRecord {
	const debts = { ...chain.unlocked };
	const earlier = Object.keys(debts).find((key) => debts[key]?.number === number);
	const owed = seen ?? debts[String(number)] ?? (earlier === undefined ? undefined : debts[earlier]);
	if (!owed) {
		// Read as unlocked with nothing owed: what was put back before is no longer the newest word.
		if (chain.locks?.[String(number)] === undefined) return chain;
		const locks = { ...chain.locks };
		delete locks[String(number)];
		return { ...chain, locks };
	}
	if (earlier !== undefined) delete debts[earlier];
	debts[String(number)] = { reason: owed.reason };
	return { ...chain, unlocked: debts };
}

/** The chain with nothing owed for issue `number`. */
export function paid(chain: ChainRecord, number: number): ChainRecord {
	const { unlocked, ...rest } = chain;
	const debts = { ...unlocked };
	const debt = debts[String(number)];
	if (!debt) return chain;
	delete debts[String(number)];
	const locks = { ...chain.locks, [String(number)]: { reason: debt.reason } };
	return Object.keys(debts).length > 0 ? { ...rest, locks, unlocked: debts } : { ...rest, locks };
}

/** An issue still owed a lock, as a person finds it: where lockDue has it, or its original number where that can't
 * be told. */
export function owedLock(chain: ChainRecord, original: number): string {
	const due = lockDue(chain, original, { rebuilt: true });
	const reason = due ? due.reason : chain.unlocked?.[String(original)]?.reason;
	const where = due
		? `issue #${due.number} of ${due.repo} (originally #${original})`
		: `the issue that was #${original} of ${chain.oldName}`;
	return reason ? `${where}, reason ${reason}` : where;
}

/** Whether issue `number` is in holding or being moved there: a lock owed for it is owed as a matter of course. */
export function inHolding(chain: ChainRecord, number: number): boolean {
	return Object.values(chain.movedOut).some((m) => m.originalNumber === number && m.resolution === "in-holding");
}

/**
 * Where the lock the broker took off issue `number` is to be put back now, or undefined: nothing is owed, the issue
 * is in holding or being moved, or it can't be told where it is. A rebuilt copy is due only with `rebuilt`: it is
 * still to be written to.
 */
export function lockDue(
	chain: ChainRecord,
	number: number,
	{ rebuilt = false } = {}
): ({ repo: string; number: number } & IssueLock) | undefined {
	const owed = chain.unlocked?.[String(number)];
	if (!owed) return undefined;
	const records = Object.values(chain.movedOut).filter((m) => m.originalNumber === number);
	if (inHolding(chain, number)) return undefined;
	const [record] = records;
	const due = (at: number | undefined) => (at === undefined ? undefined : { repo: chain.oldName, number: at, reason: owed.reason });
	// With no record it never left, and with `returned` it is back: both in the original, which a delete ends.
	if (!record || record.resolution === "returned") return chain.delete.confirmed === null ? due(record ? owed.number : number) : undefined;
	if (record.resolution === "transferred-back") return due(record.landedNumber);
	return rebuilt ? due(record.landedNumber) : undefined;
}

/**
 * The chain's debts with the numbers that returned issues landed on. Which of several is which can't be told, so
 * they get numbers only when all are owed the same lock; `untold` names those that get none.
 */
export function landedDebts(
	chain: ChainRecord,
	originals: readonly number[],
	numbers: readonly number[]
): { chain: ChainRecord; untold: number[] } {
	const owed = originals.filter((n) => chain.unlocked?.[String(n)] !== undefined);
	if (owed.length === 0) return { chain, untold: [] };
	const reasons = new Set(originals.map((n) => chain.unlocked?.[String(n)]?.reason));
	if (originals.length !== numbers.length || reasons.size !== 1) return { chain, untold: owed };
	const debts = { ...chain.unlocked };
	const landed = [...numbers].sort((a, b) => a - b);
	for (const [i, n] of [...originals].sort((a, b) => a - b).entries()) {
		const debt = debts[String(n)];
		const at = landed[i];
		if (debt && at !== undefined) debts[String(n)] = { reason: debt.reason, number: at };
	}
	return { chain: { ...chain, unlocked: debts }, untold: [] };
}

/** The writes a session needs to unlock and lock again the issues the snapshot saw locked. */
export function lockWrites(chain: ChainRecord | undefined): number {
	return 2 * snapshotLocked(chain).length;
}

/** The numbers of the issues the snapshot saw locked. */
function snapshotLocked(chain: ChainRecord | undefined): number[] {
	return Object.entries(chain?.snapshot?.issueState ?? {}).flatMap(([number, seen]) => (seen.locked ? [Number(number)] : []));
}

/** Issue numbers as a list, in order. */
export const issueList = (numbers: readonly number[], most = numbers.length): string =>
	namedUpTo(
		[...numbers].sort((a, b) => a - b).map((n) => `#${n}`),
		most
	);

/** The numbers of the issues a delete's approval says are locked again. */
const lockedAgain = (chain: ChainRecord | undefined): number[] => [
	...new Set([...snapshotLocked(chain), ...Object.keys(chain?.unlocked ?? {}).map(Number)])
];

/** What a delete's approval says about locked issues. */
function lockNotice(chain: ChainRecord): string[] {
	const numbers = lockedAgain(chain);
	if (numbers.length === 0) return [];
	const one = numbers.length === 1;
	return [
		`Locked issue${one ? "" : "s"} ${issueList(numbers)} ${one ? "is unlocked for its move" : "are unlocked for their moves"} and locked again. The lock then shows the broker as its author and the new time.`
	];
}

/** What root recorded about the chain's issues, one line each, with when. */
export function rootRecords({ lost, confirmed }: Pick<ChainRecord, "lost" | "confirmed">): Array<{ at: string; line: string }> {
	return [
		...(lost ?? []).map((r) => ({
			at: r.at,
			line: `#${r.number} written off as lost: ${quoteName(r.reason)}${uncheckedNote(r.unchecked)}`
		})),
		...(confirmed ?? []).map((r) => ({
			at: r.at,
			line: `#${r.number} matched by hand to holding issue #${r.holding}: ${quoteName(r.reason)}${uncheckedNote(r.unchecked)}`
		}))
	];
}

/** What GitHub couldn't answer for a record, or nothing. */
export function uncheckedNote(unchecked: readonly string[]): string {
	return unchecked.length === 0 ? "" : ` (not checked: ${escapeText(unchecked.join("; "))})`;
}

/** What an approval of the chain's repo says is on record: the hand-over for every step, then a delete's records. */
export function recordedFor(step: string, chain: ChainRecord | undefined): string[] {
	const handed = chain?.handedOver;
	const what = handed && (handed.from === handed.to ? "Given a new key" : `Handed over from ${handed.from} to ${handed.to}`);
	const line = handed ? [`${what} by root on ${pacificStamp(handed.at)}.`] : [];
	return [...line, ...recordedForDelete(step, chain)];
}

/** The records a delete of the chain's repo is shown with; no other step shows them. */
export function recordedForDelete(step: string, chain: ChainRecord | undefined): string[] {
	return step === "delete" && chain ? [...rootRecords(chain).map((r) => r.line), ...lockNotice(chain)] : [];
}

/** A claim older than this is stale: its holder is dead. An in-flight call is bounded by the seam's request timeouts
 * (default 10s per request) plus the pacer's spacing, so ten minutes is far beyond anything alive; a crash or a
 * non-refundable error leaves the claim behind, and without a takeover the walk would refuse for good. */
export const CLAIM_STALE_MS = 10 * 60_000;

export function claimStale(claim: NonNullable<ChainRecord["claim"]>, now: number): boolean {
	return Date.parse(claim.at) <= now - CLAIM_STALE_MS;
}

/** What a root command ends: ready batch items, with `why` recorded on them, and a reservation that waits for its code. */
export interface EndedApprovals {
	item: (grant: BatchGrantRecord, item: BatchGrantItem) => boolean;
	reservation: (r: ScrubReservation) => boolean;
	why: string;
	/** What is in flight, for the refusal while such a code is being used. */
	inFlight: string;
}

/** The state without the approvals `ended` names, and with the wait for the slot where a reservation was voided.
 * Refused while the code of such a reservation is being used. */
export function withoutApprovals(state: ScrubState, ended: EndedApprovals, now: number, cooldownUntilMs: number): ScrubState {
	const grants = state.grants.map((g) => ({
		...g,
		items: g.items.map((i) => (i.status === "ready" && ended.item(g, i) ? { ...i, status: "dropped" as const, reason: ended.why } : i))
	}));
	const r = state.reservation;
	if (r === null || !ended.reservation(r)) return { ...state, grants };
	if (r.spentAt !== undefined && Date.parse(r.expiresAt) > now)
		throw new Error(`${ended.inFlight} (its code was used) — nothing was changed; run this again after ${r.expiresAt}`);
	return { ...state, grants, reservation: null, cooldownUntilMs };
}

/** {@link withoutApprovals} after a change to `chain` that a delete's approval doesn't cover, `why` (a root record, another word list). */
export function withoutDeleteApprovals(
	state: ScrubState,
	chain: ChainRecord,
	now: number,
	cooldownUntilMs: number,
	why = "an issue record was changed by root"
): ScrubState {
	const ended: EndedApprovals = {
		item: (g, i) => g.step === "delete" && i.id === chain.oldId,
		reservation: (r) =>
			r.kind === "delete"
				? r.repoId === chain.oldId
				: r.kind === "batch" && r.step === "delete" && r.items.some((i) => i.id === chain.oldId),
		why,
		inFlight: `a delete of ${chain.oldName} is in flight`
	};
	return withoutApprovals(state, ended, now, cooldownUntilMs);
}

/** The nodes these chains have on record. */
export function nodesOf(chains: readonly ChainRecord[]): Set<string> {
	const records = chains.flatMap((c) => Object.entries(c.movedOut));
	return new Set(
		records.flatMap(([k, m]) => [k, ...(m.landedNode === undefined ? [] : [m.landedNode])]).filter((k) => !k.startsWith("pending:"))
	);
}

/** Every node any chain has on record. None of them can be what another pending record turned into. */
export function recordedNodes(state: ScrubState): Set<string> {
	return nodesOf(Object.values(state.scrubs).flatMap((s) => s.chains));
}

/** The second a record's issue was created in, or undefined when it holds no time that can be read. */
export function recordSecond({ createdAt }: { createdAt?: string }): number | undefined {
	return createdAt === undefined || Number.isNaN(Date.parse(createdAt)) ? undefined : secondOf(createdAt, "a record's creation time");
}

/** Whether a record's issue may be of that second: one with no time to read may be of any. Every count by second asks. */
export function mayBeOf(record: { createdAt?: string }, second: number): boolean {
	const at = recordSecond(record);
	return at === undefined || at === second;
}

/** The chains whose records may be of an issue that a chain's search can find. A scrub takes the lock only while the
 * holding repo has no issue, so only its own chains, ended ones too, can have put one there or taken one from there. The
 * old repo also still has what an earlier scrub put back, until every issue has left it (`snapshotted`). */
export function rivalChains(
	state: ScrubState,
	{ scrub, chain }: { scrub: { scrubId: string }; chain: { phase: ChainRecord["phase"] } },
	searched: "holding" | "old"
): ChainRecord[] {
	const earlierToo = searched === "old" && chain.phase === "snapshotted";
	return Object.values(state.scrubs)
		.filter((s) => earlierToo || s.scrubId === scrub.scrubId)
		.flatMap((s) => s.chains);
}

/** The records other than `own` of an issue that may be of that second, of those `which` takes, by their node ids
 * (`pending:` in front while a transfer is in flight): one transferred issue could be any of theirs as well. Every one of
 * the {@link rivalChains}' counts, as an issue can carry more than one transfer, unless `repoIds` keeps it to the chains
 * of those repos. */
function recordsAt(
	state: ScrubState,
	scope: Parameters<typeof rivalChains>[1],
	createdAt: string,
	own: readonly string[],
	which: (key: string, record: ChainRecord["movedOut"][string]) => boolean,
	repoIds?: ReadonlyArray<number | null>
): string[] {
	const second = secondOf(createdAt, "the recorded creation time");
	const chains = rivalChains(state, scope, "holding");
	return chains
		.filter((c) => repoIds === undefined || repoIds.includes(c.oldId))
		.flatMap((c) => Object.entries(c.movedOut))
		.filter(([k, m]) => !own.includes(k) && which(k, m))
		.filter(([, m]) => mayBeOf(m, second))
		.map(([k]) => k);
}

const inFlight = (key: string): boolean => key.startsWith("pending:");

/** The unsettled records among {@link recordsAt}: `resolve` passes the repos the named issue's history shows. */
export function pendingAt(
	state: ScrubState,
	scope: Parameters<typeof rivalChains>[1],
	createdAt: string,
	own: readonly string[],
	repoIds?: ReadonlyArray<number | null>
): string[] {
	return recordsAt(state, scope, createdAt, own, inFlight, repoIds);
}

/** The issues of that second the records have in the holding repo, other than `own`. */
export function heldAt(state: ScrubState, scope: Parameters<typeof rivalChains>[1], createdAt: string, own: readonly string[]): string[] {
	return recordsAt(state, scope, createdAt, own, (key, m) => !inFlight(key) && m.resolution === "in-holding");
}

/** A retired chain that left something behind: issues, or the settings of a repo whose delete was sent. */
export function strandedChain(chain: ChainRecord): boolean {
	return chain.phase === "aborted" && chain.stranded !== undefined;
}

/** The packages with a provenance-attested version on the registry that `list` doesn't name. */
export function packagesLeftOut(list: readonly string[], live: { provenance: boolean; packages: string[] }): string[] {
	return live.provenance ? live.packages.filter((pkg) => !list.includes(pkg)) : [];
}

/** Whether a recorded npm ack covers what the registry shows now: an ack exists and names every package with
 * provenance. An ack that leaves one out, or no ack, covers nothing, and a new one may be given. Nothing counts as
 * covered when the registry read failed (`null`). */
export function ackCovers(ack: ChainRecord["npmAck"], live: { provenance: boolean; packages: string[] } | null): boolean {
	return ack !== null && live !== null && packagesLeftOut(ack.packages, live).length === 0;
}

/**
 * How many reservations the chain still has to make (design #291 §3 Length's fixed waits):
 * its delete until one is confirmed, its npm ack until one is recorded — a first open has
 * no chain yet and counts both. A finished or aborted chain needs no more reservations.
 */
export function remainingReservations(chain: ChainRecord | undefined, live?: { provenance: boolean; packages: string[] } | null): number {
	if (!chain) return 2;
	if (chainOver(chain)) return 0;
	let n = 0;
	if (chain.delete.confirmed === null) n++;
	// An ack that leaves out a package the registry shows now is renewed, so it still needs its reservation. With no
	// read made (`undefined`), the ack counts as it is recorded.
	if (!ackCovers(chain.npmAck, live === undefined ? { provenance: false, packages: [] } : live)) n++;
	return n;
}

/** The notices a session may still have to make: the snapshot's pull requests without one, and GitHub's count while
 * there is no snapshot. */
export function noticesToMake(chain: ChainRecord | undefined, pullRequests: number | null | undefined): number {
	if (!chain?.snapshot) return pullRequests ?? 0;
	return Object.keys(chain.snapshot.pulls ?? {}).filter((number) => !chain.pulls?.[number]).length;
}

/** The writes a session plans: one for each operation, and one more for each notice, which is created and then closed. */
export function plannedWrites(budgets: Record<string, number>, notices: number): number {
	return Object.values(budgets).reduce((a, b) => a + b, 0) + Math.min(notices, budgets.placeholders ?? 0);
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
	limits: ScrubLimits,
	notices = 0,
	// Writes no budget counts.
	unbudgeted = 0
): number {
	const sum = plannedWrites(budgets, notices) + unbudgeted;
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
	if (chainOver(chain)) return false;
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
 *
 * Stars and watchers are shown only: their growth never counts as grown (user ruling
 * 2026-12-04, BR review #7). "Grown" is also judged by identity (design §3c): for forks,
 * releases, deploy keys, security advisories and the secret entries, an entry holding an identity the reserve didn't record is growth — deleting
 * one fork and creating another still counts.
 */
/** The fields the walk cap can leave unknown (should-fix 2): a null total means the
 * read hit the cap, so identities are absent and "not grown" cannot be proven. */
export function unknownDestructionKey(after: DestructionSet): string | null {
	for (const key of DESTRUCTION_COUNTS) if (key !== "stars" && key !== "watchers" && after[key] === null) return key;
	for (const key of ["repo", "environment", "dependabot", "codespaces"] as const) if (after.secrets[key] === null) return `secrets.${key}`;
	return null;
}

/** The first field the read left unknown, with why: `<why> — <key> is unknown`, or null when
 * everything is known. It looks at the null counts and at `unread`, so a missing `wiki` or
 * `pages` flag counts too. A null with no recorded reason (a fixture's bare null) reads as
 * the walk cap, the wording it always had. Stars and watchers are shown only. */
export function unknownDestructionText(set: DestructionSet): string | null {
	const key = unknownDestructionKey(set) ?? Object.keys(set.unread ?? {}).find((k) => k !== "stars" && k !== "watchers") ?? null;
	if (key === null) return null;
	return `${set.unread?.[key] ?? "hit the walk cap"} — ${key} is unknown`;
}

/** A set with its packages left out: after the confirmed delete nothing of theirs is left to lose, and a draw judges
 * everything else first. */
export function withoutPackages(set: DestructionSet): DestructionSet {
	const { linked: ___linked, unread, ...rest } = set;
	const { packages: ___why, ...others } = unread ?? {};
	return { ...rest, packages: 0, ...(unread ? { unread: others } : {}) };
}

/** A package that an approval doesn't cover, with the versions approved where it is in the approval. */
export type NewPackage = LinkedPackage & { approved?: number };

/** The packages of `now` that `approved` doesn't cover: a new id (also under an old name), or more versions where
 * both sides count them. A rename isn't new. An approval without the list covers none; a read without it has a null
 * count, which the counts judge. */
export function newPackages(approved: DestructionSet["linked"], now: DestructionSet["linked"]): NewPackage[] {
	const known = new Map((approved?.packages ?? []).map((p) => [p.id, p]));
	return (now?.packages ?? []).flatMap((p): NewPackage[] => {
		const before = known.get(p.id);
		if (!before) return [p];
		return before.versions !== undefined && p.versions !== undefined && p.versions > before.versions
			? [{ ...p, approved: before.versions }]
			: [];
	});
}

/** What a refusal for new packages says, naming each. */
export const newPackagesText = (grown: readonly NewPackage[]): string =>
	grown
		.map((p) => {
			const named = `${p.type} package ${packageList([p.name])}`;
			return p.approved === undefined
				? `${named} isn't in the approval`
				: `${named} has ${p.versions} versions, the approval says ${p.approved}`;
		})
		.join("; ");

/** The end of a refusal for growth: the packages the approval doesn't cover, by name, or nothing. */
export function grownPackagesText(approved: DestructionSet | undefined, now: DestructionSet): string {
	const grown = newPackages(approved?.linked, now.linked);
	return grown.length > 0 ? `: ${newPackagesText(grown)}` : "";
}

/** Which fields grew, and which the read left unknown now: those are not compared. */
export function grownFields(before: DestructionSet, after: DestructionSet): { grew: string[]; unknown: string[] } {
	const grew: string[] = [];
	const unknown: string[] = [];
	const count = (name: string, a: number | null, b: number | null): void => {
		const answer = covers(a, b);
		if (answer === "unread") unknown.push(name);
		else if (answer === "no") grew.push(name);
	};
	for (const key of DESTRUCTION_COUNTS) {
		// Stars and watchers are shown only. The listed packages are compared one by one.
		if (key === "stars" || key === "watchers" || (key === "packages" && after.linked)) continue;
		count(key, before[key], after[key]);
	}
	// An approval without the list covers nothing of a read one.
	if (after.linked && (!before.linked || newPackages(before.linked, after.linked).length > 0)) grew.push("packages");
	for (const key of DESTRUCTION_FLAGS) if (covers(before[key], after[key]) === "no") grew.push(key);
	for (const key of keysOf(before.secrets)) count(`secrets.${key}`, before.secrets[key], after.secrets[key]);
	// Environment secret identities are `<environment>/<name>`, and a secret name never
	// holds a "/". A recorded entry without one is a bare name from state saved by an older
	// version: it cannot be compared with the live entries, so it never passes as unchanged
	// and the reservation must be made again.
	if (before.identities?.secrets?.environment?.some((id) => !id.includes("/"))) grew.push("secrets.environment");
	// A release can turn immutable under the same id. Unreadable stops are a failed read, not growth. A set
	// saved without stops is compared without them: an update restarts the broker, which ends its codes.
	const approved = before.stops?.immutable;
	if (approved && after.stops && covers(approved, after.stops.immutable) === "no") grew.push("stops");
	// The identity check (§3c): an entry holding an identity that wasn't recorded is
	// growth, even at the same count. Stars and watchers have no identity list at all.
	if (after.identities) {
		const beforeIds = before.identities;
		const live = after.identities;
		const check = (beforeList: string[] | undefined, liveList: string[] | undefined): boolean =>
			liveList !== undefined && covers(beforeList ?? [], liveList) === "no";
		if (check(beforeIds?.forks, live.forks)) grew.push("forks");
		if (check(beforeIds?.releases, live.releases)) grew.push("releases");
		if (check(beforeIds?.deployKeys, live.deployKeys)) grew.push("deployKeys");
		if (check(beforeIds?.securityAdvisories, live.securityAdvisories)) grew.push("securityAdvisories");
		for (const secretKey of ["repo", "environment", "dependabot", "codespaces"] as const)
			if (check(beforeIds?.secrets?.[secretKey], live.secrets?.[secretKey])) grew.push(`secrets.${secretKey}`);
	}
	return { grew: [...new Set(grew)], unknown };
}

/** Whether anything grew, a field known before and unknown now included. */
export function destructionGrown(before: DestructionSet, after: DestructionSet): boolean {
	const { grew, unknown } = grownFields(before, after);
	const known = (name: string): boolean => {
		const [group, key] = name.split(".");
		if (group === "secrets") return keysOf(before.secrets).some((k) => k === key && before.secrets[k] !== null);
		return DESTRUCTION_COUNTS.some((k) => k === name && before[k] !== null);
	};
	return grew.length > 0 || unknown.some(known);
}

export { PACKAGE_NAME_RE, SESSION_RE, isPackageName };

/** What stood on an original number: an issue of this chain, a pull request of the snapshot's list, or neither (a
 * deleted issue's number, and every other number when the snapshot has no list). */
export function numberKind(chain: ChainRecord, original: number): "issue" | "pull" | "gap" {
	if (Object.values(chain.movedOut).some((m) => m.originalNumber === original)) return "issue";
	return chain.snapshot?.pulls?.[String(original)] !== undefined ? "pull" : "gap";
}

/** The highest number the walk has to fill. */
export function walkBound(chain: ChainRecord): number {
	return Math.max(chain.maxNumber, 0, ...Object.values(chain.movedOut).map((m) => m.originalNumber)) + chain.offset;
}

/** The pull requests whose notice is not closed yet, by original number. */
export function openNotices(chain: ChainRecord): string[] {
	return Object.entries(chain.pulls ?? {})
		.filter(([, notice]) => !notice.closed && !notice.gone)
		.map(([number]) => number);
}

/** The intent, when it is one that leaves an issue standing in for a number: a placeholder or a notice. */
export function standIn(intent: string | undefined): "placeholder" | "pull" | undefined {
	return intent === "placeholder" || intent === "pull" ? intent : undefined;
}

/** The chain with the issue that now holds `original`'s number: a notice is kept, a placeholder is deleted later. */
export function recordStandIn(
	chain: ChainRecord,
	intent: "placeholder" | "pull",
	original: number,
	nodeId: string,
	landed: number
): ChainRecord {
	if (intent === "placeholder") return { ...chain, placeholders: [...chain.placeholders, nodeId] };
	return { ...chain, pulls: { ...chain.pulls, [String(original)]: { nodeId, number: landed, closed: false } } };
}

/** The chain with a newly taken snapshot. A pull request or issue opened since the open raises the highest number the
 * walk has to fill, which is never lowered. */
export function withSnapshot(chain: ChainRecord, snapshot: ChainSnapshot): ChainRecord {
	const listed = [...Object.keys(snapshot.pulls ?? {}), ...Object.keys(snapshot.issueState)].map(Number);
	return { ...chain, snapshot, maxNumber: listed.reduce((a, b) => (b > a ? b : a), chain.maxNumber) };
}

/** Why the delete can't go on with these pull requests: `count` is GitHub's, `live` the list read now. */
export function pullListRefusal(chain: ChainRecord | undefined, count: number, live: Record<string, PullState>): string | undefined {
	const numbers = Object.keys(live);
	if (numbers.length < count)
		return `the list of pull requests gave ${numbers.length} of the ${count} GitHub counts, so it can't be relied on`;
	if (numbers.length === 0) return undefined;
	const listed = chain?.snapshot?.pulls;
	if (!listed) return "the snapshot has no list of the pull requests — take settings_snapshot again, then reserve again";
	const unlisted = numbers.filter((n) => listed[n] === undefined);
	if (unlisted.length === 0) return undefined;
	return `the snapshot doesn't list pull request(s) ${unlisted.join(", ")} — take settings_snapshot again, then reserve again`;
}

/** The numbers of the open pull requests, in order. */
export const openPulls = (live: Record<string, PullState>): number[] =>
	Object.keys(live)
		.filter((n) => live[n] === "open")
		.map(Number)
		.sort((a, b) => a - b);

/** The delete's word about the pull requests, checked against GitHub's count. The file behind it can't be checked. */
export function pullsWord(word: unknown, count: number, live: Record<string, PullState>): { refusal: string } | { pulls?: PullsWord } {
	const saved = typeof word === "object" && word !== null && "saved" in word ? word.saved : undefined;
	if (count === 0 && word === undefined) return {};
	if (saved !== count)
		return {
			refusal: `"pulls" must be { saved: ${count} }: the repo has ${count} pull request(s) and their texts go with it. Save them first, then say how many`
		};
	const open = openPulls(live);
	return count === 0 ? {} : { pulls: { saved: count, open } };
}

/** What the approval says about the pull requests, for a single delete and a batch item alike. */
export function pullsLine(pulls: PullsWord | undefined): string {
	if (!pulls) return "";
	const line = ` Pull requests: ${pulls.saved} closed notice issue(s) will take their numbers, and their texts are not brought back. The agent says it saved all ${pulls.saved}; the broker can't check that.`;
	if (pulls.open.length === 0) return line;
	return `${line} Do first: pull request(s) ${pulls.open.join(", ")} still open — none can be merged after the delete, and an author would have to open a new one. Merge or close them first.`;
}

/** The notice's fixed title and text. Nothing of the pull request goes into it but its number and whether it was merged. */
export function noticeText(original: number, state: PullState | undefined): { title: string; body: string } {
	return {
		title: `Pull request ${original} (text not brought back)`,
		body: `This number belonged to a pull request${state === "merged" ? ", merged" : ""}. Its text was not brought back after a history cleanup.`
	};
}

/**
 * Whether the walk is done (design #291 §4c, the walked definition): every number up to
 * the highest the chain must preserve is consumed, every moved-out node is transferred
 * back or rebuilt (pending or done), no placeholder remains, and every notice is closed
 * or gone. Shared by the service's
 * walk writes and the CLI's resume, which must reach walked the same way.
 */
export function walkComplete(chain: ChainRecord): boolean {
	if (chain.nextNumber <= walkBound(chain)) return false;
	if (chain.placeholders.length > 0 || openNotices(chain).length > 0) return false;
	return Object.values(chain.movedOut).every((m) => m.resolution !== "in-holding");
}

/** The batched reservation grant's helpers (design §3c), pure like the rest of this
 * module: the fixed expiry, the live check, and the reserve result's rendering. */

/** A grant's fixed expiry (§3c): approval + `scrub.batchGrantSeconds`, never extended. */
export function grantExpiry(approvalMs: number, limits: { batchGrantSeconds: number }): number {
	return approvalMs + limits.batchGrantSeconds * 1000;
}

/** Whether a grant is live (§3c): not revoked, and unexpired against the given clock. */
export function grantLive(grant: { revoked?: string; expiresAt: string }, nowMs: number): boolean {
	if (grant.revoked !== undefined) return false;
	return Date.parse(grant.expiresAt) > nowMs;
}

/** What a delete's approval says about npm provenance (#378): only the root package is looked up. */
const rootProvenance = (attested: boolean | undefined, note: string | undefined): string =>
	`root package's npm provenance: ${attested ? "attested" : "none"}${note ? ` [${note}]` : ""}`;
const ROOT_ONLY = "Only the package in the root package.json was checked. Every other package this repo publishes has to be in npm_ack.";

/** A delete's words where old discussions may not show (#484). */
const discussionsState = (hidden: "off" | "unknown"): string => (hidden === "off" ? "off" : "off or unknown");
const discussionsLine = (hidden: "off" | "unknown"): string =>
	`Discussions is ${discussionsState(hidden)}, so old discussions may not show here and would be lost. Turn it on to check.`;

/** The batch reserve result's first lines (design §3c, the user's view): the step, the
 * count and the instruction first, then every repo line, then the end marker. */
export function batchResultLines(args: {
	step: string;
	items: Array<{ name: string; id: number }>;
	session: string;
	connectionId: string;
	reservationId: string;
	expiresAt: string;
	/** scrub.batchGrantSeconds: the grant window the approved code buys. */
	grantSeconds: number;
	perItem: (index: number) => string;
	/** Lines under a repo's own line. */
	under?: (index: number) => string[];
	/** Said once, after the repo lines. */
	notes?: string[];
	/** The list's part for all repos, after their lines. */
	common?: string[];
}): string[] {
	const n = args.items.length;
	const verb =
		args.step === "open" ? "opens a first scrub session on" : args.step === "delete" ? "DELETES" : "acknowledges broken npm provenance for";
	// The grant window is honest (BR review item 5): the reservation expires when its
	// code must be given, but the GRANT runs for the batch window AFTER that code is
	// spent — never label the reservation's 15 minutes as the grant's expiry.
	const grantFor = durationText(args.grantSeconds);
	// The grant starts when the code is spent. If that is before the reservation's expiry
	// (printed earlier in the same line), the approval ends no later than the expiry plus
	// the window; the text says "if", because a code given later starts a later window.
	const grantEnd = pacificStamp(new Date(Date.parse(args.expiresAt) + args.grantSeconds * 1000).toISOString());
	const lines = [
		`SCRUB BATCH ${args.step.toUpperCase()} — ${n} repos — reservation ${args.reservationId} — session ${args.session} (self-reported), connection ${args.connectionId}`,
		`Give ONE code from the gh-broker SCRUB entry, only in reply to this call, before ${pacificStamp(args.expiresAt)}, and only after reading all ${n} repo lines below. This one code ${verb} every listed repo, with no further code, for ${grantFor} after this code is spent (the grant cannot be extended). Latest end if the code is given before the expiry above: ${grantEnd}.`
	];
	if (args.step === "open") lines.push("point of no return: the first issue transfer out. Abort renumbers returned issues.");
	if (args.step === "delete") lines.push("Each delete still runs only once that repo's scrub has reached moved-out with zero issues.");
	args.items.forEach((item, i) => lines.push(`${i + 1}. ${item.name} (id ${item.id})${args.perItem(i)}`, ...(args.under?.(i) ?? [])));
	lines.push(...(args.common ?? []).map(escapeText));
	if (args.step === "delete") lines.push(ROOT_ONLY);
	lines.push(...(args.notes ?? []));
	lines.push(`END OF LIST (${n} repos)`);
	return lines;
}

/** A duration as the person reads it: whole hours as "24 h", otherwise hours, minutes and seconds ("1 h 30 min", "20 min", "45 s"). */
export function durationText(totalSeconds: number): string {
	const total = Math.max(0, Math.round(totalSeconds));
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = total % 60;
	const parts: string[] = [];
	if (hours > 0) parts.push(`${hours} h`);
	if (minutes > 0) parts.push(`${minutes} min`);
	if (seconds > 0 || parts.length === 0) parts.push(`${seconds} s`);
	return parts.join(" ");
}

/** The label for a destruction field (every field has one). */
function label(key: string): string {
	return DESTRUCTION_LABELS[key] ?? key;
}

/** What a delete of the repo does to a package of this type, and what brings it back. */
export function packageFate(type: string): string {
	if (type === "container" || type === "docker") return "may be deleted with the repo, plan to push it again";
	if (type === "maven") return "may be deleted with the repo, plan to publish it again";
	return "stays, loses its link to the repo";
}

const SIX_TYPES = "Looked in GitHub's lists of all six types";
const NOT_RULED_OUT =
	"Not ruled out: an image that GitHub's list leaves out and whose name wasn't looked up, or that is published after this approval; packages of another account.";

/** Whether a looked-up name and a package are the same one. One image can be listed as `docker` and as `container`,
 * and only one of the two is kept. */
const sameName = (looked: LookedName, found: LinkedPackage): boolean => {
	const kind = (type: string): string => (type === "docker" ? "container" : type);
	return kind(looked.type) === kind(found.type) && sentName(looked.type, looked.name) === sentName(looked.type, found.name);
};

/** A looked-up name, with where it came from and what it isn't, in brackets. */
function lookedText(looked: LookedName): string {
	const { from, link } = looked;
	const notes = [
		...(from.by === "agent" ? ["named by the agent"] : []),
		...(from.source === "file" || from.source === "run" ? [`${packageList([from.file])} line ${from.line}`] : []),
		...(link === "elsewhere" ? ["exists, not linked to this repo"] : [])
	];
	return notes.length > 0 ? `${packageList([looked.name])} (${notes.join("; ")})` : packageList([looked.name]);
}

/** The packages of a delete as the person reads them. Nothing is cut. In a batch, what holds for every repo is left
 * to {@link batchPackagesNotes}. */
export function packagesText(linked: LinkedPackages, opts: { batch?: boolean } = {}): string {
	const { packages, looked, gaps = [] } = linked;
	const agents = (p: LinkedPackage): boolean => looked.some((n) => n.from.by === "agent" && sameName(n, p));
	const found = packages.map((p) => {
		const facts = [
			...(p.versions === undefined ? [] : [`${p.versions} ${p.versions === 1 ? "version" : "versions"}`]),
			p.visibility,
			...(agents(p) ? ["named by the agent"] : [])
		];
		return `${p.type} ${packageList([p.name])} (${facts.join(", ")}), ${packageFate(p.type)}`;
	});
	const parts: string[] = [];
	if (gaps.length > 0) parts.push(`Packages not read completely: ${gaps.map(escapeText).join("; ")}.`);
	if (found.length > 0) parts.push(`Packages found: ${found.join("; ")}.`);
	else parts.push(gaps.length > 0 ? "None found where it could look." : "No packages found.");
	// A name of the agent's that nothing bears is told apart; one found here stands with the packages.
	const unfound = (n: LookedName): boolean => n.from.by === "agent" && !n.link && !packages.some((p) => sameName(n, p));
	const names = [...new Set(looked.filter((n) => n.from.by !== "agent" || n.link === "elsewhere").map(lookedText))].join(", ");
	if (opts.batch) {
		if (names) parts.push(`Looked up by name: ${names}.`);
	} else parts.push(NOT_RULED_OUT, names ? `${SIX_TYPES}, and by name for ${names}.` : `${SIX_TYPES}.`);
	const missed = looked.filter(unfound).map((n) => `${packageList([n.name])} (${n.from.source})`);
	if (missed.length > 0) parts.push(`Named by the agent and not found: ${missed.join(", ")}.`);
	return parts.join(" ");
}

/** What stands once below a batch's list, when any of its repos has its packages listed. */
export const batchPackagesNotes = (sets: ReadonlyArray<DestructionSet | undefined>): string[] =>
	sets.some((set) => set?.linked) ? [NOT_RULED_OUT, `${SIX_TYPES}.`] : [];

/** The packages texts that stand in the lines of an approval over these sets, for the limit on its length. */
export const packagesTexts = (sets: ReadonlyArray<DestructionSet>, opts: { batch?: boolean } = {}): string[] =>
	sets.flatMap((set) => (set.linked ? [packagesText(set.linked, opts)] : []));

/** The destruction-set summary line (design #291 §3b, R1): the counts read, and the rest marked. A set with its
 * packages listed names them at the end and gives no count of them. */
export function destructionSummary(set: DestructionSet, opts: { batch?: boolean } = {}): string {
	const parts: string[] = [];
	for (const key of DESTRUCTION_COUNTS) {
		const n = set[key];
		if (n === null || (key === "packages" && set.linked)) continue;
		const hidden = key === "forks" ? (set.hidden?.forks ?? 0) : 0;
		parts.push(
			hidden > 0
				? `${n} ${label(key)} (GitHub counts ${n + hidden}; ${hidden} ${hidden === 1 ? "is" : "are"} not visible to the scrub credential)`
				: `${n} ${label(key)}`
		);
	}
	for (const key of keysOf(set.secrets)) {
		const n = set.secrets[key];
		if (n === null) continue;
		parts.push(`${n} ${label(`secrets.${key}`)}`);
	}
	const flags = DESTRUCTION_FLAGS.map((key) => `${label(key)} ${set[key] ? "will be lost" : "none"}`).join(", ");
	const unread: string[] = [];
	for (const key of DESTRUCTION_COUNTS) if (set[key] === null) unread.push(label(key));
	for (const key of keysOf(set.secrets)) if (set.secrets[key] === null) unread.push(label(`secrets.${key}`));
	const read = parts.length > 0 ? parts.join(", ") : "nothing counted";
	const marked = unread.length > 0 ? ` Not yet read: ${unread.join(", ")}.` : "";
	const tags = set.stops?.immutable ?? [];
	const packages = set.linked ? ` ${packagesText(set.linked, opts)}` : "";
	return `Lost if the repo is deleted: ${read}; ${flags}.${marked}${tags.length > 0 ? ` ${immutableTagsText(tags)}` : ""}${packages}`;
}

/** A name in quotes, with every control, line-separator and bidirectional character written as \uXXXX. */
function quoteName(name: string): string {
	return escapeText(JSON.stringify(name));
}

/**
 * An npm_ack package list as shown to the user, by the batch lines and the single reserve's
 * summary. Reserve refuses an empty list and a name off npm's grammar, so both cases below
 * are a defensive fallback for a record that did not come through reserve (the store is
 * read from disk). A name off the grammar is shown quoted with control, line-separator and
 * bidirectional characters escaped, so it cannot end the line or start a fake one.
 */
export function packageList(packages: string[] | undefined): string {
	if (!packages || packages.length === 0) return "none";
	// A package really called "none" must not read as the empty list.
	return packages.map((p) => (isPackageName(p) && p !== "none" ? p : quoteName(p))).join(", ");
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

const PACIFIC_DAY = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Los_Angeles",
	month: "short",
	day: "numeric",
	year: "numeric"
});

/** The day alone, in Pacific time. */
export function pacificDate(iso: string): string {
	return PACIFIC_DAY.format(new Date(iso));
}

/** A connection id's displayable short form — never the id itself (design #291 §3b). */
export function shortConnection(connectionId: string): string {
	return connectionId.slice(0, 4);
}

/** What the delete's reserve says of environments that will wait (#397); empty when none will. */
function waitingSentence(names: string[]): string {
	return names.length === 0
		? ""
		: ` The new repo starts private. Environment(s) ${names.map(escapeText).join(", ")} get their protection back only once you make it public, and Actions stay off until then.`;
}

const NO_WAY_BACK = "no way back";

/** What the repo being public costs `abort`: nothing for a private repo or none at the name, and `undefined`, not known,
 * for a repo GitHub doesn't say is either. */
function abortCost(identity: { private?: boolean; fork?: boolean } | undefined): string[] | undefined {
	if (identity && identity.private === undefined) return undefined;
	if (identity?.private !== false) return [];
	return identity.fork ? [NO_WAY_BACK] : ["stars and watchers", "public forks", "by hand"];
}

/** What an approval's sentences are made of, as far as it was read: a part that wasn't is left out of the facts. */
export type SaidInput = {
	/** An open: the live repo, `undefined` when there is none at the name. `silent`: the text says nothing of `abort`. */
	open?: { identity: { private?: boolean; fork?: boolean } | undefined; stands?: Stands | undefined; silent?: boolean };
	delete?: {
		npm: { attested: boolean; note?: string | undefined };
		pulls: number[];
		waits: string[] | undefined;
		list: string[] | undefined;
		chain: ChainRecord | undefined;
	};
};

/** The facts behind an approval's sentences, saved with it and worked out again when its code is about to count. */
export function saidOf({ open, delete: del }: SaidInput): Partial<Said> {
	const abort = open && !open.silent ? abortCost(open.identity) : undefined;
	return {
		...(abort ? { abort } : {}),
		...(open?.stands ? { stands: open.stands } : {}),
		...(del
			? {
					npm: [...(del.npm.attested ? ["attested"] : []), ...(del.npm.note ? [del.npm.note] : [])],
					pulls: del.pulls,
					...(del.waits ? { waits: del.waits } : {}),
					...(del.list ? { list: del.list } : {}),
					locks: lockedAgain(del.chain)
				}
			: {})
	};
}

const MADE_PRIVATE =
	" This repo is public. When its session opens, the broker makes it private, before any issue moves. Its stars and watchers are gone for good then, its public forks are cut off from it and stay public, and its website goes offline. If the website has a domain of its own, remove the domain's DNS entry first, or somebody else can claim it. If somebody makes it public during the scrub, the broker makes it private again. It becomes public again only with an approval of its own.";

/** What an opening's approval says the broker does to keep the original private; nothing for a repo GitHub doesn't say
 * is public or private. `may`: whether the scrub token may change that, `undefined` when it couldn't be read. Every place
 * that prints it has the original: another repo at the name is refused before.
 */
export function publicNote(identity: { private?: boolean; fork?: boolean } | undefined, may: boolean | undefined = true): string {
	if (identity?.private === true) return " If somebody makes it public during the scrub, the broker makes it private again.";
	if (identity?.private !== false) return "";
	// Only a scrub begun before public forks were refused gets here with one.
	if (identity.fork)
		return " This repo is a public fork, which can't be made private: once an issue is moved out, abort can't bring it back.";
	const doubt =
		may === false
			? " As things stand the scrub token may not do that (the organization lets only its owners), so GitHub will refuse."
			: " Whether the scrub token may do that couldn't be read.";
	return may === true
		? MADE_PRIVATE
		: `${MADE_PRIVATE}${doubt} If GitHub refuses, no issue moves while the repo is public, and if none has moved yet, the scrub of this repo ends.`;
}

const BLOCKS = ["settled", "words", "head", "first", "lost", "byHand", "unknown", "back", "none", "onlyPublic", "onlyPrivate"] as const;
export type Blocks = Partial<Record<(typeof BLOCKS)[number], string[]>>;
const BLOCK_CHARS = 40_000;

/** The lines of each approval text's blocks, in their one order, each escaped. Past the limit for all of them
 * together, with what else `counted` puts into the lines, nothing is reserved: nothing is ever cut. */
export function blockLines(blocks: Blocks[], counted: readonly string[] = []): string[][] {
	const lines = blocks.map((b) => BLOCKS.flatMap((name) => (b[name] ?? []).map(escapeText)));
	const size = [...lines.flat(), ...counted].reduce((sum, line) => sum + line.length, 0);
	if (size > BLOCK_CHARS)
		throw new Error(
			`The approval would need ${size.toLocaleString("en-US")} characters, and ${BLOCK_CHARS.toLocaleString("en-US")} is the most that stays readable. Nothing was reserved.`
		);
	return lines;
}

/** The reserve result (design #291 §3b, R1): the three first lines, then the detail. */
export function reserveResult(input: {
	reservation: ScrubReservation;
	identity: { id: number; fullName: string; private?: boolean; fork?: boolean };
	/** For an open: whether the token may make the repo private, `undefined` when that couldn't be read. */
	may?: boolean | undefined;
	/** A batch open's {@link publicNote} per item, by index. */
	notes?: string[] | undefined;
	budgets?: Record<string, number>;
	chainPhase?: string;
	/** A further session's own text, with the chain's original repo id. */
	further?: { oldId: number; phase: string; matter: string; rest: string[]; workflows?: string[] } | undefined;
	/** scrub.batchGrantSeconds, for the batch grant window's honest rendering. */
	grantSeconds?: number;
	/** The environments of one repo, by its id, that will wait for the new repo to be public. */
	waits?: (repoId: number) => string[] | undefined;
	/** Each item's {@link recordedFor}, by index; a single approval's are the first. */
	recorded?: string[][] | undefined;
	/** Each item's further lines, by index; a single approval's are the first. */
	blocks?: Blocks[] | undefined;
	/** A batch's lines for all its repos. */
	common?: string[] | undefined;
	/** The names the text only counts, for the detail. */
	comesBack?: unknown;
}): { summary: string[]; detail: Record<string, unknown> } {
	const { reservation, identity } = input;
	const blocks = blockLines(input.blocks ?? []);
	const detail: Record<string, unknown> = {
		kind: reservation.kind,
		reservation: { id: reservation.id, createdAt: reservation.createdAt, expiresAt: reservation.expiresAt },
		session: reservation.session,
		...(input.comesBack ? { comesBack: input.comesBack } : {})
	};
	if (reservation.kind === "batch") {
		// The batch reserve result (§3c): the step, the count and the instruction first,
		// then every repo line (the broker-read canonical name and id), then the end marker.
		const items = reservation.items;
		const perItem = (i: number): string => {
			const item = items[i];
			if (!item) return " — (item missing)"; // unreachable: batchResultLines numbers 1..items.length
			if (reservation.step === "open")
				return ` — ${item.budgets ? `${Object.values(item.budgets).reduce((a, b) => a + b, 0)} ops, ~${item.sessionLengthSeconds ?? 0}s — ` : ""}${destructionSummary(item.destructionSet, { batch: true })}${input.notes?.[i] ?? ""}`;
			const lines = input.recorded?.[i] ?? [];
			const recorded = lines.length > 0 ? ` — recorded by root: ${lines.join("; ")}` : "";
			// npm_ack reads no destruction set (the item carries an empty placeholder), so it
			// shows what the ack covers instead: the packages, or plainly that there are none.
			if (reservation.step === "npm_ack") return ` — packages: ${packageList(item.packages)}${recorded}`;
			const counts = destructionSummary(item.destructionSet, { batch: true });
			const off = item.destructionSet.hidden?.discussions;
			const provenance =
				reservation.step === "delete"
					? ` — ${rootProvenance(item.npmProvenance, item.npm?.note)}${off ? ` — Discussions ${discussionsState(off)}` : ""}`
					: "";
			const waiting = reservation.step === "delete" ? waitingSentence(input.waits?.(item.id) ?? []) : "";
			return ` — ${counts}${provenance}${pullsLine(item.pulls)}${waiting}${recorded}`;
		};
		// One sentence for the whole list: the surer word only when every marked repo's flag said off.
		const marked = items.flatMap((i) => i.destructionSet?.hidden?.discussions ?? []);
		const summary = batchResultLines({
			step: reservation.step,
			items: items.map((i) => ({ name: i.name, id: i.id })),
			session: reservation.session,
			connectionId: shortConnection(reservation.connectionId),
			reservationId: reservation.id,
			expiresAt: reservation.expiresAt,
			grantSeconds: input.grantSeconds ?? 0,
			perItem,
			under: (i) => blocks[i] ?? [],
			...(input.common ? { common: input.common } : {}),
			notes: [
				...(reservation.step === "delete" && marked.length > 0
					? [discussionsLine(marked.every((m) => m === "off") ? "off" : "unknown")]
					: []),
				...(reservation.step === "npm_ack" ? [] : batchPackagesNotes(items.map((i) => i.destructionSet)))
			]
		});
		detail.step = reservation.step;
		detail.scrubId = reservation.scrubId;
		// An npm_ack item's destruction set is an unread placeholder: it is not returned.
		const shown = items.map(({ said: ___said, ...rest }) => rest);
		detail.items = reservation.step === "npm_ack" ? shown.map(({ destructionSet: ___unread, ...rest }) => rest) : shown;
		return { summary, detail };
	}
	const kind = reservation.kind.toUpperCase();
	const who = `reservation ${reservation.id} — session ${reservation.session} (self-reported), connection ${shortConnection(reservation.connectionId)}`;
	const further = input.further;
	const line1 = further
		? `SCRUB OPEN, further session: ${identity.fullName} (original id ${further.oldId}), now at "${further.phase}" — ${who}`
		: `SCRUB ${kind} ${identity.fullName} (id ${identity.id}) — ${who}`;
	const openLine =
		reservation.kind === "open"
			? " point of no return: the first issue transfer out. Abort renumbers returned issues." +
				publicNote(identity, "may" in input ? input.may : true)
			: "";
	const acked =
		reservation.kind === "npm_ack"
			? `npm packages acknowledged (${reservation.packages.length}): ${packageList(reservation.packages)}. `
			: "";
	// A further session of a repo still to be deleted isn't refused for stops it couldn't read.
	const unchecked =
		reservation.kind === "open" && reservation.continuation && reservation.destructionSet.gap && identity.id === reservation.repoId
			? " Whether it is archived, its object format and its immutable releases couldn't be read now; the delete checks again."
			: "";
	const waiting = reservation.kind === "delete" ? waitingSentence(input.waits?.(identity.id) ?? []) : "";
	const pulls = reservation.kind === "delete" ? pullsLine(reservation.pulls) : "";
	const line2 = `${acked}${destructionSummary(reservation.destructionSet)}${unchecked}${openLine}${pulls}${waiting}`;
	const line3 = `Give ONE code from the gh-broker SCRUB authenticator entry, only in reply to this call, before ${pacificStamp(reservation.expiresAt)}${input.blocks?.[0]?.head ? ", and only after reading the list below" : ""}.`;
	detail.repo = identity.fullName;
	detail.repoId = identity.id;
	detail.destructionSet = reservation.destructionSet;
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
		if (reservation.npm) detail.npm = { note: reservation.npm.note };
	}
	if (reservation.kind === "npm_ack") {
		detail.packages = [...reservation.packages];
	}
	// The text names three workflows at most; all of them are here.
	if (further?.workflows?.length) detail.workflows = further.workflows;
	const off = reservation.kind === "delete" ? reservation.destructionSet.hidden?.discussions : undefined;
	const deletion =
		reservation.kind === "delete"
			? [rootProvenance(reservation.npmProvenance, reservation.npm?.note), ROOT_ONLY, ...(off ? [discussionsLine(off)] : [])]
			: [];
	// A further session's text says where the scrub stands instead of what deleting the repo loses. What a delete it
	// leads to has to accept, and what couldn't be looked at, are said all the same (#385).
	const tags = reservation.destructionSet.stops?.immutable ?? [];
	const stops = [
		...(tags.length > 0 && identity.id === reservation.repoId ? [immutableTagsText(tags)] : []),
		...(unchecked ? [unchecked.trim()] : [])
	];
	const summary = further
		? [line1, further.matter, `${line3.slice(0, -1)}, and only after reading the lines below.`, ...further.rest, ...stops]
		: [line1, line2, line3];
	// What root recorded comes last.
	const first = input.recorded?.[0] ?? [];
	const recorded = first.length > 0 ? [`Recorded by root in ${identity.fullName}:`, ...first] : [];
	// Root's two delete lines go with what is lost, after what is settled and the words.
	const own = blocks[0] ?? [];
	const lead = (input.blocks?.[0]?.settled?.length ?? 0) + (input.blocks?.[0]?.words?.length ?? 0);
	const end = own.length > 0 ? ["END OF LIST"] : [];
	return { summary: [...summary, ...own.slice(0, lead), ...deletion, ...own.slice(lead), ...recorded, ...end], detail };
}
