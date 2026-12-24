/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/lookup-errors.test.vitest.mts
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

// Only a clear "doesn't exist" is silent; a failed lookup of a user or folder is shown or stops (#443).
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// getent is the only thing faked: its exit codes can't be produced on demand.
const h = vi.hoisted(() => ({ passwd: { status: 0 as number | null, signal: null as string | null }, commands: [] as string[] }));
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	spawnSync: (cmd: string, args: string[] = []) => {
		h.commands.push(cmd);
		if (cmd === "getent" && args[0] === "passwd")
			return { ...h.passwd, stdout: h.passwd.status === 0 ? "repo:x:1000:1000::/home/repo:/bin/bash\n" : "", stderr: "" };
		return { status: cmd === "id" ? 1 : 0, stdout: "", stderr: "" };
	}
}));

const { userExists, ensureServiceUser } = await import("../src/cli/system.ts");
const { realDeps } = await import("../src/cli/real-deps.ts");
const { agentCommand } = await import("../src/cli/agent-cli.ts");
const { reconnect } = await import("../src/cli/reconnect.ts");
const { scanConfigFolders, sessionConfigFolders } = await import("../src/cli/mcp-config.ts");
const { emptyState, emptyUser } = await import("../src/cli/otp.ts");
const { makeDeps, config } = await import("./helpers/cli-deps.mjs");

