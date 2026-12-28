/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/store.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:21:33-08:00 (1796192493)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub store (design #291 §3a): scrub-state.json next to the OTP state, plus the
 * archive folder beside it. The folder is 0700 and the file 0600. Every write is atomic —
 * a temp file in the same directory, fsync, rename, then fsync of the directory — and the
 * one store mutex is held across it: a check-decrement-write section runs to completion
 * before the next one starts, and the write inside is synchronous, so a durable state is
 * on disk before any upstream call the mutex was held for.
 *
 * A corrupt store fails closed for scrub only: read() reports it and the dispatcher
 * refuses every action, naming `sudo gh-broker scrub reset` as the fix. The store itself
 * never rewrites the file (the CLI's reset moves it aside and import brings it back), so
 * tampering can't unlock anything and a broken file survives until the operator acts.
 */

import { chmodSync, chownSync, mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { SCRUB_DEFAULTS } from "../core/config.ts";
import { appendManualLine, manualEntry } from "../append-owned.ts";
import { statSignature, warnOnce, writeFileAtomic } from "../write-all.ts";
import { isThere, listIfThere } from "../cli/exists.ts";
import {
	effectiveNow,
	emptyScrubState,
	parseScrubState,
	type Place,
	type ArchiveIdentity,
	type ArchivedIssue,
	type ChainArchive,
	type ChainRecord,
	type ManualEntry,
	type ScrubRecord,
	type ScrubState
} from "./types.ts";
import { issuesInHolding, strandedChain } from "./reservations.ts";
import { errnoCode, errMessage, isChainArchive } from "./narrow.ts";
import { dropDeadMarks, heldText, mark, marks, requireLock, withLock, type LockHandle, type LockResult } from "../lock.ts";
import { dropUnusedWords, scrubKey } from "./words-store.ts";
import { DAY_MS, deleteWentUnanswered } from "./unanswered.ts";

/** The archive folder's name, inside the store's directory (design #291 §3a). */
export const ARCHIVE_DIR = "archive";
/** The folder of the marks of running calls (#555), inside the store's directory. */
export const RUNNING_DIR = "running";

/** The calls the broker on this state is running, for a root command. Throws when that can't be told. */
export const runningCalls = (statePath: string): ReturnType<typeof marks> => marks(join(dirname(statePath), RUNNING_DIR));
/** How long the daemon waits for the state's lock: longer would hold up its other calls. */
const LOCK_WAIT = 500;

/** The retention window for finished and aborted chains (design #291 §3a Retention: "Finished chains and their archives are kept 30 days"). */
export const SCRUB_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** A chain that sent a DELETE nobody settled keeps its record and archive longer: GitHub can restore a deleted repo for 90 days. */
export const SCRUB_LATE_DELETE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * The last moment a chain's record and archive are kept. Infinity for a chain that isn't over, and for an aborted one
 * whose issues are still in holding (it is the only record of them, design #291 §4b) or that a retire stranded.
 */
function keptUntil(c: ChainRecord): number {
	const stamp = c.phase === "finished" ? c.finishedAt : c.phase === "aborted" ? c.abortedAt : null;
	// Kept for good: issues still in holding are on record nowhere else, and a stranded chain's snapshot is the only copy of the settings.
	// So is one whose repo the scrub made private, until a new scrub has taken the note over.
	const noted =
		c.phase === "aborted" && (c.private?.asked !== undefined || c.private?.kept !== undefined) && c.private.passed === undefined;
	const kept = (c.phase === "aborted" && issuesInHolding(c).length > 0) || noted || strandedChain(c);
	const at = stamp === null || kept ? NaN : Date.parse(stamp);
	const window = deleteWentUnanswered(c) ? SCRUB_LATE_DELETE_RETENTION_MS : SCRUB_RETENTION_MS;
	return Number.isFinite(at) ? at + window : Infinity;
}

/** The day the sweep deletes a chain's archive and what to say about it. Undefined for a chain that is kept. */
export function archiveNotice(c: ChainRecord): { until: string; text: string } | undefined {
	const last = keptUntil(c);
	if (last === Infinity) return undefined;
	const until = new Date(last).toISOString().slice(0, 10);
	return {
		until,
		text: `The archive, if there is one, is deleted on ${until} (UTC). Copy it first if you need it: sudo gh-broker scrub show-archive ${c.oldName}.`
	};
}

/** What a read returns: the state, or a marker that the file is unusable. */
export type StoreRead = { ok: true; state: ScrubState } | { ok: false; since: string; busy?: string; gone?: string };

/** The words for a file that couldn't be read this time, which says nothing about what is in it. */
export const busyReading = (code: string): string => `its state file could not be read just now (${code})`;

/** Why a state that can't be used can't be: for the brackets of a message about a save that wasn't made. */
export const unreadReason = (read: { busy?: string; gone?: string }): string =>
	read.gone ?? (read.busy !== undefined ? busyReading(read.busy) : "the state file is unreadable");

/** The name a store file gets when it is moved aside. */
export const asidePath = (path: string, now: number): string => `${path}.${new Date(now).toISOString().replace(/[:.]/g, "-")}.bak`;

/** A name {@link asidePath} makes, by its end. */
const DATED = /\.\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.bak$/;

/**
 * The moved-aside files beside a store, newest last. Only the names {@link asidePath} makes say which is newest, so any
 * other `.bak` (a copy made by hand) is listed only when there is no such name. Throws when the folder can't be listed.
 */
export function asideFiles(path: string): string[] {
	const names = listIfThere(dirname(path)).filter((n) => n.startsWith(`${basename(path)}.`) && n.endsWith(".bak"));
	const dated = names.filter((n) => DATED.test(n));
	return (dated.length > 0 ? dated : names).sort().map((n) => join(dirname(path), n));
}

/** How root repairs a recorded time that is wrong. */
export const clockHint = (path: string): string =>
	`If the clock is right and the recorded time is wrong, root repairs it with "sudo gh-broker scrub ${isThere(path) ? `import ${path}` : "reset"} --clock".`;

/**
 * How a store file stands: ok (parses), missing, corrupt (refused), or gone: there is no file, but it isn't a first
 * start either, and `why` says which.
 */
export type ScrubFileReading = { state: ScrubState } & (
	{ status: "ok" | "missing"; why?: undefined } | { status: "corrupt" | "gone"; why: string }
);

/** What a missing state file means. Only nothing beside it, or no folder yet, is a first start. */
function missingReading(path: string): ScrubFileReading {
	const state = emptyScrubState();
	let bak: string | undefined;
	let older: string | undefined;
	try {
		[bak, older] = asideFiles(path).reverse();
	} catch (err) {
		const code = errnoCode(err);
		if (code !== "EACCES" && code !== "EPERM") throw err;
		const why = `its state file is missing and the folder ${dirname(path)} can't be listed (${code}), so an earlier one can't be ruled out. The service user needs read and search permission on that folder`;
		return { status: "gone", state, why };
	}
	if (bak === undefined) return { status: "missing", state };
	// Made while the clock was ahead, a name stays the newest until that date; nothing shows the true order.
	const ahead = DATED.test(bak) && bak > asidePath(path, Date.now());
	const doubt = ahead ? ` (its name is ahead of the clock${older ? `; the one before it is ${older}` : ""})` : "";
	const why = `its state file is gone, but an earlier one is here: ${bak}${doubt}. Root runs "sudo gh-broker scrub import ${bak}" or "sudo gh-broker scrub reset" on the host`;
	return { status: "gone", state, why };
}

/**
 * Read a store file. A missing file is the empty state; an unparseable one is "corrupt" —
 * the daemon fails closed on it and only `scrub reset` rewrites it. A permission problem
 * reads the same way: the recovery is the same root command (reset moves the file aside
 * whatever its owner), so an unreadable file never surfaces as a bare EACCES.
 */
export function readScrubFile(path: string, read: (path: string, encoding: "utf8") => string = readFileSync): ScrubFileReading {
	let text: string;
	try {
		text = read(path, "utf8");
	} catch (err) {
		const code = errnoCode(err);
		if (code === "ENOENT") return missingReading(path);
		if (code === "EACCES" || code === "EPERM") return { status: "corrupt", state: emptyScrubState(), why: `not readable (${code})` };
		throw err;
	}
	const place: Place = {};
	let why = "not a state object";
	try {
		const state = parseScrubState(JSON.parse(text), place);
		if (state) return { status: "ok", state };
	} catch {
		why = "not JSON"; // the parser's own message quotes the file
	}
	return { status: "corrupt", state: emptyScrubState(), why: place.at ? `malformed at ${place.at}` : why };
}

/** Identity of one version of the file on disk; any change means re-read. */
function signature(path: string): string {
	try {
		const st = statSync(path);
		return statSignature(st);
	} catch (err) {
		const code = errnoCode(err);
		if (code === "ENOENT") return "missing";
		return `error:${code ?? "unknown"}`;
	}
}

/**
 * Ensure the scrub store's folders: the archive folder (always the store's own) at mode
 * 0700, and the store file's folder — but only when this call CREATES it, and only then
 * mode/owned by us. A folder that already exists may hold other files (the OTP state, or,
 * with a custom otp.statePath, the config and secrets), and the scrub store must never
 * change another folder's mode or owner. `owner` hands the folders it touches to the
 * service user — the CLI runs as root, and without the chown a first reset would leave
 * them root-owned, so the daemon's own ensure would throw EPERM at every start. The
 * daemon (the service user) omits it.
 */
export function ensureStoreDirs(path: string, owner?: { uid: number; gid: number }): void {
	const dir = dirname(path);
	// Only a folder that doesn't exist counts as this call's own: one that can't be looked at stops here, unchanged.
	const dedicated = !isThere(dir);
	mkdirSync(dir, { recursive: true });
	if (dedicated) chmodSync(dir, 0o700);
	mkdirSync(join(dir, ARCHIVE_DIR), { recursive: true });
	chmodSync(join(dir, ARCHIVE_DIR), 0o700);
	if (owner) {
		if (dedicated) chownSync(dir, owner.uid, owner.gid);
		chownSync(join(dir, ARCHIVE_DIR), owner.uid, owner.gid);
	}
}

/** The locks this process holds, so a step taken under one doesn't wait for its own. */
const held = new Map<string, LockHandle>();

/** A save refused with nothing written because of another writer: worth one more try. */
class SaveRefused extends Error {}
export const saveRefused = (err: unknown): boolean => err instanceof SaveRefused || (err instanceof Error && saveRefused(err.cause));
/** The refusal for a read that failed. A file that is gone for a moment is another writer's doing (`reset`, `import`). */
export const unreadRefusal = <E extends Error>(read: { busy?: string; gone?: string }, err: E): E =>
	read.gone !== undefined || read.busy === "ENOENT" ? Object.assign(err, { cause: new SaveRefused() }) : err;

/** A lock the work didn't get: somebody may hold it, or none can be made. */
export type LockRefusal = Extract<LockResult<never>, { busy: true }>;

/**
 * Runs `work` with the state file's lock held: no other writer gets between its look at the file and its rename (#396).
 * Without the lock `work` doesn't run. `refused` words that for the caller; the default says only that nothing was
 * saved, since the broker may already have done the work on GitHub.
 */
export function lockedState<T>(
	path: string,
	wait: number,
	work: (lock: LockHandle) => T,
	refused = (r: LockRefusal): Error => {
		const why = `the scrub state could not be saved: ${heldText(path, r.holder, r.lockFile, r.error)}`;
		// Only a held lock is another writer's doing; one that can't be made is not.
		return r.error === undefined ? new SaveRefused(why) : new Error(why);
	}
): T {
	const mine = held.get(path);
	if (mine) return work(mine);
	const r = withLock(path, wait, (lock) => {
		held.set(path, lock);
		try {
			return work(lock);
		} finally {
			held.delete(path);
		}
	});
	if (r.busy) throw refused(r);
	return r.value;
}

export class ScrubStore {
	readonly path: string;
	readonly archiveDir: string;
	private readonly runningDir: string;
	/** Why the folder of the marks could not be made ready, if it could not. */
	readonly runningProblem: string | undefined;
	private readonly now: () => number;
	/** The cooldown a freshly created store starts with (design #291 §3b). */
	private readonly cooldownSeconds: number;
	private sig: string | undefined;
	private cached: StoreRead | undefined;
	/** The highest wall time this process has seen, from its own writes and every file it read. */
	private highWater = 0;
	/** The last repair of the recorded time this process has read. */
	private clockSet: number | undefined;
	/** When this process first found no state file: the fresh state's cooldown starts then. */
	private born: number | undefined;
	/** The reason the log last gave for a gone file, so it says it once. */
	private toldGone: string | undefined;
	/** The one store mutex: sections run strictly in order, and a section's write is synchronous. */
	private chain: Promise<unknown> = Promise.resolve();
	/** The manual.md lines that are in the state file and not yet removed from it. */
	private entries: ManualEntry[] = [];
	/** The section running now: the lines queued inside it go out with its next state write. */
	private readonly section = new AsyncLocalStorage<{ lines: ManualEntry[] }>();
	/** Lines whose own save was refused: kept in memory, saved by the next flush. */
	private waiting: ManualEntry[] = [];
	/** Ids that are in manual.md and not yet out of the state; the next state write removes them. */
	private readonly appended = new Set<string>();
	/** The wait after a failed append, doubled each time up to an hour, and when the next try is due. */
	private appendWait = 0;
	private retryAt = 0;
	/** Whether the log already says that the state file can't be read. */
	private toldBusy = false;

	constructor(path: string, now: () => number = Date.now, cooldownSeconds: number = SCRUB_DEFAULTS.cooldownSeconds) {
		this.path = path;
		this.archiveDir = join(dirname(path), ARCHIVE_DIR);
		this.now = now;
		this.cooldownSeconds = cooldownSeconds;
		ensureStoreDirs(path);
		// Only the daemon builds a store, so only it makes this folder: a root command that finds none has met an older
		// broker, whose running calls nobody sees.
		this.runningDir = join(dirname(path), RUNNING_DIR);
		// Kept, not thrown: a state folder that can't be written is told by the start's first write, in that write's words.
		// The start then keeps scrub off for this.
		try {
			mkdirSync(this.runningDir, { recursive: true });
			chmodSync(this.runningDir, 0o700);
			dropDeadMarks(this.runningDir);
		} catch (err) {
			this.runningProblem = errMessage(err);
		}
		// The compare-and-swap baseline: the file as it stood when this store was built.
		this.sig = signature(path);
	}

	/** The current state, re-read from disk only when the file changed. */
	read(): StoreRead {
		const sig = signature(this.path);
		// A missing file is looked at every time: an earlier one may have turned up beside it.
		if (this.cached && sig === this.sig && sig !== "missing") return this.cached;
		this.sig = sig;
		const read = this.load(sig);
		this.cached = read;
		// Not remembered: the next call reads again, and nothing is written over a file that wasn't read.
		if (!read.ok && (read.busy !== undefined || read.gone !== undefined)) this.cached = this.sig = undefined;
		return read;
	}

	/** A read that failed this time. The log says it once, until a read works again. */
	private busy(code: string): StoreRead {
		if (!this.toldBusy)
			console.error(`gh-broker: scrub state file ${this.path} could not be read (${code}); scrub calls are refused while it can't be`);
		this.toldBusy = true;
		return { ok: false, since: new Date(this.now()).toISOString(), busy: code };
	}

	private load(sig: string): StoreRead {
		let reading: ScrubFileReading;
		try {
			reading = readScrubFile(this.path);
		} catch (err) {
			return this.busy(errnoCode(err) ?? errMessage(err));
		}
		if (reading.status === "missing") {
			// Gone since the look above: moved aside just now. The next read sees what is there then.
			if (sig !== "missing") return this.busy("ENOENT");
			this.toldBusy = false;
			// A fresh store starts its cooldown at creation (design #291 §3b): it is recorded
			// here and persisted by the first write, so no reservation can start inside it.
			const now = (this.born ??= this.now());
			return { ok: true, state: { ...emptyScrubState(now), cooldownUntilMs: now + this.cooldownSeconds * 1000 } };
		}
		this.born = undefined;
		this.toldBusy = false;
		if (reading.status === "gone") {
			if (this.toldGone !== reading.why) console.error(`gh-broker: scrub calls are refused: ${reading.why}`);
			this.toldGone = reading.why;
			return { ok: false, since: new Date(this.now()).toISOString(), gone: reading.why };
		}
		this.toldGone = undefined;
		const { state, why } = reading;
		if (reading.status === "ok") {
			// A repair is taken over even when it is earlier than what this process has seen.
			const repaired = state.clockSet !== undefined && state.clockSet !== this.clockSet;
			this.highWater = repaired ? state.clockFloorMs : Math.max(this.highWater, state.clockFloorMs);
			this.clockSet = state.clockSet ?? this.clockSet;
			this.entries = state.manual ?? [];
			return { ok: true, state };
		}
		const since = new Date(this.now()).toISOString();
		// Scrub-only fail closed (design #291 §3a): name the fix, never rewrite the file here.
		console.error(
			`gh-broker: scrub state file ${this.path} is unreadable or corrupt (${why}); failing closed: every scrub action is refused until "sudo gh-broker scrub reset" moves it aside ("sudo gh-broker scrub import" brings it back)`
		);
		return { ok: false, since };
	}

	/**
	 * Run `fn` under the store mutex. Every read-modify-write the dispatcher does — check,
	 * decrement, durable write — runs inside one of these, and the write inside is
	 * synchronous, so the mutex is held across it (design #291 §3). Sections are serialized
	 * across awaits; a section that throws doesn't wedge the mutex.
	 */
	run<T>(fn: () => T | Promise<T>): Promise<T> {
		const body = (): Promise<T> =>
			this.section.run({ lines: [] }, async () => {
				const mine = this.section.getStore()?.lines ?? [];
				let result: T;
				try {
					result = await fn();
				} catch (err) {
					// The lines belong to a change that wasn't saved: they are dropped, and their text is logged.
					if (mine.length > 0) this.logLines("dropped with the change that was not saved", mine.splice(0));
					throw err;
				}
				// A section that queued lines and never wrote: they are saved on their own.
				if (mine.length > 0) this.save(mine.splice(0));
				return result;
			});
		const next = this.chain.then(body, body);
		this.chain = next.catch(() => {});
		return next;
	}

	/** Runs `work` with the state's lock held, as lockedState does, with the daemon's wait. */
	locked<T>(work: (lock: LockHandle) => T, refused?: (r: LockRefusal) => Error): T {
		return lockedState(this.path, LOCK_WAIT, work, refused);
	}

	/** Marks a call as running, for other processes to see. The returned function removes the mark. */
	markRunning(): () => void {
		return mark(this.runningDir, randomBytes(8).toString("hex"));
	}

	/**
	 * Persist `state` atomically (0600), with the clock floor advanced to the highest wall
	 * time seen. On success the cache holds the new state; on failure the error is thrown,
	 * so the caller can refuse anything that depended on the write having landed.
	 *
	 * The write is a compare-and-swap: the file this store last read is the only thing it
	 * may replace. A CLI `scrub reset`/`import` that landed since the read is never
	 * clobbered — the write refuses, and the cache is dropped, so the next read serves the
	 * file that is actually there (the service re-reads at the start of every section).
	 */
	write(state: ScrubState, lines?: ManualEntry[], before?: () => void): void {
		const own = lines === undefined;
		const mine = lines ?? this.section.getStore()?.lines.splice(0) ?? [];
		try {
			this.locked((lock) => {
				// A file the new state names is written under the same lock, so no clean-up comes between the two.
				before?.();
				this.writeState(state, mine, lock);
			});
		} catch (err) {
			// The section's own lines go with a refused write; their text is logged. Lines handed in are the caller's to keep.
			if (own) this.logLines("dropped with the write that was refused", mine);
			throw err;
		}
	}

	private writeState(state: ScrubState, lines: ManualEntry[], lock: LockHandle): void {
		this.requireUnchanged();
		// The state as it stood before this write: a failed write restores it, so no unsaved
		// state is ever visible through read() (the file is unchanged — the rename either
		// landed, or nothing else moved).
		const previous = this.cached;
		// The floor never goes back: the highest wall time this process has seen (from its own
		// writes and every file it read) is what the file carries forward (design #291 §3a).
		const floor = Math.max(state.clockFloorMs, this.highWater, this.now());
		this.highWater = floor;
		// The queue is the store's own: a section that read the state before a line was queued
		// would otherwise write it away.
		const manual = [...this.entries.filter((e) => !this.appended.has(e.id)), ...lines];
		const stamped: ScrubState = { ...state, clockFloorMs: floor };
		if (manual.length > 0) stamped.manual = manual;
		else delete stamped.manual;
		this.cached = { ok: true, state: stamped };
		const text = `${JSON.stringify(stamped, null, "\t")}\n`;
		let written: string;
		try {
			written = writeFileAtomic(
				this.path,
				text,
				{},
				{
					syncDir: true,
					warn: warnOnce,
					beforeRename: () => {
						requireLock(lock, this.path);
						this.requireUnchanged();
					}
				}
			);
		} catch (err) {
			// The old signature stays: a file that landed during the write is read again, never written over.
			this.cached = previous;
			throw new Error(`scrub state could not be saved to ${this.path}: ${errMessage(err)}`, { cause: err });
		}
		this.sig = written;
		this.entries = manual;
		this.appended.clear(); // the ones in manual.md are out of the state now
		dropUnusedWords(this.path, stamped);
	}

	/** Removes word lists nothing names any more: at the start, for what a crash left. */
	dropUnusedWords(): void {
		try {
			this.locked(() => {
				const read = this.read();
				if (read.ok) dropUnusedWords(this.path, read.state);
			});
		} catch (err) {
			console.error(`gh-broker: old word lists were not removed (${errnoCode(err) ?? "the state file is busy"})`);
		}
	}

	/** A reset or import that landed since the last read is never written over. */
	private requireUnchanged(): void {
		if (signature(this.path) === this.sig) return;
		this.cached = undefined;
		throw new SaveRefused(`scrub state at ${this.path} changed since it was last read (a reset or import landed), so nothing was saved`);
	}

	/**
	 * Queues a line for manual.md. Inside a section it goes out with that section's next state
	 * write, so a refused write takes only its own lines with it; a section that ends without a
	 * write saves them on its own, and one that throws drops them. Outside a section it is saved
	 * at once. Never throws.
	 */
	queue(line: string): void {
		const entry = { id: randomBytes(8).toString("hex"), line };
		const section = this.section.getStore();
		if (section) section.lines.push(entry);
		else this.save([entry]);
	}

	/** {@link queue}, unless the line is already waiting or in manual.md: for a line a repeated call would write again. */
	queueOnce(line: string): void {
		const queued = [...this.entries, ...this.waiting, ...(this.section.getStore()?.lines ?? [])];
		if (queued.some((e) => e.line === line)) return;
		try {
			if (readFileSync(join(dirname(this.path), "manual.md"), "utf8").includes(manualEntry(line))) return;
		} catch (err) {
			// No manual.md yet, or one that can't be read: the line is queued, and the second case is said.
			if (errnoCode(err) !== "ENOENT") warnOnce(`manual.md couldn't be read (${errMessage(err)}), so a line may be in it twice`);
		}
		this.queue(line);
	}

	/**
	 * Saves lines, and the lines still waiting, in a state write made right after a fresh read,
	 * so nothing another writer saved is replaced by an older copy. When the save is refused the
	 * lines are logged and kept for the next flush. Never throws.
	 */
	private save(lines: ManualEntry[]): void {
		const all = [...this.waiting, ...lines];
		this.waiting = [];
		try {
			const read = this.read();
			if (!read.ok) throw new Error(unreadReason(read));
			this.write(read.state, all);
		} catch (err) {
			this.logLines(`not saved (${errMessage(err)}); kept for the next flush`, lines);
			if (lines.length === 0)
				console.error(`gh-broker: the manual queue could not be saved (${errMessage(err)}); tried again at the next flush`);
			this.waiting = all;
		}
	}

	private logLines(why: string, lines: ManualEntry[]): void {
		for (const e of lines) console.error(`gh-broker: the manual entry could not be written, ${why}: ${e.line}`);
	}

	/**
	 * Appends the queued lines to manual.md, syncs the file, and takes them out of the state.
	 * Runs under the store's lock. The file is only ever appended to, so a line is in it at least
	 * once; a failure repeats after a growing wait (a minute up to an hour). A line already
	 * appended whose removal failed is only removed again by a later write. Never throws.
	 */
	flush(): Promise<void> {
		return this.run(() => {
			const read = this.read();
			const todo = [...this.entries, ...this.waiting].filter((e) => !this.appended.has(e.id));
			if (todo.length > 0 && this.now() >= this.retryAt) {
				try {
					appendManualLine(
						this.path,
						todo.map((e) => e.line)
					);
					for (const e of this.entries) if (todo.includes(e)) this.appended.add(e.id);
					this.waiting = this.waiting.filter((e) => !todo.includes(e));
					this.appendWait = 0;
				} catch (err) {
					console.error(`gh-broker: the manual entry could not be written (${errMessage(err)})`);
					this.appendWait = Math.min(Math.max(this.appendWait * 2, 60_000), 3_600_000);
					this.retryAt = this.now() + this.appendWait;
				}
			}
			if (read.ok && (this.appended.size > 0 || this.waiting.length > 0)) this.save([]);
		});
	}

	/** The effective now for expiry and cooldown checks: the larger of the floor and now. */
	effectiveNow(state: ScrubState): number {
		return effectiveNow(state, this.now());
	}

	/** An archive's path beside the store. With an identity it is the scrub's own file
	 * (scrub-<hash of the scrub id>-<old repo id>.json). Without one it is the old name-keyed
	 * file (<encoded chain>.json), which exists only for listing and pruning files an older
	 * version wrote: nothing writes it any more and nothing counts it as proof. */
	archivePath(chainName: string, identity?: ArchiveIdentity): string {
		return join(this.archiveDir, archiveFileName(chainName, identity));
	}

	/**
	 * Append one archived issue to the chain's archive file (design #291 §4c, holding_delete):
	 * a read-modify-write over the whole file, 0600, atomic like the store's own write.
	 * Runs under the store mutex (the caller's section), so two holding_deletes of one
	 * chain cannot interleave.
	 */
	appendArchive(chainName: string, issue: ArchivedIssue, identity: ArchiveIdentity): void {
		const path = this.archivePath(chainName, identity);
		// The archive is the only copy of deleted issues: a file that exists but cannot be
		// read is a failure (like readArchive), never silently replaced. Only a missing
		// file starts a fresh archive.
		let archive: ChainArchive = { version: 2, chain: chainName, scrubId: identity.scrubId, oldId: identity.oldId, issues: [] };
		try {
			const raw = readFileSync(path, "utf8");
			const parsed: unknown = JSON.parse(raw);
			if (!isChainArchive(parsed) || !archiveMatches(parsed, identity)) throw new Error("not this scrub's archive file");
			archive = parsed;
		} catch (err) {
			if (errnoCode(err) !== "ENOENT") throw new Error(`the chain's archive at ${path} is unreadable: ${errMessage(err)}`, { cause: err });
		}
		// A scrub's archive keys its entries by the original's node id.
		archive.issues = [...archive.issues.filter((i) => i.nodeId !== issue.nodeId), issue];
		const text = `${JSON.stringify(archive, null, "\t")}\n`;
		try {
			// The temp file is read back before it replaces the good archive: it must be exactly the text just
			// written (older entries may be the only copy), or the good file stays and the delete never runs.
			writeFileAtomic(path, text, {}, { syncDir: "must", beforeRename: (tmp) => this.verifyArchive(tmp, text) });
			// And once more from its final place, since the delete of the original follows.
			this.verifyArchive(path, text);
		} catch (err) {
			throw new Error(`the chain's archive could not be saved to ${path}: ${errMessage(err)}`, { cause: err });
		}
	}

	/** Read an archive file back from disk and require it to be exactly the text just written. */
	private verifyArchive(path: string, text: string): void {
		if (readFileSync(path, "utf8") !== text) throw new Error("the archive read back from disk is not what was written");
	}

	/**
	 * The scrub's archive for this chain, or undefined when there is none. A corrupt archive is
	 * an error, and so is a file naming another scrub or old repo id. The old name-keyed file is
	 * never read here: it is not proof for any scrub.
	 */
	readArchive(chainName: string, identity: ArchiveIdentity): ChainArchive | undefined {
		try {
			return parseArchive(readFileSync(this.archivePath(chainName, identity), "utf8"), identity);
		} catch (err) {
			if (errnoCode(err) === "ENOENT") return undefined;
			throw new Error(`the chain's archive at ${this.archivePath(chainName, identity)} is unreadable: ${errMessage(err)}`, { cause: err });
		}
	}

	/**
	 * Prune the chains past the retention window (design #291 §3a Retention: finished
	 * chains and their archives are kept 30 days): a `finished` chain ages from
	 * `finishedAt`, an `aborted` one from `abortedAt`, both measured against the store's
	 * effective now (the clock floor included). The chain record and its archive file go
	 * together; an unfinished chain, and a terminal one whose stamp is missing or
	 * unparseable (a hand-edited store), are kept — nothing is pruned on a guess. Runs
	 * under the store mutex and writes only when something was pruned; the archives are
	 * unlinked only after that write landed, so a failed write never orphans a kept
	 * chain's archive. Returns what went, for the audit; `days` is set for a chain that was kept longer than usual.
	 */
	async prune(): Promise<Array<{ scrubId: string; chain: string; days?: number }>> {
		return this.run(() => {
			const read = this.read();
			if (!read.ok) return [];
			const now = effectiveNow(read.state, this.now());
			const pruned: Array<{ scrubId: string; chain: string; days?: number }> = [];
			const archives: Array<{ name: string; identity: ArchiveIdentity }> = [];
			const scrubs: Record<string, ScrubRecord> = {};
			let changed = false;
			for (const [id, scrub] of Object.entries(read.state.scrubs)) {
				const kept = scrub.chains.filter((c) => {
					if (now <= keptUntil(c)) return true;
					pruned.push({
						scrubId: id,
						chain: c.oldName,
						...(deleteWentUnanswered(c) ? { days: SCRUB_LATE_DELETE_RETENTION_MS / DAY_MS } : {})
					});
					archives.push({ name: c.oldName, identity: { scrubId: id, oldId: c.oldId } });
					return false;
				});
				if (kept.length !== scrub.chains.length) {
					changed = true;
					scrubs[id] = { ...scrub, chains: kept };
				} else {
					scrubs[id] = scrub;
				}
			}
			if (changed) this.write({ ...read.state, scrubs });
			// A scrub's archive is unlinked only when no chain left in the state has its scrub id
			// and old repo id (see below). An old name-keyed file, which several scrubs of one repo
			// name may have shared, is unlinked only when no chain left in the state carries the name
			// (round-3 item 6): a later cycle's live chain must not lose it to the pruned cycle's sweep.
			for (const { name, identity } of archives) {
				// The pruned chain's own archive goes, unless a chain still in the state has the same
				// scrub id and old repo id (a chain retired before its delete, then opened again under
				// the same scrub): that chain writes to the same file.
				const shared = (scrubs[identity.scrubId]?.chains ?? []).some((c) => c.oldId === identity.oldId);
				if (!shared) this.removeArchive(name, identity);
				// The old name-keyed file may be shared with a later cycle's live chain: it goes only
				// when no chain left in the state carries the name.
				const taken = Object.values(scrubs).some((s) => s.chains.some((c) => c.oldName.toLowerCase() === name.toLowerCase()));
				if (taken) continue;
				this.removeArchive(name);
			}
			return pruned;
		});
	}

	/** Remove a pruned chain's archive file. Best-effort: a missing file is fine; anything
	 * else is logged — the archive's loss is bounded by the retention window either way. */
	private removeArchive(chainName: string, identity?: ArchiveIdentity): void {
		try {
			unlinkSync(this.archivePath(chainName, identity));
		} catch (err) {
			if (errnoCode(err) !== "ENOENT")
				console.error(
					`gh-broker: the pruned chain's archive at ${this.archivePath(chainName, identity)} could not be removed (${errMessage(err)})`
				);
		}
	}
}

/**
 * An archive file's name. A scrub's archive (given an identity) is named by the scrub id
 * (hashed, so no id can reach the filesystem or look like a repo name's encoded file) and the
 * old repo id. The old name-keyed file is the encoded repo name; a repo name always encodes to
 * a name with "%2F", which a scrub's file never has, so the two never share a file.
 */
export function archiveFileName(chainName: string, identity?: ArchiveIdentity): string {
	if (identity === undefined) return `${encodeURIComponent(chainName)}.json`;
	return `scrub-${scrubKey(identity.scrubId)}-${identity.oldId}.json`;
}

/** A scrub's archive from its file's text; anything else in the file is an error. */
export function parseArchive(text: string, identity: ArchiveIdentity): ChainArchive {
	const parsed: unknown = JSON.parse(text);
	if (!isChainArchive(parsed) || !archiveMatches(parsed, identity)) throw new Error("not this scrub's archive file");
	return parsed;
}

/** Whether an archive holds the original with this node id. */
export function archiveHolds(archive: ChainArchive | undefined, node: string): boolean {
	// An entry made for a move back was never proof that the original was deleted.
	return archive?.issues.some((i) => i.nodeId === node && i.movedBack !== true) ?? false;
}

/** Whether an archive file is the scrub's own: version 2, same scrub id and old repo id. */
function archiveMatches(archive: ChainArchive, identity: ArchiveIdentity): boolean {
	return archive.version === 2 && archive.scrubId === identity.scrubId && archive.oldId === identity.oldId;
}
