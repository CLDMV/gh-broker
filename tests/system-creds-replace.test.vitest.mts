/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/system-creds-replace.test.vitest.mts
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
 * `systemdCredsReplace` (#400): a credential is encrypted beside the old one, synced to disk and
 * only then renamed over it. A failed encrypt leaves the old `.cred` whole, and a `.new` left by
 * an earlier run doesn't get in the way. systemd-creds itself is a stand-in that writes a marker.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const state = vi.hoisted(() => ({ fail: false, events: [] as string[], fds: new Map<number, string>() }));

vi.mock("node:child_process", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:child_process")>();
	const fs = await import("node:fs");
	const spawnSync = ((cmd: string, args: string[], opts: { input?: string }) => {
		if (cmd !== "systemd-creds") return real.spawnSync(cmd, args as any, opts as any);
		state.events.push("encrypt");
		const out = args[args.length - 1]!;
		if (state.fail) {
			fs.writeFileSync(out, "CUT"); // a partial file is left behind
			return { status: 1, stdout: "", stderr: "failed", error: undefined };
		}
		fs.writeFileSync(out, `ENC(${opts.input})`);
		return { status: 0, stdout: "", stderr: "", error: undefined };
	}) as unknown as typeof real.spawnSync;
	return { ...real, spawnSync, default: { ...real, spawnSync } };
});

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const openSync = ((path: any, ...rest: any[]): number => {
		const fd = (real.openSync as any)(path, ...rest);
		state.fds.set(fd, String(path));
		return fd;
	}) as typeof real.openSync;
	const fsyncSync = ((fd: number): void => {
		state.events.push(`fsync:${state.fds.get(fd)}`);
		real.fsyncSync(fd);
	}) as typeof real.fsyncSync;
	const renameSync = ((a: string, b: string): void => {
		state.events.push(`rename:${a}`);
		real.renameSync(a, b);
	}) as typeof real.renameSync;
	const chownSync = (() => {}) as typeof real.chownSync; // needs root
	return { ...real, openSync, fsyncSync, renameSync, chownSync, default: { ...real, openSync, fsyncSync, renameSync, chownSync } };
});

const { systemdCredsReplace } = await import("../src/cli/system.ts");

const ROOT = join(process.cwd(), "tmp", "system-creds-replace-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

let dir = "";
let cred = "";
beforeEach(() => {
	state.fail = false;
	state.events.length = 0;
	dir = mkdtempSync(join(ROOT, "case-"));
	cred = join(dir, "owner-read.cred");
});

describe("systemdCredsReplace", () => {
	it("encrypts beside the old file, syncs it, then renames it over", () => {
		writeFileSync(cred, "ENC(old)");
		systemdCredsReplace("owner-read", "new", cred);
		expect(readFileSync(cred, "utf8")).toBe("ENC(new)");
		expect(readdirSync(dir)).toEqual(["owner-read.cred"]);
		const e = state.events;
		expect(e.indexOf(`fsync:${cred}.new`)).toBeGreaterThan(e.indexOf("encrypt"));
		expect(e.indexOf(`rename:${cred}.new`)).toBeGreaterThan(e.indexOf(`fsync:${cred}.new`));
	});

	it("a failed encrypt leaves the old .cred whole and no .new", () => {
		writeFileSync(cred, "ENC(old)");
		state.fail = true;
		expect(() => systemdCredsReplace("owner-read", "new", cred)).toThrow(/systemd-creds/);
		expect(readFileSync(cred, "utf8")).toBe("ENC(old)");
		expect(existsSync(`${cred}.new`)).toBe(false);
	});

	it("a .new left by an earlier run doesn't get in the way", () => {
		writeFileSync(cred, "ENC(old)");
		writeFileSync(`${cred}.new`, "LEFTOVER");
		systemdCredsReplace("owner-read", "new", cred);
		expect(readFileSync(cred, "utf8")).toBe("ENC(new)");
		expect(readdirSync(dir)).toEqual(["owner-read.cred"]);
	});
});
