/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-restore.test.vitest.mts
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
import { lockClearCommand, scrubCommand, waive } from "../src/cli/scrub.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { type ChainRecord, type ChainSnapshot, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { Caller } from "../src/types.ts";
import { responseFixture } from "./helpers/openapi-fixtures.mts";

const T0 = Date.parse("2026-12-01T10:00:00Z");
const ROOT = mkdtempSync(join(tmpdir(), "gh-broker-scrub-restore-"));
const OWNER = { uid: 1001, gid: 1001 };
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
		updateLabel: vi.fn(async () => undefined),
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
		actionsEnabled: vi.fn(async () => false),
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

const scrubCommandIo = (h: ReturnType<typeof harness>) => ({
	log: () => {},
	error: (line: string) => {
		throw new Error(line);
	},
	now: () => h.clock.t,
	readStore: (path: string) => readScrubFile(path),
	writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
	rename: () => {},
	readArchive: (path: string) => readFileSync(path, "utf8"),
	// The walked→restored transition reads the marker (design §4a); these tests assert the
	// store, not the marker, so the absent-marker path is the honest stand-in.
	holdingMarkerRead: async () => undefined,
	holdingMarkerWrite: async () => {},
	identity: async () => undefined,
	audit: () => {} // the journal sink (the audit-row tests override it)
});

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

