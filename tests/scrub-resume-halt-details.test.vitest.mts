/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-resume-halt-details.test.vitest.mts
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
 * `resume --accept-shift` works with the numbers and the node saved with the halt. A halt that lacks one is refused and
 * the file left as it is: the records it would save are ones the broker can't read (#561).
 */

import { describe, it, expect, afterAll } from "vitest";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { HaltRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

/** A chain halted by `stop`, and root's side of it. */
function built(stop: HaltRecord) {
	const h = restoreHarness(scrubFixture([chain({ movedOut: {}, halt: stop })]));
	const deps = {
		log: () => {},
		error: () => {},
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		rename: renameSync,
		audit: () => {}
	};
	const run = (command: string, ...args: string[]): Promise<number> =>
		scrubCommand(command, [REPO, ...args], { otp: { statePath: join(h.dir, "otp.json") } } as never, deps as never);
	const bytes = (): string => readFileSync(join(h.dir, "scrub-state.json"), "utf8");
	return { run, bytes, saved: () => h.readState().scrubs["scrub-1"]!.chains[0]! };
}

const base = { at: iso(T0), reason: "why" };
const landed = { ...base, kind: "shift" as const, expected: 8, landed: 9, originalNumber: 8, nodeId: "node-9" };
const WORDS = {
	expected: "the number the walk expected",
	originalNumber: "the issue's original number",
	landed: "the number it landed on",
	nodeId: "the issue's node id"
};

/** The halt without one of its details. */
const without = (stop: HaltRecord, detail: keyof typeof WORDS): HaltRecord => {
	const { [detail]: _lacking, ...rest } = stop;
	return rest;
};

const INTENTS = ["transfer-back", "rebuild", "placeholder", "pull", undefined] as const;
const CASES: Array<[string, keyof typeof WORDS, HaltRecord]> = [
	["a foreign", "expected", { ...base, kind: "foreign", nodeId: "node-7" }],
	["a gone", "expected", { ...base, kind: "gone" }],
	...INTENTS.flatMap((intent) =>
		(["originalNumber", "landed", "nodeId"] as const).map((detail): [string, keyof typeof WORDS, HaltRecord] => [
			`a shift (${intent ?? "no intent"})`,
			detail,
			without({ ...landed, ...(intent ? { intent } : {}) }, detail)
		])
	)
];

describe("resume --accept-shift refuses a halt that lacks a detail", () => {
	it.each(CASES)("%s halt without %s", async (_what, detail, stop) => {
		const c = built(stop);
		const before = c.bytes();
		await expect(c.run("resume", "--accept-shift")).rejects.toThrow(
			`the ${stop.kind} halt at ${REPO} doesn't say ${WORDS[detail]}, so it can't be accepted: the state file was edited or damaged. Nothing was changed. Put back a saved state with "sudo gh-broker scrub import <file>", or give the chain up with "sudo gh-broker scrub retire ${REPO}".`
		);
		expect(c.bytes()).toBe(before);
	});

	it("names every detail that is missing", async () => {
		const c = built(without(without(landed, "landed"), "nodeId"));
		await expect(c.run("resume", "--accept-shift")).rejects.toThrow(`doesn't say ${WORDS.landed} and ${WORDS.nodeId}, so`);
	});

	it("leaves retire as a way on", async () => {
		const c = built(without(landed, "landed"));
		await expect(c.run("retire", "--strand", "0")).resolves.toBe(0);
		expect(c.saved().phase).toBe("aborted");
	});
});
