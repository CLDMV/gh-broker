/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/rest.ts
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
		// The org Actions variables routes (the map carries only the org secrets):
		// https://docs.github.com/en/rest/actions/variables#list-organization-variables
		"GET /orgs/{org}/variables": {
			parameters: { org: string; per_page?: number; page?: number };
			response: {
				data: { total_count: number; variables: Array<Record<string, unknown>> };
				status: number;
				url: string;
				headers: Record<string, unknown>;
			};
		};
		// https://docs.github.com/en/rest/repos/repos#get-a-repository-by-id — the map
		// carries only the by-name GET; the by-id one exists in the docs (its response is
		// the same repository object).
		"GET /repositories/{repo_id}": {
			parameters: { repo_id: number };
			response: {
				data: { id: number; full_name: string; [key: string]: unknown };
				status: number;
				url: string;
				headers: Record<string, unknown>;
			};
		};
		// https://docs.github.com/en/rest/actions/variables#get-an-organization-variable
		"GET /orgs/{org}/variables/{name}": {
			parameters: { org: string; name: string };
			response: {
				data: Record<string, unknown>;
				status: number;
				url: string;
				headers: Record<string, unknown>;
			};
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

/** The error a checked GraphQL read throws: a field the document promised is missing or
 * mistyped — the read fails CLOSED (the review's round-4 A2), never silently partial. */
export class GraphqlReadError extends Error {}

/** Checked reads over GraphQL data: every accessor validates at runtime and THROWS on a
 * missing or mistyped field. The single checked narrowing (typeof object → a string-key
 * map) sits right after its own check, in gqlObject — nothing else casts. */
export function gqlObject(value: unknown, what: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null) throw new GraphqlReadError(`the GraphQL read's ${what} is missing or mistyped`);
	return value as Record<string, unknown>;
}

/** The checked record narrowing for values read out of a response (typeof-guarded): a
 * mistyped value reads as undefined, never as a wrong-typed object. */
export const recordOf = (v: unknown): Record<string, unknown> | undefined =>
	typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;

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

/** The paginated walk over a list endpoint, fully typed against the route: every page is
 * `req`'d, the walk ends on a short page, and the cap throws (an over-cap list is a
 * refused read, never a silently partial one). */
export async function collectList<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"],
	signal: { signal?: AbortSignal } | undefined,
	pages = 10
): Promise<Array<Endpoints[R]["response"]["data"] extends readonly (infer I)[] ? I : never>> {
	type Item = Endpoints[R]["response"]["data"] extends readonly (infer I)[] ? I : never;
	const items: Item[] = [];
	for (let page = 1; page <= pages; page++) {
		// The pagination literals (`per_page`/`page`) are part of every list route's own
		// params; the spread keeps the route's shape, so the call stays fully typed. The
		// single narrowing here exists because TS cannot prove that a spread of a generic
		// `Endpoints[R]["parameters"]` still satisfies that same generic type.
		const pageParams = { ...params, per_page: 100 as const, page, ...withSignal(signal) } as Endpoints[R]["parameters"] & SignalOption;
		const res = await req(octokit, route, pageParams);
		// Array.isArray is the guard; the route's own item type is the checked result.
		const pageItems: Item[] = Array.isArray(res.data) ? (res.data as Item[]) : [];
		items.push(...pageItems);
		if (pageItems.length < 100) return items;
	}
	throw new Error(`${String(route)} has more than ${pages * 100} items`);
}
