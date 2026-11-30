/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/content-edit-history.test.vitest.mts
 *	@Date: 2026-11-29T23:17:05-08:00 (1796023025)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-29T23:17:05-08:00 (1796023025)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, it, expect, vi } from "vitest";
import {
	contentEditHistory,
	CONTENT_EDIT_HISTORY_SCHEMA,
	CONTENT_EDIT_HISTORY_DESCRIPTION,
	MAX_BATCH_ITEMS,
	DEFAULT_MAX_DIFF_CHARS
} from "../src/verbs/content_edit_history.ts";

const octo = (request = vi.fn(), graphql = vi.fn()) => ({ octokit: { request, graphql } as any, request, graphql });

const edit = (n: number, extra: Record<string, unknown> = {}) => ({
	id: `UCE_${n}`,
	createdAt: `2026-11-0${n}T10:00:00Z`,
	editedAt: `2026-11-0${n}T10:00:00Z`,
	updatedAt: `2026-11-0${n}T10:00:00Z`,
	deletedAt: null,
	deletedBy: null,
	editor: { login: "shinrai" },
	diff: `body v${n}`,
	...extra
});

const page = (
	nodes: unknown[],
	next: string | null = null,
	rl: { remaining: number; limit: number } = { remaining: 4000, limit: 5000 }
) => ({
	rateLimit: rl,
	userContentEdits: { nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } }
});

const issueData = (nodes: unknown[], next: string | null = null, rl?: { remaining: number; limit: number }) => {
	const p = page(nodes, next, rl);
	return {
		rateLimit: p.rateLimit,
		repository: { issue: { id: "I_1", url: "https://github.com/o/r/issues/5", userContentEdits: p.userContentEdits } }
	};
};

const nodeData = (
	typename: string,
	url: string,
	nodes: unknown[],
	next: string | null = null,
	rl?: { remaining: number; limit: number },
	nameWithOwner = "o/r"
) => {
	const p = page(nodes, next, rl);
	return {
		rateLimit: p.rateLimit,
		node: { __typename: typename, url, repository: { nameWithOwner }, userContentEdits: p.userContentEdits }
	};
};

