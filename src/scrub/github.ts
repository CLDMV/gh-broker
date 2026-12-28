/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/github.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:30-08:00 (1796802570)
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

import { AsyncLocalStorage } from "node:async_hooks";
import type { Octokit } from "@octokit/core";
import {
	collectList,
	fullList,
	expectNoIssues,
	gql,
	gqlArray,
	gqlNumber,
	gqlObject,
	gqlOptional,
	gqlString,
	GraphqlReadError,
	isRecord as isRecordRest,
	recordOf,
	req,
	walkList,
	withSignal,
	type Endpoints
} from "../core/verbs/scrub/rest.ts";
import type { RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import { repoIdentity, splitFullName } from "../core/verbs/scrub/repo-id.ts";
import {
	readDestructionSet,
	readLinkedNow,
	type LinkedPackages,
	type PackageLook,
	type PackagesReader
} from "../core/verbs/scrub/destruction.ts";
import {
	protectionAnswer,
	refsAnswer,
	savedSettings,
	settingReads,
	type Answer,
	type SettingWriter
} from "../core/verbs/scrub/settings.ts";
import { readSnapshot, issueRows, pullsIn, type PullState, type SnapshotRead } from "../core/verbs/scrub/snapshot.ts";
import { holdingIssueCount, readHoldingMarker, writeHoldingMarker, type HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import type { LockReason } from "../core/verbs/scrub/lock-reason.ts";
import { issueHistories, type IssueHistories } from "./history.ts";
import { lockIn } from "./lock-read.ts";
import { maxDiscussionNumber, maxIssueNumber } from "../core/verbs/scrub/max-number.ts";
import { npmRegistryPath } from "../core/verbs/scrub/npm-path.ts";
import type { IssueMarks } from "./marks.ts";
import type { DestructionSet, IssueLock, ReadLock } from "./types.ts";
import { errMessage, errStatus, isRecord, isRecordArray, secondOf } from "./narrow.ts";
import { limited, limitedClient, OPERATION_LIMIT_MS } from "./request-limit.ts";

export { parseTimeout } from "./request-limit.ts";

/** What was asked for can't be named from what GitHub answers, and asking again won't change that. */
export class SearchCantTell extends GraphqlReadError {}

/**
 * The error a GraphQL helper throws when the mutation/query has no usable data: the parsed
 * errors ride along, so the refund check can match on the structured shape (design #291 §3,
 * Q6 — a refund only when every error is RATE_LIMITED, NOT_FOUND or UNPROCESSABLE and the
 * mutation has no data).
 */
export class GraphqlNoDataError extends Error {
	readonly graphqlErrors: Array<Record<string, unknown>>;
	/** Set for a mutation: its field, and what came beside the errors. */
	readonly answer: { mutation: string; data: unknown } | undefined;
	constructor(message: string, graphqlErrors: Array<Record<string, unknown>>, answer?: { mutation: string; data: unknown }) {
		super(message);
		this.name = "GraphqlNoDataError";
		this.graphqlErrors = graphqlErrors;
		this.answer = answer;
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

/** An issue of the exact listing: `from` holds the source repo id of each of its transfers, null where hidden. */
export interface ListedIssue {
	nodeId: string;
	number: number;
	from: Array<number | null>;
}

/** An issue with its place, its creation time and where its transfers came from. */
export interface IssueOrigin extends ListedIssue {
	repoDatabaseId: number;
	createdAt: string;
}

export interface ScrubGithub extends SettingWriter {
	/** The repo's identity, or undefined when there is no such repo (404). Throws on any other failure. */
	identity(fullName: string): Promise<RepoIdentity | undefined>;
	/** The highest issue/PR number (0 when none). Throws on a failed request. */
	maxIssueNumber(fullName: string): Promise<number>;
	/** The destruction set (unread fields stay null). `repoId` selects the org secrets whose
	 * selected-repos list held the repo. `look` says what else the packages reader is to look
	 * up. Throws on a failed request. */
	destructionSet(fullName: string, repoId: number, look?: PackageLook): Promise<DestructionSet>;
	/** The linked packages from the lists alone, read anew, or why they are unknown. Throws on a failed request. */
	linkedNow(fullName: string, repoId: number): Promise<{ known: true; linked: LinkedPackages } | { known: false; why: string }>;
	/** The whole snapshot (§4b): every kind, the per-issue lock/pin state and the org
	 * secret-access lists. Throws on any failed or incomplete read. */
	readSnapshot(fullName: string, repoId: number, opts?: { light?: boolean }): Promise<SnapshotRead>;
	/** The settings as {@link readSnapshot} saves them, read now. */
	readSettings(fullName: string): Promise<Record<string, Answer>>;
	/** The names of the branches and tags alone. */
	readRefs(fullName: string): Promise<Answer>;
	/** The branch protection alone, as the settings have it, read now. */
	readProtection(fullName: string): Promise<Answer>;
	/** Makes the repo private. Nothing else about it is sent. */
	makePrivate(fullName: string): Promise<void>;
	/** Whether `login` may change whether the organization's repos are public; `undefined`: GitHub doesn't say. Only
	 * organizations are asked: a personal account's repos aren't scrubbed. */
	mayChangeVisibility(owner: string, login: string): Promise<boolean | undefined>;
	/** The issue count over EVERY issue (open and closed — a scrub that leaves closed
	 * issues behind would destroy them), PRs excluded, and the lowest issue's number (a
	 * transfer-out picks it). Throws on a failed or over-cap read. */
	allIssues(fullName: string): Promise<{ count: number; lowest: number | undefined }>;
	/** Every issue's number and node id, pull requests left out. Throws rather than answer with part of the list. */
	issueNodes(fullName: string): Promise<Array<{ number: number; nodeId: string }>>;
	/** Every pull request's number and state. Throws rather than answer with part of the list. */
	pullStates(fullName: string): Promise<Record<string, PullState>>;
	/** Whether the repo has any PR, open or closed — 1 when it does, 0 when it does not
	 * (the read stops at the first PR; design #291 §4c, PC's adoption: the emptiness is
	 * zero issues AND PRs — the issues read deliberately skips PRs, which §5's zero-issue
	 * delete check wants). */
	pullCount(fullName: string): Promise<number>;
	/** An issue's node id, its repository's numeric database id and its creation time (the
	 * adoption key). design #291 §4b: the broker reads the node and requires its repository
	 * id = the old id. */
	issueNode(fullName: string, issueNumber: number): Promise<{ nodeId: string; repoId: number; createdAt: string; lock?: ReadLock }>;
	/** Transfer an issue to the holding repo (transfer-out always goes to holding) by the
	 * issue's node id — the one the service already checked against the chain's old id —
	 * via the GraphQL `transferIssue` mutation (there is no REST issue transfer); the
	 * response carries the issue's node id and its number THERE. Throws on a failed
	 * request. */
	transferIssueToHolding(issueNodeId: string): Promise<{ nodeId: string; number: number }>;
	/** Where an issue node lives now: node(id) resolved, with the issue's number and its
	 * repository's numeric database id. Undefined when the node does not resolve (GraphQL
	 * errors or no data — the fallback search decides then). Network failures throw. */
	issueNodeById(nodeId: string): Promise<{ nodeId: string; number: number; repoDatabaseId: number; lock?: ReadLock } | undefined>;
	/** The labels and milestone an issue carries, undefined when there is no such issue. Throws when they can't all be read. */
	issueMarks(nodeId: string): Promise<IssueMarks | undefined>;
	/** Each issue with its texts, the earlier ones too: title, text, comments and renames (#536). */
	issueHistories(nodeIds: string[]): Promise<IssueHistories>;
	/** An issue node with its place, its creation time and the source repository id of each transfer on its timeline
	 * (null where GitHub hides it). Undefined as for `issueNodeById`; anything unsettled throws. */
	issueOrigin(nodeId: string): Promise<IssueOrigin | undefined>;
	/** Every issue of `fullName` created in the second of `createdAt`, each with its transfers' source repo ids. Read
	 * newest first to the first older issue. Anything short of the whole answer throws, and so does another repo than
	 * `repoId` answering under that name. */
	issuesAt(fullName: string, repoId: number, createdAt: string): Promise<ListedIssue[]>;
	/** The transfer back lands on the DESTINATION NAME the caller resolved (the live
	 * repo at the chain's name, its id already compared): the destination's node id is
	 * resolved from the name and the mutation names it. Throws on a failed request. */
	transferNode(nodeId: string, destFullName: string): Promise<{ number: number; fullName: string; nodeId?: string }>;
	/** The holding issue a transfer-out left behind, found by the fallback search: the
	 * issue on the holding repo whose timeline carries a TransferredEvent whose
	 * `fromRepository.databaseId` is `repoId` (the docs' TransferredEvent names only the
	 * source REPOSITORY — https://docs.github.com/en/graphql/reference/issues#transferredevent)
	 * and whose createdAt is the transferred issue's original creation time. The docs are
	 * silent on whether a transfer preserves created_at
	 * (https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository),
	 * so a no-match result is a halt-with-reason upstream, never a silent drop. Reads
	 * holding through `issuesAt`; throws on ambiguity and whatever that throws. */
	findTransferredIssue(
		repoId: number,
		createdAt: string,
		leftOut?: ReadonlySet<string>
	): Promise<{ nodeId: string; number: number } | undefined>;
	/** A repo's node id (abort needs the holding repo's). */
	repoNodeId(fullName: string): Promise<string>;
	/** The holding repo's labels and milestones, and create-if-absent for the snapshot's. */
	holdingLabels(): Promise<unknown[]>;
	holdingMilestones(): Promise<unknown[]>;
	createHoldingLabel(label: { name: string; color?: string; description?: string }): Promise<void>;
	/** With `change`, that milestone is given this title and due day instead: nothing is created. */
	createHoldingMilestone(milestone: {
		title: string;
		state?: "open" | "closed";
		due_on?: string;
		description?: string;
		change?: number;
	}): Promise<void>;
	/** The open, non-PR issue count on the holding repo. Throws on a failed request. */
	holdingIssues(): Promise<number>;
	holdingMarker(): Promise<{ sha: string; content: HoldingMarker } | undefined>;
	writeHoldingMarker(content: HoldingMarker, sha?: string): Promise<void>;
	deleteHoldingMarker(sha: string): Promise<void>;
	/** DELETE the repo (design #291 §5). Throws on a failed request. */
	repoDelete(fullName: string): Promise<void>;
	/** The authenticated login (GET /user — the docs' "Get the authenticated user"),
	 * which tells an owner-list check whether the repo's owner is the token's own user
	 * (the /user/repos route) or an org they admin (the /orgs/{org}/repos route). */
	authenticatedLogin(): Promise<string>;
	/** The owner's complete repo list (round-DC): every page of GET /orgs/{org}/repos
	 * with type=all for an org owner, or GET /user/repos with affiliation=owner for a
	 * user owner. Any failed page, rate limit or over-cap list THROWS — a partial list
	 * is never returned, so a caller that catches knows the list was not complete. */
	ownerRepoList(owner: string, isOrg: boolean): Promise<Array<{ id: number; fullName: string }>>;
	/** The npm-provenance check (design #291 §6): the repo's root package.json package
	 * against the registry — whether any visible version is provenance-attested, and the
	 * package names the ack list must cover. Workspace members are taken as declared. */
	npmProvenance(fullName: string): Promise<{ provenance: boolean; packages: string[]; note?: string }>;
	/** A repo's facts for the create's adoption (GET /repos/{owner}/{repo} — the docs'
	 * "Get a repository"): the id, the canonical name, private, the creation time and
	 * whether discussions are on. Undefined when there is no repo (404); other failures
	 * throw. */
	repoFacts(fullName: string): Promise<
		| {
				id: number;
				fullName: string;
				private: boolean;
				createdAt: string | null;
				hasDiscussions: boolean | null;
				/** The repo's description (null when unset) — the create marker's carrier (PC). */
				description: string | null;
		  }
		| undefined
	>;
	/** The quieting's four writes (round-4 H-B ruling), each its OWN upstream write so the
	 * pacer takes one slot per write: Actions off (the restore's setActionsPermissions),
	 * discussions off (the restore's setRepoFeatures), Dependabot security updates off,
	 * vulnerability alerts off. Each is idempotent, so the create's retry re-applies the
	 * quieting (design #291 §4c). */
	setSecurityUpdates(fullName: string, enabled: boolean): Promise<void>;
	setVulnerabilityAlerts(fullName: string, enabled: boolean): Promise<void>;
	/** The repo's commit count, short-circuited at one (the adoption's emptiness check
	 * wants zero-or-not — round-4 H-B ruling): 0 for an empty repo (GitHub answers the
	 * commits list with 409), 1 or more otherwise. Other failures throw. */
	commitCount(fullName: string): Promise<number>;
	/** Create the repo under `fullName`'s owner with the chain's canonical name (design
	 * #291 §4c): private, issues on. The create body cannot set discussions or Actions —
	 * the repo starts with GitHub's defaults, and the QUIETING (Actions, discussions,
	 * Dependabot security updates, vulnerability alerts) is the separate idempotent step
	 * that follows the proven record (round-4 H-B ruling), so a failure after the POST
	 * leaves a repo that exists and is recorded as such. Returns the created repo's
	 * identity. Throws on a failed request. */
	repoCreate(fullName: string, opts: { description: string | null; homepage: string | null }): Promise<RepoIdentity>;
	/** The labels and milestones a repo has, and create-if-absent for one — by name, so
	 * they serve the pre-walk restore on the recreated repo as well as holding. */
	/** The repo's label rows (the docs' GET shape). */
	labels(fullName: string): Promise<Array<Endpoints["GET /repos/{owner}/{repo}/labels"]["response"]["data"][number]>>;
	/** The repo's milestone rows (the docs' GET shape). */
	milestones(fullName: string): Promise<Array<Endpoints["GET /repos/{owner}/{repo}/milestones"]["response"]["data"][number]>>;
	createLabel(fullName: string, label: { name: string; color?: string; description?: string }): Promise<void>;
	/** Changes the label called `name` to the given name, colour and description. */
	updateLabel(fullName: string, name: string, label: { new_name: string; color?: string; description?: string }): Promise<void>;
	createMilestone(
		fullName: string,
		milestone: { title: string; state?: "open" | "closed"; due_on?: string; description?: string }
	): Promise<void>;
	/** The issue at a number in the repo (design #291 §4c, B3's pre-check read): present
	 * with its node id, its numeric id, body, creation time and AUTHOR login (empty when
	 * the author is unknown — the marker adoption requires it, so an unknown author never
	 * adopts); `{ gone: true }` when the number is held by a DELETED issue (410 — a
	 * soft-deleted issue keeps its number); undefined when the number is free (404). Other
	 * failures throw. */
	issueAt(
		fullName: string,
		number: number
	): Promise<
		| { gone: true }
		| { gone: false; nodeId: string; id: number; number: number; body: string | null; createdAt: string; author: string }
		| undefined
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
		author?: string;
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
	lockIssue(fullName: string, number: number, reason: LockReason | null): Promise<void>;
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
	setRepoMeta(
		fullName: string,
		patch: { description?: string | null; homepage?: string | null; is_template?: boolean; web_commit_signoff_required?: boolean }
	): Promise<void>;
	/** PATCH the repo's features (has_issues, has_wiki, has_projects, has_discussions). */
	setRepoFeatures(
		fullName: string,
		patch: { has_issues?: boolean; has_wiki?: boolean; has_projects?: boolean; has_discussions?: boolean }
	): Promise<void>;
	/** PATCH the merge settings and security-and-analysis (design §4c, the `merge` kind). */
	setMergeSettings(fullName: string, patch: Record<string, unknown>): Promise<void>;
	/** PUT the repo's custom properties (PATCH /repos/{owner}/{repo}/properties/values). */
	setCustomProperties(fullName: string, properties: Array<{ property_name: string; value: string | string[] | null }>): Promise<void>;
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
	/** The repo's live webhooks — the whole row (id, config, events, active) so a restore
	 * can match an existing hook on its ENTIRE config (not just its host) and update it. */
	listWebhooks(fullName: string): Promise<
		Array<{
			id: number;
			config: Record<string, unknown>;
			events?: unknown[];
			active?: unknown;
		}>
	>;
	/** Patch a live webhook (the snapshot's `active`) — never a re-create. */
	updateWebhook(fullName: string, id: number, patch: { active: boolean }): Promise<void>;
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
	): Promise<{ id: number }>;
	/** Whether Actions is on for the repo (the route the snapshot reads); throws when the answer doesn't say. */
	actionsEnabled(fullName: string): Promise<boolean>;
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
	/** The branch's protection object (the docs' GET shape), null when unprotected, and
	 * the string "unknown" when the token cannot see it — NOT the same as unprotected. */
	branchProtection(
		fullName: string,
		branch: string
	): Promise<Endpoints["GET /repos/{owner}/{repo}/branches/{branch}/protection"]["response"]["data"] | null | "unknown">;
}

/** A caller that stops waiting aborts the requests made under its signal (#482). */
export const givenUp = new AsyncLocalStorage<AbortSignal>();

/** The daemon's implementation: every call but the packages reads gets a fresh Octokit over the scrub credential,
 * each request bounded by `timeoutMs` and each operation by {@link OPERATION_LIMIT_MS}. */
export function scrubGithub(
	source: () => Octokit,
	holdingRepo: string,
	opts: { timeoutMs?: number; packages?: PackagesReader } = {}
): ScrubGithub {
	const split = (fullName: string): { owner: string; repo: string } => {
		const parsed = splitFullName(fullName);
		if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
		return parsed;
	};
	const holding = split(holdingRepo);
	const octokit = opts.timeoutMs ? limitedClient(source, opts.timeoutMs) : source;
	const signal = (): { signal: AbortSignal } | undefined => {
		const given = givenUp.getStore();
		const limit = opts.timeoutMs ? AbortSignal.timeout(OPERATION_LIMIT_MS) : undefined;
		if (!given) return limit && { signal: limit };
		return { signal: limit ? AbortSignal.any([given, limit]) : given };
	};
	const readSettingsOf = (fullName: string): Promise<Record<string, Answer>> => {
		const at = split(fullName);
		return savedSettings(at, settingReads(octokit(), at, signal()));
	};
	return {
		identity: (fullName) => {
			const parsed = split(fullName);
			return repoIdentity(octokit(), `${parsed.owner}/${parsed.repo}`, signal());
		},
		// The highest number taken in the repo, a discussion's included.
		maxIssueNumber: async (fullName) => {
			const { owner, repo } = split(fullName);
			return Math.max(await maxIssueNumber(octokit(), owner, repo, signal()), await maxDiscussionNumber(octokit(), owner, repo, signal()));
		},
		destructionSet: (fullName, repoId, look) => {
			const { owner, repo } = split(fullName);
			return readDestructionSet(octokit(), owner, repo, repoId, {
				...signal(),
				...(opts.packages ? { packages: opts.packages } : {}),
				...(look ? { look } : {})
			});
		},
		linkedNow: (fullName, repoId) => {
			const { owner, repo } = split(fullName);
			return readLinkedNow(octokit(), owner, repo, repoId, { ...signal(), ...(opts.packages ? { packages: opts.packages } : {}) });
		},
		readSnapshot: async (fullName, repoId, opts) => {
			const { owner, repo } = split(fullName);
			const read = await readSnapshot(octokit(), owner, repo, repoId, { ...signal(), ...(opts ?? {}) });
			return opts?.light ? read : { ...read, settings: await readSettingsOf(fullName) };
		},
		readSettings: readSettingsOf,
		readRefs: (fullName) => {
			const at = split(fullName);
			return refsAnswer(at, settingReads(octokit(), at, signal()));
		},
		readProtection: (fullName) => {
			const at = split(fullName);
			return protectionAnswer(at, settingReads(octokit(), at, signal()));
		},
		makePrivate: (fullName) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}", { owner, repo, private: true, ...withSignal(signal()) }).then(() => undefined);
		},
		mayChangeVisibility: async (owner, login) => {
			const member = await req(octokit(), "GET /orgs/{org}/memberships/{username}", {
				org: owner,
				username: login,
				...withSignal(signal())
			});
			if (member.data.role === "admin" && member.data.state === "active") return true;
			const org = await req(octokit(), "GET /orgs/{org}", { org: owner, ...withSignal(signal()) });
			const allowed: unknown = org.data.members_can_change_repo_visibility;
			return typeof allowed === "boolean" ? allowed : undefined;
		},
		allIssues: (fullName) => {
			const { owner, repo } = split(fullName);
			return allIssuesOf(octokit(), owner, repo, signal());
		},
		issueNodes: async (fullName) => {
			const { owner, repo } = split(fullName);
			return issueNodesOf(octokit(), owner, repo, signal());
		},
		pullStates: async (fullName) => {
			const { owner, repo } = split(fullName);
			return pullsIn((await issueRows(octokit(), owner, repo, signal())).rows);
		},
		pullCount: (fullName) => {
			const { owner, repo } = split(fullName);
			return pullCountOf(octokit(), owner, repo, signal());
		},
		issueNode: (fullName, issueNumber) => {
			const { owner, repo } = split(fullName);
			return issueNodeOf(octokit(), owner, repo, issueNumber, signal());
		},
		transferIssueToHolding: (issueNodeId) => transferIssueOf(octokit(), issueNodeId, holding.owner, holding.repo, signal()),
		issueNodeById: (nodeId) => issueNodeByIdOf(octokit(), nodeId, signal()),
		issueMarks: (nodeId) => issueMarksOf(octokit(), nodeId, signal()),
		issueHistories: (nodeIds) => issueHistories(octokit(), nodeIds, signal),
		issueOrigin: (nodeId) => issueOriginOf(octokit(), nodeId, signal()),
		issuesAt: (fullName, repoId, createdAt) => {
			const { owner, repo } = split(fullName);
			return issuesAtOf(octokit(), owner, repo, repoId, createdAt, signal());
		},
		transferNode: (nodeId, oldRepoId) => transferNodeBack(octokit(), nodeId, oldRepoId, signal()),
		findTransferredIssue: async (repoId, createdAt, leftOut = new Set()) => {
			try {
				secondOf(createdAt, "the recorded creation time");
			} catch (err) {
				throw new SearchCantTell(errMessage(err));
			}
			const listed = await issuesAtOf(octokit(), holding.owner, holding.repo, undefined, createdAt, signal());
			const found = theTransferred(listed, repoId, leftOut);
			return found && { nodeId: found.nodeId, number: found.number };
		},
		repoNodeId: (fullName) => {
			const { owner, repo } = split(fullName);
			return repoNodeIdOf(octokit(), owner, repo, signal());
		},
		holdingLabels: () =>
			fullList(
				octokit(),
				"GET /repos/{owner}/{repo}/labels",
				{ owner: holding.owner, repo: holding.repo },
				{ id: (row) => row.name },
				signal()
			),
		holdingMilestones: () =>
			fullList(
				octokit(),
				"GET /repos/{owner}/{repo}/milestones",
				{ owner: holding.owner, repo: holding.repo, state: "all" },
				{ id: (row) => row.number },
				signal()
			),
		createHoldingLabel: (label) =>
			req(octokit(), "POST /repos/{owner}/{repo}/labels", {
				owner: holding.owner,
				repo: holding.repo,
				...label,
				...withSignal(signal())
			}).then(() => undefined),
		createHoldingMilestone: async (milestone) => {
			if (milestone.change !== undefined) {
				await req(octokit(), "PATCH /repos/{owner}/{repo}/milestones/{milestone_number}", {
					owner: holding.owner,
					repo: holding.repo,
					milestone_number: milestone.change,
					title: milestone.title,
					...(milestone.due_on ? { due_on: milestone.due_on } : {}),
					...withSignal(signal())
				});
				return;
			}
			await req(octokit(), "POST /repos/{owner}/{repo}/milestones", {
				owner: holding.owner,
				repo: holding.repo,
				title: milestone.title,
				...(milestone.state ? { state: milestone.state } : {}),
				...(milestone.due_on ? { due_on: milestone.due_on } : {}),
				...(milestone.description ? { description: milestone.description } : {}),
				...withSignal(signal())
			});
		},
		holdingIssues: () => holdingIssueCount(octokit(), holding.owner, holding.repo, signal()),
		holdingMarker: () => readHoldingMarker(octokit(), holding.owner, holding.repo, signal()),
		writeHoldingMarker: (content, sha) => writeHoldingMarker(octokit(), holding.owner, holding.repo, content, sha, signal()),
		deleteHoldingMarker: (sha) => deleteHoldingMarkerOf(octokit(), holding.owner, holding.repo, sha, signal()),
		repoDelete: (fullName) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "DELETE /repos/{owner}/{repo}", { owner, repo, ...withSignal(signal()) }).then(() => undefined);
		},
		authenticatedLogin: async () => {
			const res = await req(octokit(), "GET /user", { ...withSignal(signal()) });
			return typeof res.data.login === "string" ? res.data.login : "";
		},
		ownerRepoList: (owner, isOrg) =>
			isOrg
				? collectList(octokit(), "GET /orgs/{org}/repos", { org: owner, type: "all" }, signal()).then((rows) => rows.map(rowWithId))
				: collectList(octokit(), "GET /user/repos", { affiliation: "owner" }, signal()).then((rows) => rows.map(rowWithId)),
		npmProvenance: (fullName) => npmProvenanceOf(octokit(), fullName, signal(), opts.timeoutMs),
		repoFacts: (fullName) => repoFactsOf(octokit(), fullName, signal()),
		setSecurityUpdates: (fullName, enabled) => setSecurityUpdatesOf(octokit(), fullName, enabled, signal()),
		setVulnerabilityAlerts: (fullName, enabled) => setVulnerabilityAlertsOf(octokit(), fullName, enabled, signal()),
		commitCount: (fullName) => commitCountOf(octokit(), fullName, signal()),
		repoCreate: (fullName, opts) => repoCreateOf(octokit(), fullName, opts, signal()),
		labels: (fullName) => {
			const { owner, repo } = split(fullName);
			return fullList(octokit(), "GET /repos/{owner}/{repo}/labels", { owner, repo }, { id: (row) => row.name }, signal());
		},
		milestones: (fullName) => {
			const { owner, repo } = split(fullName);
			return fullList(
				octokit(),
				"GET /repos/{owner}/{repo}/milestones",
				{ owner, repo, state: "all" },
				{ id: (row) => row.number },
				signal()
			);
		},
		createLabel: (fullName, label) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/labels", { owner, repo, ...label, ...withSignal(signal()) }).then(() => undefined);
		},
		updateLabel: (fullName, name, label) => {
			const { owner, repo } = split(fullName);
			const params = { owner, repo, name, ...label, ...withSignal(signal()) };
			return req(octokit(), "PATCH /repos/{owner}/{repo}/labels/{name}", params).then(() => undefined);
		},
		issueAt: (fullName, number) => {
			const { owner, repo } = split(fullName);
			return issueAtOf(octokit(), owner, repo, number, signal());
		},
		createIssue: (fullName, title, body) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "POST /repos/{owner}/{repo}/issues", { owner, repo, title, body, ...withSignal(signal()) }).then((res) => {
				if (typeof res.data.node_id !== "string" || typeof res.data.number !== "number")
					throw new Error("the create-issue response carried no node id or number");
				return { nodeId: res.data.node_id, number: res.data.number };
			});
		},
		deleteIssue: (nodeId) =>
			gql(octokit(), `mutation($issueId:ID!){deleteIssue(input:{issueId:$issueId}){clientMutationId}}`, { issueId: nodeId }, signal()).then(
				(envelope) => {
					if (envelope?.errors !== undefined)
						throw new GraphqlNoDataError(
							`the issue could not be deleted (${JSON.stringify(envelope.errors)})`,
							isRecordArray(envelope.errors) ? envelope.errors : [],
							{ mutation: "deleteIssue", data: envelope.data }
						);
				}
			),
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
			return fullList(
				octokit(),
				"GET /repos/{owner}/{repo}/issues/{issue_number}/comments",
				{ owner, repo, issue_number: number },
				{ id: (row) => row.id },
				signal()
			).then((items) =>
				// A comment the broker cannot name or read is never skipped: a rebuild could post
				// its comment a second time.
				items.map((c) => {
					if (typeof c.id !== "number" || typeof c.body !== "string")
						throw new Error("GET /repos/{owner}/{repo}/issues/{issue_number}/comments gave a comment without a numeric id or a text body");
					return { id: c.id, body: c.body };
				})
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
				if (typeof res.data.id !== "number") throw new Error("the comment response carried no id");
				return { id: res.data.id };
			});
		},
		commitResolves: (fullName, token) => {
			const { owner, repo } = split(fullName);
			const refMissing = async (ref: string): Promise<boolean> => {
				try {
					await req(octokit(), "GET /repos/{owner}/{repo}/git/ref/{ref}", { owner, repo, ref, ...withSignal(signal()) });
					return false; // the branch or tag exists: the token is not a sha
				} catch (err) {
					if (errStatus(err) === 404) return true;
					throw err;
				}
			};
			return req(octokit(), "GET /repos/{owner}/{repo}/commits/{ref}", { owner, repo, ref: token, ...withSignal(signal()) })
				.then((res) => {
					// The commit read also resolves branch and tag names — the answer must be a
					// COMMIT whose sha starts with the token, and nothing may be NAMED it.
					if (!res.data.sha.startsWith(token)) return false;
					return refMissing(`heads/${token}`).then((noBranch) => (noBranch ? refMissing(`tags/${token}`) : false));
				})
				.catch((err) => {
					const status = errStatus(err);
					if (status === 404 || status === 422) return false; // no such commit, or not a sha
					throw err;
				});
		},
		defaultBranch: (fullName) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "GET /repos/{owner}/{repo}", { owner, repo, ...withSignal(signal()) }).then(
				(res) => res.data.default_branch || null
			);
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
				const issueUrl = res.data.issue_url;
				if (typeof issueUrl !== "string") throw new Error(`comment ${commentId}'s issue_url is missing`);
				const m = /\/issues\/(\d+)$/.exec(issueUrl);
				if (!m) throw new Error(`comment ${commentId}'s issue_url (${issueUrl}) carries no issue number`);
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
			}).then((res) => res.data.body ?? null);
		},
		commentBody: (fullName, commentId) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "GET /repos/{owner}/{repo}/issues/comments/{comment_id}", {
				owner,
				repo,
				comment_id: commentId,
				...withSignal(signal())
			}).then((res) => {
				if (typeof res.data.body !== "string") throw new Error("the comment response carried no body");
				return res.data.body;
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
				...(reason ? { lock_reason: reason } : {}),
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
			gql(octokit(), `mutation($issueId:ID!){pinIssue(input:{issueId:$issueId}){issue{id}}}`, { issueId: nodeId }, signal()).then(
				(envelope) => {
					if (envelope?.errors !== undefined)
						throw new GraphqlNoDataError(`pin issue ${nodeId}`, isRecordArray(envelope.errors) ? envelope.errors : [], {
							mutation: "pinIssue",
							data: envelope.data
						});
				}
			),
		unpinIssue: (nodeId) =>
			gql(octokit(), `mutation($issueId:ID!){unpinIssue(input:{issueId:$issueId}){issue{id}}}`, { issueId: nodeId }, signal()).then(
				(envelope) => {
					if (envelope?.errors !== undefined)
						throw new GraphqlNoDataError(`unpin issue ${nodeId}`, isRecordArray(envelope.errors) ? envelope.errors : [], {
							mutation: "unpinIssue",
							data: envelope.data
						});
				}
			),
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
		orgIssueTypes: async (org) => {
			// Not a paged route, so a list of 100 or more is complete: only its rows are checked.
			const walk = await walkList(
				octokit(),
				"GET /orgs/{org}/issue-types",
				{ org },
				{ id: (row) => (typeof row.name === "string" ? row.name : undefined), pages: 1 },
				signal()
			);
			if ("why" in walk) throw new Error(`GET /orgs/{org}/issue-types ${walk.why}`);
			return walk.ids;
		},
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
				...(milestone.state ? { state: milestone.state } : {}),
				...(milestone.due_on ? { due_on: milestone.due_on } : {}),
				...(milestone.description ? { description: milestone.description } : {}),
				...withSignal(signal())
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
			// An empty description or homepage is sent as "": left out, the new repo's own text would stay.
			const body = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === null ? "" : v]));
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
				properties: properties.map((p) => ({ property_name: p.property_name, value: p.value })),
				...withSignal(signal())
			}).then(() => undefined);
		},
		listVariables: async (fullName) => {
			const { owner, repo } = split(fullName);
			// The list response is an OBJECT carrying the variables array (the docs' shape). A
			// row is named only when its value is text; GitHub serves 30 a page.
			const rows = await fullList(
				octokit(),
				"GET /repos/{owner}/{repo}/actions/variables",
				{ owner, repo },
				{ key: "variables", id: (row) => (typeof row.value === "string" ? row.name : undefined), pages: 34 },
				signal()
			);
			return rows.map((v) => ({ name: String(v.name), value: String(v.value) }));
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
			return fullList(octokit(), "GET /repos/{owner}/{repo}/issues", { owner, repo, state: "all" }, { id: (row) => row.id }, signal()).then(
				(items) =>
					// A row's id is what the sub-issue guard compares: it must be a whole number. A row
					// is a PR only when `pull_request` is an object.
					items
						.filter((i) => !isRecordRest(i.pull_request))
						.map((i) => {
							const id = Number(i.id);
							if (!Number.isInteger(id)) throw new Error("GET /repos/{owner}/{repo}/issues returned an issue without a numeric id");
							return id;
						})
			);
		},
		listWebhooks: (fullName) => {
			const { owner, repo } = split(fullName);
			return fullList(octokit(), "GET /repos/{owner}/{repo}/hooks", { owner, repo }, { id: (row) => row.id }, signal()).then((items) =>
				// The map's typed hook rows: id, config, events, active.
				items.map((h) => ({
					id: h.id,
					config: h.config,
					...(Array.isArray(h.events) ? { events: [...h.events] } : {}),
					...(h.active !== undefined ? { active: h.active } : {})
				}))
			);
		},
		updateWebhook: (fullName, id, patch) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "PATCH /repos/{owner}/{repo}/hooks/{hook_id}", {
				owner,
				repo,
				hook_id: id,
				active: patch.active,
				...withSignal(signal())
			}).then(() => undefined);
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
			}).then((res) => {
				if (typeof res.data.id !== "number") throw new Error("the webhook create carried no id");
				return { id: res.data.id };
			});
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
		actionsEnabled: async (fullName) => {
			const { owner, repo } = split(fullName);
			const res = await req(octokit(), "GET /repos/{owner}/{repo}/actions/permissions", { owner, repo, ...withSignal(signal()) });
			if (typeof res.data.enabled !== "boolean") throw new Error(`the Actions setting of ${fullName} did not say whether it is on`);
			return res.data.enabled;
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
				(res) => ({ status: res.data.status ?? null, conclusion: res.data.conclusion ?? null })
			),
		repoNameOfNode: (nodeId) =>
			gql(
				octokit(),
				// DiscussionComment, CommitComment and PullRequestReview nodes resolve to
				// their repository too (finding: don't over-block — the guard refuses only
				// when the repo IS a chain's repo or holding).
				`query($id:ID!){node(id:$id){__typename ... on Repository{owner{login} name} ... on Issue{repository{owner{login} name}} ... on PullRequest{repository{owner{login} name}} ... on IssueComment{repository{owner{login} name}} ... on PullRequestReviewComment{repository{owner{login} name}} ... on PullRequestReviewThread{repository{owner{login} name}} ... on DiscussionComment{discussion{repository{owner{login} name}}} ... on CommitComment{repository{owner{login} name}} ... on PullRequestReview{repository{owner{login} name}}}}`,
				{ id: nodeId },
				signal()
			).then((envelope) => {
				if (envelope?.errors !== undefined) return null; // the guard refuses an unsettled lookup
				if (envelope === undefined) return null;
				// Checked reads; the node's variants are optional (the query unions them), so
				// absence is meaningful here — only a MISTYPED present field fails closed.
				const node = envelope.data?.node;
				if (node === undefined) return null;
				if (typeof node !== "object" || node === null) return null; // an unsettled shape
				const record = recordOf(node);
				if (!record) return null; // the checked narrowing (typeof above)
				const direct = gqlOptional(record, "repository");
				const discussionRecord = recordOf(gqlOptional(record, "discussion"));
				const viaDiscussion = discussionRecord ? gqlOptional(discussionRecord, "repository") : undefined;
				// A DiscussionComment reaches its repository through .discussion (GitHub's
				// schema has no direct repository field on it); the other kinds carry
				// .repository directly; a Repository node is the repo itself.
				const repository =
					typeof direct === "object" && direct !== null
						? direct
						: typeof viaDiscussion === "object" && viaDiscussion !== null
							? viaDiscussion
							: { owner: gqlOptional(record, "owner"), name: gqlOptional(record, "name") };
				const repo = recordOf(repository);
				const ownerRecord = repo ? recordOf(gqlOptional(repo, "owner")) : undefined;
				const login = ownerRecord ? gqlOptional(ownerRecord, "login") : undefined;
				const name = gqlOptional(repo, "name");
				if (typeof login !== "string" || typeof name !== "string") return null;
				return `${login}/${name}`.toLowerCase();
			}),
		listRulesets: (fullName) => {
			const { owner, repo } = split(fullName);
			return fullList(octokit(), "GET /repos/{owner}/{repo}/rulesets", { owner, repo }, { id: (row) => row.id }, signal());
		},
		branchProtection: (fullName, branch) => {
			const { owner, repo } = split(fullName);
			return req(octokit(), "GET /repos/{owner}/{repo}/branches/{branch}/protection", { owner, repo, branch, ...withSignal(signal()) })
				.then((res) => res.data)
				.catch((err) => {
					const status = errStatus(err);
					if (status === 404) return null; // unprotected
					if (status === 403) return "unknown"; // the token cannot see it: NOT the same as unprotected
					throw err;
				});
		}
	};
}

