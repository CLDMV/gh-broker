/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/credentials-cred-wins.test.vitest.mts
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
 * When the deployed config uses systemd-creds, an existing `.cred` wins over the same name in a
 * plaintext file left behind (#400), on either backend. A `.cred` that can't be decrypted never
 * costs the plaintext value, which may be the last copy.
 */
import { describe, it, expect, vi } from "vitest";
import { credentialPlan, deployedUsesSystemdCreds } from "../src/cli/credentials.ts";

const NAMES = ["owner-read", "owner-write"];

const planFor = (over: Record<string, unknown>) =>
	credentialPlan({
		needed: NAMES,
		optional: new Set(),
		cliSecrets: {},
		imported: {},
		env: {},
		existingFile: {},
		decrypt: () => undefined,
		mints: () => false,
		mint: async () => "",
		appKeyName: undefined,
		nonInteractive: true,
		promptHidden: async () => "",
		log: () => {},
		...over
	});

describe("the .cred wins when the deployed config uses systemd-creds", () => {
	const older = { "owner-read": "OLDER", "owner-write": "OLDER" };
	const newer: Record<string, string> = { "owner-read": "NEWER-R", "owner-write": "NEWER-W" };

	it("a switch to the file takes the .cred values over the leftover plaintext", async () => {
		const plan = planFor({ existingFile: older, credWins: true, decrypt: (n: string) => newer[n] });
		expect(await plan.storeFile()).toEqual(newer);
	});

	it("without it the plaintext file is the one in force and wins, as before", async () => {
		const plan = planFor({ existingFile: older, credWins: false, decrypt: (n: string) => newer[n] });
		expect(await plan.storeFile()).toEqual(older);
	});

	it("a name whose .cred can't be decrypted keeps its plaintext value", async () => {
		const plan = planFor({ existingFile: older, credWins: true, decrypt: (n: string) => (n === "owner-read" ? newer[n] : undefined) });
		expect(await plan.storeFile()).toEqual({ "owner-read": "NEWER-R", "owner-write": "OLDER" });
	});

	it("a kept .cred that can't be decrypted is encrypted again from the plaintext value", async () => {
		const plan = planFor({ existingFile: older, credWins: true, decrypt: () => undefined });
		const encrypt = vi.fn();
		const stored = await plan.storeSystemd({ exists: () => true, encrypt });
		expect(stored).toEqual(NAMES);
		expect(encrypt).toHaveBeenCalledWith("owner-read", "OLDER");
		expect(encrypt).toHaveBeenCalledWith("owner-write", "OLDER");
	});

	it("a kept .cred that decrypts is kept, with no encrypt", async () => {
		const plan = planFor({ existingFile: older, credWins: true, decrypt: (n: string) => newer[n] });
		const encrypt = vi.fn();
		await plan.storeSystemd({ exists: () => true, encrypt });
		expect(encrypt).not.toHaveBeenCalled();
	});
});

describe("deployedUsesSystemdCreds", () => {
	it("a first install: no", () => expect(deployedUsesSystemdCreds(null)).toBe(false));
	it("systemd-creds named: yes", () => expect(deployedUsesSystemdCreds({ secrets: { provider: "systemd-creds" } })).toBe(true));
	it("no provider named means systemd-creds to the daemon: yes", () => {
		expect(deployedUsesSystemdCreds({})).toBe(true);
		expect(deployedUsesSystemdCreds({ secrets: {} })).toBe(true);
	});
	it("file: no", () => expect(deployedUsesSystemdCreds({ secrets: { provider: "file" } })).toBe(false));
});
