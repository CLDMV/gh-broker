/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/cancel-signal.test.vitest.mts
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

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { connect, type Socket } from "node:net";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServer } from "../src/server.ts";
import { Router } from "../src/router.ts";
import { MergePacer } from "../src/merge-pacer.ts";

// Issue #329: the daemon hands the MCP request's cancel signal to Router.call, which puts
// it in the call's route deps — so a cancelled call stops waiting in the merge pacer and
// reaches the upstream forward as its signal.

// Real node:net, except createServer remembers the listening servers so teardown can close them.
const seen = vi.hoisted(() => ({ servers: [] as any[] }));
vi.mock("node:net", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:net")>();
	return {
		...actual,
		createServer: (listener: (s: any) => void) => {
			const server = actual.createServer(listener);
			seen.servers.push(server);
			return server;
		}
	};
});

// The recovery test drives the 5xx poll through the mocked Octokit every instance shares.
const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock("@octokit/core", () => ({
	Octokit: vi.fn(function (this: any) {
		this.request = requestMock;
	})
}));

const okResult = () => ({ content: [{ type: "text", text: "ok" }] });

describe("the server hands the MCP request's signal to Router.call", () => {
	const root = join(process.cwd(), "tmp", "tests", "cancel-signal");
	const sockets: Socket[] = [];
	afterEach(() => {
		for (const s of sockets.splice(0)) s.destroy();
		for (const server of seen.servers.splice(0)) server.close();
	});
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	it("a tools/call carries a live signal, and notifications/cancelled aborts it", async () => {
		const caseDir = join(root, "c0");
		rmSync(caseDir, { recursive: true, force: true });
		mkdirSync(caseDir, { recursive: true });
		const groupFile = join(caseDir, "group");
		writeFileSync(groupFile, `gh-broker-agent-repo:x:${process.getgid!()}:gh-broker,repo\n`);
		const dir = join(caseDir, "agents");

		let received: AbortSignal | undefined;
		let release!: () => void;
		const entered = new Promise<void>((resolve) => {
			const router: any = {
				call: vi.fn(async (_name: string, _args: unknown, caller: { signal?: AbortSignal }) => {
					received = caller.signal;
					resolve();
					await new Promise<void>((r) => (release = r));
					return okResult();
				})
			};
			void startServer(
				{ listen: `agents:${dir}` } as any,
				router,
				[{ name: "get_me", description: "me", inputSchema: { type: "object" } }] as any,
				{
					groupFile
				}
			);
		});
		// startServer resolves after listening; wait for the socket by retrying the connect.
		let sock: Socket | undefined;
		for (let i = 0; i < 100 && !sock; i++) {
			sock = await new Promise<Socket | undefined>((resolve) => {
				const s = connect(join(dir, "repo.sock"), () => resolve(s));
				s.once("error", () => resolve(undefined));
			});
			if (!sock) await new Promise((r) => setTimeout(r, 20));
		}
		expect(sock).toBeDefined();
		sockets.push(sock!);
		const send = (msg: unknown): void => void sock!.write(JSON.stringify(msg) + "\n");
		const initialized = new Promise<void>((resolve) => sock!.once("data", () => resolve()));
		send({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } }
		});
		await initialized;
		send({ jsonrpc: "2.0", method: "notifications/initialized" });
		send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_me", arguments: {} } });
		await entered;
		expect(received).toBeInstanceOf(AbortSignal);
		expect(received!.aborted).toBe(false);
		send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 2, reason: "agent gave up" } });
		try {
			await vi.waitFor(() => expect(received!.aborted).toBe(true));
		} finally {
			release();
		}
	});
});

