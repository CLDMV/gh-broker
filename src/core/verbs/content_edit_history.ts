/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/content_edit_history.ts
 *	@Date: 2026-11-29T23:17:02-08:00 (1796023022)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-29T23:17:02-08:00 (1796023022)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import type { Octokit } from "@octokit/core";
import { CallBudget, CallBudgetExhausted, RateLimited, reqOne } from "./rest-client.ts";

/**
 * Custom verb: content_edit_history — the edit revisions GitHub keeps for an issue body, a PR
 * body or a comment. REST doesn't expose them; GraphQL does, as `userContentEdits` on every
 * `UserContentEditable` (Issue, PullRequest, IssueComment, PullRequestReviewComment). Read-only,
 * on the read PAT. GitHub has no mutation that deletes a revision, so there is no write half.
 *
 * An item is named by kind plus an issue/PR `number`, a REST `commentId`, or a GraphQL `nodeId`.
 * A REST comment id is turned into a node id first (the same lookup minimize_comment does); an
 * issue or PR number goes through `repository { issue / pullRequest }`. Revisions come back in
 * GitHub's order (newest first), paged with `userContentEdits(first, after)`.
 *
 * Bounds: one CallBudget covers every REST lookup and GraphQL page, the GraphQL `rateLimit` is
 * checked against the same 2% floor the REST verbs use, and each item stops at `maxEditsPerItem`
 * revisions. Hitting any of them returns what was read with `truncated` and `truncatedReason`.
 */

export const CONTENT_EDIT_KINDS = ["issue", "pull", "issue_comment", "review_comment"] as const;
export type ContentEditKind = (typeof CONTENT_EDIT_KINDS)[number];

export const MAX_BATCH_ITEMS = 25;
export const DEFAULT_MAX_DIFF_CHARS = 20000;
export const HARD_MAX_DIFF_CHARS = 200000;
export const DEFAULT_MAX_EDITS_PER_ITEM = 500;
export const HARD_MAX_EDITS_PER_ITEM = 5000;
export const DEFAULT_MAX_API_CALLS = 100;
export const HARD_MAX_API_CALLS = 500;

const PAGE_SIZE = 100;
const RATE_LIMIT_FLOOR_RATIO = 0.02;
const RATE_LIMIT_FLOOR_MIN = 20;

/** One item to read: a kind plus exactly one of number (issue/pull), commentId (comment kinds) or nodeId. */
export interface ContentEditItem {
	kind: ContentEditKind;
	number?: number;
	commentId?: number;
	nodeId?: string;
}

export interface ContentEditHistoryInput extends Partial<ContentEditItem> {
	owner: string;
	/** Needed for number and commentId; not for nodeId. */
	repo?: string;
	/** Batch form: several items from the same owner/repo. Excludes the single-item fields. */
	items?: ContentEditItem[];
	maxDiffChars?: number;
	maxEditsPerItem?: number;
	maxApiCalls?: number;
}

export interface ContentEdit {
	id: string;
	editedAt: string | null;
	createdAt: string;
	editor: string | null;
	deletedAt: string | null;
	deletedBy: string | null;
	/** The whole body as of this revision; null for a deleted revision. */
	diff: string | null;
	/** Set when `diff` was cut to maxDiffChars. */
	diffTruncated?: true;
	/** The diff's length before it was cut (only with diffTruncated). */
	diffLength?: number;
}

export type ContentEditTruncatedReason = "max-api-calls" | "rate-limited" | "max-edits";

interface Truncation {
	truncated: true;
	truncatedReason: ContentEditTruncatedReason;
	retryAfterSeconds?: number;
}

export interface ContentEditItemResult extends Partial<Truncation> {
	kind: ContentEditKind;
	number?: number;
	commentId?: number;
	/** The GraphQL node id of the item (absent when a batch item failed before it was resolved). */
	nodeId?: string;
	/** The item's URL, with the comment anchor for comments. */
	url?: string;
	/** Newest first, as GitHub returns them. */
	edits: ContentEdit[];
	/** Batch form only: why this item couldn't be read (not found, wrong kind). The other items still run. */
	error?: string;
}

export interface ContentEditHistoryResult extends Partial<Truncation> {
	scanned: { items: number; requested: number };
	results: ContentEditItemResult[];
}

const TYPENAME: Record<ContentEditKind, string> = {
	issue: "Issue",
	pull: "PullRequest",
	issue_comment: "IssueComment",
	review_comment: "PullRequestReviewComment"
};

