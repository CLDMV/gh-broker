/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/merge-pacer.test.vitest.mts
 *	@Date: 2026-12-18T00:00:00-08:00 (1797580800)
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
 * The daemon's per-owner merge pacing (issue #322's production data: back-to-back merges
 * on one account hang ~11 s and come back 502/504). The pacer spaces every
 * merge_pull_request at least `pacing` ms from the previous one's FINISH, per owner, one
 * at a time in arrival order; everything runs on fake timers, so nothing sleeps for real.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MergePacer, DEFAULT_MERGE_PACING_MS } from "../src/merge-pacer.ts";
import { dispatchCall } from "../src/core/router-core.ts";
import { Router } from "../src/router.ts";
import { OtpRefusal } from "../src/types.ts";

// The lane-release test drives the recovery (a 502 forward → PR poll → check suites), so
// Octokit is the same constructable mock the merge-recovery suite uses — every instance
// shares requestMock and nothing touches the network.
const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock("@octokit/core", () => ({
	// Constructable mock (arrow fns can't be `new`-ed) — every instance shares requestMock.
	Octokit: vi.fn(function (this: any) {
		this.request = requestMock;
	})
}));

/** The ok result a forwarded call returns; the recovery path never runs on it. */
const okResult = () => ({ content: [{ type: "text", text: "ok" }] });
/** A recoverable 5xx error result, the shape the recovery's matcher anchors on. */
const errorResult = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
const TEXT_502 =
	"failed to merge pull request: PUT https://api.github.com/repos/example-org/example-repo/pulls/7/merge: 502 Server Error []";
const rule = (name: string, mode: string) => ({ name, mode }) as any;
const MERGE_ARGS = { owner: "example-org", repo: "example-repo", pullNumber: 7 };

/** The forward's own clock stamp, so the tests measure when each forward actually ran. */
function forwardWithTimes(times: number[]): { forward: any } {
	return {
		forward: vi.fn(async () => {
			times.push(Date.now());
			return okResult();
		})
	};
}

/** Resolves "done" when p is already settled, "pending" when it is still in flight. */
async function stateOf(p: Promise<unknown>): Promise<string> {
	let settled = false;
	p.then(
		() => (settled = true),
		() => (settled = true)
	);
	await Promise.resolve();
	await Promise.resolve();
	return settled ? "done" : "pending";
}

