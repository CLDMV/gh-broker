/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/moves.ts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A move of an issue that GitHub has not confirmed (#383). The broker looks whether the request
 * happened, and only if it did not asks again, until the move is confirmed. Passing time is never
 * taken as proof. Every action and every root command that depends on where an issue is asks here:
 * `openMoves` says which moves are open, `lookAt` where the issue is, `confirmMove` when a request
 * goes out, `settleMoves` does the three for what is open, and `recordArrival` is what an arrival
 * writes.
 */

import { couldBeFrom, SearchCantTell, sourcePlace, theTransferred, type ListedIssue, type ScrubGithub } from "./github.ts";
import { errMessage } from "./narrow.ts";
import {
	issuesInHolding,
	issueList,
	landedDebts,
	mayBeOf,
	heldAt,
	pendingAt,
	recordedNodes,
	recordSecond,
	retireWay,
	rivalChains,
	claimStale,
	chainOver,
	endChainAt
} from "./reservations.ts";
import { escapeText, sentence } from "../escape-text.ts";
import { shellQuote } from "../shell-quote.ts";
import type { ChainRecord, HaltRecord, ScrubState } from "./types.ts";

export type MovedRecord = ChainRecord["movedOut"][string];

/** The pauses before the looks after the first and the second request of a call. */
export const LOOK_AFTER_MS = [5_000, 15_000] as const;

export interface OpenMove {
	/** The record's key in `movedOut`. */
	key: string;
	/** The id the request is sent with. */
	nodeId: string;
	record: MovedRecord;
	/** `holding`: out of the old repo. `back`: to the old repo before the delete, to the new one after it. */
	to: "holding" | "back";
	/** When the request was saved; the time of the claim for a claim with no entry. Only shown and used for order. */
	at: string | undefined;
}

/**
 * The moves of the chain that are not confirmed, oldest first. Out: a `pending:` record. Back: a record in
 * holding with a `transfers` entry, or whose number a claim of a call that is gone still holds. `retry` alone
 * opens nothing, and no time closes one.
 */
export function openMoves(chain: ChainRecord, now: number): OpenMove[] {
	const claim = chain.claim?.intent === "transfer-back" && claimStale(chain.claim, now) ? chain.claim : undefined;
	const found: OpenMove[] = [];
	for (const [key, record] of Object.entries(chain.movedOut)) {
		if (record.resolution !== "in-holding") continue;
		const pending = key.startsWith("pending:");
		const nodeId = pending ? key.slice("pending:".length) : key;
		const sent = chain.transfers?.[nodeId];
		if (pending) found.push({ key, nodeId, record, to: "holding", at: sent });
		else {
			const claimed = claim && claim.number - chain.offset === record.originalNumber ? claim.at : undefined;
			const at = sent ?? claimed;
			if (at !== undefined) found.push({ key, nodeId, record, to: "back", at });
		}
	}
	const time = (move: OpenMove): number => (move.at === undefined ? 0 : Date.parse(move.at));
	return found.sort((a, b) => time(a) - time(b));
}

/** The chain without the entry of a move. */
export function withoutTransfer(chain: ChainRecord, nodeId: string, previous?: string): ChainRecord {
	const rest = { ...chain.transfers };
	if (previous === undefined) delete rest[nodeId];
	else rest[nodeId] = previous;
	const { transfers: _old, ...base } = chain;
	return Object.keys(rest).length > 0 ? { ...base, transfers: rest } : base;
}

/** The chain with the entry of a move, saved before the request goes out, and the entry it replaced. */
export function withTransfer(chain: ChainRecord, nodeId: string, at: string): { chain: ChainRecord; previous: string | undefined } {
	return { chain: { ...chain, transfers: { ...chain.transfers, [nodeId]: at } }, previous: chain.transfers?.[nodeId] };
}

/** The `landedNode` of a record or a halt, where the issue's new id is known. */
export const landedAs = (node: string | undefined): { landedNode?: string } => (node === undefined ? {} : { landedNode: node });

export interface MovedNode {
	nodeId?: string;
	number: number;
}

/** Records whose issues a look found at their destination. More than one can't be matched one by one. */
export interface Arrival {
	to: "holding" | "back";
	keys: string[];
	nodes: MovedNode[];
	/** Found by the search of the holding repo rather than by the record's own id. */
	searched?: boolean;
}

export type Seen =
	| ({ is: "arrived" } & Arrival)
	/** Still where the request would take it from. */
	| { is: "there"; number: number }
	/** Can't tell. `apart` is set where only a person or root can get on; `unread` where GitHub didn't answer the search. */
	| { is: "unknown"; why: string; apart?: boolean; unread?: string }
	| { is: "unreachable"; error: unknown };

export type MoveReads = Pick<ScrubGithub, "issueNodeById" | "findTransferredIssue" | "issuesAt" | "issueAt">;

export interface LookContext {
	reads: MoveReads;
	scrubId: string;
	chain: ChainRecord;
	/** The state as it is now: the searches leave out what is recorded. */
	state: () => ScrubState;
	holdingId: () => number;
	/** What the holding repo lists as created in that second. */
	holdingIssuesAt: (createdAt: string) => Promise<ListedIssue[]>;
}

/** The id of the repo a move back goes to. */
export function backRepoId(chain: ChainRecord): number {
	if (chain.delete.confirmed === null) return chain.oldId;
	if (chain.newId === null) throw new Error(`${chain.oldName} is deleted and has no new repo`);
	return chain.newId;
}

type ById = Seen | { is: "lost" };

const rootResolve = (chain: ChainRecord, nodeId: string): string =>
	`sudo gh-broker scrub resolve ${shellQuote(chain.oldName)} ${shellQuote(nodeId)}`;

/**
 * What a read by the issue's id says. The old repo under the recorded number is also the state from before the
 * issue was moved out, so it never shows a move back that has arrived: it can be an old read.
 */
export async function lookById(ctx: LookContext, move: Omit<OpenMove, "at">): Promise<ById> {
	const { chain } = ctx;
	const { record, nodeId, key } = move;
	const n = record.originalNumber;
	try {
		const node = await ctx.reads.issueNodeById(nodeId);
		const place = await sourcePlace(node, { oldId: chain.oldId, number: n }, async () => ctx.holdingId());
		if (place.at === "unfound") return { is: "lost" };
		const arrived = (): Seen => ({
			is: "arrived",
			to: move.to,
			keys: [key],
			nodes: [{ nodeId: place.node.nodeId, number: place.node.number }]
		});
		if (move.to === "holding") {
			if (place.at === "holding") return arrived();
			if (place.at === "old") return { is: "there", number: n };
			// Only a match on the recorded number rules out stale data.
			if (place.at === "renumbered")
				return {
					is: "unknown",
					apart: true,
					why: `the transfer record for issue #${n} (node ${nodeId}) points at a repo-${chain.oldId} issue numbered ${place.node.number}, not the recorded original — the data is stale. The recovery is root's "${rootResolve(chain, nodeId)}"`
				};
			return {
				is: "unknown",
				apart: true,
				why: `the transfer record for issue #${n} (node ${nodeId}) now lives in repo id ${place.node.repoDatabaseId} — not the chain's old repo and not holding. The chain is halted until the record resolves: transfer that issue into the holding repo, then run the action again`
			};
		}
		if (place.at === "holding") {
			// Into the new repo the issue can only land on the next number, which a read by number shows first.
			if (chain.delete.confirmed !== null) {
				const next = await ctx.reads.issueAt(chain.oldName, chain.nextNumber);
				if (next && !next.gone && next.nodeId === nodeId)
					return { is: "arrived", to: "back", keys: [key], nodes: [{ nodeId, number: chain.nextNumber }] };
			}
			return { is: "there", number: place.node.number };
		}
		const destination = backRepoId(chain);
		if (place.node.repoDatabaseId === destination) {
			if (destination === chain.oldId && place.at === "old")
				return {
					is: "unknown",
					why: `GitHub still shows issue #${n} in ${chain.oldName} under its number from before it was moved out, which can be an old read: run it again in a few minutes`
				};
			return arrived();
		}
		return {
			is: "unknown",
			apart: true,
			why:
				place.node.repoDatabaseId === chain.oldId
					? `issue #${n} is shown in the deleted repo of ${chain.oldName}, which can be an old read`
					: `#${n} is in another repo (id ${place.node.repoDatabaseId}): transfer it into the holding repo, then run abort again`
		};
	} catch (error) {
		return { is: "unreachable", error };
	}
}

/** How the lost issues of one second are named. */
export const notFound = (group: ReadonlyArray<[string, MovedRecord]>): string =>
	`${group.map(([, m]) => `#${m.originalNumber}`).join(", ")} ${group.length === 1 ? "is" : "are"} not found by GitHub (deleted, moved, or hidden from the token)`;

/** How many issues one call reads by id, for records the holding repo's listing doesn't show. */
const LOOKUP_READS = 10;

export type SentBack =
	| { is: "ours"; issue: ListedIssue }
	/** What the recreated repo lists shows no issue that is the record's. */
	| { is: "not" }
	/** One came from holding, but which record's it is can't be told. `why` names the way on. */
	| { is: "unclear"; why: string };

/** Those on a number that no recorded issue has already landed on. */
function outsideLanded(chain: ChainRecord, listed: ListedIssue[]): ListedIssue[] {
	const taken = new Set(Object.values(chain.movedOut).flatMap((m) => (m.landedNumber === undefined ? [] : [m.landedNumber])));
	return listed.filter((i) => !taken.has(i.number));
}

/**
 * Which issue of the recreated repo is the one recorded as `source`, under a new id: a transfer back that landed
 * without an answer (#397). The one rule for it. `at` keeps it to the issue at a number already looked at. A read that
 * fails throws.
 */
export async function sentBack(ctx: LookContext, createdAt: string, source: string, at?: string): Promise<SentBack> {
	const { chain } = ctx;
	if (recordSecond({ createdAt }) === undefined || chain.newId === null) return { is: "not" };
	const holdingId = ctx.holdingId();
	const listed = await ctx.reads.issuesAt(chain.oldName, chain.newId, createdAt);
	const state = ctx.state();
	let found: ReturnType<typeof theTransferred>;
	try {
		found = theTransferred(outsideLanded(chain, listed), holdingId, recordedNodes(state));
	} catch {
		return { is: "not" }; // two fit, or the only one hides where it came from
	}
	// One whose history shows a third repo is a person's or an earlier scrub's.
	const known = (id: number | null): boolean => id === null || [holdingId, chain.oldId, chain.newId].includes(id);
	if (!found || (at !== undefined && found.nodeId !== at) || !found.from.every(known)) return { is: "not" };
	// Another record of that second whose issue isn't where the record says could be the one found.
	const scope = { scrub: { scrubId: ctx.scrubId }, chain };
	const chains = rivalChains(state, scope, "holding");
	const stuck = (why: string): SentBack => ({ is: "unclear", why: `${why}. Nothing was recorded${retireWay(chain)}` });
	const pending = pendingAt(state, scope, createdAt, []);
	if (pending.length > 0) {
		// `resolve` settles only a record of a chain that hasn't ended.
		for (const other of chains.filter((c) => !chainOver(c))) {
			const key = pending.find((k) => k in other.movedOut)?.slice("pending:".length);
			if (key)
				return {
					is: "unclear",
					why: `the transfer of ${key} is unsettled: settle it with "sudo gh-broker scrub resolve ${other.oldName} ${key}" (--adopted <node id> or --not-transferred), then run this again. Nothing was recorded`
				};
		}
		return stuck(`a chain that ended has an unsettled transfer of that second`);
	}
	const held = heldAt(state, scope, createdAt, [source]);
	if (held.length === 0) return { is: "ours", issue: found };
	// One listing shows which are still in holding. A record with no creation time may be of another second.
	const there = await ctx.holdingIssuesAt(createdAt);
	const unlisted = held.filter((k) => !there.some((i) => i.nodeId === k));
	const records = new Map(chains.flatMap((c) => Object.entries(c.movedOut)));
	const gone = (key: string): SentBack => stuck(`the issue on record as ${key} is no longer in the holding repo`);
	const timed = unlisted.find((k) => recordSecond(records.get(k) ?? {}) !== undefined);
	if (timed) return gone(timed);
	if (unlisted.length > LOOKUP_READS)
		return stuck(
			`${unlisted.length} issues on record for holding aren't listed there for that second, and one call reads at most ${LOOKUP_READS}`
		);
	for (const other of unlisted) if ((await ctx.reads.issueNodeById(other))?.repoDatabaseId !== holdingId) return gone(other);
	return { is: "ours", issue: found };
}

/**
 * Issues on their way back that no read by id finds, of one second, looked for in the repo they go to. Which is which
 * can't be told, so they are found only when the repo has as many as there are records whose place isn't known.
 * Into the recreated repo only one record can be taken up, and {@link sentBack} says which issue is its.
 * `lost` are all the keys that no read by id finds.
 */
export async function lookListed(ctx: LookContext, createdAt: string, lost: ReadonlyMap<string, MovedRecord>): Promise<Seen> {
	const { chain } = ctx;
	const second = recordSecond({ createdAt });
	if (second === undefined) return { is: "unknown", apart: true, why: "no creation time is recorded to look up by" };
	const group = [...lost].filter(([, m]) => mayBeOf(m, second));
	const unknown = (why: string): Seen => ({ is: "unknown", apart: true, why: `${notFound(group)}, ${why}` });
	try {
		const state = ctx.state();
		const destination = backRepoId(chain);
		if (destination === chain.oldId) {
			const unplaced = (m: MovedRecord): boolean =>
				m.resolution === "returned" ? m.landedNode === undefined : m.resolution === "in-holding" || m.resolution === "rebuilt-pending";
			const ended = rivalChains(state, { scrub: { scrubId: ctx.scrubId }, chain }, "old").filter(
				(c) => c.oldId === chain.oldId && c.nonce !== chain.nonce && chainOver(c)
			);
			if (ended.some((c) => Object.values(c.movedOut).some((m) => mayBeOf(m, second) && unplaced(m))))
				return unknown("and a chain that ended has a record that may be of that second and whose place isn't known either");
		}
		const holdingId = ctx.holdingId();
		const listed = await ctx.reads.issuesAt(chain.oldName, destination, createdAt);
		// One whose history shows a third repo is another scrub's or a person's, whatever second it has.
		const ours = (id: number | null): boolean => id === null || id === holdingId || id === destination;
		const outside = destination === chain.oldId ? listed : outsideLanded(chain, listed);
		const fit = couldBeFrom(outside, holdingId, recordedNodes(state)).filter((i) => i.from.every(ours));
		// One returned with no node kept is among them too.
		const records = Object.entries(chain.movedOut).filter(
			([k, m]) => mayBeOf(m, second) && (lost.has(k) || (m.resolution === "returned" && !m.landedNode))
		).length;
		const arrived = (nodes: ListedIssue[]): Seen => ({
			is: "arrived",
			to: "back",
			keys: group.map(([k]) => k),
			nodes: nodes.map((i) => ({ nodeId: i.nodeId, number: i.number }))
		});
		const only = destination !== chain.oldId && records === 1 ? group[0] : undefined;
		if (only) {
			const back = await sentBack(ctx, createdAt, only[0]);
			if (back.is === "ours") return arrived([back.issue]);
			if (back.is === "unclear") return unknown(back.why);
		}
		if (fit.some((i) => i.from.includes(null) && (destination === chain.oldId || !i.from.includes(holdingId))))
			return unknown(`and ${chain.oldName} has an issue of that second whose source GitHub hides`);
		if (destination === chain.oldId && fit.length === records) return arrived(fit);
		const missing = records > fit.length ? `, so ${records - fit.length} may be missing` : "";
		return unknown(
			`and ${chain.oldName} has ${fit.length} issue(s) from holding for ${records} record(s) that may be of that second${missing}`
		);
	} catch (error) {
		return { is: "unreachable", error };
	}
}

/** A move out that no read by id finds: the holding issue the request made, when exactly one fits. */
async function searchHolding(
	ctx: LookContext,
	move: Omit<OpenMove, "at">,
	also: ReadonlyArray<Omit<OpenMove, "at">>,
	found: readonly Arrival[]
): Promise<Seen> {
	const { chain } = ctx;
	const { record, nodeId, key } = move;
	const which = `the transfer record for issue #${record.originalNumber} (node ${nodeId}) could not be adopted`;
	const recovery = `The chain is halted until the record resolves; the recovery is root's "${rootResolve(chain, nodeId)}"`;
	let answered = false;
	try {
		const state = ctx.state();
		const leftOut = new Set([...recordedNodes(state), ...found.flatMap((a) => a.nodes.flatMap((n) => n.nodeId ?? []))]);
		const hit = await ctx.reads.findTransferredIssue(chain.oldId, record.createdAt ?? "", leftOut);
		answered = true;
		// A move that a look has already settled is no longer a rival for what the search finds.
		const own = [key, ...found.flatMap((a) => a.keys), ...also.map((m) => m.key)];
		const rivals = hit && record.createdAt ? pendingAt(state, { scrub: { scrubId: ctx.scrubId }, chain }, record.createdAt, own) : [];
		// One of `also` may have arrived while the search ran, so each is read again. A read that is stale both times is not covered.
		if (hit) for (const other of also) if ((await lookById(ctx, other)).is !== "there") rivals.push(other.key);
		if (rivals.length > 0) throw new Error(`the issue found would fit ${rivals.join(", ")} as well`);
		if (!hit)
			return {
				is: "unknown",
				apart: true,
				why: `${which}: the node lookup found nothing and no holding issue matches its creation time — the transfer's outcome is unknown. ${recovery}`
			};
		return { is: "arrived", to: "holding", keys: [key], nodes: [{ nodeId: hit.nodeId, number: hit.number }], searched: true };
	} catch (err) {
		const why = `${which}: ${sentence(errMessage(err))} ${recovery}`;
		const asked = answered || err instanceof SearchCantTell;
		return { is: "unknown", apart: true, why, ...(asked ? {} : { unread: errMessage(err) }) };
	}
}

/** Where the issue of one move is. `others` are moves back that are open or failed before, of which those of its second count with it. */
export async function lookAt(ctx: LookContext, move: OpenMove, others: readonly OpenMove[] = []): Promise<Seen> {
	const first = await lookById(ctx, move);
	if (first.is !== "lost") return first;
	if (move.to === "holding") return searchHolding(ctx, move, [], []);
	const lost = new Map([[move.key, move.record]]);
	for (const other of others) {
		if (other.key === move.key || other.to !== "back") continue;
		const seen = await lookById(ctx, other);
		if (seen.is === "unreachable") return seen;
		if (seen.is === "lost") lost.set(other.key, other.record);
	}
	return lookListed(ctx, move.record.createdAt ?? "", lost);
}

/** One move, or the moves of one second, and where a look found them. */
export interface Looked<M> {
	moves: M[];
	seen: Seen;
	/** Set when no read by id found them. */
	lost?: boolean;
	/** Set on lost moves that weren't looked up, as a read of another move failed. */
	unasked?: boolean;
}

/** A caller's bounds on a look at many moves. */
export interface LookLimit {
	/** Asked before each move is read; no more are read once it says yes. */
	full: () => boolean;
	/** Why a lost group isn't looked up, said after its name; undefined when it is. */
	unlooked: () => string | undefined;
}

/**
 * The one loop over several moves: each by its id first, in the order given, then those no read found, a move
 * back with the others of its second. It reads no further than the caller takes from it. `others` are moves
 * back that aren't looked at here, of which those of a lost one's second still count with it.
 */
export async function* lookEach<M extends Omit<OpenMove, "at">>(
	ctx: LookContext,
	moves: readonly M[],
	others: readonly M[] = [],
	limit?: LookLimit
): AsyncGenerator<Looked<M>> {
	const found: Arrival[] = [];
	const lost: M[] = [];
	// Moves out that a read found still in the old repo: the holding issue a search finds is none of theirs.
	const stayed: M[] = [];
	const lostBack = new Map<string, MovedRecord>();
	let unread: unknown;
	const read = async (move: M): Promise<Seen | undefined> => {
		const seen = await lookById(ctx, move);
		if (seen.is === "lost") {
			lost.push(move);
			if (move.to === "back") lostBack.set(move.key, move.record);
			return undefined;
		}
		if (seen.is === "unreachable" && move.to === "back") unread ??= seen.error;
		if (seen.is === "arrived") found.push(seen);
		if (seen.is === "there" && move.to === "holding") stayed.push(move);
		return seen;
	};
	for (const move of moves) {
		if (limit?.full()) break;
		const seen = await read(move);
		if (seen) yield { moves: [move], seen };
	}
	if (lostBack.size > 0)
		for (const other of others) if (other.to === "back" && !moves.some((move) => move.key === other.key)) await read(other);
	const done = new Set<string>();
	for (const move of lost) {
		if (done.has(move.key) || !moves.includes(move)) continue;
		if (move.to === "holding") {
			const seen = await searchHolding(ctx, move, stayed, found);
			if (seen.is === "arrived") found.push(seen);
			yield { moves: [move], seen, lost: true };
			continue;
		}
		const second = recordSecond(move.record);
		const together = lost.filter(
			(m) => m.to === "back" && (second === undefined ? recordSecond(m.record) === undefined : mayBeOf(m.record, second))
		);
		for (const each of together) done.add(each.key);
		const group = moves.filter((m) => together.includes(m));
		const named = together.map((m): [string, MovedRecord] => [m.key, m.record]);
		const createdAt = move.record.createdAt;
		if (createdAt === undefined || second === undefined)
			yield {
				moves: group,
				seen: { is: "unknown", apart: true, why: `${notFound(named)}, with no creation time recorded to look up by` },
				lost: true
			};
		else if (unread !== undefined) yield { moves: group, seen: { is: "unreachable", error: unread }, lost: true, unasked: true };
		else {
			const unlooked = limit?.unlooked();
			const seen: Seen =
				unlooked === undefined
					? await lookListed(ctx, createdAt, lostBack)
					: { is: "unknown", apart: true, why: `${notFound(named)}${unlooked}` };
			yield { moves: group, seen, lost: true };
		}
	}
}

export interface Answer {
	number: number;
	nodeId?: string;
}

/** One request of a move. `prepare` runs first: when it throws, nothing went out. */
export interface Request {
	prepare: () => Promise<void>;
	send: () => Promise<Answer>;
	/** Why `prepare` kept the request from going, when its own look did. */
	held?: () => string | undefined;
}

export interface Sending {
	/** A request for this move is already out, so the call starts with a look. */
	open: boolean;
	/** The look the caller has just taken for an open move. */
	seen?: Seen;
	request: Request;
	look: () => Promise<Seen>;
	/** Whether a second request may still go: the session is live and nothing came in between. */
	again: () => Promise<boolean>;
	sleep: (ms: number) => Promise<void>;
	/** GitHub clearly refused it: 404, 422, a rate limit, or a missing right. */
	refused: (err: unknown) => boolean;
	/** A rate limit or a missing right: the call ends at once. */
	stops: (err: unknown) => boolean;
}

export type Outcome =
	/** GitHub answered the request. */
	| { is: "answered"; answer: Answer }
	/** A look found the issue at its destination. */
	| { is: "seen"; arrival: Arrival }
	/** GitHub refused the only request there is: nothing is out. */
	| { is: "refused"; error: unknown }
	/** No request went out at all, and why. */
	| { is: "unsent"; error: unknown }
	/** Still not confirmed, and why. `error` is GitHub's answer to the last request of this call. */
	| { is: "waiting"; number?: number; error?: unknown; held?: string }
	/** A repeat was refused, which says nothing about the request before it. */
	| { is: "refused-again"; error: unknown }
	| { is: "unknown"; why: string; apart?: boolean; unread?: string; error?: unknown }
	/** A look failed. `sent` says whether this call sent anything. */
	| { is: "unreachable"; sent: boolean; error: unknown };

/** Send a move until a look or an answer confirms it: at most two requests and three looks. */
export async function confirmMove(o: Sending): Promise<Outcome> {
	let sent = 0;
	let error: unknown;
	let refusedAgain = false;
	let seen: Seen | undefined = o.open ? (o.seen ?? (await o.look())) : undefined;
	for (;;) {
		if (seen) {
			if (seen.is === "arrived") return { is: "seen", arrival: seen };
			if (seen.is === "unreachable") return { is: "unreachable", sent: sent > 0, error: error ?? seen.error };
			if (seen.is === "unknown") return { is: "unknown", why: seen.why, apart: seen.apart, error };
			if (refusedAgain) return { is: "refused-again", error };
			if (sent === 2 || (error !== undefined && o.stops(error))) return { is: "waiting", number: seen.number, error };
			if (sent > 0 && !(await o.again())) return { is: "waiting", number: seen.number, error };
		}
		const requestOut = o.open || sent > 0;
		try {
			await o.request.prepare();
		} catch (err) {
			if (!requestOut) return { is: "unsent", error: err };
			return { is: "waiting", error: error ?? err, held: o.request.held?.() };
		}
		sent++;
		try {
			return { is: "answered", answer: await o.request.send() };
		} catch (err) {
			error = err;
			if (o.refused(err)) {
				if (!requestOut) return { is: "refused", error: err };
				if (o.stops(err)) return { is: "waiting", error: err };
				refusedAgain = true;
			}
		}
		await o.sleep(LOOK_AFTER_MS[sent === 1 ? 0 : 1]);
		seen = await o.look();
	}
}

/** What a settle reads and writes. A root command and a look-only action need nothing else. */
export interface MoveHost {
	/** The chain as recorded now, or undefined when it is gone. */
	recorded: () => ChainRecord | undefined;
	/** What the looks read. `unsent` is set for the first, before anything of the call went out: a refusal says so. */
	context: (unsent?: boolean) => LookContext;
	/** Write what has arrived, in one section. `sent` is the move this call's own request went out for. */
	save: (arrivals: Arrival[], sent?: OpenMove) => Promise<void>;
}

/** What it takes to send a move on. */
export interface MoveSender extends Pick<Sending, "sleep" | "refused" | "stops"> {
	requestOf: (move: OpenMove) => Request;
	again: (move: OpenMove) => Promise<boolean>;
}

export type Settled =
	| { is: "none" }
	/** Nothing of `about` is open any more. `sent` is what this call moved with a request. */
	| { is: "settled"; arrivals: Arrival[]; sent?: { move: OpenMove; arrival: Arrival } }
	| { is: "open"; move: OpenMove; outcome: Outcome; arrivals: Arrival[] };

/**
 * The one decision about open moves. It looks at every one of `about`, records what has arrived, and with a
 * `sender` sends at most one that is still where it was. Without one it only looks.
 */
export async function settleMoves(
	host: MoveHost,
	about: (move: OpenMove) => boolean,
	sender: MoveSender | undefined,
	now: number
): Promise<Settled> {
	// With no open move nothing is read and nothing is refused here: the caller's own section says what it refuses.
	const recorded = host.recorded();
	if (recorded && openMoves(recorded, now).filter(about).length === 0) return { is: "none" };
	const ctx = host.context(true);
	const open = openMoves(ctx.chain, now);
	const moves = open.filter(about);
	const arrivals: Arrival[] = [];
	const left: Array<{ move: OpenMove; seen: Seen }> = [];
	const done = (key: string): boolean => arrivals.some((a) => a.keys.includes(key));
	for await (const looked of lookEach(ctx, moves, open)) {
		const { seen } = looked;
		if (seen.is === "arrived") {
			arrivals.push(seen);
			continue;
		}
		for (const move of looked.moves) left.push({ move, seen });
		// A search that can't tell stops here.
		if (looked.lost && seen.is === "unknown" && looked.moves.some((move) => move.to === "holding")) break;
	}
	const unsettled = left.filter(({ move }) => !done(move.key));
	const next = unsettled.find(({ seen }) => seen.is === "there") ?? unsettled[0];
	// A search that can't tell stops the call before anything is written.
	const stuck = unsettled.find(({ move, seen }) => move.to === "holding" && seen.is === "unknown");
	if (stuck) return { is: "open", move: stuck.move, outcome: unconfirmed(stuck.seen), arrivals: [] };
	if (arrivals.length > 0) await host.save(arrivals);
	if (!next) return { is: "settled", arrivals };
	const { move, seen } = next;
	if (!sender) return { is: "open", move, outcome: unconfirmed(seen), arrivals };
	const outcome = await confirmMove({
		open: true,
		seen,
		request: sender.requestOf(move),
		look: () => lookAt(host.context(), move, openMoves(host.context().chain, now)),
		again: () => sender.again(move),
		sleep: sender.sleep,
		refused: sender.refused,
		stops: sender.stops
	});
	if (outcome.is !== "answered" && outcome.is !== "seen") return { is: "open", move, outcome, arrivals };
	const arrival: Arrival = outcome.is === "seen" ? outcome.arrival : { to: move.to, keys: [move.key], nodes: [outcome.answer] };
	await host.save([arrival], move);
	const rest = unsettled.find((u) => u.move.key !== move.key && !arrival.keys.includes(u.move.key));
	if (rest) return { is: "open", move: rest.move, outcome: unconfirmed(rest.seen), arrivals: [...arrivals, arrival] };
	return { is: "settled", arrivals: [...arrivals, arrival], sent: { move, arrival } };
}

/** A look that didn't end a move, as the outcome of a call that sent nothing. */
export function unconfirmed(seen: Seen): Outcome {
	if (seen.is === "unknown")
		return { is: "unknown", why: seen.why, apart: seen.apart, ...(seen.unread === undefined ? {} : { unread: seen.unread }) };
	if (seen.is === "unreachable") return { is: "unreachable", sent: false, error: seen.error };
	if (seen.is === "there") return { is: "waiting", number: seen.number };
	return { is: "seen", arrival: seen };
}

const answerOf = (error: unknown): string => escapeText(errMessage(error));

/** What a refusal ends with where a move back can't be found: a read can lag behind, so `retire` comes second. */
export const retireIfItStays = (chain: ChainRecord, action: string): string =>
	`. Run ${action} again later: a read can lag behind${retireWay(chain, "If this stays")}`;

/** The text of a move that `action` could not confirm. */
export function moveText(chain: ChainRecord, move: Pick<OpenMove, "to" | "record">, outcome: Outcome, action: string): string {
	const issue = `issue #${move.record.originalNumber}`;
	const way = move.to === "holding" ? "to the holding repo" : `back to ${chain.oldName}`;
	const from = move.to === "holding" ? `in ${chain.oldName}` : "in the holding repo";
	const retire = `sudo gh-broker scrub retire ${shellQuote(chain.oldName)} --strand ${issuesInHolding(chain).length}`;
	const said = "error" in outcome && outcome.error !== undefined ? ` GitHub answered the request with: ${answerOf(outcome.error)}.` : "";
	if (outcome.is === "unreachable")
		return `GitHub can't be reached (${answerOf(outcome.error)}), so it isn't known whether ${issue} was moved. ${outcome.sent ? "It was not sent again" : "Nothing was sent"}. Run ${action} again later.`;
	if (outcome.is === "refused-again")
		return `GitHub refuses to move ${issue} (${answerOf(outcome.error)}), and an earlier request got no answer. If this stays, only root can end the scrub: ${retire}.`;
	if (outcome.is === "unknown") return `${outcome.why}${move.to === "back" && outcome.apart ? retireIfItStays(chain, action) : "."}${said}`;
	const error = "error" in outcome && outcome.error !== undefined ? ` (${answerOf(outcome.error)})` : "";
	return `GitHub hasn't confirmed the move of ${issue} ${way}${error}. It was still ${from} when last read. Run ${action} again: it looks first and only then repeats the move.${outcome.is === "waiting" && outcome.held !== undefined ? ` It was not sent again: ${outcome.held}` : ""}`;
}

/** The text where a rebuild or placeholder waits on a move back that only `issue_transfer_back` may finish. */
export function moveBeforeCreate(chain: ChainRecord, move: Pick<OpenMove, "record">): string {
	const n = move.record.originalNumber;
	return `Issue #${n} is being moved back to ${chain.oldName} and GitHub hasn't confirmed it. Run issue_transfer_back for it. If that can't finish, only root can end the scrub: sudo gh-broker scrub retire ${shellQuote(chain.oldName)} --strand ${issuesInHolding(chain).length}. Nothing was created.`;
}

/** What root's commands print and write for a move that stays unconfirmed when the chain is ended or forgotten. */
export function unconfirmedLine(chain: ChainRecord, move: Pick<OpenMove, "to" | "record">): string {
	const way = move.to === "holding" ? "to the holding repo" : `back to ${chain.oldName}`;
	return `Issue #${move.record.originalNumber} of ${chain.oldName} was being moved ${way} and GitHub never confirmed it. It is in one of these two repos. Look in both before you delete either.`;
}

/** The text where `repo_create` finds an open move, which only an older or imported state has: the new repo waits. */
export function moveBeforeRepo(chain: ChainRecord, move: Pick<OpenMove, "record">): string {
	return `Issue #${move.record.originalNumber} of ${chain.oldName} is being moved and GitHub hasn't confirmed it, so no repo was created. Only root can end the scrub: sudo gh-broker scrub retire ${shellQuote(chain.oldName)} --strand ${issuesInHolding(chain).length}.`;
}

/** What a delete waits on, or undefined: a move that is not confirmed. `tail` says what did not happen. */
export function deleteWaits(chain: ChainRecord, now: number, tail: string): string | undefined {
	const moves = openMoves(chain, now);
	const pending = moves.filter((move) => move.to === "holding").length;
	if (pending > 0)
		return `${pending} transfer record(s) are still unresolved — run issue_transfer_out (or abort) to adopt them before the delete. ${tail}`;
	const [open] = moves;
	return open && waitsOnMove(open, tail);
}

/** The text where an action that doesn't move issues waits on an open move. `tail` says what did not happen. */
export function waitsOnMove(move: Pick<OpenMove, "record">, tail: string): string {
	return `Issue #${move.record.originalNumber} is being moved and GitHub hasn't confirmed it. Run issue_transfer_out first, then reserve again. To end the scrub instead, run abort. ${tail}`;
}

export interface Recorded {
	chain: ChainRecord;
	/** The line for `manual.md`. */
	line?: string;
	/** Set when an issue landed in the new repo on another number than the walk expects. */
	halt?: HaltRecord;
}

/**
 * What an arrival writes. Into holding: the record moves to the node found there. Back before the delete: the
 * records are `returned`, and with `end` a chain with nothing left in holding is aborted. Back into the new
 * repo: `transferred-back` on the number it landed on, or a halt that keeps the record's key.
 */
export function recordArrival(chain: ChainRecord, arrival: Arrival, { at, end = false }: { at: string; end?: boolean }): Recorded {
	const entries = arrival.keys.flatMap((key) => {
		const record = chain.movedOut[key];
		return record ? ([[key, record]] as const) : [];
	});
	const movedOut = { ...chain.movedOut };
	const without = arrival.keys.reduce((c, key) => withoutTransfer(c, key.replace(/^pending:/, "")), chain);
	const [first] = entries;
	const [node] = arrival.nodes;
	if (!first || !node) return { chain: without };
	if (arrival.to === "holding") {
		const [key, record] = first;
		delete movedOut[key];
		movedOut[node.nodeId ?? key.replace(/^pending:/, "")] = record;
		return { chain: { ...without, movedOut, maxNumber: Math.max(chain.maxNumber, record.originalNumber) } };
	}
	const was = entries.map(([, r]) => `#${r.originalNumber}`).join(", ");
	const now = arrival.nodes.map((n) => `#${n.number}`).join(", ");
	// The claim of the number that the issue takes is done with.
	const held = chain.claim?.intent === "transfer-back" ? chain.claim.number - chain.offset : undefined;
	const claim = entries.some(([, r]) => r.originalNumber === held) ? null : chain.claim;
	const retry = chain.retry?.filter((n) => !arrival.keys.includes(n));
	if (chain.delete.confirmed !== null) {
		const [key, record] = first;
		if (node.number !== chain.nextNumber)
			return {
				chain,
				halt: {
					at,
					reason: `the transfer back of #${record.originalNumber} landed on #${node.number}, not #${chain.nextNumber}`,
					kind: "shift",
					intent: "transfer-back",
					expected: chain.nextNumber,
					landed: node.number,
					nodeId: key,
					...landedAs(node.nodeId),
					originalNumber: record.originalNumber
				}
			};
		movedOut[key] = {
			originalNumber: record.originalNumber,
			resolution: "transferred-back",
			createdAt: record.createdAt,
			landedNumber: node.number,
			...landedAs(node.nodeId)
		};
		return {
			chain: { ...without, movedOut, nextNumber: node.number + 1, claim, retry },
			line: `issue ${was} landed as ${now}`
		};
	}
	const only = entries.length === 1 && arrival.nodes.length === 1 ? node.nodeId : undefined;
	for (const [key, record] of entries)
		movedOut[key] = {
			originalNumber: record.originalNumber,
			resolution: "returned",
			// The listing of its second counts it while no node is kept.
			...(record.createdAt === undefined ? {} : { createdAt: record.createdAt }),
			...landedAs(only)
		};
	const ends = end && !Object.values(movedOut).some((m) => m.resolution === "in-holding");
	const debts = landedDebts(
		without,
		entries.map(([, r]) => r.originalNumber),
		arrival.nodes.map((n) => n.number)
	);
	const untold =
		debts.untold.length === 0
			? ""
			: `. The broker had unlocked ${issueList(debts.untold)} and can't tell which number that is now: lock by hand`;
	const back = { ...debts.chain, movedOut, claim, retry };
	return {
		chain: ends ? endChainAt(back, "aborted", at) : back,
		line:
			(arrival.nodes.length === 1
				? `issue ${was} returned as ${now} (references to ${was} break)`
				: `issues back: ${was}, now among ${now}; which is which can't be told (references to ${was} break)`) + untold
	};
}
