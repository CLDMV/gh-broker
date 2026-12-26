/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/otp-spent-ahead.test.vitest.mts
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
 * Codes spent while the clock was ahead (#396). The gates and the commands share one real state
 * file; the broker's restart is a new gate that loads the keys stored at that moment.
 */

import { describe, it, expect, afterAll } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OtpGate } from "../src/otp/gate.ts";
import { base32Encode, stepAt, totpAt } from "../src/otp/totp.ts";
import { otpCommand } from "../src/cli/otp-cli.ts";
import { emptyState, stateStore } from "../src/cli/otp.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";

const T0 = Date.parse("2026-11-01T12:00:00.000Z");
const YEAR = 365 * 24 * 60 * 60 * 1000;
const WRONG = T0 + YEAR;
const TOOL = "merge_pull_request";

const key = (text: string) => Buffer.from(text, "ascii");
const KEYS = {
	normal: key("12345678901234567890"),
	scrub: key("abcdefghijklmnopqrst"),
	normalNew: key("ABCDEFGHIJKLMNOPQRST"),
	scrubNew: key("09876543210987654321")
};

const ROOT = join(process.cwd(), "tmp", "otp-spent-ahead-tests");
let n = 0;
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** When the code of step `step` started. */
const stepStart = (step: number) => new Date(step * 30_000).toISOString();
/** The last spent step after an unlock at `at`. */
const marked = (at: number) => stepAt(at) + 1;

const ahead = (tool: string, step: number) =>
	`OTP codes for ${tool} are refused: codes are marked as spent until ${stepStart(step)}, which is ahead of the clock. Another code won't help. Ask the user to run "sudo gh-broker otp status" on box. Nothing was run.`;
const line = (which: "normal" | "scrub", step: number) =>
	`Codes of the ${which} key are marked as spent until ${stepStart(step)}. If the clock is right now, make a new key: sudo gh-broker otp ${which === "normal" ? "rotate" : "setup --scrub"}.`;
const SPENT = /is spent \(it, or a newer code, was already used\)/;

function world({ scrub = true } = {}) {
	const dir = join(ROOT, `case-${n++}`);
	mkdirSync(dir, { recursive: true });
	const statePath = join(dir, "state.json");
	const config: any = {
		listen: "agents:/run/gh-broker/agents",
		upstream: "https://api.githubcopilot.com/mcp/",
		owners: { "example-org": { read: "cred:r", write: "cred:w" } },
		tools: [{ name: TOOL, mode: "write", otp: true }],
		otp: { seed: "cred:otp-seed", statePath },
		...(scrub ? { scrub: { otpSeed: "cred:scrub-seed" } } : {})
	};
	const clock = { t: T0 };
	const stored: Record<string, string> = { "otp-seed": base32Encode(KEYS.normal), "scrub-seed": base32Encode(KEYS.scrub) };
	let gate!: OtpGate;
	const restart = () => {
		const loaded = { ...stored };
		const secrets = { has: () => true, resolve: (ref: string) => loaded[ref.slice("cred:".length)]! };
		gate = new OtpGate(config, secrets as any, { now: () => clock.t, host: "box" });
	};
	restart();
	const store = stateStore({ uid: process.getuid!(), gid: process.getgid!() });
	const state = () => JSON.parse(readFileSync(statePath, "utf8"));
	const save = (over: Record<string, unknown>) => writeFileSync(statePath, JSON.stringify({ ...emptyState(), ...over }));
	const control = { restartFails: false, writeFails: false, writes: 0, beforeLock: undefined as (() => void) | undefined };
	const next: string[] = [];
	const run = async (command: string, ...rest: string[]) => {
		const { d, out, err } = makeDeps({
			now: () => clock.t,
			readState: store.read,
			writeState: (path: string, s: any) => {
				control.writes++;
				if (control.writeFails) throw new Error("disk full");
				store.write(path, s);
			},
			exclusive: <T,>(path: string, work: () => T): T => {
				control.beforeLock?.();
				return store.exclusive(path, work);
			},
			newSeed: () => next.shift()!,
			storeSeed: (_c: unknown, name: string, seed: string) => {
				stored[name] = seed;
			},
			restart: () => {
				if (control.restartFails) throw new Error("restart failed");
				restart();
			}
		});
		await otpCommand(command, rest, config, d);
		return [...out, ...err].join("\n");
	};
	const rotate = () => {
		next.push(base32Encode(KEYS.normalNew));
		return run("rotate");
	};
	const setup = () => {
		next.push(base32Encode(KEYS.scrubNew));
		return run("setup", "--scrub");
	};
	const auth = (k = KEYS.normal) => gate.authorize(TOOL, totpAt(k, clock.t), "repo");
	const once = (k = KEYS.scrub, notBefore = 0) => gate.authorizeOnce("scrub", totpAt(k, clock.t), "repo", notBefore);
	/** Root unlocks while the clock is a year ahead, then the clock is put right. */
	const unlockedAhead = async () => {
		save({});
		clock.t = WRONG;
		await run("unlock", "--all");
		clock.t = T0;
	};
	return { clock, control, state, save, run, rotate, setup, auth, once, unlockedAhead };
}

