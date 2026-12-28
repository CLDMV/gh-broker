/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-switch-settle-save.test.vitest.mts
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

/**

/** The settling of a switch on saves a second time, and a call after two refused saves says how to go on (#482). */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const onboarding = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) };

/** A note the last run left; another writer saves just before the first `times` saves after the switch off. */
function left(times: number) {
	let answered = false;
	let more = times;
	const h = restoreHarness({ ...scrubFixture([chain({ onboarding, phase: "restored", switching: { actions: iso(T0) } })]), grants: [] }, {
		setActionsPermissions: vi.fn(async () => {
			answered = true;
		}),
		actionsEnabled: vi.fn(async () => true),
		ownerRepoList: vi.fn(async () => []),
		authenticatedLogin: vi.fn(async () => "scrub-login")
	} as Partial<ScrubGithub>);
	const write = h.store.write.bind(h.store);
	vi.spyOn(h.store, "write").mockImplementation((state, lines) => {
		if (answered && more > 0) {
			more--;
			writeScrubFile(h.statePath, h.readState(), OWNER);
		}
		write(state, lines);
	});
	const note = () => h.readState().scrubs["scrub-1"]!.chains[0]!.switching ?? null;
	const restore = () =>
		h.call(actionArgs({ action: "settings_restore", kinds: ["teams"] })).then(
			() => "ran",
			(err: Error) => err.message
		);
	return { note, restore };
}

describe("the settling of a switch on, with another writer in between", () => {
	it("is recorded on the second try, and the call goes on", async () => {
		const h = left(1);
		expect(await h.restore()).toBe("ran");
		expect(h.note()).toBeNull();
	});

	it("asks for another call when that can't be recorded, and logs that Actions was switched off", async () => {
		const h = left(2);
		const said = await h.restore();
		expect(said).toContain(
			`Actions may still be on in ${REPO} (a switch on's result was never saved): call again, and if this comes back switch it off by hand at https://github.com/${REPO}/settings/actions`
		);
		expect(vi.mocked(console.error).mock.calls.flat().join("\n")).toContain(`Actions was switched off on ${REPO} — this is not recorded: `);
		expect(h.note()).not.toBeNull();
	});
});
