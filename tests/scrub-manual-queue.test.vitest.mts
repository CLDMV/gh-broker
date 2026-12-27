/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-manual-queue.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The lines for manual.md are queued in the state file and appended from there (#384, step 3):
 * saved with the change, appended and synced, then removed. A line always reaches the file, and
 * a failure repeats it only after a growing wait.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { answerWith, noAnswer, realError } from "./scrub-real-errors.mjs";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { scrubCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { parseScrubState } from "../src/scrub/types.ts";
import type { ScrubState } from "../src/scrub/types.ts";
import { harness, cleanHarnessDirs, chainFixture, iso, T0 } from "./scrub-batch-harness.mjs";
import { actionArgs, chain as restoreChain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

/** Faults for the writes to manual.md, only on descriptors opened on it, so the state file still saves. */
const fault = vi.hoisted(() => ({
	fds: new Set<number>(),
	chunk: 0,
	failSync: false,
	between: undefined as (() => void) | undefined
}));
vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const wrapped = {
		...real,
		openSync: (...args: Parameters<typeof real.openSync>) => {
			const fd = real.openSync(...args);
			if (String(args[0]).endsWith("manual.md")) fault.fds.add(fd);
			return fd;
		},
		closeSync: (fd: number) => {
			fault.fds.delete(fd);
			return real.closeSync(fd);
		},
		writeSync: (fd: number, buffer: Uint8Array, offset: number, length: number) => {
			if (!fault.fds.has(fd) || fault.chunk === 0) return real.writeSync(fd, buffer, offset, length);
			const count = real.writeSync(fd, buffer, offset, Math.min(length, fault.chunk));
			const hook = fault.between;
			fault.between = undefined;
			hook?.();
			return count;
		},
		fsyncSync: (fd: number) => {
			if (fault.fds.has(fd) && fault.failSync) throw new Error("fsync failed");
			return real.fsyncSync(fd);
		}
	};
	return { ...wrapped, default: wrapped };
});

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const SNAPSHOT_ONE_LABEL = {
	takenAt: iso(T0),
	kinds: { labels: [{ name: "bug" }] },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
};

let errors: string[] = [];
beforeEach(() => {
	errors = [];
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation((line: unknown) => {
		errors.push(String(line));
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	fault.chunk = 0;
	fault.failSync = false;
	fault.between = undefined;
});
afterAll(() => {
	cleanHarnessDirs();
	cleanRestoreDirs();
});

type Harness = ReturnType<typeof harness>;
const manualPath = (h: Harness): string => join(dirname(h.statePath), "manual.md");
const manualText = (h: Harness): string => (existsSync(manualPath(h)) ? readFileSync(manualPath(h), "utf8") : "");
const queued = (h: Harness): string[] => (h.readState().manual ?? []).map((e) => e.line);
/** The clock moves past the wait after a failed append. */
const later = (h: Harness, minutes: number): void => {
	h.clock.t += minutes * 60_000;
};

/** Root commands against the harness's state file. */
function root(h: Harness, hooks: { onWrite?: (state: ScrubState) => void; afterRead?: () => void } = {}) {
	const out: string[] = [];
	const err: string[] = [];
	const deps = {
		log: (line: string) => out.push(line),
		error: (line: string) => err.push(line),
		now: () => h.clock.t,
		readStore: (path: string) => {
			const reading = readScrubFile(path);
			hooks.afterRead?.();
			return reading;
		},
		writeStore: (path: string, state: ScrubState, expected: string, aside?: string) => {
			hooks.onWrite?.(state);
			writeScrubFile(path, state, OWNER, { expected, aside });
		},
		rename: (from: string, to: string) => renameSync(from, to),
		readArchive: (path: string) => readFileSync(path, "utf8"),
		holdingIssueCount: async () => 0,
		holdingMarkerRead: async () => undefined,
		holdingMarkerDelete: async () => {},
		audit: () => {},
		identity: async () => undefined
	};
	const config = { otp: { statePath: join(dirname(h.statePath), "otp-state.json") } } as never;
	return { out, err, run: (command: string, args: string[]) => scrubCommand(command, args, config, deps as unknown as ScrubDeps) };
}

const walked = (over: Record<string, unknown> = {}) =>
	chainFixture({
		phase: "walked",
		snapshot: SNAPSHOT_ONE_LABEL,
		restoreFailures: { labels: [{ item: "bug", status: 403 }] },
		movedOut: {},
		...over
	});

describe("a line goes into the queue with the change (#384)", () => {
	it("19: root's waive saves the change and its line in one state write", async () => {
		const h = harness({ chains: [walked()] });
		const r = root(h, { onWrite: (state) => saved.push(state) });
		const saved: ScrubState[] = [];
		await expect(r.run("waive", ["example-org/repo", "labels", "bug", "--reason", "a permission wall"])).resolves.toBe(0);
		// The first save carries the change and the line together.
		expect(saved[0]!.scrubs["scrub-1"]!.chains[0]!.phase).toBe("restored");
		expect(saved[0]!.manual?.map((e) => e.line)).toEqual([
			'example-org/repo: the restore of labels "bug" was waived BY ROOT: a permission wall'
		]);
		// With the broker stopped the line is then in manual.md and out of the queue.
		expect(manualText(h)).toMatch(/- example-org\/repo: the restore of labels "bug" was waived BY ROOT: a permission wall\n$/);
		expect(h.readState().manual).toBeUndefined();
	});

	it("19: a save that is refused leaves neither the change nor the line", async () => {
		const h = harness({ chains: [walked()] });
		const r = root(h, {
			afterRead: () => {
				// The broker writes between the command's read and its save.
				const state = h.readState();
				writeScrubFile(h.statePath, { ...state, cooldownUntilMs: 5 }, OWNER);
			}
		});
		await expect(r.run("waive", ["example-org/repo", "labels", "bug", "--reason", "a permission wall"])).rejects.toThrow();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.phase).toBe("walked");
		expect(h.readState().manual).toBeUndefined();
		expect(manualText(h)).toBe("");
	});

	it("19: a daemon write that is refused takes only its own lines with it", async () => {
		const h = harness({ chains: [walked()] });
		h.store.queue("scrub-1 example-org/repo: outside a section, saved at once");
		await h.store.run(() => {
			h.store.queue("scrub-1 example-org/repo: a line for a change that isn't saved");
			const read = h.store.read();
			if (!read.ok) throw new Error("unreadable");
			// A reset landed since the read: the write is refused.
			writeScrubFile(h.statePath, { ...read.state, cooldownUntilMs: 7 }, OWNER);
			expect(() => h.store.write(read.state)).toThrow(/changed since it was last read/);
		});
		expect(queued(h)).toEqual(["scrub-1 example-org/repo: outside a section, saved at once"]);
	});

	// A folder the user can't write to makes the write fail on the disk; root ignores the mode, so the check can't run there.
	it.skipIf(process.getuid?.() === 0)("19: a write that fails on the disk takes only its own lines with it", async () => {
		const h = harness({ chains: [walked()] });
		h.store.queue("scrub-1 example-org/repo: outside a section, saved at once");
		const dir = dirname(h.statePath);
		await h.store.run(() => {
			h.store.queue("scrub-1 example-org/repo: a line for a change that can't be saved");
			const read = h.store.read();
			if (!read.ok) throw new Error("unreadable");
			chmodSync(dir, 0o500);
			try {
				expect(() => h.store.write({ ...read.state, cooldownUntilMs: 8 })).toThrow(/could not be saved/);
			} finally {
				chmodSync(dir, 0o700);
			}
		});
		expect(queued(h)).toEqual(["scrub-1 example-org/repo: outside a section, saved at once"]);
	});

	it("19: a line queued in a section is saved with that section's state write, in one write", async () => {
		const h = harness({ chains: [walked()] });
		const write = vi.spyOn(h.store, "write");
		await h.store.run(() => {
			const read = h.store.read();
			if (!read.ok) throw new Error("unreadable");
			h.store.queue("scrub-1 example-org/repo: with the change");
			h.store.write({ ...read.state, cooldownUntilMs: 9 });
		});
		expect(write).toHaveBeenCalledTimes(1);
		expect(h.readState().cooldownUntilMs).toBe(9);
		expect(queued(h)).toEqual(["scrub-1 example-org/repo: with the change"]);
	});

	it("19: a daemon action saves its line with its change: the waive and its line are in the file before anything is appended", async () => {
		const h = harness({
			chains: [walked({ agent: "repo", restoreFailures: { labels: [{ item: "bug", status: 404 }] } })]
		});
		mkdirSync(manualPath(h)); // nothing can be appended
		await h.call({ action: "restore_waive", kind: "labels", item: "bug", reason: "the label is gone", scrubToken: "tok-1" });
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.phase).toBe("restored");
		expect(queued(h)).toEqual(['scrub-1 example-org/repo: the restore of labels "bug" was waived: the label is gone']);
	});
});

describe("the queue is appended, and a failure repeats it only after a wait (#384)", () => {
	it("20: the append works and the removal keeps failing: ten flushes append one line, a restart at most one more", async () => {
		const h = harness({ chains: [walked()] });
		h.store.queue("scrub-1 example-org/repo: once");
		expect(queued(h)).toHaveLength(1);
		const realWrite = h.store.write.bind(h.store);
		h.store.write = () => {
			throw new Error("the disk is full");
		};
		for (let i = 0; i < 10; i++) await h.store.flush();
		h.store.write = realWrite;
		expect(manualText(h).match(/once/g)).toHaveLength(1);
		expect(errors.join("\n")).toMatch(/disk is full/);
		// After a restart the line may be appended once more, then it's gone from the queue.
		const again = new ScrubStore(h.statePath, () => h.clock.t, 0);
		await again.flush();
		await again.flush();
		expect(manualText(h).match(/once/g)!.length).toBeLessThanOrEqual(2);
		expect(queued(h)).toEqual([]);
	});

	it("21: a failed append keeps the line, and a cut-off last line gets its newline first", async () => {
		const h = harness({ chains: [walked()] });
		mkdirSync(manualPath(h)); // manual.md can't be appended to
		h.store.queue("scrub-1 example-org/repo: kept");
		await h.store.flush();
		expect(errors).toHaveLength(1);
		expect(queued(h)).toEqual(["scrub-1 example-org/repo: kept"]);
		rmSync(manualPath(h), { recursive: true });
		writeFileSync(manualPath(h), "- cut off");
		later(h, 2);
		await h.store.flush();
		expect(manualText(h)).toBe("- cut off\n- scrub-1 example-org/repo: kept\n");
		expect(queued(h)).toEqual([]);
	});
});

describe("the daemon's actions (#384)", () => {
	const waivable = () => walked({ agent: "repo", restoreFailures: { labels: [{ item: "bug", status: 404 }] } });
	const waive = (h: Harness) =>
		h.call({ action: "restore_waive", kind: "labels", item: "bug", reason: "the label is gone", scrubToken: "tok-1" });

	it("22: with every write working the action's line is in the file and the queue is empty when it ends", async () => {
		const h = harness({ chains: [waivable()] });
		await waive(h);
		expect(manualText(h)).toMatch(/- scrub-1 example-org\/repo: the restore of labels "bug" was waived: the label is gone\n$/);
		expect(queued(h)).toEqual([]);
	});

	it("22: an append that fails never turns a finished action into an error, and the line is written once manual.md can be", async () => {
		const h = harness({ chains: [waivable()] });
		mkdirSync(manualPath(h));
		await expect(waive(h)).resolves.toBeTruthy();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.phase).toBe("restored");
		expect(errors.join("\n")).toMatch(/the manual entry could not be written/);
		expect(queued(h)).toHaveLength(1);
		rmSync(manualPath(h), { recursive: true });
		later(h, 2);
		await h.store.flush();
		expect(manualText(h).match(/was waived: the label is gone/g)).toHaveLength(1);
		expect(queued(h)).toEqual([]);
	});

	it("22: when the state write and the append both fail the line is kept and reported, then written", async () => {
		const h = harness({ chains: [waivable()] });
		mkdirSync(manualPath(h));
		const realWrite = h.store.write.bind(h.store);
		h.store.write = () => {
			throw new Error("the disk is full");
		};
		expect(() => h.store.queue("scrub-1 example-org/repo: kept through a full disk")).not.toThrow();
		h.store.write = realWrite;
		expect(errors.join("\n")).toMatch(/kept through a full disk/); // the text is reported
		rmSync(manualPath(h), { recursive: true });
		await h.store.flush();
		expect(manualText(h).match(/kept through a full disk/g)).toHaveLength(1);
		expect(queued(h)).toEqual([]);
	});

	it("22: a line queued outside a section is on disk at once, before any append", () => {
		const h = harness({ chains: [waivable()] });
		mkdirSync(manualPath(h));
		h.store.queue("scrub-1 example-org/repo: mid-action");
		expect(queued(h)).toEqual(["scrub-1 example-org/repo: mid-action"]);
	});
});

