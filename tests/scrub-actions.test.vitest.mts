/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-actions.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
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
 * The before-the-delete actions (design #291 §4b) over a chain already in the snapshotted
 * phase: the settings_snapshot retake with its access-granting intersection, holding_labels
 * (create-if-absent, paced), issue_transfer_out (the node check, the record, the phase
 * transition, late issues), abort (the lowest original first, manual.md, the crash path
 * back to moved-out), lock_release, and the budgets — decrements under the mutex before
 * the upstream call, refunds only where nothing was proven written, the broker-wide pacer
 * actually pacing the writes.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { mergeMarkerContent, ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
import { scrubCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { GraphqlNoDataError, type ScrubGithub } from "../src/scrub/github.ts";
import type { HoldingMarker } from "../src/core/verbs/scrub/holding-lock.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-actions-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();

/** The destruction set as the reads answer it (six fields read, the rest null). */
// No nulls: null is the walk cap (unknown total), which the draw and the consume now
// refuse — a fixture with nulls would read as a capped read.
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
	watchers: 2,
	...over
});

const SNAPSHOT = {
	takenAt: iso(T0),
	format: 1,
	kinds: {
		meta: {},
		features: {},
		default_branch: "main",
		merge: {},
		labels: [{ name: "bug", color: "ff0000" }],
		milestones: [{ title: "v1", state: "open" }],
		custom_properties: [],
		variables: {},
		environments: [],
		webhooks: [{ url: "https://example.com/hook" }],
		collaborators: [{ login: "alice", role_name: "admin" }],
		teams: [{ slug: "core", role_name: "push" }],
		actions: {}
	},
	issueState: {},
	orgSecretAccess: { actions: ["ORG_SECRET"], dependabot: [], variables: [] }
};

/** A chain in the snapshotted phase with one live session and the budgets to spend. */
const chainFixture = (over: Partial<ChainRecord> = {}): ChainRecord => ({
	oldId: 11,
	oldName: "example-org/repo",
	newId: null,
	maxNumber: 7,
	agent: "repo",
	phase: "snapshotted",
	nextNumber: 1,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [
		{
			openedAt: iso(T0),
			expiresAt: iso(T0 + 4_965_000),
			declared: { transfersOut: 5, holdingMeta: 2, snapshot: 2, abortTransfers: 5 },
			remaining: { transfersOut: 5, holdingMeta: 2, snapshot: 2, abortTransfers: 5 },
			globalShare: 500
		}
	],
	snapshot: SNAPSHOT,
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

/** A chain in the deleted phase (the delete confirmed), ready for repo_create. */
/** The walk's budgets, as the deleted-phase fixture's session declares them. */
const walkBudgets = {
	transfersOut: 5,
	holdingMeta: 2,
	snapshot: 2,
	abortTransfers: 5,
	create: 2,
	settings: 2,
	transfersBack: 5,
	rebuilds: 5,
	rebuildComments: 5,
	placeholders: 5,
	placeholderDeletes: 5,
	holdingDeletes: 5,
	relinks: 5,
	edits: 5
};

/** A chain in the deleted phase (the delete confirmed), ready for repo_create. */
const deletedChain = (over: Partial<ChainRecord> = {}): ChainRecord =>
	chainFixture({
		phase: "deleted",
		delete: { attempted: iso(T0), confirmed: iso(T0) },
		create: { attempted: null, confirmed: null },
		sessions: [
			{
				openedAt: iso(T0),
				expiresAt: iso(T0 + 4_965_000),
				declared: walkBudgets,
				remaining: { ...walkBudgets },
				globalShare: 500
			}
		],
		...over
	});

const scrubFixture = (chains: ChainRecord[]): ScrubState => ({
	version: 1,
	clockFloorMs: T0,
	cooldownUntilMs: 0,
	reservation: null,
	scrubs: {
		"scrub-1": {
			scrubId: "scrub-1",
			tokenHash: hashToken("tok-1"),
			holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
			chains
		}
	}
});

/** A recording pacer (round-4 M-B, round-5 M-A/X4): every acquire appends the clock
 * instant, so a flow can assert slots == upstream writes AND that the create's slot is
 * taken before the attempt's time is read. */
class CountingPacer {
	acquires = 0;
	readonly instants: number[] = [];
	constructor(
		private readonly now: () => number,
		private readonly advance?: () => void
	) {}
	async acquire(): Promise<void> {
		this.acquires++;
		this.instants.push(this.now());
		this.advance?.(); // the M-A test advances the clock here, so the order is observable
	}
}

function harness(seedState: ScrubState | undefined = scrubFixture([chainFixture()]), pacer?: CountingPacer) {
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
		readSnapshot: vi.fn(async () => ({ ...SNAPSHOT, kinds: { ...SNAPSHOT.kinds, labels: [{ name: "retake", color: "00ff00" }] } })),
		allIssues: vi.fn(async () => ({ count: 2, lowest: 4 })),
		pullCount: vi.fn(async () => 0),
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z" })),
		transferIssueToHolding: vi.fn(async () => ({ nodeId: "node-4-in-holding", number: 1 })),
		transferNode: vi.fn(async () => ({ number: 9, fullName: "example-org/repo" })),
		repoNodeId: vi.fn(async () => "holding-node"),
		holdingLabels: vi.fn(async () => []),
		holdingMilestones: vi.fn(async () => []),
		createHoldingLabel: vi.fn(async () => {}),
		createHoldingMilestone: vi.fn(async () => {}),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => ({ sha: "m1", content: { scrubId: "scrub-1", tokenHash: hashToken("tok-1") } })),
		// Round-DC: the owner-list coverage check's seams — the list sees the repo until a
		// DELETE ran in this process (the fake's real semantics), and the token's login is
		// not the repo's owner (the org route).
		authenticatedLogin: vi.fn(async () => "scrub-bot"),
		ownerRepoList: vi.fn(async () => (deleted ? [] : [{ id: 11, fullName: "example-org/repo" }])),
		writeHoldingMarker: vi.fn(async () => {}),
		deleteHoldingMarker: vi.fn(async () => {}),
		repoDelete: vi.fn(async () => {
			deleted = true; // the owner list no longer shows the repo (round-DC)
		}),
		npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] })),
		repoFacts: vi.fn(async () => ({
			id: 42,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0),
			hasDiscussions: false,
			description: null
		})),
		setRepoMeta: vi.fn(async () => {}),
		setActionsPermissions: vi.fn(async () => undefined),
		setRepoFeatures: vi.fn(async () => undefined),
		setSecurityUpdates: vi.fn(async () => undefined),
		setVulnerabilityAlerts: vi.fn(async () => undefined),
		commitCount: vi.fn(async () => 0),
		repoCreate: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })),
		labels: vi.fn(async () => []),
		milestones: vi.fn(async () => []),
		createLabel: vi.fn(async () => {}),
		createMilestone: vi.fn(async () => {})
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
			sleep,
			pacer
		}
	);
	const caller = { user: "repo", connection: "c1a2b3c4d5e6f7a8" };
	const call = (args: Record<string, unknown>, who: { user: string; connection?: string } = caller): Promise<unknown> =>
		service.handle(args, who).then((o) => o.result);
	/** Seed the store file directly (as the CLI would write it), then make the store re-read it. */
	const seed = (state: ScrubState): void => {
		writeScrubFile(statePath, state, OWNER);
		store.read();
	};
	if (seedState !== undefined) seed(seedState);
	const readState = (): ScrubState => readScrubFile(statePath).state;
	return { dir, statePath, clock, store, sleep, gate, github, service, caller, call, seed, readState, pacer };
}

const actionArgs = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ scrubToken: "tok-1", ...over });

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

describe("settings_snapshot", () => {
	it("retakes the snapshot and intersects the access-granting kinds with the open-time one", async () => {
		const h = harness();
		// The retake reads a collaborator the open-time snapshot never had: it must not widen access.
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockResolvedValue({
			...SNAPSHOT,
			kinds: {
				...SNAPSHOT.kinds,
				labels: [{ name: "retake", color: "00ff00" }],
				collaborators: [
					{ login: "alice", role_name: "admin" },
					{ login: "mallory", role_name: "admin" }
				]
			}
		});
		const out = (await h.call(actionArgs({ action: "settings_snapshot" }))) as {
			retaken: boolean;
			accessGranting?: Record<string, number>;
		};
		expect(out.retaken).toBe(true);
		expect(out.accessGranting).toEqual({ collaborators: 1, teams: 1, webhooks: 1 });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect((chain.snapshot!.kinds.collaborators as unknown[]).map((c) => (c as { login: string }).login)).toEqual(["alice"]);
		expect((chain.snapshot!.kinds.labels as unknown[]).map((l) => (l as { name: string }).name)).toEqual(["retake"]); // the non-granting kinds replace
		// The budget: one op spent on the live session.
		expect(chain.sessions[0]!.remaining.snapshot).toBe(1);
	});

	it("a failed read refunds the op and leaves the snapshot as it was", async () => {
		const h = harness();
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("502"));
		await expect(h.call(actionArgs({ action: "settings_snapshot" }))).rejects.toThrow(/the snapshot read failed.*refunded/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect((chain.snapshot!.kinds.labels as unknown[]).map((l) => (l as { name: string }).name)).toEqual(["bug"]); // unchanged
		expect(chain.sessions[0]!.remaining.snapshot).toBe(2); // refunded
	});

	it("refuses once a delete is recorded, and outside the snapshotted/moved-out phases", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "moved-out", delete: { attempted: iso(T0), confirmed: null } })]));
		await expect(h.call(actionArgs({ action: "settings_snapshot" }))).rejects.toThrow(/a delete is already recorded/);
		// A phase outside snapshotted/moved-out, with no delete record: the phase refusal.
		const h2 = harness(scrubFixture([chainFixture({ phase: "open" })]));
		await expect(h2.call(actionArgs({ action: "settings_snapshot" }))).rejects.toThrow(/snapshotted or moved-out phase/);
	});

	it("a snapshot budget at zero refuses before anything runs (it spends through spendBudget)", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 4_965_000),
							declared: { snapshot: 1 },
							remaining: { snapshot: 0 },
							globalShare: 500
						}
					]
				})
			])
		);
		await expect(h.call(actionArgs({ action: "settings_snapshot" }))).rejects.toThrow(/snapshot budget is at zero/);
		expect(h.github.readSnapshot).not.toHaveBeenCalled();
	});

	it("the retake never widens access: a raised permission keeps the lower one, a changed webhook keeps the open-time record", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					snapshot: {
						...SNAPSHOT,
						kinds: {
							...SNAPSHOT.kinds,
							collaborators: [{ login: "alice", role_name: "read" }],
							teams: [{ slug: "core", permission: "pull" }],
							webhooks: [{ url: "https://example.com/hook", events: ["push"], active: true }]
						}
					}
				})
			])
		);
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockResolvedValue({
			...SNAPSHOT,
			kinds: {
				...SNAPSHOT.kinds,
				collaborators: [{ login: "alice", role_name: "admin" }], // raised
				teams: [{ slug: "core", permission: "push" }], // raised (the teams list gives `permission`)
				webhooks: [{ url: "https://example.com/hook", events: ["push", "deployment"], active: true }] // changed
			}
		});
		const out = (await h.call(actionArgs({ action: "settings_snapshot" }))) as { accessGranting?: Record<string, number> };
		expect(out.accessGranting).toEqual({ collaborators: 1, teams: 1, webhooks: 1 });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.snapshot!.kinds.collaborators).toEqual([{ login: "alice", role_name: "read" }]); // the lower permission
		expect(chain.snapshot!.kinds.teams).toEqual([{ slug: "core", permission: "pull" }]);
		expect(chain.snapshot!.kinds.webhooks).toEqual([{ url: "https://example.com/hook", events: ["push"], active: true }]);
	});

	it("a webhook that differs only in last_response keeps the retake's record — the comparison is on the config fields", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					snapshot: {
						...SNAPSHOT,
						kinds: {
							...SNAPSHOT.kinds,
							webhooks: [{ url: "https://example.com/hook", events: ["push"], active: true, last_response: { status: 200 } }]
						}
					}
				})
			])
		);
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockResolvedValue({
			...SNAPSHOT,
			kinds: {
				...SNAPSHOT.kinds,
				webhooks: [{ url: "https://example.com/hook", events: ["push"], active: true, last_response: { status: 500 } }] // only last_response differs
			}
		});
		await h.call(actionArgs({ action: "settings_snapshot" }));
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.snapshot!.kinds.webhooks).toEqual([
			{ url: "https://example.com/hook", events: ["push"], active: true, last_response: { status: 500 } }
		]); // the retake's record, not the open-time one
	});

	it("a snapshot with custom roles names them in manual.md", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					snapshot: {
						...SNAPSHOT,
						kinds: {
							...SNAPSHOT.kinds,
							collaborators: [{ login: "alice", role_name: "deployer" }],
							teams: [{ slug: "core", permission: "triage" }]
						}
					}
				})
			])
		);
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockResolvedValue({
			...SNAPSHOT,
			kinds: {
				...SNAPSHOT.kinds,
				collaborators: [{ login: "alice", role_name: "deployer" }],
				teams: [{ slug: "core", permission: "triage" }]
			}
		});
		await h.call(actionArgs({ action: "settings_snapshot" }));
		const manual = readFileSync(join(h.dir, "manual.md"), "utf8");
		expect(manual).toContain('custom role(s) "deployer"');
		expect(manual).toContain("org-level");
		// The retake's intersection kept the open-time record (the custom role is unreadable).
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.snapshot!.kinds.collaborators).toEqual([{ login: "alice", role_name: "deployer" }]);
	});

	it("the retake keeps the open-time lock/pin entries for issues it can no longer see", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					snapshot: { ...SNAPSHOT, issueState: { "1": { locked: true, pinned: false }, "4": { locked: false, pinned: true } } }
				})
			])
		);
		// The retake sees only #1 (the rest already transferred out, state=all misses them).
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockResolvedValue({
			...SNAPSHOT,
			issueState: { "1": { locked: false, pinned: false } }
		});
		await h.call(actionArgs({ action: "settings_snapshot" }));
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		// The store's round-trip normalizes every entry's reason to null (round-3 item 10).
		expect(chain.snapshot!.issueState).toEqual({
			"1": { locked: false, pinned: false, activeLockReason: null },
			"4": { locked: false, pinned: true, activeLockReason: null }
		});
	});
});

describe("holding_labels", () => {
	it("creates the snapshot's labels and milestones that holding lacks, paced", async () => {
		const h = harness();
		const out = (await h.call(actionArgs({ action: "holding_labels" }))) as { created: number };
		expect(out.created).toBe(2);
		expect(h.github.createHoldingLabel).toHaveBeenCalledWith({ name: "bug", color: "ff0000" });
		expect(h.github.createHoldingMilestone).toHaveBeenCalledWith({ title: "v1", state: "open" });
		// The writes were paced: the pacer slept before them (the 7.2 s interval at 500/h).
		expect(h.sleep).toHaveBeenCalled();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.remaining.holdingMeta).toBe(1);
	});

	it("skips what holding already has, and refunds a create that proved nothing was written", async () => {
		const h = harness();
		(h.github.holdingLabels as ReturnType<typeof vi.fn>).mockResolvedValue([{ name: "bug" }]);
		(h.github.createHoldingMilestone as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("already_exists"), { status: 422 })
		);
		await expect(h.call(actionArgs({ action: "holding_labels" }))).rejects.toThrow(/the milestone "v1" could not be created.*refunded/);
		expect(h.github.createHoldingLabel).not.toHaveBeenCalled(); // the label was already there
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.remaining.holdingMeta).toBe(2); // refunded
	});

	it("runs in the snapshotted phase only, with the lock held", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "moved-out" })]));
		await expect(h.call(actionArgs({ action: "holding_labels" }))).rejects.toThrow(/snapshotted phase/);
		const h2 = harness(scrubFixture([{ ...chainFixture() }]));
		h2.seed({
			...scrubFixture([chainFixture()]),
			scrubs: { "scrub-1": { ...scrubFixture([chainFixture()]).scrubs!["scrub-1"]!, holdingLock: null } }
		});
		await expect(h2.call(actionArgs({ action: "holding_labels" }))).rejects.toThrow(/holding lock is not held/);
	});

	it("a partial write keeps the op spent — the refund is only for a call that created nothing", async () => {
		const h = harness();
		(h.github.createHoldingMilestone as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("already_exists"), { status: 422 })
		);
		// The label create lands first (created = 1), then the milestone create proves
		// refundable — but the op stays spent: something was written.
		await expect(h.call(actionArgs({ action: "holding_labels" }))).rejects.toThrow(/1 item\(s\) were created first, so the op stays spent/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.remaining.holdingMeta).toBe(1); // not refunded
	});
});

