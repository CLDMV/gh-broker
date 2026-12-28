/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-restart-holding.test.vitest.mts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A recreated repo that is gone is started over only while every issue recorded in holding is really there (#486).
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord, HaltRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const AT = iso(T0);

type Harness = ReturnType<typeof restoreHarness>;
type Node = { nodeId: string; number: number; repoDatabaseId: number } | undefined;

const built = (over: Partial<ChainRecord>): Harness => restoreHarness(scrubFixture([chain({ movedOut: {}, ...over })]));
const stored = (h: Harness): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
const squat: HaltRecord = { at: AT, reason: "why squat", kind: "squat" };
const inHolding = async (nodeId: string): Promise<Node> => ({ nodeId, number: 1, repoDatabaseId: 22 });

/** Root's side: the name is free and the owner's list lacks the recreated repo. */
function root(h: Harness, node: (id: string) => Promise<Node> = inHolding) {
	const issueNodeById = vi.fn(node);
	const holdingRepoId = vi.fn(async () => 22);
	const out: string[] = [];
	const deps = {
		log: (line: string) => void out.push(line),
		error: () => {},
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		identity: async () => undefined,
		ownerListHas: async () => ({ present: false, complete: true }),
		holdingRepoId,
		issueNodeById,
		audit: () => {}
	};
	const run = (command: string, ...args: string[]) =>
		scrubCommand(command, [REPO, ...args], { otp: { statePath: join(h.dir, "otp.json") } } as never, deps as never);
	return { issueNodeById, holdingRepoId, run, resume: () => run("resume", "--after-squat"), text: () => out.join("\n") };
}

describe("resume --after-squat with issues recorded in holding", () => {
	const movedOut: ChainRecord["movedOut"] = { "node-1": { originalNumber: 8, resolution: "in-holding" } };
	const missing = /#8 .*not shown to be there.*sudo gh-broker scrub retire example-org\/repo/;

	it.each<[string, () => Promise<{ nodeId: string; number: number; repoDatabaseId: number } | undefined>]>([
		["GitHub doesn't find it", async () => undefined],
		["it is in the recreated repo", async () => ({ nodeId: "node-1", number: 8, repoDatabaseId: 42 })]
	])("doesn't start over after a cleared claim when %s", async (_name, node) => {
		const h = built({ movedOut, claim: { number: 8, intent: "transfer-back", at: AT } });
		const r = root(h, node);
		await expect(r.run("resolve", "claim")).resolves.toBe(0);
		await expect(r.resume()).rejects.toThrow(
			/issue #8 was being moved into the recreated repo, which is gone, .*sudo gh-broker scrub retire example-org\/repo/
		);
		expect(stored(h)).toMatchObject({ newId: 42, movedOut });
		expect(r.issueNodeById).toHaveBeenCalledWith("node-1");
	});

	it("clears a squatter halt and still doesn't start over", async () => {
		const h = built({ movedOut, halt: squat });
		const r = root(h, async () => undefined);
		await expect(r.resume()).resolves.toBe(0);
		expect(stored(h)).toMatchObject({ halt: null, newId: 42, movedOut });
		expect(r.text()).toMatch(missing);
	});

	it("starts nothing over when an issue can't be read", async () => {
		const h = built({ movedOut });
		const r = root(h, async () => {
			throw new Error("503");
		});
		await expect(r.resume()).rejects.toThrow(/could not read node node-1 \(503\)/);
		expect(stored(h)).toMatchObject({ newId: 42, movedOut });
	});

	it("starts over when every issue is there, having read each", async () => {
		const h = built({ movedOut });
		const r = root(h);
		await expect(r.resume()).resolves.toBe(0);
		expect(r.issueNodeById).toHaveBeenCalledWith("node-1");
		expect(stored(h).newId).toBeNull();
	});

	it("reads the holding repo's id once for all of them", async () => {
		const h = built({ movedOut: { ...movedOut, "node-2": { originalNumber: 9, resolution: "in-holding" } } });
		const r = root(h);
		await expect(r.resume()).resolves.toBe(0);
		expect(r.issueNodeById).toHaveBeenCalledTimes(2);
		expect(r.holdingRepoId).toHaveBeenCalledTimes(1);
	});
});
