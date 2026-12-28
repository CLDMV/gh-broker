/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-phases.test.vitest.mts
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
 * The service's phase checks (#386, step 1): a call in a phase the action doesn't run in is
 * refused with the wording the action always had. The expected phases and words are spelled
 * out in the matrix helper, not read from the action table.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { LIVE, PHASES, WORDS } from "./helpers/scrub-phase-matrix.mts";
import { actionArgs, chain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	cleanRestoreDirs();
});

/** Per action: the call, and what the chain needs so that nothing refuses before the phase check. */
const CALLS: Partial<Record<string, { args: Record<string, unknown>; fresh?: boolean }>> = {
	settings_snapshot: { args: {}, fresh: true },
	holding_labels: { args: {}, fresh: true },
	issue_transfer_out: { args: {}, fresh: true },
	abort: { args: {}, fresh: true },
	repo_create: { args: {} },
	issue_transfer_back: { args: { originalNumber: 1 } },
	issue_rebuild: { args: { original_number: 1, title: "t", body: "b" } },
	placeholder_create: { args: {} },
	placeholder_delete: { args: { node: "node-x" } },
	comment_rebuild: { args: { issue_number: 1, comment: 1, body: "b" } },
	relink: { args: { original: 1, field: "state" } },
	holding_delete: { args: { node: "node-x" } },
	issue_edit: { args: { issue: 1, body: "b" } },
	settings_restore: { args: { kinds: ["labels"] } },
	secret_access: { args: {} },
	restore_waive: { args: { kind: "labels", item: "bug", reason: "r" } },
	settings_diff: { args: {} },
	finish: { args: {} }
};

describe("the service reads the table", () => {
	for (const [name, call] of Object.entries(CALLS) as Array<[string, NonNullable<(typeof CALLS)[string]>]>) {
		it(`${name}: refused for its phase in every live phase the table leaves out, and not in the others`, async () => {
			const words = WORDS[name];
			if (!words) throw new Error(`no words for ${name}`);
			for (const phase of LIVE) {
				const fixture = chain({
					phase,
					// An open chain takes a snapshot only while it has none.
					...(name === "settings_snapshot" && phase === "open" ? { snapshot: null } : {}),
					...(call.fresh ? { delete: { attempted: null, confirmed: null }, create: { attempted: null, confirmed: null }, newId: null } : {})
				});
				const h = restoreHarness(scrubFixture([fixture]));
				const run = h.call(actionArgs({ action: name, ...call.args }));
				if (PHASES[name].includes(phase)) {
					const error = await run.then(
						() => undefined,
						(err: unknown) => (err instanceof Error ? err.message : String(err))
					);
					expect(error ?? "", `${name} in ${phase}`).not.toContain(words(phase));
				} else {
					await expect(run, `${name} in ${phase}`).rejects.toThrow(words(phase));
				}
			}
		});
	}

	it("settings_snapshot: a chain in the open phase that already has a snapshot is refused", async () => {
		const h = restoreHarness(
			scrubFixture([
				chain({ phase: "open", delete: { attempted: null, confirmed: null }, create: { attempted: null, confirmed: null }, newId: null })
			])
		);
		await expect(h.call(actionArgs({ action: "settings_snapshot" }))).rejects.toThrow(WORDS.settings_snapshot!("open"));
	});

	it("dispatch: an entry runs only in the phase its config names", async () => {
		const entries = [{ repo: "<session>", workflow: "sync.yml", phase: "walked", repoInput: null, inputs: {} }];
		for (const phase of LIVE) {
			const h = restoreHarness(scrubFixture([chain({ phase })]), {}, entries);
			const run = h.call(actionArgs({ action: "dispatch", entry: "sync.yml" }));
			if (phase === "walked") await expect(run).resolves.toMatchObject({ entry: "sync.yml" });
			else await expect(run, phase).rejects.toThrow(`the "sync.yml" dispatch runs in the walked phase (the chain is ${phase})`);
		}
	});
});
