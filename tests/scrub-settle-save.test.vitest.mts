/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settle-save.test.vitest.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * What a settling under a code saves, and when: only what the chain holds at the save, only with an approval that named
 * it, all of it in one save, and with a number of reads that doesn't grow with the issues beyond one for each hundred.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manualEntry } from "../src/append-owned.ts";
import { cleanRestoreDirs } from "./helpers/scrub-restore-harness.mts";
import { AT, cleanSettleDirs, foreign, halt, halted, settling } from "./helpers/scrub-settle-harness.mts";

const crash = vi.hoisted(() => ({ at: "" }));
vi.mock("@octokit/core", () => ({ Octokit: class {} }));
vi.mock("../src/scrub/crash.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/scrub/crash.ts")>()),
	crashPoint: async (point: string) => {
		if (point === crash.at) throw new Error("killed here");
	}
}));

afterAll(() => {
	cleanRestoreDirs();
	cleanSettleDirs();
});

const two = halted(foreign(8), halt("gone", { expected: 9 }));
const both = { halts: ["foreign", "gone"] };

/** What root's `--accept-shift` leaves of the two halts: the first accepted, no session opened. */
const rootsWork = { offset: 1, nextNumber: 9, halt: { kind: "gone" } };

describe("the chain changes between the reads of session_open and its save", () => {
	it("root settles one halt while the reads run: refused before the code, and root's state stands", async () => {
		const h = settling(two);
		await expect(h.reserve(both)).resolves.toBeDefined();
		const read = h.github.destructionSet;
		const before = vi.mocked(read).getMockImplementation()!;
		vi.mocked(read).mockImplementationOnce(async (...args) => {
			await h.root("--accept-shift");
			return before(...args);
		});
		await expect(h.open()).rejects.toThrow(/What was approved has changed:\n- the numbers the scrub goes on from\n/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.stored()).toMatchObject(rootsWork);
		expect(h.stored().sessions).toHaveLength(1);
	});

	it("another writer changes the chain while the code is checked: the check after the code answers", async () => {
		const h = settling(two);
		await expect(h.reserve(both)).resolves.toBeDefined();
		h.gate.authorizeOnce.mockImplementationOnce(() => {
			h.change(() => ({ offset: 3 }));
			return { otp: "single-use" as const };
		});
		await expect(h.open()).rejects.toThrow(/The scrub has moved on since the approval was asked for[\s\S]*The code was used/);
		expect(h.stored()).toMatchObject({ offset: 3, halt: { kind: "foreign" } });
		expect(h.stored().sessions).toHaveLength(1);
	});

	it("another writer changes the chain between that check and the save: the save compares once more", async () => {
		const { h, queued, opened } = await between((h) => h.change(() => ({ offset: 3 })));
		await expect(opened).rejects.toThrow(/What was approved has changed:[\s\S]*The code was used/);
		await queued[0];
		expect(h.stored()).toMatchObject({ offset: 3, halt: { kind: "foreign" } });
		expect(h.stored().sessions).toHaveLength(1);
	});

	/** session_open with `meanwhile` queued to run between the section that checks the code and the one that saves. */
	const between = async (meanwhile: (h: ReturnType<typeof settling>) => unknown) => {
		const h = settling(two);
		await expect(h.reserve(both)).resolves.toBeDefined();
		const queued: Array<Promise<unknown>> = [];
		h.gate.authorizeOnce.mockImplementationOnce(() => {
			const run = h.store.run(async () => await meanwhile(h));
			run.catch(() => {});
			queued.push(run);
			return { otp: "single-use" as const };
		});
		return { h, queued, opened: h.open() };
	};

	it("root's command is refused while the open is under way, and the open settles", async () => {
		const { h, queued, opened } = await between((h) => h.root("--accept-shift"));
		await expect(opened).resolves.toBeDefined();
		await expect(queued[0]).rejects.toThrow(/a call of the broker is running/);
		expect(h.stored()).toMatchObject({ offset: 2, halt: null });
	});

	it("between the code and that save the halts stand", async () => {
		let then: unknown;
		const { h, queued, opened } = await between((h) => {
			then = h.stored();
		});
		// Settled now or not: only what was stored in between counts here.
		await opened.catch(() => {});
		await queued[0];
		expect(then).toMatchObject({ offset: 0, halt: { kind: "foreign" } });
		expect(h.stored().halt).toBeNull();
	});

	it("the chain changes after the code and before the save: the save writes nothing of the older state", async () => {
		const { h, opened } = await between((h) => h.change(() => ({ offset: 3 })));
		await expect(opened).rejects.toThrow(/What was approved has changed:[\s\S]*Nothing was settled\. Reserve again\. The code was used\./);
		expect(h.stored()).toMatchObject({ offset: 3, halt: { kind: "foreign" } });
		expect(h.stored().sessions).toHaveLength(1);
		expect(h.state().reservation).toBeNull();
	});

	it("says once that nothing was settled", async () => {
		const h = settling(two);
		await expect(h.reserve(both)).resolves.toBeDefined();
		h.change(() => halted(foreign(8), halt("gone", { expected: 9 }), halt("batch-refused")));
		const text = await h.open().then(
			() => "",
			(err: unknown) => String(err)
		);
		expect(text).toContain("The chain also has a batch-refused halt.");
		expect(text.match(/Nothing was settled/g)).toHaveLength(1);
	});
});

