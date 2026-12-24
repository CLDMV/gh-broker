/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-store.test.vitest.mts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:40:35-08:00 (1796193635)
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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ScrubStore, ensureStoreDirs, readScrubFile } from "../src/scrub/store.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { emptyScrubState, parseScrubState, type ArchivedIssue, type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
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

const DESTRUCTION_SET = {
	forks: 0,
	pullRequests: 1,
	discussions: 0,
	wiki: false,
	projects: 0,
	releases: 0,
	releaseAssets: 0,
	packages: 0,
	pages: false,
	actionsArtifacts: 0,
	securityAdvisories: 0,
	secrets: { repo: 0, environment: 0, dependabot: 0, codespaces: 0 },
	deployKeys: 0,
	stars: 2,
	watchers: 2
};

/** A store holding one scrub, one chain with a session, and the open reservation. */
const deepState = (): ScrubState => ({
	version: 1,
	clockFloorMs: 1000,
	cooldownUntilMs: 0,
	reservation: {
		id: "r1",
		kind: "open",
		owner: "example-org",
		repo: "repo",
		repoId: 11,
		agent: "repo",
		connectionId: "c1",
		session: "s1",
		tokenHash: "h",
		createdAt: "2026-12-01T12:00:00.000Z",
		expiresAt: "2026-12-01T12:15:00.000Z",
		scrubId: "scrub-1",
		budgets: { transfersOut: 5 },
		sessionLengthSeconds: 900,
		continuation: false,
		globalShare: 500,
		destructionSet: DESTRUCTION_SET
	},
	scrubs: {
		"scrub-1": {
			scrubId: "scrub-1",
			tokenHash: "h",
			holdingLock: null,
			chains: [
				{
					oldId: 11,
					oldName: "example-org/repo",
					newId: null,
					maxNumber: 4,
					agent: "repo",
					phase: "snapshotted",
					nextNumber: 1,
					offset: 0,
					halt: null,
					nonce: "nonce-1",
					sessions: [
						{
							openedAt: "2026-12-01T12:00:00.000Z",
							expiresAt: "2026-12-01T12:15:00.000Z",
							declared: { transfersOut: 5 },
							remaining: { transfersOut: 5 }
						}
					],
					snapshot: null,
					destructionSet: DESTRUCTION_SET,
					npmAck: null,
					delete: { attempted: null, confirmed: null },
					create: { attempted: null, confirmed: null },
					movedOut: {},
					rebuilt: {},
					placeholders: [],
					restoreKinds: {},
					stepsAccepted: [7]
				}
			]
		}
	}
});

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

	it("creates and owns the store folder only when it must, plus the archive folder always", () => {
		const { dir } = caseDir();
		const theirs = owner();
		// A folder the scrub store creates itself (a fresh host): 0700 and the service user's.
		const fresh = join(dir, "fresh", "scrub-state.json");
		ensureStoreDirs(fresh, theirs);
		for (const d of [dirname(fresh), join(dirname(fresh), "archive")]) {
			const st = statSync(d);
			expect(st.mode & 0o777).toBe(0o700);
			expect(st.uid).toBe(theirs.uid);
			expect(st.gid).toBe(theirs.gid);
		}
		// A folder that already exists may hold other files (the OTP state, or, with a custom
		// otp.statePath, the config and secrets): its mode and owner are never touched. Only
		// the archive folder — always the store's own — is enforced.
		const shared = join(dir, "shared");
		mkdirSync(shared, { mode: 0o755 });
		writeFileSync(join(shared, "config.json"), "{}");
		const before = statSync(shared);
		ensureStoreDirs(join(shared, "scrub-state.json"), theirs);
		const after = statSync(shared);
		expect(after.mode & 0o777).toBe(before.mode & 0o777);
		expect(after.uid).toBe(before.uid);
		expect(after.gid).toBe(before.gid);
		const archive = statSync(join(shared, "archive"));
		expect(archive.mode & 0o777).toBe(0o700);
		expect(archive.uid).toBe(theirs.uid);
		expect(archive.gid).toBe(theirs.gid);
	});

	it("reads a missing file as a fresh store whose cooldown already runs", () => {
		const { statePath } = caseDir();
		const store = new ScrubStore(statePath, () => 1000);
		expect(store.read()).toEqual({
			ok: true,
			state: { version: 1, clockFloorMs: 1000, cooldownUntilMs: 1000 + 120_000, reservation: null, scrubs: {}, grants: [] }
		});
		store.write({ ...emptyScrubState(1000), cooldownUntilMs: 5000 });
		expect(store.read()).toMatchObject({ ok: true, state: { cooldownUntilMs: 5000 } });
	});

	it("a freshly created store honors a configured cooldown", () => {
		const { statePath } = caseDir();
		const store = new ScrubStore(statePath, () => 1000, 300);
		expect(store.read()).toMatchObject({ ok: true, state: { cooldownUntilMs: 1000 + 300_000 } });
	});

	it("reports a corrupt file and fails closed for scrub only", async () => {
		const { statePath } = caseDir();
		writeFileSync(statePath, "{ not json");
		const store = new ScrubStore(statePath, () => 1000);
		expect(store.read()).toMatchObject({ ok: false });
		const service = new ScrubService(store);
		for (const args of [{ action: "help" }, { action: "session_status" }, { action: "pending" }]) {
			await expect(service.handle(args as Record<string, unknown>, { user: "repo" })).rejects.toThrow(/sudo gh-broker scrub reset/);
		}
		// A missing action is input validation, which comes first even on a corrupt store.
		await expect(service.handle({}, { user: "repo" })).rejects.toThrow(/requires "action"/);
		// A valid store that merely holds nothing still serves.
		const good = new ScrubStore(caseDir().statePath, () => 1000);
		await expect(new ScrubService(good).handle({ action: "help" }, { user: "repo" })).resolves.toBeTruthy();
	});

	it("refuses a file whose shape is wrong, not just unparseable JSON", () => {
		const { statePath } = caseDir();
		writeFileSync(statePath, JSON.stringify({ version: 2, clockFloorMs: 1, cooldownUntilMs: 0, reservation: null, scrubs: {} }));
		expect(readScrubFile(statePath).status).toBe("corrupt");
	});

	it("reads an unreadable file as corrupt — the recovery is the same root command", () => {
		const { statePath } = caseDir();
		write(statePath, emptyScrubState(1000));
		chmodSync(statePath, 0o000);
		try {
			expect(readScrubFile(statePath).status).toBe("corrupt");
		} finally {
			chmodSync(statePath, 0o600);
		}
	});

	it("a proven chain round-trips with and without proofId (round-9 M1)", () => {
		const withProof = deepState();
		const chain = withProof.scrubs!["scrub-1"]!.chains[0]!;
		chain.create.confirmed = "2026-12-01T12:00:00.000Z";
		chain.create.proofId = "a1b2c3d4e5f6";
		const parsed = parseScrubState(withProof);
		expect(parsed).toBeDefined();
		expect(parsed!.scrubs!["scrub-1"]!.chains[0]!.create.proofId).toBe("a1b2c3d4e5f6");
		// And without it: a chain proven before proofId existed still parses, with the
		// field left undefined (undefined === undefined compares equal in the CAS).
		const withoutProof = deepState();
		const chain2 = withoutProof.scrubs!["scrub-1"]!.chains[0]!;
		chain2.create.confirmed = "2026-12-01T12:00:00.000Z";
		expect((chain2.create as { proofId?: string }).proofId).toBeUndefined();
		const parsed2 = parseScrubState(withoutProof);
		expect(parsed2).toBeDefined();
		expect(parsed2!.scrubs!["scrub-1"]!.chains[0]!.create.proofId).toBeUndefined();
		// A non-string proofId rejects the file (fail closed).
		const badProof = deepState();
		(badProof.scrubs!["scrub-1"]!.chains[0]!.create as { proofId?: unknown }).proofId = 42;
		expect(parseScrubState(badProof)).toBeUndefined();
	});

	it("accepts a fully populated store and rejects an unknown phase or an empty open scrubId", () => {
		expect(parseScrubState(deepState())).toBeDefined();
		const badPhase = deepState();
		(badPhase.scrubs!["scrub-1"]!.chains[0] as { phase: string }).phase = "bogus";
		expect(parseScrubState(badPhase)).toBeUndefined();
		const badId = deepState();
		(badId.reservation as { scrubId: string }).scrubId = "";
		expect(parseScrubState(badId)).toBeUndefined();
	});

	it("a batch grant parses fail closed on identities, and a valid one round-trips (SF1)", () => {
		const good = deepState();
		const chain = good.scrubs!["scrub-1"]!.chains[0] as { destructionSet: Record<string, unknown> };
		chain.destructionSet = { ...chain.destructionSet, identities: { forks: ["101", "102"], secrets: { repo: ["SECRET_A"] } } };
		const parsed = parseScrubState(good);
		expect(parsed).toBeDefined();
		expect((parsed!.scrubs!["scrub-1"]!.chains[0]!.destructionSet.identities as { forks: string[] }).forks).toEqual(["101", "102"]);
		// A malformed identities block rejects the file.
		const bad = deepState();
		const badChain = bad.scrubs!["scrub-1"]!.chains[0] as { destructionSet: Record<string, unknown> };
		badChain.destructionSet = { ...badChain.destructionSet, identities: { forks: "bogus" } };
		expect(parseScrubState(bad)).toBeUndefined();
	});

	it("a grant item's name must be owner/repo (SF9)", () => {
		const bad = deepState();
		const chain = bad.scrubs!["scrub-1"]!.chains[0] as { haltMore: unknown };
		chain.haltMore = undefined;
		void chain;
		bad.grants = [
			{
				grantId: "g1",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				connectionId: "c1a2b3c4d5e6f7a8",
				tokenHash: "t".repeat(64),
				createdAt: new Date(1000).toISOString(),
				expiresAt: new Date(2000).toISOString(),
				agent: "repo",
				items: [
					{
						id: 11,
						name: "a/b/c",
						status: "ready",
						destructionSet: {
							forks: 0,
							pullRequests: 0,
							discussions: 0,
							wiki: false,
							projects: 0,
							releases: 0,
							releaseAssets: 0,
							packages: 0,
							pages: false,
							actionsArtifacts: 0,
							securityAdvisories: 0,
							secrets: { repo: 0, environment: 0, dependabot: 0, codespaces: 0 },
							deployKeys: 0,
							stars: 0,
							watchers: 0
						}
					}
				]
			}
		] as never;
		expect(parseScrubState(bad)).toBeUndefined();
	});

	it("a chain's haltMore parses like its siblings: a non-array or a malformed entry rejects the file (BR review item 8)", () => {
		const notArray = deepState();
		(notArray.scrubs!["scrub-1"]!.chains[0] as { haltMore: unknown }).haltMore = "bogus";
		expect(parseScrubState(notArray)).toBeUndefined();
		const badEntry = deepState();
		(badEntry.scrubs!["scrub-1"]!.chains[0] as { haltMore: unknown }).haltMore = [
			{ at: new Date(1000).toISOString(), reason: "x", kind: "bogus" }
		];
		expect(parseScrubState(badEntry)).toBeUndefined();
		const good = deepState();
		(good.scrubs!["scrub-1"]!.chains[0] as { haltMore: unknown }).haltMore = [
			{ at: new Date(1000).toISOString(), reason: "the repo still has issues (batch-refused)", kind: "batch-refused", grantId: "g" }
		];
		expect(parseScrubState(good)).toBeDefined();
		// A null primary halt with a non-empty haltMore normalizes: haltMore[0] is promoted
		// to the primary and the rest stays haltMore (the resume CLI's "not halted" throw
		// must not reject a chain the parser accepts).
		const promoted = deepState();
		const promotedChain = promoted.scrubs!["scrub-1"]!.chains[0] as { halt: unknown; haltMore: unknown };
		promotedChain.halt = null;
		promotedChain.haltMore = [
			{ at: new Date(1000).toISOString(), reason: "first", kind: "foreign" },
			{ at: new Date(2000).toISOString(), reason: "second", kind: "foreign" }
		];
		const parsed = parseScrubState(promoted)!.scrubs!["scrub-1"]!.chains[0]!;
		expect(parsed.halt).toEqual({ at: new Date(1000).toISOString(), reason: "first", kind: "foreign" });
		expect(parsed.haltMore).toEqual([{ at: new Date(2000).toISOString(), reason: "second", kind: "foreign" }]);
	});

	it("a batch grant parses fail closed: a missing or non-string agent rejects the file (BR review round-2 item 2)", () => {
		const grant = {
			grantId: "g1",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			connectionId: "c1a2b3c4d5e6f7a8",
			tokenHash: "t".repeat(64),
			createdAt: new Date(1000).toISOString(),
			expiresAt: new Date(2000).toISOString(),
			agent: "repo",
			items: []
		};
		const good = deepState();
		good.grants = [grant] as never;
		expect(parseScrubState(good)).toBeDefined();
		const noAgent = deepState();
		noAgent.grants = [grant] as never;
		delete (noAgent.grants[0] as Record<string, unknown>).agent;
		expect(parseScrubState(noAgent)).toBeUndefined();
		const badAgent = deepState();
		badAgent.grants = [{ ...grant, agent: 42 }] as never;
		expect(parseScrubState(badAgent)).toBeUndefined();
	});

	it("a failed write leaves the in-memory state as it was before, and the error reaches the caller", () => {
		const { dir, statePath } = caseDir();
		const store = new ScrubStore(statePath, () => 1000);
		const before = store.read().state as ScrubState; // a fresh store: its creation cooldown
		const next = { ...emptyScrubState(1000), cooldownUntilMs: 9000 };
		rmSync(dir, { recursive: true, force: true }); // the store's directory is gone: the write cannot land
		expect(() => store.write(next)).toThrow(/could not be saved/);
		// Nothing unsaved is visible: read() serves the pre-write state, never the attempt.
		expect(store.read()).toEqual({ ok: true, state: before });
	});

	it("a write refuses to clobber a file that changed since the store last read it", () => {
		const { statePath } = caseDir();
		const store = new ScrubStore(statePath, () => 1000);
		expect(store.read().ok).toBe(true); // nothing on disk yet
		write(statePath, { ...emptyScrubState(1000), cooldownUntilMs: 777 }); // a CLI reset landed meanwhile
		expect(() => store.write(emptyScrubState(1000))).toThrow(/changed since it was last read/);
		// The stale cache is dropped: the next read serves the file that is actually there,
		// and a write after that re-read succeeds.
		expect(store.read()).toMatchObject({ ok: true, state: { cooldownUntilMs: 777 } });
		store.write({ ...emptyScrubState(1000), cooldownUntilMs: 888 });
		expect(store.read()).toMatchObject({ ok: true, state: { cooldownUntilMs: 888 } });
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

/** The CLI deps for one case: the real store reader/writer, logs captured. */
function cliDeps(dir: string, now: number, hooks: { rename?: (from: string, to: string) => void } = {}) {
	const logs: string[] = [];
	const writes: Array<[string, string]> = [];
	const markerWrites: Array<[unknown, string | undefined]> = [];
	return {
		logs,
		writes,
		markerWrites,
		d: {
			log: (line: string) => logs.push(line),
			error: (line: string) => logs.push(`err: ${line}`),
			now: () => now,
			readStore: (path: string) => readScrubFile(path),
			// The real writer, so the compare-and-swap before the rename is exercised.
			writeStore: (path: string, state: ScrubState, expected: string, aside?: string) => {
				writes.push([path, expected]);
				writeScrubFile(path, state, owner(), { expected, ...(aside ? { aside } : {}) });
			},
			rename: (from: string, to: string) => (hooks.rename ? hooks.rename(from, to) : renameSync(from, to)),
			readArchive: (path: string) => readFileSync(path, "utf8"),
			holdingIssueCount: async () => 0,
			audit: () => {},
			holdingMarkerRead: async () => undefined,
			holdingMarkerWrite: async (content, sha) => {
				markerWrites.push([content, sha]);
			},
			identity: async () => undefined
		}
	};
}

describe("root reset and import", () => {
	it("reset moves the previous store aside and starts a fresh cooldown", async () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, { ...emptyScrubState(1000), cooldownUntilMs: 0, scrubs: {} });
		const { d, logs, writes } = cliDeps(dir, 50_000);
		await expect(scrubCommand("reset", [], config, d)).resolves.toBe(0);
		const state = readScrubFile(statePath).state;
		expect(state.clockFloorMs).toBe(50_000);
		expect(state.cooldownUntilMs).toBe(50_000 + 120_000); // the default 120 s cooldown
		expect(state.scrubs).toEqual({});
		const aside = logs.find((l) => l.includes("moved the previous scrub state to"));
		expect(aside).toMatch(/\.bak$/);
		expect(existsSync(aside!.match(/to (\S+)/)![1]!)).toBe(true);
		// The write's compare-and-swap is aimed at "missing": the old store moved aside.
		expect(writes).toEqual([[statePath, "missing"]]);
	});

	it("reset never lowers the clock floor, even over a store that saw a later wall time", async () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, { ...emptyScrubState(500_000), cooldownUntilMs: 0 }); // the old store saw 500 s
		const { d } = cliDeps(dir, 50_000); // the clock has since jumped back to 50 s
		await expect(scrubCommand("reset", [], config, d)).resolves.toBe(0);
		expect(readScrubFile(statePath).state.clockFloorMs).toBe(500_000);
	});

	it("reset on a corrupt file moves it aside and says so", async () => {
		const { dir, statePath, config } = caseDir();
		writeFileSync(statePath, "garbage");
		const { d, logs } = cliDeps(dir, 50_000);
		await expect(scrubCommand("reset", [], config, d)).resolves.toBe(0);
		expect(logs.join("\n")).toMatch(/it was corrupt/);
		expect(readScrubFile(statePath).status).toBe("ok");
	});

	it("reset with no store file just starts fresh", async () => {
		const { dir, statePath, config } = caseDir();
		const { d, logs } = cliDeps(dir, 50_000);
		await expect(scrubCommand("reset", [], config, d)).resolves.toBe(0);
		expect(logs.join("\n")).toMatch(/no scrub state file/);
		expect(readScrubFile(statePath).status).toBe("ok");
	});

	it("import restores a moved-aside store, bumps the floor and restarts the cooldown", async () => {
		const { dir, statePath, config } = caseDir();
		const saved = join(dir, "saved.json");
		write(saved, { ...emptyScrubState(1000), cooldownUntilMs: 42, scrubs: {} });
		write(statePath, emptyScrubState(1000));
		const { d } = cliDeps(dir, 90_000);
		await expect(scrubCommand("import", [saved], config, d)).resolves.toBe(0);
		const state = readScrubFile(statePath).state;
		expect(state.clockFloorMs).toBe(90_000); // the imported floor is bumped to now
		expect(state.cooldownUntilMs).toBe(90_000 + 120_000); // a fresh cooldown, not the saved one
	});

	it("import takes the highest of the old store's floor, the imported floor and now", async () => {
		const { dir, statePath, config } = caseDir();
		const saved = join(dir, "saved.json");
		write(saved, { ...emptyScrubState(700_000), cooldownUntilMs: 42 }); // the imported store saw 700 s
		write(statePath, { ...emptyScrubState(200_000), cooldownUntilMs: 0 }); // the live store saw 200 s
		const { d } = cliDeps(dir, 90_000);
		await expect(scrubCommand("import", [saved], config, d)).resolves.toBe(0);
		expect(readScrubFile(statePath).state.clockFloorMs).toBe(700_000);
		// And with no readable live store, the imported floor and now are all there is.
		rmSync(statePath);
		const { d: d2 } = cliDeps(dir, 90_000);
		await expect(scrubCommand("import", [saved], config, d2)).resolves.toBe(0);
		expect(readScrubFile(statePath).state.clockFloorMs).toBe(700_000);
	});

	it("import refuses a missing or corrupt file", async () => {
		const { dir, config } = caseDir();
		const { d } = cliDeps(dir, 50_000);
		await expect(scrubCommand("import", [join(dir, "nope.json")], config, d)).rejects.toThrow(/does not exist/);
		const corrupt = join(dir, "corrupt.json");
		writeFileSync(corrupt, "garbage");
		await expect(scrubCommand("import", [corrupt], config, d)).rejects.toThrow(/not a valid scrub state file/);
	});

	it("import and reset refuse to clobber a state the daemon wrote after the command read it", async () => {
		const { dir, statePath, config } = caseDir();
		const saved = join(dir, "saved.json");
		write(saved, emptyScrubState(1000));
		write(statePath, emptyScrubState(1000)); // a live store the command is about to replace
		const daemonWrite = (): void => write(statePath, { ...emptyScrubState(1000), cooldownUntilMs: 777 });
		// The broker writes while the command is still reading: for reset that is the store
		// read, for import the source-file read (the store itself is never read before the
		// replace check).
		const { d } = cliDeps(dir, 50_000);
		const racing = {
			...d,
			readStore: (path: string) => {
				const reading = d.readStore(path);
				daemonWrite();
				return reading;
			}
		};
		await expect(scrubCommand("reset", [], config, racing)).rejects.toThrow(/changed while this command ran/);
		// reset aborted before its destructive step, so the daemon's state is still there.
		expect(readScrubFile(statePath).state.cooldownUntilMs).toBe(777);
		await expect(scrubCommand("import", [saved], config, racing)).rejects.toThrow(/changed while this command ran/);
		expect(readScrubFile(statePath).state.cooldownUntilMs).toBe(777);
	});

	it("reset names the moved-aside store when the broker wins the write race", async () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, emptyScrubState(1000)); // a live store the command moves aside
		const daemonWrite = (): void => write(statePath, { ...emptyScrubState(1000), cooldownUntilMs: 777 });
		// The broker writes right after the move-aside rename: the write's compare-and-swap
		// then refuses, and the refusal names the .bak the old store sits at.
		const { d } = cliDeps(dir, 50_000, {
			rename: (from, to) => {
				renameSync(from, to);
				daemonWrite();
			}
		});
		const err = await (async () => {
			try {
				await scrubCommand("reset", [], config, d);
				throw new Error("expected a refusal");
			} catch (e) {
				return e as Error;
			}
		})();
		expect(err.message).toMatch(/changed while this command ran/);
		const bak = err.message.match(/moved to (\S+) and can be restored/)![1]!;
		expect(bak).toMatch(/\.bak$/);
		expect(existsSync(bak)).toBe(true);
		expect(err.message).toContain(`sudo gh-broker scrub import ${bak}`);
		// The broker's own file was not clobbered, and the command wrote nothing.
		expect(readScrubFile(statePath).state.cooldownUntilMs).toBe(777);
	});

	it("reset and import honor a configured cooldown", async () => {
		const { dir, statePath, config } = caseDir();
		const cfg = { ...config, scrub: { cooldownSeconds: 300 } };
		const { d } = cliDeps(dir, 50_000);
		await expect(scrubCommand("reset", [], cfg, d)).resolves.toBe(0);
		expect(readScrubFile(statePath).state.cooldownUntilMs).toBe(50_000 + 300_000);
	});
});

