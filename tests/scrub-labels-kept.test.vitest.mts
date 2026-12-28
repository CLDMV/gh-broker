/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-labels-kept.test.vitest.mts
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
 * No issue moves while its label or milestone is missing on the other side, either way (#385): GitHub drops what the
 * other repo lacks.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scrubGithub } from "../src/scrub/github.ts";
import { chainFixture, cleanHarnessDirs, harness, iso, T0 } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

type Mock = ReturnType<typeof vi.fn>;
type Harness = ReturnType<typeof harness>;

const act = (action: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ action, scrubToken: "tok-1", ...over });
const OUT = act("issue_transfer_out");
const BACK = act("issue_transfer_back", { originalNumber: 1 });
const ABORT = act("abort");
const HOLDING_LABELS = act("holding_labels");

const DAY = "2026-01-01T08:00:00Z";
const LATER = "2026-02-01T08:00:00Z";
const BUG = { labels: ["bug"], milestone: null };
const V1 = { labels: [], milestone: { title: "v1", due_on: DAY } };

const BUDGETS = { transfersOut: 2, transfersBack: 2, abortTransfers: 2, holdingMeta: 2, settings: 2 };
const session = { openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: BUDGETS, remaining: BUDGETS, globalShare: 500 };
const snapshot = (milestones: unknown[] = [], labels: unknown[] = []): Record<string, unknown> => ({
	takenAt: iso(T0),
	format: 1,
	kinds: { labels, milestones },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
});
const chain = (over: Record<string, unknown> = {}): Record<string, unknown> =>
	chainFixture({ sessions: [session], snapshot: snapshot(), ...over });

/** A chain about to move issue #4 out, one about to move #1 back, and one about to abort. */
const out = (marks: unknown): Harness => {
	const h = harness({ chains: [chain({ phase: "snapshotted", movedOut: {} })] });
	(h.github.allIssues as Mock).mockResolvedValue({ count: 1, lowest: 4 });
	// The original is private, so nothing about that stops a transfer back (#424).
	const original = { id: 11, fullName: "example-org/repo", private: true };
	(h.github.identity as Mock).mockImplementation(async (name: string) => (name === original.fullName ? original : undefined));
	h.github.issueMarks = vi.fn(async () => marks as never);
	h.github.labels = vi.fn(async () => []);
	h.github.milestones = vi.fn(async () => []);
	return h;
};
const back = (marks: unknown): Harness => {
	const done = { attempted: iso(T0), confirmed: iso(T0) };
	const h = out(marks);
	const created = chain({ phase: "created", newId: 42, delete: done, create: done });
	const state = h.readState();
	state.scrubs["scrub-1"]!.chains = [created as never];
	h.store.write(state);
	(h.github.identity as Mock).mockResolvedValue({ id: 42, fullName: "example-org/repo", private: true });
	(h.github.issueNodeById as Mock).mockResolvedValue({ nodeId: "node-1", number: 1, repoDatabaseId: 2 });
	h.github.issueAt = vi.fn(async () => undefined);
	// Lands on the number the walk expects.
	(h.github.transferNode as Mock).mockResolvedValue({ number: 1, fullName: "example-org/repo" });
	return h;
};
const abort = (marks: unknown): Harness => {
	const h = out(marks);
	const state = h.readState();
	state.scrubs["scrub-1"]!.chains = [chain() as never];
	h.store.write(state);
	return h;
};

const stored = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains[0]!;
const manual = (h: Harness): string => readFileSync(join(dirname(h.statePath), "manual.md"), "utf8");
const sent = (h: Harness): number =>
	(h.github.transferIssueToHolding as Mock).mock.calls.length + (h.github.transferNode as Mock).mock.calls.length;

