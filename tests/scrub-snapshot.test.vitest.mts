/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-snapshot.test.vitest.mts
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
 * The snapshot read (design #291 §4b, "Snapshot kinds"): every kind lands, the per-issue
 * lock and pin state is read issue by issue (PRs excluded), the org secret-access lists
 * select by repo id, an org-owned repo only — and any failed or over-cap read throws, so
 * the caller records the snapshot only when every read succeeded.
 */

import { describe, it, expect, vi } from "vitest";

import { readSnapshot } from "../src/core/verbs/scrub/snapshot.ts";
import { responseFixture } from "./helpers/openapi-fixtures.mts";

/** A fake Octokit answering by route; a function answer receives the params. */
const octokit = (routes: Record<string, unknown>): any => ({
	request: vi.fn(async (route: string, params: Record<string, unknown> = {}) => {
		const answer = routes[route];
		if (answer === undefined) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
		if (answer instanceof Error) throw answer;
		return { data: typeof answer === "function" ? (answer as (p: Record<string, unknown>) => unknown)(params) : answer };
	})
});

const REPO = {
	id: 11,
	owner: { type: "Organization" },
	name: "repo",
	full_name: "example-org/repo",
	description: "the repo",
	homepage: "https://example.com",
	private: true,
	visibility: "private",
	default_branch: "main",
	has_issues: true,
	has_wiki: true,
	has_projects: false,
	has_discussions: false,
	is_template: false,
	allow_squash_merge: true,
	allow_merge_commit: false,
	delete_branch_on_merge: true,
	security_and_analysis: { secret_scanning: { status: "enabled" } }
};

const BASE: Record<string, unknown> = {
	"GET /repos/{owner}/{repo}": REPO,
	"GET /repos/{owner}/{repo}/labels": [],
	"GET /repos/{owner}/{repo}/milestones": [],
	"GET /repos/{owner}/{repo}/hooks": [],
	"GET /repos/{owner}/{repo}/collaborators": [],
	"GET /repos/{owner}/{repo}/teams": [],
	"GET /repos/{owner}/{repo}/properties/values": [{ property_name: "team", value: "core" }],
	"GET /repos/{owner}/{repo}/actions/variables": { total_count: 1, variables: [{ name: "V", value: "secret-value" }] },
	"GET /repos/{owner}/{repo}/environments": { environments: [{ name: "prod" }] },
	// The env detail is the docs' GET shape (the spec's own example: the wait_timer rule
	// carries wait_timer in MINUTES): https://docs.github.com/en/rest/deployments/environments#get-an-environment
	"GET /repos/{owner}/{repo}/environments/{environment_name}": responseFixture(
		"/repos/{owner}/{repo}/environments/{environment_name}",
		"get"
	),
	"GET /repos/{owner}/{repo}/environments/{environment_name}/variables": { total_count: 0, variables: [] },
	"GET /repos/{owner}/{repo}/environments/{environment_name}/secrets": { total_count: 2 },
	"GET /repos/{owner}/{repo}/actions/permissions": { enabled: true, allowed_actions: "selected" },
	"GET /repos/{owner}/{repo}/actions/permissions/selected-actions": { github_owned_allowed: true },
	// The issue objects carry the lock state (there is no GET for an issue's lock).
	"GET /repos/{owner}/{repo}/issues": [
		{ number: 1, locked: true, active_lock_reason: "off-topic" },
		{ number: 2, pull_request: { url: "x" } },
		{ number: 3, locked: false, active_lock_reason: null }
	],
	"POST /graphql": {
		data: { repository: { pinnedIssues: { nodes: [{ issue: { number: 3 } }] } } }
	},
	"GET /orgs/{org}/actions/secrets": { secrets: [{ name: "ORG_SECRET" }] },
	"GET /orgs/{org}/actions/secrets/{secret_name}": { visibility: "selected", selected_repositories: { repositories: [{ id: 11 }] } },
	// The selected-repos walk reads the typed per-secret repositories route now (the
	// detail's inline list is only a first page):
	// https://docs.github.com/en/rest/actions/secrets#list-selected-repositories-for-an-organization-secret
	"GET /orgs/{org}/actions/secrets/{secret_name}/repositories": { total_count: 1, repositories: [{ id: 11 }] },
	"GET /orgs/{org}/dependabot/secrets/{secret_name}/repositories": { total_count: 0, repositories: [] },
	"GET /orgs/{org}/dependabot/secrets": { secrets: [] },
	// The org-variables family: the real routes (only /orgs/{org}/actions/variables…
	// exists) and the docs' detail shape with visibility REQUIRED:
	// https://docs.github.com/en/rest/actions/variables#get-an-organization-variable
	"GET /orgs/{org}/actions/variables": { variables: [{ name: "ORG_VAR" }, { name: "PRIVATE_VAR" }] },
	"GET /orgs/{org}/actions/variables/{name}": (params: Record<string, unknown>) =>
		String(params.name) === "ORG_VAR"
			? {
					name: "ORG_VAR",
					value: "org-value",
					visibility: "selected",
					created_at: "2026-01-01T00:00:00Z",
					updated_at: "2026-01-01T00:00:00Z",
					selected_repositories_url: "/orgs/example-org/actions/variables/ORG_VAR/repositories"
				}
			: {
					name: "PRIVATE_VAR",
					value: "private-value",
					visibility: "private",
					created_at: "2026-01-01T00:00:00Z",
					updated_at: "2026-01-01T00:00:00Z"
				},
	// The selected variable's repositories route carries the snapshot's repo (id 11).
	"GET /orgs/{org}/actions/variables/{name}/repositories": (params: Record<string, unknown>) =>
		String(params.name) === "ORG_VAR" ? { total_count: 1, repositories: [{ id: 11 }] } : { total_count: 0, repositories: [] }
};

describe("the snapshot read", () => {
	it("reads every kind, splitting the repo GET into meta, features, merge and the branch", async () => {
		const ok = octokit(BASE);
		const snap = await readSnapshot(ok, "example-org", "repo", 11);
		expect(snap.kinds.meta).toMatchObject({ description: "the repo", homepage: "https://example.com", private: true });
		expect(snap.kinds.features).toEqual({ has_issues: true, has_wiki: true, has_projects: false, has_discussions: false });
		expect(snap.kinds.default_branch).toBe("main");
		expect(snap.kinds.merge).toMatchObject({
			allow_squash_merge: true,
			allow_merge_commit: false,
			security_and_analysis: { secret_scanning: { status: "enabled" } }
		});
		expect(snap.kinds.custom_properties).toEqual([{ property_name: "team", value: "core" }]);
		// Variables keep their values in the snapshot (the store holds them; the audit never sees them).
		expect(snap.kinds.variables).toEqual({ total_count: 1, variables: [{ name: "V", value: "secret-value" }] });
		expect(snap.kinds.actions).toEqual({
			permissions: { enabled: true, allowed_actions: "selected" },
			selected_actions: { github_owned_allowed: true }
		});
	});

	it("reads the per-issue lock and pin state from the issue objects, PRs excluded", async () => {
		const snap = await readSnapshot(octokit(BASE), "example-org", "repo", 11);
		expect(snap.issueState).toEqual({
			"1": { locked: true, pinned: false, activeLockReason: "off-topic" },
			"3": { locked: false, pinned: true, activeLockReason: null }
		});
	});

	it("paginates a full first page of labels", async () => {
		const routes: Record<string, unknown> = { ...BASE };
		const full = Array.from({ length: 100 }, (_, i) => ({ name: `l${i}` }));
		routes["GET /repos/{owner}/{repo}/labels"] = (params: Record<string, unknown>) =>
			Number(params.page ?? 1) === 1 ? full : [{ name: "last" }];
		const snap = await readSnapshot(octokit(routes), "example-org", "repo", 11);
		expect((snap.kinds.labels as unknown[]).map((l) => (l as { name: string }).name)).toEqual([...full.map((l) => l.name), "last"]);
	});

	it("selects the org secret-access lists by repo id, for an org-owned repo only", async () => {
		const snap = await readSnapshot(octokit(BASE), "example-org", "repo", 11);
		expect(snap.orgSecretAccess).toEqual({ actions: ["ORG_SECRET"], dependabot: [], variables: ["ORG_VAR"] });
		// A different repo id selects nothing — and a non-selected variable is never
		// recorded (the detail's visibility gate runs for every family).
		const other = await readSnapshot(octokit(BASE), "example-org", "repo", 12);
		expect(other.orgSecretAccess).toEqual({ actions: [], dependabot: [], variables: [] });
		// A user-owned repo has no org lists at all.
		const userRoutes: Record<string, unknown> = { ...BASE, "GET /repos/{owner}/{repo}": { ...REPO, owner: { type: "User" } } };
		const userSnap = await readSnapshot(octokit(userRoutes), "example-org", "repo", 11);
		expect(userSnap.orgSecretAccess).toEqual({ actions: [], dependabot: [], variables: [] });
	});

	it("paginates an environment's variables past 100", async () => {
		const routes: Record<string, unknown> = { ...BASE };
		const full = Array.from({ length: 100 }, (_, i) => ({ name: `V${i}`, value: "x" }));
		routes["GET /repos/{owner}/{repo}/environments/{environment_name}/variables"] = (params: Record<string, unknown>) =>
			Number(params.page ?? 1) === 1
				? { total_count: 101, variables: full }
				: { total_count: 101, variables: [{ name: "V100", value: "y" }] };
		const snap = await readSnapshot(octokit(routes), "example-org", "repo", 11);
		const env = snap.kinds.environments[0] as { variables: { total_count: number } };
		expect(env.variables.total_count).toBe(101);
	});

	it("reads an environment's deployment branch policies when the policy is custom", async () => {
		const routes: Record<string, unknown> = { ...BASE };
		routes["GET /repos/{owner}/{repo}/environments/{environment_name}"] = {
			protection_rules: [],
			deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }
		};
		routes["GET /repos/{owner}/{repo}/environments/{environment_name}/deployment-branch-policies"] = {
			total_count: 1,
			branch_policies: [{ name: "main" }]
		};
		const snap = await readSnapshot(octokit(routes), "example-org", "repo", 11);
		const env = snap.kinds.environments[0] as { branchPolicies?: { total_count: number; branch_policies: unknown[] } };
		expect(env.branchPolicies).toEqual({ total_count: 1, branch_policies: [{ name: "main" }] });
		// A protected-branches policy reads no list.
		const routes2: Record<string, unknown> = { ...BASE };
		routes2["GET /repos/{owner}/{repo}/environments/{environment_name}"] = {
			deployment_branch_policy: { protected_branches: true, custom_branch_policies: false }
		};
		const snap2 = await readSnapshot(octokit(routes2), "example-org", "repo", 11);
		expect((snap2.kinds.environments[0] as Record<string, unknown>).branchPolicies).toBeUndefined();
	});

	it("throws on any failed read, so the caller records nothing", async () => {
		const broken = octokit({ ...BASE, "GET /repos/{owner}/{repo}/labels": Object.assign(new Error("boom"), { status: 500 }) });
		await expect(readSnapshot(broken, "example-org", "repo", 11)).rejects.toThrow("boom");
	});

	it("walks the issue list past the old 5,000-issue cap — a large repo is in scope", async () => {
		const routes: Record<string, unknown> = { ...BASE };
		let pages = 0;
		routes["GET /repos/{owner}/{repo}/issues"] = (params: Record<string, unknown>) => {
			pages++;
			const page = Number(params.page ?? 1);
			if (page <= 51) return Array.from({ length: 100 }, (_, i) => ({ number: page * 100 - i, locked: false })); // 51 full pages
			return [{ number: 5101, locked: false }]; // the short page ends the walk: 5,101 issues
		};
		const snap = await readSnapshot(octokit(routes), "example-org", "repo", 11);
		expect(Object.keys(snap.issueState)).toHaveLength(5101);
		expect(snap.issueState["1"]).toEqual({ locked: false, pinned: false, activeLockReason: null });
		expect(pages).toBe(104); // 51 full pages plus the short one, read twice
	});

	it("an active_lock_reason outside GitHub's own values reads as null (round-3 item 5)", async () => {
		const routes: Record<string, unknown> = {
			...BASE,
			"GET /repos/{owner}/{repo}/issues": [
				{ number: 1, locked: true, active_lock_reason: "off-topic" }, // a real value: kept
				{ number: 2, locked: true, active_lock_reason: "because" } // a foreign string: null
			]
		};
		const snap = await readSnapshot(octokit(routes), "example-org", "repo", 11);
		expect(snap.issueState["1"]).toEqual({ locked: true, pinned: false, activeLockReason: "off-topic" });
		expect(snap.issueState["2"]).toEqual({ locked: true, pinned: false, activeLockReason: null });
	});

	it("a MISSING pinnedIssues is a failed read too (a throw, never an all-unpinned snapshot)", async () => {
		const routes: Record<string, unknown> = { ...BASE };
		routes["POST /graphql"] = { data: { repository: {} } }; // no pinnedIssues field at all
		await expect(readSnapshot(octokit(routes), "example-org", "repo", 11)).rejects.toThrow(/no pinnedIssues/);
	});

	it("a failed pinned-issues query is a failed read, not an all-unpinned snapshot", async () => {
		const routes: Record<string, unknown> = { ...BASE };
		routes["POST /graphql"] = { data: { errors: [{ message: "bad pinned query" }] } };
		await expect(readSnapshot(octokit(routes), "example-org", "repo", 11)).rejects.toThrow(/pinned-issues query failed/);
	});

	it("paginates the secret's selected-repositories route fully (the inline list is only a first page)", async () => {
		const routes: Record<string, unknown> = { ...BASE };
		routes["GET /orgs/{org}/actions/secrets/{secret_name}"] = { visibility: "selected" };
		// The repo id sits on the SECOND page: a first-page-only read would miss it.
		routes["GET /orgs/{org}/actions/secrets/{secret_name}/repositories"] = (params: Record<string, unknown>) =>
			Number(params.page ?? 1) === 1
				? { total_count: 101, repositories: Array.from({ length: 100 }, (_, i) => ({ id: 1000 + i })) }
				: { total_count: 101, repositories: [{ id: 11 }] };
		const snap = await readSnapshot(octokit(routes), "example-org", "repo", 11);
		expect(snap.orgSecretAccess.actions).toEqual(["ORG_SECRET"]);
	});
});
