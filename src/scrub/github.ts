/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/github.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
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
 * The scrub service's GitHub reads and writes (design #291 §3b/§4/§4a/§5/§6): the seam the
 * dispatcher works through, and the daemon's implementation over the scrub credential. The
 * seam exists so the service's tests mock the calls outright — the underlying calls are
 * the pure verbs in src/core/verbs/scrub/ (one file per call), built here over an Octokit
 * client made per call from the scrub credential, every request bounded by the timeout.
 */

import type { Octokit } from "@octokit/core";
import { req, withSignal } from "../core/verbs/scrub/rest.ts";
import type { RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import { repoIdentity, splitFullName } from "../core/verbs/scrub/repo-id.ts";
import { readDestructionSet } from "../core/verbs/scrub/destruction.ts";
import { readSnapshot, type SnapshotRead } from "../core/verbs/scrub/snapshot.ts";
import { holdingIssueCount, readHoldingMarker, writeHoldingMarker, type HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import { maxIssueNumber } from "../core/verbs/scrub/max-number.ts";
import type { DestructionSet } from "./types.ts";

/**
 * The error a GraphQL helper throws when the mutation/query has no usable data: the parsed
 * errors ride along, so the refund check can match on the structured shape (design #291 §3,
 * Q6 — a refund only when every error is RATE_LIMITED, NOT_FOUND or UNPROCESSABLE and the
 * mutation has no data).
 */
export class GraphqlNoDataError extends Error {
	readonly graphqlErrors: Array<Record<string, unknown>>;
	constructor(message: string, graphqlErrors: Array<Record<string, unknown>>) {
		super(message);
		this.name = "GraphqlNoDataError";
		this.graphqlErrors = graphqlErrors;
	}
}

/** The GitHub calls the scrub service needs, by full name (owner/repo) or on the holding repo. */
/** The environment create-or-update body's own fields (the docs' contract:
 * https://docs.github.com/en/rest/deployments/environments#create-or-update-an-environment).
 * The reviewers and wait timer are projected from the detail's protection_rules[] by the
 * service; everything server-assigned never rides back. */
export interface EnvironmentConfig {
	wait_timer?: number;
	prevent_self_review?: boolean;
	reviewers?: Array<{ type?: "User" | "Team"; id?: number }>;
	// The endpoint's type carries both flags as required booleans (they are always sent
	// together); the snapshot's detail shape matches it.
	deployment_branch_policy?: { protected_branches: boolean; custom_branch_policies: boolean };
}

export interface ScrubGithub {
	/** The repo's identity, or undefined when there is no such repo (404). Throws on any other failure. */
	identity(fullName: string): Promise<RepoIdentity | undefined>;
	/** The repo's identity by NUMERIC ID (GET /repositories/{id} — the docs' "Get a
	 * repository using the repository ID"), or undefined when there is no repo with that id
	 * (404 — the id is gone, however the names have moved). The response's full_name is the
	 * repo's CURRENT name, renames included. Throws on any other failure. */
	identityById(id: number): Promise<RepoIdentity | undefined>;
	/** The highest issue/PR number (0 when none). Throws on a failed request. */
	maxIssueNumber(fullName: string): Promise<number>;
	/** The destruction set (unread fields stay null). `repoId` selects the org secrets whose
	 * selected-repos list held the repo. Throws on a failed request. */
	destructionSet(fullName: string, repoId: number): Promise<DestructionSet>;
	/** The whole snapshot (§4b): every kind, the per-issue lock/pin state and the org
	 * secret-access lists. Throws on any failed or incomplete read. */
	readSnapshot(fullName: string, repoId: number, opts?: { light?: boolean }): Promise<SnapshotRead>;
	/** The issue count over EVERY issue (open and closed — a scrub that leaves closed
	 * issues behind would destroy them), PRs excluded, and the lowest issue's number (a
	 * transfer-out picks it). Throws on a failed or over-cap read. */
	allIssues(fullName: string): Promise<{ count: number; lowest: number | undefined }>;
	/** An issue's node id, its repository's numeric database id and its creation time (the
	 * adoption key). design #291 §4b: the broker reads the node and requires its repository
	 * id = the old id. */
	issueNode(fullName: string, issueNumber: number): Promise<{ nodeId: string; repoId: number; createdAt: string }>;
	/** Transfer an issue to the holding repo (transfer-out always goes to holding) by the
	 * issue's node id — the one the service already checked against the chain's old id —
	 * via the GraphQL `transferIssue` mutation (there is no REST issue transfer); the
	 * response carries the issue's node id and its number THERE. Throws on a failed
	 * request. */
	transferIssueToHolding(issueNodeId: string): Promise<{ nodeId: string; number: number }>;
	/** Where an issue node lives now: node(id) resolved, with the issue's number and its
	 * repository's numeric database id. Undefined when the node does not resolve (GraphQL
	 * errors or no data — the fallback search decides then). Network failures throw. */
	issueNodeById(nodeId: string): Promise<{ nodeId: string; number: number; repoDatabaseId: number } | undefined>;
	/** Transfer an issue BY NODE id back to the chain's old repo, resolved from the OLD
	 * REPO's id: GET /repositories/{oldRepoId} gives the id's current name (a rename
	 * follows, a squatter at the old name does not matter), its node id is resolved from
	 * that, and only then does the mutation run — the transfer can never land on a repo
	 * other than the one the id names. The response carries the issue's number in the
	 * destination and the destination's current full name. Throws on a failed request. */
	transferNode(nodeId: string, oldRepoId: number): Promise<{ number: number; fullName: string }>;
	/** The holding issue a transfer-out left behind, found by the fallback search: the
	 * issue on the holding repo whose timeline carries a TransferredEvent whose
	 * `fromRepository.databaseId` is `repoId` (the docs' TransferredEvent names only the
	 * source REPOSITORY — https://docs.github.com/en/graphql/reference/issues#transferredevent)
	 * and whose createdAt is the transferred issue's original creation time. The docs are
	 * silent on whether a transfer preserves created_at
	 * (https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository),
	 * so a no-match result is a halt-with-reason upstream, never a silent drop. Walks
	 * holding's issues to the END of the list; throws on ambiguity or at the page cap. */
	findTransferredIssue(repoId: number, createdAt: string): Promise<{ nodeId: string; number: number } | undefined>;
	/** A repo's node id (abort needs the holding repo's). */
	repoNodeId(fullName: string): Promise<string>;
	/** The holding repo's labels and milestones, and create-if-absent for the snapshot's. */
	holdingLabels(): Promise<unknown[]>;
	holdingMilestones(): Promise<unknown[]>;
	createHoldingLabel(label: { name: string; color?: string; description?: string }): Promise<void>;
	createHoldingMilestone(milestone: { title: string; state?: string; due_on?: string; description?: string }): Promise<void>;
	/** The open, non-PR issue count on the holding repo. Throws on a failed request. */
	holdingIssues(): Promise<number>;
	holdingMarker(): Promise<{ sha: string; content: HoldingMarker } | undefined>;
	writeHoldingMarker(content: HoldingMarker, sha?: string): Promise<void>;
	deleteHoldingMarker(sha: string): Promise<void>;
	/** DELETE the repo (design #291 §5). Throws on a failed request. */
	repoDelete(fullName: string): Promise<void>;
	/** The npm-provenance check (design #291 §6): the repo's root package.json package
	 * against the registry — whether any visible version is provenance-attested, and the
	 * package names the ack list must cover. Workspace members are taken as declared. */
	npmProvenance(fullName: string): Promise<{ provenance: boolean; packages: string[] }>;
	/** A repo's facts for the create's adoption (GET /repos/{owner}/{repo} — the docs'
	 * "Get a repository"): the id, the canonical name, private, the creation time and
	 * whether discussions are on. Undefined when there is no repo (404); other failures
	 * throw. */
	repoFacts(
		fullName: string
	): Promise<{ id: number; fullName: string; private: boolean; createdAt: string | null; hasDiscussions: boolean | null } | undefined>;
	/** Whether GitHub Actions is enabled on the repo (GET /repos/{owner}/{repo}/actions/
	 * permissions — the docs' "Get GitHub Actions permissions for a repository"), or null
	 * when the read cannot be made (403/404 — the adoption refuses on a null). */
	actionsEnabled(fullName: string): Promise<boolean | null>;
	/** Whether Dependabot security updates (GET /repos/{owner}/{repo}/automated-security-
	 * fixes — 204 when enabled, 404 when not) and vulnerability alerts (the same shape)
	 * are on. */
	dependabotEnabled(fullName: string): Promise<{ securityUpdates: boolean; alerts: boolean }>;
	/** Disable Actions, Dependabot security updates and vulnerability alerts on the repo —
	 * idempotent, so the create's retry can re-apply the quieting (design #291 §4c). */
	quietRepo(fullName: string): Promise<void>;
	/** Create the repo under `fullName`'s owner with the chain's canonical name (design
	 * #291 §4c): private, issues on, discussions off. The QUIETING (Actions, Dependabot
	 * security updates, vulnerability alerts) is a separate idempotent step
	 * ({@link ScrubGithub.quietRepo}), so a failure after the POST leaves a repo that
	 * exists and is recorded as such. Returns the created repo's identity. Throws on a
	 * failed request. */
	repoCreate(fullName: string, opts: { description: string | null; homepage: string | null }): Promise<RepoIdentity>;
	/** The labels and milestones a repo has, and create-if-absent for one — by name, so
	 * they serve the pre-walk restore on the recreated repo as well as holding. */
	labels(fullName: string): Promise<unknown[]>;
	milestones(fullName: string): Promise<unknown[]>;
	createLabel(fullName: string, label: { name: string; color?: string; description?: string }): Promise<void>;
	createMilestone(fullName: string, milestone: { title: string; state?: string; due_on?: string; description?: string }): Promise<void>;
	/** The issue at a number in the repo (design #291 §4c, B3's pre-check read): present
	 * with its node id, its numeric id, body and creation time; `{ gone: true }` when the
	 * number is held by a DELETED issue (410 — a soft-deleted issue keeps its number);
	 * undefined when the number is free (404). Other failures throw. */
	issueAt(
		fullName: string,
		number: number
	): Promise<
		{ gone: true } | { gone: false; nodeId: string; id: number; number: number; body: string | null; createdAt: string } | undefined
	>;
	/** Create an issue with a title and body; the response is the new issue's node id and
	 * number there. Throws on a failed request. */
	createIssue(fullName: string, title: string, body: string): Promise<{ nodeId: string; number: number }>;
	/** Soft-delete an issue BY NODE id (the GraphQL deleteIssue mutation —
	 * https://docs.github.com/en/graphql/reference/mutations#deleteissue, whose
	 * DeleteIssueInput carries issueId): the number keeps its place, later reads answer
	 * 410. Throws on a failed request. */
	deleteIssue(nodeId: string): Promise<void>;
	/** One issue's whole original record, for holding_delete's archive (N4): title, body,
	 * state, timestamps, labels and every comment. Throws on a failed request. */
	issueArchive(
		fullName: string,
		number: number
	): Promise<{
		nodeId: string;
		number: number;
		title: string | null;
		body: string | null;
		state: string;
		createdAt: string | null;
		closedAt: string | null;
		labels: string[];
		comments: Array<{ id: number; author: string; body: string; createdAt: string }>;
	}>;
	/** One issue's lightweight metadata (design #291 §4c, placeholder_delete): its numeric
	 * id, comment count, user content edit count and creation time. */
	issueMeta(
		fullName: string,
		number: number
	): Promise<{ id: string | number; comments: number; userContentEdits: number; createdAt: string }>;
	/** The comments on an issue, oldest first (comment_rebuild's retry check). */
	issueComments(fullName: string, number: number): Promise<Array<{ id: number; body: string }>>;
	/** Add a comment to an issue; the response is the comment's id. */
	addComment(fullName: string, number: number, body: string): Promise<{ id: number }>;
	/** Whether `token` resolves to a COMMIT in the repo (design #291 §4c, D4): the commit
	 * read's `sha` must START WITH the token (GET /repos/{owner}/{repo}/commits/{ref} —
	 * a 422 ref is as absent as a 404), and no branch or tag may be NAMED the token (both
	 * GET /repos/{owner}/{repo}/git/ref/heads/{t} and tags/{t} must 404). */
	commitResolves(fullName: string, token: string): Promise<boolean>;
	/** The repo's default branch, or null when the repo is empty (no branch yet). */
	defaultBranch(fullName: string): Promise<string | null>;
	/** The issue number a comment belongs to (issue_edit's comment check): the REST comment
	 * read (GET /repos/{owner}/{repo}/issues/comments/{id} — a REST comment id is not a
	 * GraphQL node id) and its `issue_url` parsed for the number. */
	commentIssue(fullName: string, commentId: number): Promise<number>;
	/** The issue body and one comment's body, and their updates (issue_edit's targets). */
	issueBody(fullName: string, number: number): Promise<string | null>;
	commentBody(fullName: string, commentId: number): Promise<string>;
	setIssueBody(fullName: string, number: number, body: string): Promise<void>;
	setCommentBody(fullName: string, commentId: number, body: string): Promise<void>;
	/** The relations relink re-applies (design #291 §4c). */
	setIssueState(fullName: string, number: number, state: "open" | "closed"): Promise<void>;
	lockIssue(fullName: string, number: number, reason: string | null): Promise<void>;
	unlockIssue(fullName: string, number: number): Promise<void>;
	pinIssue(nodeId: string): Promise<void>;
	unpinIssue(nodeId: string): Promise<void>;
	setLabels(fullName: string, number: number, labels: string[]): Promise<void>;
	setMilestone(fullName: string, number: number, milestone: number | null): Promise<void>;
	setIssueType(fullName: string, number: number, type: string): Promise<void>;
	/** The issue types the org has (relink's issue_type must name one of these). */
	orgIssueTypes(org: string): Promise<string[]>;
	/** Add the sub-issue relation: the parent's number and the child's numeric id
	 * (POST /repos/{owner}/{repo}/issues/{n}/sub_issues). */
	addSubIssue(fullName: string, parentNumber: number, childId: number): Promise<void>;

	// --- Slice 5: the restore kinds, secret access, dispatch, diff (design #291 §4c) ---

	/** Set the repo's default branch (PATCH /repos/{owner}/{repo} { default_branch }) —
	 * `settings_restore default_branch`, after the agent's push. */
	setDefaultBranch(fullName: string, branch: string): Promise<void>;
	/** PATCH the repo's meta (description, homepage). */
	setRepoMeta(fullName: string, patch: { description?: string | null; homepage?: string | null }): Promise<void>;
	/** PATCH the repo's features (has_issues, has_wiki, has_projects, has_discussions). */
	setRepoFeatures(
		fullName: string,
		patch: { has_issues?: boolean; has_wiki?: boolean; has_projects?: boolean; has_discussions?: boolean }
	): Promise<void>;
	/** PATCH the merge settings and security-and-analysis (design §4c, the `merge` kind). */
	setMergeSettings(fullName: string, patch: Record<string, unknown>): Promise<void>;
	/** PUT the repo's custom properties (PATCH /repos/{owner}/{repo}/properties/values). */
	setCustomProperties(fullName: string, properties: Array<{ property_name: string; value?: unknown }>): Promise<void>;
	/** The repo's Actions variables, name and value (GET /repos/{owner}/{repo}/actions/
	 * variables — the list carries values, per the docs' example response). */
	listVariables(fullName: string): Promise<Array<{ name: string; value: string }>>;
	/** Update one repo Actions variable (PATCH /repos/{owner}/{repo}/actions/variables/
	 * {name}) — the snapshot's value wins (design §4c, Order step 10). */
	updateVariable(fullName: string, name: string, value: string): Promise<void>;
	/** Create one repo Actions variable (POST /repos/{owner}/{repo}/actions/variables). */
	createVariable(fullName: string, v: { name: string; value: string }): Promise<void>;
	/** Create one environment with the detail's actual body fields (POST /repos/{owner}/
	 * {repo}/environments/{name} — the docs' contract is wait_timer, prevent_self_review,
	 * reviewers and deployment_branch_policy); secrets are never restored (design §4c). */
	createEnvironment(fullName: string, name: string, config: EnvironmentConfig): Promise<void>;
	/** Create one environment variable (POST /repos/{owner}/{repo}/environments/{name}/
	 * variables). */
	createEnvironmentVariable(fullName: string, name: string, v: { name: string; value: string }): Promise<void>;
	/** Create one deployment branch policy (POST /repos/{owner}/{repo}/environments/
	 * {name}/deployment-branch-policies { name }). */
	/** Create one deployment branch policy (POST /repos/{owner}/{repo}/environments/
	 * {name}/deployment-branch-policies { name, type } — the type (branch|tag) is kept
	 * from the snapshot). */
	createDeploymentBranchPolicy(fullName: string, name: string, policy: { name: string; type: "branch" | "tag" }): Promise<void>;
	/** The repo's webhook config URLs (GET /repos/{owner}/{repo}/hooks) — the resume
	 * re-apply's dedupe key. */
	/** The repo's webhook TARGET HOSTS only (GET /repos/{owner}/{repo}/hooks — the
	 * config's url is parsed to its host; a full URL never leaves the seam). */
	listWebhookHosts(fullName: string): Promise<string[]>;
	/** The database ids of a repo's issues (open and closed, PRs excluded), bounded to ten
	 * pages — the guard's numeric sub_issue_id resolution. */
	listIssueDatabaseIds(fullName: string): Promise<number[]>;
	/** Create one webhook INACTIVE (POST /repos/{owner}/{repo}/hooks, active: false). */
	/** Create one webhook INACTIVE and SECRETLESS (POST /repos/{owner}/{repo}/hooks,
	 * active: false; the docs' config carries url/content_type/insecure_ssl — the secret
	 * is never sent, it goes on manual.md for re-entry). */
	createWebhook(
		fullName: string,
		hook: { config: { url: string; content_type?: string; insecure_ssl?: string | number }; events?: string[] }
	): Promise<void>;
	/** Invite a direct collaborator with their captured role (PUT /repos/{owner}/{repo}/
	 * collaborators/{username} { permission }). */
	addCollaborator(fullName: string, username: string, permission: string): Promise<void>;
	/** Grant a team access with its captured role (PUT /repos/{owner}/{repo}/teams/{slug}). */
	/** Grant a team access with its captured role
	 * (PUT /orgs/{org}/teams/{team_slug}/repos/{owner}/{repo} — the permission comes from
	 * the snapshot's ladder: pull/triage/push/maintain/admin). */
	addTeam(org: string, slug: string, owner: string, repo: string, permission: string): Promise<void>;
	/** PATCH the repo's Actions permissions (settings_restore actions). */
	/** PUT the repo's Actions permissions — the endpoint's body fields only:
	 * https://docs.github.com/en/rest/actions/permissions#set-github-actions-permissions-for-a-repository */
	setActionsPermissions(
		fullName: string,
		patch: { enabled: boolean; allowed_actions?: "all" | "selected" | "local_only"; sha_pinning_required?: boolean }
	): Promise<void>;
	/** PUT the repo's allowed-actions pattern list
	 * (PUT /repos/{owner}/{repo}/actions/permissions/selected-actions). */
	/** PUT the repo's allowed-actions selection
	 * (PUT /repos/{owner}/{repo}/actions/permissions/selected-actions — the body fields
	 * are github_owned_allowed / verified_allowed / patterns_allowed). */
	setSelectedActions(
		fullName: string,
		selection: { github_owned_allowed?: boolean; verified_allowed?: boolean; patterns_allowed?: string[] }
	): Promise<void>;
	/** The ORG's Actions permissions (the org-policy fallback reads what is allowed). */
	/** The ORG's Actions permissions (the org-policy read): the docs' shape carries
	 * `enabled_repositories` ("all"/"selected"/"none"), not `enabled`.
	 * https://docs.github.com/en/rest/actions/permissions#get-github-actions-permissions-for-an-organization */
	orgActionsPermissions(org: string): Promise<{ enabled_repositories?: "all" | "selected" | "none"; allowed_actions?: string }>;
	/** The repo ids an org secret's or variable's selected-repos list holds
	 * (GET /orgs/{org}/{kind}/{name}/repositories). kind: "actions/secrets" |
	 * "dependabot/secrets" | "actions/variables". */

	/** Replace an org secret's or variable's selected-repos list (PUT …/repositories). */
	/** Grant one org secret's or variable's access to one repository (design §4c): per
	 * item, on the family's own route — never a whole-list PUT, never a live-list read. */
	grantOrgSecretRepo(
		org: string,
		kind: "actions-secret" | "dependabot-secret" | "org-variable",
		name: string,
		repositoryId: number
	): Promise<void>;
	/** Dispatch one workflow (POST /repos/{owner}/{repo}/actions/workflows/{workflow}/
	 * dispatches). The run is bound ONLY by a run id the response returns: the docs' shape
	 * is a bare 204 with no id, so absent means unbound. */
	dispatchWorkflow(
		owner: string,
		repo: string,
		workflow: string,
		ref: string,
		inputs: Record<string, string>
	): Promise<{ runId: number | null }>;
	/** One workflow run's state (GET /repos/{owner}/{repo}/actions/runs/{run_id}). */
	runState(owner: string, repo: string, runId: number): Promise<{ status: string | null; conclusion: string | null }>;
	/** The repo a node id resolves to, for the guard's node-id writes — null when the
	 * lookup cannot settle (the guard refuses). */
	repoNameOfNode(nodeId: string): Promise<string | null>;
	/** The repo's rulesets (GET /repos/{owner}/{repo}/rulesets) — settings_diff records
	 * what is present. */
	listRulesets(fullName: string): Promise<Array<Record<string, unknown>>>;
	/** The branch's protection (GET /repos/{owner}/{repo}/branches/{branch}/protection) —
	 * null when unprotected. */
	/** The branch's protection (GET /repos/{owner}/{repo}/branches/{branch}/protection):
	 * null when unprotected; "unknown" when the read cannot settle (a 403 — the token may
	 * not see it — is NOT the same as unprotected). */
	branchProtection(fullName: string, branch: string): Promise<Record<string, unknown> | null | "unknown">;
}

/** The daemon's implementation: every call gets a fresh Octokit over the scrub credential,
 * bounded by `timeoutMs` (a hung request must not wedge the store mutex other sessions'
 * ops queue behind) — the same bound the id seam carries. */
export function scrubGithub(octokit: () => Octokit, holdingRepo: string, opts: { timeoutMs?: number } = {}): ScrubGithub {
	const split = (fullName: string): { owner: string; repo: string } => {
		const parsed = splitFullName(fullName);
		if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
		return parsed;
	};
	const holding = split(holdingRepo);
	const signal = (): { signal: AbortSignal } | undefined => (opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : undefined);
	return {
		identity: (fullName) => {
			const parsed = split(fullName);
			return repoIdentity(octokit(), `${parsed.owner}/${parsed.repo}`, signal());
		},
		identityById: (id) => repoIdentityById(octokit(), id, signal()),
		maxIssueNumber: (fullName) => {
			const { owner, repo } = split(fullName);
			return maxIssueNumber(octokit(), owner, repo, signal());
		},
		destructionSet: (fullName, repoId) => {
			const { owner, repo } = split(fullName);
			return readDestructionSet(octokit(), owner, repo, repoId, signal());
		},
		readSnapshot: (fullName, repoId, opts) => {
			const { owner, repo } = split(fullName);
			return readSnapshot(octokit(), owner, repo, repoId, { ...withSignal(signal()), ...(opts ?? {}) });
		},
		allIssues: (fullName) => {
			const { owner, repo } = split(fullName);
			return allIssuesOf(octokit(), owner, repo, signal());
		},
		issueNode: (fullName, issueNumber) => {
			const { owner, repo } = split(fullName);
			return issueNodeOf(octokit(), owner, repo, issueNumber, signal());
		},
		transferIssueToHolding: (issueNodeId) => transferIssueOf(octokit(), issueNodeId, holding.owner, holding.repo, signal()),
		issueNodeById: (nodeId) => issueNodeByIdOf(octokit(), nodeId, signal()),
		transferNode: (nodeId, oldRepoId) => transferNodeBack(octokit(), nodeId, oldRepoId, signal()),
		findTransferredIssue: (repoId, createdAt) =>
			findTransferredIssueOf(octokit(), holding.owner, holding.repo, repoId, createdAt, signal()),
		repoNodeId: (fullName) => {
			const { owner, repo } = split(fullName);
			return repoNodeIdOf(octokit(), owner, repo, signal());
		},
		holdingLabels: () => collectList(octokit(), "GET /repos/{owner}/{repo}/labels", { owner: holding.owner, repo: holding.repo }, signal()),
		holdingMilestones: () =>
			collectList(octokit(), "GET /repos/{owner}/{repo}/milestones", { owner: holding.owner, repo: holding.repo, state: "all" }, signal()),
		createHoldingLabel: (label) =>
			req(octokit(), "POST /repos/{owner}/{repo}/labels", { owner: holding.owner, repo: holding.repo, ...label, ...signal() }).then(
				() => undefined
			),
		createHoldingMilestone: (milestone) =>
			req(octokit(), "POST /repos/{owner}/{repo}/milestones", {
				owner: holding.owner,
				repo: holding.repo,
				title: milestone.title,
				...(milestone.state ? { state: milestone.state as "open" | "closed" } : {}),
				...(milestone.due_on ? { due_on: milestone.due_on } : {}),
				...(milestone.description ? { description: milestone.description } : {}),
				...signal()
			}).then(() => undefined),
		holdingIssues: () => holdingIssueCount(octokit(), holding.owner, holding.repo, signal()),
		holdingMarker: () => readHoldingMarker(octokit(), holding.owner, holding.repo, signal()),
		writeHoldingMarker: (content, sha) => writeHoldingMarker(octokit(), holding.owner, holding.repo, content, sha, signal()),
		deleteHoldingMarker: (sha) => deleteHoldingMarkerOf(octokit(), holding.owner, holding.repo, sha, signal()),
		repoDelete: (fullName) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "DELETE /repos/{owner}/{repo}", { owner, repo, ...signal() }).then(() => undefined);
		},
		npmProvenance: (fullName) => npmProvenanceOf(octokit(), fullName, signal()),
		repoFacts: (fullName) => repoFactsOf(octokit(), fullName, signal()),
		dependabotEnabled: (fullName) => {
			const parsed = splitFullName(fullName);
			if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
			// Automated security fixes answer 200 {enabled, paused} (the docs' "Check if
			// automated security fixes are enabled for a repository",
			// https://docs.github.com/en/rest/repos/repos#check-if-automated-security-fixes-are-enabled-for-a-repository):
			// the state rides in the BODY, not the status code. A 404 means the feature is
			// not available for the repo — treat it as off.
			const securityFixes = req(octokit(), "GET /repos/{owner}/{repo}/automated-security-fixes", {
				owner: parsed.owner,
				repo: parsed.repo,
				...withSignal(signal())
			})
				.then((res) => {
					const data = res.data as { enabled?: unknown };
					return data.enabled === true;
				})
				.catch((err) => {
					if ((err as { status?: number }).status === 404) return false;
					throw err;
				});
			// Vulnerability alerts answer 204 (enabled) / 404 (disabled).
			const alerts = req(octokit(), "GET /repos/{owner}/{repo}/vulnerability-alerts", {
				owner: parsed.owner,
				repo: parsed.repo,
				...withSignal(signal())
			})
				.then(() => true)
				.catch((err) => {
					if ((err as { status?: number }).status === 404) return false;
					throw err;
				});
			return Promise.all([securityFixes, alerts]).then(([securityUpdates, on]) => ({ securityUpdates, alerts: on }));
		},
		actionsEnabled: (fullName) => {
			const parsed = splitFullName(fullName);
			if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
			return req(octokit(), "GET /repos/{owner}/{repo}/actions/permissions", {
				owner: parsed.owner,
				repo: parsed.repo,
				...withSignal(signal())
			})
				.then((res) => {
					const data = res.data as { enabled?: unknown };
					return data.enabled === true;
				})
				.catch((err) => {
					const status = (err as { status?: number }).status;
					if (status === 403 || status === 404) return null; // unverifiable: the adoption refuses
					throw err;
				});
		},
		quietRepo: (fullName) => quietRepoOf(octokit(), fullName, signal()),
		repoCreate: (fullName, opts) => repoCreateOf(octokit(), fullName, opts, signal()),
		labels: (fullName) => {
			const { owner, repo } = split(fullName);
			return collectList(octokit(), "GET /repos/{owner}/{repo}/labels", { owner, repo }, signal());
		},
		milestones: (fullName) => {
			const { owner, repo } = split(fullName);
			return collectList(octokit(), "GET /repos/{owner}/{repo}/milestones", { owner, repo, state: "all" }, signal());
		},
		createLabel: (fullName, label) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/labels", { owner, repo, ...label, ...signal() }).then(() => undefined);
		},
		issueAt: (fullName, number) => {
			const { owner, repo } = split(fullName);
			return issueAtOf(octokit(), owner, repo, number, signal());
		},
		createIssue: (fullName, title, body) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/issues", { owner, repo, title, body, ...withSignal(signal()) }).then((res) => {
				const data = res.data as { node_id?: unknown; number?: unknown };
				if (typeof data.node_id !== "string" || typeof data.number !== "number")
					throw new Error("the create-issue response carried no node id or number");
				return { nodeId: data.node_id, number: data.number };
			});
		},
		deleteIssue: (nodeId) =>
			req(octokit(), "POST /graphql", {
				query: `mutation($issueId:ID!){deleteIssue(input:{issueId:$issueId}){clientMutationId}}`,
				variables: { issueId: nodeId },
				...withSignal(signal())
			}).then((res) => {
				const data = res.data as { errors?: unknown };
				if (data?.errors !== undefined)
					throw new GraphqlNoDataError(
						`the issue could not be deleted (${JSON.stringify(data.errors)})`,
						data.errors as Array<Record<string, unknown>>
					);
			}),
		issueArchive: (fullName, number) => {
			const { owner, repo } = split(fullName);
			return issueArchiveOf(octokit(), owner, repo, number, signal());
		},
		issueMeta: (fullName, number) => {
			const { owner, repo } = split(fullName);
			return issueMetaOf(octokit(), owner, repo, number, signal());
		},
		issueComments: (fullName, number) => {
			const { owner, repo } = split(fullName);
			return collectList(
				octokit(),
				"GET /repos/{owner}/{repo}/issues/{issue_number}/comments",
				{ owner, repo, issue_number: number },
				signal()
			).then((items) =>
				(items as Array<Record<string, unknown>>)
					.filter((c) => typeof c.id === "number" && typeof c.body === "string")
					.map((c) => ({ id: c.id as number, body: c.body as string }))
			);
		},
		addComment: (fullName, number, body) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
				owner,
				repo,
				issue_number: number,
				body,
				...withSignal(signal())
			}).then((res) => {
				const data = res.data as { id?: unknown };
				if (typeof data.id !== "number") throw new Error("the comment response carried no id");
				return { id: data.id };
			});
		},
		commitResolves: (fullName, token) => {
			const { owner, repo } = split(fullName);
			const refMissing = async (ref: string): Promise<boolean> => {
				try {
					await req(octokit(), "GET /repos/{owner}/{repo}/git/ref/{ref}", { owner, repo, ref, ...withSignal(signal()) });
					return false; // the branch or tag exists: the token is not a sha
				} catch (err) {
					if ((err as { status?: number }).status === 404) return true;
					throw err;
				}
			};
			return req(octokit(), "GET /repos/{owner}/{repo}/commits/{ref}", { owner, repo, ref: token, ...withSignal(signal()) })
				.then((res) => {
					const data = res.data as { sha?: unknown };
					// The commit read also resolves branch and tag names — the answer must be a
					// COMMIT whose sha starts with the token, and nothing may be NAMED it.
					if (typeof data.sha !== "string" || !data.sha.startsWith(token)) return false;
					return refMissing(`heads/${token}`).then((noBranch) => (noBranch ? refMissing(`tags/${token}`) : false));
				})
				.catch((err) => {
					const status = (err as { status?: number }).status;
					if (status === 404 || status === 422) return false; // no such commit, or not a sha
					throw err;
				});
		},
		defaultBranch: (fullName) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "GET /repos/{owner}/{repo}", { owner, repo, ...withSignal(signal()) }).then((res) => {
				const data = res.data as { default_branch?: unknown };
				return typeof data.default_branch === "string" && data.default_branch ? data.default_branch : null;
			});
		},
		commentIssue: (fullName, commentId) => {
			const { owner, repo } = split(fullName);
			// A REST comment id is not a GraphQL node id: the REST comment read carries
			// issue_url (https://docs.github.com/en/rest/issues/comments#get-an-issue-comment).
			return req(octokit(), "GET /repos/{owner}/{repo}/issues/comments/{comment_id}", {
				owner,
				repo,
				comment_id: commentId,
				...withSignal(signal())
			}).then((res) => {
				const data = res.data as { issue_url?: unknown };
				if (typeof data.issue_url !== "string") throw new Error(`comment ${commentId}'s issue_url is missing`);
				const m = /\/issues\/(\d+)$/.exec(data.issue_url);
				if (!m) throw new Error(`comment ${commentId}'s issue_url (${data.issue_url}) carries no issue number`);
				return Number(m[1]);
			});
		},
		issueBody: (fullName, number) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "GET /repos/{owner}/{repo}/issues/{issue_number}", {
				owner,
				repo,
				issue_number: number,
				...withSignal(signal())
			}).then((res) => {
				const data = res.data as { body?: unknown };
				return typeof data.body === "string" ? data.body : null;
			});
		},
		commentBody: (fullName, commentId) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "GET /repos/{owner}/{repo}/issues/comments/{comment_id}", {
				owner,
				repo,
				comment_id: commentId,
				...withSignal(signal())
			}).then((res) => {
				const data = res.data as { body?: unknown };
				if (typeof data.body !== "string") throw new Error("the comment response carried no body");
				return data.body;
			});
		},
		setIssueBody: (fullName, number, body) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}/issues/{issue_number}", {
				owner,
				repo,
				issue_number: number,
				body,
				...withSignal(signal())
			}).then(() => undefined);
		},
		setCommentBody: (fullName, commentId, body) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}", {
				owner,
				repo,
				comment_id: commentId,
				body,
				...withSignal(signal())
			}).then(() => undefined);
		},
		setIssueState: (fullName, number, state) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}/issues/{issue_number}", {
				owner,
				repo,
				issue_number: number,
				state,
				...withSignal(signal())
			}).then(() => undefined);
		},
		lockIssue: (fullName, number, reason) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PUT /repos/{owner}/{repo}/issues/{issue_number}/lock", {
				owner,
				repo,
				issue_number: number,
				...(reason ? { lock_reason: reason as "off-topic" | "too heated" | "resolved" | "spam" } : {}),
				...withSignal(signal())
			}).then(() => undefined);
		},
		unlockIssue: (fullName, number) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "DELETE /repos/{owner}/{repo}/issues/{issue_number}/lock", {
				owner,
				repo,
				issue_number: number,
				...withSignal(signal())
			}).then(() => undefined);
		},
		pinIssue: (nodeId) =>
			req(octokit(), "POST /graphql", {
				query: `mutation($issueId:ID!){pinIssue(input:{issueId:$issueId}){issue{id}}}`,
				variables: { issueId: nodeId },
				...withSignal(signal())
			})
				// The GraphQL envelope is dynamic by nature; the narrowing here is the parse.
				.then(({ data }) => {
					const envelope = data as { errors?: Array<Record<string, unknown>> } | undefined;
					if (envelope?.errors !== undefined) throw new GraphqlNoDataError(`pin issue ${nodeId}`, envelope.errors);
				}),
		unpinIssue: (nodeId) =>
			req(octokit(), "POST /graphql", {
				query: `mutation($issueId:ID!){unpinIssue(input:{issueId:$issueId}){issue{id}}}`,
				variables: { issueId: nodeId },
				...withSignal(signal())
			})
				// The GraphQL envelope is dynamic by nature; the narrowing here is the parse.
				.then(({ data }) => {
					const envelope = data as { errors?: Array<Record<string, unknown>> } | undefined;
					if (envelope?.errors !== undefined) throw new GraphqlNoDataError(`unpin issue ${nodeId}`, envelope.errors);
				}),
		setLabels: (fullName, number, labels) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}/issues/{issue_number}", {
				owner,
				repo,
				issue_number: number,
				labels,
				...withSignal(signal())
			}).then(() => undefined);
		},
		setMilestone: (fullName, number, milestone) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}/issues/{issue_number}", {
				owner,
				repo,
				issue_number: number,
				milestone,
				...withSignal(signal())
			}).then(() => undefined);
		},
		setIssueType: (fullName, number, type) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}/issues/{issue_number}", {
				owner,
				repo,
				issue_number: number,
				type,
				...withSignal(signal())
			}).then(() => undefined);
		},
		orgIssueTypes: (org) =>
			req(octokit(), "GET /orgs/{org}/issue-types", { org, ...withSignal(signal()) }).then((res) => {
				const data = res.data as unknown;
				const items = Array.isArray(data) ? data : ((data as { issue_types?: unknown[] })?.issue_types ?? []);
				return items.map((t) => String((t as { name?: unknown }).name ?? "")).filter(Boolean);
			}),
		addSubIssue: (fullName, parentNumber, childId) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues", {
				owner,
				repo,
				issue_number: parentNumber,
				sub_issue_id: childId,
				...withSignal(signal())
			}).then(() => undefined);
		},
		createMilestone: (fullName, milestone) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/milestones", {
				owner,
				repo,
				title: milestone.title,
				...(milestone.state ? { state: milestone.state as "open" | "closed" } : {}),
				...(milestone.due_on ? { due_on: milestone.due_on } : {}),
				...(milestone.description ? { description: milestone.description } : {}),
				...signal()
			}).then(() => undefined);
		},

		// --- Slice 5: the restore kinds, secret access, dispatch, diff (design #291 §4c) ---

		setDefaultBranch: (fullName, branch) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}", { owner, repo, default_branch: branch, ...withSignal(signal()) }).then(
				() => undefined
			);
		},
		setRepoMeta: (fullName, patch) => {
			const { owner, repo } = split(fullName);
			const body = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null));
			return req(octokit(), "PATCH /repos/{owner}/{repo}", { owner, repo, ...body, ...withSignal(signal()) }).then(() => undefined);
		},
		setRepoFeatures: (fullName, patch) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}", { owner, repo, ...patch, ...withSignal(signal()) }).then(() => undefined);
		},
		setMergeSettings: (fullName, patch) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}", { owner, repo, ...patch, ...withSignal(signal()) }).then(() => undefined);
		},
		setCustomProperties: (fullName, properties) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}/properties/values", {
				owner,
				repo,
				properties: properties as Array<{ property_name: string; value: string | string[] | null }>,
				...withSignal(signal())
			}).then(() => undefined);
		},
		listVariables: async (fullName) => {
			const { owner, repo } = split(fullName);
			// The list response is an OBJECT carrying the variables array (the docs' shape),
			// so the pagination reads .variables off each page.
			const out: Array<{ name: string; value: string }> = [];
			for (let page = 1; page <= 10; page++) {
				const res = await req(octokit(), "GET /repos/{owner}/{repo}/actions/variables", {
					owner,
					repo,
					per_page: 100,
					page,
					...withSignal(signal())
				});
				const vars = res.data.variables ?? [];
				for (const v of vars) {
					const name = String(v.name ?? "");
					if (name !== "") out.push({ name, value: String(v.value ?? "") });
				}
				if (vars.length < 100) return out;
			}
			throw new Error("GET /repos/{owner}/{repo}/actions/variables has more than 1000 items");
		},
		updateVariable: (fullName, name, value) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}/actions/variables/{name}", {
				owner,
				repo,
				name,
				value,
				...withSignal(signal())
			}).then(() => undefined);
		},
		createVariable: (fullName, v) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/actions/variables", {
				owner,
				repo,
				name: v.name,
				value: v.value,
				...withSignal(signal())
			}).then(() => undefined);
		},
		createEnvironment: (fullName, name, config) => {
			const { owner, repo } = split(fullName);
			// The endpoint's body contract (the docs' "Create or update an environment",
			// https://docs.github.com/en/rest/deployments/environments#create-or-update-an-environment):
			// wait_timer, prevent_self_review, reviewers, deployment_branch_policy. Everything
			// else the detail carries (ids, urls, timestamps) is server-assigned and must not
			// be sent back.
			return req(octokit(), "PUT /repos/{owner}/{repo}/environments/{environment_name}", {
				owner,
				repo,
				environment_name: name,
				...(config.wait_timer !== undefined ? { wait_timer: config.wait_timer } : {}),
				...(config.prevent_self_review !== undefined ? { prevent_self_review: config.prevent_self_review } : {}),
				...(config.reviewers !== undefined ? { reviewers: config.reviewers } : {}),
				...(config.deployment_branch_policy !== undefined ? { deployment_branch_policy: config.deployment_branch_policy } : {}),
				...withSignal(signal())
			}).then(() => undefined);
		},
		createEnvironmentVariable: (fullName, name, v) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/environments/{environment_name}/variables", {
				owner,
				repo,
				environment_name: name,
				name: v.name,
				value: v.value,
				...withSignal(signal())
			}).then(() => undefined);
		},
		createDeploymentBranchPolicy: (fullName, name, policy) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/environments/{environment_name}/deployment-branch-policies", {
				owner,
				repo,
				environment_name: name,
				name: policy.name,
				type: policy.type,
				...withSignal(signal())
			}).then(() => undefined);
		},
		listIssueDatabaseIds: (fullName) => {
			const { owner, repo } = split(fullName);
			return collectList(octokit(), "GET /repos/{owner}/{repo}/issues", { owner, repo, state: "all" }, signal()).then((items) =>
				(items as Array<Record<string, unknown>>)
					.filter((i) => i.pull_request === undefined && typeof i.id === "number")
					.map((i) => i.id as number)
			);
		},
		listWebhookHosts: (fullName) => {
			const { owner, repo } = split(fullName);
			return collectList(octokit(), "GET /repos/{owner}/{repo}/hooks", { owner, repo }, signal()).then((items) =>
				(items as Array<Record<string, unknown>>)
					.map((h) => {
						const url = String(((h.config ?? {}) as Record<string, unknown>).url ?? "");
						try {
							return new URL(url).host;
						} catch {
							return "";
						}
					})
					.filter(Boolean)
			);
		},
		createWebhook: (fullName, hook) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/hooks", {
				owner,
				repo,
				name: "web",
				// The secret is deliberately NOT sent (design #291 §4c): a masked secret
				// would 422, a real one never belongs in a restore — manual.md carries it.
				config: {
					url: hook.config.url,
					...(hook.config.content_type !== undefined ? { content_type: hook.config.content_type } : {}),
					...(hook.config.insecure_ssl !== undefined ? { insecure_ssl: hook.config.insecure_ssl } : {})
				},
				...(hook.events !== undefined ? { events: hook.events } : {}),
				active: false, // recreated inactive (design #291 §4c): the agent turns it on
				...withSignal(signal())
			}).then(() => undefined);
		},
		addCollaborator: (fullName, username, permission) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PUT /repos/{owner}/{repo}/collaborators/{username}", {
				owner,
				repo,
				username,
				permission,
				...withSignal(signal())
			}).then(() => undefined);
		},
		addTeam: (org, slug, owner, repo, permission) => {
			// The docs' team-repo access route (the service maps the snapshot's ladder):
			// https://docs.github.com/en/rest/teams/teams#add-or-update-team-repository-permissions
			return req(octokit(), "PUT /orgs/{org}/teams/{team_slug}/repos/{owner}/{repo}", {
				org,
				team_slug: slug,
				owner,
				repo,
				permission,
				...withSignal(signal())
			}).then(() => undefined);
		},
		setActionsPermissions: (fullName, patch) => {
			const { owner, repo } = split(fullName);
			// The docs' endpoint is PUT ("Set GitHub Actions permissions for a repository"):
			// https://docs.github.com/en/rest/actions/permissions#set-github-actions-permissions-for-a-repository
			return req(octokit(), "PUT /repos/{owner}/{repo}/actions/permissions", {
				owner,
				repo,
				enabled: patch.enabled,
				...(patch.allowed_actions !== undefined ? { allowed_actions: patch.allowed_actions } : {}),
				...(patch.sha_pinning_required !== undefined ? { sha_pinning_required: patch.sha_pinning_required } : {}),
				...withSignal(signal())
			}).then(() => undefined);
		},
		setSelectedActions: (fullName, selection) => {
			const { owner, repo } = split(fullName);
			// The docs' body fields ("Set allowed actions for a repository"):
			// https://docs.github.com/en/rest/actions/permissions#set-allowed-actions-for-a-repository
			return req(octokit(), "PUT /repos/{owner}/{repo}/actions/permissions/selected-actions", {
				owner,
				repo,
				...(selection.github_owned_allowed !== undefined ? { github_owned_allowed: selection.github_owned_allowed } : {}),
				...(selection.verified_allowed !== undefined ? { verified_allowed: selection.verified_allowed } : {}),
				...(selection.patterns_allowed !== undefined ? { patterns_allowed: selection.patterns_allowed } : {}),
				...withSignal(signal())
			}).then(() => undefined);
		},
		orgActionsPermissions: (org) =>
			req(octokit(), "GET /orgs/{org}/actions/permissions", { org, ...withSignal(signal()) }).then((res) => res.data),
		// The per-item grants (design §4c, secret_access): the snapshot is the authority, so
		// the broker never reads the live list and never PUTs a whole one — one repository
		// is added per call, on the family's own route:
		// https://docs.github.com/en/rest/actions/secrets#add-selected-repository-to-an-organization-secret
		// https://docs.github.com/en/rest/dependabot/secrets#add-selected-repository-to-an-organization-secret
		// https://docs.github.com/en/rest/actions/variables#add-selected-repository-to-an-organization-variable
		grantOrgSecretRepo: (org, kind, name, repositoryId) => {
			const routes = {
				"actions-secret": "PUT /orgs/{org}/actions/secrets/{secret_name}/repositories/{repository_id}",
				"dependabot-secret": "PUT /orgs/{org}/dependabot/secrets/{secret_name}/repositories/{repository_id}",
				"org-variable": "PUT /orgs/{org}/actions/variables/{name}/repositories/{repository_id}"
			} as const;
			const route = routes[kind];
			const params =
				kind === "org-variable"
					? { org, name, repository_id: repositoryId, ...withSignal(signal()) }
					: { org, secret_name: name, repository_id: repositoryId, ...withSignal(signal()) };
			return req(octokit(), route, params).then(() => undefined);
		},
		dispatchWorkflow: (owner, repo, workflow, ref, inputs) =>
			req(octokit(), "POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches", {
				owner,
				repo,
				workflow_id: workflow,
				ref,
				inputs,
				// The docs' body field ("Whether the response should include the workflow
				// run ID and URLs"): https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event
				return_run_details: true,
				...withSignal(signal())
			}).then((res) => {
				// The run is bound ONLY by the run id the response returns (design §4c):
				// the docs' 200 body carries workflow_run_id; a 204 (no run details) is
				// unbound and can never satisfy the onboarding requirement.
				const runId = res.data?.workflow_run_id;
				return { runId: typeof runId === "number" && Number.isInteger(runId) ? runId : null };
			}),
		runState: (owner, repo, runId) =>
			req(octokit(), "GET /repos/{owner}/{repo}/actions/runs/{run_id}", { owner, repo, run_id: runId, ...withSignal(signal()) }).then(
				(res) => {
					const data = res.data as { status?: unknown; conclusion?: unknown };
					return {
						status: typeof data.status === "string" ? data.status : null,
						conclusion: typeof data.conclusion === "string" ? data.conclusion : null
					};
				}
			),
		repoNameOfNode: (nodeId) =>
			req(octokit(), "POST /graphql", {
				// DiscussionComment, CommitComment and PullRequestReview nodes resolve to
				// their repository too (finding: don't over-block — the guard refuses only
				// when the repo IS a chain's repo or holding).
				query: `query($id:ID!){node(id:$id){__typename ... on Repository{owner{login} name} ... on Issue{repository{owner{login} name}} ... on PullRequest{repository{owner{login} name}} ... on IssueComment{repository{owner{login} name}} ... on PullRequestReviewComment{repository{owner{login} name}} ... on PullRequestReviewThread{repository{owner{login} name}} ... on DiscussionComment{discussion{repository{owner{login} name}}} ... on CommitComment{repository{owner{login} name}} ... on PullRequestReview{repository{owner{login} name}}}}`,
				variables: { id: nodeId },
				...withSignal(signal())
			}).then((res) => {
				// The GraphQL envelope is dynamic by nature; this narrowing is the parse.
				const envelope = res.data as
					| {
							data?: {
								node?: {
									repository?: { owner?: { login?: unknown }; name?: unknown };
									discussion?: { repository?: { owner?: { login?: unknown }; name?: unknown } };
									owner?: { login?: unknown };
									name?: unknown;
								};
							};
							errors?: unknown;
					  }
					| undefined;
				if (envelope?.errors !== undefined) return null; // the guard refuses an unsettled lookup
				const node = envelope?.data?.node;
				if (!node) return null;
				// A DiscussionComment reaches its repository through .discussion (GitHub's
				// schema has no direct repository field on it); the other kinds carry
				// .repository directly; a Repository node is the repo itself.
				const repository = node.repository ?? node.discussion?.repository ?? { owner: node.owner, name: node.name };
				const login = repository.owner?.login;
				if (typeof login !== "string" || typeof repository.name !== "string") return null;
				return `${login}/${repository.name}`.toLowerCase();
			}),
		listRulesets: (fullName) => {
			const { owner, repo } = split(fullName);
			return collectList(octokit(), "GET /repos/{owner}/{repo}/rulesets", { owner, repo }, signal()).then(
				(items) => items as Array<Record<string, unknown>>
			);
		},
		branchProtection: (fullName, branch) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "GET /repos/{owner}/{repo}/branches/{branch}/protection", { owner, repo, branch, ...withSignal(signal()) })
				.then((res) => res.data as Record<string, unknown>)
				.catch((err) => {
					const status = (err as { status?: number }).status;
					if (status === 404) return null; // unprotected
					if (status === 403) return "unknown"; // the token cannot see it: NOT the same as unprotected
					throw err;
				});
		}
	};
}

