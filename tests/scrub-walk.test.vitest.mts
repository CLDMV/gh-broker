/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-walk.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:40-08:00 (1796802580)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The walk (design #291 §4c): the recreated repo's issue sequence is rebuilt one number
 * at a time — transfer back, rebuild (with the broker's hidden marker and nonce), and
 * placeholders for PR numbers and gaps — with the number-consuming pre-check (B3)
 * adopting what already landed and halting on a foreign issue or a 410, the landed number
 * checked (N6), holding_delete archiving before it deletes, and the chain reaching walked
 * only when every number is consumed, every moved-out node is resolved and no placeholder
 * remains.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { scrubCommand } from "../src/cli/scrub.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-walk-tests");

/** The marker's authenticator the service computes (round-2 item 4): HMAC-SHA256
 * keyed by the chain's nonce over the marker's fields, truncated to 128 bits. */
const markerAuth = (kind: string, chain: string, original: number, seq?: number): string =>
	createHmac("sha256", "nonce-1")
		.update(`${kind}|${chain}|${original}${seq !== undefined ? `|${seq}` : ""}`)
		.digest("hex")
		.slice(0, 32);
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
		issueMarks: vi.fn(async () => ({ labels: [], milestone: null })),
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
		updateLabel: vi.fn(async () => {}),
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

/** Root's `resume <chain> --accept-shift` through the real store writer. */
const resumeShift = async (h: ReturnType<typeof harness>, chainName: string): Promise<void> => {
	const code = await scrubCommand("resume", [chainName, "--accept-shift"], { otp: { statePath: join(h.dir, "otp.json") } } as never, {
		log: () => {},
		error: (line: string) => {
			throw new Error(line);
		},
		now: () => h.clock.t,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		readArchive: (path: string) => readFileSync(path, "utf8")
	});
	if (code !== 0) throw new Error("the resume failed");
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

describe("the pacer counts every upstream write (round-4 M-B)", () => {
	/**
	 * EVERY write member the flow can touch (round-5 M4): the wrapper covers the whole
	 * set, so a GitHub write that runs without a pacer slot fails the test — not only the
	 * nine this flow happens to exercise. The create leg is FIVE writes (the fixture is
	 * already proven, so the POST never fires): the quieting's four and the restore.
	 */
	const WRITES = [
		"writeHoldingMarker",
		"deleteHoldingMarker",
		"createIssue",
		"deleteIssue",
		"transferIssueToHolding",
		"transferNode",
		"repoCreate",
		"repoDelete",
		"setRepoMeta",
		"setRepoFeatures",
		"setDefaultBranch",
		"setActionsPermissions",
		"setSelectedActions",
		"setSecurityUpdates",
		"setVulnerabilityAlerts",
		"setCustomProperties",
		"createVariable",
		"updateVariable",
		"createEnvironment",
		"createEnvironmentVariable",
		"createDeploymentBranchPolicy",
		"createWebhook",
		"updateWebhook",
		"addCollaborator",
		"addTeam",
		"grantOrgSecretRepo",
		"dispatchWorkflow",
		"createLabel",
		"updateLabel",
		"createMilestone",
		"createHoldingLabel",
		"createHoldingMilestone",
		"addComment",
		"setIssueBody",
		"setCommentBody",
		"setIssueState",
		"setLabels",
		"setMilestone",
		"pinIssue",
		"addSubIssue",
		"setIssueType",
		"lockIssue",
		"setMergeSettings"
	] as const;

	it("every upstream write the driven actions make takes exactly one slot", async () => {
		const pacer = new CountingPacer();
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "deleted",
					delete: { attempted: iso(T0), confirmed: iso(T0) },
					movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } },
					snapshot: {
						takenAt: iso(T0),
						kinds: { labels: [], milestones: [] },
						issueState: { "1": { locked: true, pinned: false, activeLockReason: "off-topic" } },
						orgSecretAccess: { actions: [], dependabot: [], variables: [] }
					}
				})
			]),
			pacer
		);
		let writes = 0;
		for (const name of WRITES) {
			const original = h.github[name] as unknown as (...args: unknown[]) => Promise<unknown>;
			(h.github[name] as unknown as ReturnType<typeof vi.fn>) = vi.fn(async (...args: unknown[]) => {
				writes++;
				return await original(...args);
			});
		}
		// The create leg is five writes: the quieting's four and the description restore —
		// the fixture is already proven, so there is no POST (round-5 X5), and the dead
		// repoCreate/repoFacts mocks are gone (round-6 L2). The reads mocked below are not
		// WRITES members, so no mockResolvedValue replaces a counting wrapper here.
		(h.github.commitCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0, lowest: undefined });
		(h.github.pullCount as ReturnType<typeof vi.fn>).mockResolvedValue(0);
		await h.call(actionArgs({ action: "repo_create" }));
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("created");
		// The walk: a rebuild (two writes), a relink's lock (one), and a holding delete (one).
		// The transfer out and the delete consume live earlier in the chain (the moved-out
		// phase) and take their own slots there; their files' tests cover them.
		(h.github.issueNode as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-1", repoId: 11, createdAt: iso(T0) });
		await h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" })); // createIssue + writeHoldingMarker
		await h.call(actionArgs({ action: "relink", original: 1, field: "lock" })); // lockIssue (round-7 L4)
		await h.call(actionArgs({ action: "holding_delete", node: "node-1" })); // deleteIssue
		// Every upstream write took exactly one pacer slot, and nothing else did.
		expect(writes).toBeGreaterThan(0);
		expect(pacer.acquires).toBe(writes);
		expect(h.github.lockIssue).toHaveBeenCalledWith("example-org/repo", 1, "off-topic");
	});

	it("the settings restore's merge kind drives setMergeSettings with its own slot (round-7 L4)", async () => {
		const pacer = new CountingPacer();
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "walked",
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						takenAt: iso(T0),
						kinds: { labels: [], milestones: [], merge: { allow_squash_merge: true } },
						issueState: {},
						orgSecretAccess: { actions: [], dependabot: [], variables: [] }
					}
				})
			]),
			pacer
		);
		(h.github.runState as ReturnType<typeof vi.fn>).mockResolvedValue({ status: "completed", conclusion: "success" });
		await h.call(actionArgs({ action: "settings_restore", kinds: ["merge"] }));
		expect(h.github.setMergeSettings).toHaveBeenCalledWith("example-org/repo", { allow_squash_merge: true });
		expect(h.github.writeHoldingMarker).toHaveBeenCalled(); // the restore records the kind in the marker (round-8 L-d)
		expect(pacer.acquires).toBe(2); // the merge write and the restore's marker write, one slot each
	});
});

