/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/agent-output-places.test.vitest.mts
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

/** What the agent commands print for places that used to show an agent's text as it came. */

import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOT_SHOWN } from "../src/cli/clean.ts";
import { agentCommand } from "../src/cli/agent-cli.ts";
import { mcpEntry, pinner } from "../src/cli/mcp-config.ts";
import { reconnect } from "../src/cli/reconnect.ts";
import { tmuxSend, type Pane } from "../src/cli/tmux.ts";
import { makeDeps, config } from "./helpers/cli-deps.mjs";

const DIR = "/run/gh-broker/agents";
const SOCK = "/tmp/tmux-1000/default";
const IDLE = "❯ \n";
/** A name that would put text on a line of its own, if it were printed. */
const PADDED = `main${" ".repeat(60)}fake line of text`;
const FILES = { "/home/repo/.claude.json": JSON.stringify({ mcpServers: { github: mcpEntry("repo", DIR) } }) };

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

/** No printed line carries the padded text, and none a control character. */
const clean = (lines: string[]): void => {
	for (const l of lines) {
		expect(l).not.toContain("fake line");
		// eslint-disable-next-line no-control-regex -- the point of the test
		expect(l).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
	}
};

describe("agent reconnect: the pane id", () => {
	const PADDED_ID = `%1${" ".repeat(60)}fake line of text`;
	const outcomes: Array<[string, Partial<Pane>, string]> = [
		["on the connect bridge", { brokerChild: "bridge" }, "on the connect bridge (nothing to do)"],
		["timed out", { timedOut: true }, "skipped (tmux timed out)"],
		["in copy mode", { inMode: true }, "skipped (pane is in copy mode)"],
		["synchronized", { synchronized: true }, "skipped (synchronize-panes is on)"],
		["not a pane id", {}, "skipped (unsafe pane id)"]
	];
	for (const [name, over, verdict] of outcomes) {
		it(`does not print a padded pane id (${name})`, () => {
			const { d, out } = makeDeps(
				{
					tmuxSockets: vi.fn(() => ({ servers: [{ socket: SOCK, binary: "/usr/bin/tmux" }], skipped: [] })),
					tmuxPanes: vi.fn(() => [pane({ id: PADDED_ID, ...over })]),
					tmuxPaneText: vi.fn(() => IDLE)
				},
				FILES
			);
			reconnect(["repo"], config, d);
			clean(out);
			expect(out.some((l: string) => l.startsWith(`repo ${SOCK} ${NOT_SHOWN} `) && l.includes(verdict))).toBe(true);
		});
	}
});

describe("tmux: a failed send", () => {
	const info = { uid: 1000, gid: 1000, home: "/home/repo" };
	const server = { socket: "/tmp/x", binary: "/usr/bin/tmux" };
	const caught = (run: unknown): string => {
		try {
			tmuxSend(server, "%1", "text", info, { run: run as never, has: () => false });
		} catch (e) {
			return (e as Error).message;
		}
		return "";
	};
	it("says which command exited and how, not what it printed", () => {
		const run = () => ({ status: 1, signal: null, stdout: PADDED, stderr: PADDED, output: [], pid: 0 });
		expect(caught(run)).toBe("tmux send-keys exited 1");
	});
	it("says a tmux that could not be started or did not answer did not run, without its path", () => {
		const run = () => {
			throw new Error(`/opt/${PADDED}/tmux: spawnSync /opt/${PADDED}/tmux ENOENT`);
		};
		expect(caught(run)).toBe("tmux send-keys did not run or did not answer");
	});
	it("reaches the operator's line as the command and its status only", () => {
		const { d, out } = makeDeps(
			{
				tmuxSockets: vi.fn(() => ({ servers: [{ socket: SOCK, binary: "/usr/bin/tmux" }], skipped: [] })),
				tmuxPanes: vi.fn(() => [pane({})]),
				tmuxPaneText: vi.fn(() => IDLE),
				tmuxSend: vi.fn(() => {
					tmuxSend({ socket: SOCK, binary: "/usr/bin/tmux" }, "%1", "t", info, {
						run: (() => ({ status: 1, signal: null, stdout: PADDED, stderr: PADDED })) as never,
						has: () => false
					});
				})
			},
			FILES
		);
		reconnect(["repo"], config, d);
		clean(out);
		expect(out).toContain(`repo ${SOCK} %1 (main, /home/repo) github skipped (send failed: tmux send-keys exited 1)`);
	});
});

describe("agent commands: folders", () => {
	/** A saved folder whose last part is longer than a file name may be: opening it fails with a system error. */
	const root = mkdtempSync(join(tmpdir(), "agent-output-"));
	const LONG = join(root, "a".repeat(300));
	const folderDeps = (folders: string[], over: Record<string, unknown> = {}) => {
		const made = makeDeps({ writeConfig: vi.fn(), ...over }, { ...FILES });
		made.d.mcpIO.pin = pinner(made.d.mcpIO);
		return { ...made, cfg: { ...config, claudeConfigDirs: { repo: folders } } };
	};
	for (const command of ["add", "sync", "remove", "list"]) {
		it(`prints a folder that can't be opened by its code and a name that is not shown (${command})`, async () => {
			const { d, out, err, cfg } = folderDeps([LONG]);
			await agentCommand(command, ["repo"], cfg, d);
			const all = [...out, ...err];
			for (const l of all) expect(l).not.toContain("aaaaaaaaaa");
			expect(all.join("\n")).toContain(`ENAMETOOLONG: name too long, open '${NOT_SHOWN}'`);
		});
	}
	for (const command of ["add", "sync"]) {
		it(`prints a padded saved folder as a name that is not shown (${command} --claude-config)`, async () => {
			const { d, out, err } = makeDeps({ writeConfig: vi.fn() }, { ...FILES });
			d.mcpIO.pin = () => undefined;
			await agentCommand(command, ["repo", "--claude-config", `/x/${PADDED}`], config, d);
			clean([...out, ...err]);
			expect(out.some((l: string) => l.includes(`Claude config folders kept in the broker config: ${NOT_SHOWN}`))).toBe(true);
		});
	}
	it("keeps a plain saved folder as it is", async () => {
		const { d, out } = makeDeps({ writeConfig: vi.fn() }, { ...FILES });
		d.mcpIO.pin = () => undefined;
		await agentCommand("sync", ["repo", "--claude-config", "/srv/claude-alt"], config, d);
		expect(out).toContain("repo: Claude config folders kept in the broker config: /srv/claude-alt");
	});
	it("removes the temporary folder", () => {
		rmSync(root, { recursive: true, force: true });
	});
});
