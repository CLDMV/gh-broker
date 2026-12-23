/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/agent-output-why.test.vitest.mts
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

/** How an error is printed: from its known fields, never by searching its message. */

import { describe, expect, it } from "vitest";
import { fchownSync, lstatSync, openSync, readlinkSync, readSync, renameSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { asTold, NOT_SHOWN, renamed, Told, why, line } from "../src/cli/clean.ts";

const PADDED = `main${" ".repeat(60)}more text`;
const caught = (fn: () => unknown): unknown => {
	try {
		fn();
	} catch (e) {
		return e;
	}
	throw new Error("expected a throw");
};

describe("why: a system error", () => {
	const cases: Array<[string, () => unknown]> = [
		["open", () => openSync("/nonexistent-agent-output/x", "r")],
		["rename", () => renameSync("/nonexistent-agent-output/a", "/nonexistent-agent-output/b")],
		["fchown", () => fchownSync(99999, 0, 0)],
		["lstat", () => lstatSync("/nonexistent-agent-output/x")],
		["readlink", () => readlinkSync("/nonexistent-agent-output/x")],
		["read", () => readSync(99999, Buffer.alloc(4), 0, 4, null)]
	];
	for (const [call, fn] of cases) {
		it(`is Node's own text for ${call}, with plain paths`, () => {
			const e = caught(fn) as Error;
			expect(why(e)).toBe(e.message);
		});
	}
	it("shows a path that is not plain as a name that is not shown", () => {
		const e = caught(() => openSync(`/nonexistent-agent-output/${PADDED}`, "r")) as Error;
		expect(e.message).toContain("more text");
		expect(why(e)).toBe(`ENOENT: no such file or directory, open '${NOT_SHOWN}'`);
		const r = caught(() => renameSync(`/nonexistent-agent-output/${PADDED}`, "/nonexistent-agent-output/b"));
		expect(why(r)).toBe(`ENOENT: no such file or directory, rename '${NOT_SHOWN}' -> '/nonexistent-agent-output/b'`);
	});
	it("says a name that is too long by its code and does not show the name", () => {
		const e = caught(() => openSync(`/tmp/${"a".repeat(300)}`, "r")) as Error;
		expect(why(e)).toBe(`ENAMETOOLONG: name too long, open '${NOT_SHOWN}'`);
	});
	it("does not show the program of a start that failed", () => {
		const e = spawnSync(`/nonexistent-agent-output/${PADDED}`, []).error!;
		const text = why(e);
		expect(text).toMatch(/^ENOENT: no such file or directory, spawnSync /);
		expect(text).not.toContain("more text");
	});
});

describe("why: the other errors", () => {
	it("is a Told's text", () => {
		expect(why(new Told(line`a text`))).toBe("a text");
	});
	it("is a plain Error's message, cleaned", () => {
		expect(why(new Error("gpasswd exited 3"))).toBe("gpasswd exited 3");
		expect(why(new Error("a\nb\x1b[31m"))).toBe("a?b?[31m");
	});
	it("shortens a plain Error's message: runs of blanks become one space, a line is at most 500 characters", () => {
		expect(why(new Error(`a${" ".repeat(60)}b\t\tc`))).toBe("a b c");
		expect(why(new Error("x".repeat(600)))).toBe(`${"x".repeat(500)}...`);
	});
	it("is the name and where it was thrown for any other error, without the message", () => {
		const text = why(new SyntaxError(`${PADDED}\n    at other (/x/other.mjs:1:1)`));
		expect(text).toMatch(/^SyntaxError at agent-output-why\.test\.vitest\.mts:\d+, details not shown$/);
		expect(why(new TypeError(PADDED))).toMatch(/^TypeError at agent-output-why\.test\.vitest\.mts:\d+, details not shown$/);
	});
	it("uses the code of an error that has one but no call", () => {
		const text = why(Object.assign(new Error(PADDED), { code: "ERR_X" }));
		expect(text).toMatch(/^ERR_X at agent-output-why\.test\.vitest\.mts:\d+, details not shown$/);
	});
	it("says unknown error for something thrown that is not an Error", () => {
		expect(why("a string")).toBe("unknown error");
		expect(why({ message: PADDED })).toBe("unknown error");
		expect(why(undefined)).toBe("unknown error");
	});
});

describe("asTold and renamed", () => {
	it("keeps the line breaks of a plain Error, each line cleaned, and the original as the cause", () => {
		const original = new Error("gpasswd failed\nline two\x1b[31m");
		const told = asTold(original);
		expect(told).toBeInstanceOf(Told);
		expect(told.message).toBe("gpasswd failed\nline two?[31m");
		expect(told.cause).toBe(original);
	});
	it("shortens each line of a plain Error the same way", () => {
		expect(asTold(new Error(`a${" ".repeat(60)}b\nc  d`)).message).toBe("a b\nc d");
	});
	it("prints any other error through why, and passes a Told on as it is", () => {
		expect(asTold(new TypeError(PADDED)).message).toMatch(/^TypeError at /);
		const t = new Told(line`kept`);
		expect(asTold(t)).toBe(t);
	});
	it("renames a descriptor path in the message, the path and the destination", () => {
		const e = Object.assign(new Error("EISDIR /proc/self/fd/5/x"), { path: "/proc/self/fd/5/x", dest: "/proc/self/fd/5/y" });
		renamed(e, "/proc/self/fd/5", "/home/repo/.claude");
		expect(e.message).toBe("EISDIR /home/repo/.claude/x");
		expect(e.path).toBe("/home/repo/.claude/x");
		expect(e.dest).toBe("/home/repo/.claude/y");
		const odd = Object.assign(new Error("EISDIR /proc/self/fd/5/x"), { path: "/proc/self/fd/5/x" });
		renamed(odd, "/proc/self/fd/5", `/home/${PADDED}`);
		expect(odd.message).toBe(`EISDIR ${NOT_SHOWN}/x`);
		expect(odd.path).toBe(`/home/${PADDED}/x`);
		renamed("not an Error", "a", "b");
	});
});
