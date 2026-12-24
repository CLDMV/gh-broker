/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/secret-store.test.vitest.mts
 *	@Date: 2026-09-06T10:05:35-07:00 (1788714335)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:27-08:00 (1795935267)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
	existsSync: vi.fn(() => true),
	readFileSync: vi.fn(),
	writeFileSync: vi.fn(),
	statSync: vi.fn(() => ({ size: 8 })),
	rmSync: vi.fn(),
	chmodSync: vi.fn(),
	chownSync: vi.fn()
}));

import { readFileSync, existsSync, writeFileSync, rmSync } from "node:fs";
// Kept one name per line.
// prettier-ignore
import {
	readSecretsFile,
	removeSecretsFile,
	referencedCredNames,
	optionalCredNames,
} from "../src/cli/secret-store.ts";

const mockRead = vi.mocked(readFileSync);
const mockExists = vi.mocked(existsSync);
const mockWrite = vi.mocked(writeFileSync);
const mockRm = vi.mocked(rmSync);

describe("readSecretsFile", () => {
	beforeEach(() => mockRead.mockReset());

	it("keeps only non-empty string values (drops numbers/objects/empties)", () => {
		mockRead.mockReturnValue(JSON.stringify({ a: "tok", b: 123, c: "", d: { x: 1 }, e: "ok" }) as any);
		expect(readSecretsFile("/x")).toEqual({ a: "tok", e: "ok" });
	});

	it("returns {} when the file is absent", () => {
		mockRead.mockImplementationOnce(() => {
			throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
		});
		expect(readSecretsFile("/x")).toEqual({});
	});

	it("throws for a non-object or unparseable file", () => {
		mockRead.mockReturnValue("[1,2,3]" as any);
		expect(() => readSecretsFile("/x")).toThrow(/\/x exists but can't be used/);
		mockRead.mockReturnValue("not json" as any);
		expect(() => readSecretsFile("/x")).toThrow(/\/x exists but can't be used/);
	});
});

describe("removeSecretsFile", () => {
	beforeEach(() => {
		mockExists.mockReset().mockReturnValue(true);
		mockWrite.mockReset();
		mockRm.mockReset();
	});

	it("zero-overwrites then unlinks an existing file", () => {
		removeSecretsFile("/x/secrets.json");
		expect(mockWrite).toHaveBeenCalledTimes(1);
		const buf = mockWrite.mock.calls[0][1] as Buffer;
		expect(Buffer.isBuffer(buf)).toBe(true);
		expect(buf.every((b) => b === 0)).toBe(true);
		expect(mockRm).toHaveBeenCalledWith("/x/secrets.json", { force: true });
	});

	it("is a no-op when the file is absent", () => {
		mockExists.mockReturnValue(false);
		removeSecretsFile("/x/secrets.json");
		expect(mockWrite).not.toHaveBeenCalled();
		expect(mockRm).not.toHaveBeenCalled();
	});
});

describe("optionalCredNames", () => {
	it("lists the npm token and nothing required", () => {
		const cfg = {
			owners: { o: { read: "cred:a", write: "cred:b" } },
			app: { privateKey: "cred:k" },
			npm: { token: "cred:npm-token", scopes: ["@cldmv"] }
		};
		expect(optionalCredNames(cfg)).toEqual(["npm-token"]);
		expect(optionalCredNames({ owners: cfg.owners })).toEqual([]);
		expect(optionalCredNames({ npm: { token: "npm_inline" } })).toEqual([]);
		expect(
			optionalCredNames({ ...cfg, ghcr: { owners: { cldmv: { credential: "cred:cldmv-packages" }, x: { credential: "inline" } } } })
		).toEqual(["npm-token", "cldmv-packages"]);
	});

	it("rejects an unsafe cred name", () => {
		expect(() => optionalCredNames({ npm: { token: "cred:../x" } })).toThrow(/unsafe credential name/);
	});
});

describe("referencedCredNames", () => {
	it("collects distinct cred names from owners + app, ignoring non-cred refs", () => {
		const cfg = {
			owners: { o1: { read: "cred:a", write: "cred:b" }, o2: { read: "cred:a", write: "cred:c" } },
			app: { privateKey: "cred:k" }
		};
		expect(referencedCredNames(cfg).sort()).toEqual(["a", "b", "c", "k"]);
		expect(referencedCredNames({ owners: { o: { read: "plain-token", write: 5 } } })).toEqual([]);
	});

	it("includes the npm token ref", () => {
		const cfg = { owners: { o: { read: "cred:a", write: "cred:b" } }, npm: { token: "cred:npm-token", scopes: ["@cldmv"] } };
		expect(referencedCredNames(cfg).sort()).toEqual(["a", "b", "npm-token"]);
	});

	it("includes each ghcr owner's credential, so the installer prompts for it", () => {
		const cfg = {
			owners: { cldmv: { read: "cred:cldmv-read", write: "cred:cldmv-write" } },
			ghcr: { owners: { cldmv: { credential: "cred:cldmv-packages" } } }
		};
		expect(referencedCredNames(cfg).sort()).toEqual(["cldmv-packages", "cldmv-read", "cldmv-write"]);
		expect(() => referencedCredNames({ ghcr: { owners: { o: { credential: "cred:../x" } } } })).toThrow(/unsafe credential name/);
	});

	it("returns [] with no owners", () => {
		expect(referencedCredNames({})).toEqual([]);
	});

	it("rejects an unsafe cred name (path separator / traversal)", () => {
		expect(() => referencedCredNames({ owners: { o: { read: "cred:../x", write: "cred:ok" } } })).toThrow(/unsafe credential name/);
		expect(() => referencedCredNames({ owners: { o: { read: "cred:a/b", write: "cred:ok" } } })).toThrow(/unsafe credential name/);
	});
});

describe("referencedCredNames: otp seed (#143)", () => {
	it("includes the otp seed credential and validates its name", () => {
		expect(referencedCredNames({ otp: { seed: "cred:otp-seed" } })).toEqual(["otp-seed"]);
		expect(referencedCredNames({ otp: {} })).toEqual([]);
		expect(() => referencedCredNames({ otp: { seed: "cred:../x" } })).toThrow(/unsafe credential name/);
	});

	it("never treats the seed as an optional credential", () => {
		expect(optionalCredNames({ otp: { seed: "cred:otp-seed" } })).toEqual([]);
	});
});
