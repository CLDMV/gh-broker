/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/credentials-switch-as-released.test.vitest.mts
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
 * Which store counts on a switch of backend is as released (#400 replaces files as a whole, it
 * doesn't change this): a value in the plaintext secrets file is taken before the same name's
 * `.cred`, a `.cred` is kept only when the file has no entry for it, and different values in the
 * two never stop the run.
 */
import { describe, it, expect, vi } from "vitest";
import { credentialPlan } from "../src/cli/credentials.ts";

const NAMES = ["owner-read", "owner-write"];
const plain: Record<string, string> = { "owner-read": "PLAIN-R", "owner-write": "PLAIN-W" };
const cred: Record<string, string> = { "owner-read": "CRED-R", "owner-write": "CRED-W" };

const planFor = (over: Record<string, unknown> = {}) =>
	credentialPlan({
		needed: NAMES,
		optional: new Set(),
		cliSecrets: {},
		imported: {},
		env: {},
		existingFile: plain,
		decrypt: (n: string) => cred[n],
		mints: () => false,
		mint: async () => "",
		appKeyName: undefined,
		nonInteractive: true,
		promptHidden: async () => "",
		log: () => {},
		...over
	});

describe("a switch of backend as released", () => {
	it("to the file: the plaintext entries stay, whatever the .cred holds", async () => {
		expect(await planFor().storeFile()).toEqual(plain);
	});

	it("to the file: a name only the .cred has is taken from it", async () => {
		expect(await planFor({ existingFile: { "owner-read": "PLAIN-R" } }).storeFile()).toEqual({
			"owner-read": "PLAIN-R",
			"owner-write": "CRED-W"
		});
	});

	it("to systemd-creds: the plaintext value is encrypted over a .cred that differs, with no stop", async () => {
		const encrypt = vi.fn();
		const stored = await planFor().storeSystemd({ exists: () => true, encrypt });
		expect(stored).toEqual(NAMES);
		expect(encrypt).toHaveBeenCalledWith("owner-read", "PLAIN-R");
		expect(encrypt).toHaveBeenCalledWith("owner-write", "PLAIN-W");
	});

	it("to systemd-creds: a .cred with no plaintext entry is kept", async () => {
		const encrypt = vi.fn();
		await planFor({ existingFile: {} }).storeSystemd({ exists: () => true, encrypt });
		expect(encrypt).not.toHaveBeenCalled();
	});

	it("a value given for the run wins over both", async () => {
		const plan = planFor({ cliSecrets: { "owner-read": "GIVEN" } });
		expect((await plan.storeFile())["owner-read"]).toBe("GIVEN");
		const encrypt = vi.fn();
		await plan.storeSystemd({ exists: () => true, encrypt });
		expect(encrypt).toHaveBeenCalledWith("owner-read", "GIVEN");
	});
});