// ---- The seam's local implementations over the injected client. The pure ones live in
// src/core/verbs/scrub/; these are small enough to stay beside the seam.

/** The issue count over EVERY issue (open and closed — closed issues are destroyed just
 * as dead), PRs excluded. Paginates to the END of the list (large repos are in scope — a
 * cap here would make a big repo unscrubbable). The answer is only ever compared with zero,
 * so a repeated row can't change it and the walk skips the distinct check; a page, total or
 * row that isn't well-formed throws, never reads as zero. When the REST list finds no issue
 * a second, independent count (GraphQL's `issues.totalCount`) must also be zero. */
async function allIssuesOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ count: number; lowest: number | undefined }> {
	const route = "GET /repos/{owner}/{repo}/issues";
	const walk = await walkList(
		octokit,
		route,
		{ owner, repo, state: "all" },
		{ id: (row) => row.number, pages: Number.POSITIVE_INFINITY },
		signal
	);
	if ("why" in walk) throw new Error(`${route} ${walk.why}`);
	const numbers = (await issuesIn(octokit, owner, repo, walk.rows, signal)).map((item) => Number(item.number));
	return { count: numbers.length, lowest: numbers.length === 0 ? undefined : numbers.reduce((a, b) => (b < a ? b : a)) };
}

async function issueNodesOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	signal: { signal: AbortSignal } | undefined
): Promise<Array<{ number: number; nodeId: string }>> {
	const { rows } = await issueRows(octokit, owner, repo, signal);
	return (await issuesIn(octokit, owner, repo, rows, signal)).map((row) => {
		if (typeof row.number !== "number" || typeof row.node_id !== "string")
			throw new Error("a row of the issues list carried no number or node id");
		return { number: row.number, nodeId: row.node_id };
	});
}

