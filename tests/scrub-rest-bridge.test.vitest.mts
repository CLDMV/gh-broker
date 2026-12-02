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

	/** The allowlist for the round-5 gate: every entry names its pattern and the reason it
	 * is not a type lie. Anything else matching the cast shape fails. */
	const ALLOWED = [
		{
			pattern: /\bas const\b/,
			reason: "a literal widening — no type claim at all"
		},
		{
			pattern: /\b(typeof|Array\.isArray)\b/,
			reason: "the checked narrowing: the typeof/Array.isArray guard and the cast sit on the same line"
		},
		{
			pattern: /the checked narrowing \(typeof/,
			reason: "the documented checked narrowing: the typeof guard sits on the line above, named in the comment"
		},
		{
			pattern: /\bas Endpoints\b/,
			reason:
				"the bridge's generic spread narrowing: TS cannot prove a spread of a generic params type still satisfies it (documented at each site)"
		},
		{
			pattern: /\(\w+ as \{ status\?: number \}\)/,
			reason: "the Octokit error-status narrowing: only `status` is read, and only to compare it"
		},
		{
			pattern:
				/\bas (string|number|boolean|string\[\]|unknown\[\]|number\[\]|ChainPhase|ChainRecord|SessionRecord|DestructionSet|ScrubRecord|HoldingMarker|ChainArchive|ScrubState|ReservationKind|ReservationCommon|ScrubReservation)/,
			reason:
				"the store parsers' validated narrowing (src/scrub/types.ts only): each value was type-checked by the parse's guard above, and a malformed entry rejects the whole file",
			file: /types\.ts$/
		}
	] as Array<{ pattern: RegExp; reason: string; file?: RegExp }>;

	it("no seam file carries a type cast beyond the allowlist (round 5 item 3)", () => {
		const violations: string[] = [];
		for (const file of walk(SEAM_DIRS[0]).concat(walk(SEAM_DIRS[1]))) {
			const source = readFileSync(file, "utf8");
			for (const line of source.split("\n")) {
				// The cast shape: `as <Type>`, `as {`, `as unknown`, `as never`, `as any` —
				// prose ("as adopted", "as well") never matches, because a type name starts
				// uppercase or is one of the named type keywords.
				if (!/\bas\s+([A-Z]|\{|unknown|never|any|string|number)\b/.test(line)) continue;
				const allowed = ALLOWED.some((entry) => {
					if (entry.file && !entry.file.test(file)) return false;
					return entry.pattern.test(line);
				});
				if (!allowed) violations.push(`${file}: ${line.trim().slice(0, 100)} — not in the cast allowlist`);
			}
		}
		expect(violations).toEqual([]);
	});
});