// ---- The seam's local implementations over the injected client. The pure ones live in
// src/core/verbs/scrub/; these are small enough to stay beside the seam.

async function collectList(
	octokit: Octokit,
	route: string,
	params: Record<string, unknown>,
	signal: { signal: AbortSignal } | undefined,
	pages = 10
): Promise<unknown[]> {
	const items: unknown[] = [];
	for (let page = 1; page <= pages; page++) {
		const res = await octokit.request(route, { ...params, per_page: 100, page, ...(signal ?? {}) });
		const data = res.data as unknown;
		const pageItems = Array.isArray(data)
			? data
			: ((data as { labels?: unknown[]; milestones?: unknown[] })?.labels ?? (data as { milestones?: unknown[] })?.milestones ?? []);
		items.push(...pageItems);
		if (pageItems.length < 100) return items;
	}
	throw new Error(`${route} has more than ${pages * 100} items`);
}

/** The issue count over EVERY issue (open and closed — closed issues are destroyed just
 * as dead), PRs excluded. Paginates to the END of the list (large repos are in scope — a
 * cap here would make a big repo unscrubbable), so the read only ends on a short page. */
async function allIssuesOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ count: number; lowest: number | undefined }> {
	let count = 0;
	let lowest: number | undefined;
	for (let page = 1; ; page++) {
		const res = await octokit.request("GET /repos/{owner}/{repo}/issues", {
			owner,
			repo,
			state: "all",
			per_page: 100,
			page,
			...(signal ?? {})
		});
		const data = Array.isArray(res.data) ? (res.data as Array<{ number?: unknown; pull_request?: unknown }>) : [];
		for (const item of data) {
			if (typeof item.number !== "number" || item.pull_request !== undefined) continue;
			count++;
			lowest = lowest === undefined ? item.number : Math.min(lowest, item.number);
		}
		if (data.length < 100) return { count, lowest };
	}
}

