/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-rest-routes.test.vitest.mts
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
 * Octokit-level tests for the slice-5 REST routes (the review's structural fix): the
 * seam is driven against a RECORDING Octokit, each test asserts the method, the path
 * and the body actually sent, and parses a response copied from the docs' example.
 * The service-level stubs stay, but they no longer count as seam coverage.
 */

import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scrubGithub } from "../src/scrub/github.ts";

/** The spec's paths object, read without a require(): @octokit/openapi's generated
 * deref file is JSON, and the paths live at its top level. */
const specPaths = JSON.parse(
	readFileSync(join(process.cwd(), "node_modules", "@octokit", "openapi", "generated", "api.github.com.deref.json"), "utf8")
).paths as Record<string, unknown>;

type Sent = { route: string; params: Record<string, unknown> };

/** An Octokit whose request records every call and answers with the given data. */
const recordingOctokit = (data: unknown, status = 200): { octokit: () => never; sent: Sent[] } => {
	const sent: Sent[] = [];
	const octokit = {
		request: vi.fn(async (route: string, params: Record<string, unknown>) => {
			// The abort signal rides ONLY in Octokit's own `request` option — never a
			// top-level `signal` key smeared across the endpoint's params (the review's A2).
			if ("signal" in params) throw new Error(`a top-level signal leaked into ${route}'s params`);
			sent.push({ route, params });
			if (data instanceof Error) throw data; // error cases throw, like Octokit's own client
			return { data, status, headers: {}, url: "" };
		})
	};
	return { octokit: (() => octokit) as never, sent };
};

const gh = (data: unknown, status = 200): { gh: ReturnType<typeof scrubGithub>; sent: Sent[] } => {
	const rec = recordingOctokit(data, status);
	return { gh: scrubGithub(rec.octokit, "example-org/holding", { timeoutMs: 1000 }), sent: rec.sent };
};

