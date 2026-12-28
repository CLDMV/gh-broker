/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-landed-back.test.vitest.mts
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
 * An issue that moved back can have a new id: it is recorded under it, also through root's --accept-shift, and a
 * transfer that landed without an answer is taken up only when GitHub's listing leaves no doubt. A lookup that can't be
 * completed, or that shows an issue from holding without showing which record is its, records nothing and halts
 * nothing. An earlier scrub's records don't count (#397).
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ListedIssue } from "../src/scrub/github.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const HOLDING_ID = 22;
const CREATED = "2026-10-01T10:00:00Z";
const out = (originalNumber: number) => ({ originalNumber, resolution: "in-holding" as const, createdAt: CREATED });
const listed = (nodeId: string, from: Array<number | null>): ListedIssue => ({ nodeId, number: 1, from });

type Node = { nodeId: string; number: number; repoDatabaseId: number } | undefined;

/** A walk whose next issue is #1, out as node-1. `there` is the node id at number 1 of the new repo, if any. */
function setup(
	there?: string,
	records: ChainRecord["movedOut"] = {},
	{ ended, earlier }: { ended?: ChainRecord["movedOut"]; earlier?: ChainRecord["movedOut"] } = {}
) {
	const record = out(1);
	const snapshot = { ...chain().snapshot!, issueState: { "1": { locked: false, pinned: true, activeLockReason: null } } };
	const nodes: Record<string, Node> = {};
	// What the holding repo lists for that second.
	const holding: ListedIssue[] = [];
	const issuesAt = vi.fn(async (fullName: string): Promise<ListedIssue[]> => {
		if (fullName === "example-org/holding") return holding;
		return there ? [listed(there, [null, HOLDING_ID])] : [];
	});
	const issueNodeById = vi.fn(async (id: string) => nodes[id]);
	const chains = [chain({ phase: "created", nextNumber: 1, maxNumber: 1, snapshot, movedOut: { "node-1": record, ...records } })];
	if (ended) chains.push(chain({ phase: "aborted", oldName: "example-org/other", movedOut: ended }));
	const pinIssue = vi.fn(async () => {});
	const transferNode = vi.fn(async (_nodeId: string, fullName: string) => ({ number: 1, fullName, nodeId: "node-new" }));
	const issueAt = vi.fn(async () =>
		there ? { gone: false as const, nodeId: there, id: 1, number: 1, createdAt: CREATED, body: "", author: "someone" } : undefined
	);
	const state = scrubFixture(chains);
	// A retired scrub of the same repo, whose records are still in the store.
	if (earlier)
		state.scrubs["scrub-0"] = {
			scrubId: "scrub-0",
			tokenHash: "earlier",
			holdingLock: null,
			chains: [chain({ phase: "aborted", movedOut: earlier })]
		};
	const h = restoreHarness(state, { issueAt, issueNodeById, issuesAt, pinIssue, transferNode });
	// The harness names no repo ids, and the walk needs the holding repo's.
	Object.assign(h.service, { repoIds: () => ({ holdingId: HOLDING_ID }) });
	if (!there) nodes["node-1"] = { nodeId: "node-1", number: 12, repoDatabaseId: HOLDING_ID };
	const back = () => h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }));
	const pin = () => h.call(actionArgs({ action: "relink", original: 1, field: "pin" }));
	const stored = () => h.readState().scrubs["scrub-1"]!.chains[0]!;
	return { h, back, pin, stored, nodes, holding, issuesAt, issueNodeById, pinIssue, transferNode };
}

