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
 * commands. The lock is a symlink `<path>.lock` whose target is `<process id>:<start>:<random>`,
 * with the process's start time from /proc, empty when that can't be read: creating a symlink
 * either works or fails, and it is never followed. The work runs without interruption (it is
 * synchronous), and the lock is removed after it, also after an error, but only if it is still
 * this caller's own.
 *
 * A lock is taken from another process only when that process is no longer running, however long
 * it has held it. It counts as no longer running when signal 0 finds no such process, or when the
 * start times in the lock and in /proc can both be read and differ (the number is in use again).
 * Everything else counts as running, a stopped or a finished but not yet collected process too.
 * All who use a lock must see each other's process ids: one process id namespace. An entry that
 * names no process (a plain file, a folder, a link no version wrote, a number no process can have) is taken over
 * after a minute. All who use a lock must also read a /proc that matches those process ids.
 *
 * Whoever has no lock changes nothing. When a lock can't be created, or a stale one can't be moved (disk full, no
 * permission, no folder), the work doesn't run and the caller is told why. A lock somebody holds refuses it too,
 * however long that lasts.
 *
 * Beside an earlier version: its lock has no start time, so once its process is gone and the number is in use again
 * it counts as running, until root removes it (heldText says how). An earlier version itself takes a lock over after
 * a minute, lets go by name and doesn't look for moved locks, so it gets no protection from this one.
 *
 * A lock that was moved aside (`<path>.lock.stale-*`) still counts as held. Finding one needs a folder that can be
 * listed: in one that may not be read, nobody gets the lock. A listing, or a look at a lock, that fails for another
 * reason is tried again, within the same wait.
 *
 * Why no order of steps gives two holders:
 * - Taking a stale lock over and letting go both move a lock out of its place with one rename, to a new random name.
 *   So it is at every moment either in its place or under that name.
 * - The place only becomes free by such a rename. So whoever makes a new lock lists the folder after the moved one is
 *   there, and sees it: an entry that was there before a listing began, and isn't renamed again, is listed.
 * - A moved lock is never moved back or renamed again, and nothing is renamed over it.
 * - Only its holder removes a lock, or somebody once the holder is no longer running.
 *
 * A move that fails while letting go is tried again. A lock that still can't be moved stays until its process takes
 * the lock again, or is no longer running.
 *
 * A moved lock that holds nothing and can't be deleted is logged once, and every later caller that finds it so tries
 * again. The process that found it so never counts it again; another process judges it anew, and one with no start time
 * counts there while its number is in use.
 *
 * A mark says that a process is doing something: a link in a folder, with a lock's target. It is judged like a lock, and
 * whoever can't be sure what is marked is refused.
 */
import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { shellQuote } from "./shell-quote.ts";
import { printWarning } from "./warn.ts";

/** How long an entry that names no process may stand before it counts as stale. */
const STALE_MS = 60_000;
/** The pause between tries while the lock is held. */
const POLL_MS = 5;
/** A guard against a path that keeps vanishing between the failed create and the look. */
const MAX_TRIES = 1000;
/** The passes letting go takes before it leaves what it couldn't find or move. */
const RELEASE_TRIES = 10;
/** No process can have a larger number, and signal 0 doesn't answer for one with "no such process". */
const MAX_PID = 0x7fffffff;
/** A listing that fails with one of these won't pass by waiting: the folder may not be read. */
const UNLISTABLE = new Set(["EACCES", "EPERM"]);

/** What the work is told about its lock. */
export interface LockHandle {
	/** True: the work only runs with the lock. */
	readonly held: boolean;
	/** Whether the lock is still this caller's own. */
	still(): boolean;
}

/** `busy` when the work didn't run; `error` says why no lock could be made, and is absent when somebody may hold it. */
export type LockResult<T> = { busy: false; value: T } | { busy: true; holder: number | undefined; lockFile: string; error?: string };

/** The lock files this process has already waited for in vain, with the target it waited for. */
const gaveUp = new Map<string, string>();
/** The moved locks this process found to hold nothing and couldn't delete. */
const dead = new Set<string>();
/** The targets of the marks this process made and still needs. */
const marked = new Set<string>();
/** The marks that couldn't be removed: tried again with the next one. */
const unremoved = new Set<string>();

interface Seen {
	link: boolean;
	target: string | undefined;
	mtime: number;
}

