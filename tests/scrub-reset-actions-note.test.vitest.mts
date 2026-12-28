/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-reset-actions-note.test.vitest.mts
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
 * `scrub reset` drops the notes of switches on with the rest of the state (#496), so it names each repo where Actions
 * may still be on.
 */

import { describe, it, expect, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { switchLeft } from "../src/scrub/service.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const NOTE = { actions: iso(T0) };
const other = (over: Partial<ChainRecord>): ChainRecord => chain({ oldName: "example-org/other", oldId: 12, newId: 43, ...over });

/** Runs `scrub reset` over a state with these chains, and returns what it said. */
async function reset(chains: ChainRecord[]): Promise<string[]> {
	const { dir } = restoreHarness(scrubFixture(chains));
	const said: string[] = [];
	const deps = {
		log: (line: string) => void said.push(line),
		error: (line: string) => void said.push(line),
		now: () => T0 + 1000,
		rename: renameSync,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		audit: () => {}
	} as never;
	await scrubCommand("reset", [], { otp: { statePath: join(dir, "otp.json") } } as never, deps);
	return said;
}

const notes = (said: string[]): string[] => said.filter((line) => line.startsWith("Actions may still be on"));

describe("scrub reset with open notes of switches on", () => {
	it("says one line for each, naming the repo and where to switch it off", async () => {
		const open = [chain({ switching: NOTE }), other({ switching: NOTE })];
		expect(notes(await reset(open))).toEqual(open.map(switchLeft));
	});

	it("names only the chains that have a note", async () => {
		const noted = other({ switching: NOTE });
		expect(notes(await reset([chain(), noted]))).toEqual([switchLeft(noted)]);
	});
});
