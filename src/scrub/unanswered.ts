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
 * What the broker knows about DELETEs that got no answer (`deleteSent`, `deleteCleared`) and can still be on
 * their way. `openDeletes` is the one answer to "what is still open"; every action and every root command that
 * depends on such a request asks it. The texts that name times live here too, so the daemon and the CLI say
 * the same thing. Moves of issues have no time limit: see `moves.ts`.
 */

import { shellQuote } from "../shell-quote.ts";
import type { ChainRecord } from "./types.ts";
import { iso } from "./narrow.ts";

/** How long a DELETE that is being retried may still be on its way. */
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

/** Whether this chain's own delete was sent: confirmed, or tried with an answer still out. A chain also holds the
 * unanswered deletes it took over from ended chains of the repo, and those alone are not its own. */
export function ownDeleteSent(chain: Pick<ChainRecord, "delete" | "deleteSent">): boolean {
	return chain.delete.confirmed !== null || (chain.delete.attempted !== null && deleteWentUnanswered(chain));
}

/** The part of a chain record that says which DELETEs are still on their way. */
type Requests = Pick<ChainRecord, "deleteSent" | "deleteCleared">;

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

/** The DELETEs of the chain that are not settled, or undefined. A DELETE is open until it is confirmed or released. */
export function openDeletes(chain: Requests, now: number): OpenDeletes | undefined {
	const cleared = chain.deleteCleared === undefined ? Number.NEGATIVE_INFINITY : time(chain.deleteCleared);
	const sent = (chain.deleteSent ?? []).filter((at) => time(at) > cleared).sort((a, b) => time(a) - time(b));
	const [first] = sent;
	const latest = sent.at(-1);
	if (first === undefined || latest === undefined) return undefined;
	return {
		sent,
		first,
		last: latest,
		release: time(latest) + DAY_MS,
		recent: now < openUntil(latest) ? openUntil(latest) : undefined
	};
}

/** The step only root can take for DELETEs that are not settled. */
export function askRootForDelete(chain: Pick<ChainRecord, "oldName">, deletes: OpenDeletes): string {
	return `Ask root to check it after ${isoOf(deletes.release)}: sudo gh-broker scrub resolve ${shellQuote(chain.oldName)} delete.`;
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
	const deletes = openDeletes(chain, now);
	if (!deletes || chain.delete.attempted !== null) return undefined;
	return `${chain.oldName} is gone: a delete that an earlier scrub of it sent at ${deletes.first} has finished. This chain cannot confirm it, and no issue can be moved back. The issues already in the holding repo stay there. Restore the repo within 90 days ${restorePlace(chain)} and run this again, or ask root to end this chain: sudo gh-broker scrub retire ${shellQuote(chain.oldName)}.`;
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

/** Whether a delete was sent for the chain and isn't recorded as confirmed. */
export const awaitsConfirm = (chain: ChainRecord): boolean => chain.delete.attempted !== null && chain.delete.confirmed === null;

/** The chain as saved when its delete is confirmed, at `now`. `answered` as for `afterConfirm`. */
export function confirmDelete(chain: ChainRecord, now: number, answered: boolean): ChainRecord {
	return afterConfirm({ ...chain, phase: "deleted", delete: { ...chain.delete, confirmed: iso(now) } }, answered);
}

/** The `manual.md` line for a repo that may still be deleted late: what happened, and where to restore it (GitHub keeps it 90 days). */
export function lateDeleteLine(chain: ChainRecord, afterCreate: boolean): string {
	const first = openDeletes(chain, 0)?.first ?? chain.deleteSent?.[0] ?? "?";
	return `A delete of ${chain.oldName} was sent at ${first} and was never confirmed by its answer. If the repo disappears without anyone deleting it, that request finished late. Restore it within 90 days ${restorePlace(chain)}. The issues' texts: sudo gh-broker scrub show-archive ${shellQuote(chain.oldName)}. They are deleted 90 days after the scrub ends.${afterCreate ? " Restore the one that was deleted last. The other one of that name is the repo that was scrubbed." : ""}`;
}
