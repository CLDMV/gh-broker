/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-spent-code-audit.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1797980400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1797980400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Once a SCRUB code has been accepted, every refusal or thrown error on the path carries
 * the OTP result into the audit row and says the code was used and a new one is needed,
 * never that nothing was spent (#365). Each case makes the state change AFTER the gate
 * accepts the code, which is where the post-code checks and writes run.
 */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, cleanHarnessDirs, iso, T0 } from "./scrub-batch-harness.mjs";
import { ScrubRefusal } from "../src/scrub/service.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import type { ScrubState } from "../src/scrub/types.ts";

afterAll(() => cleanHarnessDirs());

type H = ReturnType<typeof harness>;

const SPENT = /The code was used; a new one is needed\./;
const NOT_SPENT_WORDING = /nothing was spent|nothing is spent|code is not spent|code was not spent/i;

const refusalOf = async (run: Promise<unknown>): Promise<ScrubRefusal> => {
	try {
		await run;
	} catch (err) {
		expect(err).toBeInstanceOf(ScrubRefusal);
		return err as ScrubRefusal;
	}
	throw new Error("expected a refusal, got a result");
};

/** The refusal names the code as used, never as unspent, and its audit row has the OTP result. */
const expectSpent = (err: ScrubRefusal, action: string, text?: RegExp): void => {
	expect(err.otp).toEqual({ otp: "single-use" });
	expect(err.scrub).toMatchObject({ action });
	expect(err.message).toMatch(SPENT);
	expect(err.message).not.toMatch(NOT_SPENT_WORDING);
	if (text) expect(err.message).toMatch(text);
};

/**
 * After the DELETE may have gone out a new code is not the recovery: the refusal says the
 * code was used, the delete may have gone through, the record stays attempted, and a fresh
 * delete reserve re-checks it. It never claims nothing happened.
 */
const expectSent = (err: ScrubRefusal, text?: RegExp): void => {
	expect(err.otp).toEqual({ otp: "single-use" });
	expect(err.scrub).toMatchObject({ action: "repo_delete" });
	expect(err.message).toMatch(/The code was used\./);
	expect(err.message).toMatch(/may have gone through/);
	expect(err.message).toMatch(/fresh delete reserve/);
	expect(err.message).not.toMatch(/a new one is needed\./);
	expect(err.message).not.toMatch(NOT_SPENT_WORDING);
	expect(err.message).not.toMatch(/nothing was written|re-read and retry|Nothing was run/);
	if (text) expect(err.message).toMatch(text);
};

/** Change the stored state at the moment the gate accepts the code: the checks that follow run on it. */
const afterGate = (h: H, change: (state: ScrubState) => ScrubState): void => {
	(h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
		h.store.write(change(h.readState()));
		return { otp: "single-use" as const };
	});
};

const withChain = (state: ScrubState, patch: (chain: Record<string, unknown>) => Record<string, unknown>): ScrubState => {
	const scrub = state.scrubs!["scrub-1"]!;
	return {
		...state,
		scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains: scrub.chains.map((c) => patch(c as never) as never) } }
	};
};

const reserveDelete = async (h: H) => {
	await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
	return { action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", session: "sess-1", scrubToken: "tok-1" };
};
const reserveAck = async (h: H) => {
	await h.call({
		action: "reserve",
		kind: "npm_ack",
		owner: "example-org",
		repo: "repo",
		session: "sess-1",
		scrubToken: "tok-1",
		packages: ["example-pkg"]
	});
	return { action: "npm_ack", reservationId: h.readState().reservation!.id, otp: "123456", session: "sess-1", scrubToken: "tok-1" };
};
const reserveBatch = async (h: H) => {
	await h.call({
		action: "reserve",
		kind: "batch",
		step: "delete",
		scrubId: "scrub-1",
		session: "sess-1",
		scrubToken: "tok-1",
		items: [{ owner: "example-org", repo: "repo" }]
	});
	return { action: "batch_approve", reservationId: h.readState().reservation!.id, otp: "123456", session: "sess-1", scrubToken: "tok-1" };
};
/** Make the next store write fail, from the moment the gate accepts the code. */
const failWriteAfterGate = (h: H): void => {
	const realWrite = h.store.write.bind(h.store);
	let armed = false;
	(h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
		armed = true;
		return { otp: "single-use" as const };
	});
	h.store.write = ((state: ScrubState) => {
		if (armed) {
			armed = false;
			throw new Error("disk full");
		}
		realWrite(state);
	}) as typeof h.store.write;
};
const halted = { at: iso(T0), reason: "a foreign issue", kind: "foreign" as const };

