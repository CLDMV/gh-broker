/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/stores-checks.test.vitest.mts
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
 * The checks of the credential stores (#428): a first install on an empty folder, later reads that fail,
 * the ways out that are printed, and the values asked for before anything changes.
 */
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../src/cli/install-args.ts";
import { preflight, type PreflightInput } from "../src/cli/preflight.ts";
import { runStores, stagePlan, type Backend, type CredsRead, type FileRead } from "../src/cli/stores.ts";
import { writeFileFollowingLink } from "../src/write-all.ts";
import { NEEDED, SEEDS, TOKENS, credsDisk, drive, fileDisk, usable, values, type Disk, type Run } from "./helpers/stores-disk.mts";

const TO_FILE = ["--secrets-provider", "file"];
const TO_CREDS = ["--secrets-provider", "systemd-creds"];
const without = (names: string[]): Record<string, string | null> => {
	const out = values();
	for (const n of names) delete out[n];
	return out;
};
const asFile = (v: Record<string, string | null>): Record<string, string> => v as Record<string, string>;
const given = Object.fromEntries(TOKENS.map((n) => [n, `V-${n}`]));
const printed = (text: string, label: string): string[] => {
	const m = new RegExp(`${label}\\s*sudo gh-broker (install[^\\n]*)`).exec(text);
	expect(m, `${label} in:\n${text}`).not.toBeNull();
	return m![1]!.split(" ").slice(1);
};
const noErrors = (r: { stopped?: string; error?: Error }): void => {
	expect(r.stopped).toBeUndefined();
	expect(r.error).toBeUndefined();
};
/** A stop of the checks: nothing written, no seed made. */
const stops = async (disk: Disk, run: Run = {}): Promise<string> => {
	const r = await drive(disk, run);
	expect(r.stopped, r.error?.message).toBeDefined();
	expect(r.writes).toEqual([]);
	expect(r.seeds).toEqual([]);
	return r.stopped!;
};
const nothing = (): Disk => ({ config: false, creds: null, file: null, dropin: null, dist: false, crypt: true, lostCopies: [] });

const ROOT = join(process.cwd(), "tmp", "stores-checks-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const ME = process.getuid?.() ?? 0;
const GID = process.getgid?.() ?? 0;

/** The read-only part of a run, on real files under `root`, as install.ts calls it. */
const readOnly = (root: string, argv: string[], more: Partial<PreflightInput> = {}): ReturnType<typeof preflight> => {
	const opts = parseArgs(argv);
	const paths = { config: join(root, "etc", "example", "config.json"), secrets: join(root, "etc", "example", "secrets.json") };
	return preflight({
		argv,
		opts,
		imported: {},
		env: {},
		example: JSON.parse(readFileSync(join(process.cwd(), "config.example.json"), "utf8")),
		operatorFile: undefined,
		paths,
		appDir: join(root, "app"),
		svcGroup: "unused",
		service: { uid: ME, gid: GID },
		fromGlobal: true,
		ask: async () => "acme",
		confirm: async () => false,
		choose: async (pre) => pre,
		promptHidden: async (q) => `T-${q.trim().split(" ")[0]}`,
		log: () => {},
		step: () => {},
		writeConfig: (merged, place) =>
			writeFileFollowingLink(paths.config, JSON.stringify(merged), { mode: 0o640 }, { trustedUid: ME, place }),
		removeFile: () => rmSync(paths.secrets, { force: true }),
		override: {
			trustedUid: ME,
			hidden: [],
			stores: { dropinPath: join(root, "creds.conf"), decrypt: () => null, gid: GID, trustedUid: ME, fchown: () => {} }
		},
		...more
	});
};

describe("a first install on an empty folder", () => {
	let root = "";
	beforeEach(() => {
		root = mkdtempSync(join(ROOT, "case-"));
	});
	const tokens = ["--secret", "acme-read=R", "--secret", "acme-write=W"];
	for (const backend of ["systemd-creds", "file"] as Backend[]) {
		for (const named of [false, true]) {
			for (const terminal of [false, true]) {
				it(`${backend}, ${named ? "with" : "without"} --secrets-path, ${terminal ? "with a terminal" : "-y"}`, async () => {
					const folder = join(root, "etc", "example");
					const argv = [
						...(terminal ? [] : ["-y", "--owner", "acme", ...tokens]),
						...(terminal && !named && backend === "systemd-creds" ? [] : ["--secrets-provider", backend]),
						...(named ? ["--secrets-path", join(folder, "tokens.json")] : [])
					];
					const run = readOnly(root, argv);
					if (named && backend === "systemd-creds") {
						await expect(run).rejects.toThrow('is only used by the "file" provider');
						expect(existsSync(join(root, "etc"))).toBe(false);
						return;
					}
					const ready = await run;
					expect(ready.found.provider).toBe(backend);
					expect(ready.places.toBeMade).toBe(folder);
					expect(ready.secrets).toBe(join(folder, named ? "tokens.json" : "secrets.json"));
					expect(Object.keys(ready.checked.typed ?? {})).toEqual(terminal ? ["acme-read", "acme-write"] : []);
					expect(existsSync(join(root, "etc")), "nothing is made by the reading part").toBe(false);
					if (backend !== "file") return;
					// the places worked out before the folder was there are the ones the writes accept
					mkdirSync(folder, { recursive: true });
					const plan = stagePlan(ready.checked, {
						cliSecrets: ready.flow.opts.cliSecrets,
						imported: { "otp-seed": "SEED" },
						env: {},
						mints: () => false,
						mint: async () => "",
						appKeyName: undefined,
						nonInteractive: !terminal,
						promptHidden: async () => "",
						log: () => {}
					});
					await runStores(ready.checked, plan);
					expect(JSON.parse(readFileSync(ready.secrets, "utf8"))).toEqual({
						"acme-read": terminal ? "T-acme-read" : "R",
						"acme-write": terminal ? "T-acme-write" : "W",
						"otp-seed": "SEED"
					});
					expect(existsSync(join(folder, "config.json"))).toBe(true);
				});
			}
		}
	}
	it("a --secrets-path in a folder this run doesn't make still stops", async () => {
		const argv = ["-y", "--owner", "acme", ...tokens, ...TO_FILE, "--secrets-path", join(root, "etc", "example", "sub", "s.json")];
		await expect(readOnly(root, argv)).rejects.toThrow("doesn't exist; the installer doesn't create it");
	});
	it("an agent user given without a flag is named with the other flags", async () => {
		const folder = join(root, "etc", "example");
		mkdirSync(folder, { recursive: true });
		writeFileSync(
			join(folder, "config.json"),
			JSON.stringify({
				owners: { acme: { read: "cred:acme-read", write: "cred:acme-write" } },
				otp: { seed: "cred:otp-seed" },
				secrets: { provider: "file" }
			})
		);
		writeFileSync(join(folder, "secrets.json"), JSON.stringify({ "acme-read": "R", "acme-write": "W" }));
		await expect(readOnly(root, ["agent1", "-y"])).rejects.toThrow("Add the other flags of this run: --agent-user.");
	});
});

describe("a later read that fails stops before the drop-in and the config", () => {
	const runs: [string, () => Disk, string[]][] = [
		["an update with systemd-creds", () => credsDisk(), []],
		["a switch to file", () => credsDisk(), TO_FILE],
		["a switch to systemd-creds", () => fileDisk(), TO_CREDS]
	];
	type Fault = (read: CredsRead | FileRead, name: string) => CredsRead | FileRead;
	const faults: [string, Fault][] = [
		["can't be read", () => ({ state: "unreadable", code: "EIO" })],
		["isn't there", () => ({ state: "missing" })],
		[
			"lacks one name",
			(read, name) => {
				if (read.state !== "ok") return read;
				const left: Record<string, string> = { ...(read.values as Record<string, string>) };
				delete left[name];
				return { state: "ok", values: left };
			}
		]
	];
	for (const [label, make, flags] of runs) {
		for (const [what, fault] of faults) {
			it(`${label}: a read that ${what}`, async () => {
				for (const store of ["creds", "file"] as const) {
					for (let at = 2; at <= 8; at++) {
						for (const name of ["owner-read", "otp-seed"]) {
							const disk = make();
							const before = disk.provider;
							disk.readAs = (s, n, read) => (s === store && n === at ? fault(read, name) : read);
							const r = await drive(disk, { argv: flags });
							const where = `${store} read ${at}, ${name}`;
							expect(r.error, where).toBeUndefined();
							if (r.writes.includes("writeConfig")) {
								expect(usable(disk), where).toBe(true);
								if (disk.provider === "systemd-creds") expect(disk.dropin, where).toEqual(NEEDED);
							} else {
								expect(r.stopped, where).toBeDefined();
								expect(r.writes, where).not.toContain("writeDropin");
								expect(disk.provider, where).toBe(before);
							}
						}
					}
				}
			});
		}
	}
	it("a decrypt that fails in an ordinary update: no drop-in without the name", async () => {
		const disk = credsDisk({
			readAs: (store, n, read) => (store === "creds" && n === 2 ? { state: "ok", values: { ...values(), "otp-seed": null } } : read)
		});
		const r = await drive(disk);
		expect(r.stopped).toContain("otp-seed can't be decrypted now");
		expect(r.writes).not.toContain("writeDropin");
		expect(r.writes).not.toContain("writeConfig");
	});
	it("a switch to file whose copy reads back as another value", async () => {
		const disk = credsDisk({
			readAs: (store, n, read) => (store === "file" && n === 2 ? { state: "ok", values: { ...asFile(values()), "owner-read": "?" } } : read)
		});
		const r = await drive(disk, { argv: TO_FILE });
		expect(r.stopped).toContain("doesn't hold the value that was copied for owner-read");
		expect(r.writes).not.toContain("writeConfig");
	});
	it("the folder is synced after the new values and after the copy", async () => {
		const toCreds = (await drive(fileDisk(), { argv: TO_CREDS })).events.filter((e) => !e.startsWith("log:"));
		const last = toCreds.map((e) => e.startsWith("writeCred")).lastIndexOf(true);
		expect(toCreds.slice(last + 1, toCreds.indexOf("writeDropin"))).toContain("syncCreds");
		const toFile = (await drive(credsDisk(), { argv: [...TO_FILE, "--secret", "owner-read=NEW"] })).events.filter(
			(e) => !e.startsWith("log:")
		);
		expect(toFile.slice(toFile.indexOf("writeCred:owner-read"), toFile.indexOf("writeFile"))).toContain("syncCreds");
	});
	it("a drop-in cut off by a full disk leaves the config alone, and the next run repairs it", async () => {
		const disk = credsDisk({ dropinCut: true });
		const r = await drive(disk);
		expect(r.error?.message).toContain("cut off");
		expect(r.writes).not.toContain("writeConfig");
		disk.dropinCut = false;
		noErrors(await drive(disk));
		expect(disk.dropin).toEqual(NEEDED);
	});
});

describe("an unreadable or broken other store is not an empty one", () => {
	for (const interactive of [false, true]) {
		const t = interactive ? "with a terminal" : "without one";
		it(`a seed only the new config names, ${t}`, async () => {
			const run: Run = { interactive, deployed: NEEDED.filter((n) => n !== "otp-seed") };
			expect(await stops(fileDisk({ file: asFile(without(["otp-seed"])), credsError: "EIO" }), run)).toContain(
				"can't be read (EIO), so it may hold it"
			);
			expect(await stops(credsDisk({ creds: without(["otp-seed"]), dropin: null, fileError: "EACCES" }), run)).toContain(
				"can't be read (EACCES), so it may hold it"
			);
			expect(await stops(credsDisk({ creds: without(["otp-seed"]), dropin: null, file: "broken" }), run)).toContain(
				"can't be used (not valid JSON), so it may hold it"
			);
		});
		it(`a token, ${t}: it isn't said to be in neither store`, async () => {
			const text = await stops(fileDisk({ file: asFile(without(["owner-read"])), credsError: "EIO" }), { interactive });
			expect(text).toContain("can't be read (EIO)");
			expect(text).not.toContain("neither store");
		});
	}
	it("a lost credential: the message says the other store may hold a copy", async () => {
		expect(await stops(fileDisk({ file: null, credsError: "EIO" }))).toContain("can't be read (EIO), so it may hold a copy");
		expect(await stops(credsDisk({ creds: null, file: "broken" }))).toContain("can't be used (not valid JSON), so it may hold a copy");
	});
	it("a switch onto one stops", async () => {
		expect(await stops(fileDisk({ credsError: "EIO" }), { argv: TO_CREDS })).toContain("so nothing can be copied into it");
		expect(await stops(credsDisk({ file: "broken" }), { argv: TO_FILE })).toContain("so nothing can be copied into it");
		expect(await stops(credsDisk({ fileError: "EIO" }), { argv: TO_FILE })).toContain("so nothing can be copied into it");
	});
	it("an update goes on and says so", async () => {
		const r = await drive(fileDisk({ credsError: "EIO" }));
		noErrors(r);
		expect(r.text).toContain("can't be read (EIO) and isn't used");
	});
	it("a copy of an unused name is replaced by --use-copy, and the run says so", async () => {
		const disk = credsDisk({ creds: values({ extra: "A" }), file: { extra: "B" } });
		const r = await drive(disk, { argv: ["--use-copy", "extra"] });
		noErrors(r);
		expect(r.text).toContain("extra is replaced by the copy.");
		expect(disk.creds?.["extra"]).toBe("B");
	});
});

describe("an empty named store takes nothing from the other one", () => {
	const cases: [string, () => Disk, Run][] = [
		["a file with no entries", () => fileDisk({ file: {}, creds: values() }), {}],
		["a file with only an empty text", () => fileDisk({ file: { "owner-read": "" }, creds: values() }), {}],
		["a creds folder with no file", () => credsDisk({ creds: {}, dropin: null, file: asFile(values()) }), { deployed: [] }]
	];
	for (const [name, make, run] of cases) {
		for (const interactive of [false, true]) {
			it(`${name}, ${interactive ? "with a terminal" : "without one"}`, async () => {
				expect(await stops(make(), { ...run, interactive })).toContain("A copy that isn't used was found in");
			});
		}
	}
});

describe("a systemd-creds that doesn't work", () => {
	const broken = (over: Partial<Disk> = {}): Disk =>
		credsDisk({ creds: Object.fromEntries(NEEDED.map((n) => [n, null])), crypt: false, ...over });
	const goes = async (disk: Disk, run: Run): Promise<void> => {
		const r = await drive(disk, run);
		noErrors(r);
		expect(r.seeds).toEqual(SEEDS);
		expect(disk.provider).toBe("file");
		expect(disk.dropin).toBeNull();
		expect(r.writes.filter((w) => w.startsWith("writeCred") || w.startsWith("keepLostCred"))).toEqual([]);
		expect((disk.file as Record<string, string>)["owner-read"]).toBe("V-owner-read");
	};
	it("the printed command moves to the plaintext file, without a terminal", async () => {
		const text = await stops(broken());
		const argv = printed(text, "giving up the encrypted credentials:");
		expect(argv).toEqual(["--secrets-provider", "file", "--non-interactive", "--replace-lost"]);
		await goes(broken(), { argv, imported: given });
	});
	it("and with a terminal, where the tokens are typed before anything changes", async () => {
		const argv = printed(await stops(broken(), { interactive: true }), "giving up the encrypted credentials:");
		await goes(broken(), { argv, interactive: true, typed: given });
	});
	it("values given don't help while the encrypted credentials stay the store", async () => {
		expect(await stops(broken(), { imported: { ...given, "otp-seed": "A", "scrub-seed": "B" } })).toContain(
			"systemd-creds doesn't work on this host"
		);
	});
	it("a file with other values stops, and says to give the flag again", async () => {
		const text = await stops(broken({ file: { extra: "OLD" } }), {
			argv: [...TO_FILE, "--replace-lost"],
			imported: given
		});
		expect(text).toContain("Add --replace-lost again.");
	});
});

describe("with file in force, a seed the deployed config names is lost, not made anew", () => {
	for (const interactive of [false, true]) {
		it(interactive ? "with a terminal" : "without one", async () => {
			const text = await stops(fileDisk({ file: asFile(without(["otp-seed"])) }), { interactive });
			expect(text).toContain(`otp-seed isn't in the secrets file`);
			expect(text).toContain("give them up: sudo gh-broker install");
		});
	}
	it("an empty file with the tokens given: the seeds stop", async () => {
		expect(await stops(fileDisk({ file: {} }), { imported: given })).toContain("Lost: otp-seed, scrub-seed");
	});
	it("--replace-lost makes it", async () => {
		const disk = fileDisk({ file: asFile(without(["otp-seed"])) });
		const r = await drive(disk, { argv: ["--replace-lost"] });
		noErrors(r);
		expect(r.seeds).toEqual(["otp-seed"]);
	});
	it("a seed only the new config names is made", async () => {
		const disk = fileDisk({ file: asFile(without(["otp-seed"])) });
		const r = await drive(disk, { deployed: NEEDED.filter((n) => n !== "otp-seed") });
		noErrors(r);
		expect(r.seeds).toEqual(["otp-seed"]);
	});
});

describe("values are asked for before anything changes", () => {
	const disk = (): Disk => fileDisk({ file: asFile(without(["owner-write"])) });
	it("an empty answer stops", async () => {
		expect(await stops(disk(), { interactive: true })).toContain('empty value for "owner-write"');
	});
	it("a typed value is stored, and was asked for before the first write", async () => {
		const d = disk();
		const r = await drive(d, { interactive: true, typed: { "owner-write": "W2" } });
		noErrors(r);
		expect((d.file as Record<string, string>)["owner-write"]).toBe("W2");
		expect(r.events.indexOf("prompt:owner-write")).toBeLessThan(r.events.indexOf("writeFile"));
		expect(r.events.filter((e) => e === "prompt:owner-write")).toHaveLength(1);
	});
	it("an optional one may be left out, and is asked for once", async () => {
		const r = await drive(disk(), { interactive: true, optional: ["owner-write"] });
		noErrors(r);
		expect(r.events.filter((e) => e === "prompt:owner-write")).toHaveLength(1);
	});
	it("a lost App key can't be typed", async () => {
		const d = credsDisk({ creds: values({ "app-key": null }), dropin: null });
		expect(await stops(d, { interactive: true, app: "app-key", argv: ["--replace-lost"] })).toContain("app-key is the App private key");
	});
	it("a new npm token without a terminal stops", async () => {
		expect(await stops(credsDisk(), { npm: "npm-token" })).toContain("creating the npm token needs a browser login");
	});
});

describe("the texts name what was found", () => {
	it("no config: the trace is named, not a config", async () => {
		const dist = await stops({ ...nothing(), dist: true });
		expect(dist).toContain("an earlier install is still deployed");
		expect(dist).not.toContain("the deployed config");
		expect(await stops({ ...nothing(), dropin: ["owner-read"] })).toContain("the systemd drop-in of an earlier install");
	});
	it("missing and undecryptable ones are told apart", async () => {
		const creds = without(["otp-seed"]);
		creds["owner-read"] = null;
		const text = await stops(credsDisk({ creds }));
		expect(text).toContain("owner-read.cred can't be decrypted");
		expect(text).toContain("otp-seed.cred isn't there");
		expect(text).toContain("restore the host key and the missing files");
		const only = await stops(credsDisk({ creds: without(["otp-seed"]) }));
		expect(only).not.toContain("host key");
	});
	it("the delete command of a token asks for the file that holds it", async () => {
		const token = await stops(fileDisk({ file: asFile(without(["owner-write"])), creds: values() }));
		expect(token).toContain("--delete-copy owner-write --non-interactive --secrets-file <file>");
		const seed = await stops(credsDisk({ creds: without(["otp-seed"]), dropin: null, file: { "otp-seed": "S" } }), {
			deployed: NEEDED.filter((n) => n !== "otp-seed")
		});
		expect(seed).not.toContain("--secrets-file");
	});
});

describe("a failed sync on a switch to systemd-creds", () => {
	it("the note names the kept file", async () => {
		const disk = fileDisk({ syncFails: true });
		const r = await drive(disk, { argv: TO_CREDS, defaultPath: "/etc/example/default/secrets.json" });
		noErrors(r);
		expect(disk.file).toEqual(values());
		expect(r.text).toContain("the secrets file /etc/example/secrets.json was not touched: it is still there with its entries.");
		expect(r.text).toContain("then delete it by hand: sudo shred -u /etc/example/secrets.json");
		expect(r.text).not.toContain("Run the installer again");
	});
	it("at the default path the advice stays, and the next run removes the file", async () => {
		const disk = fileDisk({ syncFails: true });
		const r = await drive(disk, { argv: TO_CREDS });
		noErrors(r);
		expect(r.text).toContain("was not touched. Run the installer again.");
		disk.syncFails = false;
		noErrors(await drive(disk));
		expect(disk.file).toBeNull();
	});
});
