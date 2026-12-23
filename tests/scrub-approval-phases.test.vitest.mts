/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-approval-phases.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798041600)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798041600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The text of a further session (a continuation reserve), per chain phase, through the
 * real reserve action: where the chain stands, whether a loss list is shown, and what the
 * session may run (checked against the phase checks in the service).
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { type ScrubGithub } from "../src/scrub/github.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-approval-phase-tests");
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

type Identity = { id: number; fullName: string } | undefined;

/** Reserve a continuation against `chain` while the repo answers `live`; returns the second summary line. */
const continuation = async (chain: ChainRecord, live: Identity, budgets: Record<string, number>): Promise<string> => {
	const h = harness(scrubFixture([chain]));
	(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(live);
	const out = (await h.call({
		action: "reserve",
		kind: "open",
		owner: "example-org",
		repo: "repo",
		session: "sess-2",
		scrubToken: "tok-1",
		scrubId: "scrub-1",
		budgets,
		continuation: true
	})) as { summary: string[] };
	expect(out.summary).toHaveLength(3);
	return out.summary[1] ?? "";
};

const NEW = { id: 42, fullName: "example-org/repo" };
const OLD = { id: 11, fullName: "example-org/repo" };
const confirmed = { delete: { attempted: iso(T0), confirmed: iso(T0) }, create: { attempted: iso(T0), confirmed: iso(T0) }, newId: 42 };
const inHolding = {
	"node-1": { originalNumber: 1, resolution: "in-holding" as const },
	"node-2": { originalNumber: 2, resolution: "in-holding" as const }
};
const NEVER = /point of no return|destroys nothing|transfer out\./;

describe("a continuation's text, per phase, through the reserve action", () => {
	it("open: loss list, no transfer line, the snapshot is retaken", async () => {
		const line = await continuation(chainFixture({ phase: "open", sessions: [] }), OLD, { snapshot: 2 });
		expect(line).toContain("CONTINUATION of scrub scrub-1 at example-org/repo: chain phase open, 0 issues in holding.");
		expect(line).toContain("Lost if the repo is deleted");
		expect(line).toContain("Opening the session retakes the snapshot.");
		expect(line).not.toMatch(NEVER);
	});

	it("snapshotted: loss list and the actions valid in the phase, with their budgets", async () => {
		const line = await continuation(chainFixture(), OLD, {
			transfersOut: 3,
			holdingMeta: 1,
			snapshot: 1,
			abortTransfers: 2,
			transfersBack: 4
		});
		expect(line).toContain("chain phase snapshotted");
		expect(line).toContain("Lost if the repo is deleted");
		expect(line).toContain("The session may run: settings_snapshot (1), holding_labels (1), issue_transfer_out (3), abort (2).");
		expect(line).not.toContain("issue_transfer_back");
		expect(line).not.toMatch(NEVER);
	});

	it("moved-out: loss list, issues in holding, no holding_labels", async () => {
		const line = await continuation(chainFixture({ phase: "moved-out", movedOut: inHolding }), OLD, { transfersOut: 3, holdingMeta: 1 });
		expect(line).toContain("chain phase moved-out, 2 issues in holding.");
		expect(line).toContain("Lost if the repo is deleted");
		expect(line).toContain("The session may run: issue_transfer_out (3).");
		expect(line).not.toContain("holding_labels");
		expect(line).not.toMatch(NEVER);
	});

	it("moved-out and the repo answers 404: unreadable and not confirmed, never already deleted, loss kept", async () => {
		const line = await continuation(chainFixture({ phase: "moved-out", movedOut: inHolding }), undefined, { transfersOut: 3 });
		expect(line).toContain("The repo can't be read now and the chain has no confirmed delete");
		expect(line).toContain("lost access");
		expect(line).toContain("Lost if the repo is deleted: not read, unknown.");
		expect(line).not.toMatch(/already deleted|destroys nothing|was deleted and recreated/);
	});

	it("deleted (confirmed, no create yet): already deleted, repo_create only, no loss list", async () => {
		const line = await continuation(deletedChain(), undefined, { create: 1, transfersBack: 3 });
		expect(line).toContain("chain phase deleted");
		expect(line).toContain("already deleted (the delete is confirmed on the chain) and can't be deleted again");
		expect(line).toContain("The session may run: repo_create (1).");
		expect(line).not.toContain("Lost if the repo is deleted");
		expect(line).not.toMatch(NEVER);
	});

	it("deleted with the create unproven (PC): only repo_create and session_close", async () => {
		const line = await continuation(deletedChain({ create: { attempted: iso(T0), confirmed: null } }), undefined, { create: 1 });
		expect(line).toContain("The create is attempted and not proven yet: this session can run only repo_create and session_close.");
		expect(line).not.toContain("The session may run:");
	});

	it("created: the new repo answers, no loss list or old transfer line, deletes are named with budgets", async () => {
		const line = await continuation(chainFixture({ phase: "created", ...confirmed, movedOut: inHolding }), NEW, {
			transfersBack: 4,
			rebuilds: 2,
			placeholders: 1,
			placeholderDeletes: 2,
			holdingDeletes: 3,
			relinks: 1,
			settings: 1,
			edits: 9
		});
		expect(line).toContain("chain phase created, 2 issues in holding.");
		expect(line).toContain("was deleted and recreated (the delete is confirmed on the chain); the new repo is live");
		expect(line).toContain(
			"The session may run: issue_transfer_back (4), issue_rebuild (2), placeholder_create (1), placeholder_delete (2), holding_delete (3), relink (1), settings_restore (1)."
		);
		expect(line).not.toContain("issue_edit");
		expect(line).toContain("holding_delete removes rebuilt originals from the holding repo after archiving them");
		expect(line).toContain("placeholder_delete removes placeholder issues");
		expect(line).toContain("This code does not delete the repo.");
		expect(line).not.toContain("Lost if the repo is deleted");
		expect(line).not.toMatch(NEVER);
	});

	it("walked: issue_edit and secret_access appear, restore_waive needs no budget", async () => {
		const line = await continuation(chainFixture({ phase: "walked", ...confirmed }), NEW, {
			edits: 2,
			secretAccess: 1,
			holdingDeletes: 1,
			transfersBack: 5
		});
		expect(line).toContain("The session may run: holding_delete (1), issue_edit (2), secret_access (1), restore_waive.");
		expect(line).not.toContain("issue_transfer_back");
		expect(line).not.toContain("placeholder_delete");
		expect(line).not.toContain("Lost if the repo is deleted");
	});

	it("restored: settings_restore, secret_access, restore_waive and settings_diff", async () => {
		const line = await continuation(chainFixture({ phase: "restored", ...confirmed }), NEW, { settings: 1, secretAccess: 1 });
		expect(line).toContain("The session may run: settings_restore (1), secret_access (1), restore_waive, settings_diff.");
		expect(line).not.toContain("finish");
	});

	it("actions-on: finish is listed", async () => {
		const line = await continuation(chainFixture({ phase: "actions-on", ...confirmed }), NEW, { settings: 1 });
		expect(line).toContain("The session may run: settings_restore (1), restore_waive, settings_diff, finish.");
		expect(line).not.toContain("Lost if the repo is deleted");
	});

	it("a budget that fits nothing in the phase leaves only the budgetless actions", async () => {
		const line = await continuation(chainFixture({ phase: "restored", ...confirmed }), NEW, { transfersOut: 1 });
		expect(line).toContain("The session may run: restore_waive, settings_diff.");
	});
});
