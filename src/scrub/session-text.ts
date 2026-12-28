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
import type { ChainPhase, ChainRecord, Stands } from "./types.ts";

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
	/** A recorded restore failure that restore_waive would take from the agent now. */
	skippable: boolean;
	/** The `actions` item is waived. */
	waived: boolean;
	/** What a public original means for `abort`, or nothing. */
	note: string;
}

export interface FurtherText {
	matter: string;
	rest: string[];
	workflows: string[];
	stands: Stands;
	/** Nothing the text says depends on whether the repo is public. */
	silent: boolean;
}

/** How many workflows a line names before it counts the rest. */
const WORKFLOWS_NAMED = 3;

const times = (n: number): string => `${n} time${n === 1 ? "" : "s"}`;
const calls = (n: number): string => `(up to ${n} call${n === 1 ? "" : "s"})`;

export function furtherSessionText(s: FurtherSession): FurtherText {
	const { budgets, skippable, waived } = s;
	// The open takes a missing snapshot itself, or fails: no budget is asked for it.
	const chain: ChainRecord = s.chain.phase === "open" && s.chain.snapshot === null ? { ...s.chain, phase: "snapshotted" } : s.chain;
	const name = chain.oldName;
	const sent = chain.delete.attempted !== null;
	const gone = chain.delete.confirmed !== null;
	/** The delete was sent and got no answer: abort, or reserving the delete or the npm_ack again, confirms a landed one. */
	const pending = sent && !gone;
	const covered = sent ? { npmAck: s.covered.npmAck } : s.covered;
	const budget = (action: ActionName): number => budgets[ACTIONS[action].budget ?? ""] ?? 0;
	/** Whether the session's budgets, and what was sent, let it call the action with something to do. */
	const has = (action: ActionName): boolean => {
		const spec = ACTIONS[action];
		// A recreate that was sent already may only need finishing, which spends one.
		const least = action === "repo_create" && chain.create.attempted !== null ? 1 : (spec.least ?? 1);
		if (action === "restore_waive") return skippable || budget("settings_restore") > 0;
		if (spec.budget !== null && budget(action) < least) return false;
		return action !== "repo_delete" || !gone;
	};
	const reach = new Set<ChainPhase>([chain.phase]);
	// A write of the walk that already landed is adopted without budget, claim or not, so from `created` the walk may
	// finish: what follows is named, also where it won't.
	if (chain.phase === "created") reach.add("walked");
	for (const from of PHASE_ORDER)
		if (reach.has(from))
			for (const action of keysOf(ACTIONS)) {
				// An empty repo moves on at issue_transfer_out without budget.
				if (action === "abort" || !phaseAllowed(action, from) || !(has(action) || action === "issue_transfer_out")) continue;
				for (const to of ACTIONS[action].leadsTo) {
					if (PHASE_ORDER.indexOf(to) > PHASE_ORDER.indexOf(from)) reach.add(to);
				}
			}
	const can = (action: ActionName): boolean => has(action) && [...reach].some((p) => phaseAllowed(action, p));

	const inHolding = issuesInHolding(chain);
	const rebuilt = inHolding.filter(([, m]) => m.resolution === "rebuilt-pending").length;
	const returned = Object.values(chain.movedOut).filter((m) => m.resolution === "returned").length;
	const actions = isRecord(chain.snapshot?.kinds.actions) ? chain.snapshot.kinds.actions.permissions : undefined;
	const recorded = isRecord(actions) && typeof actions.enabled === "boolean" ? actions.enabled : undefined;
	const retake = can("settings_snapshot");
	/** Whether Actions was on at the snapshot, or undefined when none says, or this session can replace one that says no. */
	const wasOn = recorded === false && retake ? undefined : recorded;
	const switches = can("settings_restore") && !waived && wasOn !== false;
	const restored = chain.phase === "restored" || chain.phase === "actions-on";
	const unknown =
		retake && recorded === false ? " if a new reading of the settings finds it on" : " if it was on (the snapshot doesn't say)";
	const starting = `switch Actions on${wasOn === undefined ? unknown : ""}, which can start workflows`;

	const restore = (now: boolean): string => {
		if (now && chain.phase === "created") return "restore labels and milestones";
		if (now && restored) {
			const which = waived ? ", without Actions" : wasOn === false ? "" : ", Actions included";
			return `restore settings${chain.phase === "actions-on" ? " again" : ""}${which} ${calls(budget("settings_restore"))}`;
		}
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
		// After a delete that got no answer, only an original that is still there is read.
		[
			"settings_snapshot",
			() => `read the settings again${pending ? " if the original is still there" : ""} (${times(budget("settings_snapshot"))})`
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
		["restore_waive", () => `skip a setting that ${skippable ? "failed" : "fails"} with 404 or 422`],
		["abort", () => abortWords()]
	];
	const abortWords = (): string | undefined => {
		const bring = `bring up to ${budget("abort")}${chain.phase === "moved-out" ? " issues" : ""} back with abort`;
		if (pending) {
			const then = inHolding.length === 0 ? "that ends this scrub" : budget("abort") > 0 ? bring : undefined;
			const still = then === undefined ? "" : `; if the original is still there, ${then}`;
			return `find out with abort, without a code, whether the delete went through${still}`;
		}
		if (inHolding.length > 0) return budget("abort") > 0 ? bring : undefined;
		const end = "end this scrub with abort";
		// With nothing in holding `abort` ends the scrub, and has something to bring back only after a move out.
		if (!can("issue_transfer_out") || budget("abort") === 0) return end;
		return `${end}, or once issues are out, bring up to ${budget("abort")} back with it`;
	};
	// Everything the text says the session can do; a second entry where it needs no other code for that.
	const allowed: string[] = [];
	const may = (what: string, withoutAnotherCode: boolean): void => {
		allowed.push(what, ...(withoutAnotherCode ? [`${what} without another code`] : []));
	};
	const now: string[] = [];
	const later: string[] = [];
	const afterDelete: string[] = [];
	// The delete's own code is still to come: what runs only past the delete waits for it.
	const codeToCome = !gone && covered.delete === undefined;
	const deleteCovered = !gone && covered.delete !== undefined && can("repo_delete");
	for (const [action, word] of words) {
		// abort goes through with no budget when it only confirms a delete, or has nothing to bring back.
		if (!has(action) && !(action === "abort" && (pending || inHolding.length === 0))) continue;
		const here = phaseAllowed(action, chain.phase) && (!s.unproven || action === "repo_create");
		const text = here ? word(true, false) : undefined;
		if (text !== undefined) now.push(text);
		// What runs only past the delete waits for its code, unless a batch approval covers it.
		const past = !gone && !ACTIONS[action].phases.some((p) => p === "snapshotted" || p === "moved-out" || p === "open");
		// What the action does beyond this phase: from `created` the other settings wait for the walk, from `walked` the
		// switching on of Actions waits for them.
		const more = action === "settings_restore" && here && (chain.phase === "created" || (chain.phase === "walked" && switches));
		const waitsForCode = past && codeToCome;
		const then = (here && !more) || !can(action) ? undefined : word(false, waitsForCode);
		if (then !== undefined) (waitsForCode ? afterDelete : later).push(then);
		// An action is an entry whether or not it has words of its own here: `comment_rebuild` is named with `issue_rebuild`.
		// The covered delete is one entry, "delete the original", in every phase: `repo_delete` adds none of its own.
		if (action !== "repo_delete" && (here || can(action))) may(action, here || !waitsForCode);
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
			...(afterDelete.length > 0
				? [`Later, ${pending ? "if the delete went through" : "after a separate code deletes the repo"}: ${afterDelete.join("; ")}.`]
				: [])
		];
		if (parts.length > 0) rest.push(parts.join(" "));
	}

	if (ack !== "") may("npm_ack", true);
	// What is deleted after the original: with its own code still to come, those wait for it.
	const freed = !codeToCome || pending;
	for (const action of ["holding_delete", "placeholder_delete"] as const) if (can(action)) may(action, freed);
	if (deleteCovered) may("delete the original", true);

	const holding = can("holding_delete")
		? `up to ${budget("holding_delete")} rebuilt originals in the holding repo, each archived first`
		: "";
	const placeholders = can("placeholder_delete") ? `up to ${budget("placeholder_delete")} placeholders in the new repo` : "";
	const deletes = [holding, placeholders].filter((d) => d !== "").join("; ");
	if (deleteCovered)
		rest.push(`Deletes: the original repo (id ${chain.oldId}), with no further code${deletes ? `; then ${deletes}` : ""}.`);
	else if (pending)
		rest.push(
			`Deletes: the original repo needs a new code, if it is still there.${deletes ? ` With no further code, if the delete went through: ${deletes}.` : ""}`
		);
	else if (!gone)
		rest.push(`Deletes: nothing without a separate code.${deletes ? ` After it: ${deletes}.` : " Deleting the repo needs its own."}`);
	else rest.push(`Deletes: ${deletes || "nothing"}.`);

	const runs = budgets[ACTIONS.dispatch.budget ?? ""] ?? 0;
	const entries = s.dispatch.filter((e) => runs > 0 && [...reach].some((p) => p === e.phase || dispatchLater(e, p)));
	// Only a workflow in this repo waits for its Actions.
	const off = (e: ScrubDispatchEntry): boolean => e.repo === "<session>" && waived;
	const first = (e: ScrubDispatchEntry): boolean => e.repo === "<session>" && chain.phase === "restored" && switches;
	const where = (e: ScrubDispatchEntry): string => `${e.workflow} in ${e.repo === "<session>" ? name : e.repo}`;
	const workflows = entries.map((e) => {
		if (off(e)) return `${where(e)} (needs Actions on, which the broker doesn't switch on)`;
		return first(e) ? `${where(e)} (once Actions is on)` : where(e);
	});
	// A workflow and the switching on of Actions come after the delete.
	for (const e of entries) may(`workflow ${where(e)}`, !codeToCome);
	if (switches) may("switches Actions on", !codeToCome);
	const named = workflows.slice(0, WORKFLOWS_NAMED);
	const flows = [...named, ...(entries.length > named.length ? [`and ${entries.length - named.length} more`] : [])].join("; ");
	const limit = `up to ${runs} run${runs === 1 ? "" : "s"}`;
	const [only] = entries;
	if (only === undefined) rest.push("Workflows: none.");
	else if (entries.length > 1) rest.push(`Workflows: ${flows}. Up to ${runs} run${runs === 1 ? "" : "s"} in all.`);
	else {
		const needs = off(only) ? " It needs Actions on, and the broker doesn't switch it on." : "";
		rest.push(`Workflows: ${where(only)}, ${limit}${first(only) ? ", once Actions is on" : ""}.${needs}`);
	}

	// An abort that got no answer leaves its issue in either repo.
	const unsettled = inHolding.filter(([k]) => k.startsWith("pending:") || (chain.retry ?? []).includes(k)).length;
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
						: chain.newId === null
							? `the original (id ${s.liveId}) was found; no recreated repo is recorded.`
							: `the original (id ${s.liveId}) was found, not the recreated repo (id ${chain.newId}).`;
	rest.push(`Repo: ${found} Holding: ${held}${already}${unsure}.`);

	const facts = { can, inHolding: inHolding.length, returned, switches };
	const moved = (list: Array<[string, unknown]>): string[] => list.map(([id]) => id).sort();
	const stands: Stands = {
		state: `${gone ? "gone" : sent ? "delete sent" : "there"}; ${s.unproven ? "recreate unproven" : "recreate settled"}; repo ${s.liveId ?? "none"}`,
		can: allowed.sort(),
		holding: moved(inHolding),
		returned: moved(Object.entries(chain.movedOut).filter(([, m]) => m.resolution === "returned")),
		rebuilt: moved(inHolding.filter(([, m]) => m.resolution === "rebuilt-pending")),
		notes: { ...noteCounts(chain, waived), unsettled },
		until: Object.fromEntries(Object.entries(covered).flatMap(([step, at]) => (at === undefined ? [] : [[step, Date.parse(at)]])))
	};
	// The note on `abort` has a place in the matter line only before the delete.
	const silent = MATTER[chain.phase] !== original || !abortMatters(facts);
	return { matter: matter({ ...s, chain, covered }, facts), rest, workflows, stands, silent };
}

