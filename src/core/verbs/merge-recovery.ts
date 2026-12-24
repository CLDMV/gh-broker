/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/merge-recovery.ts
 *	@Date: 2026-12-15T00:00:00-08:00 (1797321600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-18T17:07:44-08:00 (1797642464)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * merge_pull_request's failure recovery (issue #322). GitHub sometimes fails the merge
 * call with a 5xx or a "merge already in progress" error while completing the merge
 * anyway — and then creates no push event for the merge commit, so no check suite and
 * no CI run on the base branch. The merge is never retried here: the one-time approval
 * code was spent on the first call, and a second merge could double-apply a squash.
 * Recovery only reads.
 *
 * On a recoverable failure the PR is polled until it shows merged (a closed-unmerged PR
 * or a merge conflict stops the wait early), then the merge commit is read and the
 * check-suite list is polled: one or more suites means the push event landed, no suite
 * by the window's end means none was seen (the push event may be missing, so base-branch
 * CI may not have run), and an unanswered read (for example a token without Checks read)
 * is reported as unknown rather than as an error. Intervals, windows and the per-read
 * time limit are injectable so tests and direct dispatchCall callers can shrink them;
 * the call's signal, when there is one, stops the polling at once.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Octokit } from "@octokit/core";
import { answerStatus } from "../../scrub/narrow.ts";

/**
 * The recovery's intervals, windows and per-read time limit, all in milliseconds and all
 * injectable — for tests and direct dispatchCall callers that need an instant or bounded
 * run. The daemon passes nothing and runs the defaults.
 */
export interface MergeRecoveryOptions {
	/** The PR poll: interval and window, milliseconds. Defaults: poll 3000, window 60000. */
	pr?: { poll?: number; window?: number };
	/** The check-suite poll: interval and window, milliseconds. Defaults: poll 5000, window 60000. */
	check?: { poll?: number; window?: number };
	/** One poll read's own time limit, milliseconds — one hung read must not stretch the
	 * window out to the HTTP stack's own (undici's ~300 s) default. Default 10000. */
	read?: { timeout?: number };
}

/** The resolved shape: every field filled from the defaults. */
interface ResolvedOptions {
	pr: { poll: number; window: number };
	check: { poll: number; window: number };
	read: { timeout: number };
}

const DEFAULTS: ResolvedOptions = {
	pr: { poll: 3000, window: 60_000 },
	check: { poll: 5000, window: 60_000 },
	read: { timeout: 10_000 }
};

/**
 * The failure texts recovery waits out. The status is anchored to the position it holds
 * in go-github's ErrorResponse.Error() — "METHOD url: STATUS Message []", the colon right
 * after the request URL — so a 4xx body that happens to mention a number (a check named
 * "shard: 500 tests") never reads as a 5xx. The GitHub body phrases ("server error",
 * "couldn't respond") therefore need no pattern of their own: they only ever ride on a
 * 5xx in the status position, which the first two patterns already match. The hosted
 * MCP's non-JSON-body variant ("unexpected status 502: …") is anchored on its own
 * prefix, and "merge already in progress" counts only together with a 405/409 in the
 * status position.
 */
const RECOVERABLE: Array<RegExp> = [
	/https?:\/\/\S+:\s*5\d\d\b/,
	/\/merge:\s*5\d\d\b/,
	/\bunexpected status\s+5\d\d\b/,
	/(?:https?:\/\/\S+|\/merge):\s*(?:405|409)\b[^\n]*\balready in progress\b/i
];

/** Thrown transport failures recovery waits out: a gateway/SDK timeout or a dead connection. */
function isTimeoutOrNetworkError(err: unknown): boolean {
	const msg = err instanceof Error ? err.message : String(err);
	return /\b(?:timed? ?out|etimedout|econnreset|econnrefused|econnaborted|epipe|eai_again|socket hang up|network error|fetch failed|terminated|connection reset|connection closed)\b/i.test(
		msg
	);
}

/**
 * A caller abort (the combined signal's plain AbortError) is not a failure to recover:
 * the caller cancelled, so the original error propagates unchanged. A timeout abort
 * (AbortSignal.timeout's TimeoutError reason) IS the gateway-timeout case — but note
 * that with deps.signal present the wait still ends there: the timeout has already
 * aborted the signal, so Phase 1's first statement passes the timeout error through
 * unchanged rather than polling a dead call. That is deliberate; don't "fix" it.
 */
