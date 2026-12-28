/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-abort-lookup.test.vitest.mts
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
 * `abort` sends a transfer back that failed only after GitHub says where the issue is (#386).
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { GraphqlNoDataError, scrubGithub } from "../src/scrub/github.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OLD_ID = 11;
const HOLDING_ID = 22;
const RETIRE = `sudo gh-broker scrub retire ${REPO}`;

type Node = { nodeId: string; number: number; repoDatabaseId: number } | undefined;

const out = (originalNumber: number) => ({ originalNumber, resolution: "in-holding" as const });
const inHolding = async (nodeId: string): Promise<Node> => ({ nodeId, number: 12, repoDatabaseId: HOLDING_ID });
const failed = (status: number, message = "failed") => Object.assign(new Error(message), { status });

/** A chain before any delete with these issues out, and what GitHub says about each. */
function setup(numbers: number[], over: Partial<ChainRecord> = {}, node: (id: string) => Promise<Node> = inHolding) {
	const movedOut = Object.fromEntries(numbers.map((n) => [`node-${n}`, out(n)]));
	const issueNodeById = vi.fn(node);
	const transferNode = vi.fn(async (_nodeId: string, fullName: string): Promise<{ number: number; fullName: string; nodeId?: string }> => ({
		number: 9,
		fullName
	}));
	const identity = vi.fn(async (): Promise<{ id: number; fullName: string; private?: boolean } | undefined> => ({
		id: OLD_ID,
		fullName: REPO,
		private: true
	}));
	const h = restoreHarness(
		scrubFixture([
			chain({
				phase: "moved-out",
				newId: null,
				create: { attempted: null, confirmed: null },
				delete: { attempted: null, confirmed: null },
				movedOut,
				...over
			})
		]),
		{ issueNodeById, transferNode, identity }
	);
	// The harness names no repo ids, and a read of an issue needs the holding repo's.
	Object.assign(h.service, { repoIds: () => ({ holdingId: HOLDING_ID }) });
	const abort = () => h.call(actionArgs({ action: "abort" }));
	const stored = () => h.readState().scrubs["scrub-1"]!.chains[0]!;
	const budget = () => stored().sessions[0]!.remaining.abortTransfers;
	return { h, abort, stored, budget, issueNodeById, transferNode, identity };
}

/** The refusal's text; empty when the call didn't refuse. */
const refusal = (call: Promise<unknown>): Promise<string> =>
	call.then(
		() => "",
		(err: unknown) => (err as Error).message
	);

describe("a transfer back that failed", () => {
	it("without an answer is looked up in the same call, and found in the old repo without a transfer", async () => {
		const t = setup([1, 2, 3, 4, 5], {}, async (nodeId) => ({ nodeId, number: 31, repoDatabaseId: OLD_ID }));
		t.transferNode.mockRejectedValueOnce(new Error("no answer"));
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, numberAfterReturn: 31 });
		for (const n of [2, 3, 4]) await expect(t.abort()).resolves.toMatchObject({ returned: n });
		await expect(t.abort()).resolves.toMatchObject({ returned: 5, phase: "aborted" });
		expect(t.transferNode).toHaveBeenCalledTimes(5);
		expect(t.budget()).toBe(0);
		expect(t.stored().movedOut["node-1"]).toEqual({ originalNumber: 1, resolution: "returned", landedNode: "node-1" });
		expect(t.h.manual()).toContain("issue #1 returned as #31");
	});

	it("is recorded as one to read before it is sent", async () => {
		const t = setup([1]);
		let during: unknown;
		t.transferNode.mockImplementationOnce(async () => {
			during = (t.stored() as { retry?: string[] }).retry;
			throw new Error("no answer");
		});
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, phase: "aborted" });
		expect(during).toEqual(["node-1"]);
		expect((t.stored() as { retry?: string[] }).retry ?? []).toEqual([]);
	});

	it.each<[string, Error]>([
		["a rate limit", failed(429, "slow down")],
		["a rate limit in the answer", new GraphqlNoDataError("no data", [{ type: "RATE_LIMITED" }])]
	])("that is %s leaves nothing to read", async (_name, err) => {
		const t = setup([1]);
		t.transferNode.mockRejectedValueOnce(err);
		await expect(t.abort()).rejects.toThrow(/refunded/);
		expect((t.stored() as { retry?: string[] }).retry ?? []).toEqual([]);
	});

	it("on a chain halted meanwhile still gives the op back and says why it failed", async () => {
		const t = setup([1]);
		t.transferNode.mockImplementationOnce(async () => {
			const state = t.h.readState();
			state.scrubs["scrub-1"]!.chains[0]!.halt = { at: iso(T0), reason: "halted meanwhile", kind: "squat" };
			t.h.store.write(state);
			throw failed(429, "slow down");
		});
		await expect(t.abort()).rejects.toThrow(/slow down.*refunded/);
		expect(t.budget()).toBe(5);
		expect((t.stored() as { retry?: string[] }).retry ?? []).toEqual([]);
	});

	it("because the old repo is gone leaves nothing to read, and names the way to end the chain", async () => {
		const t = setup([1]);
		t.identity.mockResolvedValue(undefined);
		const text = await refusal(t.abort());
		expect(text).toContain("has nowhere to land");
		expect(text).toContain(RETIRE);
		expect((t.stored() as { retry?: string[] }).retry ?? []).toEqual([]);
	});

	it("is sent again only after GitHub says the issue is in holding", async () => {
		const t = setup([1]);
		t.transferNode.mockRejectedValueOnce(new Error("no answer"));
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, phase: "aborted" });
		expect(t.issueNodeById).toHaveBeenCalledWith("node-1");
		// Two reads between the requests: the look at where it is, then the read of its lock.
		const [first, second] = t.transferNode.mock.invocationCallOrder;
		expect(t.issueNodeById.mock.invocationCallOrder.filter((at) => at > first! && at < second!)).toHaveLength(2);
		expect(t.transferNode).toHaveBeenCalledTimes(2);
		expect(t.stored()).toMatchObject({ movedOut: { "node-1": { resolution: "returned" } } });
		expect((t.stored() as { retry?: string[] }).retry ?? []).toEqual([]);
	});

	it("that GitHub refuses again is handed to a person", async () => {
		const t = setup([1]);
		t.transferNode.mockRejectedValue(failed(422, "it can't be moved"));
		await expect(t.abort()).rejects.toThrow(/refunded/);
		const text = await refusal(t.abort());
		expect(text).toContain("refused to transfer issue #1 back to example-org/repo (it can't be moved)");
		expect(text).toContain("https://github.com/example-org/holding/issues/12");
		expect(text).toContain("Run abort again");
		expect(t.budget()).toBe(5);
	});

	it.each<[string, Error]>([
		["a 403", failed(403, "forbidden\nhere")],
		["a forbidden answer", new GraphqlNoDataError("forbidden\nhere", [{ type: "FORBIDDEN" }])]
	])("that GitHub refuses with %s is handed to a person too, with the op spent", async (_name, err) => {
		const t = setup([1]);
		t.transferNode.mockRejectedValue(err);
		await expect(t.abort()).rejects.toThrow("forbidden");
		const text = await refusal(t.abort());
		expect(text).toContain("refused to transfer issue #1 back to example-org/repo (forbidden");
		expect(text).toContain("https://github.com/example-org/holding/issues/12");
		expect(text).not.toContain("forbidden\nhere");
		expect(text).not.toContain("refunded");
		expect(t.budget()).toBe(3);
	});

	it("may arrive after a read showed the issue in holding: the second send is refused and the same call records it", async () => {
		let arrived = false;
		const t = setup([1], {}, async (nodeId) => (arrived ? { nodeId, number: 31, repoDatabaseId: OLD_ID } : inHolding(nodeId)));
		t.transferNode.mockRejectedValueOnce(new Error("no answer")).mockImplementationOnce(async () => {
			arrived = true;
			throw failed(422);
		});
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, numberAfterReturn: 31, phase: "aborted" });
		expect(t.transferNode).toHaveBeenCalledTimes(2);
		expect(t.budget()).toBe(4);
	});

	it("that GitHub refuses takes its turn with the other refused one", async () => {
		const t = setup([1, 2]);
		t.transferNode.mockRejectedValue(failed(422));
		for (let i = 0; i < 4; i++) await expect(t.abort()).rejects.toThrow();
		expect(t.transferNode.mock.calls.map(([nodeId]) => nodeId)).toEqual(["node-1", "node-2", "node-1", "node-2"]);
	});
});

