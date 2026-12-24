/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-advance-race.test.vitest.mts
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
 * What a call that waits on GitHub saves when the chain moved on meanwhile (#386): the snapshot of an open and
 * of a batch draw is saved only while the chain is still open without one, a waived Actions item does not settle
 * a restored chain while Actions may still be on, and a session is sized for the ack the registry has outgrown.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { rmSync } from "node:fs";
import { harness as batchHarness, grantFixture, cleanHarnessDirs, READ_SET } from "./scrub-batch-harness.mjs";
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
	cleanHarnessDirs();
	cleanRestoreDirs();
	rmSync(ROOT, { recursive: true, force: true });
});

const read = (labels: unknown[], issueState: Record<string, unknown> = {}) => ({
	kinds: { labels },
	issueState,
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
});
/** A promise the test settles by hand, to hold a GitHub read open. */
const deferred = <T,>() => {
	let resolve: (value: T) => void = () => {};
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
};
const waitFor = async (check: () => boolean): Promise<void> => {
	for (let i = 0; i < 500 && !check(); i++) await new Promise((done) => setTimeout(done, 5));
	if (!check()) throw new Error("the awaited state was not reached");
};

describe("a batch open draw whose snapshot read outlasts the chain's next steps", () => {
	it("keeps the phase and the snapshot the chain has by then", async () => {
		const t = { session: "sess-1", scrubToken: "tok-1" };
		const h = batchHarness({
			chains: [],
			grants: [
				grantFixture({
					step: "open",
					items: [
						{
							id: 11,
							name: "example-org/repo",
							status: "ready",
							destructionSet: READ_SET(),
							budgets: { transfersOut: 5, snapshot: 3 }
						}
					]
				})
			]
		});
		const gate = deferred<ReturnType<typeof read>>();
		let reads = 0;
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			reads++;
			return reads === 1 ? await gate.promise : read([], { "4": { locked: true, pinned: false, activeLockReason: null } });
		});
		const draw = h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...t });
		await waitFor(() => reads === 1);
		await h.call({ action: "settings_snapshot", ...t });
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1, lowest: 4 });
		await h.call({ action: "issue_transfer_out", ...t });
		const stored = () => h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(stored().phase).toBe("moved-out");
		gate.resolve(read([]));
		await draw;
		expect(stored().phase).toBe("moved-out");
		expect(Object.keys(stored().snapshot!.issueState)).toEqual(["4"]);
	});
});

describe("an open whose snapshot read outlasts the chain's next steps", () => {
	it("keeps the phase and the snapshot the chain has by then", async () => {
		const h = openHarness();
		const live = {
			openedAt: iso(T0 - 600_000),
			expiresAt: iso(T0 + 3_600_000),
			declared: { snapshot: 2 },
			remaining: { snapshot: 2 },
			globalShare: 500
		};
		h.seed({
			version: 1,
			clockFloorMs: T0 - 600_000,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				"scrub-1": scrubFixture({
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0 - 600_000) },
					chains: [chainFixture({ sessions: [live] })]
				})
			}
		} as never);
		const gate = deferred<ReturnType<typeof read>>();
		let reads = 0;
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			reads++;
			return reads === 1 ? await gate.promise : read([], { "4": { locked: true, pinned: false, activeLockReason: null } });
		});
		const args = await h.reserveThenOpen({ continuation: true });
		const opening = h.call(args, h.caller);
		await waitFor(() => reads === 1);
		await h.call({ action: "settings_snapshot", scrubToken: "tok-1" }, h.caller);
		const chainNow = () => h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chainNow().phase).toBe("snapshotted");
		gate.resolve(read([]));
		await opening;
		expect(chainNow().phase).toBe("snapshotted");
		expect(Object.keys(chainNow().snapshot!.issueState)).toEqual(["4"]);
		expect(chainNow().sessions).toHaveLength(2);
	});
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
