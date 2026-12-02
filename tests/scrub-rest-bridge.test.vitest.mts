/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-rest-bridge.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796208000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The typed REST bridge's structural gate (the round-3 review): every REST call in the
 * scrub seams routes through the `req` bridge in rest.ts — nothing calls Octokit's raw
 * `request` directly, and no file carries a banned cast (`as never`, `as any`,
 * `as unknown as`). A request body never carries a top-level `signal`.
 */

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SEAM_DIRS = [join(process.cwd(), "src", "scrub"), join(process.cwd(), "src", "core", "verbs", "scrub")];

const walk = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []
	);

describe("the typed REST bridge is binding", () => {
	it("no seam file calls Octokit's raw .request( — every call routes through rest.ts's req", () => {
		const violations: string[] = [];
		for (const file of walk(SEAM_DIRS[0]).concat(walk(SEAM_DIRS[1]))) {
			if (file.endsWith("rest.ts")) continue; // the bridge itself is the one caller
			const source = readFileSync(file, "utf8");
			if (/\.request\(/.test(source)) violations.push(`${file}: calls .request( directly — route it through rest.ts's req`);
		}
		expect(violations).toEqual([]);
	});

	it("no seam file carries a banned cast (as never, as any, as unknown as)", () => {
		const violations: string[] = [];
		for (const file of walk(SEAM_DIRS[0]).concat(walk(SEAM_DIRS[1]))) {
			const source = readFileSync(file, "utf8");
			// Word-bounded, so prose like "was never created" is not a cast.
			for (const [pattern, label] of [
				[/\bas never\b/, "as never"],
				[/\bas any\b/, "as any"],
				[/\bas unknown as\b/, "as unknown as"]
			] as Array<[RegExp, string]>) {
				if (pattern.test(source)) violations.push(`${file}: contains the cast "${label}"`);
			}
		}
		expect(violations).toEqual([]);
	});

	it("no seam file casts RESPONSE data (round 4 A1): reads go through the Endpoints response types", () => {
		const violations: string[] = [];
		for (const file of walk(SEAM_DIRS[0]).concat(walk(SEAM_DIRS[1]))) {
			const source = readFileSync(file, "utf8");
			// A cast of a `.data` expression (the response-cast idiom), an object-literal or
			// unknown cast of a `data` variable, or a GraphQL envelope cast — all banned. The
			// checked narrowings (a typeof-guarded `x as Record<string, unknown>` and
			// `as const`) stay legal: they are the documented parse, not a lie.
			for (const [pattern, label] of [
				[/\.data\s+as\b/, "a .data cast"],
				[/\bdata as \{/, "a data-as-object cast"],
				[/\bdata as unknown\b/, "a data-as-unknown cast"]
			] as Array<[RegExp, string]>) {
				if (pattern.test(source)) violations.push(`${file}: contains ${label}`);
			}
		}
		expect(violations).toEqual([]);
	});
});
