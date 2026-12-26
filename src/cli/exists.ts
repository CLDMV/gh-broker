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

import { readdirSync, statSync } from "node:fs";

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
 * thrown: a folder that can't be listed is not an empty one. `read` lists it (names by default).
 */
export function listIfThere(dir: string): string[];
export function listIfThere<T>(dir: string, read: (dir: string) => T[]): T[];
export function listIfThere(dir: string, read: (dir: string) => unknown[] = (d) => readdirSync(d)): unknown[] {
	try {
		return read(dir);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
}
