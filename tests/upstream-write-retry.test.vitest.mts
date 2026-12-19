/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/upstream-write-retry.test.vitest.mts
 *	@Date: 2026-12-18T00:00:00-08:00 (1797580800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-18T00:00:00-08:00 (1797580800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Issue #326: the pooled upstream's one reconnect retry must not resend a write that may
 * already have reached GitHub. Everything runs through the real UpstreamPool (and the real
 * dispatchCall) with a stub Client whose callTool throws the SDK's own error shapes:
 * McpError -32001 for the 60 s request timeout, and StreamableHTTPError (numeric code = the
 * HTTP status, message "Streamable HTTP error: Error POSTing to endpoint: <body>") for a
 * non-OK POST. A streamable-HTTP server rejects a bad session before dispatching anything:
 * 404 "Session not found" (unknown/expired ID), 400 "Bad Request: Server not initialized" /
 * "Mcp-Session-Id header is required" (missing ID).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const { connectMock, callToolMock, listToolsMock, closeMock } = vi.hoisted(() => ({
	connectMock: vi.fn(),
	callToolMock: vi.fn(),
	listToolsMock: vi.fn(),
	closeMock: vi.fn()
}));

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
	Client: vi.fn(function (this: any) {
		this.connect = connectMock;
		this.callTool = callToolMock;
		this.listTools = listToolsMock;
		this.close = closeMock;
	})
}));
vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
	StreamableHTTPClientTransport: vi.fn(function () {})
}));

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UpstreamPool, isSessionRejected } from "../src/upstream.ts";
import { dispatchCall, forwardCall } from "../src/core/router-core.ts";
import { perCallUpstream } from "../src/core/invoke.ts";

const config: any = { listen: "unix:/x", upstream: "https://mcp.example.com/mcp/", tools: [], owners: {} };
const OK = { content: [{ type: "text", text: "ok" }] };

/** The SDK's McpError for the default 60 s request timeout (ErrorCode.RequestTimeout). */
const timeoutError = () => Object.assign(new Error("MCP error -32001: Request timed out"), { code: -32001 });
/** The SDK's StreamableHTTPError for a non-OK POST: code = HTTP status. */
const httpError = (status: number, body: string) =>
	Object.assign(new Error(`Streamable HTTP error: Error POSTing to endpoint: ${body}`), { code: status });
const sessionNotFound = () => httpError(404, '{"jsonrpc":"2.0","error":{"code":-32001,"message":"Session not found"},"id":null}');

