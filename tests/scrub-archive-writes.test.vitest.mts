/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-archive-writes.test.vitest.mts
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

/** The writes of the scrub state, the issue archive and the OTP state when the disk or the folder sync fails (issue #401). */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { writeFileSync as writeText } from "node:fs";
import { dirname } from "node:path";

/** The folder or file whose next reads fail, and a step that runs inside the next write. */
const fault = vi.hoisted(() => ({
	folder: null as { path: string; code: string } | null,
	read: null as string | null,
	write: null as (() => void) | null
}));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const failure = (code: string): Error => Object.assign(new Error(`${code}: failed`), { code });
	const openSync = ((path: any, ...rest: any[]): number => {
		if (fault.folder && String(path) === fault.folder.path) throw failure(fault.folder.code);
		return (real.openSync as any)(path, ...rest);
	}) as typeof real.openSync;
	const readFileSync = ((path: any, ...rest: any[]): any => {
		if (fault.read !== null && String(path) === fault.read) throw failure("EIO");
		return (real.readFileSync as any)(path, ...rest);
	}) as typeof real.readFileSync;
	const writeSync = ((...args: any[]): number => {
		const step = fault.write;
		fault.write = null;
		step?.();
		return (real.writeSync as any)(...args);
	}) as typeof real.writeSync;
	return { ...real, openSync, readFileSync, writeSync, default: { ...real, openSync, readFileSync, writeSync } };
});

const { harness, chainFixture, cleanHarnessDirs, T0, iso, READ_SET } = await import("./scrub-batch-harness.mts");
const { ScrubService } = await import("../src/scrub/service.ts");
const { ScrubStore } = await import("../src/scrub/store.ts");
const { OtpStateFile } = await import("../src/otp/state.ts");
const { writeScrubFile } = await import("../src/cli/scrub.ts");

