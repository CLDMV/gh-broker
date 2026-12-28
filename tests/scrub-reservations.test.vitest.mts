/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-reservations.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:39-08:00 (1796802579)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The reservation slot (design #291 §3/§3b): the length formula (fixed waits, margin,
 * clamp), the share calculator and the keep-alive; then the service's reserve — one global
 * slot claimed atomically with the mutex released before the step-boundary wait — plus
 * cancel (the slot held to the original expiry), pending (the id only for the right
 * token), the lapse and its cooldown, and the refusals: kinds not implemented yet,
 * protected/holding repos, rename redirects, one unfinished chain per repo, a scrub id
 * under another token, and a failed store write leaving nothing behind.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubRefusal, ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import {
	countLiveSessions,
	destructionGrown,
	destructionSummary,
	globalShare,
	hashToken,
	keepAliveUntil,
	liveShares,
	nextStepBoundary,
	pacificStamp,
	remainingReservations,
	sessionLengthSeconds,
	sessionLiveUntil,
	scrubLimits
} from "../src/scrub/reservations.ts";
import { emptyScrubState, type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { scrubGithub, type ScrubGithub } from "../src/scrub/github.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-reservations-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const T0 = Date.parse("2026-12-01T12:00:00.000Z"); // an exact 30 s step boundary
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

// No nulls by default (null is the walk cap, which the consume refuses) — the cap
// behaviour itself is tested with explicit nulls below.
const READ_SET = (over: Record<string, unknown> = {}) => ({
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
	stars: 2,
	stops: { archived: false, format: "sha1", immutable: [] },
	watchers: 2,
	...over
});

function harness() {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	const clock = { t: T0 };
	// Zero CREATION cooldown (the fresh-store one slice 1 tests); the service keeps the
	// configured 120 s for lapses, voids, consumes and cancels.
	const store = new ScrubStore(statePath, () => clock.t, 0);
	const sleep = vi.fn(async (ms: number) => {
		clock.t += ms;
	});
	const gate = { authorizeOnce: vi.fn(() => ({ otp: "single-use" as const })), lastScrubStep: vi.fn(() => 4242) };
	const github: ScrubGithub = {
		identity: vi.fn(async (fullName: string) => {
			if (fullName === "example-org/repo") return { id: 11, fullName: "example-org/repo" };
			if (fullName === "example-org/holding") return { id: 2, fullName: "example-org/holding" };
			if (fullName === "example-org/infra") return { id: 1, fullName: "example-org/infra" };
			return undefined;
		}),
		maxIssueNumber: vi.fn(async () => 7),
		pullCount: vi.fn(async () => 0),
		destructionSet: vi.fn(async () => READ_SET()),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => undefined),
		writeHoldingMarker: vi.fn(async () => {}),
		// Round-DC: the owner-list coverage check's seams — the org's list sees the repo
		// (the coverage proof passes), and the token's login is not the repo's owner (the
		// org route).
		authenticatedLogin: vi.fn(async () => "scrub-bot"),
		ownerRepoList: vi.fn(async () => [{ id: 11, fullName: "example-org/repo" }]),
		npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] })),
		allIssues: vi.fn(async () => ({ count: 0, lowest: undefined })),
		maxIssueNumber: vi.fn(async () => undefined)
	};
	const repoIds = { holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" };
	const service = new ScrubService(
		store,
		() => repoIds,
		() => undefined,
		{
			gate,
			github,
			now: () => clock.t,
			sleep
		}
	);
	const caller = { user: "repo", connection: "c1a2b3c4d5e6f7a8" };
	/** Handle a call and unwrap the outcome's result (the audit context rides beside it). */
	const call = (args: Record<string, unknown>, who: { user: string; connection?: string } = caller): Promise<unknown> =>
		service.handle(args, who).then((o) => o.result);
	const reserveArgs = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
		action: "reserve",
		kind: "open",
		owner: "example-org",
		repo: "repo",
		session: "sess-1",
		scrubToken: "tok-1",
		...(over.kind === undefined ? { scrubId: "scrub-1", budgets: { transfersOut: 10 } } : {}),
		...over
	});
	/** Seed the store file directly (as the CLI would write it), then make the store re-read it. */
	const seed = (state: ScrubState): void => {
		writeScrubFile(statePath, state, OWNER);
		store.read();
	};
	const readState = (): ScrubState => readScrubFile(statePath).state;
	return { dir, statePath, clock, store, sleep, gate, github, service, caller, call, reserveArgs, seed, readState };
}

/** The audit lines (console.log JSON) written so far. */
const auditLines = (): Array<Record<string, unknown>> => vi.mocked(console.log).mock.calls.map(([line]) => JSON.parse(String(line)));

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

