/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-restore-given-back.test.vitest.mts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** A restore that gives its operation back says whether that worked (#397, #401). */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture, T0 } from "./helpers/scrub-restore-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => cleanRestoreDirs());

type Harness = ReturnType<typeof restoreHarness>;
/** Variables wait for a finished onboarding run; the harness reports this one as successful. */
const onboarding = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) };
const built = (gh: Record<string, unknown>): Harness =>
	restoreHarness(scrubFixture([{ ...chain(), onboarding }]), gh as Partial<ScrubGithub>);
const restore = (h: Harness, kind: string) => h.call(actionArgs({ action: "settings_restore", kinds: [kind] }));

describe("a restore that gives its operation back", () => {
	it("says so in its answer when nothing could be read", async () => {
		const h = built({ listVariables: vi.fn(async () => Promise.reject(Object.assign(new Error("failed"), { status: 502 }))) });
		const out = (await restore(h, "variables")) as { notes?: string[] };
		expect(out.notes).toContain("nothing could be read, so nothing was written, and the op is refunded");
	});

	it("says after a refusal that the operation could not be given back", async () => {
		const h: Harness = built({
			defaultBranch: vi.fn(async () => {
				const state = h.readState();
				state.scrubs["scrub-1"]!.chains[0]!.sessions = [];
				h.store.write(state);
				return null;
			})
		});
		await expect(restore(h, "default_branch")).rejects.toThrow(
			/no default branch yet.*\(nothing was written, and the op is not refunded: its session is no longer in the chain\)/
		);
	});
});
