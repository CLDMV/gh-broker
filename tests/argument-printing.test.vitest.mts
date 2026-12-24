/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/argument-printing.test.vitest.mts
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
 * A value typed as an option's value or as a pair is never printed: a made-up token, seed and login URL are given as
 * `--flag=value`, as `--flag value`, as `name=value` and as a URL to every flag of every command, and none of them may
 * appear in what is printed, thrown or put in a step. Every value here is made up.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { argument, ARGUMENT_NOT_SHOWN } from "../src/cli/clean.ts";
import { parseArgs, UnknownFlag } from "../src/cli/install-args.ts";
import { finishLines, printableFlags, upgradeCommand, upgradeSteps } from "../src/cli/upgrade.ts";
import { runCli } from "../src/cli/cli.ts";
import { makeDeps, config } from "./helpers/cli-deps.mjs";

const NS = ARGUMENT_NOT_SHOWN;
const VALUES = ["ghp_MADEUPTOKEN1234567890", "JBSWY3DPEHPK3PXPMADEUP", "https://user:MADEUPPASS@host.example/x"];
const SECRET_PARTS = ["MADEUP", "JBSWY3DP", "user:", "@host"];

/** Every flag the installer's parser and the commands know. */
const FLAGS = [
	...new Set([
		...[...readFileSync(new URL("../src/cli/install-args.ts", import.meta.url), "utf8").matchAll(/a === "(--?[A-Za-z-]+)"/g)].map(
			(m) => m[1]!
		),
		"--version",
		"--force",
		"--no-reconnect",
		"--wait",
		"--all",
		"--session",
		"--claude-config",
		"--secret",
		"--reason",
		"--adopted",
		"--bogus"
	])
];

/** The argument lists to try for one flag and one value: `--flag=value`, `--flag value`, `name=value` and the URL after a flag. */
const argvsFor = (flag: string, v: string): string[][] => [[`${flag}=${v}`], [flag, v], [`name=${v}`], [flag, `name=${v}`]];

const COMMANDS: Record<string, string[]> = {
	otp: ["unlock", "status", "list", "rotate", "setup"],
	agent: ["add", "remove", "list", "sync", "reconnect"],
	scrub: ["reset", "import", "resume", "resolve", "waive", "lock-clear", "retire", "show-archive", "show-snapshot", "batch-revoke"],
	upgrade: [""]
};

/** Everything a call printed, threw or logged, as one text. */
async function seen(fn: () => unknown, ...logs: string[][]): Promise<string> {
	let thrown = "";
	try {
		await fn();
	} catch (err) {
		thrown = String((err as Error)?.message ?? err);
	}
	return [thrown, ...logs.flat()].join("\n");
}

describe("argument", () => {
	it.each([
		["--all", "--all"],
		["--all=x", "--all"],
		["--no-reconect=1", "--no-reconect"],
		["--api-key=ghp_x", "--api-key"],
		["-secret=ghp_x", NS],
		["-y", NS],
		["--Pat=x", NS],
		["--a1=x", NS],
		["--", NS],
		["--=x", NS],
		["---x", NS],
		["bob", "bob"],
		["a\u001b[31mb", "a?[31mb"],
		["name=ghp_x", NS],
		["https://u:p@h/x", NS],
		["user@host", NS],
		["ghp_x://y", NS],
		["", NS]
	])("shows %j as %j", (given, shown) => expect(argument(given)).toBe(shown));
	it("shows the part before `=` of a word only when it is a known name", () => {
		expect(argument("acme-read=ghp_x", ["acme-read"])).toBe("acme-read");
		expect(argument("acme-write=ghp_x", ["acme-read"])).toBe(NS);
	});
});

describe("the installer's parser", () => {
	it("holds an unknown flag whole on the error and names it without its value", () => {
		for (const a of ["--secret=acme=ghp_MADEUP", "--Secret=acme=ghp_MADEUP"]) {
			let err: unknown;
			try {
				parseArgs([a]);
			} catch (e) {
				err = e;
			}
			expect(err).toBeInstanceOf(UnknownFlag);
			expect((err as UnknownFlag).flag).toBe(a);
			expect((err as UnknownFlag).message).toBe(`unknown flag: ${argument(a)} (see --help)`);
		}
	});
	it("refuses a URL with a login without quoting it, and keeps a plain one", () => {
		for (const flag of ["--upstream", "--npm-registry"]) {
			expect(() => parseArgs([flag, VALUES[2]!])).toThrow(`${flag} must not contain a login`);
			expect(() => parseArgs([flag, `https://u:MADEUP@host:99999/`])).toThrow();
		}
		expect(parseArgs(["--upstream", "https://host.example/x"]).upstream).toBe("https://host.example/x");
		expect(() => parseArgs(["--claude-config", "/srv/claude"])).toThrow('got "/srv/claude"');
		expect(() => parseArgs(["--claude-config", VALUES[0]!])).not.toThrow(/MADEUP/);
	});
});

