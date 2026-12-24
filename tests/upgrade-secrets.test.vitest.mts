/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/upgrade-secrets.test.vitest.mts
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

/** A value given with --secret is not printed by upgrade, and root's audit rows are written as escapes. Every value here is made up. */

import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock("node:child_process", () => ({ spawnSync: h.spawnSync }));

import { finishLines, printableFlags, upgradeSteps } from "../src/cli/upgrade.ts";
import { realDeps } from "../src/cli/real-deps.ts";

const VALUE = "ghp_MADEUPVALUE12345";

describe("the steps printed after a failure", () => {
	it("do not hold the value of --secret, and say how to give it again", () => {
		const steps = upgradeSteps("1.2.3", ["--agent-user", "repo", "--secret", `acme-read=${VALUE}`], true);
		expect(steps[1]!.command).toBe("sudo gh-broker install --agent-user repo");
		const text = finishLines(steps, 1, "install exited 1").join("\n");
		expect(text).not.toContain("MADEUP");
		expect(text).toContain("note: the value of --secret for acme-read is not shown");
		expect(text).toContain("export GH_BROKER_SECRET_ACME_READ");
	});
	it("do not hold the value of --secret=name=value or of a pass-through flag", () => {
		for (const f of [`--secret=acme=${VALUE}`, `--api-key=${VALUE}`, `-secret=acme=${VALUE}`]) {
			const steps = upgradeSteps("1.2.3", [f, "--npm"], true);
			expect(steps[1]!.command).toBe("sudo gh-broker install --npm");
			expect(finishLines(steps, 1, "x").join("\n")).not.toContain("MADEUP");
		}
	});
	it("show a name that is not plain as a name that is not shown", () => {
		const r = printableFlags(["--secret", `a b=${VALUE}`]);
		expect(r.notes[0]).toContain("a --secret is not shown");
		expect(printableFlags(["--secret"]).flags).toEqual([]);
	});
	it("are unchanged when there is nothing to leave out", () => {
		const steps = upgradeSteps("1.2.3", ["--agent-user", "repo"], false);
		expect(steps[1]).toEqual({ name: "install", command: "sudo gh-broker install --agent-user repo" });
	});
});

describe("a failed child run", () => {
	it("names the command and its status, and none of its flags", () => {
		h.spawnSync.mockReturnValue({ status: 1, signal: null });
		let message = "";
		try {
			realDeps().runNewBinary(["install", "--secret", `acme-read=${VALUE}`]);
		} catch (err) {
			message = (err as Error).message;
		}
		expect(message).toBe("/usr/local/bin/gh-broker install exited 1");
	});
});

describe("root's audit rows", () => {
	it("are written as escapes for DEL, C1 and line separators", () => {
		h.spawnSync.mockReturnValue({ status: 0, stdout: "", stderr: "" });
		realDeps().audit({ ts: "t", decision: "unlock", detail: "a\u2028b\u009cc\u007f" });
		const call = h.spawnSync.mock.calls.find((c) => c[0] === "systemd-cat")!;
		const input = call[2].input as string;
		expect(input).toBe('{"ts":"t","decision":"unlock","detail":"a\\u2028b\\u009cc\\u007f"}\n');
		expect(JSON.parse(input).detail).toBe("a\u2028b\u009cc\u007f");
	});
});
