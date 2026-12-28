/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/escape-text.ts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** Characters that can end a line, reorder text or hide it: C0 and C1 controls, line and
 * paragraph separators, zero-width and bidirectional marks and isolates. */
// eslint-disable-next-line no-control-regex -- escaping control characters is the point
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** `text` with each of those characters written as \uXXXX; escaping twice changes nothing more. */
export function escapeText(text: string): string {
	return text.replace(UNSAFE_CHARS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** A scrub command to copy, a `\\uXXXX`, or one character: the pieces a text is cut between. */
const UNITS = /sudo gh-broker scrub [a-z-]+(?: [\w./<>-]{1,140}){0,4}|\\u[0-9a-f]{4}|[\s\S]/gu;

/** The longest halt reason shown, and the longest upstream error kept inside one. */
const REASON_LIMIT = 2000;
export const UPSTREAM_LIMIT = 300;

const TOKEN_SHAPES = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|npm_[A-Za-z0-9]{20,})\b/g;
/** An HTML page, or what is left of one that was cut off. */
const HTML_PAGE = /<(?:!doctype html|html)\b[\s\S]*<\/html\s*>|<(?:!doctype html|html)\b[\s\S]*$/gi;

/**
 * A halt's reason, the upstream error that goes into one, or a failed batch item's reason, as
 * it is kept and shown: an HTML
 * page dropped, token-like text masked, characters escaped, and the middle cut out above
 * `limit`, so that the way out at the end stays. Applying it twice changes nothing more.
 */
export function cleanHaltText(text: string, limit = REASON_LIMIT): string {
	const clean = escapeText(text.replace(HTML_PAGE, "[HTML page]").replace(TOKEN_SHAPES, "[masked]"));
	if (clean.length <= limit) return clean;
	const mark = " [cut] ";
	const room = limit - mark.length;
	const units = clean.match(UNITS)!;
	let head = "";
	for (let i = 0; head.length + units[i]!.length <= Math.ceil(room / 2); i++) head += units[i];
	let tail = "";
	for (let i = units.length - 1; tail.length + units[i]!.length <= room - head.length; i--) tail = units[i] + tail;
	return head + mark + tail;
}

/** `text` as a sentence, so that one that follows doesn't run into it: with a full stop unless it ends like one. */
export function sentence(text: string): string {
	return /[.!?…]$|\.[)\]]$/.test(text) ? text : `${text}.`;
}

/** A scrub command's words as printed for root: after `--`, which ends the flags, when one of them starts with a dash. */
export const scrubWords = (words: string[]): string[] => (words.some((w) => w.startsWith("-")) ? ["--", ...words] : words);