/** A chain record for seeding: repo 11 at example-org/repo, one live session. */
const chainFixture = (over: Partial<ChainRecord> = {}): ChainRecord => ({
	oldId: 11,
	oldName: "example-org/repo",
	newId: null,
	maxNumber: 7,
	agent: "repo",
	phase: "open",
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

describe("the length formula", () => {
	const limits = scrubLimits();
	it("pacing loses to the cap, fixed waits and margin apply, and the result is ceiled", () => {
		// sum 10: pacing 10×2 = 20 s; cap 10/500×3600 = 72 s; fixed waits for a first open
		// (delete + npm ack) = 2×(120+900+30) + 1800 = 3900; (72+3900)×1.25 = 4965.
		expect(sessionLengthSeconds({ transfersOut: 10 }, 2, 500, limits)).toBe(4965);
	});

	it("pacing dominates when the budgets are large enough", () => {
		// sum 500: pacing 1000 s vs cap 3600 s → cap wins. sum 1000: pacing 2000 s vs 7200 → cap.
		// sum 2000: pacing 4000 vs 14400 → cap. pacing wins only above sum ≈ 2778.
		const big = sessionLengthSeconds({ a: 5000 }, 0, 500, { ...limits, onboardingAllowanceSeconds: 0 });
		// pacing 10000 vs cap 36000 → 36000 × 1.25 = 45000 → clamped to maxSeconds.
		expect(big).toBe(limits.maxSeconds);
	});

	it("clamps to minSeconds when nothing buys time", () => {
		const tight = { ...limits, minSeconds: 900, maxSeconds: 21600, onboardingAllowanceSeconds: 0 };
		expect(sessionLengthSeconds({}, 0, 500, tight)).toBe(900);
	});

	it("counts the fixed waits from the reservations the chain still needs", () => {
		const chain = chainFixture({ delete: { attempted: null, confirmed: "2026-12-01T13:00:00.000Z" }, npmAck: null });
		// delete confirmed, ack pending → 1 remaining: 1×1050 + 1800 = 2850 fixed.
		expect(remainingReservations(chain)).toBe(1);
		const sum = 10;
		const expected = Math.ceil((Math.max(sum * 2, (sum / 500) * 3600) + 2850) * 1.25);
		expect(sessionLengthSeconds({ transfersOut: sum }, 1, 500, limits)).toBe(expected);
		expect(remainingReservations(undefined)).toBe(2);
		expect(remainingReservations(chainFixture({ phase: "finished" }))).toBe(0);
	});
});

describe("the share calculator", () => {
	it("gives the next session the cap minus the shares the live sessions hold (round-2 item 9)", () => {
		expect(globalShare(500, [], 1)).toBe(500);
		expect(globalShare(500, [250], 1)).toBe(250);
		expect(
			globalShare(
				500,
				Array.from({ length: 19 }, () => 25),
				1
			)
		).toBe(25);
	});

	it("refuses when too little is left, so the sum of the live shares never exceeds the cap", () => {
		// At the floor (1 write/hour) the last session still fits; below it the reserve
		// refuses with undefined and the caller turns it into a clear refusal.
		expect(
			globalShare(
				500,
				Array.from({ length: 499 }, () => 1),
				1
			)
		).toBe(1);
		expect(
			globalShare(
				500,
				Array.from({ length: 500 }, () => 1),
				1
			)
		).toBeUndefined();
		// The invariant: a session's share is what the live ones left, so the held total
		// never passes the cap — and once it is committed, the next reserve is refused.
		const held = [300, 100, 50];
		let taken = held.reduce((a, b) => a + b, 0);
		const share = globalShare(500, held, 1);
		expect(share).toBe(50); // 500 - 450
		taken += share;
		expect(taken).toBeLessThanOrEqual(500);
		expect(globalShare(500, [...held, share], 1)).toBeUndefined();
	});

	it("the exclusion is by scrub id plus chain id, never by repo id alone (round-3 item 3)", () => {
		// Scrub a holds two chains (a second cycle at another repo id's name); scrub b holds
		// one at oldId 11 too. Excluding scrub a's chain 11 must leave a's chain 12 and b's
		// chain 11 in the sum — a repo id alone would exclude both 11s.
		const state: ScrubState = {
			version: 1,
			clockFloorMs: T0,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				a: {
					scrubId: "a",
					tokenHash: "h",
					holdingLock: null,
					chains: [
						chainFixture({
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 60_000), declared: {}, remaining: {}, globalShare: 300 }]
						}),
						chainFixture({
							oldId: 12,
							oldName: "example-org/other",
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 60_000), declared: {}, remaining: {}, globalShare: 100 }]
						})
					]
				},
				b: {
					scrubId: "b",
					tokenHash: "h2",
					holdingLock: null,
					chains: [
						chainFixture({
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 60_000), declared: {}, remaining: {}, globalShare: 50 }]
						})
					]
				}
			}
		};
		expect(liveShares(state, T0, 500)).toEqual([300, 100, 50]);
		expect(liveShares(state, T0, 500, { scrubId: "a", chainOldId: 11 })).toEqual([100, 50]);
		expect(liveShares(state, T0, 500, { scrubId: "b", chainOldId: 11 })).toEqual([300, 100]);
	});

	it("abort closes the chain's live sessions and frees their share (round-4 M-F/R3)", async () => {
		const h = harness();
		// A first chain reserves and opens: its session holds a share of the cap.
		const first = (await h.call(h.reserveArgs(), h.caller)) as { detail: { reservation: { id: string } } };
		const gh = h.github as unknown as Record<string, ReturnType<typeof vi.fn>>;
		gh.readSnapshot = vi.fn(async () => ({
			kinds: { meta: {}, features: {}, default_branch: "main", merge: {}, labels: [], milestones: [] },
			issueState: {},
			orgSecretAccess: { actions: [], dependabot: [], variables: [] }
		}));
		gh.maxIssueNumber = vi.fn(async () => 7);
		await h.call({
			action: "session_open",
			reservationId: first.detail.reservation.id,
			otp: "123456",
			session: "sess-1",
			scrubToken: "tok-1"
		});
		// A second chain at another repo reserves: the leftover is the cap minus the first
		// session's share (500) — refused at the floor. (The open's lapse set the slot
		// cooldown; the clock moves past it first.)
		h.clock.t += 120_000 + 1;
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 13, fullName: "example-org/other" });
		await expect(h.call(h.reserveArgs({ repo: "other" }), h.caller)).rejects.toThrow(/cannot give this session its/);
		// The REAL abort: the first chain aborts and its sessions close with it.
		await expect(h.call({ action: "abort", scrubToken: "tok-1" }, h.caller)).resolves.toBeTruthy();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("aborted");
		for (const s of chain.sessions) expect(s.closedAt).not.toBeUndefined(); // every session closed
		// The share freed: the second chain's reserve now gets the full cap.
		const out = (await h.call(h.reserveArgs({ repo: "other" }), h.caller)) as { detail: Record<string, unknown> };
		expect(out.detail.globalShare).toBe(500);
	});

	it("finish closes the chain's live sessions and frees their share (round-4 M-F/R3)", async () => {
		const h = harness();
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
					chains: [
						chainFixture({
							phase: "actions-on",
							secretAccess: { at: iso(T0), done: [] },
							// The onboarding run: bound, and the run-state read concludes success.
							onboarding: { workflow: "onboarding.yml", repo: "example-org/example-repo", runId: 5, bound: true, dispatchedAt: iso(T0) },
							snapshot: {
								takenAt: iso(T0),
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
							},
							restoreKinds: {
								features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
								default_branch: ["main"],
								labels: [],
								milestones: [],
								meta: [],
								merge: [],
								custom_properties: [],
								variables: [],
								environments: [],
								webhooks: [],
								collaborators: [],
								teams: [],
								actions: []
							},
							sessions: [
								{
									openedAt: iso(T0),
									expiresAt: iso(T0 + 600_000),
									declared: { transfersOut: 5 },
									remaining: { transfersOut: 5 },
									globalShare: 500
								}
							]
						})
					]
				}
			}
		});
		(h.github as unknown as Record<string, ReturnType<typeof vi.fn>>).runState = vi.fn(async () => ({
			status: "completed",
			conclusion: "success"
		}));
		await expect(h.call({ action: "finish", scrubToken: "tok-1" }, h.caller)).resolves.toBeTruthy();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("finished");
		for (const s of chain.sessions) expect(s.closedAt).not.toBeUndefined();
		// The share freed: a new chain's reserve gets the full cap.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 13, fullName: "example-org/other" });
		const out = (await h.call(h.reserveArgs({ repo: "other" }), h.caller)) as { detail: Record<string, unknown> };
		expect(out.detail.globalShare).toBe(500);
	});

	it("retire closes the chain's live sessions and frees their share (round-4 M-F/R3)", async () => {
		const h = harness();
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
					chains: [
						chainFixture({
							phase: "open",
							sessions: [
								{
									openedAt: iso(T0),
									expiresAt: iso(T0 + 600_000),
									declared: { transfersOut: 5 },
									remaining: { transfersOut: 5 },
									globalShare: 500
								}
							]
						})
					]
				}
			}
		});
		const cliDeps = {
			log: () => {},
			error: () => {},
			now: () => T0,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState) => writeScrubFile(path, state, OWNER),
			rename: (from: string, to: string) => renameSync(from, to),
			readArchive: () => "",
			holdingIssueCount: async () => 0,
			holdingMarkerRead: async () => undefined,
			holdingMarkerWrite: async () => {},
			audit: () => {},
			identity: async () => undefined
		};
		await expect(
			scrubCommand("retire", ["example-org/repo"], { otp: { statePath: join(h.dir, "otp-state.json") } }, cliDeps as never)
		).resolves.toBe(0);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("aborted");
		for (const s of chain.sessions) expect(s.closedAt).not.toBeUndefined();
		// The share freed: a new chain's reserve gets the full cap.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 13, fullName: "example-org/other" });
		const out = (await h.call(h.reserveArgs({ repo: "other" }), h.caller)) as { detail: Record<string, unknown> };
		expect(out.detail.globalShare).toBe(500);
	});

	it("counts live sessions across every scrub, never expired ones", () => {
		const state: ScrubState = {
			version: 1,
			clockFloorMs: T0,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				a: {
					scrubId: "a",
					tokenHash: "h",
					holdingLock: null,
					chains: [
						chainFixture({
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 60_000), declared: {}, remaining: {}, globalShare: 500 }]
						})
					]
				},
				b: {
					scrubId: "b",
					tokenHash: "h",
					holdingLock: null,
					chains: [
						chainFixture({
							oldId: 12,
							oldName: "example-org/other",
							sessions: [
								{ openedAt: iso(T0), expiresAt: iso(T0 + 60_000), declared: {}, remaining: {}, globalShare: 500 },
								{ openedAt: iso(T0), expiresAt: iso(T0 - 60_000), declared: {}, remaining: {} }
							]
						})
					]
				}
			}
		};
		expect(countLiveSessions(state, T0)).toBe(2);
	});

	it("the keep-alive extends a session to a pending delete or npm_ack reservation's expiry, never beyond", () => {
		const chain = chainFixture({
			sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 60_000), declared: {}, remaining: {}, globalShare: 500 }]
		});
		const state = (reservation: ScrubState["reservation"]): ScrubState => ({
			version: 1,
			clockFloorMs: T0,
			cooldownUntilMs: 0,
			reservation,
			scrubs: {}
		});
		const deleteReservation = {
			id: "r1",
			kind: "delete" as const,
			owner: "example-org",
			repo: "repo",
			agent: "repo",
			connectionId: "c1",
			session: "s",
			tokenHash: "h",
			createdAt: iso(T0),
			expiresAt: iso(T0 + 600_000),
			issueCount: 0,
			npmProvenance: false,
			destructionSet: READ_SET()
		};
		expect(keepAliveUntil(chain, state(deleteReservation))).toBe(T0 + 600_000);
		expect(sessionLiveUntil(chain, chain.sessions[0]!, state(deleteReservation))).toBe(T0 + 600_000);
		// An open reservation keeps nothing alive.
		const openReservation = {
			...deleteReservation,
			kind: "open" as const,
			scrubId: "a",
			budgets: {},
			sessionLengthSeconds: 900,
			continuation: false,
			globalShare: 500
		};
		expect(keepAliveUntil(chain, state(openReservation as ScrubState["reservation"]))).toBeUndefined();
		expect(sessionLiveUntil(chain, chain.sessions[0]!, state(null))).toBe(T0 + 60_000);
		// A reservation for another repo keeps nothing alive either.
		const elsewhere = { ...deleteReservation, owner: "example-org", repo: "other" };
		expect(keepAliveUntil(chain, state(elsewhere))).toBeUndefined();
	});

	it("a persisted session with no stored share counts as the full cap (round-3 item 8)", () => {
		const state: ScrubState = {
			version: 1,
			clockFloorMs: T0,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				a: {
					scrubId: "a",
					tokenHash: "h",
					holdingLock: null,
					chains: [
						chainFixture({
							// A session opened before the share existed: no globalShare at all.
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 60_000), declared: {}, remaining: {} }]
						})
					]
				}
			}
		};
		// It holds the whole cap: a new reserve finds nothing left.
		expect(liveShares(state, T0, 500)).toEqual([500]);
	});

	it("the floor is the session's own: the share that fits its writes within maxSeconds (round-3 item 8)", () => {
		// The reserve refuses below the session's own floor, not a global constant: with
		// budgets {transfersOut: 10} the floor is ceil(10*3600/21600) = 2, so a leftover of
		// 1 refuses and a leftover of 2 fits.
		const share = globalShare(500, [498], 2);
		expect(share).toBe(2); // exactly the floor: allowed
		expect(globalShare(500, [499], 2)).toBeUndefined(); // below the floor: refused
		// A session with no declared writes needs no share: any positive leftover works.
		expect(globalShare(500, [499], 0)).toBe(1);
	});

	it("the floor includes the fixed waits and the margin (round-4 L7)", async () => {
		const h = harness();
		// The defaults: 2 remaining reservations x (120 cooldown + 900 reservation + 30)
		// + 1800 onboarding = 3900 fixed waits; the margin-25 budget: 21600/1.25 - 3900 =
		// 13380; the floor for sum 10: ceil(36000/13380) = 3.
		const floor = Math.ceil((10 * 3600) / (21600 / 1.25 - 3900));
		expect(floor).toBe(3);
		// A live session holding exactly cap - 14 leaves the floor: the reserve fits.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 13, fullName: "example-org/repo" });
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				other: {
					scrubId: "other",
					tokenHash: "h2",
					holdingLock: null,
					chains: [
						chainFixture({
							oldId: 12,
							oldName: "example-org/held",
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 600_000), declared: {}, remaining: {}, globalShare: 500 - floor }]
						})
					]
				}
			}
		});
		const out = (await h.call(h.reserveArgs({ budgets: { transfersOut: 10 } }), h.caller)) as { detail: Record<string, unknown> };
		expect(out.detail.globalShare).toBe(floor); // exactly the floor: allowed
		// One more held op: below the floor, refused.
		const h2 = harness();
		(h2.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 13, fullName: "example-org/repo" });
		h2.seed({
			...emptyScrubState(T0),
			scrubs: {
				other: {
					scrubId: "other",
					tokenHash: "h2",
					holdingLock: null,
					chains: [
						chainFixture({
							oldId: 12,
							oldName: "example-org/held",
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 600_000), declared: {}, remaining: {}, globalShare: 500 - floor + 1 }]
						})
					]
				}
			}
		});
		await expect(h2.call(h2.reserveArgs({ budgets: { transfersOut: 10 } }), h2.caller)).rejects.toThrow(
			/cannot give this session its 3\/h floor/
		);
	});

	it("a plan with no writes needs no share, and one that cannot fit names it (round-4 L7)", async () => {
		// budgets {}: the floor is 0 — any positive leftover works. A holder at 499 leaves 1.
		const h = harness();
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 13, fullName: "example-org/repo" });
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				other: {
					scrubId: "other",
					tokenHash: "h2",
					holdingLock: null,
					chains: [
						chainFixture({
							oldId: 12,
							oldName: "example-org/held",
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 600_000), declared: {}, remaining: {}, globalShare: 499 }]
						})
					]
				}
			}
		});
		const out = (await h.call(h.reserveArgs({ budgets: {} }), h.caller)) as { detail: Record<string, unknown> };
		expect(out.detail.globalShare).toBe(1);
		// The no-fit case: an onboarding allowance so large that no share fits.
		const h2 = harness();
		h2.seed({
			...emptyScrubState(T0),
			scrubs: {
				other: {
					scrubId: "other",
					tokenHash: "h2",
					holdingLock: null,
					chains: [
						chainFixture({
							oldId: 12,
							oldName: "example-org/held",
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 600_000), declared: {}, remaining: {}, globalShare: 499 }]
						})
					]
				}
			}
		});
		const service2 = new ScrubService(
			h2.store,
			() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
			() => undefined,
			{
				gate: h2.gate,
				github: h2.github,
				now: () => h2.clock.t,
				sleep: h2.sleep,
				limits: { ...scrubLimits(), onboardingAllowanceSeconds: 16000 }
			}
		);
		(h2.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 13, fullName: "example-org/repo" });
		await expect(service2.handle(h2.reserveArgs({ budgets: { transfersOut: 10 } }), h2.caller)).rejects.toThrow(
			/no share can fit; finish or retire a chain, or have root raise maxSeconds/
		);
	});

	it("a chain's own sessions do not count against its continuation (round-2 item 9)", () => {
		const state: ScrubState = {
			version: 1,
			clockFloorMs: T0,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				a: {
					scrubId: "a",
					tokenHash: "h",
					holdingLock: null,
					chains: [
						chainFixture({
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 60_000), declared: {}, remaining: {}, globalShare: 500 }]
						}),
						chainFixture({
							oldId: 12,
							oldName: "example-org/other",
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 60_000), declared: {}, remaining: {}, globalShare: 200 }]
						})
					]
				}
			}
		};
		// Without the exclusion both live sessions hold; excluding scrub a's chain 11 leaves
		// the other chain's 200 — the continuation of chain 11 inherits its own 500.
		expect(liveShares(state, T0, 500)).toEqual([500, 200]);
		expect(liveShares(state, T0, 500, { scrubId: "a", chainOldId: 11 })).toEqual([200]);
	});
});