describe("issue_transfer_back", () => {
	it("transfers the next in-holding issue back, records it, and advances nextNumber", async () => {
		const h = harness(
			scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } } })])
		);
		const out = (await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))) as { transferred: number; landed: number };
		expect(out).toMatchObject({ transferred: 1, landed: 1 });
		expect(h.github.transferNode).toHaveBeenCalledWith("node-1", "example-org/repo"); // to the live repo at the chain's name
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["node-1"]).toMatchObject({ originalNumber: 1, resolution: "transferred-back", landedNumber: 1 });
		expect(chain.nextNumber).toBe(2);
		expect(chain.sessions[0]!.remaining.transfersBack).toBe(4);
		const manual = readFileSync(join(h.dir, "manual.md"), "utf8");
		expect(manual).toContain("issue #1 landed as #1");
	});

	it("refuses an issue that is not in holding, or not next in the walk", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-2": { originalNumber: 2, resolution: "in-holding" } } })]));
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 3 }))).rejects.toThrow(/no in-holding issue.*3/);
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 2 }))).rejects.toThrow(
			/not next in the walk: nextNumber is 1/
		);
	});

	it("refuses a node that is not on holding (N1)", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-1", number: 1, repoDatabaseId: 99 });
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/is not on holding/);
		expect(h.github.transferNode).not.toHaveBeenCalled();
	});

	it("adopts a transfer that already landed (B3) without calling again", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		// Issue #1 exists in the recreated repo and IS the expected node.
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "node-1",
			id: 900,
			number: 1,
			body: "the body",
			createdAt: iso(T0 + 60_000),
			author: "repo-scrub"
		});
		const out = (await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))) as { adopted: boolean; landed: number };
		expect(out).toMatchObject({ adopted: true, landed: 1 });
		expect(h.github.transferNode).not.toHaveBeenCalled();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["node-1"]).toMatchObject({ resolution: "transferred-back", landedNumber: 1 });
		expect(chain.nextNumber).toBe(2);
	});

	it("a landed number that doesn't match halts the chain for root's --accept-shift", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockResolvedValue({ number: 5, fullName: "example-org/repo" });
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(
			/landed on #5, not the expected #1.*resume example-org\/repo --accept-shift/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toMatchObject({ kind: "shift", intent: "transfer-back", landed: 5, originalNumber: 1 });
	});

	it("a foreign issue at the expected number halts the chain", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "I_foreign",
			id: 901,
			number: 1,
			body: "not ours",
			createdAt: iso(T0 - 500_000),
			author: "repo-scrub"
		});
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(
			/not ours \(a foreign issue took the number\)/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toMatchObject({ kind: "foreign", expected: 1, nodeId: "I_foreign" });
		expect(h.github.transferNode).not.toHaveBeenCalled();
	});

	it("a 410 on the expected number (a deleted issue holds it) halts the chain", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({ gone: true });
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(
			/held by a deleted issue \(410\)/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toMatchObject({ kind: "gone", expected: 1 });
	});

	it("a refundable transfer failure refunds the op", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("nope"), { status: 422 }));
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(
			/nothing was written, and the op is refunded/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.sessions[0]!.remaining.transfersBack).toBe(5); // refunded
	});
});

describe("issue_rebuild", () => {
	it("the marker body never carries the chain's nonce, and a create attempt's nonce verifies no walk marker (round-3 PC answer B)", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		await h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }));
		const [, , body] = (h.github.createIssue as ReturnType<typeof vi.fn>).mock.calls[0]!;
		// The body carries the authenticator, never the nonce it is keyed by.
		expect(String(body)).not.toContain("nonce-1");
		// A marker built with a CREATE ATTEMPT's nonce (a different secret) verifies
		// nothing: the adoption refuses it as foreign.
		const createNonce = "create-attempt-nonce-abcdef";
		const fakeAuth = createHmac("sha256", createNonce).update(`rebuild|example-org/repo|1`).digest("hex").slice(0, 32);
		const h2 = harness(
			scrubFixture([
				chainFixture({
					movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } },
					// The create is PROVEN (its own nonce stays recorded as history); the walk
					// marker is keyed by the chain's own nonce, not by any attempt's.
					create: { attempted: iso(T0), confirmed: iso(T0), attempts: [{ at: iso(T0), nonce: createNonce }] }
				})
			])
		);
		(h2.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "new-fake",
			id: 908,
			number: 1,
			body: `<!-- repo-scrub rebuild example-org/repo 1 ${fakeAuth} -->`,
			createdAt: iso(T0 + 60_000),
			author: "repo-scrub"
		});
		await expect(h2.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))).rejects.toThrow(
			/not ours \(a foreign issue took the number\)/
		);
		expect(h2.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "foreign" });
	});

	it("creates the rebuild with the broker's marker (kind, chain, number, nonce) and records it", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		const out = (await h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "the leak", body: "the body" }))) as {
			rebuilt: number;
			landed: number;
		};
		expect(out).toMatchObject({ rebuilt: 1, landed: 1 });
		const [, , body] = (h.github.createIssue as ReturnType<typeof vi.fn>).mock.calls[0]!;
		expect(String(body)).toContain(`<!-- repo-scrub rebuild example-org/repo 1 ${markerAuth("rebuild", "example-org/repo", 1)} -->`);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.rebuilt).toEqual({ "1": expect.stringContaining("new-") });
		expect(chain.movedOut["node-1"]).toMatchObject({ originalNumber: 1, resolution: "rebuilt-pending", landedNumber: 1 }); // the original node
		expect(chain.nextNumber).toBe(2);
	});

	it("a number is transferred back or rebuilt, never both (N1)", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		await h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }));
		await expect(h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))).rejects.toThrow(
			/not next in the walk|no in-holding issue/
		);
	});

	it("adopts a rebuild that already landed by its marker (B3), and refuses a FAKE marker (the nonce check)", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		// The issue at #1 carries this chain's marker with the right nonce: adopted.
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "new-adopted",
			id: 902,
			number: 1,
			body: `the body\n\n<!-- repo-scrub rebuild example-org/repo 1 ${markerAuth("rebuild", "example-org/repo", 1)} -->`,
			createdAt: iso(T0 + 60_000),
			author: "repo-scrub"
		});
		const out = (await h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))) as { adopted: boolean };
		expect(out.adopted).toBe(true);
		expect(h.github.createIssue).not.toHaveBeenCalled();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.rebuilt["1"]).toBe("new-adopted");
		expect(chain.movedOut["node-1"]).toMatchObject({ resolution: "rebuilt-pending", landedNumber: 1 }); // the original node

		// A body with a marker whose nonce is wrong (the agent faked one) is NOT ours: halt.
		const h2 = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		(h2.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "new-fake",
			id: 903,
			number: 1,
			body: `the body\n\n<!-- repo-scrub rebuild example-org/repo 1 FORGED-NONCE -->`,
			createdAt: iso(T0 + 60_000),
			author: "repo-scrub"
		});
		await expect(h2.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))).rejects.toThrow(
			/not ours \(a foreign issue took the number\)/
		);
		expect(h2.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "foreign" });
	});

	it("a marker copied from another KIND is not ours (round-4 L4): the authenticator is bound to the kind", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		// The body's SHAPE is a rebuild marker on #1 (the kind word matches, so the parse
		// reaches the authenticator), but the authenticator is the VALID one computed for a
		// PLACEHOLDER on #1, copied verbatim: only the HMAC compare can refuse this.
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "new-kind",
			id: 907,
			number: 1,
			body: `the body\n\n<!-- repo-scrub rebuild example-org/repo 1 ${markerAuth("placeholder", "example-org/repo", 1)} -->`,
			createdAt: iso(T0 + 60_000),
			author: "repo-scrub"
		});
		await expect(h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))).rejects.toThrow(
			/not ours \(a foreign issue took the number\)/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "foreign" });
	});

	it("a marker COPIED from another number is not ours (round-2 item 4): the authenticator is bound to the number", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		// The body carries a VALID authenticator — but computed for #2, pasted onto #1.
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "new-copied",
			id: 904,
			number: 1,
			body: `the body\n\n<!-- repo-scrub rebuild example-org/repo 1 ${markerAuth("rebuild", "example-org/repo", 2)} -->`,
			createdAt: iso(T0 + 60_000),
			author: "repo-scrub"
		});
		await expect(h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))).rejects.toThrow(
			/not ours \(a foreign issue took the number\)/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "foreign" });
	});

	it("a landed number that doesn't match halts with the rebuild's intent recorded", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		(h.github.createIssue as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "new-x", number: 4 });
		await expect(h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))).rejects.toThrow(
			/landed on #4, not the expected #1/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toMatchObject({ kind: "shift", intent: "rebuild", landed: 4, originalNumber: 1 });
	});
});

