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

import { describe, it, expect, vi, afterAll } from "vitest";
import { confirmMove, lookAt, openMoves, recordArrival, type LookContext, type OpenMove, type Seen } from "../src/scrub/moves.ts";
import type { ChainRecord } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const OLD_ID = 11;
const NEW_ID = 42;
const HOLDING_ID = 22;
const YEAR = 366 * 24 * 3_600_000;

const held = (originalNumber: number, createdAt = iso(T0)) => ({ originalNumber, resolution: "in-holding" as const, createdAt });
const failed = (status: number, message = "failed") => Object.assign(new Error(message), { status });
const before = (over: Partial<ChainRecord> = {}): ChainRecord =>
	chain({ phase: "moved-out", newId: null, nextNumber: 1, movedOut: {}, delete: { attempted: null, confirmed: null }, ...over });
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
		expect((await m.run()).is).toBe("refused");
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
	const state = scrubFixture([record]);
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
});
