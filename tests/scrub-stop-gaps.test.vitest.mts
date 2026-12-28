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
import { harness, cleanHarnessDirs, chainFixture, grantFixture, READ_SET, iso, T0 } from "./scrub-batch-harness.mjs";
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
		const used = mode === "single" ? "The code was used; nothing was deleted" : "The batch item is used up";
		await expect(run()).rejects.toThrow(
			new RegExp(`the repo is now called example-org/moved, not example-org/repo\\. Reserve the delete again under that name\\. .*${used}`)
		);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.delete.attempted).toBeNull();
	});

	it.each([1, 2])("a transfer seen by look %i: nothing is sent", async (nth) => {
		const { h, run, movesTo } = await deletion(mode);
		movesTo("other-org/repo", nth);
		await expect(run()).rejects.toThrow(
			/now belongs to other-org: it is other-org\/repo, not example-org\/repo\. If it was transferred, transfer it back to example-org\. If the organization was renamed, rename it back\. Then reserve the delete again/
		);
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
		["holding has more issues than recorded", "holdingIssues", 5, /holding repo has 5 issues, .*nothing was deleted/],
		[
			"the highest number grew",
			"maxIssueNumber",
			99,
			/highest number grew to 99 since the scrub recorded its highest number, 7\..*take settings_snapshot again/
		]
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
		await expect(run()).rejects.toThrow(/root recorded an issue of this repo after this approval was asked for/);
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
		["a package got provenance", async () => PACKAGES, /npm provenance and no recorded npm_ack.*nothing was deleted/i],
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

/** How often a refusal says that nothing was deleted. */
const saidNothing = async (call: Promise<unknown>): Promise<number> => {
	const text = await call.then(
		() => "",
		(err: Error) => err.message
	);
	return text.match(/nothing was deleted/gi)?.length ?? 0;
};

describe("what a refusal says once", () => {
	it("holding, before the code", async () => {
		const { h, run } = await deletion("single");
		fn(h.github.holdingIssues).mockResolvedValue(5);
		expect(await saidNothing(run())).toBe(1);
	});

	it("npm, at the save", async () => {
		const { h, run, started } = await deletion("single");
		const mock = fn(h.github.npmProvenance);
		const real = mock.getMockImplementation()!;
		mock.mockImplementation(async (...args: unknown[]) => (started() ? { provenance: true, packages: ["@example/pkg"] } : real(...args)));
		expect(await saidNothing(run())).toBe(1);
	});
});

describe("the order of the reads", () => {
	const last = (mock: unknown): number => fn(mock).mock.invocationCallOrder.at(-1)!;
	const first = (mock: unknown): number => fn(mock).mock.invocationCallOrder[0]!;

	it("the repo's name is the last thing read before the DELETE, after its packages and npm", async () => {
		const linked = { packages: [], looked: [] };
		const h = harness({ grants: [] });
		(h.github as unknown as Record<string, unknown>)["linkedNow"] = vi.fn(async () => ({ known: true, linked }));
		fn(h.github.destructionSet).mockImplementation(async () => READ_SET({ linked }));
		await saved(h, (state) => {
			state["scrubs"]["scrub-1"].chains[0].destructionSet.linked = linked;
		});
		await h.call({ action: "reserve", kind: "delete", ...REPO, ...WHO });
		await h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...WHO });
		expect(last(h.github.identity)).toBeGreaterThan(last(h.github.npmProvenance));
		expect(last(h.github.identity)).toBeGreaterThan(last((h.github as unknown as Record<string, unknown>)["linkedNow"]));
	});

	it("repo_delete starts the highest number and holding before the destruction set is read", async () => {
		const { h, run } = await deletion("single");
		for (const read of [h.github.maxIssueNumber, h.github.holdingIssues, h.github.destructionSet]) fn(read).mockClear();
		await run();
		expect(first(h.github.maxIssueNumber)).toBeLessThan(first(h.github.destructionSet));
		expect(first(h.github.holdingIssues)).toBeLessThan(first(h.github.destructionSet));
	});
});

