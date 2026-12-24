/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/install-asks.test.vitest.mts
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
 * What the installer does with the answer of `credentialStates` (#428): the menu, the question round, the
 * stops of a run without a terminal and the lines after the install, on real files.
 */
import { describe, it, expect, afterAll } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { cantStartFrom } from "../src/cli/stores.ts";
import { UNCHANGED, type Preflight } from "../src/cli/preflight.ts";
import { storeStep } from "../src/cli/store-step.ts";
import { SeedStoredError } from "../src/cli/otp.ts";
import { secretsBlock } from "../src/cli/config-merge.ts";
import { secretsAt } from "../src/cli/secret-store.ts";
import { secretsPathInForce } from "../src/cli/secrets-path.ts";
import { namedSecretsFile } from "../src/secrets.ts";
import type { ConfigLayer } from "../src/cli/config-merge.ts";
import {
	check,
	decrypt,
	deploy,
	drop,
	effects,
	example,
	putCred,
	putSecrets,
	runOf,
	snapshot,
	world,
	type Extra,
	type World
} from "./helpers/install-world.mts";

afterAll(() => drop("install-asks-tests"));
const at = (): World => world("install-asks-tests");
const both = { "acme-read": "R", "acme-write": "W" };
const otp = { seed: "cred:otp-seed" };
const creds = { secrets: { provider: "systemd-creds" as const } };
const npm = { npm: { token: "cred:npm-token", scopes: ["@acme"] } } as ConfigLayer;
const noHostKey = (): never => {
	throw new Error("no host key");
};
const secretsOf = (w: World): unknown => JSON.parse(readFileSync(w.secrets, "utf8"));

/** A terminal that answers in turn, then only with Enter; what was printed is kept. */
function terminal(answers: string[], extra: Extra = {}): Extra & { out: string[] } {
	const out: string[] = [];
	const queue = [...answers];
	return { out, log: (m) => void out.push(m), ask: async () => queue.shift() ?? "", ...extra };
}
const failed = (w: World, argv: string[], extra: Extra): Promise<string> =>
	check(w, argv, extra).then(
		() => "it went on",
		(err: Error) => err.message
	);
/** The storage in use with both tokens. */
function inUse(extra: ConfigLayer = {}): World {
	const w = at();
	deploy(w, { ...creds, ...extra });
	putCred(w, "acme-read", "R");
	putCred(w, "acme-write", "W");
	return w;
}
/** And an old copy of one of them in the secrets file. */
function differing(extra: ConfigLayer = {}): World {
	const w = inUse(extra);
	putSecrets(w, { "acme-read": "OLD" });
	return w;
}
/** One token missing in the storage in use, both in the secrets file. */
function oneMissing(): World {
	const w = at();
	deploy(w, creds);
	putCred(w, "acme-write", "W");
	putSecrets(w, both);
	return w;
}
/** The storage in use is empty; the secrets file has everything. */
function empty(): World {
	const w = at();
	deploy(w, creds);
	putSecrets(w, both);
	return w;
}
/** Everything after the checks: the store step and, after the service test, the equal copies. */
async function install(w: World, ready: Preflight): Promise<void> {
	await storeStep(runOf(ready), effects(w, ready));
	ready.dropCopies();
}

/**
 * Every printed line is run again and goes on, without changing anything by itself. A `--secrets-file` is
 * filled as the text says: the other storage's own file, or a file of one's own with the listed names.
 */
async function goesOn(w: World, argv: string[], extra: Extra = {}): Promise<string> {
	const before = snapshot(w.dir);
	const message = await failed(w, argv, extra);
	expect(snapshot(w.dir)).toEqual(before);
	expect(message.endsWith(`\n${UNCHANGED}`), message).toBe(true);
	const found = [...message.matchAll(/`sudo gh-broker install ([^`]*)`(?: \(where tokens\.json[^)]*with: ([^)]*)\))?/g)];
	expect(found.length, message).toBeGreaterThan(0);
	for (const [, line, names] of found) {
		const args = line!.split(" ");
		const path = args.includes("--secrets-file") ? args[args.indexOf("--secrets-file") + 1]! : undefined;
		const imported =
			path === "tokens.json"
				? Object.fromEntries(names!.split(", ").map((n) => [n, `V-${n}`]))
				: path === w.secrets
					? (secretsOf(w) as Record<string, unknown>)
					: (extra.imported ?? {});
		await expect(check(w, args, { ...extra, imported }), line).resolves.toBeDefined();
	}
	return message;
}

describe("the question round", () => {
	it("'use the copy' is stored at once and isn't asked again", async () => {
		const w = oneMissing();
		const events: string[] = [];
		const ready = await check(w, [], terminal(["1"], { events }));
		expect(events).toEqual(["test-encrypt", "put acme-read"]);
		expect(ready.settledNote).toContain("Settled: acme-read.");
		expect(readFileSync(join(w.creds, "acme-read.cred"), "utf8")).toBe("R");
	});

	it("Enter cancels, and nothing changed", async () => {
		const w = oneMissing();
		const before = snapshot(w.dir);
		const t = terminal([]);
		expect(await failed(w, [], t)).toBe(`Cancelled.\n${UNCHANGED}`);
		expect(t.out.join("\n")).toContain("acme-read is missing in systemd-creds. There is a copy in the secrets file");
		expect(snapshot(w.dir)).toEqual(before);
	});

	it("only a number of the list is an answer", async () => {
		const asked: string[] = [];
		const answers = ["2 or 3", "9", "0", ""];
		await failed(differing(), [], { ask: async (q) => (asked.push(q), answers.shift() ?? "") });
		expect(asked).toHaveLength(4);
	});

	it("a cancel after an answer says what was settled, and doesn't say nothing changed", async () => {
		const w = differing();
		deploy(w, { ...creds, otp });
		const message = await failed(w, [], terminal(["2"]));
		expect(message).toContain("Cancelled.\nSettled: acme-read. That is stored or deleted already");
		expect(message).not.toContain(UNCHANGED);
	});

	it("'delete the copy' leaves the empty secrets file, which holds nothing", async () => {
		const w = differing();
		const events: string[] = [];
		const ready = await check(w, [], terminal(["2"], { events }));
		expect(events).toEqual(["test-encrypt", "drop file acme-read"]);
		expect(secretsOf(w)).toEqual({});
		expect(ready.notes()).toEqual([]);
	});

	it("a new key is shown and stored at once when the storage is in use", async () => {
		const w = differing({ otp });
		putSecrets(w, {});
		const events: string[] = [];
		const ready = await check(w, [], terminal(["1"], { events }));
		expect(events).toEqual(["test-encrypt", "show key", "put otp-seed"]);
		expect(ready.run.seedName).toBeUndefined();
	});

	it.each([
		[
			"stores it and then fails",
			() => {
				throw new SeedStoredError(new Error("no room"));
			},
			"no room otp-seed is stored all the same."
		],
		["stores nothing that reads back", () => {}, "otp-seed couldn't be read back after it was stored."]
	])("a write that %s is told as stored", async (_what, put, text) => {
		const w = differing({ otp });
		putSecrets(w, {});
		const message = await failed(w, [], terminal(["1"], { put }));
		expect(message).toContain(text);
		expect(message).toContain("Settled: otp-seed.");
		expect(message).toContain("The new key is stored and counts from the next start");
		expect(message).not.toContain("not in use");
	});

	it("a write of a new key that stores nothing says the key isn't in use", async () => {
		const w = differing({ otp });
		putSecrets(w, {});
		const put = (): never => {
			throw new Error("no room.");
		};
		expect(await failed(w, [], terminal(["1"], { put }))).toBe(`no room. The key above is not in use.\n${UNCHANGED}`);
	});

	it("an optional one that can't be used is left out of what the write hands to the service", async () => {
		const w = oneMissing();
		deploy(w, { ...creds, ...npm });
		putCred(w, "npm-token", "BAD");
		const left: string[][] = [];
		const put: Extra["put"] = (_deployed, name, value, unchanged, leaveOut) => {
			left.push(leaveOut);
			unchanged();
			putCred(w, name, value);
		};
		await failed(w, [], terminal(["1"], { put }));
		expect(left).toEqual([["npm-token"]]);
	});

	it("in a move an answer is only remembered, and the key is made with the rest", async () => {
		const w = inUse({ otp });
		const before = snapshot(w.dir);
		const events: string[] = [];
		// copy the missing ones, make a new key
		const ready = await check(w, ["--secrets-provider", "file"], terminal(["1", "1"], { events }));
		expect(events).toEqual([]);
		expect(snapshot(w.dir)).toEqual(before);
		expect(ready.run.plan.imported).toEqual(both);
		expect(ready.run.seedName).toBe("otp-seed");
		expect(ready.run.moving).toBe("systemd-creds");
		await storeStep(runOf(ready), effects(w, ready));
		expect(secretsOf(w)).toEqual({ ...both, "otp-seed": "NEW-SEED" });
	});

	it("a key that was stored, in a move that fails later: the message says which storage has it", async () => {
		const w = inUse({ otp });
		const ready = await check(w, ["--secrets-provider", "file"], terminal(["1", "1"]));
		const stop = (): never => {
			throw new Error("disk full.");
		};
		await expect(storeStep(runOf(ready), effects(w, ready, [], { writeConfig: stop }))).rejects.toThrow(
			"It is stored in the secrets file, but the service still uses systemd-creds. Keep both entries"
		);
	});

	it("in a move a differing value is asked with the storage in use named as that", async () => {
		const w = inUse();
		putSecrets(w, { "acme-read": "X", "acme-write": "W" });
		const t = terminal(["1"]);
		const ready = await check(w, ["--secrets-provider", "file"], t);
		const out = t.out.join("\n");
		expect(out).toContain("in use:    systemd-creds");
		expect(out).toContain("moving to: the secrets file");
		expect(out).toContain("use the one in systemd-creds (the one the service has now)");
		expect(ready.run.plan.imported).toEqual({ "acme-read": "R" });
	});

	it.each([
		["the credential", (w: World) => putCred(w, "acme-read", "CHANGED"), "acme-read was changed meanwhile"],
		["the config", (w: World) => deploy(w, { ...creds, defaultOwner: "other" }), "was changed meanwhile"]
	])("%s changes while the question waits: nothing is written over it", async (_what, change, text) => {
		const w = differing();
		const events: string[] = [];
		const message = await failed(w, [], { events, ask: async () => (change(w), "1") });
		expect(message).toContain(text);
		expect(events).not.toContain("put acme-read");
	});

	it("encrypting fails and nothing has to be written: the choices that store are left out", async () => {
		const t = terminal(["2"], { testEncrypt: noHostKey });
		await check(differing(), [], t);
		expect(t.out.join("\n")).toContain("systemd-creds can't encrypt here (no host key)");
		expect(t.out.join("\n")).not.toContain("use the copy");
	});

	it.each([
		["a missing token with a copy", () => oneMissing()],
		["a missing key", () => inUse({ otp })]
	])("encrypting fails and %s waits for an answer: the other storage is offered", async (_what, make) => {
		const t = terminal([], { testEncrypt: noHostKey });
		expect(await failed(make(), [], t)).toBe(`Cancelled.\n${UNCHANGED}`);
		expect(t.out.join("\n")).toContain("systemd-creds can't encrypt here (no host key)");
		expect(t.out.join("\n")).toContain("1) use the secrets file");
	});

	it.each([
		["a missing token with a copy", () => oneMissing()],
		["a missing key", () => inUse({ otp })]
	])("encrypting fails in a script with %s: the printed lines go on", async (_what, make) => {
		const message = await goesOn(make(), ["-y"], { testEncrypt: noHostKey });
		expect(message).toContain("systemd-creds can't encrypt here (no host key)");
	});

	it("encrypting fails: a copy that is there is still named", async () => {
		const w = inUse(npm);
		putSecrets(w, { "npm-token": "T" });
		const t = terminal([], { testEncrypt: noHostKey });
		await check(w, [], t);
		expect(t.out.join("\n")).toContain("There is a copy in the secrets file");
		expect(t.out.join("\n")).not.toContain("There is no copy.");
	});

	it("a file with an entry that isn't a text isn't named in a line", async () => {
		const w = at();
		deploy(w, creds);
		putCred(w, "acme-write", "W");
		putSecrets(w, { "acme-read": "R", "acme-write": 5 });
		expect(await goesOn(w, ["-y"])).toContain("acme-read is missing in systemd-creds");
	});

	it("a token that is missing everywhere is typed", async () => {
		const w = at();
		deploy(w, creds);
		putCred(w, "acme-write", "W");
		const ready = await check(w, [], terminal([], { typed: { "acme-read": "T" } }));
		expect(ready.run.plan.imported).toEqual({ "acme-read": "T" });
	});

	it("an unused .cred is never opened", async () => {
		const w = inUse();
		putCred(w, "old", "x");
		const opened: string[] = [];
		await check(w, ["-y"], { decrypt: (name, file) => (opened.push(name), decrypt(name, file)) });
		expect(opened).toContain("acme-read");
		expect(opened).not.toContain("old");
	});

	it("install.ts deletes copies only after the service test, with a synced store and a service that runs", () => {
		const src = readFileSync(join(process.cwd(), "src", "cli", "install.ts"), "utf8");
		const smoke = src.indexOf('die("smoke test failed (see above)")');
		const dropping = src.indexOf("ready.dropCopies()");
		expect(smoke).toBeGreaterThan(-1);
		expect(dropping).toBeGreaterThan(smoke);
		expect(src.slice(smoke, dropping)).toContain("if (synced");
		expect(src.slice(smoke, dropping)).toContain('serviceActive() === "active"');
	});

	it("install.ts tells what was settled after a later stop too", () => {
		const src = readFileSync(join(process.cwd(), "src", "cli", "install.ts"), "utf8");
		expect(src.split("${ready.settledNote}")).toHaveLength(3);
	});
});

describe("the menu", () => {
	it("a chosen storage counts for this run, like the option", async () => {
		const ready = await check(empty(), [], terminal(["1"]));
		expect(ready.run.provider).toBe("file");
		expect(ready.run.moving).toBe("systemd-creds");
	});

	it("Enter cancels", async () => {
		expect(await failed(empty(), [], terminal([]))).toBe(`Cancelled.\n${UNCHANGED}`);
	});

	it("encrypting fails: the secrets file is offered, and the round goes on there", async () => {
		const w = at();
		deploy(w, creds);
		putCred(w, "acme-read", "R");
		// use the secrets file, then: use the copy
		const t = terminal(["1", "1"], { testEncrypt: noHostKey, typed: { "acme-write": "T" } });
		const ready = await check(w, [], t);
		expect(ready.run.provider).toBe("file");
		expect(ready.run.plan.imported).toEqual({ "acme-read": "R", "acme-write": "T" });
		expect(t.out.join("\n")).toContain("systemd-creds can't encrypt here (no host key).");
	});

	it("the config gone: both storages are offered", async () => {
		const w = at();
		putSecrets(w, both);
		const t = terminal(["2"], { earlier: true });
		expect((await check(w, [], t)).run.provider).toBe("file");
		expect(t.out.join("\n")).toContain("but gh-broker was installed here before");
	});

	it("a secrets path the service doesn't read yet isn't taken for a lost disk", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "file", path: w.secrets } });
		putSecrets(w, both);
		const path = join(w.dir, "new.json");
		const t = terminal([], { typed: both });
		const ready = await check(w, ["--secrets-provider", "file", "--secrets-path", path], t);
		expect(ready.run.paths.secrets).toBe(path);
		expect(t.out.join("\n")).not.toContain("Is a disk not mounted?");
	});
});

describe("without a terminal", () => {
	it("a copy isn't taken: the message has the ways", async () => {
		const message = await goesOn(oneMissing(), ["-y"]);
		expect(message).toContain("acme-read is missing in systemd-creds; there is a copy in the secrets file");
		expect(message).toContain("use the secrets file");
	});

	it("without -y and without a terminal nothing is asked", async () => {
		const events: string[] = [];
		expect(await failed(oneMissing(), [], { tty: false, events })).toContain("there is a copy in the secrets file");
		expect(events.filter((e) => e.startsWith("ask "))).toEqual([]);
	});

	it("naming the storage takes nothing from the other one", async () => {
		const w = oneMissing();
		const message = await goesOn(w, ["-y", "--secrets-provider", "systemd-creds"]);
		expect(message).toContain("there is a copy in the secrets file");
		expect(await goesOn(inUse(), ["-y", "--secrets-provider", "file"])).toContain("acme-read is missing in the secrets file");
	});

	it("an empty storage in use", async () => {
		expect(await goesOn(empty(), ["-y"])).toContain("systemd-creds holds none of the tokens the config needs.");
	});

	it("the config gone", async () => {
		const w = at();
		putSecrets(w, both);
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		await goesOn(w, ["-y"], { earlier: true });
	});

	it("a broken secrets file: move it away first", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "file" } });
		writeFileSync(w.secrets, "nope");
		expect(await failed(w, ["-y"], {})).toContain(`To start over, move it away first: \`sudo mv ${w.secrets} ${w.secrets}.old\``);
	});

	it("a storage that can't be read, with no way out: no empty heading", async () => {
		const w = at();
		deploy(w, creds);
		writeFileSync(w.creds, "");
		const message = await failed(w, ["-y"], {});
		expect(message).toContain("(ENOTDIR). Is a disk not mounted?");
		expect(message).not.toContain("To go on");
	});

	it("an optional credential that is only a copy", async () => {
		const w = inUse(npm);
		putSecrets(w, { "npm-token": "T" });
		expect(await goesOn(w, ["-y"])).toContain("npm-token is only in the secrets file");
	});

	it("an optional copy and a missing token together", async () => {
		const w = at();
		deploy(w, { ...creds, ...npm });
		putCred(w, "acme-write", "W");
		putSecrets(w, { "npm-token": "T" });
		await goesOn(w, ["-y"]);
	});

	it("the npm token to be created", async () => {
		expect(await goesOn(inUse(npm), ["-y", "--npm"])).toContain("creating the npm token needs a browser login");
	});

	it("an unusable left over of a key only the new config names", async () => {
		const w = inUse();
		putCred(w, "otp-seed", "BAD");
		const message = await goesOn(w, ["-y"], { operatorFile: { otp } });
		expect(message).toContain(`Or remove what is left of an earlier one: \`sudo rm ${join(w.creds, "otp-seed.cred")}\``);
		putSecrets(w, { "otp-seed": "Y" });
		expect(await failed(w, ["-y"], { operatorFile: { otp } })).toContain(`\` and \`sudoedit ${w.secrets}\``);
	});

	it("a lost key: the command that makes a new one is named", async () => {
		const w = differing({ otp });
		expect(await goesOn(w, ["-y"])).toContain("Or make a new one: `sudo gh-broker otp rotate`");
	});

	it("a --config file that names a storage: the line says to change it there", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "file" } });
		putSecrets(w, both);
		const message = await failed(w, ["-y"], { operatorFile: creds });
		expect(message).toContain("(the --config file names systemd-creds in secrets.provider; change it there)");
	});

	it.each([
		["that was never stored", undefined, "npm-token: not stored; going on without it"],
		["that can't be used", "BAD", "npm-token: what systemd-creds has can't be used; going on without it"]
	])("an optional credential %s is named", async (_what, value, line) => {
		const w = inUse(npm);
		if (value) putCred(w, "npm-token", value);
		const t = terminal([], { testEncrypt: noHostKey });
		await check(w, ["-y"], t);
		expect(t.out.join("\n")).toContain(line);
	});

	it("the App key stops before the first question", async () => {
		const w = differing({ app: { privateKey: "cred:gh-app-key" } });
		const asked: string[] = [];
		const message = await failed(w, [], { ask: async (q) => (asked.push(q), "") });
		expect(message).toContain('credential "gh-app-key" is a GitHub App private key');
		expect(asked).toEqual([]);
	});
});

