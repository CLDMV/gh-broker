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
import { scrubGithub } from "../src/scrub/github.ts";

/** A fake Octokit that answers by route; a function answer receives the request params. */
/** The extra routes the completed destruction read walks (slice 3): totals, lists, GraphQL. */
const DESTRUCTION_ROUTES: Record<string, unknown> = {
	"GET /repos/{owner}/{repo}/actions/artifacts": { total_count: 0 },
	"GET /repos/{owner}/{repo}/actions/secrets": { total_count: 0 },
	"GET /repos/{owner}/{repo}/dependabot/secrets": { total_count: 0 },
	"GET /repos/{owner}/{repo}/codespaces/secrets": { total_count: 0 },
	"GET /repos/{owner}/{repo}/keys": [],
	"GET /repos/{owner}/{repo}/security-advisories": [],
	"GET /repos/{owner}/{repo}/releases": [],
	"GET /repos/{owner}/{repo}/environments": { environments: [{ name: "prod" }] },
	"GET /repos/{owner}/{repo}/environments/{environment_name}": {},
	"GET /repos/{owner}/{repo}/environments/{environment_name}/variables": { total_count: 0, variables: [] },
	"GET /repos/{owner}/{repo}/environments/{environment_name}/secrets": { total_count: 0 },
	"POST /graphql": {
		data: { repository: { pullRequests: { totalCount: 0 }, discussions: { totalCount: 0 }, packages: { totalCount: 0 } } }
	}
};

const octokit = (routes: Record<string, unknown>): any => ({
	request: vi.fn(async (route: string, params: Record<string, unknown>) => {
		const answer = routes[route];
		if (answer === undefined) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
		if (answer instanceof Error) throw answer;
		return { data: typeof answer === "function" ? (answer as (p: Record<string, unknown>) => unknown)(params) : answer };
	})
});

describe("the destruction-set read", () => {
	it("maps the repo GET's fields and reads the projects list only when projects are on", async () => {
		const ok = octokit({
			...DESTRUCTION_ROUTES,
			"GET /repos/{owner}/{repo}": {
				forks_count: 3,
				stargazers_count: 9,
				subscribers_count: 4,
				has_wiki: true,
				has_pages: true,
				has_projects: true,
				owner: { type: "Organization" }
			},
			"GET /repos/{owner}/{repo}/projects": [{ id: 1 }, { id: 2 }]
		});
		const set = await readDestructionSet(ok, "example-org", "repo", 11);
		expect(set).toMatchObject({
			forks: 3,
			stars: 9,
			watchers: 4,
			wiki: true,
			pages: true,
			projects: 2,
			// The completed read (slice 3): PRs, discussions and Packages via GraphQL, the
			// secret counts from the totals endpoints, deploy keys and advisories from the lists.
			pullRequests: 0,
			discussions: 0,
			packages: 0,
			actionsArtifacts: 0,
			deployKeys: 0,
			securityAdvisories: 0,
			releases: 0,
			releaseAssets: 0
		});
		expect(set.secrets).toEqual({ repo: 0, environment: 0, dependabot: 0, codespaces: 0 }); // counts only, never values
		expect(ok.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/projects", {
			owner: "example-org",
			repo: "repo",
			per_page: 100,
			page: 1
		});
	});

	it("counts zero projects when they are off, and nulls what the repo GET omits", async () => {
		const off = octokit({
			...DESTRUCTION_ROUTES,
			"GET /repos/{owner}/{repo}": { has_wiki: false, has_pages: false, has_projects: false }
		});
		const set = await readDestructionSet(off, "example-org", "repo", 11);
		expect(set.projects).toBe(0);
		expect(set.forks).toBeNull();
		expect(set.wiki).toBe(false);
		const sparse = octokit({ ...DESTRUCTION_ROUTES, "GET /repos/{owner}/{repo}": {} });
		const bare = await readDestructionSet(sparse, "example-org", "repo", 11);
		expect(bare.wiki).toBe(false);
		expect(bare.stars).toBeNull();
	});
});

describe("the all-issues count", () => {
	it("counts closed issues too (state: all), PRs excluded — a closed issue is destroyed just as dead", async () => {
		const ok = octokit({
			"GET /repos/{owner}/{repo}/issues": [
				{ number: 1, state: "open" },
				{ number: 2, state: "closed", pull_request: { url: "x" } },
				{ number: 3, state: "closed" }
			]
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.allIssues("example-org/repo")).resolves.toEqual({ count: 2, lowest: 1 });
		expect(ok.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/issues", expect.objectContaining({ state: "all" }));
	});

	it("paginates past an all-PR page — a page of 100 PRs is not zero issues", async () => {
		const prPage = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, pull_request: { url: `x/${i}` } }));
		const ok = octokit({
			"GET /repos/{owner}/{repo}/issues": (params: Record<string, unknown>) => {
				const page = Number(params.page ?? 1);
				if (page === 1) return prPage;
				return [{ number: 101 }]; // one real issue after 100 PRs
			}
		});
		await expect(holdingIssueCount(ok, "example-org", "repo")).resolves.toBe(1);
		expect(ok.request).toHaveBeenCalledTimes(2);
	});

	it("stops at a short page and reports a lower bound past the page cap", async () => {
		const ok = octokit({
			"GET /repos/{owner}/{repo}/issues": (params: Record<string, unknown>) =>
				Number(params.page ?? 1) < 3 ? Array.from({ length: 100 }, (_, i) => ({ number: i })) : [{ number: 1 }]
		});
		await expect(holdingIssueCount(ok, "example-org", "repo")).resolves.toBe(201);
		// 10 full pages: the walk stops and reports the partial count, a lower bound.
		const full = octokit({ "GET /repos/{owner}/{repo}/issues": () => Array.from({ length: 100 }, (_, i) => ({ number: i })) });
		await expect(holdingIssueCount(full, "example-org", "repo")).resolves.toBe(1000);
		expect(full.request).toHaveBeenCalledTimes(10);
	});
});