describe("root commands (#384)", () => {
	it("24: with the broker stopped the line is in manual.md when the command ends", async () => {
		const h = harness({ chains: [walked()] });
		const r = root(h);
		await expect(r.run("retire", ["example-org/repo"])).resolves.toBe(0);
		expect(manualText(h)).toMatch(/example-org\/repo: the chain was retired by root/);
		expect(queued(h)).toEqual([]);
	});

	it("24: with manual.md unwritable the command still succeeds, says so, and the broker writes the line later", async () => {
		const h = harness({ chains: [walked()] });
		mkdirSync(manualPath(h));
		const r = root(h);
		await expect(r.run("retire", ["example-org/repo"])).resolves.toBe(0);
		expect(r.err.join("\n")).toMatch(/the change was saved but its line could not be added to .*manual\.md/);
		expect(r.err.join("\n")).toMatch(/[Tt]he broker adds it later/);
		expect(r.err.join("\n")).toMatch(/- example-org\/repo: the chain was retired by root/);
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.phase).toBe("aborted");
		expect(queued(h)).toHaveLength(1);
		rmSync(manualPath(h), { recursive: true });
		errors = [];
		const store = new ScrubStore(h.statePath, () => h.clock.t, 0);
		await store.flush();
		expect(errors).toEqual([]);
		expect(manualText(h)).toMatch(/- example-org\/repo: the chain was retired by root/);
		expect(queued(h)).toEqual([]);
	});

	it("19: a broker save between root's read and its removal of the lines is never replaced", async () => {
		const h = harness({ chains: [walked()] });
		let reads = 0;
		const r = root(h, {
			afterRead: () => {
				// The command reads once to change, once to remove the lines it appended: the broker saves after the second.
				reads++;
				if (reads === 2) writeScrubFile(h.statePath, { ...h.readState(), cooldownUntilMs: 77 }, OWNER);
			}
		});
		await expect(r.run("retire", ["example-org/repo"])).resolves.toBe(0);
		expect(h.readState().cooldownUntilMs).toBe(77);
		expect(manualText(h)).toMatch(/the chain was retired by root/);
	});

	it("21: root's append also starts a new line after a cut-off one", async () => {
		const h = harness({ chains: [walked()] });
		writeFileSync(manualPath(h), "- cut off");
		const r = root(h);
		await expect(r.run("retire", ["example-org/repo"])).resolves.toBe(0);
		expect(manualText(h)).toMatch(/^- cut off\n- example-org\/repo: the chain was retired by root/);
	});

	it("25: reset and import carry the queue over", async () => {
		const h = harness({ chains: [walked()] });
		h.store.queue("scrub-1 example-org/repo: waiting");
		const r = root(h);
		await expect(r.run("reset", [])).resolves.toBe(0);
		expect(queued(h)).toEqual(["scrub-1 example-org/repo: waiting"]);

		const other = join(dirname(h.statePath), "copy.json");
		const base = h.readState();
		writeScrubFile(other, { ...base, manual: [{ id: "x1", line: "from the copy" }] }, OWNER);
		await expect(r.run("import", [other])).resolves.toBe(0);
		expect(queued(h).sort()).toEqual(["from the copy", "scrub-1 example-org/repo: waiting"]);
	});

	it("25: a malformed queue rejects the file", () => {
		const base = JSON.parse(JSON.stringify(harness({ chains: [] }).readState())) as Record<string, unknown>;
		expect(parseScrubState({ ...base, manual: [{ id: "a", line: "ok" }] })?.manual).toEqual([{ id: "a", line: "ok" }]);
		expect(parseScrubState({ ...base, manual: "x" })).toBeUndefined();
		expect(parseScrubState({ ...base, manual: [{ id: "", line: "x" }] })).toBeUndefined();
		expect(parseScrubState({ ...base, manual: [{ id: "a" }] })).toBeUndefined();
		expect(parseScrubState({ ...base, manual: [] })?.manual).toBeUndefined();
	});
});