describe("issue_transfer_out", () => {
	it("transfers the lowest open issue after checking its repository id, and records it", async () => {
		const h = harness();
		const out = (await h.call(actionArgs({ action: "issue_transfer_out" }))) as {
			transferred: number;
			numberInHolding: number;
			phase: string;
		};
		expect(out).toMatchObject({ transferred: 4, numberInHolding: 1, phase: "snapshotted" });
		expect(h.github.issueNode).toHaveBeenCalledWith("example-org/repo", 4);
		expect(h.github.transferIssueToHolding).toHaveBeenCalledWith("node-4"); // the checked node id, not a re-read
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["node-4-in-holding"]).toMatchObject({ originalNumber: 4, resolution: "in-holding" });
		expect(chain.maxNumber).toBe(7);
		expect(chain.sessions[0]!.remaining.transfersOut).toBe(4);
	});

	it("the broker-wide pacer spaces the writes: a second transfer waits the interval", async () => {
		const h = harness();
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 5, lowest: 4 });
		(h.github.transferIssueToHolding as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "n1", number: 1 });
		await h.call(actionArgs({ action: "issue_transfer_out" })); // the first write: no wait (cold pacer)
		const sleepsBefore = (h.sleep as ReturnType<typeof vi.fn>).mock.calls.length;
		await h.call(actionArgs({ action: "issue_transfer_out" })); // the second: the interval since the first
		const waits = (h.sleep as ReturnType<typeof vi.fn>).mock.calls.slice(sleepsBefore).map((c) => c[0]);
		expect(waits.some((ms) => ms === 7_200)).toBe(true); // 3600 s / 500 per hour
	});

	it("moves the chain to moved-out once the session repo has zero issues (closed ones count), and updates the marker", async () => {
		const h = harness();
		(h.github.allIssues as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ count: 1, lowest: 4 })
			.mockResolvedValueOnce({ count: 0, lowest: undefined });
		const out = (await h.call(actionArgs({ action: "issue_transfer_out" }))) as { phase: string };
		expect(out.phase).toBe("moved-out");
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("moved-out");
		// The phase change updated the marker, with the sha read at the write.
		const [content, sha] = (h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
		expect(content).toMatchObject({ scrubId: "scrub-1", chains: [{ repo: "example-org/repo", phase: "moved-out" }] });
		expect(sha).toBe("m1");
		// The marker PUT is paced like the deletes: the node read is cold, then a 7.2 s
		// interval before the transfer and another before the marker PUT.
		const waits = (h.sleep as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
		expect(waits.filter((ms) => ms === 7_200)).toHaveLength(2);
	});

	it("a late issue in moved-out raises maxNumber", async () => {
		const h = harness(
			scrubFixture([chainFixture({ phase: "moved-out", movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })])
		);
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1, lowest: 9 });
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-9", repoId: 11 });
		(h.github.transferIssueToHolding as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-9-in-holding", number: 2 });
		await h.call(actionArgs({ action: "issue_transfer_out" }));
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.maxNumber).toBe(9);
		expect(chain.phase).toBe("moved-out");
	});

	it("a node outside the chain's repo refunds and refuses", async () => {
		const h = harness();
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-4", repoId: 99 });
		await expect(h.call(actionArgs({ action: "issue_transfer_out" }))).rejects.toThrow(/repository is id 99, not the chain's old id 11/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.remaining.transfersOut).toBe(5); // refunded
		expect(Object.keys(chain.movedOut)).toEqual([]);
	});

	it("a repo with zero open issues moves to moved-out without spending the budget", async () => {
		const h = harness();
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		const out = (await h.call(actionArgs({ action: "issue_transfer_out" }))) as { transferred: number; phase: string };
		expect(out).toMatchObject({ transferred: 0, phase: "moved-out" });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.remaining.transfersOut).toBe(5);
	});

	it("a budget at zero refuses before anything runs", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 4_965_000),
							declared: { transfersOut: 1 },
							remaining: { transfersOut: 0 },
							globalShare: 500
						}
					]
				})
			])
		);
		await expect(h.call(actionArgs({ action: "issue_transfer_out" }))).rejects.toThrow(/transfersOut budget is at zero/);
		expect(h.github.issueNode).not.toHaveBeenCalled();
	});

	it("a 5xx transfer leaves the budget spent and the pending record — the next call ADOPTS it", async () => {
		const h = harness();
		(h.github.allIssues as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ count: 1, lowest: 4 }) // the first call's zero-check
			.mockResolvedValueOnce({ count: 0, lowest: undefined }); // the second call's zero-check
		(h.github.transferIssueToHolding as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
		// Not refundable: the raw error propagates, the op stays spent, the pre-record stands.
		await expect(h.call(actionArgs({ action: "issue_transfer_out" }))).rejects.toThrow(/boom/);
		let chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		// The pre-record is keyed by the SOURCE ISSUE'S node id (read before the spend).
		expect(chain.movedOut["pending:node-4"]).toMatchObject({
			originalNumber: 4,
			resolution: "in-holding",
			createdAt: "2026-11-01T10:00:00Z"
		});
		expect(chain.sessions[0]!.remaining.transfersOut).toBe(4); // spent — a 5xx proves nothing
		// The next call adopts BY THE SOURCE NODE ID: node(id) resolves to the issue, and its
		// repository is HOLDING (id 2) — the transfer kept the node id, so the record loses
		// only its pending prefix. No orphan, and no `pending:` key survives.
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ nodeId: "node-4", number: 1, repoDatabaseId: 2 });
		const out = (await h.call(actionArgs({ action: "issue_transfer_out" }))) as { phase: string };
		expect(out.phase).toBe("moved-out");
		chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("moved-out");
		expect(chain.movedOut["node-4"]).toMatchObject({ originalNumber: 4, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" });
		expect(chain.movedOut["pending:node-4"]).toBeUndefined();
	});

	it("a transfer that minted a new node id is adopted by the fallback search", async () => {
		const h = harness();
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 2, lowest: 4 });
		h.seed(
			scrubFixture([
				chainFixture({ movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" } } })
			])
		);
		// node(id) does not resolve (the transfer minted a new node id); the fallback search
		// finds the issue and the record is re-keyed to its real node id.
		(h.github.findTransferredIssue as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ nodeId: "real-node-4", number: 1 });
		await h.call(actionArgs({ action: "issue_transfer_out" }));
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["real-node-4"]).toMatchObject({ originalNumber: 4, resolution: "in-holding" });
		expect(chain.movedOut["pending:node-4"]).toBeUndefined();
	});

	it("a pending record whose node still lives in the OLD repo was a transfer that never landed — dropped", async () => {
		const h = harness();
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 2, lowest: 4 });
		h.seed(
			scrubFixture([
				chainFixture({ movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" } } })
			])
		);
		// node(id) resolves to the issue still in the chain's old repo (id 11): provably no
		// transfer landed — the record is dropped and the transfer proceeds normally.
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ nodeId: "node-4", number: 4, repoDatabaseId: 11 });
		await h.call(actionArgs({ action: "issue_transfer_out" }));
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["pending:node-4"]).toBeUndefined();
		expect(chain.movedOut["node-4-in-holding"]).toMatchObject({ originalNumber: 4, resolution: "in-holding" });
	});

	it("a stale node (the old repo lists a different number) HALTS instead of dropping", async () => {
		const h = harness();
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 2, lowest: 4 });
		h.seed(
			scrubFixture([
				chainFixture({ movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" } } })
			])
		);
		// node(id) resolves to the old repo but numbers the issue 9, not the recorded 4:
		// stale GraphQL data — the record is not dropped on a guess.
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ nodeId: "node-4", number: 9, repoDatabaseId: 11 });
		await expect(h.call(actionArgs({ action: "issue_transfer_out" }))).rejects.toThrow(
			/numbered 9, not the recorded original.*data is stale/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["pending:node-4"]).toMatchObject({ originalNumber: 4 }); // the record stands
		expect(h.github.transferIssueToHolding).not.toHaveBeenCalled();
	});

	it("an unresolvable record HALTS the chain with a named reason — never a silent drop", async () => {
		const h = harness();
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 2, lowest: 4 });
		h.seed(
			scrubFixture([
				chainFixture({ movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" } } })
			])
		);
		// node(id) fails AND the search matches nothing: the transfer's outcome is unknown.
		// The refusal names the root recovery command with the chain and the record.
		await expect(h.call(actionArgs({ action: "issue_transfer_out" }))).rejects.toThrow(
			/could not be adopted.*outcome is unknown.*sudo gh-broker scrub resolve example-org\/repo node-4/
		);
		let chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["pending:node-4"]).toMatchObject({ originalNumber: 4 }); // the record stands
		expect(h.github.transferIssueToHolding).not.toHaveBeenCalled(); // nothing runs past the halt
		// An ambiguous search halts with its own reason.
		const h2 = harness();
		(h2.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 2, lowest: 4 });
		h2.seed(
			scrubFixture([
				chainFixture({ movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" } } })
			])
		);
		(h2.github.findTransferredIssue as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			new Error("more than one holding issue came from repo id 11 — the adoption is ambiguous")
		);
		await expect(h2.call(actionArgs({ action: "issue_transfer_out" }))).rejects.toThrow(/could not be adopted.*ambiguous/);
		chain = h2.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["pending:node-4"]).toMatchObject({ originalNumber: 4 });
	});
});

