/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/private-first.ts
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

/** What making a public original private, before any issue moves, is decided by. */

import { isRecord } from "../core/verbs/scrub/rest.ts";
import type { Answer } from "../core/verbs/scrub/settings.ts";
import type { DestructionSet } from "../core/verbs/scrub/destruction.ts";
import { chainOver, issuesInHolding, pacificDate, pacificStamp } from "./reservations.ts";
import { gapOf, hiddenRows, holdsNothing, labelOf, switchedList, switchMoves, type SavedSettings } from "./saved-settings.ts";
import type { ChainRecord, ChainSnapshot, KeptSettings, NamedUnread, PrivateRecord, ScrubState } from "./types.ts";

export const PROTECTION = "rules.branch-protection";

/** What an opening's approval says of branch protection it names as unread. */
export const PROTECTION_LOST = "Branch protection — could not be read. If there is any, it is gone for good once the repo is private.";

/** What an opening's approval says it can lose: what it names as unread. */
export const lostWith = (named: readonly unknown[]): string[] => (named.length > 0 ? [PROTECTION_LOST] : []);

/** Which of the chain's two repos is at its name: the original until its delete is confirmed. */
export const whichRepo = (chain: Pick<ChainRecord, "delete">): "original" | "recreated" =>
	chain.delete.confirmed === null ? "original" : "recreated";

/** What an opening's approval puts on its chain. One that doesn't say the broker makes the repo private changes nothing. */
export function approvedPrivate(
	approval: { private?: true; unread?: NamedUnread[] },
	before: PrivateRecord | undefined,
	at: string
): PrivateRecord | undefined {
	if (!approval.private) return before;
	const { unread: ___replaced, ...kept } = before ?? {};
	const unread = approval.unread?.map(({ id }) => id) ?? [];
	return { ...kept, approved: at, ...(unread.length > 0 ? { unread } : {}) };
}

/** The branch protection rules of an answer; none for an answer that couldn't be read. */
const rulesOf = (answer: SavedSettings[string] | undefined): Record<string, unknown>[] =>
	answer && "value" in answer && Array.isArray(answer.value) ? answer.value.filter(isRecord) : [];

/** The patterns whose rule isn't the same in both answers. */
export function changedPatterns(one: SavedSettings[string] | undefined, other: SavedSettings[string] | undefined): string[] {
	const [a, b] = [rulesOf(one), rulesOf(other)];
	const only = (from: typeof a, into: typeof a) => from.filter((rule) => !into.some((o) => JSON.stringify(o) === JSON.stringify(rule)));
	return [...new Set([...only(a, b), ...only(b, a)].map((rule) => String(rule.pattern)))];
}

/** The settings to save over the saved ones. Once the switch was asked for, the saved rules may be the only copy: a reading
 * made in public adds and replaces rules by pattern, nothing saved disappears, a reading without rules replaces nothing. */
export function keptProtection(
	asked: boolean,
	saved: SavedSettings | undefined,
	read: SavedSettings | undefined,
	readPublic: boolean
): SavedSettings | undefined {
	const before = saved?.[PROTECTION];
	if (!asked || !before) return read;
	const answer = read?.[PROTECTION];
	const rules = readPublic ? rulesOf(answer) : [];
	if (rules.length === 0) return { ...read, [PROTECTION]: before };
	const lost = rulesOf(before).filter((old) => !rules.some((rule) => rule.pattern === old.pattern));
	return { ...read, [PROTECTION]: { ...answer, value: [...rules, ...lost] } };
}

/** The copies a private repo may no longer give. Empty until the wiki's and the advisories' pieces: no release before. */
export async function copiesBeforePrivate(___chain: ChainRecord): Promise<void> {}

/** Whether the original was public when the scrub began: the snapshot, or the note of a switch, its own or taken over. */
export function wasPublic(chain: Pick<ChainRecord, "private" | "snapshot">): boolean {
	const meta = chain.snapshot?.kinds.meta;
	return chain.private?.asked !== undefined || chain.private?.kept !== undefined || (isRecord(meta) && meta.private === false);
}