describe("the archive's integrity", () => {
	it("appendArchive fails on a corrupt archive instead of silently replacing it", async () => {
		const { dir, statePath } = caseDir();
		ensureStoreDirs(statePath);
		const store = new ScrubStore(statePath);
		mkdirSync(join(dir, "archive"), { recursive: true });
		writeFileSync(store.archivePath("example-org/repo", { scrubId: "scrub-1", oldId: 11 }), "{ not json");
		expect(() =>
			store.appendArchive(
				"example-org/repo",
				{
					originalNumber: 4,
					nodeId: "I_a",
					title: "t",
					body: null,
					state: "open",
					createdAt: null,
					closedAt: null,
					labels: [],
					comments: [],
					archivedAt: "2026-12-01T12:00:00Z"
				},
				{ scrubId: "scrub-1", oldId: 11 }
			)
		).toThrow(/is unreadable/);
		// The corrupt file is untouched: the archive is the only copy of deleted issues.
		expect(readFileSync(store.archivePath("example-org/repo", { scrubId: "scrub-1", oldId: 11 }), "utf8")).toBe("{ not json");
	});
});

describe("the chain parse", () => {
	it("a chain without a nonce, with a bogus halt, or with a malformed movedOut entry fails closed", () => {
		const base = deepState();
		const chain = base.scrubs["scrub-1"]!.chains[0]!;
		// A missing nonce would leave the markers forgeable: the store rejects the file.
		const noNonce = { ...chain, nonce: "" };
		expect(parseScrubState({ ...base, scrubs: { "scrub-1": { ...base.scrubs["scrub-1"]!, chains: [noNonce] } } })).toBeUndefined();
		// A halt record off the design's shape rejects the file too.
		const badHalt = { ...chain, halt: { at: "x", kind: "alien" } };
		expect(parseScrubState({ ...base, scrubs: { "scrub-1": { ...base.scrubs["scrub-1"]!, chains: [badHalt] } } })).toBeUndefined();
		// A movedOut entry with a string original number rejects the file.
		const badMoved = { ...chain, movedOut: { "node-1": { originalNumber: "1", resolution: "in-holding" } } };
		expect(parseScrubState({ ...base, scrubs: { "scrub-1": { ...base.scrubs["scrub-1"]!, chains: [badMoved] } } })).toBeUndefined();
		// A valid halt parses through with its fields intact.
		const halt = { ...chain, halt: { at: "2026-12-01T12:00:00.000Z", reason: "r", kind: "foreign" as const, expected: 1, nodeId: "I_f" } };
		const parsed = parseScrubState({ ...base, scrubs: { "scrub-1": { ...base.scrubs["scrub-1"]!, chains: [halt] } } });
		expect(parsed?.scrubs["scrub-1"]?.chains[0]?.halt).toEqual({
			at: "2026-12-01T12:00:00.000Z",
			reason: "r",
			kind: "foreign",
			expected: 1,
			nodeId: "I_f"
		});
	});

	it("an issueState entry predating activeLockReason parses with the reason null (round-3 item 10)", () => {
		const base = deepState();
		const chain = base.scrubs["scrub-1"]!.chains[0]!;
		const snapshot = {
			takenAt: "2026-12-01T12:05:00.000Z",
			kinds: {
				meta: {},
				features: {},
				default_branch: "main",
				merge: {},
				labels: [],
				milestones: [],
				custom_properties: [],
				variables: {},
				environments: [],
				webhooks: [],
				collaborators: [],
				teams: [],
				actions: {}
			},
			issueState: {},
			orgSecretAccess: { actions: [], dependabot: [], variables: [] }
		};
		const legacy = {
			...snapshot,
			issueState: { "4": { locked: true, pinned: false } } // no activeLockReason at all
		};
		const parsed = parseScrubState({
			...base,
			scrubs: { "scrub-1": { ...base.scrubs["scrub-1"]!, chains: [{ ...chain, snapshot: legacy }] } }
		});
		expect(parsed?.scrubs["scrub-1"]?.chains[0]?.snapshot?.issueState).toEqual({
			"4": { locked: true, pinned: false, activeLockReason: null }
		});
		// A reason outside GitHub's own list rejects the file (round-3 item 5).
		const foreign = {
			...snapshot,
			issueState: { "4": { locked: true, pinned: false, activeLockReason: "because" } }
		};
		expect(
			parseScrubState({ ...base, scrubs: { "scrub-1": { ...base.scrubs["scrub-1"]!, chains: [{ ...chain, snapshot: foreign }] } } })
		).toBeUndefined();
	});

	it("a reservation with a non-date createdAt or expiresAt is corrupt, not loadable (round-3 item 4)", () => {
		const base = deepState();
		const withReservation = (over: Record<string, unknown>): ScrubState => ({
			...base,
			reservation: { ...(base.reservation as NonNullable<ScrubState["reservation"]>), ...over }
		});
		// A non-date expiry makes every lapse and keep-alive comparison NaN; a non-date
		// createdAt reaches authorizeOnce as notBefore. Both reject the file (fail closed).
		expect(parseScrubState(withReservation({ expiresAt: "banana" }))).toBeUndefined();
		expect(parseScrubState(withReservation({ createdAt: "banana" }))).toBeUndefined();
		// Well-formed ISO dates still parse, obviously.
		const parsed = parseScrubState(withReservation({ createdAt: "2026-12-01T12:00:00.000Z" }));
		expect(parsed?.reservation?.createdAt).toBe("2026-12-01T12:00:00.000Z");
	});
});

