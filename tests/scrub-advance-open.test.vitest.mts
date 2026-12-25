/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-advance-open.test.vitest.mts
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
 * A session open finds a chain stuck at a phase it can move on from (#386, step 2): a chain opened without its snapshot takes it at the next session, a repo with nothing to walk is walked, and the snapshot of a chain that had none leaves the same manual.md checklist as the first open.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ROOT, T0, chainFixture, harness, iso, scrubFixture } from "./helpers/scrub-advance-open-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

const priorSession = {
	openedAt: iso(T0 - 600_000),
	expiresAt: iso(T0 - 300_000),
	closedAt: iso(T0 - 300_000),
	declared: { transfersOut: 10 },
	remaining: { transfersOut: 10 },
	globalShare: 500
};
const lock = { scrubId: "scrub-1", acquiredAt: iso(T0 - 600_000) };

describe("a further session open", () => {
	it("takes the snapshot of a chain that was opened without one (C13)", async () => {
		const h = harness();
		h.seed({
			version: 1,
			clockFloorMs: T0 - 600_000,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: { "scrub-1": scrubFixture({ holdingLock: lock, chains: [chainFixture({ sessions: [priorSession] })] }) }
		} as never);
		const args = await h.reserveThenOpen({ continuation: true });
		await h.call(args, h.caller);
		const stored = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(stored.phase).toBe("snapshotted");
		expect(stored.snapshot).not.toBeNull();
		expect(h.github.readSnapshot).toHaveBeenCalledTimes(1);
		expect(existsSync(join(h.dir, "manual.md")), "manual.md is written").toBe(true);
		const manual = readFileSync(join(h.dir, "manual.md"), "utf8");
		expect(manual).toContain("deploy keys are not restored");
	});

	it("moves a created chain with nothing to walk on to walked (D1)", async () => {
		const h = harness();
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		h.seed({
			version: 1,
			clockFloorMs: T0 - 600_000,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				"scrub-1": scrubFixture({
					holdingLock: lock,
					chains: [
						chainFixture({
							phase: "created",
							newId: 42,
							maxNumber: 0,
							sessions: [priorSession],
							snapshot: {
								takenAt: iso(T0 - 600_000),
								format: 99,
								kinds: {},
								issueState: {},
								orgSecretAccess: { actions: [], dependabot: [], variables: [] }
							},
							delete: { attempted: iso(T0 - 500_000), confirmed: iso(T0 - 500_000) },
							create: { attempted: iso(T0 - 400_000), confirmed: iso(T0 - 400_000) }
						})
					]
				})
			}
		} as never);
		const args = await h.reserveThenOpen({ continuation: true });
		await h.call(args, h.caller);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("walked");
	});

	it("moves a restored chain on whose actions item was waived", async () => {
		const h = harness();
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		h.seed({
			version: 1,
			clockFloorMs: T0 - 600_000,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				"scrub-1": scrubFixture({
					holdingLock: lock,
					chains: [
						chainFixture({
							phase: "restored",
							newId: 42,
							maxNumber: 0,
							sessions: [priorSession],
							snapshot: {
								takenAt: iso(T0 - 600_000),
								format: 99,
								kinds: {},
								issueState: {},
								orgSecretAccess: { actions: [], dependabot: [], variables: [] }
							},
							delete: { attempted: iso(T0 - 500_000), confirmed: iso(T0 - 500_000) },
							create: { attempted: iso(T0 - 400_000), confirmed: iso(T0 - 400_000) },
							restoreFailures: { actions: [{ item: "actions", status: 422 }] },
							waivedItems: { actions: [{ item: "actions", reason: "the org policy refuses it", by: "root" }] }
						})
					]
				})
			}
		} as never);
		const args = await h.reserveThenOpen({ continuation: true });
		await h.call(args, h.caller);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("actions-on");
	});
});