/** The entries of `from` whose names depend on the repo being public. */
const marked = <T>(from: Record<string, T> | undefined): Record<string, T> =>
	Object.fromEntries(Object.entries(from ?? {}).filter(([name]) => switchMoves(name)));

type Read = Pick<ChainSnapshot, "kinds" | "settings">;

/** Public before, and no earlier answers taken: what a private repo doesn't show was never read. */
export const nothingTaken = (chain: Pick<ChainRecord, "private">): boolean => chain.private?.kept?.why !== undefined;

/** A reading to be saved, with what a private repo no longer shows kept. Before the switch is asked for, public readings replace it. */
export function withKept(chain: Pick<ChainRecord, "private" | "snapshot">, read: Read, readPublic: boolean): Read {
	const before: KeptSettings | undefined = chain.snapshot ?? chain.private?.kept;
	const asked = chain.private?.asked !== undefined;
	if (!before || (chain.snapshot && !wasPublic(chain))) return read;
	const meta = read.kinds.meta;
	const kinds = wasPublic(chain) && isRecord(meta) ? { ...read.kinds, meta: { ...meta, private: false } } : read.kinds;
	if (!chain.snapshot && nothingTaken(chain)) return { kinds, settings: unshown(read.settings) };
	if (chain.snapshot && !asked && readPublic) return { ...read, kinds };
	const answers = Object.entries(marked(before.settings)).map(([id, saved]) => [id, counted(id, saved, read.settings, readPublic)]);
	const settings = read.settings && { ...read.settings, ...Object.fromEntries(answers) };
	return {
		// Where nothing was taken over, the lists saved before say nothing about what a public repo shows.
		kinds: { ...kinds, ...(nothingTaken(chain) && readPublic ? {} : marked(before.kinds)) },
		...(settings ? { settings } : {})
	};
}

/** Which of a marked row's two answers is saved. A private repo's "none" or "not there" doesn't replace a kept gap. */
function counted(id: string, kept: Answer, read: SavedSettings | undefined, readPublic: boolean): Answer {
	const now = read?.[id];
	if (gapOf(id, kept)) return now && !gapOf(id, now) && (readPublic || !("unavailable" in now || holdsNothing(id, now))) ? now : kept;
	return id === PROTECTION ? (keptProtection(true, { [id]: kept }, read, readPublic)?.[id] ?? kept) : kept;
}

/** A reading of a private repo where nothing was taken over: its "none" of a marked setting says nothing. */
function unshown(read: SavedSettings | undefined): SavedSettings {
	return Object.fromEntries(
		Object.entries(read ?? {}).map(([id, answer]) => [
			id,
			switchMoves(id) && holdsNothing(id, answer) ? { unread: { why: "unsure", text: "a private repo doesn't show it" } } : answer
		])
	);
}

const NOT_TAKEN =
	"The earlier scrub that made this repo private has no readable saved settings, so none were taken. What a private repo doesn't show counts as not read.";

/** What a new chain takes over (only of a still-private repo, from the newest), and the scrubs with every earlier note passed on. */
export function takeOver(
	scrubs: ScrubState["scrubs"],
	repoId: number,
	at: string,
	isPrivate: boolean | undefined
): { scrubs: ScrubState["scrubs"]; record?: Pick<PrivateRecord, "asked" | "at" | "kept"> } {
	if (isPrivate === undefined) return { scrubs };
	const opened = (chain: ChainRecord): string => chain.sessions[0]?.openedAt ?? chain.private?.asked ?? "";
	const earlier = Object.values(scrubs)
		.flatMap((scrub) => scrub.chains)
		.filter((chain) => chain.oldId === repoId && chainOver(chain) && wasPublic(chain) && chain.private?.passed === undefined)
		.sort((one, other) => opened(other).localeCompare(opened(one)));
	const passed = (chain: ChainRecord): ChainRecord =>
		earlier.includes(chain) ? { ...chain, private: { ...chain.private, passed: at } } : chain;
	const marks = Object.fromEntries(Object.entries(scrubs).map(([id, scrub]) => [id, { ...scrub, chains: scrub.chains.map(passed) }]));
	const [from] = earlier;
	if (!isPrivate || !from) return { scrubs: marks };
	const source: KeptSettings | undefined = from.snapshot?.settings ? from.snapshot : from.private?.kept;
	const set = from.private?.kept?.counts ?? from.destructionSet;
	const kept: KeptSettings = {
		...(source?.settings && !nothingTaken(from)
			? { kinds: marked(source.kinds), settings: marked(source.settings) }
			: { kinds: {}, why: NOT_TAKEN }),
		...(set ? { counts: { forks: set.forks, securityAdvisories: set.securityAdvisories } } : {})
	};
	const { asked, at: switched } = from.private ?? {};
	return {
		scrubs: marks,
		record: { ...(asked !== undefined ? { asked } : {}), ...(switched !== undefined ? { at: switched } : {}), kept }
	};
}

