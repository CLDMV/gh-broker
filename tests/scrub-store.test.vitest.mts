/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-store.test.vitest.mts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T21:41:48-08:00 (1796190108)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub store (design #291 §3a): file modes, the atomic write, the one mutex held
 * across a synchronous write, the persisted clock floor, and the corrupt store failing
 * closed for scrub alone. Plus the root reset and import commands, each starting a fresh
 * cooldown.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import { scrubStatePath } from "../src/scrub/paths.ts";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-store-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

/** A fresh case dir with an otp state path; the scrub store lands beside it. */
function caseDir(): { dir: string; statePath: string; config: any } {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	return { dir, statePath, config: { otp: { statePath: join(dir, "otp-state.json") } } };
}

const owner = (): { uid: number; gid: number } => ({ uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });

const write = (path: string, state: ScrubState): void => writeScrubFile(path, state, owner());

const mode = (path: string): number => statSync(path).mode & 0o777;

beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

describe("the store file", () => {
	it("creates the 0700 store folder and archive folder, and writes the state 0600", () => {
		const { dir, statePath } = caseDir();
		const store = new ScrubStore(statePath, () => 1000);
		expect(mode(dir)).toBe(0o700);
		expect(mode(join(dir, "archive"))).toBe(0o700);
		store.write(emptyScrubState(1000));
		expect(existsSync(statePath)).toBe(true);
		expect(mode(statePath)).toBe(0o600);
	});

	it("reads a missing file as the empty state and a written one back", () => {
		const { statePath } = caseDir();
		const store = new ScrubStore(statePath, () => 1000);
		expect(store.read()).toEqual({
			ok: true,
			state: { version: 1, clockFloorMs: 1000, cooldownUntilMs: 0, reservation: null, scrubs: {} }
		});
		store.write({ ...emptyScrubState(1000), cooldownUntilMs: 5000 });
		expect(store.read()).toMatchObject({ ok: true, state: { cooldownUntilMs: 5000 } });
	});

	it("reports a corrupt file and fails closed for scrub only", async () => {
		const { statePath } = caseDir();
		writeFileSync(statePath, "{ not json");
		const store = new ScrubStore(statePath, () => 1000);
		expect(store.read()).toMatchObject({ ok: false });
		const service = new ScrubService(store);
		for (const args of [{ action: "help" }, { action: "session_status" }, { action: "pending" }, {}]) {
			await expect(service.handle(args as Record<string, unknown>, { user: "repo" })).rejects.toThrow(/sudo gh-broker scrub reset/);
		}
		// A valid store that merely holds nothing still serves.
		const good = new ScrubStore(caseDir().statePath, () => 1000);
		await expect(new ScrubService(good).handle({ action: "help" }, { user: "repo" })).resolves.toBeTruthy();
	});

	it("refuses a file whose shape is wrong, not just unparseable JSON", () => {
		const { statePath } = caseDir();
		writeFileSync(statePath, JSON.stringify({ version: 2, clockFloorMs: 1, cooldownUntilMs: 0, reservation: null, scrubs: {} }));
		expect(readScrubFile(statePath).status).toBe("corrupt");
	});

	it("keeps serving the attempted state after a failed write, and the error reaches the caller", () => {
		const { dir, statePath } = caseDir();
		const store = new ScrubStore(statePath, () => 1000);
		const next = { ...emptyScrubState(1000), cooldownUntilMs: 9000 };
		rmSync(dir, { recursive: true, force: true }); // the store's directory is gone: the write cannot land
		expect(() => store.write(next)).toThrow(/could not be saved/);
		// The attempted state is what read() serves, so in-process facts keep counting.
		expect(store.read()).toMatchObject({ ok: true, state: { cooldownUntilMs: 9000 } });
	});
});

describe("the store mutex", () => {
	it("serializes sections across awaits, holding the mutex across the synchronous write", async () => {
		const { statePath } = caseDir();
		const store = new ScrubStore(statePath, () => 1000);
		const seen: number[] = [];
		const first = store.run(async () => {
			const state = store.read().state as ScrubState;
			seen.push(1);
			await new Promise((r) => setTimeout(r, 20)); // another section would interleave here without the mutex
			store.write({ ...state, cooldownUntilMs: 111 });
			return "first";
		});
		const second = store.run(async () => {
			const state = store.read().state as ScrubState;
			seen.push(2);
			store.write({ ...state, cooldownUntilMs: 222 });
			return "second";
		});
		expect(await Promise.all([first, second])).toEqual(["first", "second"]);
		// The second section started only after the first completed its write: it read 111.
		expect(seen).toEqual([1, 2]);
		expect(store.read().state.cooldownUntilMs).toBe(222);
	});

	it("a throwing section does not wedge the mutex", async () => {
		const { statePath } = caseDir();
		const store = new ScrubStore(statePath, () => 1000);
		await expect(store.run(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
		await expect(store.run(() => "still works")).resolves.toBe("still works");
	});
});

describe("the clock floor", () => {
	it("persists the highest wall time seen, and checks use the larger of floor and now", () => {
		const { statePath } = caseDir();
		let t = 5000;
		const store = new ScrubStore(statePath, () => t);
		store.write(emptyScrubState(t));
		t = 9000;
		store.write(emptyScrubState(t));
		expect(store.read().state.clockFloorMs).toBe(9000);
		t = 2000; // the clock jumps back
		store.write(emptyScrubState(t));
		expect(store.read().state.clockFloorMs).toBe(9000);
		expect(store.effectiveNow(store.read().state as ScrubState)).toBe(9000);
	});
});

describe("root reset and import", () => {
	function cliDeps(dir: string, now: number, hooks: { rename?: (from: string, to: string) => void } = {}) {
		const logs: string[] = [];
		return {
			logs,
			d: {
				log: (line: string) => logs.push(line),
				error: (line: string) => logs.push(`err: ${line}`),
				now: () => now,
				readStore: (path: string) => readScrubFile(path),
				writeStore: (path: string, state: ScrubState) => write(path, state),
				rename: (from: string, to: string) => (hooks.rename ? hooks.rename(from, to) : renameSync(from, to))
			}
		};
	}

	it("reset moves the previous store aside and starts a fresh cooldown", () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, { ...emptyScrubState(1000), cooldownUntilMs: 0, scrubs: {} });
		const { d, logs } = cliDeps(dir, 50_000);
		expect(scrubCommand("reset", [], config, d)).toBe(0);
		const state = readScrubFile(statePath).state;
		expect(state.clockFloorMs).toBe(50_000);
		expect(state.cooldownUntilMs).toBe(50_000 + 120_000); // the default 120 s cooldown
		expect(state.scrubs).toEqual({});
		const aside = logs.find((l) => l.includes("moved the previous scrub state to"));
		expect(aside).toMatch(/\.bak$/);
		expect(existsSync(aside!.match(/to (\S+)/)![1]!)).toBe(true);
	});

	it("reset on a corrupt file moves it aside and says so", () => {
		const { dir, statePath, config } = caseDir();
		writeFileSync(statePath, "garbage");
		const { d, logs } = cliDeps(dir, 50_000);
		expect(scrubCommand("reset", [], config, d)).toBe(0);
		expect(logs.join("\n")).toMatch(/it was corrupt/);
		expect(readScrubFile(statePath).status).toBe("ok");
	});

	it("reset with no store file just starts fresh", () => {
		const { dir, statePath, config } = caseDir();
		const { d, logs } = cliDeps(dir, 50_000);
		expect(scrubCommand("reset", [], config, d)).toBe(0);
		expect(logs.join("\n")).toMatch(/no scrub state file/);
		expect(readScrubFile(statePath).status).toBe("ok");
	});

	it("import restores a moved-aside store, bumps the floor and restarts the cooldown", () => {
		const { dir, statePath, config } = caseDir();
		const saved = join(dir, "saved.json");
		write(saved, { ...emptyScrubState(1000), cooldownUntilMs: 42, scrubs: {} });
		write(statePath, emptyScrubState(1000));
		const { d } = cliDeps(dir, 90_000);
		expect(scrubCommand("import", [saved], config, d)).toBe(0);
		const state = readScrubFile(statePath).state;
		expect(state.clockFloorMs).toBe(90_000); // the imported floor is bumped to now
		expect(state.cooldownUntilMs).toBe(90_000 + 120_000); // a fresh cooldown, not the saved one
	});

	it("import refuses a missing or corrupt file", () => {
		const { dir, config } = caseDir();
		const { d } = cliDeps(dir, 50_000);
		expect(() => scrubCommand("import", [join(dir, "nope.json")], config, d)).toThrow(/does not exist/);
		const corrupt = join(dir, "corrupt.json");
		writeFileSync(corrupt, "garbage");
		expect(() => scrubCommand("import", [corrupt], config, d)).toThrow(/not a valid scrub state file/);
	});

	it("import and reset refuse to clobber a state the daemon wrote after the command read it", () => {
		const { dir, statePath, config } = caseDir();
		const saved = join(dir, "saved.json");
		write(saved, emptyScrubState(1000));
		write(statePath, emptyScrubState(1000)); // a live store the command is about to replace
		const daemonWrite = (): void => write(statePath, { ...emptyScrubState(1000), cooldownUntilMs: 777 });
		// The broker writes between the command's read and its move-aside: the injected
		// reader lands that write after it has read the file.
		const { d } = cliDeps(dir, 50_000);
		const racing = {
			...d,
			readStore: (path: string) => {
				const reading = d.readStore(path);
				if (path === statePath) daemonWrite();
				return reading;
			}
		};
		expect(() => scrubCommand("reset", [], config, racing)).toThrow(/changed while this command ran/);
		// reset aborted before its destructive step, so the daemon's state is still there.
		expect(readScrubFile(statePath).state.cooldownUntilMs).toBe(777);
		expect(() => scrubCommand("import", [saved], config, racing)).toThrow(/changed while this command ran/);
		expect(readScrubFile(statePath).state.cooldownUntilMs).toBe(777);
	});

	it("reset and import honor a configured cooldown", () => {
		const { dir, statePath, config } = caseDir();
		const cfg = { ...config, scrub: { cooldownSeconds: 300 } };
		const { d } = cliDeps(dir, 50_000);
		expect(scrubCommand("reset", [], cfg, d)).toBe(0);
		expect(readScrubFile(statePath).state.cooldownUntilMs).toBe(50_000 + 300_000);
	});
});

describe("the store path", () => {
	it("lands next to the OTP state file", () => {
		expect(scrubStatePath({ otp: { statePath: "/var/lib/gh-broker/otp-state.json" } })).toBe("/var/lib/gh-broker/scrub-state.json");
		expect(scrubStatePath({})).toBe("/var/lib/gh-broker/scrub-state.json");
	});
});
