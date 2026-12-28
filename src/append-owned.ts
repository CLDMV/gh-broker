/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/append-owned.ts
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
 * The one way text is appended to manual.md, for the daemon and for the root commands. It
 * lives apart from the CLI's OTP code so the daemon doesn't load the QR library with it.
 */

import { openSync, fsyncSync, closeSync, fchmodSync, fchownSync, fstatSync, lstatSync, readSync, constants } from "node:fs";
import { dirname, join } from "node:path";
import { writeAllSync } from "./write-all.ts";
import { escapeText } from "./escape-text.ts";

/** What the append touches on the descriptor; `fchown` is injectable for tests. */
export interface AppendIo {
	fchown?: (fd: number, uid: number, gid: number) => void;
}

/**
 * Append text to a file the way the state file is written: created 0600, and the mode and
 * owner set on the open descriptor, so a file a root command creates is the service user's
 * and the daemon's own appends keep working. The folder is one the service user controls, so
 * the path is opened once and everything after goes through that descriptor: O_NOFOLLOW
 * refuses a symlink, O_NONBLOCK keeps a FIFO from blocking the open, and before the mode,
 * owner or text is touched the descriptor must be a regular file with a single link (a hard
 * link would have another file appended to, set to 0600 and handed to the service user).
 *
 * A file that ends in a cut-off line gets a newline first. The function returns only when the
 * text is in the file in one piece and synced; any error means "not appended", whatever the
 * file holds. The read-back catches a short write whose rest landed after another writer's
 * line: every byte is there, but the line is in two pieces.
 */
export function appendFileOwned(
	path: string,
	text: string,
	{ uid, gid, mode = 0o600 }: { uid: number; gid: number; mode?: number },
	{ fchown = fchownSync }: AppendIo = {}
): void {
	const fd = openSync(path, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
	try {
		const st = fstatSync(fd);
		if (!st.isFile()) throw new Error(`${path} is not a regular file`);
		if (st.nlink !== 1) throw new Error(`${path} has ${st.nlink} hard links`);
		fchmodSync(fd, mode);
		fchown(fd, uid, gid);
		const size = st.size;
		let prefix = "";
		if (size > 0) {
			const last = Buffer.alloc(1);
			readSync(fd, last, 0, 1, size - 1);
			if (last[0] !== 10) prefix = "\n";
		}
		writeAllSync(fd, Buffer.from(`${prefix}${text}`, "utf8"));
		fsyncSync(fd);
		const after = fstatSync(fd).size;
		const tail = Buffer.alloc(Math.max(0, after - size));
		let got = 0;
		while (got < tail.length) {
			const n = readSync(fd, tail, got, tail.length - got, size + got);
			if (n <= 0) break;
			got += n;
		}
		if (!tail.subarray(0, got).includes(Buffer.from(text, "utf8"))) throw new Error(`${path}: the appended text is not in one piece`);
	} finally {
		closeSync(fd);
	}
}

/** A queued line as manual.md gets it, and as a log may have it. */
export const manualText = ({ line, value }: { line: string; value?: string }): string => (value === undefined ? line : `${line} ${value}`);
export const manualLogged = ({ line, value }: { line: string; value?: string }): string =>
	value === undefined ? line : `${line} (value not logged)`;

/** One entry of manual.md: the line, escaped so that it stays one line. */
export function manualEntry(line: string): string {
	return `- ${escapeText(line)}\n`;
}

/**
 * Append lines to the store's manual.md (the same file the daemon writes), created 0600 and
 * owned like the state file. The owner is read from the state file with an lstat: a state file
 * that isn't a regular file is an error, because there is no owner to follow.
 */
export function appendManualLine(statePath: string, lines: string | string[], io: AppendIo = {}): void {
	const st = lstatSync(statePath);
	if (!st.isFile()) throw new Error(`${statePath} is not a regular file, so manual.md has no owner to follow`);
	const list = Array.isArray(lines) ? lines : [lines];
	if (list.length === 0) return;
	appendFileOwned(join(dirname(statePath), "manual.md"), list.map(manualEntry).join(""), { uid: st.uid, gid: st.gid, mode: 0o600 }, io);
}
