/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/narrow.ts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:30-08:00 (1796802570)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The seams' narrowing helpers (round-2 review item 1): every value the compiler cannot
 * check on its own is narrowed through one of these type predicates — no `as` casts and
 * no non-null assertions anywhere in the scrub seams.
 */

import type { ChainArchive } from "./types.ts";

/** A record the compiler can index: true only for a non-null object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/** An array of records (the REST lists' and the store's item shapes). */
export function isRecordArray(value: unknown): value is Array<Record<string, unknown>> {
	return Array.isArray(value) && value.every((item) => isRecord(item));
}

/** A time as its whole second; one that can't be read throws. */
export function secondOf(time: string, what: string): number {
	const ms = Date.parse(time);
	if (Number.isNaN(ms)) throw new Error(`${what} (${JSON.stringify(time)}) is not a time`);
	return Math.floor(ms / 1000);
}

/** An unknown throw value's message, without ever casting it. */
export function errMessage(err: unknown): string {
	if (err instanceof Error) return err.message;
	if (isRecord(err) && typeof err.message === "string") return err.message;
	return String(err);
}

/** An unknown error value's HTTP status, when it carries one (Octokit's RequestError). */
export function errStatus(err: unknown): number | undefined {
	if (!isRecord(err) || typeof err.status !== "number") return undefined;
	return err.status;
}

/**
 * The status of an answer GitHub really gave. A real answer carries `response`. Octokit gives its own
 * network errors and timeouts status 500 without a `response`, and those are no answer. The library never
 * makes any other status without a `response` itself; one that arrives (a test double, another client) counts as answered.
 */
export function answerStatus(err: unknown): number | undefined {
	if (!isRecord(err)) return undefined;
	if (isRecord(err.response) && typeof err.response.status === "number") return err.response.status;
	if (typeof err.status === "number" && err.status !== 500) return err.status;
	return undefined;
}

/** A record's string field, undefined when absent or mistyped. */
export function str(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

/** A record's number field, undefined when absent or mistyped. */
export function num(value: unknown): number | undefined {
	return typeof value === "number" ? value : undefined;
}

/**
 * A typed object's own keys (round-2 review item 1): Object.keys returns string[] and
 * TypeScript cannot prove the keys are `keyof T` even though they are — the ONE cast
 * this review's gate names, hoisted here so it exists exactly once with its reason.
 */
export function keysOf<T extends object>(value: T): Array<keyof T> {
	return Object.keys(value) as Array<keyof T>;
}

/** An fs error's errno code, when the error carries one (NodeJS.ErrnoException). */
export function errnoCode(err: unknown): string | undefined {
	if (!isRecord(err) || typeof err.code !== "string") return undefined;
	return err.code;
}

/** The archive file's shape as the store reads it: every issue is validated whole, so
 * the archive — the only copy of deleted issues — fails closed on any drift. */
export function isChainArchive(v: unknown): v is ChainArchive {
	if (!isRecord(v) || (v.version !== 1 && v.version !== 2) || typeof v.chain !== "string" || !Array.isArray(v.issues)) return false;
	if (v.version === 2 && (typeof v.scrubId !== "string" || typeof v.oldId !== "number" || !Number.isSafeInteger(v.oldId))) return false;
	return v.issues.every((issue) => {
		if (!isRecord(issue) || typeof issue.originalNumber !== "number" || typeof issue.nodeId !== "string") return false;
		if (issue.title !== null && typeof issue.title !== "string") return false;
		if (issue.body !== null && typeof issue.body !== "string") return false;
		if (typeof issue.state !== "string") return false;
		if (issue.author !== undefined && typeof issue.author !== "string") return false;
		if (issue.movedBack !== undefined && typeof issue.movedBack !== "boolean") return false;
		if (issue.createdAt !== null && typeof issue.createdAt !== "string") return false;
		if (issue.closedAt !== null && typeof issue.closedAt !== "string") return false;
		if (!Array.isArray(issue.labels) || !issue.labels.every((l) => typeof l === "string")) return false;
		if (
			!Array.isArray(issue.comments) ||
			!issue.comments.every(
				(c) =>
					isRecord(c) &&
					typeof c.id === "number" &&
					typeof c.author === "string" &&
					typeof c.body === "string" &&
					typeof c.createdAt === "string"
			)
		)
			return false;
		return typeof issue.archivedAt === "string";
	});
}
