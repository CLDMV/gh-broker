/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-pacer.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:39-08:00 (1796802579)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The broker-wide write pacer (design #291 §3): writes are spaced to the hourly cap across
 * every live scrub session, concurrent callers queue on the shared schedule, and the wait
 * never happens under the store mutex (the caller paces after its durable write).
 */

import { describe, it, expect } from "vitest";
import { Pacer } from "../src/scrub/pacer.ts";

describe("the broker-wide write pacer", () => {
	it("spaces writes by the cap's interval: 500/h means 7.2 s between writes", async () => {
		const clock = { t: 1_000_000 };
		const sleeps: number[] = [];
		const pacer = new Pacer(
			500,
			2,
			() => clock.t,
			async (ms) => {
				sleeps.push(ms);
				clock.t += ms;
			}
		);
		await pacer.acquire(); // first write: no wait
		expect(sleeps).toEqual([]);
		await pacer.acquire(); // the second: 7.2 s after the first
		expect(sleeps).toEqual([7_200]);
	});

	it("the interval is the LARGER of the cap's interval and pacingSeconds", async () => {
		const clock = { t: 1_000_000 };
		const sleeps: number[] = [];
		// A cap of 500/h wants 7.2 s; pacingSeconds of 10 demands 10 s — the larger wins.
		const pacer = new Pacer(
			500,
			10,
			() => clock.t,
			async (ms) => {
				sleeps.push(ms);
				clock.t += ms;
			}
		);
		await pacer.acquire();
		await pacer.acquire();
		expect(sleeps).toEqual([10_000]);
		// And the cap can win: 3600/h (1 s) against pacingSeconds of 2.
		const clock2 = { t: 1_000_000 };
		const sleeps2: number[] = [];
		const pacer2 = new Pacer(
			3600,
			2,
			() => clock2.t,
			async (ms) => {
				sleeps2.push(ms);
				clock2.t += ms;
			}
		);
		await pacer2.acquire();
		await pacer2.acquire();
		expect(sleeps2).toEqual([2_000]);
	});

	it("does not wait when enough time has passed since the last write", async () => {
		const clock = { t: 1_000_000 };
		const pacer = new Pacer(
			500,
			2,
			() => clock.t,
			async (ms) => {
				clock.t += ms;
			}
		);
		await pacer.acquire();
		clock.t += 10_000; // longer than the 7.2 s interval
		await pacer.acquire();
		// No sleep: the acquire returned immediately (a sleep of 0 is never recorded — the
		// fake only advances on a positive wait, and none was needed).
		expect(clock.t).toBe(1_010_000);
	});

	it("queues concurrent callers on the shared schedule instead of firing together", async () => {
		const clock = { t: 1_000_000 };
		const pacer = new Pacer(
			500,
			2,
			() => clock.t,
			async (ms) => {
				clock.t += ms;
			}
		);
		const order: number[] = [];
		const first = pacer.acquire().then(() => order.push(1));
		const second = pacer.acquire().then(() => order.push(2));
		const third = pacer.acquire().then(() => order.push(3));
		await Promise.all([first, second, third]);
		// The slots are 0, +7.2 s, +14.4 s — one interval apart, never together.
		expect(order).toEqual([1, 2, 3]);
		expect(clock.t).toBe(1_000_000 + 14_400);
	});

	it("passes writes straight through with a cap of zero and no pacing (a mis-set cap never wedges)", async () => {
		const clock = { t: 1_000_000 };
		const pacer = new Pacer(
			0,
			0,
			() => clock.t,
			async () => {
				throw new Error("should not sleep");
			}
		);
		await pacer.acquire();
		await pacer.acquire();
		expect(clock.t).toBe(1_000_000);
	});

	it("a zero cap still honours pacingSeconds", async () => {
		const clock = { t: 1_000_000 };
		const sleeps: number[] = [];
		const pacer = new Pacer(
			0,
			2,
			() => clock.t,
			async (ms) => {
				sleeps.push(ms);
				clock.t += ms;
			}
		);
		await pacer.acquire();
		await pacer.acquire();
		expect(sleeps).toEqual([2_000]);
	});
});
