/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-exact-listing.test.vitest.mts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The exact listing of the issues a repo has from one second, the adoption search on it, and the read of one issue's
 * transfer history.
 */

import { describe, it, expect, vi } from "vitest";
import { scrubGithub } from "../src/scrub/github.ts";

const AT = "2026-11-01T10:00:00Z";
const BEFORE = "2026-11-01T09:59:59Z";
const AFTER = "2026-11-01T10:00:01Z";
const REPO = "example-org/holding";

type Params = Record<string, unknown>;
const octokit = (answer: unknown): any => ({
	request: vi.fn(async (_route: string, params: Params) => ({
		data: typeof answer === "function" ? (answer as (p: Params) => unknown)(params) : answer
	}))
});

const transfers = (...from: Array<number | null>) => ({
	nodes: from.map((id) => ({ fromRepository: id === null ? null : { databaseId: id } }))
});
const node = (id: string, number: number, createdAt: string = AT, from: Array<number | null> = [11]) => ({
	id,
	number,
	createdAt,
	timelineItems: transfers(...from)
});
const page = (nodes: unknown[], endCursor?: string) => ({
	data: {
		repository: { databaseId: 22, issues: { pageInfo: { hasNextPage: endCursor !== undefined, endCursor: endCursor ?? null }, nodes } }
	}
});

/** The listing on a fake client; asserts it is there before calling it. */
async function listing(answer: unknown, createdAt: string = AT) {
	const client = octokit(answer);
	const gh = scrubGithub(() => client, REPO) as unknown as Record<string, unknown>;
	expect(gh.issuesAt).toBeTypeOf("function");
	const issuesAt = gh.issuesAt as (fullName: string, repoId: number, createdAt: string) => Promise<unknown[]>;
	return { client, found: issuesAt(REPO, 22, createdAt) };
}

/** Pages served in order, the last one again after that. */
const pages = (...list: unknown[]) => {
	let n = 0;
	return () => list[Math.min(n++, list.length - 1)];
};

describe("the exact listing", () => {
	it("answers every issue of that second with the repos it was transferred from, newest first in the query", async () => {
		const { client, found } = await listing(
			page([node("I_new", 9, AFTER), node("I_a", 1), node("I_b", 2, AT, [99, null]), node("I_c", 3, AT, []), node("I_old", 4, BEFORE)])
		);
		await expect(found).resolves.toEqual([
			{ nodeId: "I_a", number: 1, from: [11] },
			{ nodeId: "I_b", number: 2, from: [99, null] },
			{ nodeId: "I_c", number: 3, from: [] }
		]);
		const query = String((client.request.mock.calls[0]![1] as Params).query);
		expect(query).toContain("orderBy:{field:CREATED_AT direction:DESC}");
		expect((client.request.mock.calls[0]![1] as Params).variables).toMatchObject({ owner: "example-org", repo: "holding" });
	});

	it("stops at the first older issue", async () => {
		const { client, found } = await listing(page([node("I_a", 1), node("I_old", 2, BEFORE)], "c1"));
		await expect(found).resolves.toHaveLength(1);
		expect(client.request).toHaveBeenCalledTimes(1);
	});

	it("follows the pages while the second lasts, and lists an issue once", async () => {
		const { client, found } = await listing(pages(page([node("I_a", 1)], "c1"), page([node("I_a", 1), node("I_b", 2)])));
		await expect(found).resolves.toEqual([
			{ nodeId: "I_a", number: 1, from: [11] },
			{ nodeId: "I_b", number: 2, from: [11] }
		]);
		expect((client.request.mock.calls[1]![1] as Params).variables).toMatchObject({ cursor: "c1" });
	});

	it("compares times as times", async () => {
		const { found } = await listing(page([node("I_a", 1, "2026-11-01T10:00:00+00:00")]), "2026-11-01T10:00:00.000Z");
		await expect(found).resolves.toHaveLength(1);
	});

	it.each<[string, unknown, RegExp]>([
		["another repo under that name", { data: { repository: { ...page([]).data.repository, databaseId: 99 } } }, /is not repo id 22/],
		["the page cap", page([node("I_a", 1, AFTER)], "c"), /page cap/],
		[
			"a missing cursor",
			{ data: { repository: { databaseId: 22, issues: { pageInfo: { hasNextPage: true }, nodes: [] } } } },
			/no end cursor/
		],
		["a GraphQL error beside data", { ...page([]), errors: [{ type: "INTERNAL", message: "boom" }] }, /could not be read/],
		["a null issue", page([null]), /missing or mistyped/],
		["an issue without a creation time", page([{ id: "I_a", number: 1 }]), /createdAt is missing or mistyped/],
		["a creation time that is no time", page([node("I_a", 1, "soon")]), /is not a time/],
		["an issue of that second without its transfers", page([{ id: "I_a", number: 1, createdAt: AT }]), /missing or mistyped/],
		["a full list of transfers", page([node("I_a", 1, AT, Array<number>(100).fill(11))]), /may be more/]
	])("throws on %s", async (_name, answer, message) => {
		const { found } = await listing(answer);
		await expect(found).rejects.toThrow(message);
	});

	it("throws, with no call, on a record's time that is no time", async () => {
		const { client, found } = await listing(page([]), "");
		await expect(found).rejects.toThrow(/is not a time/);
		expect(client.request).not.toHaveBeenCalled();
	});
});

