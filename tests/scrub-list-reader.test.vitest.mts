/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-list-reader.test.vitest.mts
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
 * @fileoverview The one list reader (#382, step 1): a list is known only when its body is
 * the list, its total is valid, every row is named and distinct, and the reads agree.
 */

import { describe, expect, it } from "vitest";
import { collectList, fullList, readList } from "../src/core/verbs/scrub/rest.ts";

type Reply = { data: unknown; headers?: Record<string, string> };

/** A stub Octokit: `reply(call, page)` answers each request (1-based call count, requested page). */
function stub(reply: (call: number, page: number) => Reply) {
	const pages: number[] = [];
	return {
		pages,
		octokit: {
			request: async (_route: string, params: Record<string, unknown>) => {
				pages.push(Number(params.page));
				return reply(pages.length, Number(params.page));
			}
		} as never
	};
}

/** A stub that answers request N with the Nth reply of the script. */
const script = (replies: Reply[]) =>
	stub((call) => {
		const next = replies[call - 1];
		if (next === undefined) throw new Error(`unscripted request ${call}`);
		return next;
	});

const NEXT = { link: '<https://api.example.com/x?page=2>; rel="next", <https://api.example.com/x?page=3>; rel="last"' };
const names = (count: number, prefix = "n", from = 0) => Array.from({ length: count }, (_, i) => ({ name: `${prefix}${from + i}` }));

const SECRETS = "GET /repos/{owner}/{repo}/actions/secrets" as const;
const LABELS = "GET /repos/{owner}/{repo}/labels" as const;
const PARAMS = { owner: "example-org", repo: "repo" };
const secrets = { key: "secrets", id: (row: Record<string, unknown>) => row.name };
const labels = { id: (row: Record<string, unknown>) => row.name };

describe("readList: the body must be the list (1)", () => {
	it.each([
		["an empty object", {}],
		["null", null],
		["a string", "text"],
		["the list under another key", { environments: [{ name: "a" }] }],
		["a bare array on a keyed route", [{ name: "a" }]]
	])("a keyed route answered with %s is unknown after one request", async (_what, data) => {
		const s = stub(() => ({ data }));
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read.known).toBe(false);
		expect(read.known === false && read.why).toMatch(/page 1 did not return an array/);
		expect(s.pages).toEqual([1]);
	});

	it.each([
		["an object", {}],
		["null", null],
		["a string", "text"]
	])("an unkeyed route answered with %s is unknown after one request", async (_what, data) => {
		const s = stub(() => ({ data }));
		const read = await readList(s.octokit, LABELS, PARAMS, labels);
		expect(read.known).toBe(false);
		expect(s.pages).toEqual([1]);
	});
});

describe("readList: the total (2)", () => {
	it.each([
		["null", null],
		["a string", "3"],
		["a negative number", -1],
		["a fraction", 1.5]
	])("a total_count of %s is unknown", async (_what, total) => {
		const s = stub(() => ({ data: { total_count: total, secrets: [{ name: "a" }] } }));
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read.known).toBe(false);
		expect(read.known === false && read.why).toMatch(/total that is not a number/);
	});

	it("an absent total_count is known", async () => {
		const s = stub(() => ({ data: { secrets: [{ name: "a" }] } }));
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read).toMatchObject({ known: true, ids: ["a"], total: null });
	});
});

describe("readList: every row is named (3)", () => {
	it.each([
		["a number", 7],
		["null", null],
		["an object without a name", {}],
		["an empty name", { name: "" }],
		["a fractional id", { name: 1.5 }]
	])("a row that is %s makes the list unknown", async (_what, row) => {
		const s = stub(() => ({ data: { secrets: [{ name: "a" }, row] } }));
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read.known).toBe(false);
		expect(read.known === false && read.why).toMatch(/page 1 has an entry without its name, id or value/);
	});

	it("an integer id is a valid id", async () => {
		const s = stub(() => ({ data: [{ id: 0 }, { id: 4 }] }));
		const read = await readList(s.octokit, LABELS, PARAMS, { id: (row) => row.id });
		expect(read).toMatchObject({ known: true, ids: ["0", "4"] });
	});
});

