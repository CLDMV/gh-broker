/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/merge-recovery.ts
 *	@Date: 2026-12-15T00:00:00-08:00 (1797321600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-15T06:11:04-08:00 (1797343864)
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
 * check-suite list is polled: one or more suites means the push event landed, none
 * within the window means it did not, and an unanswered read (for example a token
 * without Checks read) is reported as unknown rather than as an error. Intervals and
 * windows are injectable so hosts and tests can shrink them; the call's signal, when
 * there is one, stops the polling at once.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Octokit } from "@octokit/core";

/** Poll intervals and windows, all injectable for tests and hosts. */
export interface MergeRecoveryOptions {
	/** Milliseconds between PR polls. Default 3000. */
	prPollMs?: number;
	/** Milliseconds to keep waiting for the PR to show merged. Default 60000. */
	prWindowMs?: number;
	/** Milliseconds between check-suite polls. Default 5000. */
	checkPollMs?: number;
	/** Milliseconds to keep waiting for a check suite on the merge commit. Default 60000. */
	checkWindowMs?: number;
}

const DEFAULTS: Required<MergeRecoveryOptions> = { prPollMs: 3000, prWindowMs: 60_000, checkPollMs: 5000, checkWindowMs: 60_000 };

/**
 * The failure texts recovery waits out, matched case-insensitively against the error
 * text the hosted MCP returns. The hosted MCP wraps the REST error as
 * "failed to merge pull request: <go-github's ErrorResponse.Error()>", whose shape is
 * "METHOD url: STATUS Message []" — so a 5xx is anchored on the colon before the status
 * (a PR number inside the URL never reads as one), plus the GitHub body's own phrases.
 */
