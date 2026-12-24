/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/merge-recovery.test.vitest.mts
 *	@Date: 2026-12-15T00:00:00-08:00 (1797321600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-18T17:07:49-08:00 (1797642469)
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
import { answerWith, noAnswer, realError } from "./scrub-real-errors.mjs";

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

/**
 * The exact production strings (issue #322's data: one result per line, from the merge
 * results recorded in issue #322). The hosted MCP wraps the REST
 * error as "failed to merge pull request: <go-github's ErrorResponse.Error()>", whose
 * shape is "METHOD url: STATUS Message []", and the client appends its own schema tail
 * when the call didn't match the advertised schema. The 504 body and the schema tail are
 * as recorded — the audit log truncates the detail, so those two stop mid-sentence.
 */
const TEXT_502 =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/71/merge: 502 Server Error []";
const TEXT_500 = "failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/545/merge: 500 []";
const TEXT_502_GLB =
	"failed to merge pull request: PUT https://glb-api.service.gc-cus-02.github.net/repos/example-org/example-repo/pulls/102/merge: 502 Server Error []";
const TEXT_504_GLB =
	"failed to merge pull request: PUT https://glb-api.service.gc-cus-02.github.net/repos/example-org/example-repo/pulls/104/merge: 504 We couldn't respond to your request in time. Sorry about that. Please try resubmitting your reques";
const TEXT_405_IN_PROGRESS =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/12/merge: 405 Merge already in progress []";
const TEXT_409_IN_PROGRESS =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/7/merge: 409 merge already in progress []";
const TEXT_405_CONFLICTS =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/630/merge: 405 Pull Request has merge conflicts []";
const TEXT_405_CONFLICTS_TAIL =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/215/merge: 405 Pull Request has merge conflicts [] This tool's input schema was not in your prompt when you called it. The input schema is: {\"t";
const TEXT_405_SHARD =
	'failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/7/merge: 405 Repository rule violations found\n\nRequired status check "shard: 500 tests" is expected. []';
const TEXT_UNEXPECTED_STATUS_502 = "failed to merge pull request: unexpected status 502: upstream refused the connection";
const TEXT_405_NOT_MERGEABLE =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/89/merge: 405 Pull Request is not mergeable []";

const errorResult = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
const okResult = (text: string) => ({ content: [{ type: "text", text }] });

/** Insta-windows: every poll interval is 1 ms and every window tens of ms — nothing sleeps for real. */
const FAST: MergeRecoveryOptions = { pr: { poll: 1, window: 60 }, check: { poll: 1, window: 60 } };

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
		expect(parsed.note).toMatch(
			/No check suite appeared on abc123 within \d+ s; the push event may be missing, so base-branch CI may not have run\.$/
		);
	});

	it("reports an unknown push event (still a non-error result) when the check-suite read is refused", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		pollMergesAt(() => {
			throw Object.assign(new Error("Must have admin rights"), { status: 403, response: { status: 403 } });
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
			throw Object.assign(new Error("Bad credentials"), { status: 401, response: { status: 401 } });
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, merge_commit_sha: "abc123", recovered: true, push_event: "unknown" });
		expect(parsed.note).toContain("The check-suite read never succeeded for abc123 (last read returned HTTP 401)");
		expect(parsed.note).not.toContain("didn't run");
		expect(out.isError).toBeUndefined();
	});

	it("a check-suite read that got no answer (Octokit's own 500) never says HTTP 500", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		const silent = await noAnswer();
		pollMergesAt(() => {
			throw silent;
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ recovered: true, push_event: "unknown" });
		expect(parsed.note).toContain("The check-suite read never succeeded for abc123 (its last read got no answer from GitHub)");
		expect(parsed.note).not.toContain("HTTP 500");
	});

	it("a check-suite read answered with a real 500 says HTTP 500", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		const answered = await realError(answerWith(500));
		pollMergesAt(() => {
			throw answered;
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed.note).toContain("(last read returned HTTP 500)");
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
		expect(parsed.note).toContain("the push event may be missing");
	});

	it("a 'merge already in progress' failure (the production 405, and a 409) triggers the same recovery", async () => {
		pollMergesAt(() => ({ data: { total_count: 1, check_suites: [{ id: 1 }] } }));
		for (const text of [TEXT_405_IN_PROGRESS, TEXT_409_IN_PROGRESS]) {
			const forward = vi.fn().mockResolvedValue(errorResult(text));
			const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
			const parsed = JSON.parse((out.content[0] as { text: string }).text);
			expect(parsed).toMatchObject({ merged: true, recovered: true, push_event: "present" });
			expect(parsed.note).toMatch(/^merge call failed with "merge already in progress"; the merge completed on GitHub\./);
			expect(forward).toHaveBeenCalledTimes(1);
		}
	});

	it("a gateway-timeout (504) triggers recovery too", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_504_GLB));
		pollMergesAt(() => ({ data: { total_count: 1, check_suites: [{ id: 1 }] } }));
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		expect(JSON.parse((out.content[0] as { text: string }).text)).toMatchObject({ recovered: true, push_event: "present" });
	});

	it.each([TEXT_502, TEXT_500, TEXT_502_GLB, TEXT_UNEXPECTED_STATUS_502] as const)(
		"the remaining production 5xx texts trigger the recovery with the status as the summary (%#)",
		async (text) => {
			const forward = vi.fn().mockResolvedValue(errorResult(text));
			pollMergesAt(() => ({ data: { total_count: 1, check_suites: [{ id: 1 }] } }));
			const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
			const parsed = JSON.parse((out.content[0] as { text: string }).text);
			expect(parsed).toMatchObject({ merged: true, recovered: true, push_event: "present" });
			// Every one of these is a 5xx in the status position, so the note names it.
			expect(parsed.note).toMatch(/^merge call returned \d{3}; the merge completed on GitHub\./);
			expect(forward).toHaveBeenCalledTimes(1);
		}
	);

	it("a thrown timeout with a live signal still runs the recovery (the signal did not cause the throw)", async () => {
		const controller = new AbortController();
		const forward = vi.fn().mockRejectedValue(new Error("MCP error -32001: Request timed out"));
		pollMergesAt(() => ({ data: { total_count: 1, check_suites: [{ id: 1 }] } }));
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, controller.signal, FAST);
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, recovered: true, push_event: "present" });
		expect(parsed.note).toMatch(/^merge call failed \(MCP error -32001: Request timed out\); the merge completed on GitHub\./);
		expect(controller.signal.aborted).toBe(false);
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

	it.each([TEXT_405_CONFLICTS, TEXT_405_CONFLICTS_TAIL] as const)(
		"the production 405 'merge conflicts' texts pass through unchanged, with no polling (%#)",
		async (text) => {
			const original = errorResult(text);
			const forward = vi.fn().mockResolvedValue(original);
			const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
			expect(out).toEqual(original);
			expect(requestMock).not.toHaveBeenCalled();
		}
	);

	it("a 405 body that mentions a 5xx-looking number (a check named 'shard: 500 tests') passes through unchanged", async () => {
		const original = errorResult(TEXT_405_SHARD);
		const forward = vi.fn().mockResolvedValue(original);
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST);
		expect(out).toEqual(original);
		expect(requestMock).not.toHaveBeenCalled();
	});

	it("a hung read times out on its own signal and counts as a failed read, not an abort", async () => {
		const original = errorResult(TEXT_502);
		const forward = vi.fn().mockResolvedValue(original);
		// A read that hangs until its per-read signal aborts — Octokit rejects the request
		// when the signal fires; the mock mirrors that so the timeout is observable.
		requestMock.mockImplementation((_route: string, options?: { request?: { signal?: AbortSignal } }) => {
			const signal = options?.request?.signal;
			return new Promise((_resolve, reject) => {
				signal?.addEventListener("abort", () => reject(new Error("read aborted")), { once: true });
			});
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, { ...FAST, read: { timeout: 5 } });
		// Every read timed out into the window's expiry: the original error with the note.
		expect(out.isError).toBe(true);
		expect((out.content[0] as { text: string }).text).toContain(TEXT_502);
		expect((out.content[0] as { text: string }).text).toMatch(/; the merge was not seen within \d+ s of polling$/);
		// The read carried its own time-limit signal.
		expect(requestMock).toHaveBeenCalled();
		const first = requestMock.mock.calls[0] as unknown[];
		expect((first[1] as { request?: { signal?: AbortSignal } }).request?.signal).toBeInstanceOf(AbortSignal);
	});

	it("a hung check-suite read times out too, and a window of timed-out reads is unknown, never missing", async () => {
		const forward = vi.fn().mockResolvedValue(errorResult(TEXT_502));
		requestMock.mockImplementation(async (route: string, options?: { request?: { signal?: AbortSignal } }) => {
			if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}") return { data: { merged: true, merge_commit_sha: "abc123" } };
			const signal = options?.request?.signal;
			return new Promise((_resolve, reject) => {
				signal?.addEventListener("abort", () => reject(new Error("read aborted")), { once: true });
			});
		});
		const out = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, { ...FAST, read: { timeout: 5 } });
		const parsed = JSON.parse((out.content[0] as { text: string }).text);
		expect(parsed).toMatchObject({ merged: true, recovered: true, push_event: "unknown" });
		expect(parsed.note).toContain("The check-suite read never succeeded for abc123");
		expect(parsed.note).not.toContain("may be missing");
		// The check-suite read carried its own time-limit signal too.
		const suiteCall = requestMock.mock.calls.find((c) => (c[0] as string).includes("check-suites")) as unknown[];
		expect((suiteCall[1] as { request?: { signal?: AbortSignal } }).request?.signal).toBeInstanceOf(AbortSignal);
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

	it("the give-up wrap keeps the thrown error's own fields (an McpError's code and data)", async () => {
		// An McpError carries its own `code` (and sometimes `data`); the wrap must not
		// drop them onto `cause` only.
		const original = Object.assign(new Error("The operation was aborted due to timeout"), { code: -32001, data: { reason: "gateway" } });
		const forward = vi.fn(async () => {
			throw original;
		});
		requestMock.mockResolvedValue({ data: { merged: false, state: "open", mergeable_state: "clean" } });
		const err = await mergePullRequestWithRecovery(forward, newClient, ARGS, undefined, FAST).catch((e: Error) => e);
		expect(err).toBeInstanceOf(Error);
		expect(err.message).toMatch(/^The operation was aborted due to timeout; the merge was not seen within \d+ s of polling$/);
		expect(err.code).toBe(-32001);
		expect(err.data).toEqual({ reason: "gateway" });
		expect(err.name).toBe("Error");
		expect(err.cause).toBe(original);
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
		const deps = { resolveToken: vi.fn(), upstream, merge: { recovery: FAST } };
		const rule = { name: "merge_pull_request", mode: "write" };
		const out = await dispatchCall(deps as any, rule as any, "merge_pull_request", ARGS, "example-org", "token:write", "tester");
		expect(JSON.parse((out.content[0] as { text: string }).text)).toMatchObject({ merged: true, recovered: true, push_event: "present" });
		expect(upstream.forward).toHaveBeenCalledTimes(1);
		expect(upstream.forward).toHaveBeenCalledWith("merge_pull_request", ARGS, "token:write");
	});
});
