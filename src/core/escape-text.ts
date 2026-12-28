/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/escape-text.ts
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

/** The first `most` of `names`, escaped, and how many there are besides. */
export function namedUpTo(names: readonly string[], most: number, separator = ", "): string {
	const more = names.length - most;
	return `${names.slice(0, most).map(escapeText).join(separator)}${more > 0 ? ` and ${more} more` : ""}`;
}

/** `text` with each of those characters written as \uXXXX; escaping twice changes nothing more. */
export function escapeText(text: string): string {
	return text.replace(UNSAFE_CHARS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