describe("the adoption search on the listing", () => {
	const search = (answer: unknown, createdAt: string = AT) => {
		const client = octokit(answer);
		return { client, found: scrubGithub(() => client, REPO).findTransferredIssue(11, createdAt) };
	};

	it("stops at the first older issue", async () => {
		const { client, found } = search(pages(page([node("I_a", 1), node("I_old", 2, BEFORE)], "c1"), page([])));
		await expect(found).resolves.toEqual({ nodeId: "I_a", number: 1 });
		expect(client.request).toHaveBeenCalledTimes(1);
	});

	it("finds the issue when the record's time is written with milliseconds", async () => {
		const { found } = search(page([node("I_a", 1)]), "2026-11-01T10:00:00.000Z");
		await expect(found).resolves.toEqual({ nodeId: "I_a", number: 1 });
	});

	it("refuses an issue whose list of transfers is full", async () => {
		const { found } = search(page([node("I_a", 1, AT, Array<number>(100).fill(11))]));
		await expect(found).rejects.toThrow(/may be more/);
	});
});

describe("the read of one issue's transfer history", () => {
	const issue = (from: Array<number | null>) => ({
		data: { node: { ...node("I_a", 4, AT, from), repository: { databaseId: 2 } } }
	});
	async function origin(answer: unknown) {
		const client = octokit(answer);
		const gh = scrubGithub(() => client, REPO) as unknown as Record<string, unknown>;
		expect(gh.issueOrigin).toBeTypeOf("function");
		return (gh.issueOrigin as (nodeId: string) => Promise<unknown>)("I_a");
	}

	it.each<[string, Array<number | null>]>([
		["one transfer", [11]],
		["several", [99, 11]],
		["a source GitHub hides", [null, 11]]
	])("answers the place, the creation time and %s", async (_name, from) => {
		await expect(origin(issue(from))).resolves.toEqual({ nodeId: "I_a", number: 4, repoDatabaseId: 2, createdAt: AT, from });
	});

	it.each<[string, unknown]>([
		["a NOT_FOUND error", { errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node" }] }],
		["a null node", { data: { node: null } }],
		["a NOT_FOUND error naming the null node", { data: { node: null }, errors: [{ type: "NOT_FOUND", path: ["node"] }] }]
	])("answers undefined on %s", async (_name, answer) => {
		await expect(origin(answer)).resolves.toBeUndefined();
	});

	it.each<[string, unknown]>([
		["another error", { errors: [{ type: "INTERNAL_SERVER_ERROR", message: "boom" }] }],
		["a node that isn't an issue", { data: { node: {} } }],
		["NOT_FOUND below an issue that is there", { ...issue([11]), errors: [{ type: "NOT_FOUND", path: ["node", "timelineItems"] }] }],
		["NOT_FOUND beside a full node", { ...issue([11]), errors: [{ type: "NOT_FOUND" }] }],
		["NOT_FOUND for something under a null node", { data: { node: null }, errors: [{ type: "NOT_FOUND", path: ["node", "repository"] }] }],
		["NOT_FOUND beside another error", { errors: [{ type: "NOT_FOUND", path: ["node"] }, { type: "INTERNAL_SERVER_ERROR" }] }],
		["a full list of transfers", issue(Array<number>(100).fill(11))]
	])("throws an unknown outcome on %s", async (_name, answer) => {
		await expect(origin(answer)).rejects.toThrow(/outcome unknown/);
	});
});
