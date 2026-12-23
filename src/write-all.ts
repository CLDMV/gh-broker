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

import { writeSync } from "node:fs";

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
