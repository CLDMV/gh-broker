/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-snapshot-reads.test.vitest.mts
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
 * @fileoverview The snapshot's reads under the one reader (#382, tests 19 and 26): a list that
 * is not a list, a row without its name, a short list and a refused environment all throw, and
 * a list served 30 a page is read whole.
 */

import { describe, expect, it, vi } from "vitest";
import { readSnapshot } from "../src/core/verbs/scrub/snapshot.ts";
import { responseFixture } from "./helpers/openapi-fixtures.mts";

type Params = Record<string, unknown>;
type Answer = unknown | ((params: Params) => unknown);

/** An answer with response headers, for the `Link` header cases. */
class Served {
	constructor(
		readonly data: unknown,
		readonly headers: Record<string, string>
	) {}
}

/** A fake Octokit answering by route. A function answer receives the params, so a test can serve page 2 differently. */
const octokit = (routes: Record<string, Answer>) => {
	const request = vi.fn(async (route: string, params: Params = {}) => {
		const answer = routes[route];
		if (answer === undefined) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
		const given = typeof answer === "function" ? (answer as (p: Params) => unknown)(params) : answer;
		return given instanceof Served ? { data: given.data, headers: given.headers } : { data: given };
	});
	return { request } as never;
};

const LABELS = "GET /repos/{owner}/{repo}/labels";
const MILESTONES = "GET /repos/{owner}/{repo}/milestones";
const HOOKS = "GET /repos/{owner}/{repo}/hooks";
const COLLABORATORS = "GET /repos/{owner}/{repo}/collaborators";
const TEAMS = "GET /repos/{owner}/{repo}/teams";
const PROPERTIES = "GET /repos/{owner}/{repo}/properties/values";
const VARIABLES = "GET /repos/{owner}/{repo}/actions/variables";
const ENVIRONMENTS = "GET /repos/{owner}/{repo}/environments";
const ENV_DETAIL = "GET /repos/{owner}/{repo}/environments/{environment_name}";
const ENV_VARIABLES = "GET /repos/{owner}/{repo}/environments/{environment_name}/variables";
const ENV_SECRETS = "GET /repos/{owner}/{repo}/environments/{environment_name}/secrets";
const ENV_POLICIES = "GET /repos/{owner}/{repo}/environments/{environment_name}/deployment-branch-policies";
const ISSUES = "GET /repos/{owner}/{repo}/issues";
const GRAPHQL = "POST /graphql";
const ORG_SECRETS = "GET /orgs/{org}/actions/secrets";
const ORG_SECRET = "GET /orgs/{org}/actions/secrets/{secret_name}";
const ORG_SECRET_REPOS = "GET /orgs/{org}/actions/secrets/{secret_name}/repositories";
const ORG_VARIABLES = "GET /orgs/{org}/actions/variables";
const ORG_VARIABLE = "GET /orgs/{org}/actions/variables/{name}";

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
	is_template: false
};

const ENV_FIXTURE = responseFixture("/repos/{owner}/{repo}/environments/{environment_name}", "get");

const BASE: Record<string, Answer> = {
	"GET /repos/{owner}/{repo}": REPO,
	[LABELS]: [{ name: "bug" }],
	[MILESTONES]: [{ number: 1, title: "v1" }],
	[HOOKS]: [{ id: 5, config: { url: "https://hooks.example.com/x" } }],
	[COLLABORATORS]: [{ login: "alice", role_name: "write" }],
	[TEAMS]: [{ slug: "core", permission: "push" }],
	[PROPERTIES]: [{ property_name: "team", value: "core" }],
	[VARIABLES]: { total_count: 1, variables: [{ name: "V", value: "x" }] },
	[ENVIRONMENTS]: { total_count: 1, environments: [{ name: "prod" }] },
	[ENV_DETAIL]: ENV_FIXTURE,
	[ENV_VARIABLES]: { total_count: 1, variables: [{ name: "EV", value: "y" }] },
	[ENV_SECRETS]: { total_count: 2, secrets: [] },
	"GET /repos/{owner}/{repo}/actions/permissions": { enabled: true, allowed_actions: "all" },
	[ISSUES]: [{ number: 1, locked: false }],
	[GRAPHQL]: { data: { repository: { pinnedIssues: { nodes: [] } } } },
	[ORG_SECRETS]: { total_count: 1, secrets: [{ name: "ORG_SECRET" }] },
	[ORG_SECRET]: { visibility: "selected" },
	[ORG_SECRET_REPOS]: { total_count: 1, repositories: [{ id: 11 }] },
	"GET /orgs/{org}/dependabot/secrets": { total_count: 0, secrets: [] },
	[ORG_VARIABLES]: { total_count: 1, variables: [{ name: "ORG_VAR" }] },
	[ORG_VARIABLE]: { visibility: "private" }
};

