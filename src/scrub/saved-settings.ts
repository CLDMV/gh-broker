/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/saved-settings.ts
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

/** The settings a snapshot saves, and the one answer to "is this still the same setting". Reads nothing. */

import { namedUpTo } from "../core/escape-text.ts";
import { READ_SETTINGS, type Answer, type ReadSetting } from "../core/verbs/scrub/settings.ts";
import { INVENTORY } from "./inventory.ts";
import { isRecord } from "./narrow.ts";

export type SavedSettings = Record<string, Answer>;

const isAnswer = (answer: unknown): answer is Answer =>
	isRecord(answer) &&
	("value" in answer || typeof answer.unavailable === "string" || (isRecord(answer.unread) && typeof answer.unread.why === "string"));

export const isSavedSettings = (v: unknown): v is SavedSettings => isRecord(v) && Object.values(v).every(isAnswer);

/** Lists whose order is part of the setting: a cloud sign-in token's name follows its claim keys. */
const ORDERED = new Set(["include_claim_keys"]);

/** A value as one text: GitHub's order of lists and keys doesn't count, except where {@link ORDERED}. */
function form(v: unknown, ordered = false): string {
	if (Array.isArray(v)) {
		const members = v.map((member) => form(member));
		if (!ordered) members.sort();
		return `[${members.join(",")}]`;
	}
	if (!isRecord(v)) return JSON.stringify(v) ?? "null";
	const fields = Object.keys(v)
		.filter((key) => v[key] !== undefined)
		.sort();
	return `{${fields.map((key) => `${JSON.stringify(key)}:${form(v[key], ORDERED.has(key))}`).join(",")}}`;
}

const ENTRIES = new Map(Object.entries<ReadSetting>(READ_SETTINGS));

/** GitHub didn't say: an answer of nothing, or one without a field the table requires. */
function leftOut(id: string, answer: Answer): boolean {
	if (!("value" in answer) || !isRecord(answer.value) || Array.isArray(answer.value)) return false;
	const fields = answer.value;
	return Object.keys(fields).length === 0 || (ENTRIES.get(id)?.required ?? []).some((field) => fields[field] === undefined);
}

/** A setting that doesn't count as read. */
const notRead = (id: string, answer: Answer): boolean => "unread" in answer || leftOut(id, answer);

/** How a saved name is written where it enters a text: itself, or `instead`. */
export type Mask = (name: string, instead: string) => string;

/**
 * What a list says of the saved settings: the names each holds (`[]`: there is none), why one gives none, and the number
 * of branches and tags, whose names no list shows. Throws when a saved value can't be read.
 */
export function savedSettingNames(
	saved: SavedSettings,
	mask: Mask = (name) => name
): { names: Record<string, string[]>; unsaid: Record<string, string>; refs?: number } {
	const names: Record<string, string[]> = {};
	const unsaid: Record<string, string> = {};
	let refs: number | undefined;
	for (const [id, answer] of Object.entries(saved)) {
		if ("unread" in answer) unsaid[id] = "couldn't be read";
		else if (leftOut(id, answer)) unsaid[id] = "GitHub didn't say";
		else if ("unavailable" in answer) unsaid[id] = "not available";
		else if (id === "code.refs") {
			if (!Array.isArray(answer.value)) throw new Error("the snapshot's code.refs cannot be read");
			refs = answer.value.length;
		} else {
			const items = ENTRIES.get(id)?.items;
			if (answer.value === null) names[id] = [];
			else if (items) names[id] = items(answer.value).map((name, index) => mask(name, `${labelOf(id)} entry ${index + 1}`));
			if (id === "people.invitations" && Array.isArray(answer.value))
				names["people.invitations.email"] = answer.value
					.filter((row: unknown) => isRecord(row) && row.login === null)
					.map((_row, index) => String(index + 1));
		}
	}
	const invited = unsaid["people.invitations"];
	if (invited !== undefined) unsaid["people.email-invitations"] = invited;
	return { names, unsaid, ...(refs === undefined ? {} : { refs }) };
}

/** A setting as one text, the same for the same setting. An invitation expires by itself. */
function textOf(id: string, answer: Answer | undefined): string {
	if (answer === undefined) return "";
	if (id !== "people.invitations" || !("value" in answer) || !Array.isArray(answer.value)) return form(answer);
	const lasting = answer.value.map((member: unknown) => (isRecord(member) ? { ...member, expired: undefined } : member));
	return form({ value: lasting });
}

const labelOf = (id: string): string => INVENTORY.find((entry) => entry.id === id)?.label ?? id;

/** The settings that are different now from what was saved. What isn't read now isn't judged: it is never "gone". */
function changedIds(saved: SavedSettings, now: SavedSettings): string[] {
	return [...new Set([...Object.keys(saved), ...Object.keys(now)])].filter((id) => {
		const current = now[id];
		return !(current && notRead(id, current)) && textOf(id, saved[id]) !== textOf(id, current);
	});
}

