/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/holding-delete-archive-failure.test.vitest.mts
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

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";

const ROOT = join(process.cwd(), "tmp", "holding-delete-archive-tests");

mkdirSync(ROOT, { recursive: true });
let n = 0;

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();

const READ_SET = () => ({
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
	watchers: 2
});

const BUDGETS = {
	transfersOut: 5,
	holdingMeta: 2,
	snapshot: 2,
	abortTransfers: 5,
	create: 2,
	settings: 5,
	transfersBack: 5,
	rebuilds: 5,
	rebuildComments: 5,
	placeholders: 5,
	placeholderDeletes: 5,
	holdingDeletes: 5,
	relinks: 5,
	edits: 5
};

/** A chain in the created phase, mid-walk: the recreate confirmed, nextNumber at 1. */
const chainFixture = (over: Partial<ChainRecord> = {}): ChainRecord => ({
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
	sessions: [
		{
			openedAt: iso(T0),
			expiresAt: iso(T0 + 4_965_000),
			declared: BUDGETS,
			remaining: { ...BUDGETS },
			globalShare: 500
		}
	],
	snapshot: {
		takenAt: iso(T0),
		kinds: { labels: [], milestones: [] },
		issueState: {},
		orgSecretAccess: { actions: [], dependabot: [], variables: [] }
	},
	destructionSet: READ_SET(),
	npmAck: null,
	delete: { attempted: iso(T0), confirmed: iso(T0) },
	create: { attempted: iso(T0), confirmed: iso(T0) },
	movedOut: {},
	rebuilt: {},
	placeholders: [],
	restoreKinds: {},
	stepsAccepted: [],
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

/** A counting pacer (round-4 M-B's test): every acquire is counted, so a flow can assert
 * slots == upstream writes. */
class CountingPacer {
	acquires = 0;
	async acquire(): Promise<void> {
		this.acquires++;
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
		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })), // the live id is the new id
		runState: vi.fn(async () => ({ status: "completed", conclusion: "success" })),
		maxIssueNumber: vi.fn(async () => 7),
		destructionSet: vi.fn(async () => READ_SET()),
		readSnapshot: vi.fn(async () => ({
			kinds: { labels: [], milestones: [] },
			issueState: {},
			orgSecretAccess: { actions: [], dependabot: [], variables: [] }
		})),
		allIssues: vi.fn(async () => ({ count: 0, lowest: undefined })),
		pullCount: vi.fn(async () => 0),
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z" })),
		issueNodeById: vi.fn(async () => ({ nodeId: "node-4", number: 4, repoDatabaseId: 2 })), // on holding (id 2)
		transferIssueToHolding: vi.fn(async () => ({ nodeId: "n", number: 1 })),
		transferNode: vi.fn(async (_nodeId: string, toRepoName: string) => {
			expect(toRepoName).toBe("example-org/repo"); // the destination is the live repo at the chain's name
			return { number: 1, fullName: "example-org/repo" };
		}),
		findTransferredIssue: vi.fn(async () => undefined),
		repoNodeId: vi.fn(async () => "holding-node"),
		holdingLabels: vi.fn(async () => []),
		holdingMilestones: vi.fn(async () => []),
		createHoldingLabel: vi.fn(async () => {}),
		createHoldingMilestone: vi.fn(async () => {}),
		labels: vi.fn(async () => []),
		milestones: vi.fn(async () => []),
		createLabel: vi.fn(async () => {}),
		createMilestone: vi.fn(async () => {}),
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
		repoFacts: vi.fn(async () => ({ id: 42, fullName: "example-org/repo", private: true, createdAt: iso(T0), description: null })),
		setRepoMeta: vi.fn(async () => {}),
		setActionsPermissions: vi.fn(async () => undefined),
		setRepoFeatures: vi.fn(async () => undefined),
		setMergeSettings: vi.fn(async () => undefined),
		setSecurityUpdates: vi.fn(async () => undefined),
		setVulnerabilityAlerts: vi.fn(async () => undefined),
		commitCount: vi.fn(async () => 0),
		repoCreate: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })),
		issueAt: vi.fn(async () => undefined), // every number is free: the walk proceeds
		createIssue: vi.fn(async (_fullName: string, title: string) => ({ nodeId: `new-${title.slice(0, 8)}`, number: 1 })),
		deleteIssue: vi.fn(async () => {}),
		issueArchive: vi.fn(async (_fullName: string, number: number) => ({
			nodeId: "node-4",
			number,
			title: "the original",
			body: "the body",
			state: "open",
			createdAt: "2026-11-01T10:00:00Z",
			closedAt: null,
			labels: ["bug"],
			comments: [{ id: 1, author: "alice", body: "a comment", createdAt: "2026-11-01T11:00:00Z" }]
		})),
		issueMeta: vi.fn(async () => ({ id: "I_kwDOA", comments: 0, userContentEdits: 0, createdAt: iso(T0 + 60_000) })),
		issueComments: vi.fn(async () => []),
		addComment: vi.fn(async () => ({ id: 555 })),
		commitResolves: vi.fn(async () => true),
		defaultBranch: vi.fn(async () => "main"),
		commentIssue: vi.fn(async () => 1),
		issueBody: vi.fn(async () => "the body"),
		commentBody: vi.fn(async () => "a comment"),
		setIssueBody: vi.fn(async () => {}),
		setCommentBody: vi.fn(async () => {}),
		setIssueState: vi.fn(async () => {}),
		lockIssue: vi.fn(async () => {}),
		unlockIssue: vi.fn(async () => {}),
		pinIssue: vi.fn(async () => {}),
		unpinIssue: vi.fn(async () => {}),
		setLabels: vi.fn(async () => {}),
		setMilestone: vi.fn(async () => {}),
		setIssueType: vi.fn(async () => {}),
		orgIssueTypes: vi.fn(async () => ["bug", "task"]),
		addSubIssue: vi.fn(async () => {}),
		npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] }))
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
			holdingRepo: "example-org/holding",
			pacer
		}
	);
	const caller = { user: "repo", connection: "c1a2b3c4d5e6f7a8" };
	const call = (args: Record<string, unknown>, who: { user: string; connection?: string } = caller): Promise<unknown> =>
		service.handle(args, who).then((o) => o.result);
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

