/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-abort-listing.test.vitest.mts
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
 * `abort` looks in the old repo for an issue GitHub no longer finds by its node (#386).
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { pendingAt } from "../src/scrub/reservations.ts";
import type { ChainRecord } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OLD_ID = 11;
const HOLDING_ID = 22;
const AT = iso(T0);
const RETIRE = `sudo gh-broker scrub retire ${REPO}`;

type Moved = ChainRecord["movedOut"];
type Node = { nodeId: string; number: number; repoDatabaseId: number } | undefined;
type Listed = { nodeId: string; number: number; from: Array<number | null> };

const out = (originalNumber: number) => ({ originalNumber, resolution: "in-holding" as const, createdAt: AT });
const back = (originalNumber: number, landedNode?: string) =>
	({ originalNumber, resolution: "returned" as const, createdAt: AT, ...(landedNode ? { landedNode } : {}) }) as Moved[string];
const noTime = (originalNumber: number, resolution: "in-holding" | "returned" = "in-holding", createdAt?: string) =>
	({ originalNumber, resolution, ...(createdAt === undefined ? {} : { createdAt }) }) as Moved[string];
const listed = (nodeId: string, number: number, ...from: Array<number | null>): Listed => ({
	nodeId,
	number,
	from: from.length > 0 ? from : [OLD_ID, HOLDING_ID]
});

interface Over {
	movedOut?: Moved;
	retry?: string[];
	found?: Listed[];
	node?: (id: string) => Promise<Node>;
	ended?: Moved;
	/** The old repo's id on the ended chain; this chain's when not given. */
	endedOldId?: number;
	listing?: (createdAt: string) => Listed[];
}

/** A chain whose transfer of `node-1` got no answer, and GitHub finds no node it isn't told about. */
function setup(over: Over = {}) {
	const moving = chain({
		phase: "moved-out",
		newId: null,
		create: { attempted: null, confirmed: null },
		delete: { attempted: null, confirmed: null },
		movedOut: over.movedOut ?? { "node-1": out(1) },
		...({ retry: over.retry ?? ["node-1"] } as Partial<ChainRecord>)
	});
	const chains = [moving];
	if (over.ended)
		chains.unshift({
			...moving,
			phase: "aborted",
			abortedAt: AT,
			nonce: "nonce-2",
			oldName: "example-org/other",
			oldId: over.endedOldId ?? OLD_ID,
			movedOut: over.ended
		});
	const issueNodeById = vi.fn(over.node ?? (async (): Promise<Node> => undefined));
	const issuesAt = vi.fn(
		async (_name: string, _id: number, createdAt: string) => over.listing?.(createdAt) ?? over.found ?? [listed("node-new", 31)]
	);
	const transferNode = vi.fn(async (_nodeId: string, fullName: string) => ({ number: 9, fullName, nodeId: "node-sent" }));
	const identity = vi.fn(async () => ({ id: OLD_ID, fullName: REPO, private: true }));
	const h = restoreHarness(scrubFixture(chains), { issueNodeById, issuesAt, transferNode, identity });
	// The harness names no repo ids, and a read of an issue needs the holding repo's.
	Object.assign(h.service, { repoIds: () => ({ holdingId: HOLDING_ID }) });
	const abort = () => h.call(actionArgs({ action: "abort" }));
	const stored = () => h.readState().scrubs["scrub-1"]!.chains.find((c) => c.oldName === REPO)!;
	const budget = () => stored().sessions[0]!.remaining.abortTransfers;
	return { h, abort, stored, budget, issuesAt, transferNode };
}

const two = { "node-1": out(1), "node-2": out(2) };
const both = ["node-1", "node-2"];

describe("a record that may be of a second", () => {
	it("counts when it has no time that can be read", () => {
		const state = scrubFixture([
			chain({
				movedOut: {
					"pending:a": noTime(1),
					"pending:b": noTime(2, "in-holding", ""),
					"pending:c": out(3),
					"pending:d": noTime(4, "in-holding", "2001-01-01T00:00:00Z")
				}
			})
		]);
		expect(pendingAt(state, { scrub: { scrubId: "scrub-1" }, chain: { phase: "moved-out" } }, AT, [])).toEqual([
			"pending:a",
			"pending:b",
			"pending:c"
		]);
	});
});

describe("an issue GitHub no longer finds, in the old repo's listing", () => {
	it("is recorded with another of no recorded time when both fit", async () => {
		const t = setup({
			movedOut: { "node-1": out(1), "node-2": noTime(2) },
			retry: both,
			found: [listed("node-a", 31), listed("node-b", 32)]
		});
		await expect(t.abort()).resolves.toMatchObject({ returned: [1, 2], numberAfterReturn: [31, 32], phase: "aborted" });
	});

	it("isn't held up by a record with no time of another repo's ended chain", async () => {
		const t = setup({ ended: { "node-9": noTime(9, "returned") }, endedOldId: 99 });
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, phase: "aborted" });
	});

	it("is recorded as returned when one issue fits its second", async () => {
		const t = setup();
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, numberAfterReturn: 31, phase: "aborted" });
		expect(t.issuesAt).toHaveBeenCalledWith(REPO, OLD_ID, AT);
		expect(t.stored().movedOut["node-1"]).toMatchObject({ resolution: "returned", landedNode: "node-new" });
		expect(t.transferNode).not.toHaveBeenCalled();
		expect(t.budget()).toBe(5);
		expect(t.h.manual()).toContain("issue #1 returned as #31");
	});

	it("comes back together with the others of its second when as many fit", async () => {
		const t = setup({ movedOut: two, retry: both, found: [listed("node-a", 31), listed("node-b", 32)] });
		await expect(t.abort()).resolves.toMatchObject({ returned: [1, 2], numberAfterReturn: [31, 32], phase: "aborted" });
		expect(t.stored().movedOut["node-1"]).toEqual(back(1));
		expect(t.stored().movedOut["node-2"]).toEqual(back(2));
		expect(t.h.manual()).toContain("#1, #2, now among #31, #32; which is which can't be told");
	});

	it("takes none of another repo's issues or of the recorded ones into what comes back together", async () => {
		const found = [
			listed("node-a", 31),
			listed("node-x", 40, 33, HOLDING_ID),
			listed("node-kept", 41),
			listed("node-b", 32),
			listed("node-still", 42, OLD_ID)
		];
		const t = setup({ movedOut: { ...two, "node-3": back(3, "node-kept") }, retry: both, found });
		await expect(t.abort()).resolves.toMatchObject({ returned: [1, 2], numberAfterReturn: [31, 32] });
		expect(t.h.manual()).toContain("#1, #2, now among #31, #32");
		expect(t.stored().movedOut["node-3"]).toEqual(back(3, "node-kept"));
	});

	it("keeps each second's issues to the records of that second", async () => {
		const later = iso(T0 + 1000);
		const t = setup({
			movedOut: { "node-1": out(1), "node-2": { ...out(2), createdAt: later } },
			retry: both,
			listing: (createdAt) => [createdAt === AT ? listed("node-a", 31) : listed("node-b", 32)]
		});
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, numberAfterReturn: 31 });
		await expect(t.abort()).resolves.toMatchObject({ returned: 2, numberAfterReturn: 32, phase: "aborted" });
		expect(t.stored().movedOut["node-1"]).toMatchObject({ landedNode: "node-a" });
		expect(t.stored().movedOut["node-2"]).toMatchObject({ landedNode: "node-b" });
	});

	it("counts one returned before with no node", async () => {
		const t = setup({
			movedOut: { "node-1": out(1), "node-2": back(2) },
			found: [listed("node-a", 31), listed("node-b", 32)]
		});
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, numberAfterReturn: [31, 32] });
		expect(t.stored().movedOut["node-1"]).toEqual(back(1));
	});

	it("is looked for after the one of its second still in holding has been sent", async () => {
		const t = setup({
			movedOut: two,
			retry: both,
			found: [listed("node-sent", 9), listed("node-new", 31)],
			node: async (nodeId) => (nodeId === "node-2" ? { nodeId, number: 12, repoDatabaseId: HOLDING_ID } : undefined)
		});
		await expect(t.abort()).resolves.toMatchObject({ returned: 2 });
		expect(t.issuesAt).not.toHaveBeenCalled();
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, numberAfterReturn: 31, phase: "aborted" });
	});

	it.each<[string, Over, RegExp]>([
		["one fits for two", { movedOut: two, retry: both }, /#1, #2 .*1 issue.* for 2 record.*1 may be missing/],
		["the only one is another record's", { movedOut: { "node-1": out(1), "node-2": back(2, "node-new") } }, /0 issue.* for 1 record/],
		["one returned before with no node takes it", { movedOut: { "node-1": out(1), "node-2": back(2) } }, /1 issue.* for 2 record/],
		["two fit for one", { found: [listed("node-a", 31), listed("node-b", 32)] }, /2 issue.* for 1 record/],
		[
			"another repo's issue is the second of two",
			{ movedOut: two, retry: both, found: [listed("node-a", 31), listed("node-x", 40, 33, HOLDING_ID)] },
			/1 issue.* for 2 record/
		],
		[
			"one recorded as returned with no time or node may be it",
			{ movedOut: { "node-1": out(1), "node-2": { originalNumber: 2, resolution: "returned" as const } } },
			/1 issue.* for 2 record/
		],
		["its source is hidden", { found: [listed("node-new", 31, null)] }, /source GitHub hides/],
		["an ended chain has such a record too", { ended: { "node-9": out(9) } }, /a chain that ended/],
		["an ended chain has one returned with no time or node", { ended: { "node-9": noTime(9, "returned") } }, /a chain that ended/],
		["an ended chain has one with an empty time", { ended: { "node-9": noTime(9, "returned", "") } }, /a chain that ended/],
		[
			"one of two lost has no time",
			{ movedOut: { "node-1": out(1), "node-2": noTime(2) }, retry: both },
			/#1, #2 .*1 issue.* for 2 record/
		],
		["its time is empty", { movedOut: { "node-1": noTime(1, "in-holding", "") } }, /#1 is not found.*no creation time/],
		["its time can't be read", { movedOut: { "node-1": noTime(1, "in-holding", "soon") } }, /#1 is not found.*no creation time/]
	])("records nothing when %s", async (_name, over, why) => {
		const t = setup(over);
		const before = JSON.stringify(t.stored().movedOut);
		await expect(t.abort()).rejects.toThrow(why);
		await expect(t.abort()).rejects.toThrow(RETIRE);
		expect(JSON.stringify(t.stored().movedOut)).toBe(before);
	});

	it("records nothing when the listing fails", async () => {
		const t = setup();
		t.issuesAt.mockRejectedValue(new Error("boom"));
		await expect(t.abort()).rejects.toThrow(/#1 .*could not be looked up \(boom\)/);
		expect(t.stored().movedOut["node-1"]).toEqual(out(1));
	});

	it("isn't looked for while another read fails", async () => {
		const t = setup({
			movedOut: two,
			retry: both,
			node: async (nodeId) => {
				if (nodeId === "node-2") throw new Error("boom");
				return undefined;
			}
		});
		await expect(t.abort()).rejects.toThrow(/#2 could not be read/);
		expect(t.issuesAt).not.toHaveBeenCalled();
	});
});
