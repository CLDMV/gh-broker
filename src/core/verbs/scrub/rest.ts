/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/rest.ts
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
 * The typed REST bridge for every scrub seam (the slice-5 review's structural fix).
 *
 * Every REST call routes through {@link req}, whose route and parameter and response
 * types come from `@octokit/types`' `Endpoints` map — so tsc rejects a route or method
 * that doesn't exist (PATCH vs PUT), an unknown body field, and a read of a response
 * field that doesn't exist. Call sites carry no casts on params or responses.
 */

import type { Octokit } from "@octokit/core";
import type { Endpoints } from "@octokit/types";

export type { Endpoints };

// The routes @octokit/types' map does not carry (classic projects were superseded by
// projectsV2 there), extended in ONE documented place per the review:
// https://docs.github.com/en/rest/projects/projects#list-repository-projects
declare module "@octokit/types" {
	interface Endpoints {
		"GET /repos/{owner}/{repo}/projects": {
			parameters: { owner: string; repo: string; state?: "open" | "closed" | "all" | "open_and_closed"; per_page?: number; page?: number };
			response: {
				data: Array<Record<string, unknown>>;
				status: number;
				url: string;
				headers: Record<string, unknown>;
			};
		};
		// Actions policies of a repo, which the map does not carry:
		// https://docs.github.com/en/rest/actions/policies
		"GET /repos/{owner}/{repo}/actions/policies": {
			parameters: { owner: string; repo: string; has_parents?: boolean; per_page?: number; page?: number };
			response: {
				data: { total_count: number; policies: Array<Record<string, unknown>> };
				status: number;
				url: string;
				headers: Record<string, unknown>;
			};
		};
		"GET /repos/{owner}/{repo}/actions/policies/{policy_id}": {
			parameters: { owner: string; repo: string; policy_id: number };
			response: { data: Record<string, unknown>; status: number; url: string; headers: Record<string, unknown> };
		};
		// Three settings of a repo that the map does not carry:
		// https://docs.github.com/en/rest/code-scanning/code-scanning
		"GET /repos/{owner}/{repo}/code-scanning/ai-scan": {
			parameters: { owner: string; repo: string };
			response: { data: { pr_scan: string }; status: number; url: string; headers: Record<string, unknown> };
		};
		// https://docs.github.com/en/rest/dependabot/runner-settings
		"GET /repos/{owner}/{repo}/dependabot/runner-settings": {
			parameters: { owner: string; repo: string };
			response: {
				data: { runner_type: string; runner_labels: string[]; runner_group: string | null };
				status: number;
				url: string;
				headers: Record<string, unknown>;
			};
		};
		// https://docs.github.com/en/rest/copilot/copilot-code-review
		"GET /repos/{owner}/{repo}/copilot/code-review/settings": {
			parameters: { owner: string; repo: string };
			response: { data: Record<string, unknown>; status: number; url: string; headers: Record<string, unknown> };
		};
		// The GraphQL endpoint (its body is dynamic by nature — the queries are validated
		// against GitHub's published schema by the gate test):
		// https://docs.github.com/en/graphql/guides/forming-calls-with-graphql
		"POST /graphql": {
			parameters: { query: string; variables?: Record<string, unknown> };
			// The response IS the GraphQL envelope: `{ data }` on success, `{ errors }` on
			// failure (https://docs.github.com/en/graphql/guides/forming-calls#the-graphql-
			// schema). The envelope's data is a JSON object whose shape is the document's —
			// its FIELDS are read through the checked accessors (gqlObject/gqlString/...)
			// which throw on a missing or mistyped field, so nothing casts the response.
			response: {
				data: { data?: Record<string, unknown>; errors?: Array<Record<string, unknown>> };
				status: number;
				url: string;
				headers: Record<string, unknown>;
			};
		};
	}
}

/** The abort signal rides in Octokit's own `request` option, so the params keep the
 * endpoint's documented shape and nothing else. */
export type SignalOption = { request?: { signal?: AbortSignal } };

/** Wrap a seam's `{ signal }` carrier into the request option (or nothing). */
export const withSignal = (signal: { signal?: AbortSignal } | undefined): SignalOption =>
	signal?.signal ? { request: { signal: signal.signal } } : {};

/** The one bridge between Octokit's own `request` and the typed map. Octokit's request
 * signature is `(route: string, options?: RequestParameters) => Promise<OctokitResponse<any>>`
 * — typed, but not generically against `Endpoints` — so this function is where the loose
 * call is narrowed to the `Endpoints` shape: once, here, and nowhere else. The cast is on
 * Octokit's own method object; every CALL SITE hands over typed params and receives typed
 * responses, with no casts of its own. */
export function req<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"] & SignalOption
): Promise<Endpoints[R]["response"]> {
	const typedRequest = octokit.request as <R2 extends keyof Endpoints>(
		route: R2,
		params: Endpoints[R2]["parameters"] & SignalOption
	) => Promise<Endpoints[R2]["response"]>;
	return typedRequest(route, params);
}