describe("abort", () => {
	const seedWithIssues = (): ScrubState =>
		scrubFixture([
			chainFixture({
				phase: "moved-out",
				movedOut: { "node-a": { originalNumber: 4, resolution: "in-holding" }, "node-b": { originalNumber: 2, resolution: "in-holding" } }
			})
		]);

	it("returns the lowest original number first, records it, and writes manual.md", async () => {
		const h = harness(seedWithIssues());
		const out = (await h.call(actionArgs({ action: "abort" }))) as { returned: number; numberAfterReturn: number; phase: string };
		expect(out).toMatchObject({ returned: 2, numberAfterReturn: 9, phase: "moved-out" });
		expect(h.github.transferNode).toHaveBeenCalledWith("node-b", "example-org/repo"); // the lowest original (2) first, to the live repo at the chain's name
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["node-b"]).toEqual({ originalNumber: 2, resolution: "returned" });
		expect(chain.sessions[0]!.remaining.abortTransfers).toBe(4);
		const manual = readFileSync(join(h.dir, "manual.md"), "utf8");
		expect(manual).toContain("issue #2 returned as #9 (references to #2 break)");
	});

	it("goes to aborted when nothing in-holding is left", async () => {
		const h = harness(seedWithIssues());
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockResolvedValue({ number: 9 });
		await h.call(actionArgs({ action: "abort" })); // node-b
		const out = (await h.call(actionArgs({ action: "abort" }))) as { returned: number; phase: string };
		expect(out).toMatchObject({ returned: 4, phase: "aborted" });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("aborted");
		const [content] = (h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
		expect(content).toMatchObject({ chains: [{ repo: "example-org/repo", phase: "aborted" }] });
	});

	it("an abort with nothing to return takes a finished chain straight to aborted", async () => {
		const h = harness();
		const out = (await h.call(actionArgs({ action: "abort" }))) as { returned: number; phase: string };
		expect(out.phase).toBe("aborted");
	});

	it("the crash path: a delete recorded as attempted whose repo still exists with zero issues goes back to moved-out", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "moved-out",
					delete: { attempted: iso(T0), confirmed: null },
					movedOut: { "node-a": { originalNumber: 4, resolution: "in-holding" } }
				})
			])
		);
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined }); // the crash check sees zero issues
		await h.call(actionArgs({ action: "abort" }));
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete).toEqual({ attempted: null, confirmed: null }); // back to moved-out's record
		expect(chain.movedOut["node-a"]).toEqual({ originalNumber: 4, resolution: "returned" });
	});

	it("the crash path refuses when the old id is gone (the delete landed) or issues remain", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "moved-out", delete: { attempted: iso(T0), confirmed: null } })]));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined); // the crash read: the repo is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]); // the old id is absent from the owner list (round-DC)
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(
			/the delete landed.*abort's check confirmed it.*check the original wasn't transferred/
		);
		const h2 = harness(scrubFixture([chainFixture({ phase: "moved-out", delete: { attempted: iso(T0), confirmed: null } })]));
		(h2.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 3, lowest: 4 });
		await expect(h2.call(actionArgs({ action: "abort" }))).rejects.toThrow(/does not go back to moved-out/);
	});

	it("refuses once the delete is confirmed", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "deleted", delete: { attempted: iso(T0), confirmed: iso(T0) } })]));
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(/the delete is confirmed/);
	});

	it("a failed transfer back refunds when nothing was proven written", async () => {
		const h = harness(seedWithIssues());
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("not found"), { status: 404 }));
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(/nothing was written, and the op is refunded/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.remaining.abortTransfers).toBe(5); // refunded
	});

	it("abort adopts a pending record and never transfers back by a pending key", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "moved-out",
					movedOut: {
						"pending:node-4": { originalNumber: 4, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" },
						"node-b": { originalNumber: 2, resolution: "in-holding" }
					}
				})
			])
		);
		// node(id) resolves to the issue in holding under the same id: the record unprefixed.
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ nodeId: "node-4", number: 1, repoDatabaseId: 2 });
		const out = (await h.call(actionArgs({ action: "abort" }))) as { returned: number };
		expect(out.returned).toBe(2); // the lowest original first — and it is not a pending key
		expect(h.github.transferNode).toHaveBeenCalledWith("node-b", "example-org/repo"); // the live repo at the chain's name
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["node-4"]).toMatchObject({ originalNumber: 4, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" });
		expect(chain.movedOut["pending:node-4"]).toBeUndefined();
		// The next abort returns the adopted issue by its (stable) node id.
		const out2 = (await h.call(actionArgs({ action: "abort" }))) as { returned: number };
		expect(out2.returned).toBe(4);
		expect(h.github.transferNode).toHaveBeenLastCalledWith("node-4", "example-org/repo"); // the live repo at the chain's name
	});

	it("a delete that spends its code between abort's read and abort's section blocks the transfer", async () => {
		const chainState = chainFixture({
			phase: "moved-out",
			movedOut: { "pending:node-b": { originalNumber: 2, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" } }
		});
		const h = harness(scrubFixture([chainState]));
		// A delete reservation is pending but NOT yet spent when abort reads...
		const seed = scrubFixture([chainState]);
		h.seed({
			...seed,
			reservation: {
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
			}
		});
		// ...and it spends its code while abort is between its read and its section (hooked
		// on the adoption's GitHub call, which settles the pending record and writes the
		// spent code).
		(h.github.findTransferredIssue as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			const state = h.readState();
			const r = state.reservation!;
			h.seed({ ...state, reservation: { ...r, spentAt: iso(h.clock.t) } });
			return { nodeId: "node-b", number: 1 }; // the adoption settles the record
		});
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(/a delete is in flight/);
		expect(h.github.transferNode).not.toHaveBeenCalled(); // nothing was transferred
	});

	it("the outside-the-mutex in-flight check writes nothing — an expired reservation survives a later halt", async () => {
		const chainState = chainFixture({
			phase: "moved-out",
			movedOut: { "pending:node-b": { originalNumber: 2, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" } }
		});
		const h = harness(scrubFixture([chainState]));
		h.seed({
			...scrubFixture([chainState]),
			reservation: {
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
				expiresAt: iso(T0 + 900_000), // long past
				spentAt: iso(T0),
				issueCount: 0,
				npmProvenance: false,
				destructionSet: READ_SET()
			}
		});
		h.clock.t = T0 + 900_000 + 120_000 + 1; // expired: the check treats it as settled
		// Abort's first check must NOT lapse it (that would write outside the mutex); the
		// adoption halts on the unresolved record instead.
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
		(h.github.findTransferredIssue as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			new Error("more than one holding issue came from repo id 11")
		);
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(/could not be adopted/);
		const state = h.readState();
		expect(state.reservation).toMatchObject({ id: "r-del", spentAt: iso(T0) }); // still on disk, unwritten
		expect(state.cooldownUntilMs).toBe(0); // no lapse cooldown was written
	});

	it("an expired spent delete no longer blocks abort", async () => {
		const h = harness(
			scrubFixture([chainFixture({ phase: "moved-out", movedOut: { "node-b": { originalNumber: 2, resolution: "in-holding" } } })])
		);
		const seed = scrubFixture([
			chainFixture({ phase: "moved-out", movedOut: { "node-b": { originalNumber: 2, resolution: "in-holding" } } })
		]);
		h.seed({
			...seed,
			reservation: {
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
				expiresAt: iso(T0 + 900_000), // long past
				spentAt: iso(T0),
				issueCount: 0,
				npmProvenance: false,
				destructionSet: READ_SET()
			}
		});
		h.clock.t = T0 + 900_000 + 120_000 + 1; // the reservation has lapsed by the clock
		const out = (await h.call(actionArgs({ action: "abort" }))) as { returned: number };
		expect(out.returned).toBe(2);
		expect(h.github.transferNode).toHaveBeenCalledWith("node-b", "example-org/repo"); // the live repo at the chain's name
	});

	it("abort's confirm rewrites the holding marker (round-12 item 8)", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "moved-out", delete: { attempted: iso(T0), confirmed: null } })]));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined); // the crash read: the repo is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]); // the old id is absent (round-DC)
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(
			/the delete landed.*abort's check confirmed it.*repo_create continues/
		);
		// Every other confirm path rewrites the holding marker; abort's does too.
		expect(h.github.writeHoldingMarker).toHaveBeenCalled();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).not.toBeNull();
	});

	it("abort's crash read uses the recorded owner type, not the login comparison (round-14 item 3)", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({ phase: "moved-out", delete: { attempted: iso(T0), confirmed: null }, oldName: "other-user/repo", ownerType: "User" })
			])
		);
		// The repo is user-owned but its login differs from the token's user: the login
		// comparison would send the list read to the org route. The recorded type says
		// User, so the user route runs — a mutant dropping the recorded type at this site
		// (or at abort alone) breaks this.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "other-user/renamed-repo" }]);
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(
			/the owner's repo list still shows the old id.*reserve again under `other-user\/renamed-repo`/
		);
		expect(h.github.ownerRepoList).toHaveBeenCalledWith("other-user", false); // the user route
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("abort's crash path: the name 404s while the old id is still listed — not confirmed (round-12 item 2)", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "moved-out", delete: { attempted: iso(T0), confirmed: null } })]));
		// The original was renamed and the squatter removed: the NAME 404s, but the old id
		// is STILL in the owner's complete repo list. Abort's check must not confirm — the
		// record stays attempted.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		// The owner list still shows the old id, under the original's current name.
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "example-org/renamed-repo" }]);
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(
			/the owner's repo list still shows the old id.*reserve again under `example-org\/renamed-repo`/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("the crash path refuses a squatter at the old name — the old repo is looked up BY ID", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "moved-out", delete: { attempted: iso(T0), confirmed: null } })]));
		// A squatter took the name, but the OLD REPO is gone: the id lookup 404s.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined); // the crash read: the repo is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]); // the old id is absent from the owner list (round-DC)
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(
			/the delete landed.*abort's check confirmed it.*repo_create continues/
		);
		expect(h.github.allIssues).not.toHaveBeenCalled(); // the squatter's repo is never read
	});

	it("abort is refused while a delete is in flight (its code is spent)", async () => {
		const h = harness(
			scrubFixture([chainFixture({ phase: "moved-out", movedOut: { "node-a": { originalNumber: 4, resolution: "in-holding" } } })])
		);
		h.seed({
			...scrubFixture([chainFixture({ phase: "moved-out", movedOut: { "node-a": { originalNumber: 4, resolution: "in-holding" } } })]),
			reservation: {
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
				spentAt: iso(T0),
				issueCount: 0,
				npmProvenance: false,
				destructionSet: READ_SET()
			}
		});
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(/a delete is in flight/);
		expect(h.github.transferNode).not.toHaveBeenCalled();
	});

	it("a 5xx transfer back leaves the abort budget spent (no refund)", async () => {
		const h = harness(seedWithIssues());
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(/boom/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.remaining.abortTransfers).toBe(4); // spent — a 5xx proves nothing
		expect(chain.movedOut["node-b"]).toEqual({ originalNumber: 2, resolution: "in-holding" }); // unchanged
	});

	it("only a rate-limit 403 is refundable — any other 403 stays spent", async () => {
		const h = harness(seedWithIssues());
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("Forbidden"), { status: 403 }));
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(/Forbidden/); // not a refusal: it propagates
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.abortTransfers).toBe(4); // spent
		const h2 = harness(seedWithIssues());
		(h2.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("API rate limit exceeded"), { status: 403, response: { headers: { "x-ratelimit-remaining": "0" } } })
		);
		await expect(h2.call(actionArgs({ action: "abort" }))).rejects.toThrow(/nothing was written, and the op is refunded/);
		expect(h2.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.abortTransfers).toBe(5); // refunded
		const h3 = harness(seedWithIssues());
		(h3.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("slow down"), { status: 403, headers: { "retry-after": "60" } })
		);
		await expect(h3.call(actionArgs({ action: "abort" }))).rejects.toThrow(/nothing was written, and the op is refunded/);
		const h4 = harness(seedWithIssues());
		(h4.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("You have exceeded a secondary rate limit"), { status: 403 })
		);
		await expect(h4.call(actionArgs({ action: "abort" }))).rejects.toThrow(/nothing was written, and the op is refunded/);
	});

	it("a GraphQL transfer back refunds on the structured refundable errors, and stays spent otherwise", async () => {
		const h = harness(seedWithIssues());
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			new GraphqlNoDataError("no data", [{ type: "RATE_LIMITED" }])
		);
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(/nothing was written, and the op is refunded/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.abortTransfers).toBe(5); // refunded
		const h2 = harness(seedWithIssues());
		(h2.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			new GraphqlNoDataError("no data", [{ type: "INTERNAL_ERROR" }])
		);
		await expect(h2.call(actionArgs({ action: "abort" }))).rejects.toThrow(/no data/); // not a refusal: it propagates
		expect(h2.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.abortTransfers).toBe(4); // spent
	});
});

describe("lock_release", () => {
	it("releases the lock from a zero-issue holding with every chain finished or aborted, and deletes the marker", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "aborted" })]));
		const out = (await h.call(actionArgs({ action: "lock_release" }))) as { released: string };
		expect(out.released).toBe("scrub-1");
		expect(h.readState().scrubs!["scrub-1"]!.holdingLock).toBeNull();
		expect(h.github.deleteHoldingMarker).toHaveBeenCalledWith("m1");
	});

	it("the marker delete's retry takes its own pacer slot (round-5 M4)", async () => {
		const pacer = new CountingPacer(() => T0);
		const h = harness(scrubFixture([chainFixture({ phase: "aborted" })]), pacer);
		// The first delete fails, the retry lands: two upstream writes, two slots.
		(h.github.deleteHoldingMarker as ReturnType<typeof vi.fn>)
			.mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }))
			.mockResolvedValueOnce(undefined);
		await h.call(actionArgs({ action: "lock_release" }));
		expect(h.github.deleteHoldingMarker).toHaveBeenCalledTimes(2);
		expect(pacer.acquires).toBe(2); // exactly the two deletes: nothing else in the flow writes
	});

	it("refuses while holding has issues or a chain is unfinished", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "aborted" })]));
		(h.github.holdingIssues as ReturnType<typeof vi.fn>).mockResolvedValueOnce(3);
		await expect(h.call(actionArgs({ action: "lock_release" }))).rejects.toThrow(/has at least 3 issue/);
		const h2 = harness(scrubFixture([chainFixture({ phase: "moved-out" })]));
		await expect(h2.call(actionArgs({ action: "lock_release" }))).rejects.toThrow(/unfinished chains \(example-org\/repo in moved-out\)/);
		expect(h2.readState().scrubs!["scrub-1"]!.holdingLock).not.toBeNull();
	});
});

describe("the halt gate", () => {
	it("a halted chain refuses every action but session_status, naming the reason", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({ phase: "created", halt: { at: iso(T0), reason: "issue #1 in the new repo is not ours", kind: "foreign" } })
			])
		);
		await expect(h.call(actionArgs({ action: "issue_transfer_out" }))).rejects.toThrow(
			/the chain is halted: issue #1 in the new repo is not ours/
		);
		await expect(h.call(actionArgs({ action: "holding_labels" }))).rejects.toThrow(/the chain is halted/);
		// session_status still answers.
		const out = (await h.call(actionArgs({ action: "session_status" }))) as { chains?: unknown };
		expect(out).toBeTruthy();
	});
});

describe("retire-then-continue in one scrub (round-5 H1)", () => {
	it("a retired chain's record survives its second cycle's reserve, open and action, and the marker carries both", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "moved-out",
					movedOut: { "node-a": { originalNumber: 4, resolution: "in-holding", createdAt: iso(T0) } },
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
			])
		);
		// Root retires chain A (the same repo, id 11): the chain is history, its record is
		// the only memory of its issues still in holding.
		const cliDeps: ScrubDeps = {
			log: () => {},
			error: () => {},
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState) => writeScrubFile(path, state, OWNER),
			rename: (from: string, to: string) => renameSync(from, to),
			readArchive: () => "",
			holdingIssueCount: async () => 0,
			holdingMarkerRead: async () => undefined,
			holdingMarkerWrite: async () => {},
			audit: () => {},
			identity: async (fullName: string) => {
				const r = h.github.identity as unknown as (n: string) => Promise<{ id: number; fullName: string } | undefined>;
				return await r(fullName);
			}
		};
		await expect(
			scrubCommand("retire", ["example-org/repo"], { otp: { statePath: join(h.dir, "otp-state.json") } }, cliDeps)
		).resolves.toBe(0);
		const afterRetire = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(afterRetire.phase).toBe("aborted");

		// A second cycle reserves the SAME repo (the same old id): the retired chain never
		// blocks it, and the retired chain's sessions hold no share.
		const reserved = (await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-2",
			scrubToken: "tok-1",
			scrubId: "scrub-1",
			budgets: { transfersOut: 5, snapshot: 2, abortTransfers: 5 }
		})) as { detail: { reservation: { id: string } } };
		const opened = (await h.call({
			action: "session_open",
			reservationId: reserved.detail.reservation.id,
			otp: "123456",
			session: "sess-2",
			scrubToken: "tok-1"
		})) as { session: { name: string } };
		expect(opened.session.name).toBe("sess-2"); // chain B's own session
		// One action writes chain B: the snapshot retake.
		await expect(h.call(actionArgs({ action: "settings_snapshot" }))).resolves.toBeTruthy();
		// A refunded action: the snapshot retake's read fails refundably — the op refunds
		// through the LIVE chain's find (round-6 H2), never onto retired A.
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("rate limited"), { status: 429 }));
		await expect(h.call(actionArgs({ action: "settings_snapshot" }))).rejects.toThrow(/rate limited.*refunded/);
		const bAfterRefund = h.readState().scrubs!["scrub-1"]!.chains.find((c) => c.phase !== "aborted")!;
		expect(bAfterRefund.sessions[0]!.remaining.snapshot).toBe(1); // the refunding retake's op came back (the first retake spent its own)
		// A refundable TRANSFER-OUT failure first (round-7 X9): the transfer's 429 refunds
		// the op and undoes the pending record through the LIVE chain's find
		// (undoTransferRecord) — never onto retired A, and no pending: record survives.
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-b", repoId: 11, createdAt: iso(T0) });
		(h.github.allIssues as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ count: 1, lowest: 1 }) // the failing transfer-out's zero-check
			.mockResolvedValueOnce({ count: 1, lowest: 1 }) // the retry's zero-check: the issue never moved
			.mockResolvedValue({ count: 0, lowest: undefined }); // the delete's checks
		(h.github.transferIssueToHolding as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("rate limited"), { status: 429 })
		);
		await expect(h.call(actionArgs({ action: "issue_transfer_out" }))).rejects.toThrow(
			/the transfer of #1 failed \(rate limited\) — nothing was written, and the op is refunded/
		);
		const bAfterFail = h.readState().scrubs!["scrub-1"]!.chains.find((c) => c.phase !== "aborted")!;
		expect(bAfterFail.sessions[0]!.remaining.transfersOut).toBe(5); // the op refunded
		expect(Object.keys(bAfterFail.movedOut)).toEqual([]); // the pending record was undone
		// The transfer succeeds on the retry: B moves to moved-out with the record.
		(h.github.transferIssueToHolding as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "n2", number: 1 });
		await expect(h.call(actionArgs({ action: "issue_transfer_out" }))).resolves.toBeTruthy();
		const bMovedOut = h.readState().scrubs!["scrub-1"]!.chains.find((c) => c.phase !== "aborted")!.movedOut;
		const movedOutKey = Object.keys(bMovedOut)[0]!;
		expect(movedOutKey).toBe("n2"); // the transfer's record is on B
		// A refundable abort failure: the abort's transfer back fails refundably and the op
		// refunds through the LIVE chain's find (round-6 H2), never onto retired A.
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("rate limited"), { status: 429 }));
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(/rate limited.*refunded/);
		const bAfterBack = h.readState().scrubs!["scrub-1"]!.chains.find((c) => c.phase !== "aborted")!;
		expect(bAfterBack.sessions[0]!.remaining.abortTransfers).toBe(5); // the op refunded
		// A delete reserve records on the LIVE chain (round-6 H2's site), and the delete
		// consume's refundable failure leaves the record attempted for the retry. (The
		// slot's cooldown from the abort's lapse passes first.)
		h.clock.t += 120_000 + 1;
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-2", scrubToken: "tok-1" })
		).resolves.toBeTruthy();
		const bAfterReserve = h.readState().scrubs!["scrub-1"]!.chains.find((c) => c.phase !== "aborted")!;
		expect(bAfterReserve.delete.attempted).toBeNull(); // a fresh reserve: the record is on B, not A
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("rate limited"), { status: 429 }));
		const deleteArgs = {
			action: "repo_delete",
			reservationId: h.readState().reservation!.id,
			session: "sess-2",
			scrubToken: "tok-1",
			otp: "123456"
		};
		await expect(h.call(deleteArgs)).rejects.toThrow(/rate limited/);
		const bAfterDelete = h.readState().scrubs!["scrub-1"]!.chains.find((c) => c.phase !== "aborted")!;
		expect(bAfterDelete.delete.attempted).not.toBeNull(); // the record stays for the retry
		const aAfterAll = h.readState().scrubs!["scrub-1"]!.chains.find((c) => c.phase === "aborted")!;
		expect(aAfterAll.npmProvenance).toBeUndefined(); // A never received the reserve's provenance (round-7 X9)
		expect(movedOutKey).toBe("n2"); // the transfer's holding node id

		// Chain A's record is intact: its phase, its sessions, and the movedOut entries that
		// are the only record of its issues still in holding.
		const chains = h.readState().scrubs!["scrub-1"]!.chains;
		const a = chains.find((c) => c.phase === "aborted")!;
		expect(a.oldId).toBe(11);
		expect(a.movedOut).toEqual({ "node-a": { originalNumber: 4, resolution: "in-holding", createdAt: iso(T0) } });
		expect(a.sessions).toHaveLength(1); // untouched history
		// Chain B is the live one, with its own snapshot.
		const b = chains.find((c) => c.phase !== "aborted")!;
		expect(b.oldId).toBe(11);
		expect(b.phase).toBe("moved-out"); // B went on through the walk's start
		expect(b.snapshot).not.toBeNull();
		// The marker carries BOTH entries, each with its own phase.
		const [content] = (h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
		expect(content.chains).toEqual([
			{ repo: "example-org/repo", phase: "aborted", id: 11 },
			{ repo: "example-org/repo", phase: "moved-out", id: 11 }
		]);
		// Round-6 X8: every builder's entries carry the ids — this fixture's lock was
		// pre-held, so no acquire marker is written here (the session_open test covers the
		// acquire's own write); this is the PHASE-change write that merged both chains.
		const [acquireContent] = (h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mock.calls[0]!;
		expect(acquireContent.chains).toEqual([
			{ repo: "example-org/repo", phase: "aborted", id: 11 },
			{ repo: "example-org/repo", phase: "snapshotted", id: 11 }
		]);
	});
});

