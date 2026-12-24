/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/plain.ts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The characters a command line can carry as they are: letters, digits and `_ @ % + = : , . / -`. */
const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** Whether `text` is plain: non-empty and made only of the characters a command line carries as they are. */
export const isPlain = (text: string): boolean => PLAIN.test(text);

/** What is printed in place of a command-line argument that is not shown. */
export const ARGUMENT_NOT_SHOWN = "(argument not shown)";

/** A flag or a word as a name: letters, digits and dashes, at most 64 characters, with up to two leading dashes. */
const ARGUMENT_NAME = /^(?:--?)?[A-Za-z][A-Za-z0-9-]{0,63}$/;

/**
 * A command-line argument as it may be printed in an error or a step: the one place that decides.
 * Arguments are never quoted back whole. A flag is named up to its first `=` (`--all=x` is shown as
 * `--all`); a word is shown only when it is a plain name without an `=`; anything else, and
 * everything after the first `=`, is not shown.
 */
export function argument(arg: string): string {
	const eq = arg.indexOf("=");
	if (eq >= 0 && !arg.startsWith("-")) return ARGUMENT_NOT_SHOWN;
	return ARGUMENT_NAME.test(eq >= 0 ? arg.slice(0, eq) : arg) ? (eq >= 0 ? arg.slice(0, eq) : arg) : ARGUMENT_NOT_SHOWN;
}
