/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-stop-gaps.test.vitest.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** What one look before a delete or an opening asked and a sister didn't. */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, cleanHarnessDirs, grantFixture } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

type Mode = "single" | "draw";
const WHO = { session: "sess-1", scrubToken: "tok-1" };
const REPO = { owner: "example-org", repo: "repo" };
const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;

/** A delete ready to run. `started()` is true once the code is used or the item drawn. */
async function deletion(mode: Mode) {
	const h = harness({ grants: mode === "draw" ? [grantFixture()] : [] });
	(h.service as unknown as { holdingRepoName: string }).holdingRepoName = "example-org/holding";
	let reservationId = "";
	if (mode === "single") {
		await h.call({ action: "reserve", kind: "delete", ...REPO, ...WHO });
		reservationId = h.readState().reservation!.id;
	}
	const started = (): boolean =>
		mode === "single" ? fn(h.gate.authorizeOnce).mock.calls.length > 0 : h.readState().grants![0]!.items[0]!.status === "drawn";
	const run = (): Promise<unknown> =>
		mode === "single"
			? h.call({ action: "repo_delete", reservationId, otp: "123456", ...WHO })
			: h.call({ action: "batch_draw", grantId: "grant-1", ...REPO, ...WHO });
	/** From the `nth` identity read after the start on, the repo answers under `fullName`. */
	const movesTo = (fullName: string, nth: number): void => {
		const mock = fn(h.github.identity);
		const real = mock.getMockImplementation()!;
		let seen = 0;
		mock.mockImplementation(async (...args: unknown[]) => {
			const identity = (await real(...args)) as Record<string, unknown>;
			return started() && ++seen >= nth ? { ...identity, fullName } : identity;
		});
	};
	return { h, run, movesTo, started };
}

describe.each(["single", "draw"] as const)("%s: the last looks before the DELETE compare the name", (mode) => {
	it.each([1, 2])("a rename seen by look %i: nothing is sent", async (nth) => {
		const { h, run, movesTo } = await deletion(mode);
		movesTo("example-org/moved", nth);
		await expect(run()).rejects.toThrow(/the repo is now called example-org\/moved, .* nothing was deleted\. Reserve the delete again/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.delete.attempted).toBeNull();
	});

	it.each([1, 2])("a transfer seen by look %i: nothing is sent", async (nth) => {
		const { h, run, movesTo } = await deletion(mode);
		movesTo("other-org/repo", nth);
		await expect(run()).rejects.toThrow(/the repo now belongs to other-org: it is other-org\/repo, .* nothing was deleted/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("a name that differs in case only is the same name", async () => {
		const { h, run, movesTo } = await deletion(mode);
		movesTo("Example-Org/Repo", 1);
		await run();
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
	});
});

describe("repo_delete asks before the code what the last looks ask", () => {
	it.each([
		["holding has more issues than recorded", "holdingIssues", 5, /holding repo has 5 issues, .* Nothing was deleted\./],
		["the highest number grew", "maxIssueNumber", 99, /highest number grew to 99 since the reserve/]
	] as const)("%s: the code isn't used", async (_name, read, value, text) => {
		const { h, run } = await deletion("single");
		(h.service as unknown as { holdingRepoName: string }).holdingRepoName = "example-org/holding";
		fn(h.github[read]).mockResolvedValue(value);
		await expect(run()).rejects.toThrow(text);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});

	it.each(["holdingIssues", "maxIssueNumber"] as const)("a failed read of %s leaves the approval standing", async (read) => {
		const { h, run } = await deletion("single");
		fn(h.github[read]).mockRejectedValueOnce(new Error("read down"));
		await expect(run()).rejects.toThrow(/could not be read/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().reservation).not.toBeNull();
		await run();
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
	});

	it("a record root saved after the approval was asked for costs no code", async () => {
		const { h, run } = await deletion("single");
		await h.store.run(() => {
			const state = h.readState();
			const scrub = state.scrubs["scrub-1"]!;
			const lost = [{ number: 5, node: "node-5", at: "2999-01-01T00:00:00.000Z", reason: "gone", unchecked: [] }];
			h.store.write({
				...state,
				scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains: scrub.chains.map((c) => ({ ...c, lost })) } }
			});
		});
		await expect(run()).rejects.toThrow(/root recorded an issue of this repo after this delete was approved/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});
});