const EDITS_FIELDS = `
	nodes { id createdAt editedAt updatedAt deletedAt deletedBy { login } editor { login } diff }
	pageInfo { hasNextPage endCursor }`;

const NODE_QUERY = `
	query($id: ID!, $first: Int!, $after: String) {
		rateLimit { remaining limit }
		node(id: $id) {
			__typename
			... on Issue { url userContentEdits(first: $first, after: $after) { ${EDITS_FIELDS} } }
			... on PullRequest { url userContentEdits(first: $first, after: $after) { ${EDITS_FIELDS} } }
			... on IssueComment { url userContentEdits(first: $first, after: $after) { ${EDITS_FIELDS} } }
			... on PullRequestReviewComment { url userContentEdits(first: $first, after: $after) { ${EDITS_FIELDS} } }
		}
	}`;

const numberQuery = (field: "issue" | "pullRequest") => `
	query($owner: String!, $repo: String!, $number: Int!, $first: Int!, $after: String) {
		rateLimit { remaining limit }
		repository(owner: $owner, name: $repo) {
			${field}(number: $number) { id url userContentEdits(first: $first, after: $after) { ${EDITS_FIELDS} } }
		}
	}`;

interface RawEdit {
	id: string;
	createdAt: string;
	editedAt?: string | null;
	deletedAt?: string | null;
	deletedBy?: { login?: string } | null;
	editor?: { login?: string } | null;
	diff?: string | null;
}

interface RawEdits {
	nodes?: (RawEdit | null)[] | null;
	pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
}

interface RawTarget {
	id?: string;
	__typename?: string;
	url?: string;
	userContentEdits?: RawEdits | null;
}

interface GraphqlData {
	rateLimit?: { remaining?: number; limit?: number } | null;
	node?: RawTarget | null;
	repository?: { issue?: RawTarget | null; pullRequest?: RawTarget | null } | null;
}

function fail(message: string): never {
	throw new Error(`content_edit_history: ${message}`);
}

function isPositiveInt(n: unknown): n is number {
	return typeof n === "number" && Number.isSafeInteger(n) && n > 0;
}

function boundedInt(name: string, value: unknown, fallback: number, hard: number): number {
	if (value === undefined) return fallback;
	if (!isPositiveInt(value)) fail(`${name} must be a positive integer`);
	if (value > hard) fail(`${name} must be at most ${hard}`);
	return value;
}

const ITEM_KEYS = new Set(["kind", "number", "commentId", "nodeId"]);

/** Strict check of one item (the single form's own fields, or one batch entry). */
function validateItem(raw: unknown, where: string, repo: string | undefined): ContentEditItem {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(`${where} must be an object`);
	const item = raw as Record<string, unknown>;
	for (const key of Object.keys(item)) {
		if (!ITEM_KEYS.has(key)) fail(`${where} has an unknown field "${key}"`);
	}
	const kind = item.kind;
	if (typeof kind !== "string" || !(CONTENT_EDIT_KINDS as readonly string[]).includes(kind))
		fail(`${where}: kind must be one of ${CONTENT_EDIT_KINDS.join(", ")}`);
	const k = kind as ContentEditKind;
	const given = (["number", "commentId", "nodeId"] as const).filter((f) => item[f] !== undefined);
	if (given.length !== 1) fail(`${where}: pass exactly one of number, commentId or nodeId`);
	const isComment = k === "issue_comment" || k === "review_comment";
	if (item.number !== undefined) {
		if (isComment) fail(`${where}: number is for kind issue or pull; a ${k} is named by commentId (REST id) or nodeId`);
		if (!isPositiveInt(item.number)) fail(`${where}: number must be a positive integer`);
	}
	if (item.commentId !== undefined) {
		if (!isComment) fail(`${where}: commentId is for kind issue_comment or review_comment; a ${k} is named by number or nodeId`);
		if (!isPositiveInt(item.commentId)) fail(`${where}: commentId must be a positive integer (the REST comment id)`);
	}
	if (item.nodeId !== undefined && (typeof item.nodeId !== "string" || !item.nodeId.trim()))
		fail(`${where}: nodeId must be a non-empty GraphQL node id`);
	if (item.nodeId === undefined && !repo) fail(`${where}: number and commentId need repo`);
	return {
		kind: k,
		...(given[0] === "number" ? { number: item.number as number } : {}),
		...(given[0] === "commentId" ? { commentId: item.commentId as number } : {}),
		...(given[0] === "nodeId" ? { nodeId: item.nodeId as string } : {})
	};
}

