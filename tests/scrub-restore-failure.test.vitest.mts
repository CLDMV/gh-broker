/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-restore-failure.test.vitest.mts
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
 * Slice 5: the restore kinds, `restore_waive`, `secret_access`, `dispatch` (the onboarding
 * run and the release-notes entry), `settings_diff`, `finish`, the router guard, and the
 * root commands. Every GitHub-facing test uses payloads shaped like the docs, with the
 * docs URL cited in a comment.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { type ChainRecord, type ChainSnapshot, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { Caller } from "../src/types.ts";
import { responseFixture } from "./helpers/openapi-fixtures.mts";

const T0 = Date.parse("2026-12-01T10:00:00Z");
const ROOT = mkdtempSync(join(tmpdir(), "gh-broker-scrub-restore-"));
let n = 0;
const iso = (ms: number): string => new Date(ms).toISOString();
const caller: Caller = { user: "repo", connection: "c1" };

const BUDGETS = {
	transfersOut: 5,
	holdingMeta: 2,
	snapshot: 2,
	abortTransfers: 5,
	create: 1,
	settings: 5,
	transfersBack: 5,
	rebuilds: 5,
	rebuildComments: 5,
	placeholders: 5,
	placeholderDeletes: 5,
	holdingDeletes: 5,
	relinks: 5,
	edits: 5,
	secretAccess: 5,
	dispatches: 5
};

/** A small snapshot with one item under each access kind — enough to drive the restore,
 * the waive and the completeness rule. */
/** The spec-derived base shapes (GitHub's own OpenAPI description), modified per test. */
const openapiFixtures = {
	envDetail: responseFixture("/repos/{owner}/{repo}/environments/{environment_name}", "get"),
	webhook: responseFixture("/repos/{owner}/{repo}/hooks", "get")[0] as Record<string, unknown>,
	collaborator: responseFixture("/repos/{owner}/{repo}/collaborators", "get")[0] as Record<string, unknown>,
	label: responseFixture("/repos/{owner}/{repo}/labels", "get")[0] as Record<string, unknown>
};

const snapshot = (): ChainSnapshot => ({
	takenAt: iso(T0),
	kinds: {
		meta: {
			description: "the repo",
			homepage: null,
			private: true,
			visibility: "public",
			has_issues: true,
			is_template: false,
			web_commit_signoff_required: false
		},
		features: { has_issues: true, has_wiki: false, has_projects: false, has_discussions: false },
		default_branch: "main",
		merge: { allow_squash_merge: true },
		labels: [],
		milestones: [],
		custom_properties: [{ property_name: "team", value: "infra" }],
		variables: { total_count: 1, variables: [{ name: "ENV", value: "staging" }] },
		// The env detail is the spec's own GET example (openapiFixtures): protection_rules
		// with the wait_timer rule (minutes) AND the required_reviewers rule, reviewers as
		// {type, reviewer:{id}}; the collaborator's role_name is the GET's own value
		// ("write"); the webhook's content_type and insecure_ssl live under config.
		environments: [
			{
				name: "prod",
				detail: openapiFixtures.envDetail,
				variables: { total_count: 0, variables: [] },
				secretCount: 0
			}
		],
		// The spec-derived hook row; the docs' config examples carry JSON-encoded strings
		// ("json"), so the values here are modified to the API's real plain form — and the
		// GET carries the MASKED secret (what makes a recreated hook stay INACTIVE).
		webhooks: [
			{
				...openapiFixtures.webhook,
				id: 9,
				config: { url: "https://hooks.example.com/x", content_type: "form", insecure_ssl: "0", secret: "********" },
				events: ["push"],
				active: true
			}
		],
		collaborators: [{ ...openapiFixtures.collaborator, login: "alice", role_name: "write" }],
		teams: [{ slug: "infra", permission: "push" }],
		actions: { permissions: { enabled: true, allowed_actions: "all" } }
	},
	issueState: {},
	orgSecretAccess: { actions: ["DEPLOY_TOKEN"], dependabot: [], variables: ["ORG_VAR"] }
});

const chain = (over: Partial<ChainRecord> = {}): ChainRecord => ({
	oldId: 11,
	oldName: "example-org/repo",
	newId: 42,
	maxNumber: 7,
	agent: "repo",
	phase: "walked",
	nextNumber: 8,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: BUDGETS, remaining: { ...BUDGETS }, globalShare: 500 }],
	snapshot: snapshot(),
	destructionSet: null,
	npmAck: null,
	delete: { attempted: iso(T0), confirmed: iso(T0) },
	create: { attempted: iso(T0), confirmed: iso(T0) },
	movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 } },
	rebuilt: {},
	placeholders: [],
	foreign: [],
	claim: null,
	restoreKinds: {},
	waivedItems: {},
	restoreFailures: {},
	secretAccess: null,
	onboarding: null,
	dispatches: [],
	settingsDiffAt: null,
	finishedAt: null,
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

