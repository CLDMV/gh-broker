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

interface Line {
	id: string;
	listed: boolean;
	text: string;
}

/**
 * One setting as lines: one per member of a list, else one. Two answers are the same setting exactly when their lines
 * are. One that doesn't count as read has none: it is never "fewer". The texts hold values and stay in memory.
 */
function linesOf(id: string, answer: Answer): Line[] {
	const members = "value" in answer ? membersOf(answer.value) : undefined;
	if (!members) return [{ id, listed: false, text: `${id}=${form(answer)}` }];
	const seen = new Map<string, number>();
	return members.map((member) => {
		const one = form(lasting(id, member));
		const nth = (seen.get(one) ?? 0) + 1;
		seen.set(one, nth);
		return { id, listed: true, text: `${id}*${one}#${nth}` };
	});
}

const labelOf = (id: string): string => INVENTORY.find((entry) => entry.id === id)?.label ?? id;

/** The settings of some lines, each once, a list with the number of its lines. Never a value. */
function named(lines: readonly Line[], happened: string): string {
	const counts = new Map<string, number>();
	for (const { id, listed } of lines) counts.set(id, (counts.get(id) ?? 0) + (listed ? 1 : 0));
	return [...counts]
		.map(([id, n]) => (n === 0 ? labelOf(id) : `${labelOf(id)} (${n} ${n === 1 ? "item" : "items"} ${happened})`))
		.join(", ");
}

/** What is different now from what was saved, `undefined` when nothing is. What isn't read now isn't judged. */
export function settingsChanged(saved: SavedSettings, now: SavedSettings): string | undefined {
	const skipped = new Set(Object.entries(now).flatMap(([id, answer]) => (notRead(id, answer) ? [id] : [])));
	const lines = (side: SavedSettings) => Object.entries(side).flatMap(([id, answer]) => (skipped.has(id) ? [] : linesOf(id, answer)));
	const [before, after] = [lines(saved), lines(now)];
	// Sets: a repo with thousands of entries is too many for a search per line.
	const [had, has] = [new Set(before.map((line) => line.text)), new Set(after.map((line) => line.text))];
	const came = after.filter((line) => !had.has(line.text));
	const cameFor = new Set(came.map((line) => line.id));
	const gone = before.filter((line) => !has.has(line.text) && !cameFor.has(line.id));
	if (came.length === 0 && gone.length === 0) return undefined;
	const parts = [named(came, "came or changed"), named(gone, "gone")].filter(Boolean);
	return `these settings changed since the snapshot: ${parts.join(", ")}`;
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