describe("after the service test only equal copies are deleted", () => {
	it("everything equal: the empty file stays", async () => {
		const w = inUse();
		putSecrets(w, both);
		const ready = await check(w, ["-y"]);
		await storeStep(runOf(ready), effects(w, ready));
		expect(secretsOf(w)).toEqual(both);
		ready.dropCopies();
		expect(secretsOf(w)).toEqual({});
	});

	it("an optional one that is only a copy stays", async () => {
		const w = inUse(npm);
		putSecrets(w, { "acme-read": "R", "npm-token": "T" });
		const ready = await check(w, ["-y", "--secrets-provider", "systemd-creds"]);
		await install(w, ready);
		expect(secretsOf(w)).toEqual({ "npm-token": "T" });
	});

	it("'leave both' goes on with the one in use, keeps the other and names the difference", async () => {
		const w = differing();
		const ready = await check(w, [], terminal(["3"]));
		await install(w, ready);
		expect(secretsOf(w)).toEqual({ "acme-read": "OLD" });
		expect(ready.notes()[0]).toMatch(/^acme-read is different in the secrets file .*To use or delete that copy/);
	});

	it("'leave it and go on without' keeps it", async () => {
		const w = inUse(npm);
		putSecrets(w, { "npm-token": "T" });
		const ready = await check(w, [], terminal(["3"]));
		await install(w, ready);
		expect(secretsOf(w)).toEqual({ "npm-token": "T" });
	});

	it("a move in a script with a differing value keeps that one", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "file" } });
		putSecrets(w, both);
		putCred(w, "acme-read", "NEWER");
		putCred(w, "acme-write", "W");
		const ready = await check(w, ["-y", "--secrets-provider", "systemd-creds"]);
		await install(w, ready);
		expect(secretsOf(w)).toEqual({ "acme-read": "R" });
	});

	it("a file with an entry that isn't a text is left as it is", async () => {
		const w = inUse();
		putSecrets(w, { "acme-read": "R", "acme-write": 5 });
		const ready = await check(w, ["-y"]);
		await install(w, ready);
		expect(secretsOf(w)).toEqual({ "acme-read": "R", "acme-write": 5 });
	});

	it("with the file as storage the equal .cred goes and a differing one stays", async () => {
		const w = inUse();
		deploy(w, { secrets: { provider: "file" } });
		putSecrets(w, { "acme-read": "R", "acme-write": "NEWER" });
		const ready = await check(w, ["-y"]);
		await install(w, ready);
		expect(existsSync(join(w.creds, "acme-read.cred"))).toBe(false);
		expect(existsSync(join(w.creds, "acme-write.cred"))).toBe(true);
	});

	it("a failed sync is told to the caller", async () => {
		const w = inUse();
		const ready = await check(w, ["-y"]);
		expect(await storeStep(runOf(ready), effects(w, ready, [], { syncCreds: () => "not synced" }))).toBe(false);
	});

	it("a failed sync of the secrets file is told to the caller too", async () => {
		const w = inUse();
		deploy(w, { secrets: { provider: "file" } });
		putSecrets(w, both);
		const ready = await check(w, ["-y"]);
		const events: string[] = [];
		expect(await storeStep(runOf(ready), effects(w, ready, events, { writeSecrets: () => "not synced" }))).toBe(false);
		expect(events).toContain("log not synced");
	});
});

