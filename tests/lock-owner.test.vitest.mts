/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/lock-owner.test.vitest.mts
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
 * A lock is taken from another process only when that process is no longer running (#504): no age, and the process's
 * start time tells a number that is in use again.
 */

import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import * as locks from "../src/lock.ts";
import { StateBusy } from "../src/cli/otp.ts";

/** What /proc and the link say instead of the truth, while set. */
const faults = vi.hoisted(() => ({
	stat: undefined as ((pid: number) => string | undefined) | undefined,
	link: false,
	/** Renames that will fail. */
	rename: 0,
	/** A moved lock that can't be looked at, or whose link can't be read. */
	movedLook: false,
	movedLink: false
}));
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	const failed = (code: string): Error => Object.assign(new Error(code), { code });
	return {
		...fs,
		readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
			const pid = /^\/proc\/(\d+)\/stat$/.exec(String(args[0]))?.[1];
			if (pid === undefined || !faults.stat) return fs.readFileSync(...args);
			const text = faults.stat(Number(pid));
			if (text === undefined) throw failed("EACCES");
			return text;
		},
		readlinkSync: (file: string) => {
			if (faults.link || (faults.movedLink && file.includes(".stale-"))) throw failed("EIO");
			return fs.readlinkSync(file);
		},
		lstatSync: (file: string) => {
			if (faults.movedLook && file.includes(".stale-")) throw failed("EIO");
			return fs.lstatSync(file);
		},
		renameSync: (from: string, to: string) => {
			if (faults.rename > 0) {
				faults.rename--;
				throw failed("EIO");
			}
			fs.renameSync(from, to);
		}
	};
});

const ROOT = join(process.cwd(), "tmp", "lock-owner-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const HOUR = 3_600_000;
/** A process that is certainly running and isn't this one. */
const OTHER = process.ppid;

/** Field 22 of /proc/<pid>/stat, counted after the last ")". */
const startOf = (pid: number): string => {
	const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
	return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]!;
};
/** A stat line with this name and start time. */
const statLine = (pid: number, name: string, start: string, state = "S"): string =>
	`${pid} (${name}) ${state} ${Array(18).fill("0").join(" ")} ${start} 0 0\n`;

let dir = "";
let path = "";
let lock = "";
beforeEach(() => {
	dir = mkdtempSync(join(ROOT, "case-"));
	path = join(dir, "state.json");
	lock = `${path}.lock`;
});
afterEach(() => {
	faults.stat = undefined;
	faults.link = false;
	faults.rename = 0;
	faults.movedLook = false;
	faults.movedLink = false;
	vi.restoreAllMocks();
});

function plant(target: string, age = 0): void {
	symlinkSync(target, lock);
	const at = (Date.now() - age) / 1000;
	lutimesSync(lock, at, at);
}

/** The lock stays with its holder, and the work doesn't run. */
function expectHeld(target: string, holder: number | undefined = OTHER): void {
	const work = vi.fn();
	expect(locks.withLock(path, 0, work)).toMatchObject({ busy: true, holder });
	expect(work).not.toHaveBeenCalled();
	faults.link = false;
	expect(readlinkSync(lock)).toBe(target);
}
function expectTaken(): void {
	expect(locks.withLock(path, 0, (l) => l.held)).toEqual({ busy: false, value: true });
}

describe("a running process's lock", () => {
	it.each([
		["with its start time", () => `${OTHER}:${startOf(OTHER)}:x`],
		["as an earlier version wrote it", () => `${OTHER}:x`],
		["with an empty start time", () => `${OTHER}::x`],
		["of process 1, which signal 0 may not reach", () => "1:x"]
	])("%s is never taken, however old", (_what, target) => {
		const held = target();
		plant(held, 2 * 60_000);
		expectHeld(held, Number(held.split(":")[0]));
	});

	it("is kept when signal 0 is refused", () => {
		vi.spyOn(process, "kill").mockImplementation(() => {
			throw Object.assign(new Error("not permitted"), { code: "EPERM" });
		});
		plant(`${OTHER}:x`, HOUR);
		expectHeld(`${OTHER}:x`);
	});

	it("is kept when /proc can't be read for it", () => {
		faults.stat = () => undefined;
		plant(`${OTHER}:1:x`, HOUR);
		expectHeld(`${OTHER}:1:x`);
	});

	it("is kept when /proc says nothing that can be used", () => {
		faults.stat = () => "nonsense";
		plant(`${OTHER}:1:x`, HOUR);
		expectHeld(`${OTHER}:1:x`);
	});

	it("is kept when the process has finished and isn't collected yet", async () => {
		const parent = spawn("sh", ["-c", "true & echo $!; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore"] });
		try {
			const pid = Number(await new Promise<string>((done) => parent.stdout.once("data", (b) => done(String(b).trim()))));
			await vi.waitFor(() => expect(readFileSync(`/proc/${pid}/stat`, "utf8")).toContain(") Z "));
			const target = `${pid}:${startOf(pid)}:x`;
			plant(target, HOUR);
			expectHeld(target, pid);
		} finally {
			parent.kill("SIGKILL");
		}
	});

	it("is not judged by its age while its link can't be read", () => {
		plant(`${OTHER}:x`, HOUR);
		faults.link = true;
		expectHeld(`${OTHER}:x`, undefined);
	});

	it("stays its holder's after an hour, also when it was moved aside", () => {
		const r = locks.withLock(path, 0, (l) => {
			renameSync(lock, `${lock}.stale-one`);
			const old = (Date.now() - HOUR) / 1000;
			lutimesSync(`${lock}.stale-one`, old, old);
			return l.still();
		});
		expect(r).toEqual({ busy: false, value: true });
	});
});

