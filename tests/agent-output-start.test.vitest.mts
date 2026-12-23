/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/agent-output-start.test.vitest.mts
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

/** The background wait's start says how systemd-run ended, and nothing of its arguments. */

import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock("node:child_process", () => ({ spawnSync: h.spawnSync }));

import { realDeps } from "../src/cli/real-deps.ts";

/** A socket name that would put text on a line of its own, if it were printed. */
const PADDED = `/tmp/tmux-1000/main${" ".repeat(60)}fake line of text`;

const started = (): string => {
	try {
		realDeps().startBackground(["--wait", "5m", "--foreground", "--retry", `repo:%1@${PADDED}`]);
	} catch (e) {
		return (e as Error).message;
	}
	return "";
};

describe("startBackground", () => {
	it("says how a failing systemd-run exited, without its arguments or its output", () => {
		h.spawnSync.mockImplementation((cmd: string) =>
			cmd === "systemd-run" ? { status: 1, stdout: PADDED, stderr: PADDED } : { status: 0, stdout: "", stderr: "" }
		);
		expect(started()).toBe("systemd-run exited 1");
	});
	it("says a systemd-run that could not be started did not run, without its arguments", () => {
		h.spawnSync.mockImplementation((cmd: string) =>
			cmd === "systemd-run"
				? { error: new Error(`spawnSync ${PADDED} ENOENT`), status: null, stdout: "", stderr: "" }
				: { status: 0, stdout: "", stderr: "" }
		);
		expect(started()).toBe("systemd-run did not run");
	});
	it("passes a systemd-run that succeeds", () => {
		h.spawnSync.mockReturnValue({ status: 0, stdout: "", stderr: "" });
		expect(started()).toBe("");
		const call = h.spawnSync.mock.calls.find((c) => c[0] === "systemd-run");
		expect(call?.[1]).toContain(`repo:%1@${PADDED}`);
	});
});
