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
 * A live lock that another caller moved aside while taking over a stale one still counts as held (#504). The other
 * callers' steps run inside the replaced file calls, so every order here is fixed.
 */

import { describe, it, expect, afterAll, beforeEach, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { withLock } from "../src/lock.ts";

/** Each runs once, at the next such call. */
const on = vi.hoisted(() => ({}) as Partial<Record<"beforeRename" | "afterRename" | "afterSymlink", () => void>>);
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

	it("is no longer the holder's once it is a minute old", () => {
		const r = withLock(path, 0, (l) => {
			renameSync(lock, `${lock}.stale-one`);
			const old = (Date.now() - 3_600_000) / 1000;
			lutimesSync(`${lock}.stale-one`, old, old);
			return l.still();
		});
		expect(r).toEqual({ busy: false, value: false });
	});

	it("is made again when a holder letting go removes a newcomer's lock in its place", () => {
		on.afterSymlink = () => rmSync(lock);
		expect(withLock(path, 0, (l) => l.still())).toEqual({ busy: false, value: true });
		expect(targets()).toEqual([]);
	});

	it.each([
		["a process that is gone", dead, 0],
		["a minute-old holder", () => `${LIVE}:old`, 3_600_000],
		["this process under another lock", () => `${process.pid}:left-behind`, 0]
	])("left by %s blocks nobody and is removed", (_what, target, age) => {
		plant(target(), `${lock}.stale-left`, age);
		expect(withLock(path, 0, (l) => l.held)).toEqual({ busy: false, value: true });
		expect(targets()).toEqual([]);
	});

	it.skipIf(process.getuid?.() === 0)("isn't seen in a folder that can't be read, and the lock works without that", () => {
		plant(`${LIVE}:a`, `${lock}.stale-one`);
		chmodSync(dir, 0o300);
		try {
			expect(withLock(path, 0, (l) => l.held && l.still())).toEqual({ busy: false, value: true });
		} finally {
			chmodSync(dir, 0o700);
		}
	});
});

/** A model of the rules, one file call a step: could two of `count` callers be inside at once in this random order? */
function model(seed: number, count: number, rules: { look: boolean; check: boolean }): boolean {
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
				if (rules.check && place !== me && !aside.has(me)) continue;
				two ||= ++inside > 1;
				yield;
				inside--;
			}
			// Letting go: the place is read, then removed, then the entry.
			const there = place === me;
			yield;
			if (there) place = null;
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
	const some = (rules: { look: boolean; check: boolean }): boolean =>
		Array.from({ length: 20_000 }, (_, i) => model(i * 7919 + 1, 3 + (i % 2), rules)).some(Boolean);

	it("never let two of three or four callers in", () => {
		expect(some({ look: true, check: true })).toBe(false);
	});

	it.each([
		["the look for moved locks", { look: false, check: true }],
		["the check of the own lock", { look: true, check: false }]
	])("need %s", (_what, rules) => {
		expect(some(rules)).toBe(true);
	});
});
