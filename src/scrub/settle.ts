/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/settle.ts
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

/**
 * The rules that decide what may be settled, waived or resumed on a chain. Root's commands and the agent's calls ask
 * the same ones. Nothing here saves.
 */

import { scrubWords } from "../escape-text.ts";
import { shellQuote } from "../shell-quote.ts";
import { errMessage } from "./narrow.ts";
import { HALT_WAYS, haltsOf, resumeCommand } from "./phases.ts";
import { standIn } from "./reservations.ts";
// The service imports this file too: each of these is read inside a function only, never while the files load.
import { ACCESS_KINDS, actionsSettings, advance, protectedEnvironments, waitingEnvironments } from "./service.ts";
import type { ChainRecord, HaltRecord, RestoreFailure } from "./types.ts";

/** The one failure of an item that counts: the last from trying it, else its read failure. */
function lastFailure(chain: ChainRecord, kind: string, item: string): RestoreFailure | undefined {
	const all = (chain.restoreFailures[kind] ?? []).filter((f) => f.item === item);
	return all.filter((f) => f.kind !== "read").at(-1) ?? all.at(-1);
}

/** What a restore kind's failed read says. */
export const unreadWhy = (kind: string): string => `its ${kind === "default_branch" ? "branch" : "list"} could not be read`;

/** Root's waive of one item as it is typed, with its reason's flag. A dash is looked for before the quoting; the flag
 * goes before a `--`. */
export const waiveWords = (chain: ChainRecord, kind: string, item: string, reason: string): string => {
	const words = scrubWords([chain.oldName, kind, item]).map(shellQuote);
	const args = words[0] === "--" ? [reason, ...words] : [...words, reason];
	return `sudo gh-broker scrub waive ${args.join(" ")}`;
};

/** Who may waive what, for restore_waive and for root's waive: why this caller may not waive the item, or undefined. */
export function waiveRefusal(
	chain: ChainRecord,
	kind: string,
	item: string,
	by: "agent" | "root",
	/** What GitHub says of the repo now. A caller that words the way for a repo that stays private leaves it out. */
	repo: RepoPrivacy = "private"
): string | undefined {
	const what = `"${item}" under ${kind}`;
	const run = `"${waiveWords(chain, kind, item, "--reason <text>")}"`;
	if (item === "actions:off") return `${what} can't be waived: it records that Actions could not be switched back off`;
	if (by === "agent" && kind === "environments" && protectedEnvironments(chain).includes(item))
		return `"${item}" is a protected environment (the snapshot's protection rules are access control) — waiving it needs ROOT: ${run}`;
	// A restored environment of a repo that was public has no protection while the repo is private: root may give it up.
	if (by === "root" && waiveNeedsPrivacy(chain, kind, item)) {
		// Giving up is for a repo that stays private: a public one can simply have it restored.
		if (repo === "public")
			return `${what} is not root-waivable: ${chain.oldName} is public again, ${
				restoredAndWaiting(chain, item)
					? "and it is already restored, so nothing is left to do"
					: "so it can be restored: have the agent run settings_restore for environments"
			}`;
		if (repo !== "private")
			return `${what} is not root-waivable yet: whether ${chain.oldName} is private could not be read (${repo.unread}). Read again: once that is put right, run the command once more`;
		if (restoredAndWaiting(chain, item)) return undefined;
	}
	const seen = lastFailure(chain, kind, item);
	if (!seen)
		return by === "root"
			? `${what} is not root-waivable: the broker has recorded no failure for it`
			: `the "item" given has no recorded 404/422 restore failure of this broker's under ${kind} — only what the broker saw fail can be waived`;
	if (by === "root") return undefined;
	if (kind === "actions" && (chain.restoreFailures.actions ?? []).some((f) => f.item === "actions:off"))
		return `${what} needs ROOT to waive: switching Actions back off failed. Switch it off at ${actionsSettings(chain.oldName)}, then ${run}`;
	if (kind !== "secret_access" && seen.kind === undefined && (seen.status === 404 || seen.status === 422)) return undefined;
	const why = seen.kind === "read" ? unreadWhy(kind) : seen.kind === "mapping" ? "a mapping failure" : "recorded failure";
	return `${what} needs ROOT to waive (${why}: status ${seen.status}) — ${run}`;
}