describe("a move is refused while the other repo lacks a label or the milestone", () => {
	it.each([
		["out", out, OUT, "the holding repo"],
		["back", back, BACK, "example-org/repo"],
		["abort", abort, ABORT, "example-org/repo"]
	])("%s: a label, nothing sent or spent", async (_way, make, args, lacking) => {
		const h = make(BUG);
		const before = stored(h);
		await expect(h.call(args)).rejects.toThrow(`has label "bug", which ${lacking} lacks, so moving it would drop that.`);
		await expect(h.call(args)).rejects.toThrow("If it can't be made the same there, note it down, take it off the issue");
		expect(sent(h)).toBe(0);
		expect(stored(h).sessions).toEqual(before.sessions);
		expect(stored(h).movedOut).toEqual(before.movedOut);
	});

	it.each([
		["out", out, OUT, "holdingMilestones" as const],
		["back", back, BACK, "milestones" as const],
		["abort", abort, ABORT, "milestones" as const]
	])("%s: a milestone of the name with another day", async (_way, make, args, list) => {
		const h = make(V1);
		h.github[list] = vi.fn(async () => [{ number: 3, title: "v1", due_on: LATER }] as never);
		await expect(h.call(args)).rejects.toThrow('milestone "v1" (2026-01-01)');
		expect(sent(h)).toBe(0);
	});

	it.each([
		["out", out, OUT, "holdingLabels" as const, "holdingMilestones" as const],
		["back", back, BACK, "labels" as const, "milestones" as const],
		["abort", abort, ABORT, "labels" as const, "milestones" as const]
	])("%s: both there, spelled the same, so it moves", async (_way, make, args, labels, milestones) => {
		const h = make({ labels: ["bug"], milestone: V1.milestone });
		h.github[labels] = vi.fn(async () => [{ name: "bug" }] as never);
		h.github[milestones] = vi.fn(async () => [{ number: 3, title: "v1", due_on: DAY }] as never);
		await h.call(args);
		expect(sent(h)).toBe(1);
	});

	it.each([
		[
			"out",
			out,
			OUT,
			"holdingLabels" as const,
			"holdingMilestones" as const,
			"the holding repo (once no other repo's issues there carry it)"
		],
		["back", back, BACK, "labels" as const, "milestones" as const, "example-org/repo"],
		["abort", abort, ABORT, "labels" as const, "milestones" as const, "example-org/repo"]
	])("%s: names that differ only in case are not equal, and are named", async (_way, make, args, labels, milestones, place) => {
		const h = make({ labels: ["Bug"], milestone: V1.milestone });
		h.github[labels] = vi.fn(async () => [{ name: "bug" }] as never);
		h.github[milestones] = vi.fn(async () => [{ number: 3, title: "V1", due_on: DAY }] as never);
		await expect(h.call(args)).rejects.toThrow(`label "Bug" (there as "bug": rename it by hand in ${place} to "Bug"`);
		await expect(h.call(args)).rejects.toThrow('(there is "V1" (2026-01-01): give it this name and date)');
		expect(sent(h)).toBe(0);
	});

	it.each([
		["out", out, OUT],
		["back", back, BACK],
		["abort", abort, ABORT]
	])("%s: marks that can't be read refuse", async (_way, make, args) => {
		const h = make(BUG);
		h.github.issueMarks = vi.fn(async () => {
			throw new Error("bad gateway");
		});
		await expect(h.call(args)).rejects.toThrow("the labels and milestone of issue #");
		expect(sent(h)).toBe(0);
	});

	const two = {
		"node-1": { originalNumber: 1, resolution: "in-holding" },
		"node-2": { originalNumber: 2, resolution: "in-holding" }
	};
	const twoHeld = (marks: (nodeId: string) => Promise<unknown>): Harness => {
		const h = abort(null);
		const state = h.readState();
		state.scrubs["scrub-1"]!.chains = [chain({ movedOut: two }) as never];
		h.store.write(state);
		h.github.issueMarks = vi.fn(marks as never);
		return h;
	};

	it("abort goes on past an issue that is gone from holding", async () => {
		const h = twoHeld(async (nodeId) => (nodeId === "node-1" ? undefined : { labels: [], milestone: null }));
		(h.github.transferNode as Mock).mockImplementation(async (nodeId: string) => {
			if (nodeId === "node-1") throw Object.assign(new Error("Could not resolve to a node"), { status: 404 });
			return { number: 9, fullName: "example-org/repo" };
		});
		await expect(h.call(ABORT)).rejects.toThrow("the transfer back of #1 failed");
		await expect(h.call(ABORT)).resolves.toMatchObject({ returned: 2 });
	});

	it.each([
		["can't be read", async (): Promise<unknown> => Promise.reject(new Error("bad gateway"))],
		["has a label the old repo lacks", async (): Promise<unknown> => BUG]
	])("abort returns the next issue when the first one %s", async (_why, first) => {
		const h = twoHeld(async (nodeId) => (nodeId === "node-1" ? first() : { labels: [], milestone: null }));
		await expect(h.call(ABORT)).resolves.toMatchObject({ returned: 2 });
	});

	it("a label that differs only in case is renamed by hand, and holding_labels isn't named", async () => {
		const h = out({ labels: ["Bug"], milestone: null });
		h.github.holdingLabels = vi.fn(async () => [{ name: "bug" }] as never);
		const text = await h.call(OUT).then(String, (err: Error) => err.message);
		expect(text).toContain("rename it by hand in ");
		expect(text).not.toContain("holding_labels");
	});

	/** `count` issues in holding, the first `lacking` of them with a label the old repo lacks. */
	const held = (count: number, lacking: number): Harness => {
		const h = abort(null);
		const state = h.readState();
		const movedOut = Object.fromEntries(
			Array.from({ length: count }, (_, i) => [`node-${i + 1}`, { originalNumber: i + 1, resolution: "in-holding" }])
		);
		state.scrubs["scrub-1"]!.chains = [chain({ movedOut }) as never];
		h.store.write(state);
		h.github.issueMarks = vi.fn(async (nodeId: string) => (Number(nodeId.slice(5)) <= lacking ? BUG : { labels: [], milestone: null }));
		(h.github.transferNode as Mock).mockResolvedValue({ number: 30, fullName: "example-org/repo" });
		return h;
	};
	const lines = (h: Harness): number =>
		manual(h)
			.split("\n")
			.filter((line) => line.includes("abort: issue #")).length;

	it("abort reads the old repo's lists once a call, and writes each line once", async () => {
		const h = held(3, 3);
		await expect(h.call(ABORT)).rejects.toThrow("sent nothing");
		await expect(h.call(ABORT)).rejects.toThrow("sent nothing");
		expect(h.github.labels).toHaveBeenCalledTimes(2);
		expect(h.github.identity).toHaveBeenCalledTimes(2);
		expect(lines(h)).toBe(3);
	});

	it("abort looks at ten issues a call, and the next call goes on after them", async () => {
		const h = held(13, 12);
		await expect(h.call(ABORT)).rejects.toThrow("run abort again for the next ones");
		expect(h.github.issueMarks).toHaveBeenCalledTimes(10);
		await expect(h.call(ABORT)).resolves.toMatchObject({ returned: 13, skipped: { count: 2 } });
		expect(h.github.issueMarks).toHaveBeenCalledTimes(13);
		// The order is kept in memory only: `retry` is for transfers without an answer.
		expect(stored(h).retry ?? []).toEqual([]);
		expect(lines(h)).toBe(12);
	});

	it.each<[string, "issueMarks" | "labels" | "identity", number]>([
		["a rate limit on an issue", "issueMarks", 429],
		["a failed read of the labels", "labels", 502],
		["a failed read of the old repo", "identity", 502]
	])("abort stops at %s", async (_why, read, status) => {
		const h = held(3, 3);
		h.github[read] = vi.fn(async () => {
			throw Object.assign(new Error("slow down"), { status });
		});
		await expect(h.call(ABORT)).rejects.toThrow("abort stopped and sent nothing");
		expect(h.github.issueMarks).toHaveBeenCalledTimes(1);
	});

	/** #1 is gone from holding, and `others` were made in its second or later. The old repo has one issue of that second. */
	const oneLost = (others: Record<string, string>, retry: string[]): Harness => {
		const h = abort(null);
		const record = (originalNumber: number, createdAt: string) => ({ originalNumber, resolution: "in-holding", createdAt });
		const movedOut = Object.fromEntries(
			[["node-1", DAY], ...Object.entries(others)].map(([node, at]) => [node, record(Number(node!.slice(5)), at!)])
		);
		const state = h.readState();
		state.scrubs["scrub-1"]!.chains = [chain({ movedOut, retry }) as never];
		h.store.write(state);
		Object.assign(h.service, { repoIds: () => ({ holdingId: 22 }) });
		(h.github.issueNodeById as Mock).mockImplementation(async (nodeId: string) =>
			nodeId === "node-1" || nodeId === "node-2" ? undefined : { nodeId, number: 5, repoDatabaseId: 22 }
		);
		h.github.issuesAt = vi.fn(async () => [{ nodeId: "node-new", number: 31, from: [11, 22] }] as never);
		return h;
	};
	const stillOut = (h: Harness): void =>
		expect(stored(h).movedOut["node-1"]).toMatchObject({ originalNumber: 1, resolution: "in-holding" });

	it("a lost issue isn't matched while the call stopped before looking at them all", async () => {
		const lacking = Array.from({ length: 10 }, (_, i) => `node-${i + 3}`);
		const h = oneLost(Object.fromEntries([...lacking, "node-2"].map((n) => [n, n === "node-2" ? DAY : LATER])), [
			"node-1",
			...lacking,
			"node-2"
		]);
		h.github.issueMarks = vi.fn(async () => BUG);
		await expect(h.call(ABORT)).rejects.toThrow("looked up in the old repo once ten or fewer others are left to skip");
		expect(h.github.issuesAt).not.toHaveBeenCalled();
		stillOut(h);
	});

	it("a lost issue isn't matched after another one's marks couldn't be read", async () => {
		const h = oneLost({ "node-2": DAY }, ["node-1"]);
		h.github.issueMarks = vi.fn(async () => {
			throw new Error("bad gateway");
		});
		await expect(h.call(ABORT)).rejects.toThrow("sent nothing");
		expect(h.github.issuesAt).not.toHaveBeenCalled();
		stillOut(h);
	});

	/** What the real read throws when GitHub answers that the GraphQL limit is used up. */
	const limited = scrubGithub(
		() => ({ request: async () => ({ data: { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] } }) }) as never,
		"example-org/holding"
	);

	it.each<[string, "issueMarks" | "issueNodeById", Partial<Record<string, unknown>>]>([
		["labels", "issueMarks", {}],
		["place", "issueNodeById", { retry: ["node-1", "node-2", "node-3"] }]
	])("abort stops at a GraphQL rate limit on the read of an issue's %s", async (_what, read, over) => {
		const h = held(3, 3);
		const state = h.readState();
		Object.assign(state.scrubs["scrub-1"]!.chains[0]!, over);
		h.store.write(state);
		Object.assign(h.service, { repoIds: () => ({ holdingId: 22 }) });
		h.github[read] = vi.fn(limited[read]) as never;
		await expect(h.call(ABORT)).rejects.toThrow("abort stopped and sent nothing");
		expect(h.github[read]).toHaveBeenCalledTimes(1);
	});

	it("abort writes down what a person is told to take off", async () => {
		const h = abort(BUG);
		await expect(h.call(ABORT)).rejects.toThrow("note it down");
		expect(manual(h)).toContain('abort: issue #1 has label "bug", which example-org/repo lacks.');
	});

	it("abort with the old repo gone says that, not that a label is missing", async () => {
		const h = abort(BUG);
		h.github.labels = vi.fn(async () => {
			throw Object.assign(new Error("Not Found"), { status: 404 });
		});
		(h.github.identity as Mock).mockResolvedValue(undefined);
		await expect(h.call(ABORT)).rejects.toThrow("is gone");
		expect(sent(h)).toBe(0);
	});
});

