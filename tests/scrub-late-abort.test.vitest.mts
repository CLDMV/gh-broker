/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-late-abort.test.vitest.mts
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

/** `abort` and a DELETE that hangs or got no answer (#383, design tests 15 to 19). */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, cleanHarnessDirs, chainFixture, grantFixture, iso, T0 } from "./scrub-batch-harness.mjs";
import { noAnswer } from "./scrub-real-errors.mjs";

afterAll(() => cleanHarnessDirs());

const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const MINUTE = 60_000;
const DAY = 86_400_000;
type Harness = ReturnType<typeof harness>;
const chainOf = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains[0]!;

/** A session that outlasts the two days some rows wait. */
const longSession = {
	openedAt: iso(T0),
	expiresAt: iso(T0 + 10 * DAY),
	declared: { abortTransfers: 5 },
	remaining: { abortTransfers: 3 },
	globalShare: 500
};

/** The DELETE never answers until `settle` is called. */
function hangingDelete(h: Harness): { settle: (err?: unknown) => void } {
	let settle: (err?: unknown) => void = () => {};
	fn(h.github.repoDelete).mockImplementation(
		() =>
			new Promise<void>((resolve, reject) => {
				settle = (err) => (err ? reject(err) : resolve());
			})
	);
	return { settle: (err) => settle(err) };
}

const reserve = (h: Harness) => h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
const deleteCall = (h: Harness) => h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
const sent = (h: Harness) => vi.waitFor(() => expect(fn(h.github.repoDelete)).toHaveBeenCalled());

function repoStays(h: Harness): void {
	fn(h.github.identity).mockImplementation(async (fullName: string) =>
		fullName === "example-org/repo" ? { id: 11, fullName } : undefined
	);
	fn(h.github.ownerRepoList).mockImplementation(async () => [{ id: 11, fullName: "example-org/repo" }]);
}
function repoGone(h: Harness): void {
	fn(h.github.identity).mockImplementation(async () => undefined);
	fn(h.github.ownerRepoList).mockImplementation(async () => []);
}

describe("15, 16: abort while the DELETE hangs moves nothing", () => {
	const noTransfer = (h: Harness): void => {
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
		expect(chainOf(h).sessions[0]!.remaining.abortTransfers).toBe(3);
	};
	const abortRefusal = /^a (repo_delete|batch_draw) is already in flight for example-org\/repo in this daemon/;

	it("while a repo_delete call is running", async () => {
		const h = harness({ chains: [chainFixture({ sessions: [longSession] })] });
		const hang = hangingDelete(h);
		await reserve(h);
		const running = deleteCall(h).catch((e: Error) => e);
		await sent(h);
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(abortRefusal);
		noTransfer(h);
		hang.settle();
		await running;
	});

	it("while a batch draw's delete is running", async () => {
		const h = harness({ chains: [chainFixture({ sessions: [longSession] })], grants: [grantFixture()] });
		const hang = hangingDelete(h);
		const running = h
			.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS })
			.catch((e: Error) => e);
		await sent(h);
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(/^a batch_draw is already in flight for example-org\/repo/);
		noTransfer(h);
		hang.settle();
		await running;
	});

	it("after the reservation was cancelled", async () => {
		const h = harness({ chains: [chainFixture({ sessions: [longSession] })] });
		const hang = hangingDelete(h);
		await reserve(h);
		const running = deleteCall(h).catch((e: Error) => e);
		await sent(h);
		expect(await h.call({ action: "cancel", reservationId: h.readState().reservation!.id, ...ARGS })).toMatchObject({
			note: expect.stringMatching(/isn't stopped by this/)
		});
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(abortRefusal);
		noTransfer(h);
		hang.settle();
		await running;
	});

	it("after 15 minutes", async () => {
		const h = harness({ chains: [chainFixture({ sessions: [longSession] })] });
		const hang = hangingDelete(h);
		await reserve(h);
		const running = deleteCall(h).catch((e: Error) => e);
		await sent(h);
		h.clock.t += 15 * MINUTE;
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(abortRefusal);
		noTransfer(h);
		hang.settle();
		await running;
	});

	it("16: a repeated repo_delete is refused and leaves the first call's reservation alone", async () => {
		const h = harness({ chains: [chainFixture({ sessions: [longSession] })] });
		const hang = hangingDelete(h);
		await reserve(h);
		const id = h.readState().reservation!.id;
		const running = deleteCall(h).catch((e: Error) => e);
		await sent(h);
		await expect(deleteCall(h)).rejects.toThrow(/^a repo_delete is already in flight for example-org\/repo/);
		expect(h.readState().reservation?.id).toBe(id);
		expect(fn(h.github.repoDelete)).toHaveBeenCalledTimes(1);
		hang.settle();
		await running;
	});

	it("after the call timed out without an answer, abort is refused for the entry", async () => {
		const h = harness({ chains: [chainFixture({ sessions: [longSession] })] });
		repoStays(h);
		fn(h.github.repoDelete).mockRejectedValue(await noAnswer());
		await reserve(h);
		await expect(deleteCall(h)).rejects.toThrow(/the delete failed/);
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(
			/^A delete of example-org\/repo was sent at .* GitHub didn't confirm it/
		);
		noTransfer(h);
	});
});