describe("the notes after the install", () => {
	it("a name nothing uses in the other storage", async () => {
		const w = inUse();
		putSecrets(w, { stale: "y" });
		expect((await check(w, ["-y"])).notes()).toEqual([
			`nothing uses stale in the secrets file ${w.secrets}; to remove it: \`sudoedit ${w.secrets}\``
		]);
	});

	it("a copy that can't be used", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "file" } });
		putSecrets(w, both);
		putCred(w, "acme-read", "BAD");
		expect((await check(w, ["-y"])).notes()).toEqual([
			`the copy of acme-read in systemd-creds can't be used; to remove it: \`sudo rm ${join(w.creds, "acme-read.cred")}\``
		]);
	});

	it("an older key that goes on counting is named", async () => {
		const w = inUse({ otp });
		putCred(w, "otp-seed", "NEWER");
		putSecrets(w, { ...both, "otp-seed": "OLDER" });
		const ready = await check(w, ["-y", "--secrets-provider", "file"]);
		await storeStep(runOf(ready), effects(w, ready));
		expect(ready.notes().join("\n")).toContain("otp-seed: the codes now come from the ");
	});
});

describe("what keeps the service from starting", () => {
	it("an optional .cred that can't be used", () => {
		const w = inUse();
		putCred(w, "npm-token", "BAD");
		const config = { ...example, ...npm };
		expect(cantStartFrom({ config, paths: { secrets: w.secrets, credsDir: w.creds }, decrypt })).toEqual(["npm-token"]);
	});

	it("a secrets file that can't be used stops the look", () => {
		const w = at();
		writeFileSync(w.secrets, "nope");
		const config = { ...example, secrets: { provider: "file" as const } };
		expect(() => cantStartFrom({ config, paths: { secrets: w.secrets, credsDir: w.creds }, decrypt })).toThrow("(not valid JSON)");
	});
});