/** The issues among the rows of the issues list, pull requests left out. None is believed only when GitHub's second count
 * says so too. */
async function issuesIn<Row extends { pull_request?: unknown }>(
	octokit: Octokit,
	owner: string,
	repo: string,
	rows: readonly Row[],
	signal: { signal: AbortSignal } | undefined
): Promise<Row[]> {
	// `pull_request` marks a PR only when it is an object.
	const issues = rows.filter((row) => !isRecordRest(row.pull_request));
	if (issues.length === 0) await expectNoIssues(octokit, owner, repo, signal);
	return issues;
}

/** Whether the repo has ANY pull request (open or closed — PC's adoption needs zero PRs
 * as much as zero issues): 1 when the first page has a row, 0 when it is empty. One page
 * decides, so a page that isn't well-formed throws rather than reading as zero. */
async function pullCountOf(octokit: Octokit, owner: string, repo: string, signal: { signal?: AbortSignal } | undefined): Promise<number> {
	const route = "GET /repos/{owner}/{repo}/pulls";
	const walk = await walkList(octokit, route, { owner, repo, state: "all" }, { id: (row) => row.number, pages: 1 }, signal);
	if ("why" in walk) throw new Error(`${route} ${walk.why}`);
	return walk.rows.length > 0 ? 1 : 0;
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
): Promise<{ nodeId: string; repoId: number; createdAt: string; lock?: IssueLock }> {
	const envelope = await gql(
		octokit,
		`query($owner:String!$repo:String!$number:Int!){repository(owner:$owner name:$repo){databaseId issue(number:$number){id createdAt locked activeLockReason}}}`,
		{ owner, repo, number: issueNumber },
		signal
	);
	const errors = envelope?.errors;
	if (envelope === undefined || errors !== undefined)
		throw new GraphqlNoDataError(`the issue's node could not be read (${JSON.stringify(errors ?? "no data")})`, errors ?? []);
	// Checked reads: a missing or mistyped field THROWS (fail closed, the round-4 A2).
	const repository = gqlObject(gqlOptional(envelope.data, "repository"), "repository");
	const issue = gqlObject(gqlOptional(repository, "issue"), "repository.issue");
	const nodeId = gqlString(issue, "id", "repository.issue");
	const repoId = gqlNumber(repository, "databaseId", "repository");
	const createdAt = gqlString(issue, "createdAt", "repository.issue");
	return { nodeId, repoId, createdAt, ...lockIn(issue) };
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
	const envelope = await gql(
		octokit,
		`mutation($issueId:ID!$repositoryId:ID!){transferIssue(input:{issueId:$issueId repositoryId:$repositoryId}){issue{id number}}}`,
		{ issueId: issueNodeId, repositoryId: targetRepoNodeId },
		signal
	);
	const errors = envelope?.errors;
	if (envelope === undefined || errors !== undefined)
		throw new GraphqlNoDataError(`the transfer could not be read (${JSON.stringify(errors ?? "no data")})`, errors ?? [], {
			mutation: "transferIssue",
			data: envelope?.data
		});
	const transfer = gqlObject(gqlOptional(envelope.data, "transferIssue"), "transferIssue");
	const issue = gqlObject(gqlOptional(transfer, "issue"), "transferIssue.issue");
	const nodeId = gqlString(issue, "id", "transferIssue.issue");
	const number = gqlNumber(issue, "number", "transferIssue.issue");
	return { nodeId, number };
}

