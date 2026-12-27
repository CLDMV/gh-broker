/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/lock-moved.test.vitest.mts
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

/**
 * A lock that another caller moved aside while taking over a stale one still counts as held (#504). The other callers'
 * steps run inside the replaced file calls, so every order here is fixed.
 */

import { describe, it, expect, afterAll, beforeEach, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { withLock } from "../src/lock.ts";

/** Each runs once, at the next such call. */
const on = vi.hoisted(() => ({}) as Partial<Record<"beforeRename" | "afterRename" | "afterSymlink" | "beforeList", () => void>>);
/** How many of the next folder listings fail, as with too many open files. */
const faults = vi.hoisted(() => ({ list: 0 }));
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	const run = (step: keyof typeof on): void => {
		const then = on[step];
		delete on[step];
		then?.();
	};
	return {
		...fs,
		renameSync: (from: string, to: string) => {
			run("beforeRename");
			fs.renameSync(from, to);
			run("afterRename");
		},
		readdirSync: (folder: string) => {
			run("beforeList");
			if (faults.list > 0) {
				faults.list--;
				throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
			}
			return fs.readdirSync(folder);
		},
		symlinkSync: (target: string, file: string) => {
			fs.symlinkSync(target, file);
			run("afterSymlink");
		}
	};
});