/** GitHub answered, in a form this version doesn't know. Asking again gives the same. */
export class UnknownForm extends Error {}

/** A list longer than the reads go: its form is known, and asking again gives the same. */
export class TooLong extends Error {}

/** Octokit hands on the text of a body it couldn't parse, also of one cut off by a broken connection: that is no answer. */
export const isTextForJson = (data: unknown): boolean => typeof data === "string";

/** The error a checked GraphQL read throws: a field the document promised is missing or
 * mistyped — the read fails CLOSED (the review's round-4 A2), never silently partial. */
export class GraphqlReadError extends UnknownForm {}

/** The variables lists: GitHub serves 30 a page and allows 1,000 per organisation, so 34 pages. */
export const VARIABLE_PAGES = 34;

/** A variable's identity is its name, and only when its value is a string: a row without a
 * value would be restored as an empty variable and counted as applied. */
export const variableId = (row: Record<string, unknown>): unknown => (typeof row.value === "string" ? row.name : undefined);

/** An unknown error value's HTTP status, when it carries one (Octokit's RequestError).
 * The core verbs cannot import outside src/core (the boundary test), so the seam's
 * shared narrowings live beside the bridge. */
export function errStatus(err: unknown): number | undefined {
	if (!isRecord(err) || typeof err.status !== "number") return undefined;
	return err.status;
}

/** An unknown throw value's message, without ever casting it. */
export function errMessage(err: unknown): string {
	if (err instanceof Error) return err.message;
	if (isRecord(err) && typeof err.message === "string") return err.message;
	return String(err);
}

/**
 * The status of a real answer from GitHub: only an error that carries `response` has one. Octokit gives its own
 * network errors and timeouts status 500 without a `response`, and those are no answer.
 */
export function answerStatus(err: unknown): number | undefined {
	if (!isRecord(err) || !isRecord(err.response) || typeof err.response.status !== "number") return undefined;
	return err.response.status;
}

/** Checked reads over GraphQL data: every accessor validates at runtime and THROWS on a
 * missing or mistyped field. The single checked narrowing (typeof object → a string-key
 * map) sits right after its own check, in gqlObject — nothing else casts. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	// Arrays are not records (round-3 note): a JSON array reaching a record guard must
	// read as absent, the way src/scrub/types.ts's isObject treats it, so a mistyped list
	// never masquerades as an object with index keys.
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function gqlObject(value: unknown, what: string): Record<string, unknown> {
	if (!isRecord(value)) throw new GraphqlReadError(`the GraphQL read's ${what} is missing or mistyped`);
	return value;
}

/** The checked record narrowing for values read out of a response (typeof-guarded): a
 * mistyped value reads as undefined, never as a wrong-typed object. */
export const recordOf = (v: unknown): Record<string, unknown> | undefined => (isRecord(v) ? v : undefined);

/** The checked list narrowing: only the object items survive. */
export const recordsOf = (v: unknown): Array<Record<string, unknown>> =>
	Array.isArray(v) ? v.filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null) : [];

/** A field read as a string; throws when it is missing or not a string. */
export function gqlString(node: Record<string, unknown> | undefined, field: string, what: string): string {
	const v = node?.[field];
	if (typeof v !== "string") throw new GraphqlReadError(`the GraphQL read's ${what}.${field} is missing or mistyped`);
	return v;
}

