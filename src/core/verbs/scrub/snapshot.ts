/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/snapshot.ts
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
 * The snapshot read (design #291 §4b, "Snapshot kinds"): every kind the restore applies —
 * meta, features, default_branch, merge (with security-and-analysis), labels, milestones
 * (with state and due date), custom properties, variables, environments (reviewers,
 * variables, protection rules — never secret values), webhooks, collaborators (direct
 * only, with role_name), teams, Actions permissions — plus the per-issue lock and pin
 * state, and the org secret-access lists (the org Actions secrets, Dependabot secrets and
 * variables whose selected-repos list held the repo: what `secret_access` re-grants).
 *
 * Pure: the Octokit client is injected, every request bounded by the caller's signal.
 * Values stay here whole — the store holds them (0600), the audit never sees them. Any
 * failed or incomplete read THROWS: the caller records the snapshot only when every read
 * succeeded. Rulesets and branch protection are NOT read here — they are recorded for
 * settings_diff only, by a later slice.
 */

import type { Octokit } from "@octokit/core";
import { gql, gqlArray, gqlObject, gqlOptional, recordOf, req, withSignal, type Endpoints, type SignalOption } from "./rest.ts";
import { isLockReason, type LockReason } from "./lock-reason.ts";

export interface SnapshotRead {
	kinds: {
		meta: unknown;
		features: unknown;
		default_branch: unknown;
		merge: unknown;
		labels: unknown[];
		milestones: unknown[];
		custom_properties: unknown[];
		variables: unknown;
		environments: unknown;
		webhooks: unknown[];
		collaborators: unknown[];
		teams: unknown[];
		actions: unknown;
	};
	/** Per-issue lock and pin state, by number. */
	issueState: Record<string, { locked: boolean; pinned: boolean; activeLockReason: LockReason | null }>;
	/** The org secrets and variables whose selected-repos list held the repo. */
	orgSecretAccess: { actions: string[]; dependabot: string[]; variables: string[] };
}

const PAGE = 100;
/** How many pages an array endpoint walks before the read is incomplete (and throws). */
const PAGES = 10;

/** Collect a paginated list; the page items come from `pick` (bare arrays by default). */
async function collect<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"],
	opts: { signal?: AbortSignal },
	pick?: (data: unknown) => unknown[],
	pages = PAGES
): Promise<unknown[]> {
	const items: unknown[] = [];
	for (let page = 1; page <= pages; page++) {
		// The same spread-narrowing as collectList (rest.ts).
		const pageParams = { ...params, per_page: PAGE, page, ...withSignal(opts) } as Endpoints[R]["parameters"] & SignalOption;
		const res = await req(octokit, route, pageParams);
		const pageItems = pick ? pick(res.data) : Array.isArray(res.data) ? res.data : [];
		items.push(...pageItems);
		if (pageItems.length < PAGE) return items;
	}
	throw new Error(`${String(route)} has more than ${pages * PAGE} items — the snapshot would be silently partial`);
}

/** One GraphQL query's data.repository, or undefined on errors (the caller treats it as a failed read). */
async function repositoryQuery(
	octokit: Octokit,
	query: string,
	variables: Record<string, unknown>,
	opts: { signal?: AbortSignal }
): Promise<Record<string, unknown> | undefined> {
	// The GraphQL envelope's parse lives in the bridge's gql; the queries themselves are
	// validated against GitHub's published schema by the test.
	const envelope = await gql(octokit, query, variables, opts);
	if (envelope?.errors !== undefined) return undefined;
	const repository = envelope?.data?.repository;
	return recordOf(repository);
}

/**
 * Read the whole snapshot for `owner/repo`. `repoId` selects the org secrets whose
 * selected-repos list held the repo. Throws on any failed request — the caller records
 * the snapshot only when every read succeeded.
 */
