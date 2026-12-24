/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/agent-config-place.test.vitest.mts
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

// The agent commands read and write the one file the config path meant when they started (#442).
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { join } from "node:path";

// Real files and links. Only what needs root is faked: the service group, the chown, and root owning the folders.
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	spawnSync: () => ({ status: 0, stdout: `gh-broker:x:${process.getgid!()}:\n`, stderr: "" })
}));
vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const hooked = {
		fchownSync: (() => {}) as typeof real.fchownSync,
		statSync: ((p: string, o?: never) => {
			const st: any = real.statSync(p, o);
			if (st && String(p).includes("agent-config-place-tests")) st.uid = 0;
			return st;
		}) as typeof real.statSync
	};
	return { ...real, ...hooked, default: { ...real, ...hooked } };
});

const { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } =
	await import("node:fs");
const { runCli } = await import("../src/cli/cli.ts");
const { realDeps } = await import("../src/cli/real-deps.ts");
const { makeDeps, config, GROUPS } = await import("./helpers/cli-deps.mjs");

const ROOT = join(process.cwd(), "tmp", "agent-config-place-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const json = (value: unknown): string => JSON.stringify(value, null, "\t") + "\n";
const FIRST = json({ ...config, claudeConfigDirs: { repo: ["/srv/claude"] } });
const OTHER = json({ ...config, note: "another file" });

let folder = "";
let first = "";
let other = "";
let link = "";
const point = (target: string): void => {
	rmSync(link, { force: true });
	symlinkSync(target, link);
};
beforeEach(() => {
	folder = mkdtempSync(join(ROOT, "case-"));
	chmodSync(folder, 0o755);
	[first, other, link] = ["first.json", "other.json", "config.json"].map((n) => join(folder, n)) as [string, string, string];
	writeFileSync(first, FIRST);
	writeFileSync(other, OTHER);
	point(first);
	vi.stubEnv("GH_BROKER_CONFIG", link);
});
afterEach(() => vi.unstubAllEnvs());

/** The fake effects, with the config read and written by the real ones. */
const deps = (over: Record<string, unknown> = {}) => {
	const real = realDeps();
	const made = makeDeps({ configPlace: real.configPlace, readConfig: real.readConfig, writeConfig: real.writeConfig, ...over });
	return { ...made, real };
};
const MOVED = "now means another file than when this run began; this file was not changed.";
const unchanged = (): void => {
	expect(readFileSync(first, "utf8")).toBe(FIRST);
	expect(readFileSync(other, "utf8")).toBe(OTHER);
};

describe("a config path changed between the read and the write", () => {
	it("agent add stops before anything is registered", async () => {
		const userInfo = vi.fn(() => {
			point(other);
			return { uid: 1000, gid: 1000, home: "/home/repo" };
		});
		const { d, err } = deps({ userInfo });
		expect(await runCli(["agent", "add", "repo", "--claude-config", "/srv/new", "--no-mcp-config"], d)).toBe(1);
		expect(err.join("\n")).toContain(MOVED);
		expect(d.ensureGroup).not.toHaveBeenCalled();
		unchanged();
	});

	it("agent sync stops", async () => {
		const groups = (): typeof GROUPS => {
			point(other);
			return GROUPS;
		};
		const { d, err } = deps({ groups });
		expect(await runCli(["agent", "sync", "repo", "--claude-config", "/srv/new"], d)).toBe(1);
		expect(err.join("\n")).toContain(MOVED);
		unchanged();
	});

	it("agent remove says so and finishes the removal", async () => {
		const { d, err } = deps({ restart: vi.fn(() => point(other)) });
		expect(await runCli(["agent", "remove", "repo"], d)).toBe(0);
		expect(err.join("\n")).toContain(MOVED);
		expect(d.removeGroup).toHaveBeenCalledWith("repo");
		expect(d.readState).toHaveBeenCalled();
		unchanged();
	});

	it("reads the file of the place, not what the path means by then", () => {
		const real = realDeps();
		const place = real.configPlace!();
		point(other);
		expect(real.readConfig(place)).toEqual(JSON.parse(FIRST));
		expect(() => real.writeConfig(config, place)).toThrow(MOVED);
		unchanged();
	});
});

describe("the place the config is read from", () => {
	it.each(["add", "remove", "sync"])("agent %s reads the config from its place", async (command) => {
		const readConfig = vi.fn(() => config);
		const { d } = deps({ readConfig });
		await runCli(["agent", command, "repo"], d);
		expect(readConfig).toHaveBeenCalledWith(realpathSync.native(first));
	});
});

describe("a config path that stays", () => {
	it("is written through its link, which stays a link", async () => {
		const { d } = deps();
		expect(await runCli(["agent", "remove", "repo"], d)).toBe(0);
		expect(readFileSync(first, "utf8")).toBe(json({ ...config, claudeConfigDirs: {} }));
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
	});

	it("that the link rules refuse stops only the write", async () => {
		chmodSync(folder, 0o777);
		const { d, err } = deps();
		expect(await runCli(["agent", "remove", "repo"], d)).toBe(0);
		expect(d.removeGroup).toHaveBeenCalledWith("repo");
		expect(err.join("\n")).toContain("is a link in a folder that others can write to");
		expect(await runCli(["agent", "sync", "repo"], d)).toBe(0);
		unchanged();
	});

	it("isn't worked out for a command that changes nothing", async () => {
		const configPlace = vi.fn(() => link);
		const { d } = deps({ configPlace });
		expect(await runCli(["agent", "list"], d)).toBe(0);
		expect(configPlace).not.toHaveBeenCalled();
	});
});
