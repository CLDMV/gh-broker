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
import { errStatus, expectNoIssues, isRecord, req, walkList, withSignal } from "./rest.ts";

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
	// A repeated row can't turn zero into something else, so the walk skips the distinct check;
	// a malformed page, total or row throws, never reads as zero.
	const route = "GET /repos/{owner}/{repo}/issues";
	const walk = await walkList(
		octokit,
		route,
		{ owner, repo, state: "all" },
		{ id: (row) => row.number, pages: HOLDING_ISSUE_PAGES },
		{ signal: opts.signal }
	);
	if ("why" in walk) throw new Error(`${route} ${walk.why}`);
	// `pull_request` marks a PR only when it is an object.
	const count = walk.rows.filter((item) => !isRecord(item.pull_request)).length;
	// A list capped while every row seen was a PR can't show whether an issue follows.
	if (walk.capped && count === 0)
		throw new Error(`the first ${walk.rows.length} entries of ${route} are all pull requests, so the issues cannot be counted`);
	if (count === 0)
		await expectNoIssues(octokit, owner, repo, { signal: opts.signal }).catch((err: Error) => {
			err.message = `holding repo ${owner}/${repo}: ${err.message}`;
			throw err; // the same error: its status decides how long the marker clean-up waits
		});
	return count;
}

/** The marker as it stands on holding, or undefined when there is none (404). Any other answer that
 * isn't a readable marker (a folder, a file with no content, text that isn't JSON, JSON that isn't a
 * marker) and any other failure throw: only a 404 reads as "no marker", so the lock never looks free
 * because the file was unreadable. */
export async function readHoldingMarker(
	octokit: Octokit,
	owner: string,
	repo: string,
	opts: { signal?: AbortSignal } = {}
): Promise<{ sha: string; content: HoldingMarker } | undefined> {
	let res;
	try {
		res = await req(octokit, "GET /repos/{owner}/{repo}/contents/{path}", {
			owner,
			repo,
			path: HOLDING_MARKER,
			...withSignal({ signal: opts.signal })
		});
	} catch (err) {
		if (errStatus(err) === 404) return undefined;
		throw err;
	}
	// The contents GET's response is a union (a file, a dir listing, a symlink, a
	// submodule): narrow to the file shape by its discriminant.
	const file = Array.isArray(res.data) ? undefined : res.data.type === "file" ? res.data : undefined;
	if (!file || typeof file.content !== "string") throw new Error(`${HOLDING_MARKER} on the holding repo is not a file with content`);
	let parsed: unknown;
	try {
		parsed = JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
	} catch {
		throw new Error(`${HOLDING_MARKER} on the holding repo is not JSON`);
	}
	if (!isHoldingMarker(parsed)) throw new Error(`${HOLDING_MARKER} on the holding repo is not a scrub marker`);
	return { sha: file.sha, content: parsed };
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
