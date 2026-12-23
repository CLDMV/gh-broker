/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/store-secrets.test.vitest.mts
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
 * The installer's storing step on a switch of backend (#400): stopped after each step, the
 * credentials are still usable with the config in force, a `.cred` that doesn't decrypt to what
 * was stored stops the install with the plaintext file untouched, and an older plaintext token
 * never replaces a newer `.cred`. The disk is a small model.
 */
import { describe, it, expect } from "vitest";
import { credentialPlan, credentialConflicts, deployedUsesSystemdCreds } from "../src/cli/credentials.ts";
import { storeSecrets, type StoreSecretsIo } from "../src/cli/store-secrets.ts";

type Disk = {
	/** the backend the config on disk names */
	config: "file" | "systemd-creds";
	plaintext: Record<string, string> | null;
	creds: Record<string, string>;
	dropin: string[] | null;
};

const NAMES = ["owner-read", "owner-write"];

function make(disk: Disk, { failAt = Infinity, decryptWrong = false }: { failAt?: number; decryptWrong?: boolean } = {}) {
	let step = 0;
	const calls: string[] = [];
	const tick = (name: string): void => {
		calls.push(name);
		if (++step >= failAt) throw new Error(`stopped at step ${step} (${name})`);
	};
	let nextConfig: Disk["config"] = disk.config;
	const io: StoreSecretsIo & { setBackend(p: Disk["config"]): void } = {
		setBackend: (p) => {
			nextConfig = p;
		},
		ensureCredsDir: () => tick("ensureCredsDir"),
		credExists: (n) => n in disk.creds,
		encrypt: (n, v) => {
			tick("encrypt");
			disk.creds[n] = v;
		},
		decrypt: (n) => (decryptWrong ? "something else" : (disk.creds[n] ?? null)),
		syncCreds: () => tick("syncCreds"),
		writeDropin: (names) => {
			tick("writeDropin");
			disk.dropin = names;
		},
		writeSecrets: (tokens) => {
			tick("writeSecrets");
			disk.plaintext = { ...tokens };
		},
		writeConfig: () => {
			tick("writeConfig");
			disk.config = nextConfig;
		},
		plaintextExists: () => disk.plaintext !== null,
		removePlaintext: () => {
			tick("removePlaintext");
			disk.plaintext = null;
		},
		removeLeftovers: () => tick("removeLeftovers"),
		removeDropin: () => {
			tick("removeDropin");
			disk.dropin = null;
		},
		log: () => {}
	};
	return { io, calls };
}

const planFor = (disk: Disk, over: Record<string, unknown> = {}) =>
	credentialPlan({
		needed: NAMES,
		optional: new Set(),
		cliSecrets: {},
		imported: {},
		env: {},
		existingFile: { ...(disk.plaintext ?? {}) },
		decrypt: (n) => disk.creds[n],
		mints: () => false,
		mint: async () => "",
		appKeyName: undefined,
		nonInteractive: true,
		promptHidden: async () => "",
		log: () => {},
		...over
	});

/** Every needed credential can be had from the place the config in force names. */
function usable(disk: Disk): boolean {
	const source = disk.config === "file" ? (disk.plaintext ?? {}) : disk.creds;
	return NAMES.every((n) => typeof source[n] === "string" && source[n]!.length > 0);
}

