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
	fstatSync,
	fsyncSync,
	lstatSync,
	openSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeSync
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { printWarning } from "./warn.ts";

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
	beforeRename?: (tmp: string) => void;
	/** fsync the folder after the rename. "must" throws a {@link FolderSyncError} when that fails, "try" reports it. Default: no sync. */
	folder?: "must" | "try";
	/** Where a failed folder sync is reported (default: stderr). The file is written either way. */
	warn?: (message: string) => void;
}

/** The file is in place, but its folder couldn't be synced. */
export class FolderSyncError extends Error {
	code = "error";
	/** The written file's {@link statSignature}. */
	signature = "";
}

/** Identity of one version of a file on disk. */
export const statSignature = (st: { ino: number; mtimeMs: number; size: number }): string => `${st.ino}:${st.mtimeMs}:${st.size}`;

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
	{ fchown = fchownSync, random = randomBytes, beforeRename, folder, warn = printWarning }: AtomicWriteIo = {}
): string {
	const tmp = join(dirname(path), `.${basename(path)}.${random(8).toString("hex")}.tmp`);
	const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
	let signature: string;
	try {
		try {
			fchmodSync(fd, mode);
			if (uid !== undefined && gid !== undefined) fchown(fd, uid, gid);
			writeAllSync(fd, text);
			fsyncSync(fd);
			// Taken from the open file: the rename keeps its inode and mtime.
			signature = statSignature(fstatSync(fd));
		} finally {
			closeSync(fd);
		}
		beforeRename?.(tmp);
		renameSync(tmp, path);
		const failed = folder && syncDirError(dirname(path));
		if (failed) {
			failed.signature = signature;
			if (folder === "must") throw failed;
			warn(failed.message);
		}
		return signature;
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

/** fsync the directory so the rename itself is durable. Returns why it couldn't, unless the file system has no such operation. */
function syncDirError(dir: string): FolderSyncError | undefined {
	try {
		fsyncPath(dir);
		return undefined;
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code ?? "error";
		// The file system has no folder sync to fail. Treating that as a failure would refuse every such write,
		// and holding_delete for good.
		if (code === "EINVAL" || code === "ENOTSUP") return undefined;
		const failed = new FolderSyncError(`couldn't sync the folder ${dir} (${code}); the file is written but may not survive a power cut`);
		failed.code = code;
		return failed;
	}
}

/** {@link syncDirError} as the sentence to report. Never throws: the file is already synced and renamed into place. */
export function syncDirSync(dir: string): string | undefined {
	return syncDirError(dir)?.message;
}

/** Rename, then sync the folder; a failed folder sync is reported (default: stderr) and the rename stands. */
export function renameSynced(from: string, to: string, warn: (message: string) => void = printWarning): void {
	renameSync(from, to);
	const failed = syncDirSync(dirname(to));
	if (failed) warn(failed);
}

/** Effects of {@link writeFileFollowingLink}. */
export interface FollowIo extends AtomicWriteIo {
	/** The user a link's folder must belong to. Root, except in tests. */
	trustedUid?: number;
	/**
	 * The place {@link resolveWriteTarget} gave earlier in this run. When it is given, the write uses it and
	 * does not work the place out again; it only compares, just before the rename, and stops if it changed.
	 */
	place?: string;
	/** The setting {@link resolveWriteTarget} names when it refuses a link. */
	setting?: string;
}

const MAX_LINKS = 40;

/** A refusal of the link rules of {@link resolveWriteTarget}: nothing was written. */
export class PlaceRuleError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "PlaceRuleError";
	}
}

/** The folder of a path doesn't exist. A kind of {@link PlaceRuleError}, so a caller that can go on without the file can tell it apart. */
export class MissingFolderError extends PlaceRuleError {
	constructor(folder: string, options?: ErrorOptions) {
		super(`the folder ${folder} doesn't exist; nothing was changed.`, options);
		this.name = "MissingFolderError";
	}
}

/** Whether a folder path that doesn't exist goes through a link on its way. */
function throughLink(folder: string): boolean {
	let prefix = folder.startsWith("/") ? "" : ".";
	for (const part of folder.split("/").filter(Boolean)) {
		prefix += `/${part}`;
		try {
			if (lstatSync(prefix).isSymbolicLink()) return true;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
			throw err;
		}
	}
	return false;
}