describe("repo_create (proven create)", () => {
	const NONCE = "a".repeat(32);
	const OTHER_NONCE = "b".repeat(32);
	const createMarker = (nonce: string, chain = "example-org/repo"): string => `repo-scrub create ${chain} ${nonce}`;
	/** A repoFacts answer whose description is the marker of the chain's recorded attempt,
	 * read off the store at call time (the nonce exists only there until the create). */
	const markerFacts = (h: ReturnType<typeof harness>, over: Record<string, unknown> = {}): void => {
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
			const nonce = chain.create.attempts?.at(-1)?.nonce ?? "";
			return {
				id: 42,
				fullName: "example-org/repo",
				private: true,
				createdAt: iso(T0 + 5_000),
				hasDiscussions: false,
				description: nonce ? createMarker(nonce) : null,
				...over
			};
		});
	};

	it("creates the name with the create marker as its description, proves it, restores the snapshot's meta, and moves to created", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					snapshot: { ...SNAPSHOT, kinds: { ...SNAPSHOT.kinds, meta: { description: "the description", homepage: "https://example.org" } } }
				})
			])
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is free
		markerFacts(h); // the proof read sees the marker the create just carried
		const out = (await h.call(actionArgs({ action: "repo_create" }))) as {
			created: string;
			repoId: number;
			phase: string;
			nextNumber: number;
		};
		expect(out).toMatchObject({ created: "example-org/repo", repoId: 42, phase: "created", nextNumber: 1 });
		// The create carried the marker: the description is the chain and the fresh nonce,
		// the homepage is NOT set at the create (it comes back from the snapshot once proven).
		const [name, opts] = (h.github.repoCreate as ReturnType<typeof vi.fn>).mock.calls[0]!;
		expect(name).toBe("example-org/repo");
		expect(opts).toEqual({ description: expect.stringMatching(/^repo-scrub create example-org\/repo [0-9a-f]{32}$/), homepage: null });
		// The proof read required the returned id AND the marker; then the meta came back.
		expect(h.github.setRepoMeta).toHaveBeenCalledWith("example-org/repo", {
			description: "the description",
			homepage: "https://example.org"
		});
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("created");
		expect(chain.newId).toBe(42);
		expect(chain.create.confirmed).not.toBeNull(); // proven
		expect(chain.create.attempted).not.toBeNull();
		expect(chain.create.attempts).toHaveLength(1);
		expect(chain.create.attempts![0]!.nonce).toMatch(/^[0-9a-f]{32}$/); // a fresh 128-bit nonce
		expect(chain.nextNumber).toBe(1);
		expect(chain.sessions[0]!.remaining.create).toBe(0); // the create spent the first op, the description restore the second (L3)
	});

	it("a halt landing at the post-422 identity read refuses the create's write (round-2 item 2)", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		// The POST loses (the name exists); the post-422 identity read records a halt
		// (what a concurrent PC halt's revoke path does mid-call) — the create's section
		// validator sees it and refuses; the halt survives, nothing is appended or proven.
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("name already exists"), { status: 422 })
		);
		(h.github.identity as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce(undefined) // the pre-POST read: the name is free
			.mockImplementationOnce(async () => {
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
				return { id: 42, fullName: "example-org/repo" };
			});
		// The session scope's halt gate fires (repo_create runs on the live session): the
		// halt landed mid-call and the gate reads it.
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/the chain is halted: a foreign issue/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt?.reason).toBe("a foreign issue"); // the halt survived the race
		expect(chain.phase).toBe("deleted"); // nothing was proven
		expect(chain.create.attempts ?? []).toHaveLength(1); // the 422's own attempt is recorded; nothing appended by the refused call
	});

	it("refuses in every phase after created, with zero upstream writes (round-4 H-A)", async () => {
		for (const phase of ["created", "walked", "restored", "actions-on"] as const) {
			const h = harness(scrubFixture([deletedChain({ phase, newId: 42, create: { attempted: iso(T0), confirmed: iso(T0) } })]));
			await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/repo_create runs in the deleted phase \(the chain is/);
			// The refusal precedes every read and write: the repo is never touched.
			expect(h.github.identity).not.toHaveBeenCalled();
			expect(h.github.repoCreate).not.toHaveBeenCalled();
			expect(h.github.setActionsPermissions).not.toHaveBeenCalled();
			expect(h.github.setRepoMeta).not.toHaveBeenCalled();
		}
	});

	it("the PC window is one predicate: the consume refuses a pre-PC unproven chain outside the deleted phase (round-4 M-D)", async () => {
		// A chain in `created` with confirmed: null (a pre-PC shape): the consume's identity
		// check used to allow ANY id — now the window's phase guard refuses it.
		const h = harness(scrubFixture([deletedChain({ phase: "created", newId: 42, create: { attempted: iso(T0), confirmed: null } })]));
		const reserved = (await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-2",
			scrubToken: "tok-1",
			scrubId: "scrub-1",
			budgets: { transfersOut: 5 },
			continuation: true
		})) as { detail: { reservation: { id: string } } };
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(
			h.call({
				action: "session_open",
				reservationId: reserved.detail.reservation.id,
				otp: "123456",
				session: "sess-2",
				scrubToken: "tok-1"
			})
		).rejects.toThrow(/neither the chain's old id \(11\) nor its new id/);
	});

	it("a concurrent repo_create can never undo a proven create (round-5 M2)", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		// Both calls park at the identity read — their pre-mutex reads saw the deleted
		// phase. The first is released and runs to completion (the proven record lands);
		// the second's attempt section then re-reads the store and refuses on the phase.
		const gates: Array<() => void> = [];
		const waits: Array<Promise<void>> = [];
		for (let i = 0; i < 2; i++) {
			let release!: () => void;
			waits.push(new Promise<void>((r) => (release = r)));
			gates.push(release);
		}
		let calls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const i = calls++;
			await waits[Math.min(i, waits.length - 1)];
			return undefined; // the name is free for both pre-mutex views
		});
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		markerFacts(h);
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const pa = h.call(actionArgs({ action: "repo_create" }));
		await vi.waitFor(() => expect(h.github.identity).toHaveBeenCalledTimes(1)); // A is parked at its identity read
		// The in-process guard would refuse B at entry (A's key is held); clear it so the
		// test exercises the durable in-mutex re-check — the second line (round-8 M1).
		(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();
		const pb = h.call(actionArgs({ action: "repo_create" }));
		gates[0]!(); // the first call proceeds and finishes (the POST, the proof, the proven record)
		await expect(pa).resolves.toBeTruthy();
		gates[1]!(); // the second call's section now re-reads: the phase is created
		await expect(pb).rejects.toThrow(/repo_create runs in the deleted phase \(the chain is created\)/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("created");
		expect(chain.create.confirmed).not.toBeNull(); // the proven create was never undone
		expect(chain.create.attempts).toHaveLength(1); // exactly one attempt
		expect(chain.halt).toBeNull(); // no create-squatted halt from the loser
	});

	it("a second concurrent repo_create on the chain is refused by the in-process guard (round-8 M1)", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		// A parks at its POST (its attempt already recorded); B starts — its pre-read lands
		// after A's stage one's attempt — and the in-process guard refuses it up front,
		// with nothing written, instead of racing A through the adoption or the quieting.
		let releasePost!: () => void;
		const postParked = new Promise<void>((r) => {
			releasePost = r;
		});
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			await postParked;
			return { id: 42, fullName: "example-org/repo" };
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is free for A
		(h.github.setActionsPermissions as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		markerFacts(h); // A's proof read sees the marker the create carried
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const pa = h.call(actionArgs({ action: "repo_create" }));
		await vi.waitFor(() => expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts).toHaveLength(1));
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(
			/a repo_create is already in flight for example-org\/repo in this daemon — its earlier call is still running; retry when it finishes\. Nothing was run\./
		);
		releasePost(); // A finishes: the proof, the quieting, the restore, created
		await expect(pa).resolves.toBeTruthy();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("created");
		expect(chain.halt).toBeNull();
		// A ran alone: exactly four quieting writes, one meta write.
		expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(1);
		expect(h.github.setRepoFeatures).toHaveBeenCalledTimes(1);
		expect(h.github.setSecurityUpdates).toHaveBeenCalledTimes(1);
		expect(h.github.setVulnerabilityAlerts).toHaveBeenCalledTimes(1);
		expect(h.github.setRepoMeta).toHaveBeenCalledTimes(1);
	});

	it("a re-proof between A's stage one and stage four is refused by the proofId (round-9 M1, round-10 item 7)", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 600_000),
							declared: { ...walkBudgets, create: 4 },
							remaining: { ...walkBudgets, create: 4 },
							globalShare: 500
						}
					]
				})
			]),
			new CountingPacer(() => 0) // no sleeps: the clock stays FROZEN, the two stage ones share one confirmed time
		);
		// B's pre-read lands after A's stage one (the in-flight set cleared so B's entry
		// passes the first line); B takes the already-proven branch and its stage one
		// rewrites the stamp — including proofId. A's stage four then compares proofIds:
		// B's differs while the confirmed times are IDENTICAL (the frozen clock), so A is
		// refused and never overwrites B's re-proof. Only the proofId discriminates here;
		// the confirmed-only mutant of the settled compare lets A overwrite B (round-10
		// item 7's revert check).
		let releaseRestore!: () => void;
		const restoreParked = new Promise<void>((r) => {
			releaseRestore = r;
		});
		let releaseQuiet!: () => void;
		const quietParked = new Promise<void>((r) => {
			releaseQuiet = r;
		});
		let quietCalls = 0;
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		let identityCalls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			identityCalls++;
			return identityCalls === 1 ? undefined : { id: 42, fullName: "example-org/repo" }; // A: the name is free; B: A's repo is there
		});
		(h.github.setActionsPermissions as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			quietCalls++;
			if (quietCalls === 2) await quietParked; // B parks inside its quieting
		});
		(h.github.setRepoMeta as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			await restoreParked; // A parks at its description restore
		});
		markerFacts(h); // the proof reads see the marker
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const pa = h.call(actionArgs({ action: "repo_create" }));
		await vi.waitFor(() => expect(h.github.setRepoMeta).toHaveBeenCalledTimes(1)); // A: stage one done, parked at the restore
		(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();
		const pb = h.call(actionArgs({ action: "repo_create" })); // B: the already-proven branch, stage one, parked mid-quieting
		await vi.waitFor(() => expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(2));
		releaseRestore(); // A: the PATCH lands, stage four compares proofIds — B's differ
		await expect(pa).rejects.toThrow(
			/this call's create did not finish: the chain's proven stamp changed or a halt was written while the restore ran/
		);
		releaseQuiet(); // B finishes to created
		await expect(pb).resolves.toBeTruthy();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("created"); // B's re-proof stands
		expect(chain.halt).toBeNull();
		expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(2); // A's quieting resolved before its restore park; B's parked, then ran
	});

	it("a quieting halt with a stale stamp is refused by the proofId (round-9 M1, round-10 item 7)", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 600_000),
							declared: { ...walkBudgets, create: 4 },
							remaining: { ...walkBudgets, create: 4 },
							globalShare: 500
						}
					]
				})
			]),
			new CountingPacer(() => 0) // no sleeps: the clock stays FROZEN, the two stage ones share one confirmed time
		);
		// B re-proves (its stage one rewrites proofId) and parks in ITS quieting — B's
		// stage four has not run, so the chain is still deleted. A's quieting then FAILS,
		// and its haltCreate compares proofIds — the store's is B's, while the confirmed
		// times are IDENTICAL (the frozen clock) — so the halt is refused: A must not
		// halt a chain B re-proved. Only the proofId discriminates here (round-10 item 7's
		// revert check). (B parks before its stage four so the phase arm cannot refuse the
		// halt instead.)
		let failAQuiet!: (e: Error) => void;
		const aQuietParked = new Promise<void>((_, rej) => {
			failAQuiet = rej;
		});
		let releaseBQuiet!: () => void;
		const bQuietParked = new Promise<void>((r) => {
			releaseBQuiet = r;
		});
		let quietCalls = 0;
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		let identityCalls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			identityCalls++;
			return identityCalls === 1 ? undefined : { id: 42, fullName: "example-org/repo" }; // A: the name is free; B: A's repo is there
		});
		(h.github.setActionsPermissions as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			quietCalls++;
			if (quietCalls === 1) await aQuietParked; // A parks inside its quieting
			if (quietCalls === 2) await bQuietParked; // B parks inside its quieting too
		});
		markerFacts(h);
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const pa = h.call(actionArgs({ action: "repo_create" }));
		await vi.waitFor(() => expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(1)); // A parked mid-quieting
		(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();
		const pb = h.call(actionArgs({ action: "repo_create" })); // B re-proves, parks mid-quieting
		await vi.waitFor(() => expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(2));
		failAQuiet(new Error("rate limited")); // A's quieting fails AFTER B's re-proof
		await expect(pa).rejects.toThrow(
			/the chain moved on while this call ran \(the chain is deleted, its proven stamp changed or a halt was written\) — a concurrent repo_create is in flight; nothing was halted/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("deleted"); // B has not finished either
		expect(chain.halt).toBeNull(); // A's halt never landed
		releaseBQuiet(); // B finishes to created
		await expect(pb).resolves.toBeTruthy();
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("created");
	});

	it("an adoption whose chain reached created in the mutex is refused (round-9 X14)", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		// B's pre-read sees the deleted phase with the proven stamp; the in-flight set is
		// cleared so the durable compare-and-set is what's under test. A finishes to
		// created while B is parked at its identity read; B's adoption then reaches the
		// stage-one guard, whose phase arm names the created chain.
		const releasePost = (): void => {}; // A's POST resolves on its own in this test
		let releaseB!: () => void;
		const bParked = new Promise<void>((r) => {
			releaseB = r;
		});
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		let identityCalls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			identityCalls++;
			if (identityCalls === 2) await bParked; // B parks at its identity read
			return identityCalls === 1 ? undefined : { id: 42, fullName: "example-org/repo" };
		});
		(h.github.setActionsPermissions as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		markerFacts(h);
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const pa = h.call(actionArgs({ action: "repo_create" }));
		await vi.waitFor(() => expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts).toHaveLength(1));
		(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();
		const pb = h.call(actionArgs({ action: "repo_create" })); // B parks at its identity read
		releasePost(); // A finishes to created
		await expect(pa).resolves.toBeTruthy();
		releaseB(); // B's adoption reaches the stage-one guard: the phase arm
		await expect(pb).rejects.toThrow(/the chain is created/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("created");
		expect(chain.halt).toBeNull();
	});

	it("a raced adoption's stage-one count check refuses when a third attempt moved the count (round-10 item 1)", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 600_000),
							declared: { ...walkBudgets, create: 6 },
							remaining: { ...walkBudgets, create: 6 },
							globalShare: 500
						}
					]
				})
			])
		);
		// A parks at its POST; B records attempt 2, gets a 422, and parks at its post-422
		// identity read; the guard is cleared so C can record attempt 3 and park at its
		// POST. Releasing B: its adoption matches A's marker (the realistic L5 shape) and
		// reaches the stage-one count check — the store now holds THREE attempts while
		// B's pre-read expected two — so the count term refuses B.
		let releaseB!: () => void;
		const bParked = new Promise<void>((r) => {
			releaseB = r;
		});
		(h.github.repoCreate as ReturnType<typeof vi.fn>)
			.mockImplementationOnce(async () => {
				await new Promise<void>(() => {}); // A's POST parks forever (the test ends before it matters)
				return { id: 42, fullName: "example-org/repo" };
			})
			.mockRejectedValueOnce(Object.assign(new Error("name already exists"), { status: 422 })) // B loses the POST
			.mockImplementationOnce(async () => {
				await new Promise<void>(() => {}); // C's POST parks forever
				return { id: 42, fullName: "example-org/repo" };
			});
		// The identity reads, in order: A's (the name is free), B's pre-POST (free), B's
		// post-422 (A's repo — parked until the test releases it), and C's (free again).
		(h.github.identity as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce(undefined)
			.mockImplementationOnce(async () => {
				await bParked; // B parks at its post-422 identity read
				return { id: 42, fullName: "example-org/repo" };
			})
			.mockResolvedValue(undefined);
		(h.github.setActionsPermissions as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		// Both facts reads see A's marker — the repo was made by A's POST.
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const nonce = h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts![0]!.nonce; // always A's
			return {
				id: 42,
				fullName: "example-org/repo",
				private: true,
				createdAt: iso(T0),
				description: `repo-scrub create example-org/repo ${nonce}`
			};
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		h.call(actionArgs({ action: "repo_create" })); // A parks at its POST (attempt 1)
		await vi.waitFor(() => expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts).toHaveLength(1));
		(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();
		const pb = h.call(actionArgs({ action: "repo_create" })); // B records attempt 2, 422s, parks at its post-422 read
		await vi.waitFor(() => expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts).toHaveLength(2));
		(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();
		h.call(actionArgs({ action: "repo_create" })); // C records attempt 3 and parks at its POST
		await vi.waitFor(() => expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts).toHaveLength(3));
		releaseB(); // B's adoption matches A's marker — the stage-one count check refuses it
		await expect(pb).rejects.toThrow(/nothing was written by this call's stage one/); // 3 ≠ 2
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("deleted"); // nothing was proven
		expect(chain.halt).toBeNull();
		expect(chain.create.attempts).toHaveLength(3);
	});

	it("a re-proof while the winner is parked at its proof read is refused by the confirmed check (round-11 item 1)", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 600_000),
							declared: { ...walkBudgets, create: 4 },
							remaining: { ...walkBudgets, create: 4 },
							globalShare: 500
						}
					]
				})
			])
		);
		// A's POST succeeds and A parks at its proof read — its stage one has not run, so
		// `confirmed` is still null. B (the in-flight set cleared so its entry passes the
		// first line) adopts A's repo by A's marker, writes ITS stage one, and parks in
		// its quieting. Releasing A: the matched-form stage one's `confirmed !== null`
		// term is what refuses it — A must not overwrite B's proven stamp. B completes to
		// created; A writes nothing.
		let releaseAProof!: () => void;
		const aProofParked = new Promise<void>((r) => {
			releaseAProof = r;
		});
		let releaseBQuiet!: () => void;
		const bQuietParked = new Promise<void>((r) => {
			releaseBQuiet = r;
		});
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		let identityCalls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			identityCalls++;
			return identityCalls === 1 ? undefined : { id: 42, fullName: "example-org/repo" }; // A: the name is free; B: A's repo is there
		});
		let factsCalls = 0;
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			factsCalls++;
			if (factsCalls === 1) await aProofParked; // A parks at its proof read
			const nonce = h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts![0]!.nonce; // A's
			return {
				id: 42,
				fullName: "example-org/repo",
				private: true,
				createdAt: iso(T0),
				description: `repo-scrub create example-org/repo ${nonce}`
			};
		});
		let quietCalls = 0;
		(h.github.setActionsPermissions as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			quietCalls++;
			if (quietCalls === 1) await bQuietParked; // B parks inside its quieting
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const pa = h.call(actionArgs({ action: "repo_create" }));
		await vi.waitFor(() => expect(h.github.repoFacts).toHaveBeenCalledTimes(1)); // A parked at its proof read
		(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();
		const pb = h.call(actionArgs({ action: "repo_create" })); // B adopts, stage one, parks mid-quieting
		await vi.waitFor(() => expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(1));
		releaseAProof(); // A: the proof read resolves — the stage-one guard's confirmed term refuses it
		await expect(pa).rejects.toThrow(/nothing was written by this call's stage one/);
		releaseBQuiet(); // B finishes to created
		await expect(pb).resolves.toBeTruthy();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("created"); // B's re-proof stands
		expect(chain.halt).toBeNull();
		expect(chain.create.confirmed).not.toBeNull(); // B's stamp, never overwritten by A
		expect(chain.create.attempts).toHaveLength(1); // A's only: B's adoption records nothing, A wrote nothing
	});

	it("a raced adoption whose facts read sees the winner's marker is ADOPTED (round-10 L5)", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 600_000),
							declared: { ...walkBudgets, create: 4 },
							remaining: { ...walkBudgets, create: 4 },
							globalShare: 500
						}
					]
				})
			])
		);
		// The raced adoption: B's POST 422s (A's repo took the name), B records its
		// attempt, and its adoption's facts read returns A's marker — the repo was made by
		// A's POST and carries the chain's own nonce. The second call is ADOPTED (round-10
		// L5 ruling): this state is indistinguishable from a call recovering its own slow
		// attempt after a 422, the adopted repo always carries the chain's own marker
		// (never a squatter's), and the in-process guard serializes concurrent calls — the
		// durable compare-and-set is the second line. A, whose POST won, is refused by the
		// phase arm once B reaches created — the chain is already created, so a retry is
		// refused too, and root retires the chain instead.
		let releasePost!: () => void;
		const postParked = new Promise<void>((r) => {
			releasePost = r;
		});
		(h.github.repoCreate as ReturnType<typeof vi.fn>)
			.mockImplementationOnce(async () => {
				await postParked; // A's POST parks until B is adopted and reaches created
				return { id: 42, fullName: "example-org/repo" };
			})
			.mockRejectedValueOnce(Object.assign(new Error("name already exists"), { status: 422 })); // B loses the POST
		let identityCalls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			identityCalls++;
			return identityCalls === 3 ? { id: 42, fullName: "example-org/repo" } : undefined; // A and B's first reads: the name is free; B's post-422 read: A's repo
		});
		// Both facts reads see A's marker — the repo was made by A's POST and carries A's
		// nonce, whatever the store's later attempts say.
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const nonce = h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts![0]!.nonce; // always A's
			return {
				id: 42,
				fullName: "example-org/repo",
				private: true,
				createdAt: iso(T0),
				description: `repo-scrub create example-org/repo ${nonce}`
			};
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const pa = h.call(actionArgs({ action: "repo_create" })); // A parks at its POST (its attempt recorded)
		await vi.waitFor(() => expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts).toHaveLength(1));
		(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();
		const pb = h.call(actionArgs({ action: "repo_create" })); // B records its attempt, loses the POST, adopts — and re-proves
		await vi.waitFor(() => expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("created"));
		const pbCreated = (await pb) as { adopted?: boolean };
		expect(pbCreated.adopted).toBe(true); // B's adoption proved the create
		releasePost(); // A finishes its proof — and is refused: B's re-proof stands
		await expect(pa).rejects.toThrow(/The chain is already created — repo_create refuses; the create is done/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("created");
		expect(chain.halt).toBeNull();
		expect(h.github.repoCreate).toHaveBeenCalledTimes(2); // both POSTs fired
		expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(1); // B's quieting; A was refused before its own
	});

	it("a halt written while the create is parked keeps the chain halted (round-9 L1)", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		// A parks inside the quieting; a concurrent writer's section writes a halt into the
		// store (what another call's section would have done). A's stage four must refuse —
		// the halt is the store's truth until root's resume clears it — and the chain stays
		// halted, NOT created.
		let releaseQuiet!: () => void;
		const quietParked = new Promise<void>((r) => {
			releaseQuiet = r;
		});
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		(h.github.setActionsPermissions as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			await quietParked; // A parks inside the quieting
		});
		markerFacts(h); // A's proof read sees the marker the create carried
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const pa = h.call(actionArgs({ action: "repo_create" }));
		await vi.waitFor(() => expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(1)); // A is parked mid-quieting
		// The concurrent writer's section: the halt lands while A is parked.
		const state = h.readState();
		const chain = state.scrubs!["scrub-1"]!.chains[0]!;
		chain.halt = {
			at: iso(T0 + 1_000),
			reason: "written by a concurrent writer (create-unproven)",
			kind: "squat",
			label: "create-unproven"
		};
		h.seed(state);
		releaseQuiet(); // A: the quieting finishes — the halt gate in resolveActionScope
		// refuses A's post-quieting sections ("the chain is halted"); stage four's own
		// halt check is the belt-and-braces for a halt landing after those sections.
		// The halt gate in resolveActionScope is what refuses A's post-quieting sections
		// (round-9 L1); stage four's own halt arm is belt-and-braces for a halt landing
		// inside its section, between the scope resolution and the settled compare.
		await expect(pa).rejects.toThrow(/the chain is halted: written by a concurrent writer/);
		const done = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(done.phase).toBe("deleted"); // NOT created
		expect(done.halt).not.toBeNull(); // the halt stands
	});

	it("a raced create cannot halt ours when its facts read sees the snapshot description (round-8 M3)", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		// B's pre-read has the attempt but not the stamp; the in-process guard is cleared so
		// B's entry passes it and the durable compare-and-set is what refuses (the second
		// line). B's facts read returns the SNAPSHOT description — not the marker — while A
		// is parked in the restore, so B's adoption fails the marker match and would halt
		// our own proven repo; the CAS refuses the halt on the confirmed mismatch.
		let releasePost!: () => void;
		const postParked = new Promise<void>((r) => {
			releasePost = r;
		});
		let releaseB!: () => void;
		const bParked = new Promise<void>((r) => {
			releaseB = r;
		});
		let releaseRestore!: () => void;
		const restoreParked = new Promise<void>((r) => {
			releaseRestore = r;
		});
		let factsCalls = 0;
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			await postParked;
			return { id: 42, fullName: "example-org/repo" };
		});
		let identityCalls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			identityCalls++;
			if (identityCalls === 2) await bParked; // B parks at its identity read
			return identityCalls === 1 ? undefined : { id: 42, fullName: "example-org/repo" };
		});
		(h.github.setRepoMeta as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			await restoreParked; // A parks at the description restore
		});
		(h.github.setActionsPermissions as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		// The facts reads differ per call: A's proof read sees the marker the create
		// carried; B's adoption read sees the SNAPSHOT description — not the marker.
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const nonce = h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts!.at(-1)!.nonce;
			return factsCalls++ === 0
				? {
						id: 42,
						fullName: "example-org/repo",
						private: true,
						createdAt: iso(T0),
						description: `repo-scrub create example-org/repo ${nonce}`
					}
				: { id: 42, fullName: "example-org/repo", private: true, createdAt: iso(T0), description: "the snapshot's original description" };
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const pa = h.call(actionArgs({ action: "repo_create" }));
		await vi.waitFor(() => expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts).toHaveLength(1));
		// The in-process guard is cleared before B's entry so the durable compare-and-set
		// is what refuses (the second line under test).
		(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();
		const pb = h.call(actionArgs({ action: "repo_create" })); // B parks at its identity read
		releasePost(); // A: the proof, stage one, the quieting, the restore parks
		await vi.waitFor(() => expect(h.github.setRepoMeta).toHaveBeenCalledTimes(1));
		releaseB(); // B: the adoption, the failed marker match, the halt — refused by the CAS
		await expect(pb).rejects.toThrow(
			/the chain moved on while this call ran \(the chain is deleted, its proven stamp or attempt count changed\) — a concurrent repo_create is in flight; nothing was halted\. If a repo now exists at the name, a retry adopts it/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toBeNull(); // our own chain was never halted
		releaseRestore(); // A finishes to created
		await expect(pa).resolves.toBeTruthy();
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("created");
		expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(1);
		expect(h.github.setRepoFeatures).toHaveBeenCalledTimes(1);
		expect(h.github.setSecurityUpdates).toHaveBeenCalledTimes(1);
		expect(h.github.setVulnerabilityAlerts).toHaveBeenCalledTimes(1);
	});

	it("a plain double-submit: the 422 loser is refused, the winner proves with its own nonce (round-8 M2/M3)", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 600_000),
							declared: { ...walkBudgets, create: 4 },
							remaining: { ...walkBudgets, create: 4 },
							globalShare: 500
						}
					]
				})
			])
		);
		// Both calls see the name free; A's POST wins, B's gets the 422. B's post-422
		// identity read finds A's repo; its adoption's marker match fails (its stale
		// pre-read predates its own attempt) and the halt is refused by the confirmed
		// check in its own guard (the counts already agree: 2 = 2).
		// A's stage one uses the matched form: its own POST carried its own marker, so
		// the attempt count that moved underneath it (B's attempt) must not refuse it.
		let releasePost!: () => void;
		const postParked = new Promise<void>((r) => {
			releasePost = r;
		});
		let releaseB!: () => void;
		const bParked = new Promise<void>((r) => {
			releaseB = r;
		});
		let releaseQuiet!: () => void;
		const quietParked = new Promise<void>((r) => {
			releaseQuiet = r;
		});
		(h.github.repoCreate as ReturnType<typeof vi.fn>)
			.mockImplementationOnce(async () => {
				await postParked; // A's POST parks
				return { id: 42, fullName: "example-org/repo" };
			})
			.mockRejectedValueOnce(Object.assign(new Error("name already exists"), { status: 422 })); // B loses the POST
		let identityCalls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			identityCalls++;
			if (identityCalls === 3) await bParked; // B parks at its post-422 identity read
			return identityCalls === 3 ? { id: 42, fullName: "example-org/repo" } : undefined; // A and B's first reads: the name is free
		});
		(h.github.setActionsPermissions as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			await quietParked; // A parks inside the quieting
		});
		// The facts reads differ per call: A's proof read sees A's OWN marker (the first
		// attempt — B's attempt must not blind it); B's adoption read sees the LAST
		// attempt's marker (B's own — which B's stale pre-read does not carry).
		let factsCalls = 0;
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const attempts = h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts!;
			const nonce = factsCalls++ === 0 ? attempts[0]!.nonce : attempts.at(-1)!.nonce;
			return {
				id: 42,
				fullName: "example-org/repo",
				private: true,
				createdAt: iso(T0),
				description: `repo-scrub create example-org/repo ${nonce}`
			};
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const pa = h.call(actionArgs({ action: "repo_create" }));
		await vi.waitFor(() => expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts).toHaveLength(1)); // A's attempt recorded
		// The in-process guard is cleared before B's entry so the durable compare-and-set
		// is what refuses the loser (the second line under test).
		(h.service as unknown as { createInFlight: Set<string> }).createInFlight.clear();
		const pb = h.call(actionArgs({ action: "repo_create" }));
		await vi.waitFor(() => expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts).toHaveLength(2)); // both attempts recorded
		releasePost(); // A: the proof, stage one, the quieting parks; B: the 422, the adoption, the halt — refused
		await vi.waitFor(() => expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(1));
		releaseB();
		// The loser is refused by its halt's own guard: the check that fires is the
		// confirmed check — B's pre-read predates A's stage one, and the store's confirmed
		// stamp has changed under it by the time the halt's section runs (round-10 item 3).
		// The halt is refused ("nothing was halted"), so the loser's only recovery is a
		// retry, and the winner proves with its own nonce.
		await expect(pb).rejects.toThrow(/nothing was halted/);
		releaseQuiet(); // A finishes to created
		await expect(pa).resolves.toBeTruthy();
		expect(h.github.repoCreate).toHaveBeenCalledTimes(2); // both POSTs fired
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("created");
		expect(chain.halt).toBeNull();
		expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(1);
		expect(h.github.setRepoFeatures).toHaveBeenCalledTimes(1);
		expect(h.github.setSecurityUpdates).toHaveBeenCalledTimes(1);
		expect(h.github.setVulnerabilityAlerts).toHaveBeenCalledTimes(1);
	});
	it("the quieting halt's resume refuses a different id at the name (round-5 M1)", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					newId: 42,
					create: { attempted: iso(T0), confirmed: iso(T0) },
					halt: { at: iso(T0), reason: "quieting failed (create-quieting)", kind: "squat", label: "create-quieting" }
				})
			])
		);
		// The repo at the name is NOT the recorded proven repo: the resume refuses — the
		// quieting recovery no longer applies.
		const cliDeps: ScrubDeps = {
			log: () => {},
			error: () => {},
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState) => writeScrubFile(path, state, OWNER),
			rename: (from: string, to: string) => renameSync(from, to),
			readArchive: () => "",
			holdingIssueCount: async () => 0,
			holdingMarkerRead: async () => undefined,
			holdingMarkerWrite: async () => {},
			audit: () => {},
			identity: async () => ({ id: 99, fullName: "example-org/repo" })
		};
		await expect(
			scrubCommand("resume", ["example-org/repo", "--after-squat"], { otp: { statePath: join(h.dir, "otp-state.json") } }, cliDeps)
		).rejects.toThrow(/is not the chain's proven repo \(id 42\) — the quieting halt's recovery no longer applies/);
	});

	it("a fresh create with a one-op budget refuses before the POST (round-6 M1)", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 600_000),
							declared: { ...walkBudgets, create: 1 },
							remaining: { ...walkBudgets, create: 1 },
							globalShare: 500
						}
					]
				})
			])
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is free
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(
			/the create budget cannot cover the create and its description restore — a new continuation session buys more; nothing was spent/
		);
		expect(h.github.repoCreate).not.toHaveBeenCalled(); // no POST
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.remaining.create).toBe(1); // nothing was spent
		expect(chain.create.attempted).toBeNull(); // no attempt recorded
	});

	it("a session that cannot cover the description restore refuses before any write (round-5 M3)", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					newId: 42,
					create: { attempted: iso(T0), confirmed: iso(T0) },
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 600_000),
							declared: { ...walkBudgets, create: 0 },
							remaining: { ...walkBudgets, create: 0 },
							globalShare: 500
						}
					]
				})
			])
		);
		// The already-proven repo is at the name (the quieting halt's recovery): the
		// adoption's restore cannot fit the session's create budget — the refusal comes
		// BEFORE the quieting writes, and names the continuation-session recovery.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		(h.github.commitCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(
			/the create budget cannot cover the description restore — a new continuation session buys more; nothing was written/
		);
		expect(h.github.setActionsPermissions).not.toHaveBeenCalled(); // nothing was written
		expect(h.github.setRepoMeta).not.toHaveBeenCalled();
	});

	it("an already-proven repo that grew is not finished (round-5 L-b)", async () => {
		const h = harness(scrubFixture([deletedChain({ newId: 42, create: { attempted: iso(T0), confirmed: iso(T0) } })]));
		// The repo at the name IS the recorded new id, but it grew a commit since the
		// proven record: the emptiness is re-checked before the create finishes.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		(h.github.commitCount as ReturnType<typeof vi.fn>).mockResolvedValue(1);
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/it has commits already \(the repo is not empty\)/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "squat" });
		expect(h.github.setActionsPermissions).not.toHaveBeenCalled();
	});

	it("the create's pacer slot is taken before the attempt's time is read (round-4 M-A, round-5 X4)", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is free
		markerFacts(h);
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		// The recording pacer rides a service built on the harness's own store and clock,
		// and ADVANCES the clock on each acquire (round-6 M2): the attempt's time is read
		// after the slot, so it lands on the advanced instant — the reverse order would
		// leave it at the pre-advance one.
		const pacer = new CountingPacer(
			() => h.clock.t,
			() => {
				h.clock.t += 5000;
			}
		);
		const service2 = new ScrubService(
			h.store,
			() => repoIds,
			() => undefined,
			{
				gate: h.gate,
				github: h.github,
				now: () => h.clock.t,
				sleep: h.sleep,
				pacer
			}
		);
		await service2.handle(actionArgs({ action: "repo_create" }), h.caller);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		const attempted = Date.parse(chain.create.attempted!);
		expect(pacer.instants.length).toBeGreaterThan(0);
		expect(attempted).toBe(pacer.instants[0] + 5000); // the attempt's time is POST-advance
	});

	it("a delete reserve during the PC window names what is allowed (round-4 M-D/R4, round-5 X6)", async () => {
		const h = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		// The realistic window: the create's POST landed but its record did not, so the
		// name holds OUR repo at the new id — the consuming reserve's refusal is the H6
		// old-id mismatch, carrying the window note.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-2", scrubToken: "tok-1" })
		).rejects.toThrow(
			/the live repo at example-org\/repo is id 42, not the chain's old id 11.*while the create is unproven \(PC\), only a continuation's open reserve and its repo_create retry are allowed/
		);
	});

	it("a halted chain's session can still be closed (round-4 M-C)", async () => {
		const h = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		// Halt the chain (as create-unproven would).
		await h.store.run(() => {
			const state = h.store.read();
			if (!state.ok) throw new Error("unreadable");
			const scrub2 = state.state.scrubs["scrub-1"]!;
			h.store.write({
				...state.state,
				scrubs: {
					...state.state.scrubs,
					"scrub-1": {
						...scrub2,
						chains: [{ ...scrub2.chains[0]!, halt: { at: iso(T0), reason: "halted (create-unproven)", kind: "squat" } }]
					}
				}
			});
		});
		// The halt refuses the walk actions...
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/the chain is halted/);
		// ...but the session closes: it writes nothing upstream, and a stuck session holds
		// its share and blocks the agent's other chains.
		const out = (await h.call(actionArgs({ action: "session_close" }))) as { closed: string };
		expect(out.closed).toBe("example-org/repo");
	});

	it("a different id at the name never confirms the delete (round-4 M-E): the reserve refuses and the record stays attempted", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "moved-out", delete: { attempted: iso(T0), confirmed: null } })]));
		// The old repo was renamed and someone took the name: the crash read sees a
		// different id at the recorded name — NOT a confirmed delete.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(
			/a different repo \(id 99\) sits at example-org\/repo — the delete's outcome is not settled.*Remove the repo at the name, or retire the chain/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.attempted).not.toBeNull(); // the record stays attempted
		expect(chain.delete.confirmed).toBeNull();
		expect(chain.phase).toBe("moved-out");
	});

	it("refuses before the delete is confirmed, and once the create is fully recorded", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "deleted", delete: { attempted: iso(T0), confirmed: null } })]));
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/the delete is not confirmed/);
		const h2 = harness(scrubFixture([deletedChain({ phase: "created", create: { attempted: iso(T0), confirmed: iso(T0) } })]));
		// H-A (round 4): the created phase refuses repo_create outright.
		await expect(h2.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/repo_create runs in the deleted phase/);
	});

	it("the squatter in the window: a marker-less repo inside the attempt's window halts create-unproven, and nothing else can touch the chain", async () => {
		const h = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		// The create call timed out; the recovery reserves a continuation first (the chain
		// is not halted yet — the crash-recovery path), then a private, Actions-off, empty
		// repo appears at the name inside the window — with NO create marker.
		const reserved = (await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-2",
			scrubToken: "tok-1",
			scrubId: "scrub-1",
			budgets: { transfersOut: 5 },
			continuation: true
		})) as { detail: { reservation: { id: string; session: string } } };
		const pendingId = reserved.detail.reservation.id;
		expect(h.readState().reservation).not.toBeNull();
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 99,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0 + 5_000),
			hasDiscussions: false,
			description: null
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		// The retry halts create-unproven: the repo is never adopted.
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(
			/is not the create marker of any recorded attempt.*create-unproven.*--after-squat/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toMatchObject({ kind: "squat" });
		expect(chain.halt!.reason).toContain("(create-unproven)");
		expect(chain.newId).toBeNull(); // never adopted

		// While halted: a consume of the already-pending reservation is refused and voided —
		// no code is ever spent (authorizeOnce is never called, the accepted steps never move).
		const stepsBefore = chain.stepsAccepted;
		await expect(
			h.call({ action: "session_open", reservationId: pendingId, otp: "123456", session: "sess-2", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain is halted: .*nothing was spent/);
		expect(h.readState().reservation).toBeNull(); // voided
		// No code was ever spent and the accepted steps are exactly what they were.
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.stepsAccepted).toEqual(stepsBefore);
		// Every chain action is refused while halted — reserve (above), the walk actions,
		// the create — only the session closes (round-4 M-C).
		for (const action of ["abort", "settings_snapshot", "issue_transfer_back", "repo_create"] as const) {
			await expect(h.call(actionArgs({ action, ...(action === "issue_transfer_back" ? { originalNumber: 1 } : {}) }))).rejects.toThrow(
				/the chain is halted/
			);
		}
		// Past the void's cooldown: a continuation reserve is still refused, naming the halt.
		h.clock.t += 120_000 + 1;
		await expect(
			h.call({
				action: "reserve",
				kind: "open",
				owner: "example-org",
				repo: "repo",
				session: "sess-3",
				scrubToken: "tok-1",
				scrubId: "scrub-1",
				budgets: { transfersOut: 5 },
				continuation: true
			})
		).rejects.toThrow(/the chain is halted: .*create-unproven/);
		expect(h.readState().reservation).toBeNull(); // nothing was reserved
	});

	it("a continuation is allowed while the create is attempted and unproven (PC answer A), and its session runs only repo_create", async () => {
		const h = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		// The continuation reserve and its consume are allowed while the chain is in
		// `deleted` with the create attempted and not halted — the crash-recovery exception.
		const reserved = (await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-2",
			scrubToken: "tok-1",
			scrubId: "scrub-1",
			budgets: { transfersOut: 5, create: 2 },
			continuation: true
		})) as { detail: { reservation: { id: string } } };
		await expect(
			h.call({
				action: "session_open",
				reservationId: reserved.detail.reservation.id,
				otp: "123456",
				session: "sess-2",
				scrubToken: "tok-1"
			})
		).resolves.toBeTruthy();
		// Every action but repo_create is refused, with exactly what is allowed said.
		// (session_close is exempt — round-4 M-C: it writes nothing upstream, and the agent
		// must always be able to close the live session.)
		await expect(h.call(actionArgs({ action: "abort" }))).rejects.toThrow(/the only action this session may run is the repo_create retry/);
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(
			/the only action this session may run is the repo_create retry/
		);
		// The retry itself is allowed: the name is free (the 404 identity read), so the
		// create runs fresh and proves.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		// The proof read: the repo carries the marker of the attempt that just ran (a fresh
		// nonce, read back from the store's recorded attempt).
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
			const nonce = chain.create.attempts!.at(-1)!.nonce;
			return {
				id: 42,
				fullName: "example-org/repo",
				private: true,
				createdAt: iso(T0 + 1_000),
				hasDiscussions: false,
				description: createMarker(nonce)
			};
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		const out = (await h.call(actionArgs({ action: "repo_create" }))) as { created: string; repoId: number };
		expect(out).toMatchObject({ created: "example-org/repo", repoId: 42 });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.create.confirmed).not.toBeNull(); // proven: the exception ends
		expect(chain.phase).toBe("created");
		// And the session closes normally once the create is proven (round-4 M-C).
		const closed = (await h.call(actionArgs({ action: "session_close" }))) as { closed: string };
		expect(closed.closed).toBe("example-org/repo");
	});

	it("a second crash during the retry leaves the same unproven state (PC answer A)", async () => {
		const h = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		const reserved = (await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-2",
			scrubToken: "tok-1",
			scrubId: "scrub-1",
			budgets: { transfersOut: 5, create: 2 },
			continuation: true
		})) as { detail: { reservation: { id: string } } };
		await h.call({
			action: "session_open",
			reservationId: reserved.detail.reservation.id,
			otp: "123456",
			session: "sess-2",
			scrubToken: "tok-1"
		});
		// The retry's POST itself crashes (an uncertain outcome): the attempt is on disk,
		// the create is still unproven, and the chain is not halted.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockRejectedValue(Object.assign(new Error("socket hang up"), { status: undefined }));
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/socket hang up/);
		const afterCrash = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(afterCrash.create.attempted).not.toBeNull();
		expect(afterCrash.create.confirmed).toBeNull();
		expect(afterCrash.halt).toBeNull(); // an uncertain outcome never halts
		// The same recovery shape still works: the continuation reserve+consume is allowed.
		// (The consume's lapse set the slot cooldown; the clock moves past it.)
		h.clock.t += 120_000 + 1;
		const reserved2 = (await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-3",
			scrubToken: "tok-1",
			scrubId: "scrub-1",
			budgets: { transfersOut: 5, create: 2 },
			continuation: true
		})) as { detail: { reservation: { id: string } } };
		await expect(
			h.call({
				action: "session_open",
				reservationId: reserved2.detail.reservation.id,
				otp: "123456",
				session: "sess-3",
				scrubToken: "tok-1"
			})
		).resolves.toBeTruthy();
	});

	it("a 422 halts create-squatted when the repo at the name carries no marker of this chain's attempts", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		// The pre-GET answers free; the 422's GET answers the repo at the name.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined).mockResolvedValueOnce({
			id: 99,
			fullName: "example-org/repo"
		});
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("name already exists"), { status: 422 })
		);
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 99,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0 + 5_000),
			hasDiscussions: false,
			description: null
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/create-squatted.*--after-squat/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toMatchObject({ kind: "squat" });
		expect(chain.halt!.reason).toContain("(create-squatted)");
		// The op refunded (this call's POST provably wrote nothing); the attempt stays.
		expect(chain.sessions[0]!.remaining.create).toBe(2);
		expect(chain.create.attempts).toHaveLength(1);
		expect(chain.create.confirmed).toBeNull();
	});

	it("a 422 adopts a slow earlier attempt that landed after the retry's 404", async () => {
		// Attempt 1 timed out with nothing landed; the retry's pre-GET answers 404; the
		// retry's POST answers 422 — attempt 1's repo landed in between (slow GitHub). The
		// adoption test matches attempt 1's marker and window, and proves the create.
		const h = harness(
			scrubFixture([
				deletedChain({ create: { attempted: iso(T0 - 60_000), confirmed: null, attempts: [{ at: iso(T0 - 60_000), nonce: NONCE }] } })
			])
		);
		// The retry's pre-GET answers 404; the 422's GET answers the slow earlier attempt.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined).mockResolvedValueOnce({
			id: 42,
			fullName: "example-org/repo"
		});
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("name already exists"), { status: 422 })
		);
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 42,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0 - 30_000), // inside attempt 1's window
			hasDiscussions: false,
			description: createMarker(NONCE)
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		const out = (await h.call(actionArgs({ action: "repo_create" }))) as { adopted: boolean; repoId: number; phase: string };
		expect(out).toMatchObject({ adopted: true, repoId: 42, phase: "created" });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.newId).toBe(42);
		expect(chain.create.confirmed).not.toBeNull();
		// The retry recorded its own attempt before its 422 (its pre-GET answered 404, so
		// the fresh-attempt branch ran); the adoption still matched attempt 1's marker.
		expect(chain.create.attempts).toHaveLength(2);
		expect(chain.create.attempts![0]!.nonce).toBe(NONCE);
		expect(chain.create.attempts![1]!.nonce).not.toBe(NONCE);
		// The 422's op refunded; the adoption's description restore spent it again (L3).
		expect(chain.sessions[0]!.remaining.create).toBe(1);
	});

	it("an uncertain create whose own repo landed adopts it as proven, with the description and homepage set from the snapshot", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] },
					snapshot: { ...SNAPSHOT, kinds: { ...SNAPSHOT.kinds, meta: { description: "the description", homepage: "https://example.org" } } }
				})
			])
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 42,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0 + 5_000),
			hasDiscussions: false,
			description: createMarker(NONCE)
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		const out = (await h.call(actionArgs({ action: "repo_create" }))) as { adopted: boolean; repoId: number; phase: string };
		expect(out).toMatchObject({ adopted: true, repoId: 42, phase: "created" });
		expect(h.github.setRepoMeta).toHaveBeenCalledWith("example-org/repo", {
			description: "the description",
			homepage: "https://example.org"
		});
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.newId).toBe(42);
		expect(chain.create.confirmed).not.toBeNull();
	});

	it("a marker with another attempt's nonce, or another chain's, is not adopted", async () => {
		for (const description of [createMarker(OTHER_NONCE), createMarker(NONCE, "example-org/other")]) {
			const h = harness(
				scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
			);
			(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
			(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
				id: 99,
				fullName: "example-org/repo",
				private: true,
				createdAt: iso(T0 + 5_000),
				hasDiscussions: false,
				description
			});
			(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
			await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/is not the create marker of any recorded attempt/);
			expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "squat" });
		}
	});

	it("a repo created outside the attempt's window is not adopted, on either side of it", async () => {
		for (const createdAt of [iso(T0 - 31_000), iso(T0 + 45_000)]) {
			const h = harness(
				scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
			);
			(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
			(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
				id: 99,
				fullName: "example-org/repo",
				private: true,
				createdAt,
				hasDiscussions: false,
				description: createMarker(NONCE)
			});
			(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
			await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/outside the attempt's window/);
			expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "squat" });
		}
	});

	it("a repo with issues, or with Actions on, is not adopted", async () => {
		const base = {
			id: 99,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0 + 5_000),
			hasDiscussions: false,
			description: createMarker(NONCE)
		};
		const h = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue(base);
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 3, lowest: 4 });
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/it has 3 issue\(s\) already/);
		const h2 = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		(h2.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		(h2.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue(base);
		(h2.github.commitCount as ReturnType<typeof vi.fn>).mockResolvedValue(1);
		(h2.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		// Actions is NOT part of the proof (round-4 H-B ruling) — the emptiness check is
		// COMMITS: a repo with any commit is not adopted.
		await expect(h2.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/it has commits already/);
		for (const h3 of [h, h2]) expect(h3.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "squat" });
	});

	it("a repo with a PR and zero issues is not adopted (round-4 finding 1)", async () => {
		const h = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		// A write-access org member opens a PR (#1) on the fresh repo during the uncertain
		// window: the issues read counts zero (it skips PRs), the PR read does not.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 42,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0 + 5_000),
			hasDiscussions: false,
			description: createMarker(NONCE)
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(1);
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/it has 1 PR\(s\) already/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toMatchObject({ kind: "squat" });
		expect(chain.newId).toBeNull(); // never adopted: the walk never meets the foreign #1
	});

	it("the two identity reads disagreeing is a halt, never an adoption (round-4 finding 2)", async () => {
		const h = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		// The name resolved to id 99 at the pre-check and to id 42 at the verification
		// read: the repo moved between the reads — fail closed.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 42,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0 + 5_000),
			hasDiscussions: false,
			description: createMarker(NONCE)
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/moved between the reads \(id 99 then 42\)/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "squat" });
	});

	it("a public repo, or one that cannot be inspected, is not adopted", async () => {
		const h = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 99,
			fullName: "example-org/repo",
			private: false,
			createdAt: iso(T0 + 5_000),
			hasDiscussions: false,
			description: createMarker(NONCE)
		});
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/it is not private/);
		const h2 = harness(
			scrubFixture([deletedChain({ create: { attempted: iso(T0), confirmed: null, attempts: [{ at: iso(T0), nonce: NONCE }] } })])
		);
		(h2.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		(h2.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		// A failed inspection is a RETRYABLE refusal now (round-4 L6): the read says nothing
		// about the repo, and a repo that vanished between the reads recovers as a fresh
		// attempt on the retry.
		await expect(h2.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/could not be inspected — retry repo_create/);
		expect(h2.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toBeNull();
	});

	it("a taken name with no create attempt of this broker's is a squatter halt, never an adoption", async () => {
		const h = harness(scrubFixture([deletedChain()])); // create.attempted is null: the first repo_create
		// A private, empty, fresh repo someone else created at the name before us.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 99,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0 + 60_000),
			hasDiscussions: false,
			description: null
		});
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/no create attempt of this broker's to compare against/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toMatchObject({ kind: "squat" });
		expect(chain.newId).toBeNull(); // never adopted
	});

	it("after the resume the next attempt carries a fresh nonce, and the old attempts stay recorded", async () => {
		// The resumed chain (root cleared the squatter halt): the old attempt stays in the
		// record and the next repo_create appends a FRESH one — never a reused nonce.
		const h = harness(
			scrubFixture([
				deletedChain({ create: { attempted: iso(T0 - 60_000), confirmed: null, attempts: [{ at: iso(T0 - 60_000), nonce: NONCE }] } })
			])
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is free
		markerFacts(h);
		const out = (await h.call(actionArgs({ action: "repo_create" }))) as { phase: string };
		expect(out).toMatchObject({ phase: "created" });
		const attempts = h.readState().scrubs!["scrub-1"]!.chains[0]!.create.attempts!;
		expect(attempts).toHaveLength(2);
		expect(attempts[0]!.nonce).toBe(NONCE);
		expect(attempts[1]!.nonce).toMatch(/^[0-9a-f]{32}$/);
		expect(attempts[1]!.nonce).not.toBe(NONCE);
	});

	it("a rate-limited create refunds the op and keeps the attempts; an uncertain one keeps them unrefunded", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is free
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("rate limited"), { status: 429, headers: { "retry-after": "60" } })
		);
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/the create failed.*refunded/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.remaining.create).toBe(2); // refunded
		expect(chain.create.attempts).toHaveLength(1); // the attempt stays recorded as history
		expect(chain.create.confirmed).toBeNull();
	});

	it("the definite create's proof read requires the returned id and the marker", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is free
		(h.github.repoCreate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		// The proof read answers a different id: not proven, no halt — the retry re-reads.
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 99,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0 + 5_000),
			hasDiscussions: false,
			description: createMarker(NONCE)
		});
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/the create is not proven; retry repo_create/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toBeNull();

		// The proof read answers the right id but a wrong description: create-unproven.
		const h2 = harness(scrubFixture([deletedChain()]));
		(h2.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		(h2.github.repoCreate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		(h2.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 42,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0 + 5_000),
			hasDiscussions: false,
			description: null
		});
		await expect(h2.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(
			/does not carry this attempt's create marker.*create-unproven/
		);
		expect(h2.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "squat" });
	});

	it("a quieting failure after the POST halts create-quieting; the resume's retry re-runs the quieting (round-4 H-B ruling)", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is free
		markerFacts(h); // the proof read sees the marker the create just carried
		(h.github.setActionsPermissions as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 502 }));
		await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(
			/created and proven, but its quieting failed.*create-quieting.*nothing to delete.*resume example-org\/repo --after-squat/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.newId).toBe(42); // the repo exists and is proven
		expect(chain.create.confirmed).not.toBeNull();
		expect(chain.halt).toMatchObject({ kind: "squat", label: "create-quieting" }); // the structured label (M1)
		expect(chain.halt!.reason).toContain("(create-quieting)");
		expect(chain.phase).toBe("deleted"); // not created yet
		expect(chain.sessions[0]!.remaining.create).toBe(1); // NEVER refunded — the POST wrote
		// While halted: every chain action is refused, no matter the phase.
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/the chain is halted/);
		// The recovery: root's resume --after-squat (the repo must still be the recorded new
		// id — the identity read returns 42), then repo_create adopts it and re-runs the
		// quieting idempotently. The emptiness re-check (round-5 L-b) reads the proven repo.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		(h.github.commitCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		const cliDeps: ScrubDeps = {
			log: () => {},
			error: () => {},
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState) => writeScrubFile(path, state, OWNER),
			rename: (from: string, to: string) => renameSync(from, to),
			readArchive: () => "",
			holdingIssueCount: async () => 0,
			holdingMarkerRead: async () => undefined,
			holdingMarkerWrite: async () => {},
			audit: () => {},
			identity: async (fullName: string) => {
				const r = h.github.identity as ReturnType<typeof vi.fn> as (n: string) => Promise<{ id: number; fullName: string } | undefined>;
				return await r(fullName);
			}
		};
		await scrubCommand(
			"resume",
			["example-org/repo", "--after-squat"],
			{ otp: { statePath: join(h.dir, "otp-state.json") } } as never,
			cliDeps
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toBeNull();
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		markerFacts(h);
		const retry = (await h.call(actionArgs({ action: "repo_create" }))) as { adopted: boolean; phase: string };
		expect(retry).toMatchObject({ adopted: true, phase: "created" });
		expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(2); // the idempotent quieting ran again
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("created");
	});

	it("the quieting is the very next upstream write after the proven record, one slot per write (round-4 H-B ruling, M-B)", async () => {
		const h = harness(scrubFixture([deletedChain()]));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is free
		markerFacts(h);
		const order: string[] = [];
		for (const [name, mock] of [
			["setActionsPermissions", h.github.setActionsPermissions],
			["setRepoFeatures", h.github.setRepoFeatures],
			["setSecurityUpdates", h.github.setSecurityUpdates],
			["setVulnerabilityAlerts", h.github.setVulnerabilityAlerts],
			["setRepoMeta", h.github.setRepoMeta]
		] as const)
			(mock as ReturnType<typeof vi.fn>).mockImplementation(async () => {
				order.push(name);
				return undefined;
			});
		const out = (await h.call(actionArgs({ action: "repo_create" }))) as { phase: string };
		expect(out.phase).toBe("created");
		// The quieting's four writes run BEFORE the description restore, in the ruling's order...
		expect(order).toEqual(["setActionsPermissions", "setRepoFeatures", "setSecurityUpdates", "setVulnerabilityAlerts", "setRepoMeta"]);
		// ...with the OFF values as their payloads (round-5 X2).
		expect(h.github.setActionsPermissions).toHaveBeenNthCalledWith(1, "example-org/repo", { enabled: false });
		expect(h.github.setRepoFeatures).toHaveBeenNthCalledWith(1, "example-org/repo", { has_discussions: false });
		expect(h.github.setSecurityUpdates).toHaveBeenNthCalledWith(1, "example-org/repo", false);
		expect(h.github.setVulnerabilityAlerts).toHaveBeenNthCalledWith(1, "example-org/repo", false);
		// The create budget: the POST spent the first op, the description restore the second.
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.create).toBe(0);
	});
});

