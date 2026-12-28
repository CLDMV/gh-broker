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

import type { SavedSettings } from "./saved-settings.ts";
import type { ChainRecord, NamedUnread, PrivateRecord } from "./types.ts";

export const PROTECTION = "rules.branch-protection";

/** What an opening's approval says of branch protection it names as unread. */
export const PROTECTION_LOST = "Branch protection — could not be read. If there is any, it is gone for good once the repo is private.";

/** Which of the chain's two repos is at its name: the original until its delete is confirmed. */
export const whichRepo = (chain: Pick<ChainRecord, "delete">): "original" | "recreated" =>
	chain.delete.confirmed === null ? "original" : "recreated";

/** What an opening's approval puts on its chain, in the save that uses the code. One that doesn't say the broker makes
 * the repo private changes nothing. */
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

const holdsRules = (answer: SavedSettings[string] | undefined): boolean =>
	answer !== undefined && "value" in answer && Array.isArray(answer.value) && answer.value.length > 0;

/**
 * The settings to save over the saved ones. Once the broker has asked GitHub for the switch, the switch may have taken
 * the branch protection with it, and the saved rules are then the only copy: only a reading made while the repo read as
 * public, and that holds rules, replaces them.
 */
export function keptProtection(
	asked: boolean,
	saved: SavedSettings | undefined,
	read: SavedSettings | undefined,
	readPublic: boolean
): SavedSettings | undefined {
	const before = saved?.[PROTECTION];
	if (!asked || !before || !holdsRules(before)) return read;
	if (readPublic && holdsRules(read?.[PROTECTION])) return read;
	return { ...read, [PROTECTION]: before };
}

/** The copies a private repo may no longer give, made before the switch. Nothing is copied or refused yet: the wiki's and
 * the security advisories' pieces fill this in, and no release goes out before they have. */
export async function copiesBeforePrivate(___chain: ChainRecord): Promise<void> {}