describe("the slice-5 REST routes, at the Octokit level", () => {
	it("settings_restore default_branch PATCHes the repo with default_branch", async () => {
		const { gh: g, sent } = gh({});
		await g.setDefaultBranch("example-org/repo", "main");
		expect(sent[0]).toMatchObject({
			route: "PATCH /repos/{owner}/{repo}",
			params: { owner: "example-org", repo: "repo", default_branch: "main" }
		});
	});

	it("the env create is a PUT carrying only the endpoint's body fields", async () => {
		const { gh: g, sent } = gh({});
		await g.createEnvironment("example-org/repo", "prod", {
			wait_timer: 30,
			prevent_self_review: true,
			reviewers: [{ type: "User", id: 5 }],
			deployment_branch_policy: { protected_branches: true, custom_branch_policies: false }
		});
		// The docs' "Create or update an environment":
		// https://docs.github.com/en/rest/deployments/environments#create-or-update-an-environment
		expect(sent[0]).toMatchObject({
			route: "PUT /repos/{owner}/{repo}/environments/{environment_name}",
			params: {
				owner: "example-org",
				repo: "repo",
				environment_name: "prod",
				wait_timer: 30,
				prevent_self_review: true,
				reviewers: [{ type: "User", id: 5 }],
				deployment_branch_policy: { protected_branches: true, custom_branch_policies: false }
			}
		});
	});

	it("the env variable create POSTs to the environment's variables", async () => {
		const { gh: g, sent } = gh({});
		await g.createEnvironmentVariable("example-org/repo", "prod", { name: "REGION", value: "eu" });
		expect(sent[0]).toMatchObject({
			route: "POST /repos/{owner}/{repo}/environments/{environment_name}/variables",
			params: { owner: "example-org", repo: "repo", environment_name: "prod", name: "REGION", value: "eu" }
		});
	});

	it("the deployment branch policy create POSTs the name AND the type", async () => {
		const { gh: g, sent } = gh({});
		await g.createDeploymentBranchPolicy("example-org/repo", "prod", { name: "release/*", type: "branch" });
		// The docs' create body carries the name and whether it targets a branch or a tag:
		// https://docs.github.com/en/rest/deployments/branch-policies#create-a-deployment-branch-policy
		expect(sent[0]).toMatchObject({
			route: "POST /repos/{owner}/{repo}/environments/{environment_name}/deployment-branch-policies",
			params: { owner: "example-org", repo: "repo", environment_name: "prod", name: "release/*", type: "branch" }
		});
	});

	it("the Actions permissions PUT carries enabled and allowed_actions", async () => {
		const { gh: g, sent } = gh({});
		await g.setActionsPermissions("example-org/repo", { enabled: true, allowed_actions: "selected" });
		// https://docs.github.com/en/rest/actions/permissions#set-github-actions-permissions-for-a-repository
		expect(sent[0]).toMatchObject({
			route: "PUT /repos/{owner}/{repo}/actions/permissions",
			params: { owner: "example-org", repo: "repo", enabled: true, allowed_actions: "selected" }
		});
	});

	it("the selected-actions PUT carries the docs' body fields, parsed from the docs' response", async () => {
		// The docs' GET response example for the selected-actions read:
		// { "github_owned_allowed": true, "verified_allowed": false, "patterns_allowed": ["actions/*"] }
		const { gh: g, sent } = gh({});
		await g.setSelectedActions("example-org/repo", {
			github_owned_allowed: true,
			verified_allowed: false,
			patterns_allowed: ["actions/*"]
		});
		// https://docs.github.com/en/rest/actions/permissions#set-allowed-actions-for-a-repository
		expect(sent[0]).toMatchObject({
			route: "PUT /repos/{owner}/{repo}/actions/permissions/selected-actions",
			params: {
				owner: "example-org",
				repo: "repo",
				github_owned_allowed: true,
				verified_allowed: false,
				patterns_allowed: ["actions/*"]
			}
		});
	});

	it("the org Actions permissions read exposes enabled_repositories (never `enabled`)", async () => {
		// The docs' response example carries enabled_repositories:
		// https://docs.github.com/en/rest/actions/permissions#get-github-actions-permissions-for-an-organization
		const { gh: g } = gh({ enabled_repositories: "selected", allowed_actions: "selected" });
		const org = await g.orgActionsPermissions("example-org");
		expect(org.enabled_repositories).toBe("selected");
		expect(org.allowed_actions).toBe("selected");
	});

	it("the org secret grant PUTs ONE repository per item, per family", async () => {
		const { gh: g, sent } = gh({});
		await g.grantOrgSecretRepo("example-org", "actions-secret", "DEPLOY_TOKEN", 42);
		await g.grantOrgSecretRepo("example-org", "dependabot-secret", "DOCKER_TOKEN", 42);
		await g.grantOrgSecretRepo("example-org", "org-variable", "ORG_VAR", 42);
		// https://docs.github.com/en/rest/actions/secrets#add-selected-repository-to-an-organization-secret
		expect(sent[0]).toMatchObject({
			route: "PUT /orgs/{org}/actions/secrets/{secret_name}/repositories/{repository_id}",
			params: { org: "example-org", secret_name: "DEPLOY_TOKEN", repository_id: 42 }
		});
		// https://docs.github.com/en/rest/dependabot/secrets#add-selected-repository-to-an-organization-secret
		expect(sent[1]).toMatchObject({
			route: "PUT /orgs/{org}/dependabot/secrets/{secret_name}/repositories/{repository_id}",
			params: { org: "example-org", secret_name: "DOCKER_TOKEN", repository_id: 42 }
		});
		// https://docs.github.com/en/rest/actions/variables#add-selected-repository-to-an-organization-variable
		expect(sent[2]).toMatchObject({
			route: "PUT /orgs/{org}/actions/variables/{name}/repositories/{repository_id}",
			params: { org: "example-org", name: "ORG_VAR", repository_id: 42 }
		});
	});

	it("the dispatch sends return_run_details and reads the docs' workflow_run_id", async () => {
		// The docs' 200 response body (with return_run_details: true):
		// { "workflow_run_id": 1234, "run_url": "...", "html_url": "..." }
		// https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event
		const { gh: g, sent } = gh({
			workflow_run_id: 1234,
			run_url: "https://api.example.com/repos/example-org/repo/actions/runs/1234",
			html_url: "https://github.com/example-org/repo/actions/runs/1234"
		});
		const out = await g.dispatchWorkflow("example-org", "repo", "org-onboarding.yml", "main", { repos: "example-org/repo" });
		expect(sent[0]).toMatchObject({
			route: "POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches",
			params: {
				owner: "example-org",
				repo: "repo",
				workflow_id: "org-onboarding.yml",
				ref: "main",
				inputs: { repos: "example-org/repo" },
				return_run_details: true
			}
		});
		expect(out).toEqual({ runId: 1234 });
		// A 204 (no run details) is unbound.
		const { gh: g2 } = gh(undefined, 204);
		await expect(g2.dispatchWorkflow("example-org", "repo", "w.yml", "main", {})).resolves.toEqual({ runId: null });
	});

	it("the team grant PUTs the org team route with the mapped permission", async () => {
		const { gh: g, sent } = gh({});
		await g.addTeam("example-org", "infra", "example-org", "repo", "maintain");
		// https://docs.github.com/en/rest/teams/teams#add-or-update-team-repository-permissions
		expect(sent[0]).toMatchObject({
			route: "PUT /orgs/{org}/teams/{team_slug}/repos/{owner}/{repo}",
			params: { org: "example-org", team_slug: "infra", owner: "example-org", repo: "repo", permission: "maintain" }
		});
	});

	it("the repo variables list carries values, and the update PATCHes by name", async () => {
		// The docs' list response example:
		// { "total_count": 1, "variables": [{ "name": "USERNAME", "value": "octocat", "created_at": "..." }] }
		// https://docs.github.com/en/rest/actions/variables#list-repository-variables
		const { gh: g, sent } = gh({ total_count: 1, variables: [{ name: "USERNAME", value: "octocat", created_at: "2026-01-01T00:00:00Z" }] });
		const vars = await g.listVariables("example-org/repo");
		expect(vars).toEqual([{ name: "USERNAME", value: "octocat" }]);
		await g.updateVariable("example-org/repo", "USERNAME", "newvalue");
		// https://docs.github.com/en/rest/actions/variables#update-a-repository-variable
		expect(sent[1]).toMatchObject({
			route: "PATCH /repos/{owner}/{repo}/actions/variables/{name}",
			params: { owner: "example-org", repo: "repo", name: "USERNAME", value: "newvalue" }
		});
	});

	it("the webhook create is active:false and never sends a secret", async () => {
		const { gh: g, sent } = gh({ id: 9 });
		await g.createWebhook("example-org/repo", {
			config: { url: "https://hooks.example.com/x", content_type: "form", insecure_ssl: "0" },
			events: ["push"]
		});
		// https://docs.github.com/en/rest/webhooks/repo-webhooks#create-a-repository-webhook
		expect(sent[0]).toMatchObject({
			route: "POST /repos/{owner}/{repo}/hooks",
			params: { owner: "example-org", repo: "repo", name: "web", active: false, events: ["push"] }
		});
		const params = sent[0]!.params as { config: { url?: string; secret?: string } };
		expect(params.config.url).toBe("https://hooks.example.com/x");
		expect(params.config).not.toHaveProperty("secret"); // the secret is never sent
	});

	it("listWebhooks returns the whole hook row (config, events, active), not just hosts", async () => {
		const { gh: g } = gh([
			{
				id: 9,
				config: { url: "https://hooks.example.com/x", content_type: "form", insecure_ssl: "0" },
				events: ["push"],
				active: true
			}
		]);
		const hooks = await g.listWebhooks("example-org/repo");
		expect(hooks).toEqual([
			{ id: 9, config: { url: "https://hooks.example.com/x", content_type: "form", insecure_ssl: "0" }, events: ["push"], active: true }
		]);
	});

	it("the collaborators PUT sends a docs-ladder permission", async () => {
		const { gh: g, sent } = gh({});
		await g.addCollaborator("example-org/repo", "alice", "maintain");
		// https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator
		expect(sent[0]).toMatchObject({
			route: "PUT /repos/{owner}/{repo}/collaborators/{username}",
			params: { owner: "example-org", repo: "repo", username: "alice", permission: "maintain" }
		});
	});

	it("the run-state read parses the docs' status and conclusion", async () => {
		// The docs' response example for a completed run:
		// { "status": "completed", "conclusion": "success", ... }
		// https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run
		const { gh: g } = gh({ id: 1234, status: "completed", conclusion: "success" });
		const state = await g.runState("example-org", "repo", 1234);
		expect(state).toEqual({ status: "completed", conclusion: "success" });
	});

	it("the branch protection read distinguishes unprotected (404) from unknown (403)", async () => {
		const ok = gh({ required_status_checks: null });
		await expect(ok.gh.branchProtection("example-org/repo", "main")).resolves.toMatchObject({ required_status_checks: null });
		const missing = recordingOctokit(Object.assign(new Error("Not Found"), { status: 404 }));
		await expect(scrubGithub(missing.octokit, "example-org/holding", {}).branchProtection("example-org/repo", "main")).resolves.toBeNull();
		const forbidden = recordingOctokit(Object.assign(new Error("Forbidden"), { status: 403 }));
		await expect(scrubGithub(forbidden.octokit, "example-org/holding", {}).branchProtection("example-org/repo", "main")).resolves.toBe(
			"unknown"
		);
	});
});

