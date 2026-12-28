/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/phases.ts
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
 * The scrub's action table: per action, the chain phases it runs in, the budget it spends,
 * the phase it can lead to, and what it deletes or starts. No I/O. The service's phase
 * checks read it. The draws and reserves compare their phase themselves, and a dispatch's phase comes from its
 * config entry.
 */

import type { ChainPhase, ChainRecord, HaltRecord } from "./types.ts";

/** The flags of root's `scrub resume`. */
export type ResumeWay = "--accept-shift" | "--after-squat" | "--after-batch";

/** Which `resume` flag clears a halt of each kind. */
export const HALT_WAYS: Readonly<Record<HaltRecord["kind"], ResumeWay>> = {
	foreign: "--accept-shift",
	gone: "--accept-shift",
	shift: "--accept-shift",
	squat: "--after-squat",
	"batch-refused": "--after-batch",
	"batch-identity": "--after-batch"
};

/** Root's command for a halt of `kind` on the chain at `name`. */
export const resumeCommand = (name: string, kind: HaltRecord["kind"]): string => `sudo gh-broker scrub resume ${name} ${HALT_WAYS[kind]}`;

/** Every halt a chain holds: the primary, then the accumulated ones. */
export function haltsOf(chain: Pick<ChainRecord, "halt" | "haltMore">): HaltRecord[] {
	return [chain.halt, ...(chain.haltMore ?? [])].filter((h): h is HaltRecord => h !== null && h !== undefined);
}

/** Every action that works on a chain. */
export type ActionName =
	| "settings_snapshot"
	| "holding_labels"
	| "issue_transfer_out"
	| "abort"
	| "npm_ack"
	| "repo_delete"
	| "repo_create"
	| "issue_transfer_back"
	| "issue_rebuild"
	| "placeholder_create"
	| "placeholder_delete"
	| "comment_rebuild"
	| "relink"
	| "holding_delete"
	| "issue_edit"
	| "settings_restore"
	| "secret_access"
	| "dispatch"
	| "restore_waive"
	| "settings_diff"
	| "finish"
	| "session_close"
	| "lock_release"
	| "issue_search"
	| "search_words"
	| "search_report";

export interface ActionSpec {
	/** The phases the action runs in. */
	phases: readonly ChainPhase[];
	/** The session budget the action spends, or null when it spends none. */
	budget: string | null;
	/** The smallest budget the action accepts. */
	least?: number;
	/** The phases the action can move the chain to. */
	leadsTo: readonly ChainPhase[];
	/** What the action deletes. */
	deletes?: string;
	/** What the action starts. */
	starts?: string;
	/** The refusal for a chain in a phase the action does not run in. */
	refusal: (phase: ChainPhase) => string;
}

/** The phases in the order a chain passes through them. */
export const PHASE_ORDER: readonly ChainPhase[] = [
	"open",
	"snapshotted",
	"moved-out",
	"deleted",
	"created",
	"walked",
	"restored",
	"actions-on",
	"finished",
	"aborted"
];

/** The phases a chain can have a live session in. */
const LIVE: readonly ChainPhase[] = PHASE_ORDER.filter((p) => p !== "finished" && p !== "aborted");

const is = (phase: ChainPhase) => `(the chain is ${phase})`;