describe("an issue that moved back under a new id", () => {
	it("is recorded under it, and relink uses it", async () => {
		const t = setup();
		await expect(t.back()).resolves.toMatchObject({ transferred: 1, landed: 1 });
		expect(t.stored().movedOut["node-1"]).toMatchObject({ resolution: "transferred-back", landedNode: "node-new" });
		await t.pin();
		expect(t.pinIssue).toHaveBeenCalledWith("node-new");
	});

	it("is taken up when the transfer landed without an answer", async () => {
		const t = setup("node-new");
		await expect(t.back()).resolves.toMatchObject({ transferred: 1, landed: 1, adopted: true });
		expect(t.transferNode).not.toHaveBeenCalled();
		expect(t.issuesAt).toHaveBeenCalledWith("example-org/repo", 42, CREATED);
		await t.pin();
		expect(t.pinIssue).toHaveBeenCalledWith("node-new");
	});

	it("is taken up while another issue of that second is still in the holding repo", async () => {
		const t = setup("node-new", { "node-2": out(2) });
		t.holding.push(listed("node-2", []));
		await expect(t.back()).resolves.toMatchObject({ adopted: true });
	});

	it("is checked against one listing of the holding repo, not a read per issue", async () => {
		const t = setup("node-new", { "node-2": out(2), "node-3": out(3), "node-4": out(4) });
		t.holding.push(listed("node-2", []), listed("node-3", []), listed("node-4", []));
		await expect(t.back()).resolves.toMatchObject({ adopted: true });
		expect(t.issuesAt).toHaveBeenCalledWith("example-org/holding", HOLDING_ID, CREATED);
		expect(t.issueNodeById).toHaveBeenCalledTimes(1);
	});

	/** `count` records in holding with no creation time, which the listing of that second may not show. */
	const timeless = (count: number): ChainRecord["movedOut"] =>
		Object.fromEntries(
			Array.from({ length: count }, (_, i) => [`node-${i + 2}`, { originalNumber: i + 2, resolution: "in-holding" as const }])
		);
	const inHolding = (t: ReturnType<typeof setup>, records: ChainRecord["movedOut"]) => {
		for (const id of Object.keys(records)) t.nodes[id] = { nodeId: id, number: 1, repoDatabaseId: HOLDING_ID };
	};

	it.each<[string, ChainRecord["movedOut"]]>([
		["records it still has in holding", { "old-1": out(1), "old-2": out(2) }],
		["unsettled transfers", { "pending:old-1": out(1), "pending:old-2": out(2) }],
		[
			"more than ten records with no creation time",
			Object.fromEntries(
				Array.from({ length: 11 }, (_, i) => [`old-${i + 1}`, { originalNumber: i + 1, resolution: "in-holding" as const }])
			)
		]
	])("is taken up although a retired scrub of the repo left %s", async (_what, earlier) => {
		const t = setup("node-new", {}, { earlier });
		await expect(t.back()).resolves.toMatchObject({ adopted: true });
		expect(t.issueNodeById).toHaveBeenCalledTimes(1);
	});

	it("reads up to ten issues the listing doesn't show, by their ids", async () => {
		const t = setup("node-new", timeless(10));
		inHolding(t, timeless(10));
		await expect(t.back()).resolves.toMatchObject({ adopted: true });
		expect(t.issueNodeById).toHaveBeenCalledTimes(11);
	});

	it("says so, without halting, when more than ten would have to be read", async () => {
		const t = setup("node-new", timeless(11));
		inHolding(t, timeless(11));
		await expect(t.back()).rejects.toThrow(/11 issues .* at most 10\. Nothing was recorded.*gh-broker scrub retire/);
		expect(t.issueNodeById).toHaveBeenCalledTimes(1);
		expect(t.stored().halt).toBeNull();
	});

	it("is recorded under it when it lands on another number and root accepts the shift", async () => {
		const t = setup();
		t.transferNode.mockImplementation(async (_nodeId, fullName) => ({ number: 3, fullName, nodeId: "node-new" }));
		await expect(t.back()).rejects.toThrow(/landed on #3/);
		expect(t.stored().halt).toMatchObject({ kind: "shift", landedNode: "node-new" });
		const deps = {
			log: () => {},
			error: () => {},
			now: () => T0,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState, expected: string) =>
				writeScrubFile(path, state, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 }, { expected }),
			rename: (from: string, to: string) => renameSync(from, to),
			audit: () => {}
		};
		const config = { otp: { statePath: join(t.h.dir, "otp.json") } };
		await expect(scrubCommand("resume", ["example-org/repo", "--accept-shift"], config as never, deps as never)).resolves.toBe(0);
		expect(t.stored().movedOut["node-1"]).toMatchObject({ landedNumber: 3, landedNode: "node-new" });
		await t.pin();
		expect(t.pinIssue).toHaveBeenCalledWith("node-new");
	});
});

