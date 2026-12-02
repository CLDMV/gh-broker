/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-restore.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796208000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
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
import { scrubCommand } from "../src/cli/scrub.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { type ChainRecord, type ChainSnapshot, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { Caller } from "../src/types.ts";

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
		environments: [{ name: "prod", detail: { wait_timer: 0 }, variables: { total_count: 0, variables: [] }, secretCount: 0 }],
		webhooks: [{ id: 9, config: { url: "https://hooks.example.com/x", content_type: "form" }, events: ["push"] }],
		collaborators: [{ login: "alice", role_name: "push" }],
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
		identityById: vi.fn(async () => undefined),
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
		repoFacts: vi.fn(async () => ({ id: 42, fullName: "example-org/repo", private: true, createdAt: iso(T0), hasDiscussions: false })),
		dependabotEnabled: vi.fn(async () => ({ securityUpdates: false, alerts: false })),
		actionsEnabled: vi.fn(async () => false),
		quietRepo: vi.fn(async () => undefined),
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
		createWebhook: vi.fn(async () => undefined),
		addCollaborator: vi.fn(async () => undefined),
		addTeam: vi.fn(async () => undefined),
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

function harness(seedState: ScrubState | undefined = scrubFixture([chain()]), gh: Partial<ScrubGithub> = {}, dispatch: unknown[] = []) {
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
			dispatch: dispatch as never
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
	readArchive: (path: string) => readFileSync(path, "utf8")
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
		expect(out.restored.webhooks).toEqual(["https://hooks.example.com/x"]);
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
					throw Object.assign(new Error("Not Found"), { status: 404 });
				})
			}
		);
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["teams"] }))) as {
			failed: Record<string, Array<{ item: string; status: number }>>;
		};
		expect(out.failed.teams).toEqual([{ item: "infra", status: 404 }]);
		expect(h.github.addCollaborator).not.toHaveBeenCalled(); // the kind stops at its items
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
						webhooks: ["https://hooks.example.com/x"],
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

	it("settings_restore actions is refused in walked and moves restored to actions-on", async () => {
		const h = harness(scrubFixture([chain()]));
		await expect(h.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))).rejects.toThrow(/once the chain is restored/);
		const h2 = harness(scrubFixture([chain({ phase: "restored", restoreKinds: { teams: ["infra"] } })]));
		const out = (await h2.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))) as { phase: string };
		expect(out.phase).toBe("actions-on");
		// The snapshot's permissions go back (PATCH /repos/{owner}/{repo}/actions/permissions).
		expect(h2.github.setActionsPermissions).toHaveBeenCalledWith("example-org/repo", { enabled: true, allowed_actions: "all" });
	});

	it("an org policy that refuses the snapshot's permissions applies the org-allowed setting and lists it", async () => {
		const h = harness(scrubFixture([chain({ phase: "restored", restoreKinds: { teams: ["infra"] } })]), {
			setActionsPermissions: vi
				.fn(async () => {
					throw Object.assign(new Error("org policy"), { status: 403 });
				})
				.mockRejectedValueOnce(Object.assign(new Error("org policy"), { status: 403 }))
				.mockResolvedValueOnce(undefined)
		});
		const out = (await h.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }))) as { phase: string };
		expect(out.phase).toBe("actions-on");
		// The org's allowed_actions went on instead of the snapshot's.
		expect(h.github.setActionsPermissions).toHaveBeenLastCalledWith("example-org/repo", { enabled: true, allowed_actions: "selected" });
		expect(h.manual()).toContain("refused by the org policy");
	});
});

