/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-batch-approve-audit.test.vitest.mts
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
 * batch_approve returns the single-use gate's result with its audit row, like
 * session_open, repo_delete and npm_ack do, so the audit log shows the SCRUB code was
 * spent (#349).
 */

import { describe, it, expect, afterAll } from "vitest";
import { harness, cleanHarnessDirs } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };

describe("batch_approve's audit row (#349)", () => {
	it("carries the OTP result next to the scrub context", async () => {
		const h = harness({ chains: [] });
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			...ARGS,
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		const outcome = await h.callFull({ action: "batch_approve", reservationId, otp: "123456", ...ARGS });
		expect(outcome.otp).toEqual({ otp: "single-use" });
		expect(outcome.audit).toMatchObject({ action: "batch_approve", scrubId: "scrub-1" });
	});
});
