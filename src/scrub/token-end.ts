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
import { errStatus } from "./narrow.ts";

/** Scrub's own token, and the one it reads packages with. */
export type ScrubToken = "scrub" | "packages";

/** The command that puts a new token in place of one. */
export const renewCommand = (token: ScrubToken): string => `sudo gh-broker scrub renew${token === "packages" ? " packages" : ""}`;

/** How a refusal of a token ends. A token that ran out names no end date any more, so this is how it is found. */
export const tokenRefused = (token: ScrubToken): string => `GitHub refused the ${token} token (401); renew it with: ${renewCommand(token)}`;

const HEADER = "github-authentication-token-expiration";
const DAY = 86_400_000;
/** From how long before its end a token is spoken of. */
const SOON = 14 * DAY;

/** A token's end in milliseconds, "unreadable" for a value of another shape, undefined where the answer names none. */
export type TokenEnd = number | "unreadable" | undefined;

export function tokenEnd(headers: unknown): TokenEnd {
	const value = headerOf({ headers }, HEADER, HEADER);
	if (value === undefined) return undefined;
	const [, date, time, zone] = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (UTC|[+-]\d{4})$/.exec(String(value)) ?? [];
	if (date === undefined || time === undefined || zone === undefined) return "unreadable";
	const at = Date.parse(`${date}T${time}${zone === "UTC" ? "Z" : `${zone.slice(0, 3)}:${zone.slice(3)}`}`);
	return Number.isNaN(at) ? "unreadable" : at;
}

/** A moment as the person reads it, to the minute. */
export const endStamp = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** What the answers so far have said. Kept in memory: the broker's first reads after a start say it again. */
export class TokenEnds {
	private readonly seen = new Map<ScrubToken, number | "unreadable">();

	/** One answer's headers. A refusal names no end, so only an answer that isn't one takes a date back. */
	note(token: ScrubToken, headers: unknown, answered: boolean): void {
		const end = tokenEnd(headers);
		if (end !== undefined) this.seen.set(token, end);
		else if (answered) this.seen.delete(token);
	}

	private soon(now: number): Array<[ScrubToken, number | "unreadable"]> {
		return [...this.seen].filter(([, end]) => end === "unreadable" || end - now <= SOON);
	}

	/** The `tokens` of session_status. */
	report(now: number): Array<{ token: ScrubToken; ends: string } | { token: ScrubToken; unreadable: true }> {
		return this.soon(now).map(([token, end]) =>
			end === "unreadable" ? { token, unreadable: true } : { token, ends: new Date(end).toISOString() }
		);
	}

	/** The lines under an opening's approval. `seconds` is how long the sessions asked for may run. */
	lines(now: number, seconds: number): string[] {
		return this.soon(now).map(([token, end]) => {
			if (end === "unreadable") return `GitHub named an end date for the ${token} token that the broker can't read.`;
			const renew = renewCommand(token);
			if (end <= now) return `The ${token} token ended ${endStamp(end)}. Renew it with: ${renew}`;
			if (end < now + seconds * 1000) return `The ${token} token ends ${endStamp(end)}, before this session does. Renew it first: ${renew}`;
			const days = Math.floor((end - now) / DAY);
			const left = days === 0 ? "in less than a day" : `in ${days} day${days === 1 ? "" : "s"}`;
			return `The ${token} token ends ${endStamp(end)}, ${left}. Renew it with: ${renew}`;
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
			if (errStatus(err) === 401 && err instanceof Error) err.message += ` - ${tokenRefused("scrub")}`;
			throw err;
		}
	});
	return octokit;
}