export const ACTIONS: Readonly<Record<ActionName, ActionSpec>> = {
	settings_snapshot: {
		phases: ["open", "snapshotted", "moved-out"],
		budget: "snapshot",
		leadsTo: ["snapshotted"],
		refusal: (p) =>
			`the snapshot can be taken in the open phase (when none exists yet) and retaken in the snapshotted or moved-out phase ${is(p)}`
	},
	holding_labels: {
		phases: ["snapshotted"],
		budget: "holdingMeta",
		leadsTo: [],
		refusal: (p) => `holding_labels runs in the snapshotted phase ${is(p)}`
	},
	issue_transfer_out: {
		phases: ["snapshotted", "moved-out"],
		budget: "transfersOut",
		leadsTo: ["moved-out"],
		refusal: (p) => `issues transfer out in the snapshotted or moved-out phase ${is(p)}`
	},
	abort: {
		phases: ["snapshotted", "moved-out"],
		budget: "abortTransfers",
		leadsTo: ["aborted"],
		refusal: (p) => `abort runs before any delete is attempted ${is(p)}`
	},
	npm_ack: {
		phases: ["moved-out"],
		budget: null,
		leadsTo: [],
		refusal: (p) => `npm_ack runs in the moved-out phase ${is(p)}`
	},
	repo_delete: {
		phases: ["moved-out"],
		budget: null,
		leadsTo: ["deleted"],
		deletes: "the original repo",
		refusal: (p) => `repo_delete runs in the moved-out phase ${is(p)}`
	},
	repo_create: {
		phases: ["deleted"],
		budget: "create",
		least: 2,
		leadsTo: ["created", "walked"],
		refusal: (p) => `repo_create runs in the deleted phase ${is(p)}`
	},
	issue_transfer_back: {
		phases: ["created"],
		budget: "transfersBack",
		leadsTo: ["walked"],
		refusal: (p) => `the walk runs in the created phase ${is(p)}`
	},
	issue_rebuild: {
		phases: ["created"],
		budget: "rebuilds",
		leadsTo: ["walked"],
		refusal: (p) => `the walk runs in the created phase ${is(p)}`
	},
	placeholder_create: {
		phases: ["created"],
		budget: "placeholders",
		leadsTo: ["walked"],
		refusal: (p) => `the walk runs in the created phase ${is(p)}`
	},
	placeholder_delete: {
		phases: ["created"],
		budget: "placeholderDeletes",
		leadsTo: ["walked"],
		deletes: "the placeholder issue",
		refusal: (p) => `placeholder_delete runs in the created phase ${is(p)}`
	},
	comment_rebuild: {
		phases: ["created", "walked"],
		budget: "rebuildComments",
		leadsTo: [],
		refusal: (p) => `comment_rebuild runs in the created or walked phase ${is(p)}`
	},
	relink: {
		phases: ["created", "walked"],
		budget: "relinks",
		leadsTo: [],
		refusal: (p) => `relink runs in the created or walked phase ${is(p)}`
	},
	holding_delete: {
		phases: ["created", "walked", "restored", "actions-on"],
		budget: "holdingDeletes",
		leadsTo: ["walked"],
		deletes: "the rebuilt original in the holding repo",
		refusal: (p) => `holding_delete runs in the created, walked, restored or actions-on phase ${is(p)}`
	},
	issue_edit: {
		phases: ["walked"],
		budget: "edits",
		leadsTo: [],
		refusal: (p) => `issue_edit runs once the walk is done ${is(p)}`
	},
	settings_restore: {
		phases: ["created", "walked", "restored", "actions-on"],
		budget: "settings",
		leadsTo: ["restored", "actions-on"],
		starts: "switches Actions on",
		refusal: (p) => `settings_restore runs in the created, walked, restored or actions-on phase ${is(p)}`
	},
	secret_access: {
		phases: ["walked", "restored", "actions-on"],
		budget: "secretAccess",
		leadsTo: [],
		refusal: (p) => `secret_access runs from the walked phase on ${is(p)}`
	},
	dispatch: {
		phases: ["walked", "restored", "actions-on"],
		budget: "dispatches",
		leadsTo: [],
		starts: "the workflow",
		// The phase is the config entry's own: see dispatchRefusal.
		refusal: (p) => `dispatch runs in the phase its config entry names ${is(p)}`
	},
	restore_waive: {
		phases: ["walked", "restored", "actions-on"],
		budget: null,
		leadsTo: ["restored", "actions-on"],
		refusal: (p) => `restore_waive runs from the walked phase on ${is(p)}`
	},
	settings_diff: {
		phases: ["restored", "actions-on", "finished"],
		budget: null,
		leadsTo: [],
		refusal: (p) => `settings_diff runs from the restored phase on ${is(p)}`
	},
	finish: {
		phases: ["actions-on"],
		budget: null,
		leadsTo: ["finished"],
		refusal: (p) => `finish runs in the actions-on phase ${is(p)}`
	},
	issue_search: {
		phases: ["snapshotted", "moved-out", "created", "walked", "restored", "actions-on"],
		budget: null,
		leadsTo: [],
		refusal: (p) => `issue_search runs in the snapshotted or moved-out phase, and from the created phase on ${is(p)}`
	},
	search_words: {
		phases: ["walked", "restored", "actions-on"],
		budget: null,
		leadsTo: [],
		refusal: (p) => `search_words runs in the walked, restored or actions-on phase ${is(p)}`
	},
	search_report: {
		phases: ["walked", "restored", "actions-on"],
		budget: null,
		leadsTo: [],
		refusal: (p) => `search_report runs in the walked, restored or actions-on phase ${is(p)}`
	},
	session_close: { phases: [...LIVE, "finished", "aborted"], budget: null, leadsTo: [], refusal: () => "" },
	lock_release: { phases: [...LIVE, "finished", "aborted"], budget: null, leadsTo: [], refusal: () => "" }
};

/** Whether the action runs in the phase. */
export function phaseAllowed(action: ActionName, phase: ChainPhase): boolean {
	return ACTIONS[action].phases.includes(phase);
}

/** The refusal for an action called in a phase it does not run in, or undefined when it runs there. */
export function phaseRefusal(action: ActionName, phase: ChainPhase): string | undefined {
	return phaseAllowed(action, phase) ? undefined : ACTIONS[action].refusal(phase);
}

/** Whether a dispatch entry is the onboarding workflow, the one whose success the chain needs. */
export function isOnboardingEntry(entry: { workflow: string }): boolean {
	return entry.workflow.endsWith("org-onboarding.yml");
}

/** Whether the phase comes after the entry's own and is one a live chain can still be in. */
export function dispatchLater(entry: { workflow: string; phase: ChainPhase }, phase: ChainPhase): boolean {
	if (!isOnboardingEntry(entry)) return false;
	const at = PHASE_ORDER.indexOf(phase);
	return at > PHASE_ORDER.indexOf(entry.phase) && at <= PHASE_ORDER.indexOf("actions-on");
}

/**
 * The refusal for a dispatch outside the phase its config entry names, or undefined. The onboarding entry
 * also runs in the later phases until a run of it has concluded success (`onboarded`), because `finish`
 * needs that run and a chain past `walked` has no other way to get one.
 */
export function dispatchRefusal(entry: { workflow: string; phase: ChainPhase }, phase: ChainPhase, onboarded = false): string | undefined {
	if (phase === entry.phase) return undefined;
	if (dispatchLater(entry, phase)) {
		return onboarded ? `the "${entry.workflow}" run already concluded success, so it is not dispatched again ${is(phase)}` : undefined;
	}
	return `the "${entry.workflow}" dispatch runs in the ${entry.phase} phase ${is(phase)}`;
}