/** {@link changedIds} by name and never by value, `undefined` when none is. */
export function settingsChanged(saved: SavedSettings, now: SavedSettings): string | undefined {
	const changed = changedIds(saved, now);
	return changed.length === 0 ? undefined : `these settings changed since the snapshot: ${changed.map(labelOf).join(", ")}`;
}

/** Why a setting GitHub has for only one of the two repos can't be compared, `undefined` when both sides say alike. */
function oneSided(id: string, saved: Answer, now: Answer): string | undefined {
	const was = "unavailable" in saved ? saved.unavailable : undefined;
	const is = "unavailable" in now ? now.unavailable : undefined;
	if (was === is) return undefined;
	if (was !== "visibility" && is !== "visibility") return "the plan has it for only one of the two repos";
	// What only public repos have is gone from a private one, and the other way round.
	const only = ENTRIES.get(id)?.only;
	const stillPrivate = only === "public" ? is === "visibility" : was === "visibility";
	return stillPrivate ? "the new repo is still private" : "the new repo is public";
}

/** Why one setting can't be compared: `""` without a reason to give, `undefined` when it can. */
function notCompared(id: string, saved: Answer | undefined, now: Answer | undefined): string | undefined {
	if (!saved || !now || notRead(id, saved) || notRead(id, now)) return "";
	// A preview picture gets a new address with every upload, so two can't be told apart.
	if (id === "repo.social-preview" && [saved, now].some((answer) => "value" in answer && isRecord(answer.value))) return "look at it";
	return oneSided(id, saved, now);
}

/**
 * Each setting of either side against the other, and the names of those that differ or couldn't be compared. What isn't
 * compared is never a match. Branches and tags are {@link refsLine}'s.
 */
export function compareSettings(
	saved: SavedSettings,
	now: SavedSettings
): { read: Record<string, "match" | "differs" | "unread">; differs: string[]; unread: string[] } {
	const changed = new Set(changedIds(saved, now));
	const read: Record<string, "match" | "differs" | "unread"> = {};
	const differs: string[] = [];
	const unread: string[] = [];
	for (const id of new Set([...Object.keys(saved), ...Object.keys(now)])) {
		if (id === "code.refs") continue;
		const why = notCompared(id, saved[id], now[id]);
		if (why !== undefined) {
			read[id] = "unread";
			unread.push(why === "" ? labelOf(id) : `${labelOf(id)} (${why})`);
		} else if (changed.has(id)) {
			read[id] = "differs";
			differs.push(labelOf(id));
		} else read[id] = "match";
	}
	return { read, differs, unread };
}

/** The names of the branches and tags the settings hold; `undefined`: there is no list. */
export function refNames(settings: SavedSettings | undefined): string[] | undefined {
	const answer = settings?.["code.refs"];
	return answer && "value" in answer && Array.isArray(answer.value) ? answer.value.map(String) : undefined;
}

/** What to say of the old repo's branches and tags that the new one lacks; `undefined` when it lacks none. */
export function refsLine(old: string[] | undefined, now: string[] | undefined): string | undefined {
	const not = "Not compared with the old repo's branches and tags: ";
	if (!old) return `${not}there is no list of them.`;
	if (old.length === 0) return undefined;
	if (!now) return `${not}the new repo's couldn't be read.`;
	const there = new Set(now);
	const missing = old.filter((ref) => !there.has(ref));
	if (missing.length === 0) return undefined;
	return `Not in the new repo, of the old repo's ${old.length} branches and tags: ${missing.length} (${namedUpTo(missing, 20)}). Push them, unless they were left out on purpose.`;
}

/** Why a setting that doesn't count as read refuses, and the way on. */
function whyNotRead(answer: Answer): string {
	const stuck = "this version can't delete while that holds";
	if (!("unread" in answer)) return `GitHub didn't say — call again; ${stuck}`;
	const { why } = answer.unread;
	if (why === "refused") return `GitHub refused the request — call again; ${stuck}`;
	const grant = answer.needs && `grant the scrub token ${answer.needs}, then call again`;
	if (why === "unsure") return `GitHub's answer doesn't settle it — ${grant ?? `no permission helps, and ${stuck}`}`;
	return `could not be read — ${grant}`;
}

/** Why a delete is refused over a setting that can't be read now, `undefined` when all can. */
export function settingsUnread(now: SavedSettings): string | undefined {
	const unread = Object.entries(now).flatMap(([id, answer]) => (notRead(id, answer) ? [`${labelOf(id)}: ${whyNotRead(answer)}`] : []));
	return unread.length === 0 ? undefined : `${unread.join("; ")}, so the delete is refused`;
}
