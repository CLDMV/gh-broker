/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/crash.ts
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
 * The crash points (design #291 §9, the required crash test): the persistence rules are
 * checked by killing the daemon at the exact points where a write has landed but the
 * interrupted operation has not — never by timing. A point is ENV-GATED:
 * GH_BROKER_SCRUB_CRASH_AT names the point; when it matches, the call BLOCKS forever
 * (a hung step), the test kills the daemon with SIGKILL, and the restart continues from
 * what is on disk. With no env set (every production run) the hook is a no-op.
 *
 * The points, by where they sit:
 * - `session` — mid-session, right after a session's reservation is consumed and its
 *   session row is written (the session is live, nothing else has happened yet);
 * - an upstream call held open is the FAKE GITHUB's job (the fake holds a response open
 *   while the broker waits) — the daemon is killed mid-call, so no hook is needed here;
 * - `delete-attempted` — after the repo delete's `attempted` record, before the call;
 * - `delete-confirmed` — after the GitHub delete succeeded, before the `confirmed` record;
 * - `create-attempted` — after the create's `attempted` record, before the call;
 * - `create-confirmed` — after GitHub created the repo, before the `confirmed` record;
 * - `holding-archived` — after holding_delete's archive write, before the delete call;
 * - `number-consumed` — after a number-consuming call (a transfer out, a rebuild), before
 *   its moved-out record and the nextNumber write.
 */

/** Whether the test hooks are armed at all (round-2 review item 6): the installed
 * service never sets GH_BROKER_SCRUB_TEST_HOOKS, so GH_BROKER_SCRUB_CRASH_AT, the
 * scrub API base override and the group-file override are dead letters in production. */
export const testHooksEnabled = (): boolean => process.env.GH_BROKER_SCRUB_TEST_HOOKS === "1";

/** The named crash points the tests inject (empty unless the test hooks are armed). */
export type CrashPoint =
	| "session"
	| "delete-attempted"
	| "delete-confirmed"
	| "create-attempted"
	| "create-confirmed"
	| "holding-archived"
	| "number-consumed"
	/** Between a batch draw's `drawn` record and its step (design #291 §9, BR): the item
	 * is durably drawn, the step has not run — the restart revokes the grant and the item
	 * is never drawn twice. */
	| "batch-drawn";

/** The crash points the run was asked for (empty in production). */
export const crashPoints = (): string[] =>
	testHooksEnabled()
		? (process.env.GH_BROKER_SCRUB_CRASH_AT ?? "")
				.split(",")
				.map((p) => p.trim())
				.filter(Boolean)
		: [];

/** Whether a crash was requested at `point` (or at any point, for the hold). */
export const crashesAt = (point: CrashPoint): boolean => crashPoints().includes(point);

/**
 * Block forever when the run asked for a crash at `point` — the step hangs, the test
 * sends SIGKILL, and the restart continues from the store. Never resolves when armed;
 * resolves immediately (a microtask, so the caller's ordering is unchanged) otherwise.
 */
export function crashPoint(point: CrashPoint): Promise<void> {
	if (!crashesAt(point)) return Promise.resolve();
	// The hang IS the test hook: a promise that never resolves.
	return new Promise<void>(() => {});
}
