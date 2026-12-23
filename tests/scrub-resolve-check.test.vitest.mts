/**
 * `scrub resolve` asks GitHub before it settles a pending transfer record (#393): --adopted
 * needs an issue node in the holding repo that came from the chain's old repo (the
 * daemon's own adoption proof), --not-transferred needs the source issue still in the old
 * repo by repo id. A read that fails or settles nothing refuses and the store stays as it was.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-resolve-check-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const CREATED = new Date(T0).toISOString();
const REPO = "example-org/repo";
const OLD_ID = 11;
const HOLDING_ID = 22;
let n = 0;

const chain = (): Record<string, unknown> => ({
	oldId: OLD_ID,
	oldName: REPO,
	newId: null,
	maxNumber: 7,
	agent: "repo",
	phase: "moved-out",
	nextNumber: 1,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [],
	snapshot: null,
	destructionSet: {},
	npmAck: null,
	delete: { attempted: null, confirmed: null },
	create: { attempted: null, confirmed: null },
	movedOut: { "pending:node-9": { originalNumber: 4, resolution: "in-holding", createdAt: CREATED } },
	rebuilt: {},
	placeholders: [],
	restoreKinds: {},
	stepsAccepted: [],
	claim: null
});

const state = (): ScrubState =>
	({
		...emptyScrubState(T0),
		scrubs: {
			"scrub-1": {
				scrubId: "scrub-1",
				tokenHash: hashToken("tok-1"),
				holdingLock: { scrubId: "scrub-1", acquiredAt: CREATED },
				chains: [chain()]
			}
		},
		grants: []
	}) as unknown as ScrubState;

type Node = { nodeId: string; number: number; repoDatabaseId: number } | undefined;

function setup(over: {
	holding?: () => Promise<number | undefined>;
	node?: (id: string) => Promise<Node>;
	found?: () => Promise<{ nodeId: string; number: number } | undefined>;
}) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	writeScrubFile(statePath, state(), OWNER);
	const before = readFileSync(statePath, "utf8");
	const config = { otp: { statePath: join(dir, "otp-state.json") } } as never;
	const d = {
		log: () => {},
		error: () => {},
		now: () => T0,
		readStore: (p: string) => readScrubFile(p),
		writeStore: vi.fn((p: string, s: ScrubState, expected: string) => writeScrubFile(p, s, OWNER, { expected })),
		rename: (a: string, b: string) => renameSync(a, b),
		readArchive: () => "",
		holdingRepoId: over.holding ?? (async () => HOLDING_ID),
		issueNodeById: over.node ?? (async (id: string) => ({ nodeId: id, number: 1, repoDatabaseId: HOLDING_ID })),
		findTransferredIssue: over.found ?? (async () => ({ nodeId: "node-77", number: 1 }))
	};
	const run = (...argv: string[]) => scrubCommand("resolve", [REPO, "node-9", ...argv], config, d as never);
	return {
		d,
		run,
		after: () => readFileSync(statePath, "utf8"),
		before,
		read: () => readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains[0]!
	};
}

describe("resolve --adopted checks the node first", () => {
	it("stores a node that is a holding issue from the old repo", async () => {
		const t = setup({});
		await expect(t.run("--adopted", "node-77")).resolves.toBe(0);
		expect(t.read().movedOut["node-77"]).toEqual({ originalNumber: 4, resolution: "in-holding", createdAt: CREATED });
		expect(t.read().movedOut["pending:node-9"]).toBeUndefined();
	});

	it.each([
		["the node does not resolve", { node: async () => undefined }, /not an issue GitHub can find/],
		[
			"the node is in another repo",
			{ node: async (id: string) => ({ nodeId: id, number: 1, repoDatabaseId: 99 }) },
			/not in the holding repo/
		],
		[
			"the node read fails",
			{
				node: async () => {
					throw new Error("outcome unknown");
				}
			},
			/could not read node node-77/
		],
		["the holding repo does not resolve", { holding: async () => undefined }, /does not resolve/],
		[
			"the holding read fails",
			{
				holding: async () => {
					throw new Error("503");
				}
			},
			/could not read the holding repo/
		],
		["no holding issue came from the old repo", { found: async () => undefined }, /not the holding issue that came from/],
		[
			"another holding issue is the one that came over",
			{ found: async () => ({ nodeId: "node-other", number: 2 }) },
			/not the holding issue that came from/
		],
		[
			"the origin search fails",
			{
				found: async () => {
					throw new Error("ambiguous");
				}
			},
			/could not search holding/
		]
	])("refuses when %s, and changes nothing", async (_name, over, message) => {
		const t = setup(over as never);
		await expect(t.run("--adopted", "node-77")).rejects.toThrow(message);
		expect(t.d.writeStore).not.toHaveBeenCalled();
		expect(t.after()).toBe(t.before);
	});
});

describe("resolve --not-transferred checks the source issue first", () => {
	it("drops the record when the issue is still in the old repo as the recorded number", async () => {
		const t = setup({ node: async (id) => ({ nodeId: id, number: 4, repoDatabaseId: OLD_ID }) });
		await expect(t.run("--not-transferred")).resolves.toBe(0);
		expect(t.read().movedOut).toEqual({});
	});

	it.each([
		["the issue moved to holding", { node: async (id: string) => ({ nodeId: id, number: 4, repoDatabaseId: HOLDING_ID }) }, /it did move/],
		["the node does not resolve", { node: async () => undefined }, /not shown to still be in/],
		[
			"the number is not the recorded one",
			{ node: async (id: string) => ({ nodeId: id, number: 5, repoDatabaseId: OLD_ID }) },
			/not the recorded #4/
		],
		[
			"the read fails",
			{
				node: async () => {
					throw new Error("503");
				}
			},
			/could not read node node-9/
		]
	])("refuses when %s, and changes nothing", async (_name, over, message) => {
		const t = setup(over as never);
		await expect(t.run("--not-transferred")).rejects.toThrow(message);
		expect(t.d.writeStore).not.toHaveBeenCalled();
		expect(t.after()).toBe(t.before);
	});
});