/** holding_delete never deletes the original from holding unless its archive was written and read back. */
describe("holding_delete when the archive fails", () => {
	const setup = () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } } })]));
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-3", number: 3, repoDatabaseId: 2 });
		return h;
	};

	it("the archive write fails: nothing is deleted", async () => {
		const h = setup();
		vi.spyOn(h.store, "appendArchive").mockImplementation(() => {
			throw new Error("ENOSPC: no space left on device");
		});
		await expect(h.call(actionArgs({ action: "holding_delete", node: "node-3" }))).rejects.toThrow();
		expect(h.github.deleteIssue).not.toHaveBeenCalled();
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.movedOut["node-3"]).toMatchObject({ resolution: "rebuilt-pending" });
	});

	it("the archive's read-back fails: nothing is deleted", async () => {
		const h = setup();
		(h.store as unknown as { verifyArchive: () => void }).verifyArchive = () => {
			throw new Error("the archive read back from disk is not what was written");
		};
		await expect(h.call(actionArgs({ action: "holding_delete", node: "node-3" }))).rejects.toThrow();
		expect(h.github.deleteIssue).not.toHaveBeenCalled();
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.movedOut["node-3"]).toMatchObject({ resolution: "rebuilt-pending" });
	});

	it("the archive is good: the original is deleted", async () => {
		const h = setup();
		await h.call(actionArgs({ action: "holding_delete", node: "node-3" }));
		expect(h.github.deleteIssue).toHaveBeenCalledTimes(1);
	});
});
