/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-late-answers.test.vitest.mts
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

/**
 * Requests that may still be on their way (#383): the DELETEs a chain sent without an answer (`deleteSent`),
 * the transfers sent and not yet recorded (`transfers`), what waits for them, and the one running action per repo.
 */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, cleanHarnessDirs, chainFixture, grantFixture, iso, T0 } from "./scrub-batch-harness.mjs";
import { answerWith, noAnswer, realError } from "./scrub-real-errors.mjs";

afterAll(() => cleanHarnessDirs());

const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const MINUTE = 60_000;

type Harness = ReturnType<typeof harness>;
const chainOf = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains[0]!;

async function reserveAndDelete(h: Harness): Promise<unknown> {
	await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
	return h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
}

/** The repo stays visible under its name, so only the DELETE's own answer is in play. */
function repoStays(h: Harness): void {
	fn(h.github.identity).mockImplementation(async (fullName: string) =>
		fullName === "example-org/repo" ? { id: 11, fullName } : undefined
	);
	fn(h.github.ownerRepoList).mockImplementation(async () => [{ id: 11, fullName: "example-org/repo" }]);
}

describe("deleteSent: one entry per DELETE that is not settled", () => {
	it("a DELETE that got no answer leaves its entry, equal to `attempted`", async () => {
		const h = harness({ chains: [chainFixture()] });
		repoStays(h);
		fn(h.github.repoDelete).mockRejectedValue(await noAnswer());
		await expect(reserveAndDelete(h)).rejects.toThrow(/the delete failed/);
		const chain = chainOf(h);
		expect(chain.delete.attempted).not.toBeNull();
		expect(chain.deleteSent).toEqual([chain.delete.attempted]);
	});

	it("a DELETE GitHub clearly refused (422) takes its own entry out again and keeps `attempted`", async () => {
		const h = harness({ chains: [chainFixture()] });
		repoStays(h);
		const refusal = await realError(answerWith(422));
		let sending: string[] = [];
		fn(h.github.repoDelete).mockImplementation(async () => {
			sending = chainOf(h).deleteSent ?? [];
			throw refusal;
		});
		await expect(reserveAndDelete(h)).rejects.toThrow(/the delete failed/);
		const chain = chainOf(h);
		expect(sending).toHaveLength(1);
		expect(chain.delete.attempted).not.toBeNull();
		expect(chain.deleteSent ?? []).toEqual([]);
	});

	it("a permission 403 keeps the entry: nothing proves the request wasn't carried out", async () => {
		const h = harness({ chains: [chainFixture()] });
		repoStays(h);
		fn(h.github.repoDelete).mockRejectedValue(await realError(answerWith(403)));
		await expect(reserveAndDelete(h)).rejects.toThrow(/the delete failed/);
		expect(chainOf(h).deleteSent).toHaveLength(1);
	});

	it("a DELETE that succeeded and was confirmed leaves no entry", async () => {
		const h = harness({ chains: [chainFixture()] });
		await reserveAndDelete(h);
		const chain = chainOf(h);
		expect(chain.delete.confirmed).not.toBeNull();
		expect(chain.deleteSent ?? []).toEqual([]);
		expect(chain.deleteCleared).toBeUndefined();
	});

	it("a DELETE that succeeded but whose repo is still seen keeps its entry", async () => {
		const h = harness({ chains: [chainFixture()] });
		repoStays(h);
		fn(h.github.repoDelete).mockResolvedValue(undefined);
		await expect(reserveAndDelete(h)).rejects.toThrow();
		expect(chainOf(h).deleteSent).toHaveLength(1);
		expect(chainOf(h).delete.confirmed).toBeNull();
	});

	it("case 1: one DELETE without an answer and the repo gone settles itself, `deleteCleared` equal to the entry", async () => {
		const h = harness({ chains: [chainFixture()] });
		let sent = false;
		fn(h.github.repoDelete).mockImplementation(async () => {
			sent = true;
			throw await noAnswer();
		});
		fn(h.github.identity).mockImplementation(async (fullName: string) =>
			fullName === "example-org/repo" && !sent ? { id: 11, fullName } : undefined
		);
		fn(h.github.ownerRepoList).mockImplementation(async () => (sent ? [] : [{ id: 11, fullName: "example-org/repo" }]));
		await reserveAndDelete(h);
		const chain = chainOf(h);
		expect(chain.delete.confirmed).not.toBeNull();
		expect(chain.deleteSent).toEqual([chain.delete.attempted]);
		expect(chain.deleteCleared).toBe(chain.delete.attempted);
	});
});

