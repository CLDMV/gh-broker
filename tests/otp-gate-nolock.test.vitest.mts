/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/otp-gate-nolock.test.vitest.mts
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
 * The OTP gate when the lock file can't be created (disk full, no permission): a call that would
 * change the OTP state is refused, and its code is neither used nor counted. The lock file's
 * creation is made to fail here; the state file itself could be written normally.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const fsState = vi.hoisted(() => ({ failLock: false }));
vi.mock("node:fs", async (original) => {
	const real = (await original()) as typeof import("node:fs");
	return {
		...real,
		symlinkSync: (...args: Parameters<typeof real.symlinkSync>) => {
			if (fsState.failLock) throw Object.assign(new Error("EACCES: permission denied, symlink"), { code: "EACCES" });
			return real.symlinkSync(...args);
		}
	};
});

const { OtpGate, OtpRefusal } = await import("../src/otp/gate.ts");
const { base32Encode, totpAt } = await import("../src/otp/totp.ts");

const KEY = Buffer.from("12345678901234567890", "ascii");
const T0 = Date.parse("2026-11-01T12:00:00.000Z");
const TOOL = "merge_pull_request";
const ROOT = join(process.cwd(), "tmp", "otp-gate-nolock-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

describe("without a lock file", () => {
	it("a right and a wrong code are refused alike, neither is used or counted, and the right one works once a lock can be made", () => {
		fsState.failLock = true;
		vi.spyOn(console, "error").mockImplementation(() => {});
		const statePath = join(ROOT, "state.json");
		const config: any = {
			listen: "agents:/run/gh-broker/agents",
			upstream: "https://api.githubcopilot.com/mcp/",
			owners: { cldmv: { read: "cred:r", write: "cred:w" } },
			tools: [{ name: TOOL, mode: "write", otp: true }],
			otp: { seed: "cred:otp-seed", statePath }
		};
		const secrets = { has: () => true, resolve: () => base32Encode(KEY) };
		const gate = new OtpGate(config, secrets as any, { now: () => T0, host: "box" });
		const said = [totpAt(KEY, T0), "000000"].map((code) => {
			try {
				gate.authorize(TOOL, code, "repo");
			} catch (err) {
				expect(err).toBeInstanceOf(OtpRefusal);
				return (err as Error).message;
			}
		});
		expect(said[0]).toContain(`${statePath}.lock can't be made (EACCES`);
		expect(said[1]).toBe(said[0]);
		expect(existsSync(statePath)).toBe(false);
		fsState.failLock = false;
		expect(gate.authorize(TOOL, totpAt(KEY, T0), "repo")).toMatchObject({ otp: "opened" });
	});
});
