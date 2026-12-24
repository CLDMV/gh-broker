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

/** A drawn delete or ack is not used up when its session runs out while the draw reads (#449). */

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

describe("a draw whose session runs out during its reads", () => {
	it.each(steps)("$step: refuses, and the item stays ready", async ({ grant, chain, read, answer }) => {
		const h = harness({ chains: [chain], grants: [grant] });
		(h.github[read] as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			h.clock.t = LATER;
			return answer;
		});
		await expect(h.call(draw)).rejects.toThrow(/has no live session anymore — the item is not drawn/);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.npmAck).toEqual(chain["npmAck"]);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});
