/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/secrets-advice.test.vitest.mts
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
 * What to do about a broken secrets file depends on the backend the config names and on which
 * needed credentials already have a `.cred` file (#400), and the commands that don't know the
 * list say so.
 */
import { describe, it, expect } from "vitest";
import { DEFAULT_SECRETS_ADVICE, secretsAdvice } from "../src/cli/secret-store.ts";

const DOESNT_USE =
	"This install doesn't use the file. Move it away and run the installer again; the encrypted credentials are still there.";

describe("secretsAdvice", () => {
	it("systemd-creds with every needed .cred: the file isn't used", () => {
		expect(secretsAdvice({ backend: "systemd-creds", reason: "not valid JSON", missing: [] })).toBe(DOESNT_USE);
	});

	it("the file backend, a file of zeros, every needed .cred there: the same", () => {
		expect(secretsAdvice({ backend: "file", reason: "only zeros", missing: [] })).toBe(DOESNT_USE);
	});

	it("the file backend with every needed .cred: restore it from a copy, or take the encrypted copies, which may be older", () => {
		expect(secretsAdvice({ backend: "file", reason: "not valid JSON", missing: [] })).toBe(
			"Restore it from a copy. Without one, move it away and run the installer again: it takes the encrypted copies, which may be older than the file."
		);
	});

	it("any backend with some .cred missing: names them", () => {
		for (const backend of ["file", "systemd-creds"] as const)
			expect(secretsAdvice({ backend, reason: "EACCES", missing: ["owner-read", "otp-seed"] })).toBe(
				"Restore it from a copy, or move it away and run the installer again with: owner-read, otp-seed."
			);
	});

	it("a command that doesn't know the list says so", () => {
		expect(DEFAULT_SECRETS_ADVICE).toBe("Restore it from a copy, or run the installer, which says what is missing.");
	});
});
