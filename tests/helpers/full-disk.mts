/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/full-disk.mts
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
 * A full disk as the state file's writer meets it: the lock can still be made (a short link needs no room), the temp
 * file can't. A test file mocks node:fs with {@link fullDisk} and then names the state files that find no room.
 */
import { basename, dirname, join } from "node:path";

type Fs = typeof import("node:fs");

const full = new Set<string>();
let real: Fs;

/** node:fs where no temp file can be made beside a state file that has no room. */
export function fullDisk(fs: Fs): Fs {
	real = fs;
	return {
		...fs,
		openSync: (...args: Parameters<Fs["openSync"]>) => {
			const path = String(args[0]);
			if ([...full].some((state) => path.startsWith(join(dirname(state), `.${basename(state)}.`)) && path.endsWith(".tmp")))
				throw Object.assign(new Error(`ENOSPC: no space left on device, open '${path}'`), { code: "ENOSPC" });
			return fs.openSync(...args);
		}
	};
}

/** Make the folder of `statePath`, and leave no room for its saves until {@link freeDisk}. */
export function fullDiskAt(statePath: string): string {
	real.mkdirSync(dirname(statePath), { recursive: true });
	full.add(statePath);
	return statePath;
}

/** There is room again for the saves of `statePath`. */
export function freeDisk(statePath: string): void {
	full.delete(statePath);
}