/** The abort transfer back, addressed by the DESTINATION NAME the caller resolved (the
 * live repo at the chain's name, its id compared by the service): the destination's
 * node id is resolved from that name and the mutation names it. */
async function transferNodeBack(
	octokit: Octokit,
	nodeId: string,
	destFullName: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ number: number; fullName: string; nodeId?: string }> {
	const destParts = splitFullName(destFullName);
	if (!destParts) throw new Error(`"${destFullName}" is not an owner/repo name`);
	const targetRepoNodeId = await repoNodeIdOf(octokit, destParts.owner, destParts.repo, signal);
	const envelope = await gql(
		octokit,
		`mutation($issueId:ID!$repositoryId:ID!){transferIssue(input:{issueId:$issueId repositoryId:$repositoryId}){issue{id number}}}`,
		{ issueId: nodeId, repositoryId: targetRepoNodeId },
		signal
	);
	const errors = envelope?.errors;
	if (envelope === undefined || errors !== undefined)
		throw new GraphqlNoDataError(`the transfer back could not be read (${JSON.stringify(errors ?? "no data")})`, errors ?? [], {
			mutation: "transferIssue",
			data: envelope?.data
		});
	const transfer = gqlObject(gqlOptional(envelope.data, "transferIssue"), "transferIssue");
	const issue = gqlObject(gqlOptional(transfer, "issue"), "transferIssue.issue");
	const number = gqlNumber(issue, "number", "transferIssue.issue");
	// An answer without the new issue's id still moved it.
	const id = gqlOptional(issue, "id");
	return { number, fullName: destFullName, ...(typeof id === "string" ? { nodeId: id } : {}) };
}

