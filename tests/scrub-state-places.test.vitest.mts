/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-state-places.test.vitest.mts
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

/** A malformed record of a transfer back is named with its place. */

import { describe, it, expect, afterAll } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readScrubFile } from "../src/scrub/store.ts";
import { chain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const CHAIN = 'scrubs."scrub-1".chains[0]';

describe("a malformed record of a transfer back", () => {
	it.each<[string, Record<string, unknown>, string]>([
		["a retry list that is no list of ids", { retry: [1] }, "retry"],
		[
			"a returned node that is no text",
			{ movedOut: { "node-1": { originalNumber: 1, resolution: "returned", landedNode: 1 } } },
			"movedOut.node-1.landedNode"
		]
	])("%s is named", (_name, broken, place) => {
		const state = scrubFixture([chain()]);
		Object.assign(state.scrubs["scrub-1"]!.chains[0]!, broken);
		const path = join(restoreHarness().dir, "broken.json");
		writeFileSync(path, JSON.stringify(state));
		const reading = readScrubFile(path);
		expect(reading.status).toBe("corrupt");
		expect(reading.why).toBe(`malformed at ${CHAIN}.${place}`);
	});
});