describe("batch_approve after the code is accepted (#365)", () => {
	it("a chain halted after the code: OTP in the row, code named as used", async () => {
		const h = harness();
		const args = await reserveBatch(h);
		afterGate(h, (s) => withChain(s, (c) => ({ ...c, halt: halted })));
		expectSpent(await refusalOf(h.call(args)), "batch_approve", /is halted: a foreign issue — nothing is approved/);
	});
	it("a reservation cleared after the code", async () => {
		const h = harness();
		const args = await reserveBatch(h);
		afterGate(h, (s) => ({ ...s, reservation: null }));
		expectSpent(await refusalOf(h.call(args)), "batch_approve", /no batch reservation is pending/);
	});
	it("a scrub token claimed by another scrub after the code", async () => {
		const h = harness({ chains: [] });
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-new",
			session: "sess-1",
			scrubToken: "tok-9",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const args = {
			action: "batch_approve",
			reservationId: h.readState().reservation!.id,
			otp: "123456",
			session: "sess-1",
			scrubToken: "tok-9"
		};
		afterGate(h, (s) => ({
			...s,
			scrubs: { ...s.scrubs, other: { scrubId: "other", tokenHash: hashToken("tok-9"), holdingLock: null, chains: [] } as never }
		}));
		expectSpent(await refusalOf(h.call(args)), "batch_approve", /one scrub per token/);
	});
	it("a failed durable write after the code", async () => {
		const h = harness();
		const args = await reserveBatch(h);
		failWriteAfterGate(h);
		expectSpent(await refusalOf(h.call(args)), "batch_approve", /disk full/);
	});
});