describe("root resume, resolve and show-archive", () => {
	const T0 = Date.parse("2026-12-01T12:00:00.000Z");
	const iso = (ms: number): string => new Date(ms).toISOString();

	/** A store with one scrub whose chain is in the phase given, halted as given. */
	const stateWith = (over: Record<string, unknown> = {}): ScrubState => {
		const base = deepState();
		const scrub = base.scrubs["scrub-1"]!;
		return {
			...base,
			reservation: null,
			scrubs: {
				"scrub-1": {
					...scrub,
					chains: [
						{
							oldId: 11,
							oldName: "example-org/repo",
							newId: 42,
							maxNumber: 7,
							agent: "repo",
							phase: "created",
							nextNumber: 1,
							offset: 0,
							halt: null,
							nonce: "nonce-1",
							halt: null,
							nonce: "nonce-1",
							sessions: [],
							snapshot: null,
							destructionSet: DESTRUCTION_SET,
							npmAck: null,
							delete: { attempted: iso(T0), confirmed: iso(T0) },
							create: { attempted: iso(T0), confirmed: iso(T0) },
							movedOut: {},
							rebuilt: {},
							placeholders: [],
							restoreKinds: {},
							stepsAccepted: [],
							...over
						}
					]
				}
			}
		};
	};

	it("resume --accept-shift for a foreign issue moves nextNumber past it and raises offset", async () => {
		const { statePath, config } = caseDir();
		const at = iso(T0);
		write(
			statePath,
			stateWith({
				halt: { at, reason: "issue #1 in the new repo is not ours", kind: "foreign", expected: 1, nodeId: "I_foreign" }
			})
		);
		const { d, logs } = cliDeps(statePath, T0);
		await expect(scrubCommand("resume", ["example-org/repo", "--accept-shift"], config, d)).resolves.toBe(0);
		const chain = readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toBeNull();
		expect(chain.nextNumber).toBe(2); // past the foreign issue
		expect(chain.offset).toBe(1);
		const manual = readFileSync(join(dirname(statePath), "manual.md"), "utf8");
		expect(manual).toContain("number 1 is a foreign issue (node I_foreign) — accepted shift +1; offset 1, nextNumber 2");
		// The foreign node is recorded durably, not just in the cleared halt.
		expect(readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains[0]!.foreign).toEqual([
			{ nodeId: "I_foreign", number: 1, at: iso(T0) }
		]);
		expect(logs.join("\n")).toContain("resumed example-org/repo");
	});

	it("resume --accept-shift for our own issue landing elsewhere records it with the shift", async () => {
		const { statePath, config } = caseDir();
		const at = iso(T0);
		write(
			statePath,
			stateWith({
				halt: {
					at,
					reason: "the transfer back of #4 landed on #5, not #1",
					kind: "shift",
					intent: "transfer-back",
					expected: 1,
					landed: 5,
					nodeId: "node-4",
					originalNumber: 4
				},
				movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding", createdAt: at } }
			})
		);
		const { d } = cliDeps(statePath, T0);
		await expect(scrubCommand("resume", ["example-org/repo", "--accept-shift"], config, d)).resolves.toBe(0);
		const chain = readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toBeNull();
		expect(chain.offset).toBe(1); // landed 5 − original 4
		expect(chain.nextNumber).toBe(6); // landed + 1
		expect(chain.movedOut["node-4"]).toEqual({
			originalNumber: 4,
			resolution: "transferred-back",
			createdAt: iso(T0), // the record's own creation time is preserved (not clobbered)
			landedNumber: 5
		});
		expect(chain.movedOut["pending:node-4"]).toBeUndefined();
	});

	it("resume --after-squat clears only a squatter halt; the wrong mode is refused", async () => {
		const { statePath, config } = caseDir();
		write(statePath, stateWith({ halt: { at: iso(T0), reason: "the chain's name is held by a squatter (id 99)", kind: "squat" } }));
		const { d } = cliDeps(statePath, T0);
		await expect(scrubCommand("resume", ["example-org/repo", "--accept-shift"], config, d)).rejects.toThrow(/squatter halt.*--after-squat/);
		await expect(scrubCommand("resume", ["example-org/repo", "--after-squat"], config, d)).resolves.toBe(0);
		expect(readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains[0]!.halt).toBeNull();
	});

	it("resume --after-squat is refused while the name still resolves (round-3 PC)", async () => {
		const { statePath, config } = caseDir();
		write(statePath, stateWith({ halt: { at: iso(T0), reason: "the chain's name is held by a squatter (id 99)", kind: "squat" } }));
		const d = { ...cliDeps(statePath, T0).d, identity: async () => ({ id: 99, fullName: "example-org/repo" }) };
		await expect(scrubCommand("resume", ["example-org/repo", "--after-squat"], config, d)).rejects.toThrow(
			/the repo at example-org\/repo \(id 99\) is still there — delete it first/
		);
		expect(readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains[0]!.halt).not.toBeNull(); // the halt stands
		// With the repo gone the resume clears the halt.
		const d2 = { ...cliDeps(statePath, T0).d, identity: async () => undefined };
		await expect(scrubCommand("resume", ["example-org/repo", "--after-squat"], config, d2)).resolves.toBe(0);
		expect(readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains[0]!.halt).toBeNull();
	});

	it("resume refuses a chain that is not halted, and the CAS refuses a racing write", async () => {
		const { statePath, config } = caseDir();
		write(statePath, stateWith());
		const { d } = cliDeps(statePath, T0);
		await expect(scrubCommand("resume", ["example-org/repo", "--accept-shift"], config, d)).rejects.toThrow(/not halted/);
		// The compare-and-swap: the file changed between the read and the write.
		const at = iso(T0);
		write(statePath, stateWith({ halt: { at, reason: "x", kind: "foreign", expected: 1, nodeId: "I_f" }, nextNumber: 9 }));
		const racing = cliDeps(statePath, T0);
		racing.d.writeStore = (path, state, expected) => {
			// Simulate a broker write landing between the command's read and its write.
			writeScrubFile(path, { ...state, cooldownUntilMs: 5_000 }, owner());
			writeScrubFile(path, state, owner(), { expected });
		};
		await expect(scrubCommand("resume", ["example-org/repo", "--accept-shift"], config, racing.d)).rejects.toThrow(
			/changed while this command ran|could not be saved/
		);
	});

	it("resolve --adopted records the pending record in holding; --not-transferred drops it", async () => {
		const { statePath, config } = caseDir();
		const at = iso(T0);
		write(statePath, stateWith({ movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding", createdAt: at } } }));
		const { d } = cliDeps(statePath, T0);
		await expect(scrubCommand("resolve", ["example-org/repo", "node-4"], config, d)).rejects.toThrow(/one outcome/);
		await expect(scrubCommand("resolve", ["example-org/repo", "node-4", "--adopted", "node-4-adopted"], config, d)).resolves.toBe(0);
		let chain = readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["node-4-adopted"]).toEqual({ originalNumber: 4, resolution: "in-holding", createdAt: at });
		expect(chain.movedOut["pending:node-4"]).toBeUndefined();
		// And the drop path, on a fresh pending record.
		write(statePath, stateWith({ movedOut: { "pending:node-5": { originalNumber: 5, resolution: "in-holding", createdAt: at } } }));
		await expect(scrubCommand("resolve", ["example-org/repo", "node-5", "--not-transferred"], config, d)).resolves.toBe(0);
		chain = readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut).toEqual({});
		// No such record: refused.
		await expect(scrubCommand("resolve", ["example-org/repo", "node-9", "--not-transferred"], config, d)).rejects.toThrow(
			/no pending transfer record/
		);
	});

	it("show-archive prints the chain's archive file", async () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, stateWith());
		mkdirSync(join(dir, "archive"), { recursive: true });
		writeFileSync(
			join(dir, "archive", `${encodeURIComponent("example-org/repo")}.json`),
			JSON.stringify({ version: 1, chain: "example-org/repo", issues: [{ originalNumber: 4 }] }, null, "\t")
		);
		const { d, logs } = cliDeps(dir, T0);
		await expect(scrubCommand("show-archive", ["example-org/repo"], config, d)).resolves.toBe(0);
		expect(logs.join("\n")).toContain('"originalNumber": 4');
	});
});