/** The service's GitHub seam, stubbed for the slice-5 actions. */
function githubMock(over: Partial<ScrubGithub> = {}): ScrubGithub {
	const base: ScrubGithub = {
		identity: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })),
		maxIssueNumber: vi.fn(async () => 7),
		destructionSet: vi.fn(async () => ({}) as never),
		readSnapshot: vi.fn(async () => snapshot()), // the live read, for the diff
		allIssues: vi.fn(async () => ({ count: 0, lowest: undefined })),
		issueNode: vi.fn(async () => ({ nodeId: "n", repoId: 11, createdAt: iso(T0) })),
		issueNodeById: vi.fn(async () => ({ nodeId: "n", number: 1, repoDatabaseId: 2 })),
		transferIssueToHolding: vi.fn(async () => ({ nodeId: "n", number: 1 })),
		transferNode: vi.fn(async () => ({ number: 1, fullName: "example-org/repo" })),
		findTransferredIssue: vi.fn(async () => undefined),
		repoNodeId: vi.fn(async () => "R_new"),
		holdingLabels: vi.fn(async () => []),
		holdingMilestones: vi.fn(async () => []),
		createHoldingLabel: vi.fn(async () => undefined),
		createHoldingMilestone: vi.fn(async () => undefined),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => undefined),
		writeHoldingMarker: vi.fn(async () => undefined),
		deleteHoldingMarker: vi.fn(async () => undefined),
		repoDelete: vi.fn(async () => undefined),
		npmProvenance: vi.fn(async () => false),
		pullCount: vi.fn(async () => 0),
		repoFacts: vi.fn(async () => ({
			id: 42,
			fullName: "example-org/repo",
			private: true,
			createdAt: iso(T0),
			hasDiscussions: false,
			description: null
		})),
		setSecurityUpdates: vi.fn(async () => undefined),
		setVulnerabilityAlerts: vi.fn(async () => undefined),
		commitCount: vi.fn(async () => 0),
		repoCreate: vi.fn(async () => ({ id: 42, fullName: "example-org/repo" })),
		labels: vi.fn(async () => []),
		milestones: vi.fn(async () => []),
		createLabel: vi.fn(async () => undefined),
		issueAt: vi.fn(async () => undefined),
		createIssue: vi.fn(async () => ({ number: 1, nodeId: "new-1" })),
		deleteIssue: vi.fn(async () => undefined),
		issueArchive: vi.fn(async () => ({
			nodeId: "n",
			number: 1,
			title: null,
			body: null,
			state: "open",
			createdAt: null,
			closedAt: null,
			labels: [],
			comments: []
		})),
		issueMeta: vi.fn(async () => ({ id: "I_1", comments: 0, userContentEdits: 0, createdAt: iso(T0) })),
		issueComments: vi.fn(async () => []),
		addComment: vi.fn(async () => ({ id: 555 })),
		commitResolves: vi.fn(async () => true),
		defaultBranch: vi.fn(async () => "main"),
		commentIssue: vi.fn(async () => 1),
		issueBody: vi.fn(async () => null),
		commentBody: vi.fn(async () => null),
		setIssueBody: vi.fn(async () => undefined),
		setCommentBody: vi.fn(async () => undefined),
		setIssueState: vi.fn(async () => undefined),
		lockIssue: vi.fn(async () => undefined),
		unlockIssue: vi.fn(async () => undefined),
		pinIssue: vi.fn(async () => undefined),
		unpinIssue: vi.fn(async () => undefined),
		setLabels: vi.fn(async () => undefined),
		setMilestone: vi.fn(async () => undefined),
		setIssueType: vi.fn(async () => undefined),
		orgIssueTypes: vi.fn(async () => []),
		addSubIssue: vi.fn(async () => undefined),
		setDefaultBranch: vi.fn(async () => undefined),
		setRepoMeta: vi.fn(async () => undefined),
		setRepoFeatures: vi.fn(async () => undefined),
		setMergeSettings: vi.fn(async () => undefined),
		setCustomProperties: vi.fn(async () => undefined),
		createVariable: vi.fn(async () => undefined),
		createEnvironment: vi.fn(async () => undefined),
		createWebhook: vi.fn(async () => ({ id: 500 })),
		addCollaborator: vi.fn(async () => undefined),
		addTeam: vi.fn(async () => undefined),
		listVariables: vi.fn(async () => []),
		listWebhooks: vi.fn(async () => []),
		updateWebhook: vi.fn(async () => undefined),
		updateVariable: vi.fn(async () => undefined),
		grantOrgSecretRepo: vi.fn(async () => undefined),
		listIssueDatabaseIds: vi.fn(async () => []),
		createEnvironmentVariable: vi.fn(async () => undefined),
		createDeploymentBranchPolicy: vi.fn(async () => undefined),
		setSelectedActions: vi.fn(async () => undefined),
		setActionsPermissions: vi.fn(async () => undefined),
		orgActionsPermissions: vi.fn(async () => ({ enabled: true, allowed_actions: "selected" })),
		orgSecretRepoIds: vi.fn(async () => [11]),
		setOrgSecretRepoIds: vi.fn(async () => undefined),
		dispatchWorkflow: vi.fn(async () => ({ runId: null })),
		runState: vi.fn(async () => ({ status: "completed", conclusion: "success" })),
		repoNameOfNode: vi.fn(async () => null),
		listRulesets: vi.fn(async () => []),
		branchProtection: vi.fn(async () => null),
		...over
	};
	return base;
}

