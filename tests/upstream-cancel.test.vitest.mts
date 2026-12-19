/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/upstream-cancel.test.vitest.mts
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

import { describe, it, expect, vi, beforeEach } from "vitest";

const { connectMock, callToolMock } = vi.hoisted(() => ({ connectMock: vi.fn(), callToolMock: vi.fn() }));

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
	Client: vi.fn(function (this: any) {
		this.connect = connectMock;
		this.callTool = callToolMock;
		this.listTools = vi.fn();
	})
}));
vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
	StreamableHTTPClientTransport: vi.fn(function () {})
}));

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UpstreamPool } from "../src/upstream.ts";

// Issue #329: the daemon's pool receives the MCP request's cancel signal. It reaches the
// SDK as the callTool request options, and a cancel leaves the pooled session alone.

const config: any = { listen: "unix:/x", upstream: "https://api.githubcopilot.com/mcp/", tools: [], owners: {} };

/** A callTool that stays pending until the signal fires, then rejects the way the SDK does: with the abort reason. */
const hangUntilAborted = (_params: unknown, _schema: unknown, options?: { signal?: AbortSignal }) =>
	new Promise((_resolve, reject) => {
		options!.signal!.addEventListener("abort", () => reject(new Error(`MCP error -32001: ${String(options!.signal!.reason)}`)), {
			once: true
		});
	});

describe("UpstreamPool with a call signal (issue #329)", () => {
	beforeEach(() => {
		connectMock.mockReset().mockResolvedValue(undefined);
		callToolMock.mockReset();
		vi.mocked(Client).mockClear();
	});

	it("a read forward calls callTool with { signal } as the request options", async () => {
		callToolMock.mockResolvedValue({ content: [] });
		const ctl = new AbortController();
		await new UpstreamPool(config).forward("get_me", { a: 1 }, "TOK", ctl.signal);
		expect(callToolMock).toHaveBeenCalledWith({ name: "get_me", arguments: { a: 1 } }, undefined, { signal: ctl.signal });
	});

	it("a write forward calls callTool with { signal } as the request options", async () => {
		callToolMock.mockResolvedValue({ content: [] });
		const ctl = new AbortController();
		await new UpstreamPool(config).write.forward("create_issue", { a: 1 }, "TOK", ctl.signal);
		expect(callToolMock).toHaveBeenCalledWith({ name: "create_issue", arguments: { a: 1 } }, undefined, { signal: ctl.signal });
	});

	it("a read aborted mid-callTool runs once, never reconnects, and leaves the pooled client for the next call", async () => {
		callToolMock.mockImplementationOnce(hangUntilAborted).mockResolvedValue({ content: [{ type: "text", text: "next" }] });
		const pool = new UpstreamPool(config);
		const ctl = new AbortController();
		const call = pool.forward("get_me", {}, "TOK", ctl.signal);
		const rejected = expect(call).rejects.toThrow("agent gave up");
		await vi.waitFor(() => expect(callToolMock).toHaveBeenCalledTimes(1));
		ctl.abort("agent gave up");
		await rejected;
		expect(callToolMock).toHaveBeenCalledTimes(1);
		expect(connectMock).toHaveBeenCalledTimes(1);
		expect(vi.mocked(Client)).toHaveBeenCalledTimes(1);

		const next = await pool.forward("get_me", {}, "TOK", new AbortController().signal);
		expect(next).toEqual({ content: [{ type: "text", text: "next" }] });
		expect(vi.mocked(Client)).toHaveBeenCalledTimes(1); // the same pooled session
	});

	it("a write aborted mid-callTool also keeps the pooled client", async () => {
		callToolMock.mockImplementationOnce(hangUntilAborted).mockResolvedValue({ content: [] });
		const pool = new UpstreamPool(config);
		const ctl = new AbortController();
		const rejected = expect(pool.write.forward("create_issue", {}, "TOK", ctl.signal)).rejects.toThrow("stop");
		await vi.waitFor(() => expect(callToolMock).toHaveBeenCalledTimes(1));
		ctl.abort("stop");
		await rejected;
		await pool.forward("get_me", {}, "TOK");
		expect(vi.mocked(Client)).toHaveBeenCalledTimes(1);
	});

	it("a failure with no abort still evicts and retries once (unchanged)", async () => {
		callToolMock.mockRejectedValueOnce(new Error("stale")).mockResolvedValue({ content: [] });
		const ctl = new AbortController();
		await new UpstreamPool(config).forward("get_me", {}, "TOK", ctl.signal);
		expect(callToolMock).toHaveBeenCalledTimes(2);
		expect(vi.mocked(Client)).toHaveBeenCalledTimes(2);
	});

	it("a timeout abort (not a cancel) still evicts the session", async () => {
		callToolMock.mockRejectedValueOnce(new Error("timed out")).mockResolvedValue({ content: [] });
		const ctl = new AbortController();
		const call = new UpstreamPool(config).forward("get_me", {}, "TOK", ctl.signal);
		ctl.abort(new DOMException("timed out", "TimeoutError"));
		await call;
		expect(vi.mocked(Client)).toHaveBeenCalledTimes(2);
	});
});
