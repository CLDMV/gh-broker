/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-argument-list.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The argument list of the scrub actions (#387): what each builder accepts, and that the list's parts agree. */

import { describe, expect, it } from "vitest";
import {
	SCRUB_ACTIONS,
	SCRUB_LIST,
	anyValue,
	code,
	flag,
	helpSchema,
	listOf,
	mapOf,
	objectOf,
	oneOf,
	optional,
	text,
	wholeNumber,
	type Arg,
	type Case
} from "../src/core/verbs/scrub/actions.ts";

const WRONG: unknown[] = [undefined, null, {}, [], ""];

const table: Array<[string, Arg, unknown[], unknown[]]> = [
	["text", text(), ["a", " a "], [...WRONG, "  ", 1, true, ["a"]]],
	["text that may be empty", text(undefined, { empty: true }), ["", "  ", "a"], [undefined, null, 1, []]],
	["whole number", wholeNumber(), [1, Number.MAX_SAFE_INTEGER], [...WRONG, 0, -1, 1.5, "5", true, [5], 2 ** 53]],
	["whole number from 0", wholeNumber(undefined, { min: 0 }), [0, 1], [-1, "0", null]],
	["flag", flag(), [true, false], [...WRONG, "true", 0, 1]],
	["code", code(), ["123456", "012 345", 12345, 0], [...WRONG, -1, 1_000_000, 1.5, true, ["123456"]]],
	["one of", oneOf(["a", "b"]), ["a", "b"], [...WRONG, "c", "A", ["a"]]],
	["list", listOf(text()), [["a"], ["a", "a"]], [...WRONG, "a", ["a", 7], [""]]],
	["list, each once", listOf(text(), undefined, { unique: true }), [["a", "b"]], [["a", "a"]]],
	["map", mapOf(text()), [{}, { a: "b" }], [undefined, null, [], "a=b", { a: false }]],
	["map with fixed names", mapOf(wholeNumber(), undefined, { keys: ["saved"] }), [{ saved: 1 }], [{}, { other: 1 }, { saved: 1, x: 1 }]],
	["object", objectOf({ a: text(), b: optional(flag()) }), [{ a: "x" }, { a: "x", b: true }], [{}, { a: "x", c: 1 }, { a: "x", b: 1 }, []]],
	["any value", anyValue(), [0, "", false, []], [undefined, null]]
];

describe("the builders of the argument list", () => {
	it.each(table)("%s accepts its form and nothing else", (_name, arg, good, bad) => {
		for (const value of good) expect(arg.is(value), JSON.stringify(value)).toBe(true);
		for (const value of bad) expect(arg.is(value), JSON.stringify(value)).toBe(false);
		expect(arg.expected).not.toBe("");
	});

	it("an inherited name is no argument of an object", () => {
		const args = objectOf({ a: text() });
		expect(args.is({ a: "x", constructor: "y" })).toBe(false);
		expect(args.is(JSON.parse('{"a":"x","__proto__":{}}'))).toBe(false);
	});

	it("values that need the same names share one rule of the help", () => {
		const args = { by: oneOf(["a", "b", "c"]), v: optional(text()) };
		const schema = helpSchema({
			args,
			common: ["by"],
			choose: { by: "by", cases: { a: { takes: ["v"] }, b: { takes: ["v"] }, c: { takes: [] } } }
		});
		expect(schema.allOf).toEqual([{ if: { properties: { by: { enum: ["a", "b"] } }, required: ["by"] }, then: { required: ["v"] } }]);
	});
});

describe("the argument list", () => {
	const names = (c: Case): string[] => [...c.takes, ...(c.may ?? []), ...Object.keys(c.forms ?? {})];

	it.each(SCRUB_LIST.map((entry) => [entry.action, entry] as const))("%s names only arguments it has", (_action, entry) => {
		const known = Object.keys(entry.args);
		for (const name of entry.common ?? []) expect(known).toContain(name);
		if (!entry.choose) return;
		expect(known).toContain(entry.choose.by);
		for (const [value, c] of Object.entries(entry.choose.cases)) {
			expect(entry.args[entry.choose.by]?.is(value), value).toBe(true);
			// A choice inside a case names what an item of the case's list takes.
			const inner = Object.values(c.choose?.cases ?? {}).flatMap(names);
			for (const name of names(c)) expect(known).toContain(name);
			for (const name of inner) expect(JSON.stringify(entry.args.items?.schema)).toContain(`"${name}":`);
		}
	});

	it("gives reserve's rules as before: one for the last kind with what the others share, one for each that needs more", () => {
		const when = (kind: string) => ({ properties: { kind: { const: kind } }, required: ["kind"] });
		expect(SCRUB_ACTIONS.find((a) => a.action === "reserve")?.schema.allOf).toEqual([
			{ if: when("batch"), then: { required: ["scrubId", "step", "items"] }, else: { required: ["owner", "repo"] } },
			{ if: when("open"), then: { required: ["scrubId", "budgets"] } },
			{ if: when("npm_ack"), then: { required: ["packages"] } }
		]);
	});

	it("is what the help serves, in the same order", () => {
		expect(SCRUB_ACTIONS.map((a) => a.action)).toEqual(SCRUB_LIST.map((e) => e.action));
		for (const [i, entry] of SCRUB_LIST.entries()) expect(SCRUB_ACTIONS[i]?.schema).toEqual(helpSchema(entry));
	});
});
