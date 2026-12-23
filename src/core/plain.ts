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
