/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/write-all.ts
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
 * The one place a whole buffer is written to an open file. `writeSync` may write fewer bytes
 * than asked and return the count (a nearly full disk, a signal); ignoring it renames a
 * cut-off file over a good one. This loops until every byte is out and throws when a write
 * makes no progress, so a caller's temp-file cleanup runs and the good file stays in place.
 * `write` is injectable for tests.
 */

import { randomBytes } from "node:crypto";
import {
	closeSync,
	constants,
	fchmodSync,
	fchownSync,
	fsyncSync,
	lstatSync,
	openSync,
	readdirSync,
	readlinkSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** The shape of `fs.writeSync` this helper uses: the descriptor, the buffer, offset and length. */
export type WriteFn = (fd: number, buffer: Uint8Array, offset: number, length: number) => number;

/** Write all of `data` (a string is UTF-8 encoded) to `fd`, or throw. */
export function writeAllSync(fd: number, data: string | Uint8Array, write: WriteFn = writeSync): void {
	const buffer = typeof data === "string" ? Buffer.from(data, "utf8") : data;
	let done = 0;
	while (done < buffer.length) {
		const count = write(fd, buffer, done, buffer.length - done);
		if (!Number.isInteger(count) || count <= 0) {
			throw new Error(`a write made no progress after ${done} of ${buffer.length} bytes`);
		}
		done += count;
	}
}

/** Injectable effects of {@link writeFileAtomic}. */
export interface AtomicWriteIo {
	fchown?: (fd: number, uid: number, gid: number) => void;
	random?: (size: number) => Buffer;
	beforeRename?: () => void;
	/**
	 * fsync the containing folder after the rename, so the rename itself is durable —
	 * temp → fsync → rename → fsync the folder, the same discipline the stores use.
	 * Default false (the OTP state file's writer keeps today's shape).
	 */
	syncDir?: boolean;
	/** Where a failed folder sync is reported (default: stderr). The file is written either way. */
	warn?: (message: string) => void;
}

/**
 * Write a file atomically: a temp file in the same directory, fsync, rename; the given mode,
 * chowned to uid:gid when both are given. The directory can belong to someone else (an agent
 * user's home), so the temp file has a random name and is opened with O_EXCL|O_NOFOLLOW (never an
 * existing file or a planted symlink), and the mode and owner are set on the open descriptor, not
 * the path. The rename replaces a symlink at `path` rather than following it. `beforeRename`,
 * when given, runs just before the rename and can throw to abandon the write. Until the rename
 * the old file is untouched, and a failed write removes its temp file. `fchown` (it needs root)
 * and `random` are injectable for tests.
 */
export function writeFileAtomic(
	path: string,
	text: string,
	{ uid, gid, mode = 0o600 }: { uid?: number; gid?: number; mode?: number },
	{ fchown = fchownSync, random = randomBytes, beforeRename, syncDir = false, warn = (m) => console.error(m) }: AtomicWriteIo = {}
): void {
	const tmp = join(dirname(path), `.${basename(path)}.${random(8).toString("hex")}.tmp`);
	const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
	try {
		try {
			fchmodSync(fd, mode);
			if (uid !== undefined && gid !== undefined) fchown(fd, uid, gid);
			writeAllSync(fd, text);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		beforeRename?.();
		renameSync(tmp, path);
		if (syncDir) {
			const failed = syncDirSync(dirname(path));
			if (failed) warn(failed);
		}
	} catch (err) {
		rmSync(tmp, { force: true });
		throw err;
	}
}

/** fsync a file by path, so what was written to it is on disk before it is renamed or relied on. */
export function fsyncPath(path: string): void {
	const fd = openSync(path, "r");
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/**
 * fsync the directory so the rename itself is durable. Never throws: the file is already synced and
 * renamed into place. Returns the sentence to report when the folder can't be synced.
 */
export function syncDirSync(dir: string): string | undefined {
	try {
		const fd = openSync(dir, "r");
		try {
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		return undefined;
	} catch (err) {
		return `couldn't sync the folder ${dir} (${(err as NodeJS.ErrnoException).code ?? "error"}); the file is written but may not survive a power cut`;
	}
}

/** Rename, then sync the folder; a failed folder sync is reported (default: stderr) and the rename stands. */
export function renameSynced(from: string, to: string, warn: (message: string) => void = (m) => console.error(m)): void {
	renameSync(from, to);
	const failed = syncDirSync(dirname(to));
	if (failed) warn(failed);
}

/** Effects of {@link writeFileFollowingLink}. */
export interface FollowIo extends AtomicWriteIo {
	/** The user a link's folder must belong to. Root, except in tests. */
	trustedUid?: number;
}

const MAX_LINKS = 40;

/**
 * The file a write to `path` has to replace. A plain file or an absent path is `path` itself. A
 * symlink is followed to what it points to, so the link stays and no old copy is left at its
 * target. Each link on the way, chains included, must lie in a folder that belongs to
 * `trustedUid` and that nobody else can write to: a link planted in a folder somebody else may
 * write could otherwise make root replace any file on the system. A link that points nowhere
 * is refused. Nothing is written.
 */
export function resolveWriteTarget(path: string, trustedUid = 0): string {
	let current = path;
	let followed = false;
	for (let hops = 0; hops <= MAX_LINKS; hops++) {
		let st;
		try {
			st = lstatSync(current);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			if (!followed) return current; // a first write
			throw new Error(`${path} is a link to ${current}, which doesn't exist; nothing was changed. Fix or remove the link.`, { cause: err });
		}
		if (!st.isSymbolicLink()) return current;
		const folder = dirname(current);
		const fst = statSync(folder);
		if (fst.uid !== trustedUid || (fst.mode & 0o022) !== 0) {
			throw new Error(
				`${current} is a link in a folder that others can write to (${folder}); nothing was changed. Put the file itself there, or set secrets.path to the real place.`
			);
		}
		current = resolve(folder, readlinkSync(current));
		followed = true;
	}
	throw new Error(`${path} is a chain of more than ${MAX_LINKS} links; nothing was changed.`);
}

/**
 * Replace a root-owned file as a whole: the link rules of {@link resolveWriteTarget}, then
 * {@link writeFileAtomic} beside the real file. A file that is itself a mount point can't be
 * replaced; its old content stays and the error says so.
 */
export function writeFileFollowingLink(
	path: string,
	text: string,
	owner: { uid?: number; gid?: number; mode?: number },
	{ trustedUid, ...io }: FollowIo = {}
): void {
	const target = resolveWriteTarget(path, trustedUid);
	io = { syncDir: true, ...io }; // the rename itself must survive a power cut
	try {
		writeFileAtomic(target, text, owner, io);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EBUSY") {
			throw new Error(
				`${target} is a mount point and can't be replaced; its old content is unchanged. Mount its folder instead, or point secrets.path (or GH_BROKER_CONFIG) at another file.`,
				{ cause: err }
			);
		}
		throw err;
	}
}

/**
 * Remove the temp files an interrupted {@link writeFileAtomic} of `path` left beside it
 * (`.<file>.<16 hex>.tmp`). They are unlinked by name and never opened. Best effort: a folder
 * that can't be read has nothing to remove.
 */
export function removeLeftoverTemps(path: string, trustedUid = 0): void {
	let target: string;
	try {
		target = resolveWriteTarget(path, trustedUid);
	} catch {
		return;
	}
	const mine = new RegExp(`^\\.${basename(target).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.[0-9a-f]{16}\\.tmp$`);
	let names: string[];
	try {
		names = readdirSync(dirname(target));
	} catch {
		return;
	}
	for (const name of names) {
		if (!mine.test(name)) continue;
		try {
			unlinkSync(join(dirname(target), name));
		} catch {
			/* already gone */
		}
	}
}