function abortedByCaller(signal: AbortSignal | undefined): boolean {
	if (!signal?.aborted) return false;
	const reason = signal.reason;
	return !(reason instanceof Error && reason.name === "TimeoutError");
}

function firstText(result: CallToolResult): string | undefined {
	const block = result.content?.find((c) => (c as { type?: string }).type === "text") as { text?: string } | undefined;
	return block?.text;
}

function isErrorResult(result: CallToolResult): boolean {
	return result.isError === true;
}

function isRecoverableFailure(text: string): boolean {
	return RECOVERABLE.some((re) => re.test(text));
}

/** The one-line "what failed" the recovered note names — anchored like RECOVERABLE. */
function failureSummary(text: string): string {
	const code = /(?:https?:\/\/\S+|\/merge):\s*(5\d\d)\b/.exec(text)?.[1] ?? /\bunexpected status\s+(5\d\d)\b/.exec(text)?.[1];
	if (code) return `merge call returned ${code}`;
	if (/already in progress/i.test(text)) return 'merge call failed with "merge already in progress"';
	const keyword = /\b(?:internal server error|server error|bad gateway|gateway timeout|service unavailable)\b/i.exec(text)?.[1];
	if (keyword) return `merge call failed with "${keyword.toLowerCase()}"`;
	return `merge call failed (${truncate(text, 160)})`;
}

function truncate(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Sleep that resolves false when the signal fires, so a poll loop stops at once. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
	if (signal?.aborted) return Promise.resolve(false);
	if (ms <= 0) return Promise.resolve(!signal?.aborted);
	return new Promise((resolve) => {
		const timer = setTimeout(done, ms);
		const onAbort = (): void => done();
		function done(): void {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve(!signal?.aborted);
		}
		signal?.addEventListener("abort", onAbort);
	});
}

/** The seconds figure the notes quote (the built-in windows read "within 60 s"). */
function seconds(ms: number): number {
	return Math.round(ms / 1000);
}

/**
 * One poll read, under its own time limit. The read runs on a fresh controller's signal
 * that the read timeout and the call's signal (when there is one) both abort — the
 * equivalent of `AbortSignal.any([AbortSignal.timeout(ms), callSignal])`, built on a
 * controller so the timer is torn down in the finally and nothing outlives the read. A
 * read timeout fails that one read (the poll retries to the window); it never aborts the
 * whole recovery.
 */
async function pollRead<T>(run: (perRead: AbortSignal) => Promise<T>, signal: AbortSignal | undefined, timeoutMs: number): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	const onAbort = (): void => controller.abort(signal!.reason);
	if (signal) {
		if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
	}
	try {
		return await run(controller.signal);
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	}
}

interface PullRow {
	merged?: boolean;
	state?: string;
	mergeable_state?: string;
	merge_commit_sha?: string | null;
}

/**
 * merge_pull_request's dispatch: the plain forward, then — only when the forward failed
 * in one of the ways GitHub finishes the merge anyway — the read-only recovery. Every
 * other failure (405 "not mergeable", 409 "head branch was modified", 422, 403, …) and
 * every success comes back exactly as the forward produced it.
 *
 * `onLanded` (issue #322) fires exactly once, when the merge has landed or failed for
 * good: after the forward returns, or when Phase 1 ends — a PR seen merged, a
 * pass-through, a give-up, or an abort. The check-suite poll (Phase 2) runs after it, so
 * a host that releases a per-owner lane there (the merge pacer's `finish`) never holds
 * that lane through the check-suite window. The callback is guarded, so a caller that
 * also finishes in its own `finally` cannot double-fire it.
 */
