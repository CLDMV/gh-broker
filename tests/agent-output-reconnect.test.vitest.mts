/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/agent-output-reconnect.test.vitest.mts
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

/** What `agent reconnect` prints, for every outcome and mode. */

import { describe, expect, it, vi } from "vitest";
import { line } from "../src/cli/clean.ts";
import { mcpEntry } from "../src/cli/mcp-config.ts";
import { reconnect } from "../src/cli/reconnect.ts";
import { TmuxTimeout, type Pane } from "../src/cli/tmux.ts";
import { makeDeps, config } from "./helpers/cli-deps.mjs";

const DIR = "/run/gh-broker/agents";
const IDLE = "❯ \n";
const TYPING = "❯ a draft of something\n";
/** A name with spaces in it. */
const PADDED = `main${" ".repeat(60)}more text`;
const SOCK = `/tmp/tmux-1000/${PADDED}`;
const home = (key = "github") => ({ "/home/repo/.claude.json": JSON.stringify({ mcpServers: { [key]: mcpEntry("repo", DIR) } }) });

const base = (over: Partial<Pane> = {}): Pane => ({
	id: "%1",
	pid: 200,
	text: IDLE,
	foreground: true,
	inMode: false,
	synchronized: false,
	session: PADDED,
	cwd: `/home/${PADDED}`,
	...over
});

interface Outcome {
	name: string;
	pane?: Partial<Pane>;
	key?: string;
	panes?: () => Pane[];
	send?: () => void;
	fresh?: string;
}
const OUTCOMES: Outcome[] = [
	{ name: "on the bridge", pane: { brokerChild: "bridge" } },
	{ name: "timed out", pane: { timedOut: true } },
	{ name: "copy mode", pane: { inMode: true } },
	{ name: "synchronized", pane: { synchronized: true } },
	{ name: "an unsafe pane id", pane: { id: `%1${" ".repeat(60)}more text` } },
	{ name: "no config folder", pane: { configDir: `/x/${PADDED}` } },
	{ name: "an unsafe key", key: PADDED },
	{ name: "not in the foreground", pane: { foreground: false } },
	{ name: "a draft in the box", pane: { text: TYPING } },
	{ name: "a draft that appears before the send", fresh: TYPING },
	{ name: "a send", pane: {} },
	{
		name: "a send that fails",
		send: () => {
			throw Object.assign(new Error(`EACCES: permission denied, open '${SOCK}'`), {
				code: "EACCES",
				errno: -13,
				syscall: "open",
				path: SOCK
			});
		}
	},
	{
		name: "a server that does not answer",
		panes: () => {
			throw new TmuxTimeout(line`tmux did not answer`);
		}
	}
];
const MODES: Array<[string, string[]]> = [
	["", []],
	["--dry-run", ["--dry-run"]],
	["--wait", ["--wait", "5m"]],
	["--wait --foreground", ["--wait", "5m", "--foreground"]]
];

describe("agent reconnect: every outcome in every mode", () => {
	for (const o of OUTCOMES) {
		for (const [mode, args] of MODES) {
			it(`prints nothing of a padded name (${o.name}${mode ? `, ${mode}` : ""})`, () => {
				const { d, out, err } = makeDeps(
					{
						tmuxSockets: vi.fn(() => ({ servers: [{ socket: SOCK, binary: "/usr/bin/tmux" }], skipped: [] })),
						tmuxPanes: vi.fn(o.panes ?? (() => [base(o.pane)])),
						tmuxPaneText: vi.fn(() => o.fresh ?? o.pane?.text ?? IDLE),
						...(o.send ? { tmuxSend: vi.fn(o.send) } : {})
					},
					home(o.key)
				);
				reconnect(["repo", ...args], config, d);
				expect([...out, ...err].length).toBeGreaterThan(0);
				for (const l of [...out, ...err]) {
					expect(l).not.toContain("more text");
					// eslint-disable-next-line no-control-regex -- the point of the test
					expect(l).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
				}
			});
		}
	}
});
