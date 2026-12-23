/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/agent-output-cli.test.vitest.mts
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

/** What the commands print when an effect fails, and that plain names print as they always did. */

import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli/cli.ts";
import { mcpEntry } from "../src/cli/mcp-config.ts";
import type { Pane } from "../src/cli/tmux.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";

const DIR = "/run/gh-broker/agents";
/** A name that would put text on a line of its own, if it were printed. */
const PADDED = `main${" ".repeat(60)}fake line of text`;
const FILES = { "/home/repo/.claude.json": JSON.stringify({ mcpServers: { github: mcpEntry("repo", DIR) } }) };
const COMMANDS: string[][] = [
	["agent", "sync", "repo"],
	["agent", "list"],
	["agent", "add", "repo"],
	["agent", "remove", "repo"],
	["agent", "reconnect", "repo"]
];
const PANE: Pane = {
	id: "%1",
	pid: 200,
	text: "❯ \n",
	foreground: true,
	inMode: false,
	synchronized: false,
	session: "main",
	cwd: "/home/repo"
};
/** A system error whose path is padded, and a parse error whose message quotes a file. */
const FAILURES: Array<[string, () => Error]> = [
	[
		"a system error",
		() =>
			Object.assign(new Error(`EACCES: permission denied, open '/x/${PADDED}'`), {
				code: "EACCES",
				errno: -13,
				syscall: "open",
				path: `/x/${PADDED}`
			})
	],
	["a SyntaxError", () => new SyntaxError(`Unexpected token in "${PADDED}"`)]
];
/** Not effects of the commands: the root check, the config read and the sinks themselves. */
const NOT_EFFECTS = new Set(["isRoot", "readConfig", "log", "error", "connectDeps", "clock"]);

describe("runCli: an effect that fails", () => {
	const names = Object.keys(makeDeps().d).filter((k) => typeof makeDeps().d[k] === "function" && !NOT_EFFECTS.has(k));
	for (const [kind, make] of FAILURES) {
		for (const effect of names) {
			it(`prints none of its text when ${effect} fails with ${kind}`, async () => {
				const printed: string[] = [];
				for (const argv of COMMANDS) {
					const { d, out, err } = makeDeps(
						{
							tmuxSockets: vi.fn(() => ({ servers: [{ socket: "/tmp/tmux-1000/default", binary: "/usr/bin/tmux" }], skipped: [] })),
							tmuxPanes: vi.fn(() => [PANE]),
							[effect]: vi.fn(() => {
								throw make();
							})
						},
						{ ...FILES }
					);
					await runCli(argv, d);
					printed.push(...out, ...err);
				}
				for (const l of printed) expect(l).not.toContain("fake line");
			});
		}
	}
});

describe("plain names print as they always did", () => {
	it("agent sync, list, add and remove", async () => {
		const s = makeDeps({}, { ...FILES });
		await runCli(["agent", "sync", "repo"], s.d);
		expect(s.out).toEqual([
			'repo: MCP config already up to date in /home/repo/.claude.json (entry "github")',
			`repo: restart the user's running Claude sessions to pick it up. If a running session overwrites the file, "sudo gh-broker agent sync repo" puts it back.`
		]);
		const l = makeDeps({}, { ...FILES });
		await runCli(["agent", "list"], l.d);
		expect(l.out[0]).toBe("repo  /run/gh-broker/agents/repo.sock  socket: yes  mcp: ok");
		const r = makeDeps({}, { ...FILES });
		await runCli(["agent", "remove", "repo"], r.d);
		expect(r.out.slice(0, 2)).toEqual([
			"repo: unregistered (group gh-broker-agent-repo emptied; it is kept so its id is never given to another agent)",
			"service restarted"
		]);
	});
	it("agent reconnect", async () => {
		const { d, out } = makeDeps(
			{
				tmuxSockets: vi.fn(() => ({ servers: [{ socket: "/tmp/tmux-1000/default", binary: "/usr/bin/tmux" }], skipped: [] })),
				tmuxPanes: vi.fn(() => [PANE]),
				tmuxPaneText: vi.fn(() => "❯ \n")
			},
			{ ...FILES }
		);
		await runCli(["agent", "reconnect", "repo"], d);
		expect(out).toContain("repo /tmp/tmux-1000/default %1 (main, /home/repo) github sent");
		expect(out.at(-1)).toBe("sent 1, skipped 0");
	});
});