export async function mergePullRequestWithRecovery(
	forward: () => Promise<CallToolResult>,
	newClient: () => Octokit,
	args: Record<string, unknown>,
	signal: AbortSignal | undefined,
	options: MergeRecoveryOptions | undefined,
	onLanded?: () => void
): Promise<CallToolResult> {
	let notified = false;
	const landed = (): void => {
		if (notified) return;
		notified = true;
		onLanded?.();
	};

	// The forward, the triage and Phase 1 — everything up to and including the wait for
	// the merge to land. Phase 2 (the check-suite poll) runs after the callback below.
	let settled: {
		result?: CallToolResult;
		sha?: string | null;
		octokit?: Octokit;
		owner?: string;
		repo?: string;
		summary?: string;
		opts?: ResolvedOptions;
	};
	try {
		settled = await (async (): Promise<typeof settled> => {
			let original: CallToolResult | undefined;
			let thrown: Error | undefined;
			let summary: string;
			try {
				const result = await forward();
				if (!isErrorResult(result)) return { result }; // success (or a non-error shape) — unchanged
				const text = firstText(result);
				if (!text || !isRecoverableFailure(text)) return { result }; // 405/409/422/403 etc. — unchanged
				original = result;
				summary = failureSummary(text);
			} catch (err) {
				if (abortedByCaller(signal)) throw err;
				if (!isTimeoutOrNetworkError(err)) throw err;
				thrown = err as Error;
				summary = `merge call failed (${truncate(err instanceof Error ? err.message : String(err), 160)})`;
			}

			// Without a named target there is nothing to poll — the failure passes through.
			const owner = typeof args.owner === "string" ? args.owner : "";
			const repo = typeof args.repo === "string" ? args.repo : "";
			const pullNumber = typeof args.pullNumber === "number" ? args.pullNumber : Number.NaN;
			if (!owner || !repo || !Number.isInteger(pullNumber) || pullNumber <= 0) {
				if (thrown) throw thrown;
				return { result: original! };
			}

			const opts: ResolvedOptions = {
				pr: { ...DEFAULTS.pr, ...options?.pr },
				check: { ...DEFAULTS.check, ...options?.check },
				read: { ...DEFAULTS.read, ...options?.read }
			};
			const octokit = newClient();

			// Phase 1 — wait for the merge to land. Never a second merge call: reads only.
			const prDeadline = Date.now() + opts.pr.window;
			for (;;) {
				if (signal?.aborted) return { result: passThrough(original, thrown) };
				let pr: PullRow;
				try {
					pr = (
						await pollRead(
							(perRead) =>
								octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
									owner,
									repo,
									pull_number: pullNumber,
									request: { signal: perRead }
								}),
							signal,
							opts.read.timeout
						)
					).data as PullRow;
				} catch (err) {
					// A vanished PR can't be recovered; any other read error is retried to the window.
					if ((err as { status?: number }).status === 404) return { result: passThrough(original, thrown) };
					if (Date.now() >= prDeadline)
						return { result: giveUp(original, thrown, `; the merge was not seen within ${seconds(opts.pr.window)} s of polling`) };
					if (!(await sleep(opts.pr.poll, signal))) return { result: passThrough(original, thrown) };
					continue;
				}
				if (pr.merged) {
					return {
						sha: typeof pr.merge_commit_sha === "string" ? pr.merge_commit_sha : null,
						octokit,
						owner,
						repo,
						summary,
						opts
					};
				}
				// A clear failure: the merge will not land without a new (human) merge call.
				if (pr.state === "closed" || pr.mergeable_state === "dirty") return { result: passThrough(original, thrown) };
				if (Date.now() >= prDeadline)
					return { result: giveUp(original, thrown, `; the merge was not seen within ${seconds(opts.pr.window)} s of polling`) };
				if (!(await sleep(opts.pr.poll, signal))) return { result: passThrough(original, thrown) };
			}
		})();
	} finally {
		landed();
	}
	if (settled.result !== undefined) return settled.result; // success or a final failure — unchanged

	// Phase 2 — did the push event land? This runs OUTSIDE the host's pacing lane: the
	// callback above has already released it.
	let event: SuiteOutcome["event"];
	let detail: string;
	if (!settled.sha) {
		event = "unknown";
		detail = " The merge result carried no merge_commit_sha, so push-event presence is unknown.";
	} else {
		const outcome = await pollCheckSuites(settled.octokit!, settled.owner!, settled.repo!, settled.sha, settled.opts!, signal);
		event = outcome.event;
		detail = outcome.detail;
	}

	const note = `${settled.summary}; the merge completed on GitHub.${detail}`;
	return {
		content: [
			{ type: "text", text: JSON.stringify({ merged: true, merge_commit_sha: settled.sha, recovered: true, push_event: event, note }) }
		]
	};
}

