/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/stops.ts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** What stops a delete or an opening of a repo, and what each of those refusals says. */

import { iso } from "./narrow.ts";
import { resumeCommand } from "./phases.ts";
import { ackCovers, packagesLeftOut } from "./reservations.ts";
import { SNAPSHOT_FORMAT, type ChainRecord, type ScrubRecord } from "./types.ts";
import { openDeletes } from "./unanswered.ts";

/** The way on when the registry shows a package the ack, or the list to be acked, doesn't name. `haltedAt` is the
 * repo whose chain a failed batch draw halts: root's resume comes before the reservation there. */
const ackWayOn = (which: "an" | "a new", haltedAt?: string): string => {
	const what = `${which} npm_ack naming every package with provenance`;
	return haltedAt === undefined
		? `Reserve ${what}`
		: `Its chain is halted now: root first runs ${resumeCommand(haltedAt, "batch-refused")}, then reserve ${what}`;
};

/** The refusal for an approved ack list that no longer names every package with provenance. */
export function ackShortText(fullName: string, leftOut: string[], haltedAt?: string): string {
	return `${fullName}'s ack list leaves out ${leftOut.join(", ")} — provenance appeared where the reserve rendered none. ${ackWayOn("a new", haltedAt)}.`;
}

/** M3: the §5 check 5, live: re-read npm provenance at the name; a provenance-attested
 * repo deletes only with a recorded ack whose packages cover every live one. Returns
 * the refusal reason, or null to allow. */
export function provenanceRefusal(
	live: { provenance: boolean; packages: string[] },
	fullName: string,
	chain: ChainRecord,
	haltedAt?: string
): string | null {
	if (!live.provenance) return null;
	const ack = chain.npmAck;
	if (ackCovers(ack, live)) return null;
	if (ack === null) return `${fullName} has npm provenance and no recorded npm_ack. ${ackWayOn("an", haltedAt)}`;
	return `${fullName}'s npm ack does not cover ${packagesLeftOut(ack.packages, live).join(", ")} — packages attested after the ack need a new one. ${ackWayOn("a new", haltedAt)}`;
}

/** The refusal for a holding repo with more issues than the scrub recorded (#408): one may be a transfer that finished late. */
export function holdingExtraText(
	holding: number,
	recorded: number,
	scrub: ScrubRecord | undefined,
	holdingName: string,
	now: number
): string {
	// An open DELETE of any chain of the scrub: moving an issue back by hand could put it into a repo about to go.
	const open = (scrub?.chains ?? [])
		.flatMap((c) => {
			const deletes = openDeletes(c, now);
			return deletes ? [{ name: c.oldName, deletes }] : [];
		})
		.map(
			({ name, deletes }) =>
				` A delete of ${name} was sent at ${deletes.first} and GitHub didn't confirm it. Don't transfer anything back to it before ${iso(deletes.release)}.`
		);
	return `The holding repo has ${holding} issues, but only ${recorded} are recorded. One may be a transfer that finished late, so nothing was deleted. Find it in https://github.com/${holdingName}/issues. Its timeline names the repo it came from. Transfer it back there, then run issue_transfer_out for that repo.${open.join("")}`;
}

/** Whether the chain holds a snapshot an older version took (no format number, or a lower
 * one): its lists can be short with nothing to show it. A chain with no snapshot at all is
 * refused where it is today, at the consume and the draw. */
export function oldSnapshot(chain: ChainRecord): boolean {
	return chain.snapshot !== null && (chain.snapshot.format ?? 0) < SNAPSHOT_FORMAT;
}

export function oldSnapshotText(fullName: string): string {
	return `the snapshot at ${fullName} was taken by an older version and can miss settings — run abort until the issues are back (they get new numbers), then open the scrub again. settings_snapshot does not repair it. Nothing was reserved.`;
}
