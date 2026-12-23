/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/issue-read-exact.test.vitest.mts
 *	@Date: 2026-12-23T09:00:00+00:00 (1798016400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T09:00:00+00:00 (1798016400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock("@octokit/core", () => ({
	Octokit: vi.fn(function (this: any) {
		this.request = requestMock;
	})
}));

import { Octokit } from "@octokit/core";
import { buildCatalog } from "../src/catalog.ts";
import { HostRouter } from "./helpers/router-host.mts";

class Router extends HostRouter {
	override call(tool: string, args: Record<string, unknown>, caller = { user: "tester" }) {
		return super.call(tool, args, caller);
	}
}

function makeConfig(augment = true): any {
	return {
		listen: "unix:/x.sock",
		upstream: "https://api.githubcopilot.com/mcp/",
		tools: [
			{ name: "issue_read", mode: "read", ...(augment ? { augment: true } : {}) },
			{ name: "list_issues", mode: "read" }
		],
		owners: { cldmv: { read: "cred:cldmv-read", write: "cred:cldmv-write" } }
	};
}

const text = (value: unknown) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });
const base = { owner: "cldmv", repo: "gh-broker", issue_number: 352 };
const CLEAN_TITLE = "`gh-broker scrub  --help` runs the command";
const EXACT_TITLE = "`gh-broker scrub <command> --help` runs the command";

describe("issue_read exact", () => {
	let upstream: { forward: ReturnType<typeof vi.fn> };
	const secrets = { resolve: vi.fn((ref: string) => `token:${ref}`), has: vi.fn(() => true) };

	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(console, "log").mockImplementation(() => {});
		upstream = { forward: vi.fn() };
	});
	afterEach(() => vi.restoreAllMocks());

	const router = () => new Router(makeConfig(), secrets as any, upstream as any);

	it("is a byte-identical forward with no REST call when exact is absent or false", async () => {
		const plain = text({ number: 352, title: CLEAN_TITLE, body: "b" });
		upstream.forward.mockResolvedValue(plain);
		expect(await router().call("issue_read", { ...base, method: "get" })).toBe(plain);
		expect(await router().call("issue_read", { ...base, method: "get", exact: false })).toBe(plain);
		expect(upstream.forward).toHaveBeenLastCalledWith("issue_read", { ...base, method: "get" }, "token:cred:cldmv-read");
		expect(requestMock).not.toHaveBeenCalled();
		expect(Octokit).not.toHaveBeenCalled();
	});

	it("replaces title and body with the REST values, stripping exact before forwarding", async () => {
		upstream.forward.mockResolvedValue(text({ number: 352, title: CLEAN_TITLE, body: "cleaned", state: "open" }));
		requestMock.mockResolvedValue({ data: { number: 352, title: EXACT_TITLE, body: "raw <b>", pull_request: undefined }, headers: {} });
		const out: any = await router().call("issue_read", { ...base, method: "get", exact: true });
		expect(JSON.parse(out.content[0].text)).toEqual({ number: 352, title: EXACT_TITLE, body: "raw <b>", state: "open" });
		expect(upstream.forward).toHaveBeenCalledWith("issue_read", { ...base, method: "get" }, "token:cred:cldmv-read");
		expect(Octokit).toHaveBeenCalledWith({ auth: "token:cred:cldmv-read" });
		expect(requestMock).toHaveBeenCalledTimes(1);
		expect(requestMock.mock.calls[0]![0]).toBe("GET /repos/{owner}/{repo}/issues/{issue_number}");
		expect(requestMock.mock.calls[0]![1]).toMatchObject({ owner: "cldmv", repo: "gh-broker", issue_number: 352 });
	});

	it("replaces comment bodies by comment id, never by position", async () => {
		upstream.forward.mockResolvedValue(
			text([
				{ id: 22, body: "clean two", user: { login: "b" } },
				{ id: 11, body: "clean one", user: { login: "a" } }
			])
		);
		requestMock.mockImplementation(async (_route: string, p: any) => ({
			data: {
				id: p.comment_id,
				issue_url: "https://api.github.com/repos/cldmv/gh-broker/issues/352",
				body: p.comment_id === 11 ? "exact <one>" : "exact <two>"
			},
			headers: {}
		}));
		const out: any = await router().call("issue_read", { ...base, method: "get_comments", page: 2, perPage: 2, exact: true });
		expect(JSON.parse(out.content[0].text)).toEqual([
			{ id: 22, body: "exact <two>", user: { login: "b" } },
			{ id: 11, body: "exact <one>", user: { login: "a" } }
		]);
		expect(upstream.forward).toHaveBeenCalledWith(
			"issue_read",
			{ ...base, method: "get_comments", page: 2, perPage: 2 },
			"token:cred:cldmv-read"
		);
	});

	it("errors when the REST read fails, never returning cleaned text", async () => {
		upstream.forward.mockResolvedValue(text({ number: 352, title: CLEAN_TITLE, body: "b" }));
		requestMock.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));
		await expect(router().call("issue_read", { ...base, method: "get", exact: true })).rejects.toThrow(/exact/);
	});

	it("errors when the REST issue number does not match the upstream result", async () => {
		upstream.forward.mockResolvedValue(text({ number: 352, title: CLEAN_TITLE, body: "b" }));
		requestMock.mockResolvedValue({ data: { number: 999, title: "other", body: "x" }, headers: {} });
		await expect(router().call("issue_read", { ...base, method: "get", exact: true })).rejects.toThrow(/exact/);
	});

	it("errors when a comment belongs to another issue or cannot be read", async () => {
		upstream.forward.mockResolvedValue(text([{ id: 11, body: "c" }]));
		requestMock.mockResolvedValue({
			data: { id: 11, issue_url: "https://api.github.com/repos/cldmv/gh-broker/issues/1", body: "x" },
			headers: {}
		});
		await expect(router().call("issue_read", { ...base, method: "get_comments", exact: true })).rejects.toThrow(/exact/);
		requestMock.mockRejectedValue(Object.assign(new Error("gone"), { status: 404 }));
		await expect(router().call("issue_read", { ...base, method: "get_comments", exact: true })).rejects.toThrow(/exact/);
	});

	it("errors when the upstream result is not the expected shape", async () => {
		upstream.forward.mockResolvedValue(text("not json"));
		await expect(router().call("issue_read", { ...base, method: "get", exact: true })).rejects.toThrow(/exact/);
		upstream.forward.mockResolvedValue(text([{ body: "no id" }]));
		await expect(router().call("issue_read", { ...base, method: "get_comments", exact: true })).rejects.toThrow(/exact/);
	});

	it("refuses exact on any other method, without calling anything", async () => {
		for (const method of ["get_labels", "get_sub_issues", undefined]) {
			await expect(router().call("issue_read", { ...base, ...(method ? { method } : {}), exact: true })).rejects.toThrow(
				/"exact" is only supported with method "get" or "get_comments"/
			);
		}
		await expect(router().call("issue_read", { ...base, method: "get", exact: "yes" })).rejects.toThrow(/"exact" must be true or false/);
		expect(upstream.forward).not.toHaveBeenCalled();
		expect(requestMock).not.toHaveBeenCalled();
	});
});

