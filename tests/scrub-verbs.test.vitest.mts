/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-verbs.test.vitest.mts
 *	@Date: 2026-12-08T16:59:31+00:00 (1796749171)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:39-08:00 (1796802579)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

describe("the abort transfer back", () => {
	it("resolves the destination's node id from the NAME the caller resolved, then transfers", async () => {
		// The destination name is the live repo at the chain's name, its id compared by the
		// service; the seam resolves the node id from that name and the mutation names it.
		const ok = octokit({
			"POST /graphql": (params: Record<string, unknown>) => {
				const query = String(params.query ?? "");
				if (query.includes("transferIssue")) return { data: { transferIssue: { issue: { number: 9 } } } };
				return { data: { repository: { id: "R_kgDOOld" } } }; // the destination's node id
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		const out = await gh.transferNode("I_kwDOIssue", "example-org/repo"); // the caller-resolved destination name
		expect(out).toEqual({ number: 9, fullName: "example-org/repo" });
		const [, mutation] = ok.request.mock.calls.find(([, p]) => String((p as Record<string, unknown>).query).includes("transferIssue"))!;
		expect((mutation as Record<string, unknown>).variables).toEqual({ issueId: "I_kwDOIssue", repositoryId: "R_kgDOOld" });
		// The node id was resolved from the destination's name, never from holding.
		expect(ok.request).toHaveBeenCalledWith(
			"POST /graphql",
			expect.objectContaining({ variables: { owner: "example-org", repo: "repo" } })
		);
	});

	it("a destination name that is not an owner/repo shape is a hard error, with no GraphQL call", async () => {
		const ok = octokit({ "POST /graphql": { data: {} } });
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.transferNode("I_kwDOIssue", "not-a-repo")).rejects.toThrow(/not an owner\/repo name/);
		expect(ok.request).not.toHaveBeenCalled();
	});
});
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
	"GET /repos/{owner}/{repo}/actions/secrets": { total_count: 0, secrets: [] },
	"GET /repos/{owner}/{repo}/dependabot/secrets": { total_count: 0, secrets: [] },
	"GET /repos/{owner}/{repo}/codespaces/secrets": { total_count: 0, secrets: [] },
	"GET /repos/{owner}/{repo}/forks": [
		{ id: 101, full_name: "example-org/fork-a" },
		{ id: 102, full_name: "example-org/fork-b" },
		{ id: 103, full_name: "example-org/fork-c" }
	],
	"GET /repos/{owner}/{repo}/keys": [],
	"GET /repos/{owner}/{repo}/security-advisories": [],
	"GET /repos/{owner}/{repo}/releases": [],
	"GET /repos/{owner}/{repo}/environments": { environments: [{ name: "prod" }] },
	"GET /repos/{owner}/{repo}/environments/{environment_name}": {},
	"GET /repos/{owner}/{repo}/environments/{environment_name}/variables": { total_count: 0, variables: [] },
	"GET /repos/{owner}/{repo}/environments/{environment_name}/secrets": { total_count: 0, secrets: [] },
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
	it("a user-owned repo never walks the environments route: its environment secrets read unknown", async () => {
		const ok = octokit({
			...DESTRUCTION_ROUTES,
			// The repo GET answers a USER owner; the environments routes are present in the
			// spread — the explicit assertion below is what enforces that no walk happened.
			"GET /repos/{owner}/{repo}": {
				forks_count: 0,
				stargazers_count: 1,
				subscribers_count: 1,
				has_wiki: false,
				has_pages: false,
				has_projects: false,
				owner: { type: "User" }
			}
		});
		const set = await readDestructionSet(ok, "scrub-bot", "own-repo", 11);
		// The environments of a repo no organization owns are not read, so the count is unknown.
		expect(set.secrets.environment).toBeNull();
		expect(ok.request).not.toHaveBeenCalledWith("GET /repos/{owner}/{repo}/environments", expect.anything());
	});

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
		const set = await readDestructionSet(ok, "example-org", "repo", 11, { packages: async () => ({ known: true, items: [] }) });
		expect(set).toMatchObject({
			forks: 3,
			stars: 9,
			watchers: 4,
			wiki: true,
			pages: true,
			projects: 2,
			// The completed read (slice 3): PRs and discussions via GraphQL, Packages from their
			// own reader, the secret counts from the totals endpoints, deploy keys and advisories from the lists.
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
		expect(set.identities).toEqual({
			// The identities are the entries' NUMERIC ids (should-fix 2).
			forks: ["101", "102", "103"],
			deployKeys: [],
			securityAdvisories: [],
			releases: [],
			secrets: { repo: [], environment: [], dependabot: [], codespaces: [] }
		});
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
			"GET /repos/{owner}/{repo}": { has_wiki: false, has_pages: false, has_projects: false },
			"GET /repos/{owner}/{repo}/forks": []
		});
		const set = await readDestructionSet(off, "example-org", "repo", 11);
		expect(set.projects).toBe(0);
		// §3c: the forks walk is the count's authoritative source (the identities come from
		// the same walk), so an empty walk answers 0 where the repo GET omits forks_count.
		expect(set.forks).toBe(0);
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
			if (route === "POST /graphql") return { data: { data: { repository: { hasIssuesEnabled: true, issues: { totalCount: 0 } } } } };
			if (route === "GET /repos/{owner}/{repo}") return { data: { id: 1, full_name: "example-org/holding" } };
			return { data: [] };
		})
	});

	it("passes an abort signal when a timeout is configured, and none when it is not", async () => {
		const bounded = scrubGithub(fake, "example-org/holding", { timeoutMs: 5_000 });
		await bounded.holdingIssues();
		// The signal rides in Octokit's own `request` option (`request: { signal }`), never
		// smeared across the endpoint's params.
		expect((capture.at(-1) as { request?: { signal?: unknown } }).request?.signal).toBeDefined();
		const unbounded = scrubGithub(fake, "example-org/holding");
		await unbounded.identity("example-org/holding");
		expect((capture.at(-1) as { request?: { signal?: unknown } }).request?.signal).toBeUndefined();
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
		// The checked read fails closed: a mistyped databaseId THROWS (round-4 A2).
		await expect(gh.issueNode("example-org/repo", 4)).rejects.toThrow(/missing or mistyped/);
	});
});

