/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-stops-list.test.vitest.mts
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

/** The list of stops and the service's calls of it: the compiler refuses a place that isn't listed, this a listed one that isn't asked. */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STOPS } from "../src/scrub/stops.ts";

const source = (file: string): string => readFileSync(join(process.cwd(), file), "utf8");

const LISTED = Object.entries(STOPS).flatMap(([fact, { entries }]) => entries.map((entry): [string, string] => [fact, entry]));

describe("every listed stop is asked", () => {
	const service = source("src/scrub/service.ts");

	it.each(LISTED)("%s at %s", (fact, entry) => {
		expect(service).toMatch(new RegExp(`stopOf\\(\\s*"${fact}",\\s*"${entry}"\\s*\\)`));
	});

	it("has a place for each fact", () => {
		expect(Object.entries(STOPS).filter(([, row]) => row.entries.length === 0)).toEqual([]);
	});
});

describe("the list of stops", () => {
	it("puts no halt's reason into a text as it is", () => {
		expect(source("src/scrub/stops.ts")).not.toMatch(/\$\{[^}]*[Hh]alt!?\??\.reason\}/);
	});
});
