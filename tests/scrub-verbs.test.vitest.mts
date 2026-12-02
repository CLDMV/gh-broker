/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-verbs.test.vitest.mts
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
 * The scrub verbs' GitHub reads (design #291 §3/§3b/§4a), pure over a mocked Octokit: the
 * destruction set (the repo GET's fields, the projects list, everything else left null and
 * marked), the chain's maxNumber, and the holding repo's issue count and SCRUB-LOCK.json
 * marker (no token in it, sha-checked replace).
 */

import { describe, it, expect, vi } from "vitest";
import { readDestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { maxIssueNumber } from "../src/core/verbs/scrub/max-number.ts";
import { HOLDING_MARKER, holdingIssueCount, readHoldingMarker, writeHoldingMarker } from "../src/core/verbs/scrub/holding-lock.ts";

/** A fake Octokit that answers by route. */
const octokit = (routes: Record<string, unknown>): any => ({
	request: vi.fn(async (route: string) => {
		const answer = routes[route];
		if (answer === undefined) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
		if (answer instanceof Error) throw answer;
		return { data: answer };
	})
});

describe("the destruction-set read", () => {
	it("maps the repo GET's fields and reads the projects list only when projects are on", async () => {
		const ok = octokit({
			"GET /repos/{owner}/{repo}": {
				forks_count: 3,
				stargazers_count: 9,
				subscribers_count: 4,
				has_wiki: true,
				has_pages: true,
				has_projects: true
			},
			"GET /repos/{owner}/{repo}/projects": [{ id: 1 }, { id: 2 }]
		});
		const set = await readDestructionSet(ok, "example-org", "repo");
		expect(set).toMatchObject({ forks: 3, stars: 9, watchers: 4, wiki: true, pages: true, projects: 2 });
		// The fields this slice's reads don't cover stay null, and the summary marks them.
		expect(set.pullRequests).toBeNull();
		expect(set.secrets).toEqual({ repo: null, environment: null, dependabot: null, codespaces: null });
		expect(ok.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/projects", { owner: "example-org", repo: "repo", per_page: 100 });
	});

	it("counts zero projects when they are off, and nulls what the repo GET omits", async () => {
		const off = octokit({
			"GET /repos/{owner}/{repo}": { has_wiki: false, has_pages: false, has_projects: false }
		});
		const set = await readDestructionSet(off, "example-org", "repo");
		expect(set.projects).toBe(0);
		expect(set.forks).toBeNull();
		expect(set.wiki).toBe(false);
		const sparse = octokit({ "GET /repos/{owner}/{repo}": {} });
		const bare = await readDestructionSet(sparse, "example-org", "repo");
		expect(bare.wiki).toBe(false);
		expect(bare.stars).toBeNull();
	});
});

describe("the maxNumber read", () => {
	it("takes the newest issue's number (issues and PRs share the sequence) and 0 when none", async () => {
		const ok = octokit({
			"GET /repos/{owner}/{repo}/issues": [{ number: 41 }, { number: 40 }]
		});
		await expect(maxIssueNumber(ok, "example-org", "repo")).resolves.toBe(41);
		expect(ok.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/issues", {
			owner: "example-org",
			repo: "repo",
			state: "all",
			sort: "created",
			direction: "desc",
			per_page: 1
		});
		const empty = octokit({ "GET /repos/{owner}/{repo}/issues": [] });
		await expect(maxIssueNumber(empty, "example-org", "repo")).resolves.toBe(0);
	});
});

describe("the holding reads", () => {
	it("counts open issues, PRs excluded", async () => {
		const ok = octokit({
			"GET /repos/{owner}/{repo}/issues": [
				{ number: 1 },
				{ number: 2, pull_request: { url: "https://api.github.com/repos/example-org/repo/pulls/2" } },
				{ number: 3 }
			]
		});
		await expect(holdingIssueCount(ok, "example-org", "repo")).resolves.toBe(2);
	});

	it("reads the marker's sha and content, and 404 means none", async () => {
		const content = Buffer.from(JSON.stringify({ scrubId: "scrub-1", user: "repo" }), "utf8").toString("base64");
		const ok = octokit({
			"GET /repos/{owner}/{repo}/contents/{path}": { sha: "abc123", content }
		});
		const marker = await readHoldingMarker(ok, "example-org", "repo");
		expect(marker).toEqual({ sha: "abc123", content: { scrubId: "scrub-1", user: "repo" } });
		expect(ok.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/contents/{path}", {
			owner: "example-org",
			repo: "repo",
			path: HOLDING_MARKER
		});
		const gone = octokit({ "GET /repos/{owner}/{repo}/contents/{path}": Object.assign(new Error("Not Found"), { status: 404 }) });
		await expect(readHoldingMarker(gone, "example-org", "repo")).resolves.toBeUndefined();
		const broken = octokit({ "GET /repos/{owner}/{repo}/contents/{path}": Object.assign(new Error("boom"), { status: 500 }) });
		await expect(readHoldingMarker(broken, "example-org", "repo")).rejects.toMatchObject({ status: 500 });
	});

	it("writes the marker base64-encoded, with the sha only when replacing", async () => {
		const ok = octokit({ "PUT /repos/{owner}/{repo}/contents/{path}": {} });
		await writeHoldingMarker(ok, "example-org", "repo", { scrubId: "scrub-1", chains: [{ repo: "example-org/repo", phase: "open" }] });
		const [, create] = ok.request.mock.calls[0]!;
		expect(create.path).toBe(HOLDING_MARKER);
		expect(create.sha).toBeUndefined();
		expect(create.message).toBe("repo-scrub: acquire the holding lock for scrub-1");
		const body = JSON.parse(Buffer.from(create.content, "base64").toString("utf8"));
		expect(body).toEqual({ scrubId: "scrub-1", chains: [{ repo: "example-org/repo", phase: "open" }] });
		expect(JSON.stringify(body)).not.toContain("token");
		await writeHoldingMarker(ok, "example-org", "repo", { scrubId: "scrub-1" }, "abc123");
		const [, replace] = ok.request.mock.calls[1]!;
		expect(replace.sha).toBe("abc123");
		expect(replace.message).toBe("repo-scrub: update the holding lock for scrub-1");
	});
});
