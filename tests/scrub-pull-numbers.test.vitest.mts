/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-pull-numbers.test.vitest.mts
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
 * The numbers of pull requests: the snapshot lists them, the delete wants the list complete and the agent's word on the
 * count, and the walk puts a closed notice on each number. A notice holds nothing of the pull request and is never
 * deleted.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { harness, chainFixture, grantFixture, cleanHarnessDirs, READ_SET, T0, iso } from "./scrub-batch-harness.mts";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { numberKind, noticeText, walkBound } from "../src/scrub/reservations.ts";
import { pullState, type PullState } from "../src/core/verbs/scrub/snapshot.ts";
import { scrubGithub } from "../src/scrub/github.ts";
import { ACTIONS } from "../src/scrub/phases.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";

type Harness = ReturnType<typeof harness>;
type Mock = ReturnType<typeof vi.fn>;

const snapshot = (pulls?: Record<string, PullState>) => ({
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] },
	...(pulls ? { pulls } : {})
});

const chainOf = (h: Harness): ChainRecord => h.readState().scrubs!["scrub-1"]!.chains[0]!;

/** The delete side: a moved-out chain, GitHub counting the pull requests `live` lists. */
function deleting(live: Record<string, PullState>, listed: Record<string, PullState> | undefined, over: Record<string, unknown> = {}) {
	const h = harness({ chains: [chainFixture({ snapshot: snapshot(listed), movedOut: {}, ...over })] });
	(h.github.destructionSet as Mock).mockResolvedValue(READ_SET({ pullRequests: Object.keys(live).length }));
	const pullStates = vi.fn(async () => live);
	h.github.pullStates = pullStates;
	const reserve = (more: Record<string, unknown> = {}) =>
		h.call({
			action: "reserve",
			kind: "delete",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1",
			...more
		}) as Promise<{ summary: string[] }>;
	return { ...h, reserve, pullStates };
}

/** The walk side: a recreated repo, numbers 1 to 3, where 2 was a pull request. */
function walking(over: Record<string, unknown> = {}) {
	const budgets = { placeholders: 6, placeholderDeletes: 3 };
	const h = harness({
		chains: [
			chainFixture({
				phase: "created",
				newId: 42,
				maxNumber: 3,
				nextNumber: 2,
				movedOut: {},
				snapshot: snapshot({ "2": "merged" }),
				delete: { attempted: iso(T0), confirmed: iso(T0) },
				create: { attempted: iso(T0), confirmed: iso(T0) },
				sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: budgets, remaining: budgets, globalShare: 500 }],
				...over
			})
		]
	});
	(h.github.identity as Mock).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
	const issueAt = vi.fn(async (): Promise<unknown> => undefined);
	const createIssue = vi.fn(async () => ({ nodeId: "notice-2", number: 2 }));
	const setIssueState = vi.fn(async () => {});
	const issueNodeById = vi.fn(async (): Promise<unknown> => ({ nodeId: "notice-2", number: 2, repoDatabaseId: 42 }));
	const deleteIssue = vi.fn(async () => {});
	Object.assign(h.github, { issueAt, createIssue, setIssueState, issueNodeById, deleteIssue });
	const create = (more: Record<string, unknown> = {}) => h.call({ action: "placeholder_create", scrubToken: "tok-1", ...more });
	const left = () => chainOf(h).sessions[0]!.remaining.placeholders;
	return { ...h, issueAt, createIssue, setIssueState, issueNodeById, deleteIssue, create, left };
}

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	cleanHarnessDirs();
});

describe("what a number was", () => {
	const chain = {
		maxNumber: 3,
		offset: 1,
		movedOut: { a: { originalNumber: 5, resolution: "in-holding" } },
		snapshot: snapshot({ "2": "open" })
	} as unknown as ChainRecord;

	it("is an issue, a pull request or a gap, and every number is a gap without a list", () => {
		expect([5, 2, 1].map((n) => numberKind(chain, n))).toEqual(["issue", "pull", "gap"]);
		expect(numberKind({ ...chain, snapshot: snapshot() } as ChainRecord, 2)).toBe("gap");
		expect(walkBound(chain)).toBe(6);
	});

	it("reads a pull request's state from GitHub's fields, and only a merged one is called that", () => {
		expect([pullState("open", null), pullState("closed", null), pullState("closed", iso(T0))]).toEqual(["open", "closed", "merged"]);
		expect(noticeText(12, "merged")).toEqual({
			title: "Pull request 12 (text not brought back)",
			body: "This number belonged to a pull request, merged. Its text was not brought back after a history cleanup."
		});
		for (const state of ["open", "closed", undefined] as const)
			expect(noticeText(12, state).body).toBe(
				"This number belonged to a pull request. Its text was not brought back after a history cleanup."
			);
	});
});

