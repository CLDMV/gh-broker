/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/otp-state-overlap.test.vitest.mts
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
 * The daemon writing its OTP state at the same moment as a root command (#418). The daemon runs
 * in a second process and is held between its decision and its write, while the command runs
 * to the end in this one. Whichever order they come in, the file must end with both the unlock
 * and the daemon's own change.
 */
import { describe, it, expect, afterAll } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { otpCommand } from "../src/cli/otp-cli.ts";
import { agentCommand } from "../src/cli/agent-cli.ts";
import { emptyUser, stateStore } from "../src/cli/otp.ts";
import { stepAt } from "../src/otp/totp.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";

const ROOT = join(process.cwd(), "tmp", "otp-overlap-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const CHILD = join(process.cwd(), "tests", "helpers", "otp-gate-child.mts");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
/** An exact step boundary, fixed: with the clock's own time, two codes within one open window can be the same by chance. */
const T = Date.parse("2026-12-01T12:00:00Z");
const hardLocked = {
	...emptyUser(),
	failures: 2,
	lockouts: ["2026-11-01T12:00:00.000Z"],
	hardLock: { since: "2026-11-01T12:00:00.000Z", lockouts: 3 }
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function scratch() {
	const dir = mkdtempSync(join(ROOT, "case-"));
	const statePath = join(dir, "state.json");
	writeFileSync(
		statePath,
		`${JSON.stringify({ version: 1, lastAcceptedStep: 0, users: { alice: hardLocked, repo: hardLocked } }, null, "\t")}\n`,
		{
			mode: 0o600
		}
	);
	const read = (): any => JSON.parse(readFileSync(statePath, "utf8"));
	const config = { listen: "agents:/run/gh-broker/agents", otp: { seed: "cred:otp-seed", statePath } };
	return { dir, statePath, read, config };
}

/** Start the daemon's gate in a second process. Resolves with its one line of output once it ends. */
function startDaemon(arg: Record<string, unknown>): { done: Promise<any>; ready: (ms?: number) => Promise<void> } {
	const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", CHILD, JSON.stringify(arg)], {
		stdio: ["ignore", "pipe", "pipe"]
	});
	let out = "";
	let err = "";
	child.stdout.on("data", (b) => (out += b));
	child.stderr.on("data", (b) => (err += b));
	const done = new Promise<any>((resolve, reject) => {
		child.on("close", (code) => {
			try {
				resolve(JSON.parse(out.trim().split("\n").pop()!));
			} catch {
				reject(new Error(`the daemon process ended with ${code} and no result: ${err}`));
			}
		});
	});
	const ready = async (ms = 20_000): Promise<void> => {
		for (let t = 0; t < ms && !existsSync(join(String(arg.dir), "ready")); t += 20) await sleep(20);
		if (!existsSync(join(String(arg.dir), "ready"))) throw new Error(`the daemon process never reached its pause: ${err}`);
	};
	return { done, ready };
}

/** The CLI's real state store on the real file, and deps that use it. */
function rootDeps(over: Record<string, unknown> = {}) {
	const store = stateStore(OWNER, { lockWait: 5000 } as any);
	const made = makeDeps({
		readState: (p: string) => store.read(p),
		writeState: (p: string, s: any) => store.write(p, s),
		exclusive: (store as any).exclusive,
		// Ten minutes before the daemon's clock: the unlock's spend doesn't cover the code the daemon is checking.
		now: () => T - 600_000,
		...over
	});
	return made;
}

describe("a root command and the daemon writing the OTP state at the same moment (#418)", () => {
	it("an unlock that lands while the daemon is between its decision and its write is not lost", async () => {
		const s = scratch();
		const daemon = startDaemon({ mode: "pause", dir: s.dir, statePath: s.statePath, now: T, user: "bob" });
		await daemon.ready();
		const { d } = rootDeps();
		expect(await otpCommand("unlock", ["alice"], s.config, d)).toBe(0);
		expect(s.read().users.alice).toBeUndefined(); // the command's own write is in the file
		writeFileSync(join(s.dir, "go"), "");
		const result = await daemon.done;
		const state = s.read();
		expect(state.users.alice).toBeUndefined(); // still there after the daemon's write: the unlock was not written over
		expect(result.ok).toBe(true); // the code was fresh to the daemon: it opened a window
		expect(state.lastAcceptedStep).toBe(stepAt(T)); // and its step is in the file
	}, 60_000);

	it("agent remove's cleanup of the entry is not lost to the daemon's write either", async () => {
		const s = scratch();
		const daemon = startDaemon({ mode: "pause", dir: s.dir, statePath: s.statePath, now: T, user: "bob" });
		await daemon.ready();
		const { d } = rootDeps();
		expect(await agentCommand("remove", ["repo"], s.config as any, d)).toBe(0);
		expect(s.read().users.repo).toBeUndefined();
		writeFileSync(join(s.dir, "go"), "");
		const result = await daemon.done;
		const state = s.read();
		expect(state.users.repo).toBeUndefined();
		expect(result.ok).toBe(true);
		expect(state.lastAcceptedStep).toBe(stepAt(T));
	}, 60_000);

	it("an unlock that arrives while the daemon holds the lock between its decision and its write waits out its time, changes nothing, and works when run again", async () => {
		const s = scratch();
		const daemon = startDaemon({ mode: "pause", pauseOn: 2, dir: s.dir, statePath: s.statePath, now: T, user: "bob" });
		await daemon.ready(8000);
		const store = stateStore(OWNER, { lockWait: 150 } as any);
		const { d, out } = rootDeps({
			readState: (p: string) => store.read(p),
			writeState: (p: string, st: any) => store.write(p, st),
			exclusive: (store as any).exclusive
		});
		await expect(otpCommand("unlock", ["alice"], s.config, d)).rejects.toThrow(
			/holds the lock on .*Nothing was changed, run the command again/
		);
		expect(s.read().users.alice).toBeDefined(); // nothing was changed
		expect(out.join("\n")).not.toMatch(/unlocked/);
		writeFileSync(join(s.dir, "go"), "");
		expect((await daemon.done).ok).toBe(true);
		const again = rootDeps();
		expect(await otpCommand("unlock", ["alice"], s.config, again.d)).toBe(0);
		const state = s.read();
		expect(state.users.alice).toBeUndefined();
		expect(state.lastAcceptedStep).toBe(stepAt(T));
	}, 60_000);

	it("a call of the daemon that arrives while the command is between its read and its write is refused as busy, and nothing is counted", async () => {
		const s = scratch();
		writeFileSync(join(s.dir, "go"), ""); // the daemon process doesn't pause
		let result: any;
		const { d } = rootDeps({
			// Called between the command's read and its write: the daemon's whole call runs here.
			sudoUser: () => {
				if (result) return "admin"; // the journal entry asks too, after the lock is released: only the first call counts
				const started = Date.now();
				const r = spawnSync(
					process.execPath,
					[
						"--experimental-strip-types",
						"--no-warnings",
						CHILD,
						JSON.stringify({ mode: "pause", dir: s.dir, statePath: s.statePath, now: T, user: "bob", wrong: true })
					],
					{ encoding: "utf8" }
				);
				result = { ...JSON.parse(r.stdout.trim().split("\n").pop()!), took: Date.now() - started };
				return "admin";
			}
		});
		expect(await otpCommand("unlock", ["alice"], s.config, d)).toBe(0);
		const state = s.read();
		expect(state.users.alice).toBeUndefined(); // the unlock is in the file
		expect(result.ok).toBe(false);
		expect(result.message).toMatch(
			/another gh-broker process .* holds the lock on the OTP state\..* The code was not used; send it again\./
		);
		expect(state.users.bob).toBeUndefined(); // busy is not a bad code
		expect(result.took).toBeLessThan(10_000);
	}, 60_000);
});

describe("many calls at once from two processes", () => {
	it("no unlock is lost and no code is accepted twice", async () => {
		const s = scratch();
		const iterations = 40;
		const daemon = startDaemon({ mode: "loop", dir: s.dir, statePath: s.statePath, now: T, user: "bob", iterations });
		const store = stateStore(OWNER, { lockWait: 20_000 } as any);
		const ex = (store as any).exclusive ?? ((_p: string, work: () => unknown) => work());
		let lost = 0;
		for (let i = 0; i < iterations; i++) {
			// Lock alice, then unlock her, each as one locked read-and-write like the commands do.
			ex(s.statePath, () => {
				const r = store.read(s.statePath);
				store.write(s.statePath, { ...r.state, users: { ...r.state.users, alice: hardLocked } });
			});
			const { d } = rootDeps({ exclusive: (store as any).exclusive });
			await otpCommand("unlock", ["alice"], s.config, d);
			if (s.read().users.alice) lost++;
			await sleep(1);
		}
		const result = await daemon.done;
		expect(lost).toBe(0);
		expect(s.read().users.alice).toBeUndefined();
		expect(result.accepted).toBe(iterations);
		expect(result.replays).toBe(0);
		expect(s.read().lastAcceptedStep).toBe(stepAt(T + (iterations - 1) * 60_000));
	}, 120_000);
});
