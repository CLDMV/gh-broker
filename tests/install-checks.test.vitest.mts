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
import {
	ME,
	check,
	deploy,
	drop,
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

	it("a secrets folder that is missing, with the file as storage", async () => {
		const w = at();
		const path = join(w.dir, "nowhere", "secrets.json");
		expect(await stops(w, ["-y", "--secrets-provider", "file"], { paths: { config: w.config, secrets: path } })).toContain("doesn't exist");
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

describe("the config folder, whose group and mode the install sets itself", () => {
	// no service ids: the folders are entered by the others' bit
	const run = (w: World, path: string, extra: Extra = {}) =>
		check(w, ["-y", "--secrets-provider", "file", "--secrets-path", path], { imported: both, service: {}, ...extra });

	it.each([0o700, 0o777])("there with mode %s: a new path in it goes through", async (mode) => {
		const w = at();
		chmodSync(w.dir, 0o755);
		chmodSync(w.etc, mode);
		const path = join(w.etc, "tokens.json");
		expect((await run(w, path)).places.secrets).toBe(path);
	});

	it.each([
		[0o700, "the service user can't enter"],
		[0o777, "can be changed by other users"]
	])("another folder with mode %s still stops the run", async (mode, text) => {
		const w = at();
		chmodSync(w.dir, 0o755);
		const other = join(w.dir, "other");
		mkdirSync(other);
		chmodSync(other, mode);
		const before = snapshot(w.dir);
		await expect(run(w, join(other, "tokens.json"))).rejects.toThrow(text);
		expect(snapshot(w.dir)).toEqual(before);
	});

	it("still has to be root's", async () => {
		const w = at();
		chmodSync(w.dir, 0o755);
		await expect(run(w, join(w.etc, "tokens.json"), { trustedUid: ME + 1 })).rejects.toThrow("can be changed by other users");
	});

	it("missing: a new path in the folder to be made goes through, and nothing is made", async () => {
		const w = at(false);
		chmodSync(w.dir, 0o755);
		const path = join(w.etc, "tokens.json");
		const ready = await run(w, path);
		expect(ready.places.secrets).toBe(path);
		expect(existsSync(w.etc)).toBe(false);
	});

	it("open to others with a link in it: stops, and names the line that helps", async () => {
		const w = at();
		writeFileSync(join(w.dir, "real.json"), JSON.stringify(example));
		symlinkSync(join(w.dir, "real.json"), w.config);
		chmodSync(w.etc, 0o777);
		const message = await stops(w, ["-y"], { imported: both });
		expect(message).toContain("is a link in a folder that others can write to");
		expect(message).toContain(`\`sudo chown root ${w.etc} && sudo chmod 0750 ${w.etc}\` puts the folder right.`);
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
		expect(ready.places.config).toBe(w.config);
		expect(ready.places.secrets).toBe(w.secrets);
		expect(ready.places.toBeMade).toBe(w.etc);
		expect(ready.run.seen).toEqual({ config: undefined, secrets: "missing", creds: "" });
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
		expect(ready.places.secrets).toBe(own);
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
