/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-open.test.vitest.mts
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
 * The consuming `session_open` (design #291 §3b/§4/§4a): the code spent through
 * `authorizeOnce` with `notBefore = createdAt`, the chain record in phase `open`, the
 * holding lock acquired on the first open of a scrub (SCRUB-LOCK.json, no token in it,
 * a failed write retried and never blocking), and the bindings — the same connection, the
 * same scrub token, no growth in the destruction set. A refusal from a legitimate caller
 * voids the reservation; a wrong id or token doesn't. Plus `session_status`, filled in,
 * without the connection id anywhere.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubRefusal, ScrubService } from "../src/scrub/service.ts";
import { OtpRefusal } from "../src/types.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken, liveShares } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { OtpGate } from "../src/otp/gate.ts";
import { base32Encode, totpAt } from "../src/otp/totp.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-open-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const T0 = Date.parse("2026-12-01T12:00:00.000Z"); // an exact 30 s step boundary
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const KEY = Buffer.from("12345678901234567890", "ascii"); // the normal seed
const KEY2 = Buffer.from("abcdefghijklmnopqrst", "ascii"); // the scrub seed
const SEED = base32Encode(KEY);
const SEED2 = base32Encode(KEY2);

// No nulls: null is the walk cap (unknown total), which the consume now refuses — a
// fixture with nulls would read as a capped read.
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
		identity: vi.fn(async (fullName: string) => (fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo" } : undefined)),
		maxIssueNumber: vi.fn(async () => 7),
		pullCount: vi.fn(async () => 0),
		destructionSet: vi.fn(async () => READ_SET()),
		readSnapshot: vi.fn(async () => ({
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
		})),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => undefined),
		writeHoldingMarker: vi.fn(async () => {})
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
		scrubId: "scrub-1",
		budgets: { transfersOut: 10 },
		...over
	});
	const openArgs = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
		action: "session_open",
		reservationId: "will-be-set",
		otp: "123456",
		session: "sess-1", // the exact name the reserve was made with
		scrubToken: "tok-1",
		...over
	});
	/** Reserve, then return the arguments for its consuming open. */
	const reserveThenOpen = async (over: Record<string, unknown> = {}) => {
		await service.handle(reserveArgs(over), caller);
		const { id } = readScrubFile(statePath).state.reservation!;
		return openArgs({ reservationId: id, ...over });
	};
	/** Seed the store file directly (as the CLI would write it), then make the store re-read it. */
	const seed = (state: ScrubState): void => {
		writeScrubFile(statePath, state, OWNER);
		store.read();
	};
	const readState = (): ScrubState => readScrubFile(statePath).state;
	return {
		dir,
		statePath,
		clock,
		store,
		sleep,
		gate,
		github,
		service,
		caller,
		call,
		reserveArgs,
		openArgs,
		reserveThenOpen,
		seed,
		readState
	};
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** A chain record for seeding: repo 11 at example-org/repo. */
const chainFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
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

const scrubFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	scrubId: "scrub-1",
	tokenHash: hashToken("tok-1"),
	holdingLock: null,
	chains: [],
	...over
});

const deleteReservation = {
	id: "r-del",
	kind: "delete",
	owner: "example-org",
	repo: "repo",
	repoId: 11,
	agent: "repo",
	connectionId: "c1a2b3c4d5e6f7a8",
	session: "sess-1",
	tokenHash: hashToken("tok-1"),
	createdAt: iso(T0),
	expiresAt: iso(T0 + 900_000),
	issueCount: 0,
	npmProvenance: false,
	destructionSet: READ_SET()
};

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