describe("the daemon implementation bounds its reads", () => {
	const capture: Array<Record<string, unknown>> = [];
	const fake = (): any => ({
		request: vi.fn(async (route: string, params: Record<string, unknown>) => {
			capture.push({ route, ...params });
			if (route.includes("repos/{owner}/{repo}/issues")) return { data: [] };
			if (route === "GET /repos/{owner}/{repo}") return { data: { id: 1, full_name: "example-org/holding" } };
			return { data: [] };
		})
	});

	it("passes an abort signal when a timeout is configured, and none when it is not", async () => {
		const bounded = scrubGithub(fake, "example-org/holding", { timeoutMs: 5_000 });
		await bounded.holdingIssues();
		expect("signal" in capture.at(-1)!).toBe(true);
		const unbounded = scrubGithub(fake, "example-org/holding");
		await unbounded.identity("example-org/holding");
		expect("signal" in capture.at(-1)!).toBe(false);
	});
});

describe("the abort transfer back", () => {
	it("resolves the destination by the OLD REPO's id and asserts the node id before transferring", async () => {
		// GET /repositories/{id} answers GitHub's real shape (id, node_id, full_name, ...).
		const ok = octokit({
			"GET /repositories/{repo_id}": { id: 11, node_id: "R_kgDOOld", full_name: "example-org/repo", owner: { login: "example-org" } },
			"POST /graphql": (params: Record<string, unknown>) => {
				const query = String(params.query ?? "");
				if (query.includes("transferIssue")) return { data: { transferIssue: { issue: { number: 9 } } } };
				return { data: { repository: { id: "R_kgDOOld" } } }; // the destination's node id
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		const out = await gh.transferNode("I_kwDOIssue", 11); // the chain's OLD REPO's id
		expect(out).toEqual({ number: 9, fullName: "example-org/repo" });
		const [, mutation] = ok.request.mock.calls.find(([, p]) => String((p as Record<string, unknown>).query).includes("transferIssue"))!;
		expect((mutation as Record<string, unknown>).variables).toEqual({ issueId: "I_kwDOIssue", repositoryId: "R_kgDOOld" });
		// The node id was resolved from the id-resolved name, never from holding.
		expect(ok.request).toHaveBeenCalledWith(
			"POST /graphql",
			expect.objectContaining({ variables: { owner: "example-org", repo: "repo" } })
		);
	});

	it("a gone old id throws 404 (refundable) — a squatter at the old name is never consulted", async () => {
		const ok = octokit({ "GET /repositories/{repo_id}": Object.assign(new Error("Not Found"), { status: 404 }) });
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.transferNode("I_kwDOIssue", 11)).rejects.toMatchObject({ status: 404 });
		expect(ok.request).toHaveBeenCalledTimes(1); // no GraphQL call at all
	});
});

describe("the id-resolved identity", () => {
	it("GET /repositories/{id} gives the current name (a rename follows the id); 404 is none", async () => {
		const ok = octokit({
			"GET /repositories/{repo_id}": { id: 11, node_id: "R_kgDO", full_name: "example-org/renamed", owner: { login: "example-org" } }
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.identityById(11)).resolves.toEqual({ id: 11, fullName: "example-org/renamed" });
		const gone = octokit({ "GET /repositories/{repo_id}": Object.assign(new Error("Not Found"), { status: 404 }) });
		await expect(scrubGithub(() => gone, "example-org/holding").identityById(11)).resolves.toBeUndefined();
		const broken = octokit({ "GET /repositories/{repo_id}": Object.assign(new Error("boom"), { status: 500 }) });
		await expect(scrubGithub(() => broken, "example-org/holding").identityById(11)).rejects.toMatchObject({ status: 500 });
	});
});

describe("the issue node read", () => {
	it("reads the node id, the repository's databaseId and the creation time — one query", async () => {
		// GitHub's Issue.id is a STRING node id; the numeric id is Repository.databaseId.
		const ok = octokit({
			"POST /graphql": { data: { repository: { databaseId: 11, issue: { id: "I_kwDOA", createdAt: "2026-11-01T10:00:00Z" } } } }
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.issueNode("example-org/repo", 4)).resolves.toEqual({
			nodeId: "I_kwDOA",
			repoId: 11,
			createdAt: "2026-11-01T10:00:00Z"
		});
		const [, q] = ok.request.mock.calls[0]!;
		expect(String((q as Record<string, unknown>).query)).toContain("databaseId");
	});

	it("a string repository id (the old shape) is refused: databaseId is the numeric id", async () => {
		const ok = octokit({ "POST /graphql": { data: { repository: { databaseId: "R_kgDO", issue: { id: "I_kwDOA", createdAt: "x" } } } } });
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.issueNode("example-org/repo", 4)).rejects.toThrow(/could not be read/);
	});
});

describe("the transfer to holding", () => {
	it("is the GraphQL transferIssue mutation: the issue's node id and the destination's node id", async () => {
		const ok = octokit({
			"POST /graphql": (params: Record<string, unknown>) => {
				const query = String(params.query ?? "");
				if (query.includes("transferIssue")) return { data: { transferIssue: { issue: { id: "I_newNode", number: 1 } } } };
				if (query.includes("createdAt"))
					return { data: { repository: { databaseId: 11, issue: { id: "I_kwDOA", createdAt: "2026-11-01T10:00:00Z" } } } };
				return { data: { repository: { id: "R_kgDOHolding" } } };
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.transferIssueToHolding("example-org/repo", 4)).resolves.toEqual({ nodeId: "I_newNode", number: 1 });
		const [, mutation] = ok.request.mock.calls.find(([, p]) => String((p as Record<string, unknown>).query).includes("transferIssue"))!;
		expect((mutation as Record<string, unknown>).variables).toEqual({ issueId: "I_kwDOA", repositoryId: "R_kgDOHolding" });
	});
});

describe("the adoption search", () => {
	it("finds the holding issue transferred from the chain's repo by its preserved creation time", async () => {
		const ok = octokit({
			"POST /graphql": {
				data: {
					repository: {
						issues: {
							pageInfo: { hasNextPage: false, endCursor: null },
							nodes: [
								{
									id: "I_other",
									number: 5,
									createdAt: "2026-11-01T10:00:00Z",
									timelineItems: { nodes: [{ from: { databaseId: 99 } }] } // another chain's repo
								},
								{
									id: "I_mine",
									number: 1,
									createdAt: "2026-11-01T10:00:00Z",
									timelineItems: { nodes: [{ from: { databaseId: 11 } }] }
								}
							]
						}
					}
				}
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.findTransferredIssue(11, "2026-11-01T10:00:00Z")).resolves.toEqual({ nodeId: "I_mine", number: 1 });
	});

	it("no match is undefined; two matches are a failed read", async () => {
		const none = octokit({
			"POST /graphql": { data: { repository: { issues: { pageInfo: { hasNextPage: false }, nodes: [] } } } }
		});
		await expect(scrubGithub(() => none, "example-org/holding").findTransferredIssue(11, "2026-11-01T10:00:00Z")).resolves.toBeUndefined();
		const two = octokit({
			"POST /graphql": {
				data: {
					repository: {
						issues: {
							pageInfo: { hasNextPage: false },
							nodes: [
								{ id: "I_a", number: 1, createdAt: "2026-11-01T10:00:00Z", timelineItems: { nodes: [{ from: { databaseId: 11 } }] } },
								{ id: "I_b", number: 2, createdAt: "2026-11-01T10:00:00Z", timelineItems: { nodes: [{ from: { databaseId: 11 } }] } }
							]
						}
					}
				}
			}
		});
		await expect(scrubGithub(() => two, "example-org/holding").findTransferredIssue(11, "2026-11-01T10:00:00Z")).rejects.toThrow(
			/ambiguous/
		);
	});
});

describe("the npm provenance gate", () => {
	const pkg = Buffer.from(JSON.stringify({ name: "@example/pkg" }), "utf8").toString("base64");

	it("treats only a registry 404 as not published; any other status fails the read", async () => {
		const ok = octokit({ "GET /repos/{owner}/{repo}/contents/{path}": { content: pkg } });
		const gh = scrubGithub(() => ok, "example-org/holding");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
		);
		try {
			await expect(gh.npmProvenance("example-org/repo")).resolves.toEqual({ provenance: false, packages: [] });
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }))
			);
			await expect(gh.npmProvenance("example-org/repo")).rejects.toThrow(/the npm registry returned 503/);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("reads provenance from the packument's version attestations, with the scoped URL form", async () => {
		const ok = octokit({ "GET /repos/{owner}/{repo}/contents/{path}": { content: pkg } });
		const gh = scrubGithub(() => ok, "example-org/holding");
		const fetchMock = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ versions: { "1.0.0": { dist: { attestations: { provenance: {} } } } } })
		}));
		vi.stubGlobal("fetch", fetchMock);
		try {
			await expect(gh.npmProvenance("example-org/repo")).resolves.toEqual({ provenance: true, packages: ["@example/pkg"] });
			// A scoped name is `@scope%2fname` on the registry: the @ stays literal, the /
			// is percent-encoded. encodeURIComponent would encode the @ too.
			expect(fetchMock).toHaveBeenCalledWith("https://registry.npmjs.org/@example%2Fpkg", expect.anything());
		} finally {
			vi.unstubAllGlobals();
		}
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