/** An issue's node id, its repository's numeric database id, and its creation time — one
 * GraphQL query. The docs' Issue.id is the node id (a string); the numeric id is
 * Repository.databaseId (https://docs.github.com/en/graphql/reference/objects#issue). */
async function issueNodeOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	issueNumber: number,
	signal: { signal: AbortSignal } | undefined
): Promise<{ nodeId: string; repoId: number; createdAt: string }> {
	const res = (await octokit.request("POST /graphql", {
		query: `query($owner:String!$repo:String!$number:Int!){repository(owner:$owner name:$repo){databaseId issue(number:$number){id createdAt}}}`,
		variables: { owner, repo, number: issueNumber },
		...(signal ?? {})
	})) as { data?: unknown };
	const data = res.data as
		{ data?: { repository?: { databaseId?: unknown; issue?: { id?: unknown; createdAt?: unknown } } }; errors?: unknown } | undefined;
	const repository = data?.data?.repository;
	const nodeId = repository?.issue?.id;
	const repoId = repository?.databaseId;
	const createdAt = repository?.issue?.createdAt;
	if (data?.errors !== undefined || typeof nodeId !== "string" || typeof repoId !== "number" || typeof createdAt !== "string")
		throw new GraphqlNoDataError(
			`the issue's node could not be read (${JSON.stringify(data?.errors ?? "no data")})`,
			(data?.errors as Array<Record<string, unknown>>) ?? []
		);
	return { nodeId, repoId, createdAt };
}