describe("session_open consumes a code and opens the chain", () => {
	it("registers the scrub, creates the chain in phase open, and acquires the lock", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		const outcome = await h.service.handle(args, h.caller);
		const out = outcome.result as {
			scrubId: string;
			chain: { repo: string; repoId: number; phase: string };
			session: { openedAt: string; expiresAt: string; budgets: Record<string, number>; globalShare: number };
			holdingLock: string;
		};
		expect(out.scrubId).toBe("scrub-1");
		// The first open takes the snapshot: the chain lands in snapshotted.
		expect(out.chain).toEqual({ repo: "example-org/repo", repoId: 11, phase: "snapshotted" });
		// The session: fixed times from the reservation's length, the budgets as declared,
		// the share fixed at reserve.
		expect(out.session.name).toBe("sess-1");
		expect(out.session.budgets).toEqual({ transfersOut: 10 });
		expect(out.session.globalShare).toBe(500);
		expect(out.session.expiresAt).toBe(iso(T0 + 30_000 + 4965_000));
		expect(out.holdingLock).toBe("acquired");
		// The code was spent through the gate, with notBefore = the reservation's createdAt.
		expect(h.gate.authorizeOnce).toHaveBeenCalledWith("session_open", "123456", "repo", T0 + 30_000);
		// The store: reservation consumed, cooldown started, scrub + chain + session persisted.
		const state = h.readState();
		expect(state.reservation).toBeNull();
		expect(state.cooldownUntilMs).toBe(T0 + 30_000 + 120_000);
		const scrub = state.scrubs!["scrub-1"]!;
		expect(scrub.tokenHash).toBe(hashToken("tok-1"));
		expect(scrub.holdingLock).toEqual({ scrubId: "scrub-1", acquiredAt: iso(T0 + 30_000), user: "repo" });
		const chain = scrub.chains[0]!;
		expect(chain.phase).toBe("snapshotted");
		expect(chain.snapshot).not.toBeNull(); // the first open's snapshot
		expect(chain.snapshot!.kinds.labels).toEqual([]); // the mocked read's kinds
		expect(chain.oldId).toBe(11);
		expect(chain.maxNumber).toBe(7); // the broker's own read
		expect(chain.sessions).toHaveLength(1);
		expect(chain.sessions[0]!.globalShare).toBe(500);
		expect(chain.stepsAccepted).toEqual([4242]);
		// The visible marker: written for the acquire AND for the phase change (twice), with
		// no token in it.
		expect(h.github.writeHoldingMarker).toHaveBeenCalledTimes(2);
		const [content, sha] = (h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mock.calls[0]!;
		expect(content).toEqual({
			scrubId: "scrub-1",
			tokenHash: hashToken("tok-1"),
			user: "repo",
			chains: [{ repo: "example-org/repo", phase: "open", id: 11 }], // round-6 X8: ids ride every builder
			acquiredAt: iso(T0 + 30_000)
		});
		expect(JSON.stringify(content)).not.toContain("tok-1");
		expect(sha).toBeUndefined(); // a create, not a replace
		// The audit context rides on the outcome, per call.
		expect(outcome.audit).toMatchObject({ action: "session_open", scrubId: "scrub-1", chain: "example-org/repo" });
	});

	it("the same connection with the same token consumes; a different connection voids", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		// Another connection presenting the RIGHT token: refused, and the reservation voids.
		await expect(h.call(args, { user: "repo", connection: "ffffffffffffffff" })).rejects.toThrow(
			/bound to the connection that reserved it/
		);
		expect(h.readState().reservation).toBeNull();
		expect(h.readState().cooldownUntilMs).toBeGreaterThan(T0);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		// Past the void's cooldown, a fresh reserve then consumes on the reserving connection.
		h.clock.t = T0 + 30_000 + 120_000 + 1;
		const args2 = await h.reserveThenOpen();
		await expect(h.call(args2, h.caller)).resolves.toBeTruthy();
	});

	it("a wrong token is refused without voiding, and no code is spent", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		await expect(h.call({ ...args, scrubToken: "wrong" }, h.caller)).rejects.toThrow(/scrub token does not match/);
		const reservation = h.readState().reservation!;
		expect(reservation.id).toBe(args.reservationId);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		// The right token then consumes.
		await expect(h.call(args, h.caller)).resolves.toBeTruthy();
	});

	it("a connection-less caller with the right token is refused, and voids (H2)", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		await expect(h.call(args, { user: "repo" })).rejects.toThrow(/bound to the connection that reserved it/);
		// The right token was presented, so the refusal voids the reservation.
		expect(h.readState().reservation).toBeNull();
	});

	it("a first open whose repo is gone refuses before the code is spent (round-2 item 3)", async () => {
		const h = harness();
		// The repo vanished between the reserve and the open: the identity read answers
		// undefined (a 404 the seam reports as a missing repo) while the holding reads
		// still succeed.
		const args = await h.reserveThenOpen();
		h.github.identity = vi.fn(async () => undefined);
		await expect(h.call(args, h.caller)).rejects.toThrow(/could not be re-read at open/);
		// The code was never presented to the gate: no spend, no counter movement.
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		// The refusal voided the reservation (a legitimate caller's refusal voids it).
		expect(h.readState().reservation).toBeNull();
	});

	it("a code from the step before createdAt is refused without spending it (notBefore)", async () => {
		const h = harness();
		const dir = h.dir;
		const config = {
			listen: "agents:/run/gh-broker/agents",
			upstream: "https://api.githubcopilot.com/mcp/",
			owners: { "example-org": { read: "cred:r", write: "cred:w" } },
			tools: [{ name: "scrub", mode: "write", custom: true, enabled: true }],
			otp: { seed: "cred:otp-seed", statePath: join(dir, "otp-state.json") },
			scrub: { agents: ["repo"], credential: "cred:scrub-pat", otpSeed: "cred:scrub-seed" }
		};
		const secrets = {
			has: () => true,
			resolve: (ref: string) => (ref === "cred:otp-seed" ? SEED : ref === "cred:scrub-seed" ? SEED2 : "token")
		};
		const realGate = new OtpGate(config as never, secrets as never, { now: () => h.clock.t, host: "box" });
		const wired = new ScrubService(
			h.store,
			() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
			() => undefined,
			{
				gate: realGate,
				github: h.github,
				now: () => h.clock.t,
				sleep: h.sleep
			}
		);
		const args = await h.reserveThenOpen();
		// A code generated in the step BEFORE the reservation's createdAt: refused, unspent.
		await expect(wired.handle({ ...args, otp: totpAt(KEY2, h.clock.t - 30_000) }, h.caller)).rejects.toThrow(/predates its reservation/);
		// The step was not spent: the OTP state file does not even exist yet — a notBefore
		// refusal writes nothing (no spend, no failure count).
		expect(existsSync(config.otp.statePath)).toBe(false);
		// The reservation is gone (a legitimate caller's refusal voids it).
		expect(h.readState().reservation).toBeNull();
		// Past the void's cooldown, a fresh reservation and a code from its own step.
		h.clock.t = T0 + 30_000 + 120_000 + 1;
		const args2 = await h.reserveThenOpen();
		await expect(wired.handle({ ...args2, otp: totpAt(KEY2, h.clock.t) }, h.caller)).resolves.toBeTruthy();
		const after = JSON.parse(readFileSync(config.otp.statePath, "utf8")) as { scrub: { lastAcceptedStep: number } };
		expect(after.scrub.lastAcceptedStep).toBe(Math.floor(h.clock.t / 30_000));
	});

	it("a wrong reservation id is refused without voiding", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		await expect(h.call({ ...args, reservationId: "nope" }, h.caller)).rejects.toThrow(/no pending reservation with id nope/);
		expect(h.readState().reservation).not.toBeNull();
	});

	it("a delete-kind reservation never opens (R2: an open code can't delete)", async () => {
		const h = harness();
		h.seed({ ...emptyScrubState(T0), reservation: deleteReservation as ScrubState["reservation"], scrubs: {} });
		await expect(h.call(h.openArgs({ reservationId: "r-del" }), h.caller)).rejects.toThrow(
			/reservation r-del is a delete reservation, not an open one/
		);
		expect(h.readState().reservation).toBeNull(); // voided: the right token was presented
	});

	it("an expired reservation lapses; the open says when it expired and checks no code", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		const expiry = Date.parse(h.readState().reservation!.expiresAt);
		h.clock.t = expiry + 1;
		await expect(h.call(args, h.caller)).rejects.toThrow(/The reservation expired at .+\. The code was not checked\. Reserve again\./);
		expect(h.readState().reservation).toBeNull();
		expect(h.readState().cooldownUntilMs).toBe(expiry + 120_000);
	});

	it("a grown destruction set refuses and voids", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValueOnce(READ_SET({ forks: 3 }));
		await expect(h.call(args, h.caller)).rejects.toThrow(/destruction set grew since the reserve/);
		expect(h.readState().reservation).toBeNull();
	});

	it("a walk-capped destruction read refuses the open consume and leaves the reservation (should-fix 2)", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		// The live re-read capped: pullRequests is unknown — "not grown" cannot be proven,
		// so the code is not spent. The reservation stays: nothing is known to have changed.
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ pullRequests: null }));
		await expect(h.call(args, h.caller)).rejects.toThrow(/the destruction read hit the walk cap — pullRequests is unknown/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled(); // the cap check runs before the code
		expect(h.readState().reservation).toMatchObject({ id: args.reservationId });
	});

	it("the open refuses when the live repo's id is not the reserved one (a name that changed hands)", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		// Same name, different repo: the reservation's id is the anchor.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(h.call(args, h.caller)).rejects.toThrow(/is id 99, not the reserved id 11/);
		expect(h.readState().reservation).toBeNull();
	});

	it("the open-side backstop refuses a chain that appeared after the reserve", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		// Between the reserve and the open, another scrub registered a chain on the repo.
		const state = h.readState();
		h.seed({
			...state,
			scrubs: { ...state.scrubs, s0: { scrubId: "s0", tokenHash: "h", holdingLock: null, chains: [chainFixture()] } }
		});
		await expect(h.call(args, h.caller)).rejects.toThrow(
			/already has an unfinished scrub chain \(scrub s0, phase open\).*one unfinished chain per repo/
		);
		expect(h.readState().reservation).toBeNull(); // voided: the right token was presented
	});

	it("the marker is written only after the store's consume landed", async () => {
		const h = harness();
		let consumedAtMarkerTime: boolean | undefined;
		(h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			consumedAtMarkerTime = h.readState().reservation === null;
		});
		const args = await h.reserveThenOpen();
		await h.call(args, h.caller);
		expect(consumedAtMarkerTime).toBe(true);
	});

	it("maxNumber is the broker's own read; a failed read leaves the reservation, its code not checked", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		await expect(h.call(args, h.caller)).resolves.toBeTruthy();
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.maxNumber).toBe(7);
		// A failed maxNumber read comes before the code, so the reservation stays.
		// Past the first consume's cooldown — and past the first
		// session's own expiry, so its hold on the write cap is gone and the second repo's
		// reserve is not refused (round-2 item 9).
		h.clock.t = T0 + 30_000 + 4_965_000 + 1;
		// A second repo (the one-chain rule keeps the first repo's chain exclusive).
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) =>
			fullName === "example-org/repo"
				? { id: 11, fullName: "example-org/repo" }
				: fullName === "example-org/repo2"
					? { id: 12, fullName: "example-org/repo2" }
					: undefined
		);
		const args2 = await h.reserveThenOpen({ repo: "repo2" });
		(h.github.maxIssueNumber as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("502"));
		await expect(h.call(args2, h.caller)).rejects.toThrow(/highest issue number could not be read/);
		expect(h.gate.authorizeOnce).toHaveBeenCalled();
		expect(h.readState().reservation).toMatchObject({ id: args2.reservationId });
	});

	it("the session name is part of the binding: missing, wrong or case-differing refuses", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		// Missing: an argument error, refused before anything runs.
		const { session: _missing, ...withoutSession } = args;
		await expect(h.call(withoutSession, h.caller)).rejects.toThrow(/needs "reservationId", "session"/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		// Wrong name, right connection and token: refused, and voided (the right token was presented).
		await expect(h.call({ ...args, session: "other-session" }, h.caller)).rejects.toThrow(
			/the session name does not match the reservation — the reserve was made for "sess-1"/
		);
		expect(h.readState().reservation).toBeNull();
		// Exact match: a case difference is a mismatch. Past the void's cooldown first.
		h.clock.t = T0 + 30_000 + 120_000 + 1;
		const args2 = await h.reserveThenOpen();
		await expect(h.call({ ...args2, session: "Sess-1" }, h.caller)).rejects.toThrow(/does not match the reservation/);
	});

	it("wrong-id and wrong-token refusals carry their scrub context (written as deny)", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		const wrongId = await h.call({ ...args, reservationId: "nope" }, h.caller).catch((err: ScrubRefusal) => err);
		expect((wrongId as ScrubRefusal).scrub).toMatchObject({ action: "session_open", session: "sess-1", target: "example-org/repo" });
		const wrongToken = await h.call({ ...args, scrubToken: "wrong" }, h.caller).catch((err: ScrubRefusal) => err);
		expect((wrongToken as ScrubRefusal).scrub).toMatchObject({ action: "session_open", session: "sess-1" });
	});

	it("the code's spend is recorded before the open's write: a failed open can never be consumed", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		// The FINAL write fails (the spend record, write #1, lands).
		const realWrite = h.store.write.bind(h.store);
		let calls = 0;
		h.store.write = ((state: ScrubState) => {
			if (++calls === 2) throw new Error("disk full");
			realWrite(state);
		}) as typeof h.store.write;
		await expect(h.call(args, h.caller)).rejects.toThrow(/the open's write failed \(disk full\) — the code's spend IS recorded/);
		// The reservation is still pending on disk, durably marked spent.
		expect(h.readState().reservation!.spentAt).toBeDefined();
		// A retry with a fresh code: refused, and the reservation voided.
		h.store.write = realWrite;
		await expect(h.call({ ...args, otp: "654321" }, h.caller)).rejects.toThrow(/already spent/);
		expect(h.readState().reservation).toBeNull();
		expect(h.readState().cooldownUntilMs).toBeGreaterThan(T0);
	});

	it("an approval that cannot be marked as used voids the reservation and checks no code", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		const realWrite = h.store.write.bind(h.store);
		let calls = 0;
		h.store.write = ((state: ScrubState) => {
			if (++calls === 1) throw new Error("disk full");
			realWrite(state);
		}) as typeof h.store.write;
		await expect(h.call(args, h.caller)).rejects.toThrow(
			/The approval could not be marked as used \(disk full\), so the code was not checked/
		);
		h.store.write = realWrite;
		// The retry is refused (the void landed in the section's catch), and nothing opened.
		await expect(h.call({ ...args, otp: "654321" }, h.caller)).rejects.toThrow(/no reservation is pending/);
		expect(h.readState().reservation).toBeNull();
		expect(h.readState().scrubs).toEqual({});
	});

	it("the gate's single-use audit rides on the outcome and on the code refusal", async () => {
		const h = harness();
		const outcome = await h.service.handle(await h.reserveThenOpen(), h.caller);
		expect(outcome.otp).toEqual({ otp: "single-use" });
		// A refused code: the ScrubRefusal carries the gate's audit fields. The chain from the
		// first open exists, so the second reserve is a continuation; past its cooldown.
		h.clock.t = T0 + 30_000 + 120_000 + 1;
		const args2 = await h.reserveThenOpen({ continuation: true });
		const stub = h.gate.authorizeOnce as ReturnType<typeof vi.fn>;
		stub.mockImplementationOnce(() => {
			throw new OtpRefusal("OTP code for session_open was not accepted", { otp: "single-use" });
		});
		const refused = await h.call(args2, h.caller).catch((err: unknown) => err);
		expect((refused as ScrubRefusal).otp).toEqual({ otp: "single-use" });
	});

	it("the reads run outside the store mutex: another section runs while a read is pending", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		let releaseIdentity: (v: { id: number; fullName: string }) => void = () => {};
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					releaseIdentity = resolve;
				})
		);
		const order: string[] = [];
		const opening = h.call(args, h.caller).then(() => order.push("open-done"));
		// While the identity read hangs, the store mutex is free: a section runs to completion.
		await expect(
			h.store.run(() => {
				order.push("section");
				return "section";
			})
		).resolves.toBe("section");
		releaseIdentity({ id: 11, fullName: "example-org/repo" });
		await opening;
		expect(order).toEqual(["section", "open-done"]);
	});

	it("the holding marker is recognised by token hash: ours adopts, another's refuses, hash-less refuses", async () => {
		const h = harness();
		// A marker whose token hash is OURS (a resume): adopted, and the marker is updated with its sha.
		(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockResolvedValue({
			sha: "m1",
			content: { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), acquiredAt: iso(T0) }
		});
		const args = await h.reserveThenOpen();
		const out = (await h.call(args, h.caller)) as { holdingLock: string };
		expect(out.holdingLock).toBe("acquired");
		const [, sha] = (h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mock.calls[0]!;
		expect(sha).toBe("m1");
		// A hash-less marker cannot be verified: refused.
		const h2 = harness();
		(h2.github.holdingMarker as ReturnType<typeof vi.fn>).mockResolvedValue({
			sha: "m2",
			content: { scrubId: "old", acquiredAt: iso(T0) }
		});
		const args2 = await h2.reserveThenOpen();
		await expect(h2.call(args2, h2.caller)).rejects.toThrow(/without a token hash \(scrub old\) cannot be verified/);
	});

	it("two interleaved opens: the first's failed final write stops the second (the check runs in the section)", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		// The second write (call 1's final write) fails: the spend record, write #1, lands.
		const realWrite = h.store.write.bind(h.store);
		// The CONSUME write is the one that fails: it clears the reservation while a session
		// lands. (The spent/void writes carry no session yet, so they pass.)
		h.store.write = ((state: ScrubState) => {
			const chain = state.scrubs?.["scrub-1"]?.chains[0];
			if (state.reservation === null && chain && chain.sessions.length > 0) throw new Error("disk full");
			realWrite(state);
		}) as typeof h.store.write;
		// Both opens carry the right token, session and connection; their codes differ.
		const first = h.call({ ...args, otp: "111111" }, h.caller);
		const second = h.call({ ...args, otp: "222222" }, h.caller);
		const settled = await Promise.allSettled([first, second]);
		const rejections = settled.filter((s) => s.status === "rejected") as PromiseRejectedResult[];
		// Both opens are refused: the first's consume write fails (its code was spent and
		// recorded), and the second hits the in-section spent check. The proof of the fix:
		// the SECOND code was never spent, and nothing opened.
		expect(rejections).toHaveLength(2);
		// The second open's refusal (and its void) is what the in-section check produces; the
		// first's consume then refuses on the cleared reservation. Either way the SECOND code
		// was never spent and nothing opened — that is the proof of the fix.
		const messages = rejections.map((r) => (r.reason as Error).message);
		expect(messages.some((m) => m.includes("already spent"))).toBe(true);
		expect(h.gate.authorizeOnce).toHaveBeenCalledTimes(1);
		expect(h.readState().reservation).toBeNull();
		// Section 1 recorded the chain (phase open); the consume failed, so NO SESSION opened
		// — the recovery is a continuation reserve, which reopens and retakes the snapshot.
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions).toEqual([]);
		expect(chain.phase).toBe("open");
	});

	it("a failing holding read does not void a continuation whose chain already holds the lock", async () => {
		const h = harness();
		const first = await h.reserveThenOpen();
		await h.call(first, h.caller);
		(h.github.holdingIssues as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("502"));
		(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("502"));
		h.clock.t = T0 + 30_000 + 120_000 + 1;
		const args = await h.reserveThenOpen({ continuation: true });
		const out = (await h.call(args, h.caller)) as { holdingLock: string };
		expect(out.holdingLock).toBe("held");
	});
});

