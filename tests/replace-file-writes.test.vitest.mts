/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/replace-file-writes.test.vitest.mts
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
 * The secrets file and the config file are replaced as a whole, or not at all (#400): a failed
 * write leaves the old file byte for byte and no temp file, the owner and mode are right, a link
 * is followed only where it is safe, a broken secrets file stops the command, and leftover temp
 * files with tokens are removed. All on a real scratch folder.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from "node:fs";
import { join } from "node:path";

const mode = vi.hoisted(() => ({ kind: "full" as "full" | "zero" | "enospc" | "fsync" | "rename" | "ebusy" }));
/** The paths whose descriptor was fsynced, in order. */
const synced = vi.hoisted(() => ({ paths: [] as string[], fds: new Map<number, string>(), failDir: null as string | null }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const writeSync = ((fd: number, buffer: any, offset?: number, length?: number, position?: any): number => {
		if (typeof buffer === "string") buffer = Buffer.from(buffer);
		const off = offset ?? 0;
		const len = length ?? buffer.length - off;
		if (mode.kind === "zero") return 0;
		if (mode.kind === "enospc") {
			real.writeSync(fd, buffer, off, Math.min(len, 3)); // a cut-off file is left behind
			throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
		}
		return real.writeSync(fd, buffer, off, len, position);
	}) as typeof real.writeSync;
	const openSync = ((path: any, ...rest: any[]): number => {
		if (synced.failDir !== null && String(path) === synced.failDir)
			throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
		const fd = (real.openSync as any)(path, ...rest);
		synced.fds.set(fd, String(path));
		return fd;
	}) as typeof real.openSync;
	const fsyncSync = ((fd: number): void => {
		synced.paths.push(synced.fds.get(fd) ?? "?");
		if (mode.kind === "fsync") throw Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" });
		real.fsyncSync(fd);
	}) as typeof real.fsyncSync;
	const renameSync = ((from: string, to: string): void => {
		if (mode.kind === "rename") throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
		if (mode.kind === "ebusy") throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
		real.renameSync(from, to);
	}) as typeof real.renameSync;
	return { ...real, writeSync, openSync, fsyncSync, renameSync, default: { ...real, writeSync, openSync, fsyncSync, renameSync } };
});

const { writeSecretsFile, writeSecretsNoting, readSecretsFile } = await import("../src/cli/secret-store.ts");
const { writeConfigFile } = await import("../src/cli/system.ts");
const { storeSeed } = await import("../src/cli/otp.ts");
const { readDeployedConfig } = await import("../src/cli/config-merge.ts");
const { removeLeftoverTemps, renameSynced } = await import("../src/write-all.ts");

const ROOT = join(process.cwd(), "tmp", "replace-file-writes-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const ME = process.getuid?.() ?? 0;
const MY_GROUP = execFileSync("id", ["-gn"], { encoding: "utf8" }).trim();
const MY_GID = process.getgid?.() ?? 0;
/**
 * The tests run as a normal user: this process's own uid counts as root's, and the change of owner
 * (which needs root) is a stand-in, so a failure in a row is the one the row names and not an EPERM.
 */
const own = { trustedUid: ME, fchown: (): void => {} };

let dir = "";
beforeEach(() => {
	mode.kind = "full";
	synced.paths.length = 0;
	synced.failDir = null;
	dir = mkdtempSync(join(ROOT, "case-"));
	vi.spyOn(console, "error").mockImplementation(() => {});
});

const files = (d = dir): string[] => readdirSync(d).sort();
const OLD = '{\n\t"old": "OLD-TOKEN-1"\n}\n';

describe("a failed write leaves the old file and no temp file", () => {
	it.each([
		["a write that makes no progress", "zero", /a write made no progress/],
		["a full disk", "enospc", /ENOSPC/],
		["an fsync that fails", "fsync", /EIO/],
		["a rename that fails", "rename", /EXDEV/]
	] as const)("%s", (_name, kind, reason) => {
		const secrets = join(dir, "secrets.json");
		const config = join(dir, "config.json");
		writeFileSync(secrets, OLD);
		writeFileSync(config, OLD);
		mode.kind = kind;
		expect(() => writeSecretsFile(secrets, { fresh: "NEW-TOKEN" }, { gid: MY_GID }, own)).toThrow(reason);
		expect(() => writeConfigFile(config, { fresh: 1 }, MY_GROUP, own)).toThrow(reason);
		expect(readFileSync(secrets, "utf8")).toBe(OLD);
		expect(readFileSync(config, "utf8")).toBe(OLD);
		expect(files()).toEqual(["config.json", "secrets.json"]);
	});
});

describe("a write that works", () => {
	it("writeSecretsFile: tab-indented JSON, 0640, owner root and the given group", () => {
		const chown = vi.fn();
		const p = join(dir, "s.json");
		writeSecretsFile(p, { a: "tok" }, { gid: 42 }, { ...own, fchown: chown });
		expect(readFileSync(p, "utf8")).toBe('{\n\t"a": "tok"\n}\n');
		expect(statSync(p).mode & 0o777).toBe(0o640);
		expect(chown).toHaveBeenCalledWith(expect.any(Number), 0, 42);
		expect(files()).toEqual(["s.json"]);
	});

	it("writeSecretsFile: a custom uid and mode are used, and without a gid the owner isn't touched", () => {
		const chown = vi.fn();
		const p = join(dir, "s.json");
		writeSecretsFile(p, {}, { uid: 7, gid: 9, mode: 0o600 }, { ...own, fchown: chown });
		expect(statSync(p).mode & 0o777).toBe(0o600);
		expect(chown).toHaveBeenCalledWith(expect.any(Number), 7, 9);
		chown.mockClear();
		writeSecretsFile(p, {}, undefined, { ...own, fchown: chown });
		expect(chown).not.toHaveBeenCalled();
		expect(statSync(p).mode & 0o777).toBe(0o640);
	});

	it("writeConfigFile: tab-indented JSON, 0640, owner root and the group's gid", () => {
		const chown = vi.fn();
		const p = join(dir, "c.json");
		writeConfigFile(p, { a: 1 }, MY_GROUP, { ...own, fchown: chown });
		expect(readFileSync(p, "utf8")).toBe('{\n\t"a": 1\n}\n');
		expect(statSync(p).mode & 0o777).toBe(0o640);
		expect(chown).toHaveBeenCalledWith(expect.any(Number), 0, MY_GID);
	});
});

describe("the folder is synced after the rename", () => {
	it("writeSecretsFile and writeConfigFile sync the file, then its folder", () => {
		writeSecretsFile(join(dir, "s.json"), { a: "b" }, {}, own);
		expect(synced.paths.at(-1)).toBe(dir);
		expect(synced.paths.some((p) => p.includes(".s.json."))).toBe(true);
		synced.paths.length = 0;
		writeConfigFile(join(dir, "c.json"), { a: 1 }, MY_GROUP, own);
		expect(synced.paths.at(-1)).toBe(dir);
	});
});

describe("a folder sync that fails", () => {
	it("is reported, and the file is written all the same", () => {
		const warn = vi.fn();
		synced.failDir = dir;
		const p = join(dir, "s.json");
		writeSecretsFile(p, { a: "b" }, {}, { ...own, warn });
		expect(readFileSync(p, "utf8")).toContain('"a": "b"');
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]![0]).toContain(`couldn't sync the folder ${dir} (EACCES)`);
	});
});

