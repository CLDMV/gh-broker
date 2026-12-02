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
		// carries only the by-name GET; the by-id one exists in the docs.
		"GET /repositories/{repo_id}": {
			parameters: { repo_id: number };
			response: {
				data: Record<string, unknown>;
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
			response: {
				data: unknown;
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

/** The GraphQL bridge: POST /graphql through the typed map, with the envelope's ONE
 * documented narrowing (the map types the response `unknown`; GitHub's GraphQL envelope
 * is `{ data }` on success or `{ errors }` on failure). Returns the whole envelope, or
 * undefined when the response carries neither — the caller decides whether errors are
 * fatal. The documents themselves are validated against GitHub's published schema by
 * the test. */
export async function gql(
	octokit: Octokit,
	query: string,
	variables: Record<string, unknown>,
	signal: { signal?: AbortSignal } | undefined = undefined
): Promise<{ data?: Record<string, unknown>; errors?: unknown[] } | undefined> {
	const res = await req(octokit, "POST /graphql", { query, variables, ...withSignal(signal) });
	const envelope = res.data as { data?: Record<string, unknown>; errors?: unknown[] } | undefined;
	return envelope ?? undefined;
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
): Promise<unknown[]> {
	const items: unknown[] = [];
	for (let page = 1; page <= pages; page++) {
		// The pagination literals (`per_page`/`page`) are part of every list route's own
		// params; the spread keeps the route's shape, so the call stays fully typed. The
		// single narrowing here exists because TS cannot prove that a spread of a generic
		// `Endpoints[R]["parameters"]` still satisfies that same generic type.
		const pageParams = { ...params, per_page: 100 as const, page, ...withSignal(signal) } as Endpoints[R]["parameters"] & SignalOption;
		const res = await req(octokit, route, pageParams);
		const pageItems = Array.isArray(res.data) ? (res.data as unknown[]) : [];
		items.push(...pageItems);
		if (pageItems.length < 100) return items;
	}
	throw new Error(`${String(route)} has more than ${pages * 100} items`);
}