describe("the holding lock", () => {
	it("refuses when another scrub holds the lock, in the store or on the marker", async () => {
		const h = harness();
		h.seed({
			...emptyScrubState(T0),
			scrubs: { other: { scrubId: "other", tokenHash: "h", holdingLock: { scrubId: "other", acquiredAt: iso(T0) }, chains: [] } }
		});
		const args = await h.reserveThenOpen();
		await expect(h.call(args, h.caller)).rejects.toThrow(/another scrub \(other\) holds the holding lock/);
		expect(h.readState().reservation).toBeNull();
		// The marker says the same thing when the store is quiet.
		const h2 = harness();
		(h2.github.holdingMarker as ReturnType<typeof vi.fn>).mockResolvedValue({
			sha: "m1",
			content: { scrubId: "other", tokenHash: hashToken("other-token"), acquiredAt: iso(T0) }
		});
		const args2 = await h2.reserveThenOpen();
		await expect(h2.call(args2, h2.caller)).rejects.toThrow(/another scrub \(other\) holds the holding lock.*lock-clear other/);
	});

	it("refuses a holding repo that still has issues", async () => {
		const h = harness();
		(h.github.holdingIssues as ReturnType<typeof vi.fn>).mockResolvedValueOnce(3);
		const args = await h.reserveThenOpen();
		await expect(h.call(args, h.caller)).rejects.toThrow(/has at least 3 issue/);
		expect(h.readState().reservation).toBeNull();
	});

	it("a failed marker write is retried once and never blocks the scrub", async () => {
		const h = harness();
		(h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("422"));
		const args = await h.reserveThenOpen();
		await expect(h.call(args, h.caller)).resolves.toBeTruthy();
		// The acquire write failed and was retried (2 calls); the phase change to snapshotted
		// wrote the marker again (the 3rd call).
		expect(h.github.writeHoldingMarker).toHaveBeenCalledTimes(3);
		expect(h.readState().scrubs!["scrub-1"]!.holdingLock).not.toBeNull();
	});

	it("a marker GET that fails at the phase change still writes the holder's user (round-3 item 7)", async () => {
		const h = harness();
		// The acquire's marker read answers, the phase change's fails: the merge cannot
		// carry the user over, so it must come from the store's own holding lock.
		(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("502"));
		const args = await h.reserveThenOpen();
		await h.call(args, h.caller);
		const calls = (h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mock.calls;
		expect(calls).toHaveLength(2);
		expect(calls[1]![0]).toMatchObject({ scrubId: "scrub-1", user: "repo" });
	});
});

describe("continuations", () => {
	it("a continuation appends a session to its chain without re-acquiring the lock", async () => {
		const h = harness();
		const first = await h.reserveThenOpen();
		await h.call(first, h.caller);
		h.clock.t = T0 + 30_000 + 120_000 + 60_000; // past the first consume's cooldown
		const args = await h.reserveThenOpen({ continuation: true });
		const out = (await h.call(args, h.caller)) as { holdingLock: string; session: { openedAt: string } };
		expect(out.holdingLock).toBe("held");
		const state = h.readState();
		const chain = state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions).toHaveLength(2);
		expect(chain.phase).toBe("snapshotted"); // unchanged by the continuation
		expect(h.github.writeHoldingMarker).toHaveBeenCalledTimes(2); // only the first open wrote it (acquire + the phase change)
		expect(h.github.holdingIssues).toHaveBeenCalledTimes(1); // the continuation skips the holding reads
	});

	it("a continuation supersedes the chain's earlier live sessions (round-3 item 2)", async () => {
		const h = harness();
		const first = await h.reserveThenOpen();
		await h.call(first, h.caller);
		const before = h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions;
		expect(before[0]!.closedAt).toBeUndefined();
		h.clock.t = T0 + 30_000 + 120_000 + 60_000; // past the first consume's cooldown
		const args = await h.reserveThenOpen({ continuation: true });
		await h.call(args, h.caller);
		const sessions = h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions;
		expect(sessions).toHaveLength(2);
		// The prior session is stamped superseded at the open: it stops being live, so the
		// chain holds ONE share of the cap — the sum of the live sessions' shares never
		// exceeds what the cap allows (the continuation inherited it at its reserve).
		expect(sessions[0]!.closedAt).toEqual(expect.any(String));
		expect(liveShares(h.readState(), h.clock.t)).toEqual([500]);
	});

	it("a continuation with no chain of its scrub is refused at reserve, and reserves nothing", async () => {
		const h = harness();
		await expect(h.call(h.reserveArgs({ continuation: true }), h.caller)).rejects.toThrow(/no unfinished chain of scrub scrub-1/);
		expect(h.readState().reservation).toBeNull();
	});
});