/** One issue by node id (https://docs.github.com/en/graphql/reference/objects#node): `query` reads it, `parse` picks what
 * the caller needs. Undefined only when GitHub says there is no such node (it doesn't exist, or the token can't see it);
 * anything else throws as an unknown outcome. */
async function readIssueNode<T>(
	octokit: Octokit,
	query: string,
	nodeId: string,
	parse: (node: Record<string, unknown>) => T,
	signal: { signal: AbortSignal } | undefined
): Promise<T | undefined> {
	const envelope = await gql(octokit, query, { id: nodeId }, signal);
	// Only a PROVEN absence counts as gone (design §4c): a node-less response with no errors (the docs' node lookup
	// returns data.node = null for an id that does not exist), or only `NOT_FOUND` errors about the node itself. An
	// error further down, such as a hidden source repo beside an issue that is there, or anything else (a server
	// error, a rate limit) must refuse with "outcome unknown": the callers treat gone as "the earlier write landed".
	const nodeErrors = envelope?.errors;
	if (nodeErrors !== undefined) {
		const aboutTheNode = (e: Record<string, unknown>): boolean =>
			e.type === "NOT_FOUND" && (e.path === undefined || (Array.isArray(e.path) && e.path.length === 1 && e.path[0] === "node"));
		if (!nodeErrors.every(aboutTheNode) || (envelope?.data?.node ?? null) !== null)
			throw Object.assign(
				new Error(
					`the node read gave an unsettled outcome (outcome unknown: ${nodeErrors.map((e) => String(e.message ?? e.type)).join("; ")})`
				),
				{
					outcomeUnknown: true,
					// GraphQL answers a used-up limit with status 200; `abort` stops on it.
					rateLimited: nodeErrors.some((e) => e.type === "RATE_LIMITED")
				}
			);
		return undefined; // there is no such node
	}
	if (envelope === undefined) throw new Error("the node read gave no envelope (outcome unknown)");
	const nodeRaw = gqlOptional(envelope.data, "node");
	if (nodeRaw === null) return undefined; // the docs' node lookup: null = no such id
	// A MISSING node field (not null) is a mistyped read: fail closed, as an
	// outcome-unknown refusal — the write that produced this node may have landed, so the
	// caller must treat it as uncertain, never as gone.
	try {
		return parse(gqlObject(nodeRaw, "node"));
	} catch (err) {
		if (err instanceof GraphqlReadError)
			throw Object.assign(new Error(`the node read gave a shape this broker does not recognise (outcome unknown: ${errMessage(err)})`), {
				outcomeUnknown: true
			});
		throw err;
	}
}

