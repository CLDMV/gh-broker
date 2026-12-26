/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-gate.test.vitest.mts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:21:38-08:00 (1796192498)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub gate's single-use mode (design #291 §2): one code from the SEPARATE scrub seed,
 * spent at once, no window, `notBefore` checked without spending or counting, its own
 * bad-code counters and lockouts, the shared hard lock, and the durable write before the
 * success is returned.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OtpGate, OtpRefusal } from "../src/otp/gate.ts";
import { base32Encode, stepAt, totpAt } from "../src/otp/totp.ts";
import { emptyState, emptyUser, spendRecentCodes, withoutUser, type OtpState } from "../src/otp/state.ts";
import { freeDisk, fullDiskAt } from "./helpers/full-disk.mts";

vi.mock("node:fs", async (original) => (await import("./helpers/full-disk.mts")).fullDisk(await original()));

const KEY = Buffer.from("12345678901234567890", "ascii"); // the normal seed
const KEY2 = Buffer.from("abcdefghijklmnopqrst", "ascii"); // the scrub seed
const SEED = base32Encode(KEY);
const SEED2 = base32Encode(KEY2);
const T0 = Date.parse("2026-12-01T12:00:00.000Z"); // an exact 30 s step boundary
const MIN = 60_000;
const TOOL = "session_open"; // a scrub consuming action
const NORMAL_TOOL = "merge_pull_request";

const ROOT = join(process.cwd(), "tmp", "scrub-gate-tests");
let n = 0;

function makeConfig(dir: string): any {
	return {
		listen: "agents:/run/gh-broker/agents",
		upstream: "https://api.githubcopilot.com/mcp/",
		owners: { cldmv: { read: "cred:r", write: "cred:w" } },
		tools: [
			{ name: NORMAL_TOOL, mode: "write", otp: true },
			{ name: "scrub", mode: "write", custom: true, enabled: true },
			{ name: "otp_status", mode: "read", custom: true }
		],
		otp: { seed: "cred:otp-seed", statePath: join(dir, "state.json") },
		scrub: { agents: ["repo"], credential: "cred:scrub-pat", otpSeed: "cred:scrub-seed" }
	};
}

function harness(opts: { statePath?: string; withScrub?: boolean; withOtp?: boolean } = {}) {
	const dir = join(ROOT, `case-${n++}`);
	mkdirSync(dir, { recursive: true });
	const clock = { t: T0 };
	const secrets = {
		has: vi.fn(() => true),
		resolve: vi.fn((ref: string) => (ref === "cred:otp-seed" ? SEED : ref === "cred:scrub-seed" ? SEED2 : "token"))
	};
	const config = makeConfig(dir);
	if (opts.statePath) config.otp.statePath = opts.statePath;
	if (opts.withScrub === false) delete config.scrub;
	if (opts.withOtp === false) delete config.otp;
	const make = () => new OtpGate(config, secrets as any, { now: () => clock.t, host: "box" });
	const gate = make();
	const statePath = opts.statePath ?? join(dir, "state.json");
	const readState = (): OtpState => JSON.parse(readFileSync(statePath, "utf8"));
	const scrubCode = (at = clock.t) => totpAt(KEY2, at);
	const normalCode = (at = clock.t) => totpAt(KEY, at);
	/** authorizeOnce() as `user` (default "repo"), with `notBefore` defaulting to the step's own start. */
	const once = (c: unknown, notBefore = stepAt(clock.t) * 30_000, user = "repo", tool = TOOL, g = gate) =>
		g.authorizeOnce(tool, c, user, notBefore);
	const auth = (c: unknown, user = "repo", tool = NORMAL_TOOL, g = gate) => g.authorize(tool, c, user);
	const step = () => stepAt(clock.t);
	return { dir, clock, secrets, config, gate, make, statePath, readState, scrubCode, normalCode, once, auth, step };
}

/** Run fn and return the OtpRefusal it throws. */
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

