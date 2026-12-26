/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/otp-gate-rule.test.vitest.mts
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
 * Whoever has no lock changes nothing (#504): a call that would write the OTP state is refused with the code unused,
 * a call that writes nothing goes on as before, and the root commands say why and change nothing.
 */
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const faults = vi.hoisted(() => ({ lock: false }));
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	return {
		...fs,
		symlinkSync: (...args: Parameters<typeof fs.symlinkSync>) => {
			if (faults.lock)
				throw Object.assign(new Error("ENOSPC: no space left on device, symlink 'a' -> 'b'"), { code: "ENOSPC", syscall: "symlink" });
			fs.symlinkSync(...args);
		}
	};
});

const { OtpGate } = await import("../src/otp/gate.ts");
const { base32Encode, totpAt } = await import("../src/otp/totp.ts");
const { stateStore, StateBusy } = await import("../src/cli/otp.ts");
const { emptyState, emptyUser } = await import("../src/otp/state.ts");
const { otpCommand } = await import("../src/cli/otp-cli.ts");
const { agentCommand } = await import("../src/cli/agent-cli.ts");
const { config: cliConfig, makeDeps } = await import("./helpers/cli-deps.mjs");

const KEY = Buffer.from("12345678901234567890", "ascii");
const SCRUB_KEY = Buffer.from("abcdefghijklmnopqrst", "ascii");
const T0 = Date.parse("2026-11-01T12:00:00.000Z");
const TOOL = "merge_pull_request";
const ROOT = join(process.cwd(), "tmp", "otp-gate-rule-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

let dir = "";
beforeEach(() => {
	dir = mkdtempSync(join(ROOT, "case-"));
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	faults.lock = false;
	vi.restoreAllMocks();
});

const NO_SPACE = "ENOSPC: no space left on device";
const refused = (statePath: string, why: string): string =>
	`OTP could not be checked: the lock ${statePath}.lock can't be made (${why}). The code was not used; send it again once that is fixed. Nothing was run.`;

function harness(statePath = join(dir, "state.json")) {
	const config: any = {
		listen: "agents:/run/gh-broker/agents",
		upstream: "https://api.githubcopilot.com/mcp/",
		owners: { "example-org": { read: "cred:r", write: "cred:w" } },
		tools: [{ name: TOOL, mode: "write", otp: true }],
		otp: { seed: "cred:otp-seed", statePath, maxFailures: 1 },
		scrub: { agents: ["repo"], credential: "cred:scrub-pat", otpSeed: "cred:scrub-seed" }
	};
	const secrets = { has: () => true, resolve: (ref: string) => base32Encode(ref === "cred:scrub-seed" ? SCRUB_KEY : KEY) };
	const clock = { t: T0 };
	const gate = new OtpGate(config, secrets as any, { now: () => clock.t, host: "box" });
	const said = (run: () => unknown): string => {
		try {
			run();
		} catch (err) {
			return (err as Error).message;
		}
		return "";
	};
	return { gate, clock, statePath, said, code: () => totpAt(KEY, clock.t), scrubCode: () => totpAt(SCRUB_KEY, clock.t) };
}

describe("a gated call when no lock can be made", () => {
	it("is refused while the folder is missing, spends nothing, and works once the folder is there", () => {
		const h = harness(join(dir, "later", "state.json"));
		const code = h.code();
		expect(h.said(() => h.gate.authorize(TOOL, code, "repo"))).toBe(refused(h.statePath, "ENOENT: no such file or directory"));
		mkdirSync(join(dir, "later"));
		expect(h.gate.authorize(TOOL, code, "repo")).toMatchObject({ otp: "opened" });
	});

	it("says the same for a right and a wrong scrub code, and counts neither", () => {
		const h = harness();
		const code = h.scrubCode();
		faults.lock = true;
		for (const sent of [code, "000000"])
			expect(h.said(() => h.gate.authorizeOnce("scrub", sent, "repo", 0))).toBe(refused(h.statePath, NO_SPACE));
		expect(existsSync(h.statePath)).toBe(false);
		faults.lock = false;
		expect(h.gate.authorizeOnce("scrub", code, "repo", 0)).toEqual({ otp: "single-use" });
	});

	it("answers a call without a code, and one in an open window, as before", () => {
		const h = harness();
		const code = h.code();
		h.gate.authorize(TOOL, code, "repo");
		faults.lock = true;
		expect(h.gate.authorize(TOOL, code, "repo")).toMatchObject({ otp: "window" });
		const none = h.said(() => h.gate.authorize(TOOL, undefined, "repo"));
		expect(none).toContain("OTP required");
		expect(none).not.toContain("can't be made");
	});

	it("answers a locked user as before", () => {
		const h = harness();
		h.said(() => h.gate.authorize(TOOL, "000000", "repo"));
		faults.lock = true;
		expect(h.said(() => h.gate.authorize(TOOL, h.code(), "repo"))).toContain("OTP is locked for");
	});
});

describe("a root command when no lock can be made", () => {
	const statePath = () => join(dir, "state.json");
	const cfg = () => ({ ...cliConfig, otp: { seed: "cred:otp-seed", statePath: statePath() } });
	const why = () => `the lock ${statePath()}.lock can't be made (${NO_SPACE}).`;
	const deps = (over: Record<string, unknown> = {}) => {
		const store = stateStore({ uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 }, { lockWait: 50 } as any);
		return makeDeps({
			readState: (p: string) => store.read(p),
			writeState: (p: string, s: any) => store.write(p, s),
			exclusive: store.exclusive,
			...over
		});
	};
	const saved = (users: string[]): string => {
		const entry = { ...emptyUser(), failures: 1 };
		const text = JSON.stringify({ ...emptyState(), users: Object.fromEntries(users.map((user) => [user, entry])) });
		writeFileSync(statePath(), text);
		return text;
	};

	it("otp unlock with no state file says so, as before", async () => {
		faults.lock = true;
		const { d, out } = deps();
		expect(await otpCommand("unlock", ["repo"], cfg() as any, d)).toBe(0);
		expect(out).toEqual([`nothing to unlock: no state file at ${statePath()}`]);
		expect(existsSync(statePath())).toBe(false);
	});

	it("otp unlock of a user with no entry says so, as before", async () => {
		const before = saved(["other"]);
		faults.lock = true;
		const { d, out } = deps();
		expect(await otpCommand("unlock", ["repo"], cfg() as any, d)).toBe(0);
		expect(out.join("\n")).toContain("repo has no lock state; nothing to clear");
		expect(readFileSync(statePath(), "utf8")).toBe(before);
	});

	it.each([["repo"], ["--all"]])("otp unlock %s with something to save is refused and changes nothing", async (which) => {
		const before = saved(["repo"]);
		faults.lock = true;
		const { d, out } = deps();
		await expect(otpCommand("unlock", [which], cfg() as any, d)).rejects.toThrow(
			`${why()} Nothing was changed, run the command again once that is fixed.`
		);
		expect(out).toEqual([]);
		expect(readFileSync(statePath(), "utf8")).toBe(before);
	});

	it("otp unlock is refused when the entry appears after the lock couldn't be made", async () => {
		const { d } = deps({
			exclusive: () => {
				saved(["repo"]);
				throw new StateBusy(statePath(), undefined, `${statePath()}.lock`, NO_SPACE);
			}
		});
		await expect(otpCommand("unlock", ["repo"], cfg() as any, d)).rejects.toThrow(why());
	});

	it("agent remove with nothing to clear is quiet about the lock state, as before", async () => {
		faults.lock = true;
		const { d, err } = deps();
		expect(await agentCommand("remove", ["repo"], cfg() as any, d)).toBe(0);
		expect(err.join("\n")).not.toContain("lock state");
	});

	it("agent remove with an entry finishes, and says why it wasn't cleared", async () => {
		const before = saved(["repo"]);
		faults.lock = true;
		const { d, err } = deps();
		expect(await agentCommand("remove", ["repo"], cfg() as any, d)).toBe(0);
		expect(err).toContain(`repo: lock state not cleared: ${why()} "sudo gh-broker otp unlock repo" clears it later.`);
		expect(readFileSync(statePath(), "utf8")).toBe(before);
	});

	it("a lock somebody holds is reported with nothing to clear too, since its holder may be writing the entry", async () => {
		symlinkSync("1:held", `${statePath()}.lock`);
		await expect(otpCommand("unlock", ["repo"], cfg() as any, deps().d)).rejects.toThrow(`holds the lock on ${statePath()}`);
		const { d, err } = deps();
		expect(await agentCommand("remove", ["repo"], cfg() as any, d)).toBe(0);
		expect(err.join("\n")).toContain(`holds the lock on ${statePath()}`);
	});
});
