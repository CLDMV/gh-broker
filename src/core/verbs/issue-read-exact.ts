/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/issue-read-exact.ts
 *	@Date: 2026-12-23T09:00:00+00:00 (1798016400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T09:00:00+00:00 (1798016400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Octokit } from "@octokit/core";
import { CallBudget, RateLimited, reqOne } from "./rest-client.ts";

/**
 * The `exact` extension on `issue_read` (issue #362). GitHub's hosted MCP server cleans
 * titles, bodies and comments on purpose (text in angle brackets can disappear); its REST
 * API returns them whole. With `exact: true` the forwarded result's text is replaced by the
 * REST values, matched by issue number and comment id — never by position. Anything that
 * can't be matched is an error: cleaned text is never returned as exact.
 */

/** The methods `exact` applies to. */
const EXACT_METHODS = new Set(["get", "get_comments"]);

/** One page of comments is at most this many; each is read by id, so it is also the call cap. */
const MAX_COMMENTS = 100;
/** Comment reads in flight at once. */
const CONCURRENCY = 8;

function fail(reason: string): never {
	throw new Error(`issue_read "exact" could not be applied: ${reason}; no cleaned text is returned in its place`);
}

/** Validates the option and the call it rides on. Returns the issue number. Refuses before anything is forwarded. */
export function checkExactArgs(args: Record<string, unknown>, exact: unknown): number {
	if (exact !== true) throw new Error('issue_read: "exact" must be true or false');
	if (typeof args.method !== "string" || !EXACT_METHODS.has(args.method)) {
		throw new Error('issue_read: "exact" is only supported with method "get" or "get_comments"');
	}
	const n = args.issue_number;
	if (typeof n !== "number" || !Number.isInteger(n) || n < 1) throw new Error('issue_read: "exact" needs a numeric issue_number');
	if (typeof args.repo !== "string" || !args.repo) throw new Error('issue_read: "exact" needs a repo');
	return n;
}

function describeError(err: unknown): string {
	if (err instanceof RateLimited) return "the REST read was rate limited";
	const status = (err as { status?: number }).status;
	return `the REST read failed${status ? ` (${status})` : ""}`;
}

function withoutTitle(o: Record<string, unknown>): Record<string, unknown> {
	const { title: _title, ...rest } = o;
	return rest;
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Replaces the cleaned text in a forwarded `issue_read` result with the REST values. */
export async function applyExact(
	octokit: Octokit,
	owner: string,
	repo: string,
	issueNumber: number,
	method: string,
	result: CallToolResult
): Promise<CallToolResult> {
	if (result.isError) return result; // an upstream error carries no text to replace
	// Exactly one text block and nothing else: structured content or extra blocks would carry
	// the cleaned text past the rewrite.
	if (result.structuredContent !== undefined) fail("the upstream result carries structured content");
	if (!Array.isArray(result.content) || result.content.length !== 1 || (result.content[0] as { type?: string }).type !== "text") {
		fail("the upstream result is not a single text block");
	}
	const block = result.content[0] as { text?: string };
	if (!block.text) fail("the upstream result has no text");
	let parsed: unknown;
	try {
		parsed = JSON.parse(block.text);
	} catch {
		fail("the upstream result is not JSON");
	}
	const budget = new CallBudget(MAX_COMMENTS + 1);

	if (method === "get") {
		if (!isRecord(parsed) || parsed.number !== issueNumber || typeof parsed.title !== "string" || typeof parsed.html_url !== "string") {
			fail("the upstream result is not the requested issue");
		}
		let rest: unknown;
		try {
			rest = await reqOne(octokit, budget, "GET /repos/{owner}/{repo}/issues/{issue_number}", { owner, repo, issue_number: issueNumber });
		} catch (err) {
			fail(describeError(err));
		}
		if (
			!isRecord(rest) ||
			rest.number !== issueNumber ||
			rest.html_url !== parsed.html_url ||
			typeof rest.title !== "string" ||
			(rest.body !== null && typeof rest.body !== "string")
		) {
			fail("the REST issue does not match the requested issue");
		}
		const body = rest.body ?? "";
		const next: Record<string, unknown> = { ...parsed, title: rest.title };
		// Nested titles (the parent issue, the pull requests that close this one) are cleaned too and
		// have no REST value read here, so they are dropped; number and URL stay.
		if (isRecord(next.parent)) next.parent = withoutTitle(next.parent);
		if (isRecord(next.closed_by_pull_requests) && Array.isArray(next.closed_by_pull_requests.references)) {
			next.closed_by_pull_requests = {
				...next.closed_by_pull_requests,
				references: next.closed_by_pull_requests.references.map((r: unknown) => (isRecord(r) ? withoutTitle(r) : r))
			};
		}
		if ("body" in parsed || body !== "") next.body = body;
		block.text = JSON.stringify(next);
		return result;
	}

	if (!Array.isArray(parsed)) fail("the upstream comments are not a list");
	if (parsed.length === 0) return result; // nothing to replace
	if (parsed.length > MAX_COMMENTS) fail("the upstream page holds more comments than one exact read covers");
	const ids = parsed.map((c) => (isRecord(c) && typeof c.id === "number" ? c.id : undefined));
	if (ids.some((id) => id === undefined)) fail("a comment has no id");
	const urls = new Map<number, unknown>(parsed.map((c: Record<string, unknown>) => [c.id as number, c.html_url]));
	const bodies = new Map<number, string>();
	for (let i = 0; i < ids.length; i += CONCURRENCY) {
		await Promise.all(
			ids.slice(i, i + CONCURRENCY).map(async (id) => {
				let rest: unknown;
				try {
					rest = await reqOne(octokit, budget, "GET /repos/{owner}/{repo}/issues/comments/{comment_id}", {
						owner,
						repo,
						comment_id: id
					});
				} catch (err) {
					fail(describeError(err));
				}
				const issueUrl = isRecord(rest) ? rest.issue_url : undefined;
				if (
					!isRecord(rest) ||
					rest.id !== id ||
					typeof urls.get(id as number) !== "string" ||
					rest.html_url !== urls.get(id as number) ||
					typeof rest.body !== "string" ||
					typeof issueUrl !== "string" ||
					!issueUrl.endsWith(`/issues/${issueNumber}`)
				) {
					fail(`comment ${id} does not match issue ${issueNumber}`);
				}
				bodies.set(id as number, rest.body);
			})
		);
	}
	block.text = JSON.stringify((parsed as Array<Record<string, unknown>>).map((c) => ({ ...c, body: bodies.get(c.id as number) })));
	return result;
}