describe("repo_delete after the code is accepted (#365)", () => {
	it("a chain halted after the code", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		afterGate(h, (s) => withChain(s, (c) => ({ ...c, halt: halted })));
		expectSpent(await refusalOf(h.call(args)), "repo_delete", /the chain is halted: a foreign issue/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
	it("a reservation cleared after the code", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		afterGate(h, (s) => ({ ...s, reservation: null }));
		expectSpent(await refusalOf(h.call(args)), "repo_delete", /no reservation is pending/);
	});
	it("the scrub's record gone after the code", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		afterGate(h, (s) => ({ ...s, scrubs: {} }));
		expectSpent(await refusalOf(h.call(args)), "repo_delete", /record vanished/);
	});
	it("a chain out of moved-out after the code", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		afterGate(h, (s) => withChain(s, (c) => ({ ...c, phase: "open" })));
		expectSpent(await refusalOf(h.call(args)), "repo_delete", /not in the moved-out phase anymore/);
	});
	it("a delete already recorded as attempted after the code", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		afterGate(h, (s) => withChain(s, (c) => ({ ...c, delete: { attempted: iso(T0), confirmed: null } })));
		expectSpent(await refusalOf(h.call(args)), "repo_delete", /already attempted/);
	});
	it("a failed write of the attempted record", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		failWriteAfterGate(h);
		expectSpent(await refusalOf(h.call(args)), "repo_delete", /disk full/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	/** Reads that run after the code behave differently from the ones before it. */
	const afterCodeReads = (h: H, over: Partial<Record<"identity" | "allIssues" | "maxIssueNumber", unknown>>): void => {
		let after = false;
		(h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
			after = true;
			return { otp: "single-use" as const };
		});
		for (const [name, replacement] of Object.entries(over)) {
			const fn = (h.github as never)[name] as ReturnType<typeof vi.fn>;
			const before = fn.getMockImplementation()!;
			fn.mockImplementation((...a: unknown[]) => (after ? (replacement as (...x: unknown[]) => unknown)(...a) : before(...a)));
		}
	};
	it("the TOCTOU identity read failing", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		afterCodeReads(h, { identity: async () => Promise.reject(new Error("502")) });
		expectSpent(await refusalOf(h.call(args)), "repo_delete", /the TOCTOU re-check failed \(502\)/);
	});
	it("the TOCTOU re-check finding a different repo id", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		afterCodeReads(h, { identity: async () => ({ id: 99, fullName: "example-org/repo" }) });
		expectSpent(await refusalOf(h.call(args)), "repo_delete", /TOCTOU re-check refuses the delete/);
	});
	it("the TOCTOU re-check finding a new issue", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		afterCodeReads(h, { allIssues: async () => ({ count: 2, lowest: 8 }) });
		expectSpent(await refusalOf(h.call(args)), "repo_delete", /gained issue\(s\)/);
	});
	it("the TOCTOU re-check finding a grown maxNumber", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		afterCodeReads(h, { maxIssueNumber: async () => 9 });
		expectSpent(await refusalOf(h.call(args)), "repo_delete", /highest number grew/);
	});
	it("a failed DELETE with the repo still there", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("500 boom"));
		const err = await refusalOf(h.call(args));
		expectSpent(err, "repo_delete", /the delete failed \(500 boom\) — the repo is still there/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.attempted).not.toBeNull(); // the attempt is on record
	});
	it("a failed DELETE with a different repo at the name", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		let deleteCalled = false;
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			deleteCalled = true;
			throw new Error("500 boom");
		});
		const base = (h.github.identity as ReturnType<typeof vi.fn>).getMockImplementation()!;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (n: string) =>
			deleteCalled ? { id: 77, fullName: "example-org/repo" } : base(n)
		);
		expectSent(await refusalOf(h.call(args)), /a different repo \(id 77\) sits at example-org\/repo/);
	});
	it("an owner list that still shows the deleted repo", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {}); // the list keeps the repo
		const err = await refusalOf(h.call(args));
		expect(err.otp).toEqual({ otp: "single-use" });
		expect(err.message).toMatch(/the delete landed, but.*a fresh delete reserve/);
		expect(err.message).toMatch(/The code was used\./);
		expect(err.message).not.toMatch(/a new one is needed/);
	});
	it("a chain moved out of moved-out while the DELETE ran", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			h.store.write(withChain(h.readState(), (c) => ({ ...c, phase: "open" })));
			(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		});
		expectSent(await refusalOf(h.call(args)), /does not confirm/);
	});
	it("a failed write of the confirmed record", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		const realWrite = h.store.write.bind(h.store);
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]);
			h.store.write = (() => {
				throw new Error("disk full");
			}) as typeof h.store.write;
		});
		const err = await refusalOf(h.call(args));
		h.store.write = realWrite;
		expectSent(err, /disk full/);
	});
	it("a state file that changed under the confirmed write does not say nothing was written", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		const realWrite = h.store.write.bind(h.store);
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]);
			h.store.write = (() => {
				throw new Error(
					"scrub state at /x changed since it was last read (a reset or import landed); nothing was written, re-read and retry"
				);
			}) as typeof h.store.write;
		});
		const err = await refusalOf(h.call(args));
		h.store.write = realWrite;
		expectSent(err, /changed since it was last read/);
	});
	it("a follow-up read that fails after a failed DELETE leaves the outcome open", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		let sent = false;
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			sent = true;
			throw new Error("socket hang up");
		});
		const base = (h.github.identity as ReturnType<typeof vi.fn>).getMockImplementation()!;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (n: string) => {
			if (sent) throw new Error("502");
			return base(n);
		});
		expectSent(await refusalOf(h.call(args)), /the delete's follow-up read failed \(502\)/);
	});
	it("a repo found gone just before the DELETE needs no new code either", async () => {
		const h = harness();
		const args = await reserveDelete(h);
		let after = false;
		(h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
			after = true;
			return { otp: "single-use" as const };
		});
		const base = (h.github.identity as ReturnType<typeof vi.fn>).getMockImplementation()!;
		let calls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (n: string) => (after && ++calls === 2 ? undefined : base(n)));
		expectSent(await refusalOf(h.call(args)), /is gone before the delete/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});

describe("npm_ack after the code is accepted (#365)", () => {
	it("a reservation cleared after the code", async () => {
		const h = harness();
		const args = await reserveAck(h);
		afterGate(h, (s) => ({ ...s, reservation: null }));
		expectSpent(await refusalOf(h.call(args)), "npm_ack", /no reservation is pending/);
	});
	it("the scrub's record gone after the code", async () => {
		const h = harness();
		const args = await reserveAck(h);
		afterGate(h, (s) => ({ ...s, scrubs: {} }));
		expectSpent(await refusalOf(h.call(args)), "npm_ack", /record vanished/);
	});
	it("a chain out of moved-out after the code", async () => {
		const h = harness();
		const args = await reserveAck(h);
		afterGate(h, (s) => withChain(s, (c) => ({ ...c, phase: "open" })));
		expectSpent(await refusalOf(h.call(args)), "npm_ack", /not in the moved-out phase anymore/);
	});
	it("a failed durable write after the code", async () => {
		const h = harness();
		const args = await reserveAck(h);
		failWriteAfterGate(h);
		const err = await refusalOf(h.call(args));
		expectSpent(err, "npm_ack", /disk full/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.npmAck).toBeNull();
	});
});