export async function readSnapshot(
	octokit: Octokit,
	owner: string,
	repo: string,
	repoId: number,
	opts: { signal?: AbortSignal; /** The diff's light read: no issue walk, no org-secret walk. */ light?: boolean } = {}
): Promise<SnapshotRead> {
	const repoRes = await req(octokit, "GET /repos/{owner}/{repo}", { owner, repo, ...withSignal(opts) });
	// `d` is the map's typed repo shape; the merge keys below are known fields on it, so
	// the projection reads them directly (no casts).
	const d = repoRes.data;
	const ownerType = repoRes.data.owner?.type;
	const mergeKeys = [
		"allow_squash_merge",
		"allow_merge_commit",
		"allow_rebase_merge",
		"allow_auto_merge",
		"allow_update_branch",
		"delete_branch_on_merge",
		"use_squash_pr_title_as_default",
		"squash_merge_commit_title",
		"squash_merge_commit_message",
		"merge_commit_title",
		"merge_commit_message",
		"security_and_analysis"
	];
	// The merge settings are known fields on the typed repo shape: read them directly,
	// no casts, so a renamed field is a compile error rather than a silent drop.
	const merge: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(d)) {
		if (mergeKeys.includes(key)) merge[key] = value;
	}

	const [labels, milestones, webhooks, collaborators, teams] = await Promise.all([
		collect(octokit, "GET /repos/{owner}/{repo}/labels", { owner, repo }, opts),
		collect(octokit, "GET /repos/{owner}/{repo}/milestones", { owner, repo, state: "all" }, opts),
		collect(octokit, "GET /repos/{owner}/{repo}/hooks", { owner, repo }, opts),
		collect(octokit, "GET /repos/{owner}/{repo}/collaborators", { owner, repo, affiliation: "direct" }, opts),
		collect(octokit, "GET /repos/{owner}/{repo}/teams", { owner, repo }, opts)
	]);

	// Custom properties, variables, environments.
	const props = await req(octokit, "GET /repos/{owner}/{repo}/properties/values", { owner, repo, ...withSignal(opts) });
	const customProperties = Array.isArray(props.data) ? props.data : [];
	const variableItems = await collect(octokit, "GET /repos/{owner}/{repo}/actions/variables", { owner, repo }, opts, (data) => {
		// The checked narrowing (typeof) — this route wraps its items in `variables`.
		if (Array.isArray(data)) return data;
		const record = recordOf(data);
		if (!record) return [];
		const wrapped = record.variables;
		return Array.isArray(wrapped) ? wrapped : [];
	});
	const variables = { total_count: variableItems.length, variables: variableItems };

	// Environments: the list plus, per environment, its variables (paginated to the cap),
	// its secret COUNT, its protection rules, and its deployment branch policies — the
	// detail response's `deployment_branch_policy` plus, when custom, the policies list
	// (https://docs.github.com/en/rest/deployments/branch-policies).
	const envItems = await collect(octokit, "GET /repos/{owner}/{repo}/environments", { owner, repo }, opts, (data) => {
		// The checked narrowing (typeof) — the environments route wraps its items.
		if (Array.isArray(data)) return data;
		const record = recordOf(data);
		if (!record) return [];
		const wrapped = record.environments;
		return Array.isArray(wrapped) ? wrapped : [];
	});
	const environments: Array<Record<string, unknown>> = [];
	for (const item of envItems) {
		const env = recordOf(item);
		if (!env || typeof env.name !== "string") continue;
		const detail = await req(octokit, "GET /repos/{owner}/{repo}/environments/{environment_name}", {
			owner,
			repo,
			environment_name: env.name,
			...withSignal(opts)
		});
		const envVarItems = await collect(
			octokit,
			"GET /repos/{owner}/{repo}/environments/{environment_name}/variables",
			{ owner, repo, environment_name: env.name },
			opts,
			(data) => {
				// The checked narrowing (typeof) — this route wraps its items in `variables`.
				if (Array.isArray(data)) return data;
				const record = recordOf(data);
				if (!record) return [];
				const wrapped = record.variables;
				return Array.isArray(wrapped) ? wrapped : [];
			}
		);
		const envSecrets = await req(octokit, "GET /repos/{owner}/{repo}/environments/{environment_name}/secrets", {
			owner,
			repo,
			environment_name: env.name,
			per_page: 1,
			...withSignal(opts)
		});
		let branchPolicies: Record<string, unknown> | undefined;
		// The map's typed env detail carries deployment_branch_policy.
		const policy = detail.data.deployment_branch_policy;
		if (policy?.custom_branch_policies === true) {
			const policyItems = await collect(
				octokit,
				"GET /repos/{owner}/{repo}/environments/{environment_name}/deployment-branch-policies",
				{ owner, repo, environment_name: env.name },
				opts,
				(data) => {
					// The checked narrowing (typeof) — this route wraps its items in `branch_policies`.
					if (Array.isArray(data)) return data;
					const record = recordOf(data);
					if (!record) return [];
					const wrapped = record.branch_policies;
					return Array.isArray(wrapped) ? wrapped : [];
				}
			);
			branchPolicies = { total_count: policyItems.length, branch_policies: policyItems };
		}
		environments.push({
			name: env.name,
			detail: detail.data,
			variables: { total_count: envVarItems.length, variables: envVarItems },
			secretCount: envSecrets.data.total_count,
			...(branchPolicies ? { branchPolicies } : {})
		});
	}

	// Actions permissions (+ the selected-actions list when the policy is "selected").
	const actionsRes = await req(octokit, "GET /repos/{owner}/{repo}/actions/permissions", { owner, repo, ...withSignal(opts) });
	const actions: Record<string, unknown> = { permissions: actionsRes.data };
	if (actionsRes.data.allowed_actions === "selected") {
		const selected = await req(octokit, "GET /repos/{owner}/{repo}/actions/permissions/selected-actions", {
			owner,
			repo,
			...withSignal(opts)
		});
		actions.selected_actions = selected.data;
	}

	// Per-issue lock and pin state, over every issue (state=all — they share the sequence).
	// The walk is UNBOUNDED: a cap here would throw after the code is spent, making a large
	// repo unscrubbable — the reserve is where a size refusal belongs, not here.
	const issues = opts.light
		? []
		: await collect(octokit, "GET /repos/{owner}/{repo}/issues", { owner, repo, state: "all" }, opts, undefined, Number.POSITIVE_INFINITY);
	const pinned = new Set<number>();
	// A failed pin query is a FAILED READ (an all-unpinned snapshot would silently lose the
	// pins) — repositoryQuery's undefined propagates as a throw here.
	const pinQuery = await repositoryQuery(
		octokit,
		`query($owner:String!$repo:String!){repository(owner:$owner name:$repo){pinnedIssues(first:100){nodes{issue{number}}}}}`,
		{ owner, repo },
		opts
	);
	if (!pinQuery) throw new Error("the pinned-issues query failed — the snapshot would be silently partial");
	// Checked reads (round-5 item 3): a MISSING pinnedIssues is a failed read — it throws,
	// never silently records every issue as unpinned.
	const pinnedIssuesNode = recordOf(gqlOptional(pinQuery, "pinnedIssues"));
	if (!pinnedIssuesNode) throw new Error("the pinned-issues query returned no pinnedIssues — the snapshot would be silently partial");
	const nodes = gqlArray(pinnedIssuesNode, "nodes", "pinnedIssues");
	for (const raw of nodes) {
		const node = gqlObject(raw, "pinnedIssues.nodes[]");
		const issueRecord = recordOf(gqlOptional(node, "issue"));
		if (!issueRecord) continue; // a node without an issue
		const number = gqlOptional(issueRecord, "number");
		if (typeof number === "number") pinned.add(number);
	}
	const issueState: Record<string, { locked: boolean; pinned: boolean; activeLockReason: LockReason | null }> = {};
	for (const item of issues) {
		const issue = recordOf(item);
		if (!issue || typeof issue.number !== "number" || issue.pull_request !== undefined) continue;
		// There is no GET for an issue's lock: the issue objects the list just returned
		// carry `locked` (and active_lock_reason) directly
		// (https://docs.github.com/en/rest/issues/issues#list-repository-issues).
		const activeLockReason = issue.active_lock_reason;
		// A reason outside GitHub's own list reads as null — nothing foreign reaches the
		// store, and nothing foreign ever reaches the PATCH (round-3 item 5).
		issueState[String(issue.number)] = {
			locked: issue.locked === true,
			pinned: pinned.has(issue.number),
			activeLockReason: isLockReason(activeLockReason) ? activeLockReason : null
		};
	}

	// The org secret-access lists (an org-owned repo only; a user repo has none).
	const orgSecretAccess: { actions: string[]; dependabot: string[]; variables: string[] } = {
		actions: [],
		dependabot: [],
		variables: []
	};
	// The diff's light read skips the walk: the lists are keyed to the OLD repo id, which
	// no longer exists once the delete confirmed.
	if (!opts.light && ownerType === "Organization") {
		// The families carry the TYPED routes (the list, the per-secret detail, and the
		// per-secret selected-repositories list — the repos follow used to chase the
		// detail's own URL, which no route key types; the same page is served by the
		// documented per-secret repositories route, paginated here).
		type OrgSecretParams = { org: string; secret_name: string } | { org: string; name: string };
		const families: Array<{
			list: keyof Endpoints;
			detailRoute:
				| "GET /orgs/{org}/actions/secrets/{secret_name}"
				| "GET /orgs/{org}/dependabot/secrets/{secret_name}"
				| "GET /orgs/{org}/actions/variables/{name}";
			detailParams: (name: string) => OrgSecretParams;
			reposRoute:
				| "GET /orgs/{org}/actions/secrets/{secret_name}/repositories"
				| "GET /orgs/{org}/dependabot/secrets/{secret_name}/repositories"
				| "GET /orgs/{org}/actions/variables/{name}/repositories";
			reposParams: (name: string) => OrgSecretParams;
			into: string[];
		}> = [
			{
				list: "GET /orgs/{org}/actions/secrets",
				detailRoute: "GET /orgs/{org}/actions/secrets/{secret_name}",
				detailParams: (name) => ({ org: owner, secret_name: name }),
				reposRoute: "GET /orgs/{org}/actions/secrets/{secret_name}/repositories",
				reposParams: (name) => ({ org: owner, secret_name: name }),
				into: orgSecretAccess.actions
			},
			{
				list: "GET /orgs/{org}/dependabot/secrets",
				detailRoute: "GET /orgs/{org}/dependabot/secrets/{secret_name}",
				detailParams: (name) => ({ org: owner, secret_name: name }),
				reposRoute: "GET /orgs/{org}/dependabot/secrets/{secret_name}/repositories",
				reposParams: (name) => ({ org: owner, secret_name: name }),
				into: orgSecretAccess.dependabot
			},
			{
				list: "GET /orgs/{org}/actions/variables",
				detailRoute: "GET /orgs/{org}/actions/variables/{name}",
				detailParams: (name) => ({ org: owner, name }),
				reposRoute: "GET /orgs/{org}/actions/variables/{name}/repositories",
				reposParams: (name) => ({ org: owner, name }),
				into: orgSecretAccess.variables
			}
		];
		for (const family of families) {
			const names = await collect(octokit, family.list, { org: owner }, opts, (data) => {
				// The checked narrowing (typeof) — the list routes wrap their items in
				// `secrets` or `variables`.
				if (Array.isArray(data)) return data;
				const record = recordOf(data);
				if (!record) return [];
				const wrapped = record.secrets ?? record.variables;
				return Array.isArray(wrapped) ? wrapped : [];
			});
			for (const item of names) {
				const record = recordOf(item);
				if (!record || typeof record.name !== "string") continue;
				const detail = await req(octokit, family.detailRoute, {
					...family.detailParams(record.name),
					...withSignal(opts)
				});
				// Every family's detail carries `visibility` (the docs mark it REQUIRED for
				// all three) and the selected-repositories read answers 409 when it is not
				// "selected" — so the gate is unconditional and reads the field directly.
				const detailData = detail.data;
				if (typeof detailData !== "object" || detailData === null) continue;
				if (!("visibility" in detailData) || detailData.visibility !== "selected") continue;
				// The selected-repos list is read through the family's own typed repositories
				// route, paginated fully — the detail response's inline list is only a first
				// page, so the walk decides.
				const repos = (
					await collect(octokit, family.reposRoute, family.reposParams(record.name), opts, (data) => {
						// The checked narrowing (typeof) — the repositories route wraps its
						// items in `repositories`.
						if (Array.isArray(data)) return data;
						const record = recordOf(data);
						if (!record) return [];
						const wrapped = record.repositories;
						return Array.isArray(wrapped) ? wrapped : [];
					})
				).filter((r): r is { id: number } => typeof r === "object" && r !== null && "id" in r && typeof r.id === "number");
				if (repos.some((r) => r.id === repoId)) family.into.push(record.name);
			}
		}
	}

	return {
		kinds: {
			meta: {
				description: d.description ?? null,
				homepage: d.homepage ?? null,
				private: d.private,
				visibility: d.visibility ?? null,
				has_issues: d.has_issues,
				is_template: d.is_template,
				web_commit_signoff_required: d.web_commit_signoff_required
			},
			features: { has_issues: d.has_issues, has_wiki: d.has_wiki, has_projects: d.has_projects, has_discussions: d.has_discussions },
			default_branch: d.default_branch,
			merge,
			labels,
			milestones,
			custom_properties: customProperties,
			variables,
			environments,
			webhooks,
			collaborators,
			teams,
			actions
		},
		issueState,
		orgSecretAccess
	};
}
