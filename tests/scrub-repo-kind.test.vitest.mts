/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-repo-kind.test.vitest.mts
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
 * Which repos scrub refuses (#391): one under a personal account can't be recreated, and in
 * one with Issues turned off an empty issue list says nothing about the old issues.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import * as repoId from "../src/core/verbs/scrub/repo-id.ts";
import { scrubGithub } from "../src/scrub/github.ts";
import { chainFixture, cleanHarnessDirs, grantFixture, harness } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

type Mock = ReturnType<typeof vi.fn>;
type Harness = ReturnType<typeof harness>;

const REPO = "example-org/repo";
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const CONSUME = { otp: "123456", ...ARGS };
const BUDGETS = { transfersOut: 1 };
const DELETE = { action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS };
const DRAW = { action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS };
const OPEN = { action: "reserve", kind: "open", owner: "example-org", repo: "repo", scrubId: "scrub-1", budgets: BUDGETS, ...ARGS };
const BATCH = {
	action: "reserve",
	kind: "batch",
	step: "open",
	scrubId: "scrub-1",
	items: [{ owner: "example-org", repo: "repo", budgets: BUDGETS }],
	...ARGS
};

const PERSONAL = `${REPO} belongs to a personal account. Scrub can only recreate a repo in an organization.`;
const OFF = `Issues is turned off in ${REPO}. Old issues may still exist, and the delete would destroy them unseen. Turn Issues on, look at what shows up, and reserve again: https://github.com/${REPO}/settings.`;
const OFF_LATER = "the issue list is empty, but Issues is turned off, so old issues may exist. Turn Issues on and try again";
const UNSAID = "the issue list is empty, but GitHub didn't say whether Issues is on. Try again";

const identityOf = (over: Record<string, unknown>): any => ({ id: 11, fullName: REPO, ownerType: "Organization", ...over });

const identifies = (h: Harness, over: Record<string, unknown>): void => {
	(h.github.identity as Mock).mockResolvedValue(identityOf(over));
};

/** An Octokit with an empty issue list, GitHub's own count `total` and its Issues flag from `on`. */
const empty = (on: () => unknown, total = 0): any => ({
	request: vi.fn(async (route: string) => ({
		data: route === "POST /graphql" ? { data: { repository: { hasIssuesEnabled: on(), issues: { totalCount: total } } } } : [],
		status: 200,
		headers: {},
		url: ""
	}))
});

/** Make the harness's allIssues the real one. */
const realIssues = (h: Harness, on: () => unknown): void => {
	const real = scrubGithub(() => empty(on), "example-org/holding");
	(h.github.allIssues as Mock).mockImplementation((fullName: string) => real.allIssues(fullName));
};

describe("the kind of repo", () => {
	it.each([
		["a personal account", { ownerType: "User" }, PERSONAL],
		["Issues turned off", { hasIssues: false }, OFF],
		["an organization with Issues on", { hasIssues: true }, undefined],
		["no word on Issues", {}, undefined]
	])("%s", (_what, over, text) => {
		const kind = (repoId as unknown as Record<string, (identity: unknown) => unknown>).refuseRepoKind;
		expect(typeof kind).toBe("function");
		expect(kind!(identityOf(over))).toBe(text);
	});

	it.each([
		["false", false, { hasIssues: false }],
		["true", true, { hasIssues: true }],
		["a text", "false", {}]
	])("the identity read passes has_issues on: %s", async (_what, has_issues, expected) => {
		const octokit: any = {
			request: vi.fn(async () => ({ data: { id: 11, full_name: REPO, has_issues }, status: 200, headers: {}, url: "" }))
		};
		await expect(repoId.repoIdentity(octokit, REPO)).resolves.toEqual({ id: 11, fullName: REPO, ...expected });
	});
});

describe("a first open is refused", () => {
	it.each([
		["a personal repo", { ownerType: "User" }, PERSONAL],
		["a repo with Issues off", { hasIssues: false }, OFF]
	])("%s, alone and in a batch, before the destruction read", async (_what, over, text) => {
		for (const [args, said] of [
			[OPEN, `${text} Nothing was reserved.`],
			[BATCH, `item 1: ${text} Nothing was reserved.`]
		] as const) {
			const h = harness({ chains: [] });
			identifies(h, over);
			await expect(h.call(args)).rejects.toThrow(said);
			expect(h.github.destructionSet).not.toHaveBeenCalled();
			expect(h.readState().reservation).toBeNull();
		}
	});

	it("but not when GitHub says nothing about Issues", async () => {
		const h = harness({ chains: [] });
		identifies(h, {});
		await h.call(OPEN);
		expect(h.readState().reservation).not.toBeNull();
	});

	it.each([
		["a further session", { ...OPEN, continuation: true }],
		["a delete", DELETE]
	])("%s of a chain under way is reserved with Issues off", async (_what, args) => {
		const h = harness({ chains: [chainFixture()] });
		identifies(h, { hasIssues: false });
		await h.call(args);
		expect(h.readState().reservation).not.toBeNull();
	});
});

describe("an empty issue list counts only while Issues is on", () => {
	const read = (on: unknown, total = 0): Promise<unknown> =>
		scrubGithub(() => empty(() => on, total), "example-org/holding").allIssues(REPO);

	it.each([
		["turned off", false, OFF_LATER],
		["not said", undefined, UNSAID],
		["a text", "true", UNSAID]
	])("Issues %s", async (_what, on, text) => {
		await expect(read(on)).rejects.toThrow(text);
	});

	it("Issues on is empty, and a wrong count is still called that", async () => {
		await expect(read(true)).resolves.toEqual({ count: 0, lowest: undefined });
		await expect(read(false, 3)).rejects.toThrow("the issue list is empty but GitHub counts 3 issues");
	});

	it("the delete reserve is refused", async () => {
		const h = harness();
		realIssues(h, () => false);
		await expect(h.call(DELETE)).rejects.toThrow(OFF_LATER);
		expect(h.readState().reservation).toBeNull();
	});

	it.each([
		["the consume", [false]],
		["the last check before the delete", [true, false]]
	])("repo_delete is refused at %s", async (_where, answers) => {
		const h = harness();
		await h.call(DELETE);
		const reservationId = h.readState().reservation!.id;
		const left = [...answers];
		realIssues(h, () => left.shift());
		await expect(h.call({ action: "repo_delete", reservationId, ...CONSUME })).rejects.toThrow(OFF_LATER);
		expect(left).toEqual([]);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("a batch draw is refused, and the item stays ready", async () => {
		const h = harness({ grants: [grantFixture()] });
		realIssues(h, () => false);
		await expect(h.call(DRAW)).rejects.toThrow(OFF_LATER);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
	});

	it("a chain under way goes on once Issues is on again, with no halt", async () => {
		const h = harness({ chains: [chainFixture({ phase: "snapshotted" })] });
		const chain = (): { phase: string; halt: unknown } => h.readState().scrubs!["scrub-1"]!.chains[0]!;
		let on = false;
		realIssues(h, () => on);
		await expect(h.call({ action: "issue_transfer_out", scrubToken: "tok-1" })).rejects.toThrow(OFF_LATER);
		expect(chain()).toMatchObject({ phase: "snapshotted", halt: null });
		on = true;
		await h.call({ action: "issue_transfer_out", scrubToken: "tok-1" });
		expect(chain()).toMatchObject({ phase: "moved-out", halt: null });
	});
});
