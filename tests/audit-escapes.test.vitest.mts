/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/audit-escapes.test.vitest.mts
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

/** The audit line writes the characters a terminal acts on as \uXXXX, and parses back to the same value. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { audit } from "../src/audit.ts";

const CASES: Array<[string, string]> = [
	["DEL", "\u007f"],
	["a C1 control", "\u009b"],
	["the last C1 control", "\u009f"],
	["an Arabic letter mark", "\u061c"],
	["a zero-width space", "\u200b"],
	["a left-to-right mark", "\u200e"],
	["a right-to-left mark", "\u200f"],
	["a line separator", "\u2028"],
	["a paragraph separator", "\u2029"],
	["a bidirectional embedding", "\u202a"],
	["a bidirectional override", "\u202e"],
	["a word joiner", "\u2060"],
	["an invisible format character", "\u206f"],
	["a byte order mark", "\ufeff"]
];

const emitted = (entry: Parameters<typeof audit>[0]): string => {
	const spy = vi.spyOn(console, "log").mockImplementation(() => {});
	audit(entry);
	return spy.mock.calls[0]![0] as string;
};
const hex = (c: string): string => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;

describe("audit: characters a terminal acts on", () => {
	afterEach(() => vi.restoreAllMocks());

	for (const [name, c] of CASES) {
		it(`writes ${name} as an escape in a value, and parses back`, () => {
			const entry = { tool: "t", decision: "deny", detail: `a${c}b` } as const;
			const line = emitted(entry);
			expect(line).not.toContain(c);
			expect(line).toContain(`a${hex(c)}b`);
			expect(JSON.parse(line).detail).toBe(`a${c}b`);
		});
		it(`writes ${name} as an escape in a nested value, and parses back`, () => {
			const entry = { tool: "t", decision: "deny", detail: "x", extra: { list: [{ name: `n${c}` }] } } as never;
			const line = emitted(entry);
			expect(line).not.toContain(c);
			expect(line).toContain(`n${hex(c)}`);
			expect(JSON.parse(line).extra.list[0].name).toBe(`n${c}`);
		});
	}

	it("leaves plain non-ASCII letters, and the escapes JSON already writes, as they are", () => {
		const line = emitted({ tool: "t", decision: "deny", detail: "ünïcode 日本語 \n\u001b" });
		expect(line).toContain("ünïcode 日本語");
		expect(line).toContain("\\n\\u001b");
		expect(JSON.parse(line).detail).toBe("ünïcode 日本語 \n\u001b");
	});
	it("leaves an entry without such characters exactly as JSON.stringify writes it", () => {
		const line = emitted({ tool: "get_me", decision: "forward", ok: true });
		expect(line).toBe(JSON.stringify(JSON.parse(line)));
	});
});
