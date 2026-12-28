/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-late-walk.test.vitest.mts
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

/** After a released DELETE: the walk back, the archive's readers, and what stays allowed during the stop (#383, design tests 33d, 33e, 37, 39). */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, cleanHarnessDirs, chainFixture, iso, T0 } from "./scrub-batch-harness.mjs";
import { noAnswer } from "./scrub-real-errors.mjs";

afterAll(() => cleanHarnessDirs());

const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const TOKEN = { scrubToken: "tok-1" };
const NAME = "example-org/repo";
const DAY = 86_400_000;
const IDENTITY = { scrubId: "scrub-1", oldId: 11 };
const AT = iso(T0 - 2 * DAY);
type Harness = ReturnType<typeof harness>;
const chainOf = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains[0]!;

const session = {
	openedAt: iso(T0),
	expiresAt: iso(T0 + 200 * DAY),
	declared: { transfersBack: 5, relinks: 5, holdingDeletes: 5, abortTransfers: 5 },
	remaining: { transfersBack: 5, relinks: 5, holdingDeletes: 5, abortTransfers: 5 },
	globalShare: 500
};

/** A released chain whose repo was recreated as id 42. */
const walkChain = (over: Record<string, unknown> = {}) =>
	chainFixture({
		phase: "created",
		newId: 42,
		sessions: [session],
		delete: { attempted: AT, confirmed: AT },
		create: { attempted: AT, confirmed: AT },
		deleteSent: [AT],
		deleteCleared: AT,
		movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } },
		...over
	});

/** The harness with the reads the walk and the archive make, answered. */
function rig(chain: Record<string, unknown>, author?: string): Harness {
	const h = harness({ chains: [chain] });
	// The broker takes this name from its config, which requires it; the batch harness builds its service without one.
	Object.assign(h.service, { holdingRepoName: "example-org/holding" });
	fn(h.github.identity).mockResolvedValue({ id: 42, fullName: NAME, private: true });
	fn(h.github.issueNodeById).mockImplementation(async (nodeId: string) => ({ nodeId, number: 101, repoDatabaseId: 2 }));
	fn(h.github.transferNode).mockResolvedValue({ number: 1, fullName: NAME });
	Object.assign(h.github, {
		issueAt: vi.fn(async () => undefined),
		setIssueState: vi.fn(async () => {}),
		deleteIssue: vi.fn(async () => {}),
		issueArchive: vi.fn(async () => ({
			nodeId: "node-1",
			number: 101,
			title: "t",
			body: "b",
			state: "closed",
			createdAt: iso(T0),
			closedAt: null,
			labels: [],
			comments: [],
			...(author ? { author } : {})
		}))
	});
	return h;
}
const archive = (h: Harness) => h.store.readArchive(NAME, IDENTITY)?.issues ?? [];
const back = (h: Harness) => h.call({ action: "issue_transfer_back", originalNumber: 1, ...TOKEN });

