/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-retire-strand.test.vitest.mts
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
 * Root's `retire` when it leaves something behind for good: issues that are or may be in holding, or the settings of a
 * repo whose delete was sent. It takes the number of issues, records what is left, and the record is kept.
 */

import { describe, it, expect, afterAll } from "vitest";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const AT = iso(T0);
const RETIRE = `sudo gh-broker scrub retire ${REPO}`;

const snapshot = (kinds: Record<string, unknown>): ChainRecord["snapshot"] =>
	({ takenAt: AT, kinds, issueState: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } }) as never;
/** Three settings are left: the description, the `docs` label and Actions. */
const settings = snapshot({ meta: { description: "d" }, labels: [{ name: "bug" }, { name: "docs" }], actions: { enabled: true } });
const record = (originalNumber: number, resolution: "in-holding" | "rebuilt-pending" = "in-holding") => ({
	originalNumber,
	resolution,
	createdAt: AT
});
/** Two issues in holding, after the original's delete. */
const deletedWithTwo: Partial<ChainRecord> = {
	snapshot: settings,
	restoreKinds: { labels: ["bug"] },
	movedOut: { "node-4": record(4), "node-3": record(3), "node-1": { originalNumber: 1, resolution: "transferred-back" } }
};
/** Nothing left behind: no delete was sent and no issue is out. */
const untouched: Partial<ChainRecord> = {
	phase: "snapshotted",
	newId: null,
	movedOut: {},
	delete: { attempted: null, confirmed: null },
	create: { attempted: null, confirmed: null }
};

/** Root's side of one chain. */
function root(over: Partial<ChainRecord>) {
	const h = restoreHarness(scrubFixture([chain(over)]));
	const out: string[] = [];
	const err: string[] = [];
	const deps = {
		log: (line: string) => void out.push(line),
		error: (line: string) => void err.push(line),
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		audit: () => {},
		holdingRepoId: async () => 22,
		issueNodeById: async () => undefined,
		issuesAt: async () => []
	};
	const config = { otp: { statePath: join(h.dir, "otp.json") } } as never;
	const retire = (...args: string[]) => scrubCommand("retire", [REPO, ...args], config, deps as never);
	const stored = (): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
	const file = (): string => readFileSync(h.statePath, "utf8");
	return { h, out, err, retire, stored, file };
}

describe("retire is refused until it names the number of issues left behind", () => {
	it("after the delete: names the issues, the unrestored settings and the command, and changes nothing", async () => {
		const r = root(deletedWithTwo);
		const before = r.file();
		await expect(r.retire()).resolves.toBe(1);
		expect(r.err).toEqual([
			`The original of ${REPO} is deleted. Retiring now leaves this undone:`,
			"- Recorded as in the holding repo, and nothing will move them back (2): #3 #4",
			"- Settings not restored or waived: 3.",
			"No other scrub can start until the holding repo is empty.",
			`To retire anyway: ${RETIRE} --strand 2`
		]);
		expect(r.file()).toBe(before);
	});

	it("refuses another number", async () => {
		const r = root(deletedWithTwo);
		const before = r.file();
		await expect(r.retire("--strand", "1")).resolves.toBe(1);
		expect(r.err.at(-1)).toBe(`Nothing was changed: 1 is not the recorded number. To retire anyway: ${RETIRE} --strand 2`);
		expect(r.file()).toBe(before);
	});

	it("says so when the delete was sent and not confirmed, and needs --strand 0 with no issue out", async () => {
		const r = root({ ...untouched, snapshot: settings, phase: "moved-out", delete: { attempted: AT, confirmed: null } });
		await expect(r.retire()).resolves.toBe(1);
		expect(r.err).toEqual([
			`The delete of ${REPO} was sent and GitHub didn't confirm it. Retiring now leaves this undone:`,
			"- Settings not restored or waived: 4.",
			`To retire anyway: ${RETIRE} --strand 0`
		]);
		await expect(r.retire("--strand", "0")).resolves.toBe(0);
		expect(r.stored()).toMatchObject({ phase: "aborted", stranded: { at: AT, count: 0 } });
	});

	it("counts a transfer with no outcome and a rebuilt issue whose original is left, each where it is", async () => {
		const r = root({
			...untouched,
			phase: "moved-out",
			movedOut: { "pending:node-9": record(9), "node-5": record(5), "node-2": record(2, "rebuilt-pending") }
		});
		await expect(r.retire()).resolves.toBe(1);
		expect(r.err).toEqual([
			`Retiring ${REPO} now leaves this undone:`,
			`- Rebuilt in ${REPO}, with the original still in the holding repo (1): #2`,
			"- Recorded as in the holding repo, and nothing will move them back (1): #5",
			`- Sent to the holding repo with no recorded outcome, so there or still in ${REPO} (1): #9`,
			"No other scrub can start until the holding repo is empty.",
			`To retire anyway: ${RETIRE} --strand 3`
		]);
	});

	it("says where an issue is when a transfer back or a rebuild left that open", async () => {
		const at = { number: 4, at: AT };
		const landed: Partial<ChainRecord> = {
			halt: { at: AT, reason: "why", kind: "shift", intent: "transfer-back", expected: 3, landed: 9, originalNumber: 3, nodeId: "node-3" }
		};
		const asked = root({ ...deletedWithTwo, ...landed, claim: { ...at, intent: "transfer-back" } });
		await expect(asked.retire()).resolves.toBe(1);
		expect(asked.err.slice(1, 3)).toEqual([
			`- Already back in ${REPO}, on another number (1): #3 (landed on #9)`,
			"- In the holding repo or already in the recreated repo, as a transfer back got no answer (1): #4"
		]);
		const rebuild = root({ ...deletedWithTwo, offset: 1, claim: { number: 5, at: AT, intent: "rebuild" } });
		await expect(rebuild.retire()).resolves.toBe(1);
		expect(rebuild.err.slice(1, 3)).toEqual([
			"- Recorded as in the holding repo, and nothing will move them back (1): #3",
			"- In the holding repo, and a rebuilt copy may exist, as a rebuild got no answer (1): #4"
		]);
	});

	it("names the access to organization secrets and variables that is neither granted again nor waived", async () => {
		const access = { actions: ["TOKEN", "OTHER"], dependabot: ["DEP"], variables: ["VAR"] };
		const r = root({
			...deletedWithTwo,
			snapshot: { ...settings!, orgSecretAccess: access },
			secretAccess: { at: AT, done: [{ kind: "actions-secret", name: "TOKEN", gone: false }] },
			waivedItems: { secret_access: [{ item: "org-variable:VAR", reason: "r", by: "root" }] }
		});
		await expect(r.retire()).resolves.toBe(1);
		expect(r.err).toContain(
			"- Access to organization secrets and variables not restored or waived: org Actions secret OTHER, org Dependabot secret DEP."
		);
	});

	it("still works when a snapshot kind can't be read", async () => {
		const r = root({ ...deletedWithTwo, snapshot: snapshot({ labels: "x" }) });
		await expect(r.retire()).resolves.toBe(1);
		expect(r.err).toContain(
			"- The settings can't be counted (the snapshot's labels cannot be read — nothing is counted as restored), so check every one."
		);
		await expect(r.retire("--strand", "2")).resolves.toBe(0);
	});
});

