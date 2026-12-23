/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-lock-clear.test.vitest.mts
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
 * `scrub lock-clear` and the lock checks of the draws (#384, step 1): the command clears
 * the state and then deletes the marker by its sha, with or without a state file; every
 * refusal at a draw or an open names the command that clears the lock.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lockClearCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import type { HoldingMarker } from "../src/core/verbs/scrub/holding-lock.ts";
import { harness as batchHarness, cleanHarnessDirs, grantFixture, READ_SET, T0 as BATCH_T0 } from "./scrub-batch-harness.mjs";

const ROOT = join(process.cwd(), "tmp", `scrub-lock-clear-tests-${process.pid}`);
mkdirSync(ROOT, { recursive: true });
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
	cleanHarnessDirs();
});

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();
let n = 0;

const chain = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	oldId: 11,
	oldName: "example-org/repo",
	newId: null,
	maxNumber: 7,
	agent: "repo",
	phase: "moved-out",
	nextNumber: 1,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [],
	snapshot: null,
	destructionSet: READ_SET(),
	npmAck: null,
	delete: { attempted: null, confirmed: null },
	create: { attempted: null, confirmed: null },
	movedOut: {},
	rebuilt: {},
	placeholders: [],
	restoreKinds: {},
	stepsAccepted: [],
	...over
});

const stateOf = (holds: boolean, chains: Array<Record<string, unknown>> = [chain({ phase: "finished" })], token = "tok-1"): ScrubState =>
	({
		...emptyScrubState(T0),
		scrubs: {
			"scrub-1": {
				scrubId: "scrub-1",
				tokenHash: hashToken(token),
				holdingLock: holds ? { scrubId: "scrub-1", acquiredAt: iso(T0), user: "agent-a" } : null,
				chains
			}
		}
	}) as never;

/** A marker that behaves like GitHub's: its sha comes from its content, and a delete with another sha fails. */
function fakeMarker(content: HoldingMarker | undefined) {
	const box = { content, version: 1 };
	const sha = (): string => `sha-${box.version}`;
	return {
		box,
		read: vi.fn(async () => (box.content ? { sha: sha(), content: box.content } : undefined)),
		del: vi.fn(async (given: string) => {
			if (given !== sha()) throw Object.assign(new Error("409 the sha does not match"), { status: 409 });
			box.content = undefined;
		})
	};
}

function setup(state: ScrubState | undefined, marker: HoldingMarker | undefined, issues = 0) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	if (state) writeScrubFile(statePath, state, OWNER);
	const m = fakeMarker(marker);
	const logs: string[] = [];
	const errs: string[] = [];
	const writes: ScrubState[] = [];
	const deps = {
		log: (line: string) => logs.push(line),
		error: (line: string) => errs.push(line),
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, s: ScrubState, expected: string) => {
			writes.push(s);
			writeScrubFile(path, s, OWNER, { expected });
		},
		rename: (from: string, to: string) => renameSync(from, to),
		readArchive: () => {
			throw new Error("not used");
		},
		holdingIssueCount: vi.fn(async () => issues),
		holdingMarkerRead: m.read,
		holdingMarkerWrite: async () => {
			throw new Error("lock-clear never writes a marker");
		},
		holdingMarkerDelete: m.del,
		audit: () => {},
		identity: async () => undefined
	} satisfies ScrubDeps;
	const config = { otp: { statePath: join(dir, "otp-state.json") } } as never;
	const run = (id = "scrub-1") => lockClearCommand([id], config, deps);
	return { dir, statePath, m, deps, logs, errs, writes, run, read: () => readScrubFile(statePath).state };
}

const marker = (over: Partial<HoldingMarker> = {}): HoldingMarker => ({
	scrubId: "scrub-1",
	tokenHash: hashToken("tok-1"),
	user: "agent-a",
	acquiredAt: iso(T0),
	chains: [{ repo: "example-org/repo", phase: "moved-out", id: 11 }],
	...over
});

