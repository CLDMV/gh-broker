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

/** Whether the original was public when the scrub began: the snapshot, or the note of the switch. */
export function wasPublic(chain: Pick<ChainRecord, "private" | "snapshot">): boolean {
	const meta = chain.snapshot?.kinds.meta;
	return chain.private?.asked !== undefined || (isRecord(meta) && meta.private === false);
}

/** The entries of `from` whose names depend on the repo being public. */
const marked = <T>(from: Record<string, T> | undefined): Record<string, T> =>
	Object.fromEntries(Object.entries(from ?? {}).filter(([name]) => switchMoves(name)));

type Read = Pick<ChainSnapshot, "kinds" | "settings">;

/** Public before, and no earlier answers taken: what a private repo doesn't show was never read. */
export const nothingTaken = (chain: Pick<ChainRecord, "private">): boolean => chain.private?.kept?.why !== undefined;

/** A reading to be saved, with what a private repo no longer shows kept from the chain's snapshot or an earlier scrub. Once
 * the switch was asked for those answers stay, and before that only a reading made in public replaces them. */
export function withKept(chain: Pick<ChainRecord, "private" | "snapshot">, read: Read, readPublic: boolean): Read {
	const before: KeptSettings | undefined = chain.snapshot ?? chain.private?.kept;
	const asked = chain.private?.asked !== undefined;
	if (!before || (chain.snapshot && !wasPublic(chain))) return read;
	const meta = read.kinds.meta;
	const kinds = wasPublic(chain) && isRecord(meta) ? { ...read.kinds, meta: { ...meta, private: false } } : read.kinds;
	if (!chain.snapshot && nothingTaken(chain)) return { kinds, settings: unshown(read.settings) };
	if (chain.snapshot && !asked && readPublic) return { ...read, kinds };
	const answers = Object.entries(marked(before.settings)).filter(
		([id, saved]) => !(readPublic && gapOf(id, saved) && read.settings?.[id] && !gapOf(id, read.settings[id]))
	);
	const settings = read.settings && { ...read.settings, ...Object.fromEntries(answers) };
	const rules = before.settings?.[PROTECTION] && keptProtection(true, before.settings, read.settings, readPublic)?.[PROTECTION];
	return {
		// Where nothing was taken over, the lists saved before say nothing about what a public repo shows.
		kinds: { ...kinds, ...(nothingTaken(chain) && readPublic ? {} : marked(before.kinds)) },
		...(settings ? { settings: rules ? { ...settings, [PROTECTION]: rules } : settings } : {})
	};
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

/**
 * What a new chain of a still-private repo takes over, and the scrubs with every earlier note of that repo marked as passed
 * on, for the one save that creates the chain. The newest by its opening counts: the repo was public in between.
 */
export function takeOver(
	scrubs: ScrubState["scrubs"],
	repoId: number,
	at: string
): { scrubs: ScrubState["scrubs"]; record?: Pick<PrivateRecord, "asked" | "at" | "kept"> } {
	const opened = (chain: ChainRecord): string => chain.sessions[0]?.openedAt ?? chain.private?.asked ?? "";
	const earlier = Object.values(scrubs)
		.flatMap((scrub) => scrub.chains)
		.filter(
			(chain) => chain.oldId === repoId && chainOver(chain) && chain.private?.asked !== undefined && chain.private.passed === undefined
		)
		.sort((one, other) => opened(other).localeCompare(opened(one)));
	const [from] = earlier;
	if (!from) return { scrubs };
	const source: KeptSettings | undefined = from.snapshot?.settings ? from.snapshot : from.private?.kept;
	const kept =
		source?.settings && !nothingTaken(from)
			? { kinds: marked(source.kinds), settings: marked(source.settings) }
			: { kinds: {}, why: NOT_TAKEN };
	const { asked, at: switched } = from.private ?? {};
	const passed = (chain: ChainRecord): ChainRecord =>
		earlier.includes(chain) ? { ...chain, private: { ...chain.private, passed: at } } : chain;
	return {
		scrubs: Object.fromEntries(Object.entries(scrubs).map(([id, scrub]) => [id, { ...scrub, chains: scrub.chains.map(passed) }])),
		record: { ...(asked !== undefined ? { asked } : {}), ...(switched !== undefined ? { at: switched } : {}), kept }
	};
}

/** What was never read, where nothing was taken over. An environment that is listed is left out; none listed says nothing. */
export function neverReadLine(chain: Pick<ChainRecord, "private" | "snapshot">): string | undefined {
	if (!nothingTaken(chain)) return undefined;
	const environments = chain.snapshot?.kinds.environments;
	const names = hiddenRows(chain.snapshot?.settings ?? {}).map(({ label }) => label);
	if (!Array.isArray(environments) || environments.length === 0) names.push(labelOf("rules.environments"));
	return `Never read, and gone after the delete if there was any: ${names.join(", ")}.`;
}

/** What a delete's approval says the switch to private has changed or taken. */
export function lostToSwitch(chain: ChainRecord, set: DestructionSet, mark: (text: string) => string): string[] {
	const lines: string[] = [];
	const { snapshot } = chain;
	const saved = snapshot?.settings ?? {};
	const read = snapshot?.switched;
	const changed = read ? switchedList(saved, read.settings, mark) : [];
	if (read && changed.length > 0)
		lines.push(`Changed when the repo became private (read ${pacificStamp(read.at)}): ${changed.join(", ")}.`);
	const never = neverReadLine(chain);
	if (never) lines.push(never);
	if (!wasPublic(chain)) return lines;
	const opening = chain.destructionSet;
	const forks = opening?.forks ?? 0;
	if (forks > 0 && set.forks === 0)
		lines.push(`${forks} public forks were cut off when the repo became private. They stay public and keep the old content.`);
	const advisories = opening?.securityAdvisories ?? 0;
	if (advisories > 0 && set.securityAdvisories === 0)
		lines.push(
			`The repo had ${advisories} security advisories when the scrub opened. A private repo doesn't show them, and they are gone after the delete.`
		);
	return lines;
}

/** What is said of a repo the scrub made private and whose original is still there. */
export function madePrivate(chain: Pick<ChainRecord, "private" | "delete">): string | undefined {
	const { asked, at } = chain.private ?? {};
	if (asked === undefined || chain.delete.confirmed !== null) return undefined;
	if (at !== undefined) return `The scrub made this repo private on ${pacificDate(at)}. It was public before.`;
	return `The scrub asked GitHub on ${pacificDate(asked)} to make this repo private. GitHub never confirmed it.`;
}

/** {@link madePrivate} for a chain with no issue in holding. */
export const unmovedNote = (chain: ChainRecord): string | undefined =>
	issuesInHolding(chain).length === 0 ? madePrivate(chain) : undefined;