describe("UpstreamPool write retry (#326)", () => {
	beforeEach(() => {
		connectMock.mockReset().mockResolvedValue(undefined);
		callToolMock.mockReset();
		listToolsMock.mockReset();
		closeMock.mockReset().mockResolvedValue(undefined);
		vi.mocked(Client).mockClear();
	});

	it("a write whose callTool times out runs once and the error propagates", async () => {
		callToolMock.mockRejectedValue(timeoutError());
		const pool = new UpstreamPool(config);
		await expect(pool.write.forward("create_issue", { title: "t" }, "TOK")).rejects.toThrow(/Request timed out/);
		expect(callToolMock).toHaveBeenCalledTimes(1);
	});

	it("merge_pull_request whose callTool times out runs once and the error propagates", async () => {
		callToolMock.mockRejectedValue(timeoutError());
		const pool = new UpstreamPool(config);
		await expect(pool.write.forward("merge_pull_request", { pullNumber: 7 }, "TOK")).rejects.toThrow(/timed out/);
		expect(callToolMock).toHaveBeenCalledTimes(1);
	});

	it("merge_pull_request through dispatchCall with a real pool and a timing-out callTool runs callTool once", async () => {
		callToolMock.mockRejectedValue(timeoutError());
		const pool = new UpstreamPool(config);
		const deps = { resolveToken: vi.fn(), upstream: pool };
		const rule = { name: "merge_pull_request", mode: "write" };
		await expect(
			dispatchCall(deps as any, rule as any, "merge_pull_request", { owner: "example-org" }, "example-org", "TOK", "tester")
		).rejects.toThrow(/timed out/);
		expect(callToolMock).toHaveBeenCalledTimes(1);
	});

	it("a write that fails with a 5xx, a reset or a connection-closed error runs once", async () => {
		for (const err of [
			httpError(502, "Bad Gateway"),
			httpError(500, "boom"),
			new Error("fetch failed: ECONNRESET"),
			Object.assign(new Error("MCP error -32000: Connection closed"), { code: -32000 })
		]) {
			callToolMock.mockReset().mockRejectedValue(err);
			const pool = new UpstreamPool(config);
			await expect(pool.write.forward("add_issue_comment", {}, "TOK")).rejects.toBe(err);
			expect(callToolMock).toHaveBeenCalledTimes(1);
		}
	});

	it("a write whose first callTool gets 404 Session not found reconnects and runs once more", async () => {
		callToolMock.mockRejectedValueOnce(sessionNotFound()).mockResolvedValueOnce(OK);
		const pool = new UpstreamPool(config);
		await expect(pool.write.forward("create_issue", {}, "TOK")).resolves.toEqual(OK);
		expect(callToolMock).toHaveBeenCalledTimes(2);
		expect(vi.mocked(Client)).toHaveBeenCalledTimes(2); // fresh session
	});

	it("a write retries on the 400 session errors too", async () => {
		for (const body of ["Bad Request: Server not initialized", "Bad Request: Mcp-Session-Id header is required"]) {
			callToolMock.mockReset().mockRejectedValueOnce(httpError(400, body)).mockResolvedValueOnce(OK);
			const pool = new UpstreamPool(config);
			await expect(pool.write.forward("create_issue", {}, "TOK")).resolves.toEqual(OK);
			expect(callToolMock).toHaveBeenCalledTimes(2);
		}
	});

	it("a write does not retry on an unrelated 400 or a 404-coded error without the SDK's HTTP shape", async () => {
		for (const err of [httpError(400, "Bad Request: invalid arguments"), Object.assign(new Error("not found"), { code: 404 })]) {
			callToolMock.mockReset().mockRejectedValue(err);
			const pool = new UpstreamPool(config);
			await expect(pool.write.forward("create_issue", {}, "TOK")).rejects.toBe(err);
			expect(callToolMock).toHaveBeenCalledTimes(1);
		}
	});

	it("a write does not retry on a 400 that merely mentions a session in passing", async () => {
		const err = httpError(400, '{"error":"invalid argument: session_name must not be empty"}');
		callToolMock.mockRejectedValue(err);
		const pool = new UpstreamPool(config);
		await expect(pool.write.forward("create_issue", { session: "x" }, "TOK")).rejects.toBe(err);
		expect(callToolMock).toHaveBeenCalledTimes(1);
	});

	it("a write does not retry on a 401 or 403", async () => {
		for (const status of [401, 403]) {
			callToolMock.mockReset().mockRejectedValue(httpError(status, "Session denied"));
			const pool = new UpstreamPool(config);
			await expect(pool.write.forward("create_issue", {}, "TOK")).rejects.toThrow();
			expect(callToolMock).toHaveBeenCalledTimes(1);
		}
	});

	it("a write whose session rejection repeats propagates after exactly one retry", async () => {
		callToolMock.mockRejectedValue(sessionNotFound());
		const pool = new UpstreamPool(config);
		await expect(pool.write.forward("create_issue", {}, "TOK")).rejects.toThrow(/Session not found/);
		expect(callToolMock).toHaveBeenCalledTimes(2);
	});

	it("a failed write still evicts the client so the next call reconnects", async () => {
		callToolMock.mockRejectedValueOnce(timeoutError()).mockResolvedValueOnce(OK);
		const pool = new UpstreamPool(config);
		await expect(pool.write.forward("create_issue", {}, "TOK")).rejects.toThrow();
		await expect(pool.forward("get_me", {}, "TOK")).resolves.toEqual(OK);
		expect(vi.mocked(Client)).toHaveBeenCalledTimes(2);
	});

	it("a read whose callTool times out is still retried once", async () => {
		callToolMock.mockRejectedValueOnce(timeoutError()).mockResolvedValueOnce(OK);
		const pool = new UpstreamPool(config);
		await expect(pool.forward("get_me", {}, "TOK")).resolves.toEqual(OK);
		expect(callToolMock).toHaveBeenCalledTimes(2);
	});

	it("forwardCall with write false goes through the real pool's read forward and is retried once", async () => {
		callToolMock.mockRejectedValueOnce(timeoutError()).mockResolvedValueOnce(OK);
		const pool = new UpstreamPool(config);
		await expect(forwardCall(pool, "get_me", {}, "TOK", undefined, undefined, false)).resolves.toEqual(OK);
		expect(callToolMock).toHaveBeenCalledTimes(2);
	});

	it("listToolsFor keeps its retry on any error", async () => {
		listToolsMock.mockRejectedValueOnce(timeoutError()).mockResolvedValueOnce({ tools: [] });
		const pool = new UpstreamPool(config);
		await expect(pool.listToolsFor("TOK")).resolves.toEqual([]);
		expect(listToolsMock).toHaveBeenCalledTimes(2);
	});
});

