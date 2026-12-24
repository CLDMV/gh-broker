/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/exists.ts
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

import { readdirSync, readFileSync, statSync } from "node:fs";

/**
 * Whether a file is there, where only "no such file" (ENOENT) means it isn't. `existsSync` answers
 * false for every error, so a disk or network error looks like an absent file; here any other error
 * (a path through a file, EIO, ESTALE, EACCES) is thrown, so the caller stops instead of going on as
 * if the file was never there. A link is followed, as `existsSync` does.
 */
export function isThere(path: string): boolean {
	try {
		statSync(path);
		return true;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw err;
	}
}

/**
 * The names in a folder, where only a folder that doesn't exist (ENOENT) has none. Any other error is
 * thrown: a folder that can't be listed is not an empty one.
 */
export function listIfThere(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
}

/** The text of a file, undefined only when there is none (ENOENT). Any other error is thrown. */
export function textIfThere(path: string, read: (path: string) => string = (p) => readFileSync(p, "utf8")): string | undefined {
	try {
		return read(path);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw err;
	}
}
