/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/max-number.ts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796208000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The chain's `maxNumber` read (design #291 §3): the highest issue, PR or discussion
 * number — issues and PRs share the sequence, and REST's issue list carries both, so the
 * newest-created item's number is the highest. Discussions share the sequence too but are
 * GraphQL-only; they are not counted here yet (a chain whose max comes from a discussion
 * undercounts until the snapshot slice reads them — noted in the slice's report). Pure:
 * the Octokit client is injected.
 */

import type { Octokit } from "@octokit/core";

/** The highest issue/PR number in `owner/repo` (0 when it has none). Throws on a failed request. */
export async function maxIssueNumber(octokit: Octokit, owner: string, repo: string, opts: { signal?: AbortSignal } = {}): Promise<number> {
	const res = await octokit.request("GET /repos/{owner}/{repo}/issues", {
		owner,
		repo,
		state: "all",
		sort: "created",
		direction: "desc",
		per_page: 1,
		...(opts.signal ? { signal: opts.signal } : {})
	});
	const first = Array.isArray(res.data) ? (res.data[0] as { number?: unknown } | undefined) : undefined;
	return first && typeof first.number === "number" ? first.number : 0;
}