const ROOT = join(process.cwd(), "tmp", "lookup-errors-tests");
mkdirSync(ROOT, { recursive: true });
const dir = (): string => mkdtempSync(join(ROOT, "case-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
beforeEach(() => {
	h.passwd = { status: 0, signal: null };
	h.commands.length = 0;
});

const WHY = (user: string): string => `could not look up the user "${user}" (getent passwd exited 1)`;
/** A userInfo that fails for one user and works for the others. */
const failsFor = (bad: string) =>
	vi.fn((user: string) => {
		if (user === bad) throw new Error(WHY(user));
		return { uid: 1000, gid: 1000, home: `/home/${user}` };
	});

describe("looking a user up", () => {
	it("takes exit code 0 as there and 2 as not there", () => {
		expect(userExists("repo")).toBe(true);
		h.passwd.status = 2;
		expect(userExists("repo")).toBe(false);
	});

	it("stops on any other end of getent", () => {
		h.passwd.status = 1;
		expect(() => userExists("repo")).toThrow(WHY("repo"));
		h.passwd = { status: null, signal: "SIGKILL" };
		expect(() => userExists("repo")).toThrow('could not look up the user "repo" (getent passwd was stopped by SIGKILL)');
	});

	it("creates no service user after a failed lookup", () => {
		h.passwd.status = 1;
		expect(() => ensureServiceUser("svc", "svcg")).toThrow(WHY("svc"));
		expect(h.commands).not.toContain("useradd");
	});

	it("gives the agent commands the entry, nothing for a missing user, and stops otherwise", () => {
		const d = realDeps();
		expect(d.userInfo("repo")).toEqual({ uid: 1000, gid: 1000, home: "/home/repo" });
		h.passwd.status = 2;
		expect(d.userInfo("repo")).toBeUndefined();
		h.passwd.status = 1;
		expect(() => d.userInfo("repo")).toThrow(WHY("repo"));
	});
});

describe("agent commands when a user can't be looked up", () => {
	it("agent remove prints a line and finishes the rest of the removal", async () => {
		const writeConfig = vi.fn();
		const { d, out, err, writes } = makeDeps({
			userInfo: failsFor("repo"),
			writeConfig,
			readState: () => ({ status: "ok", state: { ...emptyState(), users: { repo: emptyUser() } } })
		});
		expect(await agentCommand("remove", ["repo"], { ...config, claudeConfigDirs: { repo: ["/srv/claude"] } }, d)).toBe(0);
		expect(err).toEqual([
			`repo: ${WHY("repo")}, so the MCP entries were not removed. The agent is unregistered anyway; remove them by hand.`
		]);
		expect(writes).toEqual([]);
		expect(writeConfig).toHaveBeenCalledWith({ ...config, claudeConfigDirs: {} });
		expect(d.writeState).toHaveBeenCalled();
		expect(out.join("\n")).toContain("repo: cleared from ");
	});

	it("agent list still lists every agent", async () => {
		const { d, out } = makeDeps({ userInfo: failsFor("glmtest") });
		expect(await agentCommand("list", [], config, d)).toBe(0);
		const text = out.join("\n");
		expect(text).toContain(`mcp: can't read (${WHY("glmtest")})`);
		expect(text).toContain("repo  /run/gh-broker/agents/repo.sock");
	});

	it("agent sync goes on to the next agent and ends with 1", async () => {
		const { d, err, writes } = makeDeps({ userInfo: failsFor("glmtest") });
		expect(await agentCommand("sync", [], config, d)).toBe(1);
		expect(err).toEqual([
			`glmtest: ${WHY("glmtest")}, so the MCP config was not written; run "sudo gh-broker agent sync glmtest" once the lookup works.`
		]);
		expect(writes.map(([p]) => p)).toEqual(["/home/repo/.claude.json"]);
	});

	it("agent add still restarts when the second lookup fails, with or without the MCP config", async () => {
		for (const flags of [[], ["--no-mcp-config"]]) {
			const userInfo = vi
				.fn()
				.mockReturnValueOnce({ uid: 1000, gid: 1000, home: "/home/repo" })
				.mockImplementation(() => {
					throw new Error(WHY("repo"));
				});
			const { d, out, err } = makeDeps({ userInfo });
			expect(await agentCommand("add", ["repo", ...flags], config, d)).toBe(0);
			expect(d.restart).toHaveBeenCalled();
			expect(err[0]).toContain(WHY("repo"));
			expect(out.join("\n").includes('"type": "stdio"')).toBe(flags.length === 1);
		}
	});

	it("agent add stops before anything when the first lookup fails", async () => {
		const { d } = makeDeps({ userInfo: failsFor("repo") });
		await expect(agentCommand("add", ["repo"], config, d)).rejects.toThrow(WHY("repo"));
		expect(d.ensureGroup).not.toHaveBeenCalled();
	});

	it("agent reconnect prints a line and looks at the other users", () => {
		const { d, err } = makeDeps({ userInfo: failsFor("glmtest") });
		expect(reconnect([], config, d)).toBe(1);
		expect(err).toContain(`glmtest: ${WHY("glmtest")}`);
		expect(d.tmuxSockets).toHaveBeenCalledTimes(1);
	});
});

describe("a home folder that can't be listed", () => {
	it("is reported, and a missing one is not", () => {
		const warn = vi.fn();
		const file = join(dir(), "home");
		writeFileSync(file, "x");
		expect(scanConfigFolders(join(dir(), "nope"), { warn })).toEqual([]);
		expect(warn).not.toHaveBeenCalled();
		expect(scanConfigFolders(file, { warn })).toEqual([]);
		expect(warn.mock.calls).toEqual([[`could not list ${file} (ENOTDIR), so any other Claude config folders in it are left out`]]);
	});

	it("goes to stderr by default", () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const file = join(dir(), "home");
		writeFileSync(file, "x");
		scanConfigFolders(file);
		sessionConfigFolders(1000, { proc: file });
		expect(error).toHaveBeenCalledTimes(2);
		error.mockRestore();
	});
});

describe("/proc that can't be read", () => {
	const uid = process.getuid!();
	const claude = (proc: string, pid: string): string => {
		mkdirSync(join(proc, pid));
		writeFileSync(join(proc, pid, "cmdline"), "claude\0");
		return join(proc, pid);
	};

	it("is reported, and a missing one is not", () => {
		const warn = vi.fn();
		const file = join(dir(), "proc");
		writeFileSync(file, "x");
		expect(sessionConfigFolders(uid, { proc: join(dir(), "nope"), warn })).toEqual([]);
		expect(warn).not.toHaveBeenCalled();
		expect(sessionConfigFolders(uid, { proc: file, warn })).toEqual([]);
		expect(warn.mock.calls).toEqual([
			[`could not look at ${file} (ENOTDIR), so Claude config folders of running sessions of uid ${uid} may be left out`]
		]);
	});

	it("reports unreadable processes once, keeps the others, and passes over exited ones", () => {
		const warn = vi.fn();
		const proc = dir();
		claude(proc, "1"); // no environ: the process is gone
		expect(sessionConfigFolders(uid, { proc, warn })).toEqual([]);
		expect(warn).not.toHaveBeenCalled();
		for (const pid of ["2", "3"]) mkdirSync(join(claude(proc, pid), "environ")); // reading a folder fails with EISDIR
		writeFileSync(join(claude(proc, "4"), "environ"), "CLAUDE_CONFIG_DIR=/srv/claude\0");
		expect(sessionConfigFolders(uid, { proc, warn })).toEqual(["/srv/claude"]);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]![0]).toMatch(/\(EISDIR\), so Claude config folders/);
	});

	it("passes over a process that ends while it is read", () => {
		const warn = vi.fn();
		const gone = (): never => {
			throw Object.assign(new Error("ESRCH: no such process"), { code: "ESRCH" });
		};
		expect(sessionConfigFolders(uid, { warn, fs: { readdirSync: () => ["1"], statSync: () => ({ uid }), readHead: gone } })).toEqual([]);
		expect(warn).not.toHaveBeenCalled();
	});
});
