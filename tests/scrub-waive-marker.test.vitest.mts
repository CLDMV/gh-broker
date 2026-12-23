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

import { describe, it, expect, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const LINE = `- ${REPO}: the restore of labels "bug" was waived BY ROOT: permission wall\n`;
const ROOT_WAIVE = { labels: [{ item: "bug", reason: "permission wall", by: "root" }] };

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
	snapshot: { takenAt: iso(T0), kinds: { labels: [{ name: "bug", color: "d73a4a" }] }, issueState: {} },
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

const stateOf = (chains: Array<Record<string, unknown>>, lock: boolean = true): ScrubState =>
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
				chains
			}
		}
	}) as unknown as ScrubState;

/** A chain the first run already saved: restored, root-waived. */
const savedChain = (over: Record<string, unknown> = {}): Record<string, unknown> =>
	chainFixture({ phase: "restored", waivedItems: ROOT_WAIVE, ...over });

type Marker = { sha: string; content: HoldingMarker } | undefined;

function harness(state: ScrubState, over: Partial<ScrubDeps> = {}) {
	const dir = mkdtempSync(join(ROOT, "case-"));
	const statePath = join(dir, "scrub-state.json");
	writeScrubFile(statePath, state, OWNER);
	const logs: string[] = [];
	const audits: unknown[] = [];
	const writes: Array<{ content: HoldingMarker; sha: string | undefined }> = [];
	const calls = { check: 0, read: 0 };
	let marker: Marker;
	const h = {
		dir,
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
			credentialCheck: () => {
				calls.check++;
			},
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
		chain: (i = 0) => readScrubFile(statePath).state.scrubs["scrub-1"]!.chains[i]!,
		manual: () => (existsSync(join(dir, "manual.md")) ? readFileSync(join(dir, "manual.md"), "utf8") : "")
	};
	return h;
}

const run = (h: ReturnType<typeof harness>, args: string[] = ARGS) => scrubCommand("waive", args, h.config, h.deps);
const marker = (phase: string, over: Partial<HoldingMarker> = {}): HoldingMarker => ({
	scrubId: "scrub-1",
	tokenHash: hashToken("tok-1"),
	chains: [{ repo: REPO, phase: phase as never, id: 11 }],
	...over
});
const failing =
	(status?: number, message = "github is down") =>
	async (): Promise<never> => {
		throw Object.assign(new Error(message), status ? { status } : {});
	};