describe("writeSecretsNoting (the installer's write)", () => {
	it("gives back a folder sync that failed, and nothing otherwise", () => {
		const p = join(dir, "s.json");
		expect(writeSecretsNoting(p, { a: "b" }, {}, own)).toBeUndefined();
		synced.failDir = dir;
		expect(writeSecretsNoting(p, { a: "c" }, {}, own)).toContain(`couldn't sync the folder ${dir} (EACCES)`);
	});
});

describe("renameSynced (otp rotate's .cred.new)", () => {
	it("renames, then syncs the folder", () => {
		const warn = vi.fn();
		writeFileSync(join(dir, "a.new"), "x");
		renameSynced(join(dir, "a.new"), join(dir, "a"), warn);
		expect(readFileSync(join(dir, "a"), "utf8")).toBe("x");
		expect(synced.paths.at(-1)).toBe(dir);
		expect(warn).not.toHaveBeenCalled();
	});

	it("reports a folder sync that fails, and the rename stands", () => {
		const warn = vi.fn();
		synced.failDir = dir;
		writeFileSync(join(dir, "a.new"), "x");
		renameSynced(join(dir, "a.new"), join(dir, "a"), warn);
		expect(readFileSync(join(dir, "a"), "utf8")).toBe("x");
		expect(warn.mock.calls[0]![0]).toContain(`couldn't sync the folder ${dir} (EACCES)`);
	});
});

