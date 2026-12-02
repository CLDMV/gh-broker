/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/destruction.ts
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
 * The destruction-set read (design #291 §3b, R4/M12): the broker reads what a deleting the
 * repo destroys, itself — the agent can't set or hide any of it, and the user's code is the
 * acknowledgement. Pure: the Octokit client is injected.
 *
 * This slice's reads are the repo GET and the projects list — the same facts the open
 * snapshot's first reads carry. Every field they can't answer stays `null`: the reserve
 * result marks it "not yet read" instead of claiming a count, and the growth check at
 * consume compares only the fields both sides read. Later slices widen the reads (search
 * for PRs, GraphQL for discussions and packages, the secrets endpoints for their counts)
 * and the nulls disappear.
 */

import type { Octokit } from "@octokit/core";
import type { DestructionSet } from "../../../scrub/types.ts";

const count = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

/**
 * Read the destruction set for `owner/repo`. Throws on any failed request — the caller
 * refuses (a set it cannot read is a set it cannot show or compare).
 */
export async function readDestructionSet(octokit: Octokit, owner: string, repo: string): Promise<DestructionSet> {
	const res = await octokit.request("GET /repos/{owner}/{repo}", { owner, repo });
	const d = res.data as {
		forks_count?: unknown;
		stargazers_count?: unknown;
		subscribers_count?: unknown;
		has_wiki?: unknown;
		has_pages?: unknown;
		has_projects?: unknown;
	};
	const set: DestructionSet = {
		forks: count(d.forks_count),
		pullRequests: null,
		discussions: null,
		wiki: d.has_wiki === true,
		projects: null,
		releases: null,
		releaseAssets: null,
		packages: null,
		pages: d.has_pages === true,
		actionsArtifacts: null,
		securityAdvisories: null,
		secrets: { repo: null, environment: null, dependabot: null, codespaces: null },
		deployKeys: null,
		stars: count(d.stargazers_count),
		watchers: count(d.subscribers_count)
	};
	if (d.has_projects === true) {
		const projects = await octokit.request("GET /repos/{owner}/{repo}/projects", { owner, repo, per_page: 100 });
		set.projects = Array.isArray(projects.data) ? projects.data.length : null;
	} else {
		set.projects = 0;
	}
	return set;
}
