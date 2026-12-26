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

/** Quote one argument for a shell command line (bare when it needs no quoting). */
export const shellQuote = (arg: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`);

/** A scrub command's words as printed for root: after `--`, which ends the flags, when one of them starts with a dash. */
export const scrubWords = (words: string[]): string[] => (words.some((w) => w.startsWith("-")) ? ["--", ...words] : words);
