/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/store-commands.test.vitest.mts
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
 * The writes of the `gh-broker` commands under the one lock (#453), and when `otp rotate` and
 * `otp setup --scrub` leave the running service alone (#428).
 */
import { describe, it, expect, vi, afterAll, afterEach } from "vitest";
import { existsSync, readFileSync, readlinkSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ConfigLayer } from "../src/cli/config-merge.ts";

const made = vi.hoisted(() => ({ dropins: [] as string[][] }));
vi.mock("../src/cli/system.ts", async (importOriginal) => {
	const real = await importOriginal<typeof import("../src/cli/system.ts")>();
	const { writeFileSync: write } = await import("node:fs");
	return {
		...real,
		requireGid: () => process.getgid?.() ?? 0,
		systemdCredsEncrypt: (_name: string, value: string, file: string) => write(file, value),
		writeCredsDropin: (names: string[]) => void made.dropins.push(names),
		trySystemdCredDecrypt: (name: string) => (name === "acme-read" ? null : "x")
	};
});

const { realDeps, storeCredential, dropCredential } = await import("../src/cli/real-deps.ts");
const { dropSecretsEntry } = await import("../src/cli/secret-store.ts");
const { otpCommand } = await import("../src/cli/otp-cli.ts");
const { guardedConfig, checkedSeedIo } = await import("../src/cli/store-lock.ts");
const { makeDeps, config } = await import("./helpers/cli-deps.mjs");
const { world, drop, deploy, putCred, ME, GID } = await import("./helpers/install-world.mts");

afterAll(() => drop("store-commands-tests"));
afterEach(() => {
	delete process.env.GH_BROKER_CONFIG;
	made.dropins.length = 0;
});
const at = () => {
	const w = world("store-commands-tests");
	process.env.GH_BROKER_CONFIG = w.config;
	deploy(w);
	return w;
};

describe("guardedConfig", () => {
	const guard = (path: string, seen: string[]) =>
		guardedConfig({
			path: () => path,
			placeOf: (p) => p,
			write: (p, text) => {
				seen.push(readlinkSync(`${p}.lock`));
				writeFileSync(p, text);
			}
		});

	it("writes under the lock, twice in a row", () => {
		const w = at();
		const locks: string[] = [];
		const g = guard(w.config, locks);
		g.read();
		g.write("one");
		g.write("two");
		expect(readFileSync(w.config, "utf8")).toBe("two");
		expect(locks.every((l) => l.startsWith(`${process.pid}:`))).toBe(true);
		expect(existsSync(`${w.config}.lock`)).toBe(false);
	});

	it("locks a config reached through a linked folder where it really is", () => {
		const w = at();
		symlinkSync(w.etc, join(w.dir, "alias"));
		let lock = "";
		let real = "";
		const g = guardedConfig({
			path: () => join(w.dir, "alias", "config.json"),
			write: (_path, _text, place) => {
				real = place;
				lock = readlinkSync(`${w.config}.lock`);
			}
		});
		g.write("x");
		expect(real).toBe(w.config);
		expect(lock.startsWith(`${process.pid}:`)).toBe(true);
	});

	it("never writes over a config that changed since it was read", () => {
		const w = at();
		const g = guard(w.config, []);
		g.read();
		writeFileSync(w.config, "theirs");
		expect(() => g.write("mine")).toThrow(`the config ${w.config} was changed meanwhile`);
		expect(readFileSync(w.config, "utf8")).toBe("theirs");
	});
});

describe("checkedSeedIo", () => {
	it("checks before each writing effect", () => {
		const events: string[] = [];
		const note = (name: string) => () => void events.push(name);
		const io = checkedSeedIo(
			{
				writeSecretsFile: note("file"),
				readSecretsFile: () => ({}),
				removeFile: note("remove"),
				encrypt: note("encrypt"),
				rename: note("rename"),
				listCreds: () => [],
				writeDropin: note("dropin")
			},
			note("check")
		);
		io.writeSecretsFile("p", {});
		io.encrypt("n", "s", "f");
		io.rename("a", "b");
		io.writeDropin([], "d");
		expect(events).toEqual(["check", "file", "check", "encrypt", "check", "rename", "check", "dropin"]);
	});
});

describe("the real effects of the otp commands", () => {
	it("a missing secrets file stops the store, and no file is made", () => {
		const w = at();
		const cfg = { ...config, secrets: { provider: "file" as const, path: w.secrets } };
		expect(() => realDeps().storeSeed(cfg, "otp-seed", "S")).toThrow(`the secrets file ${w.secrets} is missing`);
		expect(existsSync(w.secrets)).toBe(false);
	});

	it("the drop-in gets the stored names the config uses, and no unused one", () => {
		const w = at();
		for (const name of ["acme-read", "unused"]) putCred(w, name, "x");
		realDeps().storeSeed({ owners: { acme: { read: "cred:acme-read" } }, otp: { seed: "cred:otp-seed" } } as ConfigLayer, "otp-seed", "S");
		expect(made.dropins).toEqual([["acme-read", "otp-seed"]]);
		expect(readFileSync(join(w.creds, "otp-seed.cred"), "utf8")).toBe("S");
	});

	it("stores nothing over a config that changed since the command read it", () => {
		const w = at();
		const d = realDeps();
		const cfg = d.readConfig();
		writeFileSync(w.config, "{}");
		expect(() => d.storeSeed(cfg, "otp-seed", "S")).toThrow("was changed meanwhile");
		expect(existsSync(join(w.creds, "otp-seed.cred"))).toBe(false);
	});

	it("names what can't be decrypted and what the service reads and isn't stored", () => {
		const w = at();
		putCred(w, "acme-read", "x");
		expect(realDeps().cantStart!({ owners: { acme: { read: "cred:acme-read", write: "cred:acme-write" } } })).toEqual([
			"acme-read",
			"acme-write"
		]);
	});

	it.each([
		["otp-seed", [] as string[]],
		["scrub-seed", ["--scrub"]]
	])("%s stored and the other key never set up: the service is restarted", async (stored, rest) => {
		const w = at();
		for (const name of ["beta-read", "beta-write", stored]) putCred(w, name, "x");
		const cfg = {
			owners: { beta: { read: "cred:beta-read", write: "cred:beta-write" } },
			otp: { seed: "cred:otp-seed" },
			scrub: { credential: "cred:scrub-token", otpSeed: "cred:scrub-seed" }
		} as ConfigLayer;
		const real = realDeps();
		const { d } = makeDeps({ cantStart: real.cantStart });
		expect(await otpCommand(rest.length ? "setup" : "rotate", rest, cfg, d)).toBe(0);
		expect(d.restart).toHaveBeenCalled();
	});

	it("an owner's token that isn't stored keeps the service from starting, with the file too", () => {
		const w = at();
		writeFileSync(w.secrets, JSON.stringify({ "beta-read": "x", "beta-write": "\n" }));
		const cfg = {
			owners: { beta: { read: "cred:beta-read", write: "cred:beta-write" } },
			otp: { seed: "cred:otp-seed" },
			secrets: { provider: "file", path: w.secrets }
		} as ConfigLayer;
		expect(realDeps().cantStart!(cfg)).toEqual(["beta-write"]);
		rmSync(w.secrets);
	});
});

describe("the real commands take the lock", () => {
	const held = (w: { config: string }): void => symlinkSync("1:held", `${w.config}.lock`);
	const BUSY = "another gh-broker command is writing (process 1)";

	it("the config write of `agent add` and `agent sync`", () => {
		const w = at();
		const d = realDeps();
		const cfg = d.readConfig();
		held(w);
		const before = readFileSync(w.config, "utf8");
		expect(() => d.writeConfig(cfg)).toThrow(BUSY);
		expect(readFileSync(w.config, "utf8")).toBe(before);
	}, 20_000);

	it("the store of a new key", () => {
		const w = at();
		held(w);
		expect(() => realDeps().storeSeed({ ...config }, "otp-seed", "S")).toThrow(BUSY);
		expect(existsSync(join(w.creds, "otp-seed.cred"))).toBe(false);
	}, 20_000);
});

describe.each([
	["rotate", [] as string[]],
	["setup", ["--scrub"]]
])("otp %s", (command, rest) => {
	const cfg = { ...config, otp: { seed: "cred:otp-seed" }, scrub: { otpSeed: "cred:scrub-seed" } };

	it("leaves the service running when it couldn't start again", async () => {
		const { d, out, err } = makeDeps({ cantStart: () => ["owner-read", "owner-write"] });
		expect(await otpCommand(command, rest, cfg, d)).toBe(1);
		expect(d.restart).not.toHaveBeenCalled();
		expect(d.storeSeed).toHaveBeenCalled();
		expect([...out, ...err].join("\n")).toContain("stored, not restarted, because owner-read, owner-write can't be decrypted");
	});

	it("says so when what is stored can't be checked", async () => {
		const cantStart = (): string[] => {
			throw new Error("unreadable");
		};
		const { d, err } = makeDeps({ cantStart });
		expect(await otpCommand(command, rest, cfg, d)).toBe(1);
		expect(d.restart).not.toHaveBeenCalled();
		expect(err.join("\n")).toContain("stored, not restarted, because what is stored couldn't be checked (unreadable)");
	});

	it("restarts when everything is there", async () => {
		const { d } = makeDeps({ cantStart: () => [] });
		expect(await otpCommand(command, rest, cfg, d)).toBe(0);
		expect(d.restart).toHaveBeenCalled();
	});
});

describe("the two writes of the installer's question round", () => {
	const stale = (): never => {
		throw new Error("changed");
	};
	const free = (): void => {};

	it("a value that changed since the question isn't written over", () => {
		const w = at();
		putCred(w, "acme-read", "R");
		expect(() => storeCredential({ config: {}, name: "acme-read", value: "NEW", configPath: w.config, unchanged: stale })).toThrow(
			"changed"
		);
		expect(() =>
			dropCredential({ from: "systemd-creds", name: "acme-read", secrets: w.secrets, configPath: w.config, unchanged: stale })
		).toThrow("changed");
		expect(readFileSync(join(w.creds, "acme-read.cred"), "utf8")).toBe("R");
		expect(existsSync(`${w.config}.lock`)).toBe(false);
	});

	it("a copy in the credentials folder is removed", () => {
		const w = at();
		putCred(w, "acme-read", "R");
		dropCredential({ from: "systemd-creds", name: "acme-read", secrets: w.secrets, configPath: w.config, unchanged: free });
		expect(existsSync(join(w.creds, "acme-read.cred"))).toBe(false);
	});

	it("a removal whose folder sync fails is printed, not thrown", () => {
		const w = at();
		putCred(w, "acme-read", "R");
		const printed = vi.spyOn(console, "error").mockImplementation(() => {});
		const sync = (): string => "not synced";
		dropCredential({ from: "systemd-creds", name: "acme-read", secrets: w.secrets, configPath: w.config, unchanged: free, sync });
		expect(existsSync(join(w.creds, "acme-read.cred"))).toBe(false);
		expect(printed).toHaveBeenCalledWith("not synced");
		printed.mockRestore();
	});

	it("a secrets file with an entry that isn't a text is left as it is", () => {
		const w = at();
		const text = JSON.stringify({ "acme-read": "R", "acme-write": 5 });
		writeFileSync(w.secrets, text);
		const run = (): void => dropSecretsEntry(w.secrets, "acme-read", { gid: GID }, { fchown: () => {}, trustedUid: ME });
		expect(run).toThrow("isn't a text");
		expect(readFileSync(w.secrets, "utf8")).toBe(text);
	});

	it("the last copy in the secrets file leaves the empty file", () => {
		const w = at();
		writeFileSync(w.secrets, JSON.stringify({ "acme-read": "R" }));
		dropSecretsEntry(w.secrets, "acme-read", { gid: GID }, { fchown: () => {}, trustedUid: ME });
		expect(JSON.parse(readFileSync(w.secrets, "utf8"))).toEqual({});
	});

	it("an optional credential that can't be used stays out of the drop-in", () => {
		const w = at();
		putCred(w, "npm-token", "BAD");
		const owners = { owner: { read: "cred:owner-read", write: "cred:owner-write" } };
		const cfg = { owners, npm: { token: "cred:npm-token" } } as ConfigLayer;
		storeCredential({ config: cfg, name: "owner-read", value: "R", configPath: w.config, leaveOut: ["npm-token"], unchanged: free });
		expect(made.dropins.at(-1)).toContain("owner-read");
		expect(made.dropins.at(-1)).not.toContain("npm-token");
	});
});
