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
 * What a command that doesn't know the stored names says about a broken secrets file (#400).
 */
import { describe, it, expect } from "vitest";
import { DEFAULT_SECRETS_ADVICE } from "../src/cli/secret-store.ts";

describe("the advice of a command without the list", () => {
	it("a command that doesn't know the list says so", () => {
		expect(DEFAULT_SECRETS_ADVICE).toBe("Restore it from a copy, or run the installer, which says what is missing.");
	});
});