describe("the second cycle", () => {
	it("a finished chain does not block a new open reserve: the second cycle opens its own chain", async () => {
		const h = harness();
		h.seed({
			version: 1,
			clockFloorMs: T0,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: null,
					chains: [
						chainFixture({
							phase: "finished",
							newId: 42,
							delete: { attempted: iso(T0), confirmed: iso(T0) },
							create: { attempted: iso(T0), confirmed: iso(T0) }
						})
					] as never
				}
			}
		});
		// The recreated repo: same name, a new id.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		// The reserve passes the one-unfinished-chain check — a finished chain is not one.
		const open = await h.reserveThenOpen();
		expect(h.readState().reservation).toMatchObject({ kind: "open", repoId: 42 });
		await h.call(open);
		const chains = h.readState().scrubs!["scrub-1"]!.chains;
		expect(chains).toHaveLength(2);
		expect(chains[0]!.phase).toBe("finished"); // the first cycle's chain, untouched
		expect(chains[1]).toMatchObject({ oldId: 42, oldName: "example-org/repo", phase: "snapshotted" });
	});
});

describe("session_status", () => {
	it("reports the caller's chains: phase, budgets, expiry, numbers, snapshot kinds", async () => {
		const h = harness();
		// Another agent's chain is in the store from the start; the report filters it out.
		h.seed({
			...emptyScrubState(T0),
			scrubs: {
				s2: {
					scrubId: "s2",
					tokenHash: "h",
					holdingLock: null,
					chains: [chainFixture({ agent: "other", oldId: 12, oldName: "example-org/other" })]
				}
			}
		});
		const args = await h.reserveThenOpen();
		await h.call(args, h.caller);
		const out = (await h.call({ action: "session_status" }, h.caller)) as { chains: Array<Record<string, unknown>> };
		expect(out.chains).toHaveLength(1);
		const chain = out.chains[0]!;
		expect(chain).toMatchObject({
			scrubId: "scrub-1",
			repo: "example-org/repo",
			repoId: 11,
			phase: "snapshotted",
			nextNumber: 1,
			maxNumber: 7,
			expiry: iso(T0 + 30_000 + 4965_000),
			globalShare: 500,
			snapshotKinds: [
				"meta",
				"features",
				"default_branch",
				"merge",
				"labels",
				"milestones",
				"custom_properties",
				"variables",
				"environments",
				"webhooks",
				"collaborators",
				"teams",
				"actions"
			],
			pendingReservation: null
		});
		expect(chain.budgets).toEqual([{ name: "transfersOut", declared: 10, used: 0, remaining: 10 }]);
		// No connection id anywhere in the report.
		expect(JSON.stringify(out)).not.toContain("c1a2b3c4d5e6f7a8");
	});

	it("shows a pending reservation for the chain, and the keep-alive it buys", async () => {
		const h = harness();
		h.seed({
			version: 1,
			clockFloorMs: T0,
			cooldownUntilMs: 0,
			reservation: deleteReservation as ScrubState["reservation"],
			scrubs: {
				"scrub-1": {
					...scrubFixture(),
					chains: [
						chainFixture({
							sessions: [
								{
									openedAt: iso(T0),
									expiresAt: iso(T0 + 60_000), // about to expire…
									declared: { transfersOut: 10 },
									remaining: { transfersOut: 4 }, // …6 of 10 used
									globalShare: 500
								}
							]
						})
					]
				}
			}
		});
		const out = (await h.call({ action: "session_status" }, h.caller)) as { chains: Array<Record<string, unknown>> };
		const chain = out.chains[0]!;
		// The pending delete reservation keeps the session alive to its own expiry.
		expect(chain.expiry).toBe(iso(T0 + 900_000));
		expect(chain.budgets).toEqual([{ name: "transfersOut", declared: 10, used: 6, remaining: 4 }]);
		expect(chain.pendingReservation).toEqual({ kind: "delete", session: "sess-1", expiresAt: iso(T0 + 900_000) });
		expect(JSON.stringify(out)).not.toContain("c1a2b3c4d5e6f7a8");
	});
});