describe("the chain archive", () => {
	it("appends per issue at 0600, replaces on the same node, and reads back", () => {
		const { dir, statePath } = caseDir();
		ensureStoreDirs(statePath);
		const store = new ScrubStore(statePath);
		const path = store.archivePath("example-org/repo");
		expect(path).toContain("example-org%2Frepo.json"); // no slash reaches the filesystem
		store.appendArchive(
			"example-org/repo",
			{
				originalNumber: 4,
				nodeId: "I_a",
				title: "t",
				body: "b",
				state: "open",
				createdAt: "2026-11-01T10:00:00Z",
				closedAt: null,
				labels: ["bug"],
				comments: [{ id: 1, author: "alice", body: "c", createdAt: "2026-11-01T11:00:00Z" }],
				archivedAt: "2026-12-01T12:00:00Z"
			},
			{ scrubId: "scrub-1", oldId: 11 }
		);
		store.appendArchive(
			"example-org/repo",
			{
				originalNumber: 5,
				nodeId: "I_b",
				title: "t2",
				body: null,
				state: "closed",
				createdAt: "2026-11-02T10:00:00Z",
				closedAt: "2026-11-03T10:00:00Z",
				labels: [],
				comments: [],
				archivedAt: "2026-12-01T12:00:00Z"
			},
			{ scrubId: "scrub-1", oldId: 11 }
		);
		expect(statSync(store.archivePath("example-org/repo", { scrubId: "scrub-1", oldId: 11 })).mode & 0o777).toBe(0o600);
		let archive = store.readArchive("example-org/repo", { scrubId: "scrub-1", oldId: 11 })!;
		expect(archive.issues).toHaveLength(2);
		expect(archive.issues[0]!.comments[0]!.author).toBe("alice");
		// The same original node replaces its record.
		store.appendArchive(
			"example-org/repo",
			{
				originalNumber: 4,
				nodeId: "I_a",
				title: "t",
				body: "b",
				state: "open",
				createdAt: "2026-11-01T10:00:00Z",
				closedAt: null,
				labels: [],
				comments: [],
				archivedAt: "2026-12-01T12:30:00Z"
			},
			{ scrubId: "scrub-1", oldId: 11 }
		);
		archive = store.readArchive("example-org/repo", { scrubId: "scrub-1", oldId: 11 })!;
		expect(archive.issues).toHaveLength(2);
		expect(archive.issues.find((i) => i.originalNumber === 4)!.archivedAt).toBe("2026-12-01T12:30:00Z");
		// A chain with no archive reads undefined.
		expect(store.readArchive("example-org/other")).toBeUndefined();
		// The archive dir is 0700.
		expect(statSync(join(dir, "archive")).mode & 0o777).toBe(0o700);
	});
});

