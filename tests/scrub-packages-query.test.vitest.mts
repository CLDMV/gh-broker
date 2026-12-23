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

const names = (from: number, to: number): Array<{ id: string; name: string }> =>
	Array.from({ length: to - from }, (_, i) => ({ id: `id-${from + i}`, name: `pkg-${from + i}` }));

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
	it("asks for a page: the packages connection carries `first`", async () => {
		const queries: string[] = [];
		await read((query) => {
			queries.push(query);
			return answer(page(1, names(0, 1)));
		});
		const packages = /packages\s*\(([^)]*)\)/.exec(queries[0] ?? "");
		expect(packages?.[1]).toMatch(/first:\s*100/);
	});

	it("reads the names and the total when they agree", async () => {
		const set = await read(() => answer(page(2, names(0, 2))));
		expect(set.packages).toBe(2);
		expect(set.identities?.packages).toEqual(["pkg-0", "pkg-1"]);
		expect(set.pullRequests).toBe(2);
		expect(set.discussions).toBe(3);
	});

	it("walks every page by pageInfo and compares the names with the total", async () => {
		const seen: unknown[] = [];
		const set = await read((query, variables) => {
			if (variables.after === undefined) return answer(page(150, names(0, 100), "c1"));
			seen.push(variables.after);
			expect(query).toMatch(/first:\s*100/);
			return { data: { repository: { packages: page(150, names(100, 150)) } } };
		});
		expect(seen).toEqual(["c1"]);
		expect(set.packages).toBe(150);
		expect(set.identities?.packages).toHaveLength(150);
	});

	it("names fewer than the total: the packages are unknown, not unchanged", async () => {
		const set = await read(() => answer(page(3, names(0, 2))));
		expect(set.packages).toBeNull();
	});

	it("a count with no names read is unknown", async () => {
		const set = await read(() => answer({ totalCount: 4 }));
		expect(set.packages).toBeNull();
	});

	it("a later page that fails leaves the packages unknown", async () => {
		const set = await read((_query, variables) =>
			variables.after === undefined ? answer(page(150, names(0, 100), "c1")) : { errors: [{ message: "boom" }] }
		);
		expect(set.packages).toBeNull();
	});

	it("a next page with no cursor leaves the packages unknown", async () => {
		const set = await read(() => answer({ totalCount: 150, pageInfo: { hasNextPage: true, endCursor: null }, nodes: names(0, 100) }));
		expect(set.packages).toBeNull();
	});

	it("a walk past the page cap leaves the packages unknown", async () => {
		const set = await read((_query, variables) => {
			const n = variables.after === undefined ? 0 : Number(String(variables.after).slice(1));
			const body = page(5000, names(n * 100, n * 100 + 100), `c${n + 1}`);
			return variables.after === undefined ? answer(body) : { data: { repository: { packages: body } } };
		});
		expect(set.packages).toBeNull();
	});

	it("an error from GitHub leaves the counts unknown, as before", async () => {
		const set = await read(() => ({ errors: [{ message: "You must provide a first or last value" }] }));
		expect(set.packages).toBeNull();
		expect(set.pullRequests).toBeNull();
	});

	it("one package twice, one missing, with the total still matching: unknown", async () => {
		const set = await read((_q, v) =>
			v.after === undefined
				? answer(page(150, names(0, 100), "c1"))
				: { data: { repository: { packages: page(150, [{ id: "id-99", name: "pkg-99" }, ...names(100, 149)]) } } }
		);
		expect(set.packages).toBeNull();
	});

	it("packages of different types sharing a name are two packages", async () => {
		const set = await read(() =>
			answer(
				page(2, [
					{ id: "id-a", name: "same" },
					{ id: "id-b", name: "same" }
				])
			)
		);
		expect(set.packages).toBe(2);
		expect(set.identities?.packages).toEqual(["same", "same"]);
	});

	it("an entry with no name or no id is unknown", async () => {
		expect((await read(() => answer(page(2, [{ id: "a", name: "a" }, { id: "b" }])))).packages).toBeNull();
		expect((await read(() => answer(page(2, [{ id: "a", name: "a" }, { name: "b" }])))).packages).toBeNull();
	});

	it("a later page with another total, or none, is unknown", async () => {
		const other = await read((_q, v) =>
			v.after === undefined ? answer(page(150, names(0, 100), "c1")) : { data: { repository: { packages: page(151, names(100, 150)) } } }
		);
		expect(other.packages).toBeNull();
		const missing = await read((_q, v) =>
			v.after === undefined
				? answer(page(150, names(0, 100), "c1"))
				: { data: { repository: { packages: { pageInfo: { hasNextPage: false }, nodes: names(100, 150) } } } }
		);
		expect(missing.packages).toBeNull();
	});

	it("zero packages is 0", async () => {
		expect((await read(() => answer(page(0, [])))).packages).toBe(0);
	});

	it("data together with errors is unknown for all three counts", async () => {
		const set = await read(() => ({ ...answer(page(0, [])), errors: [{ message: "FORBIDDEN" }] }));
		expect([set.packages, set.pullRequests, set.discussions]).toEqual([null, null, null]);
	});
});
