/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/pty-parent.mjs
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
 * Run as `node pty-parent.mjs <job.json>` under a pseudo-terminal, so this process has a controlling
 * terminal. It runs the one command in the job exactly as the broker's own code asked for it
 * (command, arguments and spawn options) and prints what happened as one JSON line.
 */

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const { cmd, args, opts, timeout } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const started = Date.now();
const r = spawnSync(cmd, args, { encoding: "utf8", ...opts, ...(timeout ? { timeout } : {}) });
console.log(
	`RESULT ${JSON.stringify({ status: r.status, signal: r.signal, stdout: r.stdout, error: r.error?.message, ms: Date.now() - started })}`
);
