/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/config-file-errors.test.vitest.mts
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

/** The broker config and any JSON file read through readJsonFile: a problem is the code or the line. Every value here is made up. */

import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { readJsonFile } from "../src/core/json-file.ts";

const ROOT = join(process.cwd(), "tmp", "config-file-errors");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const VALUE = "ghp_MADEUPVALUE12345";
const write = (name: string, text: string): string => {
	const p = join(ROOT, name);
	writeFileSync(p, text);
	return p;
};
const message = (fn: () => unknown): string => {
	try {
		fn();
	} catch (err) {
		expect((err as Error).cause === undefined || !String((err as Error).cause).includes("MADEUP")).toBe(true);
		return (err as Error).message;
	}
	return "";
};

describe("loadConfig: a config that doesn't parse", () => {
	it("names the file and the line of an unquoted value", () => {
		const p = write("a.json", `{\n  "listen": "agents:/x",\n  "owners": ${VALUE}\n}\n`);
		const m = message(() => loadConfig(p));
		expect(m).toBe(`config: cannot read/parse ${p}: not valid JSON (line 3)`);
	});
	it("names the file and the line of a missing comma", () => {
		const p = write("b.json", `{\n  "a": "${VALUE}"\n  "b": 1\n}\n`);
		expect(message(() => loadConfig(p))).toBe(`config: cannot read/parse ${p}: not valid JSON (line 3)`);
	});
	it("names the code of a file that isn't there", () => {
		const p = join(ROOT, "missing.json");
		expect(message(() => loadConfig(p))).toBe(`config: cannot read/parse ${p}: ENOENT`);
	});
});

describe("readJsonFile", () => {
	it("returns the parsed value", () => {
		expect(readJsonFile(write("c.json", '{"a":1}'))).toEqual({ a: 1 });
	});
	it("says only the code or the line", () => {
		expect(message(() => readJsonFile(write("d.json", `{ "a": ${VALUE} }`)))).toBe("not valid JSON (line 1)");
		expect(message(() => readJsonFile(join(ROOT, "none.json")))).toBe("ENOENT");
		expect(message(() => readJsonFile("/x", () => `{ "a":`))).toBe("not valid JSON");
	});
});