describe("secret_access", () => {
	it("adds the new id to the org lists the old id was on; a gone secret is done and manual", async () => {
		const h = harness(scrubFixture([chain()]), {
			orgSecretRepoIds: vi.fn(async (_o: string, kind: string, name: string) =>
				name === "ORG_VAR"
					? (() => {
							throw Object.assign(new Error("Not Found"), { status: 404 });
						})()
					: [11]
			)
		});
		const out = (await h.call(actionArgs({ action: "secret_access" }))) as { granted: number; gone: number };
		expect(out).toMatchObject({ granted: 2, gone: 1 });
		// The PUT carries the old id OUT and the new id in
		// (https://docs.github.com/en/rest/actions/secrets#set-selected-repositories-for-an-organization-secret).
		expect(h.github.setOrgSecretRepoIds).toHaveBeenCalledWith("example-org", "actions/secrets", "DEPLOY_TOKEN", [42]);
		expect(h.github.setOrgSecretRepoIds).toHaveBeenCalledTimes(1); // ORG_VAR is the gone one: no PUT
		expect(h.manual()).toContain("ORG_VAR"); // the gone one is the manual line
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.secretAccess).not.toBeNull();
	});

	it("is refused before the walk, and skips a list the old id is no longer on", async () => {
		const h = harness(scrubFixture([chain({ phase: "created" })]));
		await expect(h.call(actionArgs({ action: "secret_access" }))).rejects.toThrow(/runs from the walked phase on/);
		const h2 = harness(scrubFixture([chain()]), { orgSecretRepoIds: vi.fn(async () => [99]) });
		const out = (await h2.call(actionArgs({ action: "secret_access" }))) as { granted: number };
		expect(out.granted).toBe(2); // recorded done, nothing to re-grant
		expect(h2.github.setOrgSecretRepoIds).not.toHaveBeenCalled();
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
				webhooks: ["https://hooks.example.com/x"],
				custom_properties: ["team"],
				environments: ["prod"],
				merge: ["allow_squash_merge"],
				meta: ["description", "homepage", "is_template", "web_commit_signoff_required"],
				features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
				default_branch: ["main"],
				labels: [],
				milestones: []
			},
			secretAccess: { at: iso(T0), done: [{ kind: "actions-secret", name: "DEPLOY_TOKEN", gone: false }] },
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

	it("is lifted once every chain is finished or aborted", async () => {
		const h = harness(scrubFixture([chain({ phase: "finished" })]));
		await expect(h.service.guardWrite("issue_write", { owner: "example-org", repo: "repo" })).resolves.toBeNull();
	});
});

describe("the root commands", () => {
	it("show-snapshot prints the snapshot; it refuses without one", () => {
		const h = harness(scrubFixture([chain()]));
		const logged: string[] = [];
		const code = scrubCommand("show-snapshot", ["example-org/repo"], { otp: { statePath: join(h.dir, "otp.json") } } as never, {
			...scrubCommandIo(h),
			log: (line: string) => logged.push(line)
		});
		expect(code).toBe(0);
		expect(logged.join("\n")).toContain('"takenAt"');
		const h2 = harness(scrubFixture([chain({ snapshot: null })]));
		expect(() =>
			scrubCommand("show-snapshot", ["example-org/repo"], { otp: { statePath: join(h2.dir, "otp.json") } } as never, scrubCommandIo(h2))
		).toThrow(/has no snapshot yet/);
	});

	it("lock-clear is refused while the store records in-holding issues, and clears when there are none", () => {
		const h = harness(scrubFixture([chain({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]));
		expect(() =>
			scrubCommand("lock-clear", ["scrub-1"], { otp: { statePath: join(h.dir, "otp.json") } } as never, scrubCommandIo(h))
		).toThrow(/holding still has issue/);
		const h2 = harness(scrubFixture([chain()]));
		const code = scrubCommand("lock-clear", ["scrub-1"], { otp: { statePath: join(h2.dir, "otp.json") } } as never, scrubCommandIo(h2));
		expect(code).toBe(0);
		expect(h2.readState().scrubs!["scrub-1"]!.holdingLock).toBeNull();
	});

	it("retire aborts the chain and refuses one that is already finished", () => {
		const h = harness(scrubFixture([chain()]));
		const code = scrubCommand("retire", ["example-org/repo"], { otp: { statePath: join(h.dir, "otp.json") } } as never, scrubCommandIo(h));
		expect(code).toBe(0);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("aborted");
		const h2 = harness(scrubFixture([chain({ phase: "finished" })]));
		expect(() =>
			scrubCommand("retire", ["example-org/repo"], { otp: { statePath: join(h2.dir, "otp.json") } } as never, scrubCommandIo(h2))
		).toThrow(/no unfinished chain/);
	});
});
