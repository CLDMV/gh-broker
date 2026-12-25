/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-draw-session.test.vitest.mts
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

/** A drawn delete or ack is not used up when its session runs out or is closed while the draw reads (#449). */

import { afterAll, describe, expect, it, vi } from "vitest";
import { READ_SET, T0, chainFixture, cleanHarnessDirs, grantFixture, harness } from "./scrub-batch-harness.mts";

afterAll(cleanHarnessDirs);

/** Past the fixture session's own expiry, well inside the grant's. */
const LATER = T0 + 5_000_000;

const draw = { action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" };

const ackGrant = grantFixture({
	step: "npm_ack",
	items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), packages: ["pkg-a"] }]
});

const steps = [
	{ step: "delete", grant: grantFixture(), chain: chainFixture(), read: "destructionSet", answer: READ_SET() },
	{
		step: "npm_ack",
		grant: ackGrant,
		chain: chainFixture({ npmAck: null, npmProvenance: false }),
		read: "npmProvenance",
		answer: { provenance: true, packages: ["pkg-a"] }
	}
] as const;

const WAY_ON =
	/has no live session anymore — nothing was drawn and nothing was saved; the item stays ready\. Open a continuation session first, while the grant is still live, then draw it again under the session name the grant was approved for \("sess-1"\)/;

/** A continuation on the chain: its reserve, then its session_open. */
const reopen = async (h: ReturnType<typeof harness>) => {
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

const ways = [
	{ how: "runs out", end: async (h: ReturnType<typeof harness>) => void (h.clock.t = LATER) },
	{ how: "is closed", end: async (h: ReturnType<typeof harness>) => void (await h.call({ action: "session_close", scrubToken: "tok-1" })) }
];

const cases = steps.flatMap((step) => ways.map((way) => ({ ...step, ...way })));

describe("a draw whose session ends during its reads", () => {
	it.each(cases)("$step, the session $how: refused, continuation, drawn", async ({ grant, chain, read, answer, end }) => {
		const h = harness({ chains: [chain], grants: [grant] });
		const mock = h.github[read] as ReturnType<typeof vi.fn>;
		mock.mockImplementation(async () => answer);
		mock.mockImplementationOnce(async () => {
			await end(h);
			return answer;
		});
		await expect(h.call(draw)).rejects.toThrow(WAY_ON);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		await reopen(h);
		await expect(h.call(draw)).resolves.toBeTruthy();
		expect(h.readState().grants![0]!.items[0]!.status).toBe("drawn");
	});
});
