/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settle-move.test.vitest.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The rules that moved into `settle.ts` answer as the code they replaced did. */

import { describe, it, expect } from "vitest";
import { byPerson, waivableByPerson, waiveRefusal } from "../src/scrub/settle.ts";
import type { ChainRecord, RestoreFailure } from "../src/scrub/types.ts";
import { chain, iso, T0 } from "./helpers/scrub-restore-harness.mts";

const fail = (item: string, status: number, kind?: RestoreFailure["kind"]): RestoreFailure => ({
	item,
	status,
	at: iso(T0),
	...(kind ? { kind } : {})
});

/** The form `skippable` had. */
const skippableWas = (c: ChainRecord): boolean =>
	Object.entries(c.restoreFailures).some(([kind, list]) =>
		list.some((f) => !(c.waivedItems[kind] ?? []).some((w) => w.item === f.item) && waiveRefusal(c, kind, f.item, "agent") === undefined)
	);

const CASES: Array<[string, Partial<ChainRecord>]> = [
	["nothing failed", {}],
	["a 404", { restoreFailures: { teams: [fail("t", 404)] } }],
	["a 422 after a 403", { restoreFailures: { teams: [fail("t", 403), fail("t", 422)] } }],
	["a 403", { restoreFailures: { teams: [fail("t", 403)] } }],
	["a failed read", { restoreFailures: { teams: [fail("t", 404, "read")] } }],
	["a waived 404", { restoreFailures: { teams: [fail("t", 404)] }, waivedItems: { teams: [{ item: "t", reason: "r" }] } }],
	["org secret access", { restoreFailures: { secret_access: [fail("s", 404)] } }],
	["actions that stayed on", { restoreFailures: { actions: [fail("actions", 404), fail("actions:off", 404)] } }],
	["only a restored environment", { restoreKinds: { environments: ["prod"] } }]
];

describe("the agent's waivable items", () => {
	it.each(CASES)("answer as skippable did: %s", (_name, over) => {
		const c = chain({ restoreFailures: {}, waivedItems: {}, restoreKinds: {}, ...over });
		expect(!waivableByPerson(c, "agent").next().done).toBe(skippableWas(c));
	});

	it("reads no environment once an earlier item answers, though its snapshot can't be read", () => {
		const c = chain({
			restoreFailures: { teams: [fail("t", 404)], environments: [fail("prod", 404)] },
			snapshot: { takenAt: iso(T0), kinds: { environments: 7 }, issueState: {} }
		});
		expect(!waivableByPerson(c, "agent").next().done).toBe(true);
	});
});

describe("byPerson", () => {
	it.each([["root"], ["agent"], [undefined]])("answers as the comparison with root did for %s", (by) => {
		expect(byPerson(by === undefined ? {} : { by })).toBe(by === "root");
	});
});
