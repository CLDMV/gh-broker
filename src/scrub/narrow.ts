/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/narrow.ts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796208000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The seams' narrowing helpers (round-2 review item 1): every value the compiler cannot
 * check on its own is narrowed through one of these type predicates — no `as` casts and
 * no non-null assertions anywhere in the scrub seams.
 */

/** A record the compiler can index: true only for a non-null object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/** An array of records (the REST lists' and the store's item shapes). */
export function isRecordArray(value: unknown): value is Array<Record<string, unknown>> {
	return Array.isArray(value) && value.every((item) => isRecord(item));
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

/** A record's string field, undefined when absent or mistyped. */
export function str(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

/** A record's number field, undefined when absent or mistyped. */
export function num(value: unknown): number | undefined {
	return typeof value === "number" ? value : undefined;
}