describe("the destruction set helpers", () => {
	it("growth is a count that rose or a flag that turned on; a change to or from null counts too", () => {
		const base = READ_SET();
		expect(destructionGrown(base, READ_SET())).toBe(false);
		expect(destructionGrown(base, READ_SET({ forks: 1 }))).toBe(true);
		expect(destructionGrown(base, READ_SET({ wiki: true }))).toBe(true);
		expect(destructionGrown(base, READ_SET({ stars: 1 }))).toBe(false); // shrinking is not growth
		// A field that became unreadable (or capped) may be hiding growth — it voids.
		expect(destructionGrown(READ_SET({ pullRequests: 5 }), READ_SET({ pullRequests: null }))).toBe(true);
		// A field that became readable brought growth into the open — it voids too.
		expect(destructionGrown(READ_SET({ pullRequests: null }), READ_SET({ pullRequests: 5 }))).toBe(true);
		// Unread on both sides: nothing to compare, no growth.
		expect(destructionGrown(READ_SET({ pullRequests: null }), READ_SET({ pullRequests: null }))).toBe(false);
		expect(
			destructionGrown(
				READ_SET({ secrets: { repo: 1, environment: null, dependabot: null, codespaces: null } }),
				READ_SET({ secrets: { repo: 2, environment: null, dependabot: null, codespaces: null } })
			)
		).toBe(true);
		// A secret count that became unreadable voids the same way.
		expect(
			destructionGrown(
				READ_SET({ secrets: { repo: 1, environment: null, dependabot: null, codespaces: null } }),
				READ_SET({ secrets: { repo: null, environment: null, dependabot: null, codespaces: null } })
			)
		).toBe(true);
	});

	it("the summary lists what was read and marks the rest", () => {
		const line = destructionSummary(READ_SET());
		// The null-free fixture reads every field: nothing is marked not-yet-read.
		expect(line).toContain(
			"Lost if the repo is deleted: 0 forks, 0 pull requests, 0 discussions, 0 projects, 0 releases, 0 release assets, 0 packages, 0 Actions artifacts, 0 security advisories, 0 deploy keys, 2 stars, 2 watchers, 0 repo secrets, 0 environment secrets, 0 Dependabot secrets, 0 Codespaces secrets; wiki none, pages none."
		);
		// A null field is the walk cap: the summary marks it not yet read.
		const capped = destructionSummary(READ_SET({ pullRequests: null }));
		expect(capped).toContain("Not yet read: pull requests.");
	});
});

