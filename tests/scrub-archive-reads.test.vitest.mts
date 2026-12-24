/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-archive-reads.test.vitest.mts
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
 * @fileoverview The archive's reads and the other lists the scrub verbs read (#382, test 20):
 * an issue archive is written only when the comments listed are the ones GitHub counts, a
 * comment is never skipped, and the repo variables and the org issue types are read whole.
 */

import { describe, expect, it, vi } from "vitest";
import { scrubGithub } from "../src/scrub/github.ts";

type Params = Record<string, unknown>;
type Answer = unknown | ((params: Params) => unknown);

const octokit = (routes: Record<string, Answer>) => ({
	request: vi.fn(async (route: string, params: Params = {}) => {
		const answer = routes[route];
		if (answer === undefined) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
		if (answer instanceof Error) throw answer;
		return { data: typeof answer === "function" ? (answer as (p: Params) => unknown)(params) : answer };
	})
});

const ISSUE = "GET /repos/{owner}/{repo}/issues/{issue_number}";
const COMMENTS = "GET /repos/{owner}/{repo}/issues/{issue_number}/comments";
const VARIABLES = "GET /repos/{owner}/{repo}/actions/variables";
const TYPES = "GET /orgs/{org}/issue-types";

const issue = (over: Params = {}): Params => ({
	node_id: "I_kwDOA",
	number: 7,
	title: "the title",
	body: "the body",
	state: "open",
	created_at: "2026-11-01T10:00:00Z",
	closed_at: null,
	labels: [],
	comments: 3,
	user: { login: "alice" },
	...over
});
const comment = (id: number, over: Params = {}): Params => ({
	id,
	body: `c${id}`,
	user: { login: "bob" },
	created_at: "2026-11-01T11:00:00Z",
	...over
});
const THREE = [comment(1), comment(2), comment(3)];

const archive = (routes: Record<string, Answer>) => {
	const ok = octokit({ [ISSUE]: issue(), [COMMENTS]: THREE, ...routes });
	return { ok, run: () => scrubGithub(() => ok as never, "example-org/holding").issueArchive("example-org/repo", 7) };
};

describe("the issue archive counts the comments it was given", () => {
	it("an issue that counts 3 and a list of 3 archives all three, labels given as text kept", async () => {
		const { run } = archive({ [ISSUE]: issue({ labels: ["bug", { name: "help" }] }) });
		await expect(run().then((out) => out.labels)).resolves.toEqual(["bug", "help"]);
		await expect(run().then((out) => out.comments.map((c) => c.id))).resolves.toEqual([1, 2, 3]);
	});

	it("a comment whose body is null is archived as empty text", async () => {
		const { run } = archive({ [COMMENTS]: [comment(1), comment(2, { body: null }), comment(3)] });
		expect((await run()).comments[1]).toMatchObject({ id: 2, body: "" });
	});

	it("a comment whose user is null has an empty author", async () => {
		const { run } = archive({ [COMMENTS]: [comment(1, { user: null }), comment(2), comment(3)] });
		expect((await run()).comments[0]).toMatchObject({ id: 1, author: "" });
	});

	it("a short list refuses with the count, the URL, and a fresh pair of reads, 3 tries", async () => {
		// The issue counts 3; the list has 2 and page 2 is empty — the same 2 rows are never served as a page 2.
		const { ok, run } = archive({ [COMMENTS]: (p) => (Number(p.page ?? 1) === 1 ? [comment(1), comment(2)] : []) });
		await expect(run()).rejects.toThrow("GitHub counts 3 comments on https://github.com/example-org/repo/issues/7 but lists 2");
		const issueReads = ok.request.mock.calls.filter(([route]) => route === ISSUE).length;
		expect(issueReads).toBe(3);
	});

	it("more listed than counted refuses the same way", async () => {
		const { run } = archive({ [ISSUE]: issue({ comments: 2 }) });
		await expect(run()).rejects.toThrow("GitHub counts 2 comments on https://github.com/example-org/repo/issues/7 but lists 3");
	});

	it("a count that settles on the next read is archived", async () => {
		let reads = 0;
		const { run } = archive({
			[ISSUE]: () => issue({ comments: 3 }),
			[COMMENTS]: (p) => {
				if (Number(p.page ?? 1) > 1) return [];
				reads++;
				return reads <= 1 ? [comment(1), comment(2)] : THREE;
			}
		});
		await expect(run()).resolves.toMatchObject({ comments: [{ id: 1 }, { id: 2 }, { id: 3 }] });
	});

	it("a comment id served twice is refused, not archived twice", async () => {
		const { run } = archive({ [COMMENTS]: [comment(1), comment(2), comment(2)] });
		await expect(run()).rejects.toThrow(/gave the same comment twice/);
	});

	it.each([
		["no comment count", issue({ comments: undefined }), /did not read back with its comment count/],
		["a comment count that is not a whole number", issue({ comments: "3" }), /did not read back with its comment count/],
		["no title", issue({ title: undefined }), /did not read back with a title/],
		["a body that is a number", issue({ body: 5 }), /did not read back with a body/],
		["no node id", issue({ node_id: undefined }), /did not read back with its ids/],
		["no labels", issue({ labels: undefined }), /did not read back with its labels/],
		["a label that is a number", issue({ labels: ["bug", 5] }), /has a label without a name/],
		["a label object without a name", issue({ labels: [{ color: "ff0000" }] }), /has a label without a name/],
		["a label with an empty name", issue({ labels: [{ name: "" }] }), /has a label without a name/]
	])("an issue with %s throws, nothing is archived", async (_what, bad, pattern) => {
		const { run } = archive({ [ISSUE]: bad });
		await expect(run()).rejects.toThrow(pattern);
	});

	it.each([
		["a comment without an id", [comment(1), { body: "x" }, comment(3)], /has an entry without its name, id or value/],
		["a comment without a body", [comment(1), { id: 2 }, comment(3)], /gave a comment without its body/],
		["a comment whose body is a number", [comment(1), comment(2, { body: 4 }), comment(3)], /gave a comment without its body/]
	])("%s throws instead of being skipped", async (_what, rows, pattern) => {
		const { run } = archive({ [COMMENTS]: rows });
		await expect(run()).rejects.toThrow(pattern);
	});

	it("a comments answer that is not a list throws", async () => {
		const { run } = archive({ [COMMENTS]: {} });
		await expect(run()).rejects.toThrow(/did not return an array/);
	});
});

