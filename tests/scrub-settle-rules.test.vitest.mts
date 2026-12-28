/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settle-rules.test.vitest.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * What root's `resume` and `waive` decide and save, where no other row says it in full. Written against the rules as
 * they stood in `cli/scrub.ts` and `service.ts`, so that moving them changes nothing.
 */

import { describe, it, expect, afterAll } from "vitest";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { manualEntry } from "../src/append-owned.ts";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { SNAPSHOT_FORMAT } from "../src/scrub/types.ts";
import type { ChainRecord, HaltRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const AT = iso(T0);

/** Root's side of a chain: `live` is what GitHub says is at the name, `holds` the repo an issue node is in. */
function built(over: Partial<ChainRecord>, opts: { live?: () => Promise<unknown>; holds?: number } = {}) {
	const h = restoreHarness(scrubFixture([chain({ movedOut: {}, ...over })]));
	const lines: string[] = [];
	const deps = {
		log: (line: string) => void lines.push(line),
		error: () => {},
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		rename: renameSync,
		audit: () => {},
		identity: opts.live ?? (async () => undefined),
		ownerListHas: async () => ({ present: false, complete: true }),
		holdingRepoId: async () => 22,
		issueNodeById: async (nodeId: string) => ({ nodeId, number: 1, repoDatabaseId: opts.holds ?? 22 })
	};
	const run = (command: string, ...args: string[]): Promise<number> =>
		scrubCommand(command, [REPO, ...args], { otp: { statePath: join(h.dir, "otp.json") } } as never, deps as never);
	const saved = (): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
	const status = async (): Promise<string[]> => {
		await scrubCommand("status", [], { otp: { statePath: join(h.dir, "otp.json") } } as never, deps as never);
		return lines;
	};
	/** manual.md as it stands, undefined where none was written. */
	const manual = (): string | undefined => {
		const path = join(h.dir, "manual.md");
		return existsSync(path) ? readFileSync(path, "utf8") : undefined;
	};
	return { run, saved, status, lines, manual };
}

const halt = (kind: HaltRecord["kind"], more: Partial<HaltRecord> = {}): HaltRecord => ({ at: AT, reason: `why ${kind}`, kind, ...more });
const shift = (intent: HaltRecord["intent"], more: Partial<HaltRecord> = {}): HaltRecord =>
	halt("shift", { intent, expected: 8, landed: 9, originalNumber: 8, nodeId: "node-9", ...more });
const held = { originalNumber: 8, resolution: "in-holding" as const, createdAt: AT };

describe("resume --accept-shift saves the whole shift", () => {
	const after = async (over: Partial<ChainRecord>): Promise<ChainRecord> => {
		const c = built(over);
		await expect(c.run("resume", "--accept-shift")).resolves.toBe(0);
		return c.saved();
	};
	const numbers = { halt: null, offset: 1, nextNumber: 10, foreign: [] };

	it("of a rebuilt issue", async () => {
		await expect(after({ halt: shift("rebuild"), movedOut: { "node-h": held } })).resolves.toMatchObject({
			...numbers,
			rebuilt: { "8": "node-9" },
			movedOut: { "node-h": { ...held, resolution: "rebuilt-pending", landedNumber: 9 } },
			placeholders: []
		});
	});

	it("of a placeholder", async () => {
		const saved = await after({ halt: shift("placeholder") });
		expect(saved).toMatchObject({ ...numbers, placeholders: ["node-9"], movedOut: {}, rebuilt: {} });
		expect(saved.pulls ?? {}).toEqual({});
	});

	it("of a pull request's notice", async () => {
		await expect(after({ halt: shift("pull") })).resolves.toMatchObject({
			...numbers,
			pulls: { "8": { nodeId: "node-9", number: 9, closed: false } },
			placeholders: [],
			movedOut: {}
		});
	});

	it("of an issue moved back, under its new id", async () => {
		const saved = await after({ halt: shift("transfer-back", { landedNode: "node-10" }), movedOut: { "pending:node-9": held } });
		expect(saved).toMatchObject(numbers);
		expect(saved.movedOut).toEqual({
			"node-9": { ...held, resolution: "transferred-back", landedNumber: 9, landedNode: "node-10" }
		});
		expect(saved.transfers).toBeUndefined();
	});

	it.each([
		["foreign", halt("foreign", { expected: 8, nodeId: "node-7" }), { nodeId: "node-7", number: 8, at: AT }],
		["gone", halt("gone", { expected: 8 }), { number: 8, at: AT }]
	])("of a %s number", async (_kind, stop, recorded) => {
		const saved = await after({ halt: stop });
		expect(saved).toMatchObject({ halt: null, offset: 1, nextNumber: 9, movedOut: {} });
		expect(saved.foreign).toEqual([recorded]);
	});
});

describe("resume says why a chain isn't taken", () => {
	it("--after-squat where an issue was moved back into the lost repo", async () => {
		const c = built({ movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 } } });
		await expect(c.run("resume", "--after-squat")).rejects.toThrow(
			`the recreated repo at ${REPO} had issues moved back or rebuilt in it, and they went with it — restore the repo on GitHub, or retire the chain: sudo gh-broker scrub retire ${REPO}`
		);
		expect(c.saved().newId).toBe(42);
	});

	it("--after-squat where a halt about the numbers stands", async () => {
		const c = built({ halt: halt("gone", { expected: 8 }) });
		await expect(c.run("resume", "--after-squat")).rejects.toThrow(
			`the chain at ${REPO} still holds a gone halt — clear it first: sudo gh-broker scrub resume ${REPO} --accept-shift`
		);
		expect(c.saved().halt?.kind).toBe("gone");
	});

	it("--after-squat where an issue isn't shown to be in the holding repo", async () => {
		const c = built({ movedOut: { "node-1": held } }, { holds: 999 });
		await expect(c.run("resume", "--after-squat")).rejects.toThrow(
			"#8 is recorded in the holding repo and is not shown to be there, so it may have gone with the recreated repo, and nothing is started over"
		);
		expect(c.saved().newId).toBe(42);
	});

	it("--after-squat at a halt about the numbers, with the repo there", async () => {
		const c = built({ halt: halt("foreign", { expected: 8 }) }, { live: async () => ({ id: 42, fullName: REPO }) });
		await expect(c.run("resume", "--after-squat")).rejects.toThrow(
			`the halt at ${REPO} is not a squatter halt (foreign); --accept-shift is the recovery`
		);
	});
});