const QUESTION = "copy the missing ones from the storage used until now?";
const TO_FILE = ["--secrets-provider", "file"];

describe("a move: one question for all that is missing", () => {
	it("yes takes every copy, and nothing is written yet", async () => {
		const w = inUse();
		const before = snapshot(w.dir);
		const t = terminal(["1"]);
		const ready = await check(w, TO_FILE, t);
		expect(t.out.join("\n")).toContain(QUESTION);
		expect(ready.run.plan.imported).toEqual(both);
		expect(snapshot(w.dir)).toEqual(before);
	});

	it("Enter cancels, and nothing changed", async () => {
		const w = inUse();
		const before = snapshot(w.dir);
		expect(await failed(w, TO_FILE, terminal([]))).toBe(`Cancelled.\n${UNCHANGED}`);
		expect(snapshot(w.dir)).toEqual(before);
	});

	it("after a no each one is asked", async () => {
		const t = terminal(["2", "1", "1"]);
		const ready = await check(inUse(), TO_FILE, t);
		const out = t.out.join("\n");
		expect(out.split(QUESTION)).toHaveLength(2);
		expect(out).toContain("acme-read is missing in the secrets file");
		expect(out).toContain("acme-write is missing in the secrets file");
		expect(ready.run.plan.imported).toEqual(both);
	});

	it("only optional ones are missing: no question for all", async () => {
		const w = inUse(npm);
		putCred(w, "npm-token", "T");
		putSecrets(w, both);
		const t = terminal(["2"]);
		await check(w, TO_FILE, t);
		const out = t.out.join("\n");
		expect(out).not.toContain(QUESTION);
		expect(out).toContain("npm-token is missing in the secrets file");
	});

	it("the drop-in can't be removed after the config is written: no text says the service still uses the old storage", async () => {
		const w = inUse({ otp });
		const ready = await check(w, TO_FILE, terminal(["1", "1"]));
		const removeDropin = (): never => {
			throw new Error("busy.");
		};
		const message = await storeStep(runOf(ready), effects(w, ready, [], { removeDropin })).then(
			() => "",
			(err: Error) => err.message
		);
		expect(message).toContain("The key shown above (otp-seed) is stored.");
		expect(message).not.toContain("still uses");
	});
});