const RECOVERABLE: Array<RegExp> = [
	/:\s*5\d\d(?:\s|$)/,
	/\bstatus\s*[:= ]\s*5\d\d\b/i,
	/\b(?:internal server error|server error|bad gateway|gateway timeout|service unavailable)\b/i,
	/already in progress/i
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

/** The one-line "what failed" the recovered note names. */
function failureSummary(text: string): string {
	const code = /:\s*(5\d\d)(?:\s|$)/.exec(text)?.[1] ?? /\bstatus\s*[:= ]\s*(5\d\d)\b/i.exec(text)?.[1];
	if (code) return `merge call returned ${code}`;
	const keyword = /\b(internal server error|server error|bad gateway|gateway timeout|service unavailable)\b/i.exec(text)?.[1];
	if (keyword) return `merge call failed with "${keyword.toLowerCase()}"`;
	if (/already in progress/i.test(text)) return 'merge call failed with "merge already in progress"';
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
 */
export async function mergePullRequestWithRecovery(
	forward: () => Promise<CallToolResult>,
	newClient: () => Octokit,
	args: Record<string, unknown>,
	signal: AbortSignal | undefined,
	options: MergeRecoveryOptions | undefined
): Promise<CallToolResult> {
	let original: CallToolResult | undefined;
	let thrown: Error | undefined;
	let summary: string;
	try {
		const result = await forward();
		if (!isErrorResult(result)) return result; // success (or a non-error shape) — unchanged
		const text = firstText(result);
		if (!text || !isRecoverableFailure(text)) return result; // 405/409/422/403 etc. — unchanged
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
		return original!;
	}

	const opts = { ...DEFAULTS, ...options };
	const octokit = newClient();

	// Phase 1 — wait for the merge to land. Never a second merge call: reads only.
	const prDeadline = Date.now() + opts.prWindowMs;
	let sha: string | null;
	for (;;) {
		if (signal?.aborted) return passThrough(original, thrown);
		let pr: PullRow;
		try {
			pr = (await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", { owner, repo, pull_number: pullNumber }))
				.data as PullRow;
		} catch (err) {
			// A vanished PR can't be recovered; any other read error is retried to the window.
			if ((err as { status?: number }).status === 404) return passThrough(original, thrown);
			if (Date.now() >= prDeadline)
				return giveUp(original, thrown, `; the merge was not seen within ${seconds(opts.prWindowMs)} s of polling`);
			if (!(await sleep(opts.prPollMs, signal))) return passThrough(original, thrown);
			continue;
		}
		if (pr.merged) {
			sha = typeof pr.merge_commit_sha === "string" ? pr.merge_commit_sha : null;
			break;
		}
		// A clear failure: the merge will not land without a new (human) merge call.
		if (pr.state === "closed" || pr.mergeable_state === "dirty") return passThrough(original, thrown);
		if (Date.now() >= prDeadline)
			return giveUp(original, thrown, `; the merge was not seen within ${seconds(opts.prWindowMs)} s of polling`);
		if (!(await sleep(opts.prPollMs, signal))) return passThrough(original, thrown);
	}

	// Phase 2 — did the push event land?
	let event: SuiteOutcome["event"];
	let detail: string;
	if (!sha) {
		event = "unknown";
		detail = " The merge result carried no merge_commit_sha, so push-event presence is unknown.";
	} else {
		const outcome = await pollCheckSuites(octokit, owner, repo, sha, opts, signal);
		event = outcome.event;
		detail = outcome.detail;
	}

	const note = `${summary}; the merge completed on GitHub.${detail}`;
	return {
		content: [{ type: "text", text: JSON.stringify({ merged: true, merge_commit_sha: sha, recovered: true, push_event: event, note }) }]
	};
}

/** What the check-suite poll decided, and the one-line why for the note. */
interface SuiteOutcome {
	event: "present" | "missing" | "unknown";
	detail: string;
}

/**
 * Phase 2: did the push event land? One or more check suites says yes; none by the
 * deadline says no — but only if at least one read ever succeeded: a window of
 * nothing-but-failed reads (a token without Checks read, a persistent 5xx on the read)
 * means the outcome was never observed, so it is unknown with the last HTTP status,
 * never a claim that CI didn't run. An unanswered read (403/404, a token that can't
 * read checks at all) is unknown immediately, never an error.
 */
async function pollCheckSuites(
	octokit: Octokit,
	owner: string,
	repo: string,
	sha: string,
	opts: Required<MergeRecoveryOptions>,
	signal: AbortSignal | undefined
): Promise<SuiteOutcome> {
	const deadline = Date.now() + opts.checkWindowMs;
	let sawSuccess = false;
	for (;;) {
		if (signal?.aborted)
			return { event: "unknown", detail: ` Polling was aborted before a check suite was seen on ${sha}; push-event presence is unknown.` };
		try {
			const suites = (await octokit.request("GET /repos/{owner}/{repo}/commits/{ref}/check-suites", { owner, repo, ref: sha })).data as {
				total_count?: number;
			};
			sawSuccess = true;
			if ((suites.total_count ?? 0) > 0) return { event: "present", detail: ` A check suite is on ${sha}; base-branch CI should run.` };
		} catch (err) {
			const status = (err as { status?: number }).status;
			if (status === 403 || status === 404)
				return { event: "unknown", detail: ` The check-suite read returned HTTP ${status} for ${sha}, so push-event presence is unknown.` };
			// A failed read at the deadline: without a single success the outcome was never
			// observed — unknown, not missing.
			if (Date.now() >= deadline && !sawSuccess)
				return {
					event: "unknown",
					detail: ` The check-suite read never succeeded for ${sha}${status === undefined ? "" : ` (last read returned HTTP ${status})`}, so push-event presence is unknown.`
				};
		}
		// Only a read that succeeded (with no suites) falls through here.
		if (Date.now() >= deadline)
			return {
				event: "missing",
				detail: ` No check suite appeared on ${sha} within ${seconds(opts.checkWindowMs)} s: no push event, so base-branch CI didn't run.`
			};
		if (!(await sleep(opts.checkPollMs, signal)))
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
		thrown.message += note;
		throw thrown;
	}
	const text = firstText(original!) ?? "";
	const content = (original!.content ?? []).map((block) =>
		(block as { type?: string }).type === "text" ? { ...block, text: `${text}${note}` } : block
	);
	return { ...original!, content };
}
