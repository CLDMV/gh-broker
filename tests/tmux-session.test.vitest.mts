/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/tmux-session.test.vitest.mts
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
 * The agent's tmux binary is started in a session of its own: with a real terminal as the parent's
 * controlling terminal (a pseudo-terminal here), the child cannot open /dev/tty.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { tmuxPanes, tmuxPaneText, tmuxSend } from "../src/cli/tmux.ts";

const info = { uid: process.getuid!(), gid: process.getgid!(), home: tmpdir() };
const PARENT = resolve(import.meta.dirname, "helpers/pty-parent.mjs");

/** Python's pty.fork gives the child a session with the pseudo-terminal as its controlling terminal. */
const PY = `
import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
out = b""
while True:
    try:
        d = os.read(fd, 4096)
    except OSError:
        break
    if not d:
        break
    out += d
_, st = os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
sys.exit(os.waitstatus_to_exitcode(st))
`;

/** Run a command with a pseudo-terminal as its controlling terminal; python3's pty module, or util-linux's script. */
function underPty(argv: string[]): { status: number | null; output: string } {
	const py = spawnSync("python3", ["-I", "-c", PY, ...argv], { encoding: "utf8" });
	if (!py.error) return { status: py.status, output: py.stdout };
	const sc = spawnSync("script", ["-qec", argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(" "), "/dev/null"], { encoding: "utf8" });
	if (sc.error) throw new Error("this test needs a pseudo-terminal: neither python3 nor script could be started");
	return { status: sc.status, output: sc.stdout };
}

let dir = "";
beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "tmux-session-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in for the agent's tmux binary. */
function fake(name: string, body: string): string {
	const path = join(dir, name);
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

/** What tmux() asks the host to run for one capture, without running it (no setpriv, so the binary is run directly). */
function asked(binary: string, hasSetpriv: boolean) {
	let got: { cmd: string; args: string[]; opts: Record<string, unknown> } | undefined;
	tmuxPaneText({ socket: "/tmp/x", binary }, "%1", info, {
		run: ((cmd: string, args: string[], opts: Record<string, unknown>) => {
			got = { cmd, args, opts };
			return { status: 0, signal: null, stdout: "", stderr: "", output: [], pid: 0 };
		}) as never,
		has: () => hasSetpriv
	});
	return got!;
}

/** Run what tmux() asked for, for real, from a parent that has a controlling terminal. */
function runUnderPty(binary: string, timeout?: number, detached?: boolean) {
	const job = join(dir, `job-${Math.random().toString(36).slice(2)}.json`);
	const want = asked(binary, false);
	writeFileSync(job, JSON.stringify({ ...want, opts: { ...want.opts, ...(detached === undefined ? {} : { detached }) }, timeout }));
	const r = underPty([process.execPath, PARENT, job]);
	const line = r.output.split(/\r?\n/).find((l) => l.startsWith("RESULT "));
	if (!line) throw new Error(`no result from the pty parent (exit ${r.status}): ${r.output}`);
	return JSON.parse(line.slice(7)) as { status: number | null; signal: string | null; stdout: string; error?: string; ms: number };
}

describe("tmux runs in a session of its own", () => {
	it("asks for a new session on both paths", () => {
		expect(asked("/usr/bin/tmux", true).opts.detached).toBe(true);
		expect(asked("/usr/bin/tmux", false).opts.detached).toBe(true);
	});

	it("gives the binary no controlling terminal: opening /dev/tty fails", () => {
		const probe = fake("probe", `if sh -c ': </dev/tty' 2>/dev/null; then echo TTY-OPEN; else echo NO-TTY; fi`);
		const r = runUnderPty(probe);
		expect(r.stdout.trim()).toBe("NO-TTY");
		expect(r.status).toBe(0);
	});

	it("counter-check: the same stand-in started without a new session does open /dev/tty", () => {
		const probe = fake("probe-open", `if sh -c ': </dev/tty' 2>/dev/null; then echo TTY-OPEN; else echo NO-TTY; fi`);
		expect(runUnderPty(probe, undefined, false).stdout.trim()).toBe("TTY-OPEN");
	});

	it("still reports the exit code and the output", () => {
		const r = runUnderPty(fake("exits", `echo out-text; echo err-text >&2; exit 3`));
		expect(r.status).toBe(3);
		expect(r.stdout.trim()).toBe("out-text");
	});

	it("still kills a binary that does not answer in time", () => {
		const r = runUnderPty(fake("hangs", `exec sleep 30`), 500);
		expect(r.status).toBeNull();
		expect(r.signal).toBe("SIGTERM");
		expect(r.ms).toBeLessThan(10_000);
	});

	it("still reaches a well-behaved tmux for list, capture and send, really run", () => {
		const log = join(dir, "calls.log");
		const tmux = fake(
			"normal",
			`echo "$@" >> '${log}'
case "$*" in
	*list-panes*) ;;
	*capture-pane*) echo "screen text" ;;
	*send-keys*) ;;
	*) exit 9 ;;
esac`
		);
		const server = { socket: "/tmp/x", binary: tmux };
		const host = { has: () => false };
		expect(tmuxPanes(server, info, "/run/gh-broker/agents", host)).toEqual([]);
		expect(tmuxPaneText(server, "%1", info, host)).toBe("screen text\n");
		tmuxSend(server, "%1", "hello", info, host);
		const calls = readFileSync(log, "utf8").trim().split("\n");
		expect(calls).toHaveLength(4);
		expect(calls[0]).toContain("list-panes");
		expect(calls[1]).toContain("capture-pane");
		expect(calls[2]).toBe("-S /tmp/x send-keys -t %1 -l hello");
		expect(calls[3]).toBe("-S /tmp/x send-keys -t %1 Enter");
	});
});
