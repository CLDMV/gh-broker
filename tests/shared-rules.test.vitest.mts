/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/shared-rules.test.vitest.mts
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

/** The functions that answer one question each for the installer and the commands (#428). */
import { describe, it, expect, afterAll } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { backendOf, tokenFrom } from "../src/secrets.ts";
import { credFile, credNamesIn, credsDirOf, credsIn } from "../src/cli/cred-files.ts";
import { textIfThere } from "../src/cli/exists.ts";
import { credentialPlan, explicitValue, type CredentialPlanOptions } from "../src/cli/credentials.ts";
import { configChanged, guardedConfig } from "../src/cli/store-lock.ts";
import { drop, world } from "./helpers/install-world.mts";

afterAll(() => drop("shared-rules-tests"));
const at = (): ReturnType<typeof world> => world("shared-rules-tests");

describe("which storage a config names", () => {
	it.each([
		[null, "systemd-creds"],
		[{}, "systemd-creds"],
		[{ secrets: {} }, "systemd-creds"],
		[{ secrets: { provider: "file" as const } }, "file"]
	])("%j: %s", (config, backend) => {
		expect(backendOf(config)).toBe(backend);
	});
});

describe("a stored value", () => {
	it.each([
		["x", "x"],
		["x\n", "x"],
		["x\r\n", "x"],
		["x\n\n", "x\n"],
		["\n", undefined],
		["", undefined]
	])("%j", (stored, token) => {
		expect(tokenFrom(stored)).toBe(token);
	});
});

describe("the .cred files", () => {
	it("lie in creds beside the config", () => {
		expect(credsIn("/a")).toBe("/a/creds");
		expect(credsDirOf("/a/config.json")).toBe("/a/creds");
		expect(credFile("/a/creds", "x")).toBe("/a/creds/x.cred");
	});

	it("are named by their file, and a missing folder has none", () => {
		const w = at();
		expect(credNamesIn(w.creds)).toEqual([]);
		mkdirSync(w.creds);
		for (const file of ["a.cred", "b.cred.new", "c"]) writeFileSync(join(w.creds, file), "");
		expect(credNamesIn(w.creds)).toEqual(["a"]);
		expect(() => credNamesIn(join(w.creds, "a.cred"))).toThrow("ENOTDIR");
	});
});

describe("a text that may not be there", () => {
	it("is undefined only for a file that doesn't exist", () => {
		const w = at();
		expect(textIfThere(w.config)).toBeUndefined();
		writeFileSync(w.config, "x");
		expect(textIfThere(w.config)).toBe("x");
		expect(() => textIfThere(w.etc)).toThrow("EISDIR");
	});
});

describe("where a value comes from", () => {
	it("given: --secret, then --secrets-file, then the environment", () => {
		const env = { GH_BROKER_SECRET_A: "env" };
		expect(explicitValue("a", { cliSecrets: { a: "flag" }, imported: { a: "file" }, env })).toBe("flag");
		expect(explicitValue("a", { cliSecrets: {}, imported: { a: "file" }, env })).toBe("file");
		expect(explicitValue("a", { cliSecrets: {}, imported: { a: 1 }, env })).toBe("env");
		expect(explicitValue("a", { cliSecrets: {}, env: {} })).toBeUndefined();
	});

	it("is said by the plan for each name", async () => {
		const options: CredentialPlanOptions = {
			needed: ["given", "minted", "file", "decrypted", "typed", "optional", "skipped"],
			optional: new Set(["optional", "skipped"]),
			cliSecrets: { given: "g" },
			imported: {},
			env: {},
			existingFile: { file: "f" },
			decrypt: (name) => (name === "decrypted" ? "d" : null),
			mints: (name) => name === "minted",
			mint: async () => "m",
			appKeyName: undefined,
			nonInteractive: false,
			promptHidden: async (q) => (q.includes("skipped") ? "" : "t"),
			log: () => {}
		};
		const plan = credentialPlan(options);
		await plan.storeSystemd({ exists: () => false, encrypt: () => {} });
		expect(options.needed.map((n) => plan.source(n))).toEqual(["given", "minted", "file", "decrypted", "typed", "typed", undefined]);
	});
});

describe("a config that changed", () => {
	it.each([
		["the same text", "x", "x", false],
		["other text", "x", "y", true],
		["one that appeared", undefined, "y", true],
		["one that disappeared", "x", undefined, true],
		["none before and none now", undefined, undefined, false]
	])("%s", (_what, seen, now, changed) => {
		expect(configChanged("/x", seen, () => now)).toBe(changed);
	});

	const guarded = (path: string): ReturnType<typeof guardedConfig> =>
		guardedConfig({ path: () => path, write: (p, text) => writeFileSync(p, text), placeOf: (p) => p });

	it("a command that saw none doesn't write over one that appeared", () => {
		const w = at();
		const config = guarded(w.config);
		expect(() => config.read()).toThrow("ENOENT");
		writeFileSync(w.config, "theirs");
		expect(() => config.write("mine")).toThrow(`the config ${w.config} was changed meanwhile`);
		expect(textIfThere(w.config)).toBe("theirs");
	});

	it("a command doesn't bring back one that disappeared", () => {
		const w = at();
		writeFileSync(w.config, "x");
		const config = guarded(w.config);
		config.read();
		rmSync(w.config);
		expect(() => config.write("mine")).toThrow("was changed meanwhile");
		expect(textIfThere(w.config)).toBeUndefined();
	});
});
