/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/lock-worker.mts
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
 * One of several processes taking the same lock in a loop. Inside the lock it creates a marker
 * file that must not exist, so a second process inside at the same time shows up as a
 * violation. Run with `node --experimental-strip-types`, one JSON argument. Prints
 * `{ done, busy, unlocked, violations }`.
 */
import { closeSync, openSync, unlinkSync } from "node:fs";
import { withLock } from "../../src/lock.ts";

const arg = JSON.parse(process.argv[2]!) as { path: string; marker: string; iterations: number; wait: number };
const nap = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let done = 0;
let busy = 0;
let unlocked = 0;
let violations = 0;
for (let i = 0; i < arg.iterations; i++) {
	const r = withLock(arg.path, arg.wait, (lock) => {
		if (!lock.held) unlocked++;
		let fd: number;
		try {
			fd = openSync(arg.marker, "wx");
		} catch {
			violations++;
			return;
		}
		nap(1);
		closeSync(fd);
		unlinkSync(arg.marker);
		done++;
	});
	if (r.busy) busy++;
}
process.stdout.write(`${JSON.stringify({ done, busy, unlocked, violations })}\n`);