it("a walk action refuses while the create is unconfirmed", async () => {
	const h = harness(
		scrubFixture([
			chainFixture({
				phase: "created",
				newId: 42,
				create: { attempted: iso(T0), confirmed: null }, // the quieting has not finished
				movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } }
			})
		])
	);
	await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/the create is not confirmed yet/);
	expect(h.github.transferNode).not.toHaveBeenCalled(); // nothing walks on an unconfirmed repo
});

it("the adoption halts when the live id is not the recorded new id", async () => {
	// The quieting failed after the POST (newId 42 recorded, confirmed null); a squatter
	// has since taken the name with a different id.
	const h = harness(scrubFixture([deletedChain({ newId: 42, create: { attempted: iso(T0), confirmed: iso(T0) } })]));
	(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
	(h.github.repoFacts as ReturnType<typeof vi.fn>).mockResolvedValue({
		id: 99,
		fullName: "example-org/repo",
		private: true,
		createdAt: iso(T0 + 60_000),
		hasDiscussions: false
	});
	await expect(h.call(actionArgs({ action: "repo_create" }))).rejects.toThrow(/not the recorded new id 42/);
	const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
	expect(chain.halt).toMatchObject({ kind: "squat" });
	expect(chain.newId).toBe(42); // the recorded id stands, never adopted over
});

describe("mergeMarkerContent (round-3 item 7)", () => {
	it("keys chains by their id: a second cycle at the same name never inherits the old chain's terminal phase", () => {
		const existing: HoldingMarker = {
			scrubId: "scrub-1",
			chains: [
				{ repo: "example-org/repo", phase: "finished", id: 11 }, // the first cycle's chain
				{ repo: "example-org/repo", phase: "open", id: 12 } // the second cycle's chain
			]
		};
		const next: HoldingMarker = {
			scrubId: "scrub-1",
			chains: [
				{ repo: "example-org/repo", phase: "open", id: 11 },
				{ repo: "example-org/repo", phase: "moved-out", id: 12 }
			]
		};
		const merged = mergeMarkerContent(existing, next);
		// Chain 12's move to moved-out survives; chain 11 stays at its terminal finished —
		// a name-keyed merge would have crossed the two entries.
		expect(merged.chains).toEqual([
			{ repo: "example-org/repo", phase: "finished", id: 11 },
			{ repo: "example-org/repo", phase: "moved-out", id: 12 }
		]);
	});

	it("an id shared by two chains (retire-then-continue) never lets the terminal phase bleed (round-4 R2)", () => {
		// The retired chain is pre-delete: the lock stays held and the next cycle appends a
		// chain with the SAME old id and name. The marker's #11 entry carries the retired
		// chain's terminal aborted phase; the live chain's fresh entry is at a lower phase.
		const existing: HoldingMarker = {
			scrubId: "scrub-1",
			chains: [{ repo: "example-org/repo", phase: "aborted", id: 11 }]
		};
		const next: HoldingMarker = {
			scrubId: "scrub-1",
			chains: [
				{ repo: "example-org/repo", phase: "open", id: 11 }, // the live second cycle
				{ repo: "example-org/repo", phase: "aborted", id: 11 } // the retired first cycle
			]
		};
		// The id is ambiguous on both sides: no phase comes from the marker — the fresh
		// store state stands for both entries.
		expect(mergeMarkerContent(existing, next).chains).toEqual([
			{ repo: "example-org/repo", phase: "open", id: 11 },
			{ repo: "example-org/repo", phase: "aborted", id: 11 }
		]);
	});

	it("duplicate legacy entries with the same name never match by name (round-4 R2)", () => {
		// A pre-id marker carrying two same-named entries (a pruned chain's terminal phase
		// beside a live one): the name is ambiguous on the marker side — no fallback match,
		// the fresh phase stands.
		const existing: HoldingMarker = {
			scrubId: "scrub-1",
			chains: [
				{ repo: "example-org/repo", phase: "finished" }, // a pruned chain's terminal entry
				{ repo: "example-org/repo", phase: "moved-out" } // the live chain's own entry
			]
		};
		const next: HoldingMarker = {
			scrubId: "scrub-1",
			chains: [{ repo: "example-org/repo", phase: "created", id: 11 }]
		};
		expect(mergeMarkerContent(existing, next).chains).toEqual([{ repo: "example-org/repo", phase: "created", id: 11 }]);
	});

	it("a marker written before the ids existed merges by name when the name is unique", () => {
		const existing: HoldingMarker = {
			scrubId: "scrub-1",
			chains: [{ repo: "example-org/repo", phase: "deleted" }] // a legacy entry, no id
		};
		const next: HoldingMarker = {
			scrubId: "scrub-1",
			chains: [{ repo: "example-org/repo", phase: "created", id: 11 }]
		};
		// The legacy entry is the only match for the one written chain; created ranks above
		// deleted, so the newer phase stands.
		expect(mergeMarkerContent(existing, next).chains).toEqual([{ repo: "example-org/repo", phase: "created", id: 11 }]);
	});
});

describe("while a chain is halted (PC)", () => {
	const haltedChain = (): ChainRecord =>
		deletedChain({
			halt: {
				at: iso(T0),
				reason: "the repo at example-org/repo (id 99) cannot be adopted: it is not private (create-unproven)",
				kind: "squat"
			}
		});

	it("a continuation reserve, a first open, and a consuming reserve are all refused, naming the halt", async () => {
		const h = harness(scrubFixture([haltedChain()]));
		const reserveArgs = {
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-2",
			scrubToken: "tok-1",
			scrubId: "scrub-1",
			budgets: { transfersOut: 5 }
		};
		await expect(h.call({ ...reserveArgs, continuation: true })).rejects.toThrow(/the chain is halted: .*create-unproven/);
		await expect(h.call(reserveArgs)).rejects.toThrow(/it is halted: .*create-unproven/);
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-2", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain is halted: .*create-unproven/);
		expect(h.readState().reservation).toBeNull(); // nothing was reserved, whatever the kind
	});

	it("a consume of a pending reservation voids it before the code when the halt landed after the reserve", async () => {
		const h = harness(scrubFixture([deletedChain({ phase: "moved-out", delete: { attempted: null, confirmed: null } })])); // not halted yet
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET());
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: false, packages: [] });
		const reserved = (await h.call({
			action: "reserve",
			kind: "delete",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1"
		})) as {
			detail: { reservation: { id: string } };
		};
		const pendingId = reserved.detail.reservation.id;
		// The halt lands after the reserve (root records it, or the create's adoption does).
		await h.store.run(() => {
			const state = h.store.read();
			if (!state.ok) throw new Error("unreadable");
			const scrub = state.state.scrubs["scrub-1"]!;
			const chain = scrub.chains[0]!;
			h.store.write({
				...state.state,
				scrubs: {
					...state.state.scrubs,
					"scrub-1": {
						...scrub,
						chains: [{ ...chain, halt: { at: iso(T0), reason: "halted by the test (create-unproven)", kind: "squat" } }]
					}
				}
			});
		});
		await expect(
			h.call({ action: "repo_delete", reservationId: pendingId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain is halted: .*nothing was spent/);
		expect(h.readState().reservation).toBeNull(); // voided
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled(); // the code was never spent
	});
});