/** The issue transfer: the GraphQL `transferIssue` mutation (there is no REST issue
 * transfer — https://docs.github.com/en/graphql/reference/mutations#transferissue). The
 * issue's node id is the one the service already checked (it is NOT re-read by number —
 * a re-read could pick up a different issue), the destination repo's node id is the
 * input's `repositoryId`, and the payload's `issue` is the transferred issue in its new
 * repository, with its node id and number there. */
async function transferIssueOf(
	octokit: Octokit,
	issueNodeId: string,
	targetOwner: string,
	targetRepo: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ nodeId: string; number: number }> {
	const targetRepoNodeId = await repoNodeIdOf(octokit, targetOwner, targetRepo, signal);
	const res = (await octokit.request("POST /graphql", {
		query: `mutation($issueId:ID!$repositoryId:ID!){transferIssue(input:{issueId:$issueId repositoryId:$repositoryId}){issue{id number}}}`,
		variables: { issueId: issueNodeId, repositoryId: targetRepoNodeId },
		...(signal ?? {})
	})) as { data?: unknown };
	const data = res.data as { data?: { transferIssue?: { issue?: { id?: unknown; number?: unknown } } }; errors?: unknown } | undefined;
	const nodeId = data?.data?.transferIssue?.issue?.id;
	const number = data?.data?.transferIssue?.issue?.number;
	if (data?.errors !== undefined || typeof nodeId !== "string" || typeof number !== "number")
		throw new GraphqlNoDataError(
			`the transfer could not be read (${JSON.stringify(data?.errors ?? "no data")})`,
			(data?.errors as Array<Record<string, unknown>>) ?? []
		);
	return { nodeId, number };
}

