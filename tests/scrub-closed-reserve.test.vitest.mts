/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-closed-reserve.test.vitest.mts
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

/** No delete or ack reserve once the chain's last session was closed: its code could not be used (#450). */

import { afterAll, describe, expect, it, vi } from "vitest";
import { READ_SET, T0, chainFixture, cleanHarnessDirs, harness } from "./scrub-batch-harness.mts";

afterAll(cleanHarnessDirs);

const CLOSED = /the last one was closed\. Open a continuation session first/;

const at = { owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" };

const kinds = [
	{ kind: "delete", action: "repo_delete", chain: chainFixture(), extra: {}, provenance: { provenance: false, packages: [] } },
	{
		kind: "npm_ack",
		action: "npm_ack",
		chain: chainFixture({ npmAck: null, npmProvenance: false }),
		extra: { packages: ["pkg-a"] },
		provenance: { provenance: true, packages: ["pkg-a"] }
	}
] as const;

const start = (row: (typeof kinds)[number]) => {
	const h = harness({ chains: [row.chain] });
	(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue(row.provenance);
	const close = () => h.call({ action: "session_close", scrubToken: "tok-1" });
	const reserve = () => h.call({ action: "reserve", kind: row.kind, ...row.extra, ...at });
	return { h, close, reserve };
};

describe("a delete or ack reserve after the last session was closed", () => {
	it.each(kinds)("$kind: refused, and the slot stays free", async (row) => {
		const { h, close, reserve } = start(row);
		await close();
		await expect(reserve()).rejects.toThrow(CLOSED);
		expect(h.readState().reservation).toBeNull();
		expect(h.github.destructionSet).not.toHaveBeenCalled();
	});

	it.each(kinds)("$kind: refused when the session is closed while the reserve reads", async (row) => {
		const { h, close, reserve } = start(row);
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			await close();
			return READ_SET();
		});
		await expect(reserve()).rejects.toThrow(CLOSED);
		expect(h.readState().reservation).toBeNull();
	});

	it.each(kinds)("$kind: a reservation made before the close says what to do", async (row) => {
		const { h, close, reserve } = start(row);
		const made = (await reserve()) as { detail: { reservation: { id: string } } };
		await close();
		const consume = h.call({
			action: row.action,
			reservationId: made.detail.reservation.id,
			otp: "123456",
			session: "sess-1",
			scrubToken: "tok-1"
		});
		await expect(consume).rejects.toThrow(/Open a continuation session first.*Cancel this reservation before that/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it.each(kinds)("$kind: a session that only ran out is still reserved for, which keeps it alive", async (row) => {
		const { h, reserve } = start(row);
		h.clock.t = T0 + 5_000_000;
		await expect(reserve()).resolves.toBeTruthy();
		expect(h.readState().reservation?.kind).toBe(row.kind);
	});
});