/** A field read as a number; throws when it is missing or not a number. */
export function gqlNumber(node: Record<string, unknown> | undefined, field: string, what: string): number {
	const v = node?.[field];
	if (typeof v !== "number") throw new GraphqlReadError(`the GraphQL read's ${what}.${field} is missing or mistyped`);
	return v;
}

/** A field read as an array; throws when it is missing or not an array. */
export function gqlArray(node: Record<string, unknown> | undefined, field: string, what: string): unknown[] {
	const v = node?.[field];
	if (!Array.isArray(v)) throw new GraphqlReadError(`the GraphQL read's ${what}.${field} is missing or mistyped`);
	return v;
}

/** A field's raw value, or undefined when absent — for the nullable fields a document
 * may legitimately leave out (the caller decides what absence means). */
export function gqlOptional(node: Record<string, unknown> | undefined, field: string): unknown {
	return node?.[field];
}

/** The GraphQL bridge: POST /graphql through the typed map (the extension types the
 * response as the envelope itself, so there is no cast here). Returns the envelope, or
 * undefined when the response carries neither data nor errors. The documents are
 * validated against GitHub's published schema by the test, and their FIELDS are read
 * through the checked accessors above — fail closed. */
export async function gql(
	octokit: Octokit,
	query: string,
	variables: Record<string, unknown>,
	signal: { signal?: AbortSignal } | undefined = undefined
): Promise<{ data?: Record<string, unknown>; errors?: Array<Record<string, unknown>> } | undefined> {
	const res = await req(octokit, "POST /graphql", { query, variables, ...withSignal(signal) });
	return res.data;
}

/** Whether an empty issue list means a repo without issues: GitHub's own `issues.totalCount`
 * must be zero and Issues must be on, since with Issues off old issues don't show. */
export async function expectNoIssues(
	octokit: Octokit,
	owner: string,
	repo: string,
	signal: { signal?: AbortSignal } | undefined
): Promise<void> {
	const envelope = await gql(
		octokit,
		`query($owner:String!$repo:String!){repository(owner:$owner name:$repo){hasIssuesEnabled issues(first:100){totalCount}}}`,
		{ owner, repo },
		signal
	);
	const errors = envelope?.errors;
	if (envelope === undefined || errors !== undefined)
		throw new Error(`the issue list is empty but GitHub's second count could not be read (${JSON.stringify(errors ?? "no data")})`);
	let total: number;
	let issuesOn: unknown;
	try {
		const repository = gqlObject(gqlOptional(envelope.data, "repository"), "repository");
		issuesOn = repository.hasIssuesEnabled;
		const issues = gqlObject(gqlOptional(repository, "issues"), "repository.issues");
		total = gqlNumber(issues, "totalCount", "repository.issues");
	} catch (err) {
		if (err instanceof GraphqlReadError)
			throw new Error(`the issue list is empty but GitHub's second count is unreadable (${err.message})`, { cause: err });
		throw err;
	}
	if (!Number.isInteger(total) || total < 0) throw new Error("the issue list is empty but GitHub's second count is not a whole number");
	if (total > 0) throw new Error(`the issue list is empty but GitHub counts ${total} issue${total === 1 ? "" : "s"}`);
	if (issuesOn === false)
		throw new Error("the issue list is empty, but Issues is turned off, so old issues may exist. Turn Issues on and try again");
	if (issuesOn !== true) throw new Error("the issue list is empty, but GitHub didn't say whether Issues is on. Try again");
}

/** What one list row's identity must be: a non-empty string or an integer. */
const validId = (id: unknown): boolean => (typeof id === "string" && id !== "") || (typeof id === "number" && Number.isInteger(id));

/** How a list is read: where the rows are, what names a row, and how many pages before the read gives up. */
export interface ListSpec {
	/** The key that holds the list. Absent: the body itself is the array. */
	key?: string;
	/** A row's identity: a non-empty string or an integer. Anything else makes the list unknown. */
	id: (row: Record<string, unknown>) => unknown;
	/** Pages before the read gives up. Default 10; the variables lists use 34. */
	pages?: number;
	/** Only a `Link` header says there is more: for a list GitHub doesn't page, however long. */
	linkOnly?: boolean;
}

/** A row of the route's list: the element of an unkeyed list, a plain record for a keyed one. */
export type RowOf<R extends keyof Endpoints> = Endpoints[R]["response"]["data"] extends readonly (infer I)[] ? I : Record<string, unknown>;