/** The abort transfer back, addressed by the OLD REPO's id: GET /repositories/{id} (the
 * docs' "Get a repository using the repository ID") resolves the id's CURRENT name — a
 * rename follows it, a squatter at the old name does not exist here — the destination's
 * node id is resolved from that name, and the mutation names it. A gone id throws 404
 * (refundable). */
async function transferNodeBack(
	octokit: Octokit,
	nodeId: string,
	oldRepoId: number,
	signal: { signal: AbortSignal } | undefined
): Promise<{ number: number; fullName: string }> {
	const dest = await repoIdentityById(octokit, oldRepoId, signal);
	if (!dest)
		throw Object.assign(new Error(`the chain's old repo (id ${oldRepoId}) is gone — the transfer back has nowhere to land`), {
			status: 404
		});
	const destParts = splitFullName(dest.fullName);
	if (!destParts) throw new Error(`"${dest.fullName}" is not an owner/repo name`);
	const targetRepoNodeId = await repoNodeIdOf(octokit, destParts.owner, destParts.repo, signal);
	const res = (await octokit.request("POST /graphql", {
		query: `mutation($issueId:ID!$repositoryId:ID!){transferIssue(input:{issueId:$issueId repositoryId:$repositoryId}){issue{number}}}`,
		variables: { issueId: nodeId, repositoryId: targetRepoNodeId },
		...(signal ?? {})
	})) as { data?: unknown };
	const data = res.data as { data?: { transferIssue?: { issue?: { number?: unknown } } }; errors?: unknown } | undefined;
	const number = data?.data?.transferIssue?.issue?.number;
	if (data?.errors !== undefined || typeof number !== "number")
		throw new GraphqlNoDataError(
			`the transfer back could not be read (${JSON.stringify(data?.errors ?? "no data")})`,
			(data?.errors as Array<Record<string, unknown>>) ?? []
		);
	return { number, fullName: dest.fullName };
}