describe("scrub waive and the holding marker (#363): first runs", () => {
	it("refuses before saving when the credential can't be read", async () => {
		const h = harness(stateOf([chainFixture()]), {
			credentialCheck: () => {
				throw new Error("secrets: the scrub credential could not be decrypted");
			}
		});
		await expect(run(h)).rejects.toThrow(/refusing before anything was saved.*could not be decrypted.*Nothing was changed/s);
		expect(h.chain().phase).toBe("walked");
		expect(h.chain().waivedItems).toEqual({});
		expect(h.manual()).toBe("");
		expect(h.audits).toHaveLength(0);
		expect(h.writes).toHaveLength(0);
	});

	it("saves in the same tick as before, so a caller that doesn't await still sees the restored phase", () => {
		const h = harness(stateOf([chainFixture()]));
		void run(h);
		expect(h.chain().phase).toBe("restored");
		expect(h.calls.check).toBe(1);
	});

	it("a first run with no lock held still writes the marker, as before", async () => {
		const h = harness(stateOf([chainFixture()], false));
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(1);
		expect(h.writes[0]!.content.chains?.[0]?.phase).toBe("restored");
	});

	it("a waive that doesn't complete the restore asks for no credential and writes no marker", async () => {
		const two = { takenAt: iso(T0), kinds: { labels: [{ name: "bug" }, { name: "docs" }] }, issueState: {} };
		const h = harness(stateOf([chainFixture({ snapshot: two })]));
		expect(await run(h)).toBe(0);
		expect(h.calls.check).toBe(0);
		expect(h.writes).toHaveLength(0);
		expect(h.chain().phase).toBe("walked");
	});

	it("says what was saved when the marker read fails after the save", async () => {
		const h = harness(stateOf([chainFixture()]), {
			holdingMarkerRead: async () => {
				throw new Error("github is down");
			}
		});
		await expect(run(h)).rejects.toThrow(
			/waive is saved.*chain is restored.*audit row is written.*manual\.md line is written.*marker on holding was NOT updated.*github is down.*same command again/s
		);
		expect(h.chain().phase).toBe("restored");
		expect(h.chain().waivedItems.labels).toHaveLength(1);
		expect(h.manual()).toBe(LINE);
		expect(h.audits).toHaveLength(1);
	});

	it("doesn't claim the manual.md line was written when it could not be", async () => {
		const h = harness(stateOf([chainFixture()]), { holdingMarkerWrite: failing(500) });
		mkdirSync(join(h.dir, "manual.md")); // appending to a directory fails
		await expect(run(h)).rejects.toThrow(/manual\.md line could NOT be written/);
		expect(h.logs.some((l) => /could not be added/.test(l))).toBe(true);
	});

	it("says what was saved when the marker write fails, and the rerun finishes just the marker", async () => {
		let fail = true;
		const h = harness(stateOf([chainFixture()]));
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
		expect(h.chain().waivedItems.labels).toHaveLength(1);
		expect(h.manual()).toBe(LINE);
		expect(h.audits).toHaveLength(1);
		expect(await run(h)).toBe(0);
		expect(h.logs.some((l) => /already up to date/.test(l))).toBe(true);
		expect(h.writes).toHaveLength(1);
	});

	it("retries a 409 once and rebuilds", async () => {
		const h = harness(stateOf([chainFixture()]));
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
});

describe("scrub waive and the holding marker (#363): reruns", () => {
	it("finishes a crash between the save and the marker, and restores the records the crash lost", async () => {
		// The state as the crashed run left it: restored and waived, no manual.md line, marker still walked.
		const h = harness(stateOf([savedChain()]));
		h.setMarker({ sha: "s0", content: marker("walked") });
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(1);
		expect(h.writes[0]!.content.chains?.[0]?.phase).toBe("restored");
		expect(h.manual()).toBe(LINE);
		expect(h.audits).toHaveLength(1);
		expect(h.chain().waivedItems.labels).toHaveLength(1);
		// Running it once more adds nothing.
		expect(await run(h)).toBe(0);
		expect(h.manual()).toBe(LINE);
		expect(h.audits).toHaveLength(1);
		expect(h.writes).toHaveLength(1);
	});

	it("doesn't duplicate records that exist", async () => {
		const h = harness(stateOf([savedChain()]));
		writeFileSync(join(h.dir, "manual.md"), LINE);
		h.setMarker({ sha: "s0", content: marker("walked") });
		expect(await run(h)).toBe(0);
		expect(h.manual()).toBe(LINE);
		expect(h.audits).toHaveLength(0);
		expect(h.writes).toHaveLength(1);
	});

	it("recreates an absent marker while the scrub holds the lock", async () => {
		const h = harness(stateOf([savedChain()]));
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(1);
		expect(h.writes[0]!.sha).toBeUndefined();
	});

	it("says it is up to date, and writes nothing, when the marker already matches", async () => {
		const h = harness(stateOf([savedChain()]));
		h.setMarker({ sha: "s0", content: marker("restored") });
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(0);
		expect(h.logs.some((l) => /already up to date/.test(l))).toBe(true);
	});

	it("never rolls back a newer marker phase", async () => {
		const h = harness(stateOf([savedChain()]));
		h.setMarker({ sha: "s0", content: marker("actions-on") });
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(0);
	});

	it("never overwrites another scrub's marker", async () => {
		const h = harness(stateOf([savedChain()]));
		h.setMarker({ sha: "s0", content: marker("walked", { scrubId: "scrub-9", tokenHash: hashToken("other") }) });
		expect(await run(h)).toBe(0);
		expect(h.writes).toHaveLength(0);
		expect(h.logs.some((l) => /belongs to another scrub/.test(l))).toBe(true);
	});

	it("compares the whole chain list: a retired chain sharing the old id doesn't hide a stale entry", async () => {
		const retired = chainFixture({ phase: "aborted", abortedAt: iso(T0), restoreFailures: {} });
		const h = harness(stateOf([retired, savedChain()]));
		h.setMarker({
			sha: "s0",
			content: marker("aborted", {
				chains: [
					{ repo: REPO, phase: "aborted", id: 11 },
					{ repo: REPO, phase: "walked", id: 11 }
				]
			})
		});
		expect(await run(h)).toBe(0);
		expect(h.logs.some((l) => /already up to date/.test(l))).toBe(false);
		expect(h.writes).toHaveLength(1);
		expect(h.writes[0]!.content.chains?.map((c) => c.phase)).toEqual(["aborted", "restored"]);
	});

	it("says the waive was saved earlier when the credential is still broken on the rerun", async () => {
		const h = harness(stateOf([savedChain()]), {
			credentialCheck: () => {
				throw new Error("could not be decrypted");
			}
		});
		const err = await run(h).catch((e: Error) => e);
		expect((err as Error).message).toMatch(/saved by an earlier run.*nothing was changed now/s);
		expect((err as Error).message).not.toMatch(/refusing before anything was saved/);
	});

	it("finishes a waive made before the walk ended, on a chain that is now walked and complete", async () => {
		const h = harness(stateOf([chainFixture({ waivedItems: ROOT_WAIVE })]));
		writeFileSync(join(h.dir, "manual.md"), LINE);
		expect(await run(h)).toBe(0);
		expect(h.chain().phase).toBe("restored");
		expect(h.writes).toHaveLength(1);
		expect(h.manual()).toBe(LINE);
		expect(h.audits).toHaveLength(0);
	});

	it("a rerun on a chain still incomplete changes nothing and says so", async () => {
		const two = { takenAt: iso(T0), kinds: { labels: [{ name: "bug" }, { name: "docs" }] }, issueState: {} };
		const h = harness(stateOf([chainFixture({ waivedItems: ROOT_WAIVE, snapshot: two })]));
		writeFileSync(join(h.dir, "manual.md"), LINE);
		expect(await run(h)).toBe(0);
		expect(h.logs.some((l) => /not complete; nothing to change/.test(l))).toBe(true);
		expect(h.writes).toHaveLength(0);
		expect(h.chain().phase).toBe("walked");
	});

	it("says when a rerun's different reason was not recorded", async () => {
		const h = harness(stateOf([savedChain()]));
		writeFileSync(join(h.dir, "manual.md"), LINE);
		h.setMarker({ sha: "s0", content: marker("restored") });
		expect(await run(h, [REPO, "labels", "bug", "--reason", "a new reason"])).toBe(0);
		expect(h.logs.some((l) => /another reason.*was not recorded/.test(l))).toBe(true);
		expect(h.chain().waivedItems.labels![0]!.reason).toBe("permission wall");
	});

	it("with no lock held, a rerun asks for no credential and writes no marker", async () => {
		const h = harness(stateOf([savedChain()], false));
		writeFileSync(join(h.dir, "manual.md"), LINE);
		h.setMarker({ sha: "s0", content: marker("walked") });
		expect(await run(h)).toBe(0);
		expect(h.calls.check).toBe(0);
		expect(h.writes).toHaveLength(0);
		expect(h.logs.some((l) => /no longer holds the holding lock/.test(l))).toBe(true);
	});

	it("names a marker file of the wrong shape, which reads as absent and can't be replaced without its sha", async () => {
		const h = harness(stateOf([savedChain()]), { holdingMarkerWrite: failing(422, "sha wasn't supplied") });
		await expect(run(h)).rejects.toThrow(/isn't a readable scrub marker.*fix or delete that file by hand/s);
	});
});