/** `fault`: the list is wrong in itself, or longer than the cap: reading again gives the same. */
export type ListRead<Item> =
	{ known: true; items: Item[]; ids: string[]; total: number | null } | { known: false; why: string; fault?: "form" | "long" };

/** One pass over a list: every page read once. `why` is a verb phrase; `mismatch` marks the
 * answers a concurrent change can cause (a total that moved), as opposed to a malformed body. */
export type ListWalk<Item> =
	{ rows: Item[]; ids: string[]; total: number | null; capped: boolean; pages: number } | { why: string; mismatch: boolean };

/** A walk judged: clean, or the reason it isn't (`mismatch`: a concurrent change can cause it). */
type Judged<Item> =
	| { clean: true; rows: Item[]; ids: string[]; total: number | null; pages: number }
	| { clean: false; why: string; mismatch: boolean; capped: boolean };

/** One pass over a list endpoint, typed against the route. Checks, per page: the list is
 * exactly at `key` (or is the body), `total_count` is a whole number or absent and the same
 * on every page, and every row is an object with a valid id. Whether a page was the last
 * comes from the `Link` header's `rel="next"`; without the header, a full page of 100 or a
 * known total not yet reached means more. At `pages` with more to come the walk is `capped`. */
export async function walkList<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"],
	list: ListSpec,
	signal?: { signal?: AbortSignal }
): Promise<ListWalk<RowOf<R>>> {
	const pages = list.pages ?? 10;
	const isRow = (value: unknown): value is RowOf<R> & Record<string, unknown> => isRecord(value);
	const rows: RowOf<R>[] = [];
	const ids: string[] = [];
	let total: number | null = null;
	for (let page = 1; page <= pages; page++) {
		// The pagination literals (`per_page`/`page`) are part of every list route's own
		// params; the spread keeps the route's shape, so the call stays fully typed. The
		// single narrowing here exists because TS cannot prove that a spread of the generic
		// `Endpoints[R]["parameters"]` still satisfies that same generic type.
		const pageParams = { ...params, per_page: 100 as const, page, ...withSignal(signal) } as Endpoints[R]["parameters"] & SignalOption;
		const res = await req(octokit, route, pageParams);
		const body: unknown = res.data;
		if (isTextForJson(body)) return { why: `page ${page} did not return JSON`, mismatch: true };
		// A 200 whose body is not the list is NOT an empty last page: the list cannot be
		// shown complete, so the read is wrong, not short.
		const listed: unknown = list.key === undefined ? body : isRecord(body) ? body[list.key] : undefined;
		if (!Array.isArray(listed)) return { why: `page ${page} did not return an array`, mismatch: false };
		let pageTotal: number | null = null;
		if (list.key !== undefined && isRecord(body) && body.total_count !== undefined) {
			const count = body.total_count;
			if (typeof count !== "number" || !Number.isInteger(count) || count < 0)
				return { why: `page ${page} gave a total that is not a number`, mismatch: false };
			pageTotal = count;
		}
		if (page > 1 && pageTotal !== total) return { why: "gave different totals on different pages", mismatch: true };
		total = pageTotal;
		for (const row of listed) {
			if (!isRow(row) || !validId(list.id(row))) return { why: `page ${page} has an entry without its name, id or value`, mismatch: false };
			rows.push(row);
			ids.push(String(list.id(row)));
		}
		const link = isRecord(res.headers) ? res.headers.link : undefined;
		const more =
			typeof link === "string"
				? /<[^>]*>\s*;\s*rel="next"/.test(link)
				: !list.linkOnly && (listed.length >= 100 || (total !== null && rows.length < total && listed.length > 0));
		if (!more) return { rows, ids, total, capped: false, pages: page };
	}
	return { rows, ids, total, capped: true, pages };
}

/** Whether a list gave one entry twice. */
export const repeated = (ids: readonly string[]): boolean => new Set(ids).size !== ids.length;

/** What a finished walk must satisfy to count as clean: not capped, ids distinct, a known
 * total equal to the number of ids. The cap is reported before a repeated id. */