function rateFloor(limit: number | undefined): number {
	return typeof limit === "number" && Number.isFinite(limit)
		? Math.max(RATE_LIMIT_FLOOR_MIN, Math.ceil(limit * RATE_LIMIT_FLOOR_RATIO))
		: RATE_LIMIT_FLOOR_MIN;
}

/** Runs one GraphQL query: charges the budget, maps throttling to RateLimited, and reports a real NOT_FOUND as null. */
async function gql(octokit: Octokit, budget: CallBudget, query: string, vars: Record<string, unknown>): Promise<GraphqlData | null> {
	budget.spend();
	try {
		return await octokit.graphql<GraphqlData>(query, vars);
	} catch (err) {
		const e = err as {
			status?: number;
			errors?: { type?: string; message?: string }[];
			response?: { headers?: Record<string, string> };
			message?: string;
		};
		const retryAfter = e.response?.headers?.["retry-after"];
		if (
			e.errors?.some((x) => x.type === "RATE_LIMITED") ||
			e.status === 429 ||
			(e.status === 403 && /rate limit|abuse|secondary/i.test(e.message ?? ""))
		)
			throw new RateLimited(retryAfter ? Number(retryAfter) : undefined);
		if (e.errors?.length && e.errors.every((x) => x.type === "NOT_FOUND")) return null;
		throw err;
	}
}

function toEdit(raw: RawEdit, maxDiffChars: number): ContentEdit {
	const diff = typeof raw.diff === "string" && raw.diff !== "" ? raw.diff : null;
	const edit: ContentEdit = {
		id: raw.id,
		editedAt: raw.editedAt ?? null,
		createdAt: raw.createdAt,
		editor: raw.editor?.login ?? null,
		deletedAt: raw.deletedAt ?? null,
		deletedBy: raw.deletedBy?.login ?? null,
		diff
	};
	if (diff !== null && diff.length > maxDiffChars) {
		edit.diff = diff.slice(0, maxDiffChars);
		edit.diffTruncated = true;
		edit.diffLength = diff.length;
	}
	return edit;
}

/** The node id of a comment named by REST id (same lookup minimize_comment uses). */
async function commentNodeId(octokit: Octokit, budget: CallBudget, owner: string, repo: string, item: ContentEditItem): Promise<string> {
	const route =
		item.kind === "issue_comment"
			? "GET /repos/{owner}/{repo}/issues/comments/{comment_id}"
			: "GET /repos/{owner}/{repo}/pulls/comments/{comment_id}";
	let data: { node_id?: unknown };
	try {
		data = await reqOne<{ node_id?: unknown }>(octokit, budget, route, { owner, repo, comment_id: item.commentId as number });
	} catch (err) {
		if ((err as { status?: number }).status === 404) fail(`${item.kind} ${item.commentId} not found in ${owner}/${repo}`);
		throw err;
	}
	if (typeof data.node_id !== "string" || !data.node_id) fail(`GitHub returned no node id for ${item.kind} ${item.commentId}`);
	return data.node_id;
}

interface RunState {
	stopped?: Truncation;
}