describe("the delete reserve", () => {
	const both: Record<string, PullState> = { "2": "merged", "7": "open" };

	it("wants the agent's word, equal to GitHub's count", async () => {
		const h = deleting(both, both);
		for (const word of [undefined, { saved: 1 }, { saved: "2" }, 2])
			await expect(h.reserve(word === undefined ? {} : { pulls: word })).rejects.toThrow(/"pulls" must be \{ saved: 2 \}/);
		expect(h.readState().reservation).toBeNull();
	});

	it("says how many notices will be made, which are still open and whose word the count is", async () => {
		const h = deleting(both, both);
		const out = await h.reserve({ pulls: { saved: 2 } });
		expect(out.summary[1]).toContain("2 closed notice issue(s) will take their numbers, and their texts are not brought back.");
		expect(out.summary[1]).toContain("The agent says it saved all 2; the broker can't check that.");
		expect(out.summary[1]).toContain("Do first: pull request(s) 7 still open");
		expect(h.readState().reservation).toMatchObject({ pulls: { saved: 2, open: [7] } });
	});

	it("refuses a number the snapshot doesn't list, and a snapshot with no list at all", async () => {
		await expect(deleting(both, { "2": "merged" }).reserve({ pulls: { saved: 2 } })).rejects.toThrow(
			/doesn't list pull request\(s\) 7 — take settings_snapshot again/
		);
		await expect(deleting(both, undefined).reserve({ pulls: { saved: 2 } })).rejects.toThrow(/has no list of the pull requests/);
	});

	it("refuses a list that failed or is shorter than GitHub's count", async () => {
		const short = deleting(both, both);
		short.pullStates.mockResolvedValue({ "2": "merged" });
		await expect(short.reserve({ pulls: { saved: 2 } })).rejects.toThrow(/gave 1 of the 2 GitHub counts/);
		const failed = deleting(both, both);
		failed.pullStates.mockRejectedValue(new Error("boom"));
		await expect(failed.reserve({ pulls: { saved: 2 } })).rejects.toThrow(/the list of pull requests/);
		expect(failed.readState().reservation).toBeNull();
	});

	it("asks nothing and reads no list when the repo has no pull requests", async () => {
		const h = deleting({}, undefined);
		const out = await h.reserve();
		expect(out.summary[1]).not.toContain("Pull requests:");
		expect(h.pullStates).not.toHaveBeenCalled();
	});

	it("is checked again before the delete code is spent", async () => {
		const h = deleting(both, both);
		await h.reserve({ pulls: { saved: 2 } });
		h.pullStates.mockResolvedValue({ "2": "merged", "9": "open" });
		const { id } = h.readState().reservation!;
		await expect(
			h.call({ action: "repo_delete", reservationId: id, otp: "123456", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/doesn't list pull request\(s\) 9/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("is checked again at a batch draw", async () => {
		const h = harness({
			chains: [chainFixture({ snapshot: snapshot({ "2": "merged" }), movedOut: {} })],
			grants: [
				grantFixture({
					items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET({ pullRequests: 1 }), issueCount: 0 }]
				})
			]
		});
		(h.github.destructionSet as Mock).mockResolvedValue(READ_SET({ pullRequests: 1 }));
		h.github.pullStates = vi.fn(async () => ({ "4": "open" as const }));
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/doesn't list pull request\(s\) 4/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});

describe("which list counts", () => {
	const state = (h: Harness) => (chainOf(h).snapshot as { pulls?: Record<string, PullState> }).pulls;

	it("saves the list read before the delete code over the snapshot's, so a merge since then is said", async () => {
		const h = deleting({ "7": "merged" }, { "3": "closed", "7": "open" });
		(h.github.destructionSet as Mock).mockResolvedValue(READ_SET({ pullRequests: 1 }));
		await h.reserve({ pulls: { saved: 1 } });
		const { id } = h.readState().reservation!;
		await h.call({ action: "repo_delete", reservationId: id, otp: "123456", session: "sess-1", scrubToken: "tok-1" });
		expect(state(h)).toEqual({ "3": "closed", "7": "merged" });
	});

	it("does the same at a batch draw", async () => {
		const item = { id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET({ pullRequests: 1 }), issueCount: 0 };
		const h = harness({
			chains: [chainFixture({ snapshot: snapshot({ "7": "open" }), movedOut: {} })],
			grants: [grantFixture({ items: [item] })]
		});
		(h.github.destructionSet as Mock).mockResolvedValue(READ_SET({ pullRequests: 1 }));
		h.github.pullStates = vi.fn(async () => ({ "7": "merged" as const }));
		await h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		expect(state(h)).toEqual({ "7": "merged" });
	});

	it("raises the highest number at a retake, so a pull request opened since the open doesn't stop the delete", async () => {
		const budgets = { transfersOut: 5, snapshot: 2 };
		const h = deleting(
			{ "41": "open" },
			{},
			{
				sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: budgets, remaining: budgets, globalShare: 500 }]
			}
		);
		(h.github.maxIssueNumber as Mock).mockResolvedValue(41);
		(h.github.readSnapshot as Mock).mockResolvedValue({ ...snapshot({ "41": "open" }) });
		await h.call({ action: "settings_snapshot", scrubToken: "tok-1" });
		expect(chainOf(h).maxNumber).toBe(41);
		await h.reserve({ pulls: { saved: 1 } });
		const { id } = h.readState().reservation!;
		await h.call({ action: "repo_delete", reservationId: id, otp: "123456", session: "sess-1", scrubToken: "tok-1" });
		expect(h.github.repoDelete).toHaveBeenCalled();
		expect(numberKind(chainOf(h), 41)).toBe("pull");
	});
});

describe("a further session that takes the snapshot the first open couldn't", () => {
	it("raises the highest number to the list's, so the delete goes through", async () => {
		const h = harness({ chains: [chainFixture({ phase: "open", snapshot: null, movedOut: {}, sessions: [], maxNumber: 40 })] });
		(h.github.destructionSet as Mock).mockResolvedValue(READ_SET({ pullRequests: 1 }));
		(h.github.maxIssueNumber as Mock).mockResolvedValue(41);
		(h.github.readSnapshot as Mock).mockResolvedValue(snapshot({ "41": "open" }));
		h.github.pullStates = vi.fn(async () => ({ "41": "open" as const }));
		const args = { session: "sess-1", scrubToken: "tok-1" };
		const repo = { owner: "example-org", repo: "repo" };
		await h.call({ action: "reserve", kind: "open", ...repo, ...args, continuation: true, budgets: { transfersOut: 5 } });
		await h.call({ action: "session_open", reservationId: h.readState().reservation!.id, otp: "123456", ...args });
		expect(chainOf(h).maxNumber).toBe(41);
		await h.call({ action: "issue_transfer_out", ...args });
		h.clock.t += 121_000;
		await h.call({ action: "reserve", kind: "delete", ...repo, ...args, pulls: { saved: 1 } });
		await h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...args });
		expect(h.github.repoDelete).toHaveBeenCalled();
	});
});

describe("the walk on a pull request's number", () => {
	it("refuses a plain placeholder there, and kind pull anywhere else", async () => {
		const h = walking();
		await expect(h.create()).rejects.toThrow(/number 2 was a pull request's/);
		await expect(walking({ nextNumber: 1 }).create({ kind: "pull" })).rejects.toThrow(/not on the snapshot's list of pull requests/);
		await expect(h.create({ kind: "issue" })).rejects.toThrow(/"kind" is "pull" or left out/);
		expect(h.createIssue).not.toHaveBeenCalled();
	});

	it("makes the notice with the fixed text and its own marker, closes it, and keeps it apart from the placeholders", async () => {
		const h = walking();
		expect(await h.create({ kind: "pull" })).toMatchObject({ notice: 2, closed: true });
		const [, title, body] = h.createIssue.mock.calls[0] as unknown as [string, string, string];
		expect(title).toBe("Pull request 2 (text not brought back)");
		expect(body).toMatch(
			/^This number belonged to a pull request, merged\..*\n\n<!-- repo-scrub pull example-org\/repo 2 [0-9a-f]{32} -->$/s
		);
		expect(h.setIssueState).toHaveBeenCalledWith("example-org/repo", 2, "closed");
		expect(chainOf(h)).toMatchObject({ pulls: { "2": { nodeId: "notice-2", closed: true } }, placeholders: [], nextNumber: 3 });
		expect(h.left()).toBe(5);
		await expect(h.call({ action: "placeholder_delete", node: "notice-2", scrubToken: "tok-1" })).rejects.toThrow(
			/is the notice on pull request 2's number — it stays/
		);
		expect(h.deleteIssue).not.toHaveBeenCalled();
	});

	it("keeps a notice whose close failed, holds the walk and finish for it, and closes it on the next call", async () => {
		const h = walking({ maxNumber: 2 });
		h.setIssueState.mockRejectedValueOnce(new Error("boom"));
		expect(await h.create({ kind: "pull" })).toMatchObject({ notice: 2, closed: false });
		expect(chainOf(h)).toMatchObject({ phase: "created", pulls: { "2": { closed: false } } });
		await expect(h.call({ action: "finish", scrubToken: "tok-1" })).rejects.toThrow(
			/notice\(s\) for pull request\(s\) 2 are still open — call placeholder_create with kind "pull"/
		);
		expect(await h.create({ kind: "pull" })).toMatchObject({ notice: 2, closed: true, phase: "walked" });
		expect(h.createIssue).toHaveBeenCalledTimes(1);
		expect(h.left()).toBe(4);
	});

	const open = { "2": { nodeId: "notice-2", number: 2, closed: false } };

	it("closes the notice it just made by the number GitHub answered, without reading the node", async () => {
		const h = walking({ maxNumber: 2 });
		h.issueNodeById.mockResolvedValue(undefined);
		expect(await h.create({ kind: "pull" })).toMatchObject({ notice: 2, closed: true });
		expect(h.setIssueState).toHaveBeenCalledWith("example-org/repo", 2, "closed");
		expect(chainOf(h).pulls!["2"]).toEqual({ nodeId: "notice-2", number: 2, closed: true });
	});

	it("takes over a lost notice with the node id of the check's own read", async () => {
		const h = walking({ maxNumber: 2 });
		h.createIssue.mockRejectedValueOnce(new Error("socket hang up"));
		await expect(h.create({ kind: "pull" })).rejects.toThrow(/socket hang up/);
		const marker = (h.createIssue.mock.calls[0] as unknown as string[])[2]!;
		h.clock.t += 1_800_000;
		h.issueAt.mockResolvedValueOnce({ nodeId: "notice-2", number: 2, body: marker, author: "repo-scrub", createdAt: iso(T0), gone: false });
		h.issueNodeById.mockResolvedValue(undefined);
		expect(await h.create({ kind: "pull" })).toMatchObject({ notice: 2, closed: true });
		expect(chainOf(h).pulls!["2"]!.nodeId).toBe("notice-2");
	});

	it("refuses, spending nothing, while the number doesn't prove a notice gone", async () => {
		for (const at of [undefined, { gone: false, nodeId: "notice-2" }]) {
			const h = walking({ maxNumber: 2, nextNumber: 3, pulls: open });
			h.issueNodeById.mockResolvedValue(undefined);
			h.issueAt.mockResolvedValue(at);
			await expect(h.create({ kind: "pull" })).rejects.toThrow(/can't be read.*read again/);
			expect(h.left()).toBe(6);
			expect(chainOf(h).pulls).toEqual(open);
		}
	});

	it("settles a proven gone notice as gone, never as closed", async () => {
		const proofs: Array<[unknown, unknown]> = [
			[{ nodeId: "notice-2", number: 9, repoDatabaseId: 7 }, undefined],
			[undefined, { gone: true }],
			[undefined, { gone: false, nodeId: "another" }]
		];
		for (const [node, at] of proofs) {
			const h = walking({ maxNumber: 2, nextNumber: 3, pulls: open });
			h.issueNodeById.mockResolvedValue(node);
			h.issueAt.mockResolvedValue(at);
			expect(await h.create({ kind: "pull" })).toMatchObject({ notice: 2, closed: false, gone: true, phase: "walked" });
			expect(h.setIssueState).not.toHaveBeenCalled();
			expect(chainOf(h).pulls!["2"]).toEqual({ ...open["2"], gone: true });
		}
	});

	it("after a lost answer, a call without kind is refused and one with it takes the issue over", async () => {
		const h = walking();
		h.createIssue.mockRejectedValueOnce(new Error("socket hang up"));
		await expect(h.create({ kind: "pull" })).rejects.toThrow(/socket hang up/);
		const marker = (h.createIssue.mock.calls[0] as unknown as string[])[2]!;
		h.clock.t += 3_600_000 / 2;
		h.issueAt.mockResolvedValue({ nodeId: "notice-2", number: 2, body: marker, author: "repo-scrub", createdAt: iso(T0), gone: false });
		await expect(h.create()).rejects.toThrow(/number 2 was a pull request's/);
		expect(await h.create({ kind: "pull" })).toMatchObject({ notice: 2, closed: true });
		expect(h.createIssue).toHaveBeenCalledTimes(1);
		expect(chainOf(h)).toMatchObject({ placeholders: [], halt: null });
	});

	it("never takes a foreign issue for a notice", async () => {
		const h = walking();
		h.issueAt.mockResolvedValue({ nodeId: "other", number: 2, body: "hello", author: "someone", createdAt: iso(T0), gone: false });
		await expect(h.create({ kind: "pull" })).rejects.toThrow(/a foreign issue took the number/);
		expect(chainOf(h).pulls).toBeUndefined();
	});

	it("puts a notice that landed on another number among the notices when root accepts the shift", async () => {
		const h = walking();
		h.createIssue.mockResolvedValue({ nodeId: "notice-3", number: 3 });
		await expect(h.create({ kind: "pull" })).rejects.toThrow(/the notice landed on #3, not the expected #2/);
		const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
		const code = await scrubCommand(
			"resume",
			["example-org/repo", "--accept-shift"],
			{ otp: { statePath: join(h.statePath, "..", "otp.json") } } as never,
			{
				log: () => {},
				error: (line: string) => {
					throw new Error(line);
				},
				now: () => h.clock.t,
				readStore: (path: string) => readScrubFile(path),
				writeStore: (path: string, state, expected: string) => writeScrubFile(path, state, owner, { expected }),
				rename: (from: string, to: string) => renameSync(from, to),
				readArchive: (path: string) => readFileSync(path, "utf8")
			}
		);
		expect(code).toBe(0);
		expect(chainOf(h)).toMatchObject({ pulls: { "2": { nodeId: "notice-3", number: 3, closed: false } }, placeholders: [], nextNumber: 4 });
	});

	it("goes on with plain placeholders on a chain whose snapshot has no list", async () => {
		const h = walking({ snapshot: snapshot() });
		await expect(h.create({ kind: "pull" })).rejects.toThrow(/not on the snapshot's list/);
		expect(await h.create()).toMatchObject({ placeholder: 2, landed: 2 });
		expect(chainOf(h).placeholders).toEqual(["notice-2"]);
	});
});

describe("reading the pull requests", () => {
	it("gives each page its own time limit", async () => {
		const row = (number: number) => ({ number, state: "closed", pull_request: { merged_at: null } });
		const signals: unknown[] = [];
		const request = vi.fn(async (_route: string, params: { page: number; request?: { signal?: AbortSignal } }) => {
			signals.push(params.request?.signal);
			const data = params.page === 1 ? Array.from({ length: 100 }, (___, i) => row(i + 1)) : [row(101)];
			return { data, headers: {} };
		});
		const github = scrubGithub(() => ({ request }) as never, "example-org/holding", { timeoutMs: 10_000 });
		expect(Object.keys(await github.pullStates("example-org/repo"))).toHaveLength(101);
		expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
		expect(new Set(signals).size).toBe(signals.length);
	});
});

describe("the session's length", () => {
	const listed = (count: number): Record<string, PullState> =>
		Object.fromEntries(Array.from({ length: count }, (___, i) => [String(i + 1), "closed" as const]));

	/** The length a further session with `placeholders` operations is given. */
	async function length(placeholders: number, over: Record<string, unknown>, pullRequests = 0): Promise<number> {
		const h = harness({ chains: [chainFixture(over)] });
		(h.github.destructionSet as Mock).mockResolvedValue(READ_SET({ pullRequests }));
		await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1",
			continuation: true,
			budgets: { placeholders }
		});
		return (h.readState().reservation as unknown as { sessionLengthSeconds: number }).sessionLengthSeconds;
	}

	const none = { snapshot: snapshot() };

	it("counts two writes for each notice still to make, within the placeholders budget", async () => {
		expect(await length(100, { snapshot: snapshot(listed(100)) })).toBe(await length(200, none));
		expect(await length(100, { snapshot: snapshot(listed(300)) })).toBe(await length(200, none));
		const made = Object.fromEntries(Object.keys(listed(100)).map((n) => [n, { nodeId: `notice-${n}`, number: Number(n), closed: true }]));
		expect(await length(100, { snapshot: snapshot(listed(100)), pulls: made })).toBe(await length(100, none));
	});

	it("goes by GitHub's count while the chain has no snapshot", async () => {
		const open = { snapshot: null, phase: "open", movedOut: {} };
		expect(await length(100, open, 100)).toBe(await length(200, open));
	});
});

describe("the walk's table and records", () => {
	it("names walked as a phase placeholder_create leads to", () => {
		expect(ACTIONS.placeholder_create.leadsTo).toEqual(["walked"]);
	});

	it("leaves a notice that is gone out of the count in manual.md", async () => {
		const h = harness({
			chains: [
				chainFixture({
					phase: "actions-on",
					movedOut: {},
					secretAccess: { at: iso(T0), done: [] },
					onboarding: { workflow: "org-onboarding.yml", repo: "example-org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					pulls: {
						"2": { nodeId: "notice-2", number: 2, closed: false, gone: true },
						"3": { nodeId: "notice-3", number: 3, closed: true }
					}
				})
			]
		});
		h.github.runState = vi.fn(async () => ({ status: "completed", conclusion: "success" }));
		await h.call({ action: "finish", scrubToken: "tok-1" });
		expect(readFileSync(join(h.statePath, "..", "manual.md"), "utf8")).toContain("1 pull request number(s) hold a notice issue");
	});

	it("refunds a close GitHub plainly refused, and not one that got no answer", async () => {
		const open = { "2": { nodeId: "notice-2", number: 2, closed: false } };
		for (const [err, left] of [
			[Object.assign(new Error("no"), { status: 422 }), 6],
			[new Error("socket hang up"), 5]
		] as const) {
			const h = walking({ maxNumber: 2, nextNumber: 3, pulls: open });
			h.setIssueState.mockRejectedValue(err);
			expect(await h.create({ kind: "pull" })).toMatchObject({ notice: 2, closed: false });
			expect(h.left()).toBe(left);
		}
		const made = walking();
		made.setIssueState.mockRejectedValue(Object.assign(new Error("no"), { status: 422 }));
		expect(await made.create({ kind: "pull" })).toMatchObject({ notice: 2, closed: false });
		expect(made.left()).toBe(5);
	});

	it("says what became of the op when a close is refused", async () => {
		const h = walking({ maxNumber: 2, nextNumber: 3, pulls: { "2": { nodeId: "notice-2", number: 2, closed: false } } });
		h.setIssueState.mockRejectedValue(Object.assign(new Error("no"), { status: 422 }));
		expect(await h.create({ kind: "pull" })).toMatchObject({
			next: 'the notice for pull request 2 is made but still open (no), and the op is refunded — call placeholder_create with kind "pull" again'
		});
		const made = walking();
		made.setIssueState.mockRejectedValue(Object.assign(new Error("no"), { status: 422 }));
		expect(await made.create({ kind: "pull" })).toMatchObject({
			next: 'the notice for pull request 2 is made but still open (no) — call placeholder_create with kind "pull" again'
		});
	});

	it("says the op stays spent when a later close gets no answer", async () => {
		const h = walking({ maxNumber: 2, nextNumber: 3, pulls: { "2": { nodeId: "notice-2", number: 2, closed: false } } });
		h.setIssueState.mockRejectedValue(new Error("socket hang up"));
		expect(await h.create({ kind: "pull" })).toMatchObject({
			next: 'the notice for pull request 2 is made but still open (socket hang up), so the op stays spent — call placeholder_create with kind "pull" again'
		});
	});

	it("names a notice, not a placeholder, where the notice it made can't be saved", async () => {
		const h = walking();
		const write = h.store.write.bind(h.store);
		vi.spyOn(h.store, "write").mockImplementation((...args: Parameters<typeof write>) => {
			if (h.createIssue.mock.calls.length > 0) throw new Error("disk full");
			return write(...args);
		});
		await expect(h.create({ kind: "pull" })).rejects.toThrow(/the notice was created as #2/);
	});

	it("records a close on the second try when another writer saved in between", async () => {
		const h = walking({ maxNumber: 2, nextNumber: 3, pulls: { "2": { nodeId: "notice-2", number: 2, closed: false } } });
		let closed = false;
		let more = 1;
		h.setIssueState.mockImplementation(async () => {
			closed = true;
		});
		const write = h.store.write.bind(h.store);
		vi.spyOn(h.store, "write").mockImplementation((state, lines) => {
			if (closed && more > 0) {
				more--;
				writeScrubFile(h.statePath, h.readState() as ScrubState, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
			}
			write(state, lines);
		});
		expect(await h.create({ kind: "pull" })).toMatchObject({ notice: 2, closed: true });
		expect(chainOf(h)).toMatchObject({ pulls: { "2": { closed: true } } });
	});
});