function judge<Item>(walk: ListWalk<Item>, pages: number): Judged<Item> {
	if ("why" in walk) return { clean: false, why: walk.why, mismatch: walk.mismatch, capped: false };
	if (walk.capped)
		return {
			clean: false,
			why: `hit the walk cap: it has more than ${pages * 100} items (${walk.rows.length} read)`,
			mismatch: false,
			capped: true
		};
	if (repeated(walk.ids)) return { clean: false, why: "gave the same entry twice", mismatch: true, capped: false };
	if (walk.total !== null && walk.total !== walk.ids.length)
		return { clean: false, why: `gave a total of ${walk.total} and ${walk.ids.length} entries`, mismatch: true, capped: false };
	return { clean: true, rows: walk.rows, ids: walk.ids, total: walk.total, pages: walk.pages };
}

/** Read a whole list, or say it is unknown. Only a wrong answer is unknown; a failed request
 * still throws with its status. One clean read decides when the list has a total or fits one
 * page; a list of several pages without a total needs two clean reads with the same ids. After
 * any mismatch nothing read so far counts: a fresh pair of clean, equal reads decides, up to 3
 * tries in all (so never more than 6 reads). A malformed body, total or row, and the cap, are
 * unknown at once. */
export async function readList<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"],
	list: ListSpec,
	signal?: { signal?: AbortSignal }
): Promise<ListRead<RowOf<R>>> {
	const pages = list.pages ?? 10;
	let why = "";
	let mismatched = false;
	for (let attempt = 1; attempt <= 3; attempt++) {
		const first = judge(await walkList(octokit, route, params, list, signal), pages);
		if (!first.clean) {
			if (!first.mismatch) return { known: false, why: first.why, fault: first.capped ? "long" : "form" };
			why = first.why;
			mismatched = true;
			continue;
		}
		// One clean read decides only before any mismatch, and only for a list with a total
		// or one that fit on one page.
		if (!mismatched && (first.total !== null || first.pages === 1))
			return { known: true, items: first.rows, ids: first.ids, total: first.total };
		const second = judge(await walkList(octokit, route, params, list, signal), pages);
		if (!second.clean) {
			if (!second.mismatch) return { known: false, why: second.why, fault: second.capped ? "long" : "form" };
			why = second.why;
			mismatched = true;
			continue;
		}
		if (first.ids.length === second.ids.length && first.ids.every((id, i) => id === second.ids[i]))
			return { known: true, items: second.rows, ids: second.ids, total: second.total };
		why = "gave different entries on two reads";
		mismatched = true;
	}
	return { known: false, why };
}

/** {@link readList} for the callers that want a throw: `<route> <why>` when the list is unknown. */
export async function fullList<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"],
	list: ListSpec,
	signal?: { signal?: AbortSignal }
): Promise<RowOf<R>[]> {
	const read = await readList(octokit, route, params, list, signal);
	if (!read.known) {
		const Failed = read.fault === "long" ? TooLong : read.fault === "form" ? UnknownForm : Error;
		throw new Failed(`${String(route)} ${read.why}`);
	}
	return read.items;
}

/** The single-pass walk for the callers that read twice themselves (`ownerListHas`): the same
 * checks as {@link readList}, no second read, and a throw. The cap keeps its own wording
 * (`has more than N items`), which callers match. */
export async function collectList<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"],
	signal: { signal?: AbortSignal } | undefined,
	id: (row: Record<string, unknown>) => unknown = (row) => row.id,
	pages = 10
): Promise<RowOf<R>[]> {
	const read = judge(await walkList(octokit, route, params, { id, pages }, signal), pages);
	if (!read.clean) throw new Error(`${String(route)} ${read.capped ? `has more than ${pages * 100} items` : read.why}`);
	return read.rows;
}

/** A response header, in either spelling, off the error or off its response. */
function headerOf(err: unknown, name: string, spelled: string): unknown {
	const raw = (isRecord(err) && isRecord(err.response) ? err.response.headers : undefined) ?? (isRecord(err) ? err.headers : undefined);
	const headers = isRecord(raw) ? raw : {};
	return headers[name] ?? headers[spelled];
}

const retryAfterOf = (err: unknown): unknown => headerOf(err, "retry-after", "Retry-After");

