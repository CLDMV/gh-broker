/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/lock-check.ts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Who holds the holding lock, as far as a scrub that wants it can tell: the state's own
 * lock records and SCRUB-LOCK.json on the holding repo. Every refusal names the way on.
 */

import type { HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import { markerHashOf, type ScrubRecord } from "./types.ts";

/** The root command that removes a lock or marker once holding is empty. */
const clearWith = (scrubId: string): string => `clear it with: sudo gh-broker scrub lock-clear ${scrubId}`;

/** The refusal for another scrub's lock in the state, or undefined when no scrub holds one. */
export function stateLockRefusal(scrubs: Record<string, ScrubRecord>, tokenHash: string): string | undefined {
	const other = Object.values(scrubs).find((s) => s.holdingLock !== null && s.tokenHash !== tokenHash);
	return other ? `another scrub (${other.scrubId}) holds the holding lock — ${clearWith(other.scrubId)}` : undefined;
}

/** The refusal of a key that a scrub has, or had before it was handed over, or undefined for a new one. */
export function heldBy(scrubs: Record<string, ScrubRecord>, hash: string): string | undefined {
	const has = Object.values(scrubs).find((s) => s.tokenHash === hash);
	if (has) return `this scrub token already belongs to scrub ${has.scrubId} — one scrub per token`;
	const had = Object.values(scrubs).find((s) => s.markerHash === hash);
	return had ? `This key belonged to scrub ${had.scrubId} before it was handed over. Make a new one.` : undefined;
}

/**
 * The refusal for the marker on holding, or undefined when the scrub may go on: no marker,
 * or one carrying this scrub's token hash. A marker without a hash can't be verified. A
 * marker of another scrub in our own state, which no longer holds the lock, says so.
 */
export function markerRefusal(
	marker: HoldingMarker | undefined,
	tokenHash: string,
	scrubs: Record<string, ScrubRecord>
): string | undefined {
	const own = Object.values(scrubs).find((s) => s.tokenHash === tokenHash);
	if (!marker || marker.tokenHash === (own ? markerHashOf(own) : tokenHash)) return undefined;
	const id = marker.scrubId;
	if (marker.tokenHash === undefined)
		return `a holding lock marker without a token hash (scrub ${id}) cannot be verified — root removes it before this scrub can acquire; ${clearWith(id)}`;
	if (Object.values(scrubs).some((s) => markerHashOf(s) === marker.tokenHash))
		return `the marker of scrub ${id}, which no longer holds the lock, is still there — ${clearWith(id)}`;
	return `another scrub (${id}) holds the holding lock — ${clearWith(id)}`;
}

/** The acquire time of a lock taken over a marker of our own: never earlier than the marker's, in case the clock went back. */
export function acquiredAtOf(now: number, marker: HoldingMarker | undefined): number {
	const at = marker?.acquiredAt === undefined ? Number.NaN : Date.parse(marker.acquiredAt);
	return Number.isNaN(at) ? now : Math.max(now, at);
}