/** Why `actions` may not be waived now, or undefined. Both waives ask GitHub first: a call that timed out may have
 * switched Actions on. */
export async function actionsOnRefusal(fullName: string, enabled: () => Promise<boolean>): Promise<string | undefined> {
	const link = actionsSettings(fullName);
	try {
		if (!(await enabled())) return undefined;
	} catch (err) {
		return `the Actions setting of ${fullName} could not be read (${errMessage(err)}), so Actions may be on. Check it: ${link}`;
	}
	return `Actions is still on in ${fullName}. Switch it off first: ${link}`;
}

/** The chain with one waive recorded and its phase moved: both waives write this. */
export function waived(chain: ChainRecord, kind: string, item: string, reason: string, by: "agent" | "root"): ChainRecord {
	const items = [...(chain.waivedItems[kind] ?? []).filter((w) => w.item !== item), { item, reason, by }];
	// A waive of `actions` has just read Actions as off, so a recorded failure to switch it off is over.
	const restoreFailures =
		kind === "actions"
			? { ...chain.restoreFailures, actions: (chain.restoreFailures.actions ?? []).filter((f) => f.item !== "actions:off") }
			: chain.restoreFailures;
	return advance({ ...chain, waivedItems: { ...chain.waivedItems, [kind]: items }, restoreFailures });
}

const UNDONE: Record<string, string> = {
	collaborators: "The collaborator has no access until someone adds them.",
	teams: "The team has no access until someone adds it.",
	environments: "It stays unprotected or missing until someone sets it up.",
	webhooks: "Nothing is sent to the hook until someone creates it.",
	variables: "Workflows don't have the variable until someone sets it.",
	actions: "Actions stays off until someone switches it on.",
	secret_access: "The repo can't use it until someone adds the repo to it."
};

/** What a repo is now; `unread` says why that isn't known. */
export type RepoPrivacy = "private" | "public" | { unread: string };

/** Whether {@link waiveRefusal} has to be told what the repo is now. */
export function waiveNeedsPrivacy(chain: ChainRecord, kind: string, item: string): boolean {
	return kind === "environments" && givenUpForPrivate(chain, item);
}

/** What happens to a given up item if the repo becomes public after all. */
function ifPublicLater(chain: ChainRecord, item: string): string {
	if (restoredAndWaiting(chain, item))
		return "GitHub ignores its protection there; if the repo becomes public later, its protection counts again.";
	const byHand = `If the repo becomes public later, set it up by hand: https://github.com/${chain.oldName}/settings/environments.`;
	// A part's name has a "/" behind the environment's; until `finish` the restore still sends those.
	if (!waitingEnvironments(chain).includes(item))
		return `If the repo becomes public later, set it up by hand once the scrub is finished: https://github.com/${chain.oldName}/settings/environments.`;
	return `GitHub ignores or refuses the protection there, and a workflow that names a missing environment creates it without protection. ${byHand} settings_restore leaves it alone.`;
}

/** Whether `item` is a restored environment whose protection waits for the repo to be public. */
function restoredAndWaiting(chain: ChainRecord, item: string): boolean {
	return (chain.restoreKinds.environments ?? []).includes(item) && waitingEnvironments(chain).includes(item);
}

/** Whether a waive of this environment item gives it up because the repo stays private: it was waiting, or it is a
 * restored environment whose protection GitHub ignores there. */
export function givenUpForPrivate(chain: ChainRecord, item: string): boolean {
	if (!waitingEnvironments(chain).some((n) => item === n || item.startsWith(`${n}/`))) return false;
	return restoredAndWaiting(chain, item) || lastFailure(chain, "environments", item)?.kind === "protected-env";
}

/** What root's waive of an access item or `actions` leaves undone, or undefined for any other kind. */
export function staysUndone(chain: ChainRecord, kind: string, item: string): string | undefined {
	if (!ACCESS_KINDS.includes(kind) && kind !== "actions" && kind !== "secret_access") return undefined;
	if (kind === "environments" && givenUpForPrivate(chain, item))
		return `waived ${kind} "${item}" on ${chain.oldName}: given up because the repo stays private. ${ifPublicLater(chain, item)}`;
	const left = UNDONE[kind] ?? "It stays unset until someone sets it.";
	return `waived ${kind} "${item}" on ${chain.oldName} (last failure: ${lastFailure(chain, kind, item)?.status}). ${left}`;
}

