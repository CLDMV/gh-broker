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

/**
 * Whether a text is "plain": letters, digits and `_ @ % + = : , . / -` only. A plain value can sit in a
 * command a person pastes into a shell without quoting.
 */
export function isPlain(value: string): boolean {
	return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value);
}
