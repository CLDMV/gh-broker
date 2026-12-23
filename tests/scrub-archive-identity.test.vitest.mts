/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-archive-identity.test.vitest.mts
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
 * The issue archive belongs to one scrub and one old repo id, and its entries are matched by
 * the original issue's node id. A second scrub of the same repo name never overwrites the
 * first one's archive and never reads it as proof; archives written by older versions stay
 * readable for show-archive but are never proof.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { scrubCommand } from "../src/cli/scrub.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-archive-identity-tests");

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

const REPO = "example-org/repo";
const IDENTITY = { scrubId: "scrub-1", oldId: 11 };
const entry = (originalNumber: number, nodeId: string, title = "t") => ({
	originalNumber,
	nodeId,
	title,
	body: "b",
	state: "closed",
	createdAt: null,
	closedAt: null,
	labels: [],
	comments: [],
	archivedAt: iso(T0)
});
const rebuiltPending = (): ScrubState =>
	scrubFixture([chainFixture({ movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } } })]);
/** An archive file in the old format: keyed by the repo's name alone, as older versions wrote it. */
const legacy = (store: { archivePath: (name: string) => string }, ...issues: Array<ReturnType<typeof entry>>): void => {
	const path = store.archivePath(REPO);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify({ version: 1, chain: REPO, issues }, null, "\t")}\n`);
};
const gone = (h: ReturnType<typeof harness>): void => {
	(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
};

describe("the archive store", () => {
	it("keeps two scrubs of the same repo name in separate files", () => {
		const h = harness(undefined);
		h.store.appendArchive(REPO, entry(7, "node-a", "cycle one"), IDENTITY);
		h.store.appendArchive(REPO, entry(7, "node-b", "cycle two"), { scrubId: "scrub-2", oldId: 42 });
		expect(h.store.readArchive(REPO, IDENTITY)?.issues.map((i) => i.title)).toEqual(["cycle one"]);
		expect(h.store.readArchive(REPO, { scrubId: "scrub-2", oldId: 42 })?.issues.map((i) => i.title)).toEqual(["cycle two"]);
		// The same scrub id with another old repo id is another file again.
		expect(h.store.readArchive(REPO, { scrubId: "scrub-1", oldId: 42 })).toBeUndefined();
		expect(h.store.archivePath(REPO, IDENTITY)).not.toBe(h.store.archivePath(REPO, { scrubId: "scrub-2", oldId: 42 }));
	});

	it("matches entries by node id: two issues with one number stay two entries", () => {
		const h = harness(undefined);
		h.store.appendArchive(REPO, entry(7, "node-a"), IDENTITY);
		h.store.appendArchive(REPO, entry(7, "node-b"), IDENTITY);
		h.store.appendArchive(REPO, entry(7, "node-a", "again"), IDENTITY);
		const issues = h.store.readArchive(REPO, IDENTITY)!.issues;
		expect(issues.map((i) => [i.nodeId, i.title])).toEqual([
			["node-b", "t"],
			["node-a", "again"]
		]);
	});

	it("the old name-keyed file is not a scrub's archive, and a scrub's file at the wrong identity is refused", () => {
		const h = harness(undefined);
		legacy(h.store, entry(3, "node-3")); // the old, name-keyed file
		expect(h.store.readArchive(REPO, IDENTITY)).toBeUndefined();
		h.store.appendArchive(REPO, entry(4, "node-4"), IDENTITY);
		expect(JSON.parse(readFileSync(h.store.archivePath(REPO), "utf8")).issues.map((i: { nodeId: string }) => i.nodeId)).toEqual(["node-3"]); // untouched
		// A file planted at one identity's name but naming another is an error, not that archive.
		copyFileSync(h.store.archivePath(REPO, IDENTITY), h.store.archivePath(REPO, { scrubId: "scrub-9", oldId: 11 }));
		expect(() => h.store.readArchive(REPO, { scrubId: "scrub-9", oldId: 11 })).toThrow(/unreadable/);
		expect(() => h.store.appendArchive(REPO, entry(5, "node-5"), { scrubId: "scrub-9", oldId: 11 })).toThrow(/unreadable/);
	});

	it("the 30-day cleanup removes a pruned chain's own archive and nobody else's", async () => {
		const DAY = 86_400_000;
		const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
		const statePath = join(dir, "scrub-state.json");
		const clock = { t: T0 };
		const store = new ScrubStore(statePath, () => clock.t, 0);
		const old = iso(T0 - 31 * DAY);
		writeScrubFile(
			statePath,
			{
				version: 1,
				clockFloorMs: T0,
				cooldownUntilMs: 0,
				reservation: null,
				scrubs: {
					"scrub-1": {
						scrubId: "scrub-1",
						tokenHash: hashToken("tok-1"),
						holdingLock: null,
						chains: [chainFixture({ oldId: 11, phase: "finished", finishedAt: old })]
					},
					"scrub-2": {
						scrubId: "scrub-2",
						tokenHash: hashToken("tok-2"),
						holdingLock: null,
						chains: [chainFixture({ oldId: 42, phase: "snapshotted" })]
					}
				}
			},
			OWNER
		);
		store.read();
		store.appendArchive(REPO, entry(1, "node-1"), IDENTITY);
		store.appendArchive(REPO, entry(1, "node-9"), { scrubId: "scrub-2", oldId: 42 });
		legacy(store, entry(1, "node-old")); // the old name-keyed file
		expect(await store.prune()).toEqual([{ scrubId: "scrub-1", chain: REPO }]);
		expect(existsSync(store.archivePath(REPO, IDENTITY))).toBe(false);
		expect(existsSync(store.archivePath(REPO, { scrubId: "scrub-2", oldId: 42 }))).toBe(true);
		expect(existsSync(store.archivePath(REPO))).toBe(true); // scrub-2's live chain carries the name
	});
});

describe("the 30-day cleanup with a chain that shares the pair", () => {
	const DAY = 86_400_000;
	const stateOf = (chains: Array<ReturnType<typeof chainFixture>>): ScrubState => ({
		version: 1,
		clockFloorMs: T0,
		cooldownUntilMs: 0,
		reservation: null,
		scrubs: { "scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: null, chains } }
	});

	it("keeps the archive while a remaining chain has the same scrub id and old repo id", async () => {
		// A chain retired before its delete, then opened again under the same scrub: same pair, one file.
		const h = harness(
			stateOf([chainFixture({ phase: "aborted", abortedAt: iso(T0 - 31 * DAY), nonce: "nonce-old" }), chainFixture({ nonce: "nonce-2" })])
		);
		h.store.appendArchive(REPO, entry(3, "node-3"), IDENTITY);
		await h.store.prune();
		expect(h.readState().scrubs!["scrub-1"]!.chains).toHaveLength(1);
		expect(existsSync(h.store.archivePath(REPO, IDENTITY))).toBe(true);
	});

	it("removes the archive once no chain with that pair remains", async () => {
		const h = harness(
			stateOf([chainFixture({ phase: "aborted", abortedAt: iso(T0 - 31 * DAY) }), chainFixture({ oldId: 99, nonce: "nonce-2" })])
		);
		h.store.appendArchive(REPO, entry(3, "node-3"), IDENTITY);
		h.store.appendArchive(REPO, entry(4, "node-4"), { scrubId: "scrub-1", oldId: 99 });
		await h.store.prune();
		expect(existsSync(h.store.archivePath(REPO, IDENTITY))).toBe(false);
		expect(existsSync(h.store.archivePath(REPO, { scrubId: "scrub-1", oldId: 99 }))).toBe(true);
	});
});

describe("holding_delete", () => {
	it("writes the original to this scrub's own archive", async () => {
		const h = harness(rebuiltPending());
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-3", number: 3, repoDatabaseId: 2 });
		await h.call(actionArgs({ action: "holding_delete", node: "node-3" }));
		expect(h.store.readArchive(REPO, IDENTITY)?.issues.map((i) => i.nodeId)).toEqual(["node-3"]);
		expect(existsSync(h.store.archivePath(REPO))).toBe(false); // no name-keyed file is written any more
	});

	it("recovers a gone original only from this scrub's own archive entry for that node", async () => {
		const h = harness(rebuiltPending());
		gone(h);
		h.store.appendArchive(REPO, entry(3, "node-3"), IDENTITY);
		const out = (await h.call(actionArgs({ action: "holding_delete", node: "node-3" }))) as { recovered: boolean };
		expect(out.recovered).toBe(true);
	});

	it.each([
		["an old name-keyed archive with the same number and node", (h: ReturnType<typeof harness>) => legacy(h.store, entry(3, "node-3"))],
		[
			"another scrub's archive with the same number and node",
			(h: ReturnType<typeof harness>) => h.store.appendArchive(REPO, entry(3, "node-3"), { scrubId: "scrub-0", oldId: 11 })
		],
		[
			"an archive for another old repo id",
			(h: ReturnType<typeof harness>) => h.store.appendArchive(REPO, entry(3, "node-3"), { scrubId: "scrub-1", oldId: 99 })
		],
		[
			"this scrub's archive holding the same number under another node",
			(h: ReturnType<typeof harness>) => h.store.appendArchive(REPO, entry(3, "node-other"), IDENTITY)
		]
	])("refuses to recover on %s", async (_name, plant) => {
		const h = harness(rebuiltPending());
		gone(h);
		plant(h);
		await expect(h.call(actionArgs({ action: "holding_delete", node: "node-3" }))).rejects.toThrow(
			/gone from holding and not archived.*finished or retired/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.movedOut["node-3"]).toMatchObject({ resolution: "rebuilt-pending" });
	});
});

describe("relink state", () => {
	const shifted = (): ScrubState =>
		scrubFixture([
			chainFixture({
				phase: "walked",
				offset: 1,
				nextNumber: 3,
				movedOut: { "node-2": { originalNumber: 2, resolution: "rebuilt-pending", landedNumber: 3 } },
				rebuilt: { "2": "new-2" }
			})
		]);

	it("takes the state from this scrub's own archive, by node", async () => {
		const h = harness(shifted());
		h.store.appendArchive(REPO, entry(2, "node-2"), IDENTITY);
		await h.call(actionArgs({ action: "relink", original: 2, field: "state" }));
		expect(h.github.setIssueState).toHaveBeenCalledWith(REPO, 3, "closed");
	});

	it.each([
		["an old name-keyed archive", (h: ReturnType<typeof harness>) => legacy(h.store, entry(2, "node-2"))],
		[
			"another scrub's archive",
			(h: ReturnType<typeof harness>) => h.store.appendArchive(REPO, entry(2, "node-2"), { scrubId: "scrub-0", oldId: 11 })
		],
		[
			"this scrub's archive under another node",
			(h: ReturnType<typeof harness>) => h.store.appendArchive(REPO, entry(2, "node-x"), IDENTITY)
		]
	])("refuses on %s", async (_name, plant) => {
		const h = harness(shifted());
		plant(h);
		await expect(h.call(actionArgs({ action: "relink", original: 2, field: "state" }))).rejects.toThrow(/is not in the archive/);
		expect(h.github.setIssueState).not.toHaveBeenCalled();
	});
});

describe("show-archive", () => {
	const showFor = async (h: ReturnType<typeof harness>, readArchive?: (path: string) => string) => {
		const logs: string[] = [];
		const errors: string[] = [];
		const config = { otp: { statePath: join(h.dir, "otp.json") } } as never;
		const code = await scrubCommand("show-archive", [REPO], config, {
			log: (line: string) => logs.push(line),
			error: (line: string) => errors.push(line),
			now: () => T0,
			readStore: (path: string) => readScrubFile(path),
			writeStore: () => {},
			rename: () => {},
			readArchive: readArchive ?? ((path: string) => readFileSync(path, "utf8"))
		} as never);
		return { code, logs, errors, text: logs.join("\n") };
	};
	const emptyState = (): ScrubState => ({ version: 1, clockFloorMs: T0, cooldownUntilMs: 0, reservation: null, scrubs: {} });

	it("prints an old name-keyed archive and every scrub's own archive of that name, each under its label", async () => {
		const h = harness(rebuiltPending());
		legacy(h.store, entry(3, "node-old", "from an old version"));
		h.store.appendArchive(REPO, entry(3, "node-3", "from this scrub"), IDENTITY);
		h.store.appendArchive(REPO, entry(3, "node-b", "from another scrub"), { scrubId: "scrub-2", oldId: 42 });
		h.store.appendArchive("example-org/other", entry(3, "node-c", "another repo"), { scrubId: "scrub-3", oldId: 7 });
		const { code, logs, text } = await showFor(h);
		expect(code).toBe(0);
		expect(logs).toContain("# archive written by an older version (history only, not proof for any scrub)");
		expect(logs).toContain("# scrub scrub-1, old repo id 11");
		expect(logs).toContain("# scrub scrub-2, old repo id 42");
		expect(text).toContain("from an old version");
		expect(text).toContain("from this scrub");
		expect(text).toContain("from another scrub");
		expect(text).not.toContain("another repo");
		// The label is its own log call, never glued to the text.
		expect(logs.every((l) => !(l.startsWith("#") && l.includes("\n")))).toBe(true);
	});

	it("labels a single scrub archive too", async () => {
		const h = harness(rebuiltPending());
		h.store.appendArchive(REPO, entry(3, "node-3", "from this scrub"), IDENTITY);
		const { code, logs } = await showFor(h);
		expect(code).toBe(0);
		expect(logs[0]).toBe("# scrub scrub-1, old repo id 11");
	});

	it("an old archive alone is printed with its history-only label, and no archive at all is still an error", async () => {
		const h = harness(rebuiltPending());
		await expect(showFor(h)).rejects.toThrow(/ENOENT/);
		legacy(h.store, entry(3, "node-old", "from an old version"));
		const { logs } = await showFor(h);
		expect(logs[0]).toMatch(/history only/);
		expect(logs.join("\n")).toContain("from an old version");
	});

	it("still finds a scrub's archive after a state reset", async () => {
		const h = harness(rebuiltPending());
		h.store.appendArchive(REPO, entry(3, "node-3", "from this scrub"), IDENTITY);
		h.seed(emptyState());
		const { code, text } = await showFor(h);
		expect(code).toBe(0);
		expect(text).toContain("from this scrub");
	});

	it("still finds a scrub's archive when the state file is unreadable", async () => {
		const h = harness(rebuiltPending());
		h.store.appendArchive(REPO, entry(3, "node-3", "from this scrub"), IDENTITY);
		writeFileSync(h.statePath, "{ not json");
		const { code, text } = await showFor(h);
		expect(code).toBe(0);
		expect(text).toContain("from this scrub");
	});

	it("reports an unreadable archive, shows the others, and exits non-zero", async () => {
		const h = harness(rebuiltPending());
		h.store.appendArchive(REPO, entry(3, "node-3", "from this scrub"), IDENTITY);
		const broken = h.store.archivePath(REPO, { scrubId: "scrub-9", oldId: 5 });
		writeFileSync(broken, "{ not json");
		const { code, text, errors } = await showFor(h);
		expect(code).toBe(1);
		expect(text).toContain("from this scrub");
		expect(errors.join("\n")).toContain(broken);
	});
});
