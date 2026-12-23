/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/agent-output-types.test.vitest.mts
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

/** What the compiler accepts and refuses as a printed line, tried on small samples. */

import { describe, expect, it } from "vitest";
import { build, errorsIn, samplePath } from "./helpers/check-source.mts";

const PRELUDE = `import { line, shown, list, why, typed, type Line } from "./clean.ts";
declare const log: (m: Line) => void;
declare const name: string;
declare const user: string;
declare const text: string;
declare const n: number;
declare const more: boolean;
declare const cond: boolean;
declare const err: unknown;
declare const u: unknown;
`;

const ALLOWED: Record<string, string> = {
	"mixed-parts": 'log(line`${shown(user)}: ${n} panes${more ? line` (${shown(name)})` : ""}`);',
	"constant": "log(line`service restarted`);",
	"a list": "log(line`folders: ${list([shown(name), shown(user)])}`);",
	"an error": "log(line`failed: ${why(err)}`);",
	"typed": "log(line`unknown flag: ${typed(text)}`);",
	"a literal choice": 'log(line`${cond ? "yes" : "no"}`);',
	"a count": "log(line`${n + 1} left`);"
};

const REFUSED: Record<string, string> = {
	"a string": 'log("service restarted");',
	"a string in the tag": "log(line`${name}`);",
	"a choice with a string": 'log(line`${cond ? name : "none"}`);',
	"a template with a string": "log(line`${`in ${name}`}`);",
	"an error's message": "log(line`${(err as Error).message}`);",
	"any": "log(line`${JSON.parse(text).key}`);",
	"unknown": "log(line`${u}`);",
	"an object": "log(line`${{ a: 1 }}`);",
	"an array": 'log(line`${["a"]}`);',
	"a Line plus a string": "log(shown(name) + text);",
	"a Line trimmed": "log(shown(name).trim());",
	"a join": 'log(["a", "b"].join(","));',
	"a concat": "log(shown(name).concat(text));",
	"a boolean": "log(line`${more}`);",
	"a type parameter": "const f = <T extends string>(t: T): Line => line`${t}`; f(name);"
};

describe("Line", () => {
	const samples: Record<string, string> = {};
	for (const [k, body] of Object.entries(ALLOWED)) samples[`ok-${k.replace(/\W+/g, "-")}`] = `${PRELUDE}${body}\n`;
	for (const [k, body] of Object.entries(REFUSED)) samples[`no-${k.replace(/\W+/g, "-")}`] = `${PRELUDE}${body}\n`;
	const { program } = build([], samples);
	for (const k of Object.keys(ALLOWED)) {
		it(`accepts ${k}`, () => {
			expect(errorsIn(program, samplePath(`ok-${k.replace(/\W+/g, "-")}`))).toEqual([]);
		});
	}
	for (const k of Object.keys(REFUSED)) {
		it(`refuses ${k}`, () => {
			expect(errorsIn(program, samplePath(`no-${k.replace(/\W+/g, "-")}`)).length).toBeGreaterThan(0);
		});
	}
});