/** GET a repo by its numeric id (GET /repositories/{id}), or undefined when there is none
 * (404). Any other failure propagates. */
async function repoIdentityById(
	octokit: Octokit,
	id: number,
	signal: { signal: AbortSignal } | undefined
): Promise<RepoIdentity | undefined> {
	try {
		const res = await octokit.request("GET /repositories/{repo_id}", { repo_id: id, ...(signal ?? {}) });
		const data = res.data as { id?: unknown; full_name?: unknown };
		if (typeof data.id !== "number" || typeof data.full_name !== "string") return undefined;
		return { id: data.id, fullName: data.full_name };
	} catch (err) {
		if ((err as { status?: number }).status === 404) return undefined;
		throw err;
	}
}

/** Where an issue node lives now: node(id) resolved
 * (https://docs.github.com/en/graphql/reference/objects#node), with the issue's number
 * and its repository's numeric database id. GraphQL errors or no data return undefined
 * (the caller falls back to the event search); a network failure throws. */
async function issueNodeByIdOf(
	octokit: Octokit,
	nodeId: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ nodeId: string; number: number; repoDatabaseId: number } | undefined> {
	const res = (await octokit.request("POST /graphql", {
		query: `query($id:ID!){node(id:$id){... on Issue{id number repository{databaseId}}}}`,
		variables: { id: nodeId },
		...(signal ?? {})
	})) as { data?: unknown };
	// Only a PROVEN absence counts as gone (design §4c): a GraphQL `NOT_FOUND` error type,
	// or a node-less response with no errors (the docs' node lookup returns data.node =
	// null for an id that does not exist). Anything else — a server error, a rate limit,
	// a shape the code does not recognise — must refuse with "outcome unknown", never
	// masquerade as gone: the callers treat gone as "the earlier write landed".
	const data = res.data as
		| {
				data?: { node?: { id?: unknown; number?: unknown; repository?: { databaseId?: unknown } } | null };
				errors?: Array<{ type?: unknown; message?: unknown }>;
		  }
		| undefined;
	if (data?.errors !== undefined) {
		const notFound = data.errors.some((e) => e.type === "NOT_FOUND");
		if (!notFound)
			throw Object.assign(
				new Error(
					`the node read gave an unsettled outcome (outcome unknown: ${data.errors.map((e) => String(e.message ?? e.type)).join("; ")})`
				),
				{
					outcomeUnknown: true
				}
			);
		return undefined; // NOT_FOUND: the node id does not exist
	}
	const node = data?.data?.node;
	if (!node) return undefined; // a clean response with no node: the id does not exist
	if (typeof node.id !== "string" || typeof node.number !== "number" || typeof node.repository?.databaseId !== "number")
		throw Object.assign(new Error("the node read gave a shape this broker does not recognise (outcome unknown)"), { outcomeUnknown: true });
	return { nodeId: node.id, number: node.number, repoDatabaseId: node.repository.databaseId };
}