/** A config on systemd-creds that still names where a secrets file of its own path was. */
function withLeftover(tokens?: unknown): { w: World; old: string } {
	const w = at();
	const old = join(w.dir, "own.json");
	deploy(w, { secrets: { provider: "systemd-creds", leftover: old } });
	putCred(w, "acme-read", "R");
	putCred(w, "acme-write", "W");
	if (tokens) writeFileSync(old, JSON.stringify(tokens));
	return { w, old };
}
const secretsIn = (w: World): unknown => JSON.parse(readFileSync(w.config, "utf8")).secrets;

describe("a secrets file at a path of its own", () => {
	it("a move to systemd-creds keeps the path, until the last copy there is deleted", async () => {
		const w = at();
		const own = join(w.dir, "own.json");
		deploy(w, { secrets: { provider: "file", path: own } });
		writeFileSync(own, JSON.stringify(both));
		const events: string[] = [];
		const argv = ["-y", "--secrets-provider", "systemd-creds", "--secrets-file", own];
		const ready = await check(w, argv, { imported: both, events });
		expect(ready.merged.secrets).toEqual({ provider: "systemd-creds", leftover: own });
		await storeStep(runOf(ready), effects(w, ready));
		expect(secretsIn(w)).toEqual({ provider: "systemd-creds", leftover: own });
		ready.dropCopies();
		expect(JSON.parse(readFileSync(own, "utf8"))).toEqual({});
		expect(events).toContain("forget");
		expect(secretsIn(w)).toEqual({ provider: "systemd-creds" });
	});

	it("a move back to the file uses that path again", async () => {
		const { w, old } = withLeftover(both);
		const ready = await check(w, ["-y", ...TO_FILE]);
		expect(ready.run.paths.secrets).toBe(old);
		expect(ready.merged.secrets).toEqual({ provider: "file", path: old });
	});

	it("nothing at that path: naming the file stops, and the lines go on", async () => {
		const { w, old } = withLeftover();
		const message = await goesOn(w, ["-y", ...TO_FILE]);
		expect(message).toContain(`the secrets file ${old} holds none of the tokens the config needs.`);
	});

	it("another path while that one holds something stops", async () => {
		const { w, old } = withLeftover(both);
		const argv = ["-y", ...TO_FILE, "--secrets-path", join(w.dir, "new.json")];
		const message = await failed(w, argv, {});
		expect(message).toContain(`secrets.leftover names ${old}, which holds something`);
		expect(message).toContain(UNCHANGED);
	});

	it("the last copy deleted by an answer: the config of this run doesn't keep the path", async () => {
		const { w } = withLeftover({ "acme-read": "OLD" });
		const ready = await check(w, [], terminal(["2"]));
		expect(ready.merged.secrets).toEqual({ provider: "systemd-creds" });
	});

	it("nothing found there is noted, and the path is kept", async () => {
		const { w, old } = withLeftover();
		const ready = await check(w, ["-y"]);
		expect(ready.merged.secrets).toEqual({ provider: "systemd-creds", leftover: old });
		expect(ready.notes()).toEqual([`nothing is at ${old}, which secrets.leftover names. Is a disk not mounted?`]);
	});

	it.each([
		["an empty file", {}],
		["only an unused entry", { old: "x" }]
	])("a move back at a terminal with %s there reaches the question for all", async (_what, tokens) => {
		const { w } = withLeftover(tokens);
		const t = terminal(["1"]);
		const ready = await check(w, TO_FILE, t);
		expect(t.out.join("\n")).toContain(QUESTION);
		expect(ready.run.plan.imported).toEqual(both);
	});

	it("with the secrets file as the storage, a leftover path doesn't count", async () => {
		const w = at();
		const old = join(w.dir, "own.json");
		deploy(w, { secrets: { provider: "file", leftover: old } });
		putSecrets(w, both);
		writeFileSync(old, JSON.stringify({ "acme-read": "OLD-R", "acme-write": "OLD-W" }));
		const ready = await check(w, ["-y"]);
		expect(ready.run.paths.secrets).toBe(w.secrets);
		expect(ready.run.plan.existingFile).toEqual(both);
		expect(ready.merged.secrets).toEqual({ provider: "file" });
	});

	it("the config names a secrets file by path, or by leftover only on systemd-creds", () => {
		expect(namedSecretsFile({ secrets: { leftover: "/s.json" } })).toEqual({ key: "secrets.leftover", path: "/s.json" });
		expect(namedSecretsFile({ secrets: { provider: "file", leftover: "/s.json" } })).toBeUndefined();
		expect(namedSecretsFile({ secrets: { path: "/p.json", leftover: "/s.json" } })).toEqual({ key: "secrets.path", path: "/p.json" });
		expect(namedSecretsFile(null)).toBeUndefined();
	});

	it("the otp commands ask the same function", () => {
		const text = readFileSync(join(process.cwd(), "src", "cli", "real-deps.ts"), "utf8");
		expect(text.split("resolveSecretsPath(namedSecretsFile(cfg)?.path)")).toHaveLength(3);
	});

	it("a relative leftover path is named as that", () => {
		expect(() => secretsPathInForce({ secrets: { leftover: "s.json" } }, "/d.json", "/c.json")).toThrow(
			'secrets.leftover must be an absolute path, got "s.json"'
		);
	});

	it("secretsBlock moves the path to leftover and back", () => {
		const own = { provider: "file" as const, path: "/s.json" };
		const kept = { provider: "systemd-creds" as const, leftover: "/s.json" };
		const byHand = { provider: "file" as const, leftover: "/s.json" };
		expect(secretsBlock("systemd-creds", { path: "/s.json" }, own)).toEqual(kept);
		expect(secretsBlock("systemd-creds", kept, kept)).toEqual(kept);
		expect(secretsBlock("file", kept, kept)).toEqual(own);
		expect(secretsBlock("file", byHand, byHand)).toEqual({ provider: "file" });
		expect(secretsBlock("file", { path: "/n.json", leftover: "/s.json" }, kept)).toEqual({ provider: "file", path: "/n.json" });
		expect(() => secretsBlock("systemd-creds", { path: "/n.json" }, own)).toThrow(/only used by the "file" provider/);
	});

	it("a forget that fails is told as that", async () => {
		const w = at();
		const own = join(w.dir, "own.json");
		deploy(w, { secrets: { provider: "file", path: own } });
		writeFileSync(own, JSON.stringify(both));
		const forget = (): never => {
			throw new Error("busy.");
		};
		const t = terminal([], { imported: both, forget });
		const ready = await check(w, ["-y", "--secrets-provider", "systemd-creds", "--secrets-file", own], t);
		await storeStep(runOf(ready), effects(w, ready));
		ready.dropCopies();
		const out = t.out.join("\n");
		expect(out).toContain("secrets.leftover couldn't be taken out of the config (busy.)");
		expect(out).not.toContain("not every equal copy was deleted");
	});

	it.each([
		[undefined, "nothing"],
		["{}", "empty"],
		['{"a":5}', "something"],
		["nope", "something"]
	])("what is at a secrets file's place: %s is %s", (text, what) => {
		const path = join(at().dir, "s.json");
		if (text !== undefined) writeFileSync(path, text);
		expect(secretsAt(path)).toBe(what);
	});
});