/** Why a recreated repo that is gone can't be started over, or undefined. An issue moved back or rebuilt in it went
 * with it, and a halt about its numbers is cleared first. */
export function restartRefusal(chain: ChainRecord): string | undefined {
	const halts = haltsOf(chain);
	const back =
		Object.values(chain.movedOut).some((m) => ["transferred-back", "rebuilt-pending", "rebuilt"].includes(m.resolution)) ||
		Object.keys(chain.rebuilt).length > 0 ||
		halts.some((h) => h.kind === "shift" && !standIn(h.intent));
	if (back)
		return `the recreated repo at ${chain.oldName} had issues moved back or rebuilt in it, and they went with it — restore the repo on GitHub, or retire the chain: sudo gh-broker scrub retire ${shellQuote(chain.oldName)}`;
	const numbers = halts.find((h) => HALT_WAYS[h.kind] === "--accept-shift");
	if (numbers)
		return `the chain at ${chain.oldName} still holds a ${numbers.kind} halt — clear it first: ${resumeCommand(chain.oldName, numbers.kind)}`;
	return undefined;
}

/** The chain back in `deleted` for another `repo_create`: everything recorded about the recreated repo is dropped. The
 * create attempts stay. */
export function restartedRecreate(chain: ChainRecord): ChainRecord {
	// The notices went with the repo that is gone.
	const { pulls: ___notices, ...kept } = chain;
	return {
		...kept,
		phase: "deleted",
		newId: null,
		create: { attempted: null, confirmed: null, attempts: chain.create.attempts },
		claim: null,
		nextNumber: 1,
		offset: 0,
		foreign: [],
		placeholders: [],
		restoreKinds: {},
		waivedItems: {},
		restoreFailures: {},
		secretAccess: null,
		onboarding: null,
		// A note of a switch on is about the recreated repo that is gone.
		switching: null,
		settingsDiffAt: null,
		settingsDiff: null
	};
}

/** The restore items a person's waive takes as they stand: what failed, and a restored environment that waits. */
export function waivableByPerson(chain: ChainRecord): { kind: string; item: string; onlyIfPrivate: boolean }[] {
	const tried = [
		...Object.entries(chain.restoreFailures).flatMap(([kind, list]) => list.map((f) => ({ kind, item: f.item }))),
		...(chain.restoreKinds.environments ?? []).map((item) => ({ kind: "environments", item }))
	];
	return (
		tried
			.filter(({ kind, item }) => !(chain.waivedItems[kind] ?? []).some((w) => w.item === item))
			.filter(({ kind, item }) => waiveRefusal(chain, kind, item, "root") === undefined)
			// Until the repo is public such an item is only waiting: giving it up is for a repo that stays private.
			.map(({ kind, item }) => ({ kind, item, onlyIfPrivate: waiveNeedsPrivacy(chain, kind, item) }))
	);
}

/** A detail of a halt that accepting its shift works with. */
export type HaltDetail = "expected" | "originalNumber" | "landed" | "nodeId";

/** What accepting the shift of a halt about the numbers works with, by its kind, or what the halt lacks of it. The
 * state's reader takes a halt without them. */
export type ShiftDetails =
	| { is: "landed"; originalNumber: number; landed: number; nodeId: string }
	| { is: "taken"; expected: number }
	| { is: "incomplete"; missing: HaltDetail[] };

export function shiftDetails({ kind, expected, originalNumber, landed, nodeId }: HaltRecord): ShiftDetails {
	// A `gone` or `foreign` number is taken; only a `shift` is an issue of ours that landed on another one.
	if (kind !== "shift") return expected === undefined ? { is: "incomplete", missing: ["expected"] } : { is: "taken", expected };
	if (originalNumber !== undefined && landed !== undefined && nodeId !== undefined) return { is: "landed", originalNumber, landed, nodeId };
	const lacks: Array<[HaltDetail, unknown]> = [
		["originalNumber", originalNumber],
		["landed", landed],
		["nodeId", nodeId]
	];
	return { is: "incomplete", missing: lacks.filter(([, value]) => value === undefined).map(([detail]) => detail) };
}