/** Where an issue node is now. */
const placeOf = (node: Record<string, unknown>) => ({
	nodeId: gqlString(node, "id", "node"),
	number: gqlNumber(node, "number", "node"),
	repoDatabaseId: gqlNumber(gqlObject(gqlOptional(node, "repository"), "node.repository"), "databaseId", "node.repository")
});

/** The source repo id of each transfer on an issue's timeline, null where GitHub hides it. A full list throws. */
function originsOf(node: Record<string, unknown>): Array<number | null> {
	const timeline = gqlObject(gqlOptional(node, "timelineItems"), "node.timelineItems");
	const events = gqlArray(timeline, "nodes", "node.timelineItems");
	if (events.length >= 100) throw new SearchCantTell("an issue's list of transfers is full, so there may be more");
	return events.map((event) => {
		const id = recordOf(recordOf(event)?.fromRepository)?.databaseId;
		return typeof id === "number" ? id : null;
	});
}

const issueNodeByIdOf = (octokit: Octokit, nodeId: string, signal: { signal: AbortSignal } | undefined) =>
	readIssueNode(
		octokit,
		`query($id:ID!){node(id:$id){... on Issue{id number repository{databaseId} locked activeLockReason}}}`,
		nodeId,
		(node) => ({ ...placeOf(node), ...lockIn(node) }),
		signal
	);

function issueMarksOf(octokit: Octokit, nodeId: string, signal: { signal: AbortSignal } | undefined): Promise<IssueMarks | undefined> {
	return readIssueNode(
		octokit,
		`query($id:ID!){node(id:$id){... on Issue{labels(first:100){totalCount nodes{name}} milestone{title dueOn}}}}`,
		nodeId,
		(node): IssueMarks => {
			const list = gqlObject(gqlOptional(node, "labels"), "node.labels");
			const labels = gqlArray(list, "nodes", "node.labels").map((label) =>
				gqlString(gqlObject(label, "node.labels.nodes"), "name", "node.labels.nodes")
			);
			if (labels.length !== gqlNumber(list, "totalCount", "node.labels"))
				throw new GraphqlReadError("an issue has more labels than were read");
			const raw = gqlOptional(node, "milestone");
			if (raw === null) return { labels, milestone: null };
			const milestone = gqlObject(raw, "node.milestone");
			const due = gqlOptional(milestone, "dueOn");
			return {
				labels,
				milestone: { title: gqlString(milestone, "title", "node.milestone"), due_on: typeof due === "string" ? due : null }
			};
		},
		signal
	);
}

const issueOriginOf = (octokit: Octokit, nodeId: string, signal: { signal: AbortSignal } | undefined) =>
	readIssueNode(
		octokit,
		`query($id:ID!){node(id:$id){... on Issue{id number createdAt repository{databaseId} timelineItems(first:100 itemTypes:[TRANSFERRED_EVENT]){nodes{... on TransferredEvent{fromRepository{databaseId}}}}}}}`,
		nodeId,
		(node): IssueOrigin => ({ ...placeOf(node), createdAt: gqlString(node, "createdAt", "node"), from: originsOf(node) }),
		signal
	);

/** `issuesAt`: the one listing behind every search for a transferred issue. Newest first, so it can stop at the first
 * older issue; at most `ADOPTION_PAGES` pages, and hitting that throws. */
const ADOPTION_PAGES = 20;
async function issuesAtOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	repoId: number | undefined,
	createdAt: string,
	signal: { signal: AbortSignal } | undefined
): Promise<ListedIssue[]> {
	const second = secondOf(createdAt, "the recorded creation time");
	const query = `query($owner:String!$repo:String!$cursor:String){repository(owner:$owner name:$repo){databaseId issues(first:100 after:$cursor orderBy:{field:CREATED_AT direction:DESC}){pageInfo{hasNextPage endCursor} nodes{id number createdAt timelineItems(first:100 itemTypes:[TRANSFERRED_EVENT]){nodes{... on TransferredEvent{fromRepository{databaseId}}}}}}}}`;
	// By node id: an issue created while the pages are read pushes one onto the next page again.
	const found = new Map<string, ListedIssue>();
	let cursor: string | undefined;
	for (let page = 0; page < ADOPTION_PAGES; page++) {
		const envelope = await gql(octokit, query, { owner, repo, cursor }, signal);
		const walkErrors = envelope?.errors;
		if (envelope === undefined || walkErrors !== undefined)
			throw new GraphqlNoDataError(
				`the issues of ${owner}/${repo} could not be read (${JSON.stringify(walkErrors ?? "no data")})`,
				walkErrors ?? []
			);
		// Checked reads: a mistyped field throws (fail closed).
		const repository = gqlObject(gqlOptional(envelope.data, "repository"), "repository");
		// GitHub follows a renamed repo's old name, and another repo can take the name later.
		const answering = repoId === undefined ? undefined : gqlNumber(repository, "databaseId", "repository");
		if (answering !== repoId)
			throw new Error(`${owner}/${repo} is not repo id ${repoId} (it is ${answering}), so its issues say nothing about that repo`);
		const conn = gqlObject(gqlOptional(repository, "issues"), "repository.issues");
		const pageInfo = gqlObject(gqlOptional(conn, "pageInfo"), "repository.issues.pageInfo");
		for (const raw of gqlArray(conn, "nodes", "repository.issues")) {
			const node = gqlObject(raw, "repository.issues.nodes[]");
			// A node without an id or number can't be told from the one being looked for: the read throws.
			const nodeId = gqlString(node, "id", "node");
			const number = gqlNumber(node, "number", "node");
			const at = secondOf(gqlString(node, "createdAt", "node"), "an issue's creation time");
			if (at < second) return [...found.values()];
			if (at === second) found.set(nodeId, { nodeId, number, from: originsOf(node) });
		}
		const hasNext = gqlOptional(pageInfo, "hasNextPage");
		if (typeof hasNext !== "boolean")
			throw new GraphqlReadError("the GraphQL read's repository.issues.pageInfo.hasNextPage is missing or mistyped");
		if (!hasNext) return [...found.values()];
		const endCursor = gqlOptional(pageInfo, "endCursor");
		if (typeof endCursor !== "string")
			throw new Error(`the issue list of ${owner}/${repo} could not be followed (no end cursor), so the search is incomplete`);
		cursor = endCursor;
	}
	throw Object.assign(
		new SearchCantTell(`${owner}/${repo} has more than ${ADOPTION_PAGES * 100} issues as new as that second: the search hit its page cap`),
		{ pageCap: true }
	);
}

type SourceNode = NonNullable<Awaited<ReturnType<ScrubGithub["issueNodeById"]>>>;

/** Where the source issue of a transfer record is: still in the old repo under the recorded number or another one, in
 * the holding repo, in a third repo, or not to be found. The holding repo's id is asked for only when the issue has left
 * the old repo. The one rule behind the adoption and `scrub resolve`. */
export async function sourcePlace(
	node: SourceNode | undefined,
	old: { oldId: number; number: number },
	holdingId: () => Promise<number | undefined>
): Promise<{ at: "unfound" } | { at: "old" | "renumbered" | "holding" | "elsewhere"; node: SourceNode }> {
	if (!node) return { at: "unfound" };
	if (node.repoDatabaseId === old.oldId) return { at: node.number === old.number ? "old" : "renumbered", node };
	return { at: node.repoDatabaseId === (await holdingId()) ? "holding" : "elsewhere", node };
}