describe("placeholder_create and placeholder_delete", () => {
	it("a gap gets a placeholder carrying the marker, and the walk advances past it", async () => {
		const h = harness(scrubFixture([chainFixture({ maxNumber: 3 })])); // no moved-out issue at #1: a gap
		const out = (await h.call(actionArgs({ action: "placeholder_create" }))) as { placeholder: number; landed: number };
		expect(out).toMatchObject({ placeholder: 1, landed: 1 });
		// The broker sets the title (design §4c); the marker rides in the body.
		const [, createdTitle, body] = (h.github.createIssue as ReturnType<typeof vi.fn>).mock.calls[0]!;
		expect(createdTitle).toBe("placeholder for #1 (repo-scrub)");
		expect(String(body)).toContain(
			`<!-- repo-scrub placeholder example-org/repo 1 ${markerAuth("placeholder", "example-org/repo", 1)} -->`
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.placeholders).toHaveLength(1);
		expect(chain.nextNumber).toBe(2);
	});

	it("refuses a number a moved-out node claims, and past the bound the chain must preserve", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		const st = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		if (Object.values(st.movedOut)[0]!.originalNumber !== 1 || st.nextNumber !== 1)
			throw new Error(`PROBE: ${JSON.stringify({ movedOut: st.movedOut, nextNumber: st.nextNumber })}`);
		await expect(h.call(actionArgs({ action: "placeholder_create" }))).rejects.toThrow(/already has a moved-out node/);
		const h2 = harness(scrubFixture([chainFixture({ maxNumber: 1, nextNumber: 2 })]));
		await expect(h2.call(actionArgs({ action: "placeholder_create" }))).rejects.toThrow(/past the highest number the chain must preserve/);
	});

	it("placeholder_delete deletes by node id, clears the record, and reaches walked when the last is gone", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					maxNumber: 3,
					placeholders: ["ph-1"],
					nextNumber: 4,
					movedOut: {
						"node-2": { originalNumber: 2, resolution: "transferred-back", landedNumber: 2 },
						"node-3": { originalNumber: 3, resolution: "rebuilt" }
					}
				})
			])
		);
		// Every number is consumed and every node resolved; only the placeholder remains.
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "ph-1", number: 1, repoDatabaseId: 42 });
		const out = (await h.call(actionArgs({ action: "placeholder_delete", node: "ph-1" }))) as { deleted: string; phase: string };
		expect(out.deleted).toBe("ph-1");
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.placeholders).toEqual([]);
		expect(chain.phase).toBe("walked"); // every number consumed, every node resolved, no placeholder
	});

	it("refuses a node that is not this chain's placeholder, or one with comments or edits", async () => {
		const h = harness(scrubFixture([chainFixture({ placeholders: ["ph-1"] })]));
		await expect(h.call(actionArgs({ action: "placeholder_delete", node: "ph-9" }))).rejects.toThrow(
			/not a placeholder this chain created/
		);
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "ph-1", number: 1, repoDatabaseId: 42 });
		(h.github.issueMeta as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 900,
			comments: 2,
			userContentEdits: 0,
			createdAt: iso(T0 + 60_000)
		});
		await expect(h.call(actionArgs({ action: "placeholder_delete", node: "ph-1" }))).rejects.toThrow(/has 2 comment\(s\)/);
		(h.github.issueMeta as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: 900,
			comments: 0,
			userContentEdits: 3,
			createdAt: iso(T0 + 60_000)
		});
		await expect(h.call(actionArgs({ action: "placeholder_delete", node: "ph-1" }))).rejects.toThrow(/3 user content edit\(s\)/);
	});
});

describe("holding_delete", () => {
	it("archives the original BEFORE deleting, then marks it rebuilt", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } } })]));
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-3", number: 3, repoDatabaseId: 2 });
		const order: string[] = [];
		(h.github.issueArchive as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			order.push("archive");
			return {
				nodeId: "node-3",
				number: 3,
				title: "t",
				body: "b",
				state: "open",
				createdAt: null,
				closedAt: null,
				labels: ["bug"],
				comments: [{ id: 1, author: "alice", body: "a comment", createdAt: "2026-11-01T11:00:00Z" }]
			};
		});
		(h.github.deleteIssue as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			order.push("delete");
		});
		const out = (await h.call(actionArgs({ action: "holding_delete", node: "node-3" }))) as { deleted: string; original: number };
		expect(out).toMatchObject({ deleted: "node-3", original: 3 });
		expect(order).toEqual(["archive", "delete"]); // the archive is written first (N4)
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["node-3"]).toMatchObject({ resolution: "rebuilt" });
		const archive = h.store.readArchive("example-org/repo", { scrubId: "scrub-1", oldId: 11 })!;
		if (!archive.issues[0]!.comments[0]) throw new Error(`PROBE: ${JSON.stringify(archive.issues[0])}`);
		expect(archive.issues[0]).toMatchObject({ originalNumber: 3, title: "t", nodeId: "node-3" });
		expect(archive.issues[0]!.comments[0]!.body).toBe("a comment");
	});

	it("a NOT_FOUND after the archive is recorded counts as rebuilt (crash recovery)", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } } })]));
		// The node is gone from holding, but the archive already carries the original.
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		h.store.appendArchive(
			"example-org/repo",
			{
				originalNumber: 3,
				nodeId: "node-3",
				title: "t",
				body: "b",
				state: "open",
				createdAt: null,
				closedAt: null,
				labels: [],
				comments: [],
				archivedAt: iso(T0)
			},
			{ scrubId: "scrub-1", oldId: 11 }
		);
		const out = (await h.call(actionArgs({ action: "holding_delete", node: "node-3" }))) as { recovered: boolean };
		expect(out.recovered).toBe(true);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.movedOut["node-3"]).toMatchObject({ resolution: "rebuilt" });
	});

	it("refuses a node that is not rebuilt-pending, or not on holding", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-3": { originalNumber: 3, resolution: "in-holding" } } })]));
		await expect(h.call(actionArgs({ action: "holding_delete", node: "node-3" }))).rejects.toThrow(/not a rebuilt issue's original/);
		const h2 = harness(scrubFixture([chainFixture({ movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } } })]));
		(h2.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-3", number: 3, repoDatabaseId: 99 });
		await expect(h2.call(actionArgs({ action: "holding_delete", node: "node-3" }))).rejects.toThrow(/is not on holding/);
		expect(h2.github.deleteIssue).not.toHaveBeenCalled();
	});
});

describe("comment_rebuild", () => {
	it("posts the comment with the hidden marker (chain, original, comment id, nonce) on the mapped number", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt-pending", landedNumber: 1 } },
					rebuilt: { "1": "new-1" }
				})
			])
		);
		(h.github.issueComments as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		const out = (await h.call(actionArgs({ action: "comment_rebuild", issue_number: 1, comment: 77, body: "the comment" }))) as {
			sourceComment: number;
			commentId: number;
		};
		expect(out).toMatchObject({ sourceComment: 77, commentId: 555 });
		const [, , body] = (h.github.addComment as ReturnType<typeof vi.fn>).mock.calls[0]!;
		expect(String(body)).toContain(`<!-- repo-scrub comment example-org/repo 1 77 ${markerAuth("comment", "example-org/repo", 1, 77)} -->`);
	});

	it("comment_rebuild refuses without the original comment's id", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "walked",
					movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt-pending", landedNumber: 1 } },
					rebuilt: { "1": "new-1" }
				})
			])
		);
		await expect(h.call(actionArgs({ action: "comment_rebuild", issue_number: 1, body: "b" }))).rejects.toThrow(
			/the original "comment" id/
		);
	});

	it("refuses an issue this chain did not rebuild, or one whose landed number is unrecorded", async () => {
		const h = harness(scrubFixture([chainFixture()]));
		await expect(h.call(actionArgs({ action: "comment_rebuild", issue_number: 1, comment: 42, body: "b" }))).rejects.toThrow(
			/is not one this chain rebuilt/
		);
		const h2 = harness(scrubFixture([chainFixture({ rebuilt: { "1": "new-1" } })])); // no movedOut record
		await expect(h2.call(actionArgs({ action: "comment_rebuild", issue_number: 1, comment: 42, body: "b" }))).rejects.toThrow(
			/landed number is not recorded/
		);
	});
});

