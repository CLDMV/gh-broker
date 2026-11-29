/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/real-deps.test.vitest.mts
 *	@Date: 2026-11-22T01:01:49+00:00 (1795309309)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:26-08:00 (1795935266)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The real effects behind the CLI, with their process and filesystem access mocked: nothing here
// spawns npm or touches the filesystem.
const h = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock("node:child_process", () => ({ spawnSync: h.spawnSync }));
vi.mock("node:os", () => ({
	hostname: vi.fn(() => "box"),
	tmpdir: vi.fn(() => "/tmp"),
	userInfo: vi.fn(() => ({ homedir: "/root", uid: 0, gid: 0, username: "root" }))
}));
vi.mock("node:fs", () => {
	const fns = [
		"writeFileSync",
		"chmodSync",
		"chownSync",
		"readFileSync",
		"existsSync",
		"statSync",
		"rmSync",
		"openSync",
		"writeSync",
		"fsyncSync",
		"closeSync",
		"renameSync",
		"fchmodSync",
		"fchownSync",
		"mkdirSync",
		"mkdtempSync",
		"cpSync",
		"copyFileSync",
		"symlinkSync",
		"realpathSync",
		"lstatSync",
		"readdirSync",
		"readlinkSync",
		"fstatSync",
		"readSync"
	];
	const mock: Record<string, unknown> = {
		constants: {
			O_RDONLY: 0,
			O_WRONLY: 1,
			O_CREAT: 64,
			O_EXCL: 128,
			O_TRUNC: 512,
			O_NONBLOCK: 2048,
			O_DIRECTORY: 65536,
			O_NOFOLLOW: 131072
		}
	};
	for (const fn of fns) mock[fn] = vi.fn();
	return mock;
});

import * as fs from "node:fs";
import * as os from "node:os";
import { downloadLatestLts, nodeSourceDeps, realDeps } from "../src/cli/real-deps.ts";
import { NODE_LINK_DIR } from "../src/cli/system.ts";
import { sha256Hex } from "../src/cli/node-dist.ts";

const f = vi.mocked(fs) as any;
const ok = (stdout = ""): { status: number; stdout: string; stderr: string } => ({ status: 0, stdout, stderr: "" });

beforeEach(() => {
	h.spawnSync.mockReset();
	for (const k of Object.keys(f)) if (typeof f[k]?.mockReset === "function") f[k].mockReset();
});

describe("installedVersion / deployedVersion", () => {
	it("reads the global npm package's version, and undefined when there is none", () => {
		f.readFileSync.mockReturnValue(JSON.stringify({ version: "0.13.0" }));
		expect(realDeps().installedVersion()).toBe("0.13.0");
		f.readFileSync.mockImplementation(() => {
			throw Object.assign(new Error("nope"), { code: "ENOENT" });
		});
		expect(realDeps().installedVersion()).toBeUndefined();
		f.readFileSync.mockReturnValue(JSON.stringify({ version: 3 }));
		expect(realDeps().installedVersion()).toBeUndefined();
	});

	it("reads the deployed /opt copy's version through the pinned read, and undefined when absent", () => {
		f.openSync.mockReturnValue(7);
		f.fstatSync.mockReturnValue({ isFile: () => true, uid: 0, gid: 0, mode: 0o100644, nlink: 1 });
		let reads = 0;
		f.readSync.mockImplementation((_fd: number, buf: Buffer, off: number, len: number) => {
			if (reads++) return 0;
			const s = Buffer.from("0.12.0\n");
			s.copy(buf, off, 0, Math.min(s.length, len));
			return Math.min(s.length, len);
		});
		expect(realDeps().deployedVersion()).toBe("0.12.0");
		f.openSync.mockImplementation(() => {
			throw Object.assign(new Error("nope"), { code: "ENOENT" });
		});
		expect(realDeps().deployedVersion()).toBeUndefined();
	});
});

describe("latestVersion", () => {
	it("asks npm for the package's version from / with the registry pinned", () => {
		h.spawnSync.mockReturnValue(ok("0.13.0\n"));
		expect(realDeps().latestVersion()).toBe("0.13.0");
		const [cmd, args, opts] = h.spawnSync.mock.calls[0]!;
		expect(cmd).toBe("npm");
		expect(args).toEqual(["view", "@cldmv/gh-broker", "version", "--registry", "https://registry.npmjs.org"]);
		expect(opts.cwd).toBe("/");
	});

	it("is undefined when npm fails or answers with something that isn't a semver version", () => {
		h.spawnSync.mockReturnValue({ status: 1, stdout: "", stderr: "network down" });
		expect(realDeps().latestVersion()).toBeUndefined();
		h.spawnSync.mockReturnValue(ok("npm ERR! nonsense"));
		expect(realDeps().latestVersion()).toBeUndefined();
		// the same bar --version is held to: a dist-tag or any other spec is not a version
		for (const answer of ["next", "latest", "0.13", "https://registry.example/x"]) {
			h.spawnSync.mockReturnValue(ok(answer + "\n"));
			expect(realDeps().latestVersion()).toBeUndefined();
		}
		h.spawnSync.mockReturnValue(ok("0.13.0-rc.1\n"));
		expect(realDeps().latestVersion()).toBe("0.13.0-rc.1");
	});
});

