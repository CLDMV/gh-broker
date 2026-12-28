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

import { escapeText, namedUpTo } from "../core/escape-text.ts";
import { READ_SETTINGS, type Answer, type Permission, type ReadSetting } from "../core/verbs/scrub/settings.ts";
import { INVENTORY } from "./inventory.ts";
import type { NamedUnread } from "./types.ts";
import { isRecord } from "./narrow.ts";

export type SavedSettings = Record<string, Answer>;

const isAnswer = (answer: unknown): answer is Answer =>
	isRecord(answer) &&
	("value" in answer || typeof answer.unavailable === "string" || (isRecord(answer.unread) && typeof answer.unread.why === "string"));

export const isSavedSettings = (v: unknown): v is SavedSettings => isRecord(v) && Object.values(v).every(isAnswer);

/** Lists whose order is part of the setting: a cloud sign-in token's name follows its claim keys. */
const ORDERED = new Set(["include_claim_keys"]);
/** A value GitHub gives no form for, so the order of every list in it counts: a server's arguments are one. */
const AS_WRITTEN = "mcp_configuration";

/** A value as one text: GitHub's order of lists and keys doesn't count, except where {@link ORDERED}. */
function form(v: unknown, ordered = false, written = false): string {
	if (Array.isArray(v)) {
		const members = v.map((member) => form(member, false, written));
		if (!ordered && !written) members.sort();
		return `[${members.join(",")}]`;
	}
	if (!isRecord(v)) return JSON.stringify(v) ?? "null";
	const fields = Object.keys(v)
		.filter((key) => v[key] !== undefined)
		.sort();
	return `{${fields.map((key) => `${JSON.stringify(key)}:${form(v[key], ORDERED.has(key), written || key === AS_WRITTEN)}`).join(",")}}`;
}

const ENTRIES = new Map(Object.entries<ReadSetting>(READ_SETTINGS));

/** A setting as it holds now: an interaction limit whose end has passed is none. Nobody changed it. */
function inForce(id: string, answer: Answer): Answer {
	if (id !== "repo.interactions" || !("value" in answer) || !isRecord(answer.value)) return answer;
	const { expires_at: end } = answer.value;
	return typeof end === "string" && Date.parse(end) <= Date.now() ? { value: null } : answer;
}

/** GitHub didn't say: an answer of nothing, or one without a field the table requires. */
function leftOut(id: string, answer: Answer): boolean {
	if (!("value" in answer) || !isRecord(answer.value) || Array.isArray(answer.value)) return false;
	const fields = answer.value;
	return Object.keys(fields).length === 0 || (ENTRIES.get(id)?.required ?? []).some((field) => fields[field] === undefined);
}

/** A setting GitHub gives nothing of. `said` is for a list and a refusal, `why` for the bracket in an approval. */
function unreadGap(id: string, answer: Answer): Gap | undefined {
	if (leftOut(id, answer)) return { id, said: "GitHub didn't say", why: "GitHub didn't say" };
	if (!("unread" in answer)) return undefined;
	const { needs } = answer;
	const { why, found } = answer.unread;
	const status = why === "forbidden" ? "403, needs" : why === "missing" ? "404, may need" : undefined;
	let said = "GitHub refused the request";
	if (why === "unsure") said = "GitHub's answer doesn't settle it";
	else if (why === "form") said = "GitHub's answer has a form this version doesn't know";
	else if (why === "long") said = "the list is too long to read";
	else if (status) said = "couldn't be read";
	const bracket = status && needs ? `${status} ${needs}` : said;
	return { id, said, why: bracket, ...(needs && why !== "refused" ? { needs } : {}), ...(found ? { found } : {}) };
}

