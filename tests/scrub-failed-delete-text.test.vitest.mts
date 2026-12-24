/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-failed-delete-text.test.vitest.mts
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
 * A DELETE that failed while the repo's old name is gone and the owner's list does not settle it (#435):
 * "the delete landed" is said only when the DELETE succeeded; otherwise the text gives GitHub's answer,
 * and the next step follows the repo's current name and the retry.
 */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, cleanHarnessDirs, chainFixture, grantFixture } from "./scrub-batch-harness.mjs";
import { answerWith, noAnswer, realError } from "./scrub-real-errors.mjs";

afterAll(() => cleanHarnessDirs());

const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const ARGS = { session: "sess-1", scrubToken: "tok-1" };

type Mode = "single" | "draw";
type Listing = "shows the id under another name" | "is incomplete";

async function run(mode: Mode, retries: number, error: Error | undefined, listing: Listing): Promise<string> {
	const h = harness({
		chains: [chainFixture({ delete: { attempted: null, confirmed: null, retries } })],
		grants: mode === "draw" ? [grantFixture()] : []
	});
	let sent = false;
	fn(h.github.repoDelete).mockImplementation(async () => {
		sent = true;
		if (error) throw error;
	});
	// After the DELETE the name is gone, and the owner's list is the only thing left to read.
	fn(h.github.identity).mockImplementation(async (fullName: string) =>
		fullName === "example-org/repo" && !sent ? { id: 11, fullName } : undefined
	);
	fn(h.github.ownerRepoList).mockImplementation(async () => {
		if (!sent) return [{ id: 11, fullName: "example-org/repo" }];
		if (listing === "is incomplete") throw new Error("list down");
		return [{ id: 11, fullName: "example-org/renamed" }];
	});
	try {
		if (mode === "single") {
			await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
			await h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		} else await h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS });
	} catch (err) {
		return (err as Error).message;
	}
	throw new Error("the call did not refuse");
}

describe.each(["single", "draw"] as const)("%s: a failed DELETE, the name gone, the list does not settle it", (mode) => {
	it("GitHub answered 502, the list shows the id under another name, retry unused: the answer, and a reserve under that name", async () => {
		const text = await run(mode, 0, await realError(answerWith(502)), "shows the id under another name");
		expect(text).toMatch(/^the delete failed \(status 502\) — GitHub answered 502\. /);
		expect(text).not.toMatch(/the delete landed/);
		expect(text).toContain("the owner's repo list still shows the old id");
		expect(text).toContain("the recovery is to reserve again under `example-org/renamed` — the design's one retry");
	});

	it("no answer came, the list shows the id under another name, the retry used: the answer, and root's way out", async () => {
		const text = await run(mode, 1, await noAnswer(), "shows the id under another name");
		expect(text).toMatch(/^the delete failed \(connect ECONNRESET\) — No answer came from GitHub\. /);
		expect(text).not.toMatch(/the delete landed/);
		expect(text).toContain("the retry is already spent");
		expect(text).toContain("remove the repo at `example-org/renamed` by hand");
		expect(text).toContain("scrub retire example-org/repo");
		expect(text).not.toContain("the design's one retry");
	});

	it("GitHub answered 502 and the list could not be shown complete: the answer, then the list's state", async () => {
		const text = await run(mode, 0, await realError(answerWith(502)), "is incomplete");
		expect(text).toMatch(/^the delete failed \(status 502\) — GitHub answered 502\. /);
		expect(text).toContain("the owner's repo list could not be shown complete");
		expect(text).toContain("the recovery is a fresh delete reserve, whose crash read re-checks");
	});

	it("a DELETE that succeeded and a list that still shows the id keeps the text for a delete that landed", async () => {
		const text = await run(mode, 0, undefined, "shows the id under another name");
		expect(text).toMatch(
			/^the delete landed, but the delete's outcome is not settled: the owner's repo list still shows the old id — the record stays attempted, unconfirmed; the recovery is a fresh delete reserve, whose crash read re-checks/
		);
	});
});