describe("settings_restore (pre-walk)", () => {
	it("restores the snapshot's labels and milestones that the recreated repo lacks", async () => {
		const h = harness(scrubFixture([deletedChain({ phase: "created", create: { attempted: iso(T0), confirmed: iso(T0) }, newId: 42 })]));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" }); // the live id is the new id
		(h.github.labels as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		(h.github.milestones as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["labels", "milestones"] }))) as {
			restored: Record<string, string[]>;
		};
		expect(out.restored).toEqual({ labels: ["bug"], milestones: ["v1"] });
		expect(h.github.createLabel).toHaveBeenCalledWith("example-org/repo", { name: "bug", color: "ff0000" });
		expect(h.github.createMilestone).toHaveBeenCalledWith("example-org/repo", { title: "v1", state: "open" });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.restoreKinds).toEqual({ labels: ["bug"], milestones: ["v1"] });
		expect(chain.sessions[0]!.remaining.settings).toBe(1); // one op spent
	});

	it("skips what exists, refuses kinds outside the pre-walk set, and checks the live id", async () => {
		const h = harness(scrubFixture([deletedChain({ phase: "created", create: { attempted: iso(T0), confirmed: iso(T0) }, newId: 42 })]));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" }); // the live id is the new id
		(h.github.labels as ReturnType<typeof vi.fn>).mockResolvedValue([{ name: "bug" }]);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }))) as { restored: Record<string, string[]> };
		// An already-present item (GitHub's default labels) counts as applied — the skip IS
		// the satisfaction, or the completeness rule would deadlock on it.
		expect(out.restored).toEqual({ labels: ["bug"] });
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["webhooks"] }))).rejects.toThrow(/only labels and milestones/);
		// The live id must be the recorded new id (B1).
		const h2 = harness(scrubFixture([deletedChain({ phase: "created", create: { attempted: iso(T0), confirmed: iso(T0) }, newId: 42 })]));
		(h2.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(h2.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }))).rejects.toThrow(
			/is not the chain's recorded new id 42/
		);
	});

	it("a 5xx mid-restore records what was created and stays spent (no refund)", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					phase: "created",
					create: { attempted: iso(T0), confirmed: iso(T0) },
					newId: 42,
					snapshot: {
						takenAt: iso(T0),
						kinds: {
							labels: [
								{ name: "bug", color: "ff0000" },
								{ name: "infra", color: "00ff00" }
							],
							milestones: []
						},
						issueState: {},
						orgSecretAccess: { actions: [], dependabot: [], variables: [] }
					}
				})
			])
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		(h.github.labels as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		(h.github.createLabel as ReturnType<typeof vi.fn>).mockResolvedValueOnce({}); // the first label lands
		(h.github.createLabel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 502 })); // the second fails
		// A per-item 5xx is RECORDED (retriable) and the kind continues — no wedge.
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }))) as {
			failed: Record<string, Array<{ item: string; status: number }>>;
		};
		expect(out.failed.labels).toEqual([{ item: "infra", status: 502 }]);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.restoreKinds).toEqual({ labels: ["bug"] }); // what was created before the failure is recorded
		expect(chain.sessions[0]!.remaining.settings).toBe(1); // stays spent — the op wrote
	});

	it("a refundable failure refunds AND records what was created before it", async () => {
		const h = harness(
			scrubFixture([
				deletedChain({
					phase: "created",
					create: { attempted: iso(T0), confirmed: iso(T0) },
					newId: 42,
					snapshot: {
						takenAt: iso(T0),
						kinds: {
							labels: [
								{ name: "bug", color: "ff0000" },
								{ name: "infra", color: "00ff00" }
							],
							milestones: []
						},
						issueState: {},
						orgSecretAccess: { actions: [], dependabot: [], variables: [] }
					}
				})
			])
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		(h.github.labels as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		(h.github.createLabel as ReturnType<typeof vi.fn>).mockResolvedValueOnce({});
		(h.github.createLabel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("rate limit"), { status: 403, headers: { "x-ratelimit-remaining": "0" } })
		);
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }))).rejects.toThrow(/refunded/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.restoreKinds).toEqual({ labels: ["bug"] });
		expect(chain.sessions[0]!.remaining.settings).toBe(2); // refunded (2 - 1 spent + 1 refund)
	});
});

