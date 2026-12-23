/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/agent-output-node.test.vitest.mts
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

/** The search for the broker's node says why it skipped a candidate without printing an agent's folder names. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock("node:child_process", () => ({ spawnSync: h.spawnSync }));
vi.mock("node:fs", () => ({
	existsSync: vi.fn(),
	mkdirSync: vi.fn(),
	chmodSync: vi.fn(),
	chownSync: vi.fn(),
	lstatSync: vi.fn(),
	writeFileSync: vi.fn(),
	cpSync: vi.fn(),
	rmSync: vi.fn(),
	renameSync: vi.fn(),
	realpathSync: vi.fn(),
	copyFileSync: vi.fn(),
	readdirSync: vi.fn(),
	openSync: vi.fn(),
	readSync: vi.fn(),
	closeSync: vi.fn(),
	fstatSync: vi.fn(),
	constants: { O_RDONLY: 0, O_NOFOLLOW: 131072 }
}));
vi.mock("../src/cli/runtime-deps.ts", () => ({ runtimeDepDirs: vi.fn(), copyRuntimeDeps: vi.fn() }));

import * as fs from "node:fs";
import * as sys from "../src/cli/system.ts";

const f = vi.mocked(fs) as any;
const NODE_DIR = "/usr/local/lib/gh-broker";
const PADDED = `user${" ".repeat(60)}fake line of text`;
const logs: string[] = [];
const dir = (uid = 0) => ({ uid, gid: uid, mode: 0o040755, isFile: () => false, isDirectory: () => true });
const file = { uid: 0, gid: 0, mode: 0o100755, isFile: () => true, isDirectory: () => false };

/** Run the search with `candidate` on the PATH, resolving to `real`, whose folder `owner` owns. */
const search = async (candidate: string, real: string, folder: string, owner = 1000, failure?: Error): Promise<void> => {
	f.existsSync.mockImplementation((p: string) => p === candidate || p === "/good/node");
	f.realpathSync.mockImplementation((p: string) => {
		if (p === candidate && failure) throw failure;
		return p === candidate ? real : p;
	});
	f.lstatSync.mockImplementation((p: string) => {
		if (p === NODE_DIR) return dir();
		if (p === real || p === "/good/node") return file;
		return p === folder ? dir(owner) : dir();
	});
	f.openSync.mockImplementation(() => 11);
	f.fstatSync.mockImplementation(() => file);
	f.readSync.mockImplementation((_fd: number, buf: Buffer) => {
		Buffer.from([0x7f, 0x45, 0x4c, 0x46]).copy(buf);
		return 4;
	});
	const ok = (bin: string) => bin === "/good/node" || bin.startsWith(`${NODE_DIR}/node.tmp-`) || bin === `${NODE_DIR}/node`;
	await sys.ensureBrokerNodeLink("/installer/node", {
		floor: "22.0.0",
		pathDirs: () => [candidate.replace(/\/node$/, ""), "/good"],
		nvmDirs: () => [],
		listVersions: () => [],
		version: async (bin: string) => {
			if (ok(bin)) return "v22.12.0";
			throw new Error(`${bin} --version failed`);
		},
		download: async () => {
			throw new Error("download must not be needed");
		},
		log: (m: string) => logs.push(m)
	} as sys.NodeSourceDeps);
};

beforeEach(() => {
	logs.length = 0;
	h.spawnSync.mockReset();
	for (const k of Object.keys(f)) if (typeof f[k]?.mockReset === "function") f[k].mockReset();
});

describe("broker node: a skipped candidate", () => {
	it("does not show the folder of another user when it is padded", async () => {
		await search("/usr/local/bin/node", `/home/${PADDED}/node`, `/home/${PADDED}`);
		expect(logs).toContain("broker node: skipping /usr/local/bin/node: sits under (name not shown), owned by uid 1000");
		for (const l of logs) expect(l).not.toContain("fake line");
	});
	it("does not show the candidate's own name when it is padded", async () => {
		await search(`/opt/${PADDED}/node`, `/opt/${PADDED}/node`, `/opt/${PADDED}`);
		expect(logs).toContain("broker node: skipping (name not shown): sits under (name not shown), owned by uid 1000");
		for (const l of logs) expect(l).not.toContain("fake line");
	});
	it("does not show the path of a system error", async () => {
		const failure = Object.assign(new Error(`ENOENT: no such file or directory, realpath '/home/${PADDED}/node'`), {
			code: "ENOENT",
			errno: -2,
			syscall: "realpath",
			path: `/home/${PADDED}/node`
		});
		await search("/usr/local/bin/node", "/usr/local/bin/node", "/nowhere", 1000, failure);
		expect(logs).toContain("broker node: skipping /usr/local/bin/node: ENOENT: no such file or directory, realpath '(name not shown)'");
		for (const l of logs) expect(l).not.toContain("fake line");
	});
	it("keeps a plain reason exactly as it was", async () => {
		await search("/usr/local/bin/node", "/home/user/node", "/home/user");
		expect(logs).toContain("broker node: skipping /usr/local/bin/node: sits under /home/user, owned by uid 1000");
	});
});
