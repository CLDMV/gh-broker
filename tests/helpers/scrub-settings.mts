/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/scrub-settings.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { READ_SETTINGS, type Answer } from "../../src/core/verbs/scrub/settings.ts";

/** Every row was read, and the repo has none of it. */
export const NO_SETTINGS: Record<string, Answer> = Object.fromEntries(
	[...Object.keys(READ_SETTINGS), "code.refs"].map((id) => [id, { value: id === "repo.topics" ? { topics: [] } : [] }])
);