/**
 * The holding issue a transfer-out left behind (the adoption's fallback search). The
 * GraphQL TransferredEvent names the source as `fromRepository` (nullable; the docs'
 * TransferredEvent object — https://docs.github.com/en/graphql/reference/issues#transferredevent),
 * and the docs are silent on whether created_at survives the transfer
 * (https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository),
 * so a no-match is a halt upstream, never a silent drop. Walks holding's issues to the
 * END of the list, capped at ADOTION_PAGES full pages — hitting the cap throws (never a
 * "no match" while a page remains).
 */
const ADOPTION_PAGES = 20;
async function findTransferredIssueOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	repoId: number,
	createdAt: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ nodeId: string; number: number } | undefined> {
	const query = `query($owner:String!$repo:String!$cursor:String){repository(owner:$owner name:$repo){issues(first:100 after:$cursor){pageInfo{hasNextPage endCursor} nodes{id number createdAt timelineItems(first:10 itemTypes:[TRANSFERRED_EVENT]){nodes{... on TransferredEvent{fromRepository{databaseId}}}}}}}}`;
	const matches: Array<{ nodeId: string; number: number }> = [];
	let cursor: string | undefined;
	for (let page = 0; page < ADOPTION_PAGES; page++) {
		const res = (await octokit.request("POST /graphql", { query, variables: { owner, repo, cursor }, ...(signal ?? {}) })) as {
			data?: unknown;
		};
		const data = res.data as
			| {
					data?: { repository?: { issues?: { pageInfo?: { hasNextPage?: unknown; endCursor?: unknown }; nodes?: unknown[] } } };
					errors?: unknown;
			  }
			| undefined;
		const conn = data?.data?.repository?.issues;
		if (data?.errors !== undefined || !conn)
			throw new GraphqlNoDataError(
				`holding's issues could not be read (${JSON.stringify(data?.errors ?? "no data")})`,
				(data?.errors as Array<Record<string, unknown>>) ?? []
			);
		for (const node of (conn.nodes ?? []) as Array<Record<string, unknown>>) {
			const id = node.id;
			const number = node.number;
			if (typeof id !== "string" || typeof number !== "number") continue;
			if (node.createdAt !== createdAt) continue;
			const events = ((node.timelineItems as { nodes?: unknown[] })?.nodes ?? []) as Array<Record<string, unknown>>;
			const fromRepo = events.some((e) => (e.fromRepository as { databaseId?: unknown })?.databaseId === repoId);
			if (fromRepo) matches.push({ nodeId: id, number });
		}
		if (conn.pageInfo?.hasNextPage !== true) {
			if (matches.length === 1) return matches[0]!;
			if (matches.length > 1)
				throw new Error(`more than one holding issue came from repo id ${repoId} at ${createdAt} — the adoption is ambiguous`);
			return undefined;
		}
		cursor = typeof conn.pageInfo?.endCursor === "string" ? conn.pageInfo.endCursor : undefined;
		if (cursor === undefined)
			throw new Error(`holding's issue list is longer than the walk could follow (no end cursor) — the adoption is incomplete`);
	}
	throw new Error(`holding has more than ${ADOPTION_PAGES * 100} issues — the adoption search hit its page cap`);
}

async function repoNodeIdOf(octokit: Octokit, owner: string, repo: string, signal: { signal: AbortSignal } | undefined): Promise<string> {
	const res = (await octokit.request("POST /graphql", {
		query: `query($owner:String!$repo:String!){repository(owner:$owner name:$repo){id}}`,
		variables: { owner, repo },
		...(signal ?? {})
	})) as {
		data?: unknown;
	};
	const data = res.data as { data?: { repository?: { id?: unknown } }; errors?: unknown } | undefined;
	const id = data?.data?.repository?.id;
	if (data?.errors !== undefined || typeof id !== "string")
		throw new Error(`the repo's node id could not be read (${JSON.stringify(data?.errors ?? "no data")})`);
	return id;
}

async function deleteHoldingMarkerOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	sha: string,
	signal: { signal: AbortSignal } | undefined
): Promise<void> {
	await octokit.request("DELETE /repos/{owner}/{repo}/contents/{path}", {
		owner,
		repo,
		path: "SCRUB-LOCK.json",
		message: "repo-scrub: release the holding lock",
		sha,
		...(signal ?? {})
	});
}

/** The issue at a number: present, gone (410 — a soft-deleted issue keeps its number), or
 * absent (404). The docs' issue read answers 410 Gone for a deleted issue's number
 * (https://docs.github.com/en/rest/issues/issues#get-an-issue). */
async function issueAtOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	number: number,
	signal: { signal: AbortSignal } | undefined
): Promise<
	{ gone: true } | { gone: false; nodeId: string; id: number; number: number; body: string | null; createdAt: string } | undefined
> {
	try {
		const res = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}", {
			owner,
			repo,
			issue_number: number,
			...(signal ?? {})
		});
		const data = res.data as {
			node_id?: unknown;
			id?: unknown;
			number?: unknown;
			body?: unknown;
			created_at?: unknown;
			pull_request?: unknown;
		};
		if (typeof data.node_id !== "string" || typeof data.id !== "number" || typeof data.number !== "number")
			throw new Error(`issue #${number} did not read back with its ids`);
		return {
			gone: false,
			nodeId: data.node_id,
			id: data.id,
			number: data.number,
			body: typeof data.body === "string" ? data.body : null,
			createdAt: typeof data.created_at === "string" ? data.created_at : ""
		};
	} catch (err) {
		const status = (err as { status?: number }).status;
		if (status === 404) return undefined; // the number is free
		if (status === 410) return { gone: true }; // a deleted issue still holds its number
		throw err;
	}
}

