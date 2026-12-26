/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/warn-output.test.vitest.mts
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

/** A warning with no `warn` passed is printed once, with console.warn. */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The folder that can't be opened, so it can't be synced. */
const unsynced = vi.hoisted(() => ({ dir: "" }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const openSync: typeof real.openSync = (path, flags, mode) => {
		if (String(path) === unsynced.dir) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
		return real.openSync(path, flags, mode);
	};
	return { ...real, openSync, default: { ...real, openSync } };
});

const { renameSynced, writeFileAtomic } = await import("../src/write-all.ts");

beforeEach(() => {
	unsynced.dir = mkdtempSync(join(tmpdir(), "gh-broker-warn-"));
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(unsynced.dir, { recursive: true, force: true });
});

const writers: Array<[string, (dir: string) => void]> = [
	["writeFileAtomic", (dir) => writeFileAtomic(join(dir, "a"), "x", {}, { syncDir: true })],
	[
		"renameSynced",
		(dir) => {
			writeFileSync(join(dir, "a.new"), "x");
			renameSynced(join(dir, "a.new"), join(dir, "a"));
		}
	]
];

describe("a folder sync that fails with no warn passed", () => {
	it.each(writers)("%s prints it once with console.warn, not console.error", (_name, write) => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		write(unsynced.dir);
		expect(warn.mock.calls).toEqual([[expect.stringContaining(`couldn't sync the folder ${unsynced.dir} (EACCES)`)]]);
		expect(error).not.toHaveBeenCalled();
	});
});