describe("relink", () => {
	const shifted = (): ScrubState =>
		scrubFixture([
			chainFixture({
				phase: "walked",
				offset: 1,
				nextNumber: 3,
				movedOut: {
					"node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 2 },
					"node-2": { originalNumber: 2, resolution: "rebuilt-pending", landedNumber: 3 }
				},
				rebuilt: { "2": "new-2" }
			})
		]);

	it("maps original numbers through the accepted offset", async () => {
		const h = harness(shifted());
		h.store.appendArchive(
			"example-org/repo",
			{
				originalNumber: 2,
				nodeId: "node-2",
				title: "t",
				body: "b",
				state: "closed",
				createdAt: null,
				closedAt: null,
				labels: [],
				comments: [],
				archivedAt: iso(T0)
			},
			{ scrubId: "scrub-1", oldId: 11 }
		);
		const out = (await h.call(actionArgs({ action: "relink", original: 2, field: "state" }))) as { landed: number };
		expect(out.landed).toBe(3); // original 2 + offset 1
		expect(h.github.setIssueState).toHaveBeenCalledWith("example-org/repo", 3, "closed"); // the archive's state
		// A transferred-back issue is not rebuilt: state is refused for it.
		await expect(h.call(actionArgs({ action: "relink", original: 1, field: "state" }))).rejects.toThrow(
			/relink state applies only to rebuilt issues/
		);
	});

	it("sub_issue maps both ends to their landings and adds the child by its numeric id", async () => {
		const h = harness(shifted());
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "new-2",
			id: 933,
			number: 3,
			body: null,
			createdAt: iso(T0),
			author: "repo-scrub"
		});
		await h.call(actionArgs({ action: "relink", original: 1, field: "sub_issue", value: 2 }));
		expect(h.github.addSubIssue).toHaveBeenCalledWith("example-org/repo", 2, 933); // the parent's landing, the child's id
	});

	it("issue_type must exist in the org; labels and the milestone must exist in the repo", async () => {
		const h = harness(shifted());
		(h.github.orgIssueTypes as ReturnType<typeof vi.fn>).mockResolvedValue(["bug"]);
		await expect(h.call(actionArgs({ action: "relink", original: 1, field: "issue_type", value: "mystery" }))).rejects.toThrow(
			/the org has no issue type "mystery"/
		);
		(h.github.labels as ReturnType<typeof vi.fn>).mockResolvedValue([{ name: "bug" }]);
		await expect(h.call(actionArgs({ action: "relink", original: 1, field: "labels", value: ["gone"] }))).rejects.toThrow(
			/the repo has no label\(s\) gone/
		);
		(h.github.milestones as ReturnType<typeof vi.fn>).mockResolvedValue([{ title: "v1", number: 2 }]);
		await expect(h.call(actionArgs({ action: "relink", original: 1, field: "milestone", value: "v9" }))).rejects.toThrow(
			/the repo has no milestone "v9"/
		);
		await h.call(actionArgs({ action: "relink", original: 1, field: "milestone", value: "v1" }));
		expect(h.github.setMilestone).toHaveBeenCalledWith("example-org/repo", 2, 2);
	});

	it("lock and pin take no value — the snapshot's per-issue state is the only source", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "walked",
					movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 } },
					snapshot: {
						takenAt: iso(T0),
						kinds: {},
						issueState: { "1": { locked: true, pinned: true, activeLockReason: "off-topic" } },
						orgSecretAccess: { actions: [], dependabot: [], variables: [] }
					}
				})
			])
		);
		await expect(h.call(actionArgs({ action: "relink", original: 1, field: "lock", value: "off-topic" }))).rejects.toThrow(
			/takes no value/
		);
		await h.call(actionArgs({ action: "relink", original: 1, field: "lock" }));
		expect(h.github.lockIssue).toHaveBeenCalledWith("example-org/repo", 1, "off-topic");
		await h.call(actionArgs({ action: "relink", original: 1, field: "pin" }));
		expect(h.github.pinIssue).toHaveBeenCalledWith("node-1"); // the landed node
	});

	it("refuses an issue whose landing is not recorded", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "walked" })]));
		await expect(h.call(actionArgs({ action: "relink", original: 5, field: "state", value: "closed" }))).rejects.toThrow(
			/landing is not recorded/
		);
	});
});

