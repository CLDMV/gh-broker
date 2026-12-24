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
 * Which value the credential plan stores: a given one before the stored one, and a stored `.cred` or entry
 * of the secrets file is kept.
 */
import { describe, it, expect, vi } from "vitest";
import { credentialPlan } from "../src/cli/credentials.ts";

const NAMES = ["owner-read", "owner-write"];
const plain: Record<string, string> = { "owner-read": "PLAIN-R", "owner-write": "PLAIN-W" };

const planFor = (over: Record<string, unknown> = {}) =>
	credentialPlan({
		needed: NAMES,
		optional: new Set(),
		cliSecrets: {},
		imported: {},
		env: {},
		existingFile: plain,
		mints: () => false,
		mint: async () => "",
		appKeyName: undefined,
		nonInteractive: true,
		promptHidden: async () => "",
		log: () => {},
		...over
	});

describe("what the plan stores", () => {
	it("with the secrets file: its entries stay", async () => {
		expect(await planFor().storeFile()).toEqual(plain);
	});

	it("with systemd-creds: a stored .cred is kept", async () => {
		const encrypt = vi.fn();
		await planFor({ existingFile: {} }).storeSystemd({ exists: () => true, encrypt });
		expect(encrypt).not.toHaveBeenCalled();
	});

	it("a value given for the run wins over the stored one", async () => {
		const plan = planFor({ cliSecrets: { "owner-read": "GIVEN" } });
		expect((await plan.storeFile())["owner-read"]).toBe("GIVEN");
		const encrypt = vi.fn();
		await plan.storeSystemd({ exists: () => true, encrypt });
		expect(encrypt).toHaveBeenCalledWith("owner-read", "GIVEN");
	});
});