describe("every flag of every command, with a token, a seed and a login URL", () => {
	it("prints none of the values (parseArgs, and the steps upgrade prints)", async () => {
		for (const flag of FLAGS)
			for (const v of VALUES)
				for (const argv of argvsFor(flag, v)) {
					const text = await seen(() => parseArgs(argv));
					const steps = upgradeSteps("1.2.3", argv, true);
					const all = [text, ...steps.map((s) => s.command), ...finishLines(steps, 1, "install exited 1")].join("\n");
					for (const part of SECRET_PARTS) expect(all, `${argv.join(" ")} -> ${part}`).not.toContain(part);
				}
	});
	it("prints none of the values (every command through runCli, and upgrade with a failing install)", async () => {
		for (const [group, subs] of Object.entries(COMMANDS))
			for (const sub of subs)
				for (const flag of FLAGS)
					for (const v of VALUES)
						for (const argv of argvsFor(flag, v)) {
							const { d, out, err } = makeDeps();
							d.runNewBinary = () => {
								throw new Error("install exited 1");
							};
							const words = sub === "" ? [group, ...argv] : [group, sub, ...argv];
							const text = await seen(() => runCli(words, d), out, err);
							for (const part of SECRET_PARTS) expect(text, `${words.join(" ")} -> ${part}`).not.toContain(part);
						}
	}, 120_000);
	it("prints none of the values in the errors upgrade throws before it runs anything", () => {
		for (const flag of FLAGS)
			for (const v of VALUES)
				for (const argv of argvsFor(flag, v)) {
					let text = "";
					try {
						upgradeCommand(argv, config, makeDeps().d);
					} catch (e) {
						text = (e as Error).message;
					}
					for (const part of SECRET_PARTS) expect(text, argv.join(" ")).not.toContain(part);
				}
	});
});

describe("the step printed after a failure", () => {
	it("holds only switches and the listed flags whose value passed its check, and names the rest", () => {
		const r = printableFlags([
			"--npm",
			"--agent-user",
			"repo",
			"--claude-config",
			"repo:/srv/x",
			"--secrets-provider",
			"file",
			"--npm-token-days",
			"30",
			"--npm-registry",
			"https://registry.example/",
			"--owner",
			"acme",
			"--upstream=https://x.example/",
			"--secrets-file",
			"/x/s json"
		]);
		expect(r.flags).toEqual([
			"--npm",
			"--agent-user",
			"repo",
			"--claude-config",
			"repo:/srv/x",
			"--secrets-provider",
			"file",
			"--npm-token-days",
			"30"
		]);
		expect(r.notes).toEqual(["flags left out of the step, add them again: --npm-registry, --owner, --upstream, --secrets-file"]);
	});
	it("names how to give a token again, with export", () => {
		const r = printableFlags(["--secret", "acme-read=ghp_MADEUP"]);
		expect(r.notes).toEqual([
			"the value of --secret for acme-read is not shown, and the stored token stays as it is until you give it again: export GH_BROKER_SECRET_ACME_READ and run the step as `sudo --preserve-env=GH_BROKER_SECRET_ACME_READ gh-broker install ...`, or add --secrets-file <file> (use that if sudo refuses --preserve-env)"
		]);
	});
});

describe("upgrade", () => {
	it("refuses the = form of a flag this release knows, before npm runs", () => {
		const { d } = makeDeps();
		expect(() => upgradeCommand(["--owner=acme"], config, d)).toThrow("--owner takes its value as the next word");
		expect(() => upgradeCommand(["--secret=a=ghp_MADEUP"], config, d)).toThrow(/^--secret takes its value as the next word/);
		expect(d.npmInstall).not.toHaveBeenCalled();
	});
	it("quotes a plain word and not one with `=`", () => {
		expect(() => upgradeCommand(["bob"], config, makeDeps().d)).toThrow('upgrade takes only flags — "bob"');
		expect(() => upgradeCommand(["name=ghp_MADEUP"], config, makeDeps().d)).toThrow(`"${NS}"`);
	});
});
