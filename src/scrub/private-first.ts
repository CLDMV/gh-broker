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
import type { SavedSettings } from "./saved-settings.ts";
import type { ChainRecord, NamedUnread, PrivateRecord } from "./types.ts";

export const PROTECTION = "rules.branch-protection";

/** What an opening's approval says of branch protection it names as unread. */
export const PROTECTION_LOST = "Branch protection — could not be read. If there is any, it is gone for good once the repo is private.";

/** What an opening's approval says it can lose: what it names as unread. */
export const lostWith = (named: readonly unknown[]): string[] => (named.length > 0 ? [PROTECTION_LOST] : []);

/** Which of the chain's two repos is at its name: the original until its delete is confirmed. */
export const whichRepo = (chain: Pick<ChainRecord, "delete">): "original" | "recreated" =>
	chain.delete.confirmed === null ? "original" : "recreated";

/** Whether a move goes into the recreated repo: a move back once the delete is confirmed. */
export const intoRecreated = (chain: Pick<ChainRecord, "delete">, to: "holding" | "back"): boolean =>
	to === "back" && whichRepo(chain) === "recreated";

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