describe("npmInstall", () => {
	it("streams the install from / with the registry pinned", () => {
		h.spawnSync.mockReturnValue(ok());
		realDeps().npmInstall("0.13.0");
		const [cmd, args, opts] = h.spawnSync.mock.calls[0]!;
		expect(cmd).toBe("npm");
		expect(args).toEqual([
			"install",
			"-g",
			"--prefix",
			"/usr/local",
			"--ignore-scripts",
			"--registry",
			"https://registry.npmjs.org",
			"@cldmv/gh-broker@0.13.0"
		]);
		expect(opts).toEqual({ stdio: "inherit", cwd: "/" });
	});

	it("fails loudly on a non-zero exit, a signal kill, and a spawn error", () => {
		h.spawnSync.mockReturnValue({ status: 1, stdout: "", stderr: "" });
		expect(() => realDeps().npmInstall("0.13.0")).toThrow("npm install exited 1");
		h.spawnSync.mockReturnValue({ status: null, signal: "SIGKILL", stdout: "", stderr: "" });
		expect(() => realDeps().npmInstall("0.13.0")).toThrow("npm install exited on signal SIGKILL");
		h.spawnSync.mockReturnValue({ error: new Error("ENOENT"), status: null, stdout: "", stderr: "" });
		expect(() => realDeps().npmInstall("0.13.0")).toThrow("npm install: ENOENT");
	});
});

describe("now / sleep (reconnect --wait)", () => {
	it("sleep blocks for about the time asked, and now is the wall clock", () => {
		const start = realDeps().now();
		expect(Math.abs(start - Date.now())).toBeLessThan(1000);
		realDeps().sleep(30);
		expect(realDeps().now() - start).toBeGreaterThanOrEqual(25);
	});
});

describe("runNewBinary", () => {
	it("runs the newly installed binary as a child with inherited stdio", () => {
		h.spawnSync.mockReturnValue(ok());
		realDeps().runNewBinary(["install", "--claude-config", "repo:/srv/x"]);
		const [cmd, args, opts] = h.spawnSync.mock.calls[0]!;
		expect(cmd).toBe(process.execPath); // the maintained node, not whatever the PATH shebang finds
		expect(args).toEqual(["/usr/local/bin/gh-broker", "install", "--claude-config", "repo:/srv/x"]);
		expect(opts).toEqual({ stdio: "inherit" });
	});

	it("reports a non-zero exit, a signal kill, and a spawn error with the args that ran", () => {
		h.spawnSync.mockReturnValue({ status: 1, stdout: "", stderr: "" });
		expect(() => realDeps().runNewBinary(["agent", "reconnect"])).toThrow("/usr/local/bin/gh-broker agent reconnect exited 1");
		let caught: unknown;
		try {
			realDeps().runNewBinary(["agent", "reconnect"]);
		} catch (err) {
			caught = err;
		}
		expect(caught).toMatchObject({ status: 1 }); // upgrade tells a reconnect that only skipped panes (3) from a failure by this
		h.spawnSync.mockReturnValue({ status: null, signal: "SIGTERM", stdout: "", stderr: "" });
		expect(() => realDeps().runNewBinary(["install"])).toThrow("/usr/local/bin/gh-broker install exited on signal SIGTERM");
		h.spawnSync.mockReturnValue({ error: new Error("EACCES"), status: null, stdout: "", stderr: "" });
		expect(() => realDeps().runNewBinary(["install"])).toThrow("/usr/local/bin/gh-broker install: EACCES");
	});
});

