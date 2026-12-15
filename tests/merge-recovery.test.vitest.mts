/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/merge-recovery.test.vitest.mts
 *	@Date: 2026-12-15T00:00:00-08:00 (1797321600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-15T06:11:10-08:00 (1797343870)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * merge_pull_request's 5xx / "merge already in progress" recovery (issue #322). The
 * upstream failure text is the one the hosted MCP produces — its
 * NewGitHubAPIErrorResponse wraps the REST error as
 * "failed to merge pull request: <go-github's ErrorResponse.Error()>", and that shape
 * is "METHOD url: STATUS Message []". The Octokit client is the same constructor mock
 * the router suite uses; every interval and window is shrunk so no test sleeps for real.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock("@octokit/core", () => ({
	// Constructable mock (arrow fns can't be `new`-ed) — every instance shares requestMock.
	Octokit: vi.fn(function (this: any) {
		this.request = requestMock;
	})
}));

import { Octokit } from "@octokit/core";
import { mergePullRequestWithRecovery, type MergeRecoveryOptions } from "../src/core/verbs/merge-recovery.ts";
import { dispatchCall } from "../src/core/router-core.ts";

const ARGS = { owner: "example-org", repo: "example-repo", pullNumber: 7 };

/** The hosted MCP's text for a 502 from the merge endpoint (github-mcp-server + go-github shapes). */
const TEXT_502 =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/7/merge: 502 Server Error []";
const TEXT_504 =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/7/merge: 504 Gateway Timeout []";
const TEXT_409_IN_PROGRESS =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/7/merge: 409 merge already in progress []";
const TEXT_405_NOT_MERGEABLE =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/7/merge: 405 Pull Request is not mergeable []";

const errorResult = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
const okResult = (text: string) => ({ content: [{ type: "text", text }] });

/** Insta-windows: every poll interval is 1 ms and every window tens of ms — nothing sleeps for real. */
const FAST: MergeRecoveryOptions = { prPollMs: 1, prWindowMs: 60, checkPollMs: 1, checkWindowMs: 60 };

/** The merge always succeeds on the second PR poll at sha ABC; the check-suite route is the caller's. */
function pollMergesAt(suites: () => unknown): void {
	let pullCalls = 0;
	requestMock.mockImplementation(async (route: string) => {
		if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}") {
			pullCalls++;
			return pullCalls === 1
				? { data: { merged: false, state: "open", mergeable_state: "clean" } }
				: { data: { merged: true, merge_commit_sha: "abc123" } };
		}
		if (route === "GET /repos/{owner}/{repo}/commits/{ref}/check-suites") return suites();
		throw new Error(`unexpected route ${route}`);
	});
}

function newClient(): any {
	return new (Octokit as any)({ auth: "token:under-test" });
}

