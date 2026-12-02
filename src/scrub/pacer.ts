/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/pacer.ts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796208000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub writes' pacer (design #291 §3): `hourlyWriteCap` and pacing are BROKER-WIDE
 * across every live scrub session — parallel chains must stay inside GitHub's secondary
 * limit — so every scrub GitHub write takes a slot here before the call, and the call
 * waits until the broker-wide interval has passed since the last one. The per-session
 * share (fixed at reserve) is the session's guaranteed slice of this cap; the pacer
 * enforces the cap itself, globally, in-process.
 *
 * The pacer never holds the store mutex: the caller takes its slot AFTER the durable
 * write and BEFORE the upstream call, so a wait here stalls no other section.
 */

/** The broker-wide write pacer. One per service; tests inject the clock and the sleep. */
export class Pacer {
	private readonly intervalMs: number;
	private lastWrite = 0;
	private readonly now: () => number;
	private readonly sleep: (ms: number) => Promise<void>;

	constructor(
		hourlyWriteCap: number,
		pacingSeconds: number,
		now: () => number = Date.now,
		sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
	) {
		// The interval honours BOTH knobs: the cap's own interval (3600 s / cap) and the
		// config's minimum spacing between writes — the larger wins. A cap of zero would
		// never let a write through; the config validates both as positive integers, and
		// these guards keep a mis-set one from wedging every write.
		const capInterval = hourlyWriteCap > 0 ? Math.ceil(3_600_000 / hourlyWriteCap) : 0;
		this.intervalMs = Math.max(capInterval, Math.ceil((pacingSeconds > 0 ? pacingSeconds : 0) * 1000));
		this.now = now;
		this.sleep = sleep;
	}

	/** Wait until a write slot is available. Concurrent callers queue on the shared schedule. */
	async acquire(): Promise<void> {
		if (this.intervalMs <= 0) return;
		// Reserve the next free slot SYNCHRONOUSLY (before the wait): every caller takes the
		// first instant that is both at least one interval after the last reserved write and
		// not in the past, so two callers in the same tick queue up behind each other
		// instead of firing together.
		const slot = Math.max(this.lastWrite + this.intervalMs, this.now());
		this.lastWrite = slot;
		const wait = slot - this.now();
		if (wait > 0) await this.sleep(wait);
	}
}
