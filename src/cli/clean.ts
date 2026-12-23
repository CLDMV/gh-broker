/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/clean.ts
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

import { isPlain } from "../core/plain.ts";

/**
 * Text that came from an agent, made fit to print on a terminal: control characters (C0, DEL and C1,
 * where U+009B is CSI on some terminals), the line and paragraph separators, the bidirectional
 * controls and the zero-width and invisible format characters each become "?". Ordinary names,
 * including other scripts, stay as they are.
 */
/* eslint-disable no-control-regex -- blanking control characters is the point */
const UNSAFE = /[\x00-\x1f\x7f\x80-\x9f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
/* eslint-enable no-control-regex */

export const clean = (s: string = ""): string => s.replace(UNSAFE, "?");

/** What is printed in place of an agent's name that is not shown. */
export const NOT_SHOWN = "(name not shown)";

/** The longest agent-written name that is shown. */
export const MAX_SHOWN = 200;

/** An agent-written name (session, folder, socket, key) as printed: itself when it is plain and at most {@link MAX_SHOWN} characters, otherwise {@link NOT_SHOWN}. */
export const shown = (s: string = ""): string => (isPlain(s) && s.length <= MAX_SHOWN ? s : NOT_SHOWN);
