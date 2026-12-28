/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/token-refused.ts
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

/** What is said of a token of scrub's that GitHub refuses: which one, and the command that renews it. */

/** Scrub's own token, and the one it reads packages with. */
export type ScrubToken = "scrub" | "packages";

/** The command that puts a new token in place of one. */
export const renewCommand = (token: ScrubToken): string => `sudo gh-broker scrub renew${token === "packages" ? " packages" : ""}`;

/** A sentence that is said only of a refused token, after its lead. */
export const tail = (lead: string, refused: string | undefined): string => (refused === undefined ? "" : `${lead}${refused}`);

/** The sentence for a refused token, or undefined for any other failure. A token that ran out names no end date any
 * more, so its 401 is how it is found. */
export function tokenRefused(err: unknown, token: ScrubToken): string | undefined {
	if (typeof err !== "object" || err === null || !("status" in err) || err.status !== 401) return undefined;
	return `GitHub refused the ${token} token as expired or revoked (401); renew it with: "${renewCommand(token)}"`;
}
