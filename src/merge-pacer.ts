/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/merge-pacer.ts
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
 * The daemon's merge pacer (issue #322's production data): in 1,330 recorded merge calls,
 * a merge that started within a few seconds of the previous merge_pull_request on the same
 * account finishing hung ~11 s and came back 502/504 — 30 of 31 back-to-back starts,
 * against 0 of 17 with a gap of 5 s or more. Every merge therefore waits here until at
 * least the pacing interval has passed since the previous one finished, per owner, one at
 * a time in arrival order; other owners and other tools never wait, and a merge with no
 * recent previous merge doesn't wait either.
 *
 * Host-side only: the daemon builds one per process and passes it to the Router, which
 * injects it into RouteDeps — src/core holds no state and reads no clock of its own.
 */

import type { MergePacer as MergePacerSeam } from "./core/router-core.ts";

/** The pacing default, milliseconds (config.merge.pacing; 0 turns pacing off). */
export const DEFAULT_MERGE_PACING_MS = 8000;

/**
 * One owner's lane. The arrivals chain pairwise: each arrival queues behind the previous
 * one's COMPLETION (its merge finished, or its slot was released after an abort), so
 * same-owner merges go one at a time in arrival order and no merge starts while the one
 * ahead of it is still running.
 */
interface OwnerLane {
	/** When the last merge for this owner finished (epoch ms); -Infinity before any. */
	lastFinish: number;
	/** Resolves when the newest arrival's merge is done; each arrival replaces it. */
	chain: Promise<void>;
	/** The running arrival's chain release, which finish() calls; undefined while none runs. */
	releaseRunning: (() => void) | undefined;
}

/**
 * An abort reason as an Error. The MCP SDK's cancel notification carries the reason as a
 * string, so `signal.reason` is not always an Error; a rejection must be one so callers
 * and the audit row can read a message. An Error reason is passed through unchanged.
 */
export function abortError(reason: unknown): Error {
	if (reason instanceof Error) return reason;
	const err = new Error(`aborted: ${String(reason)}`);
	err.name = "AbortError";
	return err;
}

/** Sleep that resolves as soon as the signal fires, so an aborted wait stops at once. */
function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) return Promise.resolve();
	return new Promise((resolve) => {
		const timer = setTimeout(done, ms);
		const onAbort = (): void => done();
		function done(): void {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}
		signal?.addEventListener("abort", onAbort);
	});
}

/**
 * The daemon's per-owner merge pacer, the concrete {@link MergePacerSeam} the Router
 * injects. Same name as the seam on purpose — the class structurally satisfies it, the
 * way the daemon's OtpGate does. One per process; tests inject the clock and the sleep.
 */
export class MergePacer implements MergePacerSeam {
	private readonly pacingMs: number;
	private readonly now: () => number;
	private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
	private readonly lanes = new Map<string, OwnerLane>();

	constructor(pacingMs: number, now: () => number = Date.now, sleep: (ms: number, signal?: AbortSignal) => Promise<void> = defaultSleep) {
		this.pacingMs = pacingMs;
		this.now = now;
		this.sleep = sleep;
	}

	async wait(owner: string, signal?: AbortSignal): Promise<number> {
		// pacing 0 is pacing off: nothing queues, nothing waits, nothing is recorded.
		if (this.pacingMs <= 0) return 0;
		const lane = this.lane(owner);
		// Arrival order is fixed here, synchronously: same-owner merges queue one behind
		// the other even when they arrive in the same tick.
		const previous = lane.chain;
		let releaseArrival!: () => void;
		const arrivalDone = new Promise<void>((resolve) => (releaseArrival = resolve));
		lane.chain = arrivalDone;

		const started = this.now();
		let settled = false;
		return new Promise<number>((resolve, reject) => {
			const onAbort = (): void => {
				if (settled) return;
				settled = true;
				signal?.removeEventListener("abort", onAbort);
				reject(abortError(signal!.reason));
				// The aborted merge never runs, so it is not the next merge's "previous
				// merge" — but the lane must not move ahead of the merge that IS running:
				// this arrival's chain slot ends when the one ahead of it is done. (A second
				// release — from finish(), if the turn had already started — is a no-op.)
				void previous.then(() => releaseArrival());
			};
			if (signal) {
				if (signal.aborted) {
					onAbort();
					return;
				}
				signal.addEventListener("abort", onAbort, { once: true });
			}
			void previous.then(async () => {
				if (settled) return;
				// This merge's turn: from here until it finishes it is the running one,
				// and finish() releases its chain slot for the arrival behind it.
				lane.releaseRunning = releaseArrival;
				const target = lane.lastFinish + this.pacingMs;
				const delay = target - this.now();
				if (delay > 0) await this.sleep(delay, signal);
				if (settled) return; // the abort fired during the spacing sleep
				settled = true;
				signal?.removeEventListener("abort", onAbort);
				resolve(this.now() - started);
			});
		});
	}

	finish(owner: string): void {
		const lane = this.lanes.get(owner);
		if (!lane) return;
		// Spacing runs from the FINISH, whatever the merge returned (success, error, thrown):
		// the dispatch calls this once the merge has landed or failed for good — before the
		// recovery's check-suite poll — so the lane is never held through that window.
		lane.lastFinish = this.now();
		lane.releaseRunning?.();
		lane.releaseRunning = undefined;
	}

	private lane(owner: string): OwnerLane {
		let lane = this.lanes.get(owner);
		if (!lane) {
			lane = { lastFinish: Number.NEGATIVE_INFINITY, chain: Promise.resolve(), releaseRunning: undefined };
			this.lanes.set(owner, lane);
		}
		return lane;
	}
}