const read = (over: Record<string, Answer> = {}, opts: { signal?: AbortSignal } = {}) =>
	readSnapshot(octokit({ ...BASE, ...over }), "example-org", "repo", 11, opts);

/** One page of `rows` for a list served 30 a page, a keyed list with a total. */
const keyedPages =
	(key: string, rows: Array<Record<string, unknown>>, size = 30) =>
	(params: Params) => {
		const page = Number(params.page ?? 1);
		return { total_count: rows.length, [key]: rows.slice((page - 1) * size, page * size) };
	};

describe("a list that is not a list refuses the snapshot, naming the route", () => {
	it.each([
		["labels", LABELS],
		["milestones", MILESTONES],
		["hooks", HOOKS],
		["collaborators", COLLABORATORS],
		["teams", TEAMS],
		["custom properties", PROPERTIES],
		["issues", ISSUES]
	])("%s: an object where the list should be", async (_name, route) => {
		await expect(read({ [route]: {} })).rejects.toThrow(new RegExp(`${route.replace(/[{}]/g, "\\$&")} page 1 did not return an array`));
	});

	it.each([
		["repo variables", VARIABLES],
		["environments", ENVIRONMENTS],
		["environment variables", ENV_VARIABLES],
		["org secrets", ORG_SECRETS],
		["org variables", ORG_VARIABLES],
		["selected repositories", ORG_SECRET_REPOS]
	])("%s: the key is missing, or the body is a bare list", async (_name, route) => {
		await expect(read({ [route]: { total_count: 0 } })).rejects.toThrow(/page 1 did not return an array/);
		await expect(read({ [route]: [] })).rejects.toThrow(/page 1 did not return an array/);
	});

	it("branch policies: the key is missing", async () => {
		const detail = { ...ENV_FIXTURE, deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
		await expect(read({ [ENV_DETAIL]: detail, [ENV_POLICIES]: { total_count: 0 } })).rejects.toThrow(/page 1 did not return an array/);
	});

	it("the pinned issues: a node without an issue, or an issue without a number", async () => {
		for (const nodes of [[{ issue: null }], [{ issue: {} }], [{}]]) {
			await expect(read({ [GRAPHQL]: { data: { repository: { pinnedIssues: { nodes } } } } })).rejects.toThrow(
				/pinned issue without a number/
			);
		}
	});
});

describe("a row without its name or id refuses the snapshot", () => {
	it.each([
		["labels", LABELS, [{ color: "ff0000" }]],
		["milestones", MILESTONES, [{ title: "no number" }]],
		["a milestone without a title", MILESTONES, [{ number: 1 }]],
		["a milestone with an empty title", MILESTONES, [{ number: 1, title: "" }]],
		["a milestone whose title is a number", MILESTONES, [{ number: 1, title: 5 }]],
		["hooks", HOOKS, [{ config: {} }]],
		["collaborators", COLLABORATORS, [{ role_name: "write" }]],
		["teams", TEAMS, [{ permission: "push" }]],
		["custom properties", PROPERTIES, [{ value: "core" }]],
		["issues", ISSUES, [{ locked: false }]],
		["a label with an empty name", LABELS, [{ name: "" }]]
	])("%s", async (_name, route, rows) => {
		await expect(read({ [route]: rows })).rejects.toThrow(/entry without its name, id or value/);
	});

	it.each([
		["repo variables", VARIABLES, { total_count: 1, variables: [{ value: "x" }] }],
		["a repo variable without a value", VARIABLES, { total_count: 1, variables: [{ name: "V" }] }],
		["a repo variable whose value is not text", VARIABLES, { total_count: 1, variables: [{ name: "V", value: 3 }] }],
		["environments", ENVIRONMENTS, { total_count: 1, environments: [{}] }],
		["environment variables", ENV_VARIABLES, { total_count: 1, variables: [{ name: "EV" }] }],
		["org secrets", ORG_SECRETS, { total_count: 1, secrets: [{}] }],
		["org variables", ORG_VARIABLES, { total_count: 1, variables: [{}] }],
		["selected repositories", ORG_SECRET_REPOS, { total_count: 1, repositories: [{ name: "no id" }] }]
	])("%s", async (_name, route, body) => {
		await expect(read({ [route]: body })).rejects.toThrow(/entry without its name, id or value/);
	});

	it.each([
		["a policy of an unknown type", [{ name: "main", type: "folder" }]],
		["a policy without a name", [{ type: "branch" }]]
	])("branch policies: %s", async (_name, policies) => {
		const detail = { ...ENV_FIXTURE, deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
		await expect(read({ [ENV_DETAIL]: detail, [ENV_POLICIES]: { total_count: 1, branch_policies: policies } })).rejects.toThrow(
			/entry without its name, id or value/
		);
	});
});

describe("a short list refuses the snapshot, with the page after the short one asked for", () => {
	// The total says 3; page 1 holds 2 and page 2 is empty — never the same rows served again.
	const short = (key: string, rows: Array<Record<string, unknown>>) => (params: Params) =>
		Number(params.page ?? 1) === 1 ? { total_count: 3, [key]: rows } : { total_count: 3, [key]: [] };

	it.each([
		[
			"repo variables",
			VARIABLES,
			"variables",
			[
				{ name: "A", value: "1" },
				{ name: "B", value: "2" }
			]
		],
		["environments", ENVIRONMENTS, "environments", [{ name: "prod" }, { name: "dev" }]],
		[
			"environment variables",
			ENV_VARIABLES,
			"variables",
			[
				{ name: "A", value: "1" },
				{ name: "B", value: "2" }
			]
		],
		["org secrets", ORG_SECRETS, "secrets", [{ name: "A" }, { name: "B" }]],
		["org variables", ORG_VARIABLES, "variables", [{ name: "A" }, { name: "B" }]],
		["selected repositories", ORG_SECRET_REPOS, "repositories", [{ id: 11 }, { id: 12 }]]
	])("%s: a total of 3 and 2 entries", async (_name, route, key, rows) => {
		await expect(read({ [route]: short(key, rows) })).rejects.toThrow(/gave a total of 3 and 2 entries/);
	});

	it("an environment's secret count that is not a whole number", async () => {
		for (const body of [{ secrets: [] }, { total_count: "2" }, { total_count: -1 }, { total_count: 1.5 }]) {
			await expect(read({ [ENV_SECRETS]: body })).rejects.toThrow(/no whole-number total for environment "prod"/);
		}
	});
});

describe("a list served 30 a page is read whole", () => {
	const names = (count: number, make: (n: number) => Record<string, unknown>) => Array.from({ length: count }, (_, i) => make(i + 1));

	it("31 repo variables with a total", async () => {
		const rows = names(31, (n) => ({ name: `V${n}`, value: String(n) }));
		const snapshot = await read({ [VARIABLES]: keyedPages("variables", rows) });
		expect(snapshot.kinds.variables).toEqual({ total_count: 31, variables: rows });
	});

	it("31 environment variables with a total", async () => {
		const rows = names(31, (n) => ({ name: `EV${n}`, value: String(n) }));
		const snapshot = await read({ [ENV_VARIABLES]: keyedPages("variables", rows) });
		const env = snapshot.kinds.environments as Array<{ variables: { total_count: number } }>;
		expect(env[0]!.variables.total_count).toBe(31);
	});

	it("45 repo variables behind a Link header and no total, read twice", async () => {
		const rows = names(45, (n) => ({ name: `V${n}`, value: String(n) }));
		const next = '<https://api.github.com/repos/example-org/repo/actions/variables?page=2>; rel="next"';
		const answer = (params: Params) =>
			Number(params.page ?? 1) === 1
				? new Served({ variables: rows.slice(0, 30) }, { link: next })
				: new Served({ variables: rows.slice(30) }, {});
		const snapshot = await read({ [VARIABLES]: answer });
		expect((snapshot.kinds.variables as { variables: unknown[] }).variables).toHaveLength(45);
	});

	it("an org variable that is the 31st of the list is found", async () => {
		const rows = names(31, (n) => ({ name: n === 31 ? "ORG_VAR" : `OTHER${n}` }));
		const snapshot = await read({
			[ORG_VARIABLES]: keyedPages("variables", rows),
			[ORG_VARIABLE]: (params: Params) => ({ visibility: params.name === "ORG_VAR" ? "selected" : "private" }),
			"GET /orgs/{org}/actions/variables/{name}/repositories": { total_count: 1, repositories: [{ id: 11 }] }
		});
		expect(snapshot.orgSecretAccess.variables).toEqual(["ORG_VAR"]);
	});

	it("the issues are read to the end, and pull requests are left out of the state", async () => {
		const rows = Array.from({ length: 101 }, (_, i) => ({
			number: i + 1,
			locked: false,
			...(i === 100 ? { pull_request: { url: "x" } } : {})
		}));
		const answer = (params: Params) => (Number(params.page ?? 1) === 1 ? rows.slice(0, 100) : rows.slice(100));
		const snapshot = await read({ [ISSUES]: answer });
		expect(Object.keys(snapshot.issueState)).toHaveLength(100);
		expect(snapshot.issueState["101"]).toBeUndefined();
	});

	it("an unpaged list of 100 custom properties is complete: only its rows are checked", async () => {
		const rows = Array.from({ length: 100 }, (_, i) => ({ property_name: `p${i}`, value: "x" }));
		await expect(read({ [PROPERTIES]: rows })).resolves.toMatchObject({ kinds: { custom_properties: rows } });
	});
});

describe("the owner and the organisation's access lists", () => {
	it("an owner that is neither Organization nor User refuses", async () => {
		await expect(read({ "GET /repos/{owner}/{repo}": { ...REPO, owner: {} } })).rejects.toThrow(
			/gave no owner type of Organization or User/
		);
		await expect(read({ "GET /repos/{owner}/{repo}": { ...REPO, owner: { type: "Bot" } } })).rejects.toThrow(/gave no owner type/);
	});

	it.each([
		["no visibility", {}],
		["a visibility GitHub does not have", { visibility: "internal" }]
	])("an org secret with %s refuses, naming it", async (_what, detail) => {
		await expect(read({ [ORG_SECRET]: detail })).rejects.toThrow(/gave no visibility of all, private or selected for "ORG_SECRET"/);
	});

	it("an org variable with no visibility refuses", async () => {
		await expect(read({ [ORG_VARIABLE]: {} })).rejects.toThrow(/gave no visibility of all, private or selected for "ORG_VAR"/);
	});
});

describe("an environment's protection is checked the way the restore uses it", () => {
	const withRules = (rules: unknown, policy: unknown = ENV_FIXTURE.deployment_branch_policy) => ({
		...ENV_FIXTURE,
		protection_rules: rules,
		deployment_branch_policy: policy
	});
	const reviewers = (entries: unknown, extra: Record<string, unknown> = {}) => [
		{ id: 1, type: "required_reviewers", reviewers: entries, ...extra }
	];
	const user = { type: "User", reviewer: { id: 1 } };

	it.each([
		["a reviewers rule without a list", withRules(reviewers(undefined))],
		["a reviewers rule with an empty list", withRules(reviewers([]))],
		["a reviewer without an id", withRules(reviewers([{ type: "User", reviewer: { login: "alice" } }]))],
		["a reviewer without a reviewer", withRules(reviewers([{ type: "User" }]))],
		["a reviewer that is neither User nor Team", withRules(reviewers([{ type: "Bot", reviewer: { id: 1 } }]))],
		["a prevent_self_review that is not a boolean", withRules(reviewers([user], { prevent_self_review: "yes" }))],
		["a policy of {}", withRules([], {})],
		["a policy with one field", withRules([], { protected_branches: false })],
		["a policy whose fields are not booleans", withRules([], { protected_branches: "no", custom_branch_policies: false })],
		["a branch_policy rule without a policy", withRules([{ id: 1, type: "branch_policy" }], null)],
		["a rule without a string type", withRules([{ id: 1 }])],
		["a wait_timer rule whose timer is not a whole number", withRules([{ id: 1, type: "wait_timer", wait_timer: "30" }])],
		["a negative wait timer", withRules([{ id: 1, type: "wait_timer", wait_timer: -1 }])],
		["protection rules that are not a list", withRules({})],
		["a detail with none of its own fields", { id: 9 }],
		["a detail with a rule that is not an object", { ...ENV_FIXTURE, protection_rules: ["x"] }]
	])("%s refuses and names the environment", async (_what, detail) => {
		await expect(read({ [ENV_DETAIL]: detail })).rejects.toThrow(
			/environment "prod" .* — the snapshot would restore it with less protection/
		);
	});

	it.each([
		["a list", []],
		["text", "staging"],
		["null", null]
	])("a detail that is %s is not an object", async (_what, detail) => {
		await expect(read({ [ENV_DETAIL]: detail })).rejects.toThrow(/environment "prod" did not read back as an object/);
	});

	it("the refusal tells to fix the environment's setting on the repo first", async () => {
		await expect(read({ [ENV_DETAIL]: { id: 9 } })).rejects.toThrow(/Fix that environment's setting on the repo first/);
	});

	it("GitHub's own example is read as it is", async () => {
		const snapshot = await read();
		const env = snapshot.kinds.environments as Array<{ name: string; detail: unknown; secretCount: number }>;
		expect(env[0]).toMatchObject({ name: "prod", detail: ENV_FIXTURE, secretCount: 2 });
	});

	it("a rule of another type and can_admins_bypass: false are read and kept as they are", async () => {
		const detail = {
			...ENV_FIXTURE,
			can_admins_bypass: false,
			protection_rules: [...ENV_FIXTURE.protection_rules, { id: 77, type: "custom_deployment_rule" }]
		};
		const snapshot = await read({ [ENV_DETAIL]: detail });
		expect((snapshot.kinds.environments as Array<{ detail: unknown }>)[0]!.detail).toEqual(detail);
	});

	it("a tag policy and a branch policy that share a name are two policies", async () => {
		const detail = { ...ENV_FIXTURE, deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
		const policies = [{ name: "release", type: "branch" }, { name: "release", type: "tag" }, { name: "main" }];
		const snapshot = read({ [ENV_DETAIL]: detail, [ENV_POLICIES]: { total_count: 3, branch_policies: policies } });
		await expect(
			snapshot.then(
				(taken) =>
					(taken.kinds.environments as Array<{ branchPolicies: { branch_policies: unknown[] } }>)[0]!.branchPolicies.branch_policies
			)
		).resolves.toEqual(policies);
	});
});

describe("the abort signal rides on every list request, page 2 included (26)", () => {
	it("readSnapshot called with a signal sends it as request.signal on every request", async () => {
		const labels = Array.from({ length: 101 }, (_, i) => ({ name: `l${i}` }));
		const answer = (params: Params) => (Number(params.page ?? 1) === 1 ? labels.slice(0, 100) : labels.slice(100));
		const controller = new AbortController();
		const client = octokit({ ...BASE, [LABELS]: answer });
		await readSnapshot(client, "example-org", "repo", 11, { signal: controller.signal });
		const calls = (client as unknown as { request: ReturnType<typeof vi.fn> }).request.mock.calls as Array<[string, Params]>;
		const labelPages = calls.filter(([route]) => route === LABELS).map(([, params]) => params);
		expect(labelPages.map((params) => params.page)).toContain(2);
		for (const [route, params] of calls) {
			expect((params.request as { signal?: AbortSignal } | undefined)?.signal, `${route} page ${String(params.page ?? "-")}`).toBe(
				controller.signal
			);
		}
	});
});