describe("merge_pull_request recovery", () => {
	beforeEach(() => {
		requestMock.mockReset();
	});

	it("waits out a 502, sees the merge land, and reports a present push event after exactly one merge call", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		pollMergesAt(() => ({ data: { total_count: 2, check_suites: [{ id: 1 }, { id: 2 }] } }));
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, merge_commit_sha: "abc123", recovered: true, push_event: "present" });
		expect(parsed.note).toMatch(/^merge call returned 502; the merge completed on GitHub\. A check suite is on abc123/);
		expect(out.isError).toBeUndefined();
		expect(forward).toHaveBeenCalledTimes(1);
		expect(requestMock).toHaveBeenCalledTimes(3); // two PR polls + one check-suite read
	});

	it("reports a missing push event when no check suite appears within the window", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		pollMergesAt(() => ({ data: { total_count: 0, check_suites: [] } }));
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, merge_commit_sha: "abc123", recovered: true, push_event: "missing" });
		expect(parsed.note).toMatch(/No check suite appeared on abc123 within \d+ s: no push event, so base-branch CI didn't run\.$/);
	});

	it("reports an unknown push event (still a non-error result) when the check-suite read is refused", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		pollMergesAt(() => {
			throw Object.assign(new Error("Must have admin rights"), { status: 403 });
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, merge_commit_sha: "abc123", recovered: true, push_event: "unknown" });
		expect(parsed.note).toContain("HTTP 403");
		expect(out.isError).toBeUndefined();
	});

	it("a check-suite read that never succeeds reports unknown, never a claim that CI didn't run", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		pollMergesAt(() => {
			throw Object.assign(new Error("Bad credentials"), { status: 401 });
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, merge_commit_sha: "abc123", recovered: true, push_event: "unknown" });
		expect(parsed.note).toContain("The check-suite read never succeeded for abc123 (last read returned HTTP 401)");
		expect(parsed.note).not.toContain("didn't run");
		expect(out.isError).toBeUndefined();
	});

	it("a check-suite read that succeeded at least once but then keeps failing still reports missing", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		let suiteCalls = 0;
		pollMergesAt(() => {
			// The first read succeeds (no suites); every later read fails with a 5xx.
			if (++suiteCalls > 1) throw Object.assign(new Error("boom"), { status: 502 });
			return { data: { total_count: 0, check_suites: [] } };
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ recovered: true, push_event: "missing" });
		expect(parsed.note).toContain("no push event, so base-branch CI didn't run");
	});

	it("a 'merge already in progress' (409) triggers the same recovery", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_409_IN_PROGRESS));
		pollMergesAt(() => ({ data: { total_count: 1, check_suites: [{ id: 1 }] } }));
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, recovered: true, push_event: "present" });
		expect(parsed.note).toMatch(/^merge call failed with "merge already in progress"; the merge completed on GitHub\./);
		expect(forward).toHaveBeenCalledTimes(1);
	});

	it("a gateway-timeout (504) triggers recovery too", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_504));
		pollMergesAt(() => ({ data: { total_count: 1, check_suites: [{ id: 1 }] } }));
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		expect(JSON.parse((out.content[0] as { text: string }).text)).toMatchObject({ recovered: true, push_event: "present" });
	});

	it("a thrown timeout runs the recovery instead of surfacing raw", async () => {
		const forward = vi.fn().mockRejectedValue(new Error("The operation was aborted due to timeout"));
		pollMergesAt(() => ({ data: { total_count: 1, check_suites: [{ id: 1 }] } }));
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, recovered: true, push_event: "present" });
		expect(parsed.note).toMatch(/^merge call failed \(The operation was aborted due to timeout\); the merge completed on GitHub\./);
		expect(forward).toHaveBeenCalledTimes(1);
	});

	it("a 405 'not mergeable' passes through unchanged, with no polling at all", async () => {
		const original = errorResult(TEXT_405_NOT_MERGEABLE);
		const forward = vi.fn().mockResolvedValue(original);
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		expect(out).toEqual(original);
		expect(requestMock).not.toHaveBeenCalled();
	});

	it("a 404 on the PR poll passes through unchanged after a single read", async () => {
		const original = errorResult(TEXT_502);
		const forward = vi.fn().mockResolvedValue(original);
		requestMock.mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 }));
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		expect(out).toEqual(original);
		expect(requestMock).toHaveBeenCalledTimes(1);
	});

	it("a merged PR whose result carries no merge_commit_sha reports an unknown push event", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		requestMock.mockImplementation(async (route: string) => {
			if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}") return { data: { merged: true, merge_commit_sha: null } };
			throw new Error(`unexpected route ${route}`);
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, merge_commit_sha: null, recovered: true, push_event: "unknown" });
		expect(parsed.note).toContain("The merge result carried no merge_commit_sha");
	});

	it("a PR that never merges returns the original error with a not-seen note", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		requestMock.mockResolvedValue({ data: { merged: false, state: "open", mergeable_state: "clean" } });
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		expect(out.isError).toBe(true);
		expect((out.content[0] as { text: string }).text).toContain(TEXT_502);
		expect((out.content[0] as { text: string }).text).toMatch(/; the merge was not seen within \d+ s of polling$/);
		expect(forward).toHaveBeenCalledTimes(1);
	});

	it("a PR that never merges annotates a thrown error the same way", async () => {
		const forward = vi.fn().mockRejectedValue(new Error("The operation was aborted due to timeout"));
		requestMock.mockResolvedValue({ data: { merged: false, state: "open", mergeable_state: "clean" } });
		await expect(mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST)).rejects.toThrow(
			/^The operation was aborted due to timeout; the merge was not seen within \d+ s of polling$/
		);
	});

	it("a closed-unmerged PR stops the poll early and returns the original error", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		requestMock.mockResolvedValue({ data: { merged: false, state: "closed" } });
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		expect(out).toEqual(errorResult(TEXT_502));
		expect(requestMock).toHaveBeenCalledTimes(1); // one poll, then stop
	});

	it("an abort during the merge wait stops the polling at once and passes the original error through", async () => {
		const controller = new AbortController();
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		requestMock.mockImplementation(async () => {
			controller.abort();
			return { data: { merged: false, state: "open", mergeable_state: "clean" } };
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, controller.signal, FAST);
		expect(out).toEqual(errorResult(TEXT_502));
		expect(requestMock).toHaveBeenCalledTimes(1); // aborted before the second poll
	});

	it("an abort during the check-suite wait reports an unknown push event, not an error", async () => {
		const controller = new AbortController();
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		pollMergesAt(() => {
			controller.abort();
			return { data: { total_count: 0, check_suites: [] } };
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, controller.signal, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, recovered: true, push_event: "unknown" });
		expect(parsed.note).toMatch(/Polling was aborted before a check suite was seen on abc123/);
	});

	it("a clean merge success is unchanged, with no polling", async () => {
		const original = okResult(JSON.stringify({ merged: true, sha: "abc123" }));
		const forward = vi.fn().mockResolvedValue(original);
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		expect(out).toEqual(original);
		expect(requestMock).not.toHaveBeenCalled();
	});

	it("a recoverable failure with no named PR target passes through unchanged", async () => {
		const original = errorResult(TEXT_502);
		const forward = vi.fn().mockResolvedValue(original);
		const out = await mergePullRequestWithRecovery(forward, newClient, { owner: "example-org" }, undefined, FAST);
		expect(out).toEqual(original);
		expect(requestMock).not.toHaveBeenCalled();
	});

	it("dispatchCall routes merge_pull_request through the recovery; the forward keeps its exact shape", async () => {
		let pullCalls = 0;
		requestMock.mockImplementation(async (route: string) => {
			if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}")
				return ++pullCalls === 1 ? { data: { merged: false, state: "open" } } : { data: { merged: true, merge_commit_sha: "abc123" } };
			if (route === "GET /repos/{owner}/{repo}/commits/{ref}/check-suites") return { data: { total_count: 1, check_suites: [{ id: 1 }] } };
			throw new Error(`unexpected route ${route}`);
		});
		const upstream = { forward: vi.fn().mockResolvedValue(errorResult(TEXT_502)) };
		const deps = { resolveToken: vi.fn(), upstream, mergeRecovery: FAST };
		const rule = { name: "merge_pull_request", mode: "write" };
		const out = await dispatchCall(deps as any, rule as any, "merge_pull_request", ARGS, "example-org", "token:write", "tester");
		expect(JSON.parse((out.content[0] as { text: string }).text)).toMatchObject({ merged: true, recovered: true, push_event: "present" });
		expect(upstream.forward).toHaveBeenCalledTimes(1);
		expect(upstream.forward).toHaveBeenCalledWith("merge_pull_request", ARGS, "token:write");
	});
});