describe("session_close", () => {
	it("closes the caller's live session, which is never live again", async () => {
		const h = harness();
		const out = (await h.call(actionArgs({ action: "session_close" }))) as { closed: string; closedAt: string };
		expect(out.closed).toBe("example-org/repo");
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.closedAt).toEqual(expect.any(String)); // history, never live again
		await expect(h.call(actionArgs({ action: "session_close" }))).rejects.toThrow(/no live session in any of your chains/);
	});

	it("a close whose session another close stamped mid-call refuses in the mutex (round-8 M4)", async () => {
		// The real interleaving (round-9 X15): sessionClose has no await between its
		// pre-mutex checks and its section, so both closes' pre-reads land before either
		// section runs. The queued pruneRetention sweeps of the eight session_status calls
		// (and the consume's held section ahead of them) position close A's section AFTER
		// close B's pre-read, so B's in-mutex section is what finds the session stamped —
		// the pre-mutex live check passes for both. session_status itself is synchronous
		// (it adds no section of its own beyond its sweep); the consume's §5 identity read
		// runs via readForOpen BETWEEN sections, not under the mutex — it is only the
		// synchronization point that tells the test the consume has started.
		const h = harness();
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		const state0 = h.readState();
		const chain0 = state0.scrubs!["scrub-1"]!.chains[0]!;
		chain0.phase = "moved-out";
		chain0.movedOut = { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } };
		h.seed(state0);
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).resolves.toBeTruthy();
		let releaseIdentity!: () => void;
		const identityParked = new Promise<void>((r) => {
			releaseIdentity = r;
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			await identityParked; // the consume's §5 read parks INSIDE its section
			return { id: 11, fullName: "example-org/repo" };
		});
		const consume = h.call({
			action: "repo_delete",
			reservationId: h.readState().reservation!.id,
			session: "sess-1",
			scrubToken: "tok-1",
			otp: "123456"
		});
		// Round-13 item 1: the section-level order is what matters, and a Promise.race on
		// pb can NEVER observe it (a settled promise still races false against a sync
		// resolve). Instead, the write that sets close A's stamp advances the clock before
		// close B's section runs — so a re-stamp by B would write a different value and
		// the unchanged assertion below would fail.
		const storeAny = h.store as unknown as { write: (s: ScrubState) => void };
		const origWrite = storeAny.write.bind(h.store);
		storeAny.write = (s: ScrubState): void => {
			origWrite(s);
			if (s.scrubs["scrub-1"]?.chains[0]?.sessions[0]?.closedAt) h.clock.t += 5_000;
		};
		await vi.waitFor(() => expect(h.github.identity).toHaveBeenCalledTimes(1)); // the consume has started
		// Round-10 item 7: advance the clock before the closes, so close A's stamp is
		// written at the clock's then-current value — the freshness assertion below fails
		// if closedAt isn't written fresh.
		h.clock.t += 5_000;
		const atClose = h.clock.t;
		const pa = h.call(actionArgs({ action: "session_close" }));
		const pb = h.call(actionArgs({ action: "session_close" }));
		for (let i = 0; i < 8; i++) h.call(actionArgs({ action: "session_status" })); // eight no-op sections queued
		releaseIdentity(); // the consume finishes; the sections and the closes interleave
		await expect(consume).resolves.toBeTruthy();
		await expect(pa).resolves.toBeTruthy();
		// Close A's stamp, captured before B's refused close (round-9 X16): the value is
		// exactly the clock's at the close, proving it was written fresh (round-10 item 7).
		const stamped = h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.closedAt;
		expect(stamped).toBe(iso(atClose));
		await expect(pb).rejects.toThrow(/the session was already closed or replaced while the close ran — nothing was closed/);
		// B's refusal left A's stamp untouched — a re-stamp by B would now be visible,
		// because the wrapper above advanced the clock after A's stamping write.
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.closedAt).toBe(stamped);
	});

	it("names the chain's repo when several are live, and refuses a match that is not exact", async () => {
		const h = harness(scrubFixture([chainFixture(), chainFixture({ oldId: 12, oldName: "other-org/repo" })]));
		await expect(h.call(actionArgs({ action: "session_close" }))).rejects.toThrow(
			/live sessions in 2 chains \(example-org\/repo, other-org\/repo\)/
		);
		await expect(h.call(actionArgs({ action: "session_close", repo: "nowhere/repo" }))).rejects.toThrow(
			/no live session of yours in a chain at nowhere\/repo/
		);
		await expect(h.call(actionArgs({ action: "session_close", repo: "repo" }))).rejects.toThrow(/name it exactly \(owner\/repo\)/);
		const out = (await h.call(actionArgs({ action: "session_close", repo: "other-org/repo" }))) as { closed: string };
		expect(out.closed).toBe("other-org/repo");
		const chains = h.readState().scrubs!["scrub-1"]!.chains;
		expect(chains[0]!.sessions[0]!.closedAt).toBeUndefined(); // the other session untouched
		expect(chains[1]!.sessions[0]!.closedAt).toEqual(expect.any(String));
	});

	it("a wrong scrub token refuses the close", async () => {
		const h = harness();
		await expect(h.call(actionArgs({ action: "session_close", scrubToken: "tok-2" }))).rejects.toThrow(
			/the scrub token does not match this scrub/
		);
	});
});

