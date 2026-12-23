/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-waive-marker.test.vitest.mts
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
 * `scrub waive` and the holding marker (#363): the credential is checked before anything is
 * saved, a marker failure after the save says what was and wasn't done, and a rerun brings
 * the marker up to date without recording the waive twice.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import type { HoldingMarker } from "../src/core/verbs/scrub/holding-lock.ts";
import type { ScrubState } from "../src/scrub/types.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-waive-marker-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();
const REPO = "example-org/repo";
const ARGS = [REPO, "labels", "bug", "--reason", "permission wall"];

const chainFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	oldId: 11,
	oldName: REPO,
	newId: 42,
	maxNumber: 7,
	agent: "repo",
	phase: "walked",
	nextNumber: 8,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [],
	snapshot: { takenAt: iso(T0), kinds: { labels: [{ name: "bug", color: "d73a4a" }] }, issueState: {}, orgSecretAccess: {} },
	destructionSet: null,
	npmAck: null,
	delete: { attempted: iso(T0), confirmed: iso(T0) },
	create: { attempted: iso(T0), confirmed: iso(T0) },
	movedOut: {},
	rebuilt: {},
	placeholders: [],
	foreign: [],
	claim: null,
	restoreKinds: {},
	waivedItems: {},
	restoreFailures: { labels: [{ item: "bug", status: 403 }] },
	secretAccess: null,
	onboarding: null,
	dispatches: [],
	settingsDiffAt: null,
	finishedAt: null,
	stepsAccepted: [],
	...over
});

const stateOf = (chain: Record<string, unknown>, lock: boolean = true): ScrubState =>
	({
		version: 1,
		clockFloorMs: T0,
		cooldownUntilMs: 0,
		reservation: null,
		grants: [],
		scrubs: {
			"scrub-1": {
				scrubId: "scrub-1",
				tokenHash: hashToken("tok-1"),
				holdingLock: lock ? { scrubId: "scrub-1", acquiredAt: iso(T0) } : null,
				chains: [chain]
			}
		}
	}) as unknown as ScrubState;

type Marker = { sha: string; content: HoldingMarker } | undefined;

function harness(state: ScrubState, over: Partial<ScrubDeps> = {}) {
	const dir = mkdtempSync(join(ROOT, "case-"));
	const statePath = join(dir, "scrub-state.json");
	writeScrubFile(statePath, state, OWNER);
	const logs: string[] = [];
	const audits: unknown[] = [];
	const writes: Array<{ content: HoldingMarker; sha: string | undefined }> = [];
	const calls = { read: 0 };
	let marker: Marker;
	const h = {
		statePath,
		logs,
		audits,
		writes,
		calls,
		setMarker: (m: Marker) => (marker = m),
		deps: {
			log: (l) => logs.push(l),
			error: (l) => logs.push(`ERR: ${l}`),
			now: () => T0,
			readStore: (p) => readScrubFile(p),
			writeStore: (p, s, expected) => writeScrubFile(p, s, OWNER, { expected }),
			rename: () => {},
			readArchive: () => "",
			holdingIssueCount: async () => 0,
			holdingMarkerRead: async () => {
				calls.read++;
				return marker;
			},
			holdingMarkerWrite: async (content, sha) => {
				writes.push({ content, sha });
				marker = { sha: `sha-${writes.length}`, content };
			},
			audit: (e) => audits.push(e),
			identity: async () => undefined,
			...over
		} as ScrubDeps,
		config: { otp: { statePath: join(dir, "otp-state.json") } },
		chain: () => readScrubFile(statePath).state.scrubs["scrub-1"]!.chains[0]!,
		manual: () => (existsSync(join(dir, "manual.md")) ? readFileSync(join(dir, "manual.md"), "utf8") : "")
	};
	return h;
}

const run = (h: ReturnType<typeof harness>) => scrubCommand("waive", ARGS, h.config, h.deps);
const marker = (phase: string, over: Partial<HoldingMarker> = {}): HoldingMarker => ({
	scrubId: "scrub-1",
	tokenHash: hashToken("tok-1"),
	chains: [{ repo: REPO, phase: phase as never, id: 11 }],
	...over
});
const failing = (status?: number) => async (): Promise<never> => {
	throw Object.assign(new Error("github is down"), status ? { status } : {});
};