describe("holding_labels and a milestone of the name with another day", () => {
	const row = (over: Record<string, unknown> = {}) => ({
		number: 3,
		title: "v1",
		due_on: LATER,
		open_issues: 0,
		closed_issues: 0,
		...over
	});
	const wanting = (rows: unknown[], others: Array<Record<string, unknown>> = [], want: Record<string, unknown> = { due_on: DAY }) => {
		const mine = chain({ phase: "snapshotted", movedOut: {}, snapshot: snapshot([{ title: "v1", ...want }]) });
		const h = harness({ chains: [mine, ...others] });
		h.github.holdingMilestones = vi.fn(async () => rows as never);
		return h;
	};
	const other = (due_on: string) =>
		chain({
			oldId: 12,
			oldName: "example-org/other",
			nonce: "nonce-2",
			phase: "snapshotted",
			sessions: [],
			movedOut: {},
			snapshot: snapshot([{ title: "v1", due_on }])
		});
	const refused = async (h: Harness): Promise<void> => {
		await expect(h.call(HOLDING_LABELS)).rejects.toThrow('the holding repo has the milestone "v1" (here ');
		expect(h.github.createHoldingMilestone).not.toHaveBeenCalled();
		expect(stored(h).sessions[0]!.remaining.holdingMeta).toBe(2);
	};

	it("changes the date of one nothing uses", async () => {
		const h = wanting([row()]);
		await h.call(HOLDING_LABELS);
		expect(h.github.createHoldingMilestone).toHaveBeenCalledWith({ change: 3, title: "v1", due_on: DAY });
	});

	it("leaves one that is the same", async () => {
		const h = wanting([row({ due_on: DAY })]);
		await h.call(HOLDING_LABELS);
		expect(h.github.createHoldingMilestone).not.toHaveBeenCalled();
	});

	it("gives one that differs only in case the exact title", async () => {
		const h = wanting([row({ title: "V1", due_on: DAY })]);
		await h.call(HOLDING_LABELS);
		expect(h.github.createHoldingMilestone).toHaveBeenCalledWith({ change: 3, title: "v1", due_on: DAY });
	});

	it.each([
		["an open issue uses it", [row({ open_issues: 1 })]],
		["a closed issue uses it", [row({ closed_issues: 1 })]]
	])("refuses and names it when %s", async (_why, rows) => {
		await refused(wanting(rows));
	});

	it("reads the use again right before the change", async () => {
		const h = wanting([row()]);
		h.github.holdingMilestones = vi
			.fn()
			.mockResolvedValueOnce([row()])
			.mockResolvedValue([row({ open_issues: 1 })]);
		await refused(h);
	});

	it("leaves the date another chain of the scrub still moves issues with", async () => {
		await refused(wanting([row()], [other(LATER)]));
	});

	it("names both dates and the way that keeps the milestone first", async () => {
		const h = wanting([row({ open_issues: 1 })]);
		await expect(h.call(HOLDING_LABELS)).rejects.toThrow('"v1" (here 2026-01-01, in the holding repo 2026-02-01)');
		await expect(h.call(HOLDING_LABELS)).rejects.toThrow(/Finish the other repo first.*take it off/);
	});

	it.each([
		["a chain past the walk out whose issues are in holding", "created", { "node-9": { originalNumber: 9, resolution: "in-holding" } }],
		["a moved-out chain, which may still move a late issue", "moved-out", {}]
	])("leaves the date of %s", async (_what, phase, movedOut) => {
		await refused(wanting([row()], [{ ...other(LATER), phase, movedOut }]));
	});

	it("can't take a date off, so it refuses", async () => {
		await refused(wanting([row()], [], {}));
	});
});

