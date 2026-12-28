/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/snapshot.ts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:29-08:00 (1796802569)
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

import type { Answer } from "./settings.ts";
import type { Octokit } from "@octokit/core";
import {
	gql,
	gqlArray,
	gqlObject,
	gqlOptional,
	isRecord,
	readList,
	recordOf,
	req,
	walkList,
	withSignal,
	type Endpoints,
	type ListSpec
} from "./rest.ts";
import { isLockReason, type LockReason } from "./lock-reason.ts";
import { SETTINGS, type Reads } from "./settings.ts";

/** A pull request as the list of them holds it: its number's state, nothing of its text. */
export type PullState = "open" | "closed" | "merged";

/** A pull request's state from GitHub's `state` and `merged_at`. */
export function pullState(state: unknown, mergedAt: unknown): PullState {
	if (typeof mergedAt === "string") return "merged";
	return state === "open" ? "open" : "closed";
}

/** The pull requests among the issues list's rows, by number. A row is one only when `pull_request` is an object. */
export function pullsIn(rows: Array<Record<string, unknown>>): Record<string, PullState> {
	const pulls: Record<string, PullState> = {};
	for (const row of rows) if (isRecord(row.pull_request)) pulls[String(row.number)] = pullState(row.state, row.pull_request.merged_at);
	return pulls;
}

/** Every issue of the repo, pull requests among them: the one list both are read from. */
export function issueRows(octokit: Octokit, owner: string, repo: string, signal: { signal?: AbortSignal } | undefined) {
	return listOf(
		octokit,
		"GET /repos/{owner}/{repo}/issues",
		{ owner, repo, state: "all" },
		{ id: (row) => (typeof row.number === "number" ? row.number : undefined), pages: Number.POSITIVE_INFINITY },
		{ ...signal }
	);
}

export interface SnapshotRead {
	/** The repo's settings and the names of its branches and tags; the client adds them, a light read has none. */
	settings?: Record<string, Answer>;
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
	/** Every pull request by number. */
	pulls?: Record<string, PullState>;
	/** The org secrets and variables whose selected-repos list held the repo. */
	orgSecretAccess: { actions: string[]; dependabot: string[]; variables: string[] };
}

/** The variables lists: GitHub serves 30 a page and allows 1,000 per organisation, so 34 pages. */
const VARIABLE_PAGES = 34;

/** A variable's identity is its name, and only when its value is a string: a row without a
 * value would be restored as an empty variable and counted as applied. */
const variableId = (row: Record<string, unknown>): unknown => (typeof row.value === "string" ? row.name : undefined);

/** Read a whole list or throw `<route> <why>`: an unknown list is never a short one. The ids
 * are the rows' identities in order, so a caller needing the names reads them from there. */
async function listOf<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"],
	list: ListSpec,
	opts: { signal?: AbortSignal }
): Promise<{ rows: Array<Record<string, unknown>>; ids: string[] }> {
	const read = await readList(octokit, route, params, list, opts);
	if (!read.known) throw new Error(`${String(route)} ${read.why}`);
	// walkList has already checked that every row is a record, so nothing is left out here.
	const rows: Array<Record<string, unknown>> = [];
	for (const row of read.items) if (isRecord(row)) rows.push(row);
	return { rows, ids: read.ids };
}

/** The whole-number test the counts and timers share. */
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

/** Why an environment's detail cannot be restored whole, or undefined when it can: the one
 * definition of the rule checks, shared by the snapshot read and the restore's up-front check.
 * The restore skips what it cannot use, so a wrong shape would come back as an environment with
 * less protection that counts as applied. A rule of a type that is not checked here, and
 * `can_admins_bypass`, are kept as they are. The per-reviewer check is the snapshot read's alone:
 * a reviewer without an id in an older snapshot is reported by the restore itself. */
