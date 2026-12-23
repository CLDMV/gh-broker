/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/secrets-file-errors.test.vitest.mts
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
 * A secrets file that doesn't parse is reported by its path and, where it can be worked out, its
 * line. No part of what the file holds is repeated: not Node's quoted context, not a value.
 * Every value here is made up.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => ({ ...(await importOriginal<typeof import("node:fs")>()), readFileSync: vi.fn() }));

import { readFileSync } from "node:fs";
import { loadSecretStore } from "../src/secrets.ts";
import { readOperatorConfig } from "../src/cli/config-merge.ts";
import { errorLine, jsonProblem, readProblem } from "../src/core/json-file.ts";

const mockRead = vi.mocked(readFileSync);
const SECRETS = "/x/secrets.json";
const VALUE = "ghp_MADEUPVALUE12345";
const config = (): any => ({
	listen: "unix:/x",
	upstream: "https://x",
	tools: [],
	owners: { cldmv: { read: "cred:cldmv-read", write: "cred:cldmv-write" } },
	secrets: { provider: "file", path: SECRETS }
});

/** The file's text and the line the mistake is on. */
const CASES: Array<[string, string, number | undefined]> = [
	["an unquoted value", `{\n  "cldmv-read": "x",\n  "cldmv-write": ${VALUE}\n}\n`, 3],
	["an unquoted value near the start", `{ "a": ${VALUE} }`, 1],
	["a missing comma", `{\n  "cldmv-read": "${VALUE}"\n  "cldmv-write": "y"\n}\n`, 3],
	["a cut-off file", `{\n  "cldmv-read": "x",\n  "cldmv-write": "${VALUE}`, 3],
	["single quotes", `{\n  'cldmv-read': '${VALUE}'\n}`, 2],
	["only a token", VALUE, 1]
];

describe("loadSecretStore: a secrets file that doesn't parse", () => {
	beforeEach(() => mockRead.mockReset());

	for (const [name, text, line] of CASES) {
		it(`names the file and keeps the value out (${name})`, () => {
			mockRead.mockReturnValue(text as never);
			let message = "";
			try {
				loadSecretStore(config());
			} catch (err) {
				message = (err as Error).message;
				expect((err as Error).cause).toBeUndefined();
			}
			expect(message).toContain(`cannot read/parse secrets file ${SECRETS}: not valid JSON`);
			expect(message).not.toContain("MADEUP");
			expect(message).not.toContain("ghp_");
			expect(message).not.toContain("..."); // Node's quoted context
			if (line !== undefined) expect(message).toContain(`(line ${line})`);
		});
	}

	it("gives the code of a file that can't be read, not its message", () => {
		mockRead.mockImplementation(() => {
			throw Object.assign(new Error(`EACCES: permission denied, open '${SECRETS}' ${VALUE}`), { code: "EACCES" });
		});
		expect(() => loadSecretStore(config())).toThrow(`cannot read/parse secrets file ${SECRETS}: EACCES`);
		try {
			loadSecretStore(config());
		} catch (err) {
			expect((err as Error).message).not.toContain("MADEUP");
		}
	});
});

describe("readOperatorConfig: a --config file that doesn't parse", () => {
	for (const [name, text, line] of CASES) {
		it(`names the file and keeps the content out (${name})`, () => {
			let message = "";
			try {
				readOperatorConfig("/c.json", () => text);
			} catch (err) {
				message = (err as Error).message;
			}
			expect(message).toContain("--config: cannot read/parse /c.json: not valid JSON");
			expect(message).not.toContain("MADEUP");
			if (line !== undefined) expect(message).toContain(`(line ${line})`);
		});
	}
});

describe("the line of a parse error", () => {
	for (const [name, text, line] of CASES) {
		it(`is found for ${name}`, () => {
			try {
				JSON.parse(text);
			} catch (err) {
				expect(errorLine(text, err)).toBe(line);
				expect(jsonProblem(text, err)).toBe(line === undefined ? "not valid JSON" : `not valid JSON (line ${line})`);
			}
		});
	}
	it("is left out when nothing says where", () => {
		expect(errorLine("{}", new SyntaxError("something else"))).toBeUndefined();
		expect(errorLine("{}", "not an error")).toBeUndefined();
	});
	it("is left out when the quoted context isn't in the text", () => {
		expect(errorLine("{}", new SyntaxError(`Unexpected token 'g', ..."elsewhere text"... is not valid JSON`))).toBeUndefined();
	});
	it("names only a code for a read error", () => {
		expect(readProblem(Object.assign(new Error("x"), { code: "ENOENT" }))).toBe("ENOENT");
		expect(readProblem(new Error("ENOENT: no such file"))).toBe("ENOENT");
		expect(readProblem(new Error(`x ${VALUE}`))).toBe("could not be read");
		expect(readProblem(Object.assign(new Error("x"), { code: "not a code" }))).toBe("could not be read");
		expect(readProblem(null)).toBe("could not be read");
	});
});
