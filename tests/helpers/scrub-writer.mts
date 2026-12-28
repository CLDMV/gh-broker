/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/scrub-writer.mts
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

/** One of two processes that write the scrub state at the same time: each write adds one to the cooldown's end. */
import { ScrubStore } from "../../src/scrub/store.ts";

const { path, iterations } = JSON.parse(process.argv[2]!) as { path: string; iterations: number };
const store = new ScrubStore(path);
let landed = 0;
let refused = 0;
for (let i = 0; i < iterations; i++) {
	const read = store.read();
	try {
		if (!read.ok) throw new Error("unreadable");
		store.write({ ...read.state, cooldownUntilMs: read.state.cooldownUntilMs + 1 });
		landed++;
	} catch (err) {
		// Only the two refusals of a concurrent write count: anything else fails the process.
		if (!/another gh-broker process|changed since it was last read/.test((err as Error).message)) throw err;
		refused++;
	}
}
process.stdout.write(JSON.stringify({ landed, refused }));
