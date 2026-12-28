/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-switching-parse.test.vitest.mts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A state file with a note of a switch on and a failure that could not be read (#482) loads in the parser of #396,
 * and a note of another shape is refused with its place.
 */

import { describe, it, expect, afterAll } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readScrubFile } from "../src/scrub/store.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

/** Reads a state file whose one chain has `over` written over it. */
function read(over: Record<string, unknown>) {
	const { dir } = restoreHarness();
	const path = join(dir, "written.json");
	writeFileSync(path, JSON.stringify(scrubFixture([{ ...chain(), ...over }])));
	return readScrubFile(path);
}

describe("a state file with what #482 writes", () => {
	it("loads with the note and the failure's kind", () => {
		const restoreFailures = { labels: [{ item: "bug", status: 500, kind: "read" }] };
		const reading = read({ switching: { actions: iso(T0) }, restoreFailures });
		expect(reading.status).toBe("ok");
		expect(reading.state.scrubs["scrub-1"]!.chains[0]).toMatchObject({ switching: { actions: iso(T0) }, restoreFailures });
	});

	it.each([true, "now", {}, { actions: "soon" }])("is refused with its place for the note %j", (switching) => {
		expect(read({ switching })).toMatchObject({ status: "corrupt", why: 'malformed at scrubs."scrub-1".chains[0].switching' });
	});
});
