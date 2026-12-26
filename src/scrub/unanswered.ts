/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/unanswered.ts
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
 * What the broker knows about requests that may still be on their way: DELETEs that got no
 * answer (`deleteSent`, `deleteCleared`) and transfers that were sent and not yet recorded
 * (`transfers`). `unanswered` is the one answer to "what is still open"; every action and every
 * root command that depends on such a request asks it. The texts that name times live here too,
 * so the daemon and the CLI say the same thing.
 */

import type { ChainRecord } from "./types.ts";

/** How long a transfer, or a DELETE that is being retried, may still be on its way. */
const TEN_MINUTES_MS = 10 * 60_000;
/** How long after the last unanswered DELETE root waits before releasing it. */
export const DAY_MS = 24 * 3_600_000;

const time = (stamp: string): number => Date.parse(stamp);
const isoOf = (ms: number): string => new Date(ms).toISOString();

/** Until when a request sent at `sentAt` may still be on its way. The one place that decides how long that is. */
export const openUntil = (sentAt: string): number => time(sentAt) + TEN_MINUTES_MS;

/** Whether a DELETE of the repo's name once got no answer, released or not: such a one can still take the repo late. */
export function deleteWentUnanswered(chain: Pick<ChainRecord, "deleteSent">): boolean {
	return (chain.deleteSent ?? []).length > 0;
}

/** The part of a chain record that says what is still on its way. */
type Requests = Pick<ChainRecord, "movedOut" | "transfers" | "deleteSent" | "deleteCleared">;

/** A move of an issue that got no answer and can still arrive. */
export interface OpenMove {
	nodeId: string;
	/** The issue's original number, when the chain has a record for the node. */
	number: number | undefined;
	at: string;
	/** From this time on, seeing the old state is proof enough. */
	until: number;
}

/** The DELETEs that are not settled: each can still delete whatever repo has the name. */
export interface OpenDeletes {
	/** The times they were sent, oldest first. */
	sent: string[];
	first: string;
	last: string;
	/** When root may release them: a day after the last. */
	release: number;
	/** Set while the last one is younger than 10 minutes: until when. */
	recent: number | undefined;
}

export interface Unanswered {
	move?: OpenMove;
	deletes?: OpenDeletes;
}

/**
 * What is still unanswered for the chain: `about` an issue's original number, only a move of that
 * issue; about the repo, a move of any issue (the last one sent) and the DELETEs. A move is open
 * for 10 minutes after it was sent (or longer, when the clock went back), and no longer once the
 * record shows the issue back. A DELETE is open until it is confirmed or released.
 */
export function unanswered(chain: Requests, about: number | "repo", now: number): Unanswered {
	const moves = Object.entries(chain.transfers ?? {})
		.map(([nodeId, at]) => {
			const record = chain.movedOut[`pending:${nodeId}`] ?? chain.movedOut[nodeId];
			return { nodeId, at, number: record?.originalNumber, resolution: record?.resolution, until: openUntil(at) };
		})
		// Seeing the new state settles a move at once: an issue recorded as back has arrived.
		.filter((m) => now < m.until && m.resolution !== "transferred-back" && m.resolution !== "returned")
		.filter((m) => about === "repo" || m.number === about)
		.sort((a, b) => time(a.at) - time(b.at));
	const last = moves.at(-1);
	const found: Unanswered = {};
	if (last) found.move = { nodeId: last.nodeId, number: last.number, at: last.at, until: last.until };
	if (about !== "repo") return found;
	const cleared = chain.deleteCleared === undefined ? Number.NEGATIVE_INFINITY : time(chain.deleteCleared);
	const sent = (chain.deleteSent ?? []).filter((at) => time(at) > cleared).sort((a, b) => time(a) - time(b));
	const [first] = sent;
	const latest = sent.at(-1);
	if (first !== undefined && latest !== undefined)
		found.deletes = {
			sent,
			first,
			last: latest,
			release: time(latest) + DAY_MS,
			recent: now < openUntil(latest) ? openUntil(latest) : undefined
		};
	return found;
}

/** The refusal for anything that waits on a move with no answer, or undefined when nothing does. `tail` says what did not happen. */
export function moveWaits(
	chain: Requests & Pick<ChainRecord, "oldName">,
	about: number | "repo",
	now: number,
	tail: string
): string | undefined {
	const move = unanswered(chain, about, now).move;
	if (!move) return undefined;
	const issue = move.number === undefined ? "an issue" : `issue #${move.number}`;
	return `A transfer of ${issue} of ${chain.oldName} was sent at ${move.at} and got no answer. It can still arrive. Run this again after ${isoOf(move.until)}. ${tail}`;
}

