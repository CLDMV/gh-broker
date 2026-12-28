/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-move-retry.test.vitest.mts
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
 * A move that got no answer: look, then ask again (#383).
 */

import { join } from "node:path";
import { describe, it, expect, vi, afterAll } from "vitest";
import { confirmMove, lookAt, openMoves, recordArrival, type LookContext, type OpenMove, type Seen } from "../src/scrub/moves.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
import { GraphqlNoDataError, scrubGithub, type ScrubGithub } from "../src/scrub/github.ts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OLD_ID = 11;
const NEW_ID = 42;
const HOLDING_ID = 22;
const YEAR = 366 * 24 * 3_600_000;

const held = (originalNumber: number, createdAt = iso(T0)) => ({ originalNumber, resolution: "in-holding" as const, createdAt });
const failed = (status: number, message = "failed") => Object.assign(new Error(message), { status });
const before = (over: Partial<ChainRecord> = {}): ChainRecord =>
	chain({ phase: "moved-out", newId: null, nextNumber: 1, movedOut: {}, delete: { attempted: null, confirmed: null }, ...over });
/** The shared fixture, with no batch approval yet. */
const fixture = (record: ChainRecord): ScrubState => ({ ...scrubFixture([record]), grants: [] });
const after = (over: Partial<ChainRecord> = {}): ChainRecord =>
	chain({ phase: "created", newId: NEW_ID, nextNumber: 4, movedOut: {}, delete: { attempted: iso(T0), confirmed: iso(T0) }, ...over });

describe("which moves are open", () => {
	const claim = { number: 4, intent: "transfer-back" as const, at: iso(T0) };

	it.each([
		["a pending: record", before({ movedOut: { "pending:n4": held(4) } }), [["n4", "holding"]]],
		["a record in holding with an entry", before({ movedOut: { n4: held(4) }, transfers: { n4: iso(T0) } }), [["n4", "back"]]],
		["a claim of a call that is gone, with no entry", after({ movedOut: { n4: held(4) }, claim }), [["n4", "back"]]],
		["only retry", before({ movedOut: { n4: held(4) }, retry: ["n4"] }), []],
		[
			"an entry of an issue that is back",
			before({ movedOut: { n4: { originalNumber: 4, resolution: "returned" } }, transfers: { n4: iso(T0) } }),
			[]
		],
		["an entry with no record", before({ transfers: { n9: iso(T0) } }), []]
	])("%s", (_name, record, open) => {
		expect(openMoves(record, T0 + 20 * 60_000).map((m) => [m.nodeId, m.to])).toEqual(open);
	});

	it("a claim of a call that can still run opens nothing", () => {
		expect(openMoves(after({ movedOut: { n4: held(4) }, claim }), T0 + 60_000)).toEqual([]);
	});

	it("7: no time closes a move, and a clock set back changes nothing", () => {
		const record = before({ movedOut: { n4: held(4), "pending:n5": held(5) }, transfers: { n4: iso(T0), n5: iso(T0 + 1) } });
		const now = openMoves(record, T0);
		expect(now.map((m) => m.nodeId)).toEqual(["n4", "n5"]);
		expect(openMoves(record, T0 + YEAR)).toEqual(now);
		expect(openMoves(record, T0 - 24 * 3_600_000)).toEqual(now);
	});
});

/** A move over scripted looks and requests. */
function moving(looks: Array<Seen["is"]>, requests: Array<"answer" | Error>, open = false) {
	const pauses: number[] = [];
	const look = vi.fn(async (): Promise<Seen> => {
		const is = looks.shift() ?? "unreachable";
		if (is === "arrived") return { is, to: "holding", keys: ["pending:n4"], nodes: [{ nodeId: "n4", number: 1 }] };
		if (is === "there") return { is, number: 4 };
		if (is === "unknown") return { is, why: "can't tell" };
		return { is, error: new Error("read failed") };
	});
	const send = vi.fn(async () => {
		const next = requests.shift() ?? new Error("no answer");
		if (next instanceof Error) throw next;
		return { nodeId: "n4", number: 1 };
	});
	const prepare = vi.fn(async () => {});
	const again = vi.fn(async () => true);
	const run = () =>
		confirmMove({
			open,
			request: { prepare, send },
			look,
			again,
			sleep: async (ms) => {
				pauses.push(ms);
			},
			refused: (err) => [403, 404, 422, 429].includes((err as { status?: number }).status ?? 0),
			stops: (err) => [403, 429].includes((err as { status?: number }).status ?? 0)
		});
	return { run, send, look, prepare, again, pauses };
}

describe("look, then ask again", () => {
	it("an answer ends it with no look", async () => {
		const m = moving([], ["answer"]);
		expect((await m.run()).is).toBe("answered");
		expect(m.look).not.toHaveBeenCalled();
	});

	it("1: no answer, arrived: one request", async () => {
		const m = moving(["arrived"], []);
		expect((await m.run()).is).toBe("seen");
		expect(m.send).toHaveBeenCalledTimes(1);
		expect(m.pauses).toEqual([5_000]);
	});

	it("2, 4: no answer, still there: asked once more, and no more than that", async () => {
		const m = moving(["there", "there", "there"], []);
		expect((await m.run()).is).toBe("waiting");
		expect(m.send).toHaveBeenCalledTimes(2);
		expect(m.look).toHaveBeenCalledTimes(2);
		expect(m.pauses).toEqual([5_000, 15_000]);
	});

	it("4: an open move is looked up first: two requests and three looks", async () => {
		const m = moving(["there", "there", "there", "there"], [], true);
		expect((await m.run()).is).toBe("waiting");
		expect(m.send).toHaveBeenCalledTimes(2);
		expect(m.look).toHaveBeenCalledTimes(3);
		expect(m.pauses).toEqual([5_000, 15_000]);
	});

	it("an open move that has arrived is not asked for again", async () => {
		const m = moving(["arrived"], [], true);
		expect((await m.run()).is).toBe("seen");
		expect(m.send).not.toHaveBeenCalled();
	});

	it("3: a repeat that is refused is followed by a look", async () => {
		const arrived = moving(["there", "arrived"], [new Error("no answer"), failed(404)]);
		expect((await arrived.run()).is).toBe("seen");
		const still = moving(["there", "there"], [new Error("no answer"), failed(404)]);
		expect((await still.run()).is).toBe("refused-again");
		expect(still.send).toHaveBeenCalledTimes(2);
	});

	it.each([403, 429])("a repeat that gets %i ends the call at once", async (status) => {
		const m = moving(["there"], [failed(status)], true);
		expect((await m.run()).is).toBe("waiting");
		expect(m.send).toHaveBeenCalledTimes(1);
		expect(m.look).toHaveBeenCalledTimes(1);
	});

	it.each([404, 422, 403, 429])("16: a first request refused with %i is over", async (status) => {
		const m = moving([], [failed(status)]);
		expect((await m.run()).is).toBe("refused");
		expect(m.look).not.toHaveBeenCalled();
	});

	it("5: a failed look before the first request sends nothing; after one, no second", async () => {
		const first = moving(["unreachable"], [], true);
		expect(await first.run()).toMatchObject({ is: "unreachable", sent: false });
		expect(first.send).not.toHaveBeenCalled();
		const later = moving(["unreachable"], []);
		expect(await later.run()).toMatchObject({ is: "unreachable", sent: true });
		expect(later.send).toHaveBeenCalledTimes(1);
	});

	it("6: where the look can't tell, nothing is sent", async () => {
		const m = moving(["unknown"], [], true);
		expect((await m.run()).is).toBe("unknown");
		expect(m.send).not.toHaveBeenCalled();
	});

	it("8: no second request when something came in during the pause", async () => {
		const m = moving(["there"], []);
		m.again.mockResolvedValue(false);
		expect((await m.run()).is).toBe("waiting");
		expect(m.send).toHaveBeenCalledTimes(1);
	});

	it("a failure before the request goes out sends nothing", async () => {
		const m = moving([], []);
		m.prepare.mockRejectedValue(failed(404));
		expect((await m.run()).is).toBe("unsent");
		expect(m.send).not.toHaveBeenCalled();
	});
});

type Read = { nodeId: string; number: number; repoDatabaseId: number } | undefined;
type Listed = { nodeId: string; number: number; from: Array<number | null> };

/** The reads of one chain. */
function reading(
	record: ChainRecord,
	{ nodes = {}, listed = [], next }: { nodes?: Record<string, Read>; listed?: Listed[]; next?: string } = {}
): LookContext {
	const state = fixture(record);
	return {
		reads: {
			issueNodeById: async (id) => nodes[id],
			findTransferredIssue: async () => undefined,
			issuesAt: async () => listed,
			issueAt: async (_name, number) =>
				next === undefined ? undefined : { gone: false, nodeId: next, id: 1, number, body: null, createdAt: iso(T0), author: "" }
		},
		scrubId: "scrub-1",
		chain: record,
		state: () => state,
		holdingId: () => HOLDING_ID
	};
}

const openOf = (record: ChainRecord): OpenMove[] => openMoves(record, T0);
const look = (context: LookContext) => {
	const [first] = openOf(context.chain);
	return lookAt(context, first!, openOf(context.chain));
};

describe("where the issue is", () => {
	const back = before({ movedOut: { n4: held(4) }, transfers: { n4: iso(T0) } });

	it("13: a move back read in the old repo under its recorded number can be an old read", async () => {
		const old = await look(reading(back, { nodes: { n4: { nodeId: "n4", number: 4, repoDatabaseId: OLD_ID } } }));
		expect(old).toMatchObject({ is: "unknown" });
		const moved = await look(reading(back, { nodes: { n4: { nodeId: "n4", number: 9, repoDatabaseId: OLD_ID } } }));
		expect(moved).toMatchObject({ is: "arrived", nodes: [{ number: 9 }] });
	});

	it("a move back that the new repo holds on its next number has arrived, whatever the read by id shows", async () => {
		const record = after({ movedOut: { n4: held(4) }, transfers: { n4: iso(T0) } });
		const nodes = { n4: { nodeId: "n4", number: 1, repoDatabaseId: HOLDING_ID } };
		expect(await look(reading(record, { nodes, next: "n4" }))).toMatchObject({ is: "arrived", nodes: [{ number: 4 }] });
		expect(await look(reading(record, { nodes }))).toMatchObject({ is: "there" });
	});

	const two = before({
		movedOut: { n4: held(4), n5: held(5) },
		transfers: { n4: iso(T0), n5: iso(T0 + 1) }
	});
	const found = (number: number): Listed => ({ nodeId: `new-${number}`, number, from: [HOLDING_ID] });

	it("6: issues of one second are found together, only when as many fit as are missing", async () => {
		const all = await look(reading(two, { listed: [found(8), found(9)] }));
		expect(all).toMatchObject({ is: "arrived", keys: ["n4", "n5"] });
		for (const listed of [[found(8)], [found(7), found(8), found(9)], []])
			expect(await look(reading(two, { listed }))).toMatchObject({ is: "unknown" });
		expect(await look(reading(two, { listed: [found(8), { ...found(9), from: [null] }] }))).toMatchObject({ is: "unknown" });
	});
});

describe("what an arrival writes", () => {
	const at = iso(T0);

	it("into holding: the record moves to the node found", () => {
		const record = before({ movedOut: { "pending:n4": held(4) }, transfers: { n4: iso(T0) }, maxNumber: 2 });
		const { chain: next } = recordArrival(record, { to: "holding", keys: ["pending:n4"], nodes: [{ nodeId: "h4", number: 1 }] }, { at });
		expect(next.movedOut).toEqual({ h4: held(4) });
		expect(next.transfers).toBeUndefined();
		expect(next.maxNumber).toBe(4);
	});

	it("back to the old repo: returned, and aborted only where the caller ends the chain", () => {
		const record = before({ movedOut: { n4: held(4) }, transfers: { n4: iso(T0) }, retry: ["n4"] });
		const arrival = { to: "back" as const, keys: ["n4"], nodes: [{ nodeId: "n4", number: 9 }] };
		const kept = recordArrival(record, arrival, { at });
		expect(kept.chain.movedOut.n4).toMatchObject({ resolution: "returned", landedNode: "n4" });
		expect(kept.chain.phase).toBe("moved-out");
		expect(kept.chain.retry).toEqual([]);
		expect(kept.chain.transfers).toBeUndefined();
		expect(kept.line).toBe("issue #4 returned as #9 (references to #4 break)");
		expect(recordArrival(record, arrival, { at, end: true }).chain.phase).toBe("aborted");
	});

	it("18: a wrong number in the new repo halts under the record's own key", () => {
		const record = after({ movedOut: { n4: held(4) }, transfers: { n4: iso(T0) } });
		const out = recordArrival(record, { to: "back", keys: ["n4"], nodes: [{ nodeId: "other", number: 6 }] }, { at });
		expect(out.halt).toMatchObject({ kind: "shift", nodeId: "n4", landed: 6, expected: 4, originalNumber: 4 });
		expect(out.chain).toBe(record);
		const fits = recordArrival(record, { to: "back", keys: ["n4"], nodes: [{ nodeId: "n4", number: 4 }] }, { at });
		expect(fits.chain.movedOut.n4).toMatchObject({ resolution: "transferred-back", landedNumber: 4 });
		expect(fits.chain.nextNumber).toBe(5);
		expect(fits.line).toBe("issue #4 landed as #4");
	});

	it("18: the id the issue came back under is kept, on the record and on a halt", () => {
		const record = after({ movedOut: { n4: held(4) }, transfers: { n4: iso(T0) } });
		const landing = (number: number) => ({ to: "back" as const, keys: ["n4"], nodes: [{ nodeId: "new4", number }] });
		expect(recordArrival(record, landing(4), { at }).chain.movedOut.n4).toMatchObject({ landedNode: "new4" });
		expect(recordArrival(record, landing(6), { at }).halt).toMatchObject({ landedNode: "new4" });
	});
});

/** The broker over one chain, with what GitHub says about each issue. */
function broker(record: ChainRecord, gh: Partial<ScrubGithub> = {}, repo = OLD_ID) {
	const h = restoreHarness(fixture(record), {
		identity: vi.fn(async () => ({ id: repo, fullName: REPO, private: true })),
		...gh
	});
	Object.assign(h.service, { repoIds: () => ({ holdingId: HOLDING_ID, scrubLogin: "repo-scrub", protectedIds: new Set() }) });
	const stored = () => h.readState().scrubs["scrub-1"]!.chains[0]!;
	const run = (action: string, args: Record<string, unknown> = {}) => h.call(actionArgs({ action, ...args }));
	return { h, run, stored };
}

const at = (nodeId: string, number: number, repoDatabaseId: number) => ({ nodeId, number, repoDatabaseId });
const noAnswer = () => new Error("no answer");
const created = (over: Partial<ChainRecord> = {}) => after({ movedOut: { n4: held(4) }, ...over });

describe("the actions over an open move", () => {
	it("1: out, no answer, arrived: recorded after one request", async () => {
		const transferIssueToHolding = vi.fn().mockRejectedValue(noAnswer());
		const { run, stored } = broker(before({ movedOut: { "pending:n4": held(4) } }), {
			issueNodeById: vi.fn(async () => at("n4", 1, HOLDING_ID)),
			allIssues: vi.fn(async () => ({ count: 0, lowest: undefined })),
			transferIssueToHolding
		});
		await run("issue_transfer_out");
		expect(stored().movedOut).toEqual({ n4: held(4) });
		expect(stored().phase).toBe("moved-out");
		expect(transferIssueToHolding).not.toHaveBeenCalled();
	});

	it("2: out, still there: sent again on one operation, and the call ends with it", async () => {
		let where = at("n4", 4, OLD_ID);
		const transferIssueToHolding = vi.fn(async () => {
			where = at("n4", 1, HOLDING_ID);
			return { nodeId: "n4", number: 1 };
		});
		const { run, stored } = broker(before({ movedOut: { "pending:n4": held(4) } }), {
			issueNodeById: vi.fn(async () => where),
			allIssues: vi.fn(async () => ({ count: 2, lowest: 5 })),
			transferIssueToHolding
		});
		const budget = stored().sessions[0]!.remaining.transfersOut;
		expect(await run("issue_transfer_out")).toMatchObject({ transferred: 4 });
		expect(transferIssueToHolding).toHaveBeenCalledTimes(1);
		expect(stored().sessions[0]!.remaining.transfersOut).toBe(budget);
		expect(stored().movedOut).toEqual({ n4: held(4) });
		expect(stored().transfers).toBeUndefined();
	});

	it("2: back to the old repo, no answer, still in holding: sent a second time", async () => {
		const transferNode = vi.fn().mockRejectedValueOnce(noAnswer()).mockResolvedValue({ number: 9, fullName: REPO });
		const { run, stored } = broker(before({ movedOut: { n4: held(4) } }), {
			issueNodeById: vi.fn(async () => at("n4", 1, HOLDING_ID)),
			transferNode
		});
		expect(await run("abort")).toMatchObject({ returned: 4, numberAfterReturn: 9, phase: "aborted" });
		expect(transferNode).toHaveBeenCalledTimes(2);
		expect(stored().sessions[0]!.remaining.abortTransfers).toBe(4);
		expect(stored().transfers).toBeUndefined();
	});

	it("1: back to the new repo, no answer, arrived: recorded after one request", async () => {
		const transferNode = vi.fn().mockRejectedValue(noAnswer());
		const issueNodeById = vi
			.fn()
			.mockResolvedValueOnce(at("n4", 1, HOLDING_ID))
			.mockResolvedValue(at("n4", 4, NEW_ID));
		const { run, stored } = broker(created(), { issueNodeById, transferNode }, NEW_ID);
		expect(await run("issue_transfer_back", { originalNumber: 4 })).toMatchObject({ transferred: 4, landed: 4 });
		expect(transferNode).toHaveBeenCalledTimes(1);
		expect(stored().movedOut.n4).toMatchObject({ resolution: "transferred-back", landedNumber: 4 });
		expect(stored().claim).toBeNull();
		expect(stored().transfers).toBeUndefined();
	});

	it("8: after a restart the next call looks first", async () => {
		const calls: string[] = [];
		const { run } = broker(
			created({ transfers: { n4: iso(T0) }, claim: { number: 4, intent: "transfer-back", at: iso(T0) } }),
			{
				issueNodeById: vi.fn(async () => {
					calls.push("look");
					return at("n4", 1, HOLDING_ID);
				}),
				transferNode: vi.fn(async () => {
					calls.push("send");
					return { number: 4, fullName: REPO };
				})
			},
			NEW_ID
		);
		await run("issue_transfer_back", { originalNumber: 4 });
		expect(calls).toEqual(["look", "send"]);
	});

	it("a move back that arrives under a new id is found by the next call, not taken for a foreign issue", async () => {
		let sent = false;
		let listed = false;
		const transferNode = vi.fn(async () => {
			sent = true;
			throw noAnswer();
		});
		const { run, stored } = broker(
			created(),
			{
				issueNodeById: vi.fn(async () => (sent ? undefined : at("n4", 1, HOLDING_ID))),
				issuesAt: vi.fn(async () => (listed ? [{ nodeId: "n4-new", number: 4, from: [HOLDING_ID] }] : [])),
				issueAt: vi.fn(async () =>
					listed ? { gone: false, nodeId: "n4-new", id: 900, number: 4, body: "", createdAt: iso(T0), author: "repo-scrub" } : undefined
				),
				transferNode
			},
			NEW_ID
		);
		await expect(run("issue_transfer_back", { originalNumber: 4 })).rejects.toThrow();
		listed = true;
		await expect(run("issue_transfer_back", { originalNumber: 4 })).resolves.toMatchObject({ adopted: true, landed: 4 });
		expect(stored().halt).toBeNull();
		expect(stored().movedOut.n4).toMatchObject({ resolution: "transferred-back", landedNumber: 4 });
		expect(transferNode).toHaveBeenCalledTimes(1);
	});

	it("a move back that arrives one number later is named as that, not as a foreign issue on its number", async () => {
		let sent = false;
		let listed = false;
		const transferNode = vi.fn(async () => {
			sent = true;
			throw noAnswer();
		});
		const issue = (nodeId: string, number: number, author: string) => ({
			gone: false as const,
			nodeId,
			id: 900 + number,
			number,
			body: "",
			createdAt: iso(T0),
			author
		});
		const { run, stored } = broker(
			created(),
			{
				issueNodeById: vi.fn(async () => (sent ? undefined : at("n4", 1, HOLDING_ID))),
				issuesAt: vi.fn(async () => (listed ? [{ nodeId: "n4-new", number: 5, from: [HOLDING_ID] }] : [])),
				issueAt: vi.fn(async (_repo: string, number: number) => {
					if (!listed) return undefined;
					return number === 4 ? issue("other", 4, "someone-else") : issue("n4-new", 5, "repo-scrub");
				}),
				transferNode
			},
			NEW_ID
		);
		await expect(run("issue_transfer_back", { originalNumber: 4 })).rejects.toThrow();
		listed = true;
		await expect(run("issue_transfer_back", { originalNumber: 4 })).rejects.toThrow(/landed on #5/);
		expect(stored().halt).toMatchObject({ kind: "shift", landed: 5, expected: 4, originalNumber: 4, landedNode: "n4-new" });
		expect(transferNode).toHaveBeenCalledTimes(1);
	});

	/** A move back after the delete that gets no answer: the issue arrives under a new id, and its first move came from
	 * the deleted repo. A move giving a new id and keeping the creation time was seen on GitHub. How a deleted repo shows
	 * as a source was not: it is taken to be hidden. */
	const arrivesUnanswered = () => {
		let sent = false;
		let listed = false;
		const transferNode = vi.fn(async () => {
			sent = true;
			throw noAnswer();
		});
		const t = broker(
			created(),
			{
				issueNodeById: vi.fn(async () => (sent ? undefined : at("n4", 1, HOLDING_ID))),
				issuesAt: vi.fn(async () => (listed ? [{ nodeId: "n4-new", number: 4, from: [null, HOLDING_ID] }] : [])),
				issueAt: vi.fn(async () =>
					listed ? { gone: false, nodeId: "n4-new", id: 900, number: 4, body: "", createdAt: iso(T0), author: "repo-scrub" } : undefined
				),
				transferNode
			},
			NEW_ID
		);
		return { ...t, transferNode, arrive: () => (listed = true) };
	};

	it("a move back after the delete is taken up although the issue's first source is hidden", async () => {
		const t = arrivesUnanswered();
		await expect(t.run("issue_transfer_back", { originalNumber: 4 })).rejects.toThrow();
		t.arrive();
		await expect(t.run("issue_transfer_back", { originalNumber: 4 })).resolves.toMatchObject({ adopted: true, landed: 4 });
		expect(t.stored().movedOut.n4).toMatchObject({ resolution: "transferred-back", landedNumber: 4, landedNode: "n4-new" });
		expect(t.transferNode).toHaveBeenCalledTimes(1);
	});

	it("but not while another record's transfer of that second is unsettled, and the way on is named", async () => {
		const t = arrivesUnanswered();
		await expect(t.run("issue_transfer_back", { originalNumber: 4 })).rejects.toThrow();
		const state = t.h.readState();
		state.scrubs["scrub-1"]!.chains.push(
			chain({ oldName: "example-org/other", oldId: 12, phase: "snapshotted", sessions: [], movedOut: { "pending:o1": held(1) } })
		);
		t.h.store.write(state);
		t.arrive();
		await expect(t.run("issue_transfer_back", { originalNumber: 4 })).rejects.toThrow(
			/the transfer of o1 is unsettled: settle it with "sudo gh-broker scrub resolve example-org\/other o1"/
		);
		expect(t.stored().movedOut.n4).toMatchObject({ resolution: "in-holding" });
		expect(t.transferNode).toHaveBeenCalledTimes(1);
	});

	it("13: an issue that failed before and reads in the old repo under its recorded number is not counted as back", async () => {
		const transferNode = vi.fn();
		const { run, stored } = broker(before({ movedOut: { n4: held(4) }, retry: ["n4"] }), {
			issueNodeById: vi.fn(async () => at("n4", 4, OLD_ID)),
			transferNode
		});
		await expect(run("abort")).rejects.toThrow(/can be an old read: run it again in a few minutes/);
		expect(stored().movedOut.n4).toEqual(held(4));
		expect(transferNode).not.toHaveBeenCalled();
	});

	it("a move back that GitHub doesn't find is asked for again later before retire is named", async () => {
		const { run } = broker(before({ movedOut: { n4: held(4) }, retry: ["n4"] }), {
			issueNodeById: vi.fn(async () => undefined),
			issuesAt: vi.fn(async () => [])
		});
		await expect(run("abort")).rejects.toThrow(/Run abort again later.*If this stays, retire the chain: sudo gh-broker scrub retire/);
	});

	it("9: an issue that may be one the chain has in holding is not moved out again", async () => {
		const record = before({ movedOut: { "old-4": held(4) } });
		const gh = (read: number) => ({
			allIssues: vi.fn(async () => ({ count: 1, lowest: 9 })),
			issueNode: vi.fn(async () => ({ nodeId: "n9", repoId: OLD_ID, createdAt: iso(T0) })),
			issueOrigin: vi.fn(async () => ({ ...at("n9", 9, OLD_ID), createdAt: iso(T0), from: [HOLDING_ID] })),
			issueNodeById: vi.fn(async () => at("old-4", 1, read)),
			transferIssueToHolding: vi.fn(async () => ({ nodeId: "n9", number: 2 }))
		});
		const gone = gh(OLD_ID);
		const refused = broker(record, gone);
		await expect(refused.run("issue_transfer_out")).rejects.toThrow(
			/recorded twice.*Run issue_transfer_out again in a few minutes.*If it stays, run abort/
		);
		expect(gone.transferIssueToHolding).not.toHaveBeenCalled();
		const there = gh(HOLDING_ID);
		await broker(record, there).run("issue_transfer_out");
		expect(there.transferIssueToHolding).toHaveBeenCalledTimes(1);
	});

	it.each([
		["arrived", HOLDING_ID, 0],
		["not arrived", OLD_ID, 1]
	])("10: abort with an open move out, %s, ends with every issue back", async (_name, place, sends) => {
		let where = at("n4", place === OLD_ID ? 4 : 1, place);
		const transferIssueToHolding = vi.fn(async () => {
			where = at("n4", 1, HOLDING_ID);
			return { nodeId: "n4", number: 1 };
		});
		const { run, stored } = broker(before({ movedOut: { "pending:n4": held(4) } }), {
			issueNodeById: vi.fn(async () => where),
			transferIssueToHolding,
			transferNode: vi.fn(async () => ({ number: 9, fullName: REPO }))
		});
		for (let call = 0; call < 3 && stored().phase !== "aborted"; call++) await expect(run("abort")).resolves.toBeTruthy();
		expect(transferIssueToHolding).toHaveBeenCalledTimes(sends);
		expect(stored()).toMatchObject({ phase: "aborted", movedOut: { n4: { resolution: "returned" } } });
	});

	it.each([
		["issue_rebuild", 4, { original_number: 4, title: "t", body: "b" }],
		["placeholder_create", 5, {}]
	])("11: %s over an open move back creates nothing", async (action, moving, args) => {
		const id = `n${moving}`;
		const record = created({ transfers: { [id]: iso(T0) }, movedOut: { [id]: held(moving) } });
		const createIssue = vi.fn();
		const still = broker(record, { issueNodeById: vi.fn(async () => at(id, 1, HOLDING_ID)), createIssue }, NEW_ID);
		await expect(still.run(action, args)).rejects.toThrow(/Run issue_transfer_back.*Nothing was created/);
		const arrived = broker(record, { issueNodeById: vi.fn(async () => at(id, 4, NEW_ID)), createIssue }, NEW_ID);
		await expect(arrived.run(action, args)).rejects.toThrow(/had already arrived.*Nothing was created/);
		expect(arrived.stored().movedOut[id]).toMatchObject({ resolution: "transferred-back" });
		expect(createIssue).not.toHaveBeenCalled();
	});

	const origin = () => ({
		allIssues: vi.fn(async () => ({ count: 1, lowest: 9 })),
		issueNode: vi.fn(async () => ({ nodeId: "n9", repoId: OLD_ID, createdAt: iso(T0) })),
		issueOrigin: vi.fn(async () => ({ ...at("n9", 9, OLD_ID), createdAt: iso(T0), from: [HOLDING_ID] })),
		transferIssueToHolding: vi.fn(async () => ({ nodeId: "n9", number: 2 }))
	});

	it("9: an issue the chain has in holding under the same id is not moved out again", async () => {
		const gh = origin();
		const { run } = broker(before({ movedOut: { n9: held(9) } }), gh);
		await expect(run("issue_transfer_out")).rejects.toThrow(/issue #9 of .* is issue #9.*recorded twice/);
		expect(gh.transferIssueToHolding).not.toHaveBeenCalled();
	});

	it.each([
		["with the node kept", { landedNode: "n9" }],
		["with no node kept", {}]
	])("9: another issue of the same second is moved out beside a returned one %s", async (_what, kept) => {
		const gh = origin();
		const record = before({ movedOut: { "old-4": { originalNumber: 4, resolution: "returned", createdAt: iso(T0), ...kept } } });
		await broker(record, gh).run("issue_transfer_out");
		expect(gh.transferIssueToHolding).toHaveBeenCalledTimes(1);
	});

	it("9: nothing is moved when the record of that second can't be read", async () => {
		const gh = origin();
		const { run } = broker(before({ movedOut: { "old-4": held(4) } }), {
			...gh,
			issueNodeById: vi.fn(async () => {
				throw new Error("bad gateway");
			})
		});
		await expect(run("issue_transfer_out")).rejects.toThrow(/could not be told apart \(bad gateway\)/);
		expect(gh.transferIssueToHolding).not.toHaveBeenCalled();
	});

	it.each([
		["the session ends", (h: ReturnType<typeof broker>["h"]) => void (h.clock.t += 24 * 3_600_000), /hasn't confirmed/],
		[
			"the chain halts",
			(h: ReturnType<typeof broker>["h"]) => {
				const state = h.readState();
				state.scrubs["scrub-1"]!.chains[0]!.halt = { at: iso(T0), reason: "halted", kind: "squat" };
				h.store.write(state);
			},
			/the chain is halted: halted — what this call did on GitHub is not recorded in it/
		]
	])("8: no second request when %s during the pause", async (_what, happens, says) => {
		const transferNode = vi.fn().mockRejectedValue(noAnswer());
		const { h, run, stored } = broker(created(), { issueNodeById: vi.fn(async () => at("n4", 1, HOLDING_ID)), transferNode }, NEW_ID);
		Object.assign(h.service, { sleep: async () => happens(h) });
		await expect(run("issue_transfer_back", { originalNumber: 4 })).rejects.toThrow(says);
		expect(transferNode).toHaveBeenCalledTimes(1);
		expect(stored().transfers).toHaveProperty("n4");
	});

	it("12: a delete reserve looks first, and waits for a move that is not confirmed", async () => {
		const transferNode = vi.fn();
		const reserve = { kind: "delete", owner: "example-org", repo: "repo", session: "sess-1" };
		const record = before({ movedOut: { n4: held(4) }, transfers: { n4: iso(T0) } });
		// The delete reserve first proves that the owner's list shows the repo.
		const owners = {
			authenticatedLogin: vi.fn(async () => "repo-scrub"),
			ownerRepoList: vi.fn(async () => [{ id: OLD_ID, fullName: REPO }])
		};
		const still = broker(record, { ...owners, issueNodeById: vi.fn(async () => at("n4", 1, HOLDING_ID)), transferNode });
		await expect(still.run("reserve", reserve)).rejects.toThrow(
			/Issue #4 is being moved.*Run issue_transfer_out first, then reserve again.*Nothing was reserved/
		);
		expect(still.h.readState().reservation).toBeNull();
		expect(transferNode).not.toHaveBeenCalled();
		const arrived = broker(record, { ...owners, issueNodeById: vi.fn(async () => at("n4", 9, OLD_ID)), transferNode });
		await arrived.run("reserve", reserve).catch(() => undefined);
		expect(arrived.stored().movedOut.n4).toMatchObject({ resolution: "returned" });
		expect(arrived.stored().transfers).toBeUndefined();
	});

	it.each([404, 422, 403, 429])("16: a first move out refused with %i leaves nothing open", async (status) => {
		const { run, stored } = broker(before(), {
			allIssues: vi.fn(async () => ({ count: 1, lowest: 4 })),
			issueNode: vi.fn(async () => ({ nodeId: "n4", repoId: OLD_ID, createdAt: iso(T0) })),
			transferIssueToHolding: vi.fn().mockRejectedValue(failed(status))
		});
		await expect(run("issue_transfer_out")).rejects.toThrow();
		expect(stored().movedOut).toEqual({});
		expect(stored().transfers).toBeUndefined();
	});

	it("16: a first move out refused as forbidden in the answer leaves nothing open", async () => {
		const { run, stored } = broker(before(), {
			allIssues: vi.fn(async () => ({ count: 1, lowest: 4 })),
			issueNode: vi.fn(async () => ({ nodeId: "n4", repoId: OLD_ID, createdAt: iso(T0) })),
			transferIssueToHolding: vi.fn().mockRejectedValue(new GraphqlNoDataError("no", [{ type: "FORBIDDEN" }]))
		});
		await expect(run("issue_transfer_out")).rejects.toThrow();
		expect(stored().movedOut).toEqual({});
		expect(stored().transfers).toBeUndefined();
	});

	it("16: no answer first, then refused for good: the call names retire", async () => {
		const transferNode = vi.fn().mockRejectedValueOnce(noAnswer()).mockRejectedValue(failed(422));
		const { run } = broker(created(), { issueNodeById: vi.fn(async () => at("n4", 1, HOLDING_ID)), transferNode }, NEW_ID);
		await expect(run("issue_transfer_back", { originalNumber: 4 })).rejects.toThrow(
			/GitHub refuses to move issue #4.*sudo gh-broker scrub retire example-org\/repo --strand 1/
		);
		expect(transferNode).toHaveBeenCalledTimes(2);
	});
});

/** The library's own transfer to holding, over a GitHub that answers the mutation with `answer`. */
function answering(answer: Record<string, unknown>) {
	const request = vi.fn(async (_route: string, params: Record<string, unknown>) => ({
		data: String(params.query).includes("transferIssue") ? answer : { data: { repository: { id: "R_holding" } } }
	}));
	const real = scrubGithub(() => ({ request }) as never, "example-org/holding");
	const { run, stored } = broker(before(), {
		allIssues: vi.fn(async () => ({ count: 1, lowest: 4 })),
		issueNode: vi.fn(async () => ({ nodeId: "n4", repoId: OLD_ID, createdAt: iso(T0) })),
		issueNodeById: vi.fn(async () => at("n4", 4, OLD_ID)),
		transferIssueToHolding: (nodeId: string) => real.transferIssueToHolding(nodeId)
	});
	return { run: () => run("issue_transfer_out"), stored };
}

const about = (type: string, ...path: string[]) => ({ type, message: type, ...(path.length > 0 ? { path } : {}) });

describe("what counts as a refused move", () => {
	it.each([
		["an error below the mutation", { issue: null }, [about("NOT_FOUND", "transferIssue", "issue")]],
		["an error on a field under the mutation", null, [about("NOT_FOUND", "transferIssue", "issue")]],
		["data beside an error", { issue: null }, [about("NOT_FOUND", "transferIssue")]],
		["FORBIDDEN beside another error", null, [about("FORBIDDEN", "transferIssue"), about("INTERNAL", "transferIssue")]]
	])("%s is no answer: the entry stays", async (_what, transferIssue, errors) => {
		const t = answering({ data: { transferIssue }, errors });
		await expect(t.run()).rejects.toThrow();
		expect(t.stored().movedOut).toHaveProperty("pending:n4");
		expect(t.stored().transfers).toHaveProperty("n4");
	});

	it.each([
		["NOT_FOUND", about("NOT_FOUND", "transferIssue"), 0],
		["UNPROCESSABLE", about("UNPROCESSABLE", "transferIssue"), 0],
		["RATE_LIMITED with no path", about("RATE_LIMITED"), 0],
		// A missing right keeps the operation spent.
		["FORBIDDEN", about("FORBIDDEN", "transferIssue"), 1]
	])("%s alone ends the entry", async (_what, error, spent) => {
		const t = answering({ data: { transferIssue: null }, errors: [error] });
		const budget = t.stored().sessions[0]!.remaining.transfersOut!;
		await expect(t.run()).rejects.toThrow();
		expect(t.stored().movedOut).toEqual({});
		expect(t.stored().transfers).toBeUndefined();
		expect(t.stored().sessions[0]!.remaining.transfersOut).toBe(budget - spent);
	});
});

describe("what counts as a refunded delete or pin", () => {
	const not = [about("NOT_FOUND", "deleteIssue")];

	it.each<[string, "deleteIssue" | "pinIssue" | "unpinIssue", unknown, unknown[], boolean]>([
		["a delete refused outright", "deleteIssue", null, not, true],
		["a delete with data beside the error", "deleteIssue", { clientMutationId: null }, not, false],
		["a delete with an error below it", "deleteIssue", null, [about("NOT_FOUND", "deleteIssue", "issue")], false],
		["a pin with data beside the error", "pinIssue", { issue: null }, [about("NOT_FOUND", "pinIssue")], false],
		["an unpin with data beside the error", "unpinIssue", { issue: null }, [about("NOT_FOUND", "unpinIssue")], false]
	])("%s", async (_what, call, data, errors, refunded) => {
		const request = vi.fn(async () => ({ data: { data: { [call]: data }, errors } }));
		const real = scrubGithub(() => ({ request }) as never, "example-org/holding");
		const error: unknown = await real[call]("n4").catch((err: unknown) => err);
		const { h } = broker(before());
		expect(Reflect.get(h.service, "isRefundable").call(h.service, error)).toBe(refunded);
	});
});

/** Root's commands over the same store. */
function root(h: ReturnType<typeof broker>["h"], over: Record<string, unknown> = {}) {
	const out: string[] = [];
	const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
	const deps = {
		log: (line: string) => void out.push(line),
		error: (line: string) => void out.push(line),
		now: () => T0 + 60 * 60_000,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: never, expected: string) => writeScrubFile(path, state, owner, { expected }),
		holdingRepoId: async () => HOLDING_ID,
		audit: () => {},
		...over
	};
	const run = (command: string, ...args: string[]) =>
		scrubCommand(command, [REPO, ...args], { otp: { statePath: join(h.dir, "otp.json") } } as never, deps as never);
	return { out, run };
}

describe("root's commands over an open move", () => {
	it("15: clearing an old claim leaves the move it stood for open", async () => {
		const record = created({ claim: { number: 4, intent: "transfer-back", at: iso(T0) } });
		const { h, stored } = broker(record, {}, NEW_ID);
		const r = root(h, { issueNodeById: async () => at("n4", 1, HOLDING_ID), issueAt: async () => undefined });
		expect(await r.run("resolve", "claim")).toBe(0);
		expect(stored().claim).toBeNull();
		expect(stored().transfers).toEqual({ n4: iso(T0) });
	});

	it("clearing a claim records a move that has arrived", async () => {
		const record = created({ claim: { number: 4, intent: "transfer-back", at: iso(T0) }, transfers: { n4: iso(T0) } });
		const { h, stored } = broker(record, {}, NEW_ID);
		const r = root(h, { issueNodeById: async () => at("n4", 4, NEW_ID) });
		expect(await r.run("resolve", "claim")).toBe(0);
		expect(stored().movedOut.n4).toMatchObject({ resolution: "transferred-back" });
		expect(stored().transfers).toBeUndefined();
	});

	it("14: retire records a move that has arrived instead of naming it", async () => {
		const record = created({ transfers: { n4: iso(T0) } });
		const { h, stored } = broker(record, {}, NEW_ID);
		const r = root(h, { issueNodeById: async () => at("n4", 4, NEW_ID) });
		await r.run("retire", "--strand", "0");
		expect(stored().movedOut.n4).toMatchObject({ resolution: "transferred-back" });
		expect(r.out.join("\n")).not.toContain("never confirmed it");
	});

	it("14: retire never says both that nothing will move an issue and that a move of it is open", async () => {
		const record = before({ movedOut: { n4: held(4) }, transfers: { n4: iso(T0) } });
		const { h } = broker(record);
		const r = root(h, { issueNodeById: async () => at("n4", 1, HOLDING_ID) });
		await r.run("retire");
		const text = r.out.join("\n");
		expect(text).toContain(`In the holding repo or already in ${REPO}, as a transfer back got no answer (1): #4`);
		expect(text).not.toContain("nothing will move them back");
	});

	it("18: after a returned issue on the wrong number is accepted, it is recorded once and nothing is open", async () => {
		const record = created({
			transfers: { n4: iso(T0) },
			halt: { at: iso(T0), kind: "shift", reason: "landed elsewhere", intent: "transfer-back", originalNumber: 4, landed: 5, nodeId: "n4" }
		} as Partial<ChainRecord>);
		const { h, stored } = broker(record, {}, NEW_ID);
		expect(await root(h).run("resume", "--accept-shift")).toBe(0);
		expect(stored().movedOut.n4).toMatchObject({ resolution: "transferred-back" });
		expect(Object.keys(stored().movedOut)).toEqual(["n4"]);
		expect(stored().transfers).toBeUndefined();
	});
});

describe("a move sent again that worked, when it can't be recorded", () => {
	const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

	/** Another writer gets in before every save once `sent` says the request has gone out. */
	const unsavable = (h: ReturnType<typeof broker>["h"], sent: () => boolean): void => {
		const write = h.store.write.bind(h.store);
		vi.spyOn(h.store, "write").mockImplementation((state, lines) => {
			if (sent()) writeScrubFile(h.statePath, h.readState(), OWNER);
			write(state, lines);
		});
	};

	it("says the issue reached the holding repo", async () => {
		let where = at("n4", 4, OLD_ID);
		const transferIssueToHolding = vi.fn(async () => {
			where = at("n4", 1, HOLDING_ID);
			return { nodeId: "n4", number: 1 };
		});
		const { h, run } = broker(before({ movedOut: { "pending:n4": held(4) } }), {
			issueNodeById: vi.fn(async () => where),
			allIssues: vi.fn(async () => ({ count: 2, lowest: 5 })),
			transferIssueToHolding
		});
		unsavable(h, () => transferIssueToHolding.mock.calls.length > 0);
		await expect(run("issue_transfer_out")).rejects.toThrow("issue #4 was transferred to holding — this is not recorded: ");
	});

	it("says the number the issue went back under", async () => {
		const transferNode = vi.fn(async () => ({ number: 9, fullName: REPO }));
		const { h, run } = broker(before({ movedOut: { n4: held(4) }, transfers: { n4: iso(T0) } }), {
			issueNodeById: vi.fn(async () => at("n4", 1, HOLDING_ID)),
			transferNode
		});
		unsavable(h, () => transferNode.mock.calls.length > 0);
		await expect(run("abort")).rejects.toThrow("issue #4 was transferred back as #9 — this is not recorded: ");
	});

	it("says it too where moving issues out first sends an open move back again", async () => {
		const transferNode = vi.fn(async () => ({ number: 9, fullName: REPO }));
		const { h, run } = broker(before({ movedOut: { n4: held(4) }, transfers: { n4: iso(T0) } }), {
			issueNodeById: vi.fn(async () => at("n4", 1, HOLDING_ID)),
			transferNode
		});
		unsavable(h, () => transferNode.mock.calls.length > 0);
		await expect(run("issue_transfer_out")).rejects.toThrow("issue #4 was transferred back as #9 — this is not recorded: ");
	});
});