describe("storeSecrets on a switch of backend", () => {
	it.each([
		[
			"file to systemd-creds",
			"systemd-creds" as const,
			(): Disk => ({ config: "file", plaintext: { "owner-read": "A1", "owner-write": "B1" }, creds: {}, dropin: null })
		],
		[
			"systemd-creds to file",
			"file" as const,
			(): Disk => ({ config: "systemd-creds", plaintext: null, creds: { "owner-read": "A1", "owner-write": "B1" }, dropin: NAMES })
		]
	])("%s: stopped after any step, the credentials are usable with the config in force", async (_name, to, start) => {
		// the full run, to count its steps
		const full = start();
		const probe = make(full);
		probe.io.setBackend(to);
		await storeSecrets({ provider: to, plan: planFor(full), io: probe.io });
		expect(probe.calls.length).toBeGreaterThan(2);
		expect(full.config).toBe(to);
		expect(usable(full)).toBe(true);
		for (let k = 1; k <= probe.calls.length; k++) {
			const disk = start();
			const { io } = make(disk, { failAt: k });
			io.setBackend(to);
			await expect(storeSecrets({ provider: to, plan: planFor(disk), io })).rejects.toThrow(/stopped at step/);
			expect(usable(disk), `stopped at step ${k}`).toBe(true);
		}
	});

	it("the plaintext file goes only after the config that names systemd-creds is written", async () => {
		const disk: Disk = { config: "file", plaintext: { "owner-read": "A1", "owner-write": "B1" }, creds: {}, dropin: null };
		const { io, calls } = make(disk);
		io.setBackend("systemd-creds");
		await storeSecrets({ provider: "systemd-creds", plan: planFor(disk), io });
		expect(calls.indexOf("writeConfig")).toBeGreaterThan(-1);
		expect(calls.indexOf("removePlaintext")).toBeGreaterThan(calls.indexOf("writeConfig"));
		expect(calls.indexOf("removeLeftovers")).toBeGreaterThan(calls.indexOf("writeConfig"));
	});

	it("the credentials are synced after the last encrypt and before the config; the plaintext goes after the config", async () => {
		const disk: Disk = { config: "file", plaintext: { "owner-read": "A1", "owner-write": "B1" }, creds: {}, dropin: null };
		const { io, calls } = make(disk);
		io.setBackend("systemd-creds");
		await storeSecrets({ provider: "systemd-creds", plan: planFor(disk), io });
		expect(calls.indexOf("syncCreds")).toBeGreaterThan(calls.lastIndexOf("encrypt"));
		expect(calls.indexOf("writeConfig")).toBeGreaterThan(calls.indexOf("syncCreds"));
		expect(calls.indexOf("removePlaintext")).toBeGreaterThan(calls.indexOf("writeConfig"));
	});

	it("on a switch to the file the systemd drop-in goes only after the config is written", async () => {
		const disk: Disk = { config: "systemd-creds", plaintext: null, creds: { "owner-read": "A1", "owner-write": "B1" }, dropin: NAMES };
		const { io, calls } = make(disk);
		io.setBackend("file");
		await storeSecrets({ provider: "file", plan: planFor(disk), io });
		expect(calls.indexOf("removeDropin")).toBeGreaterThan(calls.indexOf("writeConfig"));
	});

	it("a .cred that decrypts to something else stops the install with the file and the config untouched", async () => {
		const disk: Disk = { config: "file", plaintext: { "owner-read": "A1", "owner-write": "B1" }, creds: {}, dropin: null };
		const { io, calls } = make(disk, { decryptWrong: true });
		io.setBackend("systemd-creds");
		await expect(storeSecrets({ provider: "systemd-creds", plan: planFor(disk), io })).rejects.toThrow(
			/doesn't decrypt to the value that was stored; nothing was removed/
		);
		expect(disk.plaintext).toEqual({ "owner-read": "A1", "owner-write": "B1" });
		expect(disk.config).toBe("file");
		expect(calls).not.toContain("writeConfig");
		expect(calls).not.toContain("removePlaintext");
	});

	it("a leftover plaintext file with an older token doesn't replace the newer .cred", async () => {
		const disk: Disk = {
			config: "systemd-creds",
			plaintext: { "owner-read": "OLDER", "owner-write": "OLDER" },
			creds: { "owner-read": "NEWER", "owner-write": "NEWER" },
			dropin: NAMES
		};
		const { io, calls } = make(disk);
		io.setBackend("systemd-creds");
		await storeSecrets({ provider: "systemd-creds", plan: planFor(disk, { credWins: true }), io });
		expect(disk.creds).toEqual({ "owner-read": "NEWER", "owner-write": "NEWER" });
		expect(calls).not.toContain("encrypt");
		expect(disk.plaintext).toBeNull(); // and the leftover is deleted
	});

	it("removes leftover temp files even when there is no plaintext file", async () => {
		const disk: Disk = { config: "systemd-creds", plaintext: null, creds: { "owner-read": "A", "owner-write": "B" }, dropin: NAMES };
		const { io, calls } = make(disk);
		io.setBackend("systemd-creds");
		await storeSecrets({ provider: "systemd-creds", plan: planFor(disk, { credWins: true }), io });
		expect(calls).toContain("removeLeftovers");
		expect(calls).not.toContain("removePlaintext");
	});
});

describe("a run with a new value that stops at any step", () => {
	const GIVEN = "GIVEN-R";
	const start = (from: Disk["config"]): Disk =>
		from === "file"
			? {
					config: "file",
					plaintext: { "owner-read": "A1", "owner-write": "B1" },
					creds: { "owner-read": "OLD-CRED", "owner-write": "B1" },
					dropin: null
				}
			: { config: "systemd-creds", plaintext: null, creds: { "owner-read": "A1", "owner-write": "B1" }, dropin: NAMES };

	/** One install run toward `to`, with the value of owner-read given or not. Stops with the way out on a conflict. */
	async function install(disk: Disk, to: Disk["config"], given: boolean, io: StoreSecretsIo & { setBackend(p: Disk["config"]): void }) {
		const cliSecrets = given ? { "owner-read": GIVEN } : {};
		const decrypt = (n: string) => disk.creds[n];
		const conflicts = credentialConflicts({ needed: NAMES, existingFile: disk.plaintext ?? {}, decrypt, given: (n) => n in cliSecrets });
		if (conflicts.length > 0) return { stopped: conflicts };
		io.setBackend(to);
		const plan = planFor(disk, { cliSecrets, credWins: deployedUsesSystemdCreds({ secrets: { provider: disk.config } }), decrypt });
		await storeSecrets({ provider: to, plan, io });
		return { stopped: [] as string[] };
	}

	it.each([
		["file", "systemd-creds" as const],
		["systemd-creds", "file" as const]
	] as const)("%s to %s: the next run finishes or stops, and the way out finishes it", async (from, to) => {
		const probe = start(from);
		const p = make(probe);
		await install(probe, to, true, p.io);
		const steps = p.calls.length;
		expect(steps).toBeGreaterThan(2);
		for (let k = 1; k <= steps; k++) {
			const disk = start(from);
			const first = make(disk, { failAt: k });
			await expect(install(disk, to, true, first.io)).rejects.toThrow(/stopped at step/);
			// the next run has no value to give
			const second = make(disk);
			const r = await install(disk, to, false, second.io);
			if (r.stopped.length > 0) {
				expect(r.stopped.every((n) => NAMES.includes(n))).toBe(true);
				const third = make(disk);
				const again = await install(disk, to, true, third.io);
				expect(again.stopped, `stopped at step ${k}`).toEqual([]);
			}
			expect(usable(disk), `stopped at step ${k}`).toBe(true);
			expect(disk.config, `stopped at step ${k}`).toBe(to);
			const stored = to === "file" ? disk.plaintext! : disk.creds;
			expect(stored["owner-read"], `stopped at step ${k}`).toBe(r.stopped.length > 0 ? GIVEN : stored["owner-read"]);
		}
	});
});
