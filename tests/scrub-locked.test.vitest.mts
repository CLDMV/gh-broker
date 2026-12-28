/**
 * A locked issue is unlocked to be moved and locked again where it ends up (#517).
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { scrubGithub, type ScrubGithub } from "../src/scrub/github.ts";
import {
	hashToken,
	landedDebts,
	lockDue,
	lockOf,
	lockWrites,
	owedLock,
	owing,
	paid,
	recordedForDelete
} from "../src/scrub/reservations.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const HOLDING = "example-org/holding";
const HOLDING_ID = 22;
const AT = iso(T0);
const RESOLVED = { reason: "resolved" as const };

type Moved = ChainRecord["movedOut"];
type Node = { nodeId: string; number: number; repoDatabaseId: number; lock?: { reason: "resolved" | "spam" | null } };

const inHolding = (originalNumber: number) => ({ originalNumber, resolution: "in-holding" as const, createdAt: AT });
const landed = (originalNumber: number, resolution: "transferred-back" | "rebuilt-pending" | "rebuilt" = "transferred-back") => ({
	originalNumber,
	resolution,
	landedNumber: originalNumber
});
/** A chain before any delete. */
const before = (phase: "snapshotted" | "moved-out", movedOut: Moved, over: Partial<ChainRecord> = {}): ChainRecord =>
	chain({
		phase,
		newId: null,
		create: { attempted: null, confirmed: null },
		delete: { attempted: null, confirmed: null },
		movedOut,
		...over
	});

function setup(start: ChainRecord, gh: Partial<ScrubGithub> = {}) {
	const h = restoreHarness(scrubFixture([start]), {
		identity: vi.fn(async () => ({ id: start.newId ?? start.oldId, fullName: REPO, private: true })),
		holdingMarker: vi.fn(async () => ({ sha: "m1", content: { scrubId: "scrub-1", tokenHash: hashToken("tok-1") } })),
		...gh
	});
	// The harness names no repo ids, and a move reads which repo an issue is in.
	Object.assign(h.service, { repoIds: () => ({ holdingId: HOLDING_ID }) });
	const act = (action: string, more: Record<string, unknown> = {}) => h.call(actionArgs({ action, ...more }));
	const stored = () => h.readState().scrubs["scrub-1"]!.chains[0]!;
	return { h, act, stored, lock: vi.mocked(h.github.lockIssue), unlock: vi.mocked(h.github.unlockIssue) };
}

const order = (fn: unknown): number => vi.mocked(fn as () => void).mock.invocationCallOrder[0]!;
const lockedNode = { nodeId: "node-1", repoId: 11, createdAt: AT, lock: RESOLVED };

/** `issue_transfer_out` of the one, locked, issue. */
function movingOut(gh: Partial<ScrubGithub> = {}) {
	const allIssues = vi.fn().mockResolvedValueOnce({ count: 1, lowest: 1 }).mockResolvedValue({ count: 0, lowest: undefined });
	return setup(before("snapshotted", {}), {
		allIssues,
		issueNode: vi.fn(async () => lockedNode),
		issueNodeById: vi.fn(async (): Promise<Node> => ({ nodeId: "node-1", number: 1, repoDatabaseId: 11 })),
		...gh
	});
}

/** A move back of issue 1, locked in the holding repo: `abort` before the delete, `issue_transfer_back` after it. */
function movingBack(action: "abort" | "issue_transfer_back", gh: Partial<ScrubGithub> = {}) {
	const start =
		action === "abort"
			? before("moved-out", { "node-1": inHolding(1) })
			: chain({ phase: "created", movedOut: { "node-1": inHolding(1) }, nextNumber: 1 });
	const node: Node = { nodeId: "node-1", number: 12, repoDatabaseId: HOLDING_ID, lock: RESOLVED };
	const landing = action === "abort" ? 31 : 1;
	const t = setup(start, {
		issueNodeById: vi.fn(async () => node),
		transferNode: vi.fn(async () => ({ number: landing, fullName: REPO, nodeId: "node-back" })),
		...gh
	});
	return { ...t, landing };
}

