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

const REQUIRED = new Map(Object.entries<ReadSetting>(READ_SETTINGS).map(([id, entry]) => [id, entry.required ?? []]));

/** GitHub didn't say: an answer of nothing, or one without a field the table requires. */
function leftOut(id: string, answer: Answer): boolean {
	if (!("value" in answer) || !isRecord(answer.value) || Array.isArray(answer.value)) return false;
	const fields = answer.value;
	return Object.keys(fields).length === 0 || (REQUIRED.get(id) ?? []).some((field) => fields[field] === undefined);
}

/** A setting that doesn't count as read. */
const notRead = (id: string, answer: Answer): boolean => "unread" in answer || leftOut(id, answer);

const ENTRIES = new Map(Object.entries<ReadSetting>(READ_SETTINGS));

/**
 * What a list says of the saved settings: the names each holds (`[]`: there is none), why one gives none, and the number
 * of branches and tags, whose names no list shows. Throws when a saved value can't be read.
 */
export function savedSettingNames(saved: SavedSettings): {
	names: Record<string, string[]>;
	unsaid: Record<string, string>;
	refs?: number;
} {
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
			if (answer.value === null || (items && Array.isArray(answer.value) && answer.value.length === 0)) names[id] = [];
			else if (items) names[id] = items(answer.value);
		}
	}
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

/**
 * Each saved setting against the new repo's, and the names of those that differ or couldn't be compared. One that
 * either side didn't read is never a match. Branches and tags are {@link refsLine}'s.
 */
export function compareSettings(
	saved: SavedSettings,
	now: SavedSettings
): { read: Record<string, "match" | "differs" | "unread">; differs: string[]; unread: string[] } {
	const changed = new Set(changedIds(saved, now));
	const read: Record<string, "match" | "differs" | "unread"> = {};
	for (const [id, answer] of Object.entries(saved)) {
		if (id === "code.refs") continue;
		const current = now[id];
		if (!current || notRead(id, answer) || notRead(id, current)) read[id] = "unread";
		else read[id] = changed.has(id) ? "differs" : "match";
	}
	const labels = (state: string): string[] => Object.keys(read).flatMap((id) => (read[id] === state ? [labelOf(id)] : []));
	return { read, differs: labels("differs"), unread: labels("unread") };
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