describe("downloadLatestLts", () => {
	const INDEX = JSON.stringify([
		{ version: "v25.0.0", lts: false },
		{ version: "v24.11.0", lts: "jod" }
	]);
	const member = Buffer.from("the real node binary");
	const tarball = Buffer.from("the verified tarball bytes");
	const arch = process.arch === "x64" || process.arch === "arm64" ? process.arch : "x64";
	const name = `node-v24.11.0-linux-${arch}.tar.xz`;
	const tarballUrl = `https://nodejs.org/dist/v24.11.0/${name}`;
	// the archive's top folder is the tarball name without .tar.xz, not the file name
	const binMember = `node-v24.11.0-linux-${arch}/bin/node`;
	const fetched: string[] = [];

	const stubFetch = (tarballBody: Buffer = tarball, sums = `${sha256Hex(tarball)}  ${name}\n`): void => {
		fetched.length = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string | URL) => {
				const u = String(url);
				fetched.push(u);
				if (u.endsWith("/index.json"))
					return { ok: true, status: 200, text: async () => INDEX, arrayBuffer: async () => new ArrayBuffer(0) };
				if (u.endsWith("SHASUMS256.txt"))
					return { ok: true, status: 200, text: async () => sums, arrayBuffer: async () => new ArrayBuffer(0) };
				return {
					ok: true,
					status: 200,
					text: async () => "",
					arrayBuffer: async () => tarballBody.buffer.slice(tarballBody.byteOffset, tarballBody.byteOffset + tarballBody.byteLength)
				};
			})
		);
	};

	beforeEach(() => {
		f.readFileSync.mockImplementation((p: string) => (String(p).includes("bin/node") ? member : "{}"));
		f.readdirSync.mockReturnValue([]); // no stale .dl-* unless a test seeds one
		f.mkdtempSync.mockReturnValue("/usr/local/lib/gh-broker/.dl-abc123");
		h.spawnSync.mockImplementation((cmd: string, args: string[] = []) => {
			const line = [cmd, ...args].join(" ");
			if (line.startsWith("tar -xJOf")) return { status: 0, stdout: member, stderr: "" };
			return { status: 0, stdout: "", stderr: "" };
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it("downloads once, verifies, extracts into a fresh mkdtemp dir with the archive's ownership discarded, and re-hashes the extracted binary", async () => {
		stubFetch();
		f.readdirSync.mockReturnValue([".dl-stale"]); // litter from a killed run: swept first
		await expect(downloadLatestLts("/usr/local/lib/gh-broker/node.tmp-1")).resolves.toBe(tarballUrl);
		// S1: exactly one fetch of the tarball — the verified bytes are the bytes written
		expect(fetched.filter((u) => u === tarballUrl)).toHaveLength(1);
		expect(fetched.filter((u) => u.includes("node-v24.11.0-linux"))).toHaveLength(1);
		// B1: a fresh 0700-root mkdtemp dir INSIDE the vetted broker dir — never $TMPDIR (a sudo -E
		// TMPDIR on a non-sticky path would let another user swap the extraction) — tar drops the
		// archive's own ownership, and the extracted file is re-hashed against the member streamed
		// from the same verified tarball
		expect(f.mkdtempSync).toHaveBeenCalledWith(`${NODE_LINK_DIR}/.dl-`);
		const tarArgs = h.spawnSync.mock.calls.find((c: any[]) => c[0] === "tar" && c[1]![0] === "-xJf")![1] as string[];
		expect(tarArgs).toContain("--no-same-owner");
		// alert #12: the tarball is never written to disk — the verified buffer goes to tar on stdin
		expect(f.writeFileSync).not.toHaveBeenCalled();
		const extractCall = h.spawnSync.mock.calls.find((c: any[]) => c[0] === "tar" && c[1]![0] === "-xJf")!;
		expect(extractCall[1]).toEqual(["-xJf", "-", "--no-same-owner", "-C", "/usr/local/lib/gh-broker/.dl-abc123", binMember]);
		expect((extractCall[2] as { input: Buffer }).input).toEqual(tarball);
		// SF3: the re-hash stream reads the member from the same verified buffer on stdin — a
		// regression back to a path argument would hard-fail every download (no tarball on disk)
		const memberCall = h.spawnSync.mock.calls.find((c: any[]) => c[0] === "tar" && c[1]![0] === "-xJOf")!;
		expect(memberCall[1]).toEqual(["-xJOf", "-", binMember]);
		expect((memberCall[2] as { input: Buffer }).input).toEqual(tarball);
		expect(f.copyFileSync).toHaveBeenCalledWith(`${NODE_LINK_DIR}/.dl-abc123/${binMember}`, "/usr/local/lib/gh-broker/node.tmp-1");
		// a stale .dl-* from a killed run is swept first, and the real node is never swept
		expect(f.readdirSync).toHaveBeenCalledWith(NODE_LINK_DIR);
		expect(f.rmSync).toHaveBeenCalledWith(`${NODE_LINK_DIR}/.dl-stale`, { recursive: true, force: true });
		expect(f.rmSync.mock.calls.map((c: any[]) => String(c[0]))).not.toContain(NODE_LINK_DIR + "/node");
		f.readdirSync.mockReturnValue([]); // the later rmSync assertions see the sweep done
	});

	it("fails a checksum mismatch without extracting anything", async () => {
		stubFetch(tarball, `deadbeef  ${name}\n`);
		await expect(downloadLatestLts("/d/node")).rejects.toThrow(/checksum mismatch.*not installing an unverified binary/);
		expect(f.writeFileSync).not.toHaveBeenCalled();
		expect(f.copyFileSync).not.toHaveBeenCalled();
	});

	it("fails offline with a clear message", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("fetch failed");
			})
		);
		await expect(downloadLatestLts("/d/node")).rejects.toThrow(/cannot reach https:\/\/nodejs\.org\/dist\/index\.json/);
	});

	it("fails when the extracted file does not match the tarball's own member (a swap)", async () => {
		stubFetch();
		f.readFileSync.mockImplementation((p: string) => (String(p).includes("bin/node") ? Buffer.from("swapped binary") : "{}"));
		await expect(downloadLatestLts("/d/node")).rejects.toThrow(/does not match the verified tarball/);
		expect(f.copyFileSync).not.toHaveBeenCalled();
	});

	it("gives the tarball its own long timeout, short ones for index and SHASUMS", async () => {
		stubFetch();
		const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
		await downloadLatestLts("/d/node");
		const calls = timeoutSpy.mock.calls.map((c) => c[0]);
		expect(calls.filter((ms) => ms === 30_000)).toHaveLength(2); // index.json + SHASUMS256.txt
		expect(calls).toContain(300_000); // the ~30MB tarball
		timeoutSpy.mockRestore();
	});

	it("removes the .dl- work dir even when the extraction fails (there is no tarball on disk)", async () => {
		stubFetch();
		h.spawnSync.mockImplementation((cmd: string, args: string[] = []) => {
			const line = [cmd, ...args].join(" ");
			if (line.startsWith("tar -xJf")) return { status: 2, stdout: "", stderr: "tar: error" };
			if (line.startsWith("tar -xJOf")) return { status: 0, stdout: member, stderr: "" };
			return { status: 0, stdout: "", stderr: "" };
		});
		await expect(downloadLatestLts("/d/node")).rejects.toThrow(/tar/);
		expect(f.rmSync).toHaveBeenCalledWith("/usr/local/lib/gh-broker/.dl-abc123", { recursive: true, force: true });
	});
});

