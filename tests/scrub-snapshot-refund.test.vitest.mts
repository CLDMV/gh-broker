/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-snapshot-refund.test.vitest.mts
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

/** `settings_snapshot` gives its op back when what it read can't be saved (issue #506). */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { harness, chainFixture, cleanHarnessDirs, T0, iso } from "./scrub-batch-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(cleanHarnessDirs);

const BUSY = { ok: false as const, since: iso(T0), busy: "EIO" };
const UNREAD = "scrub: its state file could not be read just now \\(EIO\\), so nothing was changed on GitHub";
const STAYS = "GitHub was only read and the earlier snapshot still counts";

type Harness = ReturnType<typeof harness>;

/** A chain with a session that may retake the snapshot. `once` runs after the settings are read. */
function retaking(once: (h: Harness) => void, over: Record<string, unknown> = {}) {
	const h = harness({
		chains: [
			chainFixture({
				phase: "snapshotted",
				movedOut: {},
				sessions: [
					{
						openedAt: iso(T0),
						expiresAt: iso(T0 + 4_965_000),
						declared: { snapshot: 5 },
						remaining: { snapshot: 5 },
						globalShare: 500
					}
				],
				...over
			})
		]
	});
	const read = h.github.readSnapshot;
	h.github.readSnapshot = vi.fn(async (...args: Parameters<typeof read>) => {
		const settings = await read(...args);
		once(h);
		return settings;
	});
	const retake = (): Promise<unknown> => h.call({ action: "settings_snapshot", scrubToken: "tok-1" });
	const chain = () => h.readState().scrubs["scrub-1"]!.chains[0]!;
	const left = (): number | undefined => chain().sessions[0]!.remaining.snapshot;
	return { ...h, retake, chain, left };
}

describe("settings_snapshot when what it read can't be saved", () => {
	it("gives the op back after a read that failed once", async () => {
		const h = retaking((at) => void vi.spyOn(at.store, "read").mockReturnValueOnce(BUSY));
		const before = h.chain().snapshot;
		await expect(h.retake()).rejects.toThrow(new RegExp(`^${UNREAD} — ${STAYS}, and the op is refunded; try again$`));
		expect(h.left()).toBe(5);
		expect(h.chain().snapshot).toEqual(before);
	});

	it("says the op stays counted when the refund can't be saved after a failed read", async () => {
		const h = retaking((at) => void vi.spyOn(at.store, "read").mockReturnValue(BUSY));
		const why = "\\(its state file could not be read just now \\(EIO\\)\\)";
		await expect(h.retake()).rejects.toThrow(
			new RegExp(`^${UNREAD} — ${STAYS}, and the refund could not be saved ${why}, so the op stays counted$`)
		);
		expect(h.left()).toBe(4);
	});

	it("gives the op back when the save itself fails", async () => {
		const h = retaking((at) => {
			vi.spyOn(at.store, "write").mockImplementationOnce(() => {
				throw new Error("ENOSPC: full");
			});
		});
		const before = h.chain().snapshot;
		await expect(h.retake()).rejects.toThrow(new RegExp(`^ENOSPC: full — ${STAYS}, and the op is refunded$`));
		expect(h.left()).toBe(5);
		expect(h.chain().snapshot).toEqual(before);
	});

	it("says a chain without a snapshot still has none", async () => {
		const h = retaking((at) => void vi.spyOn(at.store, "read").mockReturnValueOnce(BUSY), { phase: "open", snapshot: null });
		await expect(h.retake()).rejects.toThrow("GitHub was only read and the chain still has no snapshot, and the op is refunded");
		expect(h.left()).toBe(5);
		expect(h.chain().snapshot).toBeNull();
	});

	it("says the op stays counted when the chain was halted meanwhile", async () => {
		const h = retaking((at) => {
			const state = at.readState();
			const scrub = state.scrubs["scrub-1"]!;
			const halt = { at: iso(T0), reason: "a foreign issue", kind: "foreign" as const };
			const chains = scrub.chains.map((c) => ({ ...c, halt }));
			const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
			writeScrubFile(at.statePath, { ...state, scrubs: { "scrub-1": { ...scrub, chains } } }, owner);
		});
		await expect(h.retake()).rejects.toThrow(/nothing was changed on GitHub\. The op stays counted\.$/);
		expect(h.left()).toBe(4);
	});

	it("keeps the reset advice for a file that is unreadable", async () => {
		const h = retaking((at) => writeFileSync(at.statePath, "{"));
		await expect(h.retake()).rejects.toThrow(
			`scrub's state file became unreadable: ask the user to run "sudo gh-broker scrub reset". Nothing was changed on GitHub — ${STAYS}, and the refund could not be saved (the state file is unreadable), so the op stays counted`
		);
	});
});