describe("content_edit_history: kinds", () => {
	it("reads an issue by number", async () => {
		const { octokit, graphql, request } = octo(
			vi.fn(),
			vi.fn(async () => issueData([edit(2), edit(1, { editor: null })]))
		);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 });
		expect(out).toEqual({
			scanned: { items: 1, requested: 1 },
			results: [
				{
					kind: "issue",
					number: 5,
					nodeId: "I_1",
					url: "https://github.com/o/r/issues/5",
					edits: [
						{
							id: "UCE_2",
							createdAt: "2026-11-02T10:00:00Z",
							editedAt: "2026-11-02T10:00:00Z",
							editor: "shinrai",
							deletedAt: null,
							deletedBy: null,
							diff: "body v2"
						},
						{
							id: "UCE_1",
							createdAt: "2026-11-01T10:00:00Z",
							editedAt: "2026-11-01T10:00:00Z",
							editor: null,
							deletedAt: null,
							deletedBy: null,
							diff: "body v1"
						}
					]
				}
			]
		});
		expect(graphql).toHaveBeenCalledWith(expect.stringContaining("issue(number: $number)"), {
			owner: "o",
			repo: "r",
			number: 5,
			first: 50,
			after: null
		});
		expect(request).not.toHaveBeenCalled();
	});

	it("reads a PR body by number through pullRequest", async () => {
		const graphql = vi.fn(async () => ({
			repository: {
				pullRequest: {
					id: "PR_1",
					url: "https://github.com/o/r/pull/7",
					userContentEdits: { nodes: [edit(1)], pageInfo: { hasNextPage: false } }
				}
			}
		}));
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "pull", number: 7 });
		expect(graphql).toHaveBeenCalledWith(expect.stringContaining("pullRequest(number: $number)"), expect.objectContaining({ number: 7 }));
		expect(out.results[0]).toMatchObject({ kind: "pull", number: 7, nodeId: "PR_1", url: "https://github.com/o/r/pull/7" });
	});

	it("looks an issue comment's node id up from its REST id", async () => {
		const request = vi.fn(async () => ({ data: { node_id: "IC_9" }, headers: {} }));
		const graphql = vi.fn(async () => nodeData("IssueComment", "https://github.com/o/r/issues/5#issuecomment-9", [edit(1)]));
		const { octokit } = octo(request, graphql);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue_comment", commentId: 9 });
		expect(request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/issues/comments/{comment_id}", {
			owner: "o",
			repo: "r",
			comment_id: 9
		});
		expect(graphql).toHaveBeenCalledWith(expect.stringContaining("node(id: $id)"), { id: "IC_9", first: 50, after: null });
		expect(out.results[0]).toMatchObject({
			kind: "issue_comment",
			commentId: 9,
			nodeId: "IC_9",
			url: "https://github.com/o/r/issues/5#issuecomment-9"
		});
	});

	it("looks a review comment's node id up from its REST id", async () => {
		const request = vi.fn(async () => ({ data: { node_id: "PRRC_4" }, headers: {} }));
		const graphql = vi.fn(async () => nodeData("PullRequestReviewComment", "https://github.com/o/r/pull/7#discussion_r4", [edit(1)]));
		const { octokit } = octo(request, graphql);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "review_comment", commentId: 4 });
		expect(request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/pulls/comments/{comment_id}", { owner: "o", repo: "r", comment_id: 4 });
		expect(out.results[0]).toMatchObject({ nodeId: "PRRC_4", url: "https://github.com/o/r/pull/7#discussion_r4" });
	});

	it("reads by node id with no repo and no REST call, for every kind", async () => {
		const types = {
			issue: "Issue",
			pull: "PullRequest",
			issue_comment: "IssueComment",
			review_comment: "PullRequestReviewComment"
		} as const;
		for (const [kind, typename] of Object.entries(types)) {
			const { octokit, request, graphql } = octo(
				vi.fn(),
				vi.fn(async () => nodeData(typename, "https://x/y", [edit(1)]))
			);
			const out = await contentEditHistory(octokit, { owner: "o", kind: kind as any, nodeId: "N_1" });
			expect(out.results[0]).toMatchObject({ kind, nodeId: "N_1", url: "https://x/y" });
			expect(request).not.toHaveBeenCalled();
			expect(graphql).toHaveBeenCalledTimes(1);
		}
	});

	it("rejects a node whose type doesn't match kind", async () => {
		const { octokit } = octo(
			vi.fn(),
			vi.fn(async () => nodeData("Issue", "u", []))
		);
		await expect(contentEditHistory(octokit, { owner: "o", kind: "pull", nodeId: "I_1" })).rejects.toThrow(
			/content_edit_history: pull I_1 is a Issue, not kind pull/
		);
		const { octokit: o2 } = octo(
			vi.fn(),
			vi.fn(async () => ({ node: { __typename: undefined } }))
		);
		await expect(contentEditHistory(o2, { owner: "o", kind: "pull", nodeId: "X" })).rejects.toThrow(/node of unknown type/);
	});

	it("reports a missing item as not found", async () => {
		const { octokit } = octo(
			vi.fn(),
			vi.fn(async () => ({ repository: { issue: null } }))
		);
		await expect(contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 })).rejects.toThrow(
			"content_edit_history: issue #5 in o/r not found"
		);
		const nf = Object.assign(new Error("Could not resolve"), { errors: [{ type: "NOT_FOUND", message: "x" }] });
		const { octokit: o2 } = octo(
			vi.fn(),
			vi.fn(async () => Promise.reject(nf))
		);
		await expect(contentEditHistory(o2, { owner: "o", kind: "issue", nodeId: "I_x" })).rejects.toThrow(/I_x not found/);
		const noId = octo(
			vi.fn(),
			vi.fn(async () => ({ repository: { issue: { url: "u", userContentEdits: null } } }))
		);
		await expect(contentEditHistory(noId.octokit, { owner: "o", repo: "r", kind: "issue", number: 1 })).rejects.toThrow(
			/returned no node id/
		);
	});

	it("reports a missing comment (REST 404) and a missing node id", async () => {
		const request = vi.fn(async () => Promise.reject(Object.assign(new Error("Not Found"), { status: 404 })));
		const { octokit } = octo(request);
		await expect(contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue_comment", commentId: 1 })).rejects.toThrow(
			"content_edit_history: issue_comment 1 not found in o/r"
		);
		const { octokit: o2 } = octo(vi.fn(async () => ({ data: {}, headers: {} })));
		await expect(contentEditHistory(o2, { owner: "o", repo: "r", kind: "issue_comment", commentId: 1 })).rejects.toThrow(/no node id/);
		const { octokit: o3 } = octo(vi.fn(async () => Promise.reject(Object.assign(new Error("boom"), { status: 500 }))));
		await expect(contentEditHistory(o3, { owner: "o", repo: "r", kind: "review_comment", commentId: 1 })).rejects.toThrow("boom");
	});

	it("rethrows unrelated GraphQL errors", async () => {
		const { octokit } = octo(
			vi.fn(),
			vi.fn(async () => Promise.reject(new Error("boom")))
		);
		await expect(contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 1 })).rejects.toThrow("boom");
	});
});

