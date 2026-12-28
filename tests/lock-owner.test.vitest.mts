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
import type { Writable } from "node:stream";
import * as locks from "../src/lock.ts";
import { emptyState, StateBusy } from "../src/cli/otp.ts";
import { otpCommand } from "../src/cli/otp-cli.ts";
import { config, makeDeps } from "./helpers/cli-deps.mjs";

/** What /proc and the link say instead of the truth, while set. */
const faults = vi.hoisted(() => ({
	stat: undefined as ((pid: number) => string | undefined) | undefined,
	link: false,
	/** A path whose link can't be read the next time it is asked for. */
	once: "",
	/** Renames and lock creations that will fail. */
	rename: 0,
	symlink: 0,
	/** A moved lock that can't be looked at, or whose link can't be read. */
	movedLook: false,
	movedLink: false as boolean | "first",
	/** The first name a "first" fault hit. */
	first: "",
	/** The target of a moved lock that can't be deleted. */
	remove: ""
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
			if (faults.movedLink === "first" && file.includes(".stale-")) faults.first ||= file;
			if (file === faults.once) {
				faults.once = "";
				throw failed("EIO");
			}
			const moved = faults.movedLink === "first" ? file === faults.first : faults.movedLink && file.includes(".stale-");
			if (faults.link || moved) throw failed("EIO");
			return fs.readlinkSync(file);
		},
		lstatSync: (file: string) => {
			if (faults.movedLook && file.includes(".stale-")) throw failed("EIO");
			return fs.lstatSync(file);
		},
		rmSync: (...args: Parameters<typeof fs.rmSync>) => {
			if (faults.remove && String(args[0]).includes(".stale-") && fs.readlinkSync(args[0]) === faults.remove) throw failed("EPERM");
			fs.rmSync(...args);
		},
		symlinkSync: (...args: Parameters<typeof fs.symlinkSync>) => {
			if (faults.symlink > 0) {
				faults.symlink--;
				throw failed("EIO");
			}
			fs.symlinkSync(...args);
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
	faults.once = "";
	faults.rename = 0;
	faults.symlink = 0;
	faults.movedLook = false;
	faults.movedLink = false;
	faults.first = "";
	faults.remove = "";
	vi.restoreAllMocks();
});

function plant(target: string, age = 0): void {
	symlinkSync(target, lock);
	const at = (Date.now() - age) / 1000;
	lutimesSync(lock, at, at);
}

/** The lock stays with its holder, and the work doesn't run. */
function expectHeld(target: string, holder = OTHER): void {
	expectRefused(target, holder);
}
function expectRefused(target: string, holder: number | undefined): void {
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
		// The child ends only once its parent is `sleep`, which never collects it; a shell might.
		const parent = spawn("sh", ["-c", "cat <&3 & echo $!; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore", "pipe"] });
		try {
			const pid = Number(await new Promise<string>((done) => parent.stdout!.once("data", (b) => done(String(b).trim()))));
			await vi.waitFor(() => expect(readFileSync(`/proc/${parent.pid}/comm`, "utf8")).toBe("sleep\n"));
			(parent.stdio[3] as Writable).end();
			await vi.waitFor(() => expect(readFileSync(`/proc/${pid}/stat`, "utf8")).toContain(") Z "));
			const target = `${pid}:${startOf(pid)}:x`;
			plant(target, HOUR);
			expectHeld(target, pid);
		} finally {
			parent.kill("SIGKILL");
			// The child reads this: closed, it ends even where the test failed before closing it.
			parent.stdio[3]?.destroy();
		}
	});

	it("is not judged by its age while its link can't be read", () => {
		plant(`${OTHER}:x`, HOUR);
		faults.link = true;
		expectRefused(`${OTHER}:x`, undefined);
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

	it("looks again when its own lock can't be read once, so the lock is gone", () => {
		const r = locks.withLock(path, 0, () => {
			faults.once = lock;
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
		// Only the first lock moved aside can't be read: the one being taken over, not the one the caller then makes.
		faults.movedLink = "first";
		const work = vi.fn();
		expect(locks.withLock(path, 0, work)).toMatchObject({ busy: true, holder: undefined });
		expect(work).not.toHaveBeenCalled();
		const left = readdirSync(dir);
		faults.movedLink = false;
		expect(left).toHaveLength(1);
		expect(readlinkSync(join(dir, left[0]!))).toBe(`${OTHER}:1:x`);
	});

	it("doesn't take a moved lock it can't look at for no lock", () => {
		symlinkSync(`${OTHER}:x`, `${lock}.stale-one`);
		faults.movedLook = true;
		const work = vi.fn();
		expect(locks.withLock(path, 0, work)).toMatchObject({ busy: true, holder: undefined });
		expect(work).not.toHaveBeenCalled();
	});
});

describe("no lock, no work", () => {
	/** One call that can have no lock: it says why, and the work doesn't run. */
	const expectNone = (): void => {
		const work = vi.fn();
		expect(locks.withLock(path, 0, work)).toEqual({ busy: true, holder: undefined, lockFile: lock, error: "EIO" });
		expect(work).not.toHaveBeenCalled();
	};

	it("when the lock can't be created while a running holder's lock stands moved aside", () => {
		symlinkSync(`${OTHER}:x`, `${lock}.stale-one`);
		faults.symlink = 1;
		expectNone();
		expect(readdirSync(dir)).toEqual(["state.json.lock.stale-one"]);
	});

	it("for the caller whose create fails; the next one gets the lock", () => {
		faults.symlink = 1;
		expectNone();
		expectTaken();
	});

	it("when a stale lock can't be moved, for as long as that lasts", () => {
		plant(`${OTHER}:1:x`);
		faults.rename = Number.POSITIVE_INFINITY;
		expectNone();
		expectNone();
		expect(readlinkSync(lock)).toBe(`${OTHER}:1:x`);
		faults.rename = 0;
		expectTaken();
	});

	it("when a stale lock can't be moved once; the next try takes it", () => {
		plant(`${OTHER}:1:x`);
		faults.rename = 1;
		expectNone();
		expectTaken();
	});
});

describe("what is said when the lock is held", () => {
	const what = "the OTP state";
	const file = "/x/state.json.lock";
	const named =
		'another gh-broker process (4242) holds the lock on the OTP state. If this goes on, root checks "ps -p 4242 -o args=": a gh-broker process is continued if suspended, then let finish or ended (the broker: "sudo systemctl restart gh-broker"); for anything else root removes the lock, right after "readlink /x/state.json.lock" still starts with "4242:".';
	const unnamed =
		'another gh-broker process may hold the lock on the OTP state, but /x/state.json.lock can\'t be judged just now. If this goes on, root stops the broker and every gh-broker command (suspended ones too), then removes it and any "*.lock.stale-*" beside it.';

	it("tells a holder from one with a longer number that begins the same", () => {
		const prefix = /still starts with "([^"]*)"/.exec(locks.heldText(what, 4242, file))?.[1];
		expect(prefix).toBe("4242:");
		expect("4242:1:x".startsWith(prefix!)).toBe(true);
		expect("42421:1:x".startsWith(prefix!)).toBe(false);
	});

	it("quotes a lock file whose path a shell would split", () => {
		expect(locks.heldText(what, 4242, "/x y/state.json.lock")).toContain(`"readlink '/x y/state.json.lock'"`);
		expect(locks.heldText(what, undefined, "/x y/state.json.lock")).toContain("but '/x y/state.json.lock' can't be judged");
	});

	it("has the holder looked at before its lock file is removed", () => {
		expect(locks.heldText(what, 4242, file)).toBe(named);
	});

	it("says why no lock can be made", () => {
		expect(locks.heldText(what, undefined, file, "EROFS: read-only file system")).toBe(
			`the lock ${file} can't be made (EROFS: read-only file system).`
		);
	});

	it("names the lock file when nobody can be named", () => {
		expect(locks.heldText(what, undefined, file)).toBe(unnamed);
	});

	it("is what a command says too, naming the lock that was found", () => {
		const moved = `${lock}.stale-one`;
		symlinkSync(`${OTHER}:x`, moved);
		const r = locks.withLock(path, 0, () => 1);
		expect(r).toEqual({ busy: true, holder: OTHER, lockFile: moved });
		const busy = new StateBusy("/x/state.json", 4242, file);
		expect(busy.held).toBe(named.replace("the OTP state", "/x/state.json"));
		expect(busy.message).toBe(`${busy.held} Nothing was changed, run the command again.`);
	});
});

