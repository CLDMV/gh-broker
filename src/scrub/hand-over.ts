/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/hand-over.ts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** A scrub given to another agent user and another key (#555): what that changes in the state. */
import { closeOpenSessions, endGrants, withoutApprovals } from "./reservations.ts";
import { markerHashOf, type BatchGrantRecord, type ChainRecord, type ScrubReservation, type ScrubState } from "./types.ts";

type Scrub = ScrubState["scrubs"][string];

/** Whether an approval carries the scrub's key. */
const carries =
	(scrub: Scrub) =>
	(approval: { tokenHash: string }): boolean =>
		approval.tokenHash === scrub.tokenHash;

/** The approvals that carry the scrub's key. */
export function ownApprovals(state: ScrubState, scrub: Scrub): { grants: BatchGrantRecord[]; reservation?: ScrubReservation } {
	const grants = state.grants.filter(carries(scrub));
	const r = state.reservation;
	return { grants, ...(r && carries(scrub)(r) ? { reservation: r } : {}) };
}

/** The state with the scrub handed over, all in one: its chains, its key, its lock, and no session or approval of the
 * old key left. Its grants are ended, not only their ready items, so that none can be ready again. */
export function handOver(
	state: ScrubState,
	scrubId: string,
	to: { agent: string; keyHash: string },
	now: number,
	cooldownUntilMs: number
): ScrubState {
	const scrub = state.scrubs[scrubId];
	if (!scrub) throw new Error(`no scrub ${scrubId} in the scrub store`);
	const mine = carries(scrub);
	const ended = withoutApprovals(
		state,
		{
			item: mine,
			reservation: mine,
			why: "the scrub was handed over",
			inFlight: `an approval of scrub ${scrubId} is in flight`
		},
		now,
		cooldownUntilMs
	);
	const at = new Date(now).toISOString();
	const after: Scrub = {
		...scrub,
		tokenHash: to.keyHash,
		markerHash: markerHashOf(scrub),
		holdingLock: scrub.holdingLock && { ...scrub.holdingLock, user: to.agent },
		chains: scrub.chains.map((chain) => ({
			...chain,
			agent: to.agent,
			handedOver: { at, from: chain.agent, to: to.agent },
			sessions: closeOpenSessions(chain, at)
		}))
	};
	return {
		...ended,
		grants: endGrants(ended.grants, "revoke", mine),
		scrubs: { ...state.scrubs, [scrubId]: after }
	};
}

/** The newest time the state has of something done on the chain, or undefined. Times still to come are left out. */
export function lastTime(chain: ChainRecord): string | undefined {
	const times = [
		...chain.sessions.flatMap((s) => [s.openedAt, s.closedAt]),
		chain.claim?.at,
		chain.delete.attempted,
		chain.delete.confirmed,
		...(chain.deleteSent ?? []),
		chain.create.attempted,
		chain.create.confirmed,
		...Object.values(chain.transfers ?? {}),
		...chain.dispatches.map((d) => d.at),
		chain.finishedAt,
		chain.abortedAt
	].filter((t): t is string => typeof t === "string" && !Number.isNaN(Date.parse(t)));
	return times.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
}
