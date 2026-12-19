/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/upstream.ts
 *	@Date: 2026-07-07T00:24:51-07:00 (1783409091)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:21-08:00 (1795935261)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import pkg from "../package.json" with { type: "json" };
import type { Config } from "./types.ts";
import type { Upstream } from "./router-core.ts";

const CLIENT_INFO = { name: "cldmv-gh-broker", version: pkg.version };

/**
 * Pool of MCP client connections to the hosted GitHub MCP — one per bearer token,
 * so each org's PAT drives its own upstream session. Connections are created lazily
 * and reused; the PAT is only ever set as an `Authorization: Bearer` header and is
 * never logged.
 */
export class UpstreamPool implements Upstream {
	private readonly url: URL;
	private readonly clients = new Map<string, Promise<Client>>();

	constructor(config: Config) {
		this.url = new URL(config.upstream);
	}

	private connect(token: string): Promise<Client> {
		const existing = this.clients.get(token);
		if (existing) return existing;
		const pending = (async (): Promise<Client> => {
			const client = new Client(CLIENT_INFO);
			const transport = new StreamableHTTPClientTransport(this.url, {
				requestInit: { headers: { Authorization: `Bearer ${token}` } }
			});
			await client.connect(transport);
			return client;
		})();
		// Don't cache a failed connect — let the next call retry.
		pending.catch(() => this.clients.delete(token));
		this.clients.set(token, pending);
		return pending;
	}

	async forward(
		tool: string,
		args: Record<string, unknown>,
		token: string,
		signal?: AbortSignal,
		___timeoutMs?: number // part of the Upstream signature; the daemon's pooled client has no per-call timeout
	): Promise<CallToolResult> {
		return this.call(tool, args, token, signal);
	}

	/**
	 * The forward for a write-mode call (issue #326). Same call shape, but the reconnect retry
	 * is limited to a rejected session: a timeout, a reset or an HTTP error after the POST went
	 * out may mean the tool already ran, and resending would run it twice.
	 */
	readonly write = {
		forward: (
			tool: string,
			args: Record<string, unknown>,
			token: string,
			signal?: AbortSignal,
			___timeoutMs?: number // part of the Upstream signature
		): Promise<CallToolResult> => this.call(tool, args, token, signal, isSessionRejected)
	};

	private call(
		tool: string,
		args: Record<string, unknown>,
		token: string,
		signal?: AbortSignal,
		retryable?: (err: unknown) => boolean
	): Promise<CallToolResult> {
		// The signal reaches the MCP request when a caller passes one. A library host may pass
		// none (the one-argument callTool, pinned by tests/upstream.test.vitest.mts); the daemon
		// always passes its MCP request's cancel signal (issue #329), so its calls carry
		// `{ signal }` as the request options (pinned by tests/cancel-signal.test.vitest.mts).
		return this.withReconnect(
			token,
			(client) =>
				signal
					? (client.callTool({ name: tool, arguments: args }, undefined, { signal }) as Promise<CallToolResult>)
					: (client.callTool({ name: tool, arguments: args }) as Promise<CallToolResult>),
			retryable,
			signal
		);
	}

	/** Fetch upstream tool schemas (owner-independent) to build the advertised catalog. */
	async listToolsFor(token: string): Promise<Tool[]> {
		return this.withReconnect(token, async (client) => (await client.listTools()).tools);
	}

	/**
	 * Run an upstream op with a single transparent reconnect. The hosted MCP's
	 * streamable-HTTP session can die server-side (idle-session expiry, upstream
	 * restart) even though our cached client still looks connected — the next call
	 * then fails with "invalid session". Rather than surface that first failure to
	 * the agent (and leave it stuck until the whole broker restarts), evict the dead
	 * client and retry ONCE with a fresh connection. A genuinely broken call (bad
	 * token, real upstream error) fails the retry too and propagates.
	 *
	 * A call whose `signal` was cancelled (not timed out) is rethrown at once: a cancel is not a sign of a bad
	 * session, so the pooled client stays and nothing is retried.
	 *
	 * `retryable` narrows which thrown errors earn the retry; absent, every error does
	 * (reads are idempotent). A write passes {@link isSessionRejected}: a timeout, a reset
	 * or an HTTP error after the POST went out may mean the tool already ran, and resending
	 * would run it twice (issue #326).
	 */
	private async withReconnect<T>(
		token: string,
		op: (client: Client) => Promise<T>,
		retryable?: (err: unknown) => boolean,
		signal?: AbortSignal
	): Promise<T> {
		for (let attempt = 0; ; attempt++) {
			const client = await this.connect(token);
			try {
				return await op(client);
			} catch (err) {
				// A cancelled call says nothing about the session's health: the SDK rejects with a
				// request timeout carrying the abort reason. Keep the pooled client and don't retry.
				// A timeout abort (a library host's AbortSignal.timeout) is not a cancel: that session
				// may be hung, so it is evicted as before.
				if (signal?.aborted && !(signal.reason instanceof Error && signal.reason.name === "TimeoutError")) throw err;
				// Evict the (possibly stale) session so this retry / the next call reconnects.
				this.clients.delete(token);
				if (attempt >= 1 || (retryable && !retryable(err))) throw err;
			}
		}
	}
}

/**
 * True when a thrown error proves the hosted MCP rejected the session BEFORE the tool ran.
 * The SDK's StreamableHTTPClientTransport throws `StreamableHTTPError` (message
 * `Streamable HTTP error: Error POSTing to endpoint: <body>`, numeric `code` = the HTTP
 * status) for a non-OK POST. The SDK's own streamable-HTTP server rejects a bad session
 * before dispatching anything (server/webStandardStreamableHttp.js validateSession):
 * 404 "Session not found" for an unknown or closed session ID, and 400 "Bad Request: Server
 * not initialized" / "Bad Request: Mcp-Session-Id header is required". Any 404 counts (no
 * tool runs on a 404); a 400 counts only with one of those two exact phrases. Everything
 * else (the SDK's `McpError` -32001 request timeout, -32000 connection closed, a 5xx, a
 * reset socket, a 401/403) can happen after the request reached the server, so a write is
 * not resent.
 *
 * Unverified: what GitHub's hosted MCP returns for an expired session. Its source isn't
 * available here, and this pool never records `transport.sessionId`, so whether the hosted
 * server issues sessions at all hasn't been checked (the SDK client only sends an
 * `Mcp-Session-Id` when the server issued one). If it answers an expired session with
 * something other than the shapes above, a write fails with that error instead of being
 * retried, which is the safe direction; reads still retry on anything.
 *
 * Matched structurally: the class itself is not imported so a mocked transport module
 * can't break it.
 */
export function isSessionRejected(err: unknown): boolean {
	const e = err as { code?: unknown; message?: unknown } | null;
	if (!e || typeof e.message !== "string" || !e.message.startsWith("Streamable HTTP error:")) return false;
	if (e.code === 404) return true;
	return e.code === 400 && /Server not initialized|Mcp-Session-Id header is required/.test(e.message);
}
