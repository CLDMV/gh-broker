/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/install-checks.test.vitest.mts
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
 * Every check and question of an install comes before its first change (#428): the real `preflight` on
 * real files. Each stop leaves everything as it was, says so, and the command it prints goes through.
 */
import { describe, it, expect, afterAll } from "vitest";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../src/cli/install-args.ts";
import { commandWith, UNCHANGED } from "../src/cli/preflight.ts";
import { storeStep } from "../src/cli/store-step.ts";
import {
	check,
	deploy,
	drop,
	effects,
	placed,
	runOf,
	example,
	putCred,
	putSecrets,
	snapshot,
	world,
	type Extra,
	type World
} from "./helpers/install-world.mts";

afterAll(() => drop("install-checks-tests"));
const at = (made = true): World => world("install-checks-tests", made);
const otp = { seed: "cred:otp-seed" };
const app = { id: 1, privateKey: "cred:gh-app-key" };
const both = { "acme-read": "R", "acme-write": "W" };

/** The run stops, nothing under the scratch folder changed, and the text ends by saying so. */
async function stops(w: World, argv: string[], extra: Extra = {}): Promise<string> {
	const before = snapshot(w.dir);
	const message = await check(w, argv, extra).then(
		() => "it went on",
		(err: Error) => err.message
	);
	expect(snapshot(w.dir)).toEqual(before);
	expect(message.endsWith(`\n${UNCHANGED}`), message).toBe(true);
	return message;
}

describe("a stop before the first change", () => {
	it.each([
		["nope", "not valid JSON"],
		["[]", "not a JSON object"],
		['{"secrets": {"provider": "vault"}}', 'secrets.provider is "vault"']
	])("a config that can't be used: %s", async (text, reason) => {
		const w = at();
		writeFileSync(w.config, text);
		expect(await stops(w, ["-y"])).toContain(
			`the config ${w.config} can't be used (${reason}). Restore it, or correct it: \`sudoedit ${w.config}\``
		);
	});

	it("an entry of the secrets file in use that isn't a text", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "file", path: w.secrets } });
		putSecrets(w, { ...both, "npm-token": 123 });
		expect(await stops(w, ["-y"])).toContain(`"npm-token" in ${w.secrets} isn't a text. Correct or remove it: \`sudoedit ${w.secrets}\``);
	});

	it("an entry of --secrets-file that the config uses and that isn't a text", async () => {
		const w = at();
		const message = await stops(w, ["-y", "--secrets-provider", "file", "--secrets-file", "/x/s.json"], {
			imported: { "acme-read": 1, "acme-write": "W", unused: 2 }
		});
		expect(message).toContain('"acme-read" in /x/s.json isn\'t a text.');
	});

	it("a damaged secrets file", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "file", path: w.secrets } });
		writeFileSync(w.secrets, "nope");
		expect(await stops(w, ["-y"])).toContain(`the secrets file ${w.secrets} exists but can't be used (not valid JSON)`);
	});

	it("a .cred that can't be looked at", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "systemd-creds" } });
		putCred(w, "acme-read", "R");
		symlinkSync(join(w.creds, "acme-write.cred"), join(w.creds, "acme-write.cred"));
		expect(await stops(w, ["-y"])).toContain(`couldn't look at ${join(w.creds, "acme-write.cred")} (ELOOP)`);
	});

	it("a secrets path with systemd-creds", async () => {
		const w = at();
		expect(await stops(w, ["-y", "--secrets-provider", "systemd-creds", "--secrets-path", w.secrets])).toContain(
			'is only used by the "file" provider'
		);
	});

	it("a required token that is missing, with -y; --secrets-file goes on", async () => {
		const w = at();
		expect(await stops(w, ["-y"])).toContain('missing credential "acme-read" — provide via --secret, --secrets-file');
		await expect(check(w, ["-y", "--secrets-file", "/x/s.json"], { imported: both })).resolves.toBeDefined();
	});

	it("a required token left empty, and the App key", async () => {
		expect(await stops(at(), [], { typed: { "acme-read": "R" } })).toContain('empty value for "acme-write"');
		const w = at();
		deploy(w, { app });
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		expect(await stops(w, [])).toContain('credential "gh-app-key" is a GitHub App private key');
	});

	it("systemd-creds can't encrypt: the printed line goes through", async () => {
		const w = at();
		const argv = ["-y", "--secret", "acme-read=R", "--secrets-file", "/x/s.json"];
		const testEncrypt = (): never => {
			throw new Error("no host key");
		};
		const extra = { imported: both, testEncrypt };
		const message = await stops(w, argv, extra);
		expect(message).toContain("systemd-creds can't encrypt here (no host key).");
		expect(message).toContain("(and give --secret again for: acme-read)");
		const line = /`(sudo gh-broker install [^`]*)`/.exec(message)![1]!.split(" ").slice(3);
		expect(parseArgs(line).provider).toBe("file");
		expect((await check(w, line, extra)).run.provider).toBe("file");
	});
});

describe("folders and links are looked at after the folders are set", () => {
	const file = (path: string): string[] => ["-y", "--secrets-provider", "file", "--secrets-path", path];
	/** A scratch install whose folders can be entered. */
	const open = (made = true): World => {
		const w = at(made);
		chmodSync(w.dir, 0o755);
		return w;
	};
	/** The checks before the first change, then what step 6 does to the config folder, then the later checks. */
	async function install(w: World, path: string, folders: string[] = []): Promise<string | undefined> {
		const ready = await check(w, file(path), { imported: both });
		for (const folder of [w.etc, ...folders]) {
			mkdirSync(folder, { recursive: true });
			chmodSync(folder, 0o750);
		}
		return placed(ready).secretsPlace;
	}

	it.each([0o700, 0o777, 0o770])("a config folder found with mode %s: a new path in it goes through", async (mode) => {
		const w = open();
		chmodSync(w.etc, mode);
		expect(await install(w, join(w.etc, "tokens.json"))).toBe(join(w.etc, "tokens.json"));
	});

	it.each(["config", "app"])("the %s folder, missing behind a linked folder: goes through", async (which) => {
		const w = open(false);
		mkdirSync(join(w.dir, "data"));
		chmodSync(join(w.dir, "data"), 0o755);
		symlinkSync(join(w.dir, "data"), join(w.dir, "opt"));
		const folder = join(w.dir, "opt", "gh-broker");
		if (which === "config") {
			const linked = { ...w, etc: folder, config: join(folder, "config.json"), secrets: join(folder, "secrets.json") };
			expect(await install(linked, linked.secrets)).toBe(join(w.dir, "data", "gh-broker", "secrets.json"));
		} else {
			expect(await install(w, join(folder, "tokens.json"), [folder])).toBe(join(w.dir, "data", "gh-broker", "tokens.json"));
		}
	});

	it("a folder behind a link that leads nowhere stops", async () => {
		const w = open();
		symlinkSync(join(w.dir, "gone"), join(w.dir, "opt"));
		await expect(install(w, join(w.dir, "opt", "gh-broker", "tokens.json"))).rejects.toThrow("the installer doesn't create it");
	});

	it("a secrets folder that is missing", async () => {
		const w = open();
		await expect(install(w, join(w.dir, "nowhere", "tokens.json"))).rejects.toThrow("doesn't exist");
	});

	it("the folder of the path in force that is missing, with the file as storage", async () => {
		const w = open();
		deploy(w, { secrets: { provider: "file", path: join(w.dir, "nowhere", "tokens.json") } });
		const ready = await check(w, ["-y"], { imported: both });
		expect(() => placed(ready)).toThrow("doesn't exist");
	});

	it("another folder that others can write to", async () => {
		const w = open();
		mkdirSync(join(w.dir, "other"));
		chmodSync(join(w.dir, "other"), 0o777);
		await expect(install(w, join(w.dir, "other", "tokens.json"))).rejects.toThrow("can be changed by other users");
	});

	it("a `..` in a path given anew stops before the first change, by its text", async () => {
		const w = open();
		expect(await stops(w, file(`${w.etc}/../etc/tokens.json`), { imported: both })).toContain("has a .. part");
	});

	it.each(["ELOOP", "not a folder"])("the secrets file in use and a used .cred that is %s: goes through", async (what) => {
		const w = open();
		deploy(w, { secrets: { provider: "file" } });
		putSecrets(w, both);
		if (what === "ELOOP") {
			mkdirSync(w.creds);
			symlinkSync(join(w.creds, "acme-read.cred"), join(w.creds, "acme-read.cred"));
		} else writeFileSync(w.creds, "");
		// a folder that can't be listed stops a run that names no storage, so this one names it
		const ready = await check(w, what === "ELOOP" ? ["-y"] : ["-y", "--secrets-provider", "file"]);
		expect(ready.run.seen.creds).toContain(what === "ELOOP" ? "acme-read=ELOOP" : "acme-read=ENOTDIR");
		await storeStep(runOf(ready), effects(w, ready));
		expect(JSON.parse(readFileSync(w.secrets, "utf8"))).toEqual(both);
	});
});

describe("install.ts looks at folders and links between the folders and the store", () => {
	it("in that order", () => {
		const src = readFileSync(join(process.cwd(), "src", "cli", "install.ts"), "utf8");
		const at = ["ensureDirs(", "checkPlaces(ready", "ensureDropDir(merged", "await storeStep("].map((call) => src.indexOf(call));
		expect(at).toEqual([...at].sort((a, b) => a - b));
		expect(at[0]).toBeGreaterThan(src.indexOf("await preflight("));
	});
});

describe("the command in a message", () => {
	it("replaces the named storage, leaves --secret out and quotes what isn't plain", () => {
		expect(
			commandWith(["sudo", "/usr/bin/node", "/x/gh-broker.mjs"], ["--secrets-provider", "systemd-creds", "--config", "/a b"], "file")
		).toBe("`sudo /usr/bin/node /x/gh-broker.mjs install --config '/a b' --secrets-provider file`");
	});
});

describe("what the checks hand on", () => {
	it("a first install without its config folder: nothing is made, and the places are the ones to be", async () => {
		const w = at(false);
		const before = snapshot(w.dir);
		const ready = await check(w, ["-y"], { imported: both });
		expect(snapshot(w.dir)).toEqual(before);
		expect(ready.run.paths.secrets).toBe(w.secrets);
		expect(ready.run.seen).toEqual({ config: undefined, secrets: "missing", creds: "acme-read=missing\nacme-write=missing" });
	});

	it("typed values are asked for here and handed on; keys are only named", async () => {
		const w = at();
		deploy(w, { otp });
		const events: string[] = [];
		const ready = await check(w, [], { events, typed: { "acme-read": "R", "acme-write": "W" } });
		expect(ready.run.plan.imported).toEqual({ "acme-read": "R", "acme-write": "W" });
		expect(ready.run.seedName).toBe("otp-seed");
		// no storage is named or found: that is asked first
		expect(events).toEqual(["choose", "typed acme-read", "typed acme-write", "test-encrypt"]);
	});

	it("a value taken from the other storage isn't handed on as a given one", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "systemd-creds" } });
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		const ready = await check(w, ["-y", "--secrets-provider", "file"]);
		expect(ready.run.plan.imported).toEqual({});
	});

	it("an upgrade with nothing to store doesn't test the encryption", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "systemd-creds" } });
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		const events: string[] = [];
		await check(w, ["-y"], { events });
		expect(events).toEqual([]);
	});

	it("a config that names its own secrets path: that file and its place are the run's", async () => {
		const w = at();
		const own = join(w.dir, "own", "tokens.json");
		mkdirSync(join(w.dir, "own"));
		chmodSync(join(w.dir, "own"), 0o755);
		deploy(w, { secrets: { provider: "file", path: own } });
		writeFileSync(own, JSON.stringify(both));
		const ready = await check(w, ["-y"]);
		expect(ready.run.paths.secrets).toBe(own);
		expect(placed(ready).secretsPlace).toBe(own);
	});

	it("a .cred the config doesn't use and that can't be looked at doesn't stop the run", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "systemd-creds" } });
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		const unused = join(w.creds, "unused.cred");
		symlinkSync(unused, unused);
		const ready = await check(w, ["-y"]);
		expect(ready.run.seen.creds).not.toContain("unused");
		await storeStep(runOf(ready), effects(w, ready));
		expect(readFileSync(join(w.creds, "acme-read.cred"), "utf8")).toBe("R");
	});

	it("the deployed config is kept as the text it was", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "file", path: w.secrets } });
		putSecrets(w, both);
		expect((await check(w, ["-y"], { example })).run.seen.config).toBe(readFileSync(w.config, "utf8"));
		expect(existsSync(`${w.config}.lock`)).toBe(false);
	});
});

describe("install.ts changes nothing before the checks are done", () => {
	const src = readFileSync(join(process.cwd(), "src", "cli", "install.ts"), "utf8");
	it.each([
		"createAgentUser(requested);",
		"ensureServiceUser(SVC_USER, SVC_GROUP);",
		"ensureAgentGroup(name, SVC_USER);",
		"ensureDirs(configDir, APP_DIR, SVC_USER, SVC_GROUP);",
		"await ensureBrokerNodeLink(",
		"ensureDropDir(merged.ghcr.dropDir",
		"await storeStep("
	])("%s comes after preflight", (call) => {
		expect(src.indexOf(call)).toBeGreaterThan(src.indexOf("await preflight("));
		expect(src.indexOf("await preflight(")).toBeGreaterThan(-1);
	});
});