describe("content_edit_history: revisions", () => {
	it("pages across two pages, keeping GitHub's order", async () => {
		const graphql = vi
			.fn()
			.mockResolvedValueOnce(issueData([edit(3), edit(2)], "CUR_1"))
			.mockResolvedValueOnce(nodeData("Issue", "https://github.com/o/r/issues/5", [edit(1)]));
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 });
		expect(out.results[0]!.edits.map((e) => e.id)).toEqual(["UCE_3", "UCE_2", "UCE_1"]);
		expect(out.truncated).toBeUndefined();
		expect(graphql).toHaveBeenCalledTimes(2);
		expect(graphql.mock.calls[1]![1]).toEqual({ id: "I_1", first: 50, after: "CUR_1" });
	});

	it("keeps a deleted revision with deletedAt/deletedBy and a null diff", async () => {
		const deleted = edit(1, {
			deletedAt: "2026-11-05T00:00:00Z",
			deletedBy: { login: "shinrai" },
			diff: null,
			editedAt: null,
			editor: null
		});
		const { octokit } = octo(
			vi.fn(),
			vi.fn(async () => issueData([deleted, edit(2, { diff: "" })]))
		);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 });
		expect(out.results[0]!.edits[0]).toEqual({
			id: "UCE_1",
			createdAt: "2026-11-01T10:00:00Z",
			editedAt: null,
			editor: null,
			deletedAt: "2026-11-05T00:00:00Z",
			deletedBy: "shinrai",
			diff: null
		});
		expect(out.results[0]!.edits[1]!.diff).toBeNull();
	});

	it("skips null nodes and tolerates an item with no edit connection", async () => {
		const { octokit } = octo(
			vi.fn(),
			vi.fn(async () => issueData([null, edit(1)]))
		);
		expect((await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 })).results[0]!.edits).toHaveLength(1);
		const none = octo(
			vi.fn(),
			vi.fn(async () => ({ repository: { issue: { id: "I_1" } } }))
		);
		const out = await contentEditHistory(none.octokit, { owner: "o", repo: "r", kind: "issue", number: 5 });
		expect(out.results[0]).toMatchObject({ url: "", edits: [] });
	});

	it("cuts a long diff to maxDiffChars and says so", async () => {
		const long = "x".repeat(50);
		const { octokit } = octo(
			vi.fn(),
			vi.fn(async () => issueData([edit(1, { diff: long }), edit(2, { diff: "short" })]))
		);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5, maxDiffChars: 10 });
		expect(out.results[0]!.edits[0]).toMatchObject({ diff: "x".repeat(10), diffTruncated: true, diffLength: 50 });
		expect(out.results[0]!.edits[1]).toMatchObject({ diff: "short" });
		expect(out.results[0]!.edits[1]).not.toHaveProperty("diffTruncated");
	});

	it("uses a 20000 char default cap", async () => {
		const { octokit } = octo(
			vi.fn(),
			vi.fn(async () => issueData([edit(1, { diff: "y".repeat(DEFAULT_MAX_DIFF_CHARS + 5) })]))
		);
		const e = (await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 })).results[0]!.edits[0]!;
		expect(e.diff).toHaveLength(DEFAULT_MAX_DIFF_CHARS);
		expect(e.diffLength).toBe(DEFAULT_MAX_DIFF_CHARS + 5);
	});

	it("stops at maxEditsPerItem with truncatedReason max-edits", async () => {
		const graphql = vi.fn(async () => issueData([edit(3), edit(2)], "CUR"));
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5, maxEditsPerItem: 2 });
		expect(out.truncated).toBe(true);
		expect(out.truncatedReason).toBe("max-edits");
		expect(out.results[0]).toMatchObject({ truncated: true, truncatedReason: "max-edits" });
		expect(graphql).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ first: 2 }));
		expect(graphql).toHaveBeenCalledTimes(1);
	});
});