describe("the stamps and hashes", () => {
	it("the next step boundary is strictly after now", () => {
		expect(nextStepBoundary(T0)).toBe(T0 + 30_000);
		expect(nextStepBoundary(T0 + 1)).toBe(T0 + 30_000);
		expect(nextStepBoundary(T0 + 30_000)).toBe(T0 + 60_000);
	});

	it("the token hash is sha256 hex, stable per token", () => {
		expect(hashToken("tok-1")).toBe(hashToken("tok-1"));
		expect(hashToken("tok-1")).toMatch(/^[0-9a-f]{64}$/);
		expect(hashToken("tok-1")).not.toBe(hashToken("tok-2"));
	});

	it("the expiry is shown in Pacific time with the zone", () => {
		// 12:15:30Z on Dec 1 is 04:15:30 PST (UTC-8).
		expect(pacificStamp("2026-12-01T12:15:30.000Z")).toMatch(/Dec 1, 2026, 4:15:30 AM PST/);
		// A summer instant is PDT.
		expect(pacificStamp("2026-07-01T12:15:30.000Z")).toMatch(/PDT/);
	});
});

const iso = (ms: number): string => new Date(ms).toISOString();

describe("reserve", () => {
	it("claims the slot, waits out the step boundary, and returns the three first lines", async () => {
		const h = harness();
		const outcome = await h.service.handle(h.reserveArgs(), h.caller);
		const out = outcome.result as { summary: string[]; detail: Record<string, unknown> };
		// The wait: until the next step boundary after the call, with the mutex released.
		expect(h.sleep).toHaveBeenCalledWith(30_000);
		const [line1, line2, line3] = out.summary;
		const reservation = h.readState().reservation!;
		expect(line1).toBe(
			`SCRUB OPEN example-org/repo (id 11) — reservation ${reservation.id} — session sess-1 (self-reported), connection c1a2`
		);
		// The null-free fixture reads every field: the line lists them all, none marked.
		expect(line2).toContain(
			"Lost if the repo is deleted: 0 forks, 0 pull requests, 0 discussions, 0 projects, 0 releases, 0 release assets, 0 packages, 0 Actions artifacts, 0 security advisories, 0 deploy keys, 2 stars, 2 watchers, 0 repo secrets, 0 environment secrets, 0 Dependabot secrets, 0 Codespaces secrets; wiki none, pages none."
		);
		expect(line2).not.toContain("Not yet read:");
		expect(line2).toContain("point of no return: the first issue transfer out. Abort renumbers returned issues.");
		expect(line3).toMatch(/^Give ONE code from the gh-broker SCRUB authenticator entry, only in reply to this call, before .+ PST\.$/);
		// The detail carries the budgets, the length they buy, and the full set.
		expect(out.detail.budgets).toEqual({ transfersOut: 10 });
		expect(out.detail.sessionLengthSeconds).toBe(4965);
		expect(out.detail.globalShare).toBe(500);
		// The slot: the reservation pending, createdAt on the boundary, the 15-minute hold.
		expect(reservation.kind).toBe("open");
		expect(reservation.createdAt).toBe(iso(T0 + 30_000));
		expect(reservation.expiresAt).toBe(iso(T0 + 30_000 + 900_000));
		expect(reservation.tokenHash).toBe(hashToken("tok-1"));
		expect(reservation.connectionId).toBe(h.caller.connection);
		// The audit context rides on the outcome, per call.
		expect(outcome.audit).toMatchObject({ action: "reserve", scrubId: "scrub-1", session: "sess-1" });
	});

	it("the share is what the live sessions left, and rides on the reservation (round-2 item 9)", async () => {
		const h = harness();
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				other: {
					scrubId: "other",
					tokenHash: "h",
					holdingLock: null,
					chains: [
						chainFixture({
							oldId: 12,
							oldName: "example-org/other",
							agent: "repo",
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 600_000), declared: {}, remaining: {}, globalShare: 300 }]
						})
					]
				}
			}
		});
		const out = (await h.call(h.reserveArgs(), h.caller)) as { detail: Record<string, unknown> };
		expect(out.detail.globalShare).toBe(200); // 500 - the 300 the live session holds
		expect(h.readState().reservation!.globalShare).toBe(200);
	});

	it("a reserve is refused when the live sessions have committed the whole cap", async () => {
		const h = harness();
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				other: {
					scrubId: "other",
					tokenHash: "h",
					holdingLock: null,
					chains: [
						chainFixture({
							oldId: 12,
							oldName: "example-org/other",
							agent: "repo",
							sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 600_000), declared: {}, remaining: {}, globalShare: 500 }]
						})
					]
				}
			}
		});
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(/cannot give this session its 3\/h floor/);
		expect(h.readState().reservation).toBeNull(); // nothing was reserved
	});

	it("a real 404 through repoIdentity refuses the reserve (round-3 item 9)", async () => {
		// The identity read runs through the real seam's repoIdentity, whose octokit
		// answers a genuine 404: the reserve refuses with the user's view, nothing recorded.
		const h2 = harness();
		const github: ScrubGithub = {
			...h2.github,
			identity: scrubGithub(
				() => ({
					request: async () => {
						throw Object.assign(new Error("Not Found"), { status: 404 });
					}
				}),
				"example-org/holding"
			).identity
		};
		const service2 = new ScrubService(
			h2.store,
			() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
			() => undefined,
			{
				gate: h2.gate,
				github,
				now: () => h2.clock.t,
				sleep: h2.sleep
			}
		);
		await expect(service2.handle(h2.reserveArgs(), h2.caller)).rejects.toThrow(
			/scrub reserve: no repo at the "owner" and "repo" given \(or the scrub credential cannot see it\)/
		);
		expect(h2.readState().reservation).toBeNull(); // nothing was reserved
	});

	it("a delete reserve under a renamed repo's new name still runs the coverage proof (round-12 item 1)", async () => {
		const h = harness();
		// The repo was renamed (the same id, the owner unchanged) and the reserve names the
		// NEW name: the chain is found by the id at the name, and the coverage proof still
		// runs — an owner list without the id refuses the reserve.
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
					chains: [chainFixture({ oldName: "example-org/repo" })]
				}
			}
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) =>
			fullName === "example-org/renamed-repo" ? { id: 11, fullName: "example-org/renamed-repo" } : undefined
		);
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]); // the list without the id
		const refused = await h
			.call(h.reserveArgs({ kind: "delete", scrubToken: "tok-1", session: "sess-1", owner: "example-org", repo: "renamed-repo" }), h.caller)
			.catch((err: unknown) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).message).toMatch(/not visible in a complete owner list/);
		expect(h.readState().reservation).toBeNull();
	});

	it("a delete reserve is refused when the old id is absent from the owner list (round-DC)", async () => {
		const h = harness();
		// A scrub with an unattempted chain: the coverage proof applies to the pre-delete
		// reserve — the reserve requires the old id to appear in a complete owner list — a
		// token that cannot see the repo (the list omits it) is refused up front.
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
					chains: [chainFixture()]
				}
			}
		});
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		const refused = await h
			.call(h.reserveArgs({ kind: "delete", scrubToken: "tok-1", session: "sess-1" }), h.caller)
			.catch((err: unknown) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).message).toMatch(/not visible in a complete owner list/);
		expect(h.readState().reservation).toBeNull(); // nothing was reserved
	});

	it("a delete reserve is refused with the cap's text when the owner list is over the cap (round-12 item 11)", async () => {
		const h = harness();
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
					chains: [chainFixture()]
				}
			}
		});
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("GET /orgs/{org}/repos has more than 1000 items"));
		const refused = await h
			.call(h.reserveArgs({ kind: "delete", scrubToken: "tok-1", session: "sess-1" }), h.caller)
			.catch((err: unknown) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).message).toMatch(/too many to prove coverage/);
	});

	it("a delete reserve is refused when a row has no integer id (round-12 item 5)", async () => {
		const h = harness();
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
					chains: [chainFixture()]
				}
			}
		});
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("a repo row in the owner list has no integer id"));
		const refused = await h
			.call(h.reserveArgs({ kind: "delete", scrubToken: "tok-1", session: "sess-1" }), h.caller)
			.catch((err: unknown) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).message).toMatch(/not visible in a complete owner list/);
	});

	it("the halt refusal comes before the identity read (round-13 item 8)", async () => {
		const h = harness();
		// A halted chain: the reserve must refuse with the halt refusal even when the
		// identity read at the requested name fails — a 5xx must not surface as a raw
		// error past the halt check.
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
					chains: [chainFixture({ phase: "moved-out", halt: { at: iso(T0), reason: "test halt", kind: "foreign" } })]
				}
			}
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));
		const refused = await h
			.call(h.reserveArgs({ kind: "delete", scrubToken: "tok-1", session: "sess-1" }), h.caller)
			.catch((err: unknown) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).message).toMatch(/the chain is halted/);
	});

	it("the coverage proof runs on the chain the reservation lands on (round-13 item 2)", async () => {
		const h = harness();
		// X was example-org/repo (id 11) and was renamed away; Y was example-org/b (id 22)
		// and was renamed to example-org/repo. Y comes first, so the id-or-name claim takes
		// Y — the proof must run for Y's id, not for the name match X, or the reservation
		// lands on a chain the owner list never covered.
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
					chains: [
						chainFixture({ oldId: 22, oldName: "example-org/b", phase: "moved-out" }),
						chainFixture({ oldName: "example-org/repo", phase: "moved-out" })
					]
				}
			}
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 22, fullName: "example-org/repo" });
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "example-org/renamed-x" }]);
		const refused = await h
			.call(h.reserveArgs({ kind: "delete", scrubToken: "tok-1", session: "sess-1" }), h.caller)
			.catch((err: unknown) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).message).toMatch(/not visible in a complete owner list/);
		expect(h.readState().reservation).toBeNull();
	});

	it("the coverage proof uses the org route from the recorded owner type (round-12 item 7)", async () => {
		const h = harness();
		// The owner is an organization whose login differs from the token's user: the list
		// read goes to the org route, and the type is recorded on the chain for the later
		// reads (including the crash reads after the repo is gone).
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
					chains: [chainFixture({ phase: "moved-out" })]
				}
			}
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 11,
			fullName: "example-org/repo",
			ownerType: "Organization"
		});
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "example-org/repo" }]);
		const writeLog: string[] = [];
		const storeAny = h.store as unknown as { write: (s: unknown) => void };
		const origWrite = storeAny.write.bind(h.store);
		storeAny.write = (s: unknown): void => {
			writeLog.push(`scrubs=${Object.keys((s as { scrubs?: Record<string, unknown> }).scrubs ?? {}).join(",")}`);
			origWrite(s);
		};
		await expect(h.call(h.reserveArgs({ kind: "delete", scrubToken: "tok-1", session: "sess-1" }), h.caller)).resolves.toBeTruthy();
		expect(h.github.ownerRepoList).toHaveBeenCalledWith("example-org", true); // the org route
		const stateAfter = h.readState();
		const scrubKeys = Object.keys(stateAfter.scrubs ?? {});
		expect(scrubKeys, `r12 writes: ${writeLog.join(" | ")}`).toContain("scrub-1");
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.ownerType).toBe("Organization"); // recorded
	});

	it("a delete reserve is refused when the owner list cannot be shown complete (round-DC)", async () => {
		const h = harness();
		// A failed page, a rate limit, an over-cap list: the list cannot be shown complete
		// — the coverage is unproven, so the reserve is refused.
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
					chains: [chainFixture()]
				}
			}
		});
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockRejectedValue(Object.assign(new Error("rate limited"), { status: 429 }));
		const refused = await h
			.call(h.reserveArgs({ kind: "delete", scrubToken: "tok-1", session: "sess-1" }), h.caller)
			.catch((err: unknown) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).message).toMatch(/not visible in a complete owner list/);
		expect(h.readState().reservation).toBeNull();
	});

	it("the consuming reserve kinds refuse on their arguments, with their context", async () => {
		const h = harness();
		// A delete/npm_ack reserve names an existing scrub's chain: without the token's scrub
		// it refuses with the target named.
		const refused = await h.call(h.reserveArgs({ kind: "delete", scrubId: undefined }), h.caller).catch((err: unknown) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).scrub).toMatchObject({ action: "reserve" });
	});

	it("argument refusals carry their action's context, so the row is a deny", async () => {
		const h = harness();
		const refused = await h.call({ action: "reserve" }, h.caller).catch((err: unknown) => err);
		expect((refused as ScrubRefusal).scrub).toEqual({ action: "reserve" });
		const cancelled = await h.call({ action: "cancel" }, h.caller).catch((err: unknown) => err);
		expect((cancelled as ScrubRefusal).scrub).toEqual({ action: "cancel" });
	});

	it("a cancel with the wrong token carries the pending reservation's context", async () => {
		const h = harness();
		await h.call(h.reserveArgs(), h.caller);
		const reservation = h.readState().reservation!;
		const refused = await h
			.call({ action: "cancel", reservationId: reservation.id, scrubToken: "wrong" }, h.caller)
			.catch((err: unknown) => err);
		expect((refused as ScrubRefusal).scrub).toMatchObject({ action: "cancel", session: "sess-1", target: "example-org/repo" });
		expect(h.readState().reservation!.id).toBe(reservation.id);
	});

	it("refuses the holding repo and the protected repos, by id (M3)", async () => {
		const h = harness();
		await expect(h.call(h.reserveArgs({ repo: "holding" }), h.caller)).rejects.toThrow(
			/example-org\/holding \(id 2\) is the holding repo or a protected repo/
		);
		await expect(h.call(h.reserveArgs({ repo: "infra" }), h.caller)).rejects.toThrow(
			/example-org\/infra \(id 1\) is the holding repo or a protected repo/
		);
	});

	it("refuses a rename redirect and a missing repo", async () => {
		const h = harness();
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ id: 11, fullName: "example-org/renamed" });
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(/redirects to example-org\/renamed/);
		await expect(h.call(h.reserveArgs({ repo: "missing" }), h.caller)).rejects.toThrow(/no repo at the "owner" and "repo" given/);
	});

	it("refuses a second chain on the same repo, by name or id", async () => {
		const h = harness();
		h.seed({ ...emptyScrubState(T0), scrubs: { s0: { scrubId: "s0", tokenHash: "h", holdingLock: null, chains: [chainFixture()] } } });
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(/already has an unfinished scrub chain \(scrub s0, phase open\)/);
		// The id alone is enough: a chain holding old id 11 under another name.
		h.seed({
			...emptyScrubState(T0),
			scrubs: { s0: { scrubId: "s0", tokenHash: "h", holdingLock: null, chains: [chainFixture({ oldName: "example-org/renamed" })] } }
		});
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(/already has an unfinished scrub chain/);
	});

	it("a continuation reserve refuses a chain that belongs to another agent", async () => {
		const h = harness();
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: null, chains: [chainFixture({ agent: "other" })] }
			}
		});
		await expect(h.call(h.reserveArgs({ continuation: true }), h.caller)).rejects.toThrow(
			/the chain at example-org\/repo belongs to agent other, not repo/
		);
		expect(h.readState().reservation).toBeNull();
	});

	it("refuses a scrub id held under another token", async () => {
		const h = harness();
		h.seed({
			...emptyScrubState(T0),
			scrubs: { "scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("other-token"), holdingLock: null, chains: [] } }
		});
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(/scrub-1 already exists with a different scrub token/);
	});

	it("refuses budgets over maxOps, malformed budgets, and names outside the \u00a74 vocabulary", async () => {
		const h = harness();
		await expect(h.call(h.reserveArgs({ budgets: { madeUp: 5 } }), h.caller)).rejects.toThrow(
			/"budgets" has a name that is not one of this broker's scrub budgets/
		);
		await expect(h.call(h.reserveArgs({ budgets: { transfersOut: 10_001 } }), h.caller)).rejects.toThrow(/sum is over scrub\.maxOps/);
		await expect(h.call(h.reserveArgs({ budgets: { transfersOut: -1 } }), h.caller)).rejects.toThrow(
			/budget "transfersOut" must be a non-negative integer/
		);
		await expect(h.call(h.reserveArgs({ budgets: undefined }), h.caller)).rejects.toThrow(/needs "budgets"/);
	});

	it("refuses a failed destruction read, and reads nothing the agent could set", async () => {
		const h = harness();
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("502"));
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(/destruction set could not be read/);
		expect(h.readState().reservation).toBeNull();
	});

	it("refuses a second reserve while one is pending, naming the holder, coalescing the repeat", async () => {
		const h = harness();
		await h.call(h.reserveArgs(), h.caller);
		await expect(h.call(h.reserveArgs({ session: "sess-2" }), h.caller)).rejects.toThrow(
			/a reservation is already pending: open example-org\/repo for agent repo \(session sess-1, self-reported\)/
		);
		// The refusal carries the holder's context; the repeat within the minute is coalesced.
		const second = await h.call(h.reserveArgs({ session: "sess-2" }), h.caller).catch((err: { coalesced?: boolean }) => err);
		expect((second as { coalesced?: boolean }).coalesced).toBe(true);
		expect(h.readState().reservation!.session).toBe("sess-1");
	});

	it("two concurrent reserves race for the one slot: exactly one wins", async () => {
		const h = harness();
		const first = h.call(h.reserveArgs({ session: "first" }), h.caller);
		const second = h.call(h.reserveArgs({ session: "second" }), { user: "repo", connection: "other-connection-9" });
		const settled = await Promise.allSettled([first, second]);
		const winners = settled.filter((s) => s.status === "fulfilled");
		const losers = settled.filter((s) => s.status === "rejected");
		expect(winners).toHaveLength(1);
		expect(losers).toHaveLength(1);
		expect((losers[0] as PromiseRejectedResult).reason).toMatchObject({ message: expect.stringMatching(/already pending/) });
	});

	it("a failed store write leaves no reservation behind", async () => {
		const h = harness();
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			rmSync(h.dir, { recursive: true, force: true }); // the store's folder vanishes mid-flight
			return { id: 11, fullName: "example-org/repo" };
		});
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(/could not be saved|changed since it was last read/);
		// Nothing pending: the store's next read serves a state with no reservation.
		expect(h.store.read().state.reservation).toBeNull();
		expect(h.sleep).not.toHaveBeenCalled();
	});
});