describe("Router.call routes the caller's signal into the dispatch", () => {
	let secrets: any;
	let upstream: { forward: ReturnType<typeof vi.fn> };
	let logLines: string[];

	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logLines.push(a.join(" ")));
		logLines = [];
		secrets = { resolve: vi.fn((ref: string) => `token:${ref}`), has: vi.fn(() => true) };
		upstream = { forward: vi.fn(async () => okResult()) };
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	const config = (): any => ({
		listen: "agents:/run/gh-broker/agents",
		upstream: "https://api.githubcopilot.com/mcp/",
		tools: [
			{ name: "merge_pull_request", mode: "write", otp: false },
			{ name: "get_me", mode: "read" }
		],
		owners: { alpha: { read: "cred:alpha-read", write: "cred:alpha-write" } }
	});
	const gate = () => ({
		enabled: false,
		hardLockRefusal: () => undefined,
		authorize: vi.fn(() => undefined as any),
		status: () => ({})
	});
	const router = (pacer?: MergePacer) =>
		new Router(config(), secrets, upstream as any, undefined, gate() as any, undefined, undefined, undefined, undefined, pacer);
	const merge = (r: Router, repo: string, signal?: AbortSignal) =>
		r.call("merge_pull_request", { owner: "alpha", repo }, { user: "tester", ...(signal ? { signal } : {}) });

	it("a forward receives the call's signal", async () => {
		const ctl = new AbortController();
		await router().call("get_me", { owner: "alpha" }, { user: "tester", signal: ctl.signal });
		expect(upstream.forward).toHaveBeenCalledTimes(1);
		expect(upstream.forward.mock.calls[0]![3]).toBe(ctl.signal);
	});

	it("a call without a signal forwards exactly as before", async () => {
		await router().call("get_me", { owner: "alpha" }, { user: "tester" });
		expect(upstream.forward.mock.calls[0]).toEqual(["get_me", { owner: "alpha" }, "token:cred:alpha-read"]);
	});

	it("a merge aborted while waiting in the pacer rejects at once, never reaches the upstream, and does not block the next merge", async () => {
		const r = router(new MergePacer(8000));
		await merge(r, "first");
		expect(upstream.forward).toHaveBeenCalledTimes(1);

		const ctl = new AbortController();
		const waiting = merge(r, "second", ctl.signal);
		const rejected = expect(waiting).rejects.toMatchObject({ name: "AbortError" });
		await vi.advanceTimersByTimeAsync(1000);
		ctl.abort();
		await vi.advanceTimersByTimeAsync(0);
		await rejected;
		expect(upstream.forward).toHaveBeenCalledTimes(1);

		// The aborted merge left the lane: the next one runs after the first's pacing interval.
		const third = merge(r, "third");
		await vi.advanceTimersByTimeAsync(6999); // 7999 ms after the first merge finished
		expect(upstream.forward).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1); // 8000 ms
		await third;
		expect(upstream.forward).toHaveBeenCalledTimes(2);
		expect(upstream.forward.mock.calls.map((c) => (c[1] as { repo: string }).repo)).toEqual(["first", "third"]);

		// The aborted call is audited as an error row, not dropped.
		const row = logLines.map((l) => JSON.parse(l)).find((x) => x.repo === "alpha/second");
		expect(row).toMatchObject({ tool: "merge_pull_request", decision: "forward", ok: false });
	});

	it("a daemon read forward is exactly (tool, args, token, signal)", async () => {
		const ctl = new AbortController();
		await router().call("get_me", { owner: "alpha" }, { user: "tester", signal: ctl.signal });
		expect(upstream.forward).toHaveBeenCalledWith("get_me", { owner: "alpha" }, "token:cred:alpha-read", ctl.signal);
		expect(upstream.forward.mock.calls[0]).toHaveLength(4);
	});

	it("a daemon write forward goes through the write forward as exactly (tool, args, token, signal)", async () => {
		const write = { forward: vi.fn(async () => okResult()) };
		const r = new Router(
			{ ...config(), tools: [{ name: "create_issue", mode: "write", otp: false }] },
			secrets,
			{ ...upstream, write } as any,
			undefined,
			gate() as any
		);
		const ctl = new AbortController();
		await r.call("create_issue", { owner: "alpha", repo: "thing" }, { user: "tester", signal: ctl.signal });
		expect(write.forward).toHaveBeenCalledWith("create_issue", { owner: "alpha", repo: "thing" }, "token:cred:alpha-write", ctl.signal);
		expect(write.forward.mock.calls[0]).toHaveLength(4);
		expect(upstream.forward).not.toHaveBeenCalled();
	});

	it("a string abort reason (what the SDK's cancel notification carries) rejects with an Error and lands in the audit detail", async () => {
		const r = router(new MergePacer(8000));
		await merge(r, "first");
		const ctl = new AbortController();
		const waiting = merge(r, "second", ctl.signal);
		const rejected = expect(waiting).rejects.toSatisfy((e: unknown) => e instanceof Error && e.message === "aborted: agent gave up");
		await vi.advanceTimersByTimeAsync(1000);
		ctl.abort("agent gave up");
		await vi.advanceTimersByTimeAsync(0);
		await rejected;
		const row = logLines.map((l) => JSON.parse(l)).find((x) => x.repo === "alpha/second");
		expect(row).toMatchObject({ ok: false, detail: "aborted: agent gave up" });
	});

	it("a non-Error thrown after a pacing wait becomes an Error and keeps the paced note in the audit detail", async () => {
		upstream.forward.mockResolvedValueOnce(okResult()).mockImplementationOnce(() => Promise.reject("upstream said no"));
		const r = router(new MergePacer(8000));
		await merge(r, "first");
		const second = merge(r, "second");
		const rejected = expect(second).rejects.toSatisfy((e: unknown) => e instanceof Error && e.message === "upstream said no");
		await vi.advanceTimersByTimeAsync(8000);
		await rejected;
		const row = logLines.map((l) => JSON.parse(l)).find((x) => x.repo === "alpha/second");
		expect(row).toMatchObject({ ok: false, detail: "paced 8.0 s; upstream said no" });
	});

	it("a merge aborted during the 5xx recovery polling ends promptly with the original failure result, audited as it returned", async () => {
		const failure = {
			isError: true,
			content: [
				{
					type: "text",
					text: "failed to merge pull request: PUT https://api.github.com/repos/alpha/thing/pulls/7/merge: 502 Server Error []"
				}
			]
		};
		upstream.forward.mockResolvedValueOnce(failure);
		requestMock.mockReset();
		requestMock.mockResolvedValue({ data: { merged: false, state: "open", mergeable_state: "clean" } });
		const ctl = new AbortController();
		let settled = false;
		const call = router().call(
			"merge_pull_request",
			{ owner: "alpha", repo: "thing", pullNumber: 7 },
			{ user: "tester", signal: ctl.signal }
		);
		void call.then(() => (settled = true));
		await vi.advanceTimersByTimeAsync(0);
		expect(requestMock).toHaveBeenCalledTimes(1); // the first poll ran
		expect(settled).toBe(false); // and the call is waiting out the poll interval
		ctl.abort("agent gave up");
		await vi.advanceTimersByTimeAsync(0);
		expect(settled).toBe(true);
		expect(await call).toEqual(failure);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(requestMock).toHaveBeenCalledTimes(1); // polling stopped with the abort
		expect(upstream.forward).toHaveBeenCalledTimes(1); // never a second merge call
		const row = logLines.map((l) => JSON.parse(l)).find((x) => x.tool === "merge_pull_request");
		expect(row).toMatchObject({ ok: true });
	});
});