describe("37: issue_transfer_back after a released delete", () => {
	it("37b: the issue is in the archive, with its author, when the transfer is sent", async () => {
		const h = rig(walkChain(), "example-user");
		// Read while the transfer is sent, checked after: a failed check inside the send would only look like no answer.
		let sent: unknown;
		fn(h.github.transferNode).mockImplementation(async () => {
			sent = archive(h);
			return { number: 1, fullName: NAME };
		});
		await back(h);
		expect(sent).toMatchObject([{ originalNumber: 1, movedBack: true, author: "example-user" }]);
		expect(fn(h.github.transferNode)).toHaveBeenCalledTimes(1);
		expect(chainOf(h).movedOut["node-1"]!.resolution).toBe("transferred-back");
	});

	it("37b: an archive entry without an author is still read", async () => {
		const h = rig(walkChain());
		await back(h);
		expect(archive(h)).toHaveLength(1);
		expect(archive(h)[0]!.author).toBeUndefined();
	});

	it("a chain without a `deleteSent` archives nothing", async () => {
		const h = rig(walkChain({ deleteSent: undefined, deleteCleared: undefined }));
		await back(h);
		expect(archive(h)).toEqual([]);
	});

	it("38: a failed archive write sends no transfer, spends nothing and takes no claim", async () => {
		const h = rig(walkChain());
		vi.spyOn(h.store, "appendArchive").mockImplementation(() => {
			throw new Error("disk full");
		});
		await expect(back(h)).rejects.toThrow(/could not be archived \(disk full\)/);
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
		expect(chainOf(h).sessions[0]!.remaining.transfersBack).toBe(5);
		expect(chainOf(h).claim ?? null).toBeNull();
	});

	it("39b: the recreated repo started over after the op was spent: the op is refunded, and nothing is sent", async () => {
		const h = rig(walkChain());
		const service = h.service as unknown as { claimInAction: (...args: unknown[]) => Promise<unknown> };
		const claimInAction = service.claimInAction.bind(h.service);
		vi.spyOn(service, "claimInAction").mockImplementation(async (...args: unknown[]) => {
			const spent = await claimInAction(...args);
			await h.store.run(() => {
				const read = h.store.read();
				if (!read.ok) throw new Error("state unreadable");
				const scrub = read.state.scrubs["scrub-1"]!;
				const chains = scrub.chains.map((c) => ({
					...c,
					phase: "deleted" as const,
					newId: null,
					claim: null,
					create: { attempted: null, confirmed: null }
				}));
				h.store.write({ ...read.state, scrubs: { ...read.state.scrubs, "scrub-1": { ...scrub, chains } } });
			});
			return spent;
		});
		await expect(back(h)).rejects.toThrow(
			"the transfer back of #1 was not sent: the chain this call started on was replaced while it ran — the op is refunded"
		);
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
		expect(chainOf(h).sessions[0]!.remaining.transfersBack).toBe(5);
	});

	it("39: the repo gone after the archive: refused and refunded, and the text names the late delete", async () => {
		const h = rig(walkChain());
		// The repo is there when the call checks it first, and gone when the transfer is prepared.
		fn(h.github.identity).mockResolvedValue(undefined).mockResolvedValueOnce({ id: 42, fullName: NAME, private: true });
		await expect(back(h)).rejects.toThrow(
			`the recreated repo (id 42) is gone — the transfer back has nowhere to land. A delete of ${NAME} was sent at ${AT} and GitHub didn't confirm it. It may have finished late. manual.md says how to restore the repo) — nothing was written, and the op is refunded`
		);
		expect(chainOf(h).movedOut["node-1"]!.resolution).toBe("in-holding");
	});
});

describe("37a: an archive entry made for a move back is not proof of a delete", () => {
	const entry = {
		originalNumber: 2,
		nodeId: "node-2",
		title: "t",
		body: "b",
		state: "closed",
		createdAt: null,
		closedAt: null,
		labels: [],
		comments: [],
		archivedAt: iso(T0),
		movedBack: true
	};

	it("holding_delete refuses on it", async () => {
		const h = rig(walkChain({ movedOut: { "node-2": { originalNumber: 2, resolution: "rebuilt-pending" } } }));
		h.store.appendArchive(NAME, entry, IDENTITY);
		fn(h.github.issueNodeById).mockResolvedValue(undefined);
		await expect(h.call({ action: "holding_delete", node: "node-2", ...TOKEN })).rejects.toThrow(/gone from holding and not archived/);
		expect(chainOf(h).movedOut["node-2"]!.resolution).toBe("rebuilt-pending");
	});

	it("relink state refuses on it", async () => {
		const h = rig(
			walkChain({
				phase: "walked",
				offset: 1,
				nextNumber: 3,
				movedOut: { "node-2": { originalNumber: 2, resolution: "rebuilt-pending", landedNumber: 3 } },
				rebuilt: { "2": "new-2" }
			})
		);
		h.store.appendArchive(NAME, entry, IDENTITY);
		await expect(h.call({ action: "relink", original: 2, field: "state", ...TOKEN })).rejects.toThrow(/is not in the archive/);
		expect(fn((h.github as unknown as { setIssueState: unknown }).setIssueState)).not.toHaveBeenCalled();
	});
});