/** A recording pacer (round-5 M4): the webhook-activation slot test counts its acquires. */
class CountingPacer {
	acquires = 0;
	async acquire(): Promise<void> {
		this.acquires++;
	}
}

function harness(
	seedState: ScrubState | undefined = scrubFixture([chain()]),
	gh: Partial<ScrubGithub> = {},
	dispatch: unknown[] = [],
	pacer?: CountingPacer
) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	const clock = { t: T0 };
	const store = new ScrubStore(statePath, () => clock.t, 0);
	store.write(seedState ?? scrubFixture([chain()]));
	const github = githubMock(gh);
	const service = new ScrubService(
		store,
		() => undefined,
		() => undefined,
		{
			github,
			limits: {
				...({} as never),
				hourlyWriteCap: 500,
				pacingSeconds: 0,
				marginPercent: 25,
				minSeconds: 900,
				onboardingAllowanceSeconds: 1800,
				maxSeconds: 21600,
				maxOps: 10000,
				reservationSeconds: 900,
				cooldownSeconds: 120
			},
			now: () => clock.t,
			sleep: async () => {},
			holdingRepo: "example-org/holding",
			dispatch: dispatch as never,
			pacer
		}
	);
	const call = async (args: Record<string, unknown>) => (await service.handle({ scrubToken: "tok-1", ...args }, caller)).result;
	const readState = (): ScrubState => readScrubFile(statePath).state;
	const manual = (): string => {
		try {
			return readFileSync(join(dir, "manual.md"), "utf8");
		} catch {
			return "";
		}
	};
	return { dir, statePath, clock, store, github, service, call, readState, manual };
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

describe("settings_restore that fails halfway (#384)", () => {
	it("keeps what was applied and every line written so far, and the failure still comes back", async () => {
		const h = harness(scrubFixture([chain()]), {
			listVariables: vi.fn(async () => {
				throw Object.assign(new Error("Server Error"), { status: 500 });
			})
		});
		// The webhook is recreated first (its line says the secret is not restored); then the
		// variables read fails with a 500, which is neither a recorded item failure nor a refund.
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["webhooks", "variables"] }))).rejects.toThrow(/Server Error/);
		expect(h.github.createWebhook).toHaveBeenCalledTimes(1);
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.restoreKinds.webhooks).toEqual(["9@hooks.example.com"]);
		expect(h.manual()).toContain("stays INACTIVE");
		expect(h.readState().manual).toBeUndefined();
	});
});