describe("a number that is in use again", () => {
	it("is told by the start time, and the lock is taken at once", () => {
		plant(`${OTHER}:1:x`);
		expectTaken();
	});

	it("is told when signal 0 is refused too", () => {
		vi.spyOn(process, "kill").mockImplementation(() => {
			throw Object.assign(new Error("not permitted"), { code: "EPERM" });
		});
		plant(`${OTHER}:1:x`);
		expectTaken();
	});

	it.each(["gh-broker", "a b", "a) S 1 2 (b", ")))  ("])('reads the start time of a process named "%s"', (name) => {
		faults.stat = (pid) => statLine(pid, name, "777");
		plant(`${OTHER}:777:x`, HOUR);
		expectHeld(`${OTHER}:777:x`);
		rmSync(lock);
		plant(`${OTHER}:778:x`);
		expectTaken();
	});
});

describe("the lock a caller makes", () => {
	const made = (): string => {
		let target = "";
		locks.withLock(path, 0, () => (target = readlinkSync(lock)));
		return target;
	};

	it("names the process and its start time, and an earlier version still reads the process", () => {
		const target = made();
		expect(target.split(":").slice(0, 2)).toEqual([String(process.pid), startOf(process.pid)]);
		expect(/^(\d+):/.exec(target)?.[1]).toBe(String(process.pid));
	});

	it("leaves the start time empty when /proc can't be read, and works", () => {
		faults.stat = () => undefined;
		expect(made()).toMatch(new RegExp(`^${process.pid}::[0-9a-f]{16}$`));
	});

	it.each([
		["with this start time", () => `${process.pid}:${startOf(process.pid)}:left-behind`],
		["with another", () => `${process.pid}:1:left-behind`],
		["with none", () => `${process.pid}::left-behind`]
	])("takes over one left behind under this process's number %s", (_what, target) => {
		plant(target());
		expectTaken();
	});
});

describe("letting go and looking when a file call fails", () => {
	it("tries a move that fails again, so the lock is gone", () => {
		const r = locks.withLock(path, 0, () => {
			faults.rename = 1;
			return 7;
		});
		expect(r).toEqual({ busy: false, value: 7 });
		expect(readdirSync(dir)).toEqual([]);
	});

	it("leaves a lock it can't move, and returns what the work returned", () => {
		const r = locks.withLock(path, 0, () => {
			faults.rename = Number.POSITIVE_INFINITY;
			return 7;
		});
		expect(r).toEqual({ busy: false, value: 7 });
		expect(readdirSync(dir)).toEqual(["state.json.lock"]);
	});

	it("leaves a moved lock it can't read where it is, and waits", () => {
		plant(`${OTHER}:1:x`);
		faults.movedLink = true;
		const work = vi.fn();
		expect(locks.withLock(path, 0, work)).toMatchObject({ busy: true, holder: undefined });
		expect(work).not.toHaveBeenCalled();
		expect(readdirSync(dir).filter((name) => name.startsWith("state.json.lock.stale-"))).toHaveLength(1);
	});

	it("doesn't take a moved lock it can't look at for no lock", () => {
		symlinkSync(`${OTHER}:x`, `${lock}.stale-one`);
		faults.movedLook = true;
		const work = vi.fn();
		expect(locks.withLock(path, 0, work)).toMatchObject({ busy: true, holder: undefined });
		expect(work).not.toHaveBeenCalled();
	});
});

describe("what is said when the lock is held", () => {
	const what = "the OTP state";
	const rest =
		' If this goes on: if it is the broker, restart its service ("sudo systemctl restart gh-broker"); if it is a command, let it finish, continue it if it was suspended, or end it.';

	it("names the process and what ends it", () => {
		expect(typeof locks.heldText).toBe("function");
		expect(locks.heldText(what, 4242)).toBe(`another gh-broker process (4242) holds the lock on ${what}.${rest}`);
		expect(locks.heldText(what, undefined)).toBe(`another gh-broker process holds the lock on ${what}.${rest}`);
	});

	it("is what a command says too", () => {
		expect(new StateBusy("/x/state.json", 4242).message).toBe(
			`another gh-broker process (4242) holds the lock on /x/state.json.${rest} Nothing was changed, run the command again.`
		);
	});
});

describe("a gone process", () => {
	it.each([
		["a lock with a start time", (pid: number) => `${pid}:5:x`],
		["a lock of an earlier version", (pid: number) => `${pid}:x`]
	])("leaves %s that is taken at once", (_what, target) => {
		const dead = Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
		plant(target(dead));
		expectTaken();
	});
});
