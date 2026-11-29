/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/node-dist.test.vitest.mts
 *	@Date: 2026-11-24T04:18:16+00:00 (1795493896)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:25-08:00 (1795935265)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, it, expect } from "vitest";
import { distBinMember, distTarballName, expectedSha, latestLts, sha256Hex, verifyExtracted, verifyTarball } from "../src/cli/node-dist.ts";

const SUMS = `d41d8cd98f00b204e9800998ecf8427e  node-v24.11.0-linux-arm64.tar.xz
5f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f80  node-v24.11.0-linux-x64.tar.xz
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  node-v24.11.0-win-x64.zip
bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb  node-v24.11.0.tar.xz
`;

describe("latestLts", () => {
	it("takes the first entry with lts set and validates its shape", () => {
		expect(
			latestLts([
				{ version: "v25.0.0", lts: false },
				{ version: "v24.11.0", lts: "jod" },
				{ version: "v22.0.0", lts: true }
			])
		).toBe("v24.11.0");
	});

	it("refuses a non-list, an LTS-less index, and a malformed version", () => {
		expect(() => latestLts({ version: "v24.11.0" })).toThrow(/index.json is not a list/);
		expect(() => latestLts([{ version: "v25.0.0", lts: false }])).toThrow(/no LTS release/);
		expect(() => latestLts([{ version: "24.11.0", lts: true }])).toThrow(/malformed version "24\.11\.0"/);
		expect(() => latestLts([{ version: "v24", lts: true }])).toThrow(/malformed version/);
	});
});

describe("distBinMember", () => {
	it("is the tarball name without .tar.xz, then bin/node", () => {
		expect(distBinMember("node-v26.13.1-linux-x64.tar.xz")).toBe("node-v26.13.1-linux-x64/bin/node");
		expect(distBinMember(distTarballName("v24.11.0", "arm64"))).toBe("node-v24.11.0-linux-arm64/bin/node");
	});

	it("refuses a name that is not a .tar.xz tarball", () => {
		expect(() => distBinMember("node-v24.11.0-linux-x64.zip")).toThrow(/not a \.tar\.xz tarball/);
	});
});

describe("distTarballName", () => {
	it("names the linux tarball for x64 and arm64, and refuses anything else", () => {
		expect(distTarballName("v24.11.0", "x64")).toBe("node-v24.11.0-linux-x64.tar.xz");
		expect(distTarballName("v24.11.0", "arm64")).toBe("node-v24.11.0-linux-arm64.tar.xz");
		expect(() => distTarballName("v24.11.0", "arm")).toThrow(/no build for arm/);
	});
});

describe("expectedSha", () => {
	it("finds the right arch's line in a multi-line SHASUMS body", () => {
		expect(expectedSha(SUMS, "node-v24.11.0-linux-x64.tar.xz")).toBe("5f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f80");
		expect(expectedSha(SUMS, "node-v24.11.0-linux-arm64.tar.xz")).toBe("d41d8cd98f00b204e9800998ecf8427e");
	});

	it("fails clearly when the artifact is not listed", () => {
		expect(() => expectedSha(SUMS, "node-v24.11.0-linux-ppc64le.tar.xz")).toThrow(/missing from SHASUMS256\.txt/);
	});
});

describe("verifyTarball / verifyExtracted", () => {
	const bytes = new TextEncoder().encode("tarball bytes");
	const good = sha256Hex(bytes);

	it("accepts the tarball when it hashes to the SHASUMS line", () => {
		expect(() => verifyTarball(bytes, good, "node-v24.11.0-linux-x64.tar.xz")).not.toThrow();
	});

	it("fails a checksum mismatch with both hashes and the unverified-binary verdict", () => {
		expect(() => verifyTarball(bytes, "deadbeef", "node-v24.11.0-linux-x64.tar.xz")).toThrow(
			`checksum mismatch for node-v24.11.0-linux-x64.tar.xz: expected deadbeef, got ${good} — not installing an unverified binary`
		);
	});

	it("fails an extracted file that does not match the tarball's own member", () => {
		expect(() => verifyExtracted(good, good, "bin/node")).not.toThrow();
		expect(() => verifyExtracted("swapped", good, "bin/node")).toThrow(
			`the extracted bin/node does not match the verified tarball (swapped != ${good}) — not installing it`
		);
	});
});