beforeEach(() => {
	fault.folder = null;
	fault.read = null;
	fault.write = null;
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(cleanHarnessDirs);

const ID = { scrubId: "scrub-1", oldId: 11 };
const logged = (): string[] => vi.mocked(console.error).mock.calls.map((c) => String(c[0]));
const rateLimit = (): Error => Object.assign(new Error("rate limit"), { status: 429 });

/** A created repo with one rebuilt original waiting on holding. */
function holding() {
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
	const issueArchive = vi.fn(async () => ({
		nodeId: "node-3",
		number: 3,
		title: "the original",
		body: "the body",
		state: "open",
		createdAt: iso(T0),
		closedAt: null,
		labels: [],
		comments: []
	}));
	Object.assign(h.github, {
		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })),
		issueNodeById: vi.fn(async () => ({ nodeId: "node-3", number: 3, repoDatabaseId: 2 })),
		destructionSet: vi.fn(async () => READ_SET()),
		issueArchive,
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
	return { ...h, remove, left, deleteIssue, issueArchive };
}

/** A store of its own with the state it read. */
function plain() {
	const h = harness();
	const read = h.store.read();
	if (!read.ok) throw new Error("no state");
	return { ...h, state: read.state, folder: dirname(h.statePath) };
}

describe("holding_delete when the archive can't be saved", () => {
	const full = (): never => {
		throw new Error("the chain's archive could not be saved: ENOSPC");
	};

	it("says the original was not touched, and refunds the op", async () => {
		const h = holding();
		vi.spyOn(h.store, "appendArchive").mockImplementation(full);
		await expect(h.remove()).rejects.toThrow(/ENOSPC — the original issue was not touched, and the op is refunded$/);
		expect(h.left()).toBe(5);
		expect(h.deleteIssue).not.toHaveBeenCalled();
	});

	it("gives both reasons when the refund can't be saved either", async () => {
		const h = holding();
		vi.spyOn(h.store, "appendArchive").mockImplementation(() => {
			vi.spyOn(h.store, "write").mockImplementation(() => {
				throw new Error("EDQUOT: quota");
			});
			return full();
		});
		await expect(h.remove()).rejects.toThrow(
			/ENOSPC — the original issue was not touched, and the refund could not be saved \(EDQUOT: quota\), so the op stays counted$/
		);
		expect(h.left()).toBe(4);
		expect(h.deleteIssue).not.toHaveBeenCalled();
	});

	it("deletes nothing when the archive folder can't be synced, and a retry keeps one entry", async () => {
		const h = holding();
		fault.folder = { path: h.store.archiveDir, code: "EIO" };
		await expect(h.remove()).rejects.toThrow(/couldn't sync the folder .* — the original issue was not touched, and the op is refunded/);
		expect(h.deleteIssue).not.toHaveBeenCalled();
		expect(h.left()).toBe(5);
		fault.folder = null;
		await h.remove();
		expect(h.deleteIssue).toHaveBeenCalledTimes(1);
		expect(h.store.readArchive("example-org/repo", ID)?.issues).toHaveLength(1);
	});
});

describe("a failed folder sync of the scrub state", () => {
	it("stops the action before GitHub is called, and the new state is the current one", async () => {
		const h = holding();
		fault.folder = { path: dirname(h.statePath), code: "EIO" };
		await expect(h.remove()).rejects.toThrow(/couldn't sync the folder .* \(EIO\)/);
		expect(h.issueArchive).not.toHaveBeenCalled();
		expect(h.deleteIssue).not.toHaveBeenCalled();
		expect(h.left()).toBe(4);
		fault.folder = null;
		const read = h.store.read();
		expect(read.ok && read.state.scrubs["scrub-1"]!.chains[0]!.sessions[0]!.remaining.holdingDeletes).toBe(4);
		await h.remove();
		expect(h.deleteIssue).toHaveBeenCalledTimes(1);
	});

	it("keeps a section's manual line once, and doesn't call it dropped", async () => {
		const h = plain();
		fault.folder = { path: h.folder, code: "EIO" };
		await expect(
			h.store.run(() => {
				h.store.queue("in the section");
				h.store.write(h.state);
			})
		).rejects.toThrow(/couldn't sync the folder/);
		h.store.queue("on its own");
		expect(logged().filter((l) => /couldn't sync/.test(l))).toHaveLength(1);
		expect(logged().filter((l) => /dropped|kept for the next flush/.test(l))).toEqual([]);
		fault.folder = null;
		const read = h.store.read();
		if (!read.ok) throw new Error("no state");
		h.store.write(read.state);
		expect(h.readState().manual?.map((e) => e.line)).toEqual(["in the section", "on its own"]);
	});

	it("names scrub cancel after a reserve", async () => {
		const h = harness({ chains: [] });
		fault.folder = { path: dirname(h.statePath), code: "EIO" };
		await expect(
			h.call({
				action: "reserve",
				kind: "open",
				owner: "example-org",
				repo: "repo",
				session: "sess-2",
				scrubToken: "tok-1",
				scrubId: "scrub-1",
				budgets: { transfersOut: 5 }
			})
		).rejects.toThrow(/couldn't sync the folder .* The reservation is in place: scrub pending shows its id, and scrub cancel frees it\./);
		expect(h.readState().reservation).not.toBeNull();
	});

	it("counts as written in a folder that may not be read, and is logged once", () => {
		const h = plain();
		fault.folder = { path: h.folder, code: "EACCES" };
		h.store.write({ ...h.state, cooldownUntilMs: 1 });
		h.store.write({ ...h.state, cooldownUntilMs: 2 });
		expect(h.readState().cooldownUntilMs).toBe(2);
		expect(logged().filter((l) => /can't be synced \(EACCES\); give the service user read permission on it/.test(l))).toHaveLength(1);
	});

	it("throws in such a folder when the file can't be read back", () => {
		const h = plain();
		fault.folder = { path: h.folder, code: "EACCES" };
		fault.read = h.statePath;
		expect(() => h.store.write({ ...h.state, cooldownUntilMs: 3 })).toThrow(/couldn't sync the folder .* \(EACCES\)/);
	});

	it("counts a file system without folder sync as done", () => {
		const h = plain();
		fault.folder = { path: h.folder, code: "EINVAL" };
		h.store.write({ ...h.state, cooldownUntilMs: 4 });
		expect(logged()).toEqual([]);
	});

	it("is logged for the OTP state, and the write stands", () => {
		const h = plain();
		const otp = new OtpStateFile(`${h.folder}/otp-state.json`);
		const read = otp.read();
		if (!read.ok) throw new Error("no OTP state");
		fault.folder = { path: h.folder, code: "EIO" };
		otp.write(read.state);
		expect(logged().filter((l) => /couldn't sync the folder .* \(EIO\)/.test(l))).toHaveLength(1);
	});
});

describe("a failed state write", () => {
	it("leaves an import that landed meanwhile in place", () => {
		const h = plain();
		const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
		const stale = { ...h.state, cooldownUntilMs: 5 };
		const store = new ScrubStore(h.statePath, () => h.clock.t, 0);
		store.read();
		fault.write = () => {
			writeScrubFile(h.statePath, { ...h.state, cooldownUntilMs: 99 }, owner);
			throw new Error("ENOSPC: full");
		};
		expect(() => store.write(stale)).toThrow(/could not be saved/);
		expect(() => store.write(stale)).toThrow(/changed since it was last read/);
		expect(h.readState().cooldownUntilMs).toBe(99);
	});
});

describe("a refund that can't be saved", () => {
	const lost = /the holding delete failed \(rate limit\) — the archive stands, and the refund could not be saved \(/;

	it("doesn't hide the GitHub error when the write fails", async () => {
		const h = holding();
		h.deleteIssue.mockImplementation(async () => {
			vi.spyOn(h.store, "write").mockImplementation(() => {
				throw new Error("ENOSPC: full");
			});
			throw rateLimit();
		});
		await expect(h.remove()).rejects.toThrow(lost);
		expect(h.left()).toBe(4);
	});

	it("doesn't hide the GitHub error when the state can't be read", async () => {
		const h = holding();
		h.deleteIssue.mockImplementation(async () => {
			writeText(h.statePath, "{");
			throw rateLimit();
		});
		await expect(h.remove()).rejects.toThrow(lost);
	});

	it("counts as saved when only the folder sync failed", async () => {
		const h = holding();
		h.deleteIssue.mockImplementation(async () => {
			fault.folder = { path: dirname(h.statePath), code: "EIO" };
			throw rateLimit();
		});
		await expect(h.remove()).rejects.toThrow(/the archive stands, and the op is refunded$/);
		expect(h.left()).toBe(5);
	});
});
