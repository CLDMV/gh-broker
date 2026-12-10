/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/holding-lock.ts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:29-08:00 (1796802569)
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
import { req, withSignal } from "./rest.ts";
import { errStatus, isRecord } from "./rest.ts";

/** The marker file's path on the holding repo's default branch. */
export const HOLDING_MARKER = "SCRUB-LOCK.json";

/** The marker's content — never the scrub token (the hash is not the token). */
/** The marker's shape as the lock reads it: every field the readers touch is
 * validated, so a mistyped marker reads as absent (fail closed). */
export function isHoldingMarker(v: unknown): v is HoldingMarker {
	if (!isRecord(v) || typeof v.scrubId !== "string" || !v.scrubId) return false;
	if (v.tokenHash !== undefined && typeof v.tokenHash !== "string") return false;
	if (v.user !== undefined && typeof v.user !== "string") return false;
	if (v.acquiredAt !== undefined && typeof v.acquiredAt !== "string") return false;
	if (
		v.chains !== undefined &&
		(!Array.isArray(v.chains) ||
			!v.chains.every(
				(c) =>
					isRecord(c) &&
					typeof c.repo === "string" &&
					typeof c.phase === "string" &&
					// The chain id rides since the merge keyed by it (round-3 item 7); a marker
					// written before it carries none, and the merge falls back to the name.
					(c.id === undefined || typeof c.id === "number")
			))
	)
		return false;
	return true;
}

export interface HoldingMarker {
	scrubId: string;
	/** SHA-256 of the holder's scrub token: the lock is recognised by it (design #291 §4a). */
	tokenHash?: string;
	user?: string;
	chains?: Array<{ repo: string; phase: string; /** The chain's old id: the merge's key (round-3 item 7). */ id?: number }>;
	acquiredAt?: string;
}

/** Page size for the open-issue count. */
export const HOLDING_ISSUE_PAGE = 100;

/** How many pages the count walks before it reports a lower bound instead of the exact number. */
export const HOLDING_ISSUE_PAGES = 10;

/**
 * The non-PR issue count on a repo, over EVERY issue (open and closed — a holding lock
 * released over closed issues would leave them to be destroyed with the repo; design
 * #291 §4a/§5: the lock needs zero, PRs are not issues). The REST issue list carries PRs
 * too, so they are filtered client-side — and a page can be ALL PRs, which one page
 * would misread as "zero issues". The read therefore paginates until a short page; past
 * {@link HOLDING_ISSUE_PAGES} full pages it reports the count so far, a LOWER bound —
 * never below 1 while any issue exists, which is all the zero-check needs, and the
 * refusal says "at least".
 */
export async function holdingIssueCount(
	octokit: Octokit,
	owner: string,
	repo: string,
	opts: { signal?: AbortSignal } = {}
): Promise<number> {
	let count = 0;
	for (let page = 1; page <= HOLDING_ISSUE_PAGES; page++) {
		const res = await req(octokit, "GET /repos/{owner}/{repo}/issues", {
			owner,
			repo,
			state: "all",
			per_page: HOLDING_ISSUE_PAGE,
			page,
			...withSignal({ signal: opts.signal })
		});
		const items = Array.isArray(res.data) ? res.data : [];
		count += items.filter((item) => !item.pull_request).length;
		if (items.length < HOLDING_ISSUE_PAGE) break;
	}
	return count;
}

/** The marker as it stands on holding, or undefined when there is none (404). Other failures propagate. */
export async function readHoldingMarker(
	octokit: Octokit,
	owner: string,
	repo: string,
	opts: { signal?: AbortSignal } = {}
): Promise<{ sha: string; content: HoldingMarker } | undefined> {
	try {
		const res = await req(octokit, "GET /repos/{owner}/{repo}/contents/{path}", {
			owner,
			repo,
			path: HOLDING_MARKER,
			...withSignal({ signal: opts.signal })
		});
		// The contents GET's response is a union (a file, a dir listing, a symlink, a
		// submodule): narrow to the file shape by its discriminant.
		const file = Array.isArray(res.data) ? undefined : res.data.type === "file" ? res.data : undefined;
		if (!file || typeof file.content !== "string") return undefined;
		const parsed: unknown = JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
		if (!isHoldingMarker(parsed)) return undefined;
		return { sha: file.sha, content: parsed };
	} catch (err) {
		if (errStatus(err) === 404) return undefined;
		throw err;
	}
}

/** Write the marker (contents API). `sha` replaces an existing file; absent, it creates. Throws on failure. */
export async function writeHoldingMarker(
	octokit: Octokit,
	owner: string,
	repo: string,
	content: HoldingMarker,
	sha?: string,
	opts: { signal?: AbortSignal } = {}
): Promise<void> {
	await req(octokit, "PUT /repos/{owner}/{repo}/contents/{path}", {
		owner,
		repo,
		path: HOLDING_MARKER,
		message: `repo-scrub: ${sha ? "update" : "acquire"} the holding lock for ${content.scrubId}`,
		content: Buffer.from(`${JSON.stringify(content, null, "\t")}\n`, "utf8").toString("base64"),
		...(sha ? { sha } : {}),
		...withSignal({ signal: opts.signal })
	});
}