describe("the file is only appended to, and a line is always whole in it (#384)", () => {
	const LINE = "scrub-1 example-org/repo: a line that is longer than three bytes";

	it("31: short writes, three bytes at a time: the line is whole and once, from the broker and from root", async () => {
		const h = harness({ chains: [walked()] });
		fault.chunk = 3;
		h.store.queue(LINE);
		await h.store.flush();
		expect(manualText(h)).toBe(`- ${LINE}\n`);
		expect(queued(h)).toEqual([]);
		const r = root(h);
		await expect(r.run("retire", ["example-org/repo"])).resolves.toBe(0);
		expect(manualText(h)).toMatch(/\n- example-org\/repo: the chain was retired by root.*\n$/);
		expect(manualText(h).match(/a line that is longer/g)).toHaveLength(1);
		expect(queued(h)).toEqual([]);
	});

	it("32: a short write with root's line in between: both lines are in the file whole", async () => {
		const h = harness({ chains: [walked()] });
		h.store.queue(LINE);
		fault.chunk = 3;
		fault.between = () => appendFileSync(manualPath(h), "- root's line\n");
		await h.store.flush();
		// The rest of the broker's line landed after root's: the read-back refuses it, and it stays queued.
		expect(queued(h)).toEqual([LINE]);
		fault.chunk = 0;
		later(h, 2);
		await h.store.flush();
		expect(manualText(h)).toContain("- root's line\n");
		expect(manualText(h)).toContain(`\n- ${LINE}\n`);
		expect(queued(h)).toEqual([]);
	});

	it("33: a sync that keeps failing, one flush a minute for an hour: at most six copies, and the queue empties once it works", async () => {
		const h = harness({ chains: [walked()] });
		h.store.queue(LINE);
		fault.failSync = true;
		for (let i = 0; i < 60; i++) {
			await h.store.flush();
			later(h, 1);
		}
		const copies = manualText(h).match(/a line that is longer/g)?.length ?? 0;
		expect(copies).toBeGreaterThanOrEqual(1);
		expect(copies).toBeLessThanOrEqual(6);
		expect(queued(h)).toEqual([LINE]);
		fault.failSync = false;
		later(h, 120);
		await h.store.flush();
		expect(queued(h)).toEqual([]);
	});

	it("34: a root save during a flush stands: the flush reads again before it saves", async () => {
		const h = harness({ chains: [walked()] });
		h.store.queue(LINE);
		fault.chunk = 1000;
		fault.between = () => writeScrubFile(h.statePath, { ...h.readState(), cooldownUntilMs: 55 }, OWNER);
		// A refused write inside the flush would reject it; that is the fault, so it is an assertion.
		expect(
			await h.store.flush().then(
				() => "ok",
				(err: unknown) => String(err)
			)
		).toBe("ok");
		expect(h.readState().cooldownUntilMs).toBe(55);
		expect(queued(h)).toEqual([]);
		expect(manualText(h)).toBe(`- ${LINE}\n`);
	});

	it("34: the same with a line that only waits in memory", async () => {
		const h = harness({ chains: [walked()] });
		vi.spyOn(h.store, "write").mockImplementationOnce(() => {
			throw new Error("the disk is full");
		});
		h.store.queue(LINE);
		expect(queued(h)).toEqual([]);
		fault.chunk = 1000;
		fault.between = () => writeScrubFile(h.statePath, { ...h.readState(), cooldownUntilMs: 56 }, OWNER);
		// A refused write inside the flush would reject it; that is the fault, so it is an assertion.
		expect(
			await h.store.flush().then(
				() => "ok",
				(err: unknown) => String(err)
			)
		).toBe("ok");
		expect(h.readState().cooldownUntilMs).toBe(56);
		expect(manualText(h)).toBe(`- ${LINE}\n`);
	});

	it("35: a section that throws drops its line and logs the text; the lines of an earlier write of it stay", async () => {
		const h = harness({ chains: [walked()] });
		await expect(
			h.store.run(() => {
				const read = h.store.read();
				if (!read.ok) throw new Error("unreadable");
				h.store.queue("scrub-1 example-org/repo: saved with the first write");
				h.store.write({ ...read.state, cooldownUntilMs: 3 });
				h.store.queue("scrub-1 example-org/repo: for a change that never lands");
				throw new Error("the action failed");
			})
		).rejects.toThrow(/the action failed/);
		expect(queued(h)).toEqual(["scrub-1 example-org/repo: saved with the first write"]);
		expect(errors.join("\n")).toMatch(/for a change that never lands/);
		await h.store.flush();
		expect(manualText(h)).not.toMatch(/never lands/);
	});

	it("35: a section that ends without a write saves its line; a refused save is logged and the next flush writes it", async () => {
		const h = harness({ chains: [walked()] });
		await h.store.run(() => h.store.queue("scrub-1 example-org/repo: no change of its own"));
		expect(queued(h)).toEqual(["scrub-1 example-org/repo: no change of its own"]);
		const spy = vi.spyOn(h.store, "write").mockImplementationOnce(() => {
			throw new Error("the disk is full");
		});
		await h.store.run(() => h.store.queue("scrub-1 example-org/repo: refused once"));
		spy.mockRestore();
		expect(errors.join("\n")).toMatch(/refused once/);
		await h.store.flush();
		expect(manualText(h)).toMatch(/no change of its own/);
		expect(manualText(h)).toMatch(/refused once/);
		expect(queued(h)).toEqual([]);
	});

	it("38: a line with a lone surrogate is appended once, not on every retry", async () => {
		const h = harness({ chains: [walked()] });
		h.store.queue("scrub-1 example-org/repo: the restore was waived: half an emoji \ud800 in the reason");
		await h.store.flush();
		later(h, 2);
		await h.store.flush();
		expect(manualText(h).match(/half an emoji/g)).toHaveLength(1);
		expect(queued(h)).toEqual([]);
	});

	it("39: a refused write logs the lines it drops", async () => {
		const h = harness({ chains: [walked()] });
		await h.store.run(() => {
			const read = h.store.read();
			if (!read.ok) throw new Error("unreadable");
			h.store.queue("scrub-1 example-org/repo: dropped with a refused write");
			writeScrubFile(h.statePath, { ...read.state, cooldownUntilMs: 7 }, OWNER);
			expect(() => h.store.write(read.state)).toThrow(/changed since it was last read/);
		});
		expect(errors.join("\n")).toMatch(/dropped with a refused write/);
		expect(queued(h)).toEqual([]);
	});

	it("37: a FIFO at manual.md is refused for root's append too, without blocking", () => {
		const h = harness({ chains: [walked()] });
		execFileSync("mkfifo", [manualPath(h)]);
		const scrub = pathToFileURL(join(process.cwd(), "src", "append-owned.ts")).href;
		const code = `let m; try { m = await import(${JSON.stringify(scrub)}); } catch { console.error("import failed"); process.exit(4); } try { m.appendManualLine(${JSON.stringify(h.statePath)}, ["x"]); } catch (e) { console.error(e.code ?? e.message); process.exit(3); }`;
		const res = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
			encoding: "utf8",
			timeout: 15000,
			killSignal: "SIGKILL"
		});
		expect(res.error).toBeUndefined();
		expect(res.signal).toBeNull();
		expect(res.status, res.stderr).toBe(3);
	});
});

