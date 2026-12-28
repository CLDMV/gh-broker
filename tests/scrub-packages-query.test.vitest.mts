/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-packages-query.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798041600)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798041600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The destruction read's packages connection: it names its nodes, so it carries `first`,
 * walks `pageInfo`, and compares the names with `totalCount`. Names that don't add up to
 * the total, or that can't be read, leave the packages unknown (null), never unchanged.
 */

import { describe, it, expect, vi } from "vitest";
import { readDestructionSet } from "../src/core/verbs/scrub/destruction.ts";

type Params = Record<string, unknown>;
type GraphAnswer = (query: string, variables: Params) => unknown;

const REST: Record<string, unknown> = {
	"GET /repos/{owner}/{repo}": {
		forks_count: 0,
		stargazers_count: 0,
		subscribers_count: 0,
		has_wiki: false,
		has_pages: false,
		has_projects: false,
		owner: { type: "User" }
	},
	"GET /repos/{owner}/{repo}/actions/artifacts": { total_count: 0, artifacts: [] },
	"GET /repos/{owner}/{repo}/actions/secrets": { total_count: 0, secrets: [] },
	"GET /repos/{owner}/{repo}/dependabot/secrets": { total_count: 0, secrets: [] },
	"GET /repos/{owner}/{repo}/codespaces/secrets": { total_count: 0, secrets: [] },
	"GET /repos/{owner}/{repo}/forks": [],
	"GET /repos/{owner}/{repo}/keys": [],
	"GET /repos/{owner}/{repo}/security-advisories": [],
	"GET /repos/{owner}/{repo}/releases": []
};

const octokit = (graph: GraphAnswer): any => ({
	request: vi.fn(async (route: string, params: Params) => {
		if (route === "POST /graphql")
			return { data: graph(String(params.query), (params.variables ?? {}) as Params), status: 200, headers: {}, url: "" };
		const answer = REST[route];
		if (answer === undefined) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
		return { data: answer, status: 200, headers: {}, url: "" };
	})
});

const page = (total: number, nodes: Array<Record<string, unknown>>, next?: string): Record<string, unknown> => ({
	totalCount: total,
	pageInfo: { hasNextPage: next !== undefined, endCursor: next ?? null },
	nodes
});

const answer = (packages: unknown) => ({
	data: { repository: { pullRequests: { totalCount: 2 }, discussions: { totalCount: 3 }, packages } }
});

const read = (graph: GraphAnswer) => readDestructionSet(octokit(graph), "example-org", "example-repo", 11, {});

describe("the packages connection in the destruction read", () => {
	it("reads pull requests and discussions, and takes no packages from GraphQL", async () => {
		const set = await read(() => answer(page(2, [])));
		expect(set.packages).toBeNull();
		expect(set.identities?.packages).toBeUndefined();
		expect(set.pullRequests).toBe(2);
		expect(set.discussions).toBe(3);
	});

	it("an error from GitHub leaves the counts unknown, as before", async () => {
		const set = await read(() => ({ errors: [{ message: "You must provide a first or last value" }] }));
		expect(set.packages).toBeNull();
		expect(set.pullRequests).toBeNull();
	});

	it("data together with errors is unknown for all three counts", async () => {
		const set = await read(() => ({ ...answer(page(0, [])), errors: [{ message: "FORBIDDEN" }] }));
		expect([set.packages, set.pullRequests, set.discussions]).toEqual([null, null, null]);
	});
});