/** What the check-suite poll decided, and the one-line why for the note. */
interface SuiteOutcome {
	event: "present" | "missing" | "unknown";
	detail: string;
}

/**
 * Phase 2: did the push event land? One or more check suites says yes. None by the
 * deadline is an observation, not a proof — "missing" means no suite was SEEN, and it
 * requires a read that ever succeeded: a window of nothing-but-failed reads (a token
 * without Checks read, a persistent 5xx on the read) was never observed, so it is
 * unknown with the last HTTP status, never a claim that CI didn't run. An unanswered
 * read (403/404, a token that can't read checks at all) is unknown immediately, never
 * an error, and so is a poll aborted before anything was seen.
 */
async function pollCheckSuites(
	octokit: Octokit,
	owner: string,
	repo: string,
	sha: string,
	opts: ResolvedOptions,
	signal: AbortSignal | undefined
): Promise<SuiteOutcome> {
	const deadline = Date.now() + opts.check.window;
	let sawSuccess = false;
	let lastStatus: number | undefined;
	let failedOnce = false;
	for (;;) {
		if (signal?.aborted)
			return { event: "unknown", detail: ` Polling was aborted before a check suite was seen on ${sha}; push-event presence is unknown.` };
		try {
			const suites = (
				await pollRead(
					(perRead) =>
						octokit.request("GET /repos/{owner}/{repo}/commits/{ref}/check-suites", {
							owner,
							repo,
							ref: sha,
							request: { signal: perRead }
						}),
					signal,
					opts.read.timeout
				)
			).data as { total_count?: number };
			sawSuccess = true;
			if ((suites.total_count ?? 0) > 0) return { event: "present", detail: ` A check suite is on ${sha}; base-branch CI should run.` };
		} catch (err) {
			const status = answerStatus(err);
			if (status === 403 || status === 404)
				return { event: "unknown", detail: ` The check-suite read returned HTTP ${status} for ${sha}, so push-event presence is unknown.` };
			lastStatus = status;
			failedOnce = true;
		}
		// Both a successful read with no suites and a retryable failed read fall through
		// here; the deadline decides below.
		if (Date.now() >= deadline) {
			// "Missing" needs a read that ever succeeded: a window of nothing-but-failed
			// reads was never observed — unknown with the last HTTP status, not missing.
			if (!sawSuccess)
				return {
					event: "unknown",
					detail: ` The check-suite read never succeeded for ${sha}${lastStatus !== undefined ? ` (last read returned HTTP ${lastStatus})` : failedOnce ? " (its last read got no answer from GitHub)" : ""}, so push-event presence is unknown.`
				};
			return {
				event: "missing",
				detail: ` No check suite appeared on ${sha} within ${seconds(opts.check.window)} s; the push event may be missing, so base-branch CI may not have run.`
			};
		}
		if (!(await sleep(opts.check.poll, signal)))
			return { event: "unknown", detail: ` Polling was aborted before a check suite was seen on ${sha}; push-event presence is unknown.` };
	}
}

/** The original failure, unchanged — the merge will not land and recovery has nothing to add. */
function passThrough(original: CallToolResult | undefined, thrown: Error | undefined): CallToolResult {
	if (thrown) throw thrown;
	return original!;
}

/** The original failure with the polling outcome appended, so the caller knows recovery ran. */
function giveUp(original: CallToolResult | undefined, thrown: Error | undefined, note: string): CallToolResult {
	if (thrown) {
		// thrown.message can be getter-only (a DOMException's is), so wrap instead of
		// mutating: the caller sees the original text with the note appended, cause intact.
		const wrapped = new Error(`${thrown.message}${note}`, { cause: thrown });
		wrapped.name = thrown.name;
		// The wrapper must not drop the original error's own fields (an McpError's `code`,
		// its `data`): copy them over. name, message and cause are already set above; the
		// `in` guard keeps an own property from shadowing those.
		for (const [key, value] of Object.entries(thrown)) {
			if (!(key in wrapped)) (wrapped as unknown as Record<string, unknown>)[key] = value;
		}
		throw wrapped;
	}
	const text = firstText(original!) ?? "";
	const content = (original!.content ?? []).map((block) =>
		(block as { type?: string }).type === "text" ? { ...block, text: `${text}${note}` } : block
	);
	return { ...original!, content };
}
