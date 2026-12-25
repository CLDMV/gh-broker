/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-drawn-item-back.test.vitest.mts
 *	@Date: 2026-12-24T00:00:00-08:00 (1798099200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T00:00:00-08:00 (1798099200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A drawn delete or ack goes back to ready when its session ends after the mark and before anything
 * is sent or recorded (#461).
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { READ_SET, T0, chainFixture, cleanHarnessDirs, grantFixture, harness } from "./scrub-batch-harness.mts";

afterAll(cleanHarnessDirs);

type Harness = ReturnType<typeof harness>;

const draw = { action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" };
const PROVENANCE = { provenance: true, packages: ["pkg-a"] };

/** A continuation on the chain: its reserve, then its session_open. */
const reopen = async (h: Harness) => {
	const reserved = (await h.call({
		action: "reserve",
		kind: "open",
		owner: "example-org",
		repo: "repo",
		session: "sess-2",
		scrubToken: "tok-1",
		scrubId: "scrub-1",
		budgets: { transfersOut: 5 },
		continuation: true
	})) as { detail: { reservation: { id: string } } };
	await h.call({
		action: "session_open",
		reservationId: reserved.detail.reservation.id,
		otp: "123456",
		session: "sess-2",
		scrubToken: "tok-1"
	});
};

/** A delete draw, with `during` run at the last read of the repo before the DELETE. */
const deleteDraw = (during: (h: Harness) => Promise<void>) => {
	const h = harness({ grants: [grantFixture()] });
	(h.github.maxIssueNumber as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
		await during(h);
		return 7;
	});
	return h;
};

/** An ack draw, with `during` run at the registry read made after the mark. */
const ackDraw = (during: (h: Harness) => Promise<void>) => {
	const h = harness({
		chains: [chainFixture({ npmAck: null, npmProvenance: false })],
		grants: [
			grantFixture({
				step: "npm_ack",
				items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), packages: ["pkg-a"] }]
			})
		]
	});
	const read = h.github.npmProvenance as ReturnType<typeof vi.fn>;
	read.mockImplementation(async () => PROVENANCE);
	read
		.mockImplementationOnce(async () => PROVENANCE)
		.mockImplementationOnce(async () => {
			await during(h);
			return PROVENANCE;
		});
	return h;
};

const runOut = async (h: Harness) => void (h.clock.t = T0 + 5_000_000);
const close = async (h: Harness) => void (await h.call({ action: "session_close", scrubToken: "tok-1" }));

const item = (h: Harness) => h.readState().grants![0]!.items[0]!;
const chainOf = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains[0]!;

const WAY_ON = /nothing was drawn and nothing was saved; the item stays ready\. Open a continuation session first/;

const steps = [
	{ step: "delete", make: deleteDraw },
	{ step: "npm_ack", make: ackDraw }
];
const cases = steps.flatMap((s) => [
	{ ...s, how: "runs out", end: runOut },
	{ ...s, how: "is closed", end: close }
]);

describe("a drawn item whose session ends before anything is sent or recorded", () => {
	it.each(cases)("$step, the session $how: ready again, and drawn once after a continuation", async ({ step, make, end }) => {
		const h = make(end);
		await expect(h.call(draw)).rejects.toThrow(WAY_ON);
		expect(item(h).status).toBe("ready");
		expect(item(h).reason).toBeUndefined();
		expect(chainOf(h).delete.attempted).toBeNull();
		expect(chainOf(h).npmAck).toBeNull();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		await reopen(h);
		await expect(h.call(draw)).resolves.toBeTruthy();
		expect(item(h).status).toBe("drawn");
		expect(h.github.repoDelete).toHaveBeenCalledTimes(step === "delete" ? 1 : 0);
		await expect(h.call(draw)).rejects.toThrow(/a drawn or dropped item is refused/);
	});

	it("npm_ack: a grant revoked meanwhile leaves the item used up", async () => {
		const h = ackDraw(async (at) => {
			await at.service.revokeGrantsForConnection("c1a2b3c4d5e6f7a8");
			await close(at);
		});
		await expect(h.call(draw)).rejects.toThrow(/closed or ran out while the call ran/);
		expect(item(h).status).toBe("drawn");
	});

	it("a delete refused for another reason stays used up", async () => {
		const h = harness({ grants: [grantFixture()] });
		(h.github.allIssues as ReturnType<typeof vi.fn>)
			.mockImplementationOnce(async () => ({ count: 0, lowest: undefined }))
			.mockImplementationOnce(async () => {
				await runOut(h);
				return { count: 1, lowest: 4 };
			});
		await expect(h.call(draw)).rejects.toThrow(/gained issue/);
		expect(item(h).status).toBe("drawn");
	});
});

/** A second ready item, so that canceling the first doesn't end the grant. */
const withSecond = (h: Harness): void => {
	const state = h.readState();
	const [grant] = state.grants;
	const items = [...grant!.items, { ...grant!.items[0]!, id: 12, name: "example-org/clean" }];
	h.store.write({ ...state, grants: [{ ...grant!, items }] });
};

const cancel = (h: Harness, items?: string[], grantId = "grant-1") =>
	h.call({ action: "batch_cancel", grantId, session: "sess-1", scrubToken: "tok-1", ...(items ? { items } : {}) }) as Promise<{
		note?: string;
	}>;

describe("a batch_cancel while the item is being drawn", () => {
	it.each(steps)("$step: a cancel of one item during its draw is kept", async ({ make }) => {
		let answer: { note?: string } | undefined;
		const h = make(async (at) => {
			answer = await cancel(at, ["example-org/repo"]);
			await close(at);
		});
		withSecond(h);
		await expect(h.call(draw)).rejects.toThrow(/closed or ran out while the call ran/);
		expect(answer).toMatchObject({
			note: expect.stringMatching(/already being drawn: example-org\/repo\..*may still finish.*not put back to ready/)
		});
		expect(h.readState().grants![0]!.items.map((i) => i.status)).toEqual(["drawn", "ready"]);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it.each([
		{ step: "delete", make: deleteDraw, refused: /the grant is no longer live/ },
		{ step: "npm_ack", make: ackDraw, refused: /closed or ran out while the call ran/ }
	])("$step: a cancel of the whole grant leaves the item used up", async ({ make, refused }) => {
		const h = make(async (at) => {
			await cancel(at);
			await close(at);
		});
		withSecond(h);
		await expect(h.call(draw)).rejects.toThrow(refused);
		expect(h.readState().grants![0]!.items.map((i) => i.status)).toEqual(["drawn", "dropped"]);
	});

	it.each(steps)("$step: a step that finishes after a cancel says when the cancel came", async ({ make }) => {
		const h = make(async (at) => void (await cancel(at, ["example-org/repo"])));
		withSecond(h);
		await expect(h.call(draw)).resolves.toBeTruthy();
		expect(item(h).status).toBe("drawn");
		expect(item(h).reason).toBe("cancel came while it was being drawn");
	});

	it("a cancel in another grant leaves that grant's recorded outcome", async () => {
		const h = deleteDraw(async (at) => void (await cancel(at, ["example-org/repo"], "grant-2")));
		const state = h.readState();
		const [grant] = state.grants;
		const used = { ...grant!.items[0]!, status: "drawn" as const, reason: "failed: earlier" };
		const spare = { ...grant!.items[0]!, id: 12, name: "example-org/clean" };
		h.store.write({ ...state, grants: [grant!, { ...grant!, grantId: "grant-2", items: [used, spare] }] });
		await expect(h.call(draw)).resolves.toBeTruthy();
		expect(h.readState().grants![1]!.items[0]!.reason).toBe("failed: earlier");
	});
});
