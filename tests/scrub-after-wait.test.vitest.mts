/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-after-wait.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The second check of a save after a wait on GitHub or npm (#386), for every action of the table: a stage another
 * action moved on meanwhile, or a delete recorded where that refuses the action, changes nothing. A save that records
 * what GitHub already did is not refused.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { afterWait } from "../src/scrub/service.ts";
import { ACTIONS, type AfterWaitName } from "../src/scrub/phases.ts";
import type { ChainPhase, ChainRecord } from "../src/scrub/types.ts";
import { PHASES, PHASE_LIST } from "./helpers/scrub-phase-matrix.mts";

/** Every save; the three after the table's actions have no stage of their own. */
const NAMES = [...Object.keys(PHASES), "reserve", "open", "batch_draw"] as AfterWaitName[];
const DELETE_REFUSES = ["settings_snapshot", "abort"];

const chain = (phase: ChainPhase, deleted = false): ChainRecord =>
	({
		oldName: "example-org/repo",
		phase,
		snapshot: { takenAt: "2026-12-01T12:00:00.000Z" },
		delete: { attempted: deleted ? "2026-12-01T12:00:30.000Z" : null, confirmed: null }
	}) as unknown as ChainRecord;
/** The stages the check lets the save run in: the action's own, and every stage for the flows outside the table. */
const runsIn = (name: AfterWaitName): ChainPhase[] => PHASES[name] ?? PHASE_LIST;

describe("the saves after a wait", () => {
	it("has a row for every action of the table", () => {
		expect(Object.keys(PHASES).sort()).toEqual(Object.keys(ACTIONS).sort());
	});

	describe.each(NAMES)("%s", (name) => {
		it("saves nothing once the stage moved on, and nothing over a recorded delete where one refuses it", () => {
			for (const phase of PHASE_LIST) {
				const before = chain(phase);
				const save = () => afterWait(name, before, { ...before });
				if (runsIn(name).includes(phase) && !(name === "settings_snapshot" && phase === "open")) expect(save, phase).not.toThrow();
				else expect(save, phase).toThrow(/nothing was changed, and /);
			}
			const landed = chain(runsIn(name)[0]!, true);
			const save = () => afterWait(name, landed, { ...landed });
			if (DELETE_REFUSES.includes(name)) expect(save).toThrow(/a delete is already recorded/);
			else expect(save).not.toThrow();
		});

		it("does not refuse the record of what GitHub already did", () => {
			for (const phase of PHASE_LIST) {
				const before = chain(phase, true);
				expect(() => afterWait(name, before, { ...before }, { record: true }), phase).not.toThrow();
			}
		});
	});

	it("is the only way the service writes a changed chain", () => {
		const source = readFileSync(new URL("../src/scrub/service.ts", import.meta.url), "utf8");
		expect(source.match(/this\.store\.write\(/g)).toHaveLength(1);
	});
});
