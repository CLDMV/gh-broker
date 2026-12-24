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

/** An argument is never quoted back whole: a flag is named up to its first `=`, a word is shown only when it is a plain name, the rest is "(argument not shown)". Every value here is made up. */

import { describe, expect, it } from "vitest";
import { argument } from "../src/core/plain.ts";
import { parseArgs, UnknownFlag } from "../src/cli/install-args.ts";
import { upgradeCommand } from "../src/cli/upgrade.ts";
import { runCli } from "../src/cli/cli.ts";
import { agentCommand } from "../src/cli/agent-cli.ts";
import { reconnect } from "../src/cli/reconnect.ts";
import { makeDeps, config } from "./helpers/cli-deps.mjs";

const V = "ghp_MADEUPVALUE12345";
const NS = "(argument not shown)";

/** What `fn` throws, as its message. */
const messageOf = (fn: () => unknown): string => {
	try {
		fn();
	} catch (err) {
		return (err as Error).message;
	}
	return "";
};

describe("argument", () => {
	it.each([
		["--all", "--all"],
		["--all=x", "--all"],
		[`--api-key=${V}`, "--api-key"],
		[`-secret=acme=${V}`, "-secret"],
		["-y", "-y"],
		["bob", "bob"],
		[`bob=${V}`, NS],
		[V, NS],
		["--", NS],
		["--=x", NS],
		["---x", NS],
		["a b", NS],
		["--a\u001b[31m", NS],
		["--" + "a".repeat(80), NS],
		["", NS]
	])("shows %j as %j", (given, shown) => expect(argument(given)).toBe(shown));
});

describe("the installer's parser", () => {
	it("names an unknown flag without its value, and holds it whole on the error", () => {
		for (const a of [`--secret=acme=${V}`, `--secrets=acme=${V}`, `--Secret=acme=${V}`, `-secret=${V}`]) {
			const err = (() => {
				try {
					parseArgs([a]);
				} catch (e) {
					return e as UnknownFlag;
				}
				return undefined;
			})();
			expect(err).toBeInstanceOf(UnknownFlag);
			expect(err!.flag).toBe(a);
			expect(err!.message).not.toContain("MADEUP");
			expect(err!.message).toBe(`unknown flag: ${argument(a)} (see --help)`);
		}
	});
	it("refuses a URL with a login without quoting it", () => {
		for (const flag of ["--upstream", "--npm-registry"]) {
			for (const url of [`https://user:${V}@host.example/x`, `https://${V}@host.example/x`]) {
				const m = messageOf(() => parseArgs([flag, url]));
				expect(m).toContain(`${flag} must not contain a login`);
				expect(m).not.toContain("MADEUP");
			}
			expect(messageOf(() => parseArgs([flag, `ftp://u:${V}@h x`]))).not.toContain("MADEUP");
		}
		expect(parseArgs(["--upstream", "https://host.example/x"]).upstream).toBe("https://host.example/x");
	});
});

describe("upgrade", () => {
	it("names a near-miss flag without its value", () => {
		const m = messageOf(() => upgradeCommand([`--pat=${V}`], config, makeDeps().d));
		expect(m).toMatch(/^unknown flag: --pat — did you mean --/);
		expect(m).not.toContain("MADEUP");
	});
	it("names a bare unknown flag by its name only", () => {
		expect(messageOf(() => upgradeCommand([`--zzzzzzzz-${V}`], config, makeDeps().d))).toContain(`unknown flag: ${NS} —`);
	});
	it("does not quote a word that has an `=` or is not a plain name", () => {
		const m = messageOf(() => upgradeCommand([`name=${V}`], config, makeDeps().d));
		expect(m).toContain(`upgrade takes only flags — "${NS}"`);
		expect(m).not.toContain("MADEUP");
		expect(messageOf(() => upgradeCommand(["bob"], config, makeDeps().d))).toContain('upgrade takes only flags — "bob"');
	});
});

describe("a mistyped command", () => {
	it("names only the command words", async () => {
		const a = makeDeps();
		expect(await runCli(["upgrad", "--secret", `acme=${V}`], a.d)).toBe(2);
		expect(a.err[0]).toContain('unknown command "upgrad"');
		expect(a.err.join("\n")).not.toContain("MADEUP");
		const b = makeDeps();
		expect(await runCli(["otp", "frob", `x=${V}`], b.d)).toBe(2);
		expect(b.err[0]).toContain('unknown command "otp frob"');
		expect(b.err.join("\n")).not.toContain("MADEUP");
		const c = makeDeps();
		expect(await runCli([`--x=${V}`], c.d)).toBe(2);
		expect(c.err.join("\n")).not.toContain("MADEUP");
		expect(c.err[0]).toContain('unknown command "--x"');
	});
});

describe("the agent commands", () => {
	it("name an unknown flag up to its `=`", async () => {
		const { d } = makeDeps();
		await expect(agentCommand("list", [`--bogus=${V}`], config, d)).rejects.toThrow(/^unknown flag: --bogus$/);
		await expect(agentCommand("list", [`--bo gus=${V}`], config, d)).rejects.toThrow(`unknown flag: ${NS}`);
		expect(messageOf(() => reconnect(["repo", `--zz=${V}`], config, makeDeps().d as never))).toBe("unknown flag: --zz");
	});
});
