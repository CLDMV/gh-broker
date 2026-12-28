/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/atomic-short-writes.test.vitest.mts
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
 * Every atomic file write (scrub state, issue archive, OTP state and the CLI's atomic writer)
 * writes every byte or fails, and a failure leaves the good file in place with no temp file.
 */

import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const mode = vi.hoisted(() => ({ kind: "full" as "full" | "short" | "zero" | "enospc" | "lie" | "alter" | "damage-final" }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const writeSync = ((fd: number, buffer: any, offset?: number, length?: number, position?: any): number => {
		if (typeof buffer === "string") buffer = Buffer.from(buffer);
		const off = offset ?? 0;
		const len = length ?? buffer.length - off;
		if (mode.kind === "short") return real.writeSync(fd, buffer, off, Math.min(len, 3));
		if (mode.kind === "zero") return 0;
		if (mode.kind === "enospc") {
			real.writeSync(fd, buffer, off, Math.min(len, 3)); // a cut-off file is left behind
			throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
		}
		if (mode.kind === "alter") {
			// a same-length edit of an older entry: the file still parses and the new entry is intact
			const edited = Buffer.from(
				Buffer.from(buffer)
					.subarray(off, off + len)
					.toString("utf8")
					.replace("first entry", "FIRST entry")
			);
			return real.writeSync(fd, edited, 0, edited.length);
		}
		if (mode.kind === "lie") {
			// writes less than asked on disk, but reports success for everything: the read-back must catch it
			real.writeSync(fd, buffer, off, Math.max(1, len - 5));
			return len;
		}
		return real.writeSync(fd, buffer, off, len, position);
	}) as typeof real.writeSync;
	const renameSync = ((from: string, to: string): void => {
		real.renameSync(from, to);
		if (mode.kind === "damage-final") real.writeFileSync(to, "{}\n"); // the file as it reads after the rename
	}) as typeof real.renameSync;
	return { ...real, writeSync, renameSync, default: { ...real, writeSync, renameSync } };
});

const { ScrubStore, ensureStoreDirs } = await import("../src/scrub/store.ts");
const { OtpStateFile } = await import("../src/otp/state.ts");
const { writeFileAtomic } = await import("../src/cli/otp.ts");
const { writeAllSync } = await import("../src/write-all.ts");

const ROOT = join(process.cwd(), "tmp", "atomic-short-writes-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;
const caseDir = (): string => mkdtempSync(join(ROOT, `case-${n++}-`));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
beforeEach(() => {
	mode.kind = "full";
});

const issue = {
	originalNumber: 4,
	nodeId: "I_a",
	title: "a title long enough to need several writes",
	body: "body ".repeat(40),
	state: "open",
	createdAt: null,
	closedAt: null,
	labels: [],
	comments: [],
	archivedAt: "2026-12-01T12:00:00Z"
};
const ID = { scrubId: "scrub-1", oldId: 11 };
const leftovers = (dir: string): string[] => readdirSync(dir).filter((f) => f.includes(".tmp"));
const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

describe("writeAllSync", () => {
	it("loops over short writes and throws when a write makes no progress", () => {
		const seen: number[] = [];
		writeAllSync(1, "abcdefgh", (_fd, _b, offset, length) => {
			seen.push(offset);
			return Math.min(length, 3);
		});
		expect(seen).toEqual([0, 3, 6]);
		expect(() => writeAllSync(1, "abc", () => 0)).toThrow(/no progress/);
	});
});

describe("the scrub archive", () => {
	it("holds every byte when the file system writes in small pieces", () => {
		const dir = caseDir();
		const statePath = join(dir, "scrub-state.json");
		ensureStoreDirs(statePath);
		const store = new ScrubStore(statePath);
		mode.kind = "short";
		store.appendArchive("example-org/repo", issue, ID);
		mode.kind = "full";
		expect(store.readArchive("example-org/repo", ID)?.issues).toEqual([issue]);
	});

	it("keeps the good archive and removes the temp file when a write fails", () => {
		const dir = caseDir();
		const statePath = join(dir, "scrub-state.json");
		ensureStoreDirs(statePath);
		const store = new ScrubStore(statePath);
		store.appendArchive("example-org/repo", issue, ID);
		const before = readFileSync(store.archivePath("example-org/repo", ID), "utf8");
		for (const kind of ["enospc", "zero"] as const) {
			mode.kind = kind;
			expect(() => store.appendArchive("example-org/repo", { ...issue, originalNumber: 5, nodeId: "I_b" }, ID)).toThrow(
				/could not be saved/
			);
			mode.kind = "full";
			expect(readFileSync(store.archivePath("example-org/repo", ID), "utf8")).toBe(before);
			expect(leftovers(join(dir, "archive"))).toEqual([]);
		}
	});

	it("reads the archive back before the original goes: a file that lost bytes is refused", () => {
		const dir = caseDir();
		const statePath = join(dir, "scrub-state.json");
		ensureStoreDirs(statePath);
		const store = new ScrubStore(statePath);
		store.appendArchive("example-org/repo", issue, ID);
		const before = readFileSync(store.archivePath("example-org/repo", ID), "utf8");
		mode.kind = "lie";
		expect(() => store.appendArchive("example-org/repo", { ...issue, originalNumber: 5, nodeId: "I_b" }, ID)).toThrow(/could not be saved/);
		mode.kind = "full";
		expect(readFileSync(store.archivePath("example-org/repo", ID), "utf8")).toBe(before);
		expect(leftovers(join(dir, "archive"))).toEqual([]);
	});
});

describe("the archive read-back", () => {
	it("compares the whole file: an edited older entry that still parses is refused, and the old file stays", () => {
		const dir = caseDir();
		const statePath = join(dir, "scrub-state.json");
		ensureStoreDirs(statePath);
		const store = new ScrubStore(statePath);
		store.appendArchive("example-org/repo", { ...issue, title: "first entry" }, ID);
		const before = readFileSync(store.archivePath("example-org/repo", ID), "utf8");
		mode.kind = "alter";
		expect(() => store.appendArchive("example-org/repo", { ...issue, originalNumber: 5, nodeId: "I_b" }, ID)).toThrow(/could not be saved/);
		mode.kind = "full";
		expect(readFileSync(store.archivePath("example-org/repo", ID), "utf8")).toBe(before);
		expect(leftovers(join(dir, "archive"))).toEqual([]);
	});

	it("reads the file back again after the rename: a file that reads differently there is an error", () => {
		const dir = caseDir();
		const statePath = join(dir, "scrub-state.json");
		ensureStoreDirs(statePath);
		const store = new ScrubStore(statePath);
		mode.kind = "damage-final";
		expect(() => store.appendArchive("example-org/repo", issue, ID)).toThrow(/could not be saved/);
		mode.kind = "full";
	});
});

describe("the scrub state file", () => {
	it("writes every byte through small writes and keeps the old file on a failure", () => {
		const dir = caseDir();
		const statePath = join(dir, "scrub-state.json");
		ensureStoreDirs(statePath);
		const store = new ScrubStore(statePath, () => 1000);
		const state = store.read();
		if (!state.ok) throw new Error("no state");
		mode.kind = "short";
		store.write({ ...state.state, cooldownUntilMs: 77 });
		mode.kind = "full";
		expect(JSON.parse(readFileSync(statePath, "utf8")).cooldownUntilMs).toBe(77);
		const good = readFileSync(statePath, "utf8");
		const fresh = new ScrubStore(statePath, () => 1000);
		const again = fresh.read();
		if (!again.ok) throw new Error("no state");
		mode.kind = "enospc";
		expect(() => fresh.write({ ...again.state, cooldownUntilMs: 99 })).toThrow(/could not be saved/);
		mode.kind = "full";
		expect(readFileSync(statePath, "utf8")).toBe(good);
		expect(leftovers(dir)).toEqual([]);
	});
});

describe("the OTP state file", () => {
	it("writes every byte through small writes and keeps the old file on a failure", () => {
		const dir = caseDir();
		const path = join(dir, "otp-state.json");
		const file = new OtpStateFile(path, () => 1000);
		const read = file.read();
		const state = (read as any).state;
		mode.kind = "short";
		file.write({ ...state, clockFloorMs: 5 });
		mode.kind = "full";
		const good = readFileSync(path, "utf8");
		expect(() => JSON.parse(good)).not.toThrow();
		mode.kind = "enospc";
		expect(() => file.write({ ...state, clockFloorMs: 6 })).toThrow(/could not be saved/);
		mode.kind = "full";
		expect(readFileSync(path, "utf8")).toBe(good);
		expect(leftovers(dir)).toEqual([]);
	});
});

describe("writeFileAtomic (the CLI's writer)", () => {
	const text = `${JSON.stringify({ k: "v".repeat(100) })}\n`;
	it("writes every byte through small writes", () => {
		const dir = caseDir();
		const path = join(dir, "f.json");
		mode.kind = "short";
		writeFileAtomic(path, text, owner, { fchown: () => {} });
		mode.kind = "full";
		expect(readFileSync(path, "utf8")).toBe(text);
	});
	it("keeps the old file and removes the temp file when a write fails", () => {
		const dir = caseDir();
		const path = join(dir, "f.json");
		writeFileSync(path, "old\n");
		for (const kind of ["enospc", "zero"] as const) {
			mode.kind = kind;
			expect(() => writeFileAtomic(path, text, owner, { fchown: () => {} })).toThrow();
			mode.kind = "full";
			expect(readFileSync(path, "utf8")).toBe("old\n");
			expect(readdirSync(dir).filter((f) => f !== "f.json")).toEqual([]);
		}
		expect(existsSync(path)).toBe(true);
	});
});