describe("issue_edit", () => {
	const edited = (): ScrubState =>
		scrubFixture([
			chainFixture({
				phase: "walked",
				movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 } }
			})
		]);

	it("accepts a same-length hex swap whose new token resolves to a commit", async () => {
		const h = harness(edited());
		(h.github.issueBody as ReturnType<typeof vi.fn>).mockResolvedValue("see commit abcdef0123456789 for the fix");
		await h.call(actionArgs({ action: "issue_edit", issue: 1, body: "see commit abcdef0123456780 for the fix" }));
		expect(h.github.setIssueBody).toHaveBeenCalledWith("example-org/repo", 1, "see commit abcdef0123456780 for the fix");
		expect(h.github.commitResolves).toHaveBeenCalledWith("example-org/repo", "abcdef0123456780");
	});

	it("refuses a swap of a different length, a non-resolving token, and any other change", async () => {
		const h = harness(edited());
		(h.github.issueBody as ReturnType<typeof vi.fn>).mockResolvedValue("see commit abcdef0123456789 for the fix");
		await expect(h.call(actionArgs({ action: "issue_edit", issue: 1, body: "see commit abcdef012 for the fix" }))).rejects.toThrow(
			/changed length/
		);
		(h.github.commitResolves as ReturnType<typeof vi.fn>).mockResolvedValue(false);
		await expect(h.call(actionArgs({ action: "issue_edit", issue: 1, body: "see commit abcdef0123456780 for the fix" }))).rejects.toThrow(
			/is not a commit in the new repo/
		);
		(h.github.commitResolves as ReturnType<typeof vi.fn>).mockResolvedValue(true);
		await expect(h.call(actionArgs({ action: "issue_edit", issue: 1, body: "see commit abcdef0123456789 now" }))).rejects.toThrow(
			/changes more than hex tokens/
		);
	});

	it("an IP octet, a dollar amount and a word are not tokens — those swaps are refused", async () => {
		const h = harness(edited());
		(h.github.issueBody as ReturnType<typeof vi.fn>).mockResolvedValue("the server 192.0.2.12 took $1000 to fix decade");
		// 192.0.2.12 -> 192.0.2.99: the octets are not hex tokens (no letter a-f, wrong length).
		await expect(
			h.call(actionArgs({ action: "issue_edit", issue: 1, body: "the server 192.0.2.99 took $1000 to fix decade" }))
		).rejects.toThrow(/changes more than hex tokens/);
		// $1000 -> $9000: digits only, not hex (no letter a-f).
		await expect(
			h.call(actionArgs({ action: "issue_edit", issue: 1, body: "the server 192.0.2.12 took $9000 to fix decade" }))
		).rejects.toThrow(/changes more than hex tokens/);
		// decade -> facade: 'decade' has no digit, so it is not a token — the swap changes
		// the skeleton and is refused.
		await expect(
			h.call(actionArgs({ action: "issue_edit", issue: 1, body: "the server 192.0.2.12 took $1000 to fix facade" }))
		).rejects.toThrow(/changes more than hex tokens/);
		expect(h.github.setIssueBody).not.toHaveBeenCalled();
	});

	it("a branch named like the token is not a commit — the swap is refused", async () => {
		const h = harness(edited());
		(h.github.issueBody as ReturnType<typeof vi.fn>).mockResolvedValue("see commit abcdef0123456789 for the fix");
		// commitResolves: the commit read resolves, but a branch is NAMED the token.
		(h.github.commitResolves as ReturnType<typeof vi.fn>).mockResolvedValue(false);
		await expect(h.call(actionArgs({ action: "issue_edit", issue: 1, body: "see commit abcdef0123456780 for the fix" }))).rejects.toThrow(
			/is not a commit in the new repo/
		);
		expect(h.github.setIssueBody).not.toHaveBeenCalled();
	});

	it("a token may not shift: a neighbour that changed length moves the offsets and is refused", async () => {
		const h = harness(edited());
		(h.github.issueBody as ReturnType<typeof vi.fn>).mockResolvedValue("see abcdef0123456789 and abcdef0123456780 now");
		// The first token grows by one character: the second token's offset shifts from 28
		// to 29. Equal skeletons cut the runs wherever they sit, but the offsets are pinned
		// — the swap is refused rather than re-paired at moved positions.
		await expect(
			h.call(actionArgs({ action: "issue_edit", issue: 1, body: "see abcdef01234567891 and abcdef0123456780 now" }))
		).rejects.toThrow(/changed length|does not sit at the old token's offset/);
		expect(h.github.setIssueBody).not.toHaveBeenCalled();
	});

	it("refuses until the default branch exists, and a comment that is not the issue's", async () => {
		const h = harness(edited());
		(h.github.defaultBranch as ReturnType<typeof vi.fn>).mockResolvedValue(null); // no push yet
		await expect(h.call(actionArgs({ action: "issue_edit", issue: 1, body: "see commit abcdef0123456780" }))).rejects.toThrow(
			/no default branch yet/
		);
		const h2 = harness(edited());
		(h2.github.commentIssue as ReturnType<typeof vi.fn>).mockResolvedValue(9); // another issue's comment
		await expect(h2.call(actionArgs({ action: "issue_edit", issue: 1, comment: 555, body: "x" }))).rejects.toThrow(
			/does not belong to issue #1's landing/
		);
	});

	it("refuses an issue that was not transferred back", async () => {
		const h = harness(
			scrubFixture([chainFixture({ phase: "walked", movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt" } } })])
		);
		await expect(h.call(actionArgs({ action: "issue_edit", issue: 1, body: "see commit abcdef0123456780" }))).rejects.toThrow(
			/is not one this chain transferred back/
		);
	});
});

describe("a foreign halt and the accepted shift", () => {
	it("a foreign issue halts, root resumes with --accept-shift, and the walk finishes with the offset", async () => {
		const state = scrubFixture([
			chainFixture({
				maxNumber: 2,
				movedOut: {
					"node-1": { originalNumber: 1, resolution: "in-holding" },
					"node-2": { originalNumber: 2, resolution: "in-holding" }
				}
			})
		]);
		const h = harness(state);
		// Issue #1 in the recreated repo is NOT ours: the transfer back halts before calling.
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			gone: false,
			nodeId: "I_foreign",
			id: 901,
			number: 1,
			body: "not ours",
			createdAt: iso(T0 - 500_000),
			author: "repo-scrub"
		});
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/not ours/);
		let chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toMatchObject({ kind: "foreign", expected: 1, nodeId: "I_foreign" });
		// Root accepts the shift: nextNumber moves past the foreign issue, offset +1.
		expect(
			await scrubCommand("resume", ["example-org/repo", "--accept-shift"], { otp: { statePath: join(h.dir, "otp.json") } } as never, {
				log: () => {},
				error: () => {},
				now: () => h.clock.t,
				readStore: (path: string) => readScrubFile(path),
				writeStore: (path: string, s: ScrubState, expected: string) => writeScrubFile(path, s, OWNER, { expected }),
				rename: (from: string, to: string) => renameSync(from, to),
				readArchive: (path: string) => readFileSync(path, "utf8")
			})
		).toBe(0);
		chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toBeNull();
		expect(chain.nextNumber).toBe(2); // past the foreign issue
		expect(chain.offset).toBe(1);
		// The walk now compares original + offset: #1 lands on #2, and the walk completes.
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockImplementation(async (nodeId: string, to: string) => {
			expect(to).toBe("example-org/repo"); // the live repo at the chain's name
			return { number: nodeId === "node-1" ? 2 : 3, fullName: "example-org/repo" };
		});
		await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 })); // 1 + offset 1 = 2: lands 2
		await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 2 })); // 2 + offset 1 = 3: lands 3
		chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("walked"); // nextNumber 4 > max(2, 2) + offset 1
		expect(chain.nextNumber).toBe(4);
		expect(chain.movedOut["node-2"]).toMatchObject({ resolution: "transferred-back", landedNumber: 3 });
	});
});

