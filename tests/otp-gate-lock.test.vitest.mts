/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/otp-gate-lock.test.vitest.mts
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
 * The daemon's OTP gate and the state file's lock (#418): a call that has to write takes the
 * lock, decides on the state read under it, and is refused as busy, with the code unused, when
 * another process holds it. The ordinary path must never hang, count a code twice or lock
 * anybody out.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OtpGate, OtpRefusal } from "../src/otp/gate.ts";
import { base32Encode, stepAt, totpAt } from "../src/otp/totp.ts";
import { emptyState, emptyUser } from "../src/otp/state.ts";

const KEY = Buffer.from("12345678901234567890", "ascii");
const KEY2 = Buffer.from("abcdefghijklmnopqrst", "ascii");
const T0 = Date.parse("2026-11-01T12:00:00.000Z");
const TOOL = "merge_pull_request";
const LIVE = 1; // a process that is alive and isn't this one
const BUSY =
	/^OTP could not be checked: another gh-broker process \(1\) holds the lock on the OTP state\. If this goes on, root .+ still starts with "1:"\. The code was not used; send it again\. Nothing was run\.$/;

const ROOT = join(process.cwd(), "tmp", "otp-gate-lock-tests");
let n = 0;

function harness() {
	const dir = join(ROOT, `case-${n++}`);
	mkdirSync(dir, { recursive: true });
	const statePath = join(dir, "state.json");
	const clock = { t: T0 };
	const secrets = {
		has: () => true,
		resolve: (ref: string) => base32Encode(ref === "cred:scrub-seed" ? KEY2 : KEY)
	};
	const config: any = {
		listen: "agents:/run/gh-broker/agents",
		upstream: "https://api.githubcopilot.com/mcp/",
		owners: { cldmv: { read: "cred:r", write: "cred:w" } },
		tools: [{ name: TOOL, mode: "write", otp: true }],
		otp: { seed: "cred:otp-seed", statePath },
		scrub: { otpSeed: "cred:scrub-seed" }
	};
	const gate = new OtpGate(config, secrets as any, { now: () => clock.t, host: "box" });
	const lock = `${statePath}.lock`;
	return {
		dir,
		statePath,
		lock,
		clock,
		gate,
		code: (at = clock.t) => totpAt(KEY, at),
		scrubCode: (at = clock.t) => totpAt(KEY2, at),
		read: (): any => JSON.parse(readFileSync(statePath, "utf8")),
		/** A holder that is alive and fresh, as another process in the middle of a write. */
		hold: () => symlinkSync(`${LIVE}:held`, lock),
		release: () => rmSync(lock, { force: true }),
		/** Put a state file in place the way the CLI's atomic writer does. */
		put: (state: unknown) => {
			writeFileSync(`${statePath}.put`, `${JSON.stringify(state, null, "\t")}\n`);
			renameSync(`${statePath}.put`, statePath);
		}
	};
}

function refusal(fn: () => unknown): OtpRefusal {
	try {
		fn();
	} catch (err) {
		expect(err).toBeInstanceOf(OtpRefusal);
		return err as OtpRefusal;
	}
	throw new Error("expected a refusal");
}

beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

describe("a busy lock", () => {
	it("refuses a right code without using it, and the same code works once the lock is free", () => {
		const h = harness();
		h.hold();
		const started = Date.now();
		const r = refusal(() => h.gate.authorize(TOOL, h.code(), "repo"));
		expect(Date.now() - started).toBeLessThan(1500);
		expect(r.message).toMatch(BUSY);
		expect(r.busy).toBe(true);
		expect(r.audit).toEqual({ otp: "refused" });
		expect(existsSync(h.statePath)).toBe(false); // nothing was written
		h.release();
		expect(h.gate.authorize(TOOL, h.code(), "repo")).toMatchObject({ otp: "opened" });
		expect(h.read().lastAcceptedStep).toBe(stepAt(T0));
	});

	it("doesn't count a wrong code as a guess", () => {
		const h = harness();
		h.hold();
		for (let i = 0; i < 8; i++) expect(refusal(() => h.gate.authorize(TOOL, "000000", "repo")).busy).toBe(true);
		h.release();
		const r = refusal(() => h.gate.authorize(TOOL, "000000", "repo"));
		expect(r.message).toContain("(1 of 5 bad codes");
		expect(r.busy).toBe(false);
	});

	it("answers ten calls against one stuck lock within a second all together", () => {
		const h = harness();
		h.hold();
		const waits = vi.spyOn(Atomics, "wait");
		for (let i = 0; i < 10; i++) expect(refusal(() => h.gate.authorize(TOOL, h.code(), `user${i}`)).busy).toBe(true);
		expect(waits.mock.calls.length).toBeLessThanOrEqual(150); // one wait of 500 ms, polled every 5 ms
	});

	it("still serves a call that doesn't write: an open window, a call with no code", () => {
		const h = harness();
		const opened = h.gate.authorize(TOOL, h.code(), "repo") as { otp: string; window: string };
		expect(opened.otp).toBe("opened");
		h.hold();
		expect(h.gate.authorize(TOOL, h.code(), "repo")).toMatchObject({ otp: "window", window: opened.window });
		const none = refusal(() => h.gate.authorize(TOOL, undefined, "repo"));
		expect(none.busy).toBe(false);
		expect(none.message).toMatch(/^OTP required for merge_pull_request/);
	});

	it("refuses the scrub gate's code the same way, as single-use", () => {
		const h = harness();
		h.hold();
		const r = refusal(() => h.gate.authorizeOnce(TOOL, h.scrubCode(), "repo", 0));
		expect(r.message).toMatch(BUSY);
		expect(r.busy).toBe(true);
		expect(r.audit).toEqual({ otp: "single-use" });
		expect(existsSync(h.statePath)).toBe(false);
		h.release();
		expect(h.gate.authorizeOnce(TOOL, h.scrubCode(), "repo", 0)).toEqual({ otp: "single-use" });
	});

	it("keeps a user whose bad code couldn't be saved refused, even without a code, and writes nothing over a later unlock", () => {
		const h = harness();
		h.put({ ...emptyState(), users: { alice: { ...emptyUser(), hardLock: { since: "2026-11-01T11:00:00.000Z", lockouts: 3 } } } });
		const write = vi.spyOn((h.gate as any).state, "write").mockImplementationOnce(() => {
			throw new Error("disk full");
		});
		expect(refusal(() => h.gate.authorize(TOOL, "000000", "bob")).message).toContain("not accepted"); // counted in memory only
		write.mockRestore();
		h.hold();
		const none = refusal(() => h.gate.authorize(TOOL, undefined, "bob")); // no code, but the save is owed
		expect(none.busy).toBe(true);
		const withCode = refusal(() => h.gate.authorize(TOOL, h.code(), "bob"));
		expect(withCode.busy).toBe(true);
		h.release();
		h.put({ ...emptyState(), lastAcceptedStep: 3, users: {} }); // the unlock lands: alice is free
		expect(refusal(() => h.gate.authorize(TOOL, undefined, "bob")).message).toMatch(/^OTP required/); // the owed save is made now
		const state = h.read();
		expect(state.users.alice).toBeUndefined();
		expect(state.lastAcceptedStep).toBe(3);
	});
});