describe("a line goes out in the same write as its change (#384)", () => {
	it("19: the delete reserve saves the provenance line with the reservation", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: { acknowledgedAt: iso(T0), packages: ["@example/pkg"] } })] });
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
		const realWrite = h.store.write.bind(h.store);
		const first: string[][] = [];
		h.store.write = (state, lines) => {
			realWrite(state, lines);
			// The first write that carries the reservation must be the one the line is in.
			if (state.reservation !== null && first.length === 0) first.push(queued(h));
		};
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		expect(first).toHaveLength(1);
		expect(first[0]!.join("\n")).toMatch(/the repo has npm provenance/);
		expect(manualText(h)).toMatch(/the repo has npm provenance — check the npm Trusted Publisher registration by hand/);
		expect(queued(h)).toEqual([]);
	});

	it("19: a refused reserve write takes the provenance line with it", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: { acknowledgedAt: iso(T0), packages: ["@example/pkg"] } })] });
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
		const realWrite = h.store.write.bind(h.store);
		h.store.write = (state, lines) => {
			if (state.reservation !== null) throw new Error("the disk is full");
			realWrite(state, lines);
		};
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/disk is full/);
		expect(manualText(h)).not.toMatch(/Trusted Publisher/);
		expect(queued(h)).toEqual([]);
	});
});