describe("halt and resume", () => {
	it("two sequential foreign halts accumulate the offset (offset += 1, never a reset)", async () => {
		const state = scrubFixture([
			chainFixture({
				maxNumber: 3,
				movedOut: {
					"node-1": { originalNumber: 1, resolution: "in-holding" },
					"node-2": { originalNumber: 2, resolution: "in-holding" }
				}
			})
		]);
		const h = harness(state);
		// First halt: a foreign issue at #1.
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			gone: false,
			nodeId: "I_foreign1",
			id: 901,
			number: 1,
			body: "not ours",
			createdAt: iso(T0 - 500_000),
			author: "repo-scrub"
		});
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/not ours/);
		await resumeShift(h, "example-org/repo");
		let chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.offset).toBe(1);
		// Second halt: a foreign issue at #2 (nextNumber 2 after the first resume).
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			gone: false,
			nodeId: "I_foreign2",
			id: 902,
			number: 2,
			body: "also not ours",
			createdAt: iso(T0 - 500_000),
			author: "repo-scrub"
		});
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/not ours/);
		await resumeShift(h, "example-org/repo");
		chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.offset).toBe(2); // accumulated, not reset to 1
		expect(chain.nextNumber).toBe(3);
		expect(chain.foreign).toHaveLength(2); // both foreign nodes recorded durably
	});

	it("a placeholder's shift resume puts the node in placeholders, not movedOut — and it can be deleted", async () => {
		const state = scrubFixture([
			chainFixture({
				maxNumber: 2,
				movedOut: { "node-2": { originalNumber: 2, resolution: "in-holding" } }
			})
		]);
		const h = harness(state);
		// The placeholder for #1 lands on #2 (the transfer of #2 grabbed it first): shift halt.
		(h.github.createIssue as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "ph-1", number: 2 });
		await expect(h.call(actionArgs({ action: "placeholder_create" }))).rejects.toThrow(/landed on #2, not the expected #1/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "shift", intent: "placeholder" });
		await resumeShift(h, "example-org/repo");
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.placeholders).toEqual(["ph-1"]); // recorded as a placeholder
		expect(Object.values(chain.movedOut).some((m) => m.resolution === "in-holding" && m.originalNumber === 1)).toBe(false);
		expect(chain.nextNumber).toBe(3);
		expect(chain.offset).toBe(1); // landed 2 − original 1
		// The placeholder can be deleted, and the chain reaches walked.
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockResolvedValue({ number: 3, fullName: "example-org/repo" });
		await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 2 })); // 2 + offset 1 = 3: lands 3
		await h.call(actionArgs({ action: "placeholder_delete", node: "ph-1" }));
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("walked");
	});

	it("an adoption can complete the walk (the walked transition runs on the adoption write)", async () => {
		const state = scrubFixture([
			chainFixture({
				maxNumber: 2,
				nextNumber: 2,
				movedOut: {
					"node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 },
					"node-2": { originalNumber: 2, resolution: "in-holding" }
				}
			})
		]);
		const h = harness(state);
		// The transfer of #2 already landed at #2: the pre-check adopts it — and that write
		// must reach walked (every number consumed, every node resolved, no placeholder).
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "node-2",
			id: 933,
			number: 2,
			body: null,
			createdAt: iso(T0 + 60_000),
			author: "repo-scrub"
		});
		const out = (await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 2 }))) as { adopted: boolean; phase: string };
		expect(out).toMatchObject({ adopted: true, phase: "walked" });
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("walked");
	});

	it("transfer_back refuses a rebuilt-pending entry (N1: a number is one or the other)", async () => {
		const h = harness(
			scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt-pending", landedNumber: 1 } } })])
		);
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(
			/no in-holding issue of this chain has original number 1/
		);
	});

	it("comment_rebuild's retry dedups on the original comment's id instead of posting a duplicate", async () => {
		const state = scrubFixture([
			chainFixture({
				phase: "walked",
				movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt-pending", landedNumber: 1 } },
				rebuilt: { "1": "new-1" }
			})
		]);
		const h = harness(state);
		(h.github.issueComments as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		const first = (await h.call(actionArgs({ action: "comment_rebuild", issue_number: 1, comment: 42, body: "the comment" }))) as {
			commentId: number;
		};
		expect(first).toMatchObject({ commentId: 555 });
		const [, , firstBody] = (h.github.addComment as ReturnType<typeof vi.fn>).mock.calls[0]!;
		expect(String(firstBody)).toContain(
			`<!-- repo-scrub comment example-org/repo 1 42 ${markerAuth("comment", "example-org/repo", 1, 42)} -->`
		);
		// The POST's outcome was uncertain: the comment landed. The retry sees it and adopts.
		(h.github.issueComments as ReturnType<typeof vi.fn>).mockResolvedValue([
			{
				id: 555,
				body: `the comment\n\n<!-- repo-scrub comment example-org/repo 1 42 ${markerAuth("comment", "example-org/repo", 1, 42)} -->`
			}
		]);
		(h.github.addComment as ReturnType<typeof vi.fn>).mockClear();
		const retry = (await h.call(actionArgs({ action: "comment_rebuild", issue_number: 1, comment: 42, body: "the comment" }))) as {
			adopted: boolean;
			commentId: number;
		};
		expect(retry).toMatchObject({ adopted: true, commentId: 555 });
		expect(h.github.addComment).not.toHaveBeenCalled(); // no duplicate
	});

	it("the dedup matches the FULL marker: comment 12 never adopts the marker of 123", async () => {
		const state = scrubFixture([
			chainFixture({
				phase: "walked",
				movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt-pending", landedNumber: 1 } },
				rebuilt: { "1": "new-1" }
			})
		]);
		const h = harness(state);
		// The issue already carries the marker of comment 123 (an earlier rebuild whose
		// outcome was uncertain). Rebuilding comment 12 must NOT adopt it: the ids share a
		// prefix, and only the full marker (ending `<n> <id> <nonce> -->`) identifies a
		// comment's own retry.
		(h.github.issueComments as ReturnType<typeof vi.fn>).mockResolvedValue([
			{
				id: 555,
				body: `the comment\n\n<!-- repo-scrub comment example-org/repo 1 123 ${markerAuth("comment", "example-org/repo", 1, 123)} -->`
			}
		]);
		(h.github.addComment as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ id: 556 });
		const out = (await h.call(actionArgs({ action: "comment_rebuild", issue_number: 1, comment: 12, body: "the comment" }))) as {
			commentId: number;
		};
		expect(out.commentId).toBe(556); // posted, not adopted
		expect(h.github.addComment).toHaveBeenCalledTimes(1);
	});

	it("two same-text comments are two originals and both post", async () => {
		const state = scrubFixture([
			chainFixture({
				phase: "walked",
				movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt-pending", landedNumber: 1 } },
				rebuilt: { "1": "new-1" }
			})
		]);
		const h = harness(state);
		(h.github.issueComments as ReturnType<typeof vi.fn>).mockResolvedValue([
			{
				id: 555,
				body: `the same text\n\n<!-- repo-scrub comment example-org/repo 1 42 ${markerAuth("comment", "example-org/repo", 1, 42)} -->`
			}
		]);
		(h.github.addComment as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ id: 556 });
		const out = (await h.call(actionArgs({ action: "comment_rebuild", issue_number: 1, comment: 43, body: "the same text" }))) as {
			commentId: number;
		};
		expect(out.commentId).toBe(556); // a different original: posted, not deduped
		expect(h.github.addComment).toHaveBeenCalledTimes(1);
	});

	it("relink lock and pin spend nothing when the snapshot has nothing to apply", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "walked",
					movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 } },
					snapshot: {
						takenAt: iso(T0),
						kinds: {},
						issueState: { "1": { locked: false, pinned: false, activeLockReason: null } },
						orgSecretAccess: { actions: [], dependabot: [], variables: [] }
					}
				})
			])
		);
		const out = (await h.call(actionArgs({ action: "relink", original: 1, field: "lock" }))) as { applied: boolean };
		expect(out.applied).toBe(false);
		expect(h.github.lockIssue).not.toHaveBeenCalled();
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.relinks).toBe(5); // nothing spent
		await h.call(actionArgs({ action: "relink", original: 1, field: "pin" }));
		expect(h.github.pinIssue).not.toHaveBeenCalled();
	});

	it("issue_edit's happy path on a comment: the swap resolves and the comment is written", async () => {
		const state = scrubFixture([
			chainFixture({
				phase: "walked",
				movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 } }
			})
		]);
		const h = harness(state);
		(h.github.commentIssue as ReturnType<typeof vi.fn>).mockResolvedValue(1); // the comment belongs to #1's landing
		(h.github.commentBody as ReturnType<typeof vi.fn>).mockResolvedValue("see commit abcdef0123456789 for the fix");
		const out = (await h.call(
			actionArgs({ action: "issue_edit", issue: 1, comment: 555, body: "see commit abcdef0123456780 for the fix" })
		)) as {
			comment: number;
		};
		expect(out.comment).toBe(555);
		expect(h.github.setCommentBody).toHaveBeenCalledWith("example-org/repo", 555, "see commit abcdef0123456780 for the fix");
	});

	it("holding_delete's non-refundable delete failure re-reads: gone marks rebuilt, alive refunds", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } } })]));
		(h.github.issueNodeById as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ nodeId: "node-3", number: 3, repoDatabaseId: 2 }) // the pre-delete read
			.mockResolvedValueOnce(undefined); // the post-error re-read: the delete landed
		(h.github.deleteIssue as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("timeout"), { status: 500 }));
		const out = (await h.call(actionArgs({ action: "holding_delete", node: "node-3" }))) as { deleted: string };
		expect(out.deleted).toBe("node-3"); // the archive stands, the delete landed: rebuilt
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.movedOut["node-3"]).toMatchObject({ resolution: "rebuilt" });

		const h2 = harness(scrubFixture([chainFixture({ movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } } })]));
		(h2.github.issueNodeById as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ nodeId: "node-3", number: 3, repoDatabaseId: 2 })
			.mockResolvedValueOnce({ nodeId: "node-3", number: 3, repoDatabaseId: 2 }); // still there
		(h2.github.deleteIssue as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("timeout"), { status: 500 }));
		await expect(h2.call(actionArgs({ action: "holding_delete", node: "node-3" }))).rejects.toThrow(
			/and the original is still on holding — the op is refunded/
		);
		expect(h2.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.holdingDeletes).toBe(5); // refunded
	});

	it("a node read that cannot settle its outcome is refused, never treated as gone", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } } })]));
		// The seam throws on a transient outcome (tested at the seam level); here the
		// pre-delete read fails the same way: the record must never mark rebuilt on a guess.
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockRejectedValue(
			new Error("the node read gave an unsettled outcome (outcome unknown: boom)")
		);
		await expect(h.call(actionArgs({ action: "holding_delete", node: "node-3" }))).rejects.toThrow(/outcome unknown/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.movedOut["node-3"]!.resolution).toBe("rebuilt-pending");
	});

	it("an archive-read failure after the spend refunds (nothing upstream was written)", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } } })]));
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-3", number: 3, repoDatabaseId: 2 });
		(h.github.issueArchive as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
		await expect(h.call(actionArgs({ action: "holding_delete", node: "node-3" }))).rejects.toThrow(
			/could not be read for the archive.*refunded/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.holdingDeletes).toBe(5); // refunded
		expect(h.github.deleteIssue).not.toHaveBeenCalled();
	});

	it("relink's read failures cost nothing (the reads run before the spend)", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({ phase: "walked", movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 } } })
			])
		);
		(h.github.labels as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
		await expect(h.call(actionArgs({ action: "relink", original: 1, field: "labels", value: ["bug"] }))).rejects.toThrow(
			/the repo's labels could not be read/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.relinks).toBe(5); // not charged
	});

	it("a refundable placeholder_delete failure refunds (nothing was written)", async () => {
		const h = harness(scrubFixture([chainFixture({ phase: "created", placeholders: ["ph-1"], newId: 42 })]));
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "ph-1", number: 1, repoDatabaseId: 42 });
		(h.github.issueMeta as ReturnType<typeof vi.fn>).mockResolvedValue({
			id: "I_1",
			comments: 0,
			userContentEdits: 0,
			createdAt: iso(T0 + 60_000)
		});
		(h.github.deleteIssue as ReturnType<typeof vi.fn>).mockRejectedValue(
			Object.assign(new Error("rate limit"), { status: 403, headers: { "x-ratelimit-remaining": "0" } })
		);
		await expect(h.call(actionArgs({ action: "placeholder_delete", node: "ph-1" }))).rejects.toThrow(
			/nothing was written, and the op is refunded/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.placeholderDeletes).toBe(5); // refunded
	});

	it("a refundable issue_edit failure refunds (nothing was written)", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "walked",
					movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 } }
				})
			])
		);
		(h.github.issueBody as ReturnType<typeof vi.fn>).mockResolvedValue("see commit abcdef0123456789 for the fix");
		(h.github.setIssueBody as ReturnType<typeof vi.fn>).mockRejectedValue(
			Object.assign(new Error("rate limit"), { status: 403, headers: { "x-ratelimit-remaining": "0" } })
		);
		await expect(h.call(actionArgs({ action: "issue_edit", issue: 1, body: "see commit abcdef0123456780 for the fix" }))).rejects.toThrow(
			/nothing was written, and the op is refunded/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.edits).toBe(5); // refunded
	});

	it("a refundable comment_rebuild failure refunds (nothing was written)", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "walked",
					movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt-pending", landedNumber: 1 } },
					rebuilt: { "1": "new-1" }
				})
			])
		);
		(h.github.issueComments as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		(h.github.addComment as ReturnType<typeof vi.fn>).mockRejectedValue(
			Object.assign(new Error("rate limit"), { status: 403, headers: { "x-ratelimit-remaining": "0" } })
		);
		await expect(h.call(actionArgs({ action: "comment_rebuild", issue_number: 1, comment: 42, body: "b" }))).rejects.toThrow(
			/nothing was written, and the op is refunded/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.rebuildComments).toBe(5); // refunded
	});
});

