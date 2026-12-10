/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/lock-reason.ts
 *	@Date: 2026-12-05T00:00:00-08:00 (1796457600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:29-08:00 (1796802569)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The lock reasons GitHub's issue-lock endpoint accepts
 * (https://docs.github.com/en/rest/issues/issues#lock-an-issue): the
 * snapshot's captured `active_lock_reason` is one of these or it reads as
 * null, so no foreign string ever reaches the PATCH (round-3 item 5).
 */

export const LOCK_REASONS = ["off-topic", "too heated", "resolved", "spam"] as const;

export type LockReason = (typeof LOCK_REASONS)[number];

const LOCK_REASON_SET: ReadonlySet<string> = new Set(LOCK_REASONS);

export function isLockReason(v: unknown): v is LockReason {
	return typeof v === "string" && LOCK_REASON_SET.has(v);
}