/** The step only root can take for DELETEs that are not settled. */
export function askRootForDelete(chain: Pick<ChainRecord, "oldName">, deletes: OpenDeletes): string {
	return `Ask root to check it after ${isoOf(deletes.release)}: sudo gh-broker scrub resolve ${chain.oldName} delete.`;
}

const restorePlace = (chain: Pick<ChainRecord, "ownerType">): string =>
	chain.ownerType === "User"
		? "under your Settings, Repositories, Deleted repositories"
		: "under the organization's Settings, Deleted repositories";

/**
 * The repo is gone and this chain never sent a DELETE: one an earlier scrub of the name sent has
 * finished. Nothing in this chain can confirm it, so the ways out are a restore or `retire`.
 * Undefined when that is not the case. The caller has seen that the repo is gone.
 */
export function goneByEarlierDelete(
	chain: Requests & Pick<ChainRecord, "oldName" | "ownerType" | "delete">,
	now: number
): string | undefined {
	const deletes = unanswered(chain, "repo", now).deletes;
	if (!deletes || chain.delete.attempted !== null) return undefined;
	return `${chain.oldName} is gone: a delete that an earlier scrub of it sent at ${deletes.first} has finished. This chain cannot confirm it, and no issue can be moved back. The issues already in the holding repo stay there. Restore the repo within 90 days ${restorePlace(chain)} and run this again, or ask root to end this chain: sudo gh-broker scrub retire ${chain.oldName}.`;
}

/** The chain with `transfers[nodeId]` set to `at` and entries that are no longer open dropped, and the entry it replaced. */
export function withTransfer(chain: ChainRecord, nodeId: string, at: string): { chain: ChainRecord; previous: string | undefined } {
	const rest = Object.fromEntries(Object.entries(chain.transfers ?? {}).filter(([, sent]) => time(at) < openUntil(sent)));
	return { chain: { ...chain, transfers: { ...rest, [nodeId]: at } }, previous: chain.transfers?.[nodeId] };
}

/** The chain with `transfers[nodeId]` put back to `previous`, or taken out when there was none. */
export function withoutTransfer(chain: ChainRecord, nodeId: string, previous?: string): ChainRecord {
	const rest = { ...chain.transfers };
	if (previous === undefined) delete rest[nodeId];
	else rest[nodeId] = previous;
	const { transfers: _old, ...base } = chain;
	return Object.keys(rest).length > 0 ? { ...base, transfers: rest } : base;
}

/** The chain without its own DELETE entry (the entry with the time `delete.attempted` had when it was sent). */
export function withoutOwnDelete(chain: ChainRecord, own: string | null): ChainRecord {
	if (own === null || !chain.deleteSent?.includes(own)) return chain;
	return { ...chain, deleteSent: chain.deleteSent.filter((at) => at !== own) };
}

/**
 * Case 1 of the unanswered DELETE: exactly one entry, it is this chain's own (the time `delete.attempted`
 * holds), the retry was never used and nobody has released anything. A DELETE sent once that GitHub
 * carried out cannot hit a second repo, so the confirm that sees the repo gone releases it.
 */
export function loneDelete(chain: ChainRecord): boolean {
	const sent = chain.deleteSent ?? [];
	return sent.length === 1 && sent[0] === chain.delete.attempted && (chain.delete.retries ?? 0) === 0 && chain.deleteCleared === undefined;
}

/** The chain as it is after its delete is confirmed: an answered DELETE leaves no entry; a lone unanswered one is released. */
export function afterConfirm(chain: ChainRecord, answered: boolean): ChainRecord {
	if (answered) return withoutOwnDelete(chain, chain.delete.attempted);
	if (loneDelete(chain)) return { ...chain, deleteCleared: chain.delete.attempted ?? undefined };
	return chain;
}

/** The `manual.md` line for a repo that may still be deleted late: what happened, and where to restore it (GitHub keeps it 90 days). */
export function lateDeleteLine(chain: ChainRecord, afterCreate: boolean): string {
	const first = unanswered(chain, "repo", 0).deletes?.first ?? chain.deleteSent?.[0] ?? "?";
	return `A delete of ${chain.oldName} was sent at ${first} and was never confirmed by its answer. If the repo disappears without anyone deleting it, that request finished late. Restore it within 90 days ${restorePlace(chain)}. The issues' texts: sudo gh-broker scrub show-archive ${chain.oldName}. They are deleted 90 days after the scrub ends.${afterCreate ? " Restore the one that was deleted last. The other one of that name is the repo that was scrubbed." : ""}`;
}
