/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-late-transfers.test.vitest.mts
 *	@Date: 2026-12-22T00:00:00-08:00 (1797926400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T00:00:00-08:00 (1797926400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** Transfers that got no answer (#383): the entry in `transfers`, the 10 minutes, and what waits for them. */

import { describe, it, expect, afterAll, vi } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { harness, cleanHarnessDirs, chainFixture, grantFixture, iso, T0 } from "./scrub-batch-harness.mjs";
import { answerWith, noAnswer, realError } from "./scrub-real-errors.mjs";
import { readScrubFile } from "../src/scrub/store.ts";

afterAll(() => cleanHarnessDirs());

const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const MINUTE = 60_000;
type Harness = ReturnType<typeof harness>;
const chainOf = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains[0]!;

const outSession = {
	openedAt: iso(T0),
	expiresAt: iso(T0 + 10 * 86_400_000),
	declared: { transfersOut: 5, abortTransfers: 5 },
	remaining: { transfersOut: 3, abortTransfers: 3 },
	globalShare: 500
};

/** A chain that is about to move its issue #4 into holding. */
const outChain = (over: Record<string, unknown> = {}) =>
	chainFixture({ phase: "snapshotted", sessions: [outSession], movedOut: {}, ...over });

/** The old repo has issue #4 (node-4), and the transfer to holding gets no answer. */
function transferHangs(h: Harness): void {
	fn(h.github.allIssues).mockResolvedValue({ count: 1, lowest: 4 });
	fn(h.github.transferIssueToHolding).mockImplementation(async () => {
		throw await noAnswer();
	});
}
const stillInOldRepo = (h: Harness): void =>
	void fn(h.github.issueNodeById).mockResolvedValue({ nodeId: "node-4", number: 4, repoDatabaseId: 11 });
const inHolding = (h: Harness): void =>
	void fn(h.github.issueNodeById).mockResolvedValue({ nodeId: "node-4", number: 1, repoDatabaseId: 2 });

describe("a transfer to holding that got no answer", () => {
	it("20: keeps its record and its entry, and a second call waits while the issue is still in the old repo", async () => {
		const h = harness({ chains: [outChain()] });
		transferHangs(h);
		const sentAt = iso(h.clock.t);
		await expect(h.call({ action: "issue_transfer_out", ...ARGS })).rejects.toThrow();
		expect(chainOf(h).movedOut["pending:node-4"]).toBeDefined();
		expect(Object.keys(chainOf(h).transfers ?? {})).toEqual(["node-4"]);
		stillInOldRepo(h);
		h.clock.t += MINUTE;
		const before = chainOf(h);
		await expect(h.call({ action: "issue_transfer_out", ...ARGS })).rejects.toThrow(
			new RegExp(
				`^A transfer of issue #4 of example-org/repo was sent at ${before.transfers!["node-4"]} and got no answer\\. It can still arrive\\. Run this again after `
			)
		);
		expect(chainOf(h).movedOut["pending:node-4"]).toBeDefined();
		expect(sentAt <= before.transfers!["node-4"]!).toBe(true);
	});

	it("20: after 10 minutes the record is dropped and the issue is found again", async () => {
		const h = harness({ chains: [outChain()] });
		transferHangs(h);
		await expect(h.call({ action: "issue_transfer_out", ...ARGS })).rejects.toThrow();
		stillInOldRepo(h);
		fn(h.github.transferIssueToHolding).mockResolvedValue({ nodeId: "node-4-holding", number: 1 });
		h.clock.t += 10 * MINUTE;
		await h.call({ action: "issue_transfer_out", ...ARGS });
		expect(chainOf(h).movedOut["pending:node-4"]).toBeUndefined();
		expect(chainOf(h).movedOut["node-4-holding"]).toMatchObject({ originalNumber: 4, resolution: "in-holding" });
		expect(chainOf(h).transfers ?? {}).toEqual({});
	});

	it("an entry older than 10 minutes is dropped when another is saved", async () => {
		const h = harness({ chains: [outChain({ transfers: { "node-old": iso(T0 - 10 * MINUTE) } })] });
		transferHangs(h);
		await expect(h.call({ action: "issue_transfer_out", ...ARGS })).rejects.toThrow();
		expect(Object.keys(chainOf(h).transfers ?? {})).toEqual(["node-4"]);
	});

	it("21: the issue shows up in holding after 5 minutes: it is recorded and the entry goes", async () => {
		const h = harness({ chains: [outChain()] });
		transferHangs(h);
		await expect(h.call({ action: "issue_transfer_out", ...ARGS })).rejects.toThrow();
		inHolding(h);
		fn(h.github.allIssues).mockResolvedValue({ count: 0, lowest: undefined });
		h.clock.t += 5 * MINUTE;
		await expect(h.call({ action: "issue_transfer_out", ...ARGS })).rejects.toThrow();
		expect(chainOf(h).movedOut["node-4"]).toMatchObject({ originalNumber: 4, resolution: "in-holding" });
		expect(chainOf(h).movedOut["pending:node-4"]).toBeUndefined();
		expect(chainOf(h).transfers ?? {}).toEqual({});
	});

	it("24: a transfer GitHub refused (404) takes its entry and its record back and refunds the budget", async () => {
		const h = harness({ chains: [outChain()] });
		fn(h.github.allIssues).mockResolvedValue({ count: 1, lowest: 4 });
		fn(h.github.transferIssueToHolding).mockRejectedValue(await realError(answerWith(404)));
		await expect(h.call({ action: "issue_transfer_out", ...ARGS })).rejects.toThrow(/nothing was written, and the op is refunded/);
		expect(chainOf(h).transfers ?? {}).toEqual({});
		expect(chainOf(h).movedOut["pending:node-4"]).toBeUndefined();
		expect(chainOf(h).sessions[0]!.remaining.transfersOut).toBe(3);
	});

	it("24c: the wait for the write slot moves the clock: the saved time is the one when the request went out", async () => {
		const h = harness({ chains: [outChain()] });
		fn(h.github.allIssues).mockResolvedValue({ count: 5, lowest: 4 });
		fn(h.github.transferIssueToHolding).mockResolvedValueOnce({ nodeId: "n1", number: 1 });
		await h.call({ action: "issue_transfer_out", ...ARGS });
		let seen = 0;
		fn(h.github.transferIssueToHolding).mockImplementation(async () => {
			seen = h.clock.t;
			throw await noAnswer();
		});
		await expect(h.call({ action: "issue_transfer_out", ...ARGS })).rejects.toThrow();
		expect(chainOf(h).transfers!["node-4"]).toBe(iso(seen));
		expect(seen).toBeGreaterThan(T0); // the pacer's wait did move the clock
	});

	it("24d: the wait is counted on the system clock, also when the store's floor is ahead of it", async () => {
		const h = harness({ chains: [outChain()] });
		const file = readScrubFile(h.statePath);
		if (file.status !== "ok") throw new Error("state unreadable");
		writeFileSync(h.statePath, JSON.stringify({ ...file.state, clockFloorMs: T0 + 30 * MINUTE }));
		h.store.read();
		transferHangs(h);
		await expect(h.call({ action: "issue_transfer_out", ...ARGS })).rejects.toThrow();
		stillInOldRepo(h);
		h.clock.t += 5 * MINUTE;
		await expect(h.call({ action: "issue_transfer_out", ...ARGS })).rejects.toThrow(/Run this again after /);
	});
});

describe("abort's transfer back that got no answer", () => {
	const two = { "node-1": { originalNumber: 1, resolution: "in-holding" }, "node-2": { originalNumber: 2, resolution: "in-holding" } };
	const backChain = (over: Record<string, unknown> = {}) => chainFixture({ sessions: [outSession], movedOut: two, ...over });
	const reserve = (h: Harness) => h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });

	it("22: a delete is refused for 10 minutes: at the reserve, in the call and in a draw", async () => {
		const h = harness({ chains: [backChain()], grants: [] });
		fn(h.github.transferNode).mockImplementation(async () => {
			throw await noAnswer();
		});
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow();
		expect(Object.keys(chainOf(h).transfers ?? {})).toEqual(["node-1"]);
		const sentAt = chainOf(h).transfers!["node-1"]!;
		// The entry holds the delete even once the records are settled: put the issues back as returned.
		const state = JSON.parse(readFileSync(h.statePath, "utf8"));
		state.scrubs["scrub-1"].chains[0].movedOut = {};
		writeFileSync(h.statePath, JSON.stringify(state));
		h.store.read();
		await expect(reserve(h)).rejects.toThrow(
			`A transfer of an issue of example-org/repo was sent at ${sentAt} and got no answer. It can still arrive. Run this again after ${iso(Date.parse(sentAt) + 10 * MINUTE)}. Nothing was reserved.`
		);
		h.clock.t += 10 * MINUTE;
		await reserve(h);
		expect(h.readState().reservation).not.toBeNull();
	});

	const addTransfer = (h: Harness, at: string): void => {
		const state = JSON.parse(readFileSync(h.statePath, "utf8"));
		state.scrubs["scrub-1"].chains[0].transfers = { "node-9": at };
		writeFileSync(h.statePath, JSON.stringify(state));
		h.store.read();
	};
	const repoDelete = (h: Harness) =>
		h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });

	it("22: an entry that appears after the reserve stops the delete call before the code is used", async () => {
		const h = harness({ chains: [backChain()] });
		await reserve(h);
		addTransfer(h, iso(T0));
		await expect(repoDelete(h)).rejects.toThrow(/got no answer\. It can still arrive\. Run this again after/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(fn(h.github.repoDelete)).not.toHaveBeenCalled();
	});

	it("22: an entry that appears during the last reads stops the save, so no DELETE goes out", async () => {
		const h = harness({ chains: [backChain()] });
		await reserve(h);
		fn(h.github.holdingIssues).mockImplementation(async () => {
			if (fn(h.gate.authorizeOnce).mock.calls.length > 0) addTransfer(h, iso(T0));
			return 0;
		});
		await expect(repoDelete(h)).rejects.toThrow(/got no answer\. It can still arrive\. Run this again after/);
		expect(h.gate.authorizeOnce).toHaveBeenCalled();
		expect(fn(h.github.repoDelete)).not.toHaveBeenCalled();
		expect(chainOf(h).delete.attempted).toBeNull();
	});

	it("24a: a second abort that is refused and refunded puts the first entry back with its time", async () => {
		const h = harness({ chains: [backChain()] });
		fn(h.github.transferNode).mockImplementationOnce(async () => {
			throw await noAnswer();
		});
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow();
		const first = chainOf(h).transfers!["node-1"]!;
		h.clock.t += MINUTE;
		fn(h.github.transferNode).mockRejectedValueOnce(await realError(answerWith(404)));
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(/nothing was written, and the op is refunded/);
		expect(chainOf(h).transfers!["node-1"]).toBe(first);
	});

	it("24b: two issues with an open transfer back: one is recorded, the other still holds the delete", async () => {
		const h = harness({ chains: [backChain({ transfers: { "node-2": iso(T0 - MINUTE) } })] });
		await h.call({ action: "abort", ...ARGS });
		expect(chainOf(h).movedOut["node-1"]).toMatchObject({ resolution: "returned" });
		expect(Object.keys(chainOf(h).transfers ?? {})).toEqual(["node-2"]);
	});

	it("24c: abort's saved time is the one when the request went out, after the write slot's wait", async () => {
		const h = harness({ chains: [backChain()] });
		await h.call({ action: "abort", ...ARGS });
		let seen = 0;
		fn(h.github.transferNode).mockImplementation(async () => {
			seen = h.clock.t;
			throw await noAnswer();
		});
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow();
		expect(chainOf(h).transfers!["node-2"]).toBe(iso(seen));
	});
});

