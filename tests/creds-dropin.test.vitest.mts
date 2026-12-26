/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/creds-dropin.test.vitest.mts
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

// The credentials drop-in is replaced as a whole, so a failed write leaves the old one (#445).
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { join } from "node:path";

// Real files in a temp folder: every path under /etc is redirected there, so the host's is never touched.
const h = vi.hoisted(() => ({ etc: "", full: false, stopped: false, commands: [] as string[] }));
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	spawnSync: (cmd: string, args: string[] = []) => {
		h.commands.push([cmd, ...args].join(" "));
		return { status: 0, stdout: "", stderr: "" };
	}
}));
vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const at = <T,>(p: T): T => (typeof p === "string" && p.startsWith("/etc/") ? ((h.etc + p.slice("/etc".length)) as T) : p);
	const redirect =
		(fn: (...a: any[]) => any) =>
		(...a: any[]) =>
			fn(...a.map(at));
	const noSpace = (): never => {
		throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
	};
	// The folders of the temp "/etc" count as root's, as the real ones are.
	const rooted =
		(fn: (...a: any[]) => any) =>
		(...a: any[]) => {
			const st = fn(...a.map(at));
			if (st && String(at(a[0])).includes("creds-dropin-tests")) st.uid = 0;
			return st;
		};
	// Nothing may be written in /dev, whatever the code under test does.
	const notDev = (p: string): void => {
		if (p.startsWith("/dev/")) throw new Error(`the test refused a write to ${p}`);
	};
	const hooked: Record<string, unknown> = {
		existsSync: redirect(real.existsSync),
		mkdirSync: redirect(real.mkdirSync),
		chmodSync: redirect(real.chmodSync),
		chownSync: () => {},
		openSync: (p: string, flags: unknown, mode?: never) => {
			if (flags !== "r") notDev(at(p));
			return real.openSync(at(p), flags as never, mode);
		},
		rmSync: redirect(real.rmSync),
		readlinkSync: redirect(real.readlinkSync),
		lstatSync: redirect(real.lstatSync),
		statSync: rooted(real.statSync),
		realpathSync: Object.assign(redirect(real.realpathSync), { native: redirect(real.realpathSync.native) }),
		renameSync: (from: string, to: string) => {
			if (h.stopped) throw new Error("stopped before the rename");
			notDev(at(to));
			real.renameSync(at(from), at(to));
		},
		// A full disk: part of the text reaches the file, then the write fails, however it is written.
		writeSync: (fd: number, buffer: Uint8Array, offset: number, length: number) => {
			if (!h.full) return real.writeSync(fd, buffer, offset, length);
			real.writeSync(fd, buffer, offset, Math.min(length, 3));
			return noSpace();
		},
		writeFileSync: (p: string, data: string, options?: never) => {
			if (real.existsSync(at(p)) && real.statSync(at(p)).isCharacterDevice()) throw new Error("the test refused a write to a device");
			if (!h.full) return real.writeFileSync(at(p), data, options);
			real.writeFileSync(at(p), data.slice(0, 3), options);
			return noSpace();
		}
	};
	return { ...real, ...hooked, default: { ...real, ...hooked } };
});

const real = await vi.importActual<typeof import("node:fs")>("node:fs");
const { writeCredsDropin } = await import("../src/cli/system.ts");

const ROOT = join(process.cwd(), "tmp", "creds-dropin-tests");
real.mkdirSync(ROOT, { recursive: true });
afterAll(() => real.rmSync(ROOT, { recursive: true, force: true }));

const UNIT = "x.service";
const UNIT_FILE = "/etc/systemd/system/x.service.d/creds.conf";
const OLD = "[Service]\nLoadCredentialEncrypted=old:/c/old.cred\n";
const NEW = "[Service]\nLoadCredentialEncrypted=a:/c/a.cred\n";
let folder = "";
let file = "";
beforeEach(() => {
	h.etc = real.mkdtempSync(join(ROOT, "case-"));
	h.full = false;
	h.stopped = false;
	h.commands.length = 0;
	folder = join(h.etc, "systemd", "system", "x.service.d");
	file = join(folder, "creds.conf");
});
const seed = (mode = 0o644): void => {
	real.mkdirSync(folder, { recursive: true });
	real.writeFileSync(file, OLD);
	real.chmodSync(file, mode);
};
const write = (): void => writeCredsDropin(["a"], "/c", UNIT);

describe("writing the credentials drop-in", () => {
	it("leaves the old drop-in whole, with no temp file, when the disk is full", () => {
		seed();
		h.full = true;
		expect(write).toThrow("ENOSPC");
		expect(real.readFileSync(file, "utf8")).toBe(OLD);
		expect(real.readdirSync(folder)).toEqual(["creds.conf"]);
		expect(h.commands).toEqual([]);
	});

	it("leaves the old drop-in when the write stops before the new one is in place", () => {
		seed();
		h.stopped = true;
		expect(write).toThrow("stopped before the rename");
		expect(real.readFileSync(file, "utf8")).toBe(OLD);
		expect(real.readdirSync(folder)).toEqual(["creds.conf"]);
		expect(h.commands).toEqual([]);
	});

	it("replaces the drop-in, leaves it 0644 and reloads", () => {
		seed(0o600);
		write();
		expect(real.readFileSync(file, "utf8")).toBe(NEW);
		expect(real.statSync(file).mode & 0o777).toBe(0o644);
		expect(real.readdirSync(folder)).toEqual(["creds.conf"]);
		expect(h.commands).toEqual(["systemctl daemon-reload"]);
	});

	it("is 0644 under a tight umask on a first write", () => {
		const before = process.umask(0o077);
		try {
			write();
		} finally {
			process.umask(before);
		}
		expect(real.readFileSync(file, "utf8")).toBe(NEW);
		expect(real.statSync(file).mode & 0o777).toBe(0o644);
	});

	it("writes through a link to a file, and keeps the link", () => {
		real.mkdirSync(folder, { recursive: true, mode: 0o755 });
		real.chmodSync(folder, 0o755);
		const target = join(h.etc, "managed.conf");
		real.writeFileSync(target, OLD);
		real.symlinkSync(target, file);
		write();
		expect(real.lstatSync(file).isSymbolicLink()).toBe(true);
		expect(real.readFileSync(target, "utf8")).toBe(NEW);
	});

	it("writes nothing through a link to something that isn't a file", () => {
		real.mkdirSync(folder, { recursive: true, mode: 0o755 });
		real.chmodSync(folder, 0o755);
		real.symlinkSync("/dev/null", file);
		expect(write).toThrow(`${UNIT_FILE} means /dev/null, which isn't a file; nothing was written there.`);
		expect(real.statSync("/dev/null").isCharacterDevice()).toBe(true);
		expect(h.commands).toEqual([]);
	});
});
