/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-advance-waive-length.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Two rules beside the phase moves (#386): a waived Actions item does not settle a restored chain while Actions may
 * still be on, and a further session is sized for the ack the registry has outgrown.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { rmSync } from "node:fs";
import { ROOT, T0, chainFixture, harness as openHarness, iso, scrubFixture } from "./helpers/scrub-advance-open-harness.mts";
import {
	actionArgs,
	chain as restoreChain,
	cleanRestoreDirs,
	restoreHarness,
	scrubFixture as restoreScrub
} from "./helpers/scrub-restore-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	cleanRestoreDirs();
	rmSync(ROOT, { recursive: true, force: true });
});

describe("a waived Actions item while Actions may still be on", () => {
	it("does not move a restored chain to actions-on", async () => {
		const failures = [
			{ item: "actions", status: 422 },
			{ item: "actions:off", status: 500 }
		];
		const h = restoreHarness(restoreScrub([restoreChain({ phase: "restored", restoreFailures: { actions: failures } })]));
		const out = (await h.call(
			actionArgs({ action: "restore_waive", kind: "actions", item: "actions", reason: "the org policy refuses it" })
		)) as {
			phase: string;
		};
		expect(out.phase).toBe("restored");
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("restored");
	});
});

describe("a further session's length", () => {
	const lengthFor = async (packages: string[]): Promise<number> => {
		const h = openHarness();
		h.github.npmProvenance = vi.fn(async () => ({ provenance: true, packages }));
		h.seed({
			version: 1,
			clockFloorMs: T0 - 600_000,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				"scrub-1": scrubFixture({
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0 - 600_000) },
					chains: [
						chainFixture({
							phase: "moved-out",
							sessions: [],
							snapshot: {
								takenAt: iso(T0 - 600_000),
								format: 99,
								kinds: {},
								issueState: {},
								orgSecretAccess: { actions: [], dependabot: [], variables: [] }
							},
							npmAck: { acknowledgedAt: iso(T0 - 300_000), packages: ["pkg-a"] }
						})
					]
				})
			}
		} as never);
		await h.call(h.reserveArgs({ continuation: true }), h.caller);
		return h.readState().reservation!.sessionLengthSeconds;
	};

	it("counts an ack the registry has outgrown as a reservation still to come", async () => {
		const covered = await lengthFor(["pkg-a"]);
		const outgrown = await lengthFor(["pkg-a", "pkg-b"]);
		expect(outgrown).toBeGreaterThan(covered);
	});
});