/** A setting that doesn't count as read: a {@link gapOf} that isn't only about who is meant. */
const notRead = (id: string, answer: Answer): boolean => unreadGap(id, answer) !== undefined;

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
	for (const [id, held] of Object.entries(saved)) {
		const answer = inForce(id, held);
		const said = unreadGap(id, answer)?.said;
		if (said !== undefined) unsaid[id] = said;
		else if (!("value" in answer)) unsaid[id] = "not available";
		else if (id === "code.refs") {
			if (!Array.isArray(answer.value)) throw new Error("the snapshot's code.refs cannot be read");
			refs = answer.value.length;
		} else {
			const items = ENTRIES.get(id)?.items;
			if (answer.value === null) names[id] = [];
			else if (items) names[id] = items(answer.value);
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
	if (id === "repo.interactions") return form(inForce(id, answer));
	if (id !== "people.invitations" || !("value" in answer) || !Array.isArray(answer.value)) return form(answer);
	const lasting = answer.value.map((member: unknown) => (isRecord(member) ? { ...member, expired: undefined } : member));
	return form({ value: lasting });
}

export const labelOf = (id: string): string => INVENTORY.find((entry) => entry.id === id)?.label ?? id;

const MARKED = new Set(INVENTORY.flatMap((entry) => (entry.repo === undefined ? [] : [entry.id, entry.kind ?? entry.id])));

/** Whether what GitHub shows of a setting, or of a snapshot kind, depends on the repo being public: the inventory's mark. */
export const switchMoves = (name: string): boolean => MARKED.has(name);

/** Whether two answers are the same reading. Of one that couldn't be read only why counts, not GitHub's words. */
export function sameReading(id: string, one: Answer | undefined, other: Answer | undefined): boolean {
	if (!one || !other) return false;
	if ("unread" in one && "unread" in other) return one.unread.why === other.unread.why;
	return textOf(id, one) === textOf(id, other);
}

/** What the switch to private changed: the marked rows that read differently now. One the snapshot couldn't read is never
 * among them, so it still has to be named. */
export const switchedRows = (saved: SavedSettings, now: SavedSettings): SavedSettings =>
	Object.fromEntries(
		Object.entries(now).filter(([id, answer]) => {
			const before = saved[id];
			return switchMoves(id) && before !== undefined && !notRead(id, before) && !sameReading(id, before, answer);
		})
	);

/** The settings that are different now from what was saved, and from what the switch to private left (`switched`). What
 * isn't read now isn't judged: it is never "gone". One named in `unread` that the snapshot lacks and that turns out to
 * hold nothing is no change. */
function changedIds(saved: SavedSettings, now: SavedSettings, named: readonly NamedUnread[] = [], switched: SavedSettings = {}): string[] {
	return [...new Set([...Object.keys(saved), ...Object.keys(now)])].filter((id) => {
		const current = now[id];
		const before = saved[id];
		if (named.some((n) => n.id === id) && before && notRead(id, before) && holdsNothing(id, current)) return false;
		if (sameReading(id, switched[id], current)) return false;
		return !(current && notRead(id, current)) && textOf(id, before) !== textOf(id, current);
	});
}

/** {@link changedIds} by name and never by value, `undefined` when none is. */
export function settingsChanged(
	saved: SavedSettings,
	now: SavedSettings,
	named?: readonly NamedUnread[],
	switched?: SavedSettings
): string | undefined {
	const changed = changedIds(saved, now, named, switched);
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
	if (id === "repo.social-preview" && [saved, now].every((answer) => "value" in answer && isRecord(answer.value))) return "look at it";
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

/** A setting a delete can't count as read: GitHub gives nothing of it, or not who is meant in it. */
export type Gap = { id: string; said: string; why: string; needs?: Permission; kinds?: string[]; found?: true };

/** The one answer to whether a setting is read in full, `undefined` when it is. */
export function gapOf(id: string, answer: Answer): Gap | undefined {
	const gap = unreadGap(id, answer);
	if (gap) return gap;
	const kinds = "value" in answer && answer.value !== null ? (ENTRIES.get(id)?.unnamed?.(answer.value) ?? []) : [];
	if (kinds.length === 0) return undefined;
	const who = "somebody GitHub doesn't name";
	return { id, said: `names ${who} (${kinds.join(", ")})`, why: who, kinds };
}

/** The settings read now that aren't read in full. */
export const gapsOf = (now: SavedSettings): Gap[] => Object.entries(now).flatMap(([id, answer]) => gapOf(id, answer) ?? []);

/** A setting as the line about the switch prints it; `count`: how many it holds, for one that has names. */
function printed(id: string, answer: Answer, mark: (text: string) => string): { text: string; count?: number; unread?: true } {
	if ("unavailable" in answer) return { text: "not there" };
	if (notRead(id, answer) || !("value" in answer)) return { text: "can't be read", unread: true };
	if (holdsNothing(id, answer)) return { text: "none" };
	const value = isRecord(answer.value) ? answer.value : {};
	if (typeof value.cname === "string") return { text: mark(escapeText(value.cname)) };
	if (typeof value.enabled === "boolean") return { text: value.enabled ? "on" : "off" };
	const count = ENTRIES.get(id)?.items?.(answer.value).length;
	return count === undefined ? { text: "set" } : { text: String(count), count };
}

/** Each setting the switch changed, with what it was and what it is, for an approval. */
export const switchedList = (saved: SavedSettings, switched: SavedSettings, mark: (text: string) => string): string[] =>
	Object.entries(switched).flatMap(([id, answer]) => {
		const before = saved[id];
		if (!before) return [];
		const was = printed(id, before, mark);
		const is = printed(id, answer, mark);
		const head = was.count === undefined ? `was ${was.text}` : `${was.count} saved`;
		const tail = is.unread ? "can't be read now" : `now ${is.text}`;
		return [`${labelOf(id)} (${!is.unread && was.text === is.text ? "changed" : `${head}, ${tail}`})`];
	});

/** The marked settings the snapshot has no value of, by their labels. */
export const hiddenRows = (saved: SavedSettings): { id: string; label: string }[] =>
	Object.entries(saved).flatMap(([id, answer]) => (switchMoves(id) && !("value" in answer) ? [{ id, label: labelOf(id) }] : []));

/** Whether a setting's value says there is none of it. */
export function holdsNothing(id: string, answer: Answer | undefined): boolean {
	if (!answer || !("value" in answer) || leftOut(id, answer)) return false;
	if (answer.value === null) return true;
	// A list is judged whole: the names it gives leave out what has none, an invitation to an e-mail address.
	const list = Array.isArray(answer.value) ? answer.value : ENTRIES.get(id)?.items?.(answer.value);
	return list?.length === 0;
}

/** The page of a setting below the repo's address. */
const linkOf = (repo: string, id: string): string => {
	const page = INVENTORY.find((entry) => entry.id === id)?.page;
	return `https://github.com/${repo}/${page ?? (id.startsWith("actions.") ? "settings/actions" : "settings")}`;
};

/** The setting and what stands in the way of reading it. */
const gapText = ({ id, said }: Gap): string => `${labelOf(id)}: ${said}`;

/** A setting the approval names, and whether only who is meant in it couldn't be read. */
const covered = (gap: Gap, named: readonly NamedUnread[]): boolean =>
	named.some(({ id, who, found }) => id === gap.id && (!who || !!gap.kinds) && (!gap.found || !!found));

/** The settings read now that aren't read in full and that `named` doesn't cover. */
export const gapsBeside = (now: SavedSettings, named: readonly NamedUnread[]): Gap[] => gapsOf(now).filter((gap) => !covered(gap, named));

/** What the call names, as the approval keeps it. */
export const namedUnreadOf = (unread: readonly string[], now: SavedSettings): NamedUnread[] =>
	unread.map((id) => {
		const answer = now[id];
		const gap = answer && gapOf(id, answer);
		return { id, ...(gap?.kinds ? { who: true as const } : {}), ...(gap?.found ? { found: true as const } : {}) };
	});

/**
 * Why a delete doesn't go on over settings that aren't read in full and aren't named in `unread`, with the way on.
 * `named`: what the approval names; without any it is kept.
 */
export function gapRefusal(repo: string, gaps: Gap[], named: readonly NamedUnread[], at: "reserve" | "use"): string {
	const ids = JSON.stringify([...new Set([...named, ...gaps].map(({ id }) => id))]);
	if (at === "use") {
		if (named.length === 0) return `${gaps.map(gapText).join("; ")}. Call again, or reserve again with unread: ${ids}.`;
		const each = gaps.map(({ id, said, kinds, found }) => {
			const now = found ? "now shows that there is one, and it can't be read" : "can't be read any more";
			return `${labelOf(id)} ${kinds ? `now ${said}` : now}`;
		});
		return `${each.join("; ")}, so the approval is void. Reserve the delete again.`;
	}
	const needed = new Set(gaps.flatMap(({ needs }) => needs ?? []));
	if (needed.has("Administration: read and write")) needed.delete("Administration");
	const ask = needed.size > 0 ? `Grant the scrub PAT ${[...needed].join(" and ")} and call again; or ask` : "Ask";
	const links = gaps.map(({ id }) => linkOf(repo, id)).join(" and ");
	return `${gaps.map(gapText).join("; ")}. ${ask} the owner in the chat to look at ${links}, note down what is there, and reserve with unread: ${ids}.`;
}

/**
 * Why `unread` can't be taken as it is, by the position and never the value: each entry is a setting this version reads,
 * once, and one that isn't read in full now.
 */
export function namedRefusal(unread: readonly string[], now: SavedSettings): string | undefined {
	for (const [i, id] of unread.entries()) {
		const at = `unread number ${i + 1}`;
		if (!ENTRIES.has(id) && id !== "code.refs") return `${at} is not a setting this version reads`;
		const first = unread.indexOf(id);
		if (first < i) return `${at} repeats number ${first + 1}`;
		const answer = now[id];
		if (!answer || !gapOf(id, answer)) return `${at} names a setting that was read; leave it out`;
	}
	return undefined;
}

/** What an approval says of each named setting, before its code. `saved` is what the snapshot has. */
export function unreadLines(repo: string, unread: readonly string[], now: SavedSettings, saved: SavedSettings | undefined) {
	const lines = unread.flatMap((id): [string, string][] => {
		const answer = now[id];
		const gap = answer && gapOf(id, answer);
		if (!gap) return [];
		const look = `Look at the page before you give the code: ${linkOf(repo, id)}`;
		if (gap.kinds) return [[id, `${labelOf(id)} names ${gap.why} (${gap.kinds.join(", ")}). Who it is will be lost. ${look}`]];
		const before = saved?.[id];
		const held = before && "value" in before && !gapOf(id, before) ? " The snapshot has what it held then; a later change is lost." : "";
		const lost = gap.found ? "There is one, and it is lost." : "It is lost if there is any.";
		return [[id, `${labelOf(id)} couldn't be read (${gap.why}). ${lost}${held} ${look}`]];
	});
	return Object.fromEntries(lines);
}

/** What `finish` and manual.md say of the settings the delete was sent without, `undefined` when there were none. */
export function notReadLine(repo: string, unread: readonly string[] | undefined): string | undefined {
	if (!unread?.length) return undefined;
	const each = unread.map((id) => `${labelOf(id)} (${linkOf(repo, id)})`);
	return `A delete was sent without reading these, so put back by hand what was noted: ${each.join(", ")}.`;
}
