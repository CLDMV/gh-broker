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
import { req, withSignal } from "./rest.ts";
import { errStatus } from "../../../scrub/narrow.ts";

/** The marker file's path on the holding repo's default branch. */
export const HOLDING_MARKER = "SCRUB-LOCK.json";

/** The marker's content — never the scrub token (the hash is not the token). */
export interface HoldingMarker {
	scrubId: string;
	/** SHA-256 of the holder's scrub token: the lock is recognised by it (design #291 §4a). */
	tokenHash?: string;
	user?: string;
	chains?: Array<{ repo: string; phase: string }>;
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
		const parsed = JSON.parse(Buffer.from(file.content, "base64").toString("utf8")) as HoldingMarker;
		if (!parsed || typeof parsed.scrubId !== "string" || !parsed.scrubId) return undefined;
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
