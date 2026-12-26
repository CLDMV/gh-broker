/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/lock.ts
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
 * A short lock around a read-decide-write on one file, shared by the daemon and the root
 * commands. The lock is a symlink `<path>.lock` whose target is `<process id>:<random>`:
 * creating a symlink either works or fails, and it is never followed. The work runs without
 * interruption (it is synchronous), and the lock is removed after it, also after an error,
 * but only if it is still this caller's own.
 *
 * The lock is never a new reason for the broker to refuse. If it can't be created or removed
 * (disk full, no permission, no folder), the work runs without it. A lock whose process is
 * gone is taken over at once; one whose process lives is taken over after a minute.
 */
import { randomBytes } from "node:crypto";
import { lstatSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync } from "node:fs";

/** How long a lock may stand before it counts as stale, even if its process lives. */
const STALE_MS = 60_000;
/** The pause between tries while the lock is held. */
const POLL_MS = 5;
/** A guard against a path that keeps vanishing between the failed create and the look. */
const MAX_TRIES = 1000;

/** What the work is told about its lock. */
export interface LockHandle {
	/** True when this caller holds the lock; false when the work runs without one. */
	readonly held: boolean;
	/** Whether the lock is still this caller's own. Always true when none is held. */
	still(): boolean;
}

export type LockResult<T> = { busy: false; value: T } | { busy: true; holder: number | undefined; lockFile: string };

/** The lock files this process has already waited for in vain, with the target it waited for. */
const gaveUp = new Map<string, string>();
/** The lock files already logged as not removable. */
const logged = new Set<string>();

interface Seen {
	link: boolean;
	target: string | undefined;
	mtime: number;
}

function look(file: string): Seen | undefined {
	let st;
	try {
		st = lstatSync(file);
	} catch {
		return undefined;
	}
	if (!st.isSymbolicLink()) return { link: false, target: undefined, mtime: st.mtimeMs };
	let target: string | undefined;
	try {
		target = readlinkSync(file);
	} catch {
		/* gone again, or not readable: judged by its age */
	}
	return { link: true, target, mtime: st.mtimeMs };
}

/** The process id in a lock target, only if it is a whole number above zero. */
function holderOf(target: string | undefined): number | undefined {
	const m = /^(\d+):/.exec(target ?? "");
	if (!m) return undefined;
	const pid = Number(m[1]);
	return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

/** Whether a lock that stands there may be taken over. */
function stale(seen: Seen, mine: string): boolean {
	const pid = holderOf(seen.target);
	if (pid !== undefined) {
		if (pid === process.pid && seen.target !== mine) return true; // ours by number, but not ours: left behind or reused
		if (!alive(pid)) return true;
	}
	return Math.abs(Date.now() - seen.mtime) > STALE_MS;
}

function same(a: Seen | undefined, b: Seen): boolean {
	if (!a || a.link !== b.link) return false;
	return a.link ? a.target === b.target : a.mtime === b.mtime;
}

/**
 * Take a stale lock over: rename it to a random name and look at what was moved. If it is the
 * one judged stale, delete it. If another process was faster and it is a new lock, put it back.
 * Putting back creates the link again, which fails if there is a lock already; a rename would
 * replace that one.
 */
function takeOver(file: string, judged: Seen): "gone" | "again" | "stuck" {
	const away = `${file}.stale-${randomBytes(6).toString("hex")}`;
	try {
		renameSync(file, away);
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "ENOENT" ? "gone" : "stuck";
	}
	const moved = look(away);
	if (!moved || same(moved, judged)) {
		try {
			rmSync(away, { recursive: true, force: true });
		} catch {
			return "stuck";
		}
		return "gone";
	}
	if (moved.link && moved.target !== undefined) {
		try {
			symlinkSync(moved.target, file);
		} catch {
			/* there is a lock again already: the moved one is dropped */
		}
	}
	try {
		rmSync(away, { recursive: true, force: true });
	} catch {
		/* a leftover with a random name: harmless */
	}
	return "again";
}

function sleep(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function release(file: string, mine: string): void {
	try {
		if (readlinkSync(file) === mine) unlinkSync(file);
	} catch {
		/* not ours any more, or gone */
	}
}

const NONE: LockHandle = { held: false, still: () => true };

/**
 * Run `work` with `<path>.lock` held, waiting up to `wait` ms for another holder. Returns
 * `busy` when a live holder kept it that long; the caller decides what that means. A lock that
 * made this process wait in vain is tried once without waiting the next time it is seen, so a
 * queue of calls doesn't stop the caller for `wait` ms each.
 */
export function withLock<T>(path: string, wait: number, work: (lock: LockHandle) => T): LockResult<T> {
	const file = `${path}.lock`;
	const mine = `${process.pid}:${randomBytes(8).toString("hex")}`;
	// The wait runs on the monotonic clock; only a lock file's age is wall-clock time.
	const deadline = performance.now() + wait;
	let handle: LockHandle = NONE;
	for (let tries = 0; ; tries++) {
		// Never go on without the lock beside a holder that was seen: refuse after the last try.
		if (tries > MAX_TRIES) return { busy: true, holder: undefined, lockFile: file };
		try {
			symlinkSync(mine, file);
			gaveUp.delete(file);
			handle = { held: true, still: () => readlinkOrUndefined(file) === mine };
			break;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") break; // can't be created: no lock
		}
		const seen = look(file);
		if (!seen) continue;
		if (stale(seen, mine)) {
			const r = takeOver(file, seen);
			if (r === "stuck") {
				if (!logged.has(file)) {
					logged.add(file);
					console.error(`gh-broker: the stale lock ${file} can't be removed; going on without a lock`);
				}
				break;
			}
			continue;
		}
		const id = seen.target ?? `${seen.link}:${seen.mtime}`;
		if (gaveUp.get(file) === id || performance.now() >= deadline) {
			gaveUp.set(file, id);
			return { busy: true, holder: holderOf(seen.target), lockFile: file };
		}
		sleep(POLL_MS);
	}
	try {
		return { busy: false, value: work(handle) };
	} finally {
		if (handle.held) release(file, mine);
	}
}

function readlinkOrUndefined(file: string): string | undefined {
	try {
		return readlinkSync(file);
	} catch {
		return undefined;
	}
}