describe("lock-clear (#384)", () => {
	it("1: with the state file missing it deletes the marker by its sha and creates no state file; one issue in holding refuses", async () => {
		const h = setup(undefined, marker());
		await expect(h.run()).resolves.toBe(0);
		expect(h.m.del).toHaveBeenCalledWith("sha-1");
		expect(h.m.box.content).toBeUndefined();
		expect(existsSync(h.statePath)).toBe(false);
		expect(h.writes).toEqual([]);

		const busy = setup(undefined, marker(), 1);
		await expect(busy.run()).rejects.toThrow(/at least 1 issue/);
		expect(busy.m.del).not.toHaveBeenCalled();
		expect(busy.m.box.content).toBeDefined();
	});

	it("2: an unknown scrub or an already cleared lock still deletes its marker; another scrub's marker is refused and named", async () => {
		const unknown = setup(stateOf(false), marker({ scrubId: "ghost", tokenHash: hashToken("ghost-token") }));
		await expect(unknown.run("ghost")).resolves.toBe(0);
		expect(unknown.m.box.content).toBeUndefined();
		expect(unknown.logs.join("\n")).toMatch(/does not hold this lock.*user agent-a.*example-org\/repo \(moved-out\).*no other broker/s);

		const cleared = setup(stateOf(false), marker());
		await expect(cleared.run()).resolves.toBe(0);
		expect(cleared.m.box.content).toBeUndefined();

		const other = setup(stateOf(false), marker({ scrubId: "scrub-9", tokenHash: hashToken("other") }));
		await expect(other.run()).rejects.toThrow(/scrub scrub-1 holds no lock on holding.*marker on holding is of scrub scrub-9/);
		expect(other.m.del).not.toHaveBeenCalled();
		const unknownOther = setup(stateOf(false), marker({ scrubId: "scrub-9", tokenHash: hashToken("other") }));
		await expect(unknownOther.run("nobody")).rejects.toThrow(/no scrub "nobody" in the scrub store.*scrub-9/);
		const bare = setup(stateOf(false), undefined);
		await expect(bare.run()).rejects.toThrow(/scrub scrub-1 holds no lock on holding$/);
	});

	it("3: a delete that fails leaves the lock cleared and the marker there, exit 1; the same command deletes it next time", async () => {
		const h = setup(stateOf(true), marker());
		h.m.del.mockRejectedValueOnce(Object.assign(new Error("502 bad gateway"), { status: 502 }));
		await expect(h.run()).resolves.toBe(1);
		expect(h.read().scrubs["scrub-1"]!.holdingLock).toBeNull();
		expect(h.m.box.content).toBeDefined();
		expect(h.errs.join("\n")).toMatch(
			/lock is cleared in the state, but the SCRUB-LOCK\.json marker on holding is still there.*502 bad gateway.*again/
		);
		await expect(h.run()).resolves.toBe(0);
		expect(h.m.box.content).toBeUndefined();

		// A marker that changed between the read and the delete: the sha no longer matches.
		const raced = setup(stateOf(true), marker());
		raced.m.read.mockImplementationOnce(async () => {
			const found = { sha: `sha-${raced.m.box.version}`, content: raced.m.box.content! };
			raced.m.box.version += 1;
			return found;
		});
		await expect(raced.run()).resolves.toBe(1);
		expect(raced.errs.join("\n")).toMatch(/409/);
		expect(raced.m.box.content).toBeDefined();
		expect(raced.read().scrubs["scrub-1"]!.holdingLock).toBeNull();
		await expect(raced.run()).resolves.toBe(0);
		expect(raced.m.box.content).toBeUndefined();
	});

	it("3: a 404 on the delete means the broker deleted the marker itself: exit 0", async () => {
		const h = setup(stateOf(true), marker());
		h.m.del.mockRejectedValueOnce(Object.assign(new Error("404 not found"), { status: 404 }));
		await expect(h.run()).resolves.toBe(0);
		expect(h.errs).toEqual([]);
		expect(h.read().scrubs["scrub-1"]!.holdingLock).toBeNull();
	});

	it("4: the state holds the lock but the marker carries another token: the state is cleared, the marker stays, and that is said", async () => {
		const h = setup(stateOf(true), marker({ tokenHash: hashToken("another-broker") }));
		await expect(h.run()).resolves.toBe(0);
		expect(h.read().scrubs["scrub-1"]!.holdingLock).toBeNull();
		expect(h.m.del).not.toHaveBeenCalled();
		expect(h.m.box.content).toBeDefined();
		expect(h.logs.join("\n")).toMatch(/another token than scrub scrub-1.*left alone/s);
	});

	it("5: a transfer that records itself during the issue count refuses the save and the marker stays", async () => {
		const h = setup(stateOf(true), marker());
		h.deps.holdingIssueCount.mockImplementationOnce(async () => {
			// The broker writes its record before it moves an issue.
			const moved = chain({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } });
			writeScrubFile(h.statePath, stateOf(true, [moved]), OWNER);
			return 0;
		});
		await expect(h.run()).rejects.toThrow(/changed while this command ran/);
		expect(h.m.del).not.toHaveBeenCalled();
		expect(h.m.box.content).toBeDefined();
		expect(h.read().scrubs["scrub-1"]!.holdingLock).not.toBeNull();
	});

	it("an unreadable marker refuses and names the file; a corrupt state file refuses", async () => {
		const h = setup(stateOf(true), marker());
		h.m.read.mockRejectedValueOnce(new Error("SCRUB-LOCK.json on the holding repo is not JSON"));
		await expect(h.run()).rejects.toThrow(/SCRUB-LOCK\.json marker on the holding repo could not be read.*nothing was changed/);
		expect(h.read().scrubs["scrub-1"]!.holdingLock).not.toBeNull();
		const bad = setup(stateOf(true), marker());
		writeFileSync(bad.statePath, "{ not json");
		await expect(bad.run()).rejects.toThrow(/no readable scrub state/);
		expect(readFileSync(bad.statePath, "utf8")).toBe("{ not json");
	});
});