/**
 * The real place a path means, worked out once by the system, so that every later step (the write, the
 * temp file beside it, the look for leftover temp files) uses that place and never the text.
 *
 * The folder is made real by the system (`realpathSync.native`, which resolves `..` after the links,
 * unlike `realpathSync`, which removes it from the text first). A last part that is a link is followed:
 * a relative target is put behind the real folder with a plain "/", and the folder of that is made real
 * again, at most {@link MAX_LINKS} times. An absent file is its real folder plus its name. What is returned
 * has no link and no `..` left in it, so `dirname` and `join` are safe from there on.
 *
 * Each link that is followed as a last part must lie in a folder that belongs to `trustedUid` and that nobody
 * else can write to: a link planted in a folder somebody else may write could otherwise make root replace any
 * file on the system. A linked folder on the way is followed by the system without that check. A link that
 * points nowhere is refused, and so is a missing folder behind a link. An error from the system other than "no such file"
 * for the last part (a folder that can't be looked at, say) is thrown as it is, and never taken for "not
 * there". A place that exists and isn't a regular file (a device, a folder, a fifo, a socket) is refused:
 * a rename would replace it. Nothing is written.
 *
 * `setting` is what a refused link says to set instead: the one that names this file, or "" if none does.
 */
export function resolveWriteTarget(path: string, trustedUid = 0, setting = "secrets.path"): string {
	let current = path;
	let followed = false;
	for (let hops = 0; hops <= MAX_LINKS; hops++) {
		const name = basename(current);
		// A trailing slash is no file name: the system answers ENOTDIR for it, and basename would drop it.
		if (current.endsWith("/") || name === "" || name === "." || name === "..")
			throw new PlaceRuleError(
				`${current === path ? path : `${path} (through a link to ${current})`} doesn't name a file; nothing was changed.`
			);
		let folder: string;
		try {
			folder = realpathSync.native(dirname(current));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			// Only a folder reached without any link is simply missing. Behind a link it may only be out of reach (a disk
			// that isn't mounted), so that is a link to nowhere.
			if (!followed && !throughLink(dirname(current))) throw new MissingFolderError(dirname(current), { cause: err });
			const what =
				current === path
					? `the folder of ${path} is behind a link and doesn't exist`
					: `${path} is a link to ${current}, which doesn't exist`;
			throw new PlaceRuleError(`${what}; nothing was changed. Fix or remove the link.`, { cause: err });
		}
		const place = folder === "/" ? `/${name}` : `${folder}/${name}`;
		let st;
		try {
			st = lstatSync(place);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			if (!followed) return place; // a first write
			throw new PlaceRuleError(`${path} is a link to ${place}, which doesn't exist; nothing was changed. Fix or remove the link.`, {
				cause: err
			});
		}
		if (!st.isSymbolicLink()) {
			if (st.isFile()) return place;
			const what = place === path ? `${path} isn't a file` : `${path} means ${place}, which isn't a file`;
			throw new PlaceRuleError(`${what}; nothing was written there.`);
		}
		const fst = statSync(folder);
		if (fst.uid !== trustedUid || (fst.mode & 0o022) !== 0) {
			const other = setting && `, or set ${setting} to the real place`;
			throw new PlaceRuleError(
				`${place} is a link in a folder that others can write to (${folder}); nothing was changed. Put the file itself there${other}.`
			);
		}
		const target = readlinkSync(place);
		current = target.startsWith("/") ? target : `${folder}/${target}`;
		followed = true;
	}
	throw new PlaceRuleError(`${path} is a chain of more than ${MAX_LINKS} links; nothing was changed.`);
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
	{ trustedUid, place, setting, ...io }: FollowIo = {}
): void {
	const target = place ?? resolveWriteTarget(path, trustedUid, setting);
	const before = io.beforeRename;
	io = {
		folder: "try", // the rename itself must survive a power cut
		...io,
		// The place is worked out again just before the rename. If it moved (a link was changed meanwhile), nothing is
		// written. What is left is the time between this check and the rename itself: the temp file lies in the real
		// folder of the place, so the rename can only replace a file in that folder, but a folder swapped in that gap
		// can't be told from here.
		beforeRename: (tmp) => {
			before?.(tmp);
			if (resolveWriteTarget(path, trustedUid, setting) !== target)
				throw new PlaceRuleError(
					`${path} now means another file than when this ${place === undefined ? "write" : "run"} began; this file was not changed.`
				);
		}
	};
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
 * (`.<file>.<16 hex>.tmp`). They are unlinked by name and never opened. A folder that doesn't
 * exist, or a path the link rules refuse, has nothing to remove; a folder that can't be read throws.
 */
export function removeLeftoverTemps(path: string, trustedUid = 0, place?: string): void {
	let target: string;
	try {
		target = place ?? resolveWriteTarget(path, trustedUid);
	} catch (err) {
		// A refusal of the link rules or a place that isn't there has no temp files to look for (the write itself
		// stops on a refusal). Any other error means the place can't be looked at, and that is not "nothing there".
		const code = (err as NodeJS.ErrnoException).code;
		if (err instanceof PlaceRuleError || code === "ENOENT" || code === "ENOTDIR") return;
		throw err;
	}
	const mine = new RegExp(`^\\.${basename(target).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.[0-9a-f]{16}\\.tmp$`);
	let names: string[];
	try {
		names = readdirSync(dirname(target));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
		throw err;
	}
	for (const name of names) {
		if (!mine.test(name)) continue;
		try {
			unlinkSync(join(dirname(target), name));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
	}
}
