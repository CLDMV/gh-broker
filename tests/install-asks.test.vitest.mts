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
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cantStartFrom } from "../src/cli/stores.ts";
import { UNCHANGED } from "../src/cli/preflight.ts";
import { storeStep } from "../src/cli/store-step.ts";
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
/** A storage in use with both tokens, and an old copy of one in the secrets file. */
function differing(): World {
	const w = at();
	deploy(w, creds);
	putCred(w, "acme-read", "R");
	putCred(w, "acme-write", "W");
	putSecrets(w, { "acme-read": "OLD" });
	return w;
}
/** The `--secrets-provider` lines of a message, as argument lists. */
const lines = (message: string): string[][] => [...message.matchAll(/`sudo gh-broker install ([^`]*)`/g)].map((m) => m[1]!.split(" "));

describe("the question round", () => {
	it("'use the copy' is stored at once and isn't asked again", async () => {
		const w = at();
		deploy(w, creds);
		putCred(w, "acme-write", "W");
		putSecrets(w, both);
		const events: string[] = [];
		const ready = await check(w, [], terminal(["1"], { events }));
		expect(events).toEqual(["test-encrypt", "put acme-read"]);
		expect(ready.settled).toEqual(["acme-read"]);
		expect(readFileSync(join(w.creds, "acme-read.cred"), "utf8")).toBe("R");
	});

	it("Enter cancels, and nothing changed", async () => {
		const w = at();
		deploy(w, creds);
		putCred(w, "acme-write", "W");
		putSecrets(w, both);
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
		expect(message).toContain("Cancelled.\nSettled: acme-read. Everything else is unchanged and the service keeps running.");
		expect(message).not.toContain(UNCHANGED);
	});

	it("'delete the copy' leaves the empty secrets file, which holds nothing", async () => {
		const w = differing();
		const events: string[] = [];
		const ready = await check(w, [], terminal(["2"], { events }));
		expect(events).toEqual(["test-encrypt", "drop file acme-read"]);
		expect(JSON.parse(readFileSync(w.secrets, "utf8"))).toEqual({});
		expect(ready.notes()).toEqual([]);
	});

	it("'leave both' goes on with the one in use and names the difference afterwards", async () => {
		const w = differing();
		const ready = await check(w, [], terminal(["3"]));
		expect(ready.settled).toEqual([]);
		await storeStep(runOf(ready), effects(w, ready));
		expect(ready.notes()[0]).toMatch(/^acme-read is different in the secrets file .*To use or delete that copy/);
	});

	it("a new key is shown and stored at once when the storage is in use", async () => {
		const w = differing();
		putSecrets(w, {});
		deploy(w, { ...creds, otp });
		const events: string[] = [];
		const ready = await check(w, [], terminal(["1"], { events }));
		expect(events).toEqual(["test-encrypt", "show key", "put otp-seed"]);
		expect(ready.run.seedName).toBeUndefined();
	});

	it("in a move an answer is only remembered, and the key is made with the rest", async () => {
		const w = at();
		deploy(w, { otp, ...creds });
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		const before = snapshot(w.dir);
		const events: string[] = [];
		// use the copy, use the copy, make a new key
		const ready = await check(w, ["--secrets-provider", "file"], terminal(["1", "1", "1"], { events }));
		expect(events).toEqual([]);
		expect(snapshot(w.dir)).toEqual(before);
		expect(ready.run.plan.imported).toEqual(both);
		expect(ready.run.seedName).toBe("otp-seed");
		expect(ready.run.moving).toBe("systemd-creds");
		await storeStep(runOf(ready), effects(w, ready));
		expect(JSON.parse(readFileSync(w.secrets, "utf8"))).toEqual({ ...both, "otp-seed": "NEW-SEED" });
	});

	it("a key that was stored, in a move that fails later: the message says which storage has it", async () => {
		const w = at();
		deploy(w, { otp, ...creds });
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		const ready = await check(w, ["--secrets-provider", "file"], terminal(["1", "1", "1"]));
		const stop = (): never => {
			throw new Error("disk full.");
		};
		await expect(storeStep(runOf(ready), effects(w, ready, [], { writeConfig: stop }))).rejects.toThrow(
			"It is stored in file, but the service still uses systemd-creds. Keep both entries"
		);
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
		const t = terminal(["2"]);
		const testEncrypt = (): never => {
			throw new Error("no host key");
		};
		await check(differing(), [], { ...t, testEncrypt });
		expect(t.out.join("\n")).toContain("systemd-creds can't encrypt here (no host key)");
		expect(t.out.join("\n")).not.toContain("use the copy");
	});

	it("a token that is missing everywhere is typed", async () => {
		const w = at();
		deploy(w, creds);
		putCred(w, "acme-write", "W");
		const ready = await check(w, [], terminal([], { typed: { "acme-read": "T" } }));
		expect(ready.run.plan.imported).toEqual({ "acme-read": "T" });
	});
});

describe("the menu", () => {
	/** The storage in use is empty; the secrets file has everything. */
	function empty(): World {
		const w = at();
		deploy(w, creds);
		putSecrets(w, both);
		return w;
	}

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
		const testEncrypt = (): never => {
			throw new Error("no host key");
		};
		// use the secrets file, then: use the copy
		const t = terminal(["1", "1"], { testEncrypt, typed: { "acme-write": "T" } });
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
});

describe("without a terminal", () => {
	/** Every printed line is run again; one of them goes through. */
	async function goesOn(w: World, argv: string[], extra: Extra = {}): Promise<string> {
		const before = snapshot(w.dir);
		const message = await failed(w, argv, extra);
		expect(snapshot(w.dir)).toEqual(before);
		expect(message.endsWith(`\n${UNCHANGED}`), message).toBe(true);
		const found = lines(message).filter((l) => !l.includes("--secrets-file"));
		expect(found.length, message).toBeGreaterThan(0);
		for (const line of found) await expect(check(w, line, extra), line.join(" ")).resolves.toBeDefined();
		return message;
	}

	it("a copy isn't taken: the message has the ways", async () => {
		const w = at();
		deploy(w, creds);
		putCred(w, "acme-write", "W");
		putSecrets(w, both);
		const message = await goesOn(w, ["-y"]);
		expect(message).toContain("acme-read is missing in systemd-creds; there is a copy in the secrets file");
		expect(message).toContain("use the secrets file");
	});

	it("an empty storage in use", async () => {
		const w = at();
		deploy(w, creds);
		putSecrets(w, both);
		expect(await goesOn(w, ["-y"])).toContain("systemd-creds holds none of the tokens the config needs.");
	});

	it("the config gone", async () => {
		const w = at();
		putSecrets(w, both);
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		await goesOn(w, ["-y"], { earlier: true });
	});

	it("an optional credential that is only a copy", async () => {
		const w = at();
		deploy(w, { ...creds, npm: { token: "cred:npm-token" } } as Parameters<typeof deploy>[1]);
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		putSecrets(w, { "npm-token": "T" });
		expect(await goesOn(w, ["-y"])).toContain("npm-token is only in the secrets file");
	});

	it("a lost key: the command that makes a new one is named", async () => {
		const w = differing();
		deploy(w, { ...creds, otp });
		expect(await failed(w, ["-y"], {})).toContain("Or make a new one: `sudo gh-broker otp rotate`");
	});

	it("the App key stops before the first question", async () => {
		const w = differing();
		deploy(w, { ...creds, app: { privateKey: "cred:gh-app-key" } });
		const events: string[] = [];
		expect(await failed(w, [], terminal([], { events }))).toContain('credential "gh-app-key" is a GitHub App private key');
		expect(events.filter((e) => e.startsWith("put ") || e.startsWith("drop "))).toEqual([]);
	});

	it("an older key that goes on counting is named after the install", async () => {
		const w = at();
		deploy(w, { otp, ...creds });
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		putCred(w, "otp-seed", "NEWER");
		putSecrets(w, { ...both, "otp-seed": "OLDER" });
		const ready = await check(w, ["-y", "--secrets-provider", "file"]);
		await storeStep(runOf(ready), effects(w, ready));
		expect(ready.notes().join("\n")).toContain("otp-seed: the codes now come from the ");
	});
});

describe("what keeps the service from starting", () => {
	it("a secrets file that can't be used stops the look", () => {
		const w = at();
		writeFileSync(w.secrets, "nope");
		const config = { ...example, secrets: { provider: "file" as const } };
		expect(() => cantStartFrom({ config, paths: { secrets: w.secrets, credsDir: w.creds }, decrypt })).toThrow("(not valid JSON)");
	});
});
