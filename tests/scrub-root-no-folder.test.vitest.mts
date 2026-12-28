/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-root-no-folder.test.vitest.mts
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
 * `reset` and `import` work when the scrub state's folder is missing (#559): they make it, for the service user, before
 * they take the lock. The service user's ids are stand-ins, and chown is only recorded.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()), chownSync: vi.fn() }));
vi.mock("../src/cli/system.ts", async (original) => ({
	...(await original<typeof import("../src/cli/system.ts")>()),
	requireUid: () => 4001,
	requireGid: () => 4002
}));

const { realDeps } = await import("../src/cli/real-deps.ts");
const { scrubCommand, writeScrubFile } = await import("../src/cli/scrub.ts");
const { ScrubStore, readScrubFile } = await import("../src/scrub/store.ts");
const { emptyScrubState } = await import("../src/scrub/types.ts");
type ScrubDeps = import("../src/cli/scrub.ts").ScrubDeps;
type ScrubState = import("../src/scrub/types.ts").ScrubState;

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const NOW = Date.parse("2026-01-01T00:00:00Z");
const made: string[] = [];

beforeEach(() => vi.mocked(chownSync).mockClear());
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A scratch place where the state's folder isn't there yet, a saved state to import, and root's side. */
function world() {
	const top = mkdtempSync(join(tmpdir(), "no-folder-"));
	made.push(top);
	const dir = join(top, "state");
	const path = join(dir, "scrub-state.json");
	const copy = join(top, "copy.json");
	writeFileSync(copy, JSON.stringify(emptyScrubState(NOW)));
	const real = realDeps();
	const deps = {
		log: () => {},
		error: () => {},
		now: () => NOW,
		readStore: (p: string) => readScrubFile(p),
		writeStore: vi.fn((p: string, state: ScrubState, expected: string) => writeScrubFile(p, state, OWNER, { expected })),
		makeStoreDirs: (p: string) => real.makeStoreDirs(p),
		rename: () => {},
		audit: () => {}
	};
	const config = { otp: { statePath: join(dir, "otp-state.json") } } as never;
	const root = (command: string, ...args: string[]): Promise<number> =>
		Promise.resolve().then(() => scrubCommand(command, args, config, deps as unknown as ScrubDeps));
	return { top, dir, path, copy, deps, root };
}

const COMMANDS: Array<[string, (copy: string) => string[]]> = [
	["reset", () => []],
	["import", (copy) => [copy]]
];

const mode = (p: string): number => statSync(p).mode & 0o777;

describe("no state folder", () => {
	it.each(COMMANDS)("%s makes it for the service user and saves", async (command, args) => {
		const w = world();
		await expect(w.root(command, ...args(w.copy))).resolves.toBe(0);
		expect(readScrubFile(w.path).status).toBe("ok");
		expect([mode(w.dir), mode(join(w.dir, "archive"))]).toEqual([0o700, 0o700]);
		expect(vi.mocked(chownSync).mock.calls).toEqual(
			expect.arrayContaining([
				[w.dir, 4001, 4002],
				[join(w.dir, "archive"), 4001, 4002]
			])
		);
	});

	it.each(COMMANDS)("a %s that fails after making it leaves a first start", async (command, args) => {
		const w = world();
		w.deps.writeStore.mockImplementationOnce(() => {
			throw new Error("disk full");
		});
		await expect(w.root(command, ...args(w.copy))).rejects.toThrow("disk full");
		expect(existsSync(w.dir)).toBe(true);
		new ScrubStore(w.path);
		expect(readScrubFile(w.path).status).toBe("missing");
		await expect(w.root(command, ...args(w.copy))).resolves.toBe(0);
	});

	it.each(["retire", "resume"])("%s still has nothing to work on, and makes none", async (command) => {
		const w = world();
		await expect(w.root(command, "example-org/repo")).rejects.toThrow();
		expect(existsSync(w.dir)).toBe(false);
	});

	it.each(COMMANDS)("%s leaves a file at the folder's path, and refuses", async (command, args) => {
		const w = world();
		writeFileSync(w.dir, "not a folder");
		await expect(w.root(command, ...args(w.copy))).rejects.toThrow(/can't be made|ENOTDIR/);
		expect(readFileSync(w.dir, "utf8")).toBe("not a folder");
	});

	it.each(COMMANDS)("%s makes nothing through a link to nowhere at the folder's path", async (command, args) => {
		const w = world();
		const target = join(w.top, "elsewhere", "deep");
		symlinkSync(target, w.dir);
		await expect(w.root(command, ...args(w.copy))).rejects.toThrow();
		expect(existsSync(join(w.top, "elsewhere"))).toBe(false);
	});

	it.each(COMMANDS)("%s makes nothing in a folder that is there, and gives nothing away", async (command, args) => {
		const w = world();
		mkdirSync(w.dir);
		await expect(w.root(command, ...args(w.copy))).resolves.toBe(0);
		expect(existsSync(join(w.dir, "archive"))).toBe(false);
		expect(vi.mocked(chownSync).mock.calls.filter(([, uid]) => uid === 4001)).toEqual([]);
	});

	it.each(COMMANDS)("%s follows a link to a folder as before", async (command, args) => {
		const w = world();
		const target = join(w.top, "elsewhere");
		mkdirSync(target);
		symlinkSync(target, w.dir);
		await expect(w.root(command, ...args(w.copy))).resolves.toBe(0);
		expect(readScrubFile(join(target, "scrub-state.json")).status).toBe("ok");
	});
});
