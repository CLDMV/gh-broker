/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-advance-batch-open.test.vitest.mts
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
 * A batch open (#386, step 2): the chain it opens gets the same manual.md checklist as a single open, and a draw
 * whose snapshot read failed leaves a chain that takes it later.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { harness, grantFixture, cleanHarnessDirs, READ_SET } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

describe("a batch open draw", () => {
	it("writes the checklist of what the restore never does", async () => {
		const h = harness({
			chains: [],
			grants: [
				grantFixture({
					step: "open",
					items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), budgets: { transfersOut: 1 } }]
				})
			]
		});
		await h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("snapshotted");
		const path = join(dirname(h.statePath), "manual.md");
		expect(existsSync(path), "manual.md is written").toBe(true);
		expect(readFileSync(path, "utf8")).toContain("deploy keys are not restored");
	});

	it("takes the snapshot after a batch open whose read failed", async () => {
		const item = {
			id: 11,
			name: "example-org/repo",
			status: "ready",
			destructionSet: READ_SET(),
			budgets: { transfersOut: 1, snapshot: 1 }
		};
		const h = harness({ chains: [], grants: [grantFixture({ step: "open", items: [item] })] });
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("the read failed"));
		const draw = { action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" };
		await expect(h.call(draw)).rejects.toThrow("run settings_snapshot to take the snapshot, or reserve a further session");
		await expect(h.call({ action: "settings_snapshot", session: "sess-1", scrubToken: "tok-1" })).resolves.toBeDefined();
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("snapshotted");
	});
});