describe("content_edit_history: budget and rate limit", () => {
	it("truncates with max-api-calls, keeping the pages already read", async () => {
		const graphql = vi.fn(async (_q: string, vars: any) =>
			vars.id ? nodeData("Issue", "https://github.com/o/r/issues/5", [edit(2)], "CUR") : issueData([edit(1)], "CUR")
		);
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5, maxApiCalls: 2 });
		expect(graphql).toHaveBeenCalledTimes(2);
		expect(out).toMatchObject({ truncated: true, truncatedReason: "max-api-calls", scanned: { items: 1, requested: 1 } });
		expect(out.results[0]).toMatchObject({ truncated: true, truncatedReason: "max-api-calls" });
		expect(out.results[0]!.edits).toHaveLength(2);
	});

	it("truncates with no results when the budget is gone before anything is read", async () => {
		const request = vi.fn(async () => ({ data: { node_id: "IC_1" }, headers: {} }));
		const { octokit, graphql } = octo(request);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue_comment", commentId: 1, maxApiCalls: 1 });
		expect(out).toEqual({ scanned: { items: 0, requested: 1 }, results: [], truncated: true, truncatedReason: "max-api-calls" });
		expect(graphql).not.toHaveBeenCalled();
	});

	it("stops with rate-limited when the GraphQL quota is under the floor", async () => {
		const graphql = vi.fn(async () => issueData([edit(2)], "CUR", { remaining: 10, limit: 5000 }));
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 });
		expect(graphql).toHaveBeenCalledTimes(1);
		expect(out).toMatchObject({ truncated: true, truncatedReason: "rate-limited" });
		expect(out.results[0]).toMatchObject({ truncated: true, truncatedReason: "rate-limited" });
		expect(out.results[0]!.edits).toHaveLength(1);
	});

	it("a last page that lands under the floor is kept whole, but later items aren't read", async () => {
		const graphql = vi.fn(async () => issueData([edit(1)], null, { remaining: 5, limit: 100 }));
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, {
			owner: "o",
			repo: "r",
			items: [
				{ kind: "issue", number: 1 },
				{ kind: "issue", number: 2 }
			]
		});
		expect(graphql).toHaveBeenCalledTimes(1);
		expect(out.scanned).toEqual({ items: 1, requested: 2 });
		expect(out.truncatedReason).toBe("rate-limited");
		expect(out.results[0]!.truncated).toBeUndefined();
	});

	it("maps a RATE_LIMITED GraphQL error to rate-limited with retryAfterSeconds", async () => {
		const err = Object.assign(new Error("API rate limit"), {
			// @octokit/graphql's GraphqlResponseError carries the headers on the error itself.
			errors: [{ type: "RATE_LIMITED" }],
			headers: { "retry-after": "30" },
			response: { data: null, errors: [{ type: "RATE_LIMITED" }] }
		});
		const { octokit } = octo(
			vi.fn(),
			vi.fn(async () => Promise.reject(err))
		);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 });
		expect(out).toEqual({
			scanned: { items: 0, requested: 1 },
			results: [],
			truncated: true,
			truncatedReason: "rate-limited",
			retryAfterSeconds: 30
		});
	});

	it("maps a 429 and a secondary-limit 403 to rate-limited, mid-item too", async () => {
		const graphql = vi
			.fn()
			.mockResolvedValueOnce(issueData([edit(1)], "CUR"))
			.mockRejectedValueOnce(
				Object.assign(new Error("secondary rate limit"), { status: 403, response: { headers: { "retry-after": "5" } } })
			);
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 });
		expect(out).toMatchObject({ truncated: true, truncatedReason: "rate-limited", retryAfterSeconds: 5 });
		expect(out.results[0]).toMatchObject({ truncatedReason: "rate-limited", retryAfterSeconds: 5 });
		const { octokit: o2 } = octo(
			vi.fn(),
			vi.fn(async () => Promise.reject(Object.assign(new Error("slow"), { status: 429 })))
		);
		expect((await contentEditHistory(o2, { owner: "o", repo: "r", kind: "issue", number: 5 })).truncatedReason).toBe("rate-limited");
	});

	it("a single item whose last page lands under the floor is not reported as truncated", async () => {
		const graphql = vi.fn(async () => issueData([edit(1)], null, { remaining: 5, limit: 100 }));
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 });
		expect(out.truncated).toBeUndefined();
		expect(out.results[0]!.truncated).toBeUndefined();
	});

	it("stops with max-output once the call's diff characters run out", async () => {
		const graphql = vi.fn(async () => issueData([edit(3, { diff: "a".repeat(30) }), edit(2, { diff: "b".repeat(30) }), edit(1)], "CUR"));
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5, maxOutputChars: 40 });
		expect(graphql).toHaveBeenCalledTimes(1);
		expect(out).toMatchObject({ truncated: true, truncatedReason: "max-output" });
		const edits = out.results[0]!.edits;
		expect(edits).toHaveLength(2);
		expect(edits[0]).toMatchObject({ diff: "a".repeat(30) });
		expect(edits[1]).toMatchObject({ diff: "b".repeat(10), diffTruncated: true, diffLength: 30 });
	});

	it("max-output ends a batch before the next item", async () => {
		const graphql = vi.fn(async () => issueData([edit(1, { diff: "x".repeat(50) })]));
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, {
			owner: "o",
			repo: "r",
			maxOutputChars: 20,
			items: [
				{ kind: "issue", number: 1 },
				{ kind: "issue", number: 2 }
			]
		});
		expect(graphql).toHaveBeenCalledTimes(1);
		expect(out).toMatchObject({ scanned: { items: 1, requested: 2 }, truncated: true, truncatedReason: "max-output" });
	});

	it("a mid-item error that isn't a bound still throws", async () => {
		const graphql = vi
			.fn()
			.mockResolvedValueOnce(issueData([edit(1)], "CUR"))
			.mockRejectedValueOnce(new Error("boom"));
		const { octokit } = octo(vi.fn(), graphql);
		await expect(contentEditHistory(octokit, { owner: "o", repo: "r", kind: "issue", number: 5 })).rejects.toThrow("boom");
	});
});

