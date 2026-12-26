/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/session-text.ts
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
 * The approval text for a further session: from the chain's phase, what the budgets asked for let the session do now
 * and in the phases it can reach. Which action runs where is the action table's; the words are here. No I/O. The text
 * may name something that won't happen, and leaves out nothing that can. What it can't know it calls unknown.
 */

import type { ScrubDispatchEntry } from "../core/types.ts";
import { ACTIONS, PHASE_ORDER, dispatchLater, phaseAllowed, type ActionName } from "./phases.ts";
import { issuesInHolding, pacificStamp } from "./reservations.ts";
import { isRecord, keysOf } from "./narrow.ts";
import type { ChainPhase, ChainRecord } from "./types.ts";

export interface FurtherSession {
	chain: ChainRecord;
	budgets: Record<string, number>;
	/** The id of the repo now at the chain's name, when there is one. */
	liveId: number | undefined;
	/** The create was sent and isn't proven: only its retry runs. */
	unproven: boolean;
	/** When the live batch approval of each step that covers this repo ends. */
	covered: { delete?: string | undefined; npmAck?: string | undefined };
	dispatch: readonly ScrubDispatchEntry[];
}

/** How many workflows a line names before it counts the rest. */
const WORKFLOWS_NAMED = 3;

const times = (n: number): string => `${n} time${n === 1 ? "" : "s"}`;
const calls = (n: number): string => `(up to ${n} call${n === 1 ? "" : "s"})`;

