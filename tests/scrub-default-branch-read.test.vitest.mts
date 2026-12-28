/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-default-branch-read.test.vitest.mts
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
 * A failed read of the default branch (#481) is recorded for its kind, as a failed list read is: the
 * other kinds go on, and root can waive it.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { waive, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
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
/** An onboarding run that succeeded: the access-granting kinds, `merge` among them, restore only after one. */
const ONBOARDED = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) };
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

const failWith = (status: number) => Object.assign(new Error("failed"), { status, response: { status } });
const failing = (status: number) =>
	vi.fn(async () => {
		throw failWith(status);
	});
const built = (gh: Record<string, unknown>, over: Partial<ChainRecord> = {}) =>
	restoreHarness(scrubFixture([chain(over)]), gh as Partial<ScrubGithub>);
type Harness = ReturnType<typeof built>;
const stored = (h: Harness): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
const restore = (h: Harness, ...kinds: string[]) => h.call(actionArgs({ action: "settings_restore", kinds }));

/** Root's waive against the harness's store. */
const rootWaive = (h: Harness) =>
	waive(
		[REPO, "default_branch", "main", "--reason", "owner confirmed"],
		{ otp: { statePath: join(h.dir, "otp.json") } } as never,
		{
			log: () => {},
			error: () => {},
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
			rename: (from: string, to: string) => renameSync(from, to),
			actionsEnabled: async () => false,
			audit: () => {}
		} as never
	);

describe("a default branch that can't be read", () => {
	it("is recorded as a read failure, and the other kinds go on", async () => {
		const h = built({ defaultBranch: failing(500) }, { onboarding: ONBOARDED });
		await restore(h, "default_branch", "merge");
		expect(stored(h).restoreFailures.default_branch).toEqual([{ item: "main", status: 500, kind: "read" }]);
		expect(stored(h).restoreKinds.merge).toEqual(["allow_squash_merge"]);
		expect(h.manual()).toContain(`the restore of default_branch "main" failed with 500 — its branch could not be read`);
	});

	it("the agent is refused with root's command, and root waives it", async () => {
		const h = built({ defaultBranch: failing(500) });
		await restore(h, "default_branch");
		await expect(h.call(actionArgs({ action: "restore_waive", kind: "default_branch", item: "main", reason: "checked" }))).rejects.toThrow(
			/needs ROOT to waive \(its branch could not be read: status 500\)/
		);
		await expect(rootWaive(h)).resolves.toBe(0);
	});

	it("is applied by a later call that reads it", async () => {
		const defaultBranch = vi.fn(async () => "main").mockRejectedValueOnce(failWith(500));
		const h = built({ defaultBranch });
		await restore(h, "default_branch");
		await restore(h, "default_branch");
		expect(stored(h).restoreKinds.default_branch).toEqual(["main"]);
		expect(stored(h).restoreFailures.default_branch).toEqual([]);
	});

	it("a rate limit still stops the call", async () => {
		const h = built({ defaultBranch: failing(429) });
		await expect(restore(h, "default_branch")).rejects.toThrow(/the restore failed/);
		expect(stored(h).restoreFailures.default_branch).toBeUndefined();
	});
});