export function environmentProblem(detail: unknown, opts: { reviewers: boolean }): string | undefined {
	if (!isRecord(detail) || Array.isArray(detail)) return "did not read back as an object";
	if (detail.name === undefined && detail.protection_rules === undefined && detail.deployment_branch_policy === undefined)
		return "read back with none of name, protection_rules or deployment_branch_policy";
	const policy = detail.deployment_branch_policy;
	if (policy !== undefined && policy !== null) {
		if (!isRecord(policy) || typeof policy.protected_branches !== "boolean" || typeof policy.custom_branch_policies !== "boolean")
			return "has a deployment_branch_policy without both protected_branches and custom_branch_policies as booleans";
	}
	if (detail.protection_rules === undefined) return undefined;
	if (!Array.isArray(detail.protection_rules)) return "has protection_rules that are not a list";
	for (const rule of detail.protection_rules) {
		if (!isRecord(rule) || typeof rule.type !== "string") return "has a protection rule without a type";
		if (rule.type === "wait_timer" && !isCount(rule.wait_timer)) return "has a wait_timer rule without a whole-number wait_timer";
		if (rule.type === "branch_policy" && !isRecord(policy)) return "has a branch_policy rule but no deployment_branch_policy";
		if (rule.type === "required_reviewers") {
			if (rule.prevent_self_review !== undefined && typeof rule.prevent_self_review !== "boolean")
				return "has a required_reviewers rule whose prevent_self_review is not a boolean";
			if (!Array.isArray(rule.reviewers) || rule.reviewers.length === 0) return "has a required_reviewers rule without a list of reviewers";
			if (!opts.reviewers) continue;
			for (const entry of rule.reviewers) {
				const reviewer = isRecord(entry) ? entry.reviewer : undefined;
				if (!isRecord(entry) || (entry.type !== "User" && entry.type !== "Team") || !isRecord(reviewer) || typeof reviewer.id !== "number")
					return "has a reviewer without a User or Team type and a numeric id";
			}
		}
	}
	return undefined;
}

/** Check an environment's detail the way the restore will use it: the snapshot is refused,
 * naming the environment, instead of recording one that would come back with less protection. */