describe("the walked transition", () => {
	it("walked is reached only when every number is consumed, every node resolved and no placeholder remains", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					maxNumber: 3,
					movedOut: {
						"node-2": { originalNumber: 2, resolution: "in-holding" },
						"node-3": { originalNumber: 3, resolution: "in-holding" }
					}
				})
			])
		);
		const landings: Record<string, number> = { "node-2": 2, "node-3": 3 };
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockImplementation(async (nodeId: string, to: string) => {
			expect(to).toBe("example-org/repo"); // the live repo at the chain's name
			return { number: landings[nodeId]!, fullName: "example-org/repo" };
		});
		// #1 was a PR: a placeholder holds its number, and the walk moves past it.
		await h.call(actionArgs({ action: "placeholder_create" }));
		let chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.nextNumber).toBe(2);
		await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 2 })); // lands 2
		chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("created"); // #3 is still in holding: not walked
		(h.github.createIssue as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "new-3", number: 3 }); // lands 3
		await h.call(actionArgs({ action: "issue_rebuild", original_number: 3, title: "leak", body: "b" })); // lands 3
		chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("created"); // the placeholder remains: not walked
		// The ORIGINAL node in holding is rebuilt-pending; the rebuilt node is in the map.
		expect(chain.movedOut["node-3"]).toMatchObject({ resolution: "rebuilt-pending", landedNumber: 3 });
		expect(chain.rebuilt["3"]).toBe("new-3");
		await h.call(actionArgs({ action: "holding_delete", node: "node-3" })); // the archive then the delete
		chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.movedOut["node-3"]).toMatchObject({ resolution: "rebuilt" });
		expect(chain.phase).toBe("created"); // still the placeholder
		const ph = chain.placeholders[0]!;
		await h.call(actionArgs({ action: "placeholder_delete", node: ph }));
		chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		if (chain.phase !== "walked")
			throw new Error(
				`PROBE3: ${JSON.stringify({ phase: chain.phase, nextNumber: chain.nextNumber, movedOut: chain.movedOut, placeholders: chain.placeholders, maxNumber: chain.maxNumber, offset: chain.offset })}`
			);
		expect(chain.phase).toBe("walked");
		expect(chain.nextNumber).toBe(4);
	});
});