describe("settings_restore failures reach manual.md (#384)", () => {
	// Labels are not an access-granting kind, so no onboarding run is needed.
	const withLabel = (restoreFailures: Record<string, Array<{ item: string; status: number }>> = {}) => {
		const c = restoreChain();
		return { ...c, restoreFailures, snapshot: c.snapshot && { ...c.snapshot, kinds: { ...c.snapshot.kinds, labels: [{ name: "bug" }] } } };
	};
	// Variables are an access-granting kind: the restore waits for a concluded onboarding run, which the harness's runState reports as success.
	const onboarded = <T extends object>(c: T): T => ({
		...c,
		onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) }
	});
	const failing = (status: number) => async () => {
		throw Object.assign(new Error("failed"), { status, response: { status } });
	};

	it("22: halfway through, an item that failed with a 422 is in manual.md before the 429 comes back", async () => {
		const h = restoreHarness(scrubFixture([onboarded(withLabel())]), {
			createLabel: vi.fn(failing(422)),
			defaultBranch: vi.fn(failing(429))
		});
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["labels", "default_branch"] }))).rejects.toThrow(/failed/);
		expect(h.manual()).toMatch(/the restore of labels "bug" failed with 422 — waivable with restore_waive/);
		expect(h.readState().manual).toBeUndefined();
	});

	it('22b: an item without an HTTP status from GitHub (status 500 without a response) says so, not "failed with 500"', async () => {
		const error = await noAnswer();
		const silent = async () => {
			throw error;
		};
		const h = restoreHarness(scrubFixture([onboarded(withLabel())]), { createLabel: vi.fn(silent) });
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }))).resolves.toMatchObject({
			failed: { labels: [{ item: "bug", status: 0 }] }
		});
		expect(h.manual()).toMatch(/the restore of labels "bug" failed without an HTTP status from GitHub — retry settings_restore/);
		expect(h.manual()).not.toMatch(/failed with 500/);
	});

	it('22c: an item with a real 500 answer keeps "failed with 500"', async () => {
		const error = await realError(answerWith(500));
		const real = async () => {
			throw error;
		};
		const h = restoreHarness(scrubFixture([onboarded(withLabel())]), { createLabel: vi.fn(real) });
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }))).resolves.toMatchObject({
			failed: { labels: [{ item: "bug", status: 500 }] }
		});
		expect(h.manual()).toMatch(/the restore of labels "bug" failed with 500 — waivable with restore_waive/);
	});

	it("36: a refused save of the failure, then the retry: the line is in manual.md", async () => {
		const h = restoreHarness(
			// The chain already holds a failure list for labels, the array a shared copy would grow.
			scrubFixture([withLabel({ labels: [{ item: "old", status: 404 }] })]),
			{ createLabel: vi.fn(failing(422)) }
		);
		const realWrite = h.store.write.bind(h.store);
		let armed = true;
		h.store.write = (state, lines) => {
			if (armed && (state.scrubs["scrub-1"]?.chains[0]?.restoreFailures.labels ?? []).some((f) => f.item === "bug")) {
				armed = false;
				throw new Error("the disk is full");
			}
			realWrite(state, lines);
		};
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }))).rejects.toThrow(/disk is full/);
		expect(armed).toBe(false);
		await h.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }));
		expect(h.manual()).toMatch(/the restore of labels "bug" failed with 422 — waivable with restore_waive/);
	});
});