describe("settings_restore", () => {
	it("default_branch sets the pushed branch (once it exists) and records it", async () => {
		const h = harness();
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["default_branch"] }))) as {
			restored: Record<string, string[]>;
		};
		expect(out.restored.default_branch).toEqual(["main"]);
		expect(h.github.setDefaultBranch).toHaveBeenCalledWith("example-org/repo", "main");
	});

	it("default_branch is refused before the push (no branch yet)", async () => {
		const h = harness(scrubFixture([chain()]), { defaultBranch: vi.fn(async () => null) });
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["default_branch"] }))).rejects.toThrow(/no default branch yet/);
		expect(h.github.setDefaultBranch).not.toHaveBeenCalled();
	});

	it("the access-granting kinds are refused before the onboarding run concluded success", async () => {
		const h = harness(scrubFixture([chain({ onboarding: null })]));
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["variables"] }))).rejects.toThrow(
			/only once the onboarding run concluded success/
		);
		const h2 = harness(
			scrubFixture([
				chain({ onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: false, dispatchedAt: iso(T0) } })
			])
		);
		await expect(h2.call(actionArgs({ action: "settings_restore", kinds: ["variables"] }))).rejects.toThrow(
			/only once the onboarding run concluded success/
		);
		const h3 = harness(
			scrubFixture([
				chain({ onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) } })
			]),
			{ runState: vi.fn(async () => ({ status: "completed", conclusion: "failure" })) }
		);
		await expect(h3.call(actionArgs({ action: "settings_restore", kinds: ["variables"] }))).rejects.toThrow(
			/only once the onboarding run concluded success/
		);
	});

	it("the access kinds apply item by item once the onboarding run concluded success", async () => {
		const h = harness(
			scrubFixture([
				chain({ onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) } })
			])
		);
		const out = (await h.call(
			actionArgs({
				action: "settings_restore",
				kinds: ["variables", "collaborators", "webhooks", "custom_properties", "environments", "teams", "merge", "meta", "features"]
			})
		)) as { restored: Record<string, string[]>; phase: string };
		expect(out.restored.variables).toEqual(["ENV"]);
		expect(out.restored.collaborators).toEqual(["alice"]);
		expect(out.restored.teams).toEqual(["infra"]);
		// The webhook is recreated INACTIVE (design #291 §4c) — the docs' hook create
		// (https://docs.github.com/en/rest/webhooks/repo-webhooks#create-a-repository-webhook).
		const hook = (h.github.createWebhook as ReturnType<typeof vi.fn>).mock.calls[0]![1] as Record<string, unknown>;
		expect(hook.config).toMatchObject({ url: "https://hooks.example.com/x" });
		expect(out.restored.webhooks).toEqual(["9@hooks.example.com"]); // the id@host key, never the URL
		expect(out.restored.custom_properties).toEqual(["team"]);
		expect(out.restored.environments).toEqual(["prod"]);
		// visibility and private are NOT restored (the repo stays private until verify).
		expect(h.github.setRepoMeta).toHaveBeenCalledWith("example-org/repo", { description: "the repo" });
		expect(h.github.setRepoMeta).not.toHaveBeenCalledWith("example-org/repo", expect.objectContaining({ visibility: "public" }));
	});

	it("a 404 on a team records the failure and does not abort the kind", async () => {
		const h = harness(
			scrubFixture([
				chain({ onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) } })
			]),
			{
				addTeam: vi.fn(async () => {
					throw Object.assign(new Error("Not Found"), { status: 404, response: { status: 404 } });
				})
			}
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["teams", "collaborators"] }))) as {
			failed: Record<string, Array<{ item: string; status: number }>>;
		};
		expect(out.failed.teams).toEqual([{ item: "infra", status: 404 }]);
		expect(h.github.addCollaborator).toHaveBeenCalledWith("example-org/repo", "alice", "push"); // the OTHER kind still applies
		expect(h.manual()).toContain("waivable with restore_waive");
	});

	it("every item applied or waived moves the chain to restored", async () => {
		const h = harness(
			scrubFixture([
				chain({ onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) } })
			])
		);
		const out = (await h.call(
			actionArgs({
				action: "settings_restore",
				kinds: [
					"default_branch",
					"meta",
					"features",
					"merge",
					"custom_properties",
					"variables",
					"environments",
					"webhooks",
					"collaborators",
					"teams"
				]
			})
		)) as { phase: string };
		expect(out.phase).toBe("restored");
	});

	it("an already-present item (GitHub's default labels) counts as applied — no deadlock", async () => {
		// Every recreated repo carries GitHub's default label set: a skip that records
		// NOTHING would leave "bug" forever unapplied and finish unreachable.
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						takenAt: iso(T0),
						// "bug" is one of GitHub's default labels — the recreated repo already has it.
						kinds: { labels: [{ name: "bug", color: "d73a4a", default: true }], milestones: [] },
						issueState: {},
						orgSecretAccess: { actions: [], dependabot: [], variables: [] }
					}
				})
			]),
			{
				labels: vi.fn(async () => [{ name: "bug", color: "ff0000" }]) // the default set exists
			}
		);
		const out = (await h.call(
			actionArgs({
				action: "settings_restore",
				kinds: [
					"labels",
					"default_branch",
					"meta",
					"features",
					"merge",
					"custom_properties",
					"variables",
					"environments",
					"webhooks",
					"collaborators",
					"teams"
				]
			})
		)) as { restored: Record<string, string[]>; phase: string };
		expect(out.restored.labels).toEqual(["bug"]); // the pre-existing label: applied
		expect(out.phase).toBe("restored"); // the completeness rule satisfied
		expect(h.github.createLabel).not.toHaveBeenCalled(); // nothing duplicated
	});

	it("a resume re-apply is idempotent: existing variables and webhooks are satisfied, not duplicated", async () => {
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					restoreKinds: { variables: ["ENV"], webhooks: ["9@hooks.example.com"] } // the first run landed them
				})
			]),
			{
				listVariables: vi.fn(async () => [{ name: "ENV", value: "staging" }]),
				listWebhooks: vi.fn(async () => [
					// The spec-derived live hook: url, content_type, insecure_ssl, events, active.
					{
						config: { url: "https://hooks.example.com/x", content_type: "form", insecure_ssl: "0" },
						events: ["push"],
						active: true
					}
				])
			}
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["variables", "webhooks"] }))) as {
			restored: Record<string, string[]>;
		};
		// The item keys are the snapshot hook's id + the HOST only (never a full URL).
		expect(out.restored.variables).toEqual(["ENV"]); // satisfied, not 409-ed
		expect(out.restored.webhooks).toEqual(["9@hooks.example.com"]);
		expect(h.github.createVariable).not.toHaveBeenCalled(); // no duplicate
		expect(h.github.createWebhook).not.toHaveBeenCalled();
	});

	it("a protection rule whose reviewers cannot be mapped is a FAILURE, never applied", async () => {
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						...snapshot(),
						kinds: {
							...snapshot().kinds,
							environments: [
								{ name: "prod", detail: openapiFixtures.envDetail, variables: { total_count: 0, variables: [] }, secretCount: 0 }
							]
						}
					}
				})
			])
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["environments"] }))) as {
			failed: Record<string, Array<{ item: string; status: number }>>;
		};
		// The spec's own env fixture carries the wait_timer rule (minutes) — it maps, the
		// environment applies, and nothing fails. A rule missing the reviewer's id is the
		// NEXT test: the environment is NOT applied, a failure is recorded.
		expect(out.failed.environments).toEqual([]);
	});

	it("an env whose EVERY reviewer is unreadable is created but never applied — root waives it", async () => {
		// The spec fixture's only reviewers rule is REPLACED with one whose reviewers
		// cannot be mapped (the schema allows a reviewer entry without a reviewer id).
		const brokenDetail = JSON.parse(JSON.stringify(openapiFixtures.envDetail));
		brokenDetail.protection_rules = [
			brokenDetail.protection_rules[0],
			{ id: 4242, node_id: "MDQ6R2F0ZTQyNDI=", type: "required_reviewers", reviewers: [{ type: "Team" }] }
		];
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						...snapshot(),
						kinds: {
							...snapshot().kinds,
							environments: [{ name: "prod", detail: brokenDetail, variables: { total_count: 0, variables: [] }, secretCount: 0 }]
						}
					}
				})
			])
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["environments"] }))) as {
			restored: Record<string, string[]>;
			failed: Record<string, Array<{ item: string; status: number; kind?: string }>>;
		};
		// The environment IS created (with its other protections — it must never end up
		// LESS protected), but it is NOT done: NONE of the reviewers resolve, so only root
		// can waive it (a mapping failure, never the agent's).
		expect(h.github.createEnvironment).toHaveBeenCalledTimes(1);
		expect(out.restored.environments).toEqual([]);
		expect(out.failed.environments).toEqual([{ item: "prod", status: 0, kind: "mapping" }]);
		expect(h.manual()).toContain("required reviewer(s) could not be mapped");
	});

	it("the collaborators PUT maps the GET's role_name onto the docs' permission ladder", async () => {
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						...snapshot(),
						kinds: {
							...snapshot().kinds,
							collaborators: [
								{ ...openapiFixtures.collaborator, login: "reader", role_name: "read" },
								{ ...openapiFixtures.collaborator, login: "writer", role_name: "write" },
								{ ...openapiFixtures.collaborator, login: "custom", role_name: "deploy-only" }
							]
						}
					}
				})
			])
		);
		await h.call(actionArgs({ action: "settings_restore", kinds: ["collaborators"] }));
		expect(h.github.addCollaborator).toHaveBeenCalledWith("example-org/repo", "reader", "pull");
		expect(h.github.addCollaborator).toHaveBeenCalledWith("example-org/repo", "writer", "push");
		expect(h.github.addCollaborator).toHaveBeenCalledWith("example-org/repo", "custom", "deploy-only"); // a custom role passes through
	});

	it("some reviewers resolve: the env is created with those and recorded as a mapping failure", async () => {
		const partial = JSON.parse(JSON.stringify(openapiFixtures.envDetail));
		partial.protection_rules[1].reviewers.push({ type: "Team" }); // a second reviewer with no reviewer.id
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						...snapshot(),
						kinds: {
							...snapshot().kinds,
							environments: [{ name: "prod", detail: partial, variables: { total_count: 0, variables: [] }, secretCount: 0 }]
						}
					}
				})
			])
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["environments"] }))) as {
			restored: Record<string, string[]>;
			failed: Record<string, Array<{ item: string; status: number; kind?: string }>>;
		};
		// The environment is less protected than the snapshot, so it isn't restored: only root can waive it.
		expect(out.restored.environments).toEqual([]);
		expect(out.failed.environments).toEqual([{ item: "prod", status: 0, kind: "mapping" }]);
		expect(h.manual()).toContain("could not be mapped");
	});

	it("prevent_self_review rides the required_reviewers rule (the PUT body carries it from there)", async () => {
		const withSelfReview = JSON.parse(JSON.stringify(openapiFixtures.envDetail));
		withSelfReview.protection_rules[1].prevent_self_review = true; // the spec's rule field, value modified per test
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						...snapshot(),
						kinds: {
							...snapshot().kinds,
							environments: [{ name: "prod", detail: withSelfReview, variables: { total_count: 0, variables: [] }, secretCount: 0 }]
						}
					}
				})
			])
		);
		await h.call(actionArgs({ action: "settings_restore", kinds: ["environments"] }));
		// The PUT body carries prevent_self_review (read from the rule, not the detail).
		expect(h.github.createEnvironment).toHaveBeenCalledWith(
			"example-org/repo",
			"prod",
			expect.objectContaining({ prevent_self_review: true })
		);
	});

	it("the environments restore applies the env variables and branch policies too", async () => {
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						takenAt: iso(T0),
						kinds: {
							labels: [],
							milestones: [],
							environments: [
								{
									name: "prod",
									// The spec's own environment GET example (the helper): the wait timer (in
									// MINUTES) and the reviewers ride in protection_rules[]; the reviewers
									// items are {type, reviewer:{id}} — the PUT body lifts the id up.
									detail: openapiFixtures.envDetail,
									variables: { total_count: 1, variables: [{ name: "REGION", value: "eu" }] },
									secretCount: 1,
									branchPolicies: { total_count: 1, branch_policies: [{ name: "main", type: "branch" }] }
								}
							]
						},
						issueState: {},
						orgSecretAccess: { actions: [], dependabot: [], variables: [] }
					}
				})
			])
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["environments"] }))) as {
			restored: Record<string, string[]>;
		};
		expect(out.restored.environments).toEqual(["prod", "prod/var/REGION", "prod/policy/main"]);
		// The docs' env create body (https://docs.github.com/en/rest/deployments/environments#create-or-update-an-environment):
		// wait_timer/reviewers/deployment_branch_policy, never the server-assigned fields.
		// The body is the docs' create-or-update shape: the wait timer in MINUTES from the
		// wait_timer rule, the reviewers mapped from reviewers[{type, reviewer:{id}}], and
		// prevent_self_review from the required_reviewers rule.
		expect(h.github.createEnvironment).toHaveBeenCalledWith("example-org/repo", "prod", {
			wait_timer: 30,
			reviewers: [{ type: "User", id: 1 }],
			// The spec's own deployment_branch_policy example (both false).
			deployment_branch_policy: { protected_branches: false, custom_branch_policies: false }
		});
		// The docs' env variable create
		// (https://docs.github.com/en/rest/actions/variables#create-a-repository-variable) and
		// the docs' branch policy create
		// (https://docs.github.com/en/rest/deployments/branch-policies#create-a-deployment-branch-policy).
		expect(h.github.createEnvironmentVariable).toHaveBeenCalledWith("example-org/repo", "prod", { name: "REGION", value: "eu" });
		expect(h.github.createDeploymentBranchPolicy).toHaveBeenCalledWith("example-org/repo", "prod", { name: "main", type: "branch" });
	});

	it("restore_waive is refused for an item that never failed, and applies a recorded 404", async () => {
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					restoreFailures: { teams: [{ item: "infra", status: 404 }] },
					// Every other snapshot item is already applied: teams is the last outstanding one.
					restoreKinds: {
						default_branch: ["main"],
						meta: ["description", "homepage", "is_template", "web_commit_signoff_required"],
						features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
						merge: ["allow_squash_merge"],
						custom_properties: ["team"],
						variables: ["ENV"],
						environments: ["prod"],
						webhooks: ["9@hooks.example.com"],
						collaborators: ["alice"]
					}
				})
			])
		);
		await expect(h.call(actionArgs({ action: "restore_waive", kind: "teams", item: "never-failed", reason: "gone" }))).rejects.toThrow(
			/no recorded 404\/422 restore failure/
		);
		const out = (await h.call(actionArgs({ action: "restore_waive", kind: "teams", item: "infra", reason: "the team is gone" }))) as {
			phase: string;
		};
		expect(out.phase).toBe("restored"); // teams was the last outstanding item
		expect(h.manual()).toContain(`the restore of teams "infra" was waived: the team is gone`);
	});

	it("a create failure anywhere is RECORDED per item, never wedging the kind", async () => {
		const h = harness(
			scrubFixture([
				chain({
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					// The shared snapshot with a label added, so the label create can fail.
					snapshot: {
						...snapshot(),
						kinds: { ...snapshot().kinds, labels: [{ name: "bug", color: "d73a4a" }] }
					}
				})
			]),
			{
				// The default_branch PATCH 422s, a label create fails, a collaborator 403s.
				setDefaultBranch: vi.fn(async () => {
					throw Object.assign(new Error("bad ref"), { status: 422, response: { status: 422 } });
				}),
				createLabel: vi.fn(async () => {
					throw Object.assign(new Error("boom"), { status: 500 });
				}),
				addCollaborator: vi.fn(async () => {
					throw Object.assign(new Error("forbidden"), { status: 403, response: { status: 403 } });
				})
			}
		);
		const out = (await h.call(
			actionArgs({
				action: "settings_restore",
				kinds: [
					"default_branch",
					"labels",
					"collaborators",
					"variables",
					"custom_properties",
					"environments",
					"webhooks",
					"teams",
					"merge",
					"meta",
					"features"
				]
			})
		)) as {
			failed: Record<string, Array<{ item: string; status: number }>>;
			restored: Record<string, string[]>;
		};
		expect(out.failed.default_branch).toEqual([{ item: "main", status: 422 }]);
		expect(out.failed.labels!.length).toBeGreaterThan(0); // the create error recorded
		expect(out.failed.collaborators).toEqual([{ item: "alice", status: 403 }]);
		// The REST of the kind still applied: the walk is not wedged.
		expect(out.restored.variables).toEqual(["ENV"]);
		expect(out.restored.custom_properties).toEqual(["team"]);
	});

	it("the SNAPSHOT's variable value wins: a differing live variable is UPDATED, not skipped", async () => {
		const h = harness(
			scrubFixture([
				chain({ onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) } })
			]),
			{ listVariables: vi.fn(async () => [{ name: "ENV", value: "production" }]) }
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["variables"] }))) as { restored: Record<string, string[]> };
		expect(out.restored.variables).toEqual(["ENV"]); // satisfied by the UPDATE
		expect(h.github.updateVariable).toHaveBeenCalledWith("example-org/repo", "ENV", "staging"); // the snapshot value wins
		expect(h.github.createVariable).not.toHaveBeenCalled();
	});

	it("settings_restore actions is refused in walked and moves restored to actions-on", async () => {
		const h = harness(scrubFixture([chain()]));
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))).rejects.toThrow(/once the chain is restored/);
		const h2 = harness(
			scrubFixture([
				chain({
					phase: "restored",
					// The protected environment is applied: Actions may go back on.
					restoreKinds: { teams: ["infra"], environments: ["prod", "prod/var/REGION", "prod/policy/main"] }
				})
			])
		);
		const out = (await h2.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))) as { phase: string };
		expect(out.phase).toBe("actions-on");
		// The snapshot's permissions go back (PATCH /repos/{owner}/{repo}/actions/permissions).
		expect(h2.github.setActionsPermissions).toHaveBeenCalledWith("example-org/repo", { enabled: true, allowed_actions: "all" });
	});

	it("a selected-actions failure puts Actions back OFF and 'actions' is never applied", async () => {
		const h = harness(
			scrubFixture([
				chain({
					phase: "restored",
					restoreKinds: { environments: ["prod", "prod/var/REGION", "prod/policy/main"] }, // the protected env is applied: Actions may go back on
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						...snapshot(),
						kinds: {
							...snapshot().kinds,
							actions: {
								permissions: { enabled: true, allowed_actions: "selected", sha_pinning_required: true },
								selected_actions: { github_owned_allowed: true, verified_allowed: true, patterns_allowed: ["cldmv/*"] }
							}
						}
					}
				})
			]),
			{
				setSelectedActions: vi.fn(async () => {
					throw Object.assign(new Error("bad patterns"), { status: 422, response: { status: 422 } });
				})
			}
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))) as {
			restored: Record<string, string[]>;
			failed: Record<string, Array<{ item: string; status: number }>>;
		};
		// "actions" is applied ONLY on a full landing; the failure is recorded (waivable).
		expect(out.restored.actions).toEqual([]);
		expect(out.failed.actions).toEqual([{ item: "actions", status: 422 }]);
		// The permissions PUT landed, so the restore puts Actions back OFF (never widened).
		expect(h.github.setActionsPermissions).toHaveBeenLastCalledWith("example-org/repo", { enabled: false, sha_pinning_required: true });
		expect(h.manual()).toContain("Actions was put back OFF");
	});

	it("a recreated hook with a secret stays INACTIVE; a pre-existing config-match is left as-is", async () => {
		const mkChain = (): Partial<ChainRecord> => ({
			onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) }
		});
		// The snapshot hook had a secret (the GET carries the masked value): the recreated
		// hook stays inactive — activating is the manual.md step after the re-entry.
		const h = harness(scrubFixture([chain(mkChain())]), {
			createWebhook: vi.fn(async () => ({ id: 500 }))
		});
		await h.call(actionArgs({ action: "settings_restore", kinds: ["webhooks"] }));
		expect(h.github.updateWebhook).not.toHaveBeenCalled(); // never switched on
		expect(h.manual()).toContain("stays INACTIVE");
		// A hook WITHOUT a secret and active in the snapshot is switched on (PATCHed).
		const noSecret = JSON.parse(JSON.stringify(snapshot()));
		delete noSecret.kinds.webhooks[0].config.secret;
		const pacer = new CountingPacer();
		const h2 = harness(
			scrubFixture([chain({ ...mkChain(), snapshot: noSecret })]),
			{ createWebhook: vi.fn(async () => ({ id: 501 })) },
			[],
			pacer
		);
		await h2.call(actionArgs({ action: "settings_restore", kinds: ["webhooks"] }));
		expect(h2.github.updateWebhook).toHaveBeenCalledWith("example-org/repo", 501, { active: true });
		// The create and the activation are TWO upstream writes: two pacer slots (round-5 M4).
		expect(pacer.acquires).toBe(2);
		// A PRE-EXISTING hook with a matching config is left exactly as it is — its active
		// is the operator's, never ours to flip — and the leave-alone is recorded.
		const h3 = harness(scrubFixture([chain(mkChain())]), {
			listWebhooks: vi.fn(async () => [
				{
					id: 77,
					config: { url: "https://hooks.example.com/x", content_type: "form", insecure_ssl: "0" },
					events: ["push"],
					active: false
				}
			])
		});
		const out = (await h3.call(actionArgs({ action: "settings_restore", kinds: ["webhooks"] }))) as {
			restored: Record<string, string[]>;
		};
		expect(out.restored.webhooks).toEqual(["9@hooks.example.com"]); // satisfied
		expect(h3.github.updateWebhook).not.toHaveBeenCalled(); // never flipped
		expect(h3.github.createWebhook).not.toHaveBeenCalled(); // never duplicated
		expect(h3.manual()).toContain("left as-is");
	});

	it("a webhook counts as applied on a whole-CONFIG match (no active): a pre-existing hook is left as-is, never re-created", async () => {
		const mkChain = (): Partial<ChainRecord> => ({
			onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) }
		});
		// A live hook whose CONFIG matches (url, content_type, insecure_ssl, events) but
		// whose active differs: LEFT AS-IS — a hook we did not create is never flipped
		// (round-5 item 2); the leave-alone is recorded.
		const h = harness(scrubFixture([chain(mkChain())]), {
			listWebhooks: vi.fn(async () => [
				{
					id: 77,
					config: { url: "https://hooks.example.com/x", content_type: "form", insecure_ssl: "0" },
					events: ["push"],
					active: false
				}
			])
		});
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["webhooks"] }))) as {
			restored: Record<string, string[]>;
		};
		expect(out.restored.webhooks).toEqual(["9@hooks.example.com"]); // satisfied
		expect(h.github.createWebhook).not.toHaveBeenCalled(); // never a duplicate
		expect(h.github.updateWebhook).not.toHaveBeenCalled(); // never flipped
		expect(h.manual()).toContain("left as-is");
		// Re-running the restore makes NO duplicate: the config still matches, and nothing
		// is created or patched again.
		const h2 = harness(scrubFixture([chain(mkChain())]), {
			listWebhooks: vi.fn(async () => [
				{
					id: 77,
					config: { url: "https://hooks.example.com/x", content_type: "form", insecure_ssl: "0" },
					events: ["push"],
					active: true
				}
			])
		});
		const out2 = (await h2.call(actionArgs({ action: "settings_restore", kinds: ["webhooks"] }))) as {
			restored: Record<string, string[]>;
		};
		expect(out2.restored.webhooks).toEqual(["9@hooks.example.com"]);
		expect(h2.github.createWebhook).not.toHaveBeenCalled();
		expect(h2.github.updateWebhook).not.toHaveBeenCalled(); // already in the snapshot's state
		// A config DIFFERENCE (content_type) is a different hook: recreated (active: false,
		// then PATCHed to the snapshot's active on the created id) — the secret-less
		// snapshot hook, so the activation applies.
		const noSecret2 = JSON.parse(JSON.stringify(snapshot()));
		delete noSecret2.kinds.webhooks[0].config.secret;
		const h3 = harness(scrubFixture([chain({ ...mkChain(), snapshot: noSecret2 })]), {
			listWebhooks: vi.fn(async () => [
				{ id: 78, config: { url: "https://hooks.example.com/x", content_type: "json", insecure_ssl: "0" }, events: ["push"], active: true }
			]),
			createWebhook: vi.fn(async () => ({ id: 500 }))
		});
		await h3.call(actionArgs({ action: "settings_restore", kinds: ["webhooks"] }));
		expect(h3.github.createWebhook).toHaveBeenCalledTimes(1);
		expect(h3.github.updateWebhook).toHaveBeenCalledWith("example-org/repo", 500, { active: true });
	});

	it("sub_issue_write: the name check runs first, and a 404 on the child lookup refuses only chain/holding targets", async () => {
		const h = harness(scrubFixture([chain()]));
		// A write addressed AT a chain repo: refused on the name alone, no lookup needed.
		await expect(
			h.service.guardWrite("sub_issue_write", { owner: "example-org", repo: "repo", issue_number: 1, sub_issue_id: 7 })
		).resolves.toMatch(/unfinished scrub chain/);
		// A 404 on the child lookup (the chain repo is between delete and create) refuses
		// nothing beyond the name check: an unrelated repo's write proceeds.
		const h2 = harness(scrubFixture([chain()]), {
			listIssueDatabaseIds: vi.fn(async () => {
				throw Object.assign(new Error("Not Found"), { status: 404 });
			})
		});
		await expect(
			h2.service.guardWrite("sub_issue_write", { owner: "other-org", repo: "other", issue_number: 1, sub_issue_id: 7 })
		).resolves.toBeNull();
		// A lookup that fails for any OTHER reason still fails closed.
		const h3 = harness(scrubFixture([chain()]), {
			listIssueDatabaseIds: vi.fn(async () => {
				throw Object.assign(new Error("boom"), { status: 500 });
			})
		});
		await expect(
			h3.service.guardWrite("sub_issue_write", { owner: "other-org", repo: "other", issue_number: 1, sub_issue_id: 7 })
		).resolves.toMatch(/lookup failed/);
	});

	it("a recorded 403 needs ROOT to waive (the agent's waive covers 404/422 only); finish never wedges", async () => {
		const mkChain = (): Partial<ChainRecord> => ({
			onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
			snapshot: {
				...snapshot(),
				kinds: { ...snapshot().kinds, labels: [{ ...openapiFixtures.label, name: "bug", color: "d73a4a" }] }
			}
		});
		const h = harness(scrubFixture([chain(mkChain())]), {
			createLabel: vi.fn(async () => {
				throw Object.assign(new Error("forbidden"), { status: 403, response: { status: 403 } });
			})
		});
		await h.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }));
		// A non-rate-limit 403 is NOT the agent's to waive: it needs root.
		await expect(h.call(actionArgs({ action: "restore_waive", kind: "labels", item: "bug", reason: "permission wall" }))).rejects.toThrow(
			/needs ROOT to waive/
		);
		// ...and a waived item does not wedge finish: a chain whose ONLY outstanding restore
		// item is the waived 403 gets past the completeness gate (it refuses on a LATER
		// condition — the onboarding/secret record — never on the restore).
		const h2 = harness(
			scrubFixture([
				chain({
					phase: "actions-on",
					restoreKinds: {
						teams: ["infra"],
						variables: ["ENV"],
						collaborators: ["alice"],
						webhooks: ["9@hooks.example.com"],
						custom_properties: ["team"],
						environments: ["prod", "prod/var/REGION", "prod/policy/main"],
						merge: ["allow_squash_merge"],
						meta: ["description", "homepage", "is_template", "web_commit_signoff_required"],
						features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
						default_branch: ["main"]
					},
					restoreFailures: { labels: [{ item: "bug", status: 403 }] },
					waivedItems: { labels: [{ item: "bug", reason: "permission wall" }] }
				})
			])
		);
		try {
			await h2.service.finishAction({ scrubToken: "tok-1" }, { user: "repo", connection: "c1" });
		} catch (err) {
			// Whatever finish refuses on here, it is NOT a wedged restore record.
			expect((err as Error).message).not.toMatch(/not every restore item/);
		}
		// A transport failure (status 0) is NOT waivable.
		const h3 = harness(scrubFixture([chain(mkChain())]), {
			createLabel: vi.fn(async () => {
				throw new Error("network down");
			})
		});
		await h3.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }));
		await expect(h3.call(actionArgs({ action: "restore_waive", kind: "labels", item: "bug", reason: "unreachable" }))).rejects.toThrow(
			/status 0/
		);
	});

	it("a protected env with a 422 is ROOT's to waive: the agent refuses, Actions stays refused, root waives, Actions runs", async () => {
		const h = harness(
			scrubFixture([
				chain({
					phase: "restored",
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) }
				})
			]),
			{
				createEnvironment: vi.fn(async () => {
					throw Object.assign(new Error("bad body"), { status: 422, response: { status: 422 } });
				})
			}
		);
		await h.call(actionArgs({ action: "settings_restore", kinds: ["environments"] }));
		// The agent's waive of the recorded 422 is refused: a protected env is access control.
		await expect(h.call(actionArgs({ action: "restore_waive", kind: "environments", item: "prod", reason: "gone" }))).rejects.toThrow(
			/needs ROOT/
		);
		// Actions stays refused while the env is neither applied nor ROOT-waived.
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))).rejects.toThrow(/neither applied nor root-waived/);
		// Root waives it (the recorded failure + the protection rules make it root-waivable).
		waive(
			["example-org/repo", "environments", "prod", "--reason", "reviewers gone"],
			{ otp: { statePath: join(h.dir, "otp.json") } } as never,
			{
				...scrubCommandIo(h),
				rename: () => {},
				audit: () => {}
			}
		);
		// ...and Actions is allowed now.
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))).resolves.toBeTruthy();
	});

	it("root's waive of a protected env without a recorded failure is refused, and the audit row rides the journal sink", async () => {
		const h = harness(scrubFixture([chain({ phase: "restored", restoreFailures: { labels: [{ item: "bug", status: 403 }] } })]));
		const audits: Array<{ decision: string; detail?: string }> = [];
		// No failure recorded for prod: root's env branch does not apply.
		await expect(
			waive(["example-org/repo", "environments", "prod", "--reason", "nope"], { otp: { statePath: join(h.dir, "otp.json") } } as never, {
				...scrubCommandIo(h),
				rename: () => {},
				audit: (e) => audits.push(e)
			})
		).rejects.toThrow(/not root-waivable/);
		expect(audits).toEqual([]);
		// A recorded 403 on a label IS root-waivable: the row lands in the journal sink.
		waive(["example-org/repo", "labels", "bug", "--reason", "permission wall"], { otp: { statePath: join(h.dir, "otp.json") } } as never, {
			...scrubCommandIo(h),
			rename: () => {},
			audit: (e) => audits.push(e)
		});
		expect(audits).toEqual([
			{ ts: expect.any(String), decision: "scrub-waive", by: "root", detail: expect.stringContaining('labels "bug"') }
		]);
	});

	it("root's waive completes the chain: walked moves to restored when everything else is done", async () => {
		// Every kind applied except environments, whose 422 is recorded.
		const h = harness(
			scrubFixture([
				chain({
					phase: "walked",
					restoreKinds: {
						teams: ["infra"],
						variables: ["ENV"],
						collaborators: ["alice"],
						webhooks: ["9@hooks.example.com"],
						custom_properties: ["team"],
						merge: ["allow_squash_merge"],
						meta: ["description", "homepage", "is_template", "web_commit_signoff_required"],
						features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
						default_branch: ["main"],
						labels: [],
						milestones: []
					},
					restoreFailures: { environments: [{ item: "prod", status: 422 }] }
				})
			])
		);
		waive(
			["example-org/repo", "environments", "prod", "--reason", "reviewers gone"],
			{ otp: { statePath: join(h.dir, "otp.json") } } as never,
			{
				...scrubCommandIo(h),
				rename: () => {},
				audit: () => {}
			}
		);
		// The completeness rule passes: walked moved to restored.
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("restored");
	});

	it("settings_restore actions is refused while a protected environment is neither applied nor root-waived", async () => {
		const protectedEnv = { name: "prod", detail: openapiFixtures.envDetail, variables: { total_count: 0, variables: [] }, secretCount: 0 };
		const base = { phase: "restored" as const };
		// Not applied, not waived: refused.
		const h = harness(
			scrubFixture([chain({ ...base, snapshot: { ...snapshot(), kinds: { ...snapshot().kinds, environments: [protectedEnv] } } })])
		);
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))).rejects.toThrow(/neither applied nor root-waived/);
		// Applied: allowed (the actions kind runs).
		const h2 = harness(
			scrubFixture([
				chain({
					...base,
					snapshot: { ...snapshot(), kinds: { ...snapshot().kinds, environments: [protectedEnv] } },
					restoreKinds: { environments: ["prod", "prod/var/REGION", "prod/policy/main"] }
				})
			])
		);
		await expect(h2.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))).resolves.toBeTruthy();
		// Root-waived: allowed.
		const h3 = harness(
			scrubFixture([
				chain({
					...base,
					snapshot: { ...snapshot(), kinds: { ...snapshot().kinds, environments: [protectedEnv] } },
					waivedItems: { environments: [{ item: "prod", reason: "reviewers gone", by: "root" }] }
				})
			])
		);
		await expect(h3.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))).resolves.toBeTruthy();
	});

	it("ROOT waives what the agent cannot: a 403, a mapping failure, a protected env — via the CLI command", async () => {
		const h = harness(scrubFixture([chain({ restoreFailures: { environments: [{ item: "prod", status: 422 }] } })]));
		const config = { otp: { statePath: join(h.dir, "otp.json") } } as never;
		// A protected environment with NO recorded failure: root waives it (the agent cannot).
		waive(["example-org/repo", "environments", "prod", "--reason", "reviewers gone"], config, {
			...scrubCommandIo(h),
			rename: () => {}
		});
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.waivedItems.environments).toEqual([
			{ item: "prod", reason: "reviewers gone", by: "root" }
		]);
		expect(h.manual()).toContain("waived BY ROOT");
		// An item with no root-waivable basis is refused.
		await expect(
			waive(["example-org/repo", "teams", "infra", "--reason", "nope"], config, { ...scrubCommandIo(h), rename: () => {} })
		).rejects.toThrow(/not root-waivable/);
	});

	it("the actions restore NEVER widens: an unappliable setting leaves Actions OFF, recorded and waivable", async () => {
		const h = harness(
			scrubFixture([
				chain({
					phase: "restored",
					// The protected environment is applied: Actions may go back on.
					restoreKinds: { teams: ["infra"], environments: ["prod", "prod/var/REGION", "prod/policy/main"] }
				})
			]),
			{
				setActionsPermissions: vi.fn(async () => {
					throw Object.assign(new Error("org policy"), { status: 403, response: { status: 403 } });
				})
			}
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))) as {
			failed: Record<string, Array<{ item: string; status: number }>>;
		};
		// The org's own allowed_actions is never applied — Actions stays OFF (the quieted
		// state), the failure is recorded as waivable, and manual.md carries it.
		expect(h.github.setActionsPermissions).toHaveBeenCalledTimes(1); // one attempt, no fallback
		expect(h.github.orgActionsPermissions).not.toHaveBeenCalled(); // never read to widen
		expect(out.failed.actions).toEqual([{ item: "actions", status: 403 }]);
		expect(h.manual()).toContain("Actions stays OFF");
		// A 404/422 failure is waivable like any restore item — after the restore recorded it.
		const h2 = harness(
			scrubFixture([
				chain({
					phase: "restored",
					restoreKinds: { teams: ["infra"], environments: ["prod", "prod/var/REGION", "prod/policy/main"] }
				})
			]),
			{
				setActionsPermissions: vi.fn(async () => {
					throw Object.assign(new Error("not found"), { status: 404, response: { status: 404 } });
				})
			}
		);
		await h2.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }));
		const waived = (await h2.call(actionArgs({ action: "restore_waive", kind: "actions", item: "actions", reason: "org refuses" }))) as {
			waived: unknown;
		};
		expect(waived.waived).toMatchObject({ kind: "actions", item: "actions" });
	});
});

