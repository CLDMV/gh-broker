/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/scrub-phase-matrix.mts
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
 * What the scrub service enforces per action: the phases, the budget
 * and the refusal words, spelled out so the table and the service are each checked against them.
 */

import type { ChainPhase } from "../../src/scrub/types.ts";

export const LIVE: ChainPhase[] = ["open", "snapshotted", "moved-out", "deleted", "created", "walked", "restored", "actions-on"];
export const PHASE_LIST: ChainPhase[] = [...LIVE, "finished", "aborted"];
const ANY: ChainPhase[] = PHASE_LIST;

/** The phases each action runs in, as the service enforces them. */
export const PHASES: Record<string, ChainPhase[]> = {
	settings_snapshot: ["open", "snapshotted", "moved-out"],
	holding_labels: ["snapshotted"],
	issue_transfer_out: ["snapshotted", "moved-out"],
	abort: ["snapshotted", "moved-out"],
	npm_ack: ["moved-out"],
	repo_delete: ["moved-out"],
	repo_create: ["deleted"],
	issue_transfer_back: ["created"],
	issue_rebuild: ["created"],
	placeholder_create: ["created"],
	placeholder_delete: ["created"],
	comment_rebuild: ["created", "walked"],
	relink: ["created", "walked"],
	holding_delete: ["created", "walked", "restored", "actions-on"],
	issue_edit: ["walked"],
	settings_restore: ["created", "walked", "restored", "actions-on"],
	secret_access: ["walked", "restored", "actions-on"],
	dispatch: ["walked", "restored", "actions-on"],
	restore_waive: ["walked", "restored", "actions-on"],
	settings_diff: ["restored", "actions-on", "finished"],
	finish: ["actions-on"],
	session_close: ANY,
	lock_release: ANY,
	issue_search: ["snapshotted", "moved-out", "created", "walked", "restored", "actions-on"]
};

/** The budget each action spends. */
export const BUDGET: Record<string, string | null> = {
	settings_snapshot: "snapshot",
	holding_labels: "holdingMeta",
	issue_transfer_out: "transfersOut",
	abort: "abortTransfers",
	npm_ack: null,
	repo_delete: null,
	repo_create: "create",
	issue_transfer_back: "transfersBack",
	issue_rebuild: "rebuilds",
	placeholder_create: "placeholders",
	placeholder_delete: "placeholderDeletes",
	comment_rebuild: "rebuildComments",
	relink: "relinks",
	holding_delete: "holdingDeletes",
	issue_edit: "edits",
	settings_restore: "settings",
	secret_access: "secretAccess",
	dispatch: "dispatches",
	restore_waive: null,
	settings_diff: null,
	finish: null,
	session_close: null,
	lock_release: null,
	issue_search: null
};

/** The refusal words, from the service's own checks. */
export const WORDS: Partial<Record<string, (p: ChainPhase) => string>> = {
	settings_snapshot: (p) =>
		`the snapshot can be taken in the open phase (when none exists yet) and retaken in the snapshotted or moved-out phase (the chain is ${p})`,
	holding_labels: (p) => `holding_labels runs in the snapshotted phase (the chain is ${p})`,
	issue_transfer_out: (p) => `issues transfer out in the snapshotted or moved-out phase (the chain is ${p})`,
	abort: (p) => `abort runs before any delete is attempted (the chain is ${p})`,
	npm_ack: (p) => `npm_ack runs in the moved-out phase (the chain is ${p})`,
	repo_delete: (p) => `repo_delete runs in the moved-out phase (the chain is ${p})`,
	repo_create: (p) => `repo_create runs in the deleted phase (the chain is ${p})`,
	issue_transfer_back: (p) => `the walk runs in the created phase (the chain is ${p})`,
	issue_rebuild: (p) => `the walk runs in the created phase (the chain is ${p})`,
	placeholder_create: (p) => `the walk runs in the created phase (the chain is ${p})`,
	placeholder_delete: (p) => `placeholder_delete runs in the created phase (the chain is ${p})`,
	comment_rebuild: (p) => `comment_rebuild runs in the created or walked phase (the chain is ${p})`,
	relink: (p) => `relink runs in the created or walked phase (the chain is ${p})`,
	holding_delete: (p) => `holding_delete runs in the created, walked, restored or actions-on phase (the chain is ${p})`,
	issue_edit: (p) => `issue_edit runs once the walk is done (the chain is ${p})`,
	settings_restore: (p) => `settings_restore runs in the created, walked, restored or actions-on phase (the chain is ${p})`,
	secret_access: (p) => `secret_access runs from the walked phase on (the chain is ${p})`,
	restore_waive: (p) => `restore_waive runs from the walked phase on (the chain is ${p})`,
	settings_diff: (p) => `settings_diff runs from the restored phase on (the chain is ${p})`,
	finish: (p) => `finish runs in the actions-on phase (the chain is ${p})`,
	issue_search: (p) => `issue_search runs in the snapshotted or moved-out phase, and from the created phase on (the chain is ${p})`
};