export function furtherSessionText(s: FurtherSession): { matter: string; rest: string[] } {
	const { chain, budgets, covered } = s;
	const name = chain.oldName;
	const sent = chain.delete.attempted !== null;
	const gone = chain.delete.confirmed !== null;
	const budget = (action: ActionName): number => budgets[ACTIONS[action].budget ?? ""] ?? 0;
	const failed = Object.entries(chain.restoreFailures).some(([kind, list]) =>
		list.some((f) => (f.status === 404 || f.status === 422) && !(chain.waivedItems[kind] ?? []).some((w) => w.item === f.item))
	);
	/** Whether the session's budgets, and what was sent, let it call the action at all. */
	const has = (action: ActionName): boolean => {
		const spec = ACTIONS[action];
		if (spec.budget !== null && budget(action) < (spec.least ?? 1)) return false;
		if (action === "repo_delete") return !gone;
		if (action === "restore_waive") return failed;
		return !(sent && (action === "abort" || action === "issue_transfer_out" || action === "settings_snapshot"));
	};

	const reach = new Set<ChainPhase>([chain.phase]);
	for (const from of PHASE_ORDER)
		if (reach.has(from))
			for (const action of keysOf(ACTIONS)) {
				if (action === "abort" || !phaseAllowed(action, from) || !has(action)) continue;
				// Deleting an original or a placeholder completes no walk, unless there is a placeholder to delete.
				if (action === "holding_delete") continue;
				if (action === "placeholder_delete" && chain.placeholders.length === 0 && !has("placeholder_create")) continue;
				for (const to of ACTIONS[action].leadsTo) {
					// A phase moves on one step at a time; only an empty walk is jumped over, by the create.
					if (from === "created" && to !== "walked") continue;
					if (PHASE_ORDER.indexOf(to) > PHASE_ORDER.indexOf(from)) reach.add(to);
				}
			}
	const can = (action: ActionName): boolean => has(action) && [...reach].some((p) => phaseAllowed(action, p));

	const inHolding = issuesInHolding(chain);
	const rebuilt = inHolding.filter(([, m]) => m.resolution === "rebuilt-pending").length;
	const waived = (chain.waivedItems.actions ?? []).some((w) => w.item === "actions");
	const actions = isRecord(chain.snapshot?.kinds.actions) ? chain.snapshot.kinds.actions.permissions : undefined;
	/** Whether Actions was on at the snapshot, or undefined when no snapshot says. */
	const wasOn = isRecord(actions) && typeof actions.enabled === "boolean" ? actions.enabled : undefined;
	const switches = can("settings_restore") && !waived && wasOn !== false;
	const restored = chain.phase === "restored" || chain.phase === "actions-on";
	const starting = `switch Actions on${wasOn === undefined ? " if it was on (the snapshot doesn't say)" : ""}, which can start workflows`;

	const restore = (now: boolean): string => {
		if (now && chain.phase === "created") return "restore labels and milestones";
		if (now && restored)
			return `restore settings${chain.phase === "actions-on" ? " again" : ""}, ${waived ? "without Actions" : "Actions included"} ${calls(budget("settings_restore"))}`;
		if (now) return `restore settings ${calls(budget("settings_restore"))}`;
		if (chain.phase === "walked") return starting;
		return switches ? `restore settings and ${starting}` : "restore settings";
	};
	// In the order the text names them. `now` says whether the action runs in the chain's phase.
	const words: Array<[ActionName, (now: boolean, afterCode: boolean) => string | undefined]> = [
		["repo_delete", (now) => (now && covered.delete !== undefined ? "delete the repo" : undefined)],
		["repo_create", (now, afterCode) => `recreate ${now ? name : afterCode ? "it" : "the repo"}`],
		[
			"issue_transfer_out",
			() => `move up to ${budget("issue_transfer_out")}${inHolding.length > 0 ? " more issues out" : " issues to the holding repo"}`
		],
		["holding_labels", () => `copy labels there (${times(budget("holding_labels"))})`],
		[
			"settings_snapshot",
			() => (chain.snapshot === null ? "read the repo's settings again" : `read the settings again (${times(budget("settings_snapshot"))})`)
		],
		["issue_transfer_back", () => `move up to ${budget("issue_transfer_back")} issues back`],
		[
			"issue_rebuild",
			() =>
				`rebuild up to ${budget("issue_rebuild")}${budget("comment_rebuild") > 0 ? ` with up to ${budget("comment_rebuild")} comments` : ""}`
		],
		["placeholder_create", () => `create up to ${budget("placeholder_create")} placeholders`],
		["comment_rebuild", () => (can("issue_rebuild") ? undefined : `rebuild up to ${budget("comment_rebuild")} comments`)],
		["relink", () => `relink up to ${budget("relink")} issues`],
		["settings_restore", restore],
		["secret_access", () => "give the repo its org secrets back"],
		["issue_edit", () => `edit up to ${budget("issue_edit")} issues`],
		["restore_waive", () => (failed ? "skip a setting that failed with 404 or 422" : undefined)],
		["abort", () => `bring up to ${budget("abort")}${chain.phase === "moved-out" ? " issues" : ""} back with abort`]
	];
	const now: string[] = [];
	const later: string[] = [];
	const afterDelete: string[] = [];
	for (const [action, word] of words) {
		if (!has(action)) continue;
		const here = phaseAllowed(action, chain.phase) && (!s.unproven || action === "repo_create");
		const text = here ? word(true, false) : undefined;
		if (text !== undefined) now.push(text);
		// What runs only past the delete waits for its code, unless a batch approval covers it.
		const past = !gone && !ACTIONS[action].phases.some((p) => p === "snapshotted" || p === "moved-out" || p === "open");
		// What the action does beyond this phase: from `created` the other settings wait for the walk, from `walked` the
		// switching on of Actions waits for them.
		const more =
			action === "settings_restore" &&
			here &&
			((chain.phase === "created" && reach.has("walked")) || (chain.phase === "walked" && switches));
		if ((here && !more) || !can(action)) continue;
		const then = word(false, past && covered.delete === undefined);
		if (then !== undefined) (past && covered.delete === undefined ? afterDelete : later).push(then);
	}

	const rest: string[] = [];
	const ack = covered.npmAck !== undefined && can("npm_ack") ? " The npm acknowledgement is covered too." : "";
	if (s.unproven) rest.push("Now: only the recreate, which first checks whether it already worked.");
	else if (now.length > 0) rest.push(`Now: ${now.join("; ")}.${ack}`);
	const after = [...later, ...afterDelete];
	if (s.unproven && after.length > 0) rest.push(`Later, once it is confirmed: ${after.join("; ")}.`);
	else if (!s.unproven) {
		const parts = [
			...(later.length > 0 ? [`Later: ${later.join("; ")}.`] : []),
			...(afterDelete.length > 0 ? [`Later, after a separate code deletes the repo: ${afterDelete.join("; ")}.`] : [])
		];
		if (parts.length > 0) rest.push(parts.join(" "));
	}

	const holding = can("holding_delete")
		? `up to ${budget("holding_delete")} rebuilt originals in the holding repo, each archived first`
		: "";
	const placeholders = can("placeholder_delete") ? `up to ${budget("placeholder_delete")} placeholders in the new repo` : "";
	const deletes = [holding, placeholders].filter((d) => d !== "").join("; ");
	if (!gone && covered.delete !== undefined && can("repo_delete"))
		rest.push(`Deletes: the original repo (id ${chain.oldId}), with no further code${deletes ? `; then ${deletes}` : ""}.`);
	else if (!gone)
		rest.push(`Deletes: nothing without a separate code.${deletes ? ` After it: ${deletes}.` : " Deleting the repo needs its own."}`);
	else rest.push(`Deletes: ${deletes || "nothing"}.`);

	const runs = budgets[ACTIONS.dispatch.budget ?? ""] ?? 0;
	const entries = s.dispatch.filter((e) => runs > 0 && [...reach].some((p) => p === e.phase || dispatchLater(e, p)));
	const named = entries.slice(0, WORKFLOWS_NAMED).map((e) => `${e.workflow} in ${e.repo === "<session>" ? name : e.repo}`);
	const flows = [...named, ...(entries.length > named.length ? [`and ${entries.length - named.length} more`] : [])].join("; ");
	const limit = `up to ${runs} run${runs === 1 ? "" : "s"}`;
	const off = waived ? " It needs Actions on, and the broker doesn't switch it on." : "";
	const first = chain.phase === "restored" && switches ? ", once Actions is on" : "";
	rest.push(
		entries.length === 0
			? "Workflows: none."
			: entries.length === 1
				? `Workflows: ${flows}, ${limit}${first}.${off}`
				: `Workflows: ${flows}. Up to ${runs} run${runs === 1 ? "" : "s"} in all.${off}`
	);

	const unsettled = inHolding.filter(([k]) => k.startsWith("pending:")).length;
	const unsure = unsettled === 0 ? "" : `, ${unsettled} of them not confirmed`;
	const held = inHolding.length === 0 && gone ? "none of its issues" : `${inHolding.length} of its issues`;
	const already = rebuilt === 0 ? "" : rebuilt === inHolding.length ? ", all already rebuilt" : `, ${rebuilt} of them already rebuilt`;
	const found =
		s.liveId === undefined
			? gone
				? "none is at the name yet."
				: "none was found at the name. It is gone, or the scrub credential can't see it."
			: !gone
				? `the original (id ${s.liveId}) was found.`
				: s.unproven
					? `a repo (id ${s.liveId}) is at the name; whether it is the recreated one is not proven.`
					: s.liveId === chain.newId
						? `the recreated repo (id ${s.liveId}) was found.`
						: `a different repo (id ${s.liveId}) is at the name, not the recreated one (id ${chain.newId}). The code would be refused.`;
	rest.push(`Repo: ${found} Holding: ${held}${already}${unsure}.`);

	return { matter: matter(s, { can, inHolding: inHolding.length, switches }, waived), rest };
}

