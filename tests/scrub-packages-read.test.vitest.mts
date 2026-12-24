/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-packages-read.test.vitest.mts
 *	@Date: 2026-12-24T00:00:00-08:00 (1798099200)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T00:00:00-08:00 (1798099200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The packages linked to a repo, read over REST with a token of its own (#390). Whatever
 * can't be read is unknown, never 0, and the token appears in nothing that is returned.
 */

import { Octokit } from "@octokit/core";
import { afterAll, describe, expect, it, vi } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { Router } from "../src/router.ts";
import { readDestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { destructionGrown } from "../src/scrub/reservations.ts";
import { cleanHarnessDirs, harness, READ_SET } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

// A path held in a variable: on a source without the reader the rows fail on their own assertions.
const MODULE = "../src/scrub/packages.ts";
const reader: any = await import(/* @vite-ignore */ MODULE).catch(() => undefined);

const TOKEN = "packages-token-value";
const SCRUB = "scrub-token-value";
const REPO = { owner: "example-org", ownerType: "Organization" as const, repoId: 11 };
const TYPES = ["container", "docker", "npm", "nuget", "rubygems"];

const row = (id: number, type: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
	id,
	name: `pkg-${id}`,
	package_type: type,
	visibility: "private",
	version_count: 2,
	html_url: `https://github.com/orgs/example-org/packages/${type}/package/pkg-${id}`,
	repository: { id: 11 },
	...over
});

interface Fake {
	token?: string;
	/** Reading the stored credential fails. */
	unreadable?: boolean;
	login?: string;
	scopes?: string | null;
	role?: string;
	state?: string;
	rows?: Record<string, Array<Record<string, unknown>>>;
	/** Replaces the answer to a request, when it returns one. */
	answer?: (path: string, query: URLSearchParams) => { status: number; body?: unknown; headers?: Record<string, string> } | undefined;
}

/** The reader over a stand-in for GitHub, and what it was asked, with which token. */
function github(fake: Fake = {}) {
	const requests: Array<{ path: string; query: URLSearchParams; token: string }> = [];
	const fetch = async (input: unknown, init?: { headers?: Record<string, string> }): Promise<Response> => {
		const url = new URL(String(input));
		const token = String(init?.headers?.authorization ?? "").replace(/^\S+\s+/, "");
		requests.push({ path: url.pathname, query: url.searchParams, token });
		const scopes = fake.scopes === undefined ? "read:packages" : fake.scopes;
		const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
			new Response(JSON.stringify(body), {
				status,
				headers: { "content-type": "application/json", ...(scopes === null ? {} : { "x-oauth-scopes": scopes }), ...headers }
			});
		const own = fake.answer?.(url.pathname, url.searchParams);
		if (own) return reply(own.status, own.body ?? {}, own.headers);
		if (url.pathname === "/user") return reply(200, { login: fake.login ?? "example-owner" });
		if (url.pathname.includes("/memberships/")) return reply(200, { role: fake.role ?? "admin", state: fake.state ?? "active" });
		const all = fake.rows?.[url.searchParams.get("package_type") ?? ""] ?? [];
		const page = Number(url.searchParams.get("page"));
		return reply(200, all.slice((page - 1) * 100, page * 100));
	};
	const read = async (repo: Record<string, unknown> = REPO): Promise<any> =>
		reader?.packagesReader({
			token: () => {
				if (fake.unreadable) throw new Error(`cannot decrypt ${TOKEN}`);
				return "token" in fake ? fake.token : TOKEN;
			},
			scrubOctokit: () => new Octokit({ auth: SCRUB, request: { fetch } }),
			timeoutMs: 1000,
			fetch
		})(repo);
	return { read, requests, lists: () => requests.filter((r) => r.path.endsWith("/packages")) };
}

const unknown = (why: RegExp) => ({ known: false, why: expect.stringMatching(why) });

describe("the packages reader (#390)", () => {
	it("returns the packages linked to the repo, with type, versions, visibility and address", async () => {
		const gh = github({ rows: { npm: [row(1, "npm", { visibility: "public", version_count: 3 })] } });
		expect(await gh.read()).toEqual({
			known: true,
			items: [
				{
					id: 1,
					type: "npm",
					name: "pkg-1",
					versions: 3,
					visibility: "public",
					url: "https://github.com/orgs/example-org/packages/npm/package/pkg-1"
				}
			]
		});
	});

	it("asks for each of the five types, 100 a page, and not for maven", async () => {
		const gh = github();
		await gh.read();
		expect(gh.lists().map((r) => [r.path, r.query.get("package_type"), r.query.get("per_page")])).toEqual(
			TYPES.map((type) => ["/orgs/example-org/packages", type, "100"])
		);
	});

	it("one type that fails leaves all of it unknown", async () => {
		const gh = github({
			rows: { container: [row(1, "container")] },
			answer: (_p, query) => (query.get("package_type") === "nuget" ? { status: 403 } : undefined)
		});
		expect(await gh.read()).toEqual(unknown(/status 403 .*nuget packages of example-org/));
	});

	it("reads a list of several pages, and is unknown past GitHub's cap", async () => {
		const two = github({ rows: { npm: Array.from({ length: 101 }, (_, i) => row(i + 1, "npm")) } });
		expect((await two.read())?.items?.length).toBe(101);
		const endless = github({
			answer: (path, query) =>
				path.endsWith("/packages") && query.get("package_type") === "npm"
					? {
							status: 200,
							body: Array.from({ length: 100 }, (_, i) => row(Number(query.get("page")) * 100 + i, "npm"))
						}
					: undefined
		});
		expect(await endless.read()).toEqual(unknown(/more than 10000 items/));
	});

	it("a list that stops exactly at the cap, with no total to check, is unknown", async () => {
		const gh = github({
			answer: (path, query) =>
				path.endsWith("/packages") && query.get("package_type") === "npm"
					? {
							status: 200,
							body: Array.from({ length: 100 }, (_, i) => row(Number(query.get("page")) * 100 + i, "npm")),
							headers: { link: `<https://api.github.com/x>; rel="${Number(query.get("page")) < 100 ? "next" : "prev"}"` }
						}
					: undefined
		});
		expect(await gh.read()).toEqual(unknown(/stops at GitHub's limit of 10000 items/));
	});

	it("a package of another repo id is not counted, whatever it is called", async () => {
		const gh = github({ rows: { npm: [row(1, "npm"), row(2, "npm", { name: "example-repo", repository: { id: 99 } })] } });
		expect((await gh.read())?.items?.map((p: { id: number }) => p.id)).toEqual([1]);
	});

	it.each([
		["no repository", { repository: undefined }],
		["a null repository", { repository: null }],
		["a repository without an id", { repository: {} }]
	])("a row with %s is unknown and names the package", async (_what, over) => {
		const gh = github({ rows: { npm: [row(1, "npm", over)] } });
		expect(await gh.read()).toEqual(unknown(/npm package pkg-1 of example-org without a repository/));
	});

	it.each([
		["no name", { name: "" }],
		["another type", { package_type: "maven" }],
		["no version count", { version_count: undefined }],
		["no visibility", { visibility: undefined }],
		["a negative id", { id: -1 }]
	])("a row with %s is unknown", async (_what, over) => {
		const gh = github({ rows: { npm: [row(1, "npm", over)] } });
		expect(await gh.read()).toEqual(unknown(/npm package of example-org without its id, name, type/));
	});

	it("a row without an id is unknown", async () => {
		const gh = github({ rows: { npm: [row(1, "npm", { id: undefined })] } });
		expect(await gh.read()).toEqual(unknown(/wrong list listing the npm packages/));
	});

	it("one image listed as docker and as container under one id counts once", async () => {
		const gh = github({ rows: { container: [row(5, "container")], docker: [row(5, "docker")], npm: [row(6, "npm", { name: "pkg-5" })] } });
		expect((await gh.read())?.items?.map((p: { id: number; type: string }) => `${p.type}:${p.id}`)).toEqual(["container:5", "npm:6"]);
	});

	it("keeps only an address on github.com, and still counts the package", async () => {
		const gh = github({ rows: { npm: [row(1, "npm", { html_url: "https://example.com/pkg" })] } });
		const read = await gh.read();
		expect(read?.items?.length).toBe(1);
		expect(read?.items?.[0]?.url).toBeUndefined();
	});
});

describe("the packages token is checked on every read", () => {
	it.each([
		["more than read:packages", "read:packages, repo", /more than read:packages/],
		["write:packages only", "write:packages", /has no read:packages/],
		["no scope", "", /has no read:packages/],
		["no scope header", null, /no scope list/]
	])("%s is unknown, and no list is asked for", async (_what, scopes, why) => {
		const gh = github({ scopes });
		expect(await gh.read()).toEqual(unknown(why));
		expect(gh.requests.map((r) => r.path)).toEqual(["/user"]);
	});

	it("a list answer with another scope set is unknown too", async () => {
		const gh = github({
			answer: (path) =>
				path.endsWith("/packages") ? { status: 200, body: [], headers: { "x-oauth-scopes": "read:packages, repo" } } : undefined
		});
		expect(await gh.read()).toEqual(unknown(/more than read:packages/));
	});

	it("a fine-grained token is refused without a request", async () => {
		const gh = github({ token: "github_pat_example" });
		expect(await gh.read()).toEqual(unknown(/fine-grained token/));
		expect(gh.requests).toEqual([]);
	});

	it("no token stored is unknown with the key to set", async () => {
		const gh = github({ token: undefined });
		expect(await gh.read()).toEqual(unknown(/no packages credential \(scrub\.packages\.credential\)/));
		expect(gh.requests).toEqual([]);
	});

	it("a stored credential that can't be read has its own reason", async () => {
		const gh = github({ unreadable: true });
		expect(await gh.read()).toEqual({ known: false, why: "got no readable packages credential (scrub.packages.credential)" });
		expect(gh.requests).toEqual([]);
	});

	it.each([
		["a member", { role: "member" }],
		["a pending owner", { state: "pending" }],
		["a stranger", { answer: (path: string) => (path.includes("/memberships/") ? { status: 404 } : undefined) }]
	])("%s of the organization is unknown, asked with the scrub credential", async (_what, over) => {
		const gh = github(over);
		expect(await gh.read()).toEqual(unknown(/isn't an active owner of example-org/));
		expect(gh.lists()).toEqual([]);
		expect(gh.requests.map((r) => [r.path, r.token])).toEqual([
			["/user", TOKEN],
			["/orgs/example-org/memberships/example-owner", SCRUB]
		]);
	});

	it("a personal account is read by its own token only", async () => {
		const mine = { owner: "example-user", ownerType: "User", repoId: 11 };
		const own = github({ login: "Example-User", rows: { npm: [row(1, "npm")] } });
		expect((await own.read(mine))?.items?.length).toBe(1);
		expect(own.lists()[0]?.path).toBe("/users/example-user/packages");
		const other = github({ login: "somebody" });
		expect(await other.read(mine)).toEqual(unknown(/another account than example-user/));
	});

	it.each([
		[401, /expired or revoked/],
		[403, /status 403/],
		[404, /status 404|no login/],
		[500, /status 500/]
	])("a %i on the login or on a later page is unknown", async (status, why) => {
		expect(await github({ answer: (path) => (path === "/user" ? { status } : undefined) }).read()).toEqual(unknown(why));
		const later = github({
			rows: { npm: Array.from({ length: 101 }, (_, i) => row(i + 1, "npm")) },
			answer: (_p, query) => (query.get("package_type") === "npm" && query.get("page") === "2" ? { status } : undefined)
		});
		expect(await later.read()).toEqual(unknown(why));
	});

	it("a request that never answers is unknown", async () => {
		const read = await reader?.packagesReader({
			token: () => TOKEN,
			scrubOctokit: () => new Octokit(),
			timeoutMs: 20,
			fetch: (_input: unknown, init: { signal: AbortSignal }) =>
				new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)))
		})(REPO);
		expect(read).toEqual({ known: false, why: "got no answer reading the packages credential's login" });
	});

	it.each([200, 403])("an SSO header on a %i is unknown", async (status) => {
		const gh = github({
			answer: (path) =>
				path.endsWith("/packages") ? { status, body: [], headers: { "x-github-sso": "partial-results; organizations=1" } } : undefined
		});
		expect(await gh.read()).toEqual(unknown(/SSO/));
	});

	it("an error that carries the token is not repeated, and only three routes are ever called", async () => {
		const gh = github({
			answer: (_p, query) =>
				query.get("package_type") === "npm"
					? { status: 403, body: { message: `bad ${TOKEN}` }, headers: { "x-example": TOKEN } }
					: undefined
		});
		const read = await gh.read();
		expect(read).toEqual(unknown(/status 403/));
		expect(JSON.stringify(read)).not.toContain(TOKEN);
		const whole = github();
		await whole.read();
		expect(whole.requests.filter((r) => r.token === TOKEN).map((r) => r.path)).toEqual([
			"/user",
			...TYPES.map(() => "/orgs/example-org/packages")
		]);
	});
});

/** A repo whose other reads are empty and well-formed, and whose GraphQL answer says 0 packages. */
function repository(queries: string[] = [], graph?: unknown, owner: Record<string, unknown> = {}): any {
	const routes: Record<string, unknown> = {
		"GET /repos/{owner}/{repo}": {
			forks_count: 0,
			has_wiki: false,
			has_pages: false,
			has_projects: false,
			owner: { type: "Organization", ...owner }
		},
		"GET /repos/{owner}/{repo}/actions/artifacts": { total_count: 0 },
		"GET /repos/{owner}/{repo}/actions/secrets": { total_count: 0, secrets: [] },
		"GET /repos/{owner}/{repo}/dependabot/secrets": { total_count: 0, secrets: [] },
		"GET /repos/{owner}/{repo}/codespaces/secrets": { total_count: 0, secrets: [] },
		"GET /repos/{owner}/{repo}/environments": { total_count: 0, environments: [] }
	};
	return {
		request: vi.fn(async (route: string, params: { query?: string }) => {
			if (route === "POST /graphql") queries.push(String(params.query));
			const data =
				route === "POST /graphql"
					? (graph ?? {
							data: { repository: { pullRequests: { totalCount: 0 }, discussions: { totalCount: 0 }, packages: { totalCount: 0 } } }
						})
					: (routes[route] ?? []);
			return { data, status: 200, headers: {}, url: "" };
		})
	};
}

const pkg = (id: number, versions = 1, name = "example-lib") => ({ id, type: "npm", name, versions, visibility: "private" });
const readWith = (items: unknown[]) =>
	readDestructionSet(repository(), "example-org", "example-repo", 11, { packages: async () => ({ known: true, items }) } as never);
const linkedSet = (packages: unknown[], unread: string[] = ["maven"]): any =>
	READ_SET({ packages: packages.length, linked: { owner: "Organization", packages, unread } });

describe("the destruction set's packages", () => {
	it("without a reader they are unknown, although GraphQL says 0", async () => {
		const set: any = await readDestructionSet(repository(), "example-org", "example-repo", 11);
		expect(set.packages).toBeNull();
		expect(set.linked).toBeUndefined();
		expect(set.unread?.packages).toBe("got no packages credential (scrub.packages.credential)");
	});

	it("GraphQL is asked for no packages, and its errors leave them alone", async () => {
		const queries: string[] = [];
		const set = await readDestructionSet(repository(queries, { errors: [{ message: "boom" }] }), "example-org", "example-repo", 11, {
			packages: async () => ({ known: true, items: [] })
		} as never);
		expect(queries.join()).not.toContain("packages");
		expect([set.pullRequests, set.discussions, set.packages]).toEqual([null, null, 0]);
	});

	it("the count stands with the list and the mark that maven wasn't read", async () => {
		const set: any = await readWith([]);
		expect([set.packages, set.linked]).toEqual([0, { owner: "Organization", packages: [], unread: ["maven"] }]);
		const two: any = await readWith([pkg(1), pkg(2)]);
		expect(two.packages).toBe(2);
	});

	it("a repo that answers with another owner has unknown packages, and no list is read for the old one", async () => {
		const packages = vi.fn(async () => ({ known: true, items: [] }));
		const moved: any = await readDestructionSet(repository([], undefined, { login: "other-org" }), "example-org", "example-repo", 11, {
			packages
		} as never);
		expect(moved.packages).toBeNull();
		expect(moved.unread?.packages).toBe("found that the repository now belongs to another owner than example-org");
		expect(packages).not.toHaveBeenCalled();
		const same = await readDestructionSet(repository([], undefined, { login: "Example-Org" }), "example-org", "example-repo", 11, {
			packages
		} as never);
		expect(same.packages).toBe(0);
	});

	it.each([
		["a new id under an old name", [pkg(1)], [pkg(2)]],
		["more versions", [pkg(1, 2)], [pkg(1, 3)]]
	])("%s is growth", (_what, before, after) => {
		expect(destructionGrown(linkedSet(before), linkedSet(after))).toBe(true);
	});

	it("a rename and fewer versions are not growth", () => {
		expect(destructionGrown(linkedSet([pkg(1, 3)]), linkedSet([pkg(1, 2, "renamed")]))).toBe(false);
	});

	it("a set saved without the list, or with a shorter list of unread types, is growth", () => {
		expect(destructionGrown(READ_SET({ packages: 0 }) as never, linkedSet([]))).toBe(true);
		expect(destructionGrown(linkedSet([], []), linkedSet([]))).toBe(true);
		expect(destructionGrown(linkedSet([]), linkedSet([]))).toBe(false);
	});

	it("the list survives the state file, and a wrong one rejects the file", async () => {
		const h = harness();
		const set = linkedSet([{ ...pkg(1), url: "https://github.com/orgs/example-org/packages/npm/package/example-lib" }]);
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(set);
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		expect((h.readState().reservation as any).destructionSet.linked).toEqual(set.linked);
		const saved = readFileSync(h.statePath, "utf8");
		const state = JSON.parse(saved);
		for (const broken of [
			{ ...set.linked, owner: "Team" },
			{ ...set.linked, packages: [] },
			{ ...set.linked, unread: "maven" },
			{ ...set.linked, packages: [{ ...set.linked.packages[0], id: "1" }] }
		]) {
			state.reservation.destructionSet.linked = broken;
			writeFileSync(h.statePath, JSON.stringify(state));
			expect(h.store.read().ok, JSON.stringify(broken)).toBe(false);
		}
	});

	it("a reserve over unknown packages is refused with the reason", async () => {
		const h = harness();
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () =>
			readDestructionSet(repository(), "example-org", "repo", 11)
		);
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/got no packages credential \(scrub\.packages\.credential\) — packages is unknown/);
	});

	it("an open over unknown packages is refused, and no issue moves", async () => {
		const h = harness({ chains: [] });
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () =>
			readDestructionSet(repository(), "example-org", "repo", 11)
		);
		await expect(
			h.call({
				action: "reserve",
				kind: "open",
				owner: "example-org",
				repo: "repo",
				scrubId: "scrub-1",
				budgets: { transfersOut: 5 },
				session: "sess-1",
				scrubToken: "tok-1"
			})
		).rejects.toThrow(/got no packages credential \(scrub\.packages\.credential\) — packages is unknown/);
		expect(h.readState().reservation).toBeNull();
		expect(h.github.transferIssueToHolding).not.toHaveBeenCalled();
	});

	it("the refusal's log and audit lines carry the reason and never the token", async () => {
		const lines: string[] = [];
		const collect = (...args: unknown[]): void => void lines.push(args.map(String).join(" "));
		const spies = (["log", "error", "warn"] as const).map((level) => vi.spyOn(console, level).mockImplementation(collect));
		try {
			const h = harness();
			const gh = github({
				answer: (path) =>
					path.endsWith("/packages") ? { status: 403, body: { message: `bad ${TOKEN}` }, headers: { "x-example": TOKEN } } : undefined
			});
			(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () =>
				readDestructionSet(repository(), "example-org", "repo", 11, { packages: (repo: any) => gh.read(repo) } as never)
			);
			const router = new Router(
				{
					tools: [{ name: "scrub", mode: "write", custom: true, enabled: true }],
					owners: {},
					otp: { seed: "cred:otp-seed" },
					scrub: { agents: ["repo"], credential: "cred:scrub-pat", otpSeed: "cred:scrub-seed" }
				} as never,
				{ has: () => true, resolve: () => "unused" } as never,
				{ forward: vi.fn() } as never,
				undefined,
				{ enabled: true, hardLockRefusal: () => undefined } as never,
				undefined,
				undefined,
				h.service
			);
			await expect(
				router.call(
					"scrub",
					{ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" },
					{ user: "repo", connection: "c1a2b3c4d5e6f7a8" }
				)
			).rejects.toThrow(/status 403/);
			expect(lines.filter((line) => line.includes('"tool":"scrub"') && line.includes("status 403"))).not.toEqual([]);
			expect(lines.join("\n")).not.toContain(TOKEN);
		} finally {
			for (const spy of spies) spy.mockRestore();
		}
	});
});
