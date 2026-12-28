/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-never-sent.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** A move whose request never went out: nothing is recorded as sent, and the op comes back or the refusal says why not. */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, cleanHarnessDirs, chainFixture, iso, T0 } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const NAME = "example-org/repo";
type Harness = ReturnType<typeof harness>;
const chainOf = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains[0]!;
const inHolding = (originalNumber: number) => ({ originalNumber, resolution: "in-holding" as const });

const sessionWith = (budget: string) => ({
	openedAt: iso(T0),
	expiresAt: iso(T0 + 10 * 86_400_000),
	declared: { [budget]: 5 },
	remaining: { [budget]: 3 },
	globalShare: 500
});

interface Move {
	budget: string;
	node: string;
	start: () => Harness;
	call: (h: Harness) => Promise<unknown>;
	send: (h: Harness) => unknown;
}

function withRepo(h: Harness, id: number): Harness {
	fn(h.github.identity).mockImplementation(async (fullName: string) => (fullName === NAME ? { id, fullName, private: true } : undefined));
	return h;
}

const out: Move = {
	budget: "transfersOut",
	node: "node-4",
	start: () => {
		const h = harness({ chains: [chainFixture({ phase: "snapshotted", sessions: [sessionWith("transfersOut")], movedOut: {} })] });
		fn(h.github.allIssues).mockResolvedValue({ count: 1, lowest: 4 });
		return h;
	},
	call: (h) => h.call({ action: "issue_transfer_out", ...ARGS }),
	send: (h) => h.github.transferIssueToHolding
};

const abort: Move = {
	budget: "abortTransfers",
	node: "node-1",
	start: () => {
		const h = harness({
			chains: [chainFixture({ sessions: [sessionWith("abortTransfers")], movedOut: { "node-1": inHolding(1) } })]
		});
		fn(h.github.issueNodeById).mockResolvedValue({ nodeId: "node-1", number: 3, repoDatabaseId: 2 });
		return withRepo(h, 11);
	},
	call: (h) => h.call({ action: "abort", ...ARGS }),
	send: (h) => h.github.transferNode
};

const back: Move = {
	budget: "transfersBack",
	node: "node-1",
	start: () => {
		const at = iso(T0);
		const h = harness({
			chains: [
				chainFixture({
					phase: "created",
					newId: 42,
					sessions: [sessionWith("transfersBack")],
					delete: { attempted: at, confirmed: at },
					create: { attempted: at, confirmed: at },
					movedOut: { "node-1": inHolding(1) }
				})
			]
		});
		fn(h.github.issueNodeById).mockResolvedValue({ nodeId: "node-1", number: 101, repoDatabaseId: 2 });
		Object.assign(h.github, { issueAt: vi.fn(async () => undefined) });
		return withRepo(h, 42);
	},
	call: (h) => h.call({ action: "issue_transfer_back", originalNumber: 1, ...ARGS }),
	send: (h) => h.github.transferNode
};

/** Nothing went out, nothing is left of the move, and the session has what `left` says. */
function expectUnsent(h: Harness, move: Move, left = 3): void {
	expect(fn(move.send(h))).not.toHaveBeenCalled();
	expect(Object.keys(chainOf(h).transfers ?? {})).toEqual([]);
	expect(chainOf(h).movedOut[`pending:${move.node}`]).toBeUndefined();
	expect(chainOf(h).claim).toBeNull();
	expect(chainOf(h).sessions[0]!.remaining[move.budget]).toBe(left);
}

describe("a request that never went out", () => {
	it.each<[string, Move]>([
		["issue_transfer_out", out],
		["abort", abort],
		["issue_transfer_back", back]
	])("gives %s its op back where the move's entry can't be saved", async (_name, move) => {
		const h = move.start();
		const write = h.store.write.bind(h.store);
		vi.spyOn(h.store, "write").mockImplementation((...args: Parameters<typeof write>) => {
			if (Object.keys(args[0].scrubs["scrub-1"]!.chains[0]!.transfers ?? {}).length > 0) throw new Error("disk full");
			return write(...args);
		});
		await expect(move.call(h)).rejects.toThrow(/was not sent: .*disk full.*the op is refunded/);
		expectUnsent(h, move);
	});

	const spent = (h: Harness, move: Move): boolean => (chainOf(h).sessions[0]!.remaining[move.budget] ?? 0) < 3;

	it.each<[string, Move]>([
		["issue_transfer_out", out],
		["abort", abort],
		["issue_transfer_back", back]
	])("says %s's op stays counted where the chain was halted while the call waited", async (_name, move) => {
		const h = move.start();
		const { pacer } = h.service as unknown as { pacer: { acquire: () => Promise<void> } };
		vi.spyOn(pacer, "acquire").mockImplementation(async () => {
			// Only once the call has spent its op, which is the wait before the request.
			if (!spent(h, move)) return;
			await h.store.run(() => {
				const read = h.store.read();
				if (!read.ok) throw new Error("state unreadable");
				const scrub = read.state.scrubs["scrub-1"]!;
				const halt = { at: iso(T0), reason: "a test halt", kind: "shift" as const };
				const chains = scrub.chains.map((c) => ({ ...c, halt }));
				h.store.write({ ...read.state, scrubs: { ...read.state.scrubs, "scrub-1": { ...scrub, chains } } });
			});
		});
		await expect(move.call(h)).rejects.toThrow(/was not sent: .*a test halt.*the op stays counted/);
		expect(fn(move.send(h))).not.toHaveBeenCalled();
		expect(Object.keys(chainOf(h).transfers ?? {})).toEqual([]);
		expect(chainOf(h).movedOut[`pending:${move.node}`]).toBeUndefined();
		expect(chainOf(h).sessions[0]!.remaining[move.budget]).toBe(2);
	});

	// A move out reads nothing between its spend and its first request, so it has no such row.
	it.each<[string, Move, number]>([
		["abort", abort, 11],
		["issue_transfer_back", back, 42]
	])("gives %s its op back where the read of the destination times out", async (_name, move, id) => {
		const h = move.start();
		fn(h.github.identity).mockImplementation(async () => {
			if (spent(h, move)) throw new Error("the read timed out");
			return { id, fullName: NAME, private: true };
		});
		await expect(move.call(h)).rejects.toThrow(/was not sent: .*the read timed out.*the op is refunded/);
		expectUnsent(h, move);
	});
});