describe("in a move every printed line goes on", () => {
	const toCreds = ["-y", "--secrets-provider", "systemd-creds"];
	const toFile = ["-y", ...TO_FILE];
	const fromFile = (): World => {
		const w = at();
		deploy(w, { secrets: { provider: "file" } });
		putSecrets(w, both);
		return w;
	};
	const rows: Array<[string, () => World, string[], Extra?]> = [
		[
			"a token nowhere",
			() => {
				const w = at();
				deploy(w, creds);
				putCred(w, "acme-write", "W");
				return w;
			},
			toFile
		],
		["from the secrets file", fromFile, toCreds],
		["a key nowhere", () => inUse({ otp }), toFile],
		["the npm token to be created", () => inUse(npm), [...toFile, "--npm"]],
		[
			"an optional one beside the tokens",
			() => {
				const w = inUse(npm);
				putCred(w, "npm-token", "T");
				return w;
			},
			toFile
		],
		[
			"an entry that isn't a text in the named file",
			() => {
				const w = inUse();
				putSecrets(w, { "acme-read": 5 });
				return w;
			},
			toFile
		],
		[
			"a credentials folder that can't be listed",
			() => {
				const w = fromFile();
				writeFileSync(w.creds, "");
				return w;
			},
			toCreds
		],
		[
			"systemd-creds can't encrypt",
			fromFile,
			toCreds,
			{
				testEncrypt: noHostKey
			}
		]
	];

	it.each(rows)("%s", async (_what, make, argv, extra) => {
		await goesOn(make(), argv, extra);
	});
});

