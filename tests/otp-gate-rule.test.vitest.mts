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
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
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
const { stateStore } = await import("../src/cli/otp.ts");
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
	`OTP could not be checked: the lock ${statePath}.lock can't be made (${why}). The code was not used; send it again. Nothing was run.`;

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
		expect(none).toContain("one-time code");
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
	const missing = () => join(dir, "later", "state.json");
	const deps = () => {
		const store = stateStore({ uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
		return makeDeps({
			readState: (p: string) => store.read(p),
			writeState: (p: string, s: any) => store.write(p, s),
			exclusive: store.exclusive
		});
	};
	const why = () => `the lock ${missing()}.lock can't be made (ENOENT: no such file or directory).`;

	it("otp unlock says why and changes nothing", async () => {
		const { d } = deps();
		const cfg = { ...cliConfig, otp: { seed: "cred:otp-seed", statePath: missing() } };
		await expect(otpCommand("unlock", ["repo"], cfg as any, d)).rejects.toThrow(
			`${why()} Nothing was changed, run the command again once that is fixed.`
		);
	});

	it("agent remove finishes, and says why the entry wasn't cleared", async () => {
		const { d, err } = deps();
		const cfg = { ...cliConfig, otp: { seed: "cred:otp-seed", statePath: missing() } };
		expect(await agentCommand("remove", ["repo"], cfg as any, d)).toBe(0);
		expect(err).toContain(`repo: lock state not cleared: ${why()} "sudo gh-broker otp unlock repo" clears it later.`);
	});
});