/** Whether a 403 is a rate limit. GitHub marks one with a retry-after or x-ratelimit-remaining: 0 header, or a
 * secondary-rate-limit message (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). */
export function isLimit403(err: unknown): boolean {
	const remaining = headerOf(err, "x-ratelimit-remaining", "X-RateLimit-Remaining");
	return retryAfterOf(err) !== undefined || remaining === "0" || remaining === 0 || /rate limit/i.test(errMessage(err));
}

/** Why a read failed. `until` is when a limit ends, in milliseconds. */
export type Unread = {
	/** `form`: {@link UnknownForm}. */
	why: "limit" | "token" | "forbidden" | "missing" | "refused" | "noanswer" | "unsure" | "form" | "long";
	until?: number;
	text?: string;
	/** `unsure`: GitHub showed that there is one. */
	found?: true;
};

/** Whether a value stands for a failed read. A value's own `unread` field, as a destruction set's reasons, is not that. */
export const isUnread = (value: unknown): value is { unread: Unread } =>
	isRecord(value) && isRecord(value.unread) && typeof value.unread.why === "string";

export function whyUnread(err: unknown): Unread {
	const status = errStatus(err);
	const list: unknown[] = isRecord(err) && Array.isArray(err.graphqlErrors) ? err.graphqlErrors : [];
	const types = list.map((e) => (isRecord(e) ? e.type : undefined));
	const forbidden = types.includes("FORBIDDEN");
	// The mark is the node read's own: any of its errors was a limit.
	const marked = isRecord(err) && err.rateLimited === true;
	if (marked || status === 429 || (status === 403 && isLimit403(err)) || (types.includes("RATE_LIMITED") && !forbidden)) {
		const after = Number(retryAfterOf(err) ?? Number.NaN);
		const reset = Number(headerOf(err, "x-ratelimit-reset", "X-RateLimit-Reset") ?? Number.NaN);
		const until = Number.isFinite(after) ? Date.now() + after * 1000 : reset * 1000;
		return Number.isFinite(until) ? { why: "limit", until } : { why: "limit" };
	}
	if (status === 401) return { why: "token" };
	if (status === 403 || forbidden) return { why: "forbidden" };
	if (status === 404 || types.includes("NOT_FOUND")) return { why: "missing" };
	// Any other refusal GitHub really answered. A 408 is a request it did not wait for.
	if (status !== undefined && status >= 400 && status < 500 && status !== 408) return { why: "refused" };
	return { why: "noanswer" };
}

/** The entries of a GraphQL list don't add up to GitHub's count. */
export class Incomplete extends Error {
	constructor() {
		super("a list doesn't hold as many entries as GitHub counts");
	}
}

/** Every entry of one list, from its first page on (read too where it didn't come with its owner). `counts`: the
 * fields of the first page one of which the entries have to be as many as; the first of them is the total. A later
 * page's `filteredCount` is only what is left after its cursor, so just the total has to stay the same. */
export async function gqlEntries(
	first: unknown,
	counts: string[],
	fetch: (after: string | null) => Promise<unknown>
): Promise<Array<Record<string, unknown>>> {
	let page = first === undefined ? await fetch(null) : first;
	const all: Array<Record<string, unknown>> = [];
	const cursors = new Set<string>();
	let totals: number[] | undefined;
	for (;;) {
		const list = gqlObject(page, "list");
		const nodes = gqlArray(list, "nodes", "list");
		for (const value of nodes) {
			const entry = recordOf(value);
			if (!entry) throw new Incomplete();
			all.push(entry);
		}
		const info = gqlObject(list.pageInfo, "list.pageInfo");
		totals ??= counts.map((name) => gqlNumber(list, name, "list"));
		if (gqlNumber(list, "totalCount", "list") !== totals[0]) throw new Incomplete();
		if (all.length > Math.max(...totals) || repeated(all.map((entry) => gqlString(entry, "id", "entry")))) throw new Incomplete();
		if (info.hasNextPage === false) {
			if (!totals.includes(all.length)) throw new Incomplete();
			return all;
		}
		const after = gqlString(info, "endCursor", "list.pageInfo");
		if (nodes.length === 0 || cursors.has(after)) throw new Incomplete();
		cursors.add(after);
		page = await fetch(after);
	}
}