/** Those not in `leftOut` that a transfer from `repoId` could have made: their history names it, or hides a source. */
export function couldBeFrom(listed: ListedIssue[], repoId: number, leftOut: ReadonlySet<string>): ListedIssue[] {
	return listed.filter((i) => !leftOut.has(i.nodeId) && (i.from.includes(repoId) || i.from.includes(null)));
}

/**
 * The holding issue a transfer from `repoId` made, among those of one second and not in `leftOut`; undefined when none
 * fits. Two that fit, or one whose source GitHub hides, can't be told apart and throw. The one rule behind the
 * adoption and `scrub resolve`. The GraphQL TransferredEvent names only the source REPOSITORY
 * (https://docs.github.com/en/graphql/reference/issues#transferredevent), and the docs are silent on whether
 * created_at survives a transfer, so a no-match is a halt upstream, never a silent drop.
 */
export function theTransferred(listed: ListedIssue[], repoId: number, leftOut: ReadonlySet<string>): ListedIssue | undefined {
	const fit = couldBeFrom(listed, repoId, leftOut);
	const [first] = fit;
	if (first && (fit.length > 1 || !first.from.includes(repoId)))
		throw new SearchCantTell(`which issue came from repo id ${repoId} is ambiguous: ${fit.map((i) => i.nodeId).join(", ")}`);
	return first;
}

async function repoNodeIdOf(octokit: Octokit, owner: string, repo: string, signal: { signal: AbortSignal } | undefined): Promise<string> {
	const envelope = await gql(
		octokit,
		`query($owner:String!$repo:String!){repository(owner:$owner name:$repo){id}}`,
		{ owner, repo },
		signal
	);
	const idErrors = envelope?.errors;
	if (envelope === undefined || idErrors !== undefined)
		throw new Error(`the repo's node id could not be read (${JSON.stringify(idErrors ?? "no data")})`);
	const repository = gqlObject(gqlOptional(envelope.data, "repository"), "repository");
	return gqlString(repository, "id", "repository.id");
}

async function deleteHoldingMarkerOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	sha: string,
	signal: { signal: AbortSignal } | undefined
): Promise<void> {
	await req(octokit, "DELETE /repos/{owner}/{repo}/contents/{path}", {
		owner,
		repo,
		path: "SCRUB-LOCK.json",
		message: "repo-scrub: release the holding lock",
		sha,
		...withSignal(signal)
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
	| { gone: true }
	| { gone: false; nodeId: string; id: number; number: number; body: string | null; createdAt: string; author: string }
	| undefined
> {
	try {
		const res = await req(octokit, "GET /repos/{owner}/{repo}/issues/{issue_number}", {
			owner,
			repo,
			issue_number: number,
			...withSignal(signal)
		});
		if (typeof res.data.node_id !== "string" || typeof res.data.id !== "number" || typeof res.data.number !== "number")
			throw new Error(`issue #${number} did not read back with its ids`);
		// The author login (design #291 §4c, B3): the adoption requires the scrub PAT's own
		// login, so a copied marker on a squatter's issue is refused by the author. Unknown
		// (ghosted, or a shape the read does not recognise) reads as "" — never a match.
		const user = isRecord(res.data.user) ? res.data.user : undefined;
		const login = user?.login;
		return {
			gone: false,
			nodeId: res.data.node_id,
			id: res.data.id,
			number: res.data.number,
			body: typeof res.data.body === "string" ? res.data.body : null,
			createdAt: typeof res.data.created_at === "string" ? res.data.created_at : "",
			author: typeof login === "string" ? login : ""
		};
	} catch (err) {
		const status = errStatus(err);
		if (status === 404) return undefined; // the number is free
		if (status === 410) return { gone: true }; // a deleted issue still holds its number
		throw err;
	}
}

type ArchivedComment = { id: number; author: string; body: string; createdAt: string };

/** One issue's whole original record, for the archive (N4): the issue read plus every
 * comment page. The issue's own `comments` is the list's total: an archive is written only
 * when the comments listed are exactly the ones GitHub counts, so a short archive never
 * exists. A malformed answer throws at once; a count that doesn't match is read again, a
 * fresh pair of equal, matching reads deciding, 3 tries in all. */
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
	comments: ArchivedComment[];
	author?: string;
}> {
	const url = `https://github.com/${owner}/${repo}/issues/${number}`;
	const commentsRoute = "GET /repos/{owner}/{repo}/issues/{issue_number}/comments";
	/** One read of the issue and its comments: clean, or why not (a count that doesn't match, or a repeat). */
	const once = async () => {
		const res = await req(octokit, "GET /repos/{owner}/{repo}/issues/{issue_number}", {
			owner,
			repo,
			issue_number: number,
			...withSignal(signal)
		});
		const data = res.data;
		if (typeof data.node_id !== "string" || typeof data.number !== "number")
			throw new Error(`issue #${number} did not read back with its ids`);
		if (typeof data.title !== "string") throw new Error(`issue #${number} did not read back with a title`);
		if (data.body !== null && typeof data.body !== "string") throw new Error(`issue #${number} did not read back with a body`);
		const counted = data.comments;
		if (typeof counted !== "number" || !Number.isInteger(counted) || counted < 0)
			throw new Error(`issue #${number} did not read back with its comment count`);
		// A label may be a plain string (GitHub's schema allows both forms) or an object with a
		// name; one that has neither is refused, as the title is: the issue is deleted after.
		if (!Array.isArray(data.labels)) throw new Error(`issue #${number} did not read back with its labels`);
		const labels: string[] = [];
		for (const label of data.labels) {
			const labelName = typeof label === "string" ? label : isRecord(label) ? label.name : undefined;
			if (typeof labelName !== "string" || labelName === "") throw new Error(`issue #${number} has a label without a name`);
			labels.push(labelName);
		}
		const walk = await walkList(
			octokit,
			commentsRoute,
			{ owner, repo, issue_number: number },
			{ id: (row) => (typeof row.id === "number" ? row.id : undefined), pages: Number.POSITIVE_INFINITY },
			signal
		);
		if ("why" in walk) {
			if (!walk.mismatch) throw new Error(`${commentsRoute} ${walk.why}`);
			return { clean: false as const, why: walk.why };
		}
		const comments: ArchivedComment[] = [];
		for (const row of walk.rows) {
			// A body that is null counts as empty text; one that is missing is refused.
			if (row.body !== null && typeof row.body !== "string") throw new Error(`${commentsRoute} gave a comment without its body`);
			const user = recordOf(row.user);
			comments.push({
				id: Number(row.id),
				author: String(user?.login ?? ""),
				body: row.body ?? "",
				createdAt: typeof row.created_at === "string" ? row.created_at : ""
			});
		}
		if (new Set(walk.ids).size !== walk.ids.length) return { clean: false as const, why: "gave the same comment twice" };
		if (comments.length !== counted)
			return { clean: false as const, why: `GitHub counts ${counted} comments on ${url} but lists ${comments.length}` };
		return { clean: true as const, data, node: data.node_id, comments, ids: walk.ids, labels };
	};
	let why = "";
	let mismatched = false;
	for (let attempt = 1; attempt <= 3; attempt++) {
		const first = await once();
		if (!first.clean) {
			why = first.why;
			mismatched = true;
			continue;
		}
		// One clean read decides only before any mismatch: the issue's count is the total.
		let chosen = first;
		if (mismatched) {
			const second = await once();
			if (!second.clean) {
				why = second.why;
				continue;
			}
			if (first.ids.length !== second.ids.length || !first.ids.every((id, i) => id === second.ids[i])) {
				why = `the comments on ${url} differ between two reads`;
				continue;
			}
			chosen = second;
		}
		const data = chosen.data;
		const author = recordOf(data.user)?.login;
		return {
			...(typeof author === "string" && author !== "" ? { author } : {}),
			nodeId: chosen.node,
			number: data.number,
			title: data.title,
			body: typeof data.body === "string" ? data.body : null,
			state: typeof data.state === "string" ? data.state : "open",
			createdAt: typeof data.created_at === "string" ? data.created_at : null,
			closedAt: typeof data.closed_at === "string" ? data.closed_at : null,
			labels: chosen.labels,
			comments: chosen.comments
		};
	}
	throw new Error(why);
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
	const envelope = await gql(
		octokit,
		`query($owner:String!$repo:String!$number:Int!){repository(owner:$owner name:$repo){issue(number:$number){id createdAt comments{totalCount} userContentEdits{totalCount}}}}`,
		{ owner, repo, number },
		signal
	);
	const metaErrors = envelope?.errors;
	if (envelope === undefined || metaErrors !== undefined)
		throw new GraphqlNoDataError(
			`issue #${number}'s metadata could not be read (${JSON.stringify(metaErrors ?? "no data")})`,
			metaErrors ?? []
		);
	// Checked reads: a missing or mistyped field THROWS (fail closed).
	const repository = gqlObject(gqlOptional(envelope.data, "repository"), "repository");
	const issue = gqlObject(gqlOptional(repository, "issue"), "repository.issue");
	// GitHub's Issue.id is a STRING node id (https://docs.github.com/en/graphql/reference/objects#issue);
	// the caller never uses it here — it is validated, not typed as a number.
	const id = gqlString(issue, "id", "repository.issue.id");
	return {
		id,
		comments: (() => {
			const comments = gqlObject(gqlOptional(issue, "comments"), "repository.issue.comments");
			return gqlNumber(comments, "totalCount", "repository.issue.comments.totalCount");
		})(),
		userContentEdits: (() => {
			const edits = gqlObject(gqlOptional(issue, "userContentEdits"), "repository.issue.userContentEdits");
			return gqlNumber(edits, "totalCount", "repository.issue.userContentEdits.totalCount");
		})(),
		createdAt: gqlString(issue, "createdAt", "repository.issue.createdAt")
	};
}

/** GET a repo's facts, or undefined when there is none (404). */
async function repoFactsOf(
	octokit: Octokit,
	fullName: string,
	signal: { signal: AbortSignal } | undefined
): Promise<
	| {
			id: number;
			fullName: string;
			private: boolean;
			createdAt: string | null;
			hasDiscussions: boolean | null;
			description: string | null;
	  }
	| undefined
> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	try {
		const res = await req(octokit, "GET /repos/{owner}/{repo}", { owner: parsed.owner, repo: parsed.repo, ...withSignal(signal) });
		if (typeof res.data.id !== "number" || typeof res.data.full_name !== "string") return undefined;
		return {
			id: res.data.id,
			fullName: res.data.full_name,
			private: res.data.private === true,
			createdAt: typeof res.data.created_at === "string" ? res.data.created_at : null,
			hasDiscussions: typeof res.data.has_discussions === "boolean" ? res.data.has_discussions : null,
			description: typeof res.data.description === "string" ? res.data.description : null
		};
	} catch (err) {
		if (errStatus(err) === 404) return undefined;
		throw err;
	}
}

/** Dependabot security updates on or off (PUT/DELETE /repos/{owner}/{repo}/automated-
 * security-fixes). */
async function setSecurityUpdatesOf(
	octokit: Octokit,
	fullName: string,
	enabled: boolean,
	signal: { signal: AbortSignal } | undefined
): Promise<void> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	const route = enabled ? "PUT /repos/{owner}/{repo}/automated-security-fixes" : "DELETE /repos/{owner}/{repo}/automated-security-fixes";
	await req(octokit, route, { owner: parsed.owner, repo: parsed.repo, ...withSignal(signal) });
}