describe("authorizeOnce spends one code at once", () => {
	it("accepts a fresh scrub code, persists the step, and opens no window", () => {
		const h = harness();
		const out = h.once(h.scrubCode());
		expect(out).toEqual({ otp: "single-use" });
		const state = h.readState();
		expect(state.scrub?.lastAcceptedStep).toBe(h.step());
		// The normal seed's spend marker and the user's normal record are untouched.
		expect(state.lastAcceptedStep).toBe(0);
		expect(state.users).toEqual({});
		// No window exists, and none is scanned: the status shows none open.
		expect(h.gate.status("repo").openWindows).toBe(0);
	});

	it("refuses the same code again as spent, without counting it", () => {
		const h = harness();
		h.once(h.scrubCode());
		const err = refusal(() => h.once(h.scrubCode()));
		expect(err.audit.otp).toBe("single-use");
		expect(err.message).toMatch(/is spent/);
		expect(h.readState().scrub?.users).toEqual({});
	});

	it("is refused for a normal-seed code, and counts it", () => {
		const h = harness();
		const err = refusal(() => h.once(h.normalCode()));
		expect(err.message).toMatch(/1 of 5 bad codes/);
		const state = h.readState();
		expect(state.scrub?.users.repo?.failures).toBe(1);
		// Nothing was spent: a good code still works.
		expect(h.once(h.scrubCode())).toEqual({ otp: "single-use" });
	});

	it("a scrub code never satisfies a gated call, and counts there", () => {
		const h = harness();
		const err = refusal(() => h.auth(h.scrubCode()));
		expect(err.message).toMatch(/not accepted \(1 of 5 bad codes/);
		expect(h.readState().users.repo?.failures).toBe(1);
		expect(h.readState().scrub).toBeUndefined();
	});

	it("a window code is never accepted (no window scan), and the accepted code opens no window", () => {
		const h = harness();
		// A normal window is open with this code; the scrub gate must not scan for it.
		h.auth(h.normalCode());
		const err = refusal(() => h.once(h.normalCode()));
		expect(err.message).toMatch(/bad codes/);
		// And once the scrub gate spent a code, no window lets anything ride on it.
		const code = h.scrubCode();
		h.once(code);
		const again = refusal(() => h.auth(code));
		expect(again.message).toMatch(/bad codes/);
		expect(h.gate.status("repo").openWindows).toBe(1); // only the normal one
	});
});

describe("notBefore", () => {
	it("refuses a code that predates the reservation without spending or counting", () => {
		const h = harness();
		const err = refusal(() => h.once(h.scrubCode(), h.step() * 30_000 + 1));
		expect(err.message).toMatch(/predates its reservation/);
		expect(err.audit.otp).toBe("single-use");
		// Nothing was written: no state file exists yet, so nothing was spent or counted.
		expect(existsSync(h.statePath)).toBe(false);
		// The very same code passes once the boundary itself is notBefore (counter × 30 s ≥ notBefore).
		expect(h.once(h.scrubCode(), h.step() * 30_000)).toEqual({ otp: "single-use" });
	});

	it("accepts a code generated after the reservation and refuses an older one", () => {
		const h = harness();
		// The reservation's createdAt is now: the current step's code started before it.
		const err = refusal(() => h.once(h.scrubCode(), h.clock.t + 1));
		expect(err.message).toMatch(/predates its reservation/);
		h.clock.t += 30_000;
		// The user generates the next code after seeing the reserve result: it passes.
		expect(h.once(h.scrubCode(), h.clock.t - 30_000 + 1)).toEqual({ otp: "single-use" });
	});
});

describe("separate counters, shared hard lock", () => {
	it("counts bad codes per seed: the other gate keeps working", () => {
		const h = harness();
		for (let i = 0; i < 4; i++) refusal(() => h.once("000000"));
		expect(h.readState().scrub?.users.repo?.failures).toBe(4);
		// The normal gate is untouched by the scrub seed's counter...
		expect(h.auth(h.normalCode())).toMatchObject({ otp: "opened" });
		// ...and the scrub gate is untouched by the normal seed's counter.
		const h2 = harness();
		for (let i = 0; i < 4; i++) refusal(() => h2.auth("000000"));
		expect(h2.readState().users.repo?.failures).toBe(4);
		expect(h2.once(h2.scrubCode())).toEqual({ otp: "single-use" });
	});

	it("locks each seed separately: a scrub lockout does not block a gated call", () => {
		const h = harness();
		for (let i = 0; i < 5; i++) refusal(() => h.once("000000"));
		const locked = refusal(() => h.once(h.scrubCode()));
		expect(locked.message).toMatch(/OTP is locked for \d+ more minute/);
		// The normal gate still runs: the lockout is the scrub seed's own.
		expect(h.auth(h.normalCode())).toMatchObject({ otp: "opened" });
	});

	it("a hard lock from the scrub seed blocks both gates, and lives in the shared record", () => {
		const h = harness();
		for (let round = 0; round < 3; round++) {
			for (let i = 0; i < 5; i++) refusal(() => h.once("000000"));
			h.clock.t += 11 * MIN; // past the short lockout
		}
		// The third lockout hardened: the shared record (the normal half) carries it.
		const state = h.readState();
		expect(state.users.repo?.hardLock).toMatchObject({ lockouts: 3 });
		expect(state.scrub?.users.repo?.hardLock ?? null).toBeNull();
		expect(h.gate.hardLockRefusal("repo")).toBeDefined();
		expect(refusal(() => h.auth(h.normalCode())).message).toMatch(/locked for repo/);
		expect(refusal(() => h.once(h.scrubCode())).message).toMatch(/locked for repo/);
		// The shared lock's refusal keeps the shared marker (it is not a single-use outcome)...
		expect(refusal(() => h.once(h.scrubCode())).audit.otp).toBe("hard-locked");
		// ...and an unlock clears both halves.
		const cleared = withoutUser(state, "repo");
		expect(cleared.users).toEqual({});
		expect(cleared.scrub?.users).toEqual({});
	});

	it("a hard lock from the normal seed blocks the scrub gate too", () => {
		const h = harness();
		for (let round = 0; round < 3; round++) {
			for (let i = 0; i < 5; i++) refusal(() => h.auth("000000"));
			h.clock.t += 11 * MIN;
		}
		expect(h.gate.hardLockRefusal("repo")).toBeDefined();
		expect(refusal(() => h.once(h.scrubCode())).message).toMatch(/locked for repo/);
	});
});

describe("persistence", () => {
	it("refuses the call when the step cannot be persisted, and the code is then spent", () => {
		// A full disk: the lock can be made, the temp file can't.
		const h = harness({ statePath: fullDiskAt(join(ROOT, "no-such-scrub-dir", "state.json")) });
		const code = h.scrubCode();
		const err = refusal(() => h.once(code));
		expect(err.message).toBe("OTP could not be checked: the broker could not save its OTP state. Nothing was run.");
		expect(err.audit.otp).toBe("single-use");
		// The step counts as spent in memory even though the write failed (the same contract
		// as the normal gate), so a retry after the disk recovers cannot replay the code.
		freeDisk(join(ROOT, "no-such-scrub-dir", "state.json"));
		expect(refusal(() => h.once(code)).message).toMatch(/is spent/);
	});

	it("keeps the scrub seed's spend marker separate from the normal seed's", () => {
		const h = harness();
		const code2 = h.scrubCode();
		h.once(code2);
		// A normal window at the next step does not un-spend or spend the scrub seed.
		h.clock.t += 30_000;
		expect(h.auth(h.normalCode())).toMatchObject({ otp: "opened" });
		const state = h.readState();
		expect(state.lastAcceptedStep).toBe(h.step());
		expect(state.scrub?.lastAcceptedStep).toBe(h.step() - 1);
		// And the scrub gate's own marker refuses an older scrub code even while the normal
		// gate's marker is ahead (notBefore stays at the accepted step's start, so the spent
		// check is what refuses).
		expect(refusal(() => h.once(code2, (h.step() - 1) * 30_000)).message).toMatch(/is spent/);
	});

	it("a state file without a scrub half reads as all-zero and accepts the first code", () => {
		const h = harness();
		// A file written before the scrub gate existed.
		writeFileSync(h.statePath, JSON.stringify(emptyState()));
		expect(h.once(h.scrubCode())).toEqual({ otp: "single-use" });
	});
});

describe("the scrub gate without config.scrub", () => {
	it("fails closed on a plain error, not a refusal", () => {
		const h = harness({ withScrub: false });
		expect(() => h.once(h.scrubCode())).toThrow(/config.scrub is missing/);
	});
});

describe("the shared unsaved marker", () => {
	it("a scrub counter that cannot be saved blocks the normal gate too, until the flush lands", () => {
		// A bad scrub code cannot be counted: there is no room to save the state file, so the counter lives in memory only and the user is marked unsaved.
		const h = harness({ statePath: fullDiskAt(join(ROOT, "no-such-shared-dir", "state.json")) });
		const err = refusal(() => h.once("000000"));
		expect(err.audit.otp).toBe("single-use");
		expect(err.message).toMatch(/1 of 5 bad codes/);
		// The user is now unsaved, so the NORMAL gate refuses too — its flush attempt fails
		// the same way while the disk is still full.
		const normal = refusal(() => h.auth(h.normalCode()));
		expect(normal.audit.otp).toBe("refused");
		// Once there is room, the flush lands on the next attempt (the scrub counter
		// with it) and the normal gate runs again.
		freeDisk(join(ROOT, "no-such-shared-dir", "state.json"));
		expect(h.auth(h.normalCode())).toMatchObject({ otp: "opened" });
		expect(h.readState().scrub?.users.repo?.failures).toBe(1); // the scrub counter landed with the flush
	});
});

describe("notBefore hardening", () => {
	it("refuses a non-finite notBefore instead of failing open", () => {
		const h = harness();
		const err = refusal(() => h.once(h.scrubCode(), Number.NaN));
		expect(err.message).toMatch(/predates its reservation/);
		expect(err.audit.otp).toBe("single-use");
		// Nothing was spent or written.
		expect(existsSync(h.statePath)).toBe(false);
	});
});

describe("a gate whose OTP config disappears", () => {
	it("refuses fail closed with a real refusal, never a thrown undefined", () => {
		const h = harness();
		// A shared hard lock on disk, then the gate's OTP config vanishes: hardLockRefusal
		// can no longer name a refusal, and the gate must still refuse with one.
		writeFileSync(
			h.statePath,
			JSON.stringify({ ...emptyState(), users: { repo: { ...emptyUser(), hardLock: { since: "2026-12-01T12:00:00.000Z", lockouts: 3 } } } })
		);
		(h.gate as unknown as { config: { otp?: unknown } }).config.otp = undefined;
		const err = refusal(() => h.once(h.scrubCode()));
		expect(err.message).toMatch(/could not say why/);
		expect(err.audit.otp).toBe("hard-locked");
	});
});

describe("spendRecentCodes (the CLI's spend)", () => {
	it("spends both seeds' markers, and creates the scrub half when the file had none", () => {
		const now = T0 + 30_000;
		const spent = spendRecentCodes(emptyState(), now);
		expect(spent.lastAcceptedStep).toBe(stepAt(now) + 1);
		expect(spent.scrub?.lastAcceptedStep).toBe(stepAt(now) + 1);
		// An existing scrub marker rises to the same spend, never down.
		const ahead = spendRecentCodes({ ...emptyState(), lastAcceptedStep: stepAt(now) + 5, scrub: { lastAcceptedStep: 2, users: {} } }, now);
		expect(ahead.lastAcceptedStep).toBe(stepAt(now) + 5);
		expect(ahead.scrub?.lastAcceptedStep).toBe(stepAt(now) + 1);
	});
});