interface Standing {
	can: (action: ActionName) => boolean;
	inHolding: number;
	/** The issues an abort brought back to the original. */
	returned: number;
	switches: boolean;
	/** " (2 skipped, numbers shifted by 1)", or nothing. */
	noted: string;
}

/** Whether abort can still have issues to bring back. */
const abortMatters = (at: { can: Standing["can"]; inHolding: number }): boolean => at.inHolding > 0 || at.can("issue_transfer_out");

/** Before the delete. Wherever abort can still have issues to bring back, what a public original means for it follows. */
function original(s: FurtherSession, at: Standing): string {
	const forAbort = abortMatters(at) ? s.note : "";
	return `${whereIssuesAre(s, at)}${forAbort}`;
}

/** Where the issues are, and what a batch approval covers. */
function whereIssuesAre({ chain, covered }: FurtherSession, at: Standing): string {
	if (chain.delete.attempted !== null) {
		const deletes = at.can("holding_delete") || at.can("placeholder_delete") ? ", deletes included" : "";
		return `The original's delete was sent and is not confirmed: it may already have gone through. This session can find that out without a code and, if it has, go on to what comes after it${deletes}.`;
	}
	if (covered.delete !== undefined && at.can("repo_delete")) {
		const once = chain.phase === "moved-out" ? "" : " once its issues are moved out";
		return `This session can delete ${chain.oldName} with no further code${once}: a batch approval given earlier covers it until ${pacificStamp(covered.delete)}.`;
	}
	if (chain.phase === "moved-out" && at.returned > 0) {
		const rest = at.inHolding > 0 ? ` Abort would bring the rest back under new numbers.` : "";
		return `${at.inHolding} of the original's issues are in the holding repo${at.noted}, ${at.returned} went back to it, and the original still exists.${rest}`;
	}
	if (chain.phase === "moved-out")
		return `The original's issues are in the holding repo${at.noted} and the original still exists. Abort would bring them back under new numbers.`;
	if (at.inHolding > 0)
		return `${at.inHolding} ${at.inHolding === 1 ? "issue is" : "issues are"} in the holding repo, and more may still be in the original. Nothing has been deleted. Abort would bring them back under new numbers.`;
	const first = at.can("issue_transfer_out")
		? ` The first issue this session moves out is the point of no return: abort brings issues back under new numbers.`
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
		return `The original repo is deleted${at.noted}. This session${moves}${originals}.`;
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

/** How many of each thing the matter line notes. */
function noteCounts(chain: ChainRecord, waived: boolean): Record<"skipped" | "writtenOff" | "matched" | "shifted" | "actionsOff", number> {
	return {
		skipped: Object.entries(chain.waivedItems).reduce((n, [kind, list]) => (kind === "actions" ? n : n + list.length), 0),
		writtenOff: chain.lost?.length ?? 0,
		matched: chain.confirmed?.length ?? 0,
		shifted: chain.offset,
		actionsOff: waived ? 1 : 0
	};
}

function matter(s: FurtherSession, facts: Omit<Standing, "noted">): string {
	const { chain, waived } = s;
	const { skipped, writtenOff, matched, shifted } = noteCounts(chain, waived);
	const notes = [
		...(skipped > 0 ? [`${skipped} skipped`] : []),
		...(writtenOff > 0 ? [`${writtenOff} written off`] : []),
		...(matched > 0 ? [`${matched} matched by hand`] : []),
		...(shifted > 0 ? [`numbers shifted by ${shifted}`] : []),
		...(waived ? ["Actions left off by the broker"] : [])
	];
	return MATTER[chain.phase](s, { ...facts, noted: notes.length > 0 ? ` (${notes.join(", ")})` : "" });
}