describe("retire with the right number", () => {
	it("records the stranding and lists it in manual.md", async () => {
		const r = root(deletedWithTwo);
		await expect(r.retire("--strand", "2")).resolves.toBe(0);
		expect(r.stored()).toMatchObject({ phase: "aborted", abortedAt: AT, stranded: { at: AT, count: 2 } });
		expect(Object.keys(r.stored().movedOut)).toEqual(["node-4", "node-3", "node-1"]);
		expect(r.h.manual()).toContain(`${REPO}: the chain was retired by root — phase aborted, left behind for good:`);
		expect(r.h.manual()).toContain(`${REPO}: Recorded as in the holding repo, and nothing will move them back (2): #3 #4`);
		expect(r.h.manual()).toContain(`${REPO}: Settings not restored or waived: 3.`);
		expect(r.out).toContain("- Recorded as in the holding repo, and nothing will move them back (2): #3 #4");
	});

	it("with nothing left behind: no number is needed, 0 is taken, another is refused", async () => {
		const plain = root(untouched);
		await expect(plain.retire()).resolves.toBe(0);
		expect(plain.stored().phase).toBe("aborted");
		expect(plain.stored().stranded).toBeUndefined();

		const zero = root(untouched);
		await expect(zero.retire("--strand", "0")).resolves.toBe(0);
		expect(zero.stored().stranded).toBeUndefined();

		await expect(root(untouched).retire("--strand", "3")).rejects.toThrow(/leaves nothing behind.*without --strand/);
	});
});

describe("the record of a stranding", () => {
	it("is kept past 30 days with a rebuilt original still in holding; a plain retired chain goes", async () => {
		const old = iso(T0 - 31 * 86_400_000);
		const retired = (oldId: number, over: Partial<ChainRecord>): ChainRecord =>
			chain({ ...untouched, oldId, oldName: `example-org/r${oldId}`, phase: "aborted", abortedAt: old, ...over });
		const h = restoreHarness(
			scrubFixture([
				retired(1, { stranded: { at: old, count: 0 } }),
				retired(2, { movedOut: { "node-2": record(2, "rebuilt-pending") } }),
				retired(3, {})
			])
		);
		await new ScrubStore(h.statePath, () => T0, 0).prune();
		expect(h.readState().scrubs["scrub-1"]!.chains.map((c) => c.oldId)).toEqual([1, 2]);
	});

	it.each([[{ count: 1 }], [{ at: AT, count: -1 }], ["2"]])("rejects the file when it is %j", (stranded) => {
		const h = restoreHarness();
		h.store.write(scrubFixture([chain({ stranded: stranded as never })]));
		expect(readScrubFile(h.statePath).status).toBe("corrupt");
	});
});