describe("the store path", () => {
	it("lands next to the OTP state file", () => {
		expect(scrubStatePath({ otp: { statePath: "/var/lib/gh-broker/otp-state.json" } })).toBe("/var/lib/gh-broker/scrub-state.json");
		expect(scrubStatePath({})).toBe("/var/lib/gh-broker/scrub-state.json");
	});
});

describe("root waive updates the holding marker on the walked→restored transition (round-2 item 2)", () => {
	/** A walked chain with a snapshot whose two labels both failed with a recorded 403. */
	const waivedState = (): ScrubState => {
		const state = deepState();
		state.reservation = null;
		const chain = state.scrubs["scrub-1"]!.chains[0]!;
		chain.phase = "walked";
		chain.snapshot = {
			takenAt: "2026-12-01T12:05:00.000Z",
			kinds: {
				meta: {},
				features: {},
				default_branch: "main",
				merge: {},
				labels: [{ name: "bug" }, { name: "docs" }],
				milestones: [],
				custom_properties: [],
				variables: {},
				environments: [],
				webhooks: [],
				collaborators: [],
				teams: [],
				actions: {}
			},
			issueState: {},
			orgSecretAccess: { actions: [], dependabot: [], variables: [] }
		};
		chain.restoreFailures = {
			labels: [
				{ item: "bug", status: 403 },
				{ item: "docs", status: 403 }
			]
		};
		// The restore applied what did not fail (features' flags and the default branch):
		// the completeness rule counts every snapshot kind's items, so a chain whose only
		// failures are the two labels is complete once root waives both.
		chain.restoreKinds = {
			features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
			default_branch: ["main"]
		};
		return state;
	};

	it("waives a recorded 403, and only rewrites the marker when the phase actually moves", async () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, waivedState());
		const { d, markerWrites } = cliDeps(dir, 50_000);
		// The first waive leaves the second label unwaived: the phase stays walked, and the
		// marker is NOT rewritten (nothing changed on holding).
		await expect(
			scrubCommand("waive", ["example-org/repo", "labels", "bug", "--reason", "the 403 is a permission wall"], config, d)
		).resolves.toBe(0);
		let chain = readScrubFile(statePath).state!.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("walked");
		expect(chain.waivedItems.labels).toHaveLength(1);
		expect(markerWrites).toHaveLength(0);
		// The second waive completes the restore: the phase moves to restored, and the
		// marker's own phase entry moves with the store's (design #291 §4a).
		await expect(
			scrubCommand("waive", ["example-org/repo", "labels", "docs", "--reason", "the 403 is a permission wall"], config, d)
		).resolves.toBe(0);
		chain = readScrubFile(statePath).state!.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("restored");
		expect(markerWrites).toHaveLength(1);
		const [content, sha] = markerWrites[0]!;
		expect(sha).toBeUndefined(); // the default deps never read a marker: no sha to replace
		expect(content).toEqual({
			scrubId: "scrub-1",
			tokenHash: "h",
			chains: [{ repo: "example-org/repo", phase: "restored", id: 11 }]
		});
	});

	it("rewrites an existing marker's phase entry through its sha", async () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, waivedState());
		const { d, markerWrites } = cliDeps(dir, 50_000);
		// Pre-mark both labels waived except the restore-complete one? No — a single waive
		// here completes the restore, so the marker exists and is read for its sha.
		const marker = {
			sha: "sha-1",
			content: {
				scrubId: "scrub-1",
				tokenHash: "h",
				user: "repo",
				acquiredAt: "2026-12-01T12:04:00.000Z",
				chains: [{ repo: "example-org/repo", phase: "walked" }]
			}
		};
		(d as unknown as { holdingMarkerRead: () => Promise<unknown> }).holdingMarkerRead = () => Promise.resolve(marker);
		await expect(
			scrubCommand("waive", ["example-org/repo", "labels", "bug", "--reason", "the 403 is a permission wall"], config, d)
		).resolves.toBe(0);
		await expect(
			scrubCommand("waive", ["example-org/repo", "labels", "docs", "--reason", "the 403 is a permission wall"], config, d)
		).resolves.toBe(0);
		const chain = readScrubFile(statePath).state!.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("restored");
		expect(markerWrites).toHaveLength(1);
		const [content, sha] = markerWrites[0]!;
		expect(sha).toBe("sha-1");
		expect(content).toEqual({ ...marker.content, chains: [{ repo: "example-org/repo", phase: "restored", id: 11 }] });
	});

	it("the marker is built from a fresh store read, never the command's earlier view (round-3 item 2)", async () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, waivedState());
		const { d, markerWrites } = cliDeps(dir, 50_000);
		const marker = {
			sha: "sha-1",
			content: {
				scrubId: "scrub-1",
				tokenHash: "h",
				user: "repo",
				acquiredAt: "2026-12-01T12:04:00.000Z",
				chains: [{ repo: "example-org/repo", phase: "walked" }]
			}
		};
		(d as unknown as { holdingMarkerRead: () => Promise<unknown> }).holdingMarkerRead = () => Promise.resolve(marker);
		// Both labels must be waived for the walked→restored move that writes the marker.
		await expect(scrubCommand("waive", ["example-org/repo", "labels", "bug", "--reason", "r"], config, d)).resolves.toBe(0);
		expect(markerWrites).toHaveLength(0); // no phase move yet: no marker write
		// The daemon changed the scrub between the command's reads: it added a second chain
		// (aborted). The command's first read sees it; its own store write then moves the
		// walked chain to restored; the marker write's re-read must carry BOTH — the
		// command's move AND the daemon's chain — never a rollback to an earlier view.
		let reads = 0;
		(d as unknown as { readStore: (path: string) => ScrubFileReading }).readStore = (path: string) => {
			reads++;
			// The first read is the file as it stands. Every later read is the file PLUS the
			// daemon's second chain (added once, between the command's first read and its
			// marker write) — so the marker write's re-read sees the command's own restored
			// move AND the daemon's chain, never a rollback to an earlier view.
			const state: ScrubState = JSON.parse(JSON.stringify(readScrubFile(path).state));
			if (reads > 1) {
				const scrub2 = state.scrubs["scrub-1"]!;
				if (!scrub2.chains.some((c) => c.oldId === 12))
					scrub2.chains.push({
						...scrub2.chains[0]!,
						oldId: 12,
						oldName: "example-org/other",
						phase: "aborted",
						abortedAt: "2026-12-01T12:09:00.000Z",
						restoreFailures: {},
						waivedItems: {},
						restoreKinds: {}
					});
			}
			return { status: "ok", state };
		};
		await expect(scrubCommand("waive", ["example-org/repo", "labels", "docs", "--reason", "r"], config, d)).resolves.toBe(0);
		expect(markerWrites).toHaveLength(1);
		const [content] = markerWrites[0]!;
		// The marker's chains are the daemon's OWN state: the restored chain and the
		// daemon's newly aborted second chain — never a rollback to the command's view.
		expect(content.chains).toEqual([
			{ repo: "example-org/repo", phase: "restored", id: 11 },
			{ repo: "example-org/other", phase: "aborted", id: 12 }
		]);
	});

	it("a 409 on the marker write re-reads and retries once (round-4 L10)", async () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, waivedState());
		const { d, markerWrites } = cliDeps(dir, 50_000);
		// The branch marker is ours; the first PUT conflicts (a concurrent write landed),
		// the retry (after the re-read) lands.
		const marker = {
			sha: "sha-1",
			content: {
				scrubId: "scrub-1",
				tokenHash: "h",
				user: "repo",
				acquiredAt: "2026-12-01T12:04:00.000Z",
				chains: [{ repo: "example-org/repo", phase: "walked" }]
			}
		};
		(d as unknown as { holdingMarkerRead: () => Promise<unknown> }).holdingMarkerRead = () => Promise.resolve(marker);
		let puts = 0;
		(d as unknown as { holdingMarkerWrite: (c: unknown, s: string | undefined) => Promise<void> }).holdingMarkerWrite = async (
			content: unknown,
			sha: string | undefined
		) => {
			puts++;
			if (puts === 1) throw Object.assign(new Error("conflict"), { status: 409 });
			markerWrites.push([content as Record<string, unknown>, sha]);
		};
		// Both labels must be waived for the walked→restored move that writes the marker.
		await expect(scrubCommand("waive", ["example-org/repo", "labels", "bug", "--reason", "r"], config, d)).resolves.toBe(0);
		await expect(scrubCommand("waive", ["example-org/repo", "labels", "docs", "--reason", "r"], config, d)).resolves.toBe(0);
		expect(puts).toBe(2); // the conflicting PUT, then the retry
		expect(markerWrites).toHaveLength(1);
		const [content, sha] = markerWrites[0]!;
		expect(sha).toBe("sha-1"); // the retry carries the re-read sha
		expect(content).toMatchObject({ chains: [{ repo: "example-org/repo", phase: "restored" }] });
	});

	it("the audit row is written even when the marker write throws (round-3 item 2)", async () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, waivedState());
		const { d, markerWrites } = cliDeps(dir, 50_000);
		const audits: Array<Record<string, unknown>> = [];
		const dd = {
			...d,
			audit: (e: Record<string, unknown>) => audits.push(e),
			holdingMarkerWrite: async () => {
				throw Object.assign(new Error("409 conflict"), { status: 409 });
			}
		};
		// Both labels must be waived for the phase move that reaches the marker write; the
		// write throws, and the audit rows of BOTH waives stand.
		await expect(scrubCommand("waive", ["example-org/repo", "labels", "bug", "--reason", "r"], config, dd as never)).resolves.toBe(0);
		await expect(scrubCommand("waive", ["example-org/repo", "labels", "docs", "--reason", "r"], config, dd as never)).rejects.toThrow(
			/409 conflict/
		);
		expect(audits).toHaveLength(2);
		expect(audits[0]).toMatchObject({ decision: "scrub-waive", by: "root", detail: expect.stringContaining("bug") });
		expect(audits[1]).toMatchObject({ decision: "scrub-waive", by: "root", detail: expect.stringContaining("docs") });
		expect(markerWrites).toHaveLength(0);
	});

	it("leaves the marker alone when it is not this scrub's", async () => {
		const { dir, statePath, config } = caseDir();
		write(statePath, waivedState());
		const { d, markerWrites } = cliDeps(dir, 50_000);
		(d as unknown as { holdingMarkerRead: () => Promise<unknown> }).holdingMarkerRead = () =>
			Promise.resolve({
				sha: "other",
				content: { scrubId: "other-scrub", tokenHash: "other", chains: [] }
			});
		await expect(scrubCommand("waive", ["example-org/repo", "labels", "bug", "--reason", "r"], config, d)).resolves.toBe(0);
		await expect(scrubCommand("waive", ["example-org/repo", "labels", "docs", "--reason", "r"], config, d)).resolves.toBe(0);
		expect(readScrubFile(statePath).state!.scrubs!["scrub-1"]!.chains[0]!.phase).toBe("restored");
		expect(markerWrites).toHaveLength(0); // a foreign marker is never rewritten by root
	});
});