describe("the marker writes under the store mutex (review item 7)", () => {
	/** Two chains of one scrub, one agent each, both in snapshotted with a live session. */
	const twoChains = (): ScrubState =>
		scrubFixture([
			chainFixture(),
			chainFixture({
				oldId: 12,
				oldName: "example-org/other",
				agent: "other",
				sessions: [
					{
						openedAt: iso(T0),
						expiresAt: iso(T0 + 4_965_000),
						declared: { transfersOut: 5, holdingMeta: 2, snapshot: 2, abortTransfers: 5 },
						remaining: { transfersOut: 5, holdingMeta: 2, snapshot: 2, abortTransfers: 5 },
						globalShare: 500
					}
				]
			})
		]);

	const deferred = <T,>(): [Promise<T>, (value: T) => void] => {
		let release!: (value: T) => void;
		const promise = new Promise<T>((resolve) => {
			release = resolve;
		});
		return [promise, release];
	};

	it("two overlapping phase changes: the marker reflects both moves, in append order, and never regresses", async () => {
		const h = harness(twoChains());
		// The marker as it stands on holding, with real sha semantics.
		const initial = {
			scrubId: "scrub-1",
			tokenHash: hashToken("tok-1"),
			chains: [
				{ repo: "example-org/repo", phase: "snapshotted", id: 11 },
				{ repo: "example-org/other", phase: "snapshotted", id: 12 }
			]
		};
		const marker: { content: typeof initial; sha: string } = { content: initial, sha: "m0" };
		let seq = 1;
		const puts: Array<{ content: typeof initial; sha: string | undefined }> = [];
		(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ sha: marker.sha, content: marker.content }));
		(h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mockImplementation(async (content: typeof initial, sha?: string) => {
			if (marker.content && sha !== marker.sha) throw Object.assign(new Error("412 sha mismatch"), { status: 409 });
			marker.content = content;
			marker.sha = `m${seq++}`;
			puts.push({ content, sha });
		});
		// Each chain's zero-issues read parks on its own gate, so the two sections interleave.
		const [gateA, releaseA] = deferred<{ count: number }>();
		const [gateB, releaseB] = deferred<{ count: number }>();
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) =>
			fullName === "example-org/repo" ? gateA : gateB
		);
		// A's marker GET parks until B's whole flow has landed: A's content was built before
		// B's move committed, and A's write must not lower B's phase.
		let releaseAGet!: () => void;
		const aGetParked = new Promise<void>((resolve) => {
			releaseAGet = resolve;
		});
		let parkedGet = false;
		(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			parkedGet = true;
			await aGetParked;
			return { sha: marker.sha, content: marker.content };
		});
		const pa = h.call(actionArgs({ action: "issue_transfer_out" }), h.caller);
		const pb = h.call(actionArgs({ action: "issue_transfer_out" }), { user: "other", connection: "c9a8b7c6d5e4f3a2" });
		await releaseA({ count: 0 });
		await new Promise<void>((r) => {
			const tick = (): void => (parkedGet ? r() : setTimeout(tick, 5));
			tick();
		});
		await releaseB({ count: 0 });
		await pb;
		releaseAGet();
		await pa;
		// Both chains moved-out, in the store's append order — A's late write carried B's
		// newer phase instead of regressing it.
		expect(marker.content.chains).toEqual([
			{ repo: "example-org/repo", phase: "moved-out", id: 11 },
			{ repo: "example-org/other", phase: "moved-out", id: 12 }
		]);
		for (const put of puts) expect(put.content.chains).toEqual(marker.content.chains);
	});

	it("a 409 re-reads the sha and rebuilds from the store's current state", async () => {
		const h = harness(twoChains());
		const initial = {
			scrubId: "scrub-1",
			tokenHash: hashToken("tok-1"),
			chains: [
				{ repo: "example-org/repo", phase: "snapshotted", id: 11 },
				{ repo: "example-org/other", phase: "snapshotted", id: 12 }
			]
		};
		const marker: { content: typeof initial; sha: string } = { content: initial, sha: "m0" };
		let seq = 1;
		const puts: Array<{ content: typeof initial; sha: string | undefined }> = [];
		(h.github.holdingMarker as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ sha: marker.sha, content: marker.content }));
		// A's PUT parks BEFORE the sha check, so the check sees the marker as B left it: the
		// write conflicts, and the rebuild that follows must land the current state.
		let releaseAPut!: () => void;
		const aPutParked = new Promise<void>((resolve) => {
			releaseAPut = resolve;
		});
		let parkedPut = false;
		(h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mockImplementation(async (content: typeof initial, sha?: string) => {
			if (!parkedPut) {
				parkedPut = true;
				await aPutParked;
			}
			if (marker.content && sha !== marker.sha) throw Object.assign(new Error("409 sha mismatch"), { status: 409 });
			marker.content = content;
			marker.sha = `m${seq++}`;
			puts.push({ content, sha });
		});
		const [gateA, releaseA] = deferred<{ count: number }>();
		const [gateB, releaseB] = deferred<{ count: number }>();
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) =>
			fullName === "example-org/repo" ? gateA : gateB
		);
		const pa = h.call(actionArgs({ action: "issue_transfer_out" }), h.caller);
		const pb = h.call(actionArgs({ action: "issue_transfer_out" }), { user: "other", connection: "c9a8b7c6d5e4f3a2" });
		await releaseA({ count: 0 });
		await new Promise<void>((r) => {
			const tick = (): void => (parkedPut ? r() : setTimeout(tick, 5));
			tick();
		});
		await releaseB({ count: 0 });
		await pb;
		expect(marker.content.chains).toEqual([
			{ repo: "example-org/repo", phase: "moved-out", id: 11 },
			{ repo: "example-org/other", phase: "moved-out", id: 12 }
		]);
		releaseAPut();
		await pa;
		// The rebuilt write landed with the CURRENT sha (the fresh one, not the stale m0 the
		// first attempt carried) and both moves — the stale content never overwrote B's phase.
		const last = puts.at(-1)!;
		expect(last.sha).toBe("m1");
		expect(last.content.chains).toEqual([
			{ repo: "example-org/repo", phase: "moved-out", id: 11 },
			{ repo: "example-org/other", phase: "moved-out", id: 12 }
		]);
		expect(marker.content.chains).toEqual(last.content.chains);
	});
});
