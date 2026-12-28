/** Whether what an approval was given for is still so, and the chain its code leaves. Nothing here reads, saves or voids. */

import { iso } from "./narrow.ts";
import type { ScrubReservation, SessionRecord } from "./types.ts";

/** The session a consumed open reservation buys: fixed times, the budgets as declared, the share fixed at reserve. */
export function buildSession(reservation: ScrubReservation & { kind: "open" }, now: number): SessionRecord {
	return {
		openedAt: iso(now),
		expiresAt: iso(now + reservation.sessionLengthSeconds * 1000),
		declared: { ...reservation.budgets },
		remaining: { ...reservation.budgets },
		globalShare: reservation.globalShare
	};
}