describe("retention (design #291 §3a: finished and aborted chains are kept 30 days)", () => {
	const T0 = Date.parse("2026-12-01T12:00:00.000Z");
	const DAY = 24 * 60 * 60 * 1000;
	const iso = (ms: number): string => new Date(ms).toISOString();

	const chain = (over: Partial<ChainRecord> = {}): ChainRecord => ({
		oldId: 11,
		oldName: "example-org/repo",
		newId: null,
		maxNumber: 4,
		agent: "repo",
		phase: "snapshotted",
		nextNumber: 1,
		offset: 0,
		halt: null,
		nonce: "nonce-1",
		sessions: [],
		snapshot: null,
		destructionSet: DESTRUCTION_SET,
		npmAck: null,
		delete: { attempted: null, confirmed: null },
		create: { attempted: null, confirmed: null },
		movedOut: {},
		rebuilt: {},
		placeholders: [],
		restoreKinds: {},
		stepsAccepted: [],
		foreign: [],
		dispatches: [],
		waivedItems: {},
		restoreFailures: {},
		secretAccess: null,
		onboarding: null,
		settingsDiffAt: null,
		finishedAt: null,
		abortedAt: null,
		claim: null,
		...over
	});

	const state = (chains: ChainRecord[]): ScrubState => ({
		version: 1,
		clockFloorMs: T0,
		cooldownUntilMs: 0,
		reservation: null,
		scrubs: {
			"scrub-1": {
				scrubId: "scrub-1",
				tokenHash: "h",
				holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0 - 40 * DAY) },
				chains
			}
		}
	});

	const issue = (originalNumber: number): ArchivedIssue => ({
		originalNumber,
		nodeId: `node-${originalNumber}`,
		title: "t",
		body: null,
		state: "open",
		createdAt: null,
		closedAt: null,
		labels: [],
		comments: [],
		archivedAt: iso(T0 - 31 * DAY)
	});

	it("prunes a finished and an aborted chain past 30 days, with their archives; the rest stay", async () => {
		const { statePath } = caseDir();
		const clock = { t: T0 };
		const store = new ScrubStore(statePath, () => clock.t, 0);
		const old = iso(T0 - 31 * DAY);
		write(
			statePath,
			state([
				chain({ oldId: 11, oldName: "example-org/old", phase: "finished", finishedAt: old }),
				chain({ oldId: 12, oldName: "example-org/fresh", phase: "finished", finishedAt: iso(T0 - 1 * DAY) }),
				chain({ oldId: 13, oldName: "example-org/aborted-old", phase: "aborted", abortedAt: old }),
				chain({ oldId: 14, oldName: "example-org/live", phase: "snapshotted" }),
				chain({ oldId: 15, oldName: "example-org/aborted-nostamp", phase: "aborted" }),
				chain({ oldId: 16, oldName: "example-org/exact", phase: "finished", finishedAt: iso(T0 - 30 * DAY) })
			])
		);
		store.read();
		store.appendArchive("example-org/old", issue(1), { scrubId: "scrub-1", oldId: 11 });
		store.appendArchive("example-org/fresh", issue(2), { scrubId: "scrub-1", oldId: 12 });
		store.appendArchive("example-org/aborted-old", issue(3), { scrubId: "scrub-1", oldId: 13 });
		const pruned = await store.prune();
		expect(pruned).toEqual([
			{ scrubId: "scrub-1", chain: "example-org/old" },
			{ scrubId: "scrub-1", chain: "example-org/aborted-old" }
		]);
		// The fresh, the unfinished, the unstamped aborted (nothing to age it from) and the
		// chain on its exact 30th day all stay; the two expired ones and only their archives go.
		const chains = readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains;
		expect(chains.map((c) => c.oldName)).toEqual([
			"example-org/fresh",
			"example-org/live",
			"example-org/aborted-nostamp",
			"example-org/exact"
		]);
		expect(existsSync(store.archivePath("example-org/old", { scrubId: "scrub-1", oldId: 11 }))).toBe(false);
		expect(existsSync(store.archivePath("example-org/aborted-old", { scrubId: "scrub-1", oldId: 13 }))).toBe(false);
		expect(existsSync(store.archivePath("example-org/fresh", { scrubId: "scrub-1", oldId: 12 }))).toBe(true);
		// A second sweep has nothing to do.
		expect(await store.prune()).toEqual([]);
	});

	it("a pruned chain's archive survives when another scrub's chain holds the same repo name (round-3 item 6)", async () => {
		const { statePath } = caseDir();
		const clock = { t: T0 };
		const store = new ScrubStore(statePath, () => clock.t, 0);
		// Scrub A finished its cycle at example-org/repo 31 days ago; scrub B's second cycle
		// has a live chain at the same name. A prunes, but B's chain appends to the same
		// archive file — the sweep must not take it.
		write(statePath, {
			version: 1,
			clockFloorMs: T0,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				a: {
					scrubId: "a",
					tokenHash: "h",
					holdingLock: null,
					chains: [chain({ oldId: 11, oldName: "example-org/repo", phase: "finished", finishedAt: iso(T0 - 31 * DAY) })]
				},
				b: { scrubId: "b", tokenHash: "h2", holdingLock: null, chains: [chain({ oldId: 11, oldName: "example-org/repo", agent: "other" })] }
			}
		});
		store.read();
		writeFileSync(store.archivePath("example-org/repo"), "{}");
		const pruned = await store.prune();
		expect(pruned).toEqual([{ scrubId: "a", chain: "example-org/repo" }]);
		expect(existsSync(store.archivePath("example-org/repo"))).toBe(true); // b's chain still appends here
		const a = readScrubFile(statePath).state.scrubs!.a!.chains;
		const b = readScrubFile(statePath).state.scrubs!.b!.chains;
		expect(a).toHaveLength(0); // the finished chain went
		expect(b).toHaveLength(1); // the live chain stayed
	});

	it("a retired chain with issues in holding survives past 30 days; a finished one goes (round-3 item 1)", async () => {
		const { statePath } = caseDir();
		const clock = { t: T0 };
		const store = new ScrubStore(statePath, () => clock.t, 0);
		const old = iso(T0 - 31 * DAY);
		write(
			statePath,
			state([
				chain({
					oldId: 11,
					oldName: "example-org/retired",
					phase: "aborted",
					abortedAt: old,
					movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0 - 40 * DAY) } }
				}),
				chain({ oldId: 12, oldName: "example-org/retired-empty", phase: "aborted", abortedAt: old }),
				chain({ oldId: 13, oldName: "example-org/finished", phase: "finished", finishedAt: old })
			])
		);
		store.read();
		store.appendArchive("example-org/retired", issue(1), { scrubId: "scrub-1", oldId: 11 });
		const pruned = await store.prune();
		// The retired chain with issues in holding is the only record of them: it survives,
		// however old; the empty retired one and the finished one go.
		expect(pruned).toEqual([
			{ scrubId: "scrub-1", chain: "example-org/retired-empty" },
			{ scrubId: "scrub-1", chain: "example-org/finished" }
		]);
		const chains = readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains;
		expect(chains.map((c) => c.oldName)).toEqual(["example-org/retired"]);
		expect(existsSync(store.archivePath("example-org/retired", { scrubId: "scrub-1", oldId: 11 }))).toBe(true); // the archive stands with it
	});

	it("the sweep rides a scrub call: an expired chain goes on the next action", async () => {
		const { statePath } = caseDir();
		const clock = { t: T0 };
		const store = new ScrubStore(statePath, () => clock.t, 0);
		write(
			statePath,
			state([
				chain({ oldId: 11, oldName: "example-org/old", phase: "finished", finishedAt: iso(T0 - 31 * DAY) }),
				chain({ oldId: 12, oldName: "example-org/live", phase: "snapshotted" })
			])
		);
		store.read();
		const service = new ScrubService(
			store,
			() => undefined,
			() => undefined,
			{ now: () => clock.t }
		);
		await service.handle({ action: "session_status" }, { user: "repo" });
		const chains = readScrubFile(statePath).state.scrubs!["scrub-1"]!.chains;
		expect(chains.map((c) => c.oldName)).toEqual(["example-org/live"]);
		// The sweep left its audit row.
		const rows = vi.mocked(console.log).mock.calls.map(([line]) => JSON.parse(String(line)));
		expect(rows).toContainEqual(
			expect.objectContaining({ decision: "custom", scrub: { action: "prune", scrubId: "scrub-1", chain: "example-org/old" } })
		);
	});
});