describe("waive", () => {
	it("says it can't tell yet while the repo's privacy can't be read", async () => {
		const base = chain().snapshot!;
		const meta = { ...(base.kinds.meta as Record<string, unknown>), private: false, visibility: "public" };
		const prod = {
			name: "prod",
			detail: { name: "prod", protection_rules: [{ type: "wait_timer", wait_timer: 30 }] },
			variables: { total_count: 0, variables: [] },
			branchPolicies: { total_count: 0, branch_policies: [] },
			secretCount: 0
		};
		const c = built(
			{
				snapshot: { ...base, format: SNAPSHOT_FORMAT, kinds: { ...base.kinds, meta, environments: [prod] } },
				restoreKinds: { environments: ["prod"] }
			},
			{
				live: async () => {
					throw new Error("boom");
				}
			}
		);
		await expect(c.run("waive", "environments", "prod", "--reason", "kept private")).rejects.toThrow(
			`"prod" under environments is not root-waivable yet: whether ${REPO} is private could not be read (boom). Read again: once that is put right, run the command once more`
		);
		expect(c.saved().waivedItems).toEqual({});
	});
});

describe("status names root's waive", () => {
	it("for what failed and isn't given up, takes no waive of actions:off, and marks what only waits", async () => {
		const base = chain().snapshot!;
		const meta = { ...(base.kinds.meta as Record<string, unknown>), private: false, visibility: "public" };
		const prod = {
			name: "prod",
			detail: { name: "prod", protection_rules: [{ type: "wait_timer", wait_timer: 30 }] },
			variables: { total_count: 0, variables: [] },
			branchPolicies: { total_count: 0, branch_policies: [] },
			secretCount: 0
		};
		const kinds = { ...base.kinds, meta, environments: [prod] };
		const c = built({
			snapshot: { ...base, format: SNAPSHOT_FORMAT, kinds },
			restoreKinds: { environments: ["prod"] },
			restoreFailures: {
				variables: [{ item: "ENV", status: 422 }],
				teams: [{ item: "infra", status: 409 }],
				actions: [{ item: "actions:off", status: 500 }]
			},
			waivedItems: { teams: [{ item: "infra", reason: "gone", by: "root" }] }
		});
		const next = `Next for ${REPO}: `;
		const waive = `sudo gh-broker scrub waive ${REPO}`;
		expect((await c.status()).filter((line) => line.includes("scrub waive"))).toEqual([
			`${next}${waive} variables ENV --reason <text>`,
			`${next}only if the repo is to stay private: ${waive} environments prod --reason <text>`
		]);
	});
});

