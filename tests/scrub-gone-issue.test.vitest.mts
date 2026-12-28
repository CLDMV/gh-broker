/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-gone-issue.test.vitest.mts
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
 * Root's record that an issue is lost (#386 step 9): `scrub resolve --gone --reason`, which searches for the issue
 * first, and what shows the record.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { openMoves } from "../src/scrub/moves.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
import { READ_SET, chainFixture, cleanHarnessDirs, harness } from "./scrub-batch-harness.mts";

afterAll(() => {
	cleanRestoreDirs();
	cleanHarnessDirs();
});

const REPO = "example-org/repo";
const HOLDING = "example-org/holding";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const AT = iso(T0);
const OLD_ID = 11;
const NEW_ID = 42;
const HOLDING_ID = 22;
const OTHER_ID = 33;

type Moved = ChainRecord["movedOut"];
type Listed = { nodeId: string; number: number; from: Array<number | null> };
type Node = { nodeId: string; number: number; repoDatabaseId: number } | undefined;
type Origin = (Listed & { repoDatabaseId: number; createdAt: string }) | undefined;
/** The fields a root record adds to a chain. */
type Recorded = ChainRecord & { lost?: Array<Record<string, unknown>>; confirmed?: Array<Record<string, unknown>> };

const inHolding = (originalNumber: number, createdAt: string = AT) => ({ originalNumber, resolution: "in-holding" as const, createdAt });
const listed = (nodeId: string, ...from: Array<number | null>): Listed => ({
	nodeId,
	number: 12,
	from: from.length > 0 ? from : [OLD_ID]
});
/** A chain before any delete. */
const moving = (movedOut: Moved, over: Partial<ChainRecord> = {}): ChainRecord =>
	chain({
		phase: "moved-out",
		newId: null,
		create: { attempted: null, confirmed: null },
		delete: { attempted: null, confirmed: null },
		movedOut,
		...over
	});
/** A chain whose repo is recreated. */
const created = (movedOut: Moved, over: Partial<ChainRecord> = {}): ChainRecord => chain({ phase: "created", movedOut, ...over });

/** The shared fixture, with no batch approval yet. */
const fixture = (chains: ChainRecord[]): ScrubState => ({ ...scrubFixture(chains), grants: [] });

interface Over {
	chain?: ChainRecord;
	state?: Partial<Record<string, unknown>>;
	node?: (id: string) => Promise<Node>;
	origin?: (id: string) => Promise<Origin>;
	holdingAt?: () => Promise<Listed[]>;
	repoAt?: (fullName: string, repoId: number) => Promise<Listed[]>;
	identity?: () => Promise<{ id: number; fullName: string } | undefined>;
	ownerList?: () => Promise<{ present: boolean; complete: boolean }>;
}

const fitting = async (nodeId: string): Promise<Origin> => ({ ...listed(nodeId), repoDatabaseId: HOLDING_ID, createdAt: AT });

/** Root's `resolve` against one chain. */
function setup(over: Over = {}) {
	const start = over.chain ?? moving({ "node-1": inHolding(4) });
	const h = restoreHarness({ ...fixture([start]), ...over.state } as ScrubState);
	const before = JSON.stringify(h.readState());
	const writeStore = vi.fn((path: string, next: ScrubState, expected: string) => writeScrubFile(path, next, OWNER, { expected }));
	const out: string[] = [];
	const deps = {
		log: (text: string) => out.push(text),
		error: (text: string) => out.push(text),
		now: () => T0 + 1_000,
		readStore: (path: string) => readScrubFile(path),
		writeStore,
		readArchive: (path: string) => readFileSync(path, "utf8"),
		rename: (from: string, to: string) => renameSync(from, to),
		holdingRepoId: async () => HOLDING_ID,
		issueNodeById: over.node ?? (async () => undefined),
		issueOrigin: over.origin ?? fitting,
		holdingIssuesAt: over.holdingAt ?? (async () => []),
		issuesAt: over.repoAt ?? (async () => []),
		identity: over.identity ?? (async () => ({ id: start.newId ?? start.oldId, fullName: REPO })),
		ownerListHas: over.ownerList ?? (async () => ({ present: false, complete: true }))
	};
	const config = { otp: { statePath: join(h.dir, "otp.json") }, scrub: { holdingRepo: HOLDING } } as never;
	const command = (name: string, ...argv: string[]) => scrubCommand(name, argv, config, deps as never);
	const gone = (node = "node-1", ...more: string[]) =>
		command("resolve", REPO, node, "--gone", ...(more.length ? more : ["--reason", "not found"]));
	const stored = () => h.readState().scrubs["scrub-1"]!.chains[0] as Recorded;
	const unchanged = () => {
		expect(writeStore).not.toHaveBeenCalled();
		expect(JSON.stringify(h.readState())).toBe(before);
	};
	return { h, out, command, gone, stored, unchanged };
}

