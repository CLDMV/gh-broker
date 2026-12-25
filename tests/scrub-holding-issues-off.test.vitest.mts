/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-holding-issues-off.test.vitest.mts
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
 * The holding repo's zero-issue gate (#480): with Issues turned off an empty list says
 * nothing about the old issues, so it isn't an empty holding repo.
 */
import { describe, it, expect, vi } from "vitest";
import { holdingIssueCount } from "../src/core/verbs/scrub/holding-lock.ts";

const HOLDING = "example-org/holding";
const PULL = { number: 1, pull_request: { url: "x" } };

/** An Octokit with `rows` as holding's issue list and `answer` as GitHub's second count. */
const octokit = (answer: unknown, rows: unknown[] = []): any => ({
	request: vi.fn(async (route: string) => ({
		data: route === "POST /graphql" ? answer : rows,
		status: 200,
		headers: {},
		url: ""
	}))
});

const second = (on: unknown, totalCount = 0): unknown => ({
	data: { repository: { hasIssuesEnabled: on, issues: { totalCount } } }
});

const read = (answer: unknown, rows?: unknown[]): Promise<number> => holdingIssueCount(octokit(answer, rows), "example-org", "holding");

const OFF = `holding repo ${HOLDING}: the issue list is empty, but Issues is turned off, so old issues may exist. Turn Issues on and try again`;

describe("an empty holding repo", () => {
	it.each([
		["Issues is off", second(false), OFF],
		["Issues is not said", second(undefined), "didn't say whether Issues is on"],
		["GitHub counts an issue", second(true, 1), "GitHub counts 1 issue"],
		["the second count fails", { errors: [{ message: "boom" }] }, "second count could not be read"],
		["the second count is odd", { data: { repository: {} } }, "second count is unreadable"]
	])("is not zero when %s", async (_what, answer, text) => {
		await expect(read(answer)).rejects.toThrow(text);
	});

	it("with only pull requests passes the same check", async () => {
		await expect(read(second(false), [PULL])).rejects.toThrow(OFF);
		await expect(read(second(true), [PULL])).resolves.toBe(0);
	});

	it("keeps GitHub's status on a second count that fails", async () => {
		const ok = octokit(undefined);
		const refused = Object.assign(new Error("Forbidden"), { status: 403 });
		ok.request = vi.fn(async (route: string) => {
			if (route === "POST /graphql") throw refused;
			return { data: [], status: 200, headers: {}, url: "" };
		});
		await expect(holdingIssueCount(ok, "example-org", "holding")).rejects.toMatchObject({
			message: `holding repo ${HOLDING}: Forbidden`,
			status: 403
		});
	});

	it("is zero while Issues is on", async () => {
		await expect(read(second(true))).resolves.toBe(0);
	});

	it("needs no second count when the list has an issue", async () => {
		const ok = octokit(second(false), [{ number: 2 }]);
		await expect(holdingIssueCount(ok, "example-org", "holding")).resolves.toBe(1);
		expect(ok.request).toHaveBeenCalledTimes(1);
	});
});
