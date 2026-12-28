/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-action-table.test.vitest.mts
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
 * The action table (#386, step 1): every action's phases are written down once. The expected
 * phases, budgets and words are spelled out in the matrix helper, not read from the table, so a
 * change to either side shows.
 */

import { describe, it, expect } from "vitest";
import { ACTIONS, PHASE_ORDER, dispatchRefusal, phaseAllowed, phaseRefusal } from "../src/scrub/phases.ts";
import { SCRUB_ACTIONS, SCRUB_ACTION_NAMES } from "../src/core/verbs/scrub/actions.ts";
import type { ChainPhase } from "../src/scrub/types.ts";
import { BUDGET, PHASES, WORDS } from "./helpers/scrub-phase-matrix.mts";

describe("the action table", () => {
	it("names only actions the scrub tool serves, with the budget the tool declares", () => {
		for (const [name, spec] of Object.entries(ACTIONS)) {
			expect(SCRUB_ACTION_NAMES.has(name), name).toBe(true);
			const declared = SCRUB_ACTIONS.find((a) => a.action === name);
			if (spec.budget !== null) expect(declared?.budget, name).toBe(spec.budget);
		}
	});

	it("lists the phases, the budget and the words each action has", () => {
		for (const name of Object.keys(PHASES) as Array<keyof typeof ACTIONS>) {
			const spec = ACTIONS[name];
			expect(
				PHASE_ORDER.filter((p) => spec.phases.includes(p)),
				name
			).toEqual(PHASE_ORDER.filter((p) => PHASES[name].includes(p)));
			expect(spec.budget, name).toBe(BUDGET[name]);
			for (const phase of PHASE_ORDER) {
				const allowed = PHASES[name].includes(phase);
				expect(phaseAllowed(name, phase), `${name} in ${phase}`).toBe(allowed);
				// A dispatch is refused with its config entry's words (dispatchRefusal), so the service has none
				// of its own for it: the table's generic text stands here.
				const words =
					name === "dispatch" ? (p: ChainPhase) => `dispatch runs in the phase its config entry names (the chain is ${p})` : WORDS[name];
				expect(phaseRefusal(name, phase), `${name} in ${phase}`).toBe(allowed ? undefined : words!(phase));
			}
		}
	});

	it("asks repo_create for two operations of its budget at least, and names what an action deletes or starts", () => {
		expect(ACTIONS.repo_create.least).toBe(2);
		expect(ACTIONS.repo_delete.deletes).toBeDefined();
		expect(ACTIONS.placeholder_delete.deletes).toBeDefined();
		expect(ACTIONS.holding_delete.deletes).toBeDefined();
		expect(ACTIONS.dispatch.starts).toBeDefined();
		expect(ACTIONS.settings_restore.starts).toBeDefined();
	});

	it("refuses a dispatch entry outside its own phase with the entry's wording", () => {
		const entry = { workflow: "sync.yml", phase: "walked" as ChainPhase };
		expect(dispatchRefusal(entry, "walked")).toBeUndefined();
		expect(dispatchRefusal(entry, "restored")).toBe('the "sync.yml" dispatch runs in the walked phase (the chain is restored)');
	});
});