const boom = (message: string) => async (): Promise<never> => {
	throw new Error(message);
};
const where = (repoDatabaseId: number) => async (id: string) => ({ nodeId: id, number: 5, repoDatabaseId });

describe("resolve --adopted --reason, where the issue kept its id", () => {
	it("drops the entry of the move out, so no later call sends the issue back", async () => {
		const left = moving({ "pending:node-9": inHolding(4) }, { transfers: { "node-9": AT } });
		const node = async (id: string) => ({ nodeId: id, number: 5, repoDatabaseId: HOLDING_ID });
		const t = setup({ chain: left, node, holdingAt: async () => [listed("node-9")] });
		await expect(t.command("resolve", REPO, "node-9", "--adopted", "node-9", "--reason", "seen in holding")).resolves.toBe(0);
		expect(Object.keys(t.stored().transfers ?? {})).toEqual([]);
		expect(openMoves(t.stored(), Number.POSITIVE_INFINITY)).toEqual([]);

		const { movedOut, transfers } = t.stored();
		const session = {
			openedAt: AT,
			expiresAt: iso(T0 + 10 * 86_400_000),
			declared: { transfersOut: 5 },
			remaining: { transfersOut: 3 },
			globalShare: 500
		};
		const h = harness({
			chains: [chainFixture({ phase: "snapshotted", sessions: [session], movedOut, ...(transfers ? { transfers } : {}) })]
		});
		vi.mocked(h.github.issueNodeById).mockResolvedValue({ nodeId: "node-9", number: 5, repoDatabaseId: 2 });
		const call = { action: "issue_transfer_out", session: "sess-1", scrubToken: "tok-1" };
		await expect(h.call(call)).resolves.toMatchObject({ transferred: 0, phase: "moved-out" });
		expect(h.github.transferNode).not.toHaveBeenCalled();
	});
});

