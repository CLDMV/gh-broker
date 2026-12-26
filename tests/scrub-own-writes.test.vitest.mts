/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-own-writes.test.vitest.mts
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
 * A write to GitHub that scrub makes on its own leaves an audit row (#495): the marker on the holding repo, and Actions
 * switched off again after a switch on's result was never saved.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { ScrubService } from "../src/scrub/service.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import type { HoldingMarker } from "../src/core/verbs/scrub/holding-lock.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { harness, cleanHarnessDirs, chainFixture, T0, iso } from "./scrub-batch-harness.mjs";
import { chain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

const REPO = "example-org/repo";
const HOLDING = "example-org/holding";

let printed: string[] = [];
beforeEach(() => {
	printed = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => void printed.push(String(line)));
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	cleanHarnessDirs();
	cleanRestoreDirs();
});

/** The audit rows of the writes, without their time. */
const rows = (): unknown[] =>
	printed
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line))
		.filter((row) => ["marker_write", "marker_delete", "actions_off"].includes(row.scrub?.action))
		.map(({ ts: _ts, ...row }) => row);

const row = (action: string, repo: string, detail: string, ok = true) => ({
	tool: "scrub",
	decision: "custom",
	ok,
	detail,
	repo,
	scrub: { action, scrubId: "scrub-1", chain: REPO, target: repo }
});

const failWith = (status: number) => Object.assign(new Error("failed"), { status });

const marker = (phase: string): HoldingMarker => ({
	scrubId: "scrub-1",
	tokenHash: hashToken("tok-1"),
	acquiredAt: iso(T0),
	chains: [{ repo: REPO, phase, id: 11 }]
});

/** A service over the harness's state whose marker reads as `found`; runs the marker's own look once. */
async function looked(found: HoldingMarker | undefined, over: { phase?: string; held?: boolean; refused?: number } = {}) {
	const h = harness({ chains: [chainFixture({ phase: over.phase ?? "moved-out" })] });
	vi.mocked(h.github.holdingMarker).mockImplementation(async () => (found ? { sha: "v1", content: found } : undefined));
	if (over.refused !== undefined)
		vi.mocked(h.github.writeHoldingMarker).mockImplementation(async () => {
			throw failWith(over.refused!);
		});
	if (over.held === false) {
		const read = h.store.read();
		if (!read.ok) throw new Error("the state is unreadable");
		const scrub = read.state.scrubs["scrub-1"]!;
		h.store.write({ ...read.state, scrubs: { "scrub-1": { ...scrub, holdingLock: null } } });
	}
	const service = new ScrubService(
		h.store,
		() => undefined,
		() => undefined,
		{ github: h.github, now: () => h.clock.t, sleep: async () => {}, holdingRepo: HOLDING }
	);
	await (service as unknown as { markers: { sync: (o: { wait: boolean }) => Promise<void> } }).markers.sync({ wait: true });
	return h;
}

/** A restore harness with a switch on's note that no call holds; the next call settles it. */
async function settled(setActionsPermissions: ScrubGithub["setActionsPermissions"]) {
	// With the empty grant list a state read from disk has: the store serves what it was last given.
	const state = { ...scrubFixture([chain({ phase: "restored", switching: { actions: iso(T0) } })]), grants: [] };
	const h = restoreHarness(state, {
		setActionsPermissions,
		actionsEnabled: vi.fn(async () => true),
		ownerRepoList: vi.fn(async () => []),
		authenticatedLogin: vi.fn(async () => "scrub-login")
	} as Partial<ScrubGithub>);
	await h.call({ action: "session_status" });
	return h;
}

describe("a write scrub makes on its own", () => {
	it("writes a row when it creates the marker", async () => {
		await looked(undefined);
		expect(rows()).toEqual([row("marker_write", HOLDING, `create SCRUB-LOCK.json (${REPO}#11:moved-out): done`)]);
		expect(printed.join("\n")).not.toContain(hashToken("tok-1"));
	});

	it("writes a row when it updates the marker", async () => {
		await looked(marker("open"));
		expect(rows()).toEqual([row("marker_write", HOLDING, `update SCRUB-LOCK.json (${REPO}#11:moved-out): done`)]);
	});

	it("writes a row when it deletes the marker", async () => {
		await looked(marker("finished"), { phase: "finished", held: false });
		expect(rows()).toEqual([row("marker_delete", HOLDING, `delete SCRUB-LOCK.json (${REPO}#11:finished): done`)]);
	});

	it("writes no row when there is nothing to write", async () => {
		await looked(marker("moved-out"));
		expect(rows()).toEqual([]);
	});

	it("writes a row when it switches Actions off again", async () => {
		await settled(vi.fn(async () => {}));
		expect(rows()).toEqual([row("actions_off", REPO, "switch Actions off: done")]);
	});

	it("says in the row that GitHub refused a marker write", async () => {
		await looked(undefined, { refused: 403 });
		expect(rows()).toEqual([row("marker_write", HOLDING, `create SCRUB-LOCK.json (${REPO}#11:moved-out): GitHub answered 403`, false)]);
	});

	it("says in the row that GitHub refused the switch off", async () => {
		await settled(
			vi.fn(async () => {
				throw failWith(403);
			})
		);
		expect(rows()).toEqual([row("actions_off", REPO, "switch Actions off: GitHub answered 403", false)]);
	});

	it("says in the row that GitHub did not answer", async () => {
		await settled(
			vi.fn(async () => {
				throw new Error("timeout");
			})
		);
		expect(rows()).toEqual([row("actions_off", REPO, "switch Actions off: no answer from GitHub", false)]);
	});

	it("names a deleted marker's chains from the state, not from the file", async () => {
		await looked(
			{ ...marker("finished"), chains: [{ repo: "Example-Org/Repo", phase: "open", id: 11 }] },
			{ phase: "finished", held: false }
		);
		expect(rows()).toEqual([row("marker_delete", HOLDING, `delete SCRUB-LOCK.json (${REPO}#11:finished): done`)]);
	});
});
