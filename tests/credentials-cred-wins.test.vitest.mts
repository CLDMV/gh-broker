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
import { credentialPlan, deployedUsesSystemdCreds, credentialConflicts, conflictMessage, explicitValue } from "../src/cli/credentials.ts";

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

describe("credentialConflicts: different values in the plaintext file and in the .cred", () => {
	const base = {
		needed: NAMES,
		existingFile: { "owner-read": "PLAIN-R", "owner-write": "PLAIN-W" } as Record<string, string>,
		decrypt: (n: string) => ({ "owner-read": "CRED-R", "owner-write": "CRED-W" })[n],
		given: () => false
	};

	it("names every credential whose two values differ", () => {
		expect(credentialConflicts(base)).toEqual(NAMES);
	});

	it("equal values go through silently", () => {
		expect(credentialConflicts({ ...base, decrypt: (n) => base.existingFile[n] })).toEqual([]);
	});

	it("a .cred that can't be decrypted is not different", () => {
		expect(credentialConflicts({ ...base, decrypt: () => undefined })).toEqual([]);
		expect(credentialConflicts({ ...base, decrypt: () => null })).toEqual([]);
	});

	it("a name with only one of the two is not different", () => {
		expect(credentialConflicts({ ...base, existingFile: {} })).toEqual([]);
		expect(
			credentialConflicts({ ...base, existingFile: { "owner-read": "PLAIN-R" }, decrypt: (n) => (n === "owner-write" ? "X" : undefined) })
		).toEqual([]);
	});

	it("a name whose value is given again is not compared", () => {
		expect(credentialConflicts({ ...base, given: (n) => n === "owner-read" })).toEqual(["owner-write"]);
	});

	it("the message names the credentials and the way out, and holds no value", () => {
		const msg = conflictMessage(NAMES, "/etc/x/secrets.json");
		expect(msg).toContain("owner-read, owner-write");
		expect(msg).toContain("/etc/x/secrets.json");
		expect(msg).toContain("Nothing was changed.");
		expect(msg).toContain("--secret owner-read=<token>");
		expect(msg).toContain("GH_BROKER_SECRET_OWNER_READ");
		expect(msg).toContain("--secrets-file");
		for (const v of ["PLAIN-R", "CRED-R", "PLAIN-W", "CRED-W"]) expect(msg).not.toContain(v);
	});
});

describe("the way out of a conflict works without a terminal", () => {
	const existingFile = { "owner-read": "PLAIN-R", "owner-write": "PLAIN-W" };
	const decrypt = (n: string) => ({ "owner-read": "CRED-R", "owner-write": "CRED-W" })[n];

	it("explicitValue sees --secret, the imported file and the environment", () => {
		expect(explicitValue("owner-read", { cliSecrets: { "owner-read": "A" }, imported: {}, env: {} })).toBe("A");
		expect(explicitValue("owner-read", { cliSecrets: {}, imported: { "owner-read": "B" }, env: {} })).toBe("B");
		expect(explicitValue("owner-read", { cliSecrets: {}, imported: {}, env: { GH_BROKER_SECRET_OWNER_READ: "C" } })).toBe("C");
		expect(explicitValue("owner-read", { cliSecrets: {}, imported: {}, env: {} })).toBeUndefined();
	});

	it.each([[true], [false]])("the given value wins over both stores (credWins %s), on the file backend", async (credWins) => {
		const plan = planFor({ existingFile, decrypt, credWins, cliSecrets: { "owner-read": "GIVEN" } });
		expect(await plan.storeFile()).toEqual({ "owner-read": "GIVEN", "owner-write": credWins ? "CRED-W" : "PLAIN-W" });
	});

	it.each([[true], [false]])("the given value wins over both stores (credWins %s), on systemd-creds", async (credWins) => {
		const plan = planFor({ existingFile, decrypt, credWins, env: { GH_BROKER_SECRET_OWNER_READ: "GIVEN" } });
		const encrypt = vi.fn();
		await plan.storeSystemd({ exists: () => true, encrypt });
		expect(encrypt).toHaveBeenCalledWith("owner-read", "GIVEN");
	});
});

describe("log lines", () => {
	it("a switch to the file says which values came from systemd-creds", async () => {
		const log = vi.fn();
		const plan = planFor({ existingFile: {}, credWins: true, decrypt: (n: string) => `V-${n}`, log });
		await plan.storeFile();
		expect(log).toHaveBeenCalledWith("  owner-read: migrated from systemd-creds");
	});

	it("a .cred that can't be read is replaced from the plaintext value, and the log says why", async () => {
		const log = vi.fn();
		const plan = planFor({ existingFile: { "owner-read": "P", "owner-write": "P" }, credWins: true, decrypt: () => undefined, log });
		await plan.storeSystemd({ exists: () => true, encrypt: () => {} });
		expect(log).toHaveBeenCalledWith("  owner-read: the encrypted credential can't be read; encrypted again from the plaintext file");
	});
});