const NOT_AGAIN = "From now on run the install without --secrets-file";

describe("a move with --secrets-file: when the run says to leave it out", () => {
	const moving = async (): Promise<{ w: World; ready: Preflight }> => {
		const w = inUse();
		const file = join(w.dir, "tokens.json");
		writeFileSync(file, JSON.stringify(both));
		const ready = await check(w, ["-y", ...TO_FILE, "--secrets-file", file], { imported: both });
		return { w, ready };
	};

	it("after the install", async () => {
		const { ready } = await moving();
		expect(ready.run.again).toContain(NOT_AGAIN);
	});

	it("not after a busy lock: nothing is stored yet", async () => {
		const { w, ready } = await moving();
		const run = runOf(ready);
		symlinkSync("1:held", `${w.config}.lock`);
		const message = await storeStep(run, effects(w, ready, [], { wait: 20 })).then(
			() => "",
			(err: Error) => err.message
		);
		expect(message).toContain("No credential and no config was written.");
		expect(message).not.toContain(NOT_AGAIN);
	});

	it("after a failure that follows the config write", async () => {
		const { w, ready } = await moving();
		const removeDropin = (): never => {
			throw new Error("busy.");
		};
		await expect(storeStep(runOf(ready), effects(w, ready, [], { removeDropin }))).rejects.toThrow(NOT_AGAIN);
	});
});

describe("a failed smoke test", () => {
	it("still gets the note about the older key, and only that one", async () => {
		const w = inUse({ otp });
		putCred(w, "otp-seed", "NEWER");
		putSecrets(w, { ...both, "otp-seed": "OLDER", stale: "x" });
		const ready = await check(w, ["-y", "--secrets-provider", "file"]);
		await storeStep(runOf(ready), effects(w, ready));
		expect(ready.keyNotes()).toEqual([expect.stringContaining("otp-seed: the codes now come from the ")]);
		expect(ready.notes().length).toBeGreaterThan(1);
		expect(ready.notes()).toEqual(expect.arrayContaining(ready.keyNotes()));
	});

	it("install.ts prints it before it stops", () => {
		const text = readFileSync(join(process.cwd(), "src", "cli", "install.ts"), "utf8");
		const printed = text.indexOf("ready.keyNotes()");
		expect(printed).toBeGreaterThan(text.indexOf("await smokeAgent("));
		expect(printed).toBeLessThan(text.indexOf('die("smoke test failed (see above)")'));
	});
});