describe("what a read says about an issue to send again", () => {
	const retry = { retry: ["node-1"] } as Partial<ChainRecord>;

	it.each<[string, (id: string) => Promise<Node>, RegExp]>([
		[
			"another repo",
			async (nodeId) => ({ nodeId, number: 4, repoDatabaseId: 33 }),
			/#1 is in another repo \(id 33\).*into the holding repo/
		],
		["nothing", async () => undefined, /#1 is not found by GitHub/]
	])("%s: nothing is sent or recorded, and the refusal names the way on", async (_name, node, why) => {
		const t = setup([1], retry, node);
		const text = await refusal(t.abort());
		expect(text).toMatch(why);
		expect(text).toContain(RETIRE);
		expect(t.transferNode).not.toHaveBeenCalled();
		expect(t.budget()).toBe(5);
		expect(t.stored().movedOut["node-1"]).toEqual(out(1));
	});

	it("a failure: the refusal says to run abort again, on one line, and names no retire command", async () => {
		const t = setup([1], retry, async () => {
			throw new Error("bad\ngateway");
		});
		const text = await refusal(t.abort());
		expect(text).toMatch(/#1 could not be read \(bad.*gateway\): run abort again/);
		expect(text).not.toContain("\n");
		expect(text).not.toContain(RETIRE);
		expect(t.transferNode).not.toHaveBeenCalled();
		expect(t.stored().movedOut["node-1"]).toEqual(out(1));
	});

	it("names every issue it skips", async () => {
		const t = setup([1, 2], { retry: ["node-1", "node-2"] } as Partial<ChainRecord>, async (nodeId) =>
			nodeId === "node-1" ? { nodeId, number: 4, repoDatabaseId: 33 } : undefined
		);
		const text = await refusal(t.abort());
		expect(text).toMatch(/#1 is in another repo.*#2 is not found by GitHub/);
		expect(text).toContain(RETIRE);
	});

	it("leaves the others to be returned", async () => {
		const t = setup([1, 2], { retry: ["node-1", "node-2"] } as Partial<ChainRecord>, async (nodeId) =>
			nodeId === "node-1" ? undefined : inHolding(nodeId)
		);
		await expect(t.abort()).resolves.toMatchObject({ returned: 2 });
		expect(t.transferNode).toHaveBeenCalledWith("node-2", REPO);
	});
});

describe("the returned issue's node", () => {
	it("is stored", async () => {
		const t = setup([1]);
		t.transferNode.mockResolvedValueOnce({ number: 9, fullName: REPO, nodeId: "node-new" });
		await t.abort();
		expect(t.stored().movedOut["node-1"]).toEqual({ originalNumber: 1, resolution: "returned", landedNode: "node-new" });
	});

	it("may be missing from the answer", async () => {
		const t = setup([1]);
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, phase: "aborted" });
		expect(t.stored().movedOut["node-1"]).toEqual({ originalNumber: 1, resolution: "returned" });
	});

	it("is asked for with the transfer back", async () => {
		const request = vi.fn(async (_route: string, params: Record<string, unknown>) => ({
			data: String(params.query).includes("transferIssue")
				? { data: { transferIssue: { issue: { id: "node-new", number: 9 } } } }
				: { data: { repository: { id: "R_old" } } }
		}));
		const gh = scrubGithub(() => ({ request }) as never, "example-org/holding");
		await expect(gh.transferNode("node-1", REPO)).resolves.toEqual({ nodeId: "node-new", number: 9, fullName: REPO });
		expect(String(request.mock.calls.at(-1)![1].query)).toContain("issue{id number}");
	});
});

describe("the list of issues to read", () => {
	it("rejects the state file when it isn't a list of node ids", () => {
		const t = setup([1]);
		const file = JSON.parse(readFileSync(t.h.statePath, "utf8")) as { scrubs: Record<string, { chains: Array<Record<string, unknown>> }> };
		file.scrubs["scrub-1"]!.chains[0]!.retry = [1];
		writeFileSync(t.h.statePath, JSON.stringify(file));
		expect(readScrubFile(t.h.statePath).status).toBe("corrupt");
	});

	it("rejects the state file when a returned issue's node isn't a string", () => {
		const t = setup([1]);
		const file = JSON.parse(readFileSync(t.h.statePath, "utf8")) as { scrubs: Record<string, { chains: Array<Record<string, unknown>> }> };
		file.scrubs["scrub-1"]!.chains[0]!.movedOut = { "node-1": { originalNumber: 1, resolution: "returned", landedNode: 7 } };
		writeFileSync(t.h.statePath, JSON.stringify(file));
		expect(readScrubFile(t.h.statePath).status).toBe("corrupt");
	});

	it("is not needed in a state file written before it", () => {
		const t = setup([1]);
		expect(readScrubFile(t.h.statePath).status).toBe("ok");
		expect(t.stored().movedOut["node-1"]).toEqual(out(1));
	});
});