describe("session_open after the code is accepted (#365)", () => {
	const reserveOpen = async (h: H) => {
		await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1",
			scrubId: "scrub-1",
			budgets: { transfersOut: 10 }
		});
		return { action: "session_open", reservationId: h.readState().reservation!.id, otp: "123456", session: "sess-1", scrubToken: "tok-1" };
	};
	const noLock = (h: H): void => {
		const s = h.readState();
		h.store.write({ ...s, scrubs: { "scrub-1": { ...s.scrubs!["scrub-1"]!, holdingLock: null } } as never });
	};
	it("a holding repo that gained issues (checked inside the section, after the code)", async () => {
		const h = harness({ chains: [] });
		noLock(h);
		const args = await reserveOpen(h);
		(h.github.holdingIssues as ReturnType<typeof vi.fn>).mockResolvedValue(3);
		expectSpent(await refusalOf(h.call(args)), "session_open", /the holding repo has at least 3 issue/);
	});
	it("another scrub's holding marker (read before the section, refused after the code)", async () => {
		const h = harness({ chains: [] });
		noLock(h);
		const args = await reserveOpen(h);
		(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockResolvedValue({
			sha: "m2",
			content: { scrubId: "other", tokenHash: hashToken("tok-2") }
		});
		expectSpent(await refusalOf(h.call(args)), "session_open", /another scrub \(other\) holds the holding lock/);
	});
	it("a void write that fails after the code still reports the used code, and the reservation stays unconsumable", async () => {
		const h = harness({ chains: [] });
		noLock(h);
		const args = await reserveOpen(h);
		(h.github.holdingIssues as ReturnType<typeof vi.fn>).mockResolvedValue(3);
		const realWrite = h.store.write.bind(h.store);
		(h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
			h.store.write = (() => {
				throw new Error("disk full");
			}) as typeof h.store.write;
			return { otp: "single-use" as const };
		});
		const err = await refusalOf(h.call(args));
		h.store.write = realWrite;
		expectSpent(err, "session_open", /the holding repo has at least 3 issue/);
		// The void never reached the disk, but a second code is refused in process.
		expect(h.readState().reservation).not.toBeNull();
		expect(await refusalOf(h.call({ ...args, otp: "654321" }))).toMatchObject({ message: expect.stringMatching(/already spent/) });
	});
	it("a plain error escaping the section after the code", async () => {
		const h = harness({ chains: [] });
		const args = await reserveOpen(h);
		(h.gate.lastScrubStep as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
			throw new Error("boom");
		});
		expectSpent(await refusalOf(h.call(args)), "session_open", /the call failed after its code was accepted \(boom\)/);
		expect(h.readState().reservation).toBeNull(); // voided from outside the section
	});
	it("a failed snapshot read after the code", async () => {
		const h = harness({ chains: [] });
		const args = await reserveOpen(h);
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("502"));
		expectSpent(await refusalOf(h.call(args)), "session_open", /the snapshot read failed \(502\)/);
	});
	it("a reservation cleared while the snapshot ran", async () => {
		const h = harness({ chains: [] });
		const args = await reserveOpen(h);
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			h.store.write({ ...h.readState(), reservation: null });
			return { takenAt: iso(T0), kinds: { labels: [] }, issueState: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } };
		});
		expectSpent(await refusalOf(h.call(args)), "session_open", /cleared while the snapshot ran/);
	});
	it("the chain vanishing while the snapshot ran", async () => {
		const h = harness({ chains: [] });
		const args = await reserveOpen(h);
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			const s = h.readState();
			h.store.write({ ...s, scrubs: { "scrub-1": { ...s.scrubs!["scrub-1"]!, chains: [] } } as never });
			return { takenAt: iso(T0), kinds: { labels: [] }, issueState: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } };
		});
		expectSpent(await refusalOf(h.call(args)), "session_open", /the chain vanished while the snapshot ran/);
	});
});
