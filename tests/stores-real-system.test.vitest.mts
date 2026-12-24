/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/stores-real-system.test.vitest.mts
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

/** The effects of realStoresIo that need root and a systemd host, with system.ts replaced. */
import { describe, it, expect, vi, beforeEach } from "vitest";

const sys = vi.hoisted(() => ({
	run: vi.fn(),
	has: vi.fn(),
	systemdCredsReplace: vi.fn(),
	writeCredsDropin: vi.fn(),
	removeCredsDropin: vi.fn()
}));
vi.mock("../src/cli/system.ts", async (original) => ({ ...(await original<object>()), ...sys }));

const { realStoresIo } = await import("../src/cli/stores-real.ts");

const io = realStoresIo({
	filePath: "/nowhere/secrets.json",
	configDir: "/nowhere",
	credsDir: "/nowhere/creds",
	svcGroup: "unused",
	appDir: "/nowhere/app",
	writeConfig: () => {},
	removeFile: () => {},
	log: () => {}
});

beforeEach(() => {
	for (const f of Object.values(sys)) f.mockReset();
});

describe("the credential effects", () => {
	it("writeCred, writeDropin and removeDropin", () => {
		io.writeCred("a", "V");
		expect(sys.systemdCredsReplace).toHaveBeenCalledWith("a", "V", "/nowhere/creds/a.cred");
		io.writeDropin(["a"]);
		expect(sys.writeCredsDropin).toHaveBeenCalledWith(["a"], "/nowhere/creds");
		io.removeDropin();
		expect(sys.removeCredsDropin).toHaveBeenCalledTimes(1);
	});
	it("cryptWorks: only when a test value comes back", () => {
		const answers = (encrypt: object, decrypt: object): boolean => {
			sys.run.mockReset();
			sys.run.mockReturnValueOnce(encrypt).mockReturnValueOnce(decrypt);
			return io.cryptWorks();
		};
		sys.has.mockReturnValue(true);
		expect(answers({ status: 0, stdout: "blob" }, { status: 0, stdout: "test-value" })).toBe(true);
		expect(answers({ status: 1, stdout: "" }, { status: 0, stdout: "test-value" })).toBe(false);
		expect(answers({ status: 0, stdout: "blob" }, { status: 1, stdout: "" })).toBe(false);
		expect(answers({ status: 0, stdout: "blob" }, { status: 0, stdout: "other" })).toBe(false);
		sys.has.mockReturnValue(false);
		expect(answers({ status: 0, stdout: "blob" }, { status: 0, stdout: "test-value" })).toBe(false);
	});
});