/** What stands at `file`: undefined when nothing does, "unread" when it can't be looked at just now. */
function look(file: string): Seen | "unread" | undefined {
	let st;
	try {
		st = lstatSync(file);
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "unread";
	}
	if (!st.isSymbolicLink()) return { link: false, target: undefined, mtime: st.mtimeMs };
	try {
		return { link: true, target: readlinkSync(file), mtime: st.mtimeMs };
	} catch (err) {
		// A link that can't be read just now may name a running process: it is never judged by its age.
		return (err as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "unread";
	}
}

/** The process id in a lock target, only if it is a whole number above zero. */
function holderOf(target: string | undefined): number | undefined {
	const m = /^(\d+):/.exec(target ?? "");
	if (!m) return undefined;
	const pid = Number(m[1]);
	return pid > 0 && pid <= MAX_PID ? pid : undefined;
}

/** The holder's start time in a lock target, when the lock has one. */
function startIn(target: string | undefined): string | undefined {
	return /^\d+:(\d+):/.exec(target ?? "")?.[1];
}

/** When the process started, in clock ticks since boot; undefined when /proc doesn't say. */
function startOf(pid: number): string | undefined {
	let stat: string;
	try {
		stat = readFileSync(`/proc/${pid}/stat`, "utf8");
	} catch {
		return undefined;
	}
	// Field 22. The name before it may itself hold spaces and ")", so the count starts after the last ")".
	const end = stat.lastIndexOf(")");
	const start = end < 0 ? undefined : stat.slice(end + 2).split(" ")[19];
	return start !== undefined && /^\d+$/.test(start) ? start : undefined;
}

/** Whether the process a lock names is no longer running. What can't be judged counts as running. */
function gone(pid: number, start: string | undefined): boolean {
	try {
		process.kill(pid, 0);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ESRCH") return true;
	}
	const now = start === undefined ? undefined : startOf(pid);
	return now !== undefined && now !== start;
}

/** Whether a lock that stands there may be taken over. */
function stale(seen: Seen, mine: string): boolean {
	const pid = holderOf(seen.target);
	if (pid === undefined) return Math.abs(Date.now() - seen.mtime) > STALE_MS; // it names no process
	if (pid === process.pid) return seen.target !== mine; // ours by number, but not ours: left behind or reused
	return gone(pid, startIn(seen.target));
}

/** A new lock or mark target of this process. */
function ownTarget(): string {
	return `${process.pid}:${startOf(process.pid) ?? ""}:${randomBytes(8).toString("hex")}`;
}

function same(a: Seen | undefined, b: Seen): boolean {
	if (!a || a.link !== b.link) return false;
	return a.link ? a.target === b.target : a.mtime === b.mtime;
}

/** Delete a moved lock that holds nothing. A failure is said once, and every later caller tries again. */
function discard(at: string): boolean {
	try {
		rmSync(at, { recursive: true, force: true });
		return true;
	} catch (err) {
		if (!dead.has(at)) {
			dead.add(at);
			printWarning(`gh-broker: ${at} holds no lock but can't be removed (${(err as NodeJS.ErrnoException).code}); it is tried again`);
		}
		return false;
	}
}

/**
 * Every place a lock of `file` was moved aside to, or the error when the folder can't be listed. A folder that isn't
 * there holds none.
 */
function asideOf(file: string): string[] | NodeJS.ErrnoException {
	const prefix = `${basename(file)}.stale-`;
	try {
		return readdirSync(dirname(file))
			.filter((name) => name.startsWith(prefix))
			.map((name) => join(dirname(file), name));
	} catch (err) {
		const { code } = err as NodeJS.ErrnoException;
		return code === "ENOENT" || code === "ENOTDIR" ? [] : (err as NodeJS.ErrnoException);
	}
}

/**
 * The oldest lock that was moved aside and isn't `mine`: it still counts as held. Stale ones are removed.
 * "unread" when one can't be looked at just now: there may be one. The error when the folder can't be listed.
 */
function movedAside(file: string, mine: string): (Seen & { at: string }) | { unlisted: NodeJS.ErrnoException } | "unread" | undefined {
	const aside = asideOf(file);
	if (!Array.isArray(aside)) return { unlisted: aside };
	let oldest: (Seen & { at: string }) | undefined;
	for (const at of aside) {
		const seen = look(at);
		if (seen === "unread") return seen;
		if (seen === undefined || seen.target === mine) continue;
		if (!dead.has(at) && !stale(seen, mine)) {
			if (oldest === undefined || seen.mtime < oldest.mtime) oldest = { ...seen, at };
			continue;
		}
		discard(at);
	}
	return oldest;
}

/** Whether the link at `at` is `mine`; undefined when it can't be looked at just now. */
function isMine(at: string, mine: string): boolean | undefined {
	try {
		return readlinkSync(at) === mine;
	} catch (err) {
		// Gone, or no link at all: not ours. Anything else can pass.
		return ["ENOENT", "ENOTDIR", "EINVAL"].includes((err as NodeJS.ErrnoException).code ?? "") ? false : undefined;
	}
}

/**
 * Where `mine` is now. The place is read first: a lock only ever moves from there to an aside one. `sure` is false
 * when the aside ones couldn't be looked for.
 */
function placesOf(file: string, mine: string): { found: string[]; sure: boolean } {
	let sure = true;
	const mineAt = (at: string): boolean => {
		const is = isMine(at, mine);
		if (is === undefined) sure = false;
		return is === true;
	};
	const here = mineAt(file) ? [file] : [];
	const aside = asideOf(file);
	if (!Array.isArray(aside)) return { found: here, sure: false };
	return { found: [...here, ...aside.filter(mineAt)], sure };
}

/** Whether `mine` still holds the lock: in its place, or moved aside. */
function holds(file: string, mine: string): boolean {
	return placesOf(file, mine).found.length > 0;
}

/**
 * Move the lock out of its place, then delete it only if it is still the one that was meant: a stale one being taken
 * over, or the caller's own being let go. No lock is removed from its place by name, since it can change between the
 * look and the removal. One that changed meanwhile, or can't be read, stays where it was moved to, which counts as
 * held. Returns the error when it can't be moved: once it is out of its place, a failed delete holds nobody up.
 */
function takeOver(file: string, meant: Seen): NodeJS.ErrnoException | undefined {
	const away = `${file}.stale-${randomBytes(6).toString("hex")}`;
	try {
		renameSync(file, away);
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "ENOENT" ? undefined : (err as NodeJS.ErrnoException);
	}
	const moved = look(away);
	if (moved !== undefined && moved !== "unread" && same(moved, meant)) discard(away);
	return undefined;
}

function sleep(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function release(file: string, mine: string): void {
	// Again after each removal, until a pass finds nothing: the lock may be moved aside meanwhile.
	for (let tries = 0; tries < RELEASE_TRIES; tries++) {
		const { found, sure } = placesOf(file, mine);
		const [at] = found;
		if (at === undefined) {
			if (sure) return;
			sleep(POLL_MS);
			continue;
		}
		if (at === file) {
			const seen = look(file);
			// A move that fails is tried again after the pause.
			if (typeof seen !== "object" || seen.target !== mine || takeOver(file, seen)) sleep(POLL_MS);
			continue;
		}
		// Under a random name nothing else ever comes to stand, so what was read there is what is removed.
		if (!discard(at)) return; // taken over once this process is gone
	}
}

/**
 * What every caller says when it didn't get the lock on `what`: why none can be made, or who holds it and what root
 * can do. Following that never removes the lock of a gh-broker process that is still there.
 */
export function heldText(what: string, holder: number | undefined, lockFile: string, error?: string): string {
	if (error !== undefined) return `the lock ${lockFile} can't be made (${error}).`;
	const file = shellQuote(lockFile);
	if (holder === undefined) {
		return `another gh-broker process may hold the lock on ${what}, but ${file} can't be judged just now. If this goes on, root stops the broker and every gh-broker command (suspended ones too), then removes it and any "*.lock.stale-*" beside it.`;
	}
	return `another gh-broker process (${holder}) holds the lock on ${what}. If this goes on, root checks "ps -p ${holder} -o args=": a gh-broker process is continued if suspended, then let finish or ended (the broker: "sudo systemctl restart gh-broker"); for anything else root removes the lock, right after "readlink ${file}" still starts with "${holder}:".`;
}

/** Before a rename: a writer whose lock was removed must not write over the next holder. Without a lock it says nothing. */
export function requireLock(lock: LockHandle | undefined, what: string, note = ""): void {
	if (lock && !lock.still()) throw new Error(`the lock on ${what} was lost${note}`);
}

/** A failed file call's code and text, without the call and the two paths Node appends. */
function reason({ message, syscall }: NodeJS.ErrnoException): string {
	const at = syscall === undefined ? -1 : message.indexOf(`, ${syscall} `);
	return at < 0 ? message : message.slice(0, at);
}

/**
 * Run `work` with `<path>.lock` held, waiting up to `wait` ms for another holder. Returns
 * `busy` when a live holder kept it that long; the caller decides what that means. A lock that
 * made this process wait in vain is tried once without waiting the next time it is seen, so a
 * queue of calls doesn't stop the caller for `wait` ms each. When no lock can be made it returns
 * `busy` with the `error` at once.
 */
export function withLock<T>(path: string, wait: number, work: (lock: LockHandle) => T): LockResult<T> {
	const file = `${path}.lock`;
	const mine = ownTarget();
	// The wait runs on the monotonic clock; only the age of an entry that names no process is wall-clock time.
	const deadline = performance.now() + wait;
	/** The failed call, when no lock can be made. */
	let cant: NodeJS.ErrnoException | undefined;
	/** Where the holder seen last has its lock. */
	let named = file;
	for (let tries = 0; ; tries++) {
		// Never go on without the lock beside a holder that was seen: refuse after the last try.
		if (tries > MAX_TRIES) return { busy: true, holder: undefined, lockFile: named };
		let made = true;
		try {
			symlinkSync(mine, file);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
				cant = err as NodeJS.ErrnoException;
				break;
			}
			made = false;
		}
		const searched = movedAside(file, mine);
		/** Why the folder couldn't be listed: whether somebody holds a moved lock isn't known. */
		const unlisted = typeof searched === "object" && "unlisted" in searched ? searched.unlisted : undefined;
		const other = typeof searched === "object" && "unlisted" in searched ? "unread" : searched;
		if (made && other === undefined) {
			// Looked at after the search: an earlier version can still remove this lock (see the header).
			if (!holds(file, mine)) {
				release(file, mine); // it can still be there, moved aside, when the folder couldn't be listed
				continue;
			}
			gaveUp.delete(file);
			break;
		}
		if (made) release(file, mine);
		const seen = other ?? look(file);
		if (seen === "unread") {
			// Nobody can be named: there may be a holder, or none.
			const late = performance.now() >= deadline;
			if (unlisted && (late || UNLISTABLE.has(unlisted.code ?? ""))) {
				const error = `${reason(unlisted)}, listing ${dirname(file)}`;
				return { busy: true, holder: undefined, lockFile: file, error };
			}
			if (late) return { busy: true, holder: undefined, lockFile: file };
			sleep(POLL_MS);
			continue;
		}
		named = typeof other === "object" ? other.at : file;
		if (!seen) continue;
		if (stale(seen, mine)) {
			cant = takeOver(file, seen);
			if (cant) break;
			continue;
		}
		const id = seen.target ?? `${seen.link}:${seen.mtime}`;
		if (gaveUp.get(file) === id || performance.now() >= deadline) {
			gaveUp.set(file, id);
			return { busy: true, holder: holderOf(seen.target), lockFile: named };
		}
		sleep(POLL_MS);
	}
	// The one way out for a caller that can have no lock.
	if (cant) return { busy: true, holder: undefined, lockFile: file, error: reason(cant) };
	try {
		return { busy: false, value: work({ held: true, still: () => holds(file, mine) }) };
	} finally {
		release(file, mine);
	}
}

/** Makes the mark `name` in `folder`. The returned function removes it, and needs no lock. */
export function mark(folder: string, name: string): () => void {
	for (const left of unremoved) if (discard(left)) unremoved.delete(left);
	const file = join(folder, name);
	const target = ownTarget();
	symlinkSync(target, file);
	marked.add(target);
	return () => {
		marked.delete(target);
		if (!discard(file)) unremoved.add(file);
	};
}

/**
 * Whether a mark counts: one of this process's own that it still needs, or one of a process that may be running. A link
 * and its target are made in one step, so an entry that names no process isn't a mark of ours: the lock's rule for
 * such an entry holds.
 */
function counts(seen: Seen): boolean {
	return (seen.target !== undefined && marked.has(seen.target)) || !stale(seen, "");
}

/** Every entry of a folder of marks that is still there. */
function entries(folder: string): { file: string; seen: Seen | "unread" }[] {
	return readdirSync(folder).flatMap((name) => {
		const file = join(folder, name);
		const seen = look(file);
		return seen === undefined ? [] : [{ file, seen }];
	});
}

/** The marks that count. Throws when the folder can't be listed, or an entry can't be looked at: nothing is guessed. */
export function marks(folder: string): { file: string; holder: number | undefined }[] {
	return entries(folder).flatMap(({ file, seen }) => {
		if (seen === "unread") throw new Error(`${file} can't be looked at`);
		return counts(seen) ? [{ file, holder: holderOf(seen.target) }] : [];
	});
}

/** Removes the marks that count no more. What names no process is not a mark, and stays. */
export function dropDeadMarks(folder: string): void {
	for (const { file, seen } of entries(folder))
		if (seen !== "unread" && holderOf(seen.target) !== undefined && !counts(seen)) discard(file);
}