describe("resume's lines, printed and in manual.md", () => {
	const unproven: Partial<ChainRecord> = { phase: "deleted", newId: null, create: { attempted: AT, confirmed: null } };
	const landed = (what: string): string => `issue #8 landed as #9 (a shift, the ${what}'s landing); offset 1, nextNumber 10`;
	const cleared = (kind: string, offset: number, next: number): string =>
		`resumed ${REPO}: the ${kind} halt is cleared, offset ${offset}, nextNumber ${next}.`;

	it.each([
		["a shift of a transfer back", shift("transfer-back"), landed("transfer-back"), cleared("shift", 1, 10)],
		["a shift with no intent", shift(undefined), landed("action"), cleared("shift", 1, 10)],
		[
			"a deleted issue's number",
			halt("gone", { expected: 8 }),
			"number 8 is held by a deleted issue (410) — accepted shift +1; offset 1, nextNumber 9",
			cleared("gone", 1, 9)
		],
		[
			"a foreign issue",
			halt("foreign", { expected: 8, nodeId: "node-7" }),
			"number 8 is a foreign issue (node node-7) — accepted shift +1; offset 1, nextNumber 9",
			cleared("foreign", 1, 9)
		]
	])("of %s", async (_what, stop, line, said) => {
		const c = built({ halt: stop });
		await expect(c.run("resume", "--accept-shift")).resolves.toBe(0);
		expect(c.manual()).toBe(manualEntry(`${REPO}: ${line}`));
		expect(c.lines).toEqual([said, `lifted ${stop.kind}: why ${stop.kind}`]);
	});

	it("of a squatter halt, which gets no line in manual.md", async () => {
		const c = built({ ...unproven, halt: halt("squat") });
		await expect(c.run("resume", "--after-squat")).resolves.toBe(0);
		expect(c.manual()).toBeUndefined();
		expect(c.lines).toEqual([`resumed ${REPO}: the squatter halt is cleared.`, "lifted squat: why squat"]);
	});

	it("of a batch halt, with one halt left", async () => {
		const c = built({ ...unproven, halt: halt("batch-refused"), haltMore: [halt("squat")] });
		await expect(c.run("resume", "--after-batch")).resolves.toBe(0);
		expect(c.manual()).toBe(manualEntry(`${REPO}: the batch halt(s) lifted (batch-refused); 1 halt(s) remain`));
		expect(c.lines).toEqual([
			`resumed ${REPO}: removed batch-refused; 1 halt(s) remain (the chain stays halted).`,
			"lifted batch-refused (not checked again): why batch-refused",
			`still halted: why squat — sudo gh-broker scrub resume ${REPO} --after-squat`
		]);
	});

	it("of a start over", async () => {
		const c = built({});
		await expect(c.run("resume", "--after-squat")).resolves.toBe(0);
		expect(c.manual()).toBe(
			manualEntry(
				`${REPO}: the recreated repo (id 42) is gone; the chain is back in deleted, with what was recorded about restoring it, its secrets and its onboarding dropped`
			)
		);
		expect(c.lines).toEqual([
			`resumed ${REPO}: the recreated repo (id 42) is gone, so the chain is back in deleted and repo_create starts a new one.`
		]);
	});
});
