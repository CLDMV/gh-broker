/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/stores.test.vitest.mts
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
 * The two credential stores (#428): the store named by the deployed config is the only one that counts,
 * and the other one never supplies a value. Each group is numbered as in the design. The disk is a small
 * model (tests/helpers/stores-disk.mts), and `drive` makes the same calls as install.ts does.
 */
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import {
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	existsSync,
	writeFileSync
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../src/cli/install-args.ts";
import { realStoresIo } from "../src/cli/stores-real.ts";
import { readSecretsFile, writeSecretsFile } from "../src/cli/secret-store.ts";
import type { StoresIo } from "../src/cli/stores.ts";
import {
	FILE_PATH,
	NEEDED,
	SEEDS,
	credsDisk,
	drive,
	fileDisk,
	makeIo,
	usable,
	valueInForce,
	values,
	type Disk,
	type Run
} from "./helpers/stores-disk.mts";

const NEW = ["--secret", "owner-read=NEW"];
const TO_FILE = ["--secrets-provider", "file"];
const TO_CREDS = ["--secrets-provider", "systemd-creds"];
const without = (names: string[], base: Record<string, string | null> = values()): Record<string, string | null> => {
	const out = { ...base };
	for (const n of names) delete out[n];
	return out;
};
const rest = (names: string[]): string[] => NEEDED.filter((n) => !names.includes(n));
const asFile = (v: Record<string, string | null>): Record<string, string> => v as Record<string, string>;
/** The printed command with this flag in the text, as the argv `parseArgs` takes. */
const printed = (text: string, label: string): string[] => {
	const m = new RegExp(`${label}\\s*sudo gh-broker (install[^\\n]*)`).exec(text);
	expect(m, `${label} in:\n${text}`).not.toBeNull();
	return m![1]!.split(" ").slice(1);
};
const noErrors = (r: { stopped?: string; error?: Error }): void => {
	expect(r.stopped).toBeUndefined();
	expect(r.error).toBeUndefined();
};

describe("1. which store is in force", () => {
	it("each backend named by the config", async () => {
		expect((await drive(fileDisk())).found).toMatchObject({ backend: "file", trace: "config", provider: "file" });
		expect((await drive(credsDisk())).found).toMatchObject({ backend: "systemd-creds", trace: "config" });
	});
	it("an unknown backend named stops the run", async () => {
		const r = await drive(credsDisk({ provider: "tape" }));
		expect(r.stopped).toContain("names the secrets backend tape");
		expect(r.writes).toEqual([]);
	});
	it("a config that names none: the drop-in says systemd-creds", async () => {
		expect((await drive(credsDisk({ provider: undefined }))).found).toMatchObject({ backend: "systemd-creds", trace: "dropin" });
	});
	it("no config and no drop-in: a finished install means file", async () => {
		const disk = fileDisk({ config: false, provider: undefined });
		expect((await drive(disk)).found).toMatchObject({ backend: "file", trace: "dist" });
	});
	it("no trace at all: the store that holds something counts", async () => {
		const c = credsDisk({ config: false, provider: undefined, dropin: null, dist: false });
		expect((await drive(c)).found).toMatchObject({ backend: "systemd-creds", trace: "none" });
		const f = fileDisk({ config: false, provider: undefined, dropin: null, dist: false });
		expect((await drive(f)).found).toMatchObject({ backend: "file", trace: "none" });
	});
	it("both hold something: the backend of this run counts (the flag, or the answer)", async () => {
		const both = (): Disk =>
			credsDisk({ config: false, provider: undefined, dropin: null, dist: false, file: asFile(values({ "owner-read": "X" })) });
		expect((await drive(both(), { argv: TO_FILE })).found).toMatchObject({ backend: "file", provider: "file" });
		expect((await drive(both(), { interactive: true, answer: "file" })).found).toMatchObject({ backend: "file" });
	});
	it("both hold the same values and nothing says which: systemd-creds, no question", async () => {
		const d = credsDisk({ config: false, provider: undefined, dropin: null, dist: false, file: asFile(values()) });
		expect((await drive(d)).found).toMatchObject({ backend: "systemd-creds" });
	});
});

describe("2. stopped after every write", () => {
	const scenarios: [string, () => Disk, string[]][] = [
		["an update with systemd-creds", () => credsDisk(), []],
		["an update with file", () => fileDisk(), []],
		["a switch to file", () => credsDisk(), TO_FILE],
		["a switch to systemd-creds", () => fileDisk(), TO_CREDS]
	];
	const differs = (d: Disk): boolean => {
		const other = d.provider === "file" ? d.creds : d.file;
		const force = d.provider === "file" ? d.file : d.creds;
		if (!other || typeof other !== "object" || !force || typeof force !== "object") return false;
		return Object.keys(other).some((n) => other[n] !== undefined && other[n] !== force[n]);
	};
	for (const [name, make, flags] of scenarios) {
		for (const withValue of [true, false]) {
			it(`${name}, ${withValue ? "with" : "without"} a new value`, async () => {
				const argv = [...flags, ...(withValue ? NEW : [])];
				const full = await drive(make(), { argv });
				noErrors(full);
				const n = full.writes.length;
				expect(withValue ? n : 0).toBeGreaterThan(withValue ? 0 : -1);
				for (let k = 1; k <= n; k++) {
					const disk = make();
					const r = await drive(disk, { argv, failAt: k });
					expect(r.error?.message, `write ${k}`).toMatch(/stopped at write/);
					expect(usable(disk), `usable after write ${k}`).toBe(true);
					if (withValue) expect(valueInForce(disk, "owner-read"), `new value after write ${k}`).toBe("NEW");
					// a second run without the value ends with the newest one and nothing different in the other store
					const again = await drive(disk, { argv: flags });
					noErrors(again);
					expect(valueInForce(disk, "owner-read")).toBe(withValue ? "NEW" : "R1");
					expect(usable(disk)).toBe(true);
					expect(differs(disk)).toBe(false);
				}
			});
		}
	}
});

describe("3. file in force: a switch, otp rotate, two installs", () => {
	it("no stop, and the rotated seed stays", async () => {
		const disk = credsDisk();
		noErrors(await drive(disk, { argv: TO_FILE }));
		expect(disk.provider).toBe("file");
		(disk.file as Record<string, string>)["otp-seed"] = "S2"; // what `otp rotate` writes
		for (let i = 0; i < 2; i++) {
			const r = await drive(disk);
			noErrors(r);
			expect(r.notes).toEqual([]);
			expect(r.seeds).toEqual([]);
			expect(valueInForce(disk, "otp-seed")).toBe("S2");
		}
		expect(Object.keys(disk.creds ?? {})).toEqual([]);
		expect(disk.dropin).toBeNull();
	});
});

describe("4. systemd-creds in force with a newer token in the file", () => {
	it("it isn't used, it is named, the file stays; then --use-copy takes it", async () => {
		const disk = credsDisk({ file: { "owner-read": "NEWER" } });
		const r = await drive(disk);
		noErrors(r);
		expect(valueInForce(disk, "owner-read")).toBe("R1");
		expect(r.text).toContain(`owner-read has another value in the secrets file ${FILE_PATH}`);
		expect(disk.file).toEqual({ "owner-read": "NEWER" });
		const take = await drive(disk, { argv: ["--use-copy", "owner-read"] });
		noErrors(take);
		expect(valueInForce(disk, "owner-read")).toBe("NEWER");
		expect(disk.file).toBeNull();
	});
});

describe("5. clean-up", () => {
	it("equal copies go", async () => {
		const disk = credsDisk({ file: asFile(values()) });
		noErrors(await drive(disk));
		expect(disk.file).toBeNull();
		const f = fileDisk({ creds: values() });
		noErrors(await drive(f));
		expect(Object.keys(f.creds ?? {})).toEqual([]);
	});
	it("a different one and an unknown one stay and are named", async () => {
		const disk = credsDisk({ file: { "owner-read": "X", "unknown-one": "U" } });
		const r = await drive(disk);
		noErrors(r);
		expect(disk.file).toEqual({ "owner-read": "X", "unknown-one": "U" });
		expect(r.text).toContain("owner-read has another value");
		expect(r.text).toContain("unknown-one is only in");
	});
	it("a line break at the end is equal", async () => {
		const disk = credsDisk({ file: { "owner-read": "R1\n" } });
		noErrors(await drive(disk));
		expect(disk.file).toBeNull();
	});
	it("a file of only zeros is deleted, a broken one stays and is named", async () => {
		const z = credsDisk({ file: "zeros" });
		noErrors(await drive(z));
		expect(z.file).toBeNull();
		const b = credsDisk({ file: "broken" });
		const r = await drive(b);
		noErrors(r);
		expect(b.file).toBe("broken");
		expect(r.text).toContain("can't be read and isn't used. Look at it, then delete it.");
	});
	it("a failed sync deletes nothing", async () => {
		const disk = credsDisk({ file: asFile(values()), syncFails: true });
		noErrors(await drive(disk));
		expect(disk.file).toEqual(values());
	});
	it("with file in force: a different copy and one that can't be decrypted stay and are named", async () => {
		const disk = fileDisk({ creds: { "owner-read": "R1", "owner-write": "OTHER", "otp-seed": null } });
		const r = await drive(disk);
		noErrors(r);
		expect(disk.creds).toEqual({ "owner-write": "OTHER", "otp-seed": null });
		expect(r.text).toContain("owner-write has another value");
		expect(r.text).toContain("otp-seed in the encrypted credentials");
		expect(r.text).toContain("can't be decrypted");
	});
});

describe("6. a switch onto a store that holds something", () => {
	it("other values: it stops before the first write", async () => {
		const disk = fileDisk({ creds: { "owner-read": "OTHER" } });
		const r = await drive(disk, { argv: TO_CREDS });
		expect(r.stopped).toContain("already holds other values for: owner-read");
		expect(r.writes).toEqual([]);
		expect(disk.provider).toBe("file");
	});
	it("equal values go on", async () => {
		const disk = fileDisk({ creds: { "owner-read": "R1" } });
		noErrors(await drive(disk, { argv: TO_CREDS }));
		expect(disk.provider).toBe("systemd-creds");
	});
	it("a name given in this run isn't compared", async () => {
		const disk = fileDisk({ creds: { "owner-read": "OTHER" } });
		noErrors(await drive(disk, { argv: [...TO_CREDS, ...NEW] }));
		expect(disk.creds?.["owner-read"]).toBe("NEW");
	});
});

describe("7. condition 1: a credential that lies only in the other store", () => {
	it("systemd-creds in force: it stops, with the name, the store and the exact command, and no seed is made", async () => {
		const disk = credsDisk({
			creds: without(["owner-write", "otp-seed"]),
			dropin: rest(["owner-write", "otp-seed"]),
			file: asFile(values())
		});
		const r = await drive(disk);
		expect(r.stopped).toContain("owner-write, otp-seed are missing in the encrypted credentials");
		expect(r.stopped).toContain("sudo gh-broker install --use-copy owner-write --use-copy otp-seed --non-interactive");
		expect(r.stopped).toContain("sudo gh-broker install --delete-copy owner-write --delete-copy otp-seed --non-interactive");
		expect(r.stopped).toContain(`the secrets file ${FILE_PATH}`);
		expect(r.stopped).not.toMatch(/W1|S1/);
		expect(r.seeds).toEqual([]);
		expect(r.writes).toEqual([]);
	});
	it("file in force: the same, the other way", async () => {
		const disk = fileDisk({ file: asFile(without(["owner-write", "otp-seed"])), creds: values() });
		const r = await drive(disk);
		expect(r.stopped).toContain("owner-write, otp-seed are missing in the secrets file");
		expect(r.stopped).toContain("--use-copy owner-write --use-copy otp-seed");
		expect(r.seeds).toEqual([]);
		expect(r.writes).toEqual([]);
	});
	it("an optional one only gets a note", async () => {
		const disk = credsDisk({ creds: without(["owner-write"]), dropin: rest(["owner-write"]), file: { "owner-write": "W9" } });
		const r = await drive(disk, { optional: ["owner-write"] });
		noErrors(r);
		expect(r.text).toContain("owner-write is only in the secrets file");
		expect(valueInForce(disk, "owner-write")).toBeUndefined();
	});
	it("install.ts checks before its first change, and a stop goes through die", () => {
		const read = (file: string): string => readFileSync(join(process.cwd(), "src", "cli", file), "utf8");
		const src = read("install.ts");
		const check = src.indexOf("await preflight(");
		expect(check).toBeGreaterThan(-1);
		const calls = [
			/\bcreateAgentUser\(requested\)/,
			/\bensureServiceUser\(/,
			/\bensureAgentGroup\(/,
			/\bensureDirs\(/,
			/\bensureBrokerNodeLink\(/,
			/\bensureDropDir\(/,
			/\bcreateNpmToken\(\{/,
			/\bdeployDist\(/,
			/\binstallUnit\(/,
			/\brestartService\(/,
			/\brunStores\(/
		];
		for (const call of calls) expect(src.search(call), String(call)).toBeGreaterThan(check);
		// the part that reads changes nothing itself
		for (const file of ["preflight.ts", "stores-flow.ts"])
			for (const call of [...calls, /\bmkdirSync\(/, /\bwriteFileSync\(/]) expect(read(file), `${file} ${call}`).not.toMatch(call);
		expect(src).toMatch(/instanceof StoresStop \? `\$\{err\.message\}\\n\$\{UPGRADE_LINE\}`/);
		const flow = read("stores-flow.ts");
		expect(flow.indexOf("await chooseStores(i)")).toBeGreaterThan(-1);
		expect(flow.indexOf("await chooseStores(i)")).toBeLessThan(flow.indexOf("await o.npm?.()"));
		expect(src.indexOf("seedsToMake(checked, flow)")).toBeGreaterThan(check);
		expect(src.indexOf("seedsToMake(checked, flow)")).toBeLessThan(src.indexOf("stagePlan(checked"));
		// a stop of the run itself carries the upgrade line too, and no step of the stores is called by hand
		expect(src.match(/UPGRADE_LINE/g)?.length).toBeGreaterThanOrEqual(3);
		for (const direct of [/\bfindStores\(/, /\bcheckStores\(/, /\bneedsSeed\(/]) expect(src, String(direct)).not.toMatch(direct);
		expect(src.indexOf("stagePlan(checked")).toBeLessThan(src.indexOf("runStores(checked"));
	});
});

describe("8. order of the writes", () => {
	it("a switch to file: the config after the copy, the drop-in away before the first .cred goes", async () => {
		const r = await drive(credsDisk(), { argv: TO_FILE });
		const w = r.writes;
		expect(w.indexOf("writeFile")).toBeLessThan(w.indexOf("writeConfig"));
		expect(w.indexOf("removeDropin")).toBeGreaterThan(w.indexOf("writeConfig"));
		expect(w.indexOf("removeDropin")).toBeLessThan(w.findIndex((e) => e.startsWith("removeCred")));
	});
	it("a switch to systemd-creds: the copy and the drop-in, then the config, the plaintext last", async () => {
		const r = await drive(fileDisk(), { argv: TO_CREDS });
		const w = r.writes;
		const lastCred = w.map((e) => e.startsWith("writeCred")).lastIndexOf(true);
		expect(w.indexOf("writeDropin")).toBeGreaterThan(lastCred);
		expect(w.indexOf("writeConfig")).toBeGreaterThan(w.indexOf("writeDropin"));
		expect(w[w.length - 1]).toBe("removeFile");
	});
});

describe("9. a copy that reads back differently", () => {
	it("stops, and the old store and the config are unchanged", async () => {
		const disk = fileDisk({ corrupt: true });
		const r = await drive(disk, { argv: TO_CREDS });
		expect(r.stopped).toContain("doesn't decrypt to the value that was copied");
		expect(disk.provider).toBe("file");
		expect(disk.file).toEqual(values());
		expect(r.writes.includes("writeConfig")).toBe(false);
		expect(r.writes.includes("removeFile")).toBe(false);
	});
});

describe("10. a credential the config doesn't use", () => {
	it("is copied too, and is not in the drop-in", async () => {
		const disk = fileDisk({ file: asFile(values({ "unused-token": "U1" })) });
		noErrors(await drive(disk, { argv: TO_CREDS }));
		expect(disk.creds?.["unused-token"]).toBe("U1");
		expect(disk.dropin).toEqual(NEEDED);
	});
	it("an entry with an impossible name stops the switch", async () => {
		const disk = fileDisk({ file: asFile(values({ "a/b": "X" })) });
		const r = await drive(disk, { argv: TO_CREDS });
		expect(r.stopped).toContain("a/b");
		expect(r.writes).toEqual([]);
	});
});

describe("11. no message holds a value", () => {
	const sec = (tag: string): Record<string, string> => Object.fromEntries(NEEDED.map((n) => [n, `SECRET-${tag}-${n}`]));
	const runs: [string, () => Disk, Run][] = [
		[
			"a credential only in the other store",
			() => credsDisk({ creds: without(["owner-write"], sec("c")), dropin: rest(["owner-write"]), file: { "owner-write": "SECRET-F-w" } }),
			{}
		],
		["a lost store", () => credsDisk({ creds: null, file: sec("f") }), {}],
		["a switch onto other values", () => fileDisk({ file: sec("f"), creds: { "owner-read": "SECRET-C-r" } }), { argv: TO_CREDS }],
		["a copy that differs", () => credsDisk({ creds: sec("c"), file: { "owner-read": "SECRET-F-r" } }), {}],
		["a value on the command line", () => credsDisk({ creds: sec("c") }), { argv: ["--secret", "owner-read=SECRET-ARGV"] }]
	];
	it.each(runs)("%s", async (_name, make, run) => {
		const r = await drive(make(), run);
		expect(r.stopped !== undefined || r.error === undefined).toBe(true);
		expect(r.text).not.toContain("SECRET-");
	});
});

describe("12. condition 2: a copy with another value is named on every install until it is settled", () => {
	const take = "sudo gh-broker install --use-copy owner-read --non-interactive";
	const del = "sudo gh-broker install --delete-copy owner-read --non-interactive";
	const cases: [string, () => Disk][] = [
		["systemd-creds in force", () => credsDisk({ file: { "owner-read": "OTHER" } })],
		["file in force", () => fileDisk({ creds: { "owner-read": "OTHER" } })]
	];
	for (const [name, make] of cases) {
		it(`${name}: three installs name it with both commands`, async () => {
			const disk = make();
			for (let i = 0; i < 3; i++) {
				const r = await drive(disk);
				noErrors(r);
				expect(r.text).toContain(`take it over: ${take}`);
				expect(r.text).toContain(`delete it:    ${del}`);
			}
		});
		for (const [label, argv] of [
			["--use-copy", ["--use-copy", "owner-read"]],
			["--delete-copy", ["--delete-copy", "owner-read"]]
		] as [string, string[]][]) {
			it(`${name}: after ${label} the next install says nothing`, async () => {
				const disk = make();
				noErrors(await drive(disk, { argv }));
				const next = await drive(disk);
				noErrors(next);
				expect(next.notes).toEqual([]);
			});
		}
	}
	it("a plaintext file with a second differing entry: it stays and is still named", async () => {
		const disk = credsDisk({ file: { "owner-read": "OTHER", second: "E" } });
		noErrors(await drive(disk, { argv: ["--use-copy", "owner-read"] }));
		expect(disk.file).toEqual({ second: "E" });
		const next = await drive(disk);
		expect(next.text).toContain("second is only in");
		expect(disk.file).toEqual({ second: "E" });
	});
});

describe("13. the same file under two paths, on real files", () => {
	const ROOT = join(process.cwd(), "tmp", "stores-tests");
	mkdirSync(ROOT, { recursive: true });
	afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
	const ME = process.getuid?.() ?? 0;
	const GID = process.getgid?.() ?? 0;
	let dir = "";
	beforeEach(() => {
		dir = mkdtempSync(join(ROOT, "case-"));
	});
	/** The file part is real, at `path`; the creds part is the model. */
	const realFile =
		(path: string) =>
		(disk: Disk, ev: string[], o: { failAt?: number; provider: () => "file" | "systemd-creds" }): StoresIo => {
			const base = makeIo(disk, ev, o);
			return {
				...base,
				readFile: () => {
					if (!existsSync(path)) return { state: "missing" };
					return { state: "ok", values: readSecretsFile(path) };
				},
				writeFile: (v) => {
					writeSecretsFile(path, v, { gid: GID }, { trustedUid: ME, fchown: () => {} });
					ev.push("writeFile");
				},
				removeFile: () => {
					rmSync(path, { force: true }); // stands in for the installer's own
					ev.push("removeFile");
				}
			};
		};
	const first = (): string => {
		const real = join(dir, "real.json");
		writeSecretsFile(real, values() as Record<string, string>, { gid: GID }, { trustedUid: ME, fchown: () => {} });
		return real;
	};
	it("file stays in force: no name of it is zeroed", async () => {
		const real = first();
		const link = join(dir, "hard.json");
		linkSync(real, link);
		const sym = join(dir, "sym.json");
		symlinkSync(real, sym);
		for (const path of [real, link, sym]) {
			const r = await drive(fileDisk({ file: null, creds: null }), { io: realFile(path) });
			noErrors(r);
			expect(r.writes.includes("removeFile")).toBe(false);
			expect(readSecretsFile(real)).toEqual(values());
			expect(readSecretsFile(link)).toEqual(values());
		}
		expect(lstatSync(sym).isSymbolicLink()).toBe(true);
	});
	it("a switch away from file reads the values before the file goes", async () => {
		const real = first();
		const link = join(dir, "hard.json");
		linkSync(real, link);
		const disk = fileDisk({ file: null });
		const r = await drive(disk, { io: realFile(link), argv: TO_CREDS });
		noErrors(r);
		expect(disk.creds).toEqual(values());
		expect(existsSync(link)).toBe(false);
	});
});

describe("14. no config, both stores filled with different values", () => {
	const make = (): Disk => credsDisk({ config: false, provider: undefined, dropin: null, dist: false, file: { "owner-read": "X" } });
	it("no terminal and no flag: it stops and says to name the backend", async () => {
		const r = await drive(make());
		expect(r.stopped).toContain("--secrets-provider");
		expect(r.writes).toEqual([]);
	});
	it("with the flag it goes on", async () => {
		noErrors(await drive(make(), { argv: TO_CREDS }));
	});
});

describe("15. a .cred that can't be decrypted and that the config doesn't use", () => {
	it("an update goes on, names it, and keeps it out of the drop-in", async () => {
		const disk = credsDisk({ creds: values({ legacy: null }) });
		const r = await drive(disk);
		noErrors(r);
		expect(r.text).toContain("legacy.cred can't be decrypted and the config doesn't use it. It stays where it is.");
		expect(disk.dropin).toEqual(NEEDED);
	});
	it("a switch goes on and names it", async () => {
		const disk = credsDisk({ creds: values({ legacy: null }) });
		const r = await drive(disk, { argv: TO_FILE });
		noErrors(r);
		expect(disk.file).toEqual(values());
		expect(r.text).toContain("legacy in the encrypted credentials");
	});
});

describe("16. a switch away from a secrets.path", () => {
	const line = `Once the config names systemd-creds, ${FILE_PATH} isn't used any more. This run deletes it at the end; if it stops after the config was written, run the installer again, or delete the file.`;
	it("the deployed path is dropped on the switch, and the sentence is printed before the config is written", async () => {
		const full = await drive(fileDisk({ path: FILE_PATH }), { argv: TO_CREDS });
		noErrors(full);
		expect(full.merged?.["secrets"]).toEqual({ provider: "systemd-creds" });
		const at = full.writes.indexOf("writeConfig") + 1;
		const disk = fileDisk({ path: FILE_PATH });
		const r = await drive(disk, { argv: TO_CREDS, failAt: at });
		expect(r.error?.message).toMatch(/writeConfig/);
		expect(r.logs.some((l) => l.trim() === line)).toBe(true);
		expect(r.events.findIndex((e) => e.includes(line))).toBeLessThan(r.events.indexOf("writeConfig"));
		expect(disk.file).not.toBeNull();
	});
	it("a path given in this run is refused, before anything is written", async () => {
		const r = await drive(fileDisk(), { argv: [...TO_CREDS, "--secrets-path", FILE_PATH] });
		expect(r.stopped).toContain('is only used by the "file" provider');
		expect(r.writes).toEqual([]);
	});
	it("a path from a --config file that isn't the deployed one is refused too", async () => {
		const r = await drive(fileDisk({ path: FILE_PATH }), { argv: TO_CREDS, secrets: { provider: "file", path: "/srv/other/s.json" } });
		expect(r.stopped).toContain('is only used by the "file" provider');
	});
	it("no sentence when an entry stays (a differing copy, or a failed sync)", async () => {
		const differs = await drive(credsDisk({ file: { "owner-read": "X" } }));
		expect(differs.text).not.toContain("isn't used any more");
		const sw = await drive(fileDisk({ file: asFile(values()), creds: { "owner-read": "OTHER" } }), {
			argv: [...TO_CREDS, "--use-copy", "owner-read"]
		});
		expect(sw.stopped).toBeUndefined();
		const failed = await drive(fileDisk({ syncFails: true }), { argv: TO_CREDS });
		expect(failed.text).not.toContain("isn't used any more");
	});
	it("every entry equal: the sentence is printed; a second differing entry: it is not", async () => {
		const eq = await drive(credsDisk({ file: asFile(values()) }));
		expect(eq.text).toContain("isn't used any more");
		const extra = await drive(credsDisk({ file: asFile(values({ extra: "E" })) }));
		expect(extra.text).not.toContain("isn't used any more");
	});
});

describe("17. the printed commands do what they say", () => {
	const missingIn = (name: string, dir: "creds" | "file"): Disk =>
		dir === "creds"
			? credsDisk({ creds: without([name]), dropin: rest([name]), file: { [name]: `COPY-${name}` } })
			: fileDisk({ file: asFile(without([name])), creds: { [name]: `COPY-${name}` } });
	const names = ["owner-write", "otp-seed", "scrub-seed"];
	for (const dir of ["creds", "file"] as const) {
		for (const name of names) {
			it(`${name}, in force: ${dir}: take it over`, async () => {
				const disk = missingIn(name, dir);
				const stop = await drive(disk);
				const argv = printed(stop.stopped!, "take it over:");
				const r = await drive(disk, { argv });
				noErrors(r);
				expect(r.seeds).toEqual([]);
				expect(valueInForce(disk, name)).toBe(`COPY-${name}`);
				for (const other of NEEDED.filter((n) => n !== name)) expect(valueInForce(disk, other)).toBe(values()[other]);
			});
			it(`${name}, in force: ${dir}: delete it`, async () => {
				const disk = missingIn(name, dir);
				const stop = await drive(disk);
				const argv = printed(stop.stopped!, "delete it:");
				const r = await drive(disk, { argv });
				if (SEEDS.includes(name)) {
					noErrors(r);
					expect(r.seeds).toEqual([name]);
					expect(valueInForce(disk, name)).toBe(`NEW-${name}`);
					const left = dir === "creds" ? disk.file : disk.creds;
					expect(left === null || !(name in (left as object))).toBe(true);
				} else {
					expect(r.stopped).toContain("Give the token in the same run");
					const left = (dir === "creds" ? disk.file : disk.creds) as Record<string, string>;
					expect(left[name]).toBe(`COPY-${name}`);
				}
			});
		}
	}
});

describe("18. names that can't be shown in a command", () => {
	it.each(["-dash", "has space", 'q"uote', "line\nbreak"])("%j: no command, and the reason", async (name) => {
		const disk = credsDisk({ file: { [name]: "X" } });
		const r = await drive(disk);
		noErrors(r);
		expect(r.text).toContain("its name can't be shown in a command");
		expect(r.text).not.toMatch(/gh-broker install[^\n]*(dash|space|uote|break)/);
	});
	it("a value given with --secret is not in the output", async () => {
		const r = await drive(credsDisk({ file: { "owner-read": "X" } }), { argv: ["--secret", "owner-read=ARGV-VALUE"] });
		noErrors(r);
		expect(r.text).not.toContain("ARGV-VALUE");
	});
});

describe("19. --use-copy and --delete-copy refusals", () => {
	it("a name in neither store", async () => {
		const r = await drive(credsDisk({ file: { "owner-read": "X" } }), { argv: ["--use-copy", "ghost"] });
		expect(r.stopped).toContain("there is no copy of ghost");
		expect((await drive(credsDisk(), { argv: ["--delete-copy", "ghost"] })).stopped).toContain("there is no copy of ghost");
	});
	it("both flags for one name", async () => {
		const r = await drive(credsDisk({ file: { "owner-read": "X" } }), {
			argv: ["--use-copy", "owner-read", "--delete-copy", "owner-read"]
		});
		expect(r.stopped).toContain("Pick one");
	});
	it("--delete-copy for a name whose .cred can't be decrypted, with no value given", async () => {
		const disk = credsDisk({ creds: values({ "owner-read": null }), file: { "owner-read": "X" } });
		expect((await drive(disk, { argv: ["--delete-copy", "owner-read"] })).stopped).toContain("may be the last good one");
		expect((await drive(disk, { argv: ["--delete-copy", "owner-read", ...NEW] })).stopped).toBeUndefined();
	});
	it("--use-copy of a copy that can't be decrypted, or with a value given as well", async () => {
		const disk = fileDisk({ creds: { "owner-read": null } });
		expect((await drive(disk, { argv: ["--use-copy", "owner-read"] })).stopped).toContain("can't be decrypted");
		const d2 = credsDisk({ file: { "owner-read": "X" } });
		expect((await drive(d2, { argv: ["--use-copy", "owner-read", ...NEW] })).stopped).toContain("is given as well");
	});
	it("a name like ../x is refused when the flags are read", async () => {
		await expect(drive(credsDisk(), { argv: ["--use-copy", "../x"] })).rejects.toThrow(/unsafe credential name/);
		await expect(drive(credsDisk(), { argv: ["--delete-copy", "../x"] })).rejects.toThrow(/unsafe credential name/);
	});
	it("the flags are set only when given", () => {
		const o = parseArgs(["-y"]);
		expect(o.useCopy).toBeUndefined();
		expect(o.deleteCopy).toBeUndefined();
		expect(o.replaceLost).toBeUndefined();
		const p = parseArgs(["--use-copy", "a", "--use-copy", "b", "--delete-copy", "c", "--replace-lost"]);
		expect([p.useCopy, p.deleteCopy, p.replaceLost]).toEqual([["a", "b"], ["c"], true]);
	});
});

describe("20. --delete-copy on a switch", () => {
	const make = (): Disk => credsDisk({ file: { "owner-read": "OLDCOPY", extra: "E" } });
	const argv = [...TO_FILE, "--delete-copy", "owner-read", "--delete-copy", "extra"];
	it("the store in force never loses a value, and the copy is gone at the end", async () => {
		const full = await drive(make(), { argv });
		noErrors(full);
		for (let k = 1; k <= full.writes.length; k++) {
			const disk = make();
			const r = await drive(disk, { argv, failAt: k });
			expect(r.error?.message).toMatch(/stopped at write/);
			expect(usable(disk), `after write ${k}`).toBe(true);
			noErrors(await drive(disk, { argv: TO_FILE }));
			expect(disk.file).toEqual(values());
			expect(usable(disk)).toBe(true);
		}
	});
	it("the other direction", async () => {
		const disk = fileDisk({ creds: { "owner-read": "OLDCOPY", extra: "E" } });
		noErrors(await drive(disk, { argv: [...TO_CREDS, "--delete-copy", "owner-read", "--delete-copy", "extra"] }));
		expect(disk.creds).toEqual(values());
	});
});

describe("21. several names, and runs that didn't come from the global package", () => {
	const make = (): Disk =>
		credsDisk({
			creds: without(["owner-write", "otp-seed"]),
			dropin: rest(["owner-write", "otp-seed"]),
			file: { "owner-write": "WF", "otp-seed": "SF" }
		});
	it("one printed command settles both", async () => {
		const disk = make();
		const stop = await drive(disk);
		noErrors(await drive(disk, { argv: printed(stop.stopped!, "take it over:") }));
		expect(valueInForce(disk, "owner-write")).toBe("WF");
		expect(valueInForce(disk, "otp-seed")).toBe("SF");
	});
	it("the extra lines", async () => {
		const r = await drive(make(), { command: { fromGlobal: false, otherFlags: ["--owner", "--npm"] } });
		expect(r.stopped).toContain("Add the other flags of this run: --owner, --npm.");
		expect(r.stopped).toContain("Start it the same way you started this one");
	});
});

describe("22. damaged or empty", () => {
	type Damage = { name: string; make: (old: boolean) => Disk; stops: boolean; code?: string };
	const oldFile = (): Record<string, string> => ({
		"owner-read": "OLD-R",
		"owner-write": "OLD-W",
		"otp-seed": "OLD-S",
		"scrub-seed": "OLD-C"
	});
	const credsIn = (over: Partial<Disk>, old: boolean): Disk => credsDisk({ ...(old ? { file: oldFile() } : {}), ...over });
	const fileIn = (over: Partial<Disk>, old: boolean): Disk =>
		fileDisk({ ...(old ? { creds: oldFile() as Record<string, string | null> } : {}), ...over });
	const damages: Damage[] = [
		{ name: "a. creds folder EACCES", make: (o) => credsIn({ credsError: "EACCES" }, o), stops: true, code: "EACCES" },
		{ name: "a. creds folder EIO", make: (o) => credsIn({ credsError: "EIO" }, o), stops: true, code: "EIO" },
		{ name: "a. secrets file EACCES", make: (o) => fileIn({ fileError: "EACCES" }, o), stops: true, code: "EACCES" },
		{ name: "a. secrets file EIO", make: (o) => fileIn({ fileError: "EIO" }, o), stops: true, code: "EIO" },
		{ name: "b. one .cred can't be decrypted", make: (o) => credsIn({ creds: values({ "owner-read": null }) }, o), stops: true },
		{
			name: "b. every .cred can't be decrypted",
			make: (o) => credsIn({ creds: Object.fromEntries(NEEDED.map((n) => [n, null])) }, o),
			stops: true
		},
		{ name: "c. creds folder missing", make: (o) => credsIn({ creds: null }, o), stops: true },
		{ name: "c. creds folder empty, drop-in names files", make: (o) => credsIn({ creds: {} }, o), stops: true },
		{ name: "d. secrets file missing", make: (o) => fileIn({ file: null }, o), stops: true }
	];
	for (const d of damages) {
		for (const old of [true, false]) {
			for (const mode of ["update", "switch"] as const) {
				for (const terminal of [true, false]) {
					it(`${d.name}, ${old ? "with" : "without"} an old copy, ${mode}, ${terminal ? "with" : "without"} a terminal`, async () => {
						const disk = d.make(old);
						const inFile = disk.provider === "file";
						const flags = mode === "switch" ? (inFile ? TO_CREDS : TO_FILE) : [];
						const r = await drive(disk, { argv: flags, interactive: terminal });
						expect(r.stopped, r.error?.message).toBeDefined();
						expect(r.writes).toEqual([]);
						expect(r.seeds).toEqual([]);
						expect(r.text).not.toContain("OLD-");
						if (d.code) {
							expect(r.stopped).toContain(`can't be read (${d.code})`);
							expect(r.stopped).not.toContain("--replace-lost");
						}
					});
				}
			}
		}
	}
});

describe("23. the traces, and restored machines", () => {
	it("the config wins over the drop-in", async () => {
		expect((await drive(fileDisk({ dropin: ["owner-read"] }))).found).toMatchObject({ backend: "file", trace: "config" });
	});
	it("a first install with both stores missing goes on", async () => {
		const disk: Disk = { config: false, creds: null, file: null, dropin: null, dist: false, crypt: true, lostCopies: [] };
		const r = await drive(disk, { argv: [...TO_CREDS, ...TOKENS_GIVEN().slice(0, 4)] });
		noErrors(r);
		expect(r.seeds).toEqual(SEEDS);
		expect(disk.creds?.["owner-read"]).toBe("V-owner-read");
	});
	it("all of /etc restored with another host key: every .cred is lost", async () => {
		const disk = credsDisk({ creds: Object.fromEntries(NEEDED.map((n) => [n, null])) });
		const r = await drive(disk);
		expect(r.stopped).toContain("can't be decrypted on this host");
		expect(r.writes).toEqual([]);
	});
	it("all of /etc restored, file: it goes on", async () => {
		noErrors(await drive(fileDisk()));
	});
	it("only config.json restored: it stops; with the tokens given only the seeds are left", async () => {
		const disk = credsDisk({ creds: null, dropin: null });
		expect((await drive(disk)).stopped).toContain("doesn't exist");
		const r = await drive(disk, { argv: TOKENS_GIVEN().slice(0, 4) });
		expect(r.stopped).toContain("Lost: otp-seed, scrub-seed");
		expect(r.stopped).not.toContain("Lost: owner-read");
	});
	it("a config written by hand that was never installed stops once; --replace-lost goes on", async () => {
		const mk = (): Disk => ({
			config: true,
			provider: "file",
			creds: null,
			file: null,
			dropin: null,
			dist: false,
			crypt: true,
			lostCopies: []
		});
		const stop = await drive(mk());
		expect(stop.stopped).toContain("doesn't exist");
		const d = mk();
		const r = await drive(d, { argv: ["--replace-lost", ...TOKENS_GIVEN().slice(0, 4)] });
		noErrors(r);
		expect(r.seeds).toEqual(SEEDS);
		expect(valueInForce(d, "otp-seed")).toBe("NEW-otp-seed");
	});
});

describe("27. every released layout updates without flags: no stop, the store stays, nothing in plaintext", () => {
	const layouts: [string, () => Disk, "creds" | "file"][] = [
		[
			"v0.2.x: a config without a secrets block, no drop-in, the dist deployed",
			() => credsDisk({ provider: undefined, dropin: null }),
			"creds"
		],
		["systemd-creds with a drop-in", () => credsDisk(), "creds"],
		["file", () => fileDisk(), "file"],
		["file with a secrets.path", () => fileDisk({ path: FILE_PATH }), "file"],
		["no config, the dist deployed, a secrets file", () => fileDisk({ config: false, provider: undefined }), "file"]
	];
	for (const [name, make, kind] of layouts) {
		it(name, async () => {
			const disk = make();
			const r = await drive(disk);
			noErrors(r);
			expect(r.seeds).toEqual([]);
			if (kind === "creds") {
				expect(disk.provider).toBe("systemd-creds");
				expect(disk.file).toBeNull();
				expect(disk.creds).toEqual(values());
			} else {
				expect(disk.provider).toBe("file");
				expect(disk.file).toEqual(values());
				expect(disk.creds ?? null).toBeNull();
			}
			expect(disk.temps ?? false).toBe(false);
		});
	}
	it("a config without a backend and only a plaintext file: the file counts", async () => {
		const disk = fileDisk({ provider: undefined, dist: false });
		const r = await drive(disk);
		noErrors(r);
		expect(r.found?.backend).toBe("file");
	});
	it("a v0.2.x update that is stopped after every write, then run again", async () => {
		const full = await drive(credsDisk({ provider: undefined, dropin: null }), { argv: NEW });
		for (let k = 1; k <= full.writes.length; k++) {
			const disk = credsDisk({ provider: undefined, dropin: null });
			await drive(disk, { argv: NEW, failAt: k });
			noErrors(await drive(disk));
			expect(disk.file).toBeNull();
			expect(valueInForce(disk, "owner-read")).toBe("NEW");
		}
	});
});

describe("28. the sentence about the old file, and every other text that asks for a delete or a move", () => {
	it("the sentence names the config as the thing that makes the file unused, and is exact", async () => {
		const r = await drive(fileDisk(), { argv: TO_CREDS });
		expect(r.logs).toContain(
			`  Once the config names systemd-creds, ${FILE_PATH} isn't used any more. This run deletes it at the end; if it stops after the config was written, run the installer again, or delete the file.`
		);
	});
	it("the texts that ask somebody to delete a file, listed", () => {
		const src = readFileSync(join(process.cwd(), "src", "cli", "stores.ts"), "utf8");
		const asks = src
			.split("\n")
			.filter((l) => /(delete|move) (it|the file|them)|Look at it, then delete|then delete it/i.test(l) && /`/.test(l));
		// the sentence in step 6, the note for a file that can't be read ("Look at it, then delete it"), the printed --delete-copy commands
		expect(asks.length).toBeGreaterThan(0);
		expect(src).not.toContain("delete it yourself");
	});
});

describe("29. a switch from file with a secrets.path (the deployed one), in the model and the real function", () => {
	it("goes through, and the config has no path", async () => {
		const disk = fileDisk({ path: FILE_PATH });
		const r = await drive(disk, { argv: TO_CREDS });
		noErrors(r);
		expect(r.merged?.["secrets"]).toEqual({ provider: "systemd-creds" });
		expect(disk.provider).toBe("systemd-creds");
	});
	it("the command printed for a switch that an older version died in works for such a config", async () => {
		const disk = fileDisk({ file: null, dropin: [...NEEDED], creds: values({ extra: "E1" }), path: FILE_PATH });
		const stop = await drive(disk);
		const argv = printed(stop.stopped!, "which may be older:");
		const r = await drive(disk, { argv });
		noErrors(r);
		expect(disk.provider).toBe("systemd-creds");
	});
});

describe("30. --delete-copy settles a .cred that can't be decrypted", () => {
	it("it goes, and the next install says nothing", async () => {
		const disk = fileDisk({ creds: { legacy: null } });
		const first = await drive(disk);
		expect(first.text).toContain("legacy in the encrypted credentials");
		noErrors(await drive(disk, { argv: ["--delete-copy", "legacy"] }));
		expect(disk.creds ?? {}).toEqual({});
		const again = await drive(disk);
		noErrors(again);
		expect(again.notes).toEqual([]);
	});
});

describe("31. --replace-lost settles an optional credential", () => {
	it("the .cred is kept aside, the drop-in no longer names it, and the next update goes through", async () => {
		const mk = (): Disk => credsDisk({ creds: values({ "owner-write": null }) });
		const disk = mk();
		const r = await drive(disk, { argv: ["--replace-lost"], optional: ["owner-write"] });
		noErrors(r);
		expect(disk.lostCopies).toEqual(["owner-write"]);
		expect(disk.creds?.["owner-write"]).toBeUndefined();
		expect(disk.dropin).not.toContain("owner-write");
		for (let i = 0; i < 2; i++) noErrors(await drive(disk, { optional: ["owner-write"] }));
	});
	it("without the flag the update stops, as before", async () => {
		const r = await drive(credsDisk({ creds: values({ "owner-write": null }) }), { optional: ["owner-write"] });
		expect(r.stopped).toContain("owner-write.cred can't be decrypted");
	});
});

describe("32. the backend a --config file names is the answer to the question", () => {
	it("a first unattended install with a config that names file: file, and a path beside it is fine", async () => {
		const disk: Disk = { config: false, creds: null, file: null, dropin: null, dist: false, crypt: true, lostCopies: [] };
		const r = await drive(disk, { argv: TOKENS_GIVEN(), secrets: { provider: "file", path: FILE_PATH } });
		noErrors(r);
		expect(r.found?.provider).toBe("file");
		expect(r.merged?.["secrets"]).toEqual({ provider: "file", path: FILE_PATH });
	});
	it("with a terminal the question preselects what the config names", async () => {
		const mk = (): Disk => ({ config: false, creds: null, file: null, dropin: null, dist: false, crypt: true, lostCopies: [] });
		const r = await drive(mk(), { interactive: true, argv: TOKENS_GIVEN(), secrets: { provider: "file" } });
		expect(r.asked).toEqual(["file"]);
		const none = await drive(mk(), { interactive: true, argv: TOKENS_GIVEN() });
		expect(none.asked).toEqual(["systemd-creds"]);
	});
});

describe("33. plaintext temp files of an interrupted write", () => {
	it("a systemd-creds install deletes them also when the secrets file itself isn't there", async () => {
		const disk = credsDisk({ temps: true });
		const r = await drive(disk);
		noErrors(r);
		expect(r.writes).toContain("removeTemps");
		expect(disk.temps).toBe(false);
	});
	it("not with file in force", async () => {
		const r = await drive(fileDisk());
		expect(r.writes).not.toContain("removeTemps");
	});
});

describe("34. every credential known to be missing stops in the checks, before any change", () => {
	const first = (): Disk => ({ config: false, creds: null, file: null, dropin: null, dist: false, crypt: true, lostCopies: [] });
	it("a required token in neither store, without a terminal", async () => {
		const r = await drive(first(), { argv: [...TO_FILE, "--secret", "owner-read=R"] });
		expect(r.stopped).toContain("owner-write is in neither store, and there is no terminal to ask");
		expect(r.writes).toEqual([]);
	});
	it("an unknown name in --secret", async () => {
		const r = await drive(credsDisk(), { argv: ["--secret", "nope=1"] });
		expect(r.stopped).toContain("--secret names no credential this config uses: nope");
		expect(r.writes).toEqual([]);
	});
	it("the App key can't be typed, also with a terminal", async () => {
		for (const interactive of [false, true]) {
			const r = await drive(credsDisk({ creds: values(), dropin: NEEDED }), { app: "app-key", interactive });
			expect(r.stopped, String(interactive)).toContain("app-key is the App private key and can't be typed");
			expect(r.writes).toEqual([]);
		}
	});
	it("given by --secrets-file or the environment, none of them stops", async () => {
		const viaFile = await drive(first(), { argv: TO_FILE, imported: { "owner-read": "R", "owner-write": "W" } });
		noErrors(viaFile);
		const viaEnv = await drive(first(), { argv: TO_FILE, env: { GH_BROKER_SECRET_OWNER_READ: "R", GH_BROKER_SECRET_OWNER_WRITE: "W" } });
		noErrors(viaEnv);
	});
	it("the App key given by --secrets-file goes on", async () => {
		const disk = credsDisk();
		const r = await drive(disk, { app: "app-key", imported: { "app-key": "PEM" } });
		noErrors(r);
		expect(valueInForce(disk, "app-key")).toBe("PEM");
	});
});

describe("35. a switch onto an unreadable .cred, and the other flags of the run", () => {
	it("the take command leaves out the names that can't be decrypted there", async () => {
		const disk = fileDisk({ creds: { "owner-read": null, "owner-write": "W9" } });
		const r = await drive(disk, { argv: TO_CREDS });
		expect(r.stopped).toContain("owner-read can't be decrypted there; only deleting it helps.");
		expect(r.stopped).toContain("already holds other values for: owner-write");
		expect(r.stopped).toMatch(/take them over: sudo gh-broker install --use-copy owner-write --secrets-provider systemd-creds/);
		expect(r.stopped).not.toMatch(/--use-copy owner-read/);
	});
	it("every flag of the run, by name, is passed to the printed commands", () => {
		const src = readFileSync(join(process.cwd(), "src", "cli", "preflight.ts"), "utf8");
		expect(src).toContain('o.argv.filter((a) => a.startsWith("--"))');
		expect(src).toMatch(
			/OWN_FLAGS = new Set\(\["--use-copy", "--delete-copy", "--replace-lost", "--secrets-provider", "--non-interactive"\]\)/
		);
		expect(src).toContain("flagNames,");
		expect(readFileSync(join(process.cwd(), "src", "cli", "install.ts"), "utf8")).toContain("preflight({\n\t\t\targv,");
	});
});

describe("36. what is left after a failed sync, and a store lost as a whole with a switch", () => {
	it("a failed sync names what is left in the other store", async () => {
		const r = await drive(credsDisk({ file: asFile(values()), syncFails: true }));
		expect(r.text).toContain("syncing the new store failed, so what is left in the secrets file");
	});
	it("a lost store, a switch, a copy in the new store: --delete-copy settles it", async () => {
		const mk = (): Disk => credsDisk({ creds: null, dropin: null, file: { extra: "E" } });
		const stop = await drive(mk(), { argv: ["--replace-lost", ...TO_FILE, ...TOKENS_GIVEN()] });
		expect(stop.stopped).toContain("already holds other values for: extra");
		const disk = mk();
		const r = await drive(disk, { argv: ["--replace-lost", ...TO_FILE, "--delete-copy", "extra", ...TOKENS_GIVEN()] });
		noErrors(r);
		expect(disk.file).toEqual({
			"owner-read": "V-owner-read",
			"owner-write": "V-owner-write",
			"otp-seed": "V-otp-seed",
			"scrub-seed": "V-scrub-seed"
		});
	});
});

describe("37. the real effects (realStoresIo), on real files with the paths passed in", () => {
	const ROOT37 = join(process.cwd(), "tmp", "stores-real-tests");
	mkdirSync(ROOT37, { recursive: true });
	afterAll(() => rmSync(ROOT37, { recursive: true, force: true }));
	const ME = process.getuid?.() ?? 0;
	const GID = process.getgid?.() ?? 0;
	let d = "";
	beforeEach(() => {
		d = mkdtempSync(join(ROOT37, "case-"));
	});
	const make = () =>
		realStoresIo({
			filePath: join(d, "secrets.json"),
			configDir: d,
			credsDir: join(d, "creds"),
			svcGroup: "unused",
			appDir: join(d, "app"),
			writeConfig: () => {},
			removeFile: () => rmSync(join(d, "secrets.json"), { force: true }),
			log: () => {},
			override: {
				dropinPath: join(d, "creds.conf"),
				decrypt: (_name, file) => {
					const t = readFileSync(file, "utf8");
					return t.startsWith("ok:") ? t.slice(3) : null;
				},
				gid: GID,
				trustedUid: ME
			}
		});
	it("readCreds: a missing folder is missing, a .cred that can't be decrypted is null, odd names and other files are skipped", () => {
		const io = make();
		expect(io.readCreds()).toEqual({ state: "missing" });
		mkdirSync(join(d, "creds"));
		writeFileSync(join(d, "creds", "a.cred"), "ok:V");
		writeFileSync(join(d, "creds", "b.cred"), "garbage");
		writeFileSync(join(d, "creds", "x y.cred"), "ok:Z");
		writeFileSync(join(d, "creds", "c.txt"), "ok:Z");
		writeFileSync(join(d, "creds", "a.cred.lost-20260101"), "ok:Z");
		expect(io.readCreds()).toEqual({ state: "ok", values: { a: "V", b: null } });
	});
	it("readCreds: a path that is a file gives an error code, never missing", () => {
		writeFileSync(join(d, "creds"), "x");
		const r = make().readCreds();
		expect(r.state).toBe("unreadable");
	});
	it("readCreds: a .cred that is a link to a missing file is unreadable, never absent", () => {
		mkdirSync(join(d, "creds"));
		writeFileSync(join(d, "creds", "a.cred"), "ok:V");
		symlinkSync(join(d, "gone"), join(d, "creds", "b.cred"));
		expect(make().readCreds()).toEqual({ state: "unreadable", code: "b.cred: a link to a file that doesn't exist" });
	});
	it("readFile: a file that can't be looked at is unreadable, never missing", () => {
		symlinkSync(join(d, "secrets.json"), join(d, "secrets.json"));
		expect(make().readFile()).toEqual({ state: "unreadable", code: "ELOOP" });
	});
	it("dropinNames: a drop-in that can't be read stops, it is not the same as none", () => {
		mkdirSync(join(d, "creds.conf"));
		expect(() => make().dropinNames()).toThrow("Couldn't read");
	});
	it("readFile: missing, entries, empty, broken, only zeros", () => {
		const io = make();
		const f = join(d, "secrets.json");
		expect(io.readFile()).toEqual({ state: "missing" });
		writeFileSync(f, '{"a": "x"}');
		expect(io.readFile()).toEqual({ state: "ok", values: { a: "x" } });
		writeFileSync(f, "{}");
		expect(io.readFile()).toEqual({ state: "ok", values: {} });
		writeFileSync(f, "nope");
		expect(io.readFile()).toEqual({ state: "broken", reason: "not valid JSON" });
		writeFileSync(f, Buffer.alloc(8, 0));
		expect(io.readFile()).toEqual({ state: "broken", reason: "only zeros" });
	});
	it("dropinNames: null without the file, the names of its LoadCredentialEncrypted lines with it", () => {
		const io = make();
		expect(io.dropinNames()).toBeNull();
		writeFileSync(
			join(d, "creds.conf"),
			"[Service]\nLoadCredentialEncrypted=a:/x/a.cred\n  LoadCredentialEncrypted=b:/x/b.cred\nOther=1\n"
		);
		expect(io.dropinNames()).toEqual(["a", "b"]);
		writeFileSync(join(d, "creds.conf"), "[Service]\n");
		expect(io.dropinNames()).toEqual([]);
	});
	it("distExists", () => {
		const io = make();
		expect(io.distExists()).toBe(false);
		mkdirSync(join(d, "app", "dist"), { recursive: true });
		writeFileSync(join(d, "app", "dist", "index.mjs"), "");
		expect(io.distExists()).toBe(true);
	});
	it("keepLostCred copies and keeps the original; removeCred removes it", () => {
		const io = make();
		mkdirSync(join(d, "creds"));
		writeFileSync(join(d, "creds", "a.cred"), "garbage");
		io.keepLostCred("a");
		const names = readdirSync(join(d, "creds"));
		const kept = names.find((n) => n.startsWith("a.cred.lost-"));
		expect(kept).toBeDefined();
		expect(readFileSync(join(d, "creds", kept!), "utf8")).toBe("garbage");
		expect(names).toContain("a.cred");
		io.removeCred("a");
		expect(readdirSync(join(d, "creds"))).not.toContain("a.cred");
		io.removeCred("a"); // gone already: no error
	});
	it("writeFile and removeFile work on the real file; removeTemps takes the temp files, also with no file", () => {
		const io = make();
		const f = join(d, "secrets.json");
		io.writeFile({ a: "x" });
		expect(readSecretsFile(f)).toEqual({ a: "x" });
		const temp = join(d, ".secrets.json.0123456789abcdef.tmp");
		writeFileSync(temp, "plaintext");
		io.removeTemps();
		expect(existsSync(temp)).toBe(false);
		expect(existsSync(f)).toBe(true);
		io.removeFile();
		expect(existsSync(f)).toBe(false);
		writeFileSync(temp, "plaintext");
		io.removeTemps();
		expect(existsSync(temp)).toBe(false);
	});
});

/** `--secret` for the two tokens. */
function TOKENS_GIVEN(): string[] {
	return ["owner-read", "owner-write", "otp-seed", "scrub-seed"].flatMap((n) => ["--secret", `${n}=V-${n}`]);
}

describe("24. each printed command for a lost store settles it", () => {
	const lostCreds = (): Disk => credsDisk({ creds: null, file: asFile(values({ "owner-read": "F-R" })) });
	it("take the copies", async () => {
		const disk = lostCreds();
		const stop = await drive(disk);
		expect(stop.stopped).toContain("take the copies in the secrets file");
		const r = await drive(disk, { argv: printed(stop.stopped!, "which may be older:") });
		noErrors(r);
		expect(valueInForce(disk, "owner-read")).toBe("F-R");
		expect(r.seeds).toEqual([]);
	});
	it("give them up", async () => {
		const disk = lostCreds();
		const stop = await drive(disk);
		const argv = [...printed(stop.stopped!, "give them up:"), "--secret", "owner-read=G1", "--secret", "owner-write=G2"];
		const r = await drive(disk, { argv });
		noErrors(r);
		expect(r.seeds).toEqual(SEEDS);
		expect(valueInForce(disk, "owner-read")).toBe("G1");
	});
	it("only some copies there: the take command also gives up the rest", async () => {
		const disk = credsDisk({ creds: null, file: { "owner-read": "F-R" } });
		const stop = await drive(disk);
		const argv = printed(stop.stopped!, "which may be older:");
		expect(argv).toContain("--replace-lost");
		const r = await drive(disk, { argv: [...argv, "--secret", "owner-write=G2"] });
		noErrors(r);
		expect(valueInForce(disk, "owner-read")).toBe("F-R");
	});
	it("a switch to systemd-creds that an older version died in", async () => {
		const disk = fileDisk({ file: null, dropin: [...NEEDED], creds: values({ extra: "E1" }) });
		const stop = await drive(disk);
		expect(stop.stopped).toContain("--secrets-provider systemd-creds");
		expect(stop.stopped).toContain("--use-copy extra");
		const r = await drive(disk, { argv: printed(stop.stopped!, "which may be older:") });
		noErrors(r);
		expect(disk.provider).toBe("systemd-creds");
		expect(valueInForce(disk, "owner-read")).toBe("R1");
	});
});

describe("25. --replace-lost", () => {
	it("a lost seed is made anew, a readable credential stays, and the copy in the other store stays", async () => {
		const disk = credsDisk({ creds: without(["otp-seed"]), dropin: NEEDED, file: { "otp-seed": "OLDFILE", "owner-read": "OLDFILE" } });
		const r = await drive(disk, { argv: ["--replace-lost"] });
		noErrors(r);
		expect(r.seeds).toEqual(["otp-seed"]);
		expect(valueInForce(disk, "otp-seed")).toBe("NEW-otp-seed");
		expect(valueInForce(disk, "owner-read")).toBe("R1");
		expect(disk.file).toEqual({ "otp-seed": "OLDFILE", "owner-read": "OLDFILE" });
		expect(r.text).toContain("otp-seed has another value");
	});
	it("a .cred that can't be decrypted is kept under another name first, and was never missing under the old one", async () => {
		const disk = credsDisk({ creds: values({ "owner-read": null }) });
		const r = await drive(disk, { argv: ["--replace-lost", ...NEW] });
		noErrors(r);
		expect(disk.lostCopies).toEqual(["owner-read"]);
		expect(r.writes.indexOf("keepLostCred:owner-read")).toBeLessThan(r.writes.indexOf("writeCred:owner-read"));
		expect(valueInForce(disk, "owner-read")).toBe("NEW");
		expect(disk.dropin).toEqual(NEEDED);
	});
	it("without a terminal and without a token it stops before any change", async () => {
		const disk = credsDisk({ creds: null });
		const r = await drive(disk, { argv: ["--replace-lost"] });
		expect(r.stopped).toContain("no terminal to ask for");
		expect(r.writes).toEqual([]);
	});
	it("stopped after every write, the next run never takes an older value", async () => {
		const argv = ["--replace-lost", ...NEW];
		const make = (): Disk => credsDisk({ creds: values({ "owner-read": null }), file: { "owner-read": "OLDFILE" } });
		const full = await drive(make(), { argv });
		noErrors(full);
		for (let k = 1; k <= full.writes.length; k++) {
			const disk = make();
			await drive(disk, { argv, failAt: k });
			const again = await drive(disk, { argv });
			expect(again.error).toBeUndefined();
			expect(valueInForce(disk, "owner-read")).not.toBe("OLDFILE");
			expect(valueInForce(disk, "owner-read")).toBe("NEW");
		}
	});
	it("nothing lost: it says so", async () => {
		const r = await drive(credsDisk(), { argv: ["--replace-lost"] });
		noErrors(r);
		expect(r.text).toContain("nothing is lost");
	});
});

describe("26. only /etc/gh-broker restored, and systemd-creds that doesn't work", () => {
	it("no drop-in: an empty folder stops, and so does a folder without the seed", async () => {
		const empty = credsDisk({ creds: {}, dropin: null });
		expect((await drive(empty)).stopped).toContain("aren't there");
		const noSeed = credsDisk({ creds: without(["otp-seed"]), dropin: null });
		const r = await drive(noSeed);
		expect(r.stopped).toContain("otp-seed");
		expect(r.writes).toEqual([]);
	});
	it("systemd-creds that doesn't work: the flag is refused while the encrypted credentials stay the store", async () => {
		const mk = (): Disk => credsDisk({ creds: Object.fromEntries(NEEDED.map((n) => [n, null])), crypt: false });
		const r = await drive(mk());
		expect(r.stopped).toContain("systemd-creds doesn't work on this host");
		const f = await drive(mk(), { argv: ["--replace-lost"] });
		expect(f.stopped).toContain("--replace-lost: systemd-creds doesn't work on this host");
		expect(f.writes).toEqual([]);
	});
});