describe("codes spent while the clock was ahead", () => {
	it("says at both gates that another code won't help, and counts no guess", async () => {
		const w = world();
		await w.unlockedAhead();
		expect(() => w.auth()).toThrow(ahead(TOOL, marked(WRONG)));
		expect(() => w.once()).toThrow(ahead("scrub", marked(WRONG)));
		expect(w.state().users).toEqual({});
		expect(w.state().scrub.users).toEqual({});
	});

	it("says it before the reservation check", async () => {
		const w = world();
		await w.unlockedAhead();
		expect(() => w.once(KEYS.scrub, WRONG)).toThrow(ahead("scrub", marked(WRONG)));
	});

	it("keeps today's text up to five minutes, at both gates", () => {
		const w = world();
		const step = stepAt(T0) + 10;
		w.save({ lastAcceptedStep: step, scrub: { lastAcceptedStep: step, users: {} } });
		expect(() => w.auth()).toThrow(SPENT);
		expect(() => w.once()).toThrow(/is spent/);
	});

	it("changes the text past five minutes", () => {
		const w = world();
		const step = stepAt(T0) + 11;
		w.save({ lastAcceptedStep: step, scrub: { lastAcceptedStep: step, users: {} } });
		expect(() => w.auth()).toThrow(ahead(TOOL, step));
		expect(() => w.once()).toThrow(ahead("scrub", step));
	});

	it("keeps today's text for a code used twice in normal time", () => {
		const w = world();
		w.auth();
		w.once();
		expect(() => w.once()).toThrow(/is spent/);
	});

	it("names the way back in otp status", async () => {
		const w = world();
		await w.unlockedAhead();
		const text = await w.run("status");
		expect(text).toContain(line("normal", marked(WRONG)));
		expect(text).toContain(line("scrub", marked(WRONG)));
	});

	it("names the way back in otp unlock, and doesn't promise a fresh code of that key", async () => {
		const w = world();
		await w.unlockedAhead();
		for (const who of ["--all", "repo"]) {
			const text = await w.run("unlock", who);
			expect(text).toContain(line("normal", marked(WRONG)));
			expect(text).toContain(line("scrub", marked(WRONG)));
			expect(text).not.toContain("fresh code");
		}
	});

	it("keeps the wait line when only the scrub key is ahead", async () => {
		const w = world();
		const step = marked(WRONG);
		w.save({ scrub: { lastAcceptedStep: step, users: {} } });
		const text = await w.run("unlock", "--all");
		expect(text).toContain("for a fresh code");
		expect(text).toContain(line("scrub", step));
		expect(text).not.toContain("Codes of the normal key");
	});

	it("names no scrub command when scrub isn't configured", async () => {
		const w = world({ scrub: false });
		await w.unlockedAhead();
		const text = await w.run("status");
		expect(text).toContain(line("normal", marked(WRONG)));
		expect(text).not.toContain("setup --scrub");
	});

	it("opens a window for a fresh code after otp rotate and unlock --all, and leaves the scrub mark", async () => {
		const w = world();
		await w.unlockedAhead();
		await w.rotate();
		expect(w.state().lastAcceptedStep).toBe(marked(T0));
		expect(w.state().scrub.lastAcceptedStep).toBe(marked(WRONG));
		await w.run("unlock", "--all");
		w.clock.t = T0 + 60_000;
		expect(w.auth(KEYS.normalNew).otp).toBe("opened");
	});

	it("takes a fresh scrub code after otp setup --scrub, and leaves the normal mark", async () => {
		const w = world();
		await w.unlockedAhead();
		await w.setup();
		expect(w.state().scrub.lastAcceptedStep).toBe(marked(T0));
		expect(w.state().lastAcceptedStep).toBe(marked(WRONG));
		w.clock.t = T0 + 60_000;
		expect(w.once(KEYS.scrubNew).otp).toBe("single-use");
	});

	it("refuses a code used in the wrong time when its time comes", async () => {
		const w = world();
		w.clock.t = WRONG;
		expect(w.auth().otp).toBe("opened");
		w.clock.t = T0;
		await w.rotate();
		w.clock.t = WRONG;
		expect(() => w.auth()).toThrow(/OTP/);
	});

	it("doesn't lower the mark when the restart fails, and does on the next run", async () => {
		const w = world();
		await w.unlockedAhead();
		w.control.restartFails = true;
		await expect(w.rotate()).rejects.toThrow("restart failed");
		expect(w.state().lastAcceptedStep).toBe(marked(WRONG));
		w.control.restartFails = false;
		await w.rotate();
		expect(w.state().lastAcceptedStep).toBe(marked(T0));
	});

	it("says so when the mark can't be lowered", async () => {
		const w = world();
		await w.unlockedAhead();
		w.control.writeFails = true;
		await expect(w.rotate()).rejects.toThrow(
			'the new key is in use, but the OTP state could not be brought up to date (disk full), so its codes may still be refused as spent. Run "sudo gh-broker otp rotate" again; that makes another new key.'
		);
		await expect(w.setup()).rejects.toThrow('Run "sudo gh-broker otp setup --scrub" again');
	});

	it("counts a wrong code as a guess at both gates while the mark is ahead", async () => {
		const w = world();
		await w.unlockedAhead();
		expect(() => w.auth(KEYS.normalNew)).toThrow(/was not accepted/);
		expect(w.state().users.repo.failures).toBe(1);
		expect(() => w.once(KEYS.scrubNew)).toThrow(/was not accepted/);
		expect(w.state().scrub.users.repo.failures).toBe(1);
	});

	it("gives a locked user the lock text first, at both gates", () => {
		const w = world();
		const locked = { failures: 0, lockedUntil: new Date(T0 + 600_000).toISOString(), lockouts: [], hardLock: null };
		const step = marked(WRONG);
		w.save({ lastAcceptedStep: step, users: { repo: locked }, scrub: { lastAcceptedStep: step, users: { repo: locked } } });
		expect(() => w.auth()).toThrow(/locked/);
		expect(() => w.auth()).not.toThrow(/marked as spent/);
		expect(() => w.once()).toThrow(/locked/);
		expect(() => w.once()).not.toThrow(/marked as spent/);
	});

	it("doesn't lower the scrub mark when the restart fails", async () => {
		const w = world();
		await w.unlockedAhead();
		w.control.restartFails = true;
		await expect(w.setup()).rejects.toThrow("restart failed");
		expect(w.state().scrub.lastAcceptedStep).toBe(marked(WRONG));
	});

	it("keeps what the broker wrote between the look and the locked write", async () => {
		const w = world();
		await w.unlockedAhead();
		const user = { failures: 2, lockedUntil: null, lockouts: [], hardLock: null };
		w.control.beforeLock = () => w.save({ ...w.state(), users: { repo: user } });
		await w.rotate();
		expect(w.state().users.repo).toEqual(user);
		expect(w.state().lastAcceptedStep).toBe(marked(T0));
	});

	it("doesn't write when the mark is no longer ahead under the lock", async () => {
		const w = world();
		await w.unlockedAhead();
		w.control.beforeLock = () => w.save({ lastAcceptedStep: marked(T0) });
		await w.rotate();
		expect(w.control.writes).toBe(1);
	});

	it("doesn't write the state on otp rotate or setup when no mark is ahead", async () => {
		const w = world();
		w.save({ lastAcceptedStep: marked(T0), scrub: { lastAcceptedStep: marked(T0), users: {} } });
		await w.rotate();
		await w.setup();
		expect(w.control.writes).toBe(0);
	});
});
