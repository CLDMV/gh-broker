/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-unknown-reads.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A list GitHub answers wrongly is unknown, never zero or short (#382): the
 * destruction set marks it with a reason, and a reserve over an unknown field is refused
 * before any code is asked for.
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { readDestructionSet, type DestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { destructionGrown, destructionSummary, unknownDestructionText } from "../src/scrub/reservations.ts";
import { cleanHarnessDirs, harness, READ_SET } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

type Params = Record<string, unknown>;

/** A repo whose every list is empty and well-formed; `over` replaces single routes. */
function octokitWith(over: Record<string, unknown> = {}, repoOver: Record<string, unknown> = {}): any {
	const repo = {
		forks_count: 0,
		stargazers_count: 1,
		subscribers_count: 1,
		has_wiki: false,
		has_pages: false,
		has_projects: false,
		has_discussions: true,
		owner: { type: "Organization" },
		...repoOver
	};
	const routes: Record<string, unknown> = {
		"GET /repos/{owner}/{repo}": repo,
		"GET /repos/{owner}/{repo}/actions/artifacts": { total_count: 0, artifacts: [] },
		"GET /repos/{owner}/{repo}/actions/secrets": { total_count: 0, secrets: [] },
		"GET /repos/{owner}/{repo}/dependabot/secrets": { total_count: 0, secrets: [] },
		"GET /repos/{owner}/{repo}/codespaces/secrets": { total_count: 0, secrets: [] },
		"GET /repos/{owner}/{repo}/environments": { total_count: 1, environments: [{ name: "prod" }] },
		"GET /repos/{owner}/{repo}/environments/{environment_name}/secrets": { total_count: 0, secrets: [] },
		"GET /repos/{owner}/{repo}/forks": [],
		"GET /repos/{owner}/{repo}/keys": [],
		"GET /repos/{owner}/{repo}/security-advisories": [],
		"GET /repos/{owner}/{repo}/releases": [],
		"GET /repos/{owner}/{repo}/projects": [],
		"POST /graphql": {
			data: { repository: { pullRequests: { totalCount: 0 }, discussions: { totalCount: 0 }, packages: { totalCount: 0 } } }
		},
		...over
	};
	return {
		request: vi.fn(async (route: string, params: Params) => {
			const answer = routes[route];
			if (answer === undefined) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
			return {
				data: typeof answer === "function" ? (answer as (p: Params) => unknown)(params) : answer,
				status: 200,
				headers: {},
				url: ""
			};
		})
	};
}

const read = (octokit: any): Promise<DestructionSet> =>
	readDestructionSet(octokit, "example-org", "repo", 11, { packages: async () => ({ known: true, items: [], looked: [] }) });

const COUNTS = [
	"forks",
	"pullRequests",
	"discussions",
	"projects",
	"releases",
	"releaseAssets",
	"packages",
	"actionsArtifacts",
	"securityAdvisories",
	"deployKeys"
] as const;

/** Every unknown field except stars and watchers carries its reason. */
function expectReasons(set: DestructionSet): void {
	for (const key of COUNTS) if (set[key] === null) expect(typeof set.unread?.[key], key).toBe("string");
	for (const key of ["repo", "environment", "dependabot", "codespaces"] as const)
		if (set.secrets[key] === null) expect(typeof set.unread?.[`secrets.${key}`], `secrets.${key}`).toBe("string");
}

describe("a well-formed repo reads fully known (11)", () => {
	it("every field is known and there is nothing unread", async () => {
		const set = await read(octokitWith());
		expect(set.unread).toBeUndefined();
		expect(unknownDestructionText(set)).toBeNull();
		expect(set.secrets).toEqual({ repo: 0, environment: 0, dependabot: 0, codespaces: 0 });
		expect(set.identities?.secrets?.environment).toEqual([]);
	});
});

describe("a malformed list is unknown, with its reason, and nothing else changes (11)", () => {
	const BAD = {};
	const cases: Array<{ name: string; over: Record<string, unknown>; repo?: Record<string, unknown>; unknown: string[] }> = [
		{ name: "forks", over: { "GET /repos/{owner}/{repo}/forks": BAD }, unknown: ["forks"] },
		{ name: "deploy keys", over: { "GET /repos/{owner}/{repo}/keys": BAD }, unknown: ["deployKeys"] },
		{ name: "security advisories", over: { "GET /repos/{owner}/{repo}/security-advisories": BAD }, unknown: ["securityAdvisories"] },
		{
			name: "releases (the assets with them)",
			over: { "GET /repos/{owner}/{repo}/releases": BAD },
			unknown: ["releases", "releaseAssets"]
		},
		{ name: "repo secrets", over: { "GET /repos/{owner}/{repo}/actions/secrets": BAD }, unknown: ["secrets.repo"] },
		{ name: "Dependabot secrets", over: { "GET /repos/{owner}/{repo}/dependabot/secrets": BAD }, unknown: ["secrets.dependabot"] },
		{ name: "Codespaces secrets", over: { "GET /repos/{owner}/{repo}/codespaces/secrets": BAD }, unknown: ["secrets.codespaces"] },
		{ name: "environments", over: { "GET /repos/{owner}/{repo}/environments": BAD }, unknown: ["secrets.environment"] },
		{
			name: "one environment's secrets",
			over: { "GET /repos/{owner}/{repo}/environments/{environment_name}/secrets": BAD },
			unknown: ["secrets.environment"]
		},
		{
			name: "Actions artifacts",
			over: { "GET /repos/{owner}/{repo}/actions/artifacts": { total_count: "many" } },
			unknown: ["actionsArtifacts"]
		},
		{ name: "projects", over: { "GET /repos/{owner}/{repo}/projects": BAD }, repo: { has_projects: true }, unknown: ["projects"] }
	];

	it.each(cases)("$name", async ({ over, repo, unknown }) => {
		const base = await read(octokitWith({}, repo));
		const set = await read(octokitWith(over, repo));
		expect(Object.keys(set.unread ?? {}).sort()).toEqual([...unknown].sort());
		expectReasons(set);
		// Nothing else changed: every other count reads as it did.
		for (const key of COUNTS) if (!unknown.includes(key)) expect(set[key], key).toBe(base[key]);
		for (const key of ["repo", "environment", "dependabot", "codespaces"] as const)
			if (!unknown.includes(`secrets.${key}`)) expect(set.secrets[key], key).toBe(base.secrets[key]);
		expect(unknownDestructionText(set)).toMatch(/ — .* is unknown$/);
	});

	it("an unknown field is its own count: null, never zero", async () => {
		const set = await read(octokitWith({ "GET /repos/{owner}/{repo}/forks": BAD }));
		expect(set.forks).toBeNull();
		expect(set.identities?.forks).toBeUndefined();
	});

	it("a release without an assets list leaves only the asset total unknown", async () => {
		const set = await read(octokitWith({ "GET /repos/{owner}/{repo}/releases": [{ id: 1, assets: [{ id: 5 }] }, { id: 2 }] }));
		expect(set.releases).toBe(2);
		expect(set.releaseAssets).toBeNull();
		expect(Object.keys(set.unread ?? {})).toEqual(["releaseAssets"]);
	});

	it("a total that does not match the names is unknown", async () => {
		const set = await read(
			octokitWith({
				// Two names under a total of 3 asks for a next page, which is empty: the total and the names never agree.
				"GET /repos/{owner}/{repo}/actions/secrets": (params: Params) => ({
					total_count: 3,
					secrets: params.page === 1 ? [{ name: "A" }, { name: "B" }] : []
				})
			})
		);
		expect(set.secrets.repo).toBeNull();
		expect(set.unread?.["secrets.repo"]).toBe("gave a total of 3 and 2 entries");
		expect(unknownDestructionText(set)).toBe("gave a total of 3 and 2 entries — secrets.repo is unknown");
	});

	it("100 or more advisories are unknown: one page is read", async () => {
		const set = await read(
			octokitWith({ "GET /repos/{owner}/{repo}/security-advisories": Array.from({ length: 100 }, (_, i) => ({ ghsa_id: `GHSA-${i}` })) })
		);
		expect(set.securityAdvisories).toBeNull();
		expect(String(set.unread?.securityAdvisories)).toMatch(/hit the walk cap/);
	});

	it.each([
		["has_wiki", "wiki"],
		["has_pages", "pages"]
	])("a missing %s flag reads false, with a reason, and refuses", async (field, key) => {
		const repo = { [field]: undefined };
		const set = await read(octokitWith({}, repo));
		expect(set[key as "wiki" | "pages"]).toBe(false);
		expect(String(set.unread?.[key])).toMatch(/no has_/);
		expect(unknownDestructionText(set)).toMatch(new RegExp(` — ${key} is unknown$`));
	});

	it("a missing has_projects flag is unknown projects", async () => {
		const set = await read(octokitWith({}, { has_projects: undefined }));
		expect(set.projects).toBeNull();
		expect(unknownDestructionText(set)).toMatch(/ — projects is unknown$/);
	});

	it("a repo no organization owns has its environment secrets unknown, and no environments walk", async () => {
		const octokit = octokitWith({}, { owner: { type: "User" } });
		const set = await read(octokit);
		expect(set.secrets.environment).toBeNull();
		expect(set.unread?.["secrets.environment"]).toBe("did not cover environments: the owner is not an organization");
		expect(octokit.request).not.toHaveBeenCalledWith("GET /repos/{owner}/{repo}/environments", expect.anything());
	});

	it("a missing owner type is unknown too", async () => {
		const set = await read(octokitWith({}, { owner: undefined }));
		expect(set.secrets.environment).toBeNull();
	});

	it("the GraphQL counts the answer leaves out are unknown with a reason", async () => {
		const set = await read(octokitWith({ "POST /graphql": { data: { repository: {} } } }));
		expect(set.pullRequests).toBeNull();
		expect(set.discussions).toBeNull();
		expectReasons(set);
	});

	it("stars and watchers stay unknown without refusing", async () => {
		const set = await read(octokitWith({}, { stargazers_count: undefined, subscribers_count: undefined }));
		expect(set.stars).toBeNull();
		expect(set.watchers).toBeNull();
		expect(unknownDestructionText(set)).toBeNull();
	});

	it("a null without a recorded reason reads as the walk cap", () => {
		expect(unknownDestructionText(READ_SET({ pullRequests: null }) as DestructionSet)).toBe("hit the walk cap — pullRequests is unknown");
	});
});

describe("environments known at the reserve, then a wrong answer (12)", () => {
	it("the second read is unknown, not zero, and reads as growth", async () => {
		const before = await read(octokitWith());
		expect(before.secrets.environment).toBe(0);
		const after = await read(octokitWith({ "GET /repos/{owner}/{repo}/environments": {} }));
		expect(after.secrets.environment).toBeNull();
		expect(destructionGrown(before, after)).toBe(true);
	});
});

describe("forks the credential cannot see (14)", () => {
	const forks = (count: number, visible: number) =>
		read(
			octokitWith(
				{ "GET /repos/{owner}/{repo}/forks": Array.from({ length: visible }, (_, i) => ({ id: 100 + i })) },
				{ forks_count: count }
			)
		);

	it("shows both numbers when GitHub counts more than the list", async () => {
		const set = await forks(5, 3);
		expect(set.forks).toBe(3);
		expect(set.hidden).toEqual({ forks: 2 });
		expect(destructionSummary(set)).toContain("3 forks (GitHub counts 5; 2 are not visible to the scrub credential)");
	});

	it("no gap is recorded when the list shows every fork", async () => {
		const set = await forks(3, 3);
		expect(set.hidden).toBeUndefined();
		expect(destructionSummary(set)).toContain("3 forks,");
	});

	it("a change in forks_count alone is shown and is not growth", async () => {
		expect(destructionGrown(await forks(5, 3), await forks(6, 3))).toBe(false);
	});
});

describe("a reserve over an unknown field is refused before any code (15)", () => {
	const ARGS = { session: "sess-1", scrubToken: "tok-1" };
	const unknownSet = () =>
		READ_SET({
			secrets: { repo: null, environment: 0, dependabot: 0, codespaces: 0 },
			unread: { "secrets.repo": "gave a total of 3 and 2 entries" }
		});
	const REFUSED =
		/the destruction read gave a total of 3 and 2 entries — secrets\.repo is unknown\. The user's code acknowledges what the broker read, so nothing is reserved until it reads\./;

	it.each([
		[
			"a single open",
			{ kind: "open", owner: "example-org", repo: "repo", scrubId: "scrub-1", budgets: { transfersOut: 5 } },
			{ chains: [] }
		],
		["a single delete", { kind: "delete", owner: "example-org", repo: "repo" }, {}],
		["a single npm_ack", { kind: "npm_ack", owner: "example-org", repo: "repo", packages: ["@example/pkg"] }, {}]
	])("%s", async (_what, args, seed) => {
		const h = harness(seed);
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(unknownSet());
		await expect(h.call({ action: "reserve", ...ARGS, ...args })).rejects.toThrow(REFUSED);
		expect(h.readState().reservation).toBeNull();
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});

	it.each([
		["a batch open", { step: "open", chains: [], item: { budgets: { transfersOut: 5 } } }],
		["a batch delete", { step: "delete", item: {} }]
	])("%s refuses the whole batch with the item's number", async (_what, { step, chains, item }) => {
		const h = harness(chains ? { chains: [] } : {});
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(unknownSet());
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step,
				scrubId: "scrub-1",
				...ARGS,
				items: [{ owner: "example-org", repo: "repo", ...item }]
			})
		).rejects.toThrow(/item 1: the destruction read gave a total of 3 and 2 entries — secrets\.repo is unknown\./);
		expect(h.readState().reservation).toBeNull();
	});

	it("an unknown wiki flag refuses the same way", async () => {
		const h = harness();
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(
			READ_SET({ unread: { wiki: "got no has_wiki flag from the repository" } })
		);
		await expect(h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/the destruction read got no has_wiki flag from the repository — wiki is unknown/
		);
	});

	it("unknown stars still reserve", async () => {
		const h = harness();
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ stars: null, watchers: null }));
		await expect(h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS })).resolves.toBeTruthy();
		expect(h.readState().reservation).not.toBeNull();
	});

	it("the forks a credential cannot see survive the store", async () => {
		const h = harness();
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ forks: 3, hidden: { forks: 2 } }));
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		expect(h.readState().reservation?.destructionSet.hidden).toEqual({ forks: 2 });
	});

	it("a continuation after the delete has nothing live to read and still reserves", async () => {
		const h = harness();
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the repo is gone
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(unknownSet());
		await expect(
			h.call({
				action: "reserve",
				kind: "open",
				owner: "example-org",
				repo: "repo",
				scrubId: "scrub-1",
				budgets: { transfersOut: 5 },
				continuation: true,
				...ARGS
			})
		).resolves.toBeTruthy();
		expect(h.github.destructionSet).not.toHaveBeenCalled();
		expect(h.readState().reservation).not.toBeNull();
	});
});
