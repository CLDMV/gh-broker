/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/max-number.ts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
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
 * The chain's `maxNumber` read (design #291 §3): the highest issue, PR or discussion
 * number — issues and PRs share the sequence, and REST's issue list carries both, so the
 * newest-created item's number is the highest. Discussions share the sequence too but are
 * GraphQL-only; they are not counted here yet (a chain whose max comes from a discussion
 * undercounts until the snapshot slice reads them — noted in the slice's report). Pure:
 * the Octokit client is injected.
 */

import type { Octokit } from "@octokit/core";
import { req, withSignal } from "./rest.ts";

/** The highest issue/PR number in `owner/repo` (0 when it has none). Throws on a failed request. */
export async function maxIssueNumber(octokit: Octokit, owner: string, repo: string, opts: { signal?: AbortSignal } = {}): Promise<number> {
	const res = await req(octokit, "GET /repos/{owner}/{repo}/issues", {
		owner,
		repo,
		state: "all",
		sort: "created",
		direction: "desc",
		per_page: 1,
		...withSignal({ signal: opts.signal })
	});
	// Only an array is an answer: anything else is a wrong read, never "no issues".
	if (!Array.isArray(res.data)) throw new Error("GET /repos/{owner}/{repo}/issues did not return an array");
	const first = res.data[0];
	if (first === undefined) return 0;
	if (!Number.isInteger(first.number) || first.number < 0) throw new Error("the newest issue has no valid number");
	return first.number;
}