interface Standing {
	can: (action: ActionName) => boolean;
	inHolding: number;
	switches: boolean;
	/** " (2 skipped, numbers shifted by 1)", or nothing. */
	noted: string;
}

/** Before the delete: where the issues are, and what a batch approval covers. */
function original({ chain, covered }: FurtherSession, at: Standing): string {
	if (chain.delete.attempted !== null) return "The original's delete was sent and is not confirmed.";
	if (covered.delete !== undefined && at.can("repo_delete")) {
		const once = chain.phase === "moved-out" ? "" : " once its issues are moved out";
		return `This session can delete ${chain.oldName} with no further code${once}: a batch approval given earlier covers it until ${pacificStamp(covered.delete)}.`;
	}
	if (chain.phase === "moved-out")
		return `The original's issues are in the holding repo${at.noted} and the original still exists. Abort would bring them back under new numbers.`;
	if (at.inHolding > 0)
		return `${at.inHolding} ${at.inHolding === 1 ? "issue is" : "issues are"} in the holding repo, and more may still be in the original. Nothing has been deleted. Abort would bring them back under new numbers.`;
	const first = at.can("issue_transfer_out")
		? " The first issue this session moves out is the point of no return: abort brings issues back under new numbers."
		: "";
	return `${Object.keys(chain.movedOut).length === 0 ? "Nothing has been moved or deleted." : "Nothing has been deleted."}${first}`;
}

