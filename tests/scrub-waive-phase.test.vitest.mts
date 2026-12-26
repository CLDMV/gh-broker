/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-waive-phase.test.vitest.mts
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

/** A phase that moves on while a call reads is seen before the call writes (#460). */

import { afterAll, describe, expect, it, vi } from "vitest";
import { actionArgs, chain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { ChainPhase } from "../src/scrub/types.ts";

afterAll(cleanRestoreDirs);

const landed = (resolution: "rebuilt" | "transferred-back") => ({
	"node-1": { originalNumber: 1, resolution, landedNumber: 1 }
});

const entry = (workflow: string, phase: ChainPhase) => ({ repo: "<session>", workflow, phase, repoInput: null, inputs: {} });

/** A call whose chain moves from `from` to `to` while it reads through `read`, as root's waive moves it. */
const run = (args: Record<string, unknown>, read: "identity" | "defaultBranch", from: ChainPhase, to: ChainPhase, over = {}) => {
	const h = restoreHarness(
		scrubFixture([chain({ phase: from, ...over })]),
		{ labels: vi.fn(async () => [{ name: "bug" }] as never), issueBody: vi.fn(async () => "b") },
		[entry("build.yml", from), entry("org-onboarding.yml", from)]
	);
	const mock = h.github[read] as unknown as ReturnType<typeof vi.fn>;
	const real = mock.getMockImplementation() as (...a: unknown[]) => Promise<unknown>;
	mock.mockImplementationOnce((...a: unknown[]) => {
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		h.store.write({
			...state,
			scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains: scrub.chains.map((c) => ({ ...c, phase: to })) } }
		});
		return real(...a);
	});
	return { h, call: h.call(actionArgs(args)) };
};

const writes: Array<keyof ScrubGithub> = ["addComment", "setLabels", "setIssueBody", "dispatchWorkflow"];

const untouched = (h: ReturnType<typeof restoreHarness>, budget: string) => {
	for (const write of writes) expect(h.github[write]).not.toHaveBeenCalled();
	const session = h.readState().scrubs["scrub-1"]!.chains[0]!.sessions[0]!;
	expect(session.remaining[budget]).toBe(session.declared[budget]);
};

describe("the phase moves on while a call reads", () => {
	it.each([
		["issue_edit", { action: "issue_edit", issue: 1, body: "b" }, { movedOut: landed("transferred-back") }, "edits"],
		["relink", { action: "relink", original: 1, field: "labels", value: ["bug"] }, { movedOut: landed("transferred-back") }, "relinks"],
		[
			"comment_rebuild",
			{ action: "comment_rebuild", issue_number: 1, comment: 5, body: "b" },
			{ movedOut: landed("rebuilt"), rebuilt: { "1": "new-node" } },
			"rebuildComments"
		]
	])("%s: nothing is written or spent once the chain is restored", async (_action, args, over, budget) => {
		const { h, call } = run(args, "identity", "walked", "restored", over);
		await expect(call).rejects.toThrow(/\(the chain is restored\)\. Nothing was sent to GitHub/);
		untouched(h, budget);
	});

	it.each([
		["walked", "restored"],
		["restored", "actions-on"]
	] as const)("dispatch: an entry of the %s phase is not dispatched once the chain is %s", async (from, to) => {
		const { h, call } = run({ action: "dispatch", entry: "build.yml" }, "defaultBranch", from, to);
		await expect(call).rejects.toThrow(`the "build.yml" dispatch runs in the ${from} phase (the chain is ${to})`);
		untouched(h, "dispatches");
	});

	it("dispatch: the onboarding entry still runs in a later phase", async () => {
		const { h, call } = run({ action: "dispatch", entry: "org-onboarding.yml" }, "defaultBranch", "walked", "restored");
		await expect(call).resolves.toBeTruthy();
		expect(h.github.dispatchWorkflow).toHaveBeenCalledTimes(1);
	});
});
