/**
 * `scrub resolve` asks GitHub before it settles a pending transfer record (#393): --adopted
 * needs an issue on holding whose own transfer event names the chain's old repo and whose
 * creation time is the record's, with no other unrecorded holding issue that fits as well;
 * --not-transferred needs the source issue still in the old repo by repo id. A read that
 * fails or settles nothing refuses and the store stays as it was.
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
const OTHER_ID = 33;
let n = 0;

type Moved = Record<string, { originalNumber: number; resolution: string; createdAt?: string }>;

const chain = (phase: string, movedOut: Moved): Record<string, unknown> => ({
	oldId: OLD_ID,
	oldName: REPO,
	newId: null,
	maxNumber: 7,
	agent: "repo",
	phase,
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
	movedOut,
	rebuilt: {},
	placeholders: [],
	restoreKinds: {},
	stepsAccepted: [],
	claim: null
});

type Node = { nodeId: string; number: number; repoDatabaseId: number } | undefined;
type Origin = { nodeId: string; number: number; repoDatabaseId: number; createdAt: string; from: Array<number | null> } | undefined;

const fitting = async (id: string): Promise<Origin> => ({
	nodeId: id,
	number: 1,
	repoDatabaseId: HOLDING_ID,
	createdAt: CREATED,
	from: [OLD_ID]
});

function setup(over: {
	pending?: Moved[string];
	live?: Moved;
	retired?: Moved;
	holding?: () => Promise<number | undefined>;
	node?: (id: string) => Promise<Node>;
	origin?: (id: string) => Promise<Origin>;
	at?: () => Promise<string[]>;
}) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	const pending = over.pending ?? { originalNumber: 4, resolution: "in-holding", createdAt: CREATED };
	const chains = [chain("moved-out", { "pending:node-9": pending, ...(over.live ?? {}) })];
	if (over.retired) chains.unshift(chain("aborted", over.retired));
	const state = {
		...emptyScrubState(T0),
		scrubs: {
			"scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: { scrubId: "scrub-1", acquiredAt: CREATED }, chains }
		},
		grants: []
	} as unknown as ScrubState;
	writeScrubFile(statePath, state, OWNER);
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
		issueNodeById: over.node ?? (async () => undefined),
		issueOrigin: over.origin ?? fitting,
		holdingIssuesAt: over.at ?? (async () => [])
	};
	const run = (...argv: string[]) => scrubCommand("resolve", [REPO, "node-9", ...argv], config, d as never);
	const read = () => readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains.find((c) => c.phase === "moved-out")!;
	return { d, run, read, after: () => readFileSync(statePath, "utf8"), before };
}

const refuses = async (t: ReturnType<typeof setup>, argv: string[], message: RegExp) => {
	await expect(t.run(...argv)).rejects.toThrow(message);
	expect(t.d.writeStore).not.toHaveBeenCalled();
	expect(t.after()).toBe(t.before);
};

const boom = (msg: string) => async (): Promise<never> => {
	throw new Error(msg);
};

describe("resolve --adopted checks the named node itself", () => {
	it("stores a node that is a holding issue from the old repo with the recorded creation time", async () => {
		const t = setup({});
		await expect(t.run("--adopted", "node-77")).resolves.toBe(0);
		expect(t.read().movedOut["node-77"]).toEqual({ originalNumber: 4, resolution: "in-holding", createdAt: CREATED });
		expect(t.read().movedOut["pending:node-9"]).toBeUndefined();
	});

	it("settles when two holding issues share the second and the other is already recorded, even in a retired chain", async () => {
		const t = setup({
			retired: { "node-88": { originalNumber: 2, resolution: "in-holding", createdAt: CREATED } },
			at: async () => ["node-77", "node-88"]
		});
		await expect(t.run("--adopted", "node-77")).resolves.toBe(0);
	});

	it("does not mind holding issues from another repo at that second, however many holding has", async () => {
		const t = setup({
			at: async () => ["node-77", "node-66"],
			origin: async (id) => (id === "node-66" ? { ...(await fitting(id))!, from: [OTHER_ID] } : fitting(id))
		});
		await expect(t.run("--adopted", "node-77")).resolves.toBe(0);
	});

	it.each([
		["a record with no creation time", { pending: { originalNumber: 4, resolution: "in-holding" } }, /holds no creation time/],
		["a node this chain already records", { live: { "node-77": { originalNumber: 2, resolution: "in-holding" } } }, /already recorded/],
		["a node a retired chain records", { retired: { "node-77": { originalNumber: 2, resolution: "in-holding" } } }, /already recorded/],
		[
			"another pending record of the same repo and second in a retired chain",
			{ retired: { "pending:node-5": { originalNumber: 2, resolution: "in-holding", createdAt: CREATED } } },
			/another pending record \(pending:node-5\)/
		],
		[
			"another unrecorded holding issue that fits as well",
			{ at: async () => ["node-77", "node-88"] },
			/node-88 is unrecorded and fits as well as node-77/
		],
		[
			"the source issue still in the old repo",
			{ node: async (id: string) => ({ nodeId: id, number: 4, repoDatabaseId: OLD_ID }) },
			/did not transfer/
		],
		[
			"the source issue in a third repo",
			{ node: async (id: string) => ({ nodeId: id, number: 4, repoDatabaseId: OTHER_ID }) },
			/neither .* nor holding/
		],
		[
			"the source node itself sitting in holding under another id",
			{ node: async (id: string) => ({ nodeId: id, number: 4, repoDatabaseId: HOLDING_ID }) },
			/transfer kept its id/
		],
		["the node does not resolve", { origin: async () => undefined }, /not an issue GitHub can find/],
		[
			"the node is in another repo",
			{ origin: async (id: string) => ({ ...(await fitting(id))!, repoDatabaseId: OTHER_ID }) },
			/not in the holding repo/
		],
		[
			"the node was created at another time",
			{ origin: async (id: string) => ({ ...(await fitting(id))!, createdAt: "2026-12-01T12:00:01Z" }) },
			/not at the recorded/
		],
		[
			"the node has no transfer from the old repo",
			{ origin: async (id: string) => ({ ...(await fitting(id))!, from: [OTHER_ID] }) },
			/no transfer from/
		],
		[
			"GitHub hides the transfer's source",
			{ origin: async (id: string) => ({ ...(await fitting(id))!, from: [null] }) },
			/hides the source/
		],
		["the node read fails", { origin: boom("outcome unknown") }, /could not read node node-77/],
		["the source read fails", { node: boom("503") }, /could not read node node-9/],
		["the holding repo does not resolve", { holding: async () => undefined }, /does not resolve/],
		["the holding read fails", { holding: boom("503") }, /could not read the holding repo/],
		["the same-second search fails", { at: boom("incomplete") }, /could not search the holding issues/],
		[
			"a same-second candidate cannot be read",
			{ at: async () => ["node-77", "node-88"], origin: async (id: string) => (id === "node-88" ? boom("503")() : fitting(id)) },
			/could not read node node-88/
		]
	])("refuses %s, and changes nothing", async (_name, over, message) => {
		await refuses(setup(over as never), ["--adopted", "node-77"], message);
	});
});

describe("resolve --not-transferred checks the source issue first", () => {
	const inOld = async (id: string): Promise<Node> => ({ nodeId: id, number: 4, repoDatabaseId: OLD_ID });

	it("drops the record when the issue is still in the old repo as the recorded number", async () => {
		const t = setup({ node: inOld });
		await expect(t.run("--not-transferred")).resolves.toBe(0);
		expect(t.read().movedOut).toEqual({});
	});

	it.each([
		[
			"the issue moved to holding",
			{ node: async (id: string) => ({ nodeId: id, number: 4, repoDatabaseId: HOLDING_ID }) },
			/\(the holding repo\): it did move/
		],
		[
			"the issue is in a third repo",
			{ node: async (id: string) => ({ nodeId: id, number: 4, repoDatabaseId: OTHER_ID }) },
			/repo id 33, neither example-org\/repo .* nor holding/
		],
		["the node does not resolve", { node: async () => undefined }, /not shown to still be in/],
		[
			"the number is not the recorded one",
			{ node: async (id: string) => ({ nodeId: id, number: 5, repoDatabaseId: OLD_ID }) },
			/not the recorded #4/
		],
		["the read fails", { node: boom("503") }, /could not read node node-9/]
	])("refuses when %s, and changes nothing", async (_name, over, message) => {
		await refuses(setup(over as never), ["--not-transferred"], message);
	});
});