describe("the per-owner merge pacer", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("spaces two back-to-back merges 8 s from the first one's FINISH", async () => {
		const pacer = new MergePacer(8000);
		await expect(pacer.wait("alpha")).resolves.toBe(0); // no previous merge: no wait
		pacer.finish("alpha"); // the first merge finishes now
		const second = pacer.wait("alpha");
		await vi.advanceTimersByTimeAsync(7999);
		expect(await stateOf(second)).toBe("pending");
		await vi.advanceTimersByTimeAsync(1);
		await expect(second).resolves.toBe(8000);
	});

	it("queues three same-owner merges one at a time, each spaced from the previous finish", async () => {
		const pacer = new MergePacer(8000);
		const first = pacer.wait("alpha");
		const second = pacer.wait("alpha");
		const third = pacer.wait("alpha");
		// All three arrived together: nothing has a turn before the first finishes.
		await vi.advanceTimersByTimeAsync(0);
		expect(await stateOf(first)).toBe("done");
		expect(await stateOf(second)).toBe("pending");
		pacer.finish("alpha");
		await vi.advanceTimersByTimeAsync(7999);
		expect(await stateOf(second)).toBe("pending");
		await vi.advanceTimersByTimeAsync(1);
		await expect(second).resolves.toBe(8000);
		expect(await stateOf(third)).toBe("pending");
		pacer.finish("alpha");
		await vi.advanceTimersByTimeAsync(8000);
		// The third arrived at T0 and its turn came at T0+16000: one at a time, each
		// spaced 8000 ms from the previous one's finish.
		await expect(third).resolves.toBe(16000);
	});

	it("a different owner never waits", async () => {
		const pacer = new MergePacer(8000);
		await expect(pacer.wait("alpha")).resolves.toBe(0);
		pacer.finish("alpha");
		// Fails fast if the lane were keyed globally: the wait would still be pending here
		// (its spacing sleep is on fake timers nobody advances in this assertion).
		const p = pacer.wait("beta");
		await vi.advanceTimersByTimeAsync(0);
		expect(await stateOf(p)).toBe("done");
		await expect(p).resolves.toBe(0);
	});

	it("a merge more than the interval after the previous finish doesn't wait", async () => {
		const pacer = new MergePacer(8000);
		await pacer.wait("alpha");
		pacer.finish("alpha");
		await vi.advanceTimersByTimeAsync(8000);
		await expect(pacer.wait("alpha")).resolves.toBe(0);
	});

	it("a previous merge that finished still spaces the next one, error or not", async () => {
		// The pacer only ever sees finish(); a failed merge's dispatch calls it in its
		// finally, exactly like a successful one — spacing is from the FINISH.
		const pacer = new MergePacer(8000);
		await pacer.wait("alpha");
		pacer.finish("alpha"); // that merge errored upstream; the dispatch still finished it
		const second = pacer.wait("alpha");
		await vi.advanceTimersByTimeAsync(7999);
		expect(await stateOf(second)).toBe("pending");
		await vi.advanceTimersByTimeAsync(1);
		await expect(second).resolves.toBe(8000);
	});

	it("an aborted wait rejects at once and frees the queue for the merges behind it", async () => {
		const pacer = new MergePacer(8000);
		await pacer.wait("alpha");
		pacer.finish("alpha"); // first merge finished at T0
		const controller = new AbortController();
		const second = pacer.wait("alpha", controller.signal);
		await vi.advanceTimersByTimeAsync(1000); // the second is waiting (target T0+8000)
		controller.abort();
		await expect(second).rejects.toMatchObject({ name: "AbortError" });
		// The third merge still runs, spaced from the FIRST one's finish, not the abort.
		const third = pacer.wait("alpha");
		await vi.advanceTimersByTimeAsync(7000);
		await expect(third).resolves.toBe(7000);
	});

	it("an abort while queued behind a running merge doesn't block the merge behind it", async () => {
		const pacer = new MergePacer(8000);
		const first = pacer.wait("alpha");
		const controller = new AbortController();
		const second = pacer.wait("alpha", controller.signal);
		const third = pacer.wait("alpha");
		controller.abort();
		await expect(second).rejects.toMatchObject({ name: "AbortError" });
		// The first merge is still running; it finishes and the third takes its turn.
		pacer.finish("alpha");
		await vi.advanceTimersByTimeAsync(8000);
		await expect(third).resolves.toBe(8000);
		expect(await stateOf(first)).toBe("done");
	});

	it("pacing 0 turns pacing off: nothing waits and nothing is recorded", async () => {
		const pacer = new MergePacer(0);
		await expect(pacer.wait("alpha")).resolves.toBe(0);
		pacer.finish("alpha");
		await expect(pacer.wait("alpha")).resolves.toBe(0);
	});

	it("the shipped default is 8000 ms", () => {
		expect(DEFAULT_MERGE_PACING_MS).toBe(8000);
	});
});

