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

describe("printableFlags", () => {
	it("leaves out the value of --secret name=value, names the credential and a way in that survives sudo", () => {
		const r = printableFlags(["--agent-user", "repo", "--secret", `acme-read=${VALUE}`, "--npm"]);
		expect(r.flags).toEqual(["--agent-user", "repo", "--npm"]);
		expect(r.notes).toEqual([
			"the value of --secret for acme-read is not shown, and the stored token stays as it is until you give it again: set GH_BROKER_SECRET_ACME_READ and run the step as `sudo --preserve-env=GH_BROKER_SECRET_ACME_READ gh-broker install ...`, or add --secrets-file <file>"
		]);
	});
	it("leaves out the value of --secret=name=value", () => {
		const r = printableFlags([`--secret=acme-write=${VALUE}`]);
		expect(r.flags).toEqual([]);
		expect(r.notes[0]).toContain("--secret for acme-write");
	});
	it("shows a name that is not plain as a name that is not shown", () => {
		const r = printableFlags(["--secret", `a b=${VALUE}`, `--secret=a;b=${VALUE}`]);
		expect(r.notes).toHaveLength(1);
		expect(r.notes[0]).toContain("a --secret is not shown");
	});
	it("handles a --secret with no pair, and one with no equals sign", () => {
		expect(printableFlags(["--secret"]).flags).toEqual([]);
		expect(JSON.stringify(printableFlags(["--secret", VALUE]))).not.toContain("MADEUP");
		expect(JSON.stringify(printableFlags([`--secret=${VALUE}`]))).not.toContain("MADEUP");
	});
	it("keeps only the flags of the fixed list, with their values", () => {
		const r = printableFlags(["--secrets-file=/x/s.json", "--npm-token-days", "30", "--app-private-key=k", "--non-interactive", "-y"]);
		expect(r.flags).toEqual(["--secrets-file=/x/s.json", "--npm-token-days", "30", "--app-private-key=k", "--non-interactive", "-y"]);
		expect(r.notes).toEqual([]);
	});
	it("leaves out every other flag, whatever its name, and names it without its value", () => {
		const r = printableFlags([`--api-key=${VALUE}`, `-secret=acme=${VALUE}`, `--other=${VALUE}`, `--Pat=${VALUE}`, `--bad=${VALUE}`]);
		expect(r.flags).toEqual([]);
		expect(JSON.stringify(r)).not.toContain("MADEUP");
		expect(r.notes).toEqual([
			"flags left out of the step because this version doesn't list them as safe to print: --api-key, -secret, --other, --Pat, --bad"
		]);
	});
});

describe("the steps printed after a failure", () => {
	it("do not hold the value, and say how to give it again", () => {
		const steps = upgradeSteps("1.2.3", ["--agent-user", "repo", "--secret", `acme-read=${VALUE}`], true);
		expect(steps[1]!.command).toBe("sudo gh-broker install --agent-user repo");
		const text = finishLines(steps, 1, "install exited 1").join("\n");
		expect(text).not.toContain("MADEUP");
		expect(text).toContain("note: the value of --secret for acme-read is not shown");
		expect(text).toContain("--preserve-env=GH_BROKER_SECRET_ACME_READ");
	});
	it("do not hold a pass-through flag's value", () => {
		const steps = upgradeSteps("1.2.3", [`--api-key=${VALUE}`, "--npm"], true);
		expect(steps[1]!.command).toBe("sudo gh-broker install --npm");
		expect(finishLines(steps, 1, "x").join("\n")).not.toContain("MADEUP");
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