describe("the walk's claims and recovery", () => {
	it("a non-refundable failure leaves the claim held; a stale-claim retry takes over and succeeds", async () => {
		const h = harness(
			scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } } })])
		);
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-1", number: 1, repoDatabaseId: 2 });
		// The transfer lands nothing (a 5xx): the claim stays held (a non-refundable error
		// does not refund, so the catch does not release the claim).
		(h.github.transferNode as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 502 }));
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/boom/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.claim).toMatchObject({ number: 1, intent: "transfer-back" });
		// A retry while the claim is FRESH refuses.
		// The refusal comes from the pre-check's claim guard now.
		await expect(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))).rejects.toThrow(/claimed by an in-flight/);
		// Once the claim is STALE (its holder is dead) and the pre-check proves nothing
		// landed on #1 (the number is free), the retry takes over and succeeds.
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		h.clock.t += 11 * 60_000; // past the ten-minute staleness
		const retry = (await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))) as { transferred: number };
		expect(retry).toMatchObject({ transferred: 1 });
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.claim).toBeNull();
	});

	it("a crash after the claim leaves a stale claim the restart takes over", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } },
					claim: { number: 1, intent: "transfer-back", at: iso(T0 - 11 * 60_000) } // the crash left it
				})
			])
		);
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-1", number: 1, repoDatabaseId: 2 });
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // nothing landed on #1
		const retry = (await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))) as { transferred: number };
		expect(retry).toMatchObject({ transferred: 1 });
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.claim).toBeNull();
	});

	it("a stale claim with something landed is NOT taken over: the pre-check adopts or halts", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } },
					claim: { number: 1, intent: "transfer-back", at: iso(T0 - 11 * 60_000) }
				})
			])
		);
		// The dead holder DID land its transfer on #1: the pre-check adopts it, charging nothing.
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "node-1",
			id: 900,
			number: 1,
			body: "x",
			createdAt: iso(T0),
			author: "repo-scrub"
		});
		const out = (await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))) as { adopted: boolean };
		expect(out).toMatchObject({ adopted: true });
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.claim).toBeNull();
	});

	it("the pre-check never halts a claimed number as foreign (the parallel rebuild race)", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } },
					claim: { number: 1, intent: "transfer-back", at: iso(T0) } // A's transfer is in flight
				})
			])
		);
		// A's transfer LANDED on #1 but is not recorded yet: the number is taken, and the
		// rebuild's pre-check has no source node of its own — without the guard it would
		// halt the number as foreign and kill A's walk.
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "node-1",
			id: 900,
			number: 1,
			body: "x",
			createdAt: iso(T0),
			author: "repo-scrub"
		});
		await expect(h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))).rejects.toThrow(
			/claimed by an in-flight transfer-back call/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toBeNull(); // never halted while claimed
	});

	it("root's resolve claim clears a wedging claim, and the walk goes on", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } },
					claim: { number: 1, intent: "rebuild", at: iso(T0) }
				})
			])
		);
		const code = await scrubCommand("resolve", ["example-org/repo", "claim"], { otp: { statePath: join(h.dir, "otp.json") } } as never, {
			log: () => {},
			error: (line: string) => {
				throw new Error(line);
			},
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
			rename: (from: string, to: string) => renameSync(from, to),
			readArchive: (path: string) => readFileSync(path, "utf8")
		});
		expect(code).toBe(0);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.claim).toBeNull();
	});
	it("a transfer and a rebuild of the same number run in parallel: exactly one spends (the claim holds)", async () => {
		const state = scrubFixture([
			chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } } })
		]);
		const h = harness(state);
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-1", number: 1, repoDatabaseId: 2 }); // on holding
		const [a, b] = await Promise.allSettled([
			h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 })),
			h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))
		]);
		const spent = [a, b].filter((r) => r.status === "fulfilled");
		const refused = [a, b].filter((r) => r.status === "rejected");
		expect(spent).toHaveLength(1); // exactly one consumed the number
		expect(refused).toHaveLength(1);
		expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({
			message: expect.stringMatching(/a issue_transfer_back is already in flight/)
		});
	});

	it("a retried placeholder_delete whose node is gone records it as deleted instead of refusing", async () => {
		const state = scrubFixture([chainFixture({ phase: "created", placeholders: ["ph-1"] })]);
		const h = harness(state);
		// The first delete timed out; the node read now resolves to nothing (a gone id).
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		const out = (await h.call(actionArgs({ action: "placeholder_delete", node: "ph-1" }))) as {
			deleted: string;
			recovered: boolean;
			phase: string;
		};
		expect(out).toMatchObject({ deleted: "ph-1", recovered: true });
		expect(h.github.deleteIssue).not.toHaveBeenCalled(); // nothing to delete
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.placeholders).toEqual([]);
	});

	it("a holding_delete whose post-error re-read fails is refused, never marked rebuilt", async () => {
		const state = scrubFixture([
			chainFixture({ holding: ["node-1"], movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt-pending" } } })
		]);
		const h = harness(state);
		h.store.appendArchive(
			"example-org/repo",
			{
				originalNumber: 1,
				nodeId: "node-1",
				title: "t",
				body: "b",
				state: "open",
				createdAt: null,
				closedAt: null,
				labels: [],
				comments: [],
				archivedAt: iso(T0)
			},
			{ scrubId: "scrub-1", oldId: 11 }
		);
		(h.github.deleteIssue as ReturnType<typeof vi.fn>).mockRejectedValue(Object.assign(new Error("boom"), { status: 502 }));
		// The pre-delete read succeeds; the re-read after the failed delete does not.
		const nodeReads: Array<unknown> = [
			{ nodeId: "node-1", number: 1, repoDatabaseId: 2 },
			Object.assign(new Error("boom"), { status: 502 })
		];
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const next = nodeReads.shift();
			if (next instanceof Error) throw next;
			return next;
		});
		await expect(h.call(actionArgs({ action: "holding_delete", node: "node-1" }))).rejects.toThrow(/outcome is unknown/);
		const record = h.readState().scrubs!["scrub-1"]!.chains[0]!.movedOut["node-1"]!;
		expect(record.resolution).not.toBe("rebuilt"); // never on a guess
	});

	it("resume and resolve pick the UNFINISHED chain, ignoring an earlier finished one of the same name", async () => {
		const finished = chainFixture({
			phase: "finished",
			movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 } }
		});
		const live = chainFixture({
			holding: ["node-1"],
			movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } },
			halt: {
				at: iso(T0),
				reason: "the walk found a foreign issue at #1",
				kind: "foreign",
				intent: "transfer-back",
				expected: 1,
				nodeId: "foreign-1",
				originalNumber: 1
			}
		});
		const h = harness(scrubFixture([finished, live]));
		await resumeShift(h, "example-org/repo"); // no "not halted" error: the live chain was found, not the finished one
		const chains = h.readState().scrubs!["scrub-1"]!.chains;
		expect(chains[0]!.phase).toBe("finished"); // the finished chain was left alone
		expect(chains[1]!.halt).toBeNull(); // the live chain's halt was cleared by the resume
		// Two unfinished chains of the same name are refused.
		const h2 = harness(
			scrubFixture([
				live,
				chainFixture({ holding: ["node-2"], movedOut: { "node-2": { originalNumber: 2, resolution: "in-holding", createdAt: iso(T0) } } })
			])
		);
		let failed = "";
		try {
			await resumeShift(h2, "example-org/repo");
		} catch (err) {
			failed = (err as Error).message;
		}
		expect(failed).toMatch(/unfinished chains at example-org\/repo/);
	});

	it("resolve also picks the unfinished chain of the same name", async () => {
		const finished = chainFixture({ phase: "finished", movedOut: { "pending:node-9": { originalNumber: 9, resolution: "in-holding" } } });
		const live = chainFixture({
			movedOut: { "pending:node-9": { originalNumber: 9, resolution: "in-holding", createdAt: iso(T0) } },
			holding: ["node-9"]
		});
		const h = harness(scrubFixture([finished, live]));
		const code = await scrubCommand(
			"resolve",
			["example-org/repo", "node-9", "--adopted", "node-9b"],
			{ otp: { statePath: join(h.dir, "otp.json") } } as never,
			{
				log: () => {},
				error: (line: string) => {
					throw new Error(line);
				},
				now: () => h.clock.t,
				readStore: (path: string) => readScrubFile(path),
				writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
				rename: (from: string, to: string) => renameSync(from, to),
				readArchive: (path: string) => readFileSync(path, "utf8"),
				holdingRepoId: async () => 2,
				issueNodeById: async () => undefined,
				issueOrigin: async (id: string) => ({ nodeId: id, number: 1, repoDatabaseId: 2, createdAt: iso(T0), from: [11] }),
				holdingIssuesAt: async () => [{ nodeId: "node-9b", number: 9, from: [11] }]
			}
		);
		expect(code).toBe(0);
		const chains = h.readState().scrubs!["scrub-1"]!.chains;
		expect(chains[0]!.movedOut["pending:node-9"]).toBeDefined(); // the finished chain was left alone
		expect(chains[1]!.movedOut["node-9b"]).toMatchObject({ resolution: "in-holding" }); // the live chain resolved
	});
});

describe("the adoption's author check (round-3 item 1)", () => {
	it("a pasted copy of the REAL marker on a squatter's issue is not adopted: the author must be the scrub PAT", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		// The body carries this chain's VALID marker for #1 (copied from the real rebuild,
		// which landed somewhere else) and it is fresh enough — but the issue is the
		// squatter's, not the scrub PAT's: the author refuses the adoption.
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "new-squatted",
			id: 905,
			number: 1,
			body: `the body\n\n<!-- repo-scrub rebuild example-org/repo 1 ${markerAuth("rebuild", "example-org/repo", 1)} -->`,
			createdAt: iso(T0 + 60_000),
			author: "squatter"
		});
		await expect(h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))).rejects.toThrow(
			/not ours \(a foreign issue took the number\)/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toMatchObject({ kind: "foreign", nodeId: "new-squatted" });
		expect(h.github.createIssue).not.toHaveBeenCalled();
	});

	it("the scrub PAT's own issue with the right marker adopts; an unresolved login never does", async () => {
		const h = harness(scrubFixture([chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		(h.github.issueAt as ReturnType<typeof vi.fn>).mockResolvedValue({
			gone: false,
			nodeId: "new-ours",
			id: 906,
			number: 1,
			body: `the body\n\n<!-- repo-scrub rebuild example-org/repo 1 ${markerAuth("rebuild", "example-org/repo", 1)} -->`,
			createdAt: iso(T0 + 60_000),
			author: "repo-scrub"
		});
		const out = (await h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))) as { adopted: boolean };
		expect(out.adopted).toBe(true);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.rebuilt["1"]).toBe("new-ours");
	});
});
