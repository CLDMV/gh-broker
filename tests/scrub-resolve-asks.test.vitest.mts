/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-resolve-asks.test.vitest.mts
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
 * `scrub resolve` asks GitHub before it settles a pending transfer record (#393).
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const AT = iso(T0);
const OLD_ID = 11;
const HOLDING_ID = 22;
const OTHER_ID = 33;

type Moved = ChainRecord["movedOut"];
type Listed = { nodeId: string; number: number; from: Array<number | null> };
type Node = { nodeId: string; number: number; repoDatabaseId: number } | undefined;
type Origin = (Listed & { repoDatabaseId: number; createdAt: string }) | undefined;

const pending = (originalNumber: number, createdAt: string = AT) => ({ originalNumber, resolution: "in-holding" as const, createdAt });
const listed = (nodeId: string, ...from: Array<number | null>): Listed => ({
	nodeId,
	number: 1,
	from: from.length > 0 ? from : [OLD_ID]
});
/** A chain before any delete, so its issues are still moving out. */
const moving = (movedOut: Moved, over: Partial<ChainRecord> = {}): ChainRecord =>
	chain({
		phase: "moved-out",
		newId: null,
		create: { attempted: null, confirmed: null },
		delete: { attempted: null, confirmed: null },
		movedOut,
		...over
	});
const ended = (movedOut: Moved): ChainRecord =>
	moving(movedOut, { phase: "aborted", abortedAt: AT, nonce: "nonce-2", oldName: "example-org/other" });

const fitting = async (nodeId: string): Promise<Origin> => ({ ...listed(nodeId), repoDatabaseId: HOLDING_ID, createdAt: AT });

interface Over {
	record?: Moved[string];
	live?: Moved;
	retired?: Moved;
	holding?: () => Promise<number | undefined>;
	node?: (id: string) => Promise<Node>;
	origin?: (id: string) => Promise<Origin>;
	at?: (holdingId: number, createdAt: string) => Promise<Listed[]>;
}

/** Root's `resolve` of the record `pending:node-9`. */
function setup(over: Over = {}) {
	const chains = [moving({ "pending:node-9": over.record ?? pending(4), ...over.live })];
	if (over.retired) chains.unshift(ended(over.retired));
	const h = restoreHarness(scrubFixture(chains));
	const before = JSON.stringify(h.readState());
	const writeStore = vi.fn((path: string, next: ScrubState, expected: string) => writeScrubFile(path, next, OWNER, { expected }));
	const deps = {
		log: () => {},
		error: () => {},
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore,
		rename: (from: string, to: string) => renameSync(from, to),
		holdingRepoId: over.holding ?? (async () => HOLDING_ID),
		issueNodeById: over.node ?? (async () => undefined),
		issueOrigin: over.origin ?? fitting,
		holdingIssuesAt: over.at ?? (async () => [listed("node-77")])
	};
	const config = { otp: { statePath: join(h.dir, "otp.json") } } as never;
	const run = (...argv: string[]) => scrubCommand("resolve", [REPO, "node-9", ...argv], config, deps as never);
	const stored = () => h.readState().scrubs["scrub-1"]!.chains.find((c) => c.phase === "moved-out")!;
	const retire = async (count: string) => scrubCommand("retire", [REPO, "--strand", count], config, deps as never);
	const phases = () => h.readState().scrubs["scrub-1"]!.chains.map((c) => c.phase);
	const unchanged = () => {
		expect(writeStore).not.toHaveBeenCalled();
		expect(JSON.stringify(h.readState())).toBe(before);
	};
	return { run, stored, unchanged, retire, phases };
}

const boom = (message: string) => async (): Promise<never> => {
	throw new Error(message);
};
const changed = (over: Record<string, unknown>) => async (id: string) => ({ ...(await fitting(id))!, ...over });
const recorded = (originalNumber: number) => ({ originalNumber, resolution: "in-holding" as const, createdAt: AT });

describe("resolve --adopted", () => {
	it("stores a holding issue that came from the old repo in the recorded second", async () => {
		const at = vi.fn(async () => [listed("node-77")]);
		const t = setup({ at });
		await expect(t.run("--adopted", "node-77")).resolves.toBe(0);
		expect(at).toHaveBeenCalledWith(HOLDING_ID, AT);
		expect(t.stored().movedOut).toEqual({ "node-77": { originalNumber: 4, resolution: "in-holding", createdAt: AT } });
	});

	it.each<[string, Over]>([
		[
			"is already recorded, in an ended chain",
			{ retired: { "node-88": recorded(2) }, at: async () => [listed("node-77"), listed("node-88")] }
		],
		["came from another repo", { at: async () => [listed("node-77"), listed("node-66", OTHER_ID)] }]
	])("isn't stopped by an issue of that second that %s", async (_name, over) => {
		await expect(setup(over).run("--adopted", "node-77")).resolves.toBe(0);
	});

	it.each<[string, Over, RegExp]>([
		["a record with no creation time", { record: { originalNumber: 4, resolution: "in-holding" } }, /holds no creation time/],
		["a node this chain records", { live: { "node-77": recorded(2) } }, /already recorded/],
		["a node an ended chain records", { retired: { "node-77": recorded(2) } }, /already recorded/],
		["another record of that second", { retired: { "pending:node-5": pending(2) } }, /another pending record \(pending:node-5\)/],
		["the source issue in the old repo", { node: async (id) => ({ nodeId: id, number: 4, repoDatabaseId: OLD_ID }) }, /did not transfer/],
		["the source issue in a third repo", { node: async (id) => ({ nodeId: id, number: 4, repoDatabaseId: OTHER_ID }) }, /neither/],
		["the source node in holding", { node: async (id) => ({ nodeId: id, number: 4, repoDatabaseId: HOLDING_ID }) }, /kept its id/],
		["no such node", { origin: async () => undefined }, /not an issue GitHub can find/],
		["a node in another repo", { origin: changed({ repoDatabaseId: OTHER_ID }) }, /not in the holding repo/],
		["a node of another second", { origin: changed({ createdAt: iso(T0 + 1000) }) }, /not at the recorded/],
		["a node from another repo", { origin: changed({ from: [OTHER_ID] }) }, /no transfer from/],
		["a node whose source is hidden", { origin: changed({ from: [null] }) }, /hides the source/],
		["a node the listing lacks", { at: async () => [listed("node-88")] }, /not among the holding repo's issues/],
		["a second issue from the old repo", { at: async () => [listed("node-77"), listed("node-88")] }, /node-77, node-88/],
		["an issue with a hidden source", { at: async () => [listed("node-77"), listed("node-88", null)] }, /node-77, node-88/],
		["a failed node read", { origin: boom("outcome unknown") }, /could not read node node-77/],
		["a failed source read", { node: boom("503") }, /could not read node node-9/],
		["no holding repo", { holding: async () => undefined }, /does not resolve/],
		["a failed holding read", { holding: boom("503") }, /could not read the holding repo/],
		["a failed listing", { at: boom("page cap") }, /could not list the holding issues.*page cap/]
	])("refuses on %s, and changes nothing", async (_name, over, message) => {
		const t = setup(over);
		await expect(t.run("--adopted", "node-77")).rejects.toThrow(message);
		t.unchanged();
	});
});

describe("resolve --not-transferred", () => {
	const at = (repoDatabaseId: number, number = 4) => ({ node: async (id: string) => ({ nodeId: id, number, repoDatabaseId }) });

	it("drops the record while the issue is in the old repo under the recorded number", async () => {
		const t = setup(at(OLD_ID));
		await expect(t.run("--not-transferred")).resolves.toBe(0);
		expect(t.stored().movedOut).toEqual({});
	});

	it.each<[string, Over, RegExp]>([
		["the issue moved to holding", at(HOLDING_ID), /it did move/],
		["the issue is in a third repo", at(OTHER_ID), /neither example-org\/repo/],
		["there is no such node", { node: async () => undefined }, /not shown to still be in/],
		["the number differs", at(OLD_ID, 5), /not the recorded #4/],
		["the read fails", { node: boom("503") }, /could not read node node-9/]
	])("refuses when %s, and changes nothing", async (_name, over, message) => {
		const t = setup(over);
		await expect(t.run("--not-transferred")).rejects.toThrow(message);
		t.unchanged();
	});
});

describe("two repos with an unanswered transfer from the same second", () => {
	const SECOND = "example-org/second";
	const asks = [
		[REPO, "node-9", "node-77"],
		[SECOND, "node-5", "node-88"]
	] as const;

	it.each([
		["the first, then the second", [0, 1]],
		["the second, then the first", [1, 0]]
	])("root settles %s", async (_name, order) => {
		const h = restoreHarness(
			scrubFixture([
				moving({ "pending:node-5": pending(2) }, { oldId: OTHER_ID, oldName: SECOND }),
				moving({ "pending:node-9": pending(4) })
			])
		);
		const from = (nodeId: string): number => (nodeId === "node-77" ? OLD_ID : OTHER_ID);
		const origin = vi.fn(async (nodeId: string) => ({ ...listed(nodeId, from(nodeId)), repoDatabaseId: HOLDING_ID, createdAt: AT }));
		const deps = {
			log: () => {},
			error: () => {},
			now: () => T0,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, next: ScrubState, expected: string) => writeScrubFile(path, next, OWNER, { expected }),
			rename: (a: string, b: string) => renameSync(a, b),
			holdingRepoId: async () => HOLDING_ID,
			issueNodeById: async () => undefined,
			issueOrigin: origin,
			holdingIssuesAt: async () => [listed("node-77"), listed("node-88", OTHER_ID)]
		};
		const config = { otp: { statePath: join(h.dir, "otp.json") } } as never;
		for (const i of order) {
			const [repo, record, adopted] = asks[i]!;
			await expect(scrubCommand("resolve", [repo, record, "--adopted", adopted], config, deps as never)).resolves.toBe(0);
		}
		expect(origin).toHaveBeenCalledTimes(2);
		const records = h.readState().scrubs["scrub-1"]!.chains.map((c) => Object.keys(c.movedOut));
		expect(records).toEqual([["node-88"], ["node-77"]]);
	});
});

describe("a record GitHub can't settle", () => {
	const retire = /nothing was changed\. To go on, retire the chain: sudo gh-broker scrub retire example-org\/repo \(it lists/;
	const renumbered = async (id: string) => ({ nodeId: id, number: 7, repoDatabaseId: OLD_ID });
	const two = async () => [listed("node-77"), listed("node-88")];

	it.each<[string, Over, string[]]>([
		["a record with no creation time", { record: { originalNumber: 4, resolution: "in-holding" } }, ["--adopted", "node-77"]],
		["another record of that second", { retired: { "pending:node-5": pending(2) } }, ["--adopted", "node-77"]],
		["a second issue of that second", { at: two }, ["--adopted", "node-77"]],
		["a named node whose source is hidden", { origin: changed({ from: [null] }) }, ["--adopted", "node-77"]],
		["a source issue renumbered, adopted", { node: renumbered }, ["--adopted", "node-77"]],
		["a source issue renumbered, not transferred", { node: renumbered }, ["--not-transferred"]]
	])("names the retire command for %s", async (_name, over, argv) => {
		const t = setup(over);
		await expect(t.run(...argv)).rejects.toThrow(retire);
		t.unchanged();
	});

	it.each([["--adopted", "node-77"], ["--not-transferred"]])(
		"names the move by hand as well for a renumbered issue (%s)",
		async (...argv) => {
			const t = setup({ node: renumbered });
			await expect(t.run(...argv)).rejects.toThrow(/move the issue into the holding repo by hand and run the action again/);
		}
	);

	it("gives a command that retires the chain with its issues in holding", async () => {
		const t = setup({ live: { "node-88": recorded(2) }, at: two, record: { originalNumber: 4, resolution: "in-holding" } });
		await expect(t.run("--adopted", "node-77")).rejects.toThrow(retire);
		await expect(t.retire("2")).resolves.toBe(0);
		expect(t.phases()).toEqual(["aborted"]);
	});

	it("names no retire command for a read that failed", async () => {
		const t = setup({ at: boom("page cap") });
		await expect(t.run("--adopted", "node-77")).rejects.toThrow(/could not list the holding issues/);
		await expect(t.run("--adopted", "node-77")).rejects.not.toThrow(/retire/);
	});
});

describe("a transfer that kept the issue's id", () => {
	it("is adopted under the record's own node", async () => {
		const t = setup({
			node: async (id) => ({ nodeId: id, number: 1, repoDatabaseId: HOLDING_ID }),
			at: async () => [listed("node-9")]
		});
		await expect(t.run("--adopted", "node-9")).resolves.toBe(0);
		expect(Object.keys(t.stored().movedOut)).toEqual(["node-9"]);
	});
});

describe("an issue whose history names a second repo with an unanswered record", () => {
	it("can't be told apart, and names the retire command", async () => {
		const h = restoreHarness(
			scrubFixture([
				moving({ "pending:node-5": pending(2) }, { oldId: OTHER_ID, oldName: "example-org/second" }),
				moving({ "pending:node-9": pending(4) })
			])
		);
		const before = JSON.stringify(h.readState());
		const deps = {
			log: () => {},
			error: () => {},
			now: () => T0,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, next: ScrubState, expected: string) => writeScrubFile(path, next, OWNER, { expected }),
			rename: (a: string, b: string) => renameSync(a, b),
			holdingRepoId: async () => HOLDING_ID,
			issueNodeById: async () => undefined,
			issueOrigin: async (id: string) => ({ ...listed(id, OLD_ID, OTHER_ID), repoDatabaseId: HOLDING_ID, createdAt: AT }),
			holdingIssuesAt: async () => [listed("node-77", OLD_ID, OTHER_ID)]
		};
		const config = { otp: { statePath: join(h.dir, "otp.json") } } as never;
		await expect(scrubCommand("resolve", [REPO, "node-9", "--adopted", "node-77"], config, deps as never)).rejects.toThrow(
			/pending:node-5.*scrub retire example-org\/repo/
		);
		expect(JSON.stringify(h.readState())).toBe(before);
	});
});