describe("content_edit_history: node ids stay in the call's repository", () => {
	it("refuses a node from another owner or repo", async () => {
		const other = vi.fn(async () => nodeData("Issue", "u", [edit(1)], null, undefined, "evil/r"));
		await expect(contentEditHistory(octo(vi.fn(), other).octokit, { owner: "o", kind: "issue", nodeId: "I_1" })).rejects.toThrow(
			"content_edit_history: issue I_1 belongs to evil/r, not o"
		);
		const otherRepo = vi.fn(async () => nodeData("Issue", "u", [edit(1)], null, undefined, "o/x"));
		await expect(
			contentEditHistory(octo(vi.fn(), otherRepo).octokit, { owner: "o", repo: "r", kind: "issue", nodeId: "I_1" })
		).rejects.toThrow("belongs to o/x, not o/r");
		const none = vi.fn(async () => ({ rateLimit: null, node: { __typename: "Issue", url: "u", userContentEdits: null } }));
		await expect(contentEditHistory(octo(vi.fn(), none).octokit, { owner: "o", kind: "issue", nodeId: "I_1" })).rejects.toThrow(
			"belongs to an unknown repository"
		);
	});

	it("matches the owner and repo case-insensitively, and needs no repo with a node id", async () => {
		const g = vi.fn(async () => nodeData("Issue", "u", [edit(1)], null, undefined, "CLDMV/Gh-Broker"));
		const out = await contentEditHistory(octo(vi.fn(), g).octokit, { owner: "cldmv", repo: "gh-broker", kind: "issue", nodeId: "I_1" });
		expect(out.results[0]!.edits).toHaveLength(1);
		const out2 = await contentEditHistory(octo(vi.fn(), g).octokit, { owner: "cldmv", kind: "issue", nodeId: "I_1" });
		expect(out2.results[0]!.edits).toHaveLength(1);
	});
});

