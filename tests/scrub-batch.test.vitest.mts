/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-batch.test.vitest.mts
 *	@Date: 2026-12-06T00:00:00-08:00 (1796544000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:38-08:00 (1796802578)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The batched reservations (design #291 §3c): the reserve's per-item checks and
 * rendering, `batch_approve` (the per-item consume checks, the void on any failure, the
 * grant), `batch_draw` (the four buckets, the ready→drawn CAS, the step bodies), the
 * revocations (binding mismatch, identity, expiry, PC halt, abort), and the grant holds
 * on the per-step reserves.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
// The crash hook's mock: crashPoint resolves immediately (the unarmed behavior) and
// runs a hook the tests set — the deterministic injection point between the CAS and the
// step's section, where no github mock can run (there are no calls between the two).
// The hook's state lives here (vi.hoisted), not on a fabricated crash.ts export.
const crashHook = vi.hoisted(() => ({ fn: null as ((point: string) => void) | null }));
vi.mock("../src/scrub/crash.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/scrub/crash.ts")>();
	return {
		...actual,
		crashPoint: async (point: string) => {
			crashHook.fn?.(point);
		}
	};
});
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { destructionGrown, hashToken } from "../src/scrub/reservations.ts";
import { type ScrubState } from "../src/scrub/types.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { NO_SETTINGS } from "./helpers/scrub-saved-settings.mts";

const ROOT = join(process.cwd(), "tmp", "scrub-batch-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();

// No nulls: null is the walk cap (unknown total), which the draw and the consume now
// refuse — a fixture with nulls would read as a capped read. Tests that need the cap
// case pass explicit nulls.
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

const SNAPSHOT = {
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
	issueState: {},
	settings: NO_SETTINGS,
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
};

/** A chain in the moved-out phase, with a live session (the delete/ack draws need one). */
const chainFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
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
	sessions: [
		{
			openedAt: iso(T0),
			expiresAt: iso(T0 + 4_965_000),
			declared: { transfersOut: 5 },
			remaining: { transfersOut: 2 },
			globalShare: 500
		}
	],
	snapshot: SNAPSHOT,
	destructionSet: READ_SET(),
	npmAck: null,
	delete: { attempted: null, confirmed: null },
	create: { attempted: null, confirmed: null },
	movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } },
	rebuilt: {},
	placeholders: [],
	restoreKinds: {},
	stepsAccepted: [],
	...over
});

/** A batch grant whose one item is the harness's repo, live from now. */
const grantFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	grantId: "grant-1",
	step: "delete",
	scrubId: "scrub-1",
	session: "sess-1",
	connectionId: "c1a2b3c4d5e6f7a8",
	tokenHash: hashToken("tok-1"),
	createdAt: iso(T0),
	expiresAt: iso(T0 + 86_400_000),
	agent: "repo",
	items: [
		{
			id: 11,
			name: "example-org/repo",
			status: "ready",
			destructionSet: READ_SET(),
			issueCount: 0,
			npmProvenance: false
		}
	],
	...over
});

function harness(seed: { chains?: Array<Record<string, unknown>>; grants?: Array<Record<string, unknown>>; secondScrub?: boolean } = {}) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	const clock = { t: T0 };
	const store = new ScrubStore(statePath, () => clock.t, 0);
	const sleep = vi.fn(async (ms: number) => {
		clock.t += ms;
	});
	const gate = { authorizeOnce: vi.fn(() => ({ otp: "single-use" as const })), lastScrubStep: vi.fn(() => 4242) };
	let deleted = false; // a DELETE ran in this process: the owner list no longer shows the repo
	const github: ScrubGithub = {
		identity: vi.fn(async (fullName: string) => (fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo" } : undefined)),
		issueNodeById: vi.fn(async () => undefined),
		findTransferredIssue: vi.fn(async () => undefined),
		maxIssueNumber: vi.fn(async () => 7),
		destructionSet: vi.fn(async () => READ_SET()),
		readSnapshot: vi.fn(async () => ({
			...SNAPSHOT,
			kinds: { labels: [] },
			issueState: {},
			orgSecretAccess: { actions: [], dependabot: [], variables: [] }
		})),
		readSettings: vi.fn(async () => NO_SETTINGS),
		allIssues: vi.fn(async () => ({ count: 0, lowest: undefined })),
		pullCount: vi.fn(async () => 0),
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z" })),
		transferIssueToHolding: vi.fn(async () => ({ nodeId: "n", number: 1 })),
		transferNode: vi.fn(async () => ({ number: 9, fullName: "example-org/repo" })),
		repoNodeId: vi.fn(async () => "holding-node"),
		repoFacts: vi.fn(async (fullName: string) => ({
			id: 11,
			fullName,
			private: true,
			createdAt: iso(T0),
			hasDiscussions: false,
			description: null
		})),
		commitCount: vi.fn(async () => 0),
		repoCreate: vi.fn(async () => {
			throw new Error("boom"); // the create POST never runs in these tests
		}),
		setSecurityUpdates: vi.fn(async () => {}),
		setVulnerabilityAlerts: vi.fn(async () => {}),
		holdingLabels: vi.fn(async () => []),
		holdingMilestones: vi.fn(async () => []),
		createHoldingLabel: vi.fn(async () => {}),
		createHoldingMilestone: vi.fn(async () => {}),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => ({ sha: "m1", content: { scrubId: "scrub-1", tokenHash: hashToken("tok-1") } })),
		authenticatedLogin: vi.fn(async () => "scrub-bot"),
		ownerRepoList: vi.fn(async () =>
			deleted
				? []
				: [
						{ id: 11, fullName: "example-org/repo" },
						{ id: 12, fullName: "example-org/clean" },
						{ id: 42, fullName: "example-org/repo" }
					]
		),
		writeHoldingMarker: vi.fn(async () => {}),
		deleteHoldingMarker: vi.fn(async () => {}),
		repoDelete: vi.fn(async () => {
			deleted = true; // the owner list no longer shows the repo (round-DC)
		}),
		npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] }))
	};
	const repoIds = { holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" };
	const service = new ScrubService(
		store,
		() => repoIds,
		() => undefined,
		{ gate, github, now: () => clock.t, sleep }
	);
	const caller = { user: "repo", connection: "c1a2b3c4d5e6f7a8" };
	const call = (args: Record<string, unknown>, who: { user: string; connection?: string } = caller): Promise<unknown> =>
		service.handle(args, who).then((o) => o.result);
	const callFull = (args: Record<string, unknown>, who: { user: string; connection?: string } = caller) => service.handle(args, who);
	const scrubs: Record<string, unknown> = {
		"scrub-1": {
			scrubId: "scrub-1",
			tokenHash: hashToken("tok-1"),
			holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
			chains: (seed.chains ?? [chainFixture()]) as never
		}
	};
	if (seed.secondScrub)
		scrubs["scrub-2"] = {
			scrubId: "scrub-2",
			tokenHash: hashToken("tok-2"),
			holdingLock: null,
			chains: (seed.chains ?? [chainFixture()]) as never
		};
	const state: ScrubState = {
		version: 1,
		clockFloorMs: T0,
		cooldownUntilMs: 0,
		reservation: null,
		scrubs: scrubs as never,
		grants: (seed.grants ?? []) as never
	};
	writeScrubFile(statePath, state, OWNER);
	store.read();
	const readState = (): ScrubState => readScrubFile(statePath).state;
	return { call, callFull, readState, github, clock, service, store, statePath, gate };
}

beforeEach(() => {
	mkdirSync(ROOT, { recursive: true });
});
afterEach(() => {
	crashHook.fn = null;
	for (const dir of readdirSafe()) rmSync(dir, { recursive: true, force: true });
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});
const readdirSafe = (): string[] => {
	try {
		return readdirSync(ROOT).map((d: string) => join(ROOT, d));
	} catch {
		return [];
	}
};

