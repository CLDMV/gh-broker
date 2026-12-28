/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/own-write.ts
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

/**
 * The audit row of a write to GitHub that scrub makes on its own, with no call asking for it (#495): what was to be
 * done, in which repo, for which chain, and how it ended.
 */

import { audit } from "../audit.ts";
import { SCRUB_TOOL } from "../core/verbs/scrub/actions.ts";
import { errStatus } from "./narrow.ts";

export interface OwnWrite {
	action: string;
	what: string;
	repo: string | undefined;
	scrubId: string;
	chain: string;
}

/** Sends the write and writes its row. A failed write is thrown on as it came. */
export async function ownWrite({ action, what, repo, scrubId, chain }: OwnWrite, send: () => Promise<void>): Promise<void> {
	const row = (ok: boolean, ended: string): void =>
		audit({
			tool: SCRUB_TOOL,
			decision: "custom",
			ok,
			detail: `${what}: ${ended}`,
			...(repo === undefined ? {} : { repo }),
			scrub: { action, scrubId, chain, ...(repo === undefined ? {} : { target: repo }) }
		});
	try {
		await send();
	} catch (err) {
		const status = errStatus(err);
		row(false, status === undefined ? "no answer from GitHub" : `GitHub answered ${status}`);
		throw err;
	}
	row(true, "done");
}
