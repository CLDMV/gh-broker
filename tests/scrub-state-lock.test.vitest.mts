/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-state-lock.test.vitest.mts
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
 * The scrub state uses the lock (#396): the daemon and the root commands hold `scrub-state.json.lock` from the look at
 * the file to the rename, so neither writes over what the other just saved.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import { heldText } from "../src/lock.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-state-lock-tests");
mkdirSync(ROOT, { recursive: true });
const OWNER = { uid: process.getuid!(), gid: process.getgid!() };
/** A live process that isn't this one. */
const HOLDER = `${process.ppid}:other`;
/** The daemon says only what wasn't saved: GitHub may already have done the work. */
const daemonBusy = (w: { statePath: string; lock: string }) =>
	`the scrub state could not be saved: ${heldText(w.statePath, process.ppid, w.lock)}`;
const rootBusy = (w: { statePath: string; lock: string }) =>
	`${heldText(w.statePath, process.ppid, w.lock)} Nothing was changed, run the command again.`;

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** A state file, its lock, and the root commands' effects over them. */
function world() {
	const dir = mkdtempSync(join(ROOT, "case-"));
	const statePath = join(dir, "scrub-state.json");
	const lock = `${statePath}.lock`;
	writeScrubFile(statePath, emptyScrubState(Date.now()), OWNER);
	const config: any = {
		otp: { seed: "cred:otp-seed", statePath: join(dir, "otp-state.json") },
		scrub: { holdingRepo: "example-org/holding", protectedRepos: [] }
	};
	const deps: any = {
		log: () => {},
		error: () => {},
		now: () => Date.now(),
		rename: renameSync,
		readStore: (p: string) => readScrubFile(p),
		writeStore: (p: string, next: ScrubState, expected: string) => writeScrubFile(p, next, OWNER, { expected })
	};
	const text = () => readFileSync(statePath, "utf8");
	const state = () => readScrubFile(statePath).state;
	return { dir, statePath, lock, config, deps, text, state };
}

describe("the daemon's write", () => {
	it("is refused while another process holds the lock, and changes nothing", () => {
		const w = world();
		const store = new ScrubStore(w.statePath);
		const read = store.read();
		if (!read.ok) throw new Error("unreadable");
		const before = w.text();
		symlinkSync(HOLDER, w.lock);
		expect(() => store.write({ ...read.state, cooldownUntilMs: 5 })).toThrow(new Error(daemonBusy(w)));
		expect(w.text()).toBe(before);
		expect(readlinkSync(w.lock)).toBe(HOLDER);
	});

	it("is refused when no lock can be made, and changes nothing", () => {
		const w = world();
		const store = new ScrubStore(w.statePath);
		const read = store.read();
		if (!read.ok) throw new Error("unreadable");
		const before = w.text();
		chmodSync(w.dir, 0o500);
		try {
			expect(() => store.write({ ...read.state, cooldownUntilMs: 5 })).toThrow(
				/^the scrub state could not be saved: the lock \S+\.lock can't be made \(EACCES.*\)\.$/
			);
		} finally {
			chmodSync(w.dir, 0o700);
		}
		expect(w.text()).toBe(before);
	});

	it("takes over the lock a killed process left", () => {
		const w = world();
		const store = new ScrubStore(w.statePath);
		const read = store.read();
		if (!read.ok) throw new Error("unreadable");
		symlinkSync("2147483646:gone", w.lock);
		store.write({ ...read.state, cooldownUntilMs: 5 });
		expect(w.state().cooldownUntilMs).toBe(5);
		expect(readdirSync(w.dir)).not.toContain("scrub-state.json.lock");
	});
});

