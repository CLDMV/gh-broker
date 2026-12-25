/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-batch-ack-growth.test.vitest.mts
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
 * A batch npm_ack's approval shows each repo's packages and no destruction set, so its draw compares none
 * (#465). The delete makes its own comparison against the set its own reservation showed.
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { READ_SET, chainFixture, cleanHarnessDirs, harness } from "./scrub-batch-harness.mts";

afterAll(cleanHarnessDirs);

const ARGS = { session: "sess-1", scrubToken: "tok-1" };

describe("a batch npm_ack after the repo grew", () => {
	it("shows no destruction set and is drawn without comparing one", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: null, npmProvenance: false })] });
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["pkg-a"] });
		const reserved = (await h.call({
			action: "reserve",
			kind: "batch",
			step: "npm_ack",
			scrubId: "scrub-1",
			...ARGS,
			items: [{ owner: "example-org", repo: "repo", packages: ["pkg-a"] }]
		})) as { detail: { items: Array<Record<string, unknown>> } };
		expect(reserved.detail.items[0]).not.toHaveProperty("destructionSet");
		expect(h.github.destructionSet).not.toHaveBeenCalled();
		const reservationId = h.readState().reservation!.id;
		const approved = (await h.call({ action: "batch_approve", reservationId, otp: "123456", ...ARGS })) as { grantId: string };
		const read = h.github.destructionSet as ReturnType<typeof vi.fn>;
		read.mockClear();
		read.mockResolvedValue(READ_SET({ releases: 5 }));
		await h.call({ action: "batch_draw", grantId: approved.grantId, owner: "example-org", repo: "repo", ...ARGS });
		expect(read).not.toHaveBeenCalled();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.npmAck?.packages).toEqual(["pkg-a"]);
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
	});
});