describe("issue_read and list_issues descriptions", () => {
	const resolveToken = async () => "tok";
	const up = (tools: any[]) => ({ listToolsFor: vi.fn().mockResolvedValue(tools) }) as any;
	const tools = [
		{ name: "issue_read", description: "Get issue details.", inputSchema: { type: "object", properties: { method: { type: "string" } } } },
		{ name: "list_issues", description: "List issues.", inputSchema: { type: "object", properties: {} } }
	];

	it("advertises exact, says it is unfiltered and that angle-bracket text can be missing", async () => {
		const catalog = await buildCatalog(makeConfig(), resolveToken, up(tools), {});
		const read: any = catalog.find((t) => t.name === "issue_read");
		const list: any = catalog.find((t) => t.name === "list_issues");
		expect(read.inputSchema.properties.exact).toMatchObject({ type: "boolean" });
		expect(read.inputSchema.properties.method).toEqual({ type: "string" });
		expect(read.inputSchema.properties.exact.description).toMatch(/unfiltered/);
		expect(read.inputSchema.properties.exact.description).toMatch(/hidden characters or instructions/);
		expect(read.inputSchema.properties.exact.description).toMatch(/data/);
		expect(read.description).toMatch(/angle brackets/);
		expect(read.description).toMatch(/exact/);
		expect(list.description).toMatch(/angle brackets/);
		expect(list.description).toMatch(/issue_read/);
		expect(list.inputSchema).toEqual(tools[1]!.inputSchema);
	});

	it("does not advertise exact when issue_read is not augmented", async () => {
		const catalog = await buildCatalog(makeConfig(false), resolveToken, up(tools), {});
		const read: any = catalog.find((t) => t.name === "issue_read");
		const list: any = catalog.find((t) => t.name === "list_issues");
		expect(read.inputSchema.properties.exact).toBeUndefined();
		expect(read.description).toMatch(/angle brackets/);
		expect(read.description).not.toMatch(/"exact"/);
		expect(list.description).toMatch(/angle brackets/);
		expect(list.description).not.toMatch(/issue_read with/);
	});
});