describe("the ordinary path", () => {
	it("takes over the lock of a process that is gone, at once", () => {
		const h = harness();
		const dead = Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
		symlinkSync(`${dead}:x`, h.lock);
		const waits = vi.spyOn(Atomics, "wait");
		expect(h.gate.authorize(TOOL, h.code(), "repo")).toMatchObject({ otp: "opened" });
		expect(waits).not.toHaveBeenCalled();
		expect(existsSync(h.lock)).toBe(false);
	});

	it("leaves no lock behind after a call, a refused call or a failed write", () => {
		const h = harness();
		h.gate.authorize(TOOL, h.code(), "repo");
		expect(existsSync(h.lock)).toBe(false);
		refusal(() => h.gate.authorize(TOOL, "000000", "repo"));
		expect(existsSync(h.lock)).toBe(false);
		const write = vi.spyOn((h.gate as any).state, "write").mockImplementation(() => {
			throw new Error("disk full");
		});
		h.clock.t += 120_000;
		const r = refusal(() => h.gate.authorize(TOOL, h.code(), "carol"));
		expect(r.message).toMatch(/could not save its OTP state/);
		expect(r.busy).toBe(false);
		expect(existsSync(h.lock)).toBe(false);
		write.mockRestore();
		expect(h.gate.authorize(TOOL, h.code(), "carol")).toMatchObject({ otp: "opened" }); // the failed write spent nothing
	});

	it("never counts a code twice, however the calls come", () => {
		const h = harness();
		const opened = h.gate.authorize(TOOL, h.code(), "repo");
		expect(opened.otp).toBe("opened");
		for (const user of ["a", "b", "c"]) expect(refusal(() => h.gate.authorize(TOOL, h.code(), user)).message).toMatch(/is spent/);
		expect(h.read().lastAcceptedStep).toBe(stepAt(T0));
	});

	it("doesn't write a call's result when the lock was lost before the rename", () => {
		const h = harness();
		h.gate.authorize(TOOL, h.code(), "repo");
		const before = readFileSync(h.statePath, "utf8");
		const store = (h.gate as any).state;
		expect(() =>
			store.exclusive(() => {
				rmSync(h.lock);
				symlinkSync(`${LIVE}:other`, h.lock); // another process took it over
				store.write({ ...emptyState(), lastAcceptedStep: 99 });
			})
		).toThrow(/lock on the state file was lost/);
		expect(readFileSync(h.statePath, "utf8")).toBe(before);
		expect(readFileSync(h.statePath, "utf8")).not.toContain("99");
	});
});

describe("after a write that was refused", () => {
	it("a file that landed meanwhile (an unlock) is read again, not hidden behind the state that was meant to be written", () => {
		const h = harness();
		const locked = { ...emptyUser(), hardLock: { since: "2026-11-01T11:00:00.000Z", lockouts: 3 } };
		h.put({ ...emptyState(), users: { alice: locked } });
		const store = (h.gate as any).state;
		expect(store.read().state.users.alice).toBeDefined();
		expect(() =>
			store.exclusive(() => {
				h.put({ ...emptyState(), lastAcceptedStep: 5, users: {} }); // the unlock lands
				rmSync(h.lock);
				symlinkSync(`${LIVE}:other`, h.lock); // and the lock is another process's now
				store.write({ ...emptyState(), users: { alice: locked } });
			})
		).toThrow(/lock on the state file was lost/);
		const after = store.read();
		expect(after.ok).toBe(true);
		expect(after.state.users.alice).toBeUndefined();
		expect(after.state.lastAcceptedStep).toBe(5);
	});
});
