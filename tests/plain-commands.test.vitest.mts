/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/plain-commands.test.vitest.mts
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

/** Commands printed for copying carry a folder or branch name only when it is plain. */

import { describe, expect, it, vi } from "vitest";
import { isPlain } from "../src/core/plain.ts";
import { shellQuote } from "../src/cli/upgrade.ts";
import { deleteBranch } from "../src/core/verbs/delete_branch.ts";
import { mcpEntry } from "../src/cli/mcp-config.ts";
import { reconnect } from "../src/cli/reconnect.ts";
import type { Pane, TmuxServer } from "../src/cli/tmux.ts";
import { makeDeps, config } from "./helpers/cli-deps.mjs";

const MARK = "echo-MARK";
const ODD = [
	"/x;" + MARK,
	"/x$(" + MARK + ")",
	"/x`" + MARK + "`",
	"/x|" + MARK,
	"/x'" + MARK,
	'/x"' + MARK,
	"/x " + MARK,
	"/x\n" + MARK,
	"/x?" + MARK
];

describe("isPlain", () => {
	it("accepts only the characters a command line carries as they are", () => {
		for (const ok of ["a", "/home/repo/.claude-alt", "feat/otp-gate", "a_b@c%d+e=f:g,h.i/j-k", "ABC019"]) expect(isPlain(ok)).toBe(true);
		for (const bad of ["", ...ODD, "a b", "a\tb", "a~b", "a#b", "a*b", "a&b", "a<b", "a\\b", "ä", "a!b"]) expect(isPlain(bad)).toBe(false);
	});
	it("is the rule shellQuote leaves an argument bare by", () => {
		for (const s of ["abc", "a/b-c", "a b", "a;b", ""]) expect(shellQuote(s) === s).toBe(isPlain(s));
	});
});

describe("delete_branch restore", () => {
	const octokit = (branch: string) =>
		({
			request: vi.fn(async (route: string, p: any) => {
				if (route === "GET /repos/{owner}/{repo}") return { data: { default_branch: "trunk" } };
				if (route === "GET /repos/{owner}/{repo}/pulls") return { data: [] };
				if (route === "GET /repos/{owner}/{repo}/git/ref/{ref}") return { data: { object: { sha: "abc123" } } };
				if (route === "DELETE /repos/{owner}/{repo}/git/refs/{ref}") return { data: undefined };
				throw new Error(`unexpected ${route} ${p.ref} ${branch}`);
			})
		}) as any;
	const run = (branch: string) => deleteBranch(octokit(branch), { owner: "cldmv", repo: "r", branch });

	it("keeps today's exact command for a plain branch", async () => {
		expect((await run("feat/x")).restore).toBe("git push origin abc123:refs/heads/feat/x");
		expect((await run("fix/a_b-1.2")).restore).toBe("git push origin abc123:refs/heads/fix/a_b-1.2");
	});

	it("gives no command, and not the branch name, for any other branch", async () => {
		// Names git itself allows.
		const branches = [
			"feat/x;" + MARK,
			"feat/$(" + MARK + ")",
			"feat/`" + MARK + "`",
			"feat/x|" + MARK,
			"feat/x&" + MARK,
			"feat/it's",
			'feat/say"hi"',
			"feat/(x)",
			"feat/x$" + MARK
		];
		for (const branch of branches) {
			const r = await run(branch);
			expect(r.deleted).toBe(branch);
			expect(r.sha).toBe("abc123");
			expect(r.restore).not.toContain(branch);
			expect(r.restore).not.toContain(MARK);
			expect(r.restore).not.toMatch(/git push/);
			expect(r.restore).toContain("recreate the branch from the sha");
		}
	});
});

describe("agent reconnect: sync command for a skipped config folder", () => {
	const SOCK = "/tmp/tmux-1000/default";
	const SERVER: TmuxServer = { socket: SOCK, binary: "/usr/bin/tmux" };
	const DIR = "/run/gh-broker/agents";
	const IDLE = "❯ \n";
	const pane = (configDir: string): Pane => ({
		id: "%1",
		pid: 200,
		text: IDLE,
		foreground: true,
		inMode: false,
		synchronized: false,
		session: "main",
		cwd: "/home/repo",
		configDir
	});
	const run = (configDir: string) => {
		const { d, out } = makeDeps(
			{
				tmuxSockets: vi.fn(() => ({ servers: [SERVER], skipped: [] })),
				tmuxPanes: vi.fn(() => [pane(configDir)]),
				tmuxPaneText: vi.fn(() => IDLE)
			},
			{ "/home/repo/.claude.json": JSON.stringify({ mcpServers: { github: mcpEntry("repo", DIR) } }) }
		);
		expect(reconnect(["repo"], config, d)).toBe(3);
		return out.join("\n");
	};

	it("keeps today's exact line for a plain folder", () => {
		expect(run("/tmp/plain-dir").split("\n")).toContain(
			`repo ${SOCK} %1 (main, /home/repo) - skipped (its CLAUDE_CONFIG_DIR /tmp/plain-dir is not a config folder the broker manages: sudo gh-broker agent sync repo --claude-config /tmp/plain-dir)`
		);
	});

	it("shows neither the folder nor a command when the raw name is not plain", () => {
		for (const odd of [...ODD, "/x is fine: sudo echo-MARK"]) {
			const text = run(odd);
			const cleaned = odd.replace(/\n/g, "?");
			expect(text.split("\n")).toContain(
				`repo ${SOCK} %1 (main, /home/repo) - skipped (its CLAUDE_CONFIG_DIR is not a config folder the broker manages; the folder's name has unusual characters, so it isn't shown and no command is given)`
			);
			expect(text).not.toContain(MARK);
			expect(text).not.toContain(odd);
			expect(text).not.toContain(cleaned);
			expect(text).not.toContain("gh-broker agent sync");
			expect(text).not.toContain("sudo");
		}
	});
});