describe("content_edit_history: batch", () => {
	it("reads several items in order, mixing REST ids, numbers and node ids", async () => {
		const request = vi.fn(async () => ({ data: { node_id: "IC_9" }, headers: {} }));
		const graphql = vi.fn(async (_q: string, vars: any) => {
			if (vars.number === 5) return issueData([edit(1)]);
			return nodeData(vars.id === "IC_9" ? "IssueComment" : "PullRequest", `https://x/${vars.id}`, [edit(2)]);
		});
		const { octokit } = octo(request, graphql);
		const out = await contentEditHistory(octokit, {
			owner: "o",
			repo: "r",
			items: [
				{ kind: "issue", number: 5 },
				{ kind: "issue_comment", commentId: 9 },
				{ kind: "pull", nodeId: "PR_2" }
			]
		});
		expect(out.scanned).toEqual({ items: 3, requested: 3 });
		expect(out.results.map((r) => [r.kind, r.nodeId])).toEqual([
			["issue", "I_1"],
			["issue_comment", "IC_9"],
			["pull", "PR_2"]
		]);
		expect(out.truncated).toBeUndefined();
	});

	it("shares one budget across the batch", async () => {
		const graphql = vi.fn(async () => issueData([edit(1)]));
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, {
			owner: "o",
			repo: "r",
			maxApiCalls: 2,
			items: [
				{ kind: "issue", number: 1 },
				{ kind: "issue", number: 2 },
				{ kind: "issue", number: 3 }
			]
		});
		expect(out.scanned).toEqual({ items: 2, requested: 3 });
		expect(out).toMatchObject({ truncated: true, truncatedReason: "max-api-calls" });
	});

	it("a batch whose items are all node ids needs no repo", async () => {
		const { octokit } = octo(
			vi.fn(),
			vi.fn(async () => nodeData("Issue", "u", []))
		);
		const out = await contentEditHistory(octokit, { owner: "o", items: [{ kind: "issue", nodeId: "I_1" }] });
		expect(out.results).toHaveLength(1);
	});

	it("reports an unreadable item on its own and keeps reading the rest", async () => {
		const request = vi.fn(async () => {
			throw Object.assign(new Error("Not Found"), { status: 404 });
		});
		const graphql = vi.fn(async (_q: string, vars: { id?: string; number?: number }) => {
			if (vars.id === "PR_9") return nodeData("Issue", "u", []);
			return issueData([edit(1)]);
		});
		const { octokit } = octo(request, graphql);
		const out = await contentEditHistory(octokit, {
			owner: "o",
			repo: "r",
			items: [
				{ kind: "issue_comment", commentId: 77 },
				{ kind: "pull", nodeId: "PR_9" },
				{ kind: "issue", number: 5 }
			]
		});
		expect(out.scanned).toEqual({ items: 3, requested: 3 });
		expect(out.truncated).toBeUndefined();
		expect(out.results[0]).toEqual({ kind: "issue_comment", commentId: 77, edits: [], error: "issue_comment 77 not found in o/r" });
		expect(out.results[1]).toEqual({ kind: "pull", nodeId: "PR_9", edits: [], error: "pull PR_9 is a Issue, not kind pull" });
		expect(out.results[2]).toMatchObject({ kind: "issue", number: 5, nodeId: "I_1", edits: [{ id: "UCE_1" }] });
	});

	it("keeps the revisions already read when a batch item disappears between pages", async () => {
		const graphql = vi
			.fn()
			.mockResolvedValueOnce(issueData([edit(2)], "CUR"))
			.mockResolvedValueOnce({ rateLimit: { remaining: 4000, limit: 5000 }, node: null })
			.mockResolvedValueOnce(issueData([edit(1)]));
		const { octokit } = octo(vi.fn(), graphql);
		const out = await contentEditHistory(octokit, {
			owner: "o",
			repo: "r",
			items: [
				{ kind: "issue", number: 5 },
				{ kind: "issue", number: 6 }
			]
		});
		expect(out.results[0]).toEqual({
			kind: "issue",
			number: 5,
			nodeId: "I_1",
			url: "https://github.com/o/r/issues/5",
			edits: [expect.objectContaining({ id: "UCE_2" })],
			error: "issue #5 in o/r not found"
		});
		expect(out.results[1]).toMatchObject({ number: 6, edits: [{ id: "UCE_1" }] });
		expect(out.truncated).toBeUndefined();
	});

	it("still fails the batch on an error that isn't about one item", async () => {
		const graphql = vi.fn(async () => {
			throw new Error("boom");
		});
		const { octokit } = octo(vi.fn(), graphql);
		await expect(contentEditHistory(octokit, { owner: "o", repo: "r", items: [{ kind: "issue", number: 1 }] })).rejects.toThrow("boom");
	});
});

