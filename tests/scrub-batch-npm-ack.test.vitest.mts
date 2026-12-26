/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-batch-npm-ack.test.vitest.mts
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
 * A batch npm_ack, end to end: reserve, approve and draw in one run. The older batch
 * npm_ack test starts from a grant that already exists, so it never went through the
 * approve (#347).
 */

import { describe, it, expect, afterAll } from "vitest";
import { harness, chainFixture, cleanHarnessDirs } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };

describe("a batch npm_ack, reserve through draw (#347)", () => {
	it("is approved and drawn, and records the ack on the chain", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: null })] });
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "npm_ack",
			scrubId: "scrub-1",
			...ARGS,
			items: [{ owner: "example-org", repo: "repo", packages: ["pkg-a"] }]
		});
		const reservationId = h.readState().reservation!.id;
		const approved = (await h.call({ action: "batch_approve", reservationId, otp: "123456", ...ARGS })) as { grantId: string };
		expect(approved.grantId).toBeTruthy();
		expect(h.readState().reservation).toBeNull();
		expect(h.readState().grants).toHaveLength(1);

		const drawn = (await h.call({
			action: "batch_draw",
			grantId: approved.grantId,
			owner: "example-org",
			repo: "repo",
			...ARGS
		})) as { acked: string };
		expect(drawn.acked).toBe("example-org/repo");
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.npmAck?.packages).toEqual(["pkg-a"]);
	});
});
