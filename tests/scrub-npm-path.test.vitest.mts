/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-npm-path.test.vitest.mts
 *	@Date: 2026-12-07T00:00:00-08:00 (1796630400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-07T00:00:00-08:00 (1796630400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, it, expect } from "vitest";
import { npmRegistryPath } from "../src/core/verbs/scrub/npm-path.ts";

describe("npmRegistryPath — a package name as one registry path segment", () => {
	it("keeps a scoped name's @ literal and encodes its slash", () => {
		expect(npmRegistryPath("@cldmv/fix-headers")).toBe("@cldmv%2Ffix-headers");
	});

	it("encodes every slash, so a name can't add a path segment", () => {
		expect(npmRegistryPath("@scope/a/b")).toBe("@scope%2Fa%2Fb");
		expect(npmRegistryPath("a/b")).toBe("a%2Fb");
	});

	it("treats an @ past the first character as part of an unscoped name", () => {
		expect(npmRegistryPath("name@1")).toBe("name%401");
	});

	it("leaves a plain unscoped name as is", () => {
		expect(npmRegistryPath("left-pad")).toBe("left-pad");
	});
});
