/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-holding-extra.test.vitest.mts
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

/** The holding repo has more issues than the scrub recorded (#408): one may be a transfer that finished late. */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, cleanHarnessDirs, chainFixture, grantFixture, iso, T0 } from "./scrub-batch-harness.mjs";
import { holdingHarness } from "./scrub-holding-harness.mjs";

afterAll(() => cleanHarnessDirs());

const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const HOLDING = "example-org/holding";
/** A harness that knows its holding repo, so the texts can name it. */
const rig = (chains: Array<Record<string, unknown>>, grants: Array<Record<string, unknown>> = []) =>
	holdingHarness({ chains, grants }, HOLDING);
const reserve = (h: ReturnType<typeof harness>) =>
	h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });

describe("the delete reserve counts the holding repo's issues", () => {
	it("refuses when holding has more issues than the records, and says where to look", async () => {
		// The fixture records one issue in holding.
		const h = rig([chainFixture()]);
		fn(h.github.holdingIssues).mockResolvedValue(3);
		await expect(reserve(h)).rejects.toThrow(
			/^The holding repo has 3 issues, but only 1 are recorded\. One may be a transfer that finished late, so nothing was deleted\. Find it in https:\/\/github\.com\/example-org\/holding\/issues\. Its timeline names the repo it came from\. Transfer it back there, then run issue_transfer_out for that repo\. Nothing was reserved\.$/
		);
		expect(h.readState().reservation).toBeNull();
	});

	it("with an open delete, adds what not to do before the day is over", async () => {
		const sentAt = iso(T0 - 60_000);
		const h = rig([chainFixture({ deleteSent: [sentAt] })]);
		fn(h.github.holdingIssues).mockResolvedValue(2);
		await expect(reserve(h)).rejects.toThrow(
			`A delete of example-org/repo was sent at ${sentAt} and GitHub didn't confirm it. Don't transfer anything back to it before ${iso(T0 - 60_000 + 86_400_000)}. Nothing was reserved.`
		);
	});

	it("fewer issues than recorded is fine", async () => {
		const h = rig([chainFixture()]);
		fn(h.github.holdingIssues).mockResolvedValue(0);
		await reserve(h);
		expect(h.readState().reservation).not.toBeNull();
	});

	it("a failed read of holding refuses the reserve and records nothing", async () => {
		const h = rig([chainFixture()]);
		fn(h.github.holdingIssues).mockRejectedValue(new Error("holding down"));
		await expect(reserve(h)).rejects.toThrow(/holding down/);
		expect(h.readState().reservation).toBeNull();
	});
});

describe("repo_delete's last reads count holding too", () => {
	it("holding gained an issue after the reserve: nothing is sent, nothing is recorded as sent", async () => {
		const h = rig([chainFixture()]);
		await reserve(h);
		fn(h.github.holdingIssues).mockResolvedValue(4);
		await expect(h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS })).rejects.toThrow(
			/^The holding repo has 4 issues, but only 1 are recorded\./
		);
		expect(fn(h.github.repoDelete)).not.toHaveBeenCalled();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.delete.attempted).toBeNull();
	});
});

describe("the draw, the aborted chains of the scrub, and a record taken off meanwhile", () => {
	// 26: the draw refuses before the item is marked drawn, and halts nothing.
	it("26: a batch draw refuses when holding has more than recorded, the item stays ready and the chain has no halt", async () => {
		const h = rig([chainFixture()], [grantFixture()]);
		fn(h.github.holdingIssues).mockResolvedValue(2);
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/^The holding repo has 2 issues, but only 1 are recorded\..* The item stays ready\.$/
		);
		expect(h.readState().grants[0]!.items[0]!.status).toBe("ready");
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
		expect(fn(h.github.repoDelete)).not.toHaveBeenCalled();
	});

	// 27: the records of an aborted chain of the same scrub are still in holding.
	const aborted = (): Record<string, unknown> =>
		chainFixture({
			oldId: 12,
			oldName: "example-org/other",
			phase: "aborted",
			abortedAt: iso(T0 - 3_600_000),
			sessions: [],
			movedOut: { "node-7": { originalNumber: 7, resolution: "in-holding" } }
		});

	it("27: the records of an aborted chain of the same scrub count: two recorded, two in holding, the reserve goes through", async () => {
		const h = rig([chainFixture(), aborted()]);
		fn(h.github.holdingIssues).mockResolvedValue(2);
		await expect(reserve(h)).resolves.toBeDefined();
		expect(h.readState().reservation).not.toBeNull();
	});

	it("27: and three in holding is one too many", async () => {
		const h = rig([chainFixture(), aborted()]);
		fn(h.github.holdingIssues).mockResolvedValue(3);
		await expect(reserve(h)).rejects.toThrow(/^The holding repo has 3 issues, but only 2 are recorded\./);
	});

	// 28a: the count in the save is a second look, and the larger of the two counts decides.
	it("28a: another chain's record taken off between the count and the save: the delete goes on", async () => {
		const h = rig([chainFixture(), { ...aborted(), phase: "moved-out", abortedAt: null }]);
		fn(h.github.holdingIssues).mockResolvedValue(2);
		await reserve(h);
		let landed = false;
		fn(h.github.holdingIssues).mockImplementation(async () => {
			// The other chain's abort lands while holding is counted after the code; the next count is right again.
			if (fn(h.gate.authorizeOnce).mock.calls.length === 0) return 2;
			if (landed) return 1;
			landed = true;
			await h.store.run(() => {
				const read = h.store.read();
				if (!read.ok) throw new Error("state unreadable");
				const scrub = read.state.scrubs["scrub-1"]!;
				h.store.write({
					...read.state,
					scrubs: {
						...read.state.scrubs,
						"scrub-1": { ...scrub, chains: scrub.chains.map((c) => (c.oldId === 12 ? { ...c, movedOut: {} } : c)) }
					}
				});
			});
			return 2;
		});
		const call = h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		await expect(call).resolves.toBeDefined();
		expect(fn(h.github.repoDelete)).toHaveBeenCalledTimes(1);
	});
});