describe("merge pacing in dispatchCall (only merge_pull_request, only its own owner)", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("a second back-to-back merge waits out the interval from the first one's finish", async () => {
		const pacer = new MergePacer(8000);
		const times: number[] = [];
		// The first merge's forward is still running when the second arrives.
		let releaseFirst!: () => void;
		const firstGate = new Promise<void>((r) => (releaseFirst = r));
		const d: any = {
			resolveToken: vi.fn(),
			upstream: { forward: vi.fn(() => firstGate.then(() => okResult())) },
			merge: { pacing: pacer }
		};
		const p1 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await vi.advanceTimersByTimeAsync(1000); // the first forward ran at T0, is still running
		releaseFirst();
		await p1; // the first merge finishes at T0+1000
		// Swap in the timing forward for the rest of the run.
		d.upstream = forwardWithTimes(times);
		const p2 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await vi.advanceTimersByTimeAsync(7999); // T0+9000 would be the turn; still waiting
		expect(await stateOf(p2)).toBe("pending");
		await vi.advanceTimersByTimeAsync(1);
		await p2;
		expect(times).toHaveLength(1);
		// Spaced from the first one's FINISH (T0+1000), 8000 ms later.
		expect(times[0]).toBeGreaterThanOrEqual(8000);
	});

	it("three merges sent together go one at a time, each 8000 ms after the previous finish", async () => {
		const pacer = new MergePacer(8000);
		const times: number[] = [];
		const d: any = { resolveToken: vi.fn(), upstream: forwardWithTimes(times), merge: { pacing: pacer } };
		const p1 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		const p2 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		const p3 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await vi.advanceTimersByTimeAsync(24000);
		await Promise.all([p1, p2, p3]);
		expect(times).toHaveLength(3);
		expect(times[1] - times[0]).toBeGreaterThanOrEqual(8000);
		expect(times[2] - times[1]).toBeGreaterThanOrEqual(8000);
	});

	it("a different owner doesn't wait", async () => {
		const pacer = new MergePacer(8000);
		const times: number[] = [];
		const d: any = { resolveToken: vi.fn(), upstream: forwardWithTimes(times), merge: { pacing: pacer } };
		const p1 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await p1;
		const p2 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "other-org", "tok", "tester");
		// Fails fast if the lane were keyed globally: the second call would still be
		// waiting its spacing sleep here instead of running through.
		await vi.advanceTimersByTimeAsync(0);
		expect(await stateOf(p2)).toBe("done");
		await p2; // resolves with no timer advance at all
		expect(times[1] - times[0]).toBeLessThan(8000);
	});

	it("a non-merge tool never waits", async () => {
		const pacer = new MergePacer(8000);
		const times: number[] = [];
		const d: any = { resolveToken: vi.fn(), upstream: forwardWithTimes(times), merge: { pacing: pacer } };
		const p1 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await p1;
		const p2 = dispatchCall(d, rule("get_me", "read"), "get_me", { owner: "example-org" }, "example-org", "tok", "tester");
		await p2; // no timer advance needed
		expect(times).toHaveLength(2);
	});

	it("a merge whose previous merge errored still spaces from that one's finish", async () => {
		const pacer = new MergePacer(8000);
		// Throwing from the implementation (not mockRejectedValue, which eagerly creates
		// its rejected promise and trips the unhandled-rejection guard).
		const failing = {
			forward: vi.fn(async () => {
				throw new Error("boom");
			})
		};
		const d: any = { resolveToken: vi.fn(), upstream: failing, merge: { pacing: pacer } };
		await expect(
			dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester")
		).rejects.toThrow("boom");
		// The failed merge still recorded its finish: the next one waits the full interval.
		const times: number[] = [];
		const d2: any = { resolveToken: vi.fn(), upstream: forwardWithTimes(times), merge: { pacing: pacer } };
		const p2 = dispatchCall(d2, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await vi.advanceTimersByTimeAsync(7999);
		expect(await stateOf(p2)).toBe("pending");
		await vi.advanceTimersByTimeAsync(1);
		await p2;
		expect(times[0]).toBeGreaterThanOrEqual(8000);
	});

	it("an aborted wait rejects quickly and the next merge still runs", async () => {
		const pacer = new MergePacer(8000);
		const times: number[] = [];
		const controller = new AbortController();
		const d: any = { resolveToken: vi.fn(), upstream: forwardWithTimes(times), merge: { pacing: pacer } };
		const p1 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await p1; // the first merge finished at T0 (its dispatch recorded the finish)
		const waiting: any = { ...d, signal: controller.signal };
		const p2 = dispatchCall(waiting, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await vi.advanceTimersByTimeAsync(1000); // the second is waiting (target T0+8000)
		controller.abort();
		await expect(p2).rejects.toMatchObject({ name: "AbortError" });
		// The third merge still runs, spaced from the first one's FINISH, not the abort.
		const p3 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await vi.advanceTimersByTimeAsync(7000);
		await p3;
		// Spaced from the first one's finish (T0+8000), not shifted by the aborted call.
		expect(times[1] - times[0]).toBe(8000);
	});

	it("without a pacer nothing is paced (pacing 0 wiring)", async () => {
		const times: number[] = [];
		const d: any = { resolveToken: vi.fn(), upstream: forwardWithTimes(times) };
		const p1 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await p1;
		const p2 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await p2; // no timer advance needed
		expect(times).toHaveLength(2);
	});

	it("a recovering merge releases the lane when Phase 1 ends, not after the check-suite window", async () => {
		const pacer = new MergePacer(8000);
		const times: number[] = [];
		let pullCalls = 0;
		requestMock.mockImplementation(async (route: string) => {
			if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}")
				return ++pullCalls === 1
					? { data: { merged: false, state: "open", mergeable_state: "clean" } }
					: { data: { merged: true, merge_commit_sha: "abc123" } };
			if (route === "GET /repos/{owner}/{repo}/commits/{ref}/check-suites") return { data: { total_count: 0, check_suites: [] } };
			throw new Error(`unexpected route ${route}`);
		});
		const forward = vi.fn(async () => {
			times.push(Date.now());
			return times.length === 1 ? errorResult(TEXT_502) : okResult();
		});
		const d: any = {
			resolveToken: vi.fn(),
			upstream: { forward },
			// Phase 2's check-suite window (10 s) is still open when merge 2 starts: the lane
			// must not be held through it (issue #322 round 2).
			merge: { pacing: pacer, recovery: { pr: { poll: 1, window: 60_000 }, check: { poll: 1, window: 10_000 } } }
		};
		const p1 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await vi.advanceTimersByTimeAsync(2); // merge 1's forward at T0; poll 1 misses, poll 2 sees merged
		// Phase 1 ended → the lane is released; merge 1 is still polling check suites.
		expect(await stateOf(p1)).toBe("pending");
		const p2 = dispatchCall(d, rule("merge_pull_request", "write"), "merge_pull_request", MERGE_ARGS, "example-org", "tok", "tester");
		await vi.advanceTimersByTimeAsync(7900); // the turn is 8 s after the finish, not after the suite window
		expect(await stateOf(p2)).toBe("pending");
		await vi.advanceTimersByTimeAsync(101);
		// Fail fast on a release regression: stateOf settles on microtasks alone, so a p2
		// still held behind merge 1's check-suite window reads "pending" here instead of
		// hanging the await below out to the test timeout.
		expect(await stateOf(p2)).toBe("done");
		await p2;
		// Merge 2's forward started ~8 s after merge 1's PR poll saw merged — while merge 1's
		// check-suite window was still open, and before it expired.
		expect(await stateOf(p1)).toBe("pending");
		expect(times).toHaveLength(2);
		expect(times[1] - times[0]).toBeGreaterThanOrEqual(8000);
		expect(times[1] - times[0]).toBeLessThan(10_000);
		// Drain merge 1's Phase 2 so nothing dangles past the test.
		await vi.advanceTimersByTimeAsync(10_000);
		await p1;
	});
});

