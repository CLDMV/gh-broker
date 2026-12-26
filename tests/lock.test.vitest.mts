/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/lock.test.vitest.mts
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

import { describe, it, expect, afterAll, beforeEach, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	lutimesSync,
	mkdirSync,
	mkdtempSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync
} from "node:fs";
import { join } from "node:path";
import { withLock } from "../src/lock.ts";

const ROOT = join(process.cwd(), "tmp", "lock-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const HOUR = 3_600_000;
/** A process that is certainly alive and isn't this one. */
const LIVE = 1;

let dir = "";
let path = "";
let lock = "";
beforeEach(() => {
	dir = mkdtempSync(join(ROOT, "case-"));
	path = join(dir, "state.json");
	lock = `${path}.lock`;
	vi.spyOn(console, "error").mockImplementation(() => {});
});

/** Plant a symlink lock with `target`, last changed at `at` (ms since the epoch). */
function plant(target: string, at = Date.now()): void {
	symlinkSync(target, lock);
	lutimesSync(lock, at / 1000, at / 1000);
}

/** A process id that was alive a moment ago and isn't any more. */
function deadPid(): number {
	return Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
}

describe("withLock", () => {
	it("holds the lock while the work runs and removes it after, also after an error", () => {
		let during = "";
		const r = withLock(path, 0, (l) => {
			expect(l.held).toBe(true);
			expect(l.still()).toBe(true);
			during = readlinkSync(lock);
			return 7;
		});
		expect(r).toEqual({ busy: false, value: 7 });
		expect(during).toMatch(new RegExp(`^${process.pid}:[0-9a-f]+$`));
		expect(existsSync(lock)).toBe(false);
		expect(() =>
			withLock(path, 0, () => {
				throw new Error("boom");
			})
		).toThrow("boom");
		expect(lstatSyncOrNull(lock)).toBeNull();
	});

	it("is busy, within the wait, while a live process holds it, and doesn't run the work", () => {
		plant(`${LIVE}:held`);
		const work = vi.fn();
		const started = Date.now();
		const r = withLock(path, 150, work);
		expect(r).toMatchObject({ busy: true, holder: LIVE, lockFile: lock });
		expect(Date.now() - started).toBeGreaterThanOrEqual(100);
		expect(Date.now() - started).toBeLessThan(1500);
		expect(work).not.toHaveBeenCalled();
		expect(readlinkSync(lock)).toBe(`${LIVE}:held`); // a live holder's lock is left alone
	});

	it("waits for a lock that is released in time", async () => {
		plant(`${LIVE}:held`);
		const releaser = spawn("sh", ["-c", `sleep 0.3; rm -f '${lock}'`], { stdio: "ignore" });
		const closed = new Promise((r) => releaser.on("close", r));
		const started = Date.now();
		const r = withLock(path, 10_000, () => 1);
		expect(r).toEqual({ busy: false, value: 1 });
		expect(Date.now() - started).toBeGreaterThanOrEqual(200);
		await closed;
	});

	it("tries a lock it already waited for in vain only once, so a queue of calls doesn't wait again", () => {
		plant(`${LIVE}:stuck`);
		expect(withLock(path, 300, () => 0).busy).toBe(true);
		const waits = vi.spyOn(Atomics, "wait");
		for (let i = 0; i < 10; i++) expect(withLock(path, 300, () => 0).busy).toBe(true);
		expect(waits).not.toHaveBeenCalled();
	});

	it.each([
		["a process that is gone", () => `${deadPid()}:x`, 0],
		["a lock an hour old", () => `${LIVE}:x`, -HOUR],
		["a lock dated an hour ahead", () => `${LIVE}:x`, HOUR],
		["our own process id, but not our lock", () => `${process.pid}:left-behind`, 0]
	])("takes over the lock of %s at once", (_name, target, skew) => {
		plant(target(), Date.now() + skew);
		const work = vi.fn(() => "ran");
		expect(withLock(path, 0, work)).toEqual({ busy: false, value: "ran" });
		expect(work).toHaveBeenCalledOnce();
		expect(work.mock.calls[0]![0]).toMatchObject({ held: true });
		expect(lstatSyncOrNull(lock)).toBeNull();
	});

	it.each([
		["a target with process 0", () => symlinkSync("0:x", lock)],
		["a target with a negative process", () => symlinkSync("-1:x", lock)],
		["a target that isn't a lock's", () => symlinkSync("somewhere-else", lock)],
		["a plain file", () => writeFileSync(lock, "x")],
		["a folder", () => mkdirSync(lock)]
	])("doesn't hang on %s: busy while it is fresh, taken over after a minute", (_name, make) => {
		make();
		const started = Date.now();
		expect(withLock(path, 50, () => 1).busy).toBe(true);
		expect(Date.now() - started).toBeLessThan(1500);
		const old = (Date.now() - HOUR) / 1000;
		if (lstatSync(lock).isSymbolicLink()) lutimesSync(lock, old, old);
		else utimesSync(lock, old, old);
		expect(withLock(path, 50, (l) => l.held)).toEqual({ busy: false, value: true });
		expect(lstatSyncOrNull(lock)).toBeNull();
	});

	it("runs the work without a lock when none can be made, and says it isn't held", () => {
		const r = withLock(join(dir, "no-such-folder", "state.json"), 0, (l) => ({ held: l.held, still: l.still() }));
		expect(r).toEqual({ busy: false, value: { held: false, still: true } });
	});

	it.skipIf(process.getuid?.() === 0)("runs the work without a lock when a stale one can't be removed, and says so once", () => {
		const sub = join(dir, "locked-folder");
		mkdirSync(sub);
		const p = join(sub, "state.json");
		symlinkSync(`${deadPid()}:x`, `${p}.lock`);
		chmodSync(sub, 0o500);
		try {
			expect(withLock(p, 0, (l) => l.held)).toEqual({ busy: false, value: false });
			expect(withLock(p, 0, (l) => l.held)).toEqual({ busy: false, value: false });
			const said = vi.mocked(console.error).mock.calls.filter(([m]) => String(m).includes("can't be removed"));
			expect(said).toHaveLength(1);
			expect(String(said[0]![0])).toContain(`${p}.lock`);
		} finally {
			chmodSync(sub, 0o700);
		}
	});

	it("waits by a clock that doesn't jump: a wall clock set back doesn't lengthen the wait or let the work run beside a live holder", () => {
		plant(`${LIVE}:held`);
		const real = Date.now.bind(Date);
		let calls = 0;
		vi.spyOn(Date, "now").mockImplementation(() => (calls++ === 0 ? real() : real() - 20_000));
		const started = performance.now();
		const work = vi.fn();
		const r = withLock(path, 200, work);
		expect(performance.now() - started).toBeLessThan(2000);
		expect(r.busy).toBe(true);
		expect(work).not.toHaveBeenCalled();
	});

	it("refuses, and doesn't run the work, when the tries run out beside a live holder", () => {
		plant(`${LIVE}:held`);
		const work = vi.fn();
		const r = withLock(path, 60_000, work); // longer than the tries last
		expect(r.busy).toBe(true);
		expect(work).not.toHaveBeenCalled();
	}, 30_000);

	it("only removes a lock that is still its own, and the work can tell it lost it", () => {
		const r = withLock(path, 0, (l) => {
			rmSync(lock);
			symlinkSync(`${LIVE}:other`, lock); // somebody took over, as after a minute's sleep
			return l.still();
		});
		expect(r).toEqual({ busy: false, value: false });
		expect(readlinkSync(lock)).toBe(`${LIVE}:other`); // the new holder's lock is not removed
	});
});

describe("withLock in three processes", () => {
	it("never lets two be inside at once, from a stale lock on", async () => {
		plant(`${deadPid()}:x`);
		const marker = join(dir, "inside");
		const workers = [0, 1, 2].map(() => {
			const child = spawn(
				process.execPath,
				[
					"--experimental-strip-types",
					"--no-warnings",
					join(process.cwd(), "tests", "helpers", "lock-worker.mts"),
					JSON.stringify({ path, marker, iterations: 60, wait: 20_000 })
				],
				{ stdio: ["ignore", "pipe", "pipe"] }
			);
			let out = "";
			let err = "";
			child.stdout.on("data", (b) => (out += b));
			child.stderr.on("data", (b) => (err += b));
			return new Promise<any>((resolve, reject) =>
				child.on("close", () => {
					try {
						resolve(JSON.parse(out.trim().split("\n").pop()!));
					} catch {
						reject(new Error(`no result: ${err}`));
					}
				})
			);
		});
		const results = await Promise.all(workers);
		for (const r of results) expect(r).toMatchObject({ done: 60, busy: 0, unlocked: 0, violations: 0 });
		expect(lstatSyncOrNull(lock)).toBeNull();
	}, 120_000);
});

function lstatSyncOrNull(p: string) {
	try {
		return lstatSync(p);
	} catch {
		return null;
	}
}