describe("readList: a wrong answer is read again, and only a fresh equal pair settles it (4, 5)", () => {
	const two = (total = 3): Reply => ({ data: { total_count: total, secrets: [{ name: "a" }, { name: "b" }] } });
	const three = (last = "c"): Reply => ({ data: { total_count: 3, secrets: [{ name: "a" }, { name: "b" }, { name: last }] } });

	// A list of 2 rows under a total of 3 asks for a next page (design 382, step 4); the next page is empty, so
	// each such read is two requests: the short page and the empty one.
	const none: Reply = { data: { total_count: 3, secrets: [] } };
	const short = (_call: number, page: number): Reply => (page === 1 ? two() : none);

	it("a total of 3 with 2 entries, always, is unknown after exactly three reads", async () => {
		const s = stub(short);
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read).toEqual({ known: false, why: "gave a total of 3 and 2 entries" });
		expect(s.pages).toEqual([1, 2, 1, 2, 1, 2]);
	});

	it("wrong once, then right twice with the same ids, is known after three reads", async () => {
		const s = script([two(), none, three(), three()]);
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read).toMatchObject({ known: true, ids: ["a", "b", "c"], total: 3 });
		expect(s.pages).toEqual([1, 2, 1, 1]);
	});

	it("wrong once, a clean pair that differs, then an equal pair is known after five reads", async () => {
		const s = script([two(), none, three("c"), three("d"), three("c"), three("c")]);
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read).toMatchObject({ known: true, ids: ["a", "b", "c"] });
		expect(s.pages).toEqual([1, 2, 1, 1, 1, 1]);
	});

	it("a clean read right after a wrong one never decides alone", async () => {
		// Wrong, then one clean read and a wrong one (no pair), then a wrong read that ends the last try.
		const s = script([two(), none, three(), two(), none, two(), none]);
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read).toEqual({ known: false, why: "gave a total of 3 and 2 entries" });
		expect(s.pages).toEqual([1, 2, 1, 1, 2, 1, 2]);
	});

	it("the same id on two pages, always, is unknown", async () => {
		const s = stub((_call, page) => (page === 1 ? { data: names(100), headers: NEXT } : { data: [{ name: "n0" }] }));
		const read = await readList(s.octokit, LABELS, PARAMS, labels);
		expect(read).toEqual({ known: false, why: "gave the same entry twice" });
		expect(s.pages).toEqual([1, 2, 1, 2, 1, 2]);
	});

	it("without a total, a repeat and then a skipped row never settle; the full list does after two equal reads", async () => {
		const full1 = { data: names(100), headers: NEXT };
		const full2 = { data: names(50, "n", 100) };
		const skipped1 = { data: names(99), headers: NEXT };
		const s = script([
			{ data: names(100), headers: NEXT },
			{ data: [{ name: "n0" }] }, // read 1: a repeated id
			skipped1,
			full2, // read 2: a skipped row, clean on its own
			full1,
			full2, // read 3: the full list, so the pair differs
			full1,
			full2,
			full1,
			full2 // reads 4 and 5: equal
		]);
		const read = await readList(s.octokit, LABELS, PARAMS, labels);
		expect(read.known).toBe(true);
		expect(read.known && read.items).toHaveLength(150);
		expect(s.pages).toHaveLength(10);
	});
});

describe("readList: pages, totals and how many reads it takes (6)", () => {
	it("pages with different totals, always, are unknown", async () => {
		const s = stub((_call, page) => ({
			data: { total_count: page === 1 ? 150 : 149, secrets: page === 1 ? names(100) : names(50, "n", 100) }
		}));
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read).toEqual({ known: false, why: "gave different totals on different pages" });
		expect(s.pages).toEqual([1, 2, 1, 2, 1, 2]);
	});

	it("150 entries without a total are read twice", async () => {
		const s = stub((_call, page) => (page === 1 ? { data: names(100), headers: NEXT } : { data: names(50, "n", 100) }));
		const read = await readList(s.octokit, LABELS, PARAMS, labels);
		expect(read).toMatchObject({ known: true, total: null });
		expect(s.pages).toEqual([1, 2, 1, 2]);
	});

	it("pairs that always differ are unknown after six reads", async () => {
		// Read k (two requests each) carries its own names, so no two reads are equal.
		const s = stub((call, page) => {
			const read = Math.floor((call - 1) / 2);
			return page === 1 ? { data: names(100, `r${read}-`), headers: NEXT } : { data: names(50, `r${read}-`, 100) };
		});
		const read = await readList(s.octokit, LABELS, PARAMS, labels);
		expect(read).toEqual({ known: false, why: "gave different entries on two reads" });
		expect(s.pages).toHaveLength(12);
	});

	it("150 entries with a total are read once", async () => {
		const s = stub((_call, page) => ({ data: { total_count: 150, secrets: page === 1 ? names(100) : names(50, "n", 100) } }));
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read).toMatchObject({ known: true, total: 150 });
		expect(s.pages).toEqual([1, 2]);
	});

	it("50 entries without a total are read once", async () => {
		const s = stub(() => ({ data: names(50) }));
		const read = await readList(s.octokit, LABELS, PARAMS, labels);
		expect(read).toMatchObject({ known: true });
		expect(s.pages).toEqual([1]);
	});

	it("collectList is one pass: two pages without a total are read once", async () => {
		const s = stub((_call, page) => ({ data: page === 1 ? names(100) : names(50, "n", 100) }));
		const rows = await collectList(s.octokit, LABELS, PARAMS, undefined, (row) => row.name);
		expect(rows).toHaveLength(150);
		expect(s.pages).toEqual([1, 2]);
	});
});