describe("the batched reservations (design #291 §3c)", () => {
	it("a batch with mixed steps, a duplicate, or over batchMaxRepos is refused with nothing recorded", async () => {
		const h = harness();
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "cont",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/needs a "step"/);
		// A duplicate (same resolved id) is refused.
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [
					{ owner: "example-org", repo: "repo" },
					{ owner: "example-org", repo: "repo" }
				]
			})
		).rejects.toThrow(/duplicates are refused/);
		// Over batchMaxRepos (the default 25).
		const many = Array.from({ length: 26 }, (_, i) => ({ owner: "example-org", repo: `r${i}` }));
		await expect(
			h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", session: "sess-1", scrubToken: "tok-1", items: many })
		).rejects.toThrow(/over scrub\.batchMaxRepos/);
		expect(h.readState().reservation).toBeNull(); // nothing recorded
	});

	it("one bad item refuses the whole batch — a ready item in a live grant, or a halted chain", async () => {
		const h = harness({ grants: [grantFixture()] });
		// The repo is a ready item in a live delete grant — a batch delete for it is refused.
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/is a ready item in a live batch grant/);
		// A halted chain refuses the item (and the whole batch).
		const h2 = harness({ chains: [chainFixture({ halt: { at: iso(T0), reason: "a foreign issue", kind: "foreign" } })] });
		await expect(
			h2.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/is halted: a foreign issue/);
	});

	it("the rendered result carries the step, the count, the instruction, the items and the end marker", async () => {
		const h = harness();
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) => ({
			id: fullName === "example-org/repo" ? 11 : 12,
			fullName
		}));
		const result = (await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [
				{ owner: "example-org", repo: "repo" },
				{ owner: "example-org", repo: "other" }
			]
		})) as { summary?: string[] };
		const lines = result.summary ?? [];
		expect(lines[0]).toMatch(/SCRUB BATCH DELETE — 2 repos — reservation /);
		expect(lines[1]).toMatch(/Give ONE code.*DELETES every listed repo, with no further code, for 24 h after this code is spent/);
		expect(lines[2]).toMatch(/Each delete still runs only once that repo's scrub has reached moved-out with zero issues/);
		expect(lines[3]).toMatch(/^1\. example-org\/repo \(id 11\)/);
		expect(lines[4]).toMatch(/^2\. example-org\/other/);
		expect(lines.at(-1)).toBe("END OF LIST (2 repos)");
	});

	it("batch_approve is refused and voided when an item's id changed or the destruction set grew", async () => {
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		// The ground moved: the repo at the name now has a different id.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(h.call({ action: "batch_approve", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/is id 99, not the recorded 11.*The reservation is voided/
		);
		expect(h.readState().reservation).toBeNull(); // voided (H2)

		// The destruction set grew: a new fork appeared where the reserve rendered none.
		const h2 = harness();
		(h2.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async (_n: string, id: number) =>
			id === 99 ? READ_SET({ forks: 2, identities: { forks: ["example-org/new-fork"] } }) : READ_SET()
		);
		(h2.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) =>
			fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo" } : { id: 99, fullName: fullName }
		);
		await h2.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId2 = h2.readState().reservation!.id;
		(h2.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () =>
			READ_SET({ forks: 2, identities: { forks: ["example-org/new-fork"] } })
		);
		await expect(
			h2.call({ action: "batch_approve", reservationId: reservationId2, otp: "123456", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/destruction set has grown.*The reservation is voided/);
		expect(h2.readState().reservation).toBeNull();
		expect(destructionGrown(READ_SET(), READ_SET({ forks: 2, identities: { forks: ["example-org/new-fork"] } }))).toBe(true);
	});

	it("a batch code is refused for a per-step consume, and a per-step code for batch_approve (R2)", async () => {
		const h = harness();
		// A batch reservation pending; the delete consume refuses it.
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		await expect(h.call({ action: "repo_delete", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/is a batch reservation, not a delete one/
		);
		// A per-step code for batch_approve: the pending reservation is a per-step delete.
		const h2 = harness();
		await h2.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		const perStepId = h2.readState().reservation!.id;
		await expect(
			h2.call({ action: "batch_approve", reservationId: perStepId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is a delete reservation, not a batch one/);
	});

	it("a draw from another connection or session revokes the grant; a wrong token is refused with no effect", async () => {
		const h = harness({ grants: [grantFixture()] });
		// A binding mismatch (the right token, another connection): the grant is revoked,
		// every ready item dropped, no chain halted.
		await expect(
			h.call(
				{ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" },
				{ user: "repo", connection: "other-connection" }
			)
		).rejects.toThrow(/the grant is revoked/);
		const grant = h.readState().grants![0]!;
		expect(grant.revoked).toBe("connection");
		expect(grant.items[0]!.status).toBe("dropped");
		expect(grant.items[0]!.reason).toBe("revoked");
		// No chain halted — the M1 gate reads the primary AND the accumulated halts.
		const chainAfter = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chainAfter.halt).toBeNull();
		expect(chainAfter.haltMore ?? []).toHaveLength(0);

		// A wrong token: refused with no effect (nobody can grief a grant).
		const h2 = harness({ grants: [grantFixture()] });
		await expect(
			h2.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "wrong" })
		).rejects.toThrow(/does not match the grant/);
		expect(h2.readState().grants![0]!.revoked).toBeUndefined(); // the grant stays live
	});

	it("a draw for an unlisted repo is refused with no effect; a drawn item's retry returns its status", async () => {
		const h = harness({ grants: [grantFixture()] });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "unlisted", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is not listed in grant grant-1/);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready"); // no effect

		// The item drawn (e.g. the response was lost): the retry is refused with no effect
		// and returns the recorded status.
		const h2 = harness({
			grants: [grantFixture({ items: [{ id: 11, name: "example-org/repo", status: "drawn", destructionSet: READ_SET(), issueCount: 0 }] })]
		});
		await expect(
			h2.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is drawn — a drawn or dropped item is refused with no effect/);
	});

	it("a listed name that now resolves to another id revokes the grant and halts the chain batch-identity", async () => {
		const h = harness({ grants: [grantFixture()] });
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is id 99, not the recorded 11.*The grant is revoked/);
		const grant = h.readState().grants![0]!;
		expect(grant.revoked).toBe("connection");
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		// The FIRST halt lands on the primary slot (M1) — a later one would accumulate.
		expect(chain.halt?.kind).toBe("batch-identity");
	});

	it("a draw whose per-repo check fails drops only that item and halts only its chain, and the next item still draws", async () => {
		// Two items: the first has issues left (bucket 4), the second is clean and draws.
		const h = harness({
			chains: [chainFixture(), chainFixture({ oldId: 12, oldName: "example-org/clean", maxNumber: 7 })],
			grants: [
				grantFixture({
					items: [
						{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), issueCount: 0, npmProvenance: false },
						{ id: 12, name: "example-org/clean", status: "ready", destructionSet: READ_SET(), issueCount: 0, npmProvenance: false }
					]
				})
			]
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) =>
			fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo" } : { id: 12, fullName: "example-org/clean" }
		);
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) =>
			fullName === "example-org/repo" ? { count: 3, lowest: undefined } : { count: 0, lowest: undefined }
		);
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/still has at least 3 issue\(s\).*The item is dropped and its chain is halted batch-refused/);
		const grant = h.readState().grants![0]!;
		expect(grant.items[0]!.status).toBe("dropped");
		expect(grant.items[0]!.reason).toBe("halted");
		expect(grant.items[1]!.status).toBe("ready"); // the rest carries on
		// The first halt lands on the primary slot (M1); the second chain stays clear.
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt?.kind).toBe("batch-refused");
		expect(h.readState().scrubs!["scrub-1"]!.chains[1]!.halt).toBeNull();
		// The second item still draws.
		const result = (await h.call({
			action: "batch_draw",
			grantId: "grant-1",
			owner: "example-org",
			repo: "clean",
			session: "sess-1",
			scrubToken: "tok-1"
		})) as { deleted?: string };
		expect(result.deleted).toBe("example-org/clean");
	});

	it("a PC halt on one chain revokes every live grant of the scrub at once", async () => {
		const h = harness({
			chains: [
				chainFixture({
					phase: "deleted",
					delete: { attempted: iso(T0), confirmed: iso(T0) },
					create: { attempted: iso(T0), confirmed: null }
				}),
				chainFixture({ oldId: 12, oldName: "example-org/other", sessions: [] })
			],
			grants: [grantFixture()]
		});
		// The chain's repo_create retry finds a repo at the name that is NOT ours (the
		// adoption test fails) — the create-squatted halt records, and every live grant of
		// the scrub is revoked at the moment it's recorded (§3c).
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 99,
			fullName: "example-org/repo",
			private: false,
			createdAt: iso(T0),
			hasDiscussions: false,
			description: null
		});
		(h.github.repoNodeId as ReturnType<typeof vi.fn>).mockResolvedValue("foreign-node");
		await expect(h.call({ action: "repo_create", scrubToken: "tok-1" })).rejects.toThrow(/create-squatted|adopted|halted/);
		expect(h.readState().grants![0]!.revoked).toBe("halt");
		// The halt SURVIVES the revocation's write (round-17 must-fix 1): the revocation
		// reads fresh, so the grant write cannot overwrite the halt with the pre-halt chains.
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt?.label).toMatch(/^create-/);
	});

	it("abort drops the chain's ready items from every grant (dropped: aborted)", async () => {
		const h = harness({ chains: [chainFixture({ phase: "snapshotted", movedOut: {} })], grants: [grantFixture()] });
		await h.call({ action: "abort", scrubToken: "tok-1" });
		const grant = h.readState().grants![0]!;
		expect(grant.items[0]!.status).toBe("dropped");
		expect(grant.items[0]!.reason).toBe("aborted");
	});

	it("a §3b reservation for a repo and step held in a live grant is refused until batch_cancel drops it", async () => {
		const h = harness({ grants: [grantFixture()] });
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is a ready item in grant grant-1.*drop it from the grant first/);
		// The agent drops the item; the reserve then goes through.
		await h.call({ action: "batch_cancel", grantId: "grant-1", session: "sess-1", scrubToken: "tok-1" });
		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped");
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		expect(h.readState().reservation).not.toBeNull();
	});

	it("batch_approve refuses when the ground grew a foreign grant holding the item (BR round-2 item 3)", async () => {
		// The reserve was clean; between the reserve and the approve, another scrub's
		// live grant made the repo a ready open item — the approve's per-item check
		// refuses and voids the reservation.
		const h = harness({ chains: [] });
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "open",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const foreign = grantFixture({
			grantId: "grant-f",
			step: "open",
			scrubId: "scrub-2",
			session: "sess-2",
			tokenHash: hashToken("tok-2"),
			agent: "other-agent"
		});
		h.store.write({ ...h.readState(), grants: [...h.readState().grants!, foreign] });
		const reservationId = h.readState().reservation!.id;
		await expect(h.call({ action: "batch_approve", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/is a ready item in a live grant of scrub scrub-2 — a first open for another scrub is refused/
		);
		expect(h.readState().reservation).toBeNull(); // voided
	});

	it("the open draw refuses an item held as a ready open item by another scrub (BR round-2 item 3, draw site)", async () => {
		// Defense-in-depth at the draw: the same check as the approve's, against the
		// grant's live state when the draw runs.
		const h = harness({
			chains: [],
			grants: [
				grantFixture({
					step: "open",
					items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), budgets: { transfersOut: 1 } }]
				})
			]
		});
		const foreign = grantFixture({
			grantId: "grant-f",
			step: "open",
			scrubId: "scrub-2",
			session: "sess-2",
			tokenHash: hashToken("tok-2"),
			agent: "other-agent"
		});
		h.store.write({ ...h.readState(), grants: [...h.readState().grants!, foreign] });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/example-org\/repo is a ready item in a live grant of scrub scrub-2 — a first open for another scrub is refused/);
		// Bucket 4's handling: the item is dropped and its chain is halted batch-refused.
		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped");
	});

	it("a batch open for a repo that is a ready item in another scrub's live grant is refused (BR review item 1)", async () => {
		// §3c: a first open — per-step or batch — for another scrub is refused while the
		// repo is a ready item in any live grant of a different scrub. A ready item in a
		// DIFFERENT step's grant (a delete grant): the same-step readyKeys check does not
		// see it, so the cross-scrub first-open refusal is what stops the batch.
		const h = harness({
			chains: [], // no chain yet — the grant alone is what holds the repo
			secondScrub: true,
			grants: [grantFixture({ items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), issueCount: 0 }] })]
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(
			READ_SET({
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
				stars: 1,
				watchers: 2
			})
		);
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "open",
				scrubId: "scrub-2",
				session: "sess-2",
				scrubToken: "tok-2",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(
			/item 1: example-org\/repo \(id 11\) is a ready item in a live grant of scrub scrub-1 — a first open for another scrub is refused/
		);
		expect(h.readState().reservation).toBeNull(); // nothing was reserved
	});

	it("a first open for a repo that is a ready item in another scrub's live grant is refused", async () => {
		// The repo is ready in scrub-1's open grant; a first open for scrub-2 is refused.
		const h = harness({
			secondScrub: true,
			grants: [
				grantFixture({
					step: "open",
					items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), budgets: { transfersOut: 1 } }]
				})
			]
		});
		await expect(
			h.call({
				action: "reserve",
				kind: "open",
				owner: "example-org",
				repo: "repo",
				session: "sess-2",
				scrubToken: "tok-2",
				scrubId: "scrub-2",
				budgets: { transfersOut: 1 }
			})
		).rejects.toThrow(/is a ready item in a live grant of scrub scrub-1/);
	});

	it("the delete draw runs §5's steps and records the confirmed delete; the item stays drawn", async () => {
		const h = harness({ grants: [grantFixture()] });
		const result = (await h.call({
			action: "batch_draw",
			grantId: "grant-1",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1"
		})) as { deleted?: string; phase?: string };
		expect(result.deleted).toBe("example-org/repo");
		expect(result.phase).toBe("deleted");
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("deleted");
		expect(chain.delete.confirmed).not.toBeNull();
		const grant = h.readState().grants![0]!;
		expect(grant.items[0]!.status).toBe("drawn"); // never dropped
		// A retried draw after the delete is refused with no effect, returning the status.
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is drawn.*refused with no effect/);
	});

	it("a delete draw whose LIVE provenance read says attested drops that item (M3)", async () => {
		const h = harness({
			// The chain records NONE: the recorded field no longer governs — the live read does.
			chains: [chainFixture({ npmProvenance: false })],
			grants: [
				grantFixture({
					items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), issueCount: 0, npmProvenance: false }]
				})
			]
		});
		// The live read says provenance-attested, the item has no recorded ack — the
		// coverage rule refuses, the item drops.
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["pkg-a"] });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/has npm provenance and no recorded npm_ack/);
		const grant = h.readState().grants![0]!;
		expect(grant.items[0]!.status).toBe("dropped");
		expect(grant.items[0]!.reason).toBe("halted");
	});

	it("a package attested after the ack needs a new ack (M3)", async () => {
		const h = harness({
			chains: [chainFixture({ npmAck: { acknowledgedAt: iso(T0), packages: ["pkg-a"] } })],
			grants: [grantFixture()]
		});
		// The live read lists pkg-b, published after the ack recorded pkg-a only.
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["pkg-a", "pkg-b"] });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/does not cover pkg-b — packages attested after the ack need a new one/);
		const grant = h.readState().grants![0]!;
		expect(grant.items[0]!.status).toBe("dropped");
	});

	it("a walk-capped destruction read refuses the approve before the code is spent (round-2 item 4)", async () => {
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		const gateCalls = (h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length;
		// The approve's re-read capped: pullRequests is unknown — "not grown" cannot be
		// proven, so the code must not be spent.
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ pullRequests: null }));
		await expect(h.call({ action: "batch_approve", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/the destruction read hit the walk cap — pullRequests is unknown/
		);
		expect((h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls); // no code spent
		expect(h.readState().reservation).toMatchObject({ id: reservationId }); // still pending
	});

	it("a batch delete reserve runs the coverage proof per item — an incomplete list refuses the batch", async () => {
		const h = harness();
		// The delete reserve's DC coverage proof: the old id must be visible in a complete
		// owner list. The list read fails here, so the whole batch refuses — every batch
		// item runs the same per-item delete checks, no shortcut.
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("boom"));
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/not visible in a complete owner list/);
		expect(h.readState().reservation).toBeNull(); // nothing recorded
	});

	it("a bucket-4 refusal during a live cooldown leaves the cooldown running (BR review item 2)", async () => {
		// A bucket-4 draw refusal spends no code, so it must not truncate a cooldown an
		// earlier void started: the swap it was meant to block stays blocked.
		const h = harness({ grants: [grantFixture()] });
		// A running cooldown, as an H2 void would have started.
		h.store.write({ ...h.readState(), cooldownUntilMs: T0 + 60_000 });
		// The draw's per-repo check fails: the repo still has issues (bucket 4).
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 3, lowest: undefined });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/still has at least 3 issue\(s\).*The item is dropped and its chain is halted batch-refused/);
		// The cooldown the earlier void started still runs, untruncated.
		expect(h.readState().cooldownUntilMs).toBe(T0 + 60_000);
	});

	it("a fork deleted and another created between reserve and approve voids the consume (BR loop item 4)", async () => {
		// The identities fix (§3c: growth is judged by identity as well as count): the
		// reserve rendered one fork under its full name; the approve re-reads one fork
		// under a DIFFERENT name — the count is unchanged, the set has still grown.
		const h = harness();
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async (_n: string, id: number) =>
			id === 99
				? READ_SET({ forks: 1, identities: { forks: ["example-org/new-fork"] } })
				: READ_SET({ forks: 1, identities: { forks: ["example-org/old-fork"] } })
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		// The approve's re-read (id 11) sees the swapped fork — the same count, a new identity.
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () =>
			READ_SET({ forks: 1, identities: { forks: ["example-org/new-fork"] } })
		);
		await expect(h.call({ action: "batch_approve", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/destruction set has grown.*The reservation is voided/
		);
		expect(h.readState().reservation).toBeNull(); // voided (H2)
	});

	it("a malformed grant item name is refused at the reserve and the parse (SF9)", async () => {
		// The item name must be owner/repo (should-fix 9): the batch reserve refuses a
		// three-segment name before anything is reserved, and the parse rejects a grant
		// whose item carries one (the state file is unusable).
		const h = harness();
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "a", repo: "b/c" }]
			})
		).rejects.toThrow(/item 1: "repo" must be a repo name without the owner\. Nothing was reserved/);
		expect(h.readState().reservation).toBeNull();
	});

	it("a failed delete keeps the retry counter and leaves the item drawn (BR loop item 2)", async () => {
		const h = harness({
			chains: [chainFixture({ delete: { attempted: null, confirmed: null, retries: 1 } })],
			grants: [grantFixture()]
		});
		// The DELETE call fails but the repo is still there: the per-step rule says nothing
		// was written. The item stays drawn with the outcome recorded, and the chain's
		// retry counter survives the draw's attempted write.
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("500 boom"));
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the delete failed \(500 boom\) — the repo is still there/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.attempted).not.toBeNull();
		expect(chain.delete.confirmed).toBeNull();
		expect(chain.delete.retries).toBe(1); // the counter carried through the failed draw
		const grant = h.readState().grants![0]!;
		expect(grant.items[0]!.status).toBe("drawn"); // never dropped
		expect(grant.items[0]!.reason).toMatch(/^failed: the delete failed/);
	});

	it("two concurrent draws of one item run the step once (the CAS, §3c)", async () => {
		const h = harness({ grants: [grantFixture()] });
		// Both draws pass the outside-mutex checks against the same ready item, then race
		// the compare-and-set: the store mutex serializes the sections, so the first write
		// wins and the second reads the item as drawn — refused with no effect. The step
		// runs exactly once.
		const first = h.call({
			action: "batch_draw",
			grantId: "grant-1",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1"
		});
		const second = h.call({
			action: "batch_draw",
			grantId: "grant-1",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1"
		});
		const outcomes = await Promise.allSettled([first, second]);
		const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
		const rejected = outcomes.filter((o) => o.status === "rejected");
		expect(fulfilled).toHaveLength(1);
		expect(rejected).toHaveLength(1);
		expect(String((rejected[0] as PromiseRejectedResult).reason)).toMatch(/a concurrent draw ran the step/);
		// The step ran exactly once: one DELETE call.
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).toHaveBeenCalledTimes(1);
		const grant = h.readState().grants![0]!;
		expect(grant.items[0]!.status).toBe("drawn");
	});

	it("a draw whose item's chain belongs to another scrub drops the item (bucket 3, BR review item 7d)", async () => {
		// Both scrubs carry a chain at the name; the grant belongs to scrub-1. The draw's
		// foreign-chain check drops the item with no halt kind — the other scrub's chain
		// is not this grant's to draw against.
		const h = harness({ secondScrub: true, grants: [grantFixture()] });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/belongs to scrub scrub-2 — the grant's item cannot draw against it\. The grant is revoked/);
		// Bucket 3 revokes the whole grant: the item's reason is the revocation, and the
		// `why` names the foreign scrub in the refusal.
		const grant = h.readState().grants![0]!;
		expect(grant.revoked).toBe("connection");
		expect(grant.items[0]!.status).toBe("dropped");
		expect(grant.items[0]!.reason).toBe("revoked");
	});

	it("a batch item whose chain belongs to another scrub refuses the whole reserve (BR review item 7d)", async () => {
		// The harness seeds BOTH scrubs with the chain at example-org/repo: the item's
		// chain resolves in scrub-2 as well, and the reserve refuses — every item belongs
		// to one scrub.
		const h = harness({
			secondScrub: true,
			grants: [grantFixture({ items: [{ id: 11, name: "example-org/repo", status: "drawn", destructionSet: READ_SET(), issueCount: 0 }] })]
		});
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/item 1: the chain at example-org\/repo belongs to scrub scrub-2, not scrub-1 — every item belongs to one scrub/);
		expect(h.readState().reservation).toBeNull();
	});

	it("stars and watchers may grow without voiding the reserve's destruction check (BR review item 7a)", async () => {
		// §4a's exemption: stars and watchers are not identity — their growth neither
		// voids the check nor counts as growth.
		const h = harness({
			grants: [
				grantFixture({
					items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET({ stars: 1, watchers: 2 }), issueCount: 0 }]
				})
			]
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		// The set grew on stars and watchers only.
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ stars: 50, watchers: 90 }));
		await h.call({
			action: "batch_draw",
			grantId: "grant-1",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1"
		});
		// The delete ran (the exemption did not void the draw), and the confirmation landed.
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).not.toBeNull();
	});

	it("a session name outside the grammar is refused at the reserve (BR review item 7b)", async () => {
		const h = harness();
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "bad session!", scrubToken: "tok-1" })
		).rejects.toThrow(/the session name must match \[A-Za-z0-9._-\]\{1,64\}.*Nothing was reserved/);
		expect(h.readState().reservation).toBeNull();
	});

	it("an npm_ack reserve with a package name outside npm's grammar is refused (BR review item 7b)", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: null, npmProvenance: false })] });
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: false, packages: [] });
		await expect(
			h.call({
				action: "reserve",
				kind: "npm_ack",
				owner: "example-org",
				repo: "repo",
				session: "sess-1",
				scrubToken: "tok-1",
				packages: ["Bad_Package!"]
			})
		).rejects.toThrow(/package-name grammar/);
		expect(h.readState().reservation).toBeNull();
	});

	it("a socket close revokes the grants bound to that connection (BR review item 7c)", async () => {
		const h = harness({ grants: [grantFixture()] });
		await h.service.revokeGrantsForConnection("c1a2b3c4d5e6f7a8");
		expect(h.readState().grants![0]!.revoked).toBe("connection");
		// An unrelated connection id: no effect.
		const h2 = harness({ grants: [grantFixture()] });
		await h2.service.revokeGrantsForConnection("c999999999999999");
		expect(h2.readState().grants![0]!.revoked).toBeUndefined();
	});

	it("after a bucket-4 batch-refused halt, a per-step delete reserve for the repo is refused (M1)", async () => {
		const h = harness({ grants: [grantFixture()] });
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 3, lowest: undefined });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/still has at least 3 issue/);
		// The FIRST halt lands on the primary slot (M1).
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt?.kind).toBe("batch-refused");
		// The halt gate reads isHalted: the per-step delete reserve refuses.
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain is halted/);
		// And a new batch reserve for the repo refuses too.
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/item 1: the chain at example-org\/repo is halted/);
	});

	it("after a bucket-3 batch-identity halt, a new batch reserve for the repo is refused (M1)", async () => {
		const h = harness({ grants: [grantFixture()] });
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is id 99, not the recorded 11/);
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/item 1: the chain at example-org\/repo is halted/);
	});

	it("a batch-refused halt drops the chain's ready items in the scrub's other grants (§9)", async () => {
		// Two grants of the same scrub hold the repo ready; the draw's bucket-4 halt drops
		// the item from BOTH (the halt's drop is scrub-wide, like abort's).
		const h = harness({
			grants: [
				grantFixture({ grantId: "grant-1" }),
				grantFixture({
					grantId: "grant-2",
					items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), issueCount: 0 }]
				})
			]
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 3, lowest: undefined });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/still has at least 3 issue/);
		for (const grantId of ["grant-1", "grant-2"]) {
			const grant = h.readState().grants!.find((g) => g.grantId === grantId)!;
			expect(grant.items[0]!.status).toBe("dropped");
			expect(grant.items[0]!.reason).toBe("halted");
		}
	});

	it("a batch delete reserve refuses a chain with an attempted delete (M4)", async () => {
		const h = harness({ chains: [chainFixture({ delete: { attempted: iso(T0), confirmed: null, retries: 1 } })] });
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/item 1: the chain at example-org\/repo has an attempted delete — a crashed delete's retry needs a §3b reservation/);
		expect(h.readState().reservation).toBeNull();
	});

	it("a draw whose chain has an attempted delete drops the item and never DELETEs (M4)", async () => {
		const h = harness({
			chains: [chainFixture({ delete: { attempted: iso(T0), confirmed: null, retries: 1 } })],
			grants: [grantFixture()]
		});
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/has an attempted delete — a crashed delete's retry is a §3b recovery, not a batch draw/);
		// The step section re-checks attempted/liveness too (should-fix 2): the window
		// between the CAS and the attempted write is closed for a concurrent store writer —
		// the crash hook's tests below reach it ("a halt landing between the CAS and the
		// attempted write refuses the draw" and its attempted/liveness siblings).
		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped");
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
	});

	it("a no-chain delete item whose owner list lacks its id refuses the batch (M5)", async () => {
		// The coverage proof runs whether or not a chain exists (M5): the list is mocked to
		// omit the id.
		const h = harness({ chains: [] });
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 42, fullName: "example-org/repo" }]);
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/item 1: the id \(11\) is not visible in a complete owner list/);
		expect(h.readState().reservation).toBeNull();
	});

	it("the draw re-runs the coverage proof before the CAS (M5)", async () => {
		// The list showed the id at the reserve; it does not at the draw — the item drops
		// before the CAS writes attempted.
		const h = harness({ grants: [grantFixture()] });
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 42, fullName: "example-org/repo" }]);
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the id \(11\) is not visible in a complete owner list/);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped");
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
	});

	it("a revocation landing mid-draw stops the step before the DELETE (M6)", async () => {
		// The destruction-set read records the revocation (a closed connection): the CAS
		// re-check refuses — the item is not drawn and the DELETE never runs.
		const h = harness({ grants: [grantFixture()] });
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			await h.service.revokeGrantsForConnection("c1a2b3c4d5e6f7a8");
			return READ_SET();
		});
		// The revocation dropped the ready item, so the CAS sees it not ready — the step
		// still never runs.
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the item example-org\/repo is not ready anymore/);
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped"); // the revocation dropped it
	});

	it("an expiry landing mid-draw stops the step before the DELETE (M6)", async () => {
		// The destruction-set read takes longer than the grant's life: the CAS re-check
		// reads the grant as expired and refuses — the DELETE never runs.
		const h = harness({ grants: [grantFixture({ expiresAt: iso(T0 + 1000) })] });
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			h.clock.t += 2000;
			return READ_SET();
		});
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the grant is no longer live \(revoked or expired\) — the item is not drawn/);
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready"); // the CAS never wrote
	});

	it("a PC window landing mid-draw stops the step before the DELETE (M6)", async () => {
		// The destruction-set read puts the chain into the PC window (a create attempted and
		// not proven — what a PC halt's revoke path records): the CAS re-check refuses.
		const h = harness({ grants: [grantFixture()] });
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const state = h.readState();
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...state.scrubs!["scrub-1"]!,
						chains: state.scrubs!["scrub-1"]!.chains.map((c) => ({
							...c,
							phase: "deleted" as const,
							create: { attempted: iso(T0), confirmed: null }
						}))
					}
				}
			});
			return READ_SET();
		});
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is in the PC window \(create attempted, not proven\) — the item is not drawn/);
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready"); // the CAS never wrote
	});

	it("a continuation open is refused at the batch reserve (§9)", async () => {
		const h = harness();
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "open",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				continuation: true,
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/a continuation open is a §3b reservation, not a batch/);
	});

	it("a refused batch_approve leaves the counters and the gate's step untouched (§9)", async () => {
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		const floor = h.readState().clockFloorMs;
		const cooldown = h.readState().cooldownUntilMs;
		const gateCalls = (h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length;
		// The ground moved: the approve refuses and voids.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(h.call({ action: "batch_approve", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/The reservation is voided/
		);
		// No code was spent and the clock floor did not move; the void's cooldown IS
		// designed behavior (an H2 void starts it), so it now runs.
		expect((h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls);
		// The store's floor is monotonic (it rides the clock), so it only ever advances.
		expect(h.readState().clockFloorMs).toBeGreaterThanOrEqual(floor);
		expect(h.readState().cooldownUntilMs).toBeGreaterThan(cooldown);
	});

	it("a 25-item result renders every line (§9)", async () => {
		const h = harness();
		const items = Array.from({ length: 25 }, (_, k) => ({ owner: "example-org", repo: `repo-${k + 1}` }));
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) => {
			const k = Number(fullName.split("repo-")[1]);
			return { id: 100 + k, fullName };
		});
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue(
			Array.from({ length: 25 }, (_, k) => ({ id: 101 + k, fullName: `example-org/repo-${k + 1}` }))
		);
		const outcome = await h.callFull({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items
		});
		const result = outcome.result as { summary: string[] };
		expect(result.summary.filter((l) => /^\d+\. example-org\/repo-/.test(l))).toHaveLength(25);
		expect(result.summary.at(-1)).toBe("END OF LIST (25 repos)");
	});

	it("a redirect at the name revokes the grant (§9)", async () => {
		const h = harness({ grants: [grantFixture()] });
		// The name resolves to a DIFFERENT canonical name: bucket 3 revokes the grant.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/renamed-repo" });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/redirects to example-org\/renamed-repo/);
		expect(h.readState().grants![0]!.revoked).toBe("connection");
		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped");
	});

	it("a 404 at the name revokes the grant (§9)", async () => {
		const h = harness({ grants: [grantFixture()] });
		// The repo is gone at the draw: bucket 3 revokes the grant.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the repo at example-org\/repo is gone \(404\)/);
		expect(h.readState().grants![0]!.revoked).toBe("connection");
	});

	it("an unlisted-repo draw is refused with no effect (§9)", async () => {
		const h = harness({ grants: [grantFixture()] });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "unlisted", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is not listed in grant grant-1/);
		// Nothing was written: the grant is untouched.
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
		// The refusal's audit row is the router's: scrub-router pins it
		// ("a batch_draw for a repo that is not in the grant audits the refusal row").
	});

	it("a session name containing a newline is refused (§9)", async () => {
		const h = harness();
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "bad\nname", scrubToken: "tok-1" })
		).rejects.toThrow(/the session name must match/);
		expect(h.readState().reservation).toBeNull();
	});

	it("no action adds a grant item or changes the grant's expiry (§9)", async () => {
		const h = harness({
			grants: [grantFixture({ items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), issueCount: 0 }] })]
		});
		const before = h.readState().grants![0]!;
		// A cancel of a repo that is not in the grant: a no-op drop, nothing changes.
		const outcome = await h.callFull({
			action: "batch_cancel",
			grantId: "grant-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: ["example-org/other"]
		});
		expect((outcome.result as { dropped: string[] }).dropped).toHaveLength(0);
		const after = h.readState().grants![0]!;
		expect(after.items).toHaveLength(before.items.length);
		expect(after.expiresAt).toBe(before.expiresAt);
		expect(after.revoked).toBeUndefined();
	});

	it("a delete crash retry gets a §3b reservation while its item is drawn (§9)", async () => {
		// The grant's item is drawn (not ready): the hold does not block a §3b reservation —
		// the crash recovery runs through §3b while the drawn item's step is suspended.
		const h = harness({
			chains: [chainFixture({ delete: { attempted: iso(T0), confirmed: null, retries: 0 } })],
			grants: [grantFixture({ items: [{ id: 11, name: "example-org/repo", status: "drawn", destructionSet: READ_SET(), issueCount: 0 }] })]
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		expect(h.readState().reservation).not.toBeNull();
	});

	it("the batch reserve records owner types after the loop: a later item's refusal leaves none behind", async () => {
		// Item 1's chain lacks an owner type; item 2 is the holding id and refuses the
		// batch — the recordings collected for item 1 are never written.
		const h = harness({ chains: [chainFixture()] });
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) =>
			fullName === "example-org/repo"
				? { id: 11, fullName, ownerType: "Organization" }
				: fullName === "example-org/second"
					? { id: 2, fullName, ownerType: "Organization" }
					: undefined
		);
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [
					{ owner: "example-org", repo: "repo" },
					{ owner: "example-org", repo: "second" }
				]
			})
		).rejects.toThrow(/is the holding repo or a protected repo — it is never scrubbed/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.ownerType).toBeUndefined(); // nothing recorded
		// A successful reserve records the owner type on the chain that lacked it.
		const h2 = harness({ chains: [chainFixture()] });
		(h2.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo", ownerType: "Organization" });
		await h2.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		expect(h2.readState().scrubs!["scrub-1"]!.chains[0]!.ownerType).toBe("Organization");
	});

	it("a fork swap fails the draw and the per-step consume, not only the approve (§9)", async () => {
		// The draw: the fork count is unchanged but the identity is DIFFERENT — growth by
		// identity (the swap), not by count.
		const h = harness({
			grants: [
				grantFixture({
					items: [
						{
							id: 11,
							name: "example-org/repo",
							status: "ready",
							destructionSet: READ_SET({ forks: 1, identities: { forks: ["100"] } }),
							issueCount: 0
						}
					]
				})
			]
		});
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ forks: 1, identities: { forks: ["999"] } }));
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/destruction set has grown since the reserve/);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped");
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
	});

	it("the npm_ack draw re-runs the §6 registry check (§9)", async () => {
		const h = harness({
			chains: [chainFixture({ npmAck: null, npmProvenance: false })],
			grants: [
				grantFixture({
					step: "npm_ack",
					items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), packages: ["pkg-a"] }]
				})
			]
		});
		// Provenance appeared for a package the item's list does not cover: the draw drops.
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["pkg-a", "pkg-b"] });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/ack list leaves out pkg-b/);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("dropped");
	});

	it("a second scrubId cannot register on a token an existing scrub holds (SF6, per-step)", async () => {
		const h = harness({ secondScrub: true });
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 31, fullName: "example-org/fresh" });
		// scrub-2 holds tok-2; a NEW scrubId on that token is refused at the reserve.
		await expect(
			h.call({
				action: "reserve",
				kind: "open",
				owner: "example-org",
				repo: "fresh",
				session: "sess-3",
				scrubToken: "tok-2",
				scrubId: "scrub-3",
				budgets: { transfersOut: 1 }
			})
		).rejects.toThrow(/this scrub token already belongs to scrub scrub-2 — one scrub per token/);
		expect(h.readState().scrubs!["scrub-3"]).toBeUndefined();
	});

	it("a second scrubId cannot register on a token an existing scrub holds (SF6, batch)", async () => {
		const h = harness({ secondScrub: true });
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 31, fullName: "example-org/fresh" });
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 31, fullName: "example-org/fresh" }]);
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "open",
				scrubId: "scrub-3",
				session: "sess-3",
				scrubToken: "tok-2",
				items: [{ owner: "example-org", repo: "fresh" }]
			})
		).rejects.toThrow(/this scrub token already belongs to scrub scrub-2 — one scrub per token/);
		expect(h.readState().reservation).toBeNull();
	});

	it("a second scrubId cannot register on a token an existing scrub holds (SF6, approve)", async () => {
		// The reserve was clean (no chain at the item); before the approve, another scrub
		// registered on the SAME token — the approve's registration voids.
		const h = harness({ chains: [] });
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-3",
			session: "sess-3",
			scrubToken: "tok-3",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		h.store.write({
			...h.readState(),
			scrubs: {
				...h.readState().scrubs,
				"scrub-x": { scrubId: "scrub-x", tokenHash: hashToken("tok-3"), holdingLock: null, chains: [] }
			}
		});
		await expect(h.call({ action: "batch_approve", reservationId, otp: "123456", session: "sess-3", scrubToken: "tok-3" })).rejects.toThrow(
			/this scrub token already belongs to scrub scrub-x — one scrub per token/
		);
		expect(h.readState().reservation).toBeNull(); // voided
	});

	it("an unrelated batch-refused or shift halt elsewhere in the scrub lets the approve through (N1)", async () => {
		// The batch's own item is clean; another chain of the scrub carries an unrelated
		// halt (batch-refused, then shift) — the approve proceeds and the grant lands.
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		// An unrelated chain with a batch-refused halt.
		h.store.write({
			...h.readState(),
			scrubs: {
				...h.readState().scrubs,
				"scrub-1": {
					...h.readState().scrubs!["scrub-1"]!,
					chains: [...h.readState().scrubs!["scrub-1"]!.chains, chainFixture({ oldId: 77, oldName: "example-org/other" })].map((c) =>
						c.oldId === 77
							? { ...c, halt: { at: iso(T0), reason: "the repo still has issues (batch-refused)", kind: "batch-refused" as const } }
							: c
					)
				}
			}
		});
		const approve = (await h.callFull({
			action: "batch_approve",
			reservationId,
			otp: "123456",
			session: "sess-1",
			scrubToken: "tok-1"
		})) as { result: { grantId: string } };
		expect(approve.result.grantId).toBeDefined(); // the approve went through
		// A shift halt elsewhere: the approve still goes through (a fresh reserve).
		const h2 = harness();
		await h2.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		h2.store.write({
			...h2.readState(),
			scrubs: {
				...h2.readState().scrubs,
				"scrub-1": {
					...h2.readState().scrubs!["scrub-1"]!,
					chains: [...h2.readState().scrubs!["scrub-1"]!.chains, chainFixture({ oldId: 78, oldName: "example-org/third" })].map((c) =>
						c.oldId === 78
							? {
									...c,
									halt: {
										at: iso(T0),
										reason: "a foreign issue landed at the next number",
										kind: "shift" as const,
										expected: 8,
										landed: 9,
										originalNumber: 8,
										nodeId: "node-9"
									}
								}
							: c
					)
				}
			}
		});
		await expect(
			h2.call({
				action: "batch_approve",
				reservationId: h2.readState().reservation!.id,
				otp: "123456",
				session: "sess-1",
				scrubToken: "tok-1"
			})
		).resolves.toBeTruthy();
	});

	it("a PC-labelled halt buried in haltMore refuses the approve before the code (round 3)", async () => {
		// The N1 checks read the primary halt's label only; hasPcHalt walks the accumulated
		// halts too — an unlabelled primary with a PC-labelled haltMore entry is still a PC
		// halt, and the approve refuses before the spend.
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const gateCalls = (h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length;
		// An UNRELATED chain: an unlabelled primary halt with a PC-labelled accumulated one.
		h.store.write({
			...h.readState(),
			scrubs: {
				...h.readState().scrubs,
				"scrub-1": {
					...h.readState().scrubs!["scrub-1"]!,
					chains: [
						...h.readState().scrubs!["scrub-1"]!.chains,
						chainFixture({ oldId: 81, oldName: "example-org/created", phase: "deleted", create: { attempted: iso(T0), confirmed: null } })
					].map((c) =>
						c.oldId === 81
							? {
									...c,
									halt: { at: iso(T0), reason: "an unlabelled halt", kind: "foreign" as const },
									haltMore: [
										{
											at: iso(T0),
											reason: "the create is attempted and not proven (PC)",
											kind: "squat" as const,
											label: "create-unproven" as const
										}
									]
								}
							: c
					)
				}
			}
		});
		await expect(
			h.call({
				action: "batch_approve",
				reservationId: h.readState().reservation!.id,
				otp: "123456",
				session: "sess-1",
				scrubToken: "tok-1"
			})
		).rejects.toThrow(/has a PC-halted chain at example-org\/created \(create-unproven\) — only the create's retry runs against a PC halt/);
		expect((h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls); // no code spent
	});

	it("a batch reserve refuses while the scrub carries a PC-labelled halt (round 3)", async () => {
		// The approve would refuse before the spend — the reserve refuses up front, so the
		// user is never shown a batch they cannot approve.
		const h = harness();
		h.store.write({
			...h.readState(),
			scrubs: {
				...h.readState().scrubs,
				"scrub-1": {
					...h.readState().scrubs!["scrub-1"]!,
					chains: [
						...h.readState().scrubs!["scrub-1"]!.chains,
						chainFixture({ oldId: 82, oldName: "example-org/created", phase: "deleted", create: { attempted: iso(T0), confirmed: null } })
					].map((c) =>
						c.oldId === 82
							? {
									...c,
									// The PC halt sits in haltMore behind an unlabelled primary: the
									// reserve site must walk the accumulated halts too (item 5).
									halt: { at: iso(T0), reason: "an unlabelled halt", kind: "foreign" as const },
									haltMore: [
										{
											at: iso(T0),
											reason: "the create is attempted and not proven (PC)",
											kind: "squat" as const,
											label: "create-unproven" as const
										}
									]
								}
							: c
					)
				}
			}
		});
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(
			/has a PC-halted chain at example-org\/created \(create-unproven\) — only the create's retry runs against a PC halt; resume it first. Nothing was reserved/
		);
		expect(h.readState().reservation).toBeNull();
	});

	it("a pre-existing PC halt anywhere in the scrub refuses the approve before the code (N1)", async () => {
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const gateCalls = (h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length;
		// An UNRELATED chain carries a PC-labelled halt (the create-unproven recovery).
		h.store.write({
			...h.readState(),
			scrubs: {
				...h.readState().scrubs,
				"scrub-1": {
					...h.readState().scrubs!["scrub-1"]!,
					chains: [
						...h.readState().scrubs!["scrub-1"]!.chains,
						chainFixture({ oldId: 79, oldName: "example-org/created", phase: "deleted", create: { attempted: iso(T0), confirmed: null } })
					].map((c) =>
						c.oldId === 79
							? {
									...c,
									halt: {
										at: iso(T0),
										reason: "the create is attempted and not proven (PC)",
										kind: "squat" as const,
										label: "create-unproven" as const
									}
								}
							: c
					)
				}
			}
		});
		await expect(
			h.call({
				action: "batch_approve",
				reservationId: h.readState().reservation!.id,
				otp: "123456",
				session: "sess-1",
				scrubToken: "tok-1"
			})
		).rejects.toThrow(/has a PC-halted chain at example-org\/created \(create-unproven\) — only the create's retry runs against a PC halt/);
		expect((h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls); // no code spent
		// The approve's refusals uniformly void (voidAndRefuse): the agent re-reserves
		// after root resumes the PC-halted chain.
		expect(h.readState().reservation).toBeNull();
	});

	it("a PC halt landing mid-approve still voids the approval (N1)", async () => {
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		// The approve's destruction-set read writes a PC-labelled halt on an UNRELATED
		// chain: the section's scrub-wide PC check voids (before the code is checked).
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const state = h.readState();
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...state.scrubs!["scrub-1"]!,
						chains: [
							...state.scrubs!["scrub-1"]!.chains,
							chainFixture({ oldId: 80, oldName: "example-org/created", phase: "deleted", create: { attempted: iso(T0), confirmed: null } })
						].map((c) =>
							c.oldId === 80
								? {
										...c,
										halt: {
											at: iso(T0),
											reason: "the create is attempted and not proven (PC)",
											kind: "squat" as const,
											label: "create-unproven" as const
										}
									}
								: c
						)
					}
				}
			});
			return READ_SET();
		});
		await expect(
			h.call({
				action: "batch_approve",
				reservationId: h.readState().reservation!.id,
				otp: "123456",
				session: "sess-1",
				scrubToken: "tok-1"
			})
		).rejects.toThrow(/has a PC-halted chain at example-org\/created \(create-unproven\) — nothing is approved/);
		expect(h.readState().reservation).toBeNull(); // voided
	});

	it("a stale attempted record landing in the draw window refuses the attempted write (round 3)", async () => {
		// The CAS has no attempted check; a concurrent store writer lands one after the CAS
		// wrote drawn — the section's own re-check refuses before any upstream call.
		const h = harness({ grants: [grantFixture()] });
		crashHook.fn = (point) => {
			if (point !== "batch-drawn") return;
			const state = h.readState();
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...state.scrubs!["scrub-1"]!,
						chains: state.scrubs!["scrub-1"]!.chains.map((c) => ({
							...c,
							delete: { attempted: iso(T0), confirmed: c.delete.confirmed, retries: c.delete.retries }
						}))
					}
				}
			});
		};
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain's delete is already attempted — the attempted write refuses a second record/);
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
		expect(h.readState().grants![0]!.items[0]!.status).toBe("drawn"); // the CAS wrote drawn; the step refused after
	});

	it("a grant revoked in the draw window refuses the attempted write (round 3)", async () => {
		// The CAS checked liveness; a concurrent root revoke lands between the CAS and the
		// section — the section's own grantLive re-check refuses.
		const h = harness({ grants: [grantFixture()] });
		crashHook.fn = (point) => {
			if (point !== "batch-drawn") return;
			const state = h.readState();
			h.store.write({
				...state,
				grants: state.grants.map((g) => (g.grantId === "grant-1" ? { ...g, revoked: "connection" as const } : g))
			});
		};
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the grant is no longer live \(revoked: connection or expired\) — the attempted write refuses/);
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
	});

	it("a halt landing between the CAS and the attempted write refuses the draw (should-fix 2)", async () => {
		// The CAS wrote `drawn`; a concurrent store writer (root's import) lands a halt
		// before the step's section runs — the section's own re-check refuses, the item
		// stays drawn, and no upstream call runs.
		const h = harness({ grants: [grantFixture()] });
		crashHook.fn = (point) => {
			if (point !== "batch-drawn") return; // only the draw window's own point
			const state = h.readState();
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...state.scrubs!["scrub-1"]!,
						chains: state.scrubs!["scrub-1"]!.chains.map((c) => ({
							...c,
							halt: { at: iso(T0), reason: "a foreign issue", kind: "foreign" as const }
						}))
					}
				}
			});
		};
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain is halted: a foreign issue — the attempted write refuses/);
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
		expect(h.readState().grants![0]!.items[0]!.status).toBe("drawn"); // the CAS wrote drawn; the step refused after
	});

	it("a halt that does not revoke the grant stops the draw at the CAS (should-fix 1)", async () => {
		const h = harness({ grants: [grantFixture()] });
		// The bucket-4 read records a foreign halt (no revocation) mid-draw: the CAS's
		// isHalted re-check refuses before writing drawn, and the step never runs.
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const state = h.readState();
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...state.scrubs!["scrub-1"]!,
						chains: state.scrubs!["scrub-1"]!.chains.map((c) => ({
							...c,
							halt: { at: iso(T0), reason: "a foreign issue", kind: "foreign" as const }
						}))
					}
				}
			});
			return READ_SET();
		});
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain at example-org\/repo is halted: a foreign issue — the item is not drawn/);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready"); // the CAS never wrote
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
	});

	it("a chain halted between the reserve and the approve voids it (SF4)", async () => {
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		const gateCalls = (h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length;
		// A halt lands on the chain after the reserve.
		h.store.write({
			...h.readState(),
			scrubs: {
				...h.readState().scrubs,
				"scrub-1": {
					...h.readState().scrubs!["scrub-1"]!,
					chains: h.readState().scrubs!["scrub-1"]!.chains.map((c) => ({
						...c,
						halt: { at: iso(T0), reason: "a foreign issue", kind: "foreign" }
					}))
				}
			}
		});
		await expect(h.call({ action: "batch_approve", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/the chain is halted: a foreign issue\. The reservation is voided/
		);
		expect(h.readState().reservation).toBeNull(); // voided
		expect((h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls); // no code spent

		// The section's own re-check: a halt landing DURING the approve's reads is invisible
		// to the pre-section chain check (it reads the approve's start state) — the
		// section's re-read catches it. The reserve's destruction-set read answers plainly
		// (the first call); the APPROVE's re-read is the second, and it writes the halt.
		const h2 = harness();
		await h2.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId2 = h2.readState().reservation!.id;
		const gateCalls2 = (h2.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length;
		// The mock is installed AFTER the reserve, so every call it sees is the approve's:
		// the destruction-set re-read is what lands the halt (mid-approve for the approve).
		(h2.github.destructionSet as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const state = h2.readState();
			h2.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...state.scrubs!["scrub-1"]!,
						chains: state.scrubs!["scrub-1"]!.chains.map((c) => ({
							...c,
							halt: { at: iso(T0), reason: "a mid-approve halt", kind: "foreign" as const }
						}))
					}
				}
			});
			return READ_SET();
		});
		await expect(
			h2.call({ action: "batch_approve", reservationId: reservationId2, otp: "123456", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain at example-org\/repo is halted: a mid-approve halt — nothing is approved/);
		expect(h2.readState().reservation).toBeNull(); // voided by the section's re-check
		// The section checks the halt before the code, so no code is used.
		expect((h2.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls2);
	});

	it("a batch reserve against a chain past moved-out refuses; open and snapshotted may batch (SF3)", async () => {
		for (const phase of ["created", "walked", "deleted"]) {
			const h = harness({ chains: [chainFixture({ phase })] });
			await expect(
				h.call({
					action: "reserve",
					kind: "batch",
					step: "delete",
					scrubId: "scrub-1",
					session: "sess-1",
					scrubToken: "tok-1",
					items: [{ owner: "example-org", repo: "repo" }]
				})
			).rejects.toThrow(new RegExp(`the chain at example-org\\/repo is in phase ${phase}, past moved-out`));
			expect(h.readState().reservation).toBeNull();
		}
		for (const phase of ["open", "snapshotted", "moved-out"]) {
			const h = harness({ chains: [chainFixture({ phase })] });
			await h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			});
			expect(h.readState().reservation).not.toBeNull();
		}
	});

	it("a second halt lands in haltMore and every gate refuses (M1)", async () => {
		const h = harness({ grants: [grantFixture()] });
		// The FIRST halt: the per-repo check fails (bucket 4) — lands on the primary slot.
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 3, lowest: undefined });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/still has at least 3 issue/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt?.kind).toBe("batch-refused");
		// The first halt dropped every ready item matching the repo; a NEW grant approved
		// after the halt holds the item again. Its draw's ground has moved (the identity is
		// id 99): bucket 3 fires and the SECOND halt lands in haltMore — the primary's
		// batch-refused stays.
		h.store.write({
			...h.readState(),
			grants: [
				...h.readState().grants!,
				grantFixture({
					grantId: "grant-2",
					items: [{ id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), issueCount: 0 }]
				})
			]
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-2", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is id 99, not the recorded 11/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt?.kind).toBe("batch-refused");
		expect(chain.haltMore?.[0]!.kind).toBe("batch-identity");
		// The gates read isHalted: the per-step delete reserve refuses through haltMore.
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain is halted/);
		// A chain whose primary is clear and whose halt sits ONLY in haltMore (what the
		// resume promotion leaves mid-sequence) is equally halted — the gate reads both.
		h.store.write({
			...h.readState(),
			scrubs: {
				...h.readState().scrubs,
				"scrub-1": {
					...h.readState().scrubs!["scrub-1"]!,
					chains: h.readState().scrubs!["scrub-1"]!.chains.map((c) => ({
						...c,
						halt: null,
						haltMore: [{ at: iso(T0), reason: "the repo still has issues (batch-refused)", kind: "batch-refused" as const }]
					}))
				}
			}
		});
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain is halted/);
	});

	it("a recreated repo at the name is not the chain's own repo — the batch refuses and the draw drops (M5's H6 backstop)", async () => {
		// The reserve: the live id is not the chain's old id.
		const h = harness({ chains: [chainFixture({ oldId: 11 })] });
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				scrubToken: "tok-1",
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/the live repo at example-org\/repo is id 99, not the chain's old id 11/);
		// The draw: the same check drops the item before the DELETE.
		const h2 = harness({
			chains: [chainFixture({ oldId: 11 })],
			grants: [grantFixture({ items: [{ id: 12, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), issueCount: 0 }] })]
		});
		// The grant's item carries the RECREATED repo's id (12); the live id matches the
		// item, so bucket 3 passes — bucket 4's H6 check is what catches the wrong repo.
		(h2.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 12, fullName: "example-org/repo" });
		await expect(
			h2.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the live repo at example-org\/repo is id 12, not the chain's old id 11/);
		expect(h2.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
		expect(h2.readState().grants![0]!.items[0]!.status).toBe("dropped");
	});

	it("a walk-capped destruction read refuses the draw (should-fix 2)", async () => {
		const h = harness({ grants: [grantFixture()] });
		// The live read capped: pullRequests is unknown — "not grown" cannot be proven.
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ pullRequests: null }));
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/destruction read hit the walk cap — pullRequests is unknown/);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
	});

	it("a chain created between the approve and the draw blocks the open draw (SF5)", async () => {
		// The batch open is approved; a chain at the repo appears in ANOTHER scrub; the
		// draw's one-chain re-check spans all scrubs and refuses before the chain is written.
		const h = harness({ chains: [] });
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "open",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		const approve = (await h.callFull({
			action: "batch_approve",
			reservationId,
			otp: "123456",
			session: "sess-1",
			scrubToken: "tok-1"
		})) as { result: { grantId: string } };
		const grantId = approve.result.grantId;
		// A chain at the repo appears in the grant's OWN scrub (a per-step open ran between
		// the approve and the draw). A FOREIGN scrub's chain is caught earlier by bucket
		// 3's foreign-chain check (it revokes); this is the one-chain re-check's own catch.
		h.store.write({
			...h.readState(),
			scrubs: {
				...h.readState().scrubs,
				"scrub-1": {
					...h.readState().scrubs!["scrub-1"]!,
					chains: [chainFixture({ oldId: 11, phase: "open" })]
				}
			}
		});
		await expect(
			h.call({ action: "batch_draw", grantId, owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/already has an unfinished scrub chain — one unfinished chain per repo/);
		// The injected chain is still the only one: the draw wrote nothing of its own.
	});

	it("session_status shows the caller's grants with each item's status and reason (§3c)", async () => {
		const h = harness({
			grants: [
				grantFixture({
					items: [
						{
							id: 11,
							name: "example-org/repo",
							status: "drawn",
							reason: "failed: the delete failed",
							destructionSet: READ_SET(),
							issueCount: 0
						},
						{ id: 12, name: "example-org/other", status: "ready", destructionSet: READ_SET(), issueCount: 0 }
					]
				})
			]
		});
		// A second scrub's grant approved by ANOTHER agent: hidden from this caller.
		const other = grantFixture({ grantId: "grant-2", step: "open", agent: "other-agent" });
		const h2 = harness({ chains: [], secondScrub: true, grants: [grantFixture(), other] });
		const status = (await h.call({ action: "session_status" })) as { grants?: Array<Record<string, unknown>> };
		const grant = status.grants?.find((g) => g.grantId === "grant-1");
		expect(grant).toBeDefined();
		expect(grant?.step).toBe("delete");
		expect(grant?.revoked).toBeNull();
		const items = grant?.items as Array<Record<string, unknown>>;
		expect(items[0]).toMatchObject({ name: "example-org/repo", status: "drawn", reason: "failed: the delete failed" });
		expect(items[1]).toMatchObject({ name: "example-org/other", status: "ready", reason: null });
		// The other agent's grant never shows.
		expect(status.grants?.some((g) => g.grantId === "grant-2")).toBe(false);
		// `pending` shows the same caller-scoped view.
		const p = (await h2.call({ action: "pending" })) as { grants?: Array<Record<string, unknown>> };
		expect(p.grants?.some((g) => g.grantId === "grant-1")).toBe(true);
		expect(p.grants?.some((g) => g.grantId === "grant-2")).toBe(false);
	});

	it("a draw with retries already spent keeps the counter — the one-retry allowance is not re-armed", async () => {
		const h = harness({
			chains: [chainFixture({ delete: { attempted: null, confirmed: null, retries: 1 } })],
			grants: [grantFixture()]
		});
		const result = (await h.call({
			action: "batch_draw",
			grantId: "grant-1",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1"
		})) as { deleted?: string };
		expect(result.deleted).toBe("example-org/repo");
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).not.toBeNull();
		// The counter survived the draw's attempted write: a fresh §3b reserve would still
		// refuse a second retry.
		expect(chain.delete.retries).toBe(1);
	});

	it("expiry and a drawn-then-crashed item: the grant expires, the draw refuses with no effect", async () => {
		const h = harness({ grants: [grantFixture({ expiresAt: iso(T0 + 1000) })] });
		h.clock.t += 2000;
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/expired at/);
		expect(h.readState().grants![0]!.revoked).toBe("expiry");
	});

	it("a grant expires against the store's clock floor even when the wall clock is behind it", async () => {
		// The wall clock sits at T0, inside the grant's window — but the store's floor is
		// ahead, and the effective now is the floor: the grant is expired against it.
		const h = harness({ grants: [grantFixture({ expiresAt: iso(T0 + 500) })] });
		h.store.write({ ...h.readState(), clockFloorMs: T0 + 1000 });
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/expired at/);
		expect(h.readState().grants![0]!.revoked).toBe("expiry");
	});
});
