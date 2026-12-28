/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-root-during-call.test.vitest.mts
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
 * Root's commands that save the scrub's state, and lock-clear before it deletes the marker, refuse while a call of the
 * broker runs (#558): the call's answer would have nowhere to go, or land in a state without its record. The rows make
 * the folder of marks themselves.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { lockClearCommand, scrubCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { mark } from "../src/lock.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ScrubState } from "../src/scrub/types.ts";
import { T0, chainFixture, cleanHarnessDirs, grantFixture, harness, iso } from "./scrub-batch-harness.mts";

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const REPO = "example-org/repo";
const HOLDING_ID = 22;
const RUNNING = /a call of the broker is running.*if it hangs, restart the broker.*Nothing was changed/s;

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(cleanHarnessDirs);

type Seed = Parameters<typeof harness>[0];

/** A harness with a folder of marks, and root's side of it. */
function world(seed: Seed = {}) {
	const h = harness(seed);
	const dir = dirname(h.statePath);
	const running = join(dir, "running");
	mkdirSync(running, { recursive: true });
	const issue = { nodeId: "node-77", number: 1, from: [11] };
	const deps = {
		log: () => {},
		error: () => {},
		now: () => h.clock.t,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		rename: renameSync,
		audit: () => {},
		identity: async () => ({ id: 11, fullName: REPO }),
		holdingRepoId: async () => HOLDING_ID,
		issueNodeById: async () => undefined,
		issueOrigin: vi.fn(async () => ({ ...issue, repoDatabaseId: HOLDING_ID, createdAt: iso(T0) })),
		holdingIssuesAt: vi.fn(async () => [issue]),
		holdingIssueCount: async () => 0,
		holdingMarkerRead: async () => ({ sha: "m1", content: { scrubId: "scrub-1", tokenHash: hashToken("tok-1") } }),
		holdingMarkerDelete: vi.fn(async () => {})
	};
	const config = { otp: { statePath: join(dir, "otp-state.json") } } as never;
	const root = (command: string, ...args: string[]): Promise<number> =>
		command === "lock-clear"
			? lockClearCommand(args, config, deps as unknown as ScrubDeps)
			: scrubCommand(command, args, config, deps as unknown as ScrubDeps);
	const call = (): (() => void) => mark(running, "one");
	const bytes = (): string => readFileSync(h.statePath, "utf8");
	/** Everything a command could leave behind: the state, and the names beside it. */
	const left = () => ({ state: bytes(), files: readdirSync(dir).sort() });
	return { h, dir, running, deps, root, call, bytes, left };
}

const adopted = { "pending:node-9": { originalNumber: 4, resolution: "in-holding", createdAt: iso(T0) } };
const ADOPT = [REPO, "node-9", "--adopted", "node-77", "--reason", "seen on GitHub"];

const COMMANDS: Array<[string, Seed, (dir: string) => string[]]> = [
	["reset", {}, () => []],
	["import", {}, (dir) => [join(dir, "copy.json")]],
	["retire", { chains: [chainFixture({ movedOut: {}, delete: { attempted: null, confirmed: null } })] }, () => [REPO]],
	[
		"resume",
		{ chains: [chainFixture({ halt: { kind: "batch-refused", reason: "stopped", at: iso(T0) } })] },
		() => [REPO, "--after-batch"]
	],
	["resolve", { chains: [chainFixture({ movedOut: adopted })] }, () => ADOPT],
	["waive", { chains: [chainFixture({ unlocked: { "7": { reason: null } } })] }, () => [REPO, "lock", "7", "--reason", "by hand"]],
	["lock-clear", { chains: [] }, () => ["scrub-1"]]
];

describe("root's commands during a call", () => {
	it.each(COMMANDS)("refuses %s while a call runs, and runs it once the call is done", async (command, seed, args) => {
		const w = world(seed);
		copyFileSync(w.h.statePath, join(w.dir, "copy.json"));
		const done = w.call();
		const before = w.left();
		await expect(w.root(command, ...args(w.dir))).rejects.toThrow(RUNNING);
		expect(w.left()).toEqual(before);
		expect(w.deps.holdingMarkerDelete).not.toHaveBeenCalled();
		done();
		await expect(w.root(command, ...args(w.dir))).resolves.toBe(0);
		expect(w.bytes()).not.toBe(before.state);
	});

	it("refuses at the save a resolve whose call began while GitHub was read, and leaves nothing of what it did", async () => {
		const w = world({ chains: [chainFixture({ movedOut: adopted })] });
		const before = w.left();
		let done: () => void = () => {};
		w.deps.holdingIssuesAt.mockImplementation(async () => {
			done = w.call();
			return [{ nodeId: "node-77", number: 1, from: [11] }];
		});
		await expect(w.root("resolve", ...ADOPT)).rejects.toThrow(RUNNING);
		expect(w.deps.issueOrigin).toHaveBeenCalled();
		expect(w.left()).toEqual(before);
		done();
	});

	it.each(["reset", "waive"])(
		"looks for a call under the state's lock: a held lock stops %s first",
		{ timeout: 20_000 },
		async (command) => {
			const [, seed, args] = COMMANDS.find(([name]) => name === command)!;
			const w = world(seed);
			symlinkSync(`${process.ppid}:other`, `${w.h.statePath}.lock`);
			const done = w.call();
			await expect(w.root(command, ...args(w.dir))).rejects.toThrow(/Nothing was changed, run the command again/);
			done();
		}
	);

	it("deletes a marker where the state's folder is gone, and makes no folder", async () => {
		const w = world({ chains: [] });
		rmSync(w.dir, { recursive: true });
		await expect(w.root("lock-clear", "scrub-1")).resolves.toBe(0);
		expect(w.deps.holdingMarkerDelete).toHaveBeenCalledWith("m1");
		expect(existsSync(w.dir)).toBe(false);
	});

	it("goes through with the mark of a broker that died", async () => {
		const w = world();
		symlinkSync("2147483646:5:aa", join(w.running, "dead"));
		await expect(w.root("reset")).resolves.toBe(0);
	});

	it("revokes a batch approval while a call runs", async () => {
		const w = world({ grants: [grantFixture()] });
		const done = w.call();
		await expect(w.root("batch-revoke", String(grantFixture().grantId))).resolves.toBe(0);
		expect(w.h.readState().grants[0]?.revoked).toBe("revoke");
		done();
	});

	it.each(COMMANDS)("runs %s where the folder of marks was never made", async (command, seed, args) => {
		const w = world(seed);
		copyFileSync(w.h.statePath, join(w.dir, "copy.json"));
		rmSync(w.running, { recursive: true, force: true });
		await expect(w.root(command, ...args(w.dir))).resolves.toBe(0);
	});

	/** The state holds no lock any more and only the marker is left, so lock-clear has nothing to save. */
	const markerOnly = () => {
		const w = world({ chains: [] });
		const state = w.h.readState();
		const scrubs = { "scrub-1": { ...state.scrubs["scrub-1"]!, holdingLock: null } };
		writeScrubFile(w.h.statePath, { ...state, scrubs }, OWNER);
		return w;
	};

	it("refuses to delete a marker that is left alone while a call runs, and deletes it once the call is done", async () => {
		const w = markerOnly();
		const done = w.call();
		const before = w.left();
		await expect(w.root("lock-clear", "scrub-1")).rejects.toThrow(RUNNING);
		expect(w.deps.holdingMarkerDelete).not.toHaveBeenCalled();
		expect(w.left()).toEqual(before);
		done();
		await expect(w.root("lock-clear", "scrub-1")).resolves.toBe(0);
		expect(w.deps.holdingMarkerDelete).toHaveBeenCalledWith("m1");
	});

	it("looks for a call under the state's lock before it deletes a marker alone", { timeout: 20_000 }, async () => {
		const w = markerOnly();
		symlinkSync(`${process.ppid}:other`, `${w.h.statePath}.lock`);
		const done = w.call();
		await expect(w.root("lock-clear", "scrub-1")).rejects.toThrow(/Nothing was changed, run the command again/);
		expect(w.deps.holdingMarkerDelete).not.toHaveBeenCalled();
		done();
	});

	it.each(COMMANDS.filter(([name]) => ["reset", "waive"].includes(name)))(
		"refuses %s when the marks can't be read",
		async (command, seed, args) => {
			const w = world(seed);
			rmSync(w.running, { recursive: true, force: true });
			writeFileSync(w.running, "not a folder");
			const before = w.bytes();
			await expect(w.root(command, ...args(w.dir))).rejects.toThrow(
				/marks of running calls can't be read.*Restart the broker.*if that doesn't help, remove what is at that path.*Nothing was changed/s
			);
			expect(w.bytes()).toBe(before);
		}
	);
});
