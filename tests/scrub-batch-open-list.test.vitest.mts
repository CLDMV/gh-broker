/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-batch-open-list.test.vitest.mts
 *	@Date: 2026-12-22T00:00:00-08:00 (1797926400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T00:00:00-08:00 (1797926400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The batch reserve's numbered list: each `open` line shows what the scrub destroys,
 * the way each `delete` line does, because the code the user gives acknowledges those
 * losses (#348).
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { chainFixture, harness, READ_SET, cleanHarnessDirs } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };

async function listOf(step: "open" | "delete", item: Record<string, unknown>): Promise<string[]> {
	// A delete needs a chain whose snapshot lists the pull requests.
	const pulls = { "2": "closed", "3": "closed", "4": "closed" } as const;
	const listed = chainFixture({ snapshot: { ...(chainFixture().snapshot as object), pulls } });
	const h = harness({ chains: step === "delete" ? [listed] : [] });
	h.github.pullStates = vi.fn(async () => pulls);
	(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ pullRequests: 3, releases: 2 }));
	const result = (await h.call({
		action: "reserve",
		kind: "batch",
		step,
		scrubId: "scrub-1",
		...ARGS,
		items: [{ owner: "example-org", repo: "repo", ...item }]
	})) as { summary: string[] };
	return result.summary.filter((line) => line.includes("example-org/repo"));
}

describe("the batch reserve's repo lines (#348)", () => {
	it("an open line shows the non-zero destruction counts", async () => {
		const [line] = await listOf("open", { budgets: { transfersOut: 5 } });
		expect(line).toMatch(/3 pull requests/i);
		expect(line).toMatch(/2 releases/i);
		expect(line).toMatch(/5 ops/);
	});

	it("matches what a delete line shows for the same repo", async () => {
		const [open] = await listOf("open", { budgets: { transfersOut: 5 } });
		const [del] = await listOf("delete", { pulls: { saved: 3 } });
		const counts = (line: string): string =>
			line.slice(line.indexOf("Lost if the repo is deleted"), line.indexOf(";", line.indexOf("Lost")));
		expect(counts(open!)).toBe(counts(del!));
	});
});
