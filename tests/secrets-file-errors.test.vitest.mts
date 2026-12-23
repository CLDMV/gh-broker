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
 * line.
 * Every value here is made up.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => ({ ...(await importOriginal<typeof import("node:fs")>()), readFileSync: vi.fn() }));

import { readFileSync } from "node:fs";
import { loadSecretStore } from "../src/secrets.ts";
import { readOperatorConfig } from "../src/cli/config-merge.ts";
import { parseArgs } from "../src/cli/install-args.ts";
import { referencedCredNames } from "../src/cli/secret-store.ts";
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
		it(`names the file and the line (${name})`, () => {
			mockRead.mockReturnValue(text as never);
			let message = "";
			try {
				loadSecretStore(config());
			} catch (err) {
				message = (err as Error).message;
				expect(String((err as Error).cause)).not.toContain("MADEUP");
			}
			expect(message).toContain(`cannot read/parse secrets file ${SECRETS}: not valid JSON`);
			expect(message).not.toContain("MADEUP");
			expect(message).not.toContain("ghp_");
			expect(message).not.toContain("..."); // no context of the parse error
			if (line !== undefined) expect(message).toContain(`(line ${line})`);
		});
	}

	it("gives the code of a file that can't be read, not its message", () => {
		// Once: a read that fails for every caller would also fail the test runner's own reads.
		mockRead.mockImplementationOnce(() => {
			throw Object.assign(new Error(`EACCES: permission denied, open '${SECRETS}' ${VALUE}`), { code: "EACCES" });
		});
		let message = "";
		try {
			loadSecretStore(config());
		} catch (err) {
			message = (err as Error).message;
		}
		expect(message).toBe(`secrets: cannot read/parse secrets file ${SECRETS}: EACCES`);
	});
});

describe("loadSecretStore: a ref that is not a cred: name", () => {
	beforeEach(() => mockRead.mockReset());
	const refs: Array<[string, Record<string, unknown>, string]> = [
		["an owner's read ref", { owners: { cldmv: { read: VALUE, write: "cred:w" } } }, 'owner "cldmv" read ref must be "cred:<name>"'],
		["an owner's write ref", { owners: { cldmv: { read: "cred:r", write: VALUE } } }, 'owner "cldmv" write ref must be "cred:<name>"'],
		["the app key", { app: { privateKey: VALUE } }, 'config.app.privateKey must be a "cred:<name>" ref'],
		["the npm token", { npm: { token: VALUE } }, 'config.npm.token must be a "cred:<name>" ref'],
		["the otp seed", { otp: { seed: VALUE } }, 'bad credential ref in config.otp.seed, must be "cred:<name>"'],
		[
			"the scrub credential",
			{ scrub: { credential: VALUE, otpSeed: "cred:s" } },
			'bad credential ref in config.scrub.credential, must be "cred:<name>"'
		],
		[
			"the scrub seed",
			{ scrub: { credential: "cred:c", otpSeed: VALUE } },
			'bad credential ref in config.scrub.otpSeed, must be "cred:<name>"'
		],
		[
			"a ghcr credential",
			{
				ghcr: {
					dropDir: "/srv/x",
					protectReleaseTags: true,
					maxArchiveBytes: 1,
					owners: { o: { username: "u", credential: VALUE, images: ["i"] } }
				}
			},
			'bad credential ref in config.ghcr, must be "cred:<name>"'
		],
		[
			"an owner's read name with a slash",
			{ owners: { cldmv: { read: "cred:a/b", write: "cred:w" } } },
			"unsafe credential name in owners.cldmv.read"
		],
		["the otp seed name with a slash", { otp: { seed: "cred:a/b" } }, "unsafe credential name in config.otp.seed"]
	];
	for (const [name, over, text] of refs) {
		it(`names the entry (${name})`, () => {
			mockRead.mockReturnValue(JSON.stringify({ r: "x", w: "y", s: "z", c: "z", "cldmv-read": "x", "cldmv-write": "y" }) as never);
			let message = "";
			try {
				loadSecretStore({ ...config(), ...over });
			} catch (err) {
				message = (err as Error).message;
			}
			expect(message).toContain(text);
			expect(message).not.toContain("MADEUP");
		});
	}
});

describe("readOperatorConfig: a --config file that doesn't parse", () => {
	for (const [name, text, line] of CASES) {
		it(`names the file and the line (${name})`, () => {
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
	it("is left out when the context is in the text twice", () => {
		const err = new SyntaxError(`Unexpected token 'g', ..."abcdefghijgklmnopqrst"... is not valid JSON`);
		expect(errorLine("abcdefghijgklmnopqrst\nabcdefghijgklmnopqrst", err)).toBeUndefined();
		expect(errorLine("xx\nabcdefghijgklmnopqrst", err)).toBe(2);
	});
	it("names only a code for a read error", () => {
		expect(readProblem(Object.assign(new Error("x"), { code: "ENOENT" }))).toBe("ENOENT");
		expect(readProblem(new Error("ENOENT: no such file"))).toBe("ENOENT");
		expect(readProblem(new Error(`x ${VALUE}`))).toBe("could not be read");
		expect(readProblem(new Error("OOPS: x"))).toBe("could not be read");
		expect(readProblem(Object.assign(new Error("x"), { code: "not a code" }))).toBe("could not be read");
		expect(readProblem(null)).toBe("could not be read");
	});
});

describe("referencedCredNames: a name that is not safe", () => {
	it("names the entry", () => {
		expect(() => referencedCredNames({ owners: { cldmv: { read: "cred:a/b", write: "cred:w" } } } as never)).toThrow(
			"gh-broker: unsafe credential name in owners.cldmv.read"
		);
		expect(() => referencedCredNames({ scrub: { credential: "cred:../x", otpSeed: "cred:s" } } as never)).toThrow("in scrub.credential");
	});
});

describe("install options with a name that is not safe", () => {
	it("--secret names the option, not the text", () => {
		expect(() => parseArgs(["--secret", "MADE+UP/SEED=="])).toThrow("unsafe credential name in --secret");
		try {
			parseArgs(["--secret", "MADE+UP/SEED=="]);
		} catch (err) {
			expect((err as Error).message).not.toContain("MADE");
		}
	});
	it("--app-private-key names the option, not the text", () => {
		let message = "";
		try {
			parseArgs(["--app-id", "1", "--app-private-key", "MADE+UP/KEY"]);
		} catch (err) {
			message = (err as Error).message;
		}
		expect(message).toContain("unsafe credential name in --app-private-key");
		expect(message).not.toContain("MADE");
	});
});