describe("a lock that is held while a new key's codes are set back", () => {
	it("says who holds it, not that nothing was changed", async () => {
		const { d } = makeDeps({
			readState: () => ({ status: "ok", state: { ...emptyState(), lastAcceptedStep: 1e12 } }),
			exclusive: (statePath: string) => {
				throw new StateBusy(statePath, 4242, `${statePath}.lock`);
			}
		});
		const said = await otpCommand("rotate", [], config, d).then(
			() => "",
			(err: Error) => err.message
		);
		expect(said).toContain("another gh-broker process (4242) holds the lock on ");
		expect(said).not.toContain("Nothing was changed");
	});
});

describe("a number no process can have", () => {
	it("names no process: the lock is taken after a minute, not before", () => {
		plant("99999999999999:x");
		expectRefused("99999999999999:x", undefined);
		rmSync(lock);
		plant("99999999999999:x", 2 * 60_000);
		expectTaken();
	});
});

describe("a taken lock that can't be deleted", () => {
	it("holds nobody up, is said once, is tried again, and never counts again", () => {
		const gone = Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
		const said = vi.spyOn(console, "warn").mockImplementation(() => {});
		plant(`${gone}:x`);
		faults.remove = `${gone}:x`;
		expectTaken();
		// The number is in use again.
		vi.spyOn(process, "kill").mockReturnValue(true);
		expectTaken();
		expect(said.mock.calls).toHaveLength(1);
		expect(readdirSync(dir)).toHaveLength(1);
		faults.remove = "";
		expectTaken();
		expect(readdirSync(dir)).toEqual([]);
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