describe("issueComments never skips a comment it cannot read", () => {
	const read = (rows: unknown) =>
		scrubGithub(() => octokit({ [COMMENTS]: rows }) as never, "example-org/holding").issueComments("example-org/repo", 7);

	it("reads id and body", async () => {
		await expect(read([comment(1), comment(2)])).resolves.toEqual([
			{ id: 1, body: "c1" },
			{ id: 2, body: "c2" }
		]);
	});

	it.each([
		["a comment without an id", [comment(1), { body: "x" }], /has an entry without its name, id or value/],
		["a comment without a body", [comment(1), { id: 2 }], /gave a comment without a numeric id or a text body/],
		["a comment with a null body", [comment(1), comment(2, { body: null })], /gave a comment without a numeric id or a text body/],
		["a row that is not an object", [comment(1), "x"], /has an entry without its name, id or value/]
	])("%s throws", async (_what, rows, pattern) => {
		await expect(read(rows)).rejects.toThrow(pattern);
	});
});

describe("the repo variables list", () => {
	const read = (route: Answer) =>
		scrubGithub(() => octokit({ [VARIABLES]: route }) as never, "example-org/holding").listVariables("example-org/repo");
	const page = (rows: Params[]) => (p: Params) => ({
		total_count: rows.length,
		variables: rows.slice((Number(p.page ?? 1) - 1) * 30, Number(p.page ?? 1) * 30)
	});

	it("31 variables served 30 a page are all read", async () => {
		const rows = Array.from({ length: 31 }, (_, i) => ({ name: `V${i}`, value: String(i) }));
		await expect(read(page(rows))).resolves.toHaveLength(31);
	});

	it.each([
		["a variable without a name", { total_count: 1, variables: [{ value: "x" }] }, /has an entry without its name, id or value/],
		["a variable without a value", { total_count: 1, variables: [{ name: "V" }] }, /has an entry without its name, id or value/],
		["no variables key", { total_count: 0 }, /did not return an array/],
		["a bare list", [], /did not return an array/],
		[
			"a short list",
			(p: Params) => ({ total_count: 2, variables: Number(p.page ?? 1) === 1 ? [{ name: "V", value: "x" }] : [] }),
			/gave a total of 2 and 1 entries/
		]
	])("%s throws instead of being left out", async (_what, body, pattern) => {
		await expect(read(body)).rejects.toThrow(pattern);
	});
});

describe("the org's issue types", () => {
	const read = (body: unknown) =>
		scrubGithub(() => octokit({ [TYPES]: body }) as never, "example-org/holding").orgIssueTypes("example-org");

	it("reads the names", async () => {
		await expect(read([{ name: "Bug" }, { name: "Task" }])).resolves.toEqual(["Bug", "Task"]);
	});

	it.each([
		["a type without a name", [{ name: "Bug" }, {}], /has an entry without its name, id or value/],
		["a type with an empty name", [{ name: "" }], /has an entry without its name, id or value/],
		["an answer that is not a list", {}, /page 1 did not return an array/]
	])("%s throws, so the type is never judged missing", async (_what, body, pattern) => {
		await expect(read(body)).rejects.toThrow(pattern);
	});
});
