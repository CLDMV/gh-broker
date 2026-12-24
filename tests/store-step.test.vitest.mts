/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/store-step.test.vitest.mts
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
 * The store step (#428) and the one lock for the config and both storages (#453): the real `preflight`
 * and `storeStep` on real files, with the writes recorded.
 */
import { describe, it, expect, afterAll } from "vitest";
import { existsSync, lstatSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { storeStep, type StoreEffects } from "../src/cli/store-step.ts";
import { guardedConfig, withStoreLock, StoreBusy } from "../src/cli/store-lock.ts";
import type { ConfigLayer } from "../src/cli/config-merge.ts";
import {
	check,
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

afterAll(() => drop("store-step-tests"));
const at = (made = true): World => world("store-step-tests", made);
const both = { "acme-read": "R", "acme-write": "W" };
const otp = { seed: "cred:otp-seed" };
/** The scratch install a config path belongs to. */
const worldOf = (config: string): World => {
	const etc = dirname(config);
	const dir = dirname(etc);
	return { root: dirname(dir), dir, etc, config, secrets: join(etc, "secrets.json"), creds: join(etc, "creds") };
};
/** A lock of another process that lives. */
const hold = (w: World): void => {
	rmSync(`${w.config}.lock`, { force: true });
	symlinkSync("1:held", `${w.config}.lock`);
};
const MEANWHILE =
	"was changed meanwhile; run the command again. No credential and no config was written. Users and folders may already have been set up.";

async function prepared(w: World, argv: string[] = ["-y"], extra: Extra = { imported: both }) {
	const ready = await check(w, argv, extra);
	const events: string[] = [];
	// the folders and links are looked at once, before anything the test changes
	const input = runOf(ready);
	const run = (over: Partial<StoreEffects> = {}): Promise<string> =>
		storeStep(input, effects(w, ready, events, over)).then(
			() => "",
			(err: Error) => err.message
		);
	return { ready, events, run };
}
const writes = (events: string[]): string[] => events.filter((e) => !e.startsWith("log "));

describe("the order of the writes", () => {
	it("systemd-creds: the key is shown, then the credentials, the drop-in, the old file and the config", async () => {
		const w = at();
		deploy(w, { otp, secrets: { provider: "file" } });
		putSecrets(w, both);
		const { events, run } = await prepared(w, ["-y", "--secrets-provider", "systemd-creds"], {});
		expect(await run()).toBe("");
		expect(writes(events)).toEqual([
			"show key",
			"cred acme-read",
			"cred acme-write",
			"cred otp-seed",
			"sync",
			"dropin acme-read,acme-write,otp-seed",
			"remove plaintext",
			"write config"
		]);
		expect(readFileSync(join(w.creds, "acme-read.cred"), "utf8")).toBe("R");
		expect(existsSync(`${w.config}.lock`)).toBe(false);
	});

	it("file: the secrets file, the drop-in's removal, the config; the values come from the .cred files", async () => {
		const w = at();
		deploy(w, { secrets: { provider: "systemd-creds" } });
		putCred(w, "acme-read", "R");
		putCred(w, "acme-write", "W");
		const { events, run } = await prepared(w, ["-y", "--secrets-provider", "file"], {});
		expect(await run()).toBe("");
		expect(writes(events)).toEqual(["write secrets", "remove dropin", "write config"]);
		expect(JSON.parse(readFileSync(w.secrets, "utf8"))).toEqual(both);
		expect(events).toContain("log acme-read: migrated from systemd-creds");
	});

	it("the lines about what was stored come after the writes", async () => {
		const { events, run } = await prepared(at());
		await run();
		expect(events.indexOf("log acme-read: encrypted (systemd-creds)")).toBeGreaterThan(events.indexOf("write config"));
	});

	it("a value that doesn't read back stops before the drop-in", async () => {
		const { events, run } = await prepared(at());
		expect(await run({ readCred: () => "other" })).toBe(
			"acme-read couldn't be read back after it was stored. Stored so far: acme-read, acme-write."
		);
		expect(events).not.toContain("write config");
		expect(events.some((e) => e.startsWith("dropin"))).toBe(false);
	});
});

describe("the lock", () => {
	it("is still this process's own at the last write", async () => {
		const w = at();
		const { run } = await prepared(w);
		let seen = "";
		await run({ writeConfig: () => void (seen = readlinkSync(`${w.config}.lock`)) });
		expect(seen.startsWith(`${process.pid}:`)).toBe(true);
	});

	it("refuses work that isn't synchronous", () => {
		const w = at();
		expect(() => withStoreLock(w.config, async () => {})).toThrow("synchronous work only");
		expect(existsSync(`${w.config}.lock`)).toBe(false);
	});

	it("tells that another command holds it", () => {
		const w = at();
		hold(w);
		expect(() => withStoreLock(w.config, () => 1, 20)).toThrow(StoreBusy);
		expect(() => withStoreLock(w.config, () => 1, 20)).toThrow("another gh-broker command is writing (process 1); run it again.");
	});

	it("busy: nothing is written", async () => {
		const w = at();
		const { events, run } = await prepared(w);
		hold(w);
		expect(await run({ wait: 20 })).toContain(
			"another gh-broker command is writing (process 1); run it again. No credential and no config"
		);
		expect(writes(events)).toEqual([]);
		expect(lstatSync(`${w.config}.lock`).isSymbolicLink()).toBe(true);
	});

	it("taken over between two writes: the next one isn't made, and what was stored is named", async () => {
		const w = at();
		deploy(w, { otp });
		const { events, run } = await prepared(w);
		const message = await run({
			replaceCred: (name) => {
				events.push(`cred ${name}`);
				hold(w);
			}
		});
		expect(message).toBe(
			"the lock was taken over while writing; stored so far: acme-read. Run the command again. The key shown above (otp-seed) is not in use."
		);
		expect(writes(events)).toEqual(["show key", "cred acme-read"]);
	});

	it("taken over after the key was stored: the text says it is stored", async () => {
		const w = at();
		deploy(w, { otp });
		const { run } = await prepared(w);
		expect(await run({ writeDropin: () => hold(w) })).toContain("The key shown above (otp-seed) is stored.");
	});
});

describe("another error after a key was stored or shown", () => {
	it("says what was stored and what became of the key", async () => {
		const w = at();
		deploy(w, { otp });
		const { run } = await prepared(w);
		const message = await run({
			writeDropin: () => {
				throw new Error("no room");
			}
		});
		expect(message).toBe("no room Stored so far: acme-read, acme-write, otp-seed. The key shown above (otp-seed) is stored.");
	});

	it("a sync warning is told even when a later write fails", async () => {
		const { events, run } = await prepared(at());
		await run({
			syncCreds: () => "not synced",
			writeConfig: () => {
				throw new Error("no room");
			}
		});
		expect(events).toContain("log not synced");
	});
});

describe("the lock is checked directly before each write", () => {
	it.each([
		["systemd-creds", "the drop-in", "syncCreds", "dropin"],
		["systemd-creds", "the removal of the old file", "writeDropin", "remove plaintext"],
		["systemd-creds", "the config", "removePlaintext", "write config"],
		["file", "the drop-in's removal", "readSecrets", "remove dropin"],
		["file", "the config", "removeDropin", "write config"]
	] as const)("%s, taken over just before %s", async (provider, _what, before, write) => {
		const { ready, events, run } = await prepared(at(), ["-y", "--secrets-provider", provider]);
		const w = worldOf(ready.run.paths.config);
		const real = effects(w, ready, events);
		const message = await run({
			[before]: (...args: unknown[]) => {
				const value = (real[before] as (...a: unknown[]) => unknown)(...args);
				hold(w);
				return value;
			}
		});
		expect(message).toContain("the lock was taken over while writing");
		expect(events.some((e) => e.startsWith(write))).toBe(false);
	});

	it.each([
		["systemd-creds", "cred "],
		["file", "write secrets"]
	])("%s, taken over before the first write", async (provider, write) => {
		const w = at();
		const { ready, events, run } = await prepared(w, ["-y", "--secrets-provider", provider]);
		// the storages are looked at again under the lock: it is taken over right there
		const creds = ready.run.seen.creds;
		Object.defineProperty(ready.run.seen, "creds", {
			get: () => {
				if (lstatSync(`${w.config}.lock`, { throwIfNoEntry: false })) hold(w);
				return creds;
			}
		});
		expect(await run()).toContain("the lock was taken over while writing; stored so far: nothing.");
		expect(events.some((e) => e.startsWith(write))).toBe(false);
	});
});

describe("changed since it was read: nothing is written", () => {
	const changes: Array<[string, (w: World) => string]> = [
		["the config", (w) => (deploy(w, { defaultOwner: "other" }), `the config ${w.config}`)],
		["a .cred", (w) => (putCred(w, "acme-read", "CHANGED-LONGER"), `the credentials folder ${w.creds}`)],
		["the secrets file", (w) => (putSecrets(w, { extra: "x" }), `the secrets file ${w.secrets}`)]
	];
	it.each(changes)("%s, before the lock", async (_what, change) => {
		const w = at();
		// with a key to make: it isn't shown once something has changed
		deploy(w, { otp });
		const { events, run } = await prepared(w);
		const what = change(w);
		const before = snapshot(w.dir);
		expect(await run()).toBe(`${what} ${MEANWHILE}`);
		expect(writes(events)).toEqual([]);
		expect(snapshot(w.dir)).toEqual(before);
	});

	it.each(changes)("%s, after the key was shown", async (_what, change) => {
		const w = at();
		deploy(w, { otp });
		const { events, run } = await prepared(w);
		let what = "";
		const message = await run({ showKey: async () => void (what = change(w)) });
		expect(message).toBe(`${what} ${MEANWHILE} The key shown above (otp-seed) is not in use.`);
		expect(writes(events)).toEqual([]);
	});

	it("after the npm token was created: the text names it", async () => {
		const w = at();
		const npm = { token: "cred:npm-token", scopes: ["@acme"] };
		deploy(w, { npm } as ConfigLayer);
		const { run } = await prepared(w, ["--npm", "--secrets-provider", "file"], { imported: both, ask: async () => "" });
		const message = await run({
			mint: async () => {
				deploy(w, { defaultOwner: "other" });
				return "NEW-NPM";
			}
		});
		expect(message).toContain("The npm token created in this run isn't stored; revoke it in your npm account's Access Tokens settings.");
	});

	it("a second installer that stored between the checks and the store step keeps its values", async () => {
		const w = at();
		const first = await prepared(w);
		const second = await prepared(w, ["-y"], { imported: { "acme-read": "R2", "acme-write": "W2" } });
		expect(await second.run()).toBe("");
		const left = snapshot(w.dir);
		expect(await first.run()).toContain("was changed meanwhile");
		expect(snapshot(w.dir)).toEqual(left);
		expect(writes(first.events)).toEqual([]);
	});

	it("a config write of `agent add` between the checks and the store step stays", async () => {
		const w = at();
		deploy(w);
		const { events, run } = await prepared(w);
		const other = guardedConfig({ path: () => w.config, write: (path, text) => writeFileSync(path, text), placeOf: (p) => p });
		other.read();
		other.write(JSON.stringify({ ...example, claudeConfigDirs: { repo: ["/srv/x"] } }));
		const left = readFileSync(w.config, "utf8");
		expect(await run()).toContain(`the config ${w.config} was changed meanwhile`);
		expect(readFileSync(w.config, "utf8")).toBe(left);
		expect(writes(events)).toEqual([]);
	});
});
