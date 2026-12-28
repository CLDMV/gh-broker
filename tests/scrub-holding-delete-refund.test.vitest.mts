/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-holding-delete-refund.test.vitest.mts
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

/** `holding_delete` gives its op back when the state can't be read before the archive is saved (issue #505). */

import { afterAll, describe, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { harness, chainFixture, cleanHarnessDirs, T0, iso, READ_SET } from "./scrub-batch-harness.mts";

afterAll(cleanHarnessDirs);

const BUSY = { ok: false as const, since: iso(T0), busy: "EIO" };
const UNREAD = "scrub: its state file could not be read just now \\(EIO\\), so nothing was changed on GitHub";
const KEPT = "the original issue was not touched, and ";

/** A created repo with one rebuilt original waiting on holding. `once` runs after the original is read. */
function holding(once: (h: ReturnType<typeof harness>) => void) {
	const h = harness({
		chains: [
			chainFixture({
				phase: "created",
				newId: 42,
				delete: { attempted: iso(T0), confirmed: iso(T0) },
				create: { attempted: iso(T0), confirmed: iso(T0) },
				movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } },
				sessions: [
					{
						openedAt: iso(T0),
						expiresAt: iso(T0 + 4_965_000),
						declared: { holdingDeletes: 5 },
						remaining: { holdingDeletes: 5 },
						globalShare: 500
					}
				]
			})
		]
	});
	const deleteIssue = vi.fn(async () => {});
	Object.assign(h.github, {
		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })),
		issueNodeById: vi.fn(async () => ({ nodeId: "node-3", number: 3, repoDatabaseId: 2 })),
		destructionSet: vi.fn(async () => READ_SET()),
		issueArchive: vi.fn(async () => {
			once(h);
			return {
				nodeId: "node-3",
				number: 3,
				title: "the original",
				body: "the body",
				state: "open",
				createdAt: iso(T0),
				closedAt: null,
				labels: [],
				comments: []
			};
		}),
		deleteIssue
	});
	const service = new ScrubService(
		h.store,
		() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
		() => undefined,
		{
			gate: h.gate,
			github: h.github,
			now: () => h.clock.t,
			sleep: vi.fn(async (ms: number) => {
				h.clock.t += ms;
			}),
			holdingRepo: "example-org/holding"
		}
	);
	const remove = (): Promise<unknown> =>
		service.handle({ action: "holding_delete", scrubToken: "tok-1", node: "node-3" }, { user: "repo", connection: "c1a2b3c4d5e6f7a8" });
	const left = (): number | undefined => h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.holdingDeletes;
	return { ...h, remove, left, deleteIssue };
}

describe("holding_delete when the state can't be read before the archive is saved", () => {
	it("gives the op back after a read that failed once", async () => {
		const h = holding((at) => void vi.spyOn(at.store, "read").mockReturnValueOnce(BUSY));
		const save = vi.spyOn(h.store, "appendArchive");
		await expect(h.remove()).rejects.toThrow(new RegExp(`^${UNREAD} — ${KEPT}the op is refunded; try again$`));
		expect(h.left()).toBe(5);
		expect(save).not.toHaveBeenCalled();
		expect(h.deleteIssue).not.toHaveBeenCalled();
	});

	it("says the op stays counted when the refund can't be saved after a failed read", async () => {
		const h = holding((at) => void vi.spyOn(at.store, "read").mockReturnValue(BUSY));
		const why = "\\(its state file could not be read just now \\(EIO\\)\\)";
		await expect(h.remove()).rejects.toThrow(
			new RegExp(`^${UNREAD} — ${KEPT}the refund could not be saved ${why}, so the op stays counted$`)
		);
		expect(h.left()).toBe(4);
		expect(h.deleteIssue).not.toHaveBeenCalled();
	});

	it("says nothing was changed when the state file is gone", async () => {
		const gone = { ok: false as const, since: iso(T0), gone: "its state file is gone" };
		const h = holding((at) => void vi.spyOn(at.store, "read").mockReturnValue(gone));
		await expect(h.remove()).rejects.toThrow(
			new RegExp(
				`^scrub is unavailable: its state file is gone\\. Nothing was changed on GitHub — ${KEPT}the refund could not be saved \\(its state file is gone\\), so the op stays counted$`
			)
		);
		expect(h.left()).toBe(4);
		expect(h.deleteIssue).not.toHaveBeenCalled();
	});

	it("says the op stays counted when the chain was halted meanwhile", async () => {
		const h = holding((at) => {
			const state = at.readState();
			const scrub = state.scrubs["scrub-1"]!;
			const halt = { at: iso(T0), reason: "a foreign issue", kind: "foreign" as const };
			const chains = scrub.chains.map((c) => ({ ...c, halt }));
			const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
			writeScrubFile(at.statePath, { ...state, scrubs: { "scrub-1": { ...scrub, chains } } }, owner);
		});
		await expect(h.remove()).rejects.toThrow(
			/^the chain is halted: a foreign issue — nothing was saved here\. The original was read; nothing was deleted\. The op stays counted\.$/
		);
		expect(h.left()).toBe(4);
		expect(h.deleteIssue).not.toHaveBeenCalled();
	});

	it("keeps the reset advice for a file that is unreadable", async () => {
		const h = holding((at) => writeFileSync(at.statePath, "{"));
		await expect(h.remove()).rejects.toThrow(
			`scrub's state file became unreadable: ask the user to run "sudo gh-broker scrub reset". Nothing was changed on GitHub — ${KEPT}the refund could not be saved (the state file is unreadable), so the op stays counted`
		);
		expect(h.deleteIssue).not.toHaveBeenCalled();
	});
});
