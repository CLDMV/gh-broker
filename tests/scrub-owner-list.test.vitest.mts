/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-owner-list.test.vitest.mts
 *	@Date: 2026-12-06T00:00:00-08:00 (1796544000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:39-08:00 (1796802579)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The delete confirmation's owner-list plumbing (round-12 items 3 and 5): the paginated
 * walk's shape checks, the 10-page cap, and the row's integer-id check — every failure
 * must read as "incomplete", never as "absent".
 */

import { describe, expect, it } from "vitest";

import { collectList } from "../src/core/verbs/scrub/rest.ts";
import { rowWithId } from "../src/scrub/github.ts";

/** A stub Octokit whose `request` answers from a canned list of pages (or throws). */
function stubOctokit(pages: Array<unknown>): { request: (route: string, params: Record<string, unknown>) => Promise<{ data: unknown }> } {
	let n = 0;
	return {
		request: async (_route: string, params: Record<string, unknown>) => {
			const page = Number(params.page ?? 1);
			if (page !== n + 1) throw new Error(`unexpected page ${page}`);
			n = page;
			const data = pages[page - 1];
			if (data === undefined) throw new Error(`page ${page} out of range`);
			return { data };
		}
	};
}

describe("collectList (round-12 items 3 and 5)", () => {
	it("walks every page and ends on a short one", async () => {
		const rows = await collectList(
			stubOctokit([Array.from({ length: 100 }, (_, i) => ({ id: i })), [{ id: 100 }]]) as never,
			"GET /orgs/{org}/repos",
			{ org: "example-org", type: "all" } as never,
			undefined
		);
		expect(rows).toHaveLength(101);
	});

	it("throws on a page whose body is not an array (item 5)", async () => {
		await expect(
			collectList(
				stubOctokit([{ not: "an array" }]) as never,
				"GET /orgs/{org}/repos",
				{ org: "example-org", type: "all" } as never,
				undefined
			)
		).rejects.toThrow(/did not return an array/);
	});

	it("throws at the 10-page cap (item 11)", async () => {
		const page = Array.from({ length: 100 }, (_, i) => ({ id: i }));
		await expect(
			collectList(
				stubOctokit(Array.from({ length: 11 }, () => page)) as never,
				"GET /orgs/{org}/repos",
				{ org: "example-org", type: "all" } as never,
				undefined
			)
		).rejects.toThrow(/more than 1000/);
	});
});

describe("rowWithId (round-12 item 5)", () => {
	it("maps a doc-shaped row", () => {
		expect(rowWithId({ id: 11, full_name: "example-org/repo" })).toEqual({ id: 11, fullName: "example-org/repo" });
	});

	it("throws on a row without an integer id (item 5)", () => {
		expect(() => rowWithId({ full_name: "example-org/repo" })).toThrow(/no integer id/);
		expect(() => rowWithId({ id: "abc", full_name: "example-org/repo" })).toThrow(/no integer id/);
		expect(() => rowWithId({ id: 1.5, full_name: "example-org/repo" })).toThrow(/no integer id/);
		// Number() would turn all of these into 0, so an unreadable row would read absent
		// (fail-open) — they must throw (round-13 item 4).
		expect(() => rowWithId({ id: null, full_name: "example-org/repo" })).toThrow(/no integer id/);
		expect(() => rowWithId({ id: "", full_name: "example-org/repo" })).toThrow(/no integer id/);
		expect(() => rowWithId({ id: [5], full_name: "example-org/repo" })).toThrow(/no integer id/);
	});
});
