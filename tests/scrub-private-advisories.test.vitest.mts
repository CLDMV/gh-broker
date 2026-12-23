/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-private-advisories.test.vitest.mts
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
 * GitHub answers `GET /repos/{owner}/{repo}/security-advisories` with 404 on a private
 * repo (repository advisories only exist on public ones), and with an empty list on a
 * public repo that has none. The destruction-set read counts zero for a private repo's
 * 404 and still refuses on a public repo's 404 or any other error (#359).
 */

import { describe, it, expect, vi } from "vitest";
import { readDestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { destructionGrown } from "../src/scrub/reservations.ts";

type Params = Record<string, unknown>;

interface Repo {
	private: boolean;
	/** What the advisories route does: a list, or an HTTP status to fail with. */
	advisories: unknown[] | number;
}

const paged =
	(key: string): ((p: Params) => unknown) =>
	() => ({ total_count: 0, [key]: [] });

/** A repo whose every route answers empty, except the advisories route. */
function octokitFor(repo: Repo): any {
	const routes: Record<string, unknown> = {
		"GET /repos/{owner}/{repo}": {
			private: repo.private,
			forks_count: 0,
			stargazers_count: 0,
			subscribers_count: 0,
			has_wiki: false,
			has_pages: false,
			has_projects: false,
			owner: { type: "Organization" }
		},
		"GET /repos/{owner}/{repo}/actions/artifacts": { total_count: 0, artifacts: [] },
		"GET /repos/{owner}/{repo}/actions/secrets": paged("secrets"),
		"GET /repos/{owner}/{repo}/dependabot/secrets": paged("secrets"),
		"GET /repos/{owner}/{repo}/codespaces/secrets": paged("secrets"),
		"GET /repos/{owner}/{repo}/environments": paged("environments"),
		"GET /repos/{owner}/{repo}/forks": [],
		"GET /repos/{owner}/{repo}/keys": [],
		"GET /repos/{owner}/{repo}/releases": [],
		"POST /graphql": {
			data: { repository: { pullRequests: { totalCount: 0 }, discussions: { totalCount: 0 }, packages: { totalCount: 0 } } }
		}
	};
	return {
		request: vi.fn(async (route: string, params: Params) => {
			if (route === "GET /repos/{owner}/{repo}/security-advisories") {
				if (typeof repo.advisories === "number") throw Object.assign(new Error(`HTTP ${repo.advisories}`), { status: repo.advisories });
				return { data: repo.advisories, status: 200, headers: {}, url: "" };
			}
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

const read = (repo: Repo) => readDestructionSet(octokitFor(repo), "example-org", "example-repo", 11, {});

describe("security advisories on a private repo (#359)", () => {
	it("a 404 on a private repo reads as zero advisories, with no identities", async () => {
		const set = await read({ private: true, advisories: 404 });
		expect(set.securityAdvisories).toBe(0);
		expect(set.identities?.securityAdvisories).toEqual([]);
	});

	it("a 404 on a public repo is still a failed read", async () => {
		await expect(read({ private: false, advisories: 404 })).rejects.toMatchObject({ status: 404 });
	});

	it.each([403, 500, 502])("a %s on a private repo is still a failed read", async (status) => {
		await expect(read({ private: true, advisories: status })).rejects.toMatchObject({ status });
	});

	it("a public repo's empty list still counts zero", async () => {
		const set = await read({ private: false, advisories: [] });
		expect(set.securityAdvisories).toBe(0);
		expect(set.identities?.securityAdvisories).toEqual([]);
	});

	it("a private repo read twice reads as not grown", async () => {
		const before = await read({ private: true, advisories: 404 });
		const after = await read({ private: true, advisories: 404 });
		expect(destructionGrown(before, after)).toBe(false);
	});

	it("a repo that turns public between the reserve and the approve, with advisories, reads as grown", async () => {
		const before = await read({ private: true, advisories: 404 });
		const after = await read({ private: false, advisories: [{ ghsa_id: "GHSA-aaaa-bbbb-cccc" }] });
		expect(after.securityAdvisories).toBe(1);
		expect(destructionGrown(before, after)).toBe(true);
	});
});