describe("an issue at the number that may not be ours", () => {
	type Walk = ReturnType<typeof setup>;
	const lists = (t: Walk, ...issues: ListedIssue[]) => t.issuesAt.mockResolvedValue(issues);

	it.each<[string, ChainRecord["movedOut"], (t: Walk) => void]>([
		["didn't come from the holding repo", {}, (t) => lists(t, listed("node-new", [99]))],
		["hides where it came from", {}, (t) => lists(t, listed("node-new", [null]))],
		["has a second one that fits", {}, (t) => lists(t, listed("node-new", [HOLDING_ID]), listed("other", [HOLDING_ID]))],
		["isn't the one that came from it", {}, (t) => lists(t, listed("node-new", [99]), listed("other", [HOLDING_ID]))],
		["isn't listed", {}, (t) => lists(t)],
		[
			"is another than the old id still leads to",
			{},
			(t) => (t.nodes["node-1"] = { nodeId: "node-1", number: 12, repoDatabaseId: HOLDING_ID })
		],
		["shows a third repo in its history", {}, (t) => lists(t, listed("node-new", [HOLDING_ID, 99]))],
		["is on record as another one's", { "node-3": { originalNumber: 3, resolution: "transferred-back", landedNode: "node-new" } }, () => {}]
	])("halts the walk when it %s", async (_what, records, arrange) => {
		const t = setup("node-new", records);
		arrange(t);
		await expect(t.back()).rejects.toThrow(/is not ours/);
		expect(t.stored().halt).toMatchObject({ kind: "foreign", nodeId: "node-new" });
		expect(t.stored().movedOut["node-1"]).toMatchObject({ resolution: "in-holding" });
	});

	it.each<[string, ChainRecord["movedOut"], Parameters<typeof setup>[2], RegExp]>([
		[
			"an unsettled transfer of that second belongs to a chain that ended",
			{},
			{ ended: { "pending:node-9": out(9) } },
			/a chain that ended has an unsettled transfer/
		],
		["another issue of that second has left the holding repo", { "node-2": out(2) }, {}, /node-2 is no longer in the holding repo/],
		[
			"an issue with no creation time has left the holding repo",
			{ "node-2": { originalNumber: 2, resolution: "in-holding" } },
			{},
			/node-2 is no longer in the holding repo/
		]
	])("names how to retire the chain, without halting, when %s", async (_what, records, more, why) => {
		const t = setup("node-new", records, more);
		await expect(t.back()).rejects.toThrow(why);
		await expect(t.back()).rejects.toThrow(/Nothing was recorded.*sudo gh-broker scrub retire example-org\/repo/);
		expect(t.stored().halt).toBeNull();
		expect(t.stored().movedOut["node-1"]).toMatchObject({ resolution: "in-holding" });
	});

	it.each<[string, (t: Walk) => void]>([
		["the old id", (t) => t.issueNodeById.mockRejectedValueOnce(new Error("502"))],
		["the new repo's listing", (t) => t.issuesAt.mockRejectedValueOnce(new Error("502"))],
		[
			"the holding repo's listing",
			(t) => t.issuesAt.mockResolvedValueOnce([listed("node-new", [HOLDING_ID])]).mockRejectedValueOnce(new Error("502"))
		]
	])("neither halts nor records when %s can't be read, and looks again next time", async (_what, fail) => {
		const t = setup("node-new", { "node-2": out(2) });
		t.holding.push(listed("node-2", []));
		fail(t);
		await expect(t.back()).rejects.toThrow(/couldn't be read \(502\): run it again/);
		expect(t.stored().halt).toBeNull();
		expect(t.stored().movedOut["node-1"]).toMatchObject({ resolution: "in-holding" });
		await expect(t.back()).resolves.toMatchObject({ adopted: true });
	});

	it("names an unsettled transfer of that second and the command that settles it", async () => {
		const t = setup("node-new", { "pending:node-9": out(9) });
		await expect(t.back()).rejects.toThrow(/sudo gh-broker scrub resolve example-org\/repo node-9/);
		expect(t.stored().halt).toBeNull();
	});

	it("halts the walk without a listing when the record has no creation time", async () => {
		const t = setup("node-new", { "node-1": { originalNumber: 1, resolution: "in-holding" } });
		await expect(t.back()).rejects.toThrow(/is not ours/);
		expect(t.issuesAt).not.toHaveBeenCalled();
	});
});
