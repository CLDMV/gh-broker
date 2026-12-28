/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-earlier-scrub.test.vitest.mts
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
 * A repo scrubbed again after a retired scrub: the earlier one's records, of the same issues and seconds, don't stand in
 * the way of a lost transfer. They count only for `abort` while issues are still leaving the old repo (#386).
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { scrubGithub, type ListedIssue, type ScrubGithub } from "../src/scrub/github.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OLD_ID = 11;
const HOLDING_ID = 22;
const AT = iso(T0);

type Moved = ChainRecord["movedOut"];

const out = (originalNumber: number) => ({ originalNumber, resolution: "in-holding" as const, createdAt: AT });
const listed = (nodeId: string, ...from: Array<number | null>): ListedIssue => ({ nodeId, number: 1, from });
/** A chain before any delete, so its issues are still moving. */
const moving = (movedOut: Moved, over: Partial<ChainRecord> = {}): ChainRecord =>
	chain({
		phase: "moved-out",
		newId: null,
		create: { attempted: null, confirmed: null },
		delete: { attempted: null, confirmed: null },
		movedOut,
		...over
	});
const retired = (movedOut: Moved): ChainRecord => moving(movedOut, { phase: "aborted", abortedAt: AT, nonce: "nonce-0" });

/** The state of a running scrub, beside a retired one of the same repo or a retired chain of its own. */
function stored(current: ChainRecord, left: Moved, where: "an earlier scrub" | "the same scrub"): ScrubState {
	const state = scrubFixture([current]);
	if (where === "the same scrub") state.scrubs["scrub-1"]!.chains.unshift(retired(left));
	else state.scrubs["scrub-0"] = { scrubId: "scrub-0", tokenHash: "earlier", holdingLock: null, chains: [retired(left)] };
	return state;
}

const served = (state: ScrubState, gh: Partial<ScrubGithub>) => {
	const h = restoreHarness(state, gh);
	// The harness names no repo ids, and these reads need the holding repo's.
	Object.assign(h.service, { repoIds: () => ({ holdingId: HOLDING_ID }) });
	const chainNow = () => h.readState().scrubs["scrub-1"]!.chains.find((c) => c.phase !== "aborted" || c.nonce === "nonce-1")!;
	return { h, chainNow };
};

/** What a retired scrub leaves of the same issue: not moved back by the broker, unsettled, or back with no node. */
const LEFT: Array<[string, Moved]> = [
	["still in holding", { "old-1": out(1) }],
	["unsettled", { "pending:old-1": out(1) }],
	["returned with no node", { "old-1": { originalNumber: 1, resolution: "returned", createdAt: AT } }]
];

/** `abort` of a chain whose issue GitHub no longer finds, one issue of its second lying in the old repo. */
function aborting(left: Moved, phase: ChainRecord["phase"]) {
	const current = moving({ "node-1": out(1) }, { phase, ...({ retry: ["node-1"] } as Partial<ChainRecord>) });
	const t = served(stored(current, left, "an earlier scrub"), {
		issueNodeById: vi.fn(async () => undefined),
		issuesAt: vi.fn(async () => [listed("node-new", OLD_ID, HOLDING_ID)]),
		identity: vi.fn(async () => ({ id: OLD_ID, fullName: REPO, private: true }))
	});
	return { ...t, abort: () => t.h.call(actionArgs({ action: "abort" })) };
}

describe("abort after a retired scrub of the repo", () => {
	it.each(LEFT)("records the lost issue as returned beside one %s, once every issue has left the old repo", async (_what, left) => {
		const t = aborting(left, "moved-out");
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, phase: "aborted" });
		expect(t.chainNow().movedOut["node-1"]).toMatchObject({ resolution: "returned", landedNode: "node-new" });
	});

	it.each(LEFT)("records nothing beside one %s while issues are still leaving the old repo", async (_what, left) => {
		const t = aborting(left, "snapshotted");
		await expect(t.abort()).rejects.toThrow(/a chain that ended/);
		await expect(t.abort()).rejects.toThrow(/sudo gh-broker scrub retire example-org\/repo/);
		expect(t.chainNow().movedOut["node-1"]).toEqual(out(1));
	});
});

/** The broker's own adoption of a lost transfer, over the real search of a holding repo with one issue of that second. */
function adopting(where: "an earlier scrub" | "the same scrub") {
	const node = {
		id: "node-77",
		number: 1,
		createdAt: AT,
		timelineItems: { nodes: [{ fromRepository: { databaseId: OLD_ID } }] }
	};
	const data = { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node] } } };
	const client = { request: async () => ({ data: { data } }) };
	const search = scrubGithub(() => client as never, "example-org/holding").findTransferredIssue;
	const current = moving({ "pending:node-1": out(1) });
	const t = served(stored(current, { "pending:old-1": out(1) }, where), {
		issueNodeById: async () => undefined,
		findTransferredIssue: search,
		// No delete yet: the repo at the name is the original, and it is private.
		identity: async () => ({ id: OLD_ID, fullName: REPO, private: true })
	});
	return { ...t, run: () => t.h.call(actionArgs({ action: "issue_transfer_out" })) };
}

/** Root's `resolve --adopted` of the same record. */
function resolving(where: "an earlier scrub" | "the same scrub") {
	const h = restoreHarness(stored(moving({ "pending:node-9": out(1) }), { "pending:old-1": out(1) }, where));
	const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
	const deps = {
		log: () => {},
		error: () => {},
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, owner, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		holdingRepoId: async () => HOLDING_ID,
		issueNodeById: async () => undefined,
		issueOrigin: async () => ({ ...listed("node-77", OLD_ID), repoDatabaseId: HOLDING_ID, createdAt: AT }),
		holdingIssuesAt: async () => [listed("node-77", OLD_ID)]
	};
	const config = { otp: { statePath: join(h.dir, "otp.json") } };
	const run = () => scrubCommand("resolve", [REPO, "node-9", "--adopted", "node-77"], config as never, deps as never);
	const movedOut = () => h.readState().scrubs["scrub-1"]!.chains.find((c) => c.phase === "moved-out")!.movedOut;
	return { run, movedOut };
}

describe("an unsettled record of the same issue on a retired scrub", () => {
	it("doesn't stop the adoption", async () => {
		const t = adopting("an earlier scrub");
		await t.run().catch(() => {});
		expect(Object.keys(t.chainNow().movedOut)).toContain("node-77");
	});

	it("doesn't stop resolve --adopted", async () => {
		const t = resolving("an earlier scrub");
		await expect(t.run()).resolves.toBe(0);
		expect(Object.keys(t.movedOut())).toEqual(["node-77"]);
	});

	it("still stops the adoption when the retired chain is the same scrub's", async () => {
		const t = adopting("the same scrub");
		await expect(t.run()).rejects.toThrow(/could not be adopted.*pending:old-1/);
	});

	it("still stops resolve --adopted when the retired chain is the same scrub's", async () => {
		const t = resolving("the same scrub");
		await expect(t.run()).rejects.toThrow(/another pending record \(pending:old-1\)/);
	});
});
