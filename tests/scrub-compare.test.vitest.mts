/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-compare.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** Comparing two reads of the same settings, row by row. */

import { describe, expect, it } from "vitest";
import { differences, sameKind, type Row } from "../src/scrub/compare.ts";

type Side = Record<string, unknown>;
const rows: Row<Side>[] = ["a", "b", "c", "d"].map((name) => ({ name, of: (side) => side[name], same: sameKind }));

describe("differences", () => {
	it("names what changed and, apart from it, what either side couldn't read", () => {
		const unread = { why: "limit" as const };
		const found = differences<Side>({ a: 1, b: null, c: 1, d: { unread } }, { a: 1, b: 2, d: 1 }, rows);
		expect(found).toEqual({ changed: ["b"], unread: [{ name: "c" }, { name: "d", why: unread }] });
		expect(differences<Side>({}, { a: 1 }, rows.slice(0, 1))).toEqual({ changed: [], unread: [{ name: "a" }] });
		// A value with its own `unread` field is a value, not a failed read.
		const own = { unread: { forks: "hit the walk cap" } };
		expect(differences<Side>({ a: own }, { a: 1 }, rows.slice(0, 1))).toEqual({ changed: ["a"], unread: [] });
	});
});
