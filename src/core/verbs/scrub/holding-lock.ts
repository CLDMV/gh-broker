/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/holding-lock.ts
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
 * The holding repo's visible lock marker (design #291 §4a): SCRUB-LOCK.json on holding's
 * default branch, `{ scrubId, user, chains, acquiredAt }`, with NO token in it. The broker
 * writes it through the contents API at acquire, at each phase change and at release, with
 * a sha check; a failed write is logged, retried and never blocks the scrub. Pure: the
 * Octokit client is injected.
 */

import type { Octokit } from "@octokit/core";

/** The marker file's path on the holding repo's default branch. */
export const HOLDING_MARKER = "SCRUB-LOCK.json";

/** The marker's content — never the scrub token. */
export interface HoldingMarker {
	scrubId: string;
	user?: string;
	chains?: Array<{ repo: string; phase: string }>;
	acquiredAt?: string;
}

/**
 * The non-PR issue count on a repo (design #291 §4a/§5: the lock needs zero, PRs are not
 * issues). The first 100 open issues are counted — any hit refuses a lock or a delete
 * anyway, so an overflow (>100) cannot turn a refusal into an acceptance.
 */
export async function holdingIssueCount(octokit: Octokit, owner: string, repo: string): Promise<number> {
	const res = await octokit.request("GET /repos/{owner}/{repo}/issues", { owner, repo, state: "open", per_page: 100 });
	const items = Array.isArray(res.data) ? (res.data as Array<{ pull_request?: unknown }>) : [];
	return items.filter((item) => !item.pull_request).length;
}

/** The marker as it stands on holding, or undefined when there is none (404). Other failures propagate. */
export async function readHoldingMarker(
	octokit: Octokit,
	owner: string,
	repo: string
): Promise<{ sha: string; content: HoldingMarker } | undefined> {
	try {
		const res = await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", { owner, repo, path: HOLDING_MARKER });
		const data = res.data as { sha?: unknown; content?: unknown };
		if (typeof data.sha !== "string" || typeof data.content !== "string") return undefined;
		const parsed = JSON.parse(Buffer.from(data.content, "base64").toString("utf8")) as HoldingMarker;
		if (!parsed || typeof parsed.scrubId !== "string" || !parsed.scrubId) return undefined;
		return { sha: data.sha, content: parsed };
	} catch (err) {
		if ((err as { status?: number }).status === 404) return undefined;
		throw err;
	}
}

/** Write the marker (contents API). `sha` replaces an existing file; absent, it creates. Throws on failure. */
export async function writeHoldingMarker(
	octokit: Octokit,
	owner: string,
	repo: string,
	content: HoldingMarker,
	sha?: string
): Promise<void> {
	await octokit.request("PUT /repos/{owner}/{repo}/contents/{path}", {
		owner,
		repo,
		path: HOLDING_MARKER,
		message: `repo-scrub: ${sha ? "update" : "acquire"} the holding lock for ${content.scrubId}`,
		content: Buffer.from(`${JSON.stringify(content, null, "\t")}\n`, "utf8").toString("base64"),
		...(sha ? { sha } : {})
	});
}
