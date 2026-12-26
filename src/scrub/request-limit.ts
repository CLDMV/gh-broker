/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/request-limit.ts
 *	@Date: 2026-12-25T15:32:41-08:00 (1798241561)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T15:32:41-08:00 (1798241561)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The time limit of the scrub's GitHub and npm requests, one rule for every client that sends them. */

import type { Octokit } from "@octokit/core";
import { isRecord } from "./narrow.ts";

/** The most one operation's requests take together: the every-issue walks have no page limit. */
export const OPERATION_LIMIT_MS = 3_600_000;

/** The least a repository delete gets: GitHub ends a request itself after 10 seconds, and a delete with no
 * answer costs the user a new code. */
const DELETE_LIMIT_MS = 60_000;

/** A timeout setting from the environment. A value that is no limit is refused. */
export function parseTimeout(name: string, value: string | undefined, fallback = 10_000): number {
	if (value === undefined) return fallback;
	const ms = Number(value);
	if (!/^\d+$/.test(value) || ms < 1 || ms > 2_147_483_647)
		throw new Error(`${name} is "${value}": it must be whole milliseconds from 1 to 2147483647 (unset: ${fallback})`);
	return ms;
}

/** The one place a request gets its limit: `send` runs under its own timer and the operation's signal,
 * and a cut-off names the request. A write with no answer may have landed; a short read body fails. */
export async function limited<T>(
	{ name, write, ms, outer }: { name: string; write: boolean; ms: number; outer: AbortSignal | undefined },
	send: (signal: AbortSignal) => Promise<T>
): Promise<T> {
	const own = new AbortController();
	const timer = setTimeout(() => own.abort(new DOMException("the request timed out", "TimeoutError")), ms);
	const signal = outer ? AbortSignal.any([own.signal, outer]) : own.signal;
	const next = write ? "it may still have taken effect, so look before repeating it" : "try again";
	const why = (): string =>
		outer?.aborted
			? `${name} was cut off after 60 minutes of this operation — ${next}`
			: `${name} got no answer within ${ms} ms — ${next}; root sets GH_BROKER_SCRUB_TIMEOUT_MS`;
	try {
		const answer = await send(signal);
		if (!write && signal.aborted) throw new Error(why());
		return answer;
	} catch (err) {
		// An error that carries GitHub's answer keeps its text.
		if (signal.aborted && isRecord(err) && err.response === undefined) Object.defineProperty(err, "message", { value: why() });
		throw err;
	} finally {
		clearTimeout(timer);
	}
}

/** The limited client hands out nothing that could send without a limit. A symbol or `then` is asked for by the
 * runtime itself, and there is none. */
function refuse(owner: string, key: PropertyKey): undefined {
	if (typeof key === "symbol" || key === "then") return undefined;
	throw new Error(`the scrub's GitHub client sends only through request(route, params): ${owner}.${key} has no time limit`);
}

/** `source`, with every request its clients send under {@link limited}. Proxies keep Octokit's own types: only the
 * call of `request` changes. */
export function limitedClient(source: () => Octokit, ms: number): () => Octokit {
	return () => {
		const client = source();
		const request = new Proxy(client.request, {
			apply(send, _self, [route, params = {}]: [string, Record<string, unknown>?]) {
				const options = isRecord(params.request) ? params.request : {};
				const graphql = route === "POST /graphql";
				const write = graphql ? String(params.query).trimStart().startsWith("mutation") : !route.startsWith("GET ");
				const path = route.replace(/\{(\w+)\}/g, (slot, key: string) => String(params[key] ?? slot));
				const name = graphql ? (write ? "the GraphQL mutation" : "the GraphQL query") : path;
				const own = route === "DELETE /repos/{owner}/{repo}" ? Math.max(ms, DELETE_LIMIT_MS) : ms;
				const outer = options.signal instanceof AbortSignal ? options.signal : undefined;
				return limited({ name, write, ms: own, outer }, (signal) =>
					Reflect.apply(send, undefined, [route, { ...params, request: { ...options, signal } }])
				);
			},
			get: (_target, key) => refuse("request", key)
		});
		return new Proxy(client, { get: (_target, key) => (key === "request" ? request : refuse("client", key)) });
	};
}