describe("content_edit_history: input validation", () => {
	const run = (input: any) => contentEditHistory(octo().octokit, input);
	const bad = (input: any, msg: RegExp | string) => expect(run(input)).rejects.toThrow(msg);

	it("requires owner and a sane repo", async () => {
		await bad(undefined, /arguments must be an object/);
		await bad({ kind: "issue", number: 1 }, "content_edit_history: owner is required");
		await bad({ owner: "o", repo: "", kind: "issue", number: 1 }, /repo must be a non-empty string/);
	});

	it("checks kind", async () => {
		await bad({ owner: "o", repo: "r", number: 1 }, /kind must be one of issue, pull, issue_comment, review_comment/);
		await bad({ owner: "o", repo: "r", kind: "discussion", number: 1 }, /kind must be one of/);
	});

	it("needs exactly one of number, commentId, nodeId", async () => {
		await bad({ owner: "o", repo: "r", kind: "issue" }, /pass exactly one of number, commentId or nodeId/);
		await bad({ owner: "o", repo: "r", kind: "issue", number: 1, nodeId: "I_1" }, /pass exactly one of/);
	});

	it("matches the identifier to the kind", async () => {
		await bad({ owner: "o", repo: "r", kind: "issue_comment", number: 1 }, /number is for kind issue or pull/);
		await bad({ owner: "o", repo: "r", kind: "pull", commentId: 1 }, /commentId is for kind issue_comment or review_comment/);
	});

	it("checks the identifier values", async () => {
		await bad({ owner: "o", repo: "r", kind: "issue", number: 0 }, /number must be a positive integer/);
		await bad({ owner: "o", repo: "r", kind: "issue", number: 1.5 }, /number must be a positive integer/);
		await bad({ owner: "o", repo: "r", kind: "issue_comment", commentId: "12" }, /commentId must be a positive integer/);
		await bad({ owner: "o", kind: "issue", nodeId: " " }, /nodeId must be a non-empty/);
		await bad({ owner: "o", kind: "issue", nodeId: 5 }, /nodeId must be a non-empty/);
	});

	it("needs repo for number and commentId", async () => {
		await bad({ owner: "o", kind: "issue", number: 1 }, /number and commentId need repo/);
		await bad({ owner: "o", kind: "review_comment", commentId: 1 }, /number and commentId need repo/);
	});

	it("checks the batch form", async () => {
		await bad({ owner: "o", repo: "r", items: [] }, /items must be a non-empty array/);
		await bad({ owner: "o", repo: "r", items: "x" }, /items must be a non-empty array/);
		await bad({ owner: "o", repo: "r", kind: "issue", number: 1, items: [{ kind: "issue", number: 1 }] }, /either items or a single item/);
		await bad(
			{ owner: "o", repo: "r", items: Array.from({ length: MAX_BATCH_ITEMS + 1 }, (_, i) => ({ kind: "issue", number: i + 1 })) },
			new RegExp(`at most ${MAX_BATCH_ITEMS}`)
		);
		await bad({ owner: "o", repo: "r", items: [{ kind: "issue", number: 1 }, { kind: "issue" }] }, /items\[1\]: pass exactly one/);
		await bad({ owner: "o", repo: "r", items: [null] }, /items\[0\] must be an object/);
		await bad({ owner: "o", repo: "r", items: [{ kind: "issue", number: 1, repo: "x" }] }, /unknown field "repo"/);
		await bad({ owner: "o", items: [{ kind: "issue", number: 1 }] }, /items\[0\]: number and commentId need repo/);
	});

	it("checks the bounds", async () => {
		await bad({ owner: "o", repo: "r", kind: "issue", number: 1, maxDiffChars: 0 }, /maxDiffChars must be a positive integer/);
		await bad({ owner: "o", repo: "r", kind: "issue", number: 1, maxDiffChars: 200001 }, /maxDiffChars must be at most 200000/);
		await bad({ owner: "o", repo: "r", kind: "issue", number: 1, maxEditsPerItem: 5001 }, /maxEditsPerItem must be at most 5000/);
		await bad({ owner: "o", repo: "r", kind: "issue", number: 1, maxApiCalls: 501 }, /maxApiCalls must be at most 500/);
		await bad({ owner: "o", repo: "r", kind: "issue", number: 1, maxApiCalls: "3" }, /maxApiCalls must be a positive integer/);
	});
});

describe("content_edit_history: schema", () => {
	it("is read-shaped and documents the batch limit", () => {
		expect(CONTENT_EDIT_HISTORY_SCHEMA.required).toEqual(["owner"]);
		expect(CONTENT_EDIT_HISTORY_SCHEMA.additionalProperties).toBe(false);
		expect(CONTENT_EDIT_HISTORY_SCHEMA.properties.items.maxItems).toBe(MAX_BATCH_ITEMS);
		expect(CONTENT_EDIT_HISTORY_SCHEMA.properties.items.description).toContain(String(MAX_BATCH_ITEMS));
		expect(CONTENT_EDIT_HISTORY_SCHEMA.properties.kind.enum).toEqual(["issue", "pull", "issue_comment", "review_comment"]);
		expect(CONTENT_EDIT_HISTORY_SCHEMA.properties.maxDiffChars.description).toMatch(/20000/);
		expect(CONTENT_EDIT_HISTORY_DESCRIPTION).toMatch(/^Read the edit revisions/);
	});
});
