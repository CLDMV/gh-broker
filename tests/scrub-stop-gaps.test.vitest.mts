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
import { harness, cleanHarnessDirs, chainFixture, grantFixture, READ_SET } from "./scrub-batch-harness.mjs";
import { hashToken } from "../src/scrub/reservations.ts";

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

describe("approving an opening asks what the draw asks", () => {
	const ITEM = { owner: "example-org", repo: "repo", budgets: { transfersOut: 1 } };
	type State = Record<string, any>;
	const chains = (state: State): void => {
		state["scrubs"]["scrub-1"].chains.push(chainFixture({ phase: "open", movedOut: {} }));
	};
	const otherLock = (state: State): void => {
		state["scrubs"]["scrub-2"] = {
			scrubId: "scrub-2",
			tokenHash: hashToken("tok-2"),
			holdingLock: { scrubId: "scrub-2", acquiredAt: "2026-01-01T00:00:00.000Z" },
			chains: []
		};
	};

	/** An opening reserved while nothing was wrong. */
	async function reserved() {
		const h = harness({ chains: [], grants: [] });
		const state = h.readState() as unknown as State;
		state["scrubs"]["scrub-1"].holdingLock = null;
		h.store.write(state as never);
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () => READ_SET());
		await h.call({ action: "reserve", kind: "batch", step: "open", scrubId: "scrub-1", items: [ITEM], ...WHO });
		const id = h.readState().reservation!.id;
		const approve = (): Promise<unknown> => h.call({ action: "batch_approve", reservationId: id, otp: "123456", ...WHO });
		return { h, approve };
	}

	it.each<[string, (h: Awaited<ReturnType<typeof reserved>>["h"]) => Promise<void> | void, RegExp]>([
		["the repo has a chain", (h) => saved(h, chains), /item 1 \(example-org\/repo\): the repo already has an unfinished scrub chain/],
		["another scrub holds the lock", (h) => saved(h, otherLock), /another scrub \(scrub-2\) holds the holding lock/],
		["holding has an issue", (h) => void fn(h.github.holdingIssues).mockResolvedValue(1), /needs a zero-issue holding/],
		[
			"another scrub's marker is on holding",
			(h) => void fn(h.github.holdingMarker).mockResolvedValue({ sha: "m2", content: { scrubId: "scrub-9", tokenHash: "0".repeat(64) } }),
			/another scrub \(scrub-9\) holds the holding lock/
		]
	])("%s: the code isn't used", async (_name, fault, text) => {
		const { h, approve } = await reserved();
		await fault(h);
		await expect(approve()).rejects.toThrow(text);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().grants ?? []).toHaveLength(0);
	});

	it("a chain opened while holding is read: the section refuses, and the code isn't used", async () => {
		const { h, approve } = await reserved();
		fn(h.github.holdingMarker).mockImplementation(async () => {
			await saved(h, chains);
			return undefined;
		});
		await expect(approve()).rejects.toThrow(/the repo already has an unfinished scrub chain/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});

	it.each(["holdingIssues", "holdingMarker"] as const)("a failed read of %s leaves the approval standing", async (read) => {
		const { h, approve } = await reserved();
		fn(h.github[read]).mockRejectedValueOnce(new Error("read down"));
		await expect(approve()).rejects.toThrow(/could not be read \(read down\)/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().reservation).not.toBeNull();
		await approve();
		expect(h.readState().grants).toHaveLength(1);
	});
});

/** Changes the saved state under the store's lock. */
async function saved(h: ReturnType<typeof harness>, change: (state: Record<string, any>) => void): Promise<void> {
	await h.store.run(() => {
		const state = h.readState() as unknown as Record<string, any>;
		change(state);
		h.store.write(state as never);
	});
}

describe.each(["single", "draw"] as const)("%s: npm provenance is read again before the DELETE", (mode) => {
	const PACKAGES = { provenance: true, packages: ["@example/pkg"] };

	it.each([
		["a package got provenance", async () => PACKAGES, /npm provenance and no recorded npm_ack.*Nothing was deleted\./],
		["the read fails", async () => Promise.reject(new Error("read down")), /the npm provenance could not be read/]
	] as const)("%s after the checks before the code: nothing is sent", async (_name, answer, text) => {
		const { h, run, started } = await deletion(mode);
		const mock = fn(h.github.npmProvenance);
		const real = mock.getMockImplementation()!;
		mock.mockImplementation(async (...args: unknown[]) => (started() ? answer() : real(...args)));
		await expect(run()).rejects.toThrow(text);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.delete.attempted).toBeNull();
	});
});