describe("24e: a draw while a transfer is open", () => {
	it("is refused with no halt, and the item stays ready", async () => {
		const h = harness({ chains: [chainFixture({ transfers: { "node-9": iso(T0 - MINUTE) } })], grants: [grantFixture()] });
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/The item stays ready\.$/
		);
		expect(chainOf(h).halt).toBeNull();
		expect(h.readState().grants[0]!.items[0]!.status).toBe("ready");
	});
});

describe("25: the state file's `transfers`, `deleteSent` and `deleteCleared`", () => {
	const read = (h: Harness, mutate: (chain: Record<string, unknown>) => void) => {
		const state = JSON.parse(readFileSync(h.statePath, "utf8"));
		mutate(state.scrubs["scrub-1"].chains[0]);
		writeFileSync(h.statePath, JSON.stringify(state));
		return readScrubFile(h.statePath);
	};

	it("a state with and without the fields parses, and keeps them", () => {
		const h = harness({ chains: [chainFixture()] });
		expect(readScrubFile(h.statePath).status).toBe("ok");
		const reading = read(h, (c) => {
			c.transfers = { "node-1": iso(T0) };
			c.deleteSent = [iso(T0)];
			c.deleteCleared = iso(T0);
		});
		expect(reading.status).toBe("ok");
		if (reading.status === "ok") {
			const chain = reading.state.scrubs["scrub-1"]!.chains[0]!;
			expect(chain.transfers).toEqual({ "node-1": iso(T0) });
			expect(chain.deleteSent).toEqual([iso(T0)]);
			expect(chain.deleteCleared).toBe(iso(T0));
		}
	});

	it.each([
		["a transfer time that is not a time", (c: Record<string, unknown>) => (c.transfers = { "node-1": "soon" })],
		["transfers that is not an object", (c: Record<string, unknown>) => (c.transfers = ["x"])],
		["a deleteSent entry that is not a time", (c: Record<string, unknown>) => (c.deleteSent = ["x"])],
		["a deleteSent that is not a list", (c: Record<string, unknown>) => (c.deleteSent = iso(T0))],
		["a deleteCleared that is not a time", (c: Record<string, unknown>) => (c.deleteCleared = 5)]
	])("%s is refused like any other field", (_name, mutate) => {
		const h = harness({ chains: [chainFixture()] });
		expect(read(h, mutate).status).not.toBe("ok");
	});
});