describe("a secrets file that is there but can't be used", () => {
	const TOKEN = "tok-SECRET-123";
	const cases: Array<[string, (p: string) => void, string]> = [
		["cut off", (p) => writeFileSync(p, `{"a": "${TOKEN}", "b": "tok-SEC`), "not valid JSON"],
		["a list", (p) => writeFileSync(p, `["${TOKEN}"]`), "not an object of names and tokens"],
		["a folder", (p) => mkdirSync(p), "EISDIR"],
		["only zeros", (p) => writeFileSync(p, Buffer.alloc(40, 0)), "only zeros"]
	];
	it.each(cases)("%s: throws, names the file and the reason, and repeats no token", (_name, make, reason) => {
		const p = join(dir, "secrets.json");
		make(p);
		let err: Error | undefined;
		try {
			readSecretsFile(p);
		} catch (e) {
			err = e as Error;
		}
		expect(err?.message).toContain(`the secrets file ${p} exists but can't be used (${reason}). Nothing was changed.`);
		expect(err?.message).not.toContain(TOKEN);
		expect(err?.message).not.toContain("tok-SEC");
	});

	it.skipIf(process.getuid?.() === 0)("a file without permission: throws with the error code", () => {
		const p = join(dir, "secrets.json");
		writeFileSync(p, `{"a": "${TOKEN}"}`);
		chmodSync(p, 0o000);
		expect(() => readSecretsFile(p)).toThrow(/\(EACCES\)/);
	});

	it("an absent file is {}", () => {
		expect(readSecretsFile(join(dir, "nothing.json"))).toEqual({});
	});

	it("storeSeed stops on a cut-off secrets file and leaves it as it was", () => {
		const p = join(dir, "secrets.json");
		const cut = '{"a": "tok-1", "b": "to';
		writeFileSync(p, cut);
		expect(() =>
			storeSeed({
				config: { secrets: { provider: "file" } },
				name: "otp-seed",
				seed: "SEED",
				paths: { secrets: p, credsDir: join(dir, "creds") },
				io: {
					readSecretsFile,
					writeSecretsFile: (f, v) => writeSecretsFile(f, v, {}, own),
					removeFile: () => {},
					encrypt: () => {},
					rename: () => {},
					listCreds: () => [],
					writeDropin: () => {}
				}
			})
		).toThrow(/exists but can't be used/);
		expect(readFileSync(p, "utf8")).toBe(cut);
	});
});

describe("the deployed config", () => {
	it("absent is a first install; a cut-off or non-object file stops, naming the file", () => {
		const p = join(dir, "config.json");
		expect(readDeployedConfig(p)).toBeNull();
		writeFileSync(p, '{"owners": {"example-org"');
		expect(() => readDeployedConfig(p)).toThrow(`the config file ${p} exists but can't be used (not valid JSON)`);
		writeFileSync(p, "[1]");
		expect(() => readDeployedConfig(p)).toThrow(/not a JSON object/);
		writeFileSync(p, '{"owners": {}}');
		expect(readDeployedConfig(p)).toEqual({ owners: {} });
	});
});

describe("leftover temp files of an interrupted write", () => {
	it("are removed by a secrets write, and a file with a similar name stays", () => {
		const p = join(dir, "secrets.json");
		writeFileSync(p, OLD);
		const leftover = ".secrets.json.0123456789abcdef.tmp";
		for (const name of [leftover, ".secrets.json.0123456789abcdee.tmp"]) writeFileSync(join(dir, name), '{"a": "LEFT-TOKEN"}');
		const keep = [
			".secrets.json.0123456789abcde.tmp",
			"secrets.json.bak",
			".other.json.0123456789abcdef.tmp",
			".secrets.json.0123456789abcdefg.tmp"
		];
		for (const name of keep) writeFileSync(join(dir, name), "x");
		writeSecretsFile(p, { fresh: "NEW" }, {}, own);
		expect(files()).toEqual([...keep, "secrets.json"].sort());
	});

	it("removeLeftoverTemps works when the file itself was never written, and never opens a file", () => {
		const p = join(dir, "secrets.json");
		const leftover = join(dir, ".secrets.json.0123456789abcdef.tmp");
		writeFileSync(leftover, "x");
		chmodSync(leftover, 0o000); // unreadable: only an unlink by name can remove it
		removeLeftoverTemps(p, ME);
		expect(files()).toEqual([]);
	});
});

describe("a link at the path", () => {
	it("is followed: it stays a link, the target has the new content, no old copy is left", () => {
		const real = join(dir, "real");
		mkdirSync(real);
		writeFileSync(join(real, "secrets.json"), OLD);
		const link = join(dir, "secrets.json");
		symlinkSync(join(real, "secrets.json"), link);
		writeSecretsFile(link, { fresh: "NEW-TOKEN" }, {}, own);
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readlinkSync(link)).toBe(join(real, "secrets.json"));
		expect(readFileSync(join(real, "secrets.json"), "utf8")).toContain("NEW-TOKEN");
		expect(files(real)).toEqual(["secrets.json"]);
		expect(files()).toEqual(["real", "secrets.json"]);
		expect(JSON.stringify([...files(), ...files(real)])).not.toContain("OLD");
	});

	it("a link in a folder that belongs to someone else is refused even when only the owner can write it", () => {
		const real = join(dir, "real");
		mkdirSync(real);
		writeFileSync(join(real, "secrets.json"), OLD);
		chmodSync(dir, 0o755);
		symlinkSync(join(real, "secrets.json"), join(dir, "secrets.json"));
		expect(() => writeSecretsFile(join(dir, "secrets.json"), { a: "b" }, {}, { trustedUid: ME + 1 })).toThrow(
			/is a link in a folder that others can write to/
		);
		expect(readFileSync(join(real, "secrets.json"), "utf8")).toBe(OLD);
	});

	it("a chain of links is followed to the end", () => {
		writeFileSync(join(dir, "end.json"), OLD);
		symlinkSync(join(dir, "end.json"), join(dir, "mid.json"));
		symlinkSync(join(dir, "mid.json"), join(dir, "config.json"));
		writeConfigFile(join(dir, "config.json"), { fresh: 1 }, MY_GROUP, own);
		expect(lstatSync(join(dir, "config.json")).isSymbolicLink()).toBe(true);
		expect(lstatSync(join(dir, "mid.json")).isSymbolicLink()).toBe(true);
		expect(readFileSync(join(dir, "end.json"), "utf8")).toContain('"fresh": 1');
	});

	it("one that points nowhere is refused", () => {
		const link = join(dir, "secrets.json");
		symlinkSync(join(dir, "gone.json"), link);
		expect(() => writeSecretsFile(link, { a: "b" }, {}, own)).toThrow(/doesn't exist; nothing was changed/);
		expect(existsSync(join(dir, "gone.json"))).toBe(false);
	});

	it("a link in a folder that others can write to is refused, and the target is unchanged", () => {
		const open = join(dir, "open");
		mkdirSync(open);
		const target = join(dir, "target.json");
		writeFileSync(target, OLD);
		symlinkSync(target, join(open, "secrets.json"));
		chmodSync(open, 0o777);
		expect(() => writeSecretsFile(join(open, "secrets.json"), { a: "b" }, {}, own)).toThrow(
			`is a link in a folder that others can write to (${open}); nothing was changed. Put the file itself there, or set secrets.path to the real place.`
		);
		expect(readFileSync(target, "utf8")).toBe(OLD);
		// a plain file in that folder works as it always did
		const plain = join(open, "plain.json");
		writeSecretsFile(plain, { a: "b" }, {}, own);
		expect(readFileSync(plain, "utf8")).toContain('"a": "b"');
	});

	it("the second link of a chain in such a folder is refused too", () => {
		const open = join(dir, "open");
		mkdirSync(open);
		const target = join(dir, "target.json");
		writeFileSync(target, OLD);
		symlinkSync(target, join(open, "mid.json"));
		symlinkSync(join(open, "mid.json"), join(dir, "secrets.json"));
		chmodSync(open, 0o777);
		expect(() => writeSecretsFile(join(dir, "secrets.json"), { a: "b" }, {}, own)).toThrow(
			/is a link in a folder that others can write to/
		);
		expect(readFileSync(target, "utf8")).toBe(OLD);
	});

	it("a file that is a mount point (EBUSY) keeps its content, and the error says what to do", () => {
		const p = join(dir, "secrets.json");
		writeFileSync(p, OLD);
		mode.kind = "ebusy";
		expect(() => writeSecretsFile(p, { a: "b" }, {}, own)).toThrow(
			/is a mount point and can't be replaced; its old content is unchanged\. Mount its folder instead, or point secrets\.path/
		);
		expect(readFileSync(p, "utf8")).toBe(OLD);
		expect(files()).toEqual(["secrets.json"]);
	});
});
