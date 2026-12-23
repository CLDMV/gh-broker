/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-reader-routes.test.vitest.mts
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
 * @fileoverview Two guards the strict reader keeps (#382): the user route of the owner
 * repo list, and the abort signal on every page of the destruction reads.
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { readDestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { scrubGithub } from "../src/scrub/github.ts";
import { chainFixture, cleanHarnessDirs, harness, iso, T0 } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

type Params = Record<string, unknown>;

describe("the user route (25)", () => {
	it("ownerRepoList for a user sends GET /user/repos with affiliation owner and returns each id and full name", async () => {
		const request = vi.fn(async (___route: string, ___params: Params) => ({
			data: [
				{ id: 5, full_name: "scrub-bot/repo" },
				{ id: 6, full_name: "scrub-bot/other" }
			],
			status: 200,
			headers: {},
			url: ""
		}));
		const rows = await scrubGithub(() => ({ request }) as never, "example-org/holding").ownerRepoList("scrub-bot", false);
		expect(rows).toEqual([
			{ id: 5, fullName: "scrub-bot/repo" },
			{ id: 6, fullName: "scrub-bot/other" }
		]);
		const [route, params] = request.mock.calls[0]!;
		expect(route).toBe("GET /user/repos");
		expect(params).toMatchObject({ affiliation: "owner" });
	});

	it("abort on a chain at the token's own login, with no recorded owner type, reads the user route", async () => {
		const h = harness({
			chains: [chainFixture({ phase: "moved-out", oldName: "scrub-bot/repo", delete: { attempted: iso(T0), confirmed: null } })]
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		await h.call({ action: "abort", scrubToken: "tok-1" }).catch(() => undefined);
		expect(h.github.ownerRepoList).toHaveBeenCalledWith("scrub-bot", false);
	});
});

describe("the destruction reads' signal (27)", () => {
	it("every request carries the caller's signal, the second page of a list included", async () => {
		const forksPage = (params: Params) => (params.page === 1 ? Array.from({ length: 100 }, (_, i) => ({ id: i + 1 })) : [{ id: 101 }]);
		const routes: Record<string, unknown> = {
			"GET /repos/{owner}/{repo}": {
				forks_count: 101,
				stargazers_count: 0,
				subscribers_count: 0,
				has_wiki: false,
				has_pages: false,
				has_projects: false,
				owner: { type: "Organization" }
			},
			"GET /repos/{owner}/{repo}/actions/artifacts": { total_count: 0, artifacts: [] },
			"GET /repos/{owner}/{repo}/actions/secrets": { total_count: 0, secrets: [] },
			"GET /repos/{owner}/{repo}/dependabot/secrets": { total_count: 0, secrets: [] },
			"GET /repos/{owner}/{repo}/codespaces/secrets": { total_count: 0, secrets: [] },
			"GET /repos/{owner}/{repo}/environments": { total_count: 0, environments: [] },
			"GET /repos/{owner}/{repo}/forks": forksPage,
			"GET /repos/{owner}/{repo}/keys": [],
			"GET /repos/{owner}/{repo}/security-advisories": [],
			"GET /repos/{owner}/{repo}/releases": [],
			"GET /repos/{owner}/{repo}/projects": [],
			"POST /graphql": {
				data: { repository: { pullRequests: { totalCount: 0 }, discussions: { totalCount: 0 }, packages: { totalCount: 0 } } }
			}
		};
		const seen: Array<{ route: string; page: unknown; signal: unknown }> = [];
		const request = vi.fn(async (route: string, params: Params) => {
			seen.push({ route, page: params.page, signal: (params.request as { signal?: AbortSignal } | undefined)?.signal });
			const answer = routes[route];
			if (answer === undefined) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
			return {
				data: typeof answer === "function" ? (answer as (p: Params) => unknown)(params) : answer,
				status: 200,
				headers: {},
				url: ""
			};
		});
		const controller = new AbortController();
		await readDestructionSet({ request } as never, "example-org", "repo", 11, { signal: controller.signal });
		expect(seen.some((s) => s.route === "GET /repos/{owner}/{repo}/forks" && s.page === 2)).toBe(true);
		expect(seen.length).toBeGreaterThan(8);
		for (const s of seen) expect(s.signal, `${s.route} page ${String(s.page)}`).toBe(controller.signal);
	});
});