describe("the daemon's lost lock", () => {
	it("stops the write: the lock was taken over while the file was being written", () => {
		const w = world();
		const store = new ScrubStore(w.statePath);
		const read = store.read();
		if (!read.ok) throw new Error("unreadable");
		const before = w.text();
		// Runs while the state is turned into text, which is after the lock was taken.
		const takenOver = (): [] => {
			rmSync(w.lock);
			symlinkSync(HOLDER, w.lock);
			return [];
		};
		const grants = Object.assign([], { toJSON: takenOver });
		expect(() => store.write({ ...read.state, grants })).toThrow(/the lock on \S+ was lost$/);
		expect(w.text()).toBe(before);
	});
});

describe("a root command's write", () => {
	it("is refused while another process holds the lock: nothing is moved aside", async () => {
		const w = world();
		const before = w.text();
		symlinkSync(HOLDER, w.lock);
		await expect(scrubCommand("reset", [], w.config, w.deps)).rejects.toMatchObject({ message: rootBusy(w) });
		expect(w.text()).toBe(before);
		expect(readdirSync(w.dir).filter((n) => n.endsWith(".bak"))).toEqual([]);
	}, 30_000);

	it("is refused when no lock can be made: nothing is moved aside", async () => {
		const w = world();
		const before = w.text();
		chmodSync(w.dir, 0o500);
		try {
			await expect(scrubCommand("reset", [], w.config, w.deps)).rejects.toThrow(
				/^the lock \S+\.lock can't be made \(EACCES.*\)\. Nothing was changed, run the command again once that is fixed\.$/
			);
		} finally {
			chmodSync(w.dir, 0o700);
		}
		expect(w.text()).toBe(before);
		expect(readdirSync(w.dir).filter((n) => n.endsWith(".bak"))).toEqual([]);
	});

	it("holds the lock while the old file is moved aside and while it is moved back", async () => {
		const w = world();
		const holders: string[] = [];
		w.deps.rename = (from: string, to: string) => {
			holders.push(readlinkSync(w.lock).split(":")[0]!);
			renameSync(from, to);
		};
		w.deps.writeStore = () => {
			throw new Error("disk full");
		};
		await expect(scrubCommand("reset", [], w.config, w.deps)).rejects.toThrow("back in place");
		expect(holders).toEqual([String(process.pid), String(process.pid)]);
		expect(readdirSync(w.dir)).not.toContain("scrub-state.json.lock");
	});

	it("doesn't write after its lock was taken over", () => {
		const w = world();
		const before = w.text();
		const takenOver = () => {
			rmSync(w.lock);
			symlinkSync(HOLDER, w.lock);
		};
		expect(() => writeScrubFile(w.statePath, emptyScrubState(5), OWNER, { beforeRename: takenOver })).toThrow(
			/the lock on \S+ was lost; nothing was changed$/
		);
		expect(w.text()).toBe(before);
	});
});

describe("two processes writing at once", () => {
	it("lose no write: each of 200 times each either lands or is refused", async () => {
		const w = world();
		const start = w.state().cooldownUntilMs;
		const writer = () =>
			new Promise<{ landed: number; refused: number }>((resolve, reject) => {
				const args = ["--experimental-strip-types", "--no-warnings", join(process.cwd(), "tests", "helpers", "scrub-writer.mts")];
				const child = spawn(process.execPath, [...args, JSON.stringify({ path: w.statePath, iterations: 200 })], {
					stdio: ["ignore", "pipe", "pipe"]
				});
				let out = "";
				let err = "";
				child.stdout.on("data", (b) => (out += b));
				child.stderr.on("data", (b) => (err += b));
				child.on("close", () => (out ? resolve(JSON.parse(out)) : reject(new Error(`no result: ${err}`))));
			});
		const [a, b] = await Promise.all([writer(), writer()]);
		expect(a!.landed + a!.refused).toBe(200);
		expect(b!.landed + b!.refused).toBe(200);
		expect(a!.landed).toBeGreaterThan(0);
		expect(b!.landed).toBeGreaterThan(0);
		expect(w.state().cooldownUntilMs - start).toBe(a!.landed + b!.landed);
	}, 120_000);
});