describe("17, 18, 19: abort after a DELETE that got no answer", () => {
	const unanswered = (at: number) => iso(at);

	it.each([
		["a minute", MINUTE],
		["two days", 2 * DAY]
	])("17: the repo still there, %s later: refused with the time and the command, nothing moved or spent", async (_name, wait) => {
		const at = unanswered(T0);
		const h = harness({
			chains: [chainFixture({ sessions: [longSession], delete: { attempted: at, confirmed: null }, deleteSent: [at] })]
		});
		repoStays(h);
		h.clock.t += wait;
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(
			`A delete of example-org/repo was sent at ${at} and GitHub didn't confirm it. It can still finish, so no issue was moved back. They are safe in the holding repo. Ask root to check it after ${iso(T0 + DAY)}: sudo gh-broker scrub resolve example-org/repo delete. Then open a session again and run abort.`
		);
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
		expect(chainOf(h).sessions[0]!.remaining.abortTransfers).toBe(3);
	});

	it("18: a minute later with the repo gone, abort confirms the delete and releases the lone entry", async () => {
		const at = unanswered(T0);
		const h = harness({
			chains: [chainFixture({ sessions: [longSession], delete: { attempted: at, confirmed: null }, deleteSent: [at] })]
		});
		repoGone(h);
		h.clock.t += MINUTE;
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(/the delete landed while its record was still attempted/);
		expect(chainOf(h).phase).toBe("deleted");
		expect(chainOf(h).delete.confirmed).not.toBeNull();
		expect(chainOf(h).deleteCleared).toBe(at);
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
	});

	it("19: after a restart the refusal comes from the record alone", async () => {
		const h = harness({ chains: [chainFixture({ sessions: [longSession] })] });
		repoStays(h);
		fn(h.github.repoDelete).mockRejectedValue(await noAnswer());
		await reserve(h);
		await expect(deleteCall(h)).rejects.toThrow(/the delete failed/);
		// A restart empties what the daemon keeps in memory; the state file keeps the rest.
		const memory = h.service as unknown as { createInFlight: Map<number, string>; running: Map<string, unknown> };
		memory.createInFlight.clear();
		memory.running.clear();
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(
			/^A delete of example-org\/repo was sent at .* GitHub didn't confirm it/
		);
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
	});
});

describe("18a, 18b: what an answered DELETE does to its entry", () => {
	it("18a: a 422 on the retry takes its own entry out, the earlier one stays and `attempted` stays", async () => {
		const earlier = iso(T0 - 2 * DAY);
		const h = harness({
			chains: [chainFixture({ delete: { attempted: earlier, confirmed: null, retries: 0 }, deleteSent: [earlier] })]
		});
		repoStays(h);
		const { answerWith, realError } = await import("./scrub-real-errors.mjs");
		fn(h.github.repoDelete).mockRejectedValue(await realError(answerWith(422)));
		await reserve(h);
		await expect(deleteCall(h)).rejects.toThrow(/the delete failed/);
		const chain = chainOf(h);
		expect(chain.deleteSent).toEqual([earlier]);
		expect(chain.delete.attempted).not.toBe(earlier);
	});

	it("18b: success but the repo is still in the owner's list: the entry stays and abort is refused at once", async () => {
		const h = harness({ chains: [chainFixture({ sessions: [longSession] })] });
		fn(h.github.identity).mockImplementation(async (fullName: string) => (fullName === "example-org/repo" ? undefined : undefined));
		fn(h.github.ownerRepoList).mockImplementation(async () => [{ id: 11, fullName: "example-org/repo" }]);
		fn(h.github.repoDelete).mockResolvedValue(undefined);
		await reserve(h);
		await expect(deleteCall(h)).rejects.toThrow(/the delete landed, but/);
		expect(chainOf(h).deleteSent).toHaveLength(1);
		repoStays(h);
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(/GitHub didn't confirm it/);
	});
});

// Waiting for #386's one function for saves after a wait: abort's save after its transfer does not yet
// re-check the chain's phase, so it would write `aborted` over `deleted`. Un-skip it with that function.
describe.skip("abort's save after its transfer (waits for #386)", () => {
	it("does not save `aborted` over a chain that was saved `deleted` while the transfer ran", async () => {
		const h = harness({ chains: [chainFixture({ sessions: [longSession] })] });
		fn(h.github.transferNode).mockImplementation(async () => {
			await h.store.run(() => {
				const read = h.store.read();
				if (!read.ok) throw new Error("state unreadable");
				const scrub = read.state.scrubs["scrub-1"]!;
				h.store.write({
					...read.state,
					scrubs: { ...read.state.scrubs, "scrub-1": { ...scrub, chains: scrub.chains.map((c) => ({ ...c, phase: "deleted" as const })) } }
				});
			});
			return { number: 9, fullName: "example-org/repo" };
		});
		await h.call({ action: "abort", ...ARGS }).catch(() => undefined);
		expect(chainOf(h).phase).toBe("deleted");
	});
});
