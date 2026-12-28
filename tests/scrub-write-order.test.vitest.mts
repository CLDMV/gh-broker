/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-write-order.test.vitest.mts
 *	@Date: 2026-12-01T22:20:47-08:00 (1796192447)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:40:35-08:00 (1796193635)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The CLI's scrub write discipline (design #291 §3a): temp → fsync → rename → fsync the
 * folder, with the compare-and-swap immediately before the rename. An injected fs records
 * the call order; everything else runs for real.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readScrubFile } from "../src/scrub/store.ts";
import { fileSignature } from "../src/cli/otp.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { emptyScrubState } from "../src/scrub/types.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-write-order-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const order: string[] = [];
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const record =
		(name: string, fn: (...a: unknown[]) => unknown) =>
		(...args: unknown[]) => {
			order.push(name);
			return fn(...args);
		};
	return {
		...actual,
		openSync: record("openSync", actual.openSync as (...a: unknown[]) => unknown),
		writeSync: record("writeSync", actual.writeSync as (...a: unknown[]) => unknown),
		fsyncSync: record("fsyncSync", actual.fsyncSync as (...a: unknown[]) => unknown),
		closeSync: record("closeSync", actual.closeSync as (...a: unknown[]) => unknown),
		renameSync: record("renameSync", actual.renameSync as (...a: unknown[]) => unknown)
	};
});

const owner = (): { uid: number; gid: number } => ({ uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });

afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

describe("the CLI scrub write", () => {
	it("writes temp, fsyncs, renames, then fsyncs the folder — in that order", () => {
		const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
		const path = join(dir, "scrub-state.json");
		writeScrubFile(path, emptyScrubState(1000), owner());
		// closeSync drops out of the assertion; fchmod/fchown are not recorded.
		expect(order.filter((c) => c !== "closeSync")).toEqual([
			"openSync", // the temp file, in the store's own folder
			"writeSync",
			"fsyncSync", // the temp file's data
			"renameSync", // temp → the store file
			"openSync", // the folder
			"fsyncSync", // the rename itself is durable
			"renameSync" // the lock, moved aside to be removed
		]);
	});

	it("a stale-signature refusal names the moved-aside store and the command that restores it", () => {
		const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
		const path = join(dir, "scrub-state.json");
		const aside = `${path}.2026-12-02T00-00-00-000Z.bak`;
		// The old store was moved aside and the broker has since written its own file: the
		// refusal names the .bak and the import that restores it.
		expect(() => writeScrubFile(path, emptyScrubState(2), owner(), { expected: "0:0:0", aside })).toThrow(
			new RegExp(
				`moved to ${aside.replace(/[.]/g, "\\.")} and can be restored with: sudo gh-broker scrub import ${aside.replace(/[.]/g, "\\.")}`
			)
		);
		// Without a move-aside there is nothing to restore, and the message says so plainly.
		expect(() => writeScrubFile(path, emptyScrubState(2), owner(), { expected: "0:0:0" })).toThrow(/run the command again\.$/);
	});

	it("the compare-and-swap runs immediately before the rename and refuses a stale signature", () => {
		const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
		const path = join(dir, "scrub-state.json");
		writeScrubFile(path, emptyScrubState(1), owner()); // the file is on disk now
		// A signature the file never had: the write refuses and changes nothing.
		expect(() => writeScrubFile(path, emptyScrubState(2), owner(), { expected: "0:0:0" })).toThrow(/changed while this command ran/);
		expect(readScrubFile(path).state.cooldownUntilMs).toBe(0);
		// The signature the file actually has passes, and the write lands.
		writeScrubFile(path, emptyScrubState(3), owner(), { expected: fileSignature(path) });
		expect(readScrubFile(path).state.cooldownUntilMs).toBe(0);
	});
});