const BASE = { session: "sess-1", scrubToken: "tok-1" };

/** An open grant of scrub-1 whose scrub holds no lock yet, with scrub-2 beside it. */
function drawHarness(second: { holds: boolean }, withGrant = true) {
	const h = batchHarness({
		chains: [],
		secondScrub: true,
		grants: !withGrant
			? []
			: [
					grantFixture({
						step: "open",
						items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), budgets: { transfersOut: 1 } }]
					})
				]
	});
	const state = h.readState();
	const scrubs = { ...state.scrubs };
	scrubs["scrub-1"] = { ...scrubs["scrub-1"]!, holdingLock: null };
	scrubs["scrub-2"] = {
		...scrubs["scrub-2"]!,
		chains: [],
		holdingLock: second.holds ? { scrubId: "scrub-2", acquiredAt: iso(BATCH_T0) } : null
	};
	h.store.write({ ...state, scrubs });
	const draw = () => h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...BASE });
	return { h, draw };
}

describe("every refusal of a draw names lock-clear (#384)", () => {
	it("6: another scrub's lock in the state", async () => {
		const { draw } = drawHarness({ holds: true });
		await expect(draw()).rejects.toThrow(
			/another scrub \(scrub-2\) holds the holding lock — clear it with: sudo gh-broker scrub lock-clear scrub-2/
		);
	});

	it("6: the same refusal at the compare-and-set, when the lock appeared during the reads", async () => {
		const { h, draw } = drawHarness({ holds: false });
		(h.github.maxIssueNumber as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			const state = h.readState();
			const two = state.scrubs["scrub-2"]!;
			h.store.write({
				...state,
				scrubs: { ...state.scrubs, "scrub-2": { ...two, holdingLock: { scrubId: "scrub-2", acquiredAt: iso(BATCH_T0) } } }
			});
			return 7;
		});
		await expect(draw()).rejects.toThrow(
			/another scrub \(scrub-2\) holds the holding lock — clear it with: sudo gh-broker scrub lock-clear scrub-2/
		);
	});

	it("6: a marker without a token hash is refused", async () => {
		const { h, draw } = drawHarness({ holds: false });
		(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockResolvedValue({
			sha: "m1",
			content: { scrubId: "old", acquiredAt: iso(BATCH_T0) }
		});
		await expect(draw()).rejects.toThrow(/without a token hash \(scrub old\) cannot be verified.*lock-clear old/);
		expect(h.github.writeHoldingMarker).not.toHaveBeenCalled();
	});

	it("6: another scrub's marker is refused and named", async () => {
		const { h, draw } = drawHarness({ holds: false });
		(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockResolvedValue({
			sha: "m1",
			content: { scrubId: "elsewhere", tokenHash: hashToken("elsewhere-token"), acquiredAt: iso(BATCH_T0) }
		});
		await expect(draw()).rejects.toThrow(
			/another scrub \(elsewhere\) holds the holding lock — clear it with: sudo gh-broker scrub lock-clear elsewhere/
		);
	});

	it("6: our own leftover marker of a scrub that no longer holds the lock says so", async () => {
		const { h, draw } = drawHarness({ holds: false });
		(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockResolvedValue({
			sha: "m1",
			content: { scrubId: "scrub-2", tokenHash: hashToken("tok-2"), acquiredAt: iso(BATCH_T0) }
		});
		await expect(draw()).rejects.toThrow(
			/the marker of scrub scrub-2, which no longer holds the lock, is still there — clear it with: sudo gh-broker scrub lock-clear scrub-2/
		);
	});

	it("6: session_open names the command for a marker without a hash and for our own leftover", async () => {
		for (const [content, pattern] of [
			[{ scrubId: "old", acquiredAt: iso(BATCH_T0) }, /without a token hash \(scrub old\).*lock-clear old/],
			[
				{ scrubId: "scrub-2", tokenHash: hashToken("tok-2"), acquiredAt: iso(BATCH_T0) },
				/marker of scrub scrub-2, which no longer holds the lock.*lock-clear scrub-2/
			]
		] as const) {
			const { h } = drawHarness({ holds: false }, false);
			(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockResolvedValue({ sha: "m1", content });
			await h.call({
				action: "reserve",
				kind: "open",
				owner: "example-org",
				repo: "repo",
				scrubId: "scrub-1",
				budgets: { transfersOut: 10 },
				...BASE
			});
			const reservationId = h.readState().reservation!.id;
			await expect(h.call({ action: "session_open", reservationId, otp: "123456", ...BASE })).rejects.toThrow(pattern);
		}
	});
});