describe("a locked issue on its way out", () => {
	it("is unlocked before it is sent, and isn't locked in the holding repo", async () => {
		const t = movingOut();
		await t.act("issue_transfer_out");
		expect(t.unlock).toHaveBeenCalledWith(REPO, 1);
		expect(order(t.unlock)).toBeLessThan(order(t.h.github.transferIssueToHolding));
		expect(t.lock).not.toHaveBeenCalled();
		expect(t.stored().unlocked).toEqual({ "1": RESOLVED });
	});

	it("has what it is owed saved with the move's entry, before the unlock", async () => {
		const seen: unknown[] = [];
		const t = movingOut({
			unlockIssue: vi.fn(async () => {
				const c = t.stored();
				seen.push(c.unlocked, c.transfers && Object.keys(c.transfers), Object.keys(c.movedOut));
			})
		});
		const writes = vi.spyOn(t.h.store, "write");
		await t.act("issue_transfer_out");
		expect(seen).toEqual([{ "1": RESOLVED }, ["node-1"], ["pending:node-1"]]);
		// The first save that records the move already holds it.
		const recorded = writes.mock.calls.map(([state]) => state.scrubs["scrub-1"]!.chains[0]!).find((c) => c.movedOut["pending:node-1"]);
		expect(recorded?.unlocked).toEqual({ "1": RESOLVED });
	});

	it("takes its two write slots before the record is saved, and none after it", async () => {
		const t = movingBack("abort");
		const taken: string[] = [];
		const service = t.h.service as unknown as { pacer: { acquire: () => Promise<void> } };
		service.pacer = { acquire: async () => void taken.push(t.stored().transfers ? "after" : "before") };
		await t.act("abort");
		// The third is the lock put back.
		expect(taken.slice(0, 2)).toEqual(["before", "before"]);
		expect(taken).toHaveLength(3);
	});

	// The node read's slot, the unlock's and the transfer's.
	it("takes all its slots before a first move out is recorded, and none after", async () => {
		const t = movingOut();
		const recorded: number[] = [];
		const service = t.h.service as unknown as { pacer: { acquire: () => Promise<void> } };
		service.pacer = { acquire: async () => void recorded.push(Object.keys(t.stored().movedOut).length) };
		await t.act("issue_transfer_out");
		expect(recorded).toEqual([0, 0, 0]);
	});

	it("keeps what it is owed when the entry of an unsent move is taken back", async () => {
		const t = movingBack("abort", {
			unlockIssue: vi.fn(async () => {
				throw Object.assign(new Error("no unlock"), { status: 422 });
			})
		});
		await expect(t.act("abort")).rejects.toThrow(/no unlock/);
		expect(t.stored().transfers).toBeUndefined();
		expect(t.stored().unlocked).toEqual({ "1": RESOLVED });
	});

	it("is locked again at once when GitHub refuses the transfer", async () => {
		const t = movingOut({
			transferIssueToHolding: vi.fn(async () => {
				throw Object.assign(new Error("refused"), { status: 422 });
			})
		});
		await expect(t.act("issue_transfer_out")).rejects.toThrow(/refused/);
		expect(t.lock).toHaveBeenCalledWith(REPO, 1, "resolved");
		expect(t.stored().unlocked).toBeUndefined();
	});

	it("isn't sent when the unlock fails, and is left locked", async () => {
		const t = movingOut({
			unlockIssue: vi.fn(async () => {
				throw Object.assign(new Error("no unlock"), { status: 422 });
			})
		});
		await expect(t.act("issue_transfer_out")).rejects.toThrow(/no unlock/);
		expect(t.h.github.transferIssueToHolding).not.toHaveBeenCalled();
		expect(t.stored().movedOut).toEqual({});
		expect(t.stored().unlocked).toBeUndefined();
	});

	it("is owed its lock while the transfer has no answer, and isn't locked", async () => {
		const t = movingOut({
			transferIssueToHolding: vi.fn(async () => {
				throw new Error("timed out");
			})
		});
		await expect(t.act("issue_transfer_out")).rejects.toThrow(/hasn't confirmed/);
		expect(t.lock).not.toHaveBeenCalled();
		expect(t.stored().unlocked).toEqual({ "1": RESOLVED });
	});

	it.each(["issue_transfer_out", "abort"])(
		"isn't unlocked or sent by %s where the reason is one the broker doesn't know",
		async (action) => {
			const lock = { reason: null, unknown: true as const };
			const t =
				action === "abort"
					? movingBack("abort", { issueNodeById: vi.fn(async () => ({ nodeId: "node-1", number: 12, repoDatabaseId: HOLDING_ID, lock })) })
					: movingOut({ issueNode: vi.fn(async () => ({ ...lockedNode, lock })) });
			await expect(t.act(action)).rejects.toThrow(/reason this broker doesn't know.*by hand/);
			expect(t.unlock).not.toHaveBeenCalled();
			expect(t.h.github.transferNode).not.toHaveBeenCalled();
			expect(t.h.github.transferIssueToHolding).not.toHaveBeenCalled();
		}
	);

	it("isn't unlocked where GitHub shows it in another repo", async () => {
		const t = movingBack("abort", {
			issueNodeById: vi.fn(async (): Promise<Node> => ({ nodeId: "node-1", number: 5, repoDatabaseId: 33, lock: RESOLVED }))
		});
		await expect(t.act("abort")).rejects.toThrow();
		expect(t.unlock).not.toHaveBeenCalled();
		expect(t.h.github.transferNode).not.toHaveBeenCalled();
	});
});

describe.each(["abort", "issue_transfer_back"] as const)("a locked issue that %s moves back", (action) => {
	it("is unlocked in the holding repo, sent, and locked again where it landed", async () => {
		const t = movingBack(action);
		await expect(t.act(action, action === "abort" ? {} : { originalNumber: 1 })).resolves.toMatchObject({ relocked: 1 });
		expect(t.unlock).toHaveBeenCalledWith(HOLDING, 12);
		expect(order(t.unlock)).toBeLessThan(order(t.h.github.transferNode));
		expect(order(t.h.github.transferNode)).toBeLessThan(order(t.lock));
		expect(t.lock).toHaveBeenCalledWith(REPO, t.landing, "resolved");
		expect(t.stored().unlocked).toBeUndefined();
	});

	it("isn't locked when GitHub refuses the transfer, as it stays in the holding repo", async () => {
		const t = movingBack(action, {
			transferNode: vi.fn(async () => {
				throw Object.assign(new Error("refused"), { status: 422 });
			})
		});
		await expect(t.act(action, action === "abort" ? {} : { originalNumber: 1 })).rejects.toThrow();
		expect(t.lock).not.toHaveBeenCalled();
		expect(t.stored().unlocked).toEqual({ "1": RESOLVED });
	});

	it("keeps what it is owed when the lock fails, and names the issue", async () => {
		const t = movingBack(action, {
			lockIssue: vi.fn(async () => {
				throw new Error("no lock");
			})
		});
		await expect(t.act(action, action === "abort" ? {} : { originalNumber: 1 })).resolves.toMatchObject({ unlocked: [1] });
		expect(t.stored().unlocked).toMatchObject({ "1": RESOLVED });
	});
});

describe("a move of a locked issue that is interrupted", () => {
	const sent = { "node-1": AT };

	it("neither unlocks nor sends on a chain halted during the wait for a slot", async () => {
		const t = movingBack("abort");
		const service = t.h.service as unknown as { pacer: { acquire: () => Promise<void> } };
		service.pacer = {
			acquire: async () => {
				const state = t.h.readState();
				state.scrubs["scrub-1"]!.chains[0]!.halt = { at: AT, reason: "halted meanwhile", kind: "foreign" };
				t.h.store.write(state);
			}
		};
		await expect(t.act("abort")).rejects.toThrow(/halted/);
		expect(t.unlock).not.toHaveBeenCalled();
		expect(t.h.github.transferNode).not.toHaveBeenCalled();
		expect(t.stored().unlocked).toBeUndefined();
	});

	it("sends nothing when the repo is made public after the unlock, and pays the lock once it is moved", async () => {
		let isPrivate = true;
		let locked = true;
		const t = movingBack("abort", {
			identity: vi.fn(async () => ({ id: 11, fullName: REPO, private: isPrivate })),
			issueNodeById: vi.fn(async (): Promise<Node> => ({
				nodeId: "node-1",
				number: 12,
				repoDatabaseId: HOLDING_ID,
				...(locked ? { lock: RESOLVED } : {})
			})),
			unlockIssue: vi.fn(async () => {
				locked = false;
				isPrivate = false;
			})
		});
		await expect(t.act("abort")).rejects.toThrow(/public|private/);
		expect(t.h.github.transferNode).not.toHaveBeenCalled();
		expect(t.stored().transfers).toBeUndefined();
		expect(t.stored().unlocked).toEqual({ "1": RESOLVED });
		isPrivate = true;
		await expect(t.act("abort")).resolves.toMatchObject({ relocked: 1 });
		expect(t.lock).toHaveBeenCalledWith(REPO, 31, "resolved");
		expect(t.stored().unlocked).toBeUndefined();
	});

	// What is on disk where the process died after the save and before the unlock: the entry, the debt, a locked issue.
	it("unlocks on the next abort after a crash between the save and the unlock", async () => {
		const start = before("moved-out", { "node-1": inHolding(1) }, { transfers: sent, unlocked: { "1": RESOLVED } });
		const t = setup(start, {
			issueNodeById: vi.fn(async (): Promise<Node> => ({ nodeId: "node-1", number: 12, repoDatabaseId: HOLDING_ID, lock: RESOLVED })),
			transferNode: vi.fn(async () => ({ number: 31, fullName: REPO, nodeId: "node-back" }))
		});
		await expect(t.act("abort")).resolves.toMatchObject({ relocked: 1 });
		expect(t.unlock).toHaveBeenCalledWith(HOLDING, 12);
		expect(order(t.unlock)).toBeLessThan(order(t.h.github.transferNode));
		expect(t.lock).toHaveBeenCalledWith(REPO, 31, "resolved");
	});

	it("unlocks on the next transfer out after such a crash", async () => {
		const start = before("snapshotted", { "pending:node-1": inHolding(1) }, { transfers: sent, unlocked: { "1": RESOLVED } });
		const t = setup(start, {
			allIssues: vi.fn(async () => ({ count: 0, lowest: undefined })),
			issueNodeById: vi.fn(async (): Promise<Node> => ({ nodeId: "node-1", number: 1, repoDatabaseId: 11, lock: RESOLVED }))
		});
		await t.act("issue_transfer_out");
		expect(t.unlock).toHaveBeenCalledWith(REPO, 1);
		expect(order(t.unlock)).toBeLessThan(order(t.h.github.transferIssueToHolding));
		expect(t.lock).not.toHaveBeenCalled();
	});
});

describe("a chain that abort ends", () => {
	it("names in manual.md an issue it could not lock again", async () => {
		const t = movingBack("abort", {
			lockIssue: vi.fn(async () => {
				throw new Error("no lock");
			})
		});
		await expect(t.act("abort")).resolves.toMatchObject({ phase: "aborted" });
		expect(t.h.manual()).toContain(`issue #31 of ${REPO} (originally #1), reason resolved: unlocked by the broker`);
	});

	// #1 and #2 came back in earlier calls, where their locks failed; this call brings back #3 and ends the chain.
	const threeOwed = (gh: Partial<ScrubGithub>) =>
		setup(
			before(
				"moved-out",
				{
					"node-1": { originalNumber: 1, resolution: "returned" },
					"node-2": { originalNumber: 2, resolution: "returned" },
					"node-3": inHolding(3)
				},
				{ unlocked: { "1": { ...RESOLVED, number: 31 }, "2": { ...RESOLVED, number: 32 }, "3": RESOLVED } }
			),
			{
				issueNodeById: vi.fn(async (): Promise<Node> => ({ nodeId: "node-3", number: 12, repoDatabaseId: HOLDING_ID, lock: RESOLVED })),
				transferNode: vi.fn(async () => ({ number: 33, fullName: REPO, nodeId: "node-back" })),
				...gh
			}
		);

	it.each([429, 403])("names every issue still to be locked where the first lock answers %i", async (status) => {
		const t = threeOwed({
			lockIssue: vi.fn(async () => {
				throw Object.assign(new Error("not now"), { status, response: { status, headers: {} } });
			})
		});
		await expect(t.act("abort")).resolves.toMatchObject({ phase: "aborted", unlocked: [1, 2, 3] });
		expect(t.lock).toHaveBeenCalledTimes(1);
		for (const [now, was] of [
			[31, 1],
			[32, 2],
			[33, 3]
		])
			expect(t.h.manual()).toContain(`issue #${now} of ${REPO} (originally #${was}), reason resolved: unlocked by the broker`);
	});

	// A process that dies in the lock request leaves what was saved before it.
	it("has every such issue named before the first lock is asked for", async () => {
		const saved: string[] = [];
		const t = threeOwed({
			lockIssue: vi.fn(async () => {
				saved.push(`${t.h.manual()}${JSON.stringify(t.h.readState().manual ?? [])}`);
			})
		});
		await t.act("abort");
		for (const was of [1, 2, 3]) expect(saved[0]).toContain(`(originally #${was}), reason resolved: unlocked by the broker`);
		expect(t.h.manual()).toContain(`issue #33 of ${REPO} (originally #3), reason resolved: the broker has locked it again`);
	});

	it("locks nothing on a chain halted while a refused transfer ran", async () => {
		const t = movingOut();
		vi.mocked(t.h.github.transferIssueToHolding).mockImplementation(async () => {
			const state = t.h.readState();
			state.scrubs["scrub-1"]!.chains[0]!.halt = { at: AT, reason: "halted meanwhile", kind: "foreign" };
			t.h.store.write(state);
			throw Object.assign(new Error("refused"), { status: 422, response: { status: 422 } });
		});
		await expect(t.act("issue_transfer_out")).rejects.toThrow(/refused/);
		expect(t.lock).not.toHaveBeenCalled();
		expect(t.stored().unlocked).toEqual({ "1": RESOLVED });
	});

	it("locks nothing in another repo at the name", async () => {
		let atName = 11;
		const t = movingBack("abort", {
			identity: vi.fn(async () => ({ id: atName, fullName: REPO, private: true })),
			transferNode: vi.fn(async () => {
				atName = 99;
				return { number: 31, fullName: REPO, nodeId: "node-back" };
			})
		});
		await expect(t.act("abort")).resolves.toMatchObject({ unlocked: [1] });
		expect(t.lock).not.toHaveBeenCalled();
	});
});

describe("relink lock and finish", () => {
	it("relink puts back the lock the broker took off, where the snapshot saw none", async () => {
		const t = setup(
			chain({ phase: "created", movedOut: { "node-1": landed(1, "rebuilt-pending") }, unlocked: { "1": { reason: "spam" } } })
		);
		await expect(t.act("relink", { original: 1, field: "lock" })).resolves.toMatchObject({ applied: true });
		expect(t.lock).toHaveBeenCalledWith(REPO, 1, "spam");
		expect(t.stored().unlocked).toBeUndefined();
	});

	it("relink uses the reason the broker last put back, not the snapshot's", async () => {
		const snapshot = { ...chain().snapshot!, issueState: { "1": { locked: true, pinned: false, activeLockReason: "resolved" as const } } };
		const t = setup(
			chain({ phase: "created", snapshot, movedOut: { "node-1": landed(1, "rebuilt-pending") }, locks: { "1": { reason: "spam" } } })
		);
		await t.act("relink", { original: 1, field: "lock" });
		expect(t.lock).toHaveBeenCalledWith(REPO, 1, "spam");
	});

	const done = (over: Partial<ChainRecord>): ChainRecord =>
		chain({
			phase: "actions-on",
			snapshot: { ...chain().snapshot!, kinds: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } },
			secretAccess: { at: AT, done: [] },
			onboarding: { workflow: "org-onboarding.yml", repo: "example-org/tools", runId: 5, bound: true, dispatchedAt: AT },
			...over
		});

	it.each(["transferred-back", "rebuilt"] as const)("finish locks a %s issue first", async (resolution) => {
		const t = setup(done({ movedOut: { "node-1": landed(1, resolution) }, unlocked: { "1": RESOLVED } }));
		await expect(t.act("finish")).resolves.toMatchObject({ phase: "finished", relocked: 1 });
		expect(t.stored().unlocked).toBeUndefined();
		expect(t.lock).toHaveBeenCalledWith(REPO, 1, "resolved");
	});

	it("finish refuses while an issue is still unlocked, and names root's waive", async () => {
		const t = setup(done({ unlocked: { "1": RESOLVED } }), {
			lockIssue: vi.fn(async () => {
				throw new Error("no lock");
			})
		});
		await expect(t.act("finish")).rejects.toThrow(/issue #1 .*not locked again \(no lock\).*scrub waive .* lock <number>/s);
		expect(t.stored().phase).toBe("actions-on");
	});
});

describe("what is owed", () => {
	const owed = (movedOut: Moved, over: Partial<ChainRecord> = {}) =>
		before("moved-out", movedOut, { unlocked: { "1": RESOLVED }, ...over });

	it("is due nowhere while the issue is in holding", () => {
		expect(lockDue(owed({ "node-1": inHolding(1) }), 1)).toBeUndefined();
		expect(lockDue(owed({ "pending:node-1": inHolding(1) }), 1)).toBeUndefined();
		// It came back once and moved out again: the record of the return comes first.
		const again = { "node-1": { originalNumber: 1, resolution: "returned" as const }, "node-2": inHolding(1) };
		expect(lockDue(owed(again, { unlocked: { "1": { ...RESOLVED, number: 31 } } }), 1)).toBeUndefined();
	});

	it("is due at its own number when it never left", () => {
		expect(lockDue(owed({}), 1)).toEqual({ repo: REPO, number: 1, reason: "resolved" });
		expect(lockDue(owed({}, { delete: { attempted: AT, confirmed: AT } }), 1)).toBeUndefined();
	});

	it("is due on a rebuilt copy only when asked for", () => {
		const c = chain({ movedOut: { "node-1": landed(1, "rebuilt-pending") }, unlocked: { "1": RESOLVED } });
		expect(lockDue(c, 1)).toBeUndefined();
		expect(lockDue(c, 1, { rebuilt: true })).toEqual({ repo: REPO, number: 1, reason: "resolved" });
	});

	it("goes with a returned issue to its new number, and on with it when it moves out again", () => {
		const back = { "node-1": { originalNumber: 1, resolution: "returned" as const } };
		const numbered = landedDebts(owed(back), [1], [31]);
		expect(lockDue(numbered.chain, 1)).toEqual({ repo: REPO, number: 31, reason: "resolved" });
		expect(owing(numbered.chain, 31, undefined).unlocked).toEqual({ "31": RESOLVED });
		expect(owing(numbered.chain, 31, { reason: "spam" }).unlocked).toEqual({ "31": { reason: "spam" } });
	});

	it("forgets the reason put back once the issue is read as unlocked", () => {
		const locks = { "1": RESOLVED, "2": RESOLVED };
		expect(owing(chain({ locks }), 1, undefined).locks).toEqual({ "2": RESOLVED });
	});

	it("gets no number where it can't be told which is which", () => {
		const two = before("moved-out", {}, { unlocked: { "1": RESOLVED, "2": { reason: "spam" } } });
		expect(landedDebts(two, [1, 2], [31, 32])).toEqual({ chain: two, untold: [1, 2] });
		const same = before("moved-out", {}, { unlocked: { "1": RESOLVED, "2": RESOLVED } });
		expect(landedDebts(same, [2, 1], [32, 31]).chain.unlocked).toEqual({
			"1": { reason: "resolved", number: 31 },
			"2": { reason: "resolved", number: 32 }
		});
	});

	it("is the newest lock read, and the snapshot's only where nothing is owed", () => {
		const snapshot = { ...chain().snapshot!, issueState: { "1": { locked: true, pinned: false, activeLockReason: "spam" as const } } };
		expect(lockOf(chain({ snapshot }), 1)).toEqual({ reason: "spam" });
		expect(lockOf(chain({ snapshot, unlocked: { "1": RESOLVED } }), 1)).toEqual(RESOLVED);
		expect(lockOf(chain(), 1)).toBeUndefined();
		expect(paid(chain({ unlocked: { "1": RESOLVED } }), 1).unlocked).toBeUndefined();
		expect(lockOf(paid(chain({ snapshot, unlocked: { "1": RESOLVED } }), 1), 1)).toEqual(RESOLVED);
		expect(lockWrites(chain({ snapshot }))).toBe(2);
		expect(recordedForDelete("delete", chain({ snapshot }))).toEqual([expect.stringContaining("Locked issue #1 is unlocked for its move")]);
	});

	it("is named by where the issue is now, or by its original number where that can't be told", () => {
		const moved = chain({ movedOut: { "node-1": { ...landed(1), landedNumber: 7 } }, unlocked: { "1": RESOLVED } });
		expect(owedLock(moved, 1)).toBe(`issue #7 of ${REPO} (originally #1), reason resolved`);
		expect(owedLock(owed({ "node-1": inHolding(1) }), 1)).toBe(`the issue that was #1 of ${REPO}, reason resolved`);
	});

	it("keeps the reason put back through the state file", () => {
		expect(setup(chain({ locks: { "1": { reason: "spam" } } })).stored().locks).toEqual({ "1": { reason: "spam" } });
	});

	it("is read back from the state file, and a bad entry refuses the file", () => {
		const t = setup(chain({ unlocked: { "1": { reason: null, number: 3 } } }));
		expect(t.stored().unlocked).toEqual({ "1": { reason: null, number: 3 } });
		const file = JSON.parse(readFileSync(t.h.statePath, "utf8")) as ScrubState;
		for (const bad of [{ "1": { reason: "other" } }, { x: { reason: null } }, { "1": { reason: null, number: "3" } }]) {
			Object.assign(file.scrubs["scrub-1"]!.chains[0]!, { unlocked: bad });
			writeScrubFile(t.h.statePath, file, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
			expect(readScrubFile(t.h.statePath)).toMatchObject({ status: "corrupt", why: expect.stringContaining("unlocked") });
		}
	});
});

describe("root's commands", () => {
	function root(start: ChainRecord) {
		const t = setup(start);
		const out: string[] = [];
		const deps = {
			log: (text: string) => out.push(text),
			error: (text: string) => out.push(text),
			audit: () => undefined,
			now: () => T0 + 1_000,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, next: ScrubState, expected: string) =>
				writeScrubFile(path, next, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 }, { expected }),
			readArchive: (path: string) => readFileSync(path, "utf8"),
			rename: (from: string, to: string) => renameSync(from, to),
			holdingRepoId: async () => HOLDING_ID,
			issueNodeById: async () => undefined,
			issueOrigin: async () => undefined,
			holdingIssuesAt: async () => [],
			issuesAt: async () => [],
			identity: async () => ({ id: start.newId ?? start.oldId, fullName: REPO }),
			ownerListHas: async () => ({ present: false, complete: true })
		};
		const config = { otp: { statePath: join(t.h.dir, "otp.json") }, scrub: { holdingRepo: HOLDING } } as never;
		const command = (name: string, ...argv: string[]) => scrubCommand(name, argv, config, deps as never);
		return { ...t, out, command };
	}

	it("waive lock stops the broker owing it, and says to lock it by hand", async () => {
		const t = root(chain({ movedOut: { "node-1": { ...landed(1), landedNumber: 7 } }, unlocked: { "1": RESOLVED } }));
		await t.command("waive", REPO, "lock", "1", "--reason", "leave it");
		expect(t.stored().unlocked).toBeUndefined();
		expect(t.out.join("\n")).toContain(`Lock it by hand: issue #7 of ${REPO} (originally #1), reason resolved`);
		await expect(t.command("waive", REPO, "lock", "2", "--reason", "x")).rejects.toThrow(/no lock is owed/);
	});

	it("resolve --gone drops what the lost issue was owed", async () => {
		const t = root(before("moved-out", { "node-1": inHolding(1) }, { unlocked: { "1": RESOLVED, "2": RESOLVED } }));
		await t.command("resolve", REPO, "node-1", "--gone", "--reason", "not found");
		expect(t.stored().unlocked).toEqual({ "2": RESOLVED });
	});

	it("retire lists what is still unlocked", async () => {
		const t = root(before("moved-out", {}, { unlocked: { "1": RESOLVED } }));
		await t.command("retire", REPO, "--strand", "0");
		expect(t.out.join("\n")).toContain(`lock by hand (1): issue #1 of ${REPO} (originally #1), reason resolved`);
	});

	it("retire lists it beside the issues it leaves in holding", async () => {
		const t = root(before("moved-out", { "node-1": inHolding(1) }, { unlocked: { "2": RESOLVED } }));
		await t.command("retire", REPO, "--strand", "1");
		expect(t.out.join("\n")).toContain(`lock by hand (1): issue #2 of ${REPO} (originally #2), reason resolved`);
	});
});

describe("the lock as GitHub gives it", () => {
	const read = async (node: Record<string, unknown>) => {
		const octokit = {
			request: vi.fn(async () => ({
				data: { data: { node: { id: "node-1", number: 4, repository: { databaseId: 11 }, ...node } } }
			}))
		};
		return scrubGithub(() => octokit as never, HOLDING).issueNodeById("node-1");
	};

	it.each([
		["OFF_TOPIC", "off-topic"],
		["TOO_HEATED", "too heated"],
		["RESOLVED", "resolved"],
		["SPAM", "spam"],
		[null, null]
	])("reads %s as %s", async (word, reason) => {
		await expect(read({ locked: true, activeLockReason: word })).resolves.toMatchObject({ lock: { reason } });
	});

	it("is absent on an unlocked issue, and a reason it doesn't know is marked", async () => {
		await expect(read({ locked: false, activeLockReason: null })).resolves.not.toHaveProperty("lock");
		await expect(read({})).resolves.not.toHaveProperty("lock");
		await expect(read({ locked: true, activeLockReason: "OTHER" })).resolves.toMatchObject({ lock: { reason: null, unknown: true } });
	});
});
