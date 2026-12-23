/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-secret-count-mismatch.test.vitest.mts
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
 * A secrets route whose `total_count` disagrees with the names it lists (or lists an
 * entry with no name) is an inconsistent answer: the count reads as unknown, which
 * refuses, never as an unchanged set. One clean re-read absorbs a secret added between
 * the two reads.
 */

import { describe, it, expect, vi } from "vitest";
import { readDestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { destructionGrown, unknownDestructionKey, unknownReadText } from "../src/scrub/reservations.ts";

type Params = Record<string, unknown>;
type Handler = (params: Params, call: number) => unknown;

const secret = (name: string) => ({ name, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" });

const paged =
	(key: string, all: unknown[], total: number = all.length) =>
	(params: Params) => {
		const perPage = Number(params.per_page ?? 30);
		const page = Number(params.page ?? 1);
		return { total_count: total, [key]: all.slice((page - 1) * perPage, page * perPage) };
	};

const ROUTES = {
	repo: "GET /repos/{owner}/{repo}/actions/secrets",
	dependabot: "GET /repos/{owner}/{repo}/dependabot/secrets",
	codespaces: "GET /repos/{owner}/{repo}/codespaces/secrets",
	environment: "GET /repos/{owner}/{repo}/environments/{environment_name}/secrets",
	environments: "GET /repos/{owner}/{repo}/environments"
} as const;
type Kind = keyof typeof ROUTES;

/** An organization repo with one environment ("prod"); `handlers` replaces a route's answer. */
function octokitWith(handlers: Partial<Record<Kind, Handler>>): any {
	const calls: Record<string, number> = {};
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
		[ROUTES.repo]: paged("secrets", []),
		[ROUTES.dependabot]: paged("secrets", []),
		[ROUTES.codespaces]: paged("secrets", []),
		[ROUTES.environment]: paged("secrets", []),
		"GET /repos/{owner}/{repo}/environments": paged("environments", [{ id: 1, name: "prod" }]),
		"GET /repos/{owner}/{repo}/forks": [],
		"GET /repos/{owner}/{repo}/keys": [],
		"GET /repos/{owner}/{repo}/security-advisories": [],
		"GET /repos/{owner}/{repo}/releases": [],
		"POST /graphql": {
			data: { repository: { pullRequests: { totalCount: 0 }, discussions: { totalCount: 0 }, packages: { totalCount: 0 } } }
		}
	};
	for (const kind of Object.keys(handlers) as Kind[]) routes[ROUTES[kind]] = handlers[kind];
	return {
		request: vi.fn(async (route: string, params: Params) => {
			const answer = routes[route];
			if (answer === undefined) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
			// A "call" is one whole read: it starts at page 1.
			if (params.page === 1) calls[route] = (calls[route] ?? 0) + 1;
			const data = typeof answer === "function" ? (answer as Handler)(params, calls[route] ?? 1) : answer;
			return { data, status: 200, headers: {}, url: "" };
		})
	};
}

const read = (handlers: Partial<Record<Kind, Handler>>) => readDestructionSet(octokitWith(handlers), "example-org", "example-repo", 11, {});

for (const kind of ["repo", "dependabot", "codespaces", "environment"] as const) {
	describe(`${kind} secrets`, () => {
		it("a total of 1 with an empty list is unknown, not unchanged", async () => {
			const before = await read({ [kind]: paged("secrets", [secret("A")]) });
			const after = await read({ [kind]: paged("secrets", [], 1) });
			expect(before.secrets[kind]).toBe(1);
			expect(after.secrets[kind]).toBeNull();
			expect(unknownDestructionKey(after)).toBe(`secrets.${kind}`);
			expect(destructionGrown(before, after)).toBe(true);
		});

		it("a list longer than its total is unknown", async () => {
			const after = await read({ [kind]: paged("secrets", [secret("A"), secret("B")], 1) });
			expect(unknownDestructionKey(after)).toBe(`secrets.${kind}`);
		});

		it("an entry without a name is unknown", async () => {
			const after = await read({ [kind]: paged("secrets", [{ created_at: "2026-12-01T00:00:00Z" }]) });
			expect(after.secrets[kind]).toBeNull();
			expect(unknownDestructionKey(after)).toBe(`secrets.${kind}`);
		});

		it("a mismatch that one clean re-read clears (a secret added between pages) reads normally", async () => {
			const after = await read({
				[kind]: (params: Params, call: number) =>
					call === 1 ? paged("secrets", [secret("A")], 2)(params) : paged("secrets", [secret("A"), secret("B")])(params)
			});
			expect(after.secrets[kind]).toBe(2);
			expect(unknownDestructionKey(after)).toBeNull();
		});

		it("a consistent answer is unaffected", async () => {
			const after = await read({ [kind]: paged("secrets", [secret("A")]) });
			expect(after.secrets[kind]).toBe(1);
			expect(unknownDestructionKey(after)).toBeNull();
		});
	});
}

const entries = (n: number): unknown[] => Array.from({ length: n }, (_, i) => secret(`S${String(i).padStart(4, "0")}`));

for (const kind of ["repo", "dependabot", "codespaces", "environment"] as const) {
	describe(`${kind} secrets: the other ways a list can disagree with its total`, () => {
		it("duplicate names don't count as distinct secrets", async () => {
			const before = await read({ [kind]: paged("secrets", [secret("A"), secret("B")]) });
			const after = await read({ [kind]: paged("secrets", [secret("A"), secret("A")], 2) });
			expect(before.secrets[kind]).toBe(2);
			expect(after.secrets[kind]).toBeNull();
			expect(destructionGrown(before, after)).toBe(true);
		});

		it("a total below the entries read past the page cap is unknown", async () => {
			const after = await read({ [kind]: paged("secrets", entries(1001), 1) });
			expect(after.secrets[kind]).toBeNull();
			expect(unknownDestructionKey(after)).toBe(`secrets.${kind}`);
		});

		it("pages that report different totals are unknown", async () => {
			const after = await read({
				[kind]: (params: Params) =>
					Number(params.page ?? 1) === 1 ? { total_count: 100, secrets: entries(100) } : { total_count: 101, secrets: [] }
			});
			expect(after.secrets[kind]).toBeNull();
			expect(unknownDestructionKey(after)).toBe(`secrets.${kind}`);
		});
	});
}

describe("the environments list itself", () => {
	const twoEnvs = [
		{ id: 1, name: "prod" },
		{ id: 2, name: "staging" }
	];
	const withSecrets = { environment: paged("secrets", [secret("A")]) };

	it("a total of 2 listing only one environment is unknown, not a smaller count", async () => {
		const before = await read({ environments: paged("environments", twoEnvs), ...withSecrets });
		const after = await read({ environments: paged("environments", [twoEnvs[0]], 2), ...withSecrets });
		expect(before.secrets.environment).toBe(2);
		expect(after.secrets.environment).toBeNull();
		expect(after.identities?.secrets?.environment).toBeUndefined();
		expect(destructionGrown(before, after)).toBe(true);
	});

	it("an environment without a name is unknown, not skipped", async () => {
		const after = await read({ environments: paged("environments", [twoEnvs[0], { id: 9 }]), ...withSecrets });
		expect(after.secrets.environment).toBeNull();
		expect(unknownDestructionKey(after)).toBe("secrets.environment");
	});

	it("a route that reports no total is not a mismatch", async () => {
		const after = await read({
			environments: () => ({ environments: twoEnvs }),
			...withSecrets
		});
		expect(after.secrets.environment).toBe(2);
		expect(unknownDestructionKey(after)).toBeNull();
	});

	it("a mismatch that one clean re-read clears reads normally", async () => {
		const after = await read({
			environments: (params: Params, call: number) =>
				call === 1 ? paged("environments", [twoEnvs[0]], 2)(params) : paged("environments", twoEnvs)(params),
			...withSecrets
		});
		expect(after.secrets.environment).toBe(2);
	});
});

describe("the refusal text", () => {
	it("a secrets field does not claim the walk cap", () => {
		expect(unknownReadText("secrets.repo")).toBe("could not read the full list");
		expect(unknownReadText("secrets.environment")).toBe("could not read the full list");
	});

	it("the other fields keep the walk cap wording", () => {
		expect(unknownReadText("pullRequests")).toBe("hit the walk cap");
	});
});