const settled = (what: string, again: string, at: Standing): string =>
	`${what}${at.noted}. This session ${at.switches ? `can switch Actions on${again}, which can start workflows` : "is for the last steps"}.`;

/** The line that says what matters most about where the chain stands, per phase. */
const MATTER: Readonly<Record<ChainPhase, (s: FurtherSession, at: Standing) => string>> = {
	open: original,
	snapshotted: original,
	"moved-out": original,
	deleted: (s, at) => {
		if (s.unproven) return "The original repo is deleted. A recreate was sent and its result isn't known yet.";
		const then = at.can("holding_delete") ? " and can go on to delete issues in the holding repo" : "";
		return at.can("repo_create")
			? `The original repo is deleted. This session recreates it${then}.`
			: "The original repo is deleted. This session can't recreate it.";
	},
	created: (_s, at) => {
		const originals = at.can("holding_delete") ? " and can delete rebuilt originals from the holding repo" : "";
		const moves = at.can("issue_transfer_back") || at.can("issue_rebuild") ? " moves its issues back" : " doesn't move issues back";
		return `The original repo is deleted. This session${moves}${originals}.`;
	},
	walked: ({ chain }, at) => {
		const back = Object.keys(chain.movedOut).length === 0 ? "There were no issues to move back" : "Issues are back";
		const restores = at.can("settings_restore") ? "restores settings" : "doesn't restore settings";
		const originals = at.can("holding_delete") ? " and can delete the rebuilt originals still in holding" : "";
		return `${back}${at.noted}. This session ${restores}${originals}.`;
	},
	restored: (_s, at) => settled("Settings are applied or skipped", "", at),
	"actions-on": (_s, at) => settled("Settings are done", " again", at),
	// No further session opens on a chain that has ended.
	finished: () => "This scrub is finished.",
	aborted: () => "This scrub was ended."
};

function matter(s: FurtherSession, facts: Omit<Standing, "noted">, waived: boolean): string {
	const { chain } = s;
	const skipped = Object.entries(chain.waivedItems).reduce((n, [kind, list]) => (kind === "actions" ? n : n + list.length), 0);
	const notes = [
		...(skipped > 0 ? [`${skipped} skipped`] : []),
		...(chain.offset > 0 ? [`numbers shifted by ${chain.offset}`] : []),
		...(waived ? ["Actions left off by the broker"] : [])
	];
	return MATTER[chain.phase](s, { ...facts, noted: notes.length > 0 ? ` (${notes.join(", ")})` : "" });
}
