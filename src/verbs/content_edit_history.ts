/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/verbs/content_edit_history.ts
 *	@Date: 2026-11-29T00:00:00-08:00 (1795939200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-29T23:17:05-08:00 (1796023025)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The content_edit_history verb moved whole to the library half (src/core/verbs/content_edit_history.ts, design #175
 * §1's verbs row); this shim re-exports it so the old import path keeps working.
 */

export * from "../core/verbs/content_edit_history.ts";