function checkEnvironmentDetail(name: string, detail: unknown): void {
	const why = environmentProblem(detail, { reviewers: true });
	if (why === undefined) return;
	throw new Error(
		`environment "${name}" ${why} — the snapshot would restore it with less protection. Fix that environment's setting on the repo first: every open refuses it again until it reads.`
	);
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
	// The org access lists are read for an organisation and skipped for a user. A repo that
	// names neither would silently lose them, so it is not a snapshot.
	if (ownerType !== "Organization" && ownerType !== "User")
		throw new Error(
			"GET /repos/{owner}/{repo} gave no owner type of Organization or User — the snapshot would miss the organisation's access lists"
		);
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

	const reads: Reads = { list: (route, params, spec) => listOf(octokit, route, params, spec, opts) };
	const [labelRead, milestoneRead, webhookRead, collaborators, teams] = await Promise.all([
		listOf(octokit, "GET /repos/{owner}/{repo}/labels", { owner, repo }, { id: (row) => row.name }, opts),
		listOf(
			octokit,
			"GET /repos/{owner}/{repo}/milestones",
			{ owner, repo, state: "all" },
			// The restore names a milestone by its title, so a row needs both.
			{ id: (row) => (typeof row.title === "string" && row.title !== "" ? row.number : undefined) },
			opts
		),
		listOf(octokit, "GET /repos/{owner}/{repo}/hooks", { owner, repo }, { id: (row) => row.id }, opts),
		SETTINGS.collaborators.read({ owner, repo }, reads),
		SETTINGS.teams.read({ owner, repo }, reads)
	]);
	const labels = labelRead.rows;
	const milestones = milestoneRead.rows;
	const webhooks = webhookRead.rows;

	// Custom properties, variables, environments. The properties answer is not paged, so a
	// list of 100 or more is complete.
	const props = await walkList(
		octokit,
		"GET /repos/{owner}/{repo}/properties/values",
		{ owner, repo },
		{ id: (row) => row.property_name, linkOnly: true },
		opts
	);
	if ("why" in props) throw new Error(`GET /repos/{owner}/{repo}/properties/values ${props.why}`);
	const customProperties = props.rows;
	const variableItems = (
		await listOf(
			octokit,
			"GET /repos/{owner}/{repo}/actions/variables",
			{ owner, repo },
			{ key: "variables", id: variableId, pages: VARIABLE_PAGES },
			opts
		)
	).rows;
	const variables = { total_count: variableItems.length, variables: variableItems };

	// Environments: the list plus, per environment, its variables (paginated to the cap),
	// its secret COUNT, its protection rules, and its deployment branch policies — the
	// detail response's `deployment_branch_policy` plus, when custom, the policies list
	// (https://docs.github.com/en/rest/deployments/branch-policies).
	const envList = await listOf(
		octokit,
		"GET /repos/{owner}/{repo}/environments",
		{ owner, repo },
		{ key: "environments", id: (row) => row.name },
		opts
	);
	const environments: Array<Record<string, unknown>> = [];
	for (const name of envList.ids) {
		const detail = await req(octokit, "GET /repos/{owner}/{repo}/environments/{environment_name}", {
			owner,
			repo,
			environment_name: name,
			...withSignal(opts)
		});
		checkEnvironmentDetail(name, detail.data);
		const envVarItems = (
			await listOf(
				octokit,
				"GET /repos/{owner}/{repo}/environments/{environment_name}/variables",
				{ owner, repo, environment_name: name },
				{ key: "variables", id: variableId, pages: VARIABLE_PAGES },
				opts
			)
		).rows;
		const envSecrets = await req(octokit, "GET /repos/{owner}/{repo}/environments/{environment_name}/secrets", {
			owner,
			repo,
			environment_name: name,
			per_page: 1,
			...withSignal(opts)
		});
		const secretCount = envSecrets.data.total_count;
		if (!isCount(secretCount))
			throw new Error(
				`GET /repos/{owner}/{repo}/environments/{environment_name}/secrets gave no whole-number total for environment "${name}"`
			);
		let branchPolicies: Record<string, unknown> | undefined;
		// The map's typed env detail carries deployment_branch_policy.
		const policy = detail.data.deployment_branch_policy;
		if (policy?.custom_branch_policies === true) {
			// A branch and a tag policy may share a name, so the type is part of the identity.
			const policyItems = (
				await listOf(
					octokit,
					"GET /repos/{owner}/{repo}/environments/{environment_name}/deployment-branch-policies",
					{ owner, repo, environment_name: name },
					{
						key: "branch_policies",
						id: (row) => {
							if (row.type !== undefined && row.type !== "branch" && row.type !== "tag") return undefined;
							return typeof row.name === "string" && row.name !== "" ? `${row.type ?? "branch"}:${row.name}` : undefined;
						}
					},
					opts
				)
			).rows;
			branchPolicies = { total_count: policyItems.length, branch_policies: policyItems };
		}
		environments.push({
			name,
			detail: detail.data,
			variables: { total_count: envVarItems.length, variables: envVarItems },
			secretCount,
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
	const issueList = opts.light ? { rows: [], ids: [] } : await issueRows(octokit, owner, repo, opts);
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
		// A node without an issue number is a pin the snapshot cannot name: it would restore unpinned.
		const issueRecord = recordOf(gqlOptional(node, "issue"));
		const number = issueRecord ? gqlOptional(issueRecord, "number") : undefined;
		if (typeof number !== "number" || !Number.isInteger(number))
			throw new Error("the pinned-issues query returned a pinned issue without a number — the snapshot would be silently partial");
		pinned.add(number);
	}
	const issueState: Record<string, { locked: boolean; pinned: boolean; activeLockReason: LockReason | null }> = {};
	for (const [at, issue] of issueList.rows.entries()) {
		// A row is a pull request only when `pull_request` is an object.
		if (isRecord(issue.pull_request)) continue;
		const number = Number(issueList.ids[at]);
		// There is no GET for an issue's lock: the issue objects the list just returned
		// carry `locked` (and active_lock_reason) directly
		// (https://docs.github.com/en/rest/issues/issues#list-repository-issues).
		const activeLockReason = issue.active_lock_reason;
		// A reason outside GitHub's own list reads as null — nothing foreign reaches the
		// store, and nothing foreign ever reaches the PATCH (round-3 item 5).
		issueState[String(number)] = {
			locked: issue.locked === true,
			pinned: pinned.has(number),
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
			const variablesFamily = family.list === "GET /orgs/{org}/actions/variables";
			const names = await listOf(
				octokit,
				family.list,
				{ org: owner },
				{ key: variablesFamily ? "variables" : "secrets", id: (row) => row.name, pages: variablesFamily ? VARIABLE_PAGES : 10 },
				opts
			);
			for (const name of names.ids) {
				const detail = await req(octokit, family.detailRoute, {
					...family.detailParams(name),
					...withSignal(opts)
				});
				// Every family's detail carries `visibility` (the docs mark it REQUIRED for
				// all three). A missing or foreign one would read as "not shared", so it is
				// thrown, and the selected-repositories read answers 409 when it is not
				// "selected".
				const visibility = recordOf(detail.data)?.visibility;
				if (visibility !== "all" && visibility !== "private" && visibility !== "selected")
					throw new Error(`${String(family.detailRoute)} gave no visibility of all, private or selected for "${name}"`);
				if (visibility !== "selected") continue;
				// The selected-repos list is read through the family's own typed repositories
				// route, paginated fully — the detail response's inline list is only a first
				// page, so the walk decides.
				const repos = await listOf(
					octokit,
					family.reposRoute,
					family.reposParams(name),
					{ key: "repositories", id: (row) => (typeof row.id === "number" ? row.id : undefined) },
					opts
				);
				if (repos.ids.includes(String(repoId))) family.into.push(name);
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
		...(opts.light ? {} : { pulls: pullsIn(issueList.rows) }),
		orgSecretAccess
	};
}
