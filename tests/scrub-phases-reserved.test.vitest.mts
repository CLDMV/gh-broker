/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-phases-reserved.test.vitest.mts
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
 * The two actions that run on a reservation, npm_ack and repo_delete, are refused outside the moved-out phase by
 * the service itself, with the words the table gives them.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { LIVE, WORDS } from "./helpers/scrub-phase-matrix.mts";
import { harness, chainFixture, cleanHarnessDirs } from "./scrub-batch-harness.mjs";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };

describe("the reserved actions read the table", () => {
	for (const [action, kind] of [
		["npm_ack", "npm_ack"],
		["repo_delete", "delete"]
	] as const) {
		it(`${action}: refused in every live phase but moved-out`, async () => {
			for (const phase of LIVE) {
				if (phase === "moved-out") continue;
				const h = harness({ chains: [chainFixture({ movedOut: {} })] });
				await h.call({
					action: "reserve",
					kind,
					owner: "example-org",
					repo: "repo",
					...(kind === "npm_ack" ? { packages: ["pkg-a"] } : {}),
					...ARGS
				});
				const state = h.readState();
				const reservationId = state.reservation!.id;
				const scrub = state.scrubs!["scrub-1"]!;
				h.store.write({
					...state,
					scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains: scrub.chains.map((c) => ({ ...c, phase })) } }
				});
				await expect(h.call({ action, reservationId, otp: "123456", ...ARGS }), `${action} in ${phase}`).rejects.toThrow(
					WORDS[action]!(phase)
				);
			}
		});
	}
});