describe("33d: a DELETE sent after the release is open again", () => {
	it("stops abort, which the release had let through", async () => {
		const h = harness({
			chains: [
				chainFixture({
					sessions: [session],
					delete: { attempted: AT, confirmed: null, retries: 0 },
					deleteSent: [AT],
					deleteCleared: AT
				})
			]
		});
		fn(h.github.identity).mockResolvedValue({ id: 11, fullName: NAME, private: true });
		fn(h.github.ownerRepoList).mockResolvedValue([{ id: 11, fullName: NAME }]);
		fn(h.github.repoDelete).mockRejectedValue(await noAnswer());
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		await expect(h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS })).rejects.toThrow(
			/the delete failed/
		);
		expect(chainOf(h).deleteSent).toHaveLength(2);
		await expect(h.call({ action: "abort", ...TOKEN })).rejects.toThrow(/GitHub didn't confirm it/);
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
	});
});

describe("33e: a further session can be reserved during the stop", () => {
	it.each(["moved-out", "deleted"])("in %s", async (phase) => {
		const deleted = phase === "deleted";
		const h = harness({
			chains: [
				chainFixture({
					phase,
					sessions: [],
					delete: { attempted: AT, confirmed: deleted ? AT : null },
					deleteSent: [AT]
				})
			]
		});
		if (deleted) fn(h.github.identity).mockResolvedValue(undefined);
		await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			scrubId: "scrub-1",
			continuation: true,
			budgets: { create: 2 },
			...ARGS
		});
		expect(h.readState().reservation).not.toBeNull();
	});
});

describe("issue_transfer_back refused and not refunded", () => {
	it("says that neither the claim nor the transfer's entry could be saved", async () => {
		const h = rig(walkChain({ deleteSent: undefined, deleteCleared: undefined }));
		fn(h.github.transferNode).mockImplementation(async () => {
			vi.spyOn(h.store, "write").mockImplementation(() => {
				throw new Error("disk full");
			});
			throw Object.assign(new Error("Resource not accessible"), { status: 403 });
		});
		await expect(back(h)).rejects.toThrow(
			"Resource not accessible; the chain's claim was not released (disk full); the transfer's entry could not be taken back (disk full)"
		);
	});
});

describe("the last privacy look before a second request", () => {
	it("stops it where the recreated repo turned public after the first", async () => {
		const h = rig(walkChain({ deleteSent: undefined, deleteCleared: undefined }));
		fn(h.github.transferNode).mockImplementation(async () => {
			fn(h.github.identity).mockResolvedValue({ id: 42, fullName: NAME, private: false });
			throw await noAnswer();
		});
		await expect(back(h)).rejects.toThrow(/It was not sent again: .*doesn't read as private/);
		expect(fn(h.github.transferNode)).toHaveBeenCalledTimes(1);
	});
});

describe("a transfer back that was never sent", () => {
	it("says that the transfer's entry could not be taken back", async () => {
		const h = rig(walkChain());
		const service = h.service as unknown as {
			claimInAction: (...args: unknown[]) => Promise<unknown>;
			unmarkTransfer: (...args: unknown[]) => Promise<string>;
		};
		const claimInAction = service.claimInAction.bind(h.service);
		// The recreated repo is started over after the op was spent, so nothing is sent.
		vi.spyOn(service, "claimInAction").mockImplementation(async (...args: unknown[]) => {
			const spent = await claimInAction(...args);
			await h.store.run(() => {
				const read = h.store.read();
				if (!read.ok) throw new Error("state unreadable");
				const scrub = read.state.scrubs["scrub-1"]!;
				const chains = scrub.chains.map((c) => ({
					...c,
					phase: "deleted" as const,
					newId: null,
					claim: null,
					create: { attempted: null, confirmed: null }
				}));
				h.store.write({ ...read.state, scrubs: { ...read.state.scrubs, "scrub-1": { ...scrub, chains } } });
			});
			return spent;
		});
		// The state file can't be read just while the entry is taken back.
		const unmarkTransfer = service.unmarkTransfer.bind(h.service);
		vi.spyOn(service, "unmarkTransfer").mockImplementation(async (...args: unknown[]) => {
			const busy = { ok: false as const, since: iso(T0), busy: "EIO" };
			const unread = vi.spyOn(h.store, "read").mockReturnValue(busy);
			try {
				return await unmarkTransfer(...args);
			} finally {
				unread.mockRestore();
			}
		});
		await expect(back(h)).rejects.toThrow(
			"the op is refunded; the transfer's entry could not be taken back (its state file could not be read just now (EIO))"
		);
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
	});
});