describe("the transfer to holding", () => {
	it("is the GraphQL transferIssue mutation, with the node id the service already checked (no re-read by number)", async () => {
		const ok = octokit({
			"POST /graphql": (params: Record<string, unknown>) => {
				const query = String(params.query ?? "");
				if (query.includes("transferIssue")) return { data: { transferIssue: { issue: { id: "I_newNode", number: 1 } } } };
				return { data: { repository: { id: "R_kgDOHolding" } } };
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.transferIssueToHolding("I_checkedNode")).resolves.toEqual({ nodeId: "I_newNode", number: 1 });
		// Only two calls: the destination node id and the mutation — no issue re-read.
		expect(ok.request).toHaveBeenCalledTimes(2);
		const [, mutation] = ok.request.mock.calls.find(([, p]) => String((p as Record<string, unknown>).query).includes("transferIssue"))!;
		expect((mutation as Record<string, unknown>).variables).toEqual({ issueId: "I_checkedNode", repositoryId: "R_kgDOHolding" });
	});
});

describe("the node lookup by id", () => {
	it("node(id) answers the issue's number and its repository's databaseId", async () => {
		const ok = octokit({ "POST /graphql": { data: { node: { id: "I_kwDOA", number: 4, repository: { databaseId: 2 } } } } });
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.issueNodeById("I_kwDOA")).resolves.toEqual({ nodeId: "I_kwDOA", number: 4, repoDatabaseId: 2 });
	});

	it("a PROVEN absence is undefined; anything else is an outcome-unknown refusal", async () => {
		// The docs' node lookup: a nonexistent id gives a NOT_FOUND error
		// (https://docs.github.com/en/graphql/reference/queries#node).
		const notFound = octokit({ "POST /graphql": { errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node" }] } });
		await expect(scrubGithub(() => notFound, "example-org/holding").issueNodeById("I_gone")).resolves.toBeUndefined();
		const nodeless = octokit({ "POST /graphql": { data: { node: null } } });
		await expect(scrubGithub(() => nodeless, "example-org/holding").issueNodeById("I_gone")).resolves.toBeUndefined();
		// A server error is NOT gone: the callers would record a rebuild that never happened.
		const server = octokit({ "POST /graphql": { errors: [{ type: "INTERNAL_SERVER_ERROR", message: "boom" }] } });
		await expect(scrubGithub(() => server, "example-org/holding").issueNodeById("I_x")).rejects.toThrow(/outcome unknown/);
		const notIssue = octokit({ "POST /graphql": { data: { node: { id: "R_kgDO" } } } });
		await expect(scrubGithub(() => notIssue, "example-org/holding").issueNodeById("R_kgDO")).rejects.toThrow(/outcome unknown/);
	});
});

describe("the adoption search", () => {
	const node = (id: string, number: number, fromDatabaseId: number | undefined) => ({
		id,
		number,
		createdAt: "2026-11-01T10:00:00Z",
		timelineItems: { nodes: fromDatabaseId === undefined ? [] : [{ fromRepository: { databaseId: fromDatabaseId } }] }
	});

	it("matches on the TransferredEvent's fromRepository (the docs' field name)", async () => {
		const ok = octokit({
			"POST /graphql": {
				data: {
					repository: {
						issues: {
							pageInfo: { hasNextPage: false, endCursor: null },
							nodes: [node("I_other", 5, 99), node("I_mine", 1, 11)] // another chain's repo, then mine
						}
					}
				}
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.findTransferredIssue(11, "2026-11-01T10:00:00Z")).resolves.toEqual({ nodeId: "I_mine", number: 1 });
		const [, q] = ok.request.mock.calls[0]!;
		expect(String((q as Record<string, unknown>).query)).toContain("fromRepository");
	});

	it("walks every page before answering — no-match is only real at the end of the list", async () => {
		let page = 0;
		const ok = octokit({
			"POST /graphql": () => {
				page++;
				if (page === 1)
					return { data: { repository: { issues: { pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [node("I_a", 1, 99)] } } } };
				return { data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node("I_b", 2, 11)] } } } };
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.findTransferredIssue(11, "2026-11-01T10:00:00Z")).resolves.toEqual({ nodeId: "I_b", number: 2 });
		expect(ok.request).toHaveBeenCalledTimes(2); // the walk continued past page 1
	});

	it("a list still paginating at the cap is a failed read, never a no-match", async () => {
		const ok = octokit({
			"POST /graphql": {
				data: { repository: { issues: { pageInfo: { hasNextPage: true, endCursor: "c" }, nodes: [node("I_a", 1, 99)] } } }
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.findTransferredIssue(11, "2026-11-01T10:00:00Z")).rejects.toThrow(/page cap/);
	});

	it("no match is undefined; two matches are a failed read", async () => {
		const none = octokit({
			"POST /graphql": { data: { repository: { issues: { pageInfo: { hasNextPage: false }, nodes: [] } } } }
		});
		await expect(scrubGithub(() => none, "example-org/holding").findTransferredIssue(11, "2026-11-01T10:00:00Z")).resolves.toBeUndefined();
		const two = octokit({
			"POST /graphql": {
				data: { repository: { issues: { pageInfo: { hasNextPage: false }, nodes: [node("I_a", 1, 11), node("I_b", 2, 11)] } } }
			}
		});
		await expect(scrubGithub(() => two, "example-org/holding").findTransferredIssue(11, "2026-11-01T10:00:00Z")).rejects.toThrow(
			/ambiguous/
		);
	});
});

describe("the walk's reads", () => {
	it("issueAt: present carries the ids and the author, 404 is absent, 410 is a gone number", async () => {
		const present = octokit({
			"GET /repos/{owner}/{repo}/issues/{issue_number}": {
				// GitHub's issue shape (https://docs.github.com/en/rest/issues/issues#get-an-issue).
				id: 2189,
				node_id: "I_kwDOA",
				number: 4,
				body: "the body",
				created_at: "2026-11-01T10:00:00Z",
				user: { login: "someone" },
				state: "open"
			}
		});
		const gh = scrubGithub(() => present, "example-org/holding");
		await expect(gh.issueAt("example-org/repo", 4)).resolves.toEqual({
			gone: false,
			nodeId: "I_kwDOA",
			id: 2189,
			number: 4,
			body: "the body",
			createdAt: "2026-11-01T10:00:00Z",
			author: "someone"
		});
		const free = octokit({ "GET /repos/{owner}/{repo}/issues/{issue_number}": Object.assign(new Error("Not Found"), { status: 404 }) });
		await expect(scrubGithub(() => free, "example-org/holding").issueAt("example-org/repo", 4)).resolves.toBeUndefined();
		const gone = octokit({ "GET /repos/{owner}/{repo}/issues/{issue_number}": Object.assign(new Error("Gone"), { status: 410 }) });
		await expect(scrubGithub(() => gone, "example-org/holding").issueAt("example-org/repo", 4)).resolves.toEqual({ gone: true });
		const broken = octokit({ "GET /repos/{owner}/{repo}/issues/{issue_number}": Object.assign(new Error("boom"), { status: 500 }) });
		await expect(scrubGithub(() => broken, "example-org/holding").issueAt("example-org/repo", 4)).rejects.toMatchObject({ status: 500 });
	});

	it("createIssue reads the node id and number; deleteIssue is the GraphQL mutation by node id", async () => {
		const ok = octokit({
			"POST /repos/{owner}/{repo}/issues": { node_id: "I_new", number: 7 },
			"POST /graphql": { data: { deleteIssue: { clientMutationId: "m" } } }
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.createIssue("example-org/repo", "the title", "the body")).resolves.toEqual({ nodeId: "I_new", number: 7 });
		await expect(gh.deleteIssue("I_kwDOA")).resolves.toBeUndefined();
		const [, mutation] = ok.request.mock.calls.find(([, p]) => String((p as Record<string, unknown>).query).includes("deleteIssue"))!;
		expect((mutation as Record<string, unknown>).variables).toEqual({ issueId: "I_kwDOA" });
	});

	it("issueArchive walks every comment page and maps labels and timestamps", async () => {
		let page = 0;
		const ok = octokit({
			"GET /repos/{owner}/{repo}/issues/{issue_number}": {
				node_id: "I_kwDOA",
				number: 4,
				title: "the title",
				body: "the body",
				state: "closed",
				created_at: "2026-11-01T10:00:00Z",
				closed_at: "2026-11-02T10:00:00Z",
				labels: [{ name: "bug" }],
				comments: 101
			},
			"GET /repos/{owner}/{repo}/issues/{issue_number}/comments": () => {
				page++;
				if (page === 1)
					return [
						{ id: 1, body: "first", user: { login: "alice" }, created_at: "2026-11-01T11:00:00Z" },
						...Array.from({ length: 99 }, (_, i) => ({ id: 10 + i, body: `c${i}`, user: { login: "bob" }, created_at: "x" }))
					];
				return [{ id: 2, body: "last", user: { login: "carol" }, created_at: "2026-11-01T12:00:00Z" }];
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		const out = await gh.issueArchive("example-org/repo", 4);
		expect(out).toMatchObject({ nodeId: "I_kwDOA", number: 4, title: "the title", state: "closed", labels: ["bug"] });
		expect(out.comments).toHaveLength(101); // the second page was read
		expect(out.comments.at(-1)).toMatchObject({ id: 2, author: "carol", body: "last" });
	});

	it("issueMeta reads the comment and user-content-edit counts (GraphQL totalCounts)", async () => {
		// GitHub's Issue.id is a STRING node id (the docs' Issue object).
		const ok = octokit({
			"POST /graphql": {
				data: {
					repository: {
						issue: { id: "I_kwDOA", createdAt: "2026-11-01T10:00:00Z", comments: { totalCount: 2 }, userContentEdits: { totalCount: 1 } }
					}
				}
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.issueMeta("example-org/repo", 4)).resolves.toEqual({
			id: "I_kwDOA",
			comments: 2,
			userContentEdits: 1,
			createdAt: "2026-11-01T10:00:00Z"
		});
		// A numeric id is a MISTYPED read now (GitHub's Issue.id is a string node id): the
		// checked read fails closed instead of silently tolerating it (round-4 A2).
		const numeric = octokit({
			"POST /graphql": {
				data: {
					repository: {
						issue: { id: 900, createdAt: "2026-11-01T10:00:00Z", comments: { totalCount: 0 }, userContentEdits: { totalCount: 0 } }
					}
				}
			}
		});
		await expect(scrubGithub(() => numeric, "example-org/holding").issueMeta("example-org/repo", 4)).rejects.toThrow(/missing or mistyped/);
	});

	it("commitResolves: the sha must start with the token, and no branch or tag may be named it", async () => {
		const ok = octokit({
			"GET /repos/{owner}/{repo}/commits/{ref}": { sha: "abcdef0123456789abcdef0123456789abcdef01" },
			"GET /repos/{owner}/{repo}/git/ref/{ref}": Object.assign(new Error("Not Found"), { status: 404 })
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.commitResolves("example-org/repo", "abcdef0123456789")).resolves.toBe(true);
		// A branch named like the token is not a commit.
		const branch = octokit({
			"GET /repos/{owner}/{repo}/commits/{ref}": { sha: "abcdef0123456789abcdef0123456789abcdef01" },
			"GET /repos/{owner}/{repo}/git/ref/{ref}": { ref: "refs/heads/abcdef0123456789" }
		});
		await expect(scrubGithub(() => branch, "example-org/holding").commitResolves("example-org/repo", "abcdef0123456789")).resolves.toBe(
			false
		);
		// The resolved sha must START WITH the token.
		const short = octokit({
			"GET /repos/{owner}/{repo}/commits/{ref}": { sha: "ffff0123456789abcdef0123456789abcdef01" },
			"GET /repos/{owner}/{repo}/git/ref/{ref}": Object.assign(new Error("Not Found"), { status: 404 })
		});
		await expect(scrubGithub(() => short, "example-org/holding").commitResolves("example-org/repo", "abcdef0123456789")).resolves.toBe(
			false
		);
		const missing = octokit({ "GET /repos/{owner}/{repo}/commits/{ref}": Object.assign(new Error("Not Found"), { status: 404 }) });
		await expect(scrubGithub(() => missing, "example-org/holding").commitResolves("example-org/repo", "abc")).resolves.toBe(false);
		const broken = octokit({ "GET /repos/{owner}/{repo}/commits/{ref}": Object.assign(new Error("boom"), { status: 500 }) });
		await expect(scrubGithub(() => broken, "example-org/holding").commitResolves("example-org/repo", "abc")).rejects.toMatchObject({
			status: 500
		});
	});

	it("defaultBranch: null when the repo is empty (no branch yet)", async () => {
		const ok = octokit({ "GET /repos/{owner}/{repo}": { default_branch: "main" } });
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.defaultBranch("example-org/repo")).resolves.toBe("main");
		const empty = octokit({ "GET /repos/{owner}/{repo}": { default_branch: null } });
		await expect(scrubGithub(() => empty, "example-org/holding").defaultBranch("example-org/repo")).resolves.toBeNull();
	});

	it("commentIssue reads the REST comment and parses issue_url (a REST id is not a node id)", async () => {
		const ok = octokit({
			// The docs' comment shape (https://docs.github.com/en/rest/issues/comments#get-an-issue-comment).
			"GET /repos/{owner}/{repo}/issues/comments/{comment_id}": {
				id: 555,
				body: "x",
				issue_url: "https://api.example.com/repos/example-org/repo/issues/7"
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await expect(gh.commentIssue("example-org/repo", 555)).resolves.toBe(7);
		const broken = octokit({ "GET /repos/{owner}/{repo}/issues/comments/{comment_id}": { id: 555, body: "x" } });
		await expect(scrubGithub(() => broken, "example-org/holding").commentIssue("example-org/repo", 555)).rejects.toThrow(
			/issue_url is missing/
		);
	});
});

it("a write call is bounded by the configured timeout (the abort signal rides on the request)", async () => {
	let seen: unknown;
	const fake = (): any => ({
		request: vi.fn(async (route: string, params: Record<string, unknown>) => {
			seen = (params.request as { signal?: unknown } | undefined)?.signal;
			throw Object.assign(new Error("timed out"), { status: 500 });
		})
	});
	const gh = scrubGithub(fake, "example-org/holding", { timeoutMs: 5_000 });
	await expect(gh.createHoldingLabel({ name: "x" })).rejects.toThrow(/timed out/);
	expect(seen).toBeInstanceOf(AbortSignal); // the timeout applies to the write
});

it("pinIssue and unpinIssue check GraphQL errors", async () => {
	// The GraphQL envelope rides at response.data: { data, errors }.
	const errors = octokit({ "POST /graphql": { errors: [{ type: "NOT_FOUND" }] } });
	const gh = scrubGithub(() => errors, "example-org/holding");
	await expect(gh.pinIssue("I_kwDOA")).rejects.toThrow(/pin issue/);
	await expect(gh.unpinIssue("I_kwDOA")).rejects.toThrow(/unpin issue/);
});

describe("the walk's writes", () => {
	it("relink's writes reach the documented endpoints", async () => {
		const ok = octokit({
			"POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues": {},
			"PATCH /repos/{owner}/{repo}/issues/{issue_number}": {},
			"PUT /repos/{owner}/{repo}/issues/{issue_number}/lock": {},
			"POST /graphql": { data: { pinIssue: { issue: { id: "I_kwDOA" } } } },
			"GET /orgs/{org}/issue-types": [{ name: "bug" }]
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await gh.addSubIssue("example-org/repo", 2, 933);
		expect(ok.request).toHaveBeenCalledWith(
			"POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues",
			expect.objectContaining({ issue_number: 2, sub_issue_id: 933 })
		);
		await gh.setIssueType("example-org/repo", 2, "bug");
		expect(ok.request).toHaveBeenCalledWith(
			"PATCH /repos/{owner}/{repo}/issues/{issue_number}",
			expect.objectContaining({ issue_number: 2, type: "bug" })
		);
		await gh.lockIssue("example-org/repo", 2, "off-topic");
		expect(ok.request).toHaveBeenCalledWith(
			"PUT /repos/{owner}/{repo}/issues/{issue_number}/lock",
			expect.objectContaining({ lock_reason: "off-topic" })
		);
		await gh.pinIssue("I_kwDOA");
		const [, pin] = ok.request.mock.calls.filter(([, p]) => String((p as Record<string, unknown>).query).includes("pinIssue"))[0]!;
		expect((pin as Record<string, unknown>).variables).toEqual({ issueId: "I_kwDOA" });
		await expect(gh.orgIssueTypes("example-org")).resolves.toEqual(["bug"]);
	});

	it("issue_edit's body writes, and a comment's body write, reach the documented endpoints", async () => {
		const ok = octokit({
			"PATCH /repos/{owner}/{repo}/issues/{issue_number}": {},
			"PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}": {}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		await gh.setIssueBody("example-org/repo", 2, "the new body");
		expect(ok.request).toHaveBeenCalledWith(
			"PATCH /repos/{owner}/{repo}/issues/{issue_number}",
			expect.objectContaining({ issue_number: 2, body: "the new body" })
		);
		await gh.setCommentBody("example-org/repo", 555, "the new comment");
		expect(ok.request).toHaveBeenCalledWith(
			"PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}",
			expect.objectContaining({ comment_id: 555, body: "the new comment" })
		);
	});
});

describe("the all-issues walk", () => {
	it("paginates past 1,000 issues — a large repo is in scope", async () => {
		const ok = octokit({
			"GET /repos/{owner}/{repo}/issues": (params: Record<string, unknown>) => {
				const page = Number(params.page ?? 1);
				if (page <= 10) return Array.from({ length: 100 }, (_, i) => ({ number: page * 100 - i })); // full pages
				return [{ number: 1 }]; // the short page ends the walk
			}
		});
		const gh = scrubGithub(() => ok, "example-org/holding");
		const out = await gh.allIssues("example-org/repo");
		expect(out.count).toBe(1001);
		expect(out.lowest).toBe(1);
		expect(ok.request).toHaveBeenCalledTimes(11);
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
			"GET /repos/{owner}/{repo}/contents/{path}": { type: "file", sha: "abc123", content } // the docs' file shape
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
