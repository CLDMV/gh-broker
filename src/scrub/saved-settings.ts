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

import { createHash } from "node:crypto";
import type { Answer } from "../core/verbs/scrub/settings.ts";
import { isRecord } from "./narrow.ts";

export type SavedSettings = Record<string, Answer>;

/** The most lines an approval keeps, so that a repo with thousands of entries can't blow up the state. */
export const SETTING_LINES_MAX = 10_000;

const isAnswer = (answer: unknown): answer is Answer =>
	isRecord(answer) &&
	("value" in answer || typeof answer.unavailable === "string" || (isRecord(answer.unread) && typeof answer.unread.why === "string"));

export const isSavedSettings = (v: unknown): v is SavedSettings => isRecord(v) && Object.values(v).every(isAnswer);

/** A value as one text: GitHub's order of lists and keys doesn't count, and a key without a value is as good as none. */
const form = (v: unknown): string => {
	if (Array.isArray(v)) return `[${v.map(form).sort().join(",")}]`;
	if (!isRecord(v)) return JSON.stringify(v) ?? "null";
	const fields = Object.keys(v)
		.filter((key) => v[key] !== undefined)
		.sort();
	return `{${fields.map((key) => `${JSON.stringify(key)}:${form(v[key])}`).join(",")}}`;
};

const digest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);

/** What a list holds, `undefined` for a setting that isn't one: a list, or an object of nothing but lists. */
function membersOf(value: unknown): unknown[] | undefined {
	if (Array.isArray(value)) return value;
	if (!isRecord(value)) return undefined;
	const fields = Object.entries(value);
	if (fields.length === 0 || !fields.every(([, list]) => Array.isArray(list))) return undefined;
	return fields.flatMap(([field, list]) => (Array.isArray(list) ? list.map((member: unknown) => ({ [field]: member })) : []));
}

/** An invitation expires by itself. */
const lasting = (id: string, member: unknown): unknown =>
	id === "people.invitations" && isRecord(member) ? { ...member, expired: undefined } : member;

/**
 * One setting as lines without its values: one per member of a list (`id*digest#n`), else one (`id=digest`). Two answers
 * are the same setting exactly when their lines are. An unread one has none: it is never "fewer".
 */
function linesOf(id: string, answer: Answer): string[] {
	if ("unread" in answer) return [];
	const members = "value" in answer ? membersOf(answer.value) : undefined;
	if (!members) return [`${id}=${digest(form(answer))}`];
	const seen = new Map<string, number>();
	return members.map((member) => {
		const one = digest(form(lasting(id, member)));
		const nth = (seen.get(one) ?? 0) + 1;
		seen.set(one, nth);
		return `${id}*${one}#${nth}`;
	});
}

export const settingLines = (saved: SavedSettings): string[] => Object.entries(saved).flatMap(([id, answer]) => linesOf(id, answer));

const idOf = (line: string): string => line.slice(0, line.search(/[*=]/));

/** The settings of some lines, each once, a list with the number of its lines. Never a value. */
export function settingsNamed(lines: readonly string[], happened = "came or changed"): string {
	const counts = new Map<string, number>();
	for (const line of lines) counts.set(idOf(line), (counts.get(idOf(line)) ?? 0) + (line.includes("*") ? 1 : 0));
	return [...counts].map(([id, n]) => (n === 0 ? id : `${id} (${n} ${n === 1 ? "item" : "items"} ${happened})`)).join(", ");
}

/** What is different now from what was saved, `undefined` when nothing is. What can't be read now isn't judged. */
export function settingsChanged(saved: SavedSettings, now: SavedSettings): string | undefined {
	const unread = new Set(Object.keys(now).filter((id) => "unread" in (now[id] ?? {})));
	const before = settingLines(saved).filter((line) => !unread.has(idOf(line)));
	const after = settingLines(now);
	// Sets: an approval's worth of lines against another is too many for a search per line.
	const [had, has] = [new Set(before), new Set(after)];
	const came = after.filter((line) => !had.has(line));
	const cameFor = new Set(came.map(idOf));
	const gone = before.filter((line) => !has.has(line) && !cameFor.has(idOf(line)));
	if (came.length === 0 && gone.length === 0) return undefined;
	const named = [settingsNamed(came), settingsNamed(gone, "gone")].filter(Boolean).join(", ");
	return `these settings changed since the snapshot: ${named}`;
}

/** Why a delete is refused over a setting that can't be read now, `undefined` when all can. */
export function settingsUnread(now: SavedSettings): string | undefined {
	const unread = Object.entries(now).flatMap(([id, answer]) => {
		if (!("unread" in answer)) return [];
		const { why } = answer.unread;
		let reason = `needs ${answer.needs}`;
		if (why === "unsure") reason = "GitHub's answer doesn't settle it";
		if (why === "refused") reason = "GitHub refused the request";
		return [`${id} could not be read (${reason})`];
	});
	return unread.length === 0 ? undefined : `${unread.join("; ")}, so the delete is refused`;
}

/** Why an approval can't keep this many lines, `undefined` when it can. */
export const tooManySettings = (now: SavedSettings): string | undefined => {
	const count = settingLines(now).length;
	return count <= SETTING_LINES_MAX
		? undefined
		: `the repo has ${count} setting entries (each list item and each single setting counts one), and ${SETTING_LINES_MAX} is the most an approval keeps — the owner can't do anything about it in this version`;
};
