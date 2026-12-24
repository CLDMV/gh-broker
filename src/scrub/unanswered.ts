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
 * (`transfers`). Pure helpers over a chain record; the texts that name times live here too,
 * so the daemon and the CLI say the same thing.
 */

import type { ChainRecord } from "./types.ts";

/** How long a transfer, or a DELETE that is being retried, may still be on its way. */
export const TEN_MINUTES_MS = 10 * 60_000;
/** How long after the last unanswered DELETE root waits before releasing it. */
export const DAY_MS = 24 * 3_600_000;

const time = (iso: string): number => Date.parse(iso);

/** The DELETEs sent for the chain that nobody has released: later than `deleteCleared`, oldest first. */
export function openDeletes(chain: Pick<ChainRecord, "deleteSent" | "deleteCleared">): string[] {
	const cleared = chain.deleteCleared === undefined ? Number.NEGATIVE_INFINITY : time(chain.deleteCleared);
	return (chain.deleteSent ?? []).filter((at) => time(at) > cleared).sort((a, b) => time(a) - time(b));
}

/** The time a day after the last open DELETE, which is when root may release it. */
export function releaseTime(open: string[]): number {
	const last = open.at(-1);
	return last === undefined ? 0 : time(last) + DAY_MS;
}

/** The transfers still open at `now`: sent less than 10 minutes ago, or sent in the future (a clock that went back). */
export function openTransfers(chain: Pick<ChainRecord, "transfers">, now: number): Array<{ nodeId: string; at: string }> {
	return Object.entries(chain.transfers ?? {})
		.filter(([, at]) => now < time(at) + TEN_MINUTES_MS)
		.map(([nodeId, at]) => ({ nodeId, at }))
		.sort((a, b) => time(a.at) - time(b.at));
}

/** The chain with `transfers[nodeId]` set to `at`, and the entry it replaced. */
export function withTransfer(chain: ChainRecord, nodeId: string, at: string): { chain: ChainRecord; previous: string | undefined } {
	return { chain: { ...chain, transfers: { ...chain.transfers, [nodeId]: at } }, previous: chain.transfers?.[nodeId] };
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
	const first = openDeletes(chain)[0] ?? chain.deleteSent?.[0] ?? "?";
	const where =
		chain.ownerType === "User"
			? "under your Settings, Repositories, Deleted repositories"
			: "under the organization's Settings, Deleted repositories";
	return `A delete of ${chain.oldName} was sent at ${first} and was never confirmed by its answer. If the repo disappears without anyone deleting it, that request finished late. Restore it within 90 days ${where}. The issues' texts: sudo gh-broker scrub show-archive ${chain.oldName}. They are deleted 90 days after the scrub ends.${afterCreate ? " Restore the one that was deleted last. The other one of that name is the repo that was scrubbed." : ""}`;
}