/** Reads one item's revisions, paging until they run out or a bound is hit. */
async function readItem(
	octokit: Octokit,
	budget: CallBudget,
	owner: string,
	repo: string | undefined,
	item: ContentEditItem,
	opts: { maxDiffChars: number; maxEdits: number },
	state: RunState
): Promise<ContentEditItemResult> {
	let nodeId = item.nodeId;
	if (item.commentId !== undefined) nodeId = await commentNodeId(octokit, budget, owner, repo as string, item);

	const edits: ContentEdit[] = [];
	let url = "";
	let resolved = nodeId;
	let after: string | null = null;
	let cut: ContentEditTruncatedReason | undefined;
	let pages = 0;
	const label = item.number !== undefined ? `${item.kind} #${item.number} in ${owner}/${repo}` : `${item.kind} ${nodeId ?? item.commentId}`;
	for (;;) {
		const first = Math.min(PAGE_SIZE, opts.maxEdits - edits.length);
		let target: RawTarget | null | undefined;
		let data: GraphqlData | null;
		try {
			if (resolved === undefined) {
				const field = item.kind === "issue" ? "issue" : "pullRequest";
				data = await gql(octokit, budget, numberQuery(field), { owner, repo, number: item.number, first, after });
				target = data?.repository?.[field];
			} else {
				data = await gql(octokit, budget, NODE_QUERY, { id: resolved, first, after });
				target = data?.node;
			}
		} catch (err) {
			// A bound hit between pages keeps what was already read; before the first page there is nothing to keep.
			if (pages === 0) throw err;
			if (err instanceof RateLimited) {
				state.stopped = {
					truncated: true,
					truncatedReason: "rate-limited",
					...(err.retryAfterSeconds !== undefined ? { retryAfterSeconds: err.retryAfterSeconds } : {})
				};
				cut = "rate-limited";
				break;
			}
			if (err instanceof CallBudgetExhausted) {
				state.stopped = { truncated: true, truncatedReason: "max-api-calls" };
				cut = "max-api-calls";
				break;
			}
			throw err;
		}
		pages++;
		if (!target) fail(`${label} not found`);
		if (resolved === undefined) {
			resolved = target.id;
			if (!resolved) fail(`GitHub returned no node id for ${label}`);
		} else if (target.__typename !== TYPENAME[item.kind]) {
			fail(`${label} is a ${target.__typename ?? "node of unknown type"}, not kind ${item.kind}`);
		}
		url = target.url ?? url;
		const conn = target.userContentEdits;
		for (const raw of conn?.nodes ?? []) if (raw) edits.push(toEdit(raw, opts.maxDiffChars));
		after = conn?.pageInfo?.endCursor ?? null;
		const more = conn?.pageInfo?.hasNextPage === true && after !== null;
		const rl = data?.rateLimit;
		const lowOnQuota = typeof rl?.remaining === "number" && rl.remaining <= rateFloor(rl.limit);
		if (lowOnQuota) state.stopped = { truncated: true, truncatedReason: "rate-limited" };
		if (!more) break;
		if (edits.length >= opts.maxEdits) {
			cut = "max-edits";
			break;
		}
		if (lowOnQuota) {
			cut = "rate-limited";
			break;
		}
	}
	return {
		kind: item.kind,
		...(item.number !== undefined ? { number: item.number } : {}),
		...(item.commentId !== undefined ? { commentId: item.commentId } : {}),
		nodeId: resolved as string,
		url,
		edits,
		...(cut
			? {
					truncated: true as const,
					truncatedReason: cut,
					...(cut === "rate-limited" && state.stopped?.retryAfterSeconds !== undefined
						? { retryAfterSeconds: state.stopped.retryAfterSeconds }
						: {})
				}
			: {})
	};
}

export async function contentEditHistory(octokit: Octokit, input: ContentEditHistoryInput): Promise<ContentEditHistoryResult> {
	if (!input || typeof input !== "object") fail("arguments must be an object");
	if (typeof input.owner !== "string" || !input.owner) fail("owner is required");
	if (input.repo !== undefined && (typeof input.repo !== "string" || !input.repo)) fail("repo must be a non-empty string");
	const maxDiffChars = boundedInt("maxDiffChars", input.maxDiffChars, DEFAULT_MAX_DIFF_CHARS, HARD_MAX_DIFF_CHARS);
	const maxEdits = boundedInt("maxEditsPerItem", input.maxEditsPerItem, DEFAULT_MAX_EDITS_PER_ITEM, HARD_MAX_EDITS_PER_ITEM);
	const maxApiCalls = boundedInt("maxApiCalls", input.maxApiCalls, DEFAULT_MAX_API_CALLS, HARD_MAX_API_CALLS);

	let items: ContentEditItem[];
	const batch = input.items !== undefined;
	if (batch) {
		if ([input.kind, input.number, input.commentId, input.nodeId].some((v) => v !== undefined))
			fail("pass either items or a single item (kind with number, commentId or nodeId), not both");
		if (!Array.isArray(input.items) || input.items.length === 0) fail("items must be a non-empty array");
		if (input.items.length > MAX_BATCH_ITEMS) fail(`items holds at most ${MAX_BATCH_ITEMS} entries (got ${input.items.length})`);
		items = input.items.map((it, i) => validateItem(it, `items[${i}]`, input.repo));
	} else {
		items = [
			validateItem({ kind: input.kind, number: input.number, commentId: input.commentId, nodeId: input.nodeId }, "item", input.repo)
		];
	}

	const budget = new CallBudget(maxApiCalls);
	const state: RunState = {};
	const results: ContentEditItemResult[] = [];
	for (const item of items) {
		if (state.stopped) break;
		try {
			results.push(await readItem(octokit, budget, input.owner, input.repo, item, { maxDiffChars, maxEdits }, state));
		} catch (err) {
			if (err instanceof RateLimited) {
				state.stopped = {
					truncated: true,
					truncatedReason: "rate-limited",
					...(err.retryAfterSeconds !== undefined ? { retryAfterSeconds: err.retryAfterSeconds } : {})
				};
				break;
			}
			if (err instanceof CallBudgetExhausted) {
				state.stopped = { truncated: true, truncatedReason: "max-api-calls" };
				break;
			}
			// In a batch, an item that can't be read (deleted, wrong kind) is reported on its own so the
			// rest of the scan still runs; a single item keeps throwing.
			if (!batch || !(err instanceof Error) || !err.message.startsWith("content_edit_history: ")) throw err;
			results.push({
				kind: item.kind,
				...(item.number !== undefined ? { number: item.number } : {}),
				...(item.commentId !== undefined ? { commentId: item.commentId } : {}),
				...(item.nodeId !== undefined ? { nodeId: item.nodeId } : {}),
				edits: [],
				error: err.message.slice("content_edit_history: ".length)
			});
		}
	}
	const itemCut = results.find((r) => r.truncated);
	const trunc: Partial<Truncation> | undefined =
		state.stopped ?? (itemCut ? { truncated: true, truncatedReason: itemCut.truncatedReason as ContentEditTruncatedReason } : undefined);
	return { scanned: { items: results.length, requested: items.length }, results, ...(trunc ?? {}) };
}

