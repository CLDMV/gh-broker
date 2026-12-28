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
const ISSUE_URL = "https://github.com/cldmv/gh-broker/issues/352";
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
		upstream.forward.mockResolvedValue(text({ number: 352, title: CLEAN_TITLE, body: "cleaned", state: "open", html_url: ISSUE_URL }));
		requestMock.mockResolvedValue({ data: { number: 352, title: EXACT_TITLE, body: "raw <b>", html_url: ISSUE_URL }, headers: {} });
		const out: any = await router().call("issue_read", { ...base, method: "get", exact: true });
		expect(JSON.parse(out.content[0].text)).toEqual({
			number: 352,
			title: EXACT_TITLE,
			body: "raw <b>",
			state: "open",
			html_url: ISSUE_URL
		});
		expect(upstream.forward).toHaveBeenCalledWith("issue_read", { ...base, method: "get" }, "token:cred:cldmv-read");
		expect(Octokit).toHaveBeenCalledWith({ auth: "token:cred:cldmv-read" });
		expect(requestMock).toHaveBeenCalledTimes(1);
		expect(requestMock.mock.calls[0]![0]).toBe("GET /repos/{owner}/{repo}/issues/{issue_number}");
		expect(requestMock.mock.calls[0]![1]).toMatchObject({ owner: "cldmv", repo: "gh-broker", issue_number: 352 });
	});

	it("replaces comment bodies by comment id, never by position", async () => {
		upstream.forward.mockResolvedValue(
			text([
				{ id: 22, body: "clean two", user: { login: "b" }, html_url: `${ISSUE_URL}#issuecomment-22` },
				{ id: 11, body: "clean one", user: { login: "a" }, html_url: `${ISSUE_URL}#issuecomment-11` }
			])
		);
		requestMock.mockImplementation(async (_route: string, p: any) => ({
			data: {
				id: p.comment_id,
				html_url: `${ISSUE_URL}#issuecomment-${p.comment_id}`,
				issue_url: "https://api.github.com/repos/cldmv/gh-broker/issues/352",
				body: p.comment_id === 11 ? "exact <one>" : "exact <two>"
			},
			headers: {}
		}));
		const out: any = await router().call("issue_read", { ...base, method: "get_comments", page: 2, perPage: 2, exact: true });
		expect(JSON.parse(out.content[0].text)).toEqual([
			{ id: 22, body: "exact <two>", user: { login: "b" }, html_url: `${ISSUE_URL}#issuecomment-22` },
			{ id: 11, body: "exact <one>", user: { login: "a" }, html_url: `${ISSUE_URL}#issuecomment-11` }
		]);
		expect(upstream.forward).toHaveBeenCalledWith(
			"issue_read",
			{ ...base, method: "get_comments", page: 2, perPage: 2 },
			"token:cred:cldmv-read"
		);
	});

	it("errors when the REST read fails, never returning cleaned text", async () => {
		upstream.forward.mockResolvedValue(text({ number: 352, title: CLEAN_TITLE, body: "b", html_url: ISSUE_URL }));
		requestMock.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));
		await expect(router().call("issue_read", { ...base, method: "get", exact: true })).rejects.toThrow(/exact/);
	});

	it("errors when the REST issue number does not match the upstream result", async () => {
		upstream.forward.mockResolvedValue(text({ number: 352, title: CLEAN_TITLE, body: "b", html_url: ISSUE_URL }));
		requestMock.mockResolvedValue({ data: { number: 999, title: "other", body: "x", html_url: ISSUE_URL }, headers: {} });
		await expect(router().call("issue_read", { ...base, method: "get", exact: true })).rejects.toThrow(/exact/);
	});

	it("errors when the REST html_url differs from the forwarded one (a transferred issue)", async () => {
		upstream.forward.mockResolvedValue(text({ number: 352, title: CLEAN_TITLE, body: "b", html_url: ISSUE_URL }));
		requestMock.mockResolvedValue({
			data: { number: 352, title: "other repo", body: "x", html_url: "https://github.com/cldmv/elsewhere/issues/352" },
			headers: {}
		});
		await expect(router().call("issue_read", { ...base, method: "get", exact: true })).rejects.toThrow(/exact/);
		upstream.forward.mockResolvedValue(text([{ id: 11, body: "c", html_url: `${ISSUE_URL}#issuecomment-11` }]));
		requestMock.mockResolvedValue({
			data: {
				id: 11,
				body: "x",
				issue_url: "https://api.github.com/repos/cldmv/gh-broker/issues/352",
				html_url: "https://github.com/cldmv/elsewhere/issues/352#issuecomment-11"
			},
			headers: {}
		});
		await expect(router().call("issue_read", { ...base, method: "get_comments", exact: true })).rejects.toThrow(/exact/);
		upstream.forward.mockResolvedValue(text({ number: 352, title: CLEAN_TITLE, body: "b" })); // no html_url to compare
		await expect(router().call("issue_read", { ...base, method: "get", exact: true })).rejects.toThrow(/exact/);
	});

	it("drops the cleaned nested titles, keeping number and URL", async () => {
		upstream.forward.mockResolvedValue(
			text({
				number: 352,
				title: CLEAN_TITLE,
				body: "b",
				html_url: ISSUE_URL,
				parent: { number: 1, title: "clean parent", url: "u1" },
				closed_by_pull_requests: { total: 1, references: [{ number: 9, title: "clean pr", url: "u9" }] }
			})
		);
		requestMock.mockResolvedValue({ data: { number: 352, title: EXACT_TITLE, body: "b", html_url: ISSUE_URL }, headers: {} });
		const out: any = await router().call("issue_read", { ...base, method: "get", exact: true });
		const got = JSON.parse(out.content[0].text);
		expect(got.parent).toEqual({ number: 1, url: "u1" });
		expect(got.closed_by_pull_requests).toEqual({ total: 1, references: [{ number: 9, url: "u9" }] });
		expect(out.content[0].text).not.toMatch(/clean parent|clean pr/);
	});

	it("errors when the forwarded result carries structured content or more than one text block", async () => {
		const issue = { number: 352, title: CLEAN_TITLE, body: "b", html_url: ISSUE_URL };
		requestMock.mockResolvedValue({ data: { ...issue, title: EXACT_TITLE }, headers: {} });
		upstream.forward.mockResolvedValue({ ...text(issue), structuredContent: issue });
		await expect(router().call("issue_read", { ...base, method: "get", exact: true })).rejects.toThrow(/exact/);
		upstream.forward.mockResolvedValue({ content: [...text(issue).content, ...text("extra").content] });
		await expect(router().call("issue_read", { ...base, method: "get", exact: true })).rejects.toThrow(/exact/);
		upstream.forward.mockResolvedValue({ ...text([]), structuredContent: {} });
		await expect(router().call("issue_read", { ...base, method: "get_comments", exact: true })).rejects.toThrow(/exact/);
		expect(requestMock).not.toHaveBeenCalled();
	});

	it("refuses exact before forwarding when issue_read is not augmented, and still forwards plain reads", async () => {
		const plainRouter = new Router(makeConfig(false), secrets as any, upstream as any);
		const plain = text({ number: 352, title: CLEAN_TITLE });
		upstream.forward.mockResolvedValue(plain);
		for (const exact of [true, "true", 1, null]) {
			await expect(plainRouter.call("issue_read", { ...base, method: "get", exact })).rejects.toThrow(/"augment": true/);
		}
		expect(upstream.forward).not.toHaveBeenCalled();
		expect(await plainRouter.call("issue_read", { ...base, method: "get" })).toBe(plain);
		expect(await plainRouter.call("issue_read", { ...base, method: "get", exact: false })).toBe(plain);
		expect(requestMock).not.toHaveBeenCalled();
	});

	it("errors when the REST comment id differs while html_url and issue_url match", async () => {
		upstream.forward.mockResolvedValue(text([{ id: 11, body: "c", html_url: `${ISSUE_URL}#issuecomment-11` }]));
		requestMock.mockResolvedValue({
			data: {
				id: 12,
				body: "x",
				html_url: `${ISSUE_URL}#issuecomment-11`,
				issue_url: "https://api.github.com/repos/cldmv/gh-broker/issues/352"
			},
			headers: {}
		});
		await expect(router().call("issue_read", { ...base, method: "get_comments", exact: true })).rejects.toThrow(/exact/);
	});

	it("errors when a comment belongs to another issue or cannot be read", async () => {
		upstream.forward.mockResolvedValue(text([{ id: 11, body: "c", html_url: `${ISSUE_URL}#issuecomment-11` }]));
		requestMock.mockResolvedValue({
			data: {
				id: 11,
				html_url: `${ISSUE_URL}#issuecomment-11`,
				issue_url: "https://api.github.com/repos/cldmv/gh-broker/issues/1",
				body: "x"
			},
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
		for (const exact of ["yes", "true", 1, null]) {
			await expect(router().call("issue_read", { ...base, method: "get", exact })).rejects.toThrow(/"exact" must be true or false/);
		}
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
		expect(read.inputSchema.properties.exact.description).toMatch(/nested titles/);
		expect(read.description).toMatch(/nested titles/);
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
