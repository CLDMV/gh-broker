/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-import-actions-note.test.vitest.mts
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

/**
 * `scrub import` can replace the state with a file that lacks a note of a switch on (#497), so it names each repo
 * where Actions may still be on, as `reset` does.
 */

import { describe, it, expect, afterAll } from "vitest";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { switchLeft } from "../src/scrub/service.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const NOTE = { actions: iso(T0) };
const noted = (over: Partial<ChainRecord> = {}): ChainRecord => chain({ switching: NOTE, ...over });
const other = (over: Partial<ChainRecord> = {}): ChainRecord => noted({ oldName: "example-org/other", oldId: 12, newId: 43, ...over });
const UNKNOWN = "the state from before can't be read, so it can't be said in which repos Actions may still be on.";

/** Root's command over a state with `chains`, or over a file that can't be read, and returns what it said. */
async function ran(command: "reset" | "import", chains: ChainRecord[] | "unreadable", file: ChainRecord[] = []): Promise<string[]> {
	const { dir, statePath } = restoreHarness(scrubFixture(chains === "unreadable" ? [chain()] : chains));
	if (chains === "unreadable") writeFileSync(statePath, "{");
	const from = join(dir, "copy.json");
	writeScrubFile(from, { ...scrubFixture(file), grants: [] }, OWNER);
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
	await scrubCommand(command, command === "import" ? [from] : [], { otp: { statePath: join(dir, "otp.json") } } as never, deps);
	return said;
}

const notes = (said: string[]): string[] => said.filter((line) => line.startsWith("Actions may still be on"));

describe("scrub import over open notes of switches on", () => {
	it("names each repo whose note the file doesn't have", async () => {
		const open = [noted(), other()];
		const file = [chain(), other({ switching: null })];
		expect(notes(await ran("import", open, file))).toEqual(open.map(switchLeft));
	});

	it("names only the repos whose note is lost", async () => {
		expect(notes(await ran("import", [noted(), other()], [noted(), other({ switching: null })]))).toEqual([switchLeft(other())]);
	});

	it("names a chain the file doesn't have at all", async () => {
		expect(notes(await ran("import", [noted(), other()], [noted()]))).toEqual([switchLeft(other())]);
	});

	it("names finished and aborted chains too", async () => {
		const open = [noted({ phase: "finished" }), other({ phase: "aborted" })];
		expect(notes(await ran("import", open, []))).toEqual(open.map(switchLeft));
	});

	it("says nothing of a note the file still has", async () => {
		expect(notes(await ran("import", [noted()], [noted()]))).toEqual([]);
	});

	it("takes another chain of the same repo for another chain", async () => {
		expect(notes(await ran("import", [noted()], [noted({ nonce: "nonce-2" })]))).toEqual([switchLeft(noted())]);
	});

	it.each(["import", "reset"] as const)("%s says it can't tell when the state from before can't be read", async (command) => {
		expect(await ran(command, "unreadable")).toContain(UNKNOWN);
	});
});
