/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/otp-gate-child.mts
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
 * A second process that runs the daemon's OTP gate against a real state file, so a test can
 * make it overlap with a root command. Run with `node --experimental-strip-types`, one JSON
 * argument:
 *
 * - `{ mode: "pause" }` makes one `authorize` call. On the first read of the seed (or the one named by `pauseOn`) it
 *   writes `<dir>/ready` and waits until `<dir>/go` exists. That is after the gate has read the
 *   state and before it writes, the gap the test needs.
 * - `{ mode: "loop" }` accepts one fresh code per step for `iterations` steps, retrying a call
 *   the gate refused as busy, and tries to use each code a second time as another user.
 *
 * The result is one JSON line on stdout.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OtpGate } from "../../src/otp/gate.ts";
import { base32Encode, totpAt } from "../../src/otp/totp.ts";

const arg = JSON.parse(process.argv[2]!) as {
	mode: "pause" | "loop";
	dir: string;
	statePath: string;
	now: number;
	user: string;
	iterations?: number;
	/** Pause mode: a wrong code (counted as a bad one) instead of the right one. */
	wrong?: boolean;
	/** Pause mode: pause on this call of the seed read (default the first). The second is under the lock. */
	pauseOn?: number;
};

const KEY = Buffer.from("12345678901234567890", "ascii");
const TOOL = "merge_pull_request";
const clock = { t: arg.now };
const sleep = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

let reads = 0;
const secrets = {
	has: () => true,
	resolve: () => {
		reads++;
		if (arg.mode === "pause" && reads === (arg.pauseOn ?? 1)) {
			writeFileSync(join(arg.dir, "ready"), "");
			for (let i = 0; i < 4000 && !existsSync(join(arg.dir, "go")); i++) sleep(5);
		}
		return base32Encode(KEY);
	}
};

const config: any = {
	listen: "agents:/run/gh-broker/agents",
	upstream: "https://api.githubcopilot.com/mcp/",
	owners: { cldmv: { read: "cred:r", write: "cred:w" } },
	tools: [{ name: TOOL, mode: "write", otp: true }],
	otp: { seed: "cred:otp-seed", statePath: arg.statePath }
};
const gate = new OtpGate(config, secrets as any, { now: () => clock.t, host: "box" });

function attempt(code: string, user: string): { ok: boolean; message?: string; otp?: string } {
	try {
		const audit = gate.authorize(TOOL, code, user);
		return { ok: true, otp: audit.otp };
	} catch (err) {
		return { ok: false, message: (err as Error).message };
	}
}

if (arg.mode === "pause") {
	const code = arg.wrong ? "000000" : totpAt(KEY, clock.t);
	process.stdout.write(`${JSON.stringify(attempt(code, arg.user))}\n`);
} else {
	let accepted = 0;
	let replays = 0;
	let busy = 0;
	for (let i = 0; i < arg.iterations!; i++) {
		clock.t = arg.now + i * 60_000;
		const code = totpAt(KEY, clock.t);
		for (let tries = 0; tries < 400; tries++) {
			const r = attempt(code, arg.user);
			if (r.ok) {
				accepted++;
				break;
			}
			if (!/another gh-broker process/.test(r.message ?? "")) break;
			busy++;
			sleep(5);
		}
		// The same code as another user must be spent, whatever else is going on.
		if (attempt(code, "carol").ok) replays++;
	}
	process.stdout.write(`${JSON.stringify({ accepted, replays, busy })}\n`);
}
