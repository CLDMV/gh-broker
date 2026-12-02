/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/github.ts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796208000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub service's GitHub reads (design #291 §3b/§4a): the seam the dispatcher works
 * through, and the daemon's implementation over the scrub credential. The seam exists so
 * the service's tests mock the reads outright — the underlying calls are the pure verbs in
 * src/core/verbs/scrub/ (one file per call), built here over an Octokit client made per
 * call from the scrub credential.
 */

import type { Octokit } from "@octokit/core";
import type { RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import { repoIdentity, splitFullName } from "../core/verbs/scrub/repo-id.ts";
import { readDestructionSet } from "../core/verbs/scrub/destruction.ts";
import { maxIssueNumber } from "../core/verbs/scrub/max-number.ts";
import { holdingIssueCount, readHoldingMarker, writeHoldingMarker, type HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import type { DestructionSet } from "./types.ts";

/** The GitHub reads the scrub service needs, by full name (owner/repo) or on the holding repo. */
export interface ScrubGithub {
	/** The repo's identity, or undefined when there is no such repo (404). Throws on any other failure. */
	identity(fullName: string): Promise<RepoIdentity | undefined>;
	/** The highest issue/PR number (0 when none). Throws on a failed request. */
	maxIssueNumber(fullName: string): Promise<number>;
	/** The destruction set (unread fields stay null). Throws on a failed request. */
	destructionSet(fullName: string): Promise<DestructionSet>;
	/** The open, non-PR issue count on the holding repo. Throws on a failed request. */
	holdingIssues(): Promise<number>;
	/** The SCRUB-LOCK.json marker on holding, or undefined when there is none. */
	holdingMarker(): Promise<{ sha: string; content: HoldingMarker } | undefined>;
	/** Write the marker (create, or replace with a sha). Throws on failure. */
	writeHoldingMarker(content: HoldingMarker, sha?: string): Promise<void>;
}

/** The daemon's implementation: every call gets a fresh Octokit over the scrub credential,
 * bounded by `timeoutMs` (design #291 review: a hung request must not wedge the store
 * mutex other sessions' ops queue behind) — the same bound the id seam carries. */
export function scrubGithub(octokit: () => Octokit, holdingRepo: string, opts: { timeoutMs?: number } = {}): ScrubGithub {
	const split = (fullName: string): { owner: string; repo: string } => {
		const parsed = splitFullName(fullName);
		if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
		return parsed;
	};
	const holding = split(holdingRepo);
	const signal = (): { signal: AbortSignal } | undefined => (opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : undefined);
	return {
		identity: (fullName) => {
			const parsed = split(fullName);
			return repoIdentity(octokit(), `${parsed.owner}/${parsed.repo}`, signal());
		},
		maxIssueNumber: (fullName) => {
			const { owner, repo } = split(fullName);
			return maxIssueNumber(octokit(), owner, repo, signal());
		},
		destructionSet: (fullName) => {
			const { owner, repo } = split(fullName);
			return readDestructionSet(octokit(), owner, repo, signal());
		},
		holdingIssues: () => holdingIssueCount(octokit(), holding.owner, holding.repo, signal()),
		holdingMarker: () => readHoldingMarker(octokit(), holding.owner, holding.repo, signal()),
		writeHoldingMarker: (content, sha) => writeHoldingMarker(octokit(), holding.owner, holding.repo, content, sha, signal())
	};
}