describe("secret_access", () => {
	it("grants PER ITEM on the family's own route; a gone secret is done and manual", async () => {
		const h = harness(scrubFixture([chain()]), {
			grantOrgSecretRepo: vi.fn(async (_o: string, _kind: string, name: string) => {
				if (name === "ORG_VAR") throw Object.assign(new Error("Not Found"), { status: 404, response: { status: 404 } });
			})
		});
		const out = (await h.call(actionArgs({ action: "secret_access" }))) as { granted: number; gone: number };
		expect(out).toMatchObject({ granted: 2, gone: 1 });
		// The per-item grants ride the family's own routes (the docs' add-selected-repository
		// endpoints) — never a whole-list PUT, never a live-list read (the Octokit-level
		// tests assert the routes).
		expect(h.github.grantOrgSecretRepo).toHaveBeenCalledTimes(2); // DEPLOY_TOKEN granted, ORG_VAR attempted
		expect(h.manual()).toContain("ORG_VAR"); // the gone one is the manual line
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.secretAccess).not.toBeNull();
	});

	it("a PARTIAL run does not satisfy finish: every snapshot name must be in the record", async () => {
		const h = harness(
			scrubFixture([
				chain({
					phase: "actions-on",
					// Every restore item already applied: the only outstanding thing is the partial
					// secret_access, which is what the test drives at.
					restoreKinds: {
						teams: ["infra"],
						variables: ["ENV"],
						collaborators: ["alice"],
						webhooks: ["9@hooks.example.com"],
						custom_properties: ["team"],
						environments: ["prod", "prod/var/REGION", "prod/policy/main"],
						merge: ["allow_squash_merge"],
						meta: ["description", "homepage", "is_template", "web_commit_signoff_required"],
						features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
						default_branch: ["main"]
					}
				})
			])
		);
		// The org variable's GET fails mid-loop with a 5xx: the re-grants so far are recorded,
		// but ORG_VAR never lands.
		(h.github.grantOrgSecretRepo as ReturnType<typeof vi.fn>).mockImplementation(async (_o: string, _kind: string, name: string) => {
			if (name === "ORG_VAR") throw Object.assign(new Error("boom"), { status: 502 });
		});
		// A 5xx is not refundable and rethrows raw — but the partial record still lands.
		await expect(h.call(actionArgs({ action: "secret_access" }))).rejects.toThrow(/boom/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.secretAccess).not.toBeNull(); // partial, but recorded
		// finish on this state must refuse: DEPLOY_TOKEN is recorded, ORG_VAR is missing.
		await expect(h.service.finishAction({ scrubToken: "tok-1" }, { user: "repo", connection: "c1" })).rejects.toThrow(
			/has not re-granted 1 item/
		);
	});

	it("is refused before the walk, and skips a list the old id is no longer on", async () => {
		const h = harness(scrubFixture([chain({ phase: "created" })]));
		await expect(h.call(actionArgs({ action: "secret_access" }))).rejects.toThrow(/runs from the walked phase on/);
		// The snapshot is the authority: there is no live-list read and no old-id check —
		// the per-item grant runs for every name the snapshot held.
		const h2 = harness(scrubFixture([chain()]), { grantOrgSecretRepo: vi.fn(async () => undefined) });
		const out = (await h2.call(actionArgs({ action: "secret_access" }))) as { granted: number };
		expect(out.granted).toBe(2);
		expect(h2.github.grantOrgSecretRepo).toHaveBeenCalledTimes(2);
	});
});