describe("a halt is never settled that no approval named", () => {
	it("a chain that becomes the caller's between the look and the section reserves nothing", async () => {
		const h = settling({ ...halted(foreign()), agent: "someone-else" });
		const run = h.store.run.bind(h.store);
		let done = false;
		vi.spyOn(h.store, "run").mockImplementation((fn) =>
			run(() => {
				// The first section after the reserve's own reads: the look is skipped for another agent's chain.
				if (!done && vi.mocked(h.github.destructionSet).mock.calls.length > 0) {
					done = true;
					h.change(() => ({ agent: "repo" }));
				}
				return fn();
			})
		);
		await expect(h.reserve({ halts: ["foreign"] })).rejects.toThrow(
			"What is to be settled was not read: the chain wasn't this caller's when it was looked at. Nothing was reserved. Repeat the call."
		);
		expect(h.state().reservation).toBeNull();
		expect(h.stored().halt).toMatchObject({ kind: "foreign" });
	});

	it("root lifts the squatter halt before the code: the approval still opens", async () => {
		const h = settling(
			{ ...halted(halt("squat", { label: "create-unproven" })), phase: "deleted", newId: null, create: { attempted: AT, confirmed: null } },
			{ identity: vi.fn(async () => undefined) }
		);
		await expect(h.reserve({ halts: ["squat"] })).resolves.toBeDefined();
		await expect(h.root("--after-squat")).resolves.toBe(0);
		await expect(h.open()).resolves.toBeDefined();
		expect(h.stored().halt).toBeNull();
		expect(h.stored().sessions).toHaveLength(2);
	});

	it("root lifts the batch halt before the code: the start over that was approved still happens", async () => {
		const h = settling(halted(halt("batch-refused")), { identity: vi.fn(async () => undefined) });
		await expect(h.reserve({ halts: ["batch-refused"], lost: true })).resolves.toBeDefined();
		await expect(h.root("--after-batch")).resolves.toBe(0);
		await expect(h.open()).resolves.toBeDefined();
		expect(h.stored()).toMatchObject({ halt: null, newId: null, phase: "deleted" });
		expect(h.stored().sessions).toHaveLength(2);
	});
});

describe("the settled chain, the session and the used code are one save", () => {
	const line = (id: string | undefined) =>
		`scrub-1 example-org/repo: number 8 is a foreign issue (node node-f8) — accepted shift +1; offset 1, nextNumber 9 (settled by the owner in reservation ${id})`;

	it("a save that fails leaves the halt, no session and no line", async () => {
		const h = settling(halted(foreign()));
		await expect(h.reserve({ halts: ["foreign"] })).resolves.toBeDefined();
		const write = h.store.write.bind(h.store);
		vi.spyOn(h.store, "write").mockImplementation((...args) => {
			if (args[0].scrubs["scrub-1"]!.chains[0]!.sessions.length === 2) throw new Error("disk full");
			write(...args);
		});
		await expect(h.open()).rejects.toThrow(/the open's write failed \(disk full\)/);
		expect(h.stored()).toMatchObject({ offset: 0, halt: { kind: "foreign" } });
		expect(h.stored().sessions).toHaveLength(1);
		expect(h.state().manual ?? []).toEqual([]);
	});

	it("a crash right after the save leaves the settled chain, the session and the line", async () => {
		const h = settling(halted(foreign()));
		await expect(h.reserve({ halts: ["foreign"] })).resolves.toBeDefined();
		const id = h.state().reservation?.id;
		crash.at = "session";
		await expect(h.open()).rejects.toThrow(/killed here/);
		crash.at = "";
		expect(h.stored()).toMatchObject({ offset: 1, nextNumber: 9, halt: null });
		expect(h.stored().sessions).toHaveLength(2);
		expect(h.state().reservation).toBeNull();
		// The line has been written out by now; it is in one of the two places, once.
		expect(h.state().manual ?? []).toEqual([]);
		expect(readFileSync(join(h.dir, "manual.md"), "utf8")).toBe(manualEntry(line(id)));
	});
});

describe("the issues in holding are read a hundred at a time", () => {
	const held = (count: number) =>
		Object.fromEntries(
			Array.from({ length: count }, (_, i) => [
				`node-${i + 1}`,
				{ originalNumber: i + 1, resolution: "in-holding" as const, createdAt: AT }
			])
		);
	/** Every request a reserve and its session_open make of GitHub, and the sizes of the reads of issues. */
	const requests = async (count: number) => {
		const h = settling({ movedOut: held(count), maxNumber: count }, { identity: vi.fn(async () => undefined) });
		const said1 = await h.approval({ lost: true });
		await h.open();
		const all = Object.values(h.github).reduce((sum: number, fn) => sum + (vi.isMockFunction(fn) ? fn.mock.calls.length : 0), 0);
		return { all, sizes: vi.mocked(h.github.issueNodesById).mock.calls.map(([ids]) => ids.length), h, said: said1 };
	};

	it("250 issues are three reads at the reserve and three at the open, and nothing else grows", async () => {
		const many = await requests(250);
		const few = await requests(50);
		expect(many.sizes).toEqual([100, 100, 50, 100, 100, 50]);
		expect(many.h.github.issueNodeById).not.toHaveBeenCalled();
		expect(many.all - few.all).toBe(4);
		expect(many.said).toContain(" - The recreated repo (id 42) is gone. The scrub starts over with a new one.");
		expect(many.h.stored()).toMatchObject({ newId: null, phase: "deleted" });
	});
});