describe("the store's clock floor", () => {
	it("a reserve is refused while the real clock is behind the floor — its codes could never pass notBefore", async () => {
		const h = harness();
		h.seed({ ...emptyScrubState(T0 + 3_600_000), cooldownUntilMs: 0 }); // the floor is an hour ahead
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(
			/behind the store's clock floor \(2026-12-01T13:00:00\.000Z\).*notBefore.*Nothing was reserved/
		);
		expect(h.readState().reservation).toBeNull();
	});
});

describe("lapse and the cooldown", () => {
	it("a reservation lapses at its expiry; the cooldown runs from the expiry; then a fresh reserve", async () => {
		const h = harness();
		await h.call(h.reserveArgs(), h.caller);
		const expiry = Date.parse(h.readState().reservation!.expiresAt);
		h.clock.t = expiry + 1;
		// The next reserve sees the lapse: the slot is cooling down until expiry + 120 s.
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(/cooling down until/);
		expect(h.readState().reservation).toBeNull();
		expect(h.readState().cooldownUntilMs).toBe(expiry + 120_000);
		// The lapse got its own audit row.
		expect(auditLines().find((l) => String(l.detail).includes("lapsed at its expiry"))).toBeTruthy();
		// Past the cooldown, a fresh reserve runs.
		h.clock.t = expiry + 120_000 + 1;
		await expect(h.call(h.reserveArgs(), h.caller)).resolves.toBeTruthy();
		expect(h.readState().reservation).not.toBeNull();
	});
});