describe("abort and repo_create wait for an open DELETE", () => {
	const abortSession = {
		openedAt: iso(T0),
		expiresAt: iso(T0 + 4_965_000),
		declared: { abortTransfers: 5 },
		remaining: { abortTransfers: 3 },
		globalShare: 500
	};

	it("abort with the repo still there and an open entry moves nothing and names the time and the command", async () => {
		const sentAt = iso(T0 - MINUTE);
		const h = harness({
			chains: [chainFixture({ sessions: [abortSession], delete: { attempted: sentAt, confirmed: null }, deleteSent: [sentAt] })]
		});
		repoStays(h);
		await expect(h.call({ action: "abort", ...ARGS })).rejects.toThrow(
			`A delete of example-org/repo was sent at ${sentAt} and GitHub didn't confirm it. It can still finish, so no issue was moved back. They are safe in the holding repo. Ask root to check it after ${iso(T0 - MINUTE + 86_400_000)}: sudo gh-broker scrub resolve example-org/repo delete. Then open a session again and run abort.`
		);
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
		expect(chainOf(h).sessions[0]!.remaining.abortTransfers).toBe(3);
	});

	it("repo_create with two DELETEs sent, at least one without an answer, creates nothing", async () => {
		const first = iso(T0 - 2 * MINUTE);
		const second = iso(T0 - MINUTE);
		const h = harness({
			chains: [chainFixture({ phase: "deleted", delete: { attempted: first, confirmed: second }, deleteSent: [first, second] })]
		});
		await expect(h.call({ action: "repo_create", ...ARGS })).rejects.toThrow(
			/^2 deletes of example-org\/repo were sent without GitHub confirming them \(last at .*\)\. The repo is gone, but one of them can still arrive, and it goes by name\. Nothing was created\./
		);
		expect(fn(h.github.repoCreate)).not.toHaveBeenCalled();
	});

	it("an entry that `deleteCleared` covers is not open: repo_create is not stopped by it", async () => {
		const first = iso(T0 - 2 * MINUTE);
		const h = harness({
			chains: [
				chainFixture({ phase: "deleted", delete: { attempted: first, confirmed: first }, deleteSent: [first], deleteCleared: first })
			]
		});
		// The refusal for an open DELETE must not be the answer; whatever comes next is another check's.
		await h.call({ action: "repo_create", ...ARGS }).catch((err: Error) => expect(err.message).not.toMatch(/can still arrive/));
	});
});

describe("a move without an answer holds the delete until it is confirmed", () => {
	const sentAt = iso(T0 - MINUTE);
	const moving = (grants: Array<Record<string, unknown>> = []) => {
		const h = harness({
			chains: [
				chainFixture({
					movedOut: { "node-9": { originalNumber: 4, resolution: "in-holding", createdAt: iso(T0) } },
					transfers: { "node-9": sentAt }
				})
			],
			grants
		});
		fn(h.github.issueNodeById).mockResolvedValue({ nodeId: "node-9", number: 1, repoDatabaseId: 2 });
		return h;
	};
	const reserve = (h: Harness) => h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
	const waits = /^Issue #4 is being moved and GitHub hasn't confirmed it\. Run issue_transfer_out first, then reserve again\./;

	it.each([
		["a minute after it was sent", 0],
		["20 minutes later", 20 * MINUTE]
	])("the delete reserve refuses %s, naming the action that settles the move", async (_name, later) => {
		const h = moving();
		h.clock.t += later;
		await expect(reserve(h)).rejects.toThrow(waits);
		expect(h.readState().reservation).toBeNull();
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
	});

	it("the reserve goes through once a look finds that the move arrived", async () => {
		const h = moving();
		fn(h.github.issueNodeById).mockResolvedValue({ nodeId: "node-9", number: 9, repoDatabaseId: 11 });
		await reserve(h);
		expect(h.readState().reservation).not.toBeNull();
		expect(chainOf(h).transfers).toBeUndefined();
		expect(chainOf(h).movedOut["node-9"]).toMatchObject({ resolution: "returned" });
	});

	it("a batch draw refuses the same way and the item stays ready", async () => {
		const h = moving([grantFixture()]);
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/being moved.*The item stays ready\.$/
		);
		expect(h.readState().grants[0]!.items[0]!.status).toBe("ready");
		expect(fn(h.github.repoDelete)).not.toHaveBeenCalled();
	});
});

describe("one running action per repo", () => {
	it.each(["issue_transfer_out", "abort"])("%s is refused while another action runs for the repo id", async (action) => {
		const h = harness({ chains: [chainFixture()] });
		(h.service as unknown as { createInFlight: Map<number, unknown> }).createInFlight.set(11, {
			action: "repo_delete",
			repo: "example-org/repo",
			since: iso(T0)
		});
		await expect(h.call({ action, ...ARGS })).rejects.toThrow(
			`a repo_delete is already in flight for example-org/repo in this daemon — its earlier call is still running; retry when it finishes. Nothing was run. It has been running since ${iso(T0)}.`
		);
	});
});

describe("cancel after the code was used", () => {
	it("says a delete that was already sent isn't stopped", async () => {
		const h = harness({ chains: [chainFixture()] });
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		const reservation = h.readState().reservation!;
		expect(reservation.spentAt).toBeUndefined();
		const plain = (await h.call({ action: "cancel", reservationId: reservation.id, ...ARGS })) as { note?: string };
		expect(plain.note).toBeUndefined();
	});

	it("while the DELETE is out, the note says it isn't stopped", async () => {
		const h = harness({ chains: [chainFixture()] });
		let reached: () => void = () => {};
		let finish: () => void = () => {};
		const entered = new Promise<void>((resolve) => (reached = resolve));
		fn(h.github.repoDelete).mockImplementation(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
					reached();
				})
		);
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		const id = h.readState().reservation!.id;
		const running = h.call({ action: "repo_delete", reservationId: id, otp: "123456", ...ARGS }).catch((err: unknown) => err);
		await entered;
		const cancelled = (await h.call({ action: "cancel", reservationId: id, ...ARGS })) as { note?: string };
		expect(cancelled.note).toBe("Its code was already used. A delete that was already sent isn't stopped by this.");
		finish();
		await running;
	});
});
