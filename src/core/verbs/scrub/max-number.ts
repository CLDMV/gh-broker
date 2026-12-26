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
 * The chain's `maxNumber` reads (design #291 §3). Issues, PRs and discussions share one row of
 * numbers, so the highest is the newest of them. REST's issue list carries issues and PRs;
 * discussions are GraphQL only and are read on their own. Pure: the Octokit client is injected.
 */

import type { Octokit } from "@octokit/core";
import { gql, req, withSignal } from "./rest.ts";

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

/** The newest discussion's number in `owner/repo` (0 when the list is empty). Anything but a list is an error, never none. */
export async function maxDiscussionNumber(
	octokit: Octokit,
	owner: string,
	repo: string,
	opts: { signal?: AbortSignal } = {}
): Promise<number> {
	const query = `query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){discussions(first:1 orderBy:{field:CREATED_AT direction:DESC}){nodes{number}}}}`;
	const envelope = await gql(octokit, query, { owner, repo }, { signal: opts.signal });
	const answer = envelope?.data as { repository?: { discussions?: { nodes?: Array<{ number?: unknown }> } | null } | null } | undefined;
	const nodes = answer?.repository?.discussions?.nodes;
	if (envelope?.errors || !Array.isArray(nodes)) throw new Error("the newest discussion could not be read");
	if (nodes.length === 0) return 0;
	const number = nodes[0]?.number;
	if (!Number.isInteger(number) || (number as number) < 1) throw new Error("the newest discussion has no valid number");
	return number as number;
}