describe("the hand-added route extensions, checked against @octokit/openapi (round-2 item 5)", () => {
	// The routes rest.ts's `declare module "@octokit/types"` block adds by hand. The test
	it("the classic projects route is retired upstream and absent from the spec", () => {
		// https://docs.github.com/en/rest/projects/projects — GitHub retired the classic
		// projects API; the spec (api.github.com) no longer carries the path, which is why
		// rest.ts declares it by hand and the destruction walk treats 404/410 as zero.
		expect(specPaths["/repos/{owner}/{repo}/projects"]).toBeUndefined();
	});

	it("the by-id repository GET is absent from the spec; the declaration carries the docs link and the crash reads need it", () => {
		// The spec only has the by-name GET /repos/{owner}/{repo}; the by-id read the crash
		// recovery needs (design #291 §5, N9: is the repo the chain deleted gone?) has no
		// spec'd route at all, so the seam's hand declaration stays — with its docs link —
		// and this test pins the gap so it cannot drift silently.
		expect(specPaths["/repositories/{repo_id}"]).toBeUndefined();
		expect(specPaths["/repos/{owner}/{repo}"]).toBeDefined();
	});

	it("the GraphQL endpoint is absent from the spec; the walk's node reads declare it by hand", () => {
		// The third hand-added route (round-3 item 9): POST /graphql has no operation in
		// the spec's path map (GraphQL is documented outside the REST spec), so the seam
		// declares it with the envelope response type and this pin keeps the gap honest.
		expect(specPaths["/graphql"]).toBeUndefined();
	});

	it("the projects read answers 410 Gone as zero projects, not a failed read", async () => {
		const { readDestructionSet } = await import("../src/core/verbs/scrub/destruction.ts");
		const sent: Sent[] = [];
		const octokit = {
			request: vi.fn(async (route: string, params: Record<string, unknown>) => {
				sent.push({ route, params });
				if (route === "GET /repos/{owner}/{repo}") {
					return { data: { id: 11, has_projects: true, owner: { type: "Organization" } }, status: 200, headers: {}, url: "" };
				}
				if (route === "GET /repos/{owner}/{repo}/projects") {
					const err = new Error("Gone") as Error & { status: number };
					err.status = 410;
					throw err;
				}
				// Every other list route reads as one short page.
				return { data: [], status: 200, headers: {}, url: "" };
			})
		};
		const set = await readDestructionSet(octokit as never, "example-org", "repo", 11, {});
		expect(set.projects).toBe(0);
	});
});
