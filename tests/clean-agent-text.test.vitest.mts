/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/clean-agent-text.test.vitest.mts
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

/** Text an agent wrote reaches the operator's terminal as one plain line. */

import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clean, NOT_SHOWN, shown } from "../src/cli/clean.ts";
import { agentCommand } from "../src/cli/agent-cli.ts";
import { mcpEntry, readOwnedFile } from "../src/cli/mcp-config.ts";
import { reconnect } from "../src/cli/reconnect.ts";
import type { Pane } from "../src/cli/tmux.ts";
import { makeDeps, config } from "./helpers/cli-deps.mjs";

const DIR = "/run/gh-broker/agents";
const SOCK = "/tmp/tmux-1000/default";
/** A newline, an ESC, a right-to-left override, a zero-width space and a line separator. */
const ODD = "a\n\x1b[31m\u202eb\u200bc\u2028d";
const ODD_CLEAN = "a??[31m?b?c?d"; // the newline and the ESC are one character each
// eslint-disable-next-line no-control-regex -- the point of the test
const UNSAFE = /[\x00-\x1f\x7f\x80-\x9f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;

describe("clean", () => {
	it("blanks control, separator, bidi and zero-width characters", () => {
		expect(clean(ODD)).toBe(ODD_CLEAN);
		for (const c of [
			"\x00",
			"\x7f",
			"\x9b",
			"\u2028",
			"\u2029",
			"\u202a",
			"\u202e",
			"\u2066",
			"\u2069",
			"\u200b",
			"\u200f",
			"\u2060",
			"\ufeff",
			"\u061c"
		])
			expect(clean(`x${c}y`)).toBe("x?y");
	});
	it("leaves ordinary names exactly as they are", () => {
		for (const s of ["/home/repo/.claude-alt", "github", "gh-broker-repo", "main", "ünïcode/名前", "a b", "a\u00a0b", "a\u202fb"])
			expect(clean(s)).toBe(s);
	});
});

describe("shown", () => {
	it("keeps a plain name of at most 200 characters", () => {
		for (const s of ["main", "/home/repo/.claude-alt", "gh-broker-repo", "a".repeat(200)]) expect(shown(s)).toBe(s);
	});
	it("hides a name that is not plain, or is longer than 200 characters", () => {
		for (const s of [ODD, "main                                        - fake line", "a b", "ünïcode", "a;b", "", "a".repeat(201)])
			expect(shown(s)).toBe(NOT_SHOWN);
	});
});

describe("agent output", () => {
	it("prints an entry key with control and bidi characters on one line without them", async () => {
		const files = { "/home/repo/.claude.json": JSON.stringify({ mcpServers: { [ODD]: mcpEntry("repo", DIR) } }) };
		const { d, out, err } = makeDeps({}, files);
		expect(await agentCommand("sync", ["repo"], config, d)).toBe(0);
		const line = out.find((l: string) => l.includes("MCP config"));
		expect(line).toBe(`repo: MCP config already up to date in /home/repo/.claude.json (entry "${NOT_SHOWN}")`);
		for (const l of [...out, ...err]) expect(l.split("\n").length === 1 || l.startsWith("{") || l.includes("check:")).toBe(true);
	});

	it("keeps a normal key and path exactly as today", async () => {
		const files = { "/home/repo/.claude.json": JSON.stringify({ mcpServers: { github: mcpEntry("repo", DIR) } }) };
		const { d, out } = makeDeps({}, files);
		await agentCommand("sync", ["repo"], config, d);
		expect(out).toContain('repo: MCP config already up to date in /home/repo/.claude.json (entry "github")');
	});

	it("prints a folder with those characters, in an unsafe-file message, without them", () => {
		const root = mkdtempSync(join(tmpdir(), "plain-"));
		try {
			const link = join(root, ODD);
			symlinkSync("/nonexistent", link);
			let message = "";
			try {
				readOwnedFile(link, 0);
			} catch (e) {
				message = (e as Error).message;
			}
			expect(message).toContain("is a symlink");
			expect(message).not.toMatch(UNSAFE);
			expect(message).toBe(`${NOT_SHOWN} is a symlink`);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("agent reconnect: session name and working folder", () => {
	const IDLE = "❯ \n";
	const pane = (over: Partial<Pane>): Pane => ({
		id: "%1",
		pid: 200,
		text: IDLE,
		foreground: true,
		inMode: false,
		synchronized: false,
		session: "main",
		cwd: "/home/repo",
		...over
	});
	const run = (p: Pane) => {
		const { d, out } = makeDeps(
			{
				tmuxSockets: vi.fn(() => ({ servers: [{ socket: SOCK, binary: "/usr/bin/tmux" }], skipped: [] })),
				tmuxPanes: vi.fn(() => [p]),
				tmuxPaneText: vi.fn(() => IDLE)
			},
			{ "/home/repo/.claude.json": JSON.stringify({ mcpServers: { github: mcpEntry("repo", DIR) } }) }
		);
		reconnect(["repo"], config, d);
		return out;
	};
	it("shows neither when they are not plain, on one line without the characters", () => {
		const out = run(pane({ session: ODD, cwd: `/x/${ODD}` }));
		expect(out).toContain(`repo ${SOCK} %1 (${NOT_SHOWN}, ${NOT_SHOWN}) github sent`);
		for (const l of out) expect(l).not.toMatch(UNSAFE);
	});
	it("does not show a padded name that could put text on a line of its own", () => {
		const padded = `main${" ".repeat(150)}- fake line of text`;
		const out = run(pane({ session: padded, cwd: `/home/repo ${padded}` }));
		expect(out).toContain(`repo ${SOCK} %1 (${NOT_SHOWN}, ${NOT_SHOWN}) github sent`);
		expect(out.join("\n")).not.toContain("fake line");
	});
	it("does not show a socket path that is not plain", () => {
		const { d, out } = makeDeps(
			{
				tmuxSockets: vi.fn(() => ({ servers: [{ socket: `/tmp/tmux-1000/${ODD}`, binary: "/usr/bin/tmux" }], skipped: [] })),
				tmuxPanes: vi.fn(() => [pane({})]),
				tmuxPaneText: vi.fn(() => IDLE)
			},
			{ "/home/repo/.claude.json": JSON.stringify({ mcpServers: { github: mcpEntry("repo", DIR) } }) }
		);
		reconnect(["repo"], config, d);
		expect(out).toContain(`repo ${NOT_SHOWN} %1 (main, /home/repo) github sent`);
	});
	it("keeps normal names exactly as today", () => {
		expect(run(pane({}))).toContain(`repo ${SOCK} %1 (main, /home/repo) github sent`);
	});
});