describe("readList: short pages and the Link header (7, 8)", () => {
	it("45 entries served 30 a page with a total are all read", async () => {
		const s = stub((_call, page) => ({ data: { total_count: 45, secrets: page === 1 ? names(30) : names(15, "n", 30) } }));
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read.known && read.items).toHaveLength(45);
		expect(s.pages).toEqual([1, 2]);
	});

	it("45 entries served 30 a page with a Link header and no total are all read", async () => {
		const s = stub((_call, page) => (page === 1 ? { data: names(30), headers: NEXT } : { data: names(15, "n", 30) }));
		const read = await readList(s.octokit, LABELS, PARAMS, labels);
		expect(read.known && read.items).toHaveLength(45);
	});

	it("a full page of 100 whose Link has no next is one request", async () => {
		const s = stub(() => ({ data: names(100), headers: { link: '<https://api.example.com/x?page=1>; rel="prev"' } }));
		const read = await readList(s.octokit, LABELS, PARAMS, labels);
		expect(read.known).toBe(true);
		expect(s.pages).toEqual([1]);
	});

	it.each([
		["no headers on the answer", undefined],
		["headers without a Link", {}]
	])("a full page of 100 with %s asks for a second page", async (_what, headers) => {
		const s = stub((_call, page) => (page === 1 ? { data: names(100), ...(headers ? { headers } : {}) } : { data: [] }));
		const rows = await collectList(s.octokit, LABELS, PARAMS, undefined, (row) => row.name);
		expect(rows).toHaveLength(100);
		expect(s.pages).toEqual([1, 2]);
	});
});

describe("readList: the cap (9)", () => {
	it("more than the cap, even with a valid total, is unknown after one read, with the number read", async () => {
		const s = stub((_call, page) => ({ data: { total_count: 5000, secrets: names(100, `p${page}-`) } }));
		const read = await readList(s.octokit, SECRETS, PARAMS, secrets);
		expect(read.known).toBe(false);
		expect(read.known === false && read.why).toMatch(/hit the walk cap: it has more than 1000 items \(1000 read\)/);
		expect(s.pages).toHaveLength(10);
	});

	it("1000 variables served 30 a page are all read within 34 pages", async () => {
		const s = stub((_call, page) => ({ data: { total_count: 1000, variables: names(page < 34 ? 30 : 10, `p${page}-`) } }));
		const read = await readList(s.octokit, "GET /repos/{owner}/{repo}/actions/variables", PARAMS, {
			key: "variables",
			id: (row) => row.name,
			pages: 34
		});
		expect(read.known && read.items).toHaveLength(1000);
		expect(s.pages).toHaveLength(34);
	});

	it("collectList keeps its own wording at the cap", async () => {
		const s = stub((_call, page) => ({ data: names(100, `p${page}-`) }));
		await expect(collectList(s.octokit, LABELS, PARAMS, undefined, (row) => row.name)).rejects.toThrow(/has more than 1000 items/);
	});
});

describe("readList: a failed request keeps its status (10)", () => {
	it.each([403, 500])("a %i is thrown with its status", async (status) => {
		const s = stub(() => {
			throw Object.assign(new Error("refused"), { status });
		});
		await expect(readList(s.octokit, LABELS, PARAMS, labels)).rejects.toMatchObject({ status });
		await expect(fullList(s.octokit, LABELS, PARAMS, labels)).rejects.toMatchObject({ status });
	});

	it("fullList throws <route> <why> for an unknown list", async () => {
		const s = stub(() => ({ data: {} }));
		await expect(fullList(s.octokit, LABELS, PARAMS, labels)).rejects.toThrow(
			"GET /repos/{owner}/{repo}/labels page 1 did not return an array"
		);
	});
});