describe("cancel", () => {
	it("withdraws the reservation but keeps the slot until the original expiry plus the cooldown (H1)", async () => {
		const h = harness();
		await h.call(h.reserveArgs(), h.caller);
		const reservation = h.readState().reservation!;
		const out = (await h.call({ action: "cancel", reservationId: reservation.id, scrubToken: "tok-1" }, h.caller)) as {
			cancelled: string;
			slotHeldUntil: string;
			cooldownUntil: string;
		};
		expect(out.cancelled).toBe(reservation.id);
		expect(out.slotHeldUntil).toBe(reservation.expiresAt);
		expect(out.cooldownUntil).toBe(iso(Date.parse(reservation.expiresAt) + 120_000));
		expect(h.readState().reservation).toBeNull();
		// Before the original expiry the slot is still claimed.
		h.clock.t = Date.parse(reservation.expiresAt) - 1;
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(/cooling down until/);
		// And until expiry + cooldown.
		h.clock.t = Date.parse(reservation.expiresAt) + 60_000;
		await expect(h.call(h.reserveArgs(), h.caller)).rejects.toThrow(/cooling down until/);
		h.clock.t = Date.parse(reservation.expiresAt) + 120_000 + 1;
		await expect(h.call(h.reserveArgs(), h.caller)).resolves.toBeTruthy();
	});

	it("refuses a wrong id, a wrong token and another agent, without clearing the slot", async () => {
		const h = harness();
		await h.call(h.reserveArgs(), h.caller);
		const reservation = h.readState().reservation!;
		await expect(h.call({ action: "cancel", reservationId: "nope", scrubToken: "tok-1" }, h.caller)).rejects.toThrow(
			/no pending reservation with this id/
		);
		await expect(h.call({ action: "cancel", reservationId: reservation.id, scrubToken: "wrong" }, h.caller)).rejects.toThrow(
			/scrub token does not match/
		);
		await expect(
			h.call({ action: "cancel", reservationId: reservation.id, scrubToken: "tok-1" }, { user: "other", connection: "c9" })
		).rejects.toThrow(/belongs to agent repo/);
		expect(h.readState().reservation!.id).toBe(reservation.id);
	});
});

