/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-holding-harness.mts
 *	@Date: 2026-12-24T00:00:00-08:00 (1798099200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T00:00:00-08:00 (1798099200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The batch harness with the holding repo's full name resolved, for the texts and reads that name it. */

import { harness } from "./scrub-batch-harness.mjs";

export function holdingHarness(seed: Parameters<typeof harness>[0], holdingRepo: string): ReturnType<typeof harness> {
	const h = harness(seed);
	(h.service as unknown as { holdingRepoName: string }).holdingRepoName = holdingRepo;
	return h;
}