export const CONTENT_EDIT_HISTORY_DESCRIPTION =
	"Read the edit revisions GitHub keeps for an issue body, a PR body or a comment (GraphQL userContentEdits; REST doesn't expose them), for scanning which revisions still contain some text and for checking that deleted revisions are really gone. Name an item by kind (issue, pull, issue_comment, review_comment) plus number (issue/PR), commentId (REST comment id) or nodeId (GraphQL node id, any kind), or pass items (up to 25, same owner/repo) to read several in one call; in a batch an item that can't be read (not found, wrong kind) gets its own error and the others still run. Each revision has id, createdAt, editedAt, editor, deletedAt, deletedBy and diff (the whole body as of that revision, null once deleted; cut to maxDiffChars with diffTruncated and diffLength). Revisions come back newest first, as GitHub returns them, with the item's url. Returns truncated:true with a reason if the call budget, the per-item edit cap or GitHub's rate limit is hit. Runs on the read PAT.";

const ITEM_SCHEMA = {
	type: "object" as const,
	required: ["kind"],
	additionalProperties: false,
	properties: {
		kind: {
			type: "string",
			enum: [...CONTENT_EDIT_KINDS],
			description: "issue, pull (PR body), issue_comment (issue or PR conversation comment) or review_comment (PR review comment)"
		},
		number: { type: "number", description: "issue or PR number (kind issue or pull; needs repo)" },
		commentId: { type: "number", description: "REST comment id (kind issue_comment or review_comment; needs repo)" },
		nodeId: { type: "string", description: "GraphQL node id of the item, for any kind (no repo needed)" }
	}
};

export const CONTENT_EDIT_HISTORY_SCHEMA = {
	type: "object" as const,
	required: ["owner"],
	additionalProperties: false,
	properties: {
		owner: { type: "string", description: "repository owner (org/user login); selects the read credential" },
		repo: { type: "string", description: "repository name (needed with number or commentId)" },
		kind: ITEM_SCHEMA.properties.kind,
		number: ITEM_SCHEMA.properties.number,
		commentId: ITEM_SCHEMA.properties.commentId,
		nodeId: ITEM_SCHEMA.properties.nodeId,
		items: {
			type: "array",
			minItems: 1,
			maxItems: MAX_BATCH_ITEMS,
			items: ITEM_SCHEMA,
			description: `batch form: up to ${MAX_BATCH_ITEMS} items from the same owner/repo; replaces kind/number/commentId/nodeId`
		},
		maxDiffChars: {
			type: "number",
			description: `cut each revision's diff to this many characters (default ${DEFAULT_MAX_DIFF_CHARS}, hard cap ${HARD_MAX_DIFF_CHARS}); a cut diff carries diffTruncated and diffLength`
		},
		maxEditsPerItem: {
			type: "number",
			description: `revisions read per item (default ${DEFAULT_MAX_EDITS_PER_ITEM}, hard cap ${HARD_MAX_EDITS_PER_ITEM})`
		},
		maxApiCalls: {
			type: "number",
			description: `REST lookups plus GraphQL pages for the whole call (default ${DEFAULT_MAX_API_CALLS}, hard cap ${HARD_MAX_API_CALLS})`
		}
	}
};