describe("a higher number than the scrub recorded", () => {
	const budgets = { transfersOut: 5, snapshot: 2 };
	const retakable = () =>
		harness({
			chains: [
				chainFixture({
					sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: budgets, remaining: budgets, globalShare: 500 }]
				})
			],
			grants: []
		});

	it.each([
		["reserve", { action: "reserve", kind: "delete", ...REPO }],
		["batch reserve", { action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items: [REPO] }]
	])("%s refuses it, so no code is asked for", async (_name, args) => {
		const h = retakable();
		fn(h.github.maxIssueNumber).mockResolvedValue(99);
		await expect(h.call({ ...args, ...WHO })).rejects.toThrow(/highest number grew to 99 .*take settings_snapshot again/);
		expect(h.readState().reservation ?? null).toBeNull();
	});

	it("settings_snapshot records it, and the delete can be reserved and sent", async () => {
		const h = retakable();
		// A discussion opened since: the snapshot lists no such number.
		fn(h.github.maxIssueNumber).mockResolvedValue(99);
		await h.call({ action: "settings_snapshot", scrubToken: "tok-1" });
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.maxNumber).toBe(99);
		await h.call({ action: "reserve", kind: "delete", ...REPO, ...WHO });
		await h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...WHO });
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
	});

	it("after an unanswered delete, reserve names retire and no new snapshot", async () => {
		const h = harness({ chains: [chainFixture({ delete: { attempted: iso(T0), confirmed: null, retries: 0 } })], grants: [] });
		h.clock.t = T0 + 700_000;
		fn(h.github.maxIssueNumber).mockResolvedValue(99);
		const said = await h.call({ action: "reserve", kind: "delete", ...REPO, ...WHO }).then(
			() => "",
			(err: Error) => err.message
		);
		expect(said).toMatch(/highest number grew to 99 .*retire the chain: sudo gh-broker scrub retire/);
		expect(said).not.toContain("settings_snapshot");
	});

	it("a delete whose session is closed during the read before the send says the write refuses", async () => {
		const { h, run } = await deletion("single");
		const mock = fn(h.github.maxIssueNumber);
		const real = mock.getMockImplementation()!;
		mock.mockImplementationOnce(real).mockImplementationOnce(async (...args: unknown[]) => {
			await h.call({ action: "session_close", scrubToken: "tok-1" });
			return real(...args);
		});
		await expect(run()).rejects.toThrow(/closed or ran out while the call ran — the attempted write refuses/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("a batch-drawn open records the number read after its snapshot", async () => {
		const item = { id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), budgets: { transfersOut: 1 } };
		const h = harness({ chains: [], grants: [grantFixture({ step: "open", items: [item] })] });
		const snapshot = fn(h.github.readSnapshot);
		const real = snapshot.getMockImplementation()!;
		snapshot.mockImplementation(async (...args: unknown[]) => {
			// A discussion opened between the draw's first read and the snapshot.
			fn(h.github.maxIssueNumber).mockResolvedValue(99);
			return real(...args);
		});
		await h.call({ action: "batch_draw", grantId: "grant-1", ...REPO, ...WHO });
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.maxNumber).toBe(99);
	});

	it("another repo under another owner is a rename, not this repo moved", async () => {
		const h = harness({ grants: [] });
		fn(h.github.identity).mockResolvedValue({ id: 42, fullName: "other-org/repo" });
		await expect(h.call({ action: "reserve", kind: "delete", ...REPO, ...WHO })).rejects.toThrow(/redirects to other-org\/repo — a rename/);
	});

	it("seen by the last looks, the refusal says the code was used", async () => {
		const { h, run, started } = await deletion("single");
		const mock = fn(h.github.maxIssueNumber);
		const real = mock.getMockImplementation()!;
		mock.mockImplementation(async (...args: unknown[]) => (started() ? 99 : real(...args)));
		await expect(run()).rejects.toThrow(/refuses the delete\. The code was used; nothing was deleted\./);
	});

	it("a draw drops the item without a halt", async () => {
		const { h, run } = await deletion("draw");
		fn(h.github.maxIssueNumber).mockResolvedValue(99);
		await expect(run()).rejects.toThrow(/highest number grew to 99/);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped");
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
	});

	it("a draw that can't read it leaves the item ready", async () => {
		const { h, run } = await deletion("draw");
		fn(h.github.maxIssueNumber).mockRejectedValueOnce(new Error("read down"));
		await expect(run()).rejects.toThrow(/highest number could not be read/);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
	});
});

describe("a record root saved and the draw", () => {
	const record = (state: Record<string, any>): void => {
		state["scrubs"]["scrub-1"].chains[0].lost = [
			{ number: 5, node: "node-5", at: "2999-01-01T00:00:00.000Z", reason: "gone", unchecked: [] }
		];
	};

	it.each(["before it", "while it reads"] as const)("saved %s: the item is dropped, never drawn, and nothing halts", async (when) => {
		const { h, run } = await deletion("draw");
		if (when === "before it") await saved(h, record);
		else {
			const mock = fn(h.github.npmProvenance);
			const real = mock.getMockImplementation()!;
			mock.mockImplementationOnce(async (...args: unknown[]) => {
				await saved(h, record);
				return real(...args);
			});
		}
		await expect(run()).rejects.toThrow(/root recorded an issue of this repo/);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped");
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});

describe("a delete reserve of a repo that is under another owner now", () => {
	const MOVED =
		/now belongs to other-org: it is other-org\/repo, not example-org\/repo\. If it was transferred, transfer it back to example-org\. If the organization was renamed, rename it back\. Then reserve the delete again/;

	it.each([
		["reserve", null, { action: "reserve", kind: "delete" }],
		["the retry's reserve", "2026-12-01T12:00:00.000Z", { action: "reserve", kind: "delete" }],
		["batch reserve", null, { action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1" }]
	] as const)("%s", async (_name, attempted, args) => {
		const h = harness({ chains: [chainFixture({ delete: { attempted, confirmed: null } })], grants: [] });
		fn(h.github.identity).mockResolvedValue({ id: 11, fullName: "other-org/repo", ownerType: "Organization" });
		fn(h.github.ownerRepoList).mockResolvedValue([{ id: 11, fullName: "other-org/repo" }]);
		const moved = { owner: "other-org", repo: "repo" };
		await expect(h.call({ ...args, ...(args.kind === "batch" ? { items: [moved] } : moved), ...WHO })).rejects.toThrow(MOVED);
		expect(h.readState().reservation ?? null).toBeNull();
	});
});