describe("pending", () => {
	it("reports the holder without the id, and the id only for the right token", async () => {
		const h = harness();
		// The result also carries the caller's grants (BR review item 4) — none here.
		await expect(h.call({ action: "pending" }, h.caller)).resolves.toEqual({ reservation: null, grants: [] });
		await h.call(h.reserveArgs(), h.caller);
		const reservation = h.readState().reservation!;
		const anonymous = (await h.call({ action: "pending" }, h.caller)) as { reservation: Record<string, unknown> };
		expect(anonymous.reservation).toMatchObject({
			kind: "open",
			repo: "example-org/repo",
			agent: "repo",
			session: "sess-1",
			expired: false
		});
		expect(anonymous.reservation.id).toBeUndefined();
		// A lost reserve response is recovered through pending: the id, then a cancel.
		const known = (await h.call({ action: "pending", scrubToken: "tok-1" }, h.caller)) as { reservation: { id: string } };
		expect(known.reservation.id).toBe(reservation.id);
		await expect(h.call({ action: "pending", scrubToken: "wrong" }, h.caller)).rejects.toThrow(/does not match the pending reservation/);
		// The token refusal carries its scrub context, like every other token refusal.
		const refused = await h.call({ action: "pending", scrubToken: "wrong" }, h.caller).catch((err: unknown) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).scrub).toMatchObject({ action: "pending", target: "example-org/repo" });
	});
});