describe("scrub waive and the holding marker (#363)", () => {
	it("refuses before saving when the credential can't be read", async () => {
		const h = harness(stateOf(chainFixture()), {
			holdingMarkerRead: async () => {
				throw new Error("secrets: the scrub credential could not be decrypted");
			}
		});
		await expect(run(h)).rejects.toThrow(/refusing before anything was saved.*could not be decrypted.*Nothing was changed/s);
		expect(h.chain().phase).toBe("walked");
		expect(h.chain().waivedItems).toEqual({});
		expect(h.manual()).toBe("");
		expect(h.audits).toHaveLength(0);
	});

	it("says what was saved and what wasn't when the marker read fails after the save", async () => {
		let reads = 0;
		const h = harness(stateOf(chainFixture()), {
			holdingMarkerRead: async () => {
				if (++reads > 1) throw new Error("github is down");
				return undefined;
			}
		});
		await expect(run(h)).rejects.toThrow(
			/waive is saved.*chain is restored.*marker on holding was NOT updated.*github is down.*same command again/s
		);
		expect(h.chain().phase).toBe("restored");
		expect(h.chain().waivedItems.labels).toHaveLength(1);
		expect(h.manual().match(/waived BY ROOT/g)).toHaveLength(1);
		expect(h.audits).toHaveLength(1);
	});

	it("says the same when the marker write fails, and the rerun finishes it once", async () => {
		let fail = true;
		const h = harness(stateOf(chainFixture()));
		h.setMarker({ sha: "s0", content: marker("walked") });
		const okWrite = h.deps.holdingMarkerWrite;
		h.deps.holdingMarkerWrite = async (c, s) => {
			if (fail) throw new Error("github is down");
			return okWrite(c, s);
		};
		await expect(run(h)).rejects.toThrow(/marker on holding was NOT updated.*same command again/s);
		expect(h.chain().phase).toBe("restored");
		fail = false;
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(1);
		expect(h.writes[0]!.sha).toBe("s0");
		expect(h.writes[0]!.content.chains?.[0]?.phase).toBe("restored");
		// Nothing recorded twice.
		expect(h.chain().waivedItems.labels).toHaveLength(1);
		expect(h.manual().match(/waived BY ROOT/g)).toHaveLength(1);
		expect(h.audits).toHaveLength(1);
		// And a third run finds it done.
		expect(await run(h)).toBe(0);
		expect(h.logs.some((l) => /already up to date/.test(l))).toBe(true);
		expect(h.writes).toHaveLength(1);
	});

	it("finishes a crash between the save and the marker on a rerun", async () => {
		// The state as the first run left it: restored and waived, the marker still walked.
		const h = harness(
			stateOf(chainFixture({ phase: "restored", waivedItems: { labels: [{ item: "bug", reason: "permission wall", by: "root" }] } }))
		);
		h.setMarker({ sha: "s0", content: marker("walked") });
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(1);
		expect(h.writes[0]!.content.chains?.[0]?.phase).toBe("restored");
		expect(h.manual()).toBe("");
		expect(h.audits).toHaveLength(0);
		expect(h.chain().waivedItems.labels).toHaveLength(1);
	});

	it("recreates an absent marker on a rerun while the scrub holds the lock", async () => {
		const h = harness(stateOf(chainFixture({ phase: "restored", waivedItems: { labels: [{ item: "bug", reason: "r", by: "root" }] } })));
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(1);
		expect(h.writes[0]!.sha).toBeUndefined();
	});

	it("rerun with the marker already up to date says so and succeeds without writing", async () => {
		const h = harness(stateOf(chainFixture({ phase: "restored", waivedItems: { labels: [{ item: "bug", reason: "r", by: "root" }] } })));
		h.setMarker({ sha: "s0", content: marker("restored") });
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(0);
		expect(h.logs.some((l) => /already up to date/.test(l))).toBe(true);
	});

	it("never rolls back a newer marker phase", async () => {
		const h = harness(stateOf(chainFixture({ phase: "restored", waivedItems: { labels: [{ item: "bug", reason: "r", by: "root" }] } })));
		h.setMarker({ sha: "s0", content: marker("actions-on") });
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(0);
	});

	it("never overwrites another scrub's marker", async () => {
		const h = harness(stateOf(chainFixture({ phase: "restored", waivedItems: { labels: [{ item: "bug", reason: "r", by: "root" }] } })));
		h.setMarker({ sha: "s0", content: marker("walked", { scrubId: "scrub-9", tokenHash: hashToken("other") }) });
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(0);
		expect(h.logs.some((l) => /belongs to another scrub/.test(l))).toBe(true);
	});

	it("leaves the marker alone when the scrub no longer holds the lock", async () => {
		const h = harness(
			stateOf(chainFixture({ phase: "restored", waivedItems: { labels: [{ item: "bug", reason: "r", by: "root" }] } }), false)
		);
		h.setMarker({ sha: "s0", content: marker("walked") });
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(0);
	});

	it("a rerun on a chain still walked with the item waived changes nothing", async () => {
		const h = harness(
			stateOf(
				chainFixture({
					waivedItems: { labels: [{ item: "bug", reason: "r", by: "root" }] },
					snapshot: {
						takenAt: iso(T0),
						kinds: { labels: [{ name: "bug" }, { name: "other" }] },
						issueState: {},
						orgSecretAccess: {}
					}
				})
			)
		);
		expect(await run(h)).toBe(0);
		expect(h.logs.some((l) => /already waived by root/.test(l))).toBe(true);
		expect(h.writes).toHaveLength(0);
		expect(h.manual()).toBe("");
	});

	it("retries a 409 once and rebuilds", async () => {
		const h = harness(stateOf(chainFixture()));
		h.setMarker({ sha: "s0", content: marker("walked") });
		const okWrite = h.deps.holdingMarkerWrite;
		let first = true;
		h.deps.holdingMarkerWrite = async (c, s) => {
			if (first) {
				first = false;
				await failing(409)();
			}
			return okWrite(c, s);
		};
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(1);
	});

	it("a marker write failing on both attempts reports the half-done state", async () => {
		const h = harness(stateOf(chainFixture()), { holdingMarkerWrite: failing(409) });
		await expect(run(h)).rejects.toThrow(/NOT updated/);
		expect(h.chain().phase).toBe("restored");
		void vi;
	});
});