describe("resolve --gone", () => {
	it("removes an issue that is found nowhere and keeps root's reason", async () => {
		const repoAt = vi.fn(async () => []);
		const holdingAt = vi.fn(async () => []);
		const t = setup({ chain: moving({ "node-1": inHolding(4) }, { maxNumber: 3 }), repoAt, holdingAt });
		await expect(t.gone()).resolves.toBe(0);
		expect(holdingAt).toHaveBeenCalled();
		expect(repoAt).toHaveBeenCalledWith(REPO, OLD_ID, AT);
		expect(t.stored().movedOut).toEqual({});
		expect(t.stored().maxNumber).toBe(4);
		expect(t.stored().lost).toEqual([{ number: 4, node: "node-1", at: iso(T0 + 1_000), reason: "not found", unchecked: [] }]);
		expect(t.h.manual()).toContain(`${REPO}: issue #4 is recorded as lost by root: not found`);
	});

	it("marks a rebuilt issue whose original is gone as rebuilt", async () => {
		const t = setup({ chain: created({ "node-1": { ...inHolding(4), resolution: "rebuilt-pending" } }) });
		await expect(t.gone()).resolves.toBe(0);
		expect(t.stored().movedOut["node-1"]!.resolution).toBe("rebuilt");
		expect(t.stored().lost).toHaveLength(1);
	});

	it("searches only the holding repo between the delete and the recreate", async () => {
		const repoAt = vi.fn(async () => []);
		const t = setup({ chain: moving({ "node-1": inHolding(4) }, { delete: { attempted: AT, confirmed: AT }, phase: "deleted" }), repoAt });
		await expect(t.gone()).resolves.toBe(0);
		expect(repoAt).not.toHaveBeenCalled();
	});

	it("searches only the holding repo once the recreated repo is shown gone, and drops the unanswered claim", async () => {
		const repoAt = vi.fn(async () => []);
		const claim = { number: 4, intent: "transfer-back" as const, at: iso(T0 - 11 * 60_000) };
		const t = setup({ chain: created({ "node-1": inHolding(4) }, { claim, nextNumber: 4 }), repoAt, identity: async () => undefined });
		await expect(t.gone()).resolves.toBe(0);
		expect(repoAt).not.toHaveBeenCalled();
		expect(t.stored().claim).toBeNull();
	});

	it("is refused when the recreated repo answers 404 and the owner's list still has it", async () => {
		const t = setup({
			chain: created({ "node-1": inHolding(4) }),
			identity: async () => undefined,
			ownerList: async () => ({ present: true, complete: true })
		});
		await expect(t.gone()).rejects.toThrow(/still in the owner's repo list/);
		t.unchanged();
	});

	it("is refused while a move of the issue is open, with no claim left", async () => {
		const t = setup({ chain: created({ "node-1": inHolding(4) }, { transfers: { "node-1": AT }, nextNumber: 4 }) });
		await expect(t.gone()).rejects.toThrow(/issue #4 is being moved.*can still arrive/);
		t.unchanged();
	});

	it("records it once the repo the open move goes into is shown gone, and drops the entry", async () => {
		const t = setup({
			chain: created({ "node-1": inHolding(4) }, { transfers: { "node-1": AT }, nextNumber: 4 }),
			identity: async () => undefined
		});
		await expect(t.gone()).resolves.toBe(0);
		expect(Object.keys(t.stored().transfers ?? {})).toEqual([]);
	});

	it("accepts one of two records of a second when one issue could be either", async () => {
		const t = setup({
			chain: moving({ "node-1": inHolding(4), "node-2": inHolding(5) }),
			holdingAt: async () => [listed("node-99")]
		});
		await expect(t.gone()).resolves.toBe(0);
		expect(t.out.join("\n")).toMatch(/may be another record.s issue.*node node-99/s);
	});

	it("keeps what turned up with the record, for the command's output and the delete's approval", async () => {
		const t = setup({
			chain: moving({ "node-1": inHolding(4), "node-2": inHolding(5) }),
			holdingAt: async () => [listed("node-99")]
		});
		await expect(t.gone()).resolves.toBe(0);
		expect(t.out.join("\n")).toMatch(/not checked.*may be another record.s issue.*node node-99/s);
		const h = harness({ chains: [chainFixture({ movedOut: {}, lost: t.stored().lost })] });
		const result = (await h.call({
			action: "reserve",
			kind: "delete",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1"
		})) as { summary: string[] };
		expect(result.summary.join("\n")).toMatch(/#4 written off as lost: "not found" \(not checked: .*node node-99/s);
	});

	it("is refused while a rebuild holds a claim on the number without an answer", async () => {
		const record = { ...inHolding(4), resolution: "rebuilt-pending" as const };
		const claim = { number: 4, intent: "rebuild" as const, at: AT };
		const t = setup({ chain: created({ "node-1": record }, { claim, nextNumber: 4 }) });
		await expect(t.gone()).rejects.toThrow(/claimed.*no answer.*run this again after 2026-\S+/);
		t.unchanged();
	});

	// An earlier version saved the claim alone, with no entry for the move. No time closes it.
	it.each<[string, string]>([
		["a transfer back just claimed its number", AT],
		["a transfer back claimed its number long ago", iso(T0 - 11 * 60_000)]
	])("is refused where %s and got no answer", async (_name, at) => {
		const claim = { number: 4, intent: "transfer-back" as const, at };
		const t = setup({ chain: created({ "node-1": inHolding(4) }, { claim, nextNumber: 4 }) });
		await expect(t.gone()).rejects.toThrow(/issue #4 is being moved.*can still arrive.*retire the chain/);
		t.unchanged();
	});

	it.each<[string, Over]>([
		[
			"a pending record whose issue never left",
			{
				chain: moving({ "node-1": inHolding(4), "pending:node-2": inHolding(5) }),
				node: async (id) => (id === "node-2" ? { nodeId: id, number: 5, repoDatabaseId: OLD_ID } : undefined)
			}
		],
		[
			"a record without a creation time",
			{ chain: moving({ "node-1": inHolding(4), "node-2": { originalNumber: 5, resolution: "in-holding" } }) }
		]
	])("doesn't count %s as missing", async (_name, over) => {
		const t = setup({ ...over, holdingAt: async () => [listed("node-99")] });
		await expect(t.gone()).rejects.toThrow(/may not be gone.*node-99/);
		t.unchanged();
	});

	it("names only retire for an abort without an answer once the delete is confirmed", async () => {
		const t = setup({ chain: created({ "node-1": inHolding(4) }, { retry: ["node-1"] }) });
		await expect(t.gone()).rejects.toThrow(/can still arrive — nothing was changed\. To go on, retire the chain/);
		t.unchanged();
	});

	it("points to holding_delete for a rebuilt issue whose original this scrub archived", async () => {
		const t = setup({ chain: created({ "node-1": { ...inHolding(4), resolution: "rebuilt-pending" } }) });
		const archived = {
			originalNumber: 4,
			nodeId: "node-1",
			title: "t",
			body: "b",
			state: "open",
			createdAt: AT,
			closedAt: null,
			labels: [],
			comments: [],
			archivedAt: AT
		};
		t.h.store.appendArchive(REPO, archived, { scrubId: "scrub-1", oldId: OLD_ID });
		await expect(t.gone()).rejects.toThrow(/archive holds.*holding_delete/);
		t.unchanged();
	});

	it("doesn't count an archive entry made for a move back as the original's", async () => {
		const t = setup({ chain: created({ "node-1": { ...inHolding(4), resolution: "rebuilt-pending" } }) });
		const movedBack = {
			originalNumber: 4,
			nodeId: "node-1",
			title: "t",
			body: "b",
			state: "open",
			createdAt: AT,
			closedAt: null,
			labels: [],
			comments: [],
			archivedAt: AT,
			movedBack: true
		};
		t.h.store.appendArchive(REPO, movedBack, { scrubId: "scrub-1", oldId: OLD_ID });
		await expect(t.gone()).resolves.toBe(0);
		expect(t.stored().movedOut["node-1"]?.resolution).toBe("rebuilt");
	});

	it.each<[string, Over, string, RegExp]>([
		["the issue is in the holding repo", { node: where(HOLDING_ID) }, "node-1", /still issue #5 in the holding repo, so it is not gone/],
		["the issue is back in the old repo", { node: where(OLD_ID) }, "node-1", /issue #5 in example-org\/repo: it is back, not gone/],
		[
			"the issue is in the recreated repo",
			{ chain: created({ "node-1": inHolding(4) }), node: where(NEW_ID) },
			"node-1",
			/in the recreated repo, so it is not gone/
		],
		[
			"the issue is in a third repo",
			{ node: where(OTHER_ID) },
			"node-1",
			/another repo \(id 33\), so it is not gone.*holding.*new id.*retire/
		],
		["the node read fails", { node: boom("read down") }, "node-1", /could not read node node-1 \(read down\)/],
		[
			"the holding repo holds an issue that could be it",
			{ holdingAt: async () => [listed("node-99")] },
			"node-1",
			/may not be gone.*#12 https:\/\/github\.com\/example-org\/holding\/issues\/12 \(node node-99/
		],
		[
			"an issue of that second has a hidden source",
			{ holdingAt: async () => [listed("node-99", null)] },
			"node-1",
			/may not be gone.*node-99.*source GitHub hides/
		],
		[
			"the old repo holds an issue that came from holding",
			{ repoAt: async () => [listed("node-99", HOLDING_ID)] },
			"node-1",
			/may not be gone.*#12 https:\/\/github\.com\/example-org\/repo\/issues\/12/
		],
		["the holding search fails", { holdingAt: boom("list down") }, "node-1", /could not list the holding issues.*list down/],
		["the repo search fails", { repoAt: boom("list down") }, "node-1", /could not list the issues of example-org\/repo.*list down/],
		[
			"the original can't be searched and its delete isn't confirmed",
			{ chain: moving({ "node-1": inHolding(4) }, { delete: { attempted: AT, confirmed: null } }), repoAt: boom("not found") },
			"node-1",
			/Reserve the delete first, which confirms it/
		],
		[
			"the record has no creation time",
			{ chain: moving({ "node-1": { originalNumber: 4, resolution: "in-holding" } }) },
			"node-1",
			/no creation time/
		],
		[
			"a transfer out got no answer",
			{ chain: moving({ "pending:node-1": inHolding(4) }) },
			"node-1",
			/got no answer.*can still arrive.*--adopted/
		],
		[
			"a transfer back got no answer",
			{ chain: moving({ "node-1": inHolding(4) }, { retry: ["node-1"] }) },
			"node-1",
			/got no answer.*can still arrive.*abort/
		],
		["there is no such record", {}, "node-5", /no record of issue node node-5/],
		[
			"the issue is already back",
			{ chain: created({ "node-1": { ...inHolding(4), resolution: "transferred-back" } }) },
			"node-1",
			/no record/
		]
	])("is refused when %s", async (_name, over, node, why) => {
		const t = setup(over);
		await expect(t.gone(node)).rejects.toThrow(why);
		t.unchanged();
	});

	it.each<[string, string[], RegExp]>([
		["no reason", ["--gone"], /--gone needs --reason/],
		["an empty reason", ["--gone", "--reason", " "], /--reason needs a value/],
		["a reason over the cap", ["--gone", "--reason", "x".repeat(301)], /at most 300 characters/],
		["another outcome", ["--gone", "--not-transferred", "--reason", "r"], /give one outcome/],
		["a reason for --not-transferred", ["--not-transferred", "--reason", "r"], /takes no --reason/]
	])("takes no %s", async (_name, argv, why) => {
		const t = setup();
		await expect(t.command("resolve", REPO, "node-1", ...argv)).rejects.toThrow(why);
		t.unchanged();
	});
});

describe("a lost issue and the delete's approvals", () => {
	it("voids a delete reservation that waits for its code", async () => {
		const reservation = {
			id: "res-1",
			kind: "delete",
			owner: "example-org",
			repo: "repo",
			repoId: OLD_ID,
			agent: "repo",
			connectionId: "c1",
			session: "sess-1",
			tokenHash: scrubFixture([]).scrubs["scrub-1"]!.tokenHash,
			createdAt: AT,
			expiresAt: iso(T0 + 900_000),
			destructionSet: READ_SET(),
			issueCount: 0,
			npmProvenance: false
		};
		const t = setup({ state: { reservation } });
		await expect(t.gone()).resolves.toBe(0);
		expect(t.h.readState().reservation).toBeNull();
	});
});

describe("retire and resume after a root record", () => {
	it("leaves an issue recorded as lost out of what retire lists", async () => {
		const t = setup({ chain: moving({ "node-1": inHolding(4), "node-2": inHolding(5) }) });
		await expect(t.gone()).resolves.toBe(0);
		await t.command("retire", REPO);
		expect(t.out).toContain("- Recorded as in the holding repo, and nothing will move them back (1): #5");
	});

	it("names --gone for an issue whose transfer back got no answer", async () => {
		const claim = { number: 4, intent: "transfer-back" as const, at: AT };
		const t = setup({ chain: created({ "node-1": inHolding(4) }, { claim, nextNumber: 4 }), identity: async () => undefined });
		await expect(t.command("resume", REPO, "--after-squat")).rejects.toThrow(
			/if it was deleted, run "sudo gh-broker scrub resolve example-org\/repo node-1 --gone --reason <text>" and then this again.*another repo.*into the holding repo.*retire the chain: sudo gh-broker scrub retire example-org\/repo$/
		);
		t.unchanged();
	});
});

const LOST = { number: 4, node: "node-4", at: AT, reason: "not found", unchecked: [] };
const LINE = '#4 written off as lost: "not found"';

describe("what else shows a root record", () => {
	const records = { lost: [LOST] };

	it("counts them in a further session's approval text", async () => {
		const h = restoreHarness(fixture([chain({ ...(records as Partial<ChainRecord>), phase: "walked", sessions: [] })]), {
			identity: async () => ({ id: NEW_ID, fullName: REPO }),
			destructionSet: async () => READ_SET()
		});
		Object.assign(h.service, { repoIds: () => ({ holdingId: HOLDING_ID, protectedIds: new Set<number>() }) });
		const out = (await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			scrubId: "scrub-1",
			session: "sess-2",
			budgets: { settings: 1 },
			continuation: true
		})) as { summary: string[] };
		expect(out.summary.join("\n")).toContain("(1 written off)");
	});

	it("gives them in session_status", async () => {
		const h = restoreHarness(fixture([chain(records as Partial<ChainRecord>)]));
		const out = JSON.stringify(await h.call({ action: "session_status" }));
		expect(out).toContain("#4 written off as lost");
	});

	it("gives them in finish's result", async () => {
		const done = chain({
			...(records as Partial<ChainRecord>),
			phase: "actions-on",
			snapshot: { ...chain().snapshot!, kinds: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } },
			secretAccess: { at: AT, done: [] },
			onboarding: { workflow: "org-onboarding.yml", repo: "example-org/tools", runId: 5, bound: true, dispatchedAt: AT }
		});
		const h = restoreHarness(fixture([done]));
		await expect(h.call({ action: "finish" })).resolves.toMatchObject({ phase: "finished", root: { records: [LINE] } });
	});

	it("names --gone beside retire when a rebuilt issue's original is gone and was never archived", async () => {
		const h = restoreHarness(fixture([created({ "node-1": { ...inHolding(4), resolution: "rebuilt-pending" } })]), {
			issueNodeById: async () => undefined
		});
		Object.assign(h.service, { repoIds: () => ({ holdingId: HOLDING_ID, protectedIds: new Set<number>() }) });
		await expect(h.call({ action: "holding_delete", node: "node-1" })).rejects.toThrow(
			/has to be retired, or, if the issue is lost, have root record that: sudo gh-broker scrub resolve example-org\/repo node-1 --gone --reason <text>/
		);
	});
});