describe("merge pacing through the Router", () => {
	let secrets: { resolve: ReturnType<typeof vi.fn>; has: ReturnType<typeof vi.fn> };
	let upstream: { forward: ReturnType<typeof vi.fn> };
	let logLines: string[];

	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logLines.push(a.join(" ")));
		logLines = [];
		// The seed resolves to a valid base32 value so the gated merge passes availability.
		secrets = {
			resolve: vi.fn((ref: string) => (ref === "cred:otp-seed" ? "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" : `token:${ref}`)),
			has: vi.fn(() => true)
		};
		upstream = { forward: vi.fn(async () => okResult()) };
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	function pacingConfig(over: Record<string, unknown> = {}): any {
		return {
			listen: "agents:/run/gh-broker/agents",
			upstream: "https://api.githubcopilot.com/mcp/",
			tools: [
				{ name: "merge_pull_request", mode: "write", otp: true },
				{ name: "get_me", mode: "read" }
			],
			owners: { alpha: { read: "cred:alpha-read", write: "cred:alpha-write" } },
			// merge_pull_request is gated by default; the gate stub authorizes, and the
			// config's otp block keeps the availability check happy.
			otp: { seed: "cred:otp-seed" },
			...over
		};
	}
	const gate = () => ({
		enabled: true,
		hardLockRefusal: () => undefined,
		authorize: vi.fn(() => ({ otp: "opened" as const, window: "w-1", until: "2026-01-01T00:05:00.000Z" })),
		status: () => ({})
	});
	const mergeCall = (r: Router, args: Record<string, unknown>) => r.call("merge_pull_request", args, { user: "tester" });

	it("a paced merge records the wait on its audit row", async () => {
		const r = new Router(
			pacingConfig(),
			secrets as any,
			upstream as any,
			undefined,
			gate(),
			undefined,
			undefined,
			undefined,
			undefined,
			new MergePacer(8000)
		);
		await mergeCall(r, { owner: "alpha", repo: "thing", otp: "123456" });
		const p2 = mergeCall(r, { owner: "alpha", repo: "other", otp: "123456" });
		await vi.advanceTimersByTimeAsync(8000);
		await p2;
		const rows = logLines.filter((l) => l.includes('"tool":"merge_pull_request"') && l.includes('"ok":true'));
		expect(rows).toHaveLength(2);
		expect(JSON.parse(rows[0]!)).toMatchObject({ tool: "merge_pull_request", ok: true });
		expect(JSON.parse(rows[1]!)).toMatchObject({ tool: "merge_pull_request", ok: true, detail: "paced 8.0 s" });
	});

	it("a wait under 50 ms records no paced detail", async () => {
		const r = new Router(
			pacingConfig(),
			secrets as any,
			upstream as any,
			undefined,
			gate(),
			undefined,
			undefined,
			undefined,
			undefined,
			new MergePacer(10)
		);
		await mergeCall(r, { owner: "alpha", repo: "thing", otp: "123456" });
		const p2 = mergeCall(r, { owner: "alpha", repo: "other", otp: "123456" });
		await vi.advanceTimersByTimeAsync(10); // the second merge waits its 10 ms pacing
		await p2;
		const rows = logLines.filter((l) => l.includes('"tool":"merge_pull_request"') && l.includes('"ok":true'));
		expect(rows).toHaveLength(2);
		expect(JSON.parse(rows[1]!)).toMatchObject({ tool: "merge_pull_request", ok: true });
		expect(JSON.parse(rows[1]!).detail).toBeUndefined();
	});

	it("a paced merge that fails keeps the wait on its error row", async () => {
		upstream.forward.mockResolvedValueOnce(okResult()).mockImplementationOnce(async () => {
			throw new Error("boom");
		});
		const r = new Router(
			pacingConfig(),
			secrets as any,
			upstream as any,
			undefined,
			gate(),
			undefined,
			undefined,
			undefined,
			undefined,
			new MergePacer(8000)
		);
		await mergeCall(r, { owner: "alpha", repo: "thing", otp: "123456" });
		const p2 = mergeCall(r, { owner: "alpha", repo: "other", otp: "123456" });
		// The handler goes on before the advance: p2 rejects DURING the timer advance, and
		// an unhandled window there would trip the unhandled-rejection guard.
		const p2failed = expect(p2).rejects.toThrow("boom");
		await vi.advanceTimersByTimeAsync(8000);
		await p2failed;
		const rows = logLines.filter((l) => l.includes('"tool":"merge_pull_request"') && l.includes('"ok":false'));
		expect(JSON.parse(rows[0]!)).toMatchObject({ tool: "merge_pull_request", ok: false, detail: "paced 8.0 s; boom" });
	});

	it("a bad code is refused with no timer advance, even though the pacer would hold the call", async () => {
		const g = gate();
		const r = new Router(
			pacingConfig(),
			secrets as any,
			upstream as any,
			undefined,
			g,
			undefined,
			undefined,
			undefined,
			undefined,
			new MergePacer(8000)
		);
		// One merge on alpha finishes first, so the next one has a lane to wait in.
		await mergeCall(r, { owner: "alpha", repo: "thing", otp: "123456" });
		g.authorize.mockImplementation(() => {
			throw new OtpRefusal("OTP required for merge_pull_request. Nothing was run.", { otp: "refused" });
		});
		// The refusal comes back with no timer advance at all: a regression that waits
		// before the gate leaves the call pending here and fails fast. stateOf attaches
		// its rejection handler BEFORE any await, so the refusal never rides as an
		// unhandled rejection across the fake-timer machinery.
		const refused = mergeCall(r, { owner: "alpha", repo: "thing", otp: "000000" });
		const refusedState = stateOf(refused);
		await vi.advanceTimersByTimeAsync(0);
		expect(await refusedState).toBe("done");
		await expect(refused).rejects.toThrow(/OTP required/);
		expect(g.authorize).toHaveBeenCalledTimes(2);
	});

	it("a good code is authorized partway through the wait, while the merge is still pending", async () => {
		const g = gate();
		const r = new Router(
			pacingConfig(),
			secrets as any,
			upstream as any,
			undefined,
			g,
			undefined,
			undefined,
			undefined,
			undefined,
			new MergePacer(8000)
		);
		// One merge on alpha finishes first, so the next one has a lane to wait in.
		await mergeCall(r, { owner: "alpha", repo: "thing", otp: "123456" });
		const pending = mergeCall(r, { owner: "alpha", repo: "other", otp: "654321" });
		await vi.advanceTimersByTimeAsync(1000); // partway through the 8 s wait
		// The gate ran before the wait: authorize was called while the merge still waits.
		expect(g.authorize).toHaveBeenCalledTimes(2);
		expect(await stateOf(pending)).toBe("pending");
		await vi.advanceTimersByTimeAsync(7000);
		await pending;
		expect(upstream.forward).toHaveBeenCalledTimes(2);
	});

	it("a Router without a pacer paces nothing (the library default)", async () => {
		const r = new Router(pacingConfig(), secrets as any, upstream as any, undefined, gate());
		await mergeCall(r, { owner: "alpha", repo: "thing", otp: "123456" });
		await mergeCall(r, { owner: "alpha", repo: "other", otp: "123456" }); // no timer advance needed
		expect(upstream.forward).toHaveBeenCalledTimes(2);
		const rows = logLines.filter((l) => l.includes('"tool":"merge_pull_request"') && l.includes('"ok":true'));
		expect(JSON.parse(rows[1]!)).toMatchObject({ tool: "merge_pull_request", ok: true });
		expect(JSON.parse(rows[1]!).detail).toBeUndefined();
	});

	it("the notes flow per call: a paced wait never lands on another call's row", async () => {
		const r = new Router(
			pacingConfig(),
			secrets as any,
			upstream as any,
			undefined,
			gate(),
			undefined,
			undefined,
			undefined,
			undefined,
			new MergePacer(8000)
		);
		await mergeCall(r, { owner: "alpha", repo: "thing", otp: "123456" }); // first: no wait, no detail
		const pending = mergeCall(r, { owner: "alpha", repo: "other", otp: "123456" }); // paces
		// A read runs while the second merge waits; its row carries no paced detail.
		await r.call("get_me", { owner: "alpha" }, { user: "tester" });
		await vi.advanceTimersByTimeAsync(8000);
		await pending;
		const paced = logLines.filter((l) => l.includes('"detail":"paced'));
		expect(paced).toHaveLength(1);
		const readRow = logLines.find((l) => l.includes('"tool":"get_me"'));
		expect(JSON.parse(readRow!).detail).toBeUndefined();
	});
});