/** One issue's whole original record, for the archive (N4): the issue read plus every
 * comment page. */
async function issueArchiveOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	number: number,
	signal: { signal: AbortSignal } | undefined
): Promise<{
	nodeId: string;
	number: number;
	title: string | null;
	body: string | null;
	state: string;
	createdAt: string | null;
	closedAt: string | null;
	labels: string[];
	comments: Array<{ id: number; author: string; body: string; createdAt: string }>;
}> {
	const res = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}", {
		owner,
		repo,
		issue_number: number,
		...(signal ?? {})
	});
	const data = res.data as {
		node_id?: unknown;
		number?: unknown;
		title?: unknown;
		body?: unknown;
		state?: unknown;
		created_at?: unknown;
		closed_at?: unknown;
		labels?: unknown;
	};
	if (typeof data.node_id !== "string" || typeof data.number !== "number")
		throw new Error(`issue #${number} did not read back with its ids`);
	const comments: Array<{ id: number; author: string; body: string; createdAt: string }> = [];
	for (let page = 1; ; page++) {
		const cres = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}/comments", {
			owner,
			repo,
			issue_number: number,
			per_page: 100,
			page,
			...(signal ?? {})
		});
		const items = Array.isArray(cres.data) ? (cres.data as Array<Record<string, unknown>>) : [];
		for (const c of items)
			if (typeof c.id === "number" && typeof c.body === "string")
				comments.push({
					id: c.id,
					author: String((c.user as { login?: unknown } | undefined)?.login ?? ""),
					body: c.body,
					createdAt: typeof c.created_at === "string" ? c.created_at : ""
				});
		if (items.length < 100) break;
	}
	return {
		nodeId: data.node_id,
		number: data.number,
		title: typeof data.title === "string" ? data.title : null,
		body: typeof data.body === "string" ? data.body : null,
		state: typeof data.state === "string" ? data.state : "open",
		createdAt: typeof data.created_at === "string" ? data.created_at : null,
		closedAt: typeof data.closed_at === "string" ? data.closed_at : null,
		labels: Array.isArray(data.labels)
			? (data.labels as Array<Record<string, unknown>>).map((l) => String(l.name ?? "")).filter(Boolean)
			: [],
		comments
	};
}

/** One issue's metadata for placeholder_delete: the comment count, the user content edit
 * count (GraphQL-only — https://docs.github.com/en/graphql/reference/objects#issue) and
 * the creation time. */
async function issueMetaOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	number: number,
	signal: { signal: AbortSignal } | undefined
): Promise<{ id: string | number; comments: number; userContentEdits: number; createdAt: string }> {
	const res = (await octokit.request("POST /graphql", {
		query: `query($owner:String!$repo:String!$number:Int!){repository(owner:$owner name:$repo){issue(number:$number){id createdAt comments{totalCount} userContentEdits{totalCount}}}}`,
		variables: { owner, repo, number },
		...(signal ?? {})
	})) as { data?: unknown };
	const data = res.data as
		| {
				data?: {
					repository?: {
						issue?: { id?: unknown; createdAt?: unknown; comments?: { totalCount?: unknown }; userContentEdits?: { totalCount?: unknown } };
					};
				};
				errors?: unknown;
		  }
		| undefined;
	const issue = data?.data?.repository?.issue;
	// GitHub's Issue.id is a STRING node id (https://docs.github.com/en/graphql/reference/objects#issue);
	// the caller never uses it here — it is validated, not typed as a number.
	if (
		data?.errors !== undefined ||
		!issue ||
		(typeof issue.id !== "string" && typeof issue.id !== "number") ||
		typeof issue.createdAt !== "string"
	)
		throw new GraphqlNoDataError(
			`issue #${number}'s metadata could not be read (${JSON.stringify(data?.errors ?? "no data")})`,
			(data?.errors as Array<Record<string, unknown>>) ?? []
		);
	return {
		id: issue.id as string | number,
		comments: typeof issue.comments?.totalCount === "number" ? issue.comments.totalCount : 0,
		userContentEdits: typeof issue.userContentEdits?.totalCount === "number" ? issue.userContentEdits.totalCount : 0,
		createdAt: issue.createdAt
	};
}

/** GET a repo's facts, or undefined when there is none (404). */
async function repoFactsOf(
	octokit: Octokit,
	fullName: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ id: number; fullName: string; private: boolean; createdAt: string | null; hasDiscussions: boolean | null } | undefined> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	try {
		const res = await octokit.request("GET /repos/{owner}/{repo}", { owner: parsed.owner, repo: parsed.repo, ...(signal ?? {}) });
		const data = res.data as { id?: unknown; full_name?: unknown; private?: unknown; created_at?: unknown; has_discussions?: unknown };
		if (typeof data.id !== "number" || typeof data.full_name !== "string") return undefined;
		return {
			id: data.id,
			fullName: data.full_name,
			private: data.private === true,
			createdAt: typeof data.created_at === "string" ? data.created_at : null,
			hasDiscussions: typeof data.has_discussions === "boolean" ? data.has_discussions : null
		};
	} catch (err) {
		if ((err as { status?: number }).status === 404) return undefined;
		throw err;
	}
}

/** Disable Actions, Dependabot security updates and vulnerability alerts (idempotent). */
async function quietRepoOf(octokit: Octokit, fullName: string, signal: { signal: AbortSignal } | undefined): Promise<void> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	const { owner, repo } = parsed;
	await octokit.request("PUT /repos/{owner}/{repo}/actions/permissions", { owner, repo, enabled: false, ...(signal ?? {}) });
	await octokit.request("DELETE /repos/{owner}/{repo}/automated-security-fixes", { owner, repo, ...(signal ?? {}) });
	await octokit.request("DELETE /repos/{owner}/{repo}/vulnerability-alerts", { owner, repo, ...(signal ?? {}) });
}

/**
 * Create the chain's repo (design #291 §4c): POST /orgs/{org}/repos
 * (https://docs.github.com/en/rest/repos/repos#create-an-organization-repository) with
 * private, issues on, discussions off. The quieting is NOT here — it is
 * {@link quietRepoOf}'s idempotent step, so a failure after the POST never leaves the
 * broker unsure whether the repo exists.
 */
async function repoCreateOf(
	octokit: Octokit,
	fullName: string,
	opts: { description: string | null; homepage: string | null },
	signal: { signal: AbortSignal } | undefined
): Promise<RepoIdentity> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	const { owner, repo } = parsed;
	const created = await octokit.request("POST /orgs/{org}/repos", {
		org: owner,
		name: repo,
		private: true,
		has_issues: true,
		has_discussions: false,
		...(opts.description ? { description: opts.description } : {}),
		...(opts.homepage ? { homepage: opts.homepage } : {}),
		...(signal ?? {})
	});
	const data = created.data as { id?: unknown; full_name?: unknown };
	if (typeof data.id !== "number" || typeof data.full_name !== "string")
		throw new Error(`the create response carried no id or full name for ${fullName}`);
	return { id: data.id, fullName: data.full_name };
}

/** The npm-provenance check: the repo's root package.json against the registry. */
async function npmProvenanceOf(
	octokit: Octokit,
	fullName: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ provenance: boolean; packages: string[] }> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	const { owner, repo } = parsed;
	let manifest: { name?: unknown; workspaces?: unknown };
	try {
		const res = await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", {
			owner,
			repo,
			path: "package.json",
			...(signal ?? {})
		});
		const raw = (res.data as { content?: unknown; encoding?: unknown }).content;
		if (typeof raw !== "string") return { provenance: false, packages: [] };
		manifest = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as { name?: unknown; workspaces?: unknown };
	} catch (err) {
		if ((err as { status?: number }).status === 404) return { provenance: false, packages: [] }; // no package.json: nothing to ack
		throw err;
	}
	if (typeof manifest.name !== "string" || !manifest.name) return { provenance: false, packages: [] };
	// The registry is public; a plain fetch (the signal still bounds it).
	// The registry URL form: an unscoped name goes in as-is, a scoped one as
	// `@scope%2fname` — the @ stays literal and the / is percent-encoded
	// (https://docs.npmjs.com/registry-package-format; encodeURIComponent would also
	// encode the @, which the registry answers 404).
	const encoded = manifest.name.includes("@") ? manifest.name.replace("/", "%2F") : encodeURIComponent(manifest.name);
	const packumentRes = await fetch(`https://registry.npmjs.org/${encoded}`, { signal: signal?.signal });
	if (packumentRes.status === 404) return { provenance: false, packages: [] }; // never published: nothing to ack
	if (!packumentRes.ok)
		throw new Error(`the npm registry returned ${packumentRes.status} for ${manifest.name} — the provenance gate cannot read it`);
	const packument = (await packumentRes.json()) as { versions?: Record<string, { dist?: { attestations?: { provenance?: unknown } } }> };
	const versions = packument.versions ?? {};
	const provenance = Object.values(versions).some((v) => v?.dist?.attestations?.provenance != null);
	// Workspace members are taken as declared: only the root package is checked.
	return { provenance, packages: provenance ? [manifest.name] : [] };
}