/** Vulnerability alerts on or off (PUT/DELETE /repos/{owner}/{repo}/vulnerability-alerts). */
async function setVulnerabilityAlertsOf(
	octokit: Octokit,
	fullName: string,
	enabled: boolean,
	signal: { signal: AbortSignal } | undefined
): Promise<void> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	const route = enabled ? "PUT /repos/{owner}/{repo}/vulnerability-alerts" : "DELETE /repos/{owner}/{repo}/vulnerability-alerts";
	await req(octokit, route, { owner: parsed.owner, repo: parsed.repo, ...withSignal(signal) });
}

/** The repo's commit count, short-circuited at one. GitHub answers the commits list of an
 * EMPTY repo with 409 Conflict — that is zero. */
async function commitCountOf(octokit: Octokit, fullName: string, signal: { signal: AbortSignal } | undefined): Promise<number> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	try {
		const res = await req(octokit, "GET /repos/{owner}/{repo}/commits", {
			owner: parsed.owner,
			repo: parsed.repo,
			per_page: 1,
			...withSignal(signal)
		});
		// Only an array is an answer: anything else is a wrong read, never "no commits".
		if (!Array.isArray(res.data)) throw new Error("GET /repos/{owner}/{repo}/commits did not return an array");
		return res.data.length > 0 ? 1 : 0;
	} catch (err) {
		if (errStatus(err) === 409) return 0; // an empty repo
		throw err;
	}
}

/** A list row's id must be an integer (round-12 item 5): a missing or non-numeric id
 * reads as NaN and would match nothing — the list cannot be shown complete, so throw.
 * A plain Number() turns null, "" and [] into 0 (round-13 item 4), so the type is
 * checked first. */
export function rowWithId(r: { id: unknown; full_name: unknown }): { id: number; fullName: string } {
	if (typeof r.id !== "number" || !Number.isInteger(r.id)) throw new Error("a repo row in the owner list has no integer id");
	return { id: r.id, fullName: typeof r.full_name === "string" ? r.full_name : "" };
}

/**
 * Create the chain's repo (design #291 §4c): POST /orgs/{org}/repos
 * (https://docs.github.com/en/rest/repos/repos#create-an-organization-repository) with
 * private, issues on. The body cannot set discussions (the create-or-update PATCH
 * handles those), and the quieting is the separate idempotent step that follows the
 * proven record (round-4 H-B ruling), so a failure after the POST never leaves the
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
	// The create body carries only the fields the docs' schema accepts (has_discussions is
	// NOT one of them — the create-or-update repo PATCH and the quieting handle the rest):
	// https://docs.github.com/en/rest/repos/repos#create-an-organization-repository
	const created = await req(octokit, "POST /orgs/{org}/repos", {
		org: owner,
		name: repo,
		private: true,
		has_issues: true,
		...(opts.description ? { description: opts.description } : {}),
		...(opts.homepage ? { homepage: opts.homepage } : {}),
		...withSignal(signal)
	});
	if (typeof created.data.id !== "number" || typeof created.data.full_name !== "string")
		throw new Error(`the create response carried no id or full name for ${fullName}`);
	return { id: created.data.id, fullName: created.data.full_name };
}

/** The npm-provenance check: the repo's root package.json against the registry. Only an
 * answer that is clearly "there is no package" reads as `none`; a file that can't be read, a
 * manifest that isn't an object and a registry answer of any unknown shape throw, so the
 * gate never reads "none" from something it did not understand. */
async function npmProvenanceOf(
	octokit: Octokit,
	fullName: string,
	signal: { signal: AbortSignal } | undefined,
	ms: number | undefined
): Promise<{ provenance: boolean; packages: string[]; note?: string }> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	const { owner, repo } = parsed;
	const none: { provenance: boolean; packages: string[] } = { provenance: false, packages: [] };
	let manifest: Record<string, unknown>;
	try {
		const res = await req(octokit, "GET /repos/{owner}/{repo}/contents/{path}", {
			owner,
			repo,
			path: "package.json",
			...withSignal(signal)
		});
		// The contents response is a union (file | dir | symlink | submodule | array): a folder
		// or a submodule at that path is no manifest.
		if (Array.isArray(res.data)) return none;
		if (res.data.type === "submodule") return none;
		if (res.data.type !== "file")
			throw new Error(`package.json is a ${String(res.data.type)}, not a file — the provenance gate cannot read it`);
		const raw = res.data.content;
		// A file over 1 MB comes back with no content: it can't be read here, so it isn't "none".
		if (typeof raw !== "string" || raw.length === 0)
			throw new Error("package.json came back with no readable content — the provenance gate cannot read it");
		let json: unknown;
		try {
			json = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
		} catch {
			throw new Error("package.json is not valid JSON — the provenance gate cannot read it");
		}
		if (!isRecordRest(json)) throw new Error("package.json is not a JSON object — the provenance gate cannot read it");
		manifest = json;
	} catch (err) {
		if (errStatus(err) === 404) return none; // no package.json: nothing to ack
		throw err;
	}
	const name = manifest.name;
	if (typeof name !== "string" || !name) return none;
	// The registry is public; a plain fetch (the signal still bounds it).
	// The registry URL form: an unscoped name goes in as-is, a scoped one as
	// `@scope%2fname` — the @ stays literal and the / is percent-encoded
	// (https://docs.npmjs.com/registry-package-format; encodeURIComponent would also
	// encode the @, which the registry answers 404).
	const url = `https://registry.npmjs.org/${npmRegistryPath(name)}`;
	const get = async (cut: AbortSignal | undefined) => {
		const res = await fetch(url, { signal: cut });
		const read = async (): Promise<{ value: unknown }> => ({ value: await res.json() });
		return { res, body: res.ok ? await read().catch(() => undefined) : undefined };
	};
	const { res: packumentRes, body } = await (ms
		? limited({ name: `GET ${url}`, write: false, ms, outer: signal?.signal }, get)
		: get(signal?.signal));
	if (packumentRes.status === 404) return { ...none, note: `${name} is not on the public registry; a private package answers the same` };
	if (!packumentRes.ok)
		throw new Error(`the npm registry returned ${packumentRes.status} for ${name} — the provenance gate cannot read it`);
	if (!body) throw new Error(`the npm registry's answer for ${name} is not JSON — the provenance gate cannot read it`);
	const packument = body.value;
	if (!isRecordRest(packument) || packument.name !== name)
		throw new Error(`the npm registry's answer for ${name} is not that package's record — the provenance gate cannot read it`);
	if (!isRecordRest(packument.versions)) {
		// An unpublished package keeps its record with a time.unpublished entry and no versions.
		if (isRecordRest(packument.time) && isRecordRest(packument.time.unpublished)) return none;
		throw new Error(`the npm registry's record for ${name} has no versions — the provenance gate cannot read it`);
	}
	const provenance = Object.values(packument.versions).some(
		(v) => isRecord(v) && isRecord(v.dist) && isRecord(v.dist.attestations) && v.dist.attestations.provenance != null
	);
	// Workspace members are taken as declared: only the root package is checked.
	return { provenance, packages: provenance ? [name] : [] };
}
