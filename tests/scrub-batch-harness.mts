/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-batch-harness.mts
 *	@Date: 2026-12-22T00:00:00-08:00 (1797926400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T00:00:00-08:00 (1797926400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A scrub service harness for the batch tests that live in their own files: the same
 * fixtures as scrub-batch.test.vitest.mts (a real ScrubService over a real store, the
 * GitHub reads mocked), without touching that file.
 */

import { vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { type ScrubState } from "../src/scrub/types.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { NO_SETTINGS } from "./helpers/scrub-saved-settings.mts";

// One folder per test process: the runner starts each test file in its own process, and a file's cleanup must not remove another file's cases.
const ROOT = join(process.cwd(), "tmp", `scrub-batch-harness-tests-${process.pid}`);
let n = 0;

export const cleanHarnessDirs = (): void => {
	rmSync(ROOT, { recursive: true, force: true });
};

export const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
export const iso = (ms: number): string => new Date(ms).toISOString();

// No nulls: null is the walk cap (unknown total), which the draw and the consume now
// refuse — a fixture with nulls would read as a capped read. Tests that need the cap
// case pass explicit nulls.
export const READ_SET = (over: Record<string, unknown> = {}) => ({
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
export const chainFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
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
	waivedItems: {},
	stepsAccepted: [],
	...over
});

/** A batch grant whose one item is the harness's repo, live from now. */
export const grantFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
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

export function harness(
	seed: { chains?: Array<Record<string, unknown>>; grants?: Array<Record<string, unknown>>; secondScrub?: boolean } = {}
) {
	mkdirSync(ROOT, { recursive: true });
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
		issueMarks: vi.fn(async () => ({ labels: [], milestone: null })),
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