describe("nodeSourceDeps", () => {
	beforeEach(() => {
		f.readFileSync.mockReturnValue(JSON.stringify({ engines: { node: ">=22.0.0" } }));
		f.readdirSync.mockReturnValue(["v22.12.0", "junk", ".stash", "v24.11.0"]);
	});

	it("enumerates nvm roots in order, taking root's home from the passwd entry, never $HOME", () => {
		vi.mocked(os.userInfo).mockReturnValue({ homedir: "/root", uid: 0, gid: 0, username: "root" } as unknown as ReturnType<
			typeof import("node:os").userInfo
		>);
		delete process.env.NVM_DIR;
		process.env.HOME = "/home/attacker"; // a sudo -E session must not point root's nvm here
		expect(nodeSourceDeps(() => {}).nvmDirs()).toEqual(["/usr/local/nvm", "/root/.nvm"]);
		process.env.NVM_DIR = "/custom/nvm";
		expect(nodeSourceDeps(() => {}).nvmDirs()).toEqual(["/custom/nvm", "/usr/local/nvm", "/root/.nvm"]);
		delete process.env.NVM_DIR;
		delete process.env.HOME;
	});

	it("ignores non-absolute PATH entries", () => {
		process.env.PATH = "/bin:rel/bin:/usr/bin";
		expect(nodeSourceDeps(() => {}).pathDirs()).toEqual(["/bin", "/usr/bin"]);
		delete process.env.PATH;
	});

	it("lists only the nvm version directories", () => {
		expect(nodeSourceDeps(() => {}).listVersions("/nvm/versions/node")).toEqual(["v22.12.0", "v24.11.0"]);
	});

	it("version() rejects a non-zero exit and a spawn error (the 5s timeout shape)", async () => {
		h.spawnSync.mockReturnValue({ status: 1, stdout: "", stderr: "" });
		await expect(nodeSourceDeps(() => {}).version("/x/node")).rejects.toThrow(/--version exited 1/);
		h.spawnSync.mockReturnValue({ status: null, signal: "SIGTERM", stdout: "", stderr: "", error: new Error("ETIMEDOUT") });
		await expect(nodeSourceDeps(() => {}).version("/x/node")).rejects.toThrow(/--version: ETIMEDOUT/);
	});
});