describe("what becomes of the op of a holding_labels that ends early", () => {
	const made = { name: "bug" };
	/** A holding repo whose milestone "v1" has another date and an open issue; `second` is its read right before a change. */
	const inUse = (labels: unknown[] = []) => {
		const mine = chain({ phase: "snapshotted", movedOut: {}, snapshot: snapshot([{ title: "v1", due_on: DAY }], labels) });
		const h = harness({ chains: [mine] });
		const row = { number: 3, title: "v1", due_on: LATER, open_issues: 0, closed_issues: 0 };
		const used = [{ ...row, open_issues: 1 }];
		const second = vi.fn(async (): Promise<never> => used as never);
		let reads = 0;
		h.github.holdingMilestones = vi.fn(async () => (reads++ === 0 ? ([row] as never) : second()));
		return { h, second, used: used as never };
	};
	const left = (h: Harness): number | undefined => stored(h).sessions[0]!.remaining.holdingMeta;
	const full = (h: Harness): void =>
		void vi.spyOn(h.store, "write").mockImplementation(() => {
			throw new Error("no space left on device");
		});

	it("a milestone in use, nothing created: the refund is said", async () => {
		const { h } = inUse();
		await expect(h.call(HOLDING_LABELS)).rejects.toThrow("0 item(s) were created or changed, and the op is refunded.");
		expect(left(h)).toBe(2);
	});

	it("a milestone in use, nothing created: a refund that isn't saved is said", async () => {
		const { h, second, used } = inUse();
		second.mockImplementation(async () => {
			full(h);
			return used;
		});
		await expect(h.call(HOLDING_LABELS)).rejects.toThrow(
			"0 item(s) were created or changed, and the refund could not be saved (no space left on device), so the op stays counted."
		);
		expect(left(h)).toBe(1);
	});

	it("a milestone in use after a label was created: the op is said to stay spent", async () => {
		const { h } = inUse([made]);
		await expect(h.call(HOLDING_LABELS)).rejects.toThrow("1 item(s) were created or changed, so the op stays spent.");
		expect(left(h)).toBe(1);
	});

	it("milestones that can't be read again, nothing created: the refund is said", async () => {
		const { h, second } = inUse();
		second.mockRejectedValue(new Error("bad gateway"));
		await expect(h.call(HOLDING_LABELS)).rejects.toThrow("(bad gateway) — 0 item(s) were created, and the op is refunded");
		expect(left(h)).toBe(2);
	});

	it("milestones that can't be read again, nothing created: a refund that isn't saved is said", async () => {
		const { h, second } = inUse();
		second.mockImplementation(async () => {
			full(h);
			throw new Error("bad gateway");
		});
		await expect(h.call(HOLDING_LABELS)).rejects.toThrow("so the op stays counted");
		expect(left(h)).toBe(1);
	});

	it("a state that can't be read after the op was counted gives the op back", async () => {
		const { h, second, used } = inUse();
		second.mockImplementation(async () => {
			vi.spyOn(h.store, "read").mockReturnValueOnce({ ok: false, since: "", busy: "EMFILE" });
			return used;
		});
		await expect(h.call(HOLDING_LABELS)).rejects.toThrow(
			/so nothing was changed on GitHub — nothing was created, and the op is refunded; try again/
		);
		expect(left(h)).toBe(2);
	});

	it("a state that can't be read after a label was created says that the op stays spent", async () => {
		const { h, second, used } = inUse([made]);
		second.mockImplementation(async () => {
			vi.spyOn(h.store, "read").mockReturnValueOnce({ ok: false, since: "", busy: "EMFILE" });
			return used;
		});
		await expect(h.call(HOLDING_LABELS)).rejects.toThrow(/that stands.* — 1 item\(s\) were created, so the op stays spent/);
		expect(left(h)).toBe(1);
	});
});

