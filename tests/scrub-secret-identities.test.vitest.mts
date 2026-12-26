/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-secret-identities.test.vitest.mts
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
 * The destruction-set read records secret NAMES, so a secret swapped for a different one
 * between the reserve and the delete counts as growth even at the same count. The secrets
 * routes answer `{ total_count, secrets: [...] }` (GitHub's documented shape), and the
 * environments route `{ total_count, environments: [...] }`.
 */

import { describe, it, expect, vi } from "vitest";
import { readDestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { destructionGrown } from "../src/scrub/reservations.ts";

type Params = Record<string, unknown>;

const secret = (name: string) => ({ name, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" });

/** GitHub's paged answer for a `{ total_count, <key>: [...] }` route: honours page and per_page. */
const paged =
	(key: string, all: unknown[]) =>
	(params: Params): unknown => {
		const perPage = Number(params.per_page ?? 30);
		const page = Number(params.page ?? 1);
		return { total_count: all.length, [key]: all.slice((page - 1) * perPage, page * perPage) };
	};

interface Names {
	repo?: string[];
	environment?: string[];
	dependabot?: string[];
	codespaces?: string[];
}

/** An organization repo with one environment ("prod") and the given secret names. */
function octokitWith(names: Names): any {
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
		"GET /repos/{owner}/{repo}/actions/secrets": paged("secrets", (names.repo ?? []).map(secret)),
		"GET /repos/{owner}/{repo}/dependabot/secrets": paged("secrets", (names.dependabot ?? []).map(secret)),
		"GET /repos/{owner}/{repo}/codespaces/secrets": paged("secrets", (names.codespaces ?? []).map(secret)),
		"GET /repos/{owner}/{repo}/environments": paged("environments", [{ id: 1, name: "prod" }]),
		"GET /repos/{owner}/{repo}/environments/{environment_name}/secrets": paged("secrets", (names.environment ?? []).map(secret)),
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

const read = (names: Names) => readDestructionSet(octokitWith(names), "example-org", "example-repo", 11, {});

describe("a swapped secret is growth", () => {
	for (const kind of ["repo", "environment", "dependabot", "codespaces"] as const) {
		it(`${kind} secrets: OLD → NEW at the same count reads as grown`, async () => {
			const before = await read({ [kind]: ["OLD"] });
			const after = await read({ [kind]: ["NEW"] });
			expect(before.secrets[kind]).toBe(1);
			expect(after.secrets[kind]).toBe(1);
			expect(before.identities?.secrets?.[kind]).toEqual([kind === "environment" ? "prod/OLD" : "OLD"]);
			expect(after.identities?.secrets?.[kind]).toEqual([kind === "environment" ? "prod/NEW" : "NEW"]);
			expect(destructionGrown(before, after)).toBe(true);
		});

		it(`${kind} secrets: the same names read as not grown`, async () => {
			const before = await read({ [kind]: ["OLD"] });
			const after = await read({ [kind]: ["OLD"] });
			expect(destructionGrown(before, after)).toBe(false);
		});
	}

	it("an extra secret is still growth, by count", async () => {
		const before = await read({ repo: ["OLD"] });
		const after = await read({ repo: ["OLD", "EXTRA"] });
		expect(destructionGrown(before, after)).toBe(true);
	});
});

describe("secret names across pages", () => {
	const many = (n: number): string[] => Array.from({ length: n }, (_, i) => `SECRET_${String(i).padStart(4, "0")}`);

	it("a full page followed by a short one reads every name", async () => {
		const set = await read({ repo: many(101) });
		expect(set.secrets.repo).toBe(101);
		expect(set.identities?.secrets?.repo).toEqual(many(101));
	});

	it("exactly one full page ends on the empty page after it", async () => {
		const ok = octokitWith({ repo: many(100) });
		const set = await readDestructionSet(ok, "example-org", "example-repo", 11, {});
		expect(set.identities?.secrets?.repo).toEqual(many(100));
		const secretPages = ok.request.mock.calls
			.filter(([route, params]: [string, Params]) => route === "GET /repos/{owner}/{repo}/actions/secrets" && params.per_page === 100)
			.map(([, params]: [string, Params]) => params.page);
		expect(secretPages).toEqual([1, 2]);
	});

	it("past the page cap the names are left out (unknown), never a truncated list", async () => {
		const set = await read({ repo: many(1001) });
		expect(set.secrets.repo).toBeNull(); // past the cap the whole field is unknown
		expect(set.identities?.secrets?.repo).toBeUndefined();
	});

	it("an empty list reads as no names, and the walk stops after one request", async () => {
		const ok = octokitWith({});
		const set = await readDestructionSet(ok, "example-org", "example-repo", 11, {});
		expect(set.identities?.secrets?.repo).toEqual([]);
		const pages = ok.request.mock.calls.filter(
			([route, params]: [string, Params]) => route === "GET /repos/{owner}/{repo}/dependabot/secrets" && params.per_page === 100
		);
		expect(pages).toHaveLength(1);
	});
});
