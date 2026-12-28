/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/token-end.ts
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

/**
 * The end date of scrub's two tokens, as GitHub's answers name it, and what is said about it:
 * in session_status, in an opening's approval, and in every refusal of a token (401).
 */

import type { Octokit } from "@octokit/core";
import { headerOf, headersOf } from "../core/verbs/scrub/rest.ts";
import { renewCommand, tokenRefused, type ScrubToken } from "../core/verbs/scrub/token-refused.ts";

export { renewCommand, type ScrubToken };

const HEADER = "github-authentication-token-expiration";
/** From how long before its end a token is spoken of. */
const SOON = 14 * 86_400_000;

/** A token's end in milliseconds, or undefined where the answer names none the broker can read. */
export function tokenEnd(headers: unknown): number | undefined {
	const value = headerOf({ headers }, HEADER, HEADER);
	if (value === undefined) return undefined;
	const [, date, time, zone] = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (UTC|[+-]\d{4})$/.exec(String(value)) ?? [];
	if (date === undefined || time === undefined || zone === undefined) return undefined;
	const at = Date.parse(`${date}T${time}${zone === "UTC" ? "Z" : `${zone.slice(0, 3)}:${zone.slice(3)}`}`);
	return Number.isNaN(at) ? undefined : at;
}

/** A moment as the person reads it, to the minute. */
export const endStamp = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** What the answers so far have said. Kept in memory: the broker's first reads after a start say it again. */
export class TokenEnds {
	private readonly seen = new Map<ScrubToken, number>();
	/** What was said of the last refusal of scrub's own token, until it answers again. */
	refused: string | undefined;

	/** One answer's headers. A refusal names no end, so only an answer that isn't one takes a date back. */
	note(token: ScrubToken, headers: unknown, answered: boolean): void {
		if (answered && token === "scrub") this.refused = undefined;
		const end = tokenEnd(headers);
		if (end !== undefined) this.seen.set(token, end);
		else if (answered) this.seen.delete(token);
	}

	private soon(now: number): Array<[ScrubToken, number]> {
		return [...this.seen].filter(([, end]) => end - now <= SOON);
	}

	/** The `tokens` of session_status. */
	report(now: number): Array<{ token: ScrubToken; ends: string }> {
		return this.soon(now).map(([token, end]) => ({ token, ends: new Date(end).toISOString() }));
	}

	/** The lines under an opening's approval. `seconds` is how long the sessions asked for may run. */
	lines(now: number, seconds: number, batch = false): string[] {
		return this.soon(now).map(([token, end]) => {
			const renew = `"${renewCommand(token)}"`;
			if (end <= now) return `The ${token} token ended ${endStamp(end)}. Renew it with: ${renew}`;
			const ends = `The ${token} token ends ${endStamp(end)}`;
			if (end >= now + seconds * 1000) return `${ends}. Renew it with: ${renew}`;
			return `${ends}, before ${batch ? "these sessions do" : "this session does"}. Renew it first: ${renew}`;
		});
	}
}

/** Every client over the scrub token goes through here: its answers name the end, and a 401 says how to renew. */
export function watchScrubClient(octokit: Octokit, ends?: TokenEnds): Octokit {
	octokit.hook.wrap("request", async (request, options) => {
		try {
			const res = await request(options);
			ends?.note("scrub", res.headers, true);
			return res;
		} catch (err) {
			ends?.note("scrub", headersOf(err), false);
			const refused = tokenRefused(err, "scrub");
			if (refused !== undefined && err instanceof Error) {
				if (ends) ends.refused = refused;
				err.message += ` - ${refused}`;
			}
			throw err;
		}
	});
	return octokit;
}