/** What was never read of a repo that was public; with nothing taken over, the advisories and unlisted environments too. */
export function neverReadLine(chain: Pick<ChainRecord, "private" | "snapshot">): string | undefined {
	if (!wasPublic(chain)) return undefined;
	const names = hiddenRows(chain.snapshot?.settings ?? {}).map(labelOf);
	const environments = chain.snapshot?.kinds.environments;
	if (nothingTaken(chain)) {
		if (!Array.isArray(environments) || environments.length === 0) names.push(labelOf("rules.environments"));
		names.push(labelOf("security.advisories"));
	}
	return names.length === 0 ? undefined : `Never read, and gone after the delete if there was any: ${names.join(", ")}.`;
}

/** What a delete's approval says the switch to private has changed or taken. */
export function lostToSwitch(chain: ChainRecord, set: DestructionSet, mark: (text: string) => string): string[] {
	const lines: string[] = [];
	const { snapshot } = chain;
	const saved = snapshot?.settings ?? {};
	const read = snapshot?.switched;
	const changed = read ? switchedList(saved, read.settings, mark) : [];
	if (read && changed.length > 0)
		lines.push(
			`Different since the repo became private (read ${pacificStamp(read.at)}): ${changed.join(", ")}. A change somebody made in between is in this list too.`
		);
	const never = neverReadLine(chain);
	if (never) lines.push(never);
	if (!wasPublic(chain)) return lines;
	const opening = chain.private?.kept?.counts ?? chain.destructionSet;
	const forks = opening?.forks ?? 0;
	if (forks > 0 && set.forks === 0)
		lines.push(
			forks === 1
				? "1 public fork was cut off when the repo became private. It stays public and keeps the old content."
				: `${forks} public forks were cut off when the repo became private. They stay public and keep the old content.`
		);
	const advisories = opening?.securityAdvisories ?? 0;
	if (advisories > 0 && set.securityAdvisories === 0)
		lines.push(
			advisories === 1
				? "The repo had 1 security advisory when the scrub opened. A private repo doesn't show it, and it is gone after the delete."
				: `The repo had ${advisories} security advisories when the scrub opened. A private repo doesn't show them, and they are gone after the delete.`
		);
	return lines;
}

/** What is said of a repo a scrub made private and whose original is still there. */
export function madePrivate(chain: Pick<ChainRecord, "private" | "delete">): string | undefined {
	const { asked, at, kept } = chain.private ?? {};
	if (asked === undefined || chain.delete.confirmed !== null) return undefined;
	const who = kept ? "An earlier scrub" : "The scrub";
	if (at !== undefined) return `${who} made this repo private on ${pacificDate(at)}. It was public before.`;
	return `${who} asked GitHub on ${pacificDate(asked)} to make this repo private. GitHub never confirmed it.`;
}

/** {@link madePrivate} as a result's field, for a chain with no issue in holding. */
export function visibilityNote(chain: ChainRecord): { visibility?: string } {
	const note = issuesInHolding(chain).length === 0 ? madePrivate(chain) : undefined;
	return note === undefined ? {} : { visibility: note };
}