describe("isSessionRejected against the real SDK error class (#326)", () => {
	it("matches what the installed SDK throws for a 404 and a session 400, and nothing else", async () => {
		const { StreamableHTTPError } = await vi.importActual<typeof import("@modelcontextprotocol/sdk/client/streamableHttp.js")>(
			"@modelcontextprotocol/sdk/client/streamableHttp.js"
		);
		const post = (status: number, body: string) => new StreamableHTTPError(status, `Error POSTing to endpoint: ${body}`);
		expect(isSessionRejected(post(404, "Session not found"))).toBe(true);
		expect(isSessionRejected(post(400, "Bad Request: Server not initialized"))).toBe(true);
		expect(isSessionRejected(post(400, "Bad Request: Mcp-Session-Id header is required"))).toBe(true);
		expect(isSessionRejected(post(400, "invalid session_name argument"))).toBe(false);
		expect(isSessionRejected(post(500, "Session not found"))).toBe(false);
		expect(isSessionRejected(new Error("Streamable HTTP error: Session not found"))).toBe(false); // no numeric code
	});
});

describe("write forward through the router core (#326)", () => {
	const args = { owner: "example-org" };
	const fake = () => ({ forward: vi.fn().mockResolvedValue(OK), write: { forward: vi.fn().mockResolvedValue(OK) } });
	const run = (upstream: unknown, rule: object, tool: string) =>
		dispatchCall({ resolveToken: vi.fn(), upstream } as any, rule as any, tool, args, "example-org", "TOK", "tester");

	it("a read-mode forward uses forward with the exact three-argument shape the daemon pins", async () => {
		const upstream = fake();
		await run(upstream, { name: "get_me", mode: "read" }, "get_me");
		expect(upstream.forward).toHaveBeenCalledWith("get_me", args, "TOK");
		expect(upstream.forward.mock.calls[0]).toHaveLength(3);
		expect(upstream.write.forward).not.toHaveBeenCalled();
	});

	it("a write-mode forward uses the write forward, same shape", async () => {
		const upstream = fake();
		await run(upstream, { name: "create_issue", mode: "write" }, "create_issue");
		expect(upstream.write.forward).toHaveBeenCalledWith("create_issue", args, "TOK");
		expect(upstream.write.forward.mock.calls[0]).toHaveLength(3);
		expect(upstream.forward).not.toHaveBeenCalled();
	});

	it("an upstream with no write forward gets a write through forward, shape unchanged", async () => {
		const upstream = { forward: vi.fn().mockResolvedValue(OK) };
		await run(upstream, { name: "create_issue", mode: "write" }, "create_issue");
		expect(upstream.forward).toHaveBeenCalledWith("create_issue", args, "TOK");
	});

	it("merge_pull_request (write) goes through the write forward", async () => {
		const upstream = fake();
		await run(upstream, { name: "merge_pull_request", mode: "write" }, "merge_pull_request");
		expect(upstream.write.forward).toHaveBeenCalledTimes(1);
		expect(upstream.forward).not.toHaveBeenCalled();
	});

	it("a manifest write tool configured as read still goes through the write forward", async () => {
		const upstream = fake();
		await run(upstream, { name: "merge_pull_request", mode: "read" }, "merge_pull_request");
		expect(upstream.write.forward).toHaveBeenCalledTimes(1);
		expect(upstream.forward).not.toHaveBeenCalled();
	});

	it("a manifest write tool configured as read runs callTool once on a timeout (real pool)", async () => {
		callToolMock.mockReset().mockRejectedValue(timeoutError());
		const pool = new UpstreamPool(config);
		const rule = { name: "create_repository", mode: "read" };
		await expect(run(pool, rule, "create_repository")).rejects.toThrow(/timed out/);
		expect(callToolMock).toHaveBeenCalledTimes(1);
	});

	it("a write keeps its signal and timeout in place", async () => {
		const upstream = fake();
		const signal = new AbortController().signal;
		await forwardCall(upstream as any, "create_issue", args, "TOK", signal, 5000, true);
		expect(upstream.write.forward).toHaveBeenCalledWith("create_issue", args, "TOK", signal, 5000);
	});

	it("an augmented read-mode forward stays on forward at three arguments", async () => {
		const upstream = fake();
		await run(upstream, { name: "pull_request_read", mode: "read", augment: true }, "pull_request_read");
		expect(upstream.forward.mock.calls[0]).toHaveLength(3);
		expect(upstream.write.forward).not.toHaveBeenCalled();
	});
});

describe("library per-call forwarder (#326)", () => {
	beforeEach(() => {
		connectMock.mockReset().mockResolvedValue(undefined);
		callToolMock.mockReset();
		closeMock.mockReset().mockResolvedValue(undefined);
	});

	it("never retries: a timing-out write runs callTool exactly once", async () => {
		callToolMock.mockRejectedValue(timeoutError());
		const up = perCallUpstream("https://mcp.example.com/mcp/");
		await expect(up.forward("merge_pull_request", {}, "TOK")).rejects.toThrow(/timed out/);
		expect(callToolMock).toHaveBeenCalledTimes(1);
		expect(connectMock).toHaveBeenCalledTimes(1);
	});
});
