/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-hand-steps.test.vitest.mts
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
 * After a stranding: the steps `retire` prints for root, `show-snapshot` of the retired chain, and `lock-clear` passing
 * over the records of ended chains.
 */

import { describe, it, expect, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { lockClearCommand, scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const AT = iso(T0);
const PRIVACY = "GitHub doesn't transfer issues from a private repo to a public one";
const NEW_REPO = "If it's a fork, which can't be made private, move them into a new private repo instead.";
const SHOW = `Restore the settings by hand. This lists them: sudo gh-broker scrub show-snapshot ${REPO}`;
const CLEAR =
	"When the holding repo is empty and no other repo of this scrub is unfinished, clear the lock if it is still held: sudo gh-broker scrub lock-clear scrub-1";
const NOT_FOUND = `If https://github.com/${REPO} shows "not found"`;

const record = (originalNumber: number, resolution: "in-holding" | "rebuilt-pending" = "in-holding", landedNumber?: number) => ({
	originalNumber,
	resolution,
	...(landedNumber === undefined ? {} : { landedNumber }),
	createdAt: AT
});
const two = { "node-4": record(4), "node-3": record(3) };
const deleted: Partial<ChainRecord> = { newId: null, create: { attempted: null, confirmed: null }, movedOut: two };
const notDeleted: Partial<ChainRecord> = { ...deleted, phase: "moved-out", delete: { attempted: null, confirmed: null } };
const retired = (over: Partial<ChainRecord> = {}): ChainRecord =>
	chain({ phase: "aborted", abortedAt: AT, stranded: { at: AT, count: 2 }, ...deleted, ...over });

/** Root's side: the chains of one scrub, what holding has, and whether the state holds the lock. */
function root(chains: ChainRecord[], opts: { issues?: number; holds?: boolean; marker?: boolean } = {}) {
	const state = scrubFixture(chains);
	const lock = { scrubId: "scrub-1", acquiredAt: AT, user: "repo" };
	state.scrubs["scrub-1"]!.holdingLock = opts.holds === false ? null : lock;
	const h = restoreHarness(state);
	const out: string[] = [];
	const deps = {
		log: (line: string) => void out.push(line),
		error: (line: string) => void out.push(line),
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, next: ScrubState, expected: string) => writeScrubFile(path, next, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		holdingIssueCount: async () => opts.issues ?? 0,
		holdingMarkerRead: async () => (opts.marker ? { sha: "sha-1", content: { scrubId: "scrub-1" } } : undefined),
		holdingMarkerDelete: async () => {},
		audit: () => {}
	};
	const config = (holding?: string) =>
		({ otp: { statePath: join(h.dir, "otp.json") }, ...(holding ? { scrub: { holdingRepo: holding } } : {}) }) as never;
	const run = (command: string, ...args: string[]) => scrubCommand(command, args, config("example-org/holding"), deps as never);
	const lockClear = () => lockClearCommand(["scrub-1"], config(), deps as never);
	const stored = () => h.readState().scrubs["scrub-1"]!;
	return { h, out, deps, config, run, lockClear, stored };
}

/** What `retire` prints after the list of what is left behind. `null`: the config names no holding repo. */
const steps = async (over: Partial<ChainRecord>, count: number, holding: string | null = "example-org/holding") => {
	const r = root([chain(over)]);
	await scrubCommand("retire", [REPO, "--strand", String(count)], r.config(holding ?? undefined), r.deps as never);
	return r.out.slice(r.out.findIndex((line) => line.startsWith("1. ")));
};

describe("the steps after a stranding", () => {
	it("after a confirmed delete: create the repo, move the issues, restore, clear the lock", async () => {
		await expect(steps(deleted, 2)).resolves.toEqual([
			`1. Create https://github.com/${REPO} again, as a PRIVATE repo. ${PRIVACY}.`,
			"2. Open the holding repo's issues, oldest first: https://github.com/example-org/holding/issues?q=is:issue+sort:created-asc",
			`   Take only issues whose timeline says "transferred from ${REPO}". Move each with "Transfer issue" in its right-hand column.`,
			"   The original numbers, in that order: #3 #4",
			"   Issues get the next free number, so numbers only match where nothing is missing before them.",
			`3. ${SHOW}`,
			`4. ${CLEAR}`,
			"A new scrub can open after that."
		]);
	});

	it("creates it only if it shows not found when the delete wasn't confirmed, and leaves out the issues with none", async () => {
		await expect(steps({ ...deleted, movedOut: {}, delete: { attempted: AT, confirmed: null } }, 0)).resolves.toEqual([
			`1. If https://github.com/${REPO} shows "not found", create https://github.com/${REPO} again, as a PRIVATE repo. ${PRIVACY}.`,
			`2. ${SHOW}`,
			`3. ${CLEAR}`,
			"A new scrub can open after that."
		]);
	});

	it.each<[string, Partial<ChainRecord>]>([
		["the original was never deleted", notDeleted],
		["the repo was already recreated", { ...deleted, newId: 42 }]
	])("asks for a private repo, not a new one, when %s", async (_name, over) => {
		const printed = await steps(over, 2);
		const gone = over.newId === 42 ? ` ${NOT_FOUND}, create it again.` : "";
		expect(printed[0]).toBe(`1. ${PRIVACY}, so https://github.com/${REPO} must be private while you move them. ${NEW_REPO}${gone}`);
		expect(printed.some((line) => line.includes(SHOW))).toBe(over.newId === 42);
	});

	it("leaves a number that a transfer back already brought back out of those to move", async () => {
		const halt = {
			at: AT,
			reason: "why",
			kind: "shift",
			intent: "transfer-back",
			expected: 3,
			landed: 9,
			originalNumber: 3,
			nodeId: "node-3"
		};
		const printed = await steps({ ...deleted, newId: 42, halt: halt as ChainRecord["halt"] }, 2);
		expect(printed).toContain("   The original numbers, in that order: #4");
	});

	it("creates it only if it shows not found after a create that got no answer", async () => {
		const printed = await steps({ ...deleted, create: { attempted: AT, confirmed: null } }, 2);
		expect(printed[0]).toBe(`1. ${NOT_FOUND}, create https://github.com/${REPO} again, as a PRIVATE repo. ${PRIVACY}.`);
	});

	it("never has a rebuilt issue's original moved, and names it apart", async () => {
		const halt = { at: AT, reason: "why", kind: "shift", intent: "rebuild", expected: 5, landed: 9, originalNumber: 5, nodeId: "node-90" };
		const movedOut = { "node-2": record(2, "rebuilt-pending", 2), "node-4": record(4), "node-5": record(5) };
		const printed = await steps({ ...deleted, newId: 42, movedOut, halt: halt as ChainRecord["halt"] }, 3);
		expect(printed).toContain("   The original numbers, in that order: #4");
		expect(printed).toContain(
			"3. Already rebuilt: #2 (as #2), #5 (as #9). While the copy exists, don't move these originals: compare each with its copy, then delete it in the holding repo by hand. If the copy is gone, move the original instead."
		);
	});

	it("asks for the private repo and says what to do without the copy when only a rebuilt issue is left", async () => {
		const printed = await steps({ ...deleted, newId: 42, movedOut: { "node-2": record(2, "rebuilt-pending", 2) } }, 1);
		expect(printed.slice(0, 2)).toEqual([
			`1. ${PRIVACY}, so https://github.com/${REPO} must be private while you move them. ${NEW_REPO} ${NOT_FOUND}, create it again.`,
			"2. Already rebuilt: #2 (as #2). While the copy exists, don't move these originals: compare each with its copy, then delete it in the holding repo by hand. If the copy is gone, move the original instead."
		]);
	});

	it("has the new repo checked for a copy before an original with an unanswered rebuild is moved", async () => {
		const claim = { number: 3, intent: "rebuild" as const, at: AT };
		const printed = await steps({ ...deleted, newId: 42, movedOut: { "node-3": record(3) }, claim }, 1);
		expect(printed[0]).toContain("must be private");
		expect(printed).toContain(
			`2. A rebuild got no answer for #3. Look for its copy in https://github.com/${REPO} first: if there is one, compare the two, then delete the original in the holding repo by hand; if there is none, move the original with "Transfer issue".`
		);
		expect(printed.some((line) => line.includes("The original numbers"))).toBe(false);
	});

	it("names the config key when the holding repo isn't known", async () => {
		const printed = await steps(notDeleted, 2, null);
		expect(printed[1]).toBe("2. Open the holding repo's issues, oldest first: (scrub.holdingRepo in the config)");
	});
});

describe("a rebuild that landed on another number", () => {
	it("is listed with the copy's number", async () => {
		const halt = { at: AT, reason: "why", kind: "shift", intent: "rebuild", expected: 3, landed: 9, originalNumber: 3, nodeId: "node-90" };
		const r = root([chain({ ...deleted, newId: 42, halt: halt as ChainRecord["halt"] })]);
		await expect(r.run("retire", REPO)).resolves.toBe(1);
		expect(r.out).toContain(`- In the holding repo, with a rebuilt copy in ${REPO} on another number (1): #3 (rebuilt as #9)`);
	});
});

describe("show-snapshot of a retired chain", () => {
	const printed = (r: ReturnType<typeof root>) => JSON.parse(r.out.join("\n")) as { takenAt: string };

	it("prints a stranded chain's snapshot when none is unfinished", async () => {
		const r = root([retired()]);
		await expect(r.run("show-snapshot", REPO)).resolves.toBe(0);
		expect(printed(r).takenAt).toBe(AT);
	});

	it("prints each when there are two, under a line saying which", async () => {
		const r = root([retired(), retired({ oldId: 99, nonce: "nonce-2" })]);
		await expect(r.run("show-snapshot", REPO)).resolves.toBe(0);
		expect(r.out.filter((line) => line.startsWith("#"))).toEqual([`# retired ${AT}, old repo id 11`, `# retired ${AT}, old repo id 99`]);
	});

	it("prints only the unfinished chain's while there is one", async () => {
		const r = root([retired(), chain({ oldId: 99, nonce: "nonce-2" })]);
		await expect(r.run("show-snapshot", REPO)).resolves.toBe(0);
		expect(r.out.filter((line) => line.startsWith("#"))).toEqual([]);
		expect(printed(r).takenAt).toBe(AT);
	});

	it("keeps refusing a retired chain that left nothing behind", async () => {
		const r = root([retired({ stranded: undefined })]);
		await expect(r.run("show-snapshot", REPO)).rejects.toThrow(/no unfinished chain.*is history/);
	});
});

describe("lock-clear after a stranding", () => {
	const passed = (number: number, node: string) =>
		`passed over the record of an ended chain, as holding has no issue: ${REPO} #${number} (${node})`;

	it("clears the lock over an ended chain's records, prints them and lists them in manual.md", async () => {
		const r = root([retired({ movedOut: { ...two, "node-2": record(2, "rebuilt-pending") } })]);
		await expect(r.lockClear()).resolves.toBe(0);
		expect(r.stored().holdingLock).toBeNull();
		for (const line of [passed(4, "node-4"), passed(3, "node-3"), passed(2, "node-2")]) {
			expect(r.out).toContain(line);
			expect(r.h.manual()).toContain(`scrub scrub-1: lock-clear ${line}`);
		}
		expect(Object.keys(r.stored().chains[0]!.movedOut)).toHaveLength(3);
	});

	it("lists them too when only the marker is left to clear", async () => {
		const r = root([retired()], { holds: false, marker: true });
		await expect(r.lockClear()).resolves.toBe(0);
		expect(r.h.manual()).toContain(`scrub scrub-1: lock-clear ${passed(4, "node-4")}`);
		expect(r.h.manual()).not.toContain("abandoned holding lock");
	});

	it("still refuses while holding has an issue", async () => {
		const r = root([retired()], { issues: 1 });
		await expect(r.lockClear()).rejects.toThrow(/only from a zero-issue holding/);
		expect(r.stored().holdingLock).not.toBeNull();
	});

	it.each(["in-holding", "rebuilt-pending"] as const)("still refuses an unfinished chain's %s record", async (resolution) => {
		const r = root([chain({ movedOut: { "node-1": record(1, resolution) } })]);
		await expect(r.lockClear()).rejects.toThrow(/in-holding issue.*#1/);
		expect(r.stored().holdingLock).not.toBeNull();
	});
});
