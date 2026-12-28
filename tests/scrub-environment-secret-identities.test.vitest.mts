/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-environment-secret-identities.test.vitest.mts
 *	@Date: 2026-12-22T00:00:00-08:00 (1797926400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T00:00:00-08:00 (1797926400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Environment secrets are recorded as `<environment>/<name>`, so a secret that moves
 * between environments is growth even at the same count. Old state with bare names
 * refuses, and a partial read leaves the identities unknown.
 */

import { describe, it, expect, vi } from "vitest";
import { readDestructionSet, type DestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { destructionGrown, unknownDestructionKey } from "../src/scrub/reservations.ts";

type Params = Record<string, unknown>;

const secret = (name: string) => ({ name, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" });

const paged =
	(key: string, all: unknown[]) =>
	(params: Params): unknown => {
		const perPage = Number(params.per_page ?? 30);
		const page = Number(params.page ?? 1);
		return { total_count: all.length, [key]: all.slice((page - 1) * perPage, page * perPage) };
	};

/** An organization repo whose environments hold the given secret names; `broken` names a failing-total environment. */
function octokitWith(envs: Record<string, string[]>, broken?: { env: string; kind: "total" | "walk" }): any {
	const names = Object.entries(envs).map(([name], i) => ({ id: i + 1, name }));
	const routes: Record<string, unknown> = {
		"GET /repos/{owner}/{repo}": {
			forks_count: 0,
			stargazers_count: 0,
			subscribers_count: 0,
			has_wiki: false,
			has_pages: false,
			has_projects: false,
			owner: { type: "Organization" }
		},
		"GET /repos/{owner}/{repo}/actions/artifacts": { total_count: 0, artifacts: [] },
		"GET /repos/{owner}/{repo}/actions/secrets": paged("secrets", []),
		"GET /repos/{owner}/{repo}/dependabot/secrets": paged("secrets", []),
		"GET /repos/{owner}/{repo}/codespaces/secrets": paged("secrets", []),
		"GET /repos/{owner}/{repo}/environments": paged("environments", names),
		"GET /repos/{owner}/{repo}/environments/{environment_name}/secrets": (params: Params): unknown => {
			const env = String(params.environment_name);
			if (broken?.env === env && broken.kind === "total") return { total_count: "many", secrets: [] };
			if (broken?.env === env && broken.kind === "walk") {
				// A total that is readable but a list the walk cap cannot finish.
				const many = Array.from({ length: 1001 }, (_, i) => secret(`S${i}`));
				return paged("secrets", many)(params);
			}
			return paged("secrets", (envs[env] ?? []).map(secret))(params);
		},
		"GET /repos/{owner}/{repo}/forks": [],
		"GET /repos/{owner}/{repo}/keys": [],
		"GET /repos/{owner}/{repo}/security-advisories": [],
		"GET /repos/{owner}/{repo}/releases": [],
		"POST /graphql": {
			data: { repository: { pullRequests: { totalCount: 0 }, discussions: { totalCount: 0 }, packages: { totalCount: 0 } } }
		}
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

const read = (envs: Record<string, string[]>, broken?: { env: string; kind: "total" | "walk" }) =>
	readDestructionSet(octokitWith(envs, broken), "example-org", "example-repo", 11, { packages: async () => ({ known: true, items: [] }) });

describe("environment secrets are told apart by environment", () => {
	it("records each as <environment>/<name>", async () => {
		const set = await read({ prod: ["A"], staging: ["B"] });
		expect(set.identities?.secrets?.environment).toEqual(["prod/A", "staging/B"]);
	});

	it("A in prod and B in staging, then B in both, is grown at the same count", async () => {
		const before = await read({ prod: ["A"], staging: ["B"] });
		const after = await read({ prod: ["B"], staging: ["B"] });
		expect(before.secrets.environment).toBe(2);
		expect(after.secrets.environment).toBe(2);
		expect(destructionGrown(before, after)).toBe(true);
	});

	it("the same secrets in the same environments are not grown", async () => {
		const before = await read({ prod: ["A"], staging: ["B"] });
		const after = await read({ prod: ["A"], staging: ["B"] });
		expect(destructionGrown(before, after)).toBe(false);
	});

	it("an environment name with slashes keeps the last slash as the separator", async () => {
		const before = await read({ "team/prod": ["A"], prod: ["B"] });
		expect(before.identities?.secrets?.environment).toEqual(["team/prod/A", "prod/B"]);
		const moved = await read({ "team/prod": ["B"], prod: ["A"] });
		expect(destructionGrown(before, moved)).toBe(true);
		expect(destructionGrown(before, await read({ "team/prod": ["A"], prod: ["B"] }))).toBe(false);
	});
});

describe("state saved by an older version", () => {
	const legacy = async (bare: string[]): Promise<DestructionSet> => {
		const set = await read({ prod: ["A"] });
		return { ...set, identities: { ...set.identities, secrets: { ...set.identities?.secrets, environment: bare } } };
	};

	it("bare names refuse, even against an identical live read", async () => {
		const before = await legacy(["A"]);
		expect(destructionGrown(before, await read({ prod: ["A"] }))).toBe(true);
	});

	it("bare names refuse even when the live set has no environment secrets left", async () => {
		const before = await legacy(["A"]);
		expect(destructionGrown(before, await read({ prod: [] }))).toBe(true);
	});

	it("an empty recorded list is not legacy and passes", async () => {
		const before = await legacy([]);
		expect(destructionGrown(before, await read({ prod: [] }))).toBe(false);
	});
});

describe("a partial environment read leaves the identities unknown", () => {
	it("an environment whose total can't be read: count and identities unknown", async () => {
		const set = await read({ prod: ["A"], staging: ["B"] }, { env: "staging", kind: "total" });
		expect(set.secrets.environment).toBeNull();
		expect(set.identities?.secrets?.environment).toBeUndefined();
		expect(unknownDestructionKey(set)).toBe("secrets.environment");
	});

	it("an environment whose names can't be walked in full: no partial list", async () => {
		const set = await read({ prod: ["A"], staging: ["B"] }, { env: "staging", kind: "walk" });
		expect(set.secrets.environment).toBeNull();
		expect(set.identities?.secrets?.environment).toBeUndefined();
	});

	it("more environments than the page cap: count and identities unknown", async () => {
		const envs: Record<string, string[]> = {};
		for (let i = 0; i < 1001; i++) envs[`env-${i}`] = [];
		const set = await read(envs);
		expect(set.secrets.environment).toBeNull();
		expect(set.identities?.secrets?.environment).toBeUndefined();
		expect(unknownDestructionKey(set)).toBe("secrets.environment");
	});
});
