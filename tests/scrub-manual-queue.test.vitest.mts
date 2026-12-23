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
 * saved with the change, appended and synced, then removed, and never lost or repeated without end.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scrubCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { parseScrubState } from "../src/scrub/types.ts";
import type { ScrubState } from "../src/scrub/types.ts";
import { harness, cleanHarnessDirs, chainFixture, iso, T0 } from "./scrub-batch-harness.mjs";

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
});
afterAll(() => {
	cleanHarnessDirs();
});

type Harness = ReturnType<typeof harness>;
const manualPath = (h: Harness): string => join(dirname(h.statePath), "manual.md");
const manualText = (h: Harness): string => (existsSync(manualPath(h)) ? readFileSync(manualPath(h), "utf8") : "");
const queued = (h: Harness): string[] => (h.readState().manual ?? []).map((e) => e.line);
const failedTo = (): { seen: unknown[]; fn: (err: unknown) => void } => {
	const seen: unknown[] = [];
	return { seen, fn: (err) => seen.push(err) };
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
		const noop = (): void => {};
		h.store.queue("scrub-1 example-org/repo: outside a section, saved at once", noop);
		await h.store.run(() => {
			h.store.queue("scrub-1 example-org/repo: a line for a change that isn't saved", noop);
			const read = h.store.read();
			if (!read.ok) throw new Error("unreadable");
			// A reset landed since the read: the write is refused.
			writeScrubFile(h.statePath, { ...read.state, cooldownUntilMs: 7 }, OWNER);
			expect(() => h.store.write(read.state)).toThrow(/changed since it was last read/);
		});
		expect(queued(h)).toEqual(["scrub-1 example-org/repo: outside a section, saved at once"]);
	});

	it("19: a line queued in a section is saved with that section's state write, in one write", async () => {
		const h = harness({ chains: [walked()] });
		const write = vi.spyOn(h.store, "write");
		await h.store.run(() => {
			const read = h.store.read();
			if (!read.ok) throw new Error("unreadable");
			h.store.queue("scrub-1 example-org/repo: with the change", () => {});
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

describe("the queue is appended once, however the state write fares (#384)", () => {
	it("20: the append works and the removal keeps failing: ten flushes append one line, a restart at most one more", async () => {
		const h = harness({ chains: [walked()] });
		h.store.queue("scrub-1 example-org/repo: once", () => {});
		expect(queued(h)).toHaveLength(1);
		const realWrite = h.store.write.bind(h.store);
		h.store.write = () => {
			throw new Error("the disk is full");
		};
		const failed = failedTo();
		for (let i = 0; i < 10; i++) await h.store.flush(failed.fn);
		h.store.write = realWrite;
		expect(manualText(h).match(/once/g)).toHaveLength(1);
		expect(failed.seen.length).toBeGreaterThan(0);
		// After a restart the line may be appended once more, then it's gone from the queue.
		const again = new ScrubStore(h.statePath, () => h.clock.t, 0);
		await again.flush(failed.fn);
		await again.flush(failed.fn);
		expect(manualText(h).match(/once/g)!.length).toBeLessThanOrEqual(2);
		expect(queued(h)).toEqual([]);
	});

	it("21: a failed append keeps the line, and a cut-off last line gets its newline first", async () => {
		const h = harness({ chains: [walked()] });
		mkdirSync(manualPath(h)); // manual.md can't be appended to
		h.store.queue("scrub-1 example-org/repo: kept", () => {});
		const failed = failedTo();
		await h.store.flush(failed.fn);
		expect(failed.seen).toHaveLength(1);
		expect(queued(h)).toEqual(["scrub-1 example-org/repo: kept"]);
		rmSync(manualPath(h), { recursive: true });
		writeFileSync(manualPath(h), "- cut off");
		await h.store.flush(failed.fn);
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
		await h.store.flush(() => {});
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
		const failed = failedTo();
		expect(() => h.store.queue("scrub-1 example-org/repo: kept through a full disk", failed.fn)).not.toThrow();
		h.store.write = realWrite;
		expect(failed.seen.map(String).join("\n")).toMatch(/kept through a full disk/); // the text is reported
		rmSync(manualPath(h), { recursive: true });
		await h.store.flush(failed.fn);
		expect(manualText(h).match(/kept through a full disk/g)).toHaveLength(1);
		expect(queued(h)).toEqual([]);
	});

	it("23: a line queued outside a section is on disk at once, before any append", () => {
		const h = harness({ chains: [waivable()] });
		mkdirSync(manualPath(h));
		h.store.queue("scrub-1 example-org/repo: mid-action", () => {});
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
		const failed = failedTo();
		const store = new ScrubStore(h.statePath, () => h.clock.t, 0);
		await store.flush(failed.fn);
		expect(failed.seen).toEqual([]);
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
		h.store.queue("scrub-1 example-org/repo: waiting", () => {});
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
