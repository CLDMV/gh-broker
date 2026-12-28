/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-snapshot-properties.test.vitest.mts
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

/** A custom properties list that GitHub sends in pages is saved whole. */

import { describe, expect, it } from "vitest";
import { readSnapshot } from "../src/core/verbs/scrub/snapshot.ts";

const R = "GET /repos/{owner}/{repo}";

/** A repo of a user with nothing in it but what `properties` answers. */
const octokit = (properties: (page: number) => { data: unknown; headers: Record<string, string> }) => {
	const routes: Record<string, unknown> = {
		[R]: { id: 11, owner: { type: "User" }, default_branch: "main", private: true },
		[`${R}/labels`]: [],
		[`${R}/milestones`]: [],
		[`${R}/hooks`]: [],
		[`${R}/collaborators`]: [],
		[`${R}/teams`]: [],
		[`${R}/actions/variables`]: { total_count: 0, variables: [] },
		[`${R}/environments`]: { total_count: 0, environments: [] },
		[`${R}/actions/permissions`]: { enabled: true, allowed_actions: "all" },
		[`${R}/issues`]: [],
		"POST /graphql": { data: { repository: { pinnedIssues: { nodes: [] } } } }
	};
	const request = async (route: string, params: { page?: number } = {}) => {
		if (route === `${R}/properties/values`) return properties(params.page ?? 1);
		if (!(route in routes)) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
		return { data: routes[route], headers: {} };
	};
	return { request } as never;
};

describe("the snapshot's custom properties", () => {
	it("are those of every page GitHub links to", async () => {
		const snap = await readSnapshot(
			octokit((page) => ({
				data: [{ property_name: `p${page}`, value: "v" }],
				headers: page === 1 ? { link: '<https://api.github.com/x?page=2>; rel="next"' } : {}
			})),
			"example-org",
			"repo",
			11
		);
		expect(snap.kinds.custom_properties).toEqual([
			{ property_name: "p1", value: "v" },
			{ property_name: "p2", value: "v" }
		]);
	});
});