const ROOT = join(process.cwd(), "tmp", "lock-moved-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** Two processes that are certainly alive and aren't this one. */
const LIVE = 1;
const OTHER = process.ppid;

let dir = "";
let path = "";
let lock = "";
beforeEach(() => {
	dir = mkdtempSync(join(ROOT, "case-"));
	path = join(dir, "state.json");
	lock = `${path}.lock`;
	delete on.beforeRename;
	delete on.afterRename;
	delete on.afterSymlink;
	delete on.beforeList;
	faults.list = 0;
});

const dead = (): string =>
	`${spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout}:x`;
function plant(target: string, file = lock, age = 0): void {
	symlinkSync(target, file);
	const at = (Date.now() - age) / 1000;
	lutimesSync(file, at, at);
}
/** The targets of every lock of this path, in place and moved aside. */
const targets = (): string[] => readdirSync(dir).map((name) => readlinkSync(join(dir, name)));

describe("a live lock moved aside", () => {
	/** A replaces the stale lock just before B's rename moves A's lock away. */
	function moveALiveLock(then: () => void): void {
		plant(dead());
		on.beforeRename = () => {
			rmSync(lock);
			plant(`${LIVE}:a`);
		};
		on.afterRename = then;
	}

	it("keeps out a caller that creates its own while the place is empty", () => {
		const inside = vi.fn();
		let c: unknown;
		moveALiveLock(() => (c = withLock(path, 0, inside)));
		const b = withLock(path, 0, inside);
		expect(c).toMatchObject({ busy: true, holder: LIVE });
		expect(b).toMatchObject({ busy: true, holder: LIVE });
		expect(inside).not.toHaveBeenCalled();
		expect(targets()).toEqual([`${LIVE}:a`]);
	});

	it("keeps out a newcomer whose own lock a second taker moves too", () => {
		const inside = vi.fn();
		let c: unknown;
		moveALiveLock(() => {
			on.afterSymlink = () => renameSync(lock, `${lock}.stale-second`);
			c = withLock(path, 0, inside);
		});
		withLock(path, 0, inside);
		expect(c).toMatchObject({ busy: true, holder: LIVE });
		expect(inside).not.toHaveBeenCalled();
		expect(targets()).toEqual([`${LIVE}:a`]);
	});

	it("is what busy names, not a newer lock in the place", () => {
		plant(`${LIVE}:a`, `${lock}.stale-one`, 1000);
		plant(`${OTHER}:newer`);
		expect(withLock(path, 0, () => 1)).toMatchObject({ busy: true, holder: LIVE });
	});

	it("is still the holder's, and is removed when the holder lets go", () => {
		const r = withLock(path, 0, (l) => {
			renameSync(lock, `${lock}.stale-one`);
			return l.still();
		});
		expect(r).toEqual({ busy: false, value: true });
		expect(targets()).toEqual([]);
	});

	it("is still the holder's however old it is", () => {
		const r = withLock(path, 0, (l) => {
			renameSync(lock, `${lock}.stale-one`);
			const old = (Date.now() - 3_600_000) / 1000;
			lutimesSync(`${lock}.stale-one`, old, old);
			return l.still();
		});
		expect(r).toEqual({ busy: false, value: true });
		expect(targets()).toEqual([]);
	});

	it("is made again when a holder letting go removes a newcomer's lock in its place", () => {
		on.afterSymlink = () => rmSync(lock);
		expect(withLock(path, 0, (l) => l.still())).toEqual({ busy: false, value: true });
		expect(targets()).toEqual([]);
	});

	it.each([
		["a process that is gone", dead, 0],
		["a holder whose number is in use again", () => `${OTHER}:1:old`, 0],
		["this process under another lock", () => `${process.pid}:left-behind`, 0]
	])("left by %s blocks nobody and is removed", (_what, target, age) => {
		plant(target(), `${lock}.stale-left`, age);
		expect(withLock(path, 0, (l) => l.held)).toEqual({ busy: false, value: true });
		expect(targets()).toEqual([]);
	});

	it.skipIf(process.getuid?.() === 0)("can't be seen in a folder that may not be listed, so nobody gets the lock", () => {
		plant(`${LIVE}:a`, `${lock}.stale-one`);
		chmodSync(dir, 0o300);
		const work = vi.fn();
		let r;
		try {
			// At once: waiting doesn't change what may be read.
			r = withLock(path, 60_000, work);
		} finally {
			chmodSync(dir, 0o700);
		}
		expect(r).toEqual({ busy: true, holder: undefined, lockFile: lock, error: `EACCES: permission denied, listing ${dir}` });
		expect(work).not.toHaveBeenCalled();
		expect(targets()).toEqual([`${LIVE}:a`]);
	});
});

describe("a listing of the folder", () => {
	it("comes before the check of the own lock, so one taken away meanwhile is noticed", () => {
		on.beforeList = () => rmSync(lock);
		expect(withLock(path, 0, () => targets().length)).toEqual({ busy: false, value: 1 });
	});

	it("names the moved-aside lock as the lock file when that is the holder's", () => {
		plant(`${LIVE}:a`, `${lock}.stale-one`);
		expect(withLock(path, 0, () => 1)).toEqual({ busy: true, holder: LIVE, lockFile: `${lock}.stale-one` });
	});

	it("that fails is tried again, and then finds the holder", () => {
		plant(`${LIVE}:a`, `${lock}.stale-one`);
		faults.list = 1;
		const work = vi.fn();
		expect(withLock(path, 40, work)).toMatchObject({ busy: true, holder: LIVE });
		expect(work).not.toHaveBeenCalled();
	});

	it("that keeps failing answers busy, and leaves no lock behind", () => {
		faults.list = 1_000_000;
		const work = vi.fn();
		const r = withLock(path, 40, work);
		faults.list = 0;
		expect(r).toEqual({ busy: true, holder: undefined, lockFile: lock, error: `too many open files, listing ${dir}` });
		expect(work).not.toHaveBeenCalled();
		expect(targets()).toEqual([]);
	});

	it("that fails once doesn't stop a free lock", () => {
		faults.list = 1;
		expect(withLock(path, 40, (l) => l.held)).toEqual({ busy: false, value: true });
		expect(targets()).toEqual([]);
	});

	it("that fails while letting go is tried again, so the moved lock is removed", () => {
		withLock(path, 0, () => {
			renameSync(lock, `${lock}.stale-one`);
			faults.list = 1;
		});
		faults.list = 0;
		expect(targets()).toEqual([]);
	});
});

interface Rules {
	/** A caller looks for moved locks before it goes in. */
	look: boolean;
	/** Letting go moves the lock out of its place and then looks at what it moved; false removes it by name. */
	move: boolean;
}

/**
 * A model of the rules, one file call a step: could two of `count` callers be inside at once in this random order? Every
 * caller runs, so only the lock at the start is stale, and no lock is ever taken for its age.
 */
function model(seed: number, count: number, rules: Rules): boolean {
	let place: string | null = "stale";
	const aside = new Set<string>();
	let inside = 0;
	let two = false;
	const take = (): void => {
		if (place !== null && place !== "stale") aside.add(place);
		place = null;
	};
	function* caller(me: string): Generator<void> {
		const judged = place === "stale";
		yield;
		if (judged) take();
		for (let tries = 0; tries < 20; tries++) {
			yield;
			if (place !== null) continue;
			place = me;
			yield;
			const others = rules.look && [...aside].some((o) => o !== me);
			if (!others) {
				yield;
				if (place !== me && !aside.has(me)) continue;
				two ||= ++inside > 1;
				yield;
				inside--;
			}
			// Letting go: the place is read, then moved or removed, then the entry.
			const there = place === me;
			yield;
			if (there && rules.move) {
				const moved: string | null = place;
				place = null;
				if (moved !== null) aside.add(moved);
				yield;
				if (moved === me) aside.delete(me);
			} else if (there) place = null;
			yield;
			aside.delete(me);
			if (!others) return;
		}
	}
	const running = Array.from({ length: count }, (_, i) => caller(`c${i}`));
	let random = seed;
	while (running.length > 0) {
		random = (random * 48_271) % 2_147_483_647;
		const i = random % running.length;
		if (running[i]!.next().done) running.splice(i, 1);
	}
	return two;
}

describe("the rules in any order of steps", () => {
	const some = (rules: Rules): boolean => Array.from({ length: 30_000 }, (_, i) => model(i * 7919 + 1, 3 + (i % 3), rules)).some(Boolean);

	it("never let two of three, four or five callers in", () => {
		expect(some({ look: true, move: true })).toBe(false);
	});

	it.each([
		["the look for moved locks", { look: false, move: true }],
		["letting go by moving the lock", { look: true, move: false }]
	])("need %s", (_what, rules) => {
		expect(some(rules)).toBe(true);
	});
});
