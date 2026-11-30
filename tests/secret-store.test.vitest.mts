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

import { readFileSync, existsSync, writeFileSync, rmSync, chmodSync, chownSync } from "node:fs";
import {
	writeSecretsFile,
	readSecretsFile,
	removeSecretsFile,
	referencedCredNames,
	optionalCredNames,
	detectSecretsProvider
} from "../src/cli/secret-store.ts";

const mockRead = vi.mocked(readFileSync);
const mockExists = vi.mocked(existsSync);
const mockWrite = vi.mocked(writeFileSync);
const mockRm = vi.mocked(rmSync);

describe("writeSecretsFile", () => {
	beforeEach(() => {
		vi.mocked(writeFileSync).mockReset();
		vi.mocked(chmodSync).mockReset();
		vi.mocked(chownSync).mockReset();
	});

	it("writes tab-indented JSON at 0640 and chowns to root:<gid> when a gid is given", () => {
		writeSecretsFile("/etc/s.json", { a: "tok" }, { gid: 42 });
		expect(writeFileSync).toHaveBeenCalledWith("/etc/s.json", '{\n\t"a": "tok"\n}\n', { mode: 0o640 });
		expect(chmodSync).toHaveBeenCalledWith("/etc/s.json", 0o640);
		expect(chownSync).toHaveBeenCalledWith("/etc/s.json", 0, 42);
	});

	it("honours a custom uid/mode, and skips chown without a gid (including no options at all)", () => {
		writeSecretsFile("/etc/s.json", {}, { uid: 7, gid: 9, mode: 0o600 });
		expect(chmodSync).toHaveBeenCalledWith("/etc/s.json", 0o600);
		expect(chownSync).toHaveBeenCalledWith("/etc/s.json", 7, 9);
		vi.mocked(chownSync).mockClear();
		writeSecretsFile("/etc/s.json", {});
		expect(chownSync).not.toHaveBeenCalled();
	});
});

describe("readSecretsFile", () => {
	beforeEach(() => mockRead.mockReset());

	it("keeps only non-empty string values (drops numbers/objects/empties)", () => {
		mockRead.mockReturnValue(JSON.stringify({ a: "tok", b: 123, c: "", d: { x: 1 }, e: "ok" }) as any);
		expect(readSecretsFile("/x")).toEqual({ a: "tok", e: "ok" });
	});

	it("returns {} when the file is absent", () => {
		mockExists.mockReturnValueOnce(false);
		expect(readSecretsFile("/x")).toEqual({});
		expect(mockRead).not.toHaveBeenCalled();
	});

	it("returns {} for a non-object or unparseable file", () => {
		mockRead.mockReturnValue("[1,2,3]" as any);
		expect(readSecretsFile("/x")).toEqual({});
		mockRead.mockReturnValue("not json" as any);
		expect(readSecretsFile("/x")).toEqual({});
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

describe("detectSecretsProvider", () => {
	it("trusts the provider recorded in the deployed config, whatever is on disk", () => {
		expect(detectSecretsProvider({ configured: "file", credNames: ["a"], fileTokenNames: [] })).toBe("file");
		expect(detectSecretsProvider({ configured: "systemd-creds", credNames: [], fileTokenNames: ["a"] })).toBe("systemd-creds");
	});

	it("ignores an unrecognised configured value and falls back to what is on disk", () => {
		expect(detectSecretsProvider({ configured: "vault", credNames: ["a"] })).toBe("systemd-creds");
		expect(detectSecretsProvider({ configured: 42, fileTokenNames: ["a"] })).toBe("file");
	});

	it("infers systemd-creds from encrypted .cred files when nothing is recorded", () => {
		expect(detectSecretsProvider({ credNames: ["cldmv-read", "cldmv-write"] })).toBe("systemd-creds");
	});

	it("infers file from tokens in the secrets file when nothing is recorded", () => {
		expect(detectSecretsProvider({ fileTokenNames: ["cldmv-read"] })).toBe("file");
	});

	it("returns undefined on a first install, so the installer asks", () => {
		expect(detectSecretsProvider({})).toBeUndefined();
		expect(detectSecretsProvider()).toBeUndefined();
		expect(detectSecretsProvider({ credNames: [], fileTokenNames: [] })).toBeUndefined();
	});

	it("returns undefined when both backends hold credentials and nothing is recorded (ambiguous)", () => {
		expect(detectSecretsProvider({ credNames: ["a"], fileTokenNames: ["a"] })).toBeUndefined();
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