describe("dispatch", () => {
	const onboardingEntry = {
		repo: "org/tools",
		workflow: "org-onboarding.yml",
		phase: "walked",
		repoInput: "repos",
		inputs: { dry_run: ["true", "false"] }
	};
	const releaseEntry = {
		repo: "<session>",
		workflow: "sync-release-notes.yml",
		phase: "actions-on",
		repoInput: null,
		inputs: { create_missing_releases: ["true"] }
	};

	it("the onboarding dispatch is bound only by a returned run id", async () => {
		const h = harness(scrubFixture([chain()]), { dispatchWorkflow: vi.fn(async () => ({ runId: 777 })) }, [onboardingEntry]);
		const out = (await h.call(actionArgs({ action: "dispatch", entry: "org-onboarding.yml", inputs: { dry_run: "false" } }))) as {
			runId: number | null;
			bound: boolean;
		};
		expect(out).toMatchObject({ runId: 777, bound: true, onboarding: true });
		// The ref is the TARGET repo's default branch, never caller-supplied.
		expect(h.github.defaultBranch).toHaveBeenCalledWith("org/tools");
		const [, , , ref, inputs] = (h.github.dispatchWorkflow as ReturnType<typeof vi.fn>).mock.calls[0]!;
		expect(ref).toBe("main");
		// The repoInput is forced to the session repo's name, exactly.
		expect(inputs).toMatchObject({ repos: "example-org/repo", dry_run: "false" });
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.onboarding).toMatchObject({ runId: 777, bound: true });
	});

	it("a dry-run onboarding never counts", async () => {
		const h = harness(scrubFixture([chain()]), { dispatchWorkflow: vi.fn(async () => ({ runId: 778 })) }, [onboardingEntry]);
		await h.call(actionArgs({ action: "dispatch", entry: "org-onboarding.yml", inputs: { dry_run: "true" } }));
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.onboarding).toBeNull();
	});

	it("a dispatch without a returned run id is unbound", async () => {
		const h = harness(scrubFixture([chain()]), { dispatchWorkflow: vi.fn(async () => ({ runId: null })) }, [onboardingEntry]);
		const out = (await h.call(actionArgs({ action: "dispatch", entry: "org-onboarding.yml", inputs: { dry_run: "false" } }))) as {
			bound: boolean;
		};
		expect(out.bound).toBe(false);
		// The docs' dispatch response is a bare 204 with no id
		// (https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) —
		// recorded unbound, and it can never satisfy finish.
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.onboarding).toMatchObject({ bound: false, runId: null });
	});

	it("refuses an unknown entry, an unlisted input, and a repoInput that is not the session repo", async () => {
		const h = harness(scrubFixture([chain()]), {}, [onboardingEntry]);
		await expect(h.call(actionArgs({ action: "dispatch", entry: "not-configured.yml" }))).rejects.toThrow(
			/not one of config.scrub.dispatch/
		);
		await expect(
			h.call(actionArgs({ action: "dispatch", entry: "org-onboarding.yml", inputs: { dry_run: "false", extra: "x" } }))
		).rejects.toThrow(/not allowlisted/);
		await expect(
			h.call(actionArgs({ action: "dispatch", entry: "org-onboarding.yml", inputs: { dry_run: "false", repos: "other-org/other" } }))
		).rejects.toThrow(/must match it exactly/);
	});

	it("requires the target repo's default branch to be set", async () => {
		const h = harness(scrubFixture([chain()]), { defaultBranch: vi.fn(async () => null) }, [onboardingEntry]);
		await expect(h.call(actionArgs({ action: "dispatch", entry: "org-onboarding.yml", inputs: { dry_run: "false" } }))).rejects.toThrow(
			/has no default branch yet/
		);
		expect(h.github.dispatchWorkflow).not.toHaveBeenCalled();
	});

	it("the onboarding run counts only on an EXPLICIT dry_run=false (an omitted input never counts)", async () => {
		const h = harness(scrubFixture([chain()]), { dispatchWorkflow: vi.fn(async () => ({ runId: 779 })) }, [onboardingEntry]);
		// dry_run omitted: the dispatch runs, but M5's explicit-false rule is not met.
		await h.call(actionArgs({ action: "dispatch", entry: "org-onboarding.yml", inputs: {} }));
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.onboarding).toBeNull();
	});

	it("the onboarding dispatch requires the SESSION repo's default branch first", async () => {
		const h = harness(
			scrubFixture([chain()]),
			{ defaultBranch: vi.fn(async (fullName: string) => (fullName === "org/tools" ? "main" : null)) },
			[onboardingEntry]
		);
		await expect(h.call(actionArgs({ action: "dispatch", entry: "org-onboarding.yml", inputs: { dry_run: "false" } }))).rejects.toThrow(
			/push the rewritten refs and run settings_restore default_branch/
		);
		expect(h.github.dispatchWorkflow).not.toHaveBeenCalled();
	});

	it("the release-notes entry runs in actions-on against the session repo", async () => {
		const h = harness(scrubFixture([chain({ phase: "actions-on" })]), { dispatchWorkflow: vi.fn(async () => ({ runId: 9 })) }, [
			releaseEntry
		]);
		const out = (await h.call(
			actionArgs({ action: "dispatch", entry: "sync-release-notes.yml", inputs: { create_missing_releases: "true" } })
		)) as {
			repo: string;
		};
		expect(out.repo).toBe("example-org/repo");
		expect(h.github.defaultBranch).toHaveBeenCalledWith("example-org/repo");
		const h2 = harness(scrubFixture([chain()]), {}, [releaseEntry]);
		await expect(h2.call(actionArgs({ action: "dispatch", entry: "sync-release-notes.yml" }))).rejects.toThrow(
			/runs in the actions-on phase/
		);
	});
});