describe("the restore's milestones", () => {
	it("counts one of the title with another day as missing", async () => {
		const done = { attempted: iso(T0), confirmed: iso(T0) };
		const made = chain({ phase: "created", newId: 42, delete: done, create: done, snapshot: snapshot([{ title: "v1", due_on: DAY }]) });
		const h = harness({ chains: [made] });
		h.github.milestones = vi.fn(async () => [{ title: "v1", due_on: LATER }] as never);
		(h.github.identity as Mock).mockResolvedValue({ id: 42, fullName: "example-org/repo", private: true });
		h.github.createMilestone = vi.fn(async () => {
			throw Object.assign(new Error("already_exists"), { status: 422 });
		});
		await h.call(act("settings_restore", { kinds: ["milestones"] })).catch(() => undefined);
		expect(h.github.createMilestone).toHaveBeenCalled();
		expect(stored(h).restoreKinds.milestones ?? []).not.toContain("v1");
	});
});

describe("the reads and writes on GitHub", () => {
	const answering = (answer: unknown) => ({ request: vi.fn(async () => ({ data: answer, status: 200, headers: {}, url: "" })) });
	const seam = (fake: unknown) => scrubGithub(() => fake as never, "example-org/holding");
	const issue = (over: Record<string, unknown> = {}) => ({
		data: { node: { labels: { totalCount: 1, nodes: [{ name: "bug" }] }, milestone: { title: "v1", dueOn: DAY }, ...over } }
	});

	it("reads an issue's labels and milestone", async () => {
		await expect(seam(answering(issue())).issueMarks("I_1")).resolves.toEqual({
			labels: ["bug"],
			milestone: { title: "v1", due_on: DAY }
		});
	});

	it.each([
		["more labels than were read", issue({ labels: { totalCount: 2, nodes: [{ name: "bug" }] } })],
		["no milestone field", issue({ milestone: undefined })],
		["a missing label list", issue({ labels: undefined })]
	])("refuses %s", async (_what, answer) => {
		await expect(seam(answering(answer)).issueMarks("I_1")).rejects.toThrow();
	});

	it("says nothing of an issue that is not there", async () => {
		await expect(seam(answering({ data: { node: null } })).issueMarks("I_1")).resolves.toBeUndefined();
	});

	it("changes a milestone in place", async () => {
		const fake = answering({});
		await seam(fake).createHoldingMilestone({ change: 3, title: "v1", due_on: DAY });
		expect(fake.request).toHaveBeenCalledTimes(1);
		expect(fake.request).toHaveBeenCalledWith(
			"PATCH /repos/{owner}/{repo}/milestones/{milestone_number}",
			expect.objectContaining({ milestone_number: 3, title: "v1", due_on: DAY })
		);
	});
});