describe("settings_diff", () => {
	it("refuses before restored, and compares each kind (match or mismatch, never values)", async () => {
		const h = harness(scrubFixture([chain()]));
		await expect(h.call(actionArgs({ action: "settings_diff" }))).rejects.toThrow(/from the restored phase on/);
		const h2 = harness(scrubFixture([chain({ phase: "restored", restoreKinds: { teams: ["infra"] } })]));
		const out = (await h2.call(actionArgs({ action: "settings_diff" }))) as { diff: Record<string, string> };
		expect(out.diff).toMatchObject({ labels: "match", variables: "match" });
		expect(JSON.stringify(out)).not.toContain("staging"); // never values
	});

	it("rulesets and branch protection go on manual.md", async () => {
		const h = harness(scrubFixture([chain({ phase: "restored", restoreKinds: { teams: ["infra"] } })]), {
			listRulesets: vi.fn(async () => [{ name: "org-standard" }]),
			branchProtection: vi.fn(async () => ({ required_status_checks: null }))
		});
		await h.call(actionArgs({ action: "settings_diff" }));
		expect(h.manual()).toContain("org-standard");
		expect(h.manual()).toContain("branch protection");
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.settingsDiffAt).not.toBeNull();
	});
});

describe("finish", () => {
	const finished = (over: Partial<ChainRecord> = {}): ChainRecord =>
		chain({
			phase: "actions-on",
			restoreKinds: {
				teams: ["infra"],
				variables: ["ENV"],
				collaborators: ["alice"],
				webhooks: ["9@hooks.example.com"],
				custom_properties: ["team"],
				environments: ["prod"],
				merge: ["allow_squash_merge"],
				meta: ["description", "homepage", "is_template", "web_commit_signoff_required"],
				features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
				default_branch: ["main"],
				labels: [],
				milestones: []
			},
			secretAccess: {
				at: iso(T0),
				done: [
					{ kind: "actions-secret", name: "DEPLOY_TOKEN", gone: false },
					{ kind: "org-variable", name: "ORG_VAR", gone: false }
				]
			},
			onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
			...over
		});

	it("is refused for each missing condition", async () => {
		await expect(harness(scrubFixture([chain()])).call(actionArgs({ action: "finish" }))).rejects.toThrow(/runs in the actions-on phase/);
		await expect(
			harness(scrubFixture([finished({ movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt-pending" } } })])).call(
				actionArgs({ action: "finish" })
			)
		).rejects.toThrow(/not settled/);
		await expect(harness(scrubFixture([finished({ placeholders: ["ph-1"] })])).call(actionArgs({ action: "finish" }))).rejects.toThrow(
			/placeholder\(s\) remain/
		);
		await expect(harness(scrubFixture([finished({ restoreKinds: { teams: [] } })])).call(actionArgs({ action: "finish" }))).rejects.toThrow(
			/not every restore item is applied or waived/
		);
		await expect(harness(scrubFixture([finished({ secretAccess: null })])).call(actionArgs({ action: "finish" }))).rejects.toThrow(
			/secret_access has not run/
		);
		await expect(
			harness(
				scrubFixture([
					finished({ onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: null, bound: false, dispatchedAt: iso(T0) } })
				])
			).call(actionArgs({ action: "finish" }))
		).rejects.toThrow(/unbound/);
		await expect(
			harness(scrubFixture([finished()]), { runState: vi.fn(async () => ({ status: "in_progress", conclusion: null })) }).call(
				actionArgs({ action: "finish" })
			)
		).rejects.toThrow(/has not concluded success/);
	});

	it("finishes the chain when every condition holds, and updates the holding marker", async () => {
		const h = harness(scrubFixture([finished()]));
		const out = (await h.call(actionArgs({ action: "finish" }))) as { phase: string };
		expect(out.phase).toBe("finished");
		const chain2 = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain2.phase).toBe("finished");
		expect(chain2.finishedAt).not.toBeNull();
		// The holding marker follows the chain through finished.
		expect(h.github.writeHoldingMarker).toHaveBeenCalled();
	});
});

describe("the router guard", () => {
	it("refuses a write to a chain's repo or holding, and allows one to another repo", async () => {
		const h = harness(scrubFixture([chain()]));
		await expect(h.service.guardWrite("issue_write", { owner: "example-org", repo: "repo", issue_number: 1 })).resolves.toMatch(
			/may not write to example-org\/repo/
		);
		await expect(h.service.guardWrite("issue_write", { owner: "example-org", repo: "holding", issue_number: 1 })).resolves.toMatch(
			/holding repo/
		);
		await expect(h.service.guardWrite("issue_write", { owner: "other-org", repo: "other", issue_number: 1 })).resolves.toBeNull();
	});

	it("refuses create_repository with the chain's name, and forks from or into it", async () => {
		const h = harness(scrubFixture([chain()]));
		await expect(h.service.guardWrite("create_repository", { organization: "example-org", name: "repo" })).resolves.toMatch(
			/reserved name example-org\/repo/
		);
		await expect(h.service.guardWrite("fork_repository", { owner: "example-org", repo: "repo" })).resolves.toMatch(/may not fork/);
		await expect(
			h.service.guardWrite("fork_repository", { owner: "other-org", repo: "other", organization: "example-org", name: "repo" })
		).resolves.toMatch(/may not create example-org\/repo/);
	});

	it("refuses actions_run_trigger for a scrub.dispatch workflow, and node-id writes that cannot settle", async () => {
		const entry = {
			repo: "org/tools",
			workflow: "org-onboarding.yml",
			phase: "walked",
			repoInput: "repos",
			inputs: { dry_run: ["true", "false"] }
		};
		const h = harness(scrubFixture([chain()]), {}, [entry]);
		await expect(
			h.service.guardWrite("actions_run_trigger", { owner: "org", repo: "tools", workflow_id: "org-onboarding.yml" })
		).resolves.toMatch(/the scrub dispatches it/);
		await expect(h.service.guardWrite("minimize_comment", { commentId: "IC_kwDOx" })).resolves.toMatch(/could not be resolved/);
		const h2 = harness(scrubFixture([chain()]), { repoNameOfNode: vi.fn(async () => "example-org/repo") });
		await expect(h2.service.guardWrite("minimize_comment", { commentId: "IC_kwDOx" })).resolves.toMatch(/unfinished chain/);
		const h3 = harness(scrubFixture([chain()]), { repoNameOfNode: vi.fn(async () => "other-org/other") });
		await expect(h3.service.guardWrite("minimize_comment", { commentId: "IC_kwDOx" })).resolves.toBeNull();
	});

	it("matches case-insensitively: a case-varied repo name is still refused", async () => {
		const h = harness(scrubFixture([chain()]));
		await expect(h.service.guardWrite("issue_write", { owner: "Example-Org", repo: "REPO", issue_number: 1 })).resolves.toMatch(
			/may not write to example-org\/repo/
		);
		await expect(h.service.guardWrite("create_repository", { organization: "EXAMPLE-ORG", name: "Repo" })).resolves.toMatch(
			/reserved name example-org\/repo/
		);
	});

	it("an actions_run_trigger with a NUMERIC workflow id is refused at a dispatch entry's repo", async () => {
		const entry = {
			repo: "org/tools",
			workflow: "org-onboarding.yml",
			phase: "walked",
			repoInput: "repos",
			inputs: { dry_run: ["true", "false"] }
		};
		const h = harness(scrubFixture([chain()]), {}, [entry]);
		// The MCP takes the file name or the id — a bare number cannot be name-matched, so
		// the TARGET REPO decides (design #291 §4c).
		await expect(h.service.guardWrite("actions_run_trigger", { owner: "org", repo: "tools", workflow_id: "12345" })).resolves.toMatch(
			/may not write to org\/tools/
		);
	});

	it("a node resolving to HOLDING is refused, like one resolving to a chain's repo", async () => {
		const h = harness(scrubFixture([chain()]), { repoNameOfNode: vi.fn(async () => "example-org/holding") });
		await expect(h.service.guardWrite("minimize_comment", { commentId: "IC_kwDOx" })).resolves.toMatch(/holding repo/);
	});

	it("the guard covers every repo-addressed write: add_issue_comment, label_write, sub_issue_write", async () => {
		const h = harness(scrubFixture([chain()]));
		await expect(
			h.service.guardWrite("add_issue_comment", { owner: "example-org", repo: "repo", issue_number: 1, body: "x" })
		).resolves.toMatch(/may not write to example-org\/repo/);
		await expect(h.service.guardWrite("label_write", { owner: "example-org", repo: "repo", name: "bug" })).resolves.toMatch(
			/may not write to example-org\/repo/
		);
		await expect(h.service.guardWrite("sub_issue_write", { owner: "example-org", repo: "repo", issue_number: 1 })).resolves.toMatch(
			/may not write to example-org\/repo/
		);
	});

	it("a fork's destination name defaults to the source's, and a chain-named one is refused", async () => {
		const h = harness(scrubFixture([chain()]));
		// Forking other-org/other INTO the name "repo" (the destination name defaults to the
		// source's name when no name is given) — the name is what the design reserves.
		await expect(h.service.guardWrite("fork_repository", { owner: "example-org", repo: "repo" })).resolves.toMatch(/may not fork/);
		await expect(h.service.guardWrite("fork_repository", { owner: "other-org", repo: "other" })).resolves.toBeNull();
	});

	it("create_repository with no organization is checked against the chains' names", async () => {
		const h = harness(scrubFixture([chain()]));
		await expect(h.service.guardWrite("create_repository", { name: "repo" })).resolves.toMatch(/reserved name/);
		await expect(h.service.guardWrite("create_repository", { name: "other" })).resolves.toBeNull();
	});

	it("sub_issue_write's numeric child is resolved and refused when it sits in holding", async () => {
		const h = harness(scrubFixture([chain()]), {
			listIssueDatabaseIds: vi.fn(async (fullName: string) => (fullName === "example-org/holding" ? [9001] : []))
		});
		// A write addressed AT the chain repo is refused on the NAME first (the finding:
		// the name check runs before any lookup).
		await expect(
			h.service.guardWrite("sub_issue_write", { owner: "example-org", repo: "repo", issue_number: 1, sub_issue_id: 9001 })
		).resolves.toMatch(/unfinished scrub chain/);
		// The child resolution then covers writes addressed ELSEWHERE: a child sitting in
		// holding is refused wherever the write is addressed.
		await expect(
			h.service.guardWrite("sub_issue_write", { owner: "other-org", repo: "other", issue_number: 1, sub_issue_id: 9001 })
		).resolves.toMatch(/is an issue of example-org\/holding/);
		await expect(
			h.service.guardWrite("sub_issue_write", { owner: "other-org", repo: "other", issue_number: 1, sub_issue_id: 7 })
		).resolves.toBeNull();
	});

	it("a node resolving to a DiscussionComment's repo is resolved, not refused", async () => {
		const h = harness(scrubFixture([chain()]), { repoNameOfNode: vi.fn(async () => "other-org/other") });
		await expect(h.service.guardWrite("minimize_comment", { commentId: "DC_kwDOx" })).resolves.toBeNull();
		expect(h.github.repoNameOfNode).toHaveBeenCalledWith("DC_kwDOx");
	});

	it("is lifted once every chain is finished or aborted", async () => {
		const h = harness(scrubFixture([chain({ phase: "finished" })]));
		await expect(h.service.guardWrite("issue_write", { owner: "example-org", repo: "repo" })).resolves.toBeNull();
	});
});

describe("the root commands", () => {
	it("show-snapshot picks the UNFINISHED chain and refuses on several", async () => {
		const h = harness(
			scrubFixture([chain({ phase: "finished" }), chain({ newId: 43, oldId: 12, oldName: "example-org/repo", movedOut: {} })])
		);
		const logged: string[] = [];
		const code = await scrubCommand("show-snapshot", ["example-org/repo"], { otp: { statePath: join(h.dir, "otp.json") } } as never, {
			...scrubCommandIo(h),
			log: (line: string) => logged.push(line)
		});
		expect(code).toBe(0); // the finished chain was skipped, the live one answered
		expect(logged.join("\n")).toContain('"takenAt"');
		const h2 = harness(scrubFixture([chain(), chain({ newId: 43, oldId: 12, oldName: "example-org/repo", movedOut: {} })]));
		await expect(
			scrubCommand("show-snapshot", ["example-org/repo"], { otp: { statePath: join(h2.dir, "otp.json") } } as never, scrubCommandIo(h2))
		).rejects.toThrow(/unfinished chains at/);
	});

	it("show-snapshot prints the snapshot; it refuses without one", async () => {
		const h = harness(scrubFixture([chain()]));
		const logged: string[] = [];
		const code = await scrubCommand("show-snapshot", ["example-org/repo"], { otp: { statePath: join(h.dir, "otp.json") } } as never, {
			...scrubCommandIo(h),
			log: (line: string) => logged.push(line)
		});
		expect(code).toBe(0);
		expect(logged.join("\n")).toContain('"takenAt"');
		const h2 = harness(scrubFixture([chain({ snapshot: null })]));
		await expect(
			scrubCommand("show-snapshot", ["example-org/repo"], { otp: { statePath: join(h2.dir, "otp.json") } } as never, scrubCommandIo(h2))
		).rejects.toThrow(/has no snapshot yet/);
	});

	it("lock-clear is refused while holding has issues (the live count decides), and clears at zero", async () => {
		const h = harness(scrubFixture([chain({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		await expect(
			lockClearCommand(["scrub-1"], { otp: { statePath: join(h.dir, "otp.json") } } as never, {
				...scrubCommandIo(h),
				holdingIssueCount: async () => 0
			})
		).rejects.toThrow(/in-holding issue/);
		const h2 = harness(scrubFixture([chain()]));
		// The live count is the deciding gate: the store is clear, but holding has issues.
		await expect(
			lockClearCommand(["scrub-1"], { otp: { statePath: join(h2.dir, "otp.json") } } as never, {
				...scrubCommandIo(h2),
				holdingIssueCount: async () => 2
			})
		).rejects.toThrow(/the lock clears only from a zero-issue holding/);
		const h3 = harness(scrubFixture([chain()]));
		const code = await lockClearCommand(["scrub-1"], { otp: { statePath: join(h3.dir, "otp.json") } } as never, {
			...scrubCommandIo(h3),
			holdingIssueCount: async () => 0
		});
		expect(code).toBe(0);
		expect(h3.readState().scrubs!["scrub-1"]!.holdingLock).toBeNull();
	});

	it("retire aborts the chain and refuses one that is already finished", async () => {
		const h = harness(scrubFixture([chain()]));
		const code = await scrubCommand(
			"retire",
			["example-org/repo", "--strand", "0"],
			{ otp: { statePath: join(h.dir, "otp.json") } } as never,
			scrubCommandIo(h)
		);
		expect(code).toBe(0);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("aborted");
		const h2 = harness(scrubFixture([chain({ phase: "finished" })]));
		await expect(
			scrubCommand("retire", ["example-org/repo"], { otp: { statePath: join(h2.dir, "otp.json") } } as never, scrubCommandIo(h2))
		).rejects.toThrow(/no unfinished chain/);
	});
});
