/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/inventory-map.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Where everything GitHub's published descriptions know about a repository stands: in an entry of the scrub
 * inventory, or in no entry for a reason. An update of `@octokit/openapi` or `@octokit/graphql-schema` that brings
 * something new fails until it is placed here.
 *
 * Limits: the packages are behind GitHub, so this shows what an update brings, not what GitHub added yesterday. A
 * route names a group (`/actions/secrets`): a new route inside a known group passes, a new group fails.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Names separated by spaces: REST routes below the repo, org routes, GraphQL fields, PATCH arguments, repo keys. */
export interface Place {
	routes?: string;
	org?: string;
	repository?: string;
	issue?: string;
	patch?: string;
	keys?: string;
}
export type Surface = keyof Place;

/** By the id of the inventory entry. */
// One line an entry, which prettier would break into several.
// prettier-ignore
export const KEPT: Record<string, Place> = {
	"repo.name": { repository: "name nameWithOwner owner", patch: "name", keys: "name full_name owner organization" },
	"repo.settings": { repository: "description descriptionHTML shortDescriptionHTML homepageUrl isTemplate webCommitSignoffRequired", patch: "description homepage is_template web_commit_signoff_required", keys: "description homepage is_template web_commit_signoff_required" },
	"repo.visibility": { repository: "visibility isPrivate", patch: "private visibility", keys: "private visibility" },
	"repo.topics": { routes: "/topics", repository: "repositoryTopics", keys: "topics" },
	"repo.features": { repository: "hasIssuesEnabled hasWikiEnabled hasProjectsEnabled hasDiscussionsEnabled", patch: "has_issues has_wiki has_projects", keys: "has_issues has_wiki has_projects has_discussions has_downloads" },
	"repo.pulls-policy": { repository: "pullRequestCreationPolicy issueCreationPolicy isBlankIssuesEnabled", patch: "pull_request_creation_policy", keys: "pull_request_creation_policy" },
	"repo.pulls-switch": { repository: "hasPullRequestsEnabled", patch: "has_pull_requests", keys: "has_pull_requests" },
	"repo.forking": { repository: "forkingAllowed", patch: "allow_forking", keys: "allow_forking" },
	"repo.sponsor": { repository: "hasSponsorshipsEnabled fundingLinks" },
	"repo.merge": { repository: "allowUpdateBranch autoMergeAllowed deleteBranchOnMerge mergeCommitAllowed mergeCommitMessage mergeCommitTitle rebaseMergeAllowed squashMergeAllowed squashMergeCommitMessage squashMergeCommitTitle squashPrTitleUsedAsDefault", patch: "allow_squash_merge allow_merge_commit allow_rebase_merge allow_auto_merge delete_branch_on_merge allow_update_branch use_squash_pr_title_as_default squash_merge_commit_title squash_merge_commit_message merge_commit_title merge_commit_message", keys: "allow_rebase_merge allow_squash_merge allow_auto_merge delete_branch_on_merge allow_merge_commit allow_update_branch use_squash_pr_title_as_default squash_merge_commit_title squash_merge_commit_message merge_commit_title merge_commit_message" },
	"repo.default-branch": { repository: "defaultBranchRef", patch: "default_branch", keys: "default_branch master_branch" },
	"repo.custom-properties": { routes: "/properties", repository: "repositoryCustomPropertyValue repositoryCustomPropertyValues", keys: "custom_properties" },
	"repo.autolinks": { routes: "/autolinks" },
	"repo.interactions": { routes: "/interaction-limits", repository: "interactionAbility" },
	"repo.pull-cap": { routes: "/interaction-limits/pulls/creation-cap /interaction-limits/pulls/bypass-list", repository: "pullRequestCreationCapConfig" },
	"repo.social-preview": { repository: "openGraphImageUrl usesCustomOpenGraphImage" },
	"repo.created": { repository: "createdAt", keys: "created_at" },
	"repo.internal-id": { repository: "id databaseId fullDatabaseId", keys: "id node_id" },
	"repo.origin": { repository: "isFork parent templateRepository", keys: "fork parent source template_repository" },
	"repo.stars": { routes: "/stargazers", repository: "stargazerCount stargazers", keys: "stargazers_count watchers watchers_count" },
	"repo.watchers": { routes: "/subscribers", repository: "watchers", keys: "subscribers_count" },
	"repo.public-forks": { routes: "/forks", repository: "forkCount forks", keys: "forks forks_count network_count" },
	"repo.traffic": { routes: "/traffic /stats" },
	"repo.archived": { repository: "isArchived archivedAt", patch: "archived", keys: "archived" },

	"code.refs": { routes: "/branches /commits /compare /contents /git /tags /readme /license /tarball /zipball /languages /contributors /codeowners /community /dependency-graph /compare/{base}...{head}", repository: "ref refs object submodules isEmpty diskUsage languages primaryLanguage licenseInfo codeowners codeOfConduct contributingGuidelines issueTemplates pullRequestTemplates contactLinks securityPolicyUrl isSecurityPolicyEnabled pushedAt updatedAt dependencyGraphManifests", keys: "size language license code_of_conduct pushed_at updated_at" },
	"code.commit-comments": { routes: "/comments /commits/{commit_sha}/comments", repository: "commitComments" },
	"code.checks": { routes: "/check-runs /check-suites /commits/{ref}/check-runs /commits/{ref}/check-suites" },
	"code.statuses": { routes: "/commits/{ref}/status /commits/{ref}/statuses" },
	"code.deployments": { routes: "/deployments", repository: "deployments" },
	"code.attestations": { routes: "/attestations", org: "/attestations/repositories" },
	"code.sha256": { routes: "/hash-algorithm" },

	"issues.all": { routes: "/issues /issues/{issue_number}/comments", repository: "issue issues issueOrPullRequest", issue: "title titleHTML body bodyHTML bodyText bodyResourcePath bodyUrl author authorAssociation createdAt createdViaEmail updatedAt publishedAt editor lastEditedAt comments participants state closed closedAt includesCreatedEdit", keys: "open_issues open_issues_count" },
	"issues.numbers": { issue: "number url resourcePath" },
	"issues.labels": { routes: "/labels", repository: "label labels" },
	"issues.milestones": { routes: "/milestones", repository: "milestone milestones" },
	"issues.marks": { routes: "/issues/{issue_number}/labels", issue: "labels milestone" },
	"issues.assignees": { routes: "/assignees /issues/{issue_number}/assignees", repository: "assignableUsers suggestedActors", issue: "assignees assignedActors" },
	"issues.type": { routes: "/issue-types", repository: "issueType issueTypes", issue: "issueType" },
	"issues.parent": { routes: "/issues/{issue_number}/parent", issue: "parent" },
	"issues.sub-order": { routes: "/issues/{issue_number}/sub_issues", issue: "subIssues subIssuesSummary" },
	"issues.blocked-by": { routes: "/issues/{issue_number}/dependencies /issues/{issue_number}/dependencies/blocked_by /issues/{issue_number}/dependencies/blocking", issue: "blockedBy blocking issueDependenciesSummary trackedInIssues trackedIssues trackedIssuesCount" },
	"issues.relates-to": { routes: "/issues/{issue_number}/relates_to", issue: "relatesTo" },
	"issues.fields": { routes: "/issues/{issue_number}/issue-field-values", repository: "issueFields pinnedIssueFields", issue: "issueFieldValues" },
	"issues.locks": { repository: "lockReason", issue: "locked activeLockReason" },
	"issues.pins": { repository: "pinnedIssues", issue: "isPinned" },
	"issues.pinned-comment": { issue: "pinnedIssueComment" },
	"issues.board-place": { issue: "projectItems projectCards projectV2 projectsV2" },
	"issues.board-link": { repository: "project projects projectV2 projectsV2 projectsResourcePath projectsUrl recentProjects" },
	"issues.reactions": { issue: "reactions reactionGroups", routes: "/issues/{issue_number}/reactions" },
	"issues.history": { issue: "userContentEdits" },
	"issues.timeline": { routes: "/issues/events /issues/{issue_number}/events /issues/{issue_number}/timeline", issue: "timeline timelineItems" },
	"issues.close-reason": { issue: "stateReason duplicateOf" },
	"issues.status": { repository: "planningStatuses", issue: "status" },
	"issues.linked-branch": { issue: "linkedBranches" },
	"issues.linked-pull": { issue: "closedByPullRequestsReferences" },

	"pulls.numbers": { routes: "/pulls /stacks /commits/{commit_sha}/pulls /commits/{commit_sha}/branches-where-head", repository: "pullRequest pullRequests" },
	"discussions.all": { repository: "discussion discussions" },
	"discussions.categories": { repository: "discussionCategory discussionCategories" },
	"discussions.pins": { repository: "pinnedDiscussions" },
	"releases.notes": { routes: "/releases", repository: "release releases latestRelease" },
	"releases.files": { routes: "/releases/assets /releases/{release_id}/assets" },
	"releases.reactions": { routes: "/releases/{release_id}/reactions" },
	"packages.linked": { repository: "packages" },

	"people.collaborators": { routes: "/collaborators", repository: "collaborators mentionableUsers", keys: "permissions" },
	"people.teams": { routes: "/teams" },
	"people.invitations": { routes: "/invitations" },
	"people.deploy-keys": { routes: "/keys", repository: "deployKeys" },
	"people.webhooks": { routes: "/hooks" },
	"people.deliveries": { routes: "/hooks/{hook_id}/deliveries" },
	"people.apps": { routes: "/installation" },
	"people.tokens": { org: "/personal-access-tokens /personal-access-token-requests" },
	"people.codespaces": { routes: "/codespaces /codespaces/devcontainers /codespaces/machines /codespaces/new /codespaces/permissions_check" },

	"secrets.actions": { routes: "/actions/secrets" },
	"secrets.environment": { routes: "/environments/{environment_name}/secrets /environments/{environment_name}/secrets/public-key" },
	"secrets.dependabot": { routes: "/dependabot/secrets" },
	"secrets.codespaces": { routes: "/codespaces/secrets" },
	"secrets.agents": { routes: "/agents/secrets" },
	"secrets.variables": { routes: "/actions/variables" },
	"secrets.environment-variables": { routes: "/environments/{environment_name}/variables" },
	"secrets.agent-variables": { routes: "/agents/variables" },
	"secrets.org": { routes: "/actions/organization-secrets /actions/organization-variables", org: "/actions/secrets /actions/variables /dependabot/secrets" },
	"secrets.org-codespaces": { org: "/codespaces/secrets" },
	"secrets.org-agents": { routes: "/agents/organization-secrets /agents/organization-variables", org: "/agents" },

	"rules.environments": { routes: "/environments /environments/{environment_name}/deployment-branch-policies", repository: "environment environments" },
	"rules.environment-apps": { routes: "/environments/{environment_name}/deployment_protection_rules /environments/{environment_name}/deployment_protection_rules/apps" },
	"rules.environment-pins": { repository: "pinnedEnvironments" },
	"rules.rulesets": { routes: "/rulesets /rules", repository: "ruleset rulesets" },
	"rules.branch-protection": { routes: "/branches/{branch}/protection", repository: "branchProtectionRules mergeQueue" },
	"rules.bypass-record": { routes: "/rulesets/rule-suites" },

	"actions.permissions": { routes: "/actions/permissions /actions/permissions/selected-actions" },
	"actions.token": { routes: "/actions/permissions/workflow" },
	"actions.access": { routes: "/actions/permissions/access" },
	"actions.fork-workflows": { routes: "/actions/permissions/fork-pr-workflows-private-repos" },
	"actions.log-retention": { routes: "/actions/permissions/artifact-and-log-retention" },
	"actions.fork-approval": { routes: "/actions/permissions/fork-pr-contributor-approval" },
	"actions.policies": { routes: "/actions/policies" },
	"actions.oidc": { routes: "/actions/oidc" },
	"actions.cache-limits": { routes: "/actions/cache/retention-limit /actions/cache/storage-limit" },
	"actions.disabled-workflows": { routes: "/actions/workflows" },
	"actions.org-list": { org: "/actions/permissions/repositories" },
	"actions.runner-group": { org: "/actions/runner-groups /actions/permissions/self-hosted-runners /actions/permissions/self-hosted-runners/repositories" },
	"actions.immutable-list": { org: "/settings/immutable-releases" },
	"actions.copilot-list": { org: "/copilot" },
	"actions.runners": { routes: "/actions/runners" },
	"actions.runs": { routes: "/actions/runs /actions/jobs /actions/concurrency_groups" },
	"actions.artifacts": { routes: "/actions/artifacts" },
	"actions.caches": { routes: "/actions/caches /actions/cache/usage", org: "/actions/cache /actions/cache/usage-by-repository" },
	"actions.dependabot-list": { org: "/dependabot/repository-access" },

	"security.dependabot-alerts": { routes: "/vulnerability-alerts", repository: "hasVulnerabilityAlertsEnabled" },
	"security.dependabot-updates": { routes: "/automated-security-fixes", keys: "security_and_analysis.dependabot_security_updates" },
	"security.scanning": { patch: "security_and_analysis security_and_analysis.secret_scanning security_and_analysis.secret_scanning_push_protection security_and_analysis.advanced_security security_and_analysis.code_security security_and_analysis.secret_scanning_ai_detection security_and_analysis.secret_scanning_non_provider_patterns security_and_analysis.secret_scanning_delegated_alert_dismissal security_and_analysis.secret_scanning_delegated_bypass security_and_analysis.secret_scanning_delegated_bypass_options", keys: "security_and_analysis security_and_analysis.secret_scanning security_and_analysis.secret_scanning_push_protection security_and_analysis.advanced_security security_and_analysis.code_security security_and_analysis.secret_scanning_ai_detection security_and_analysis.secret_scanning_non_provider_patterns security_and_analysis.secret_scanning_delegated_alert_dismissal security_and_analysis.secret_scanning_delegated_bypass security_and_analysis.secret_scanning_delegated_bypass_options" },
	"security.patterns": { routes: "/secret-scanning/custom-patterns" },
	"security.code-scanning": { routes: "/code-scanning/default-setup" },
	"security.ai-scan": { routes: "/code-scanning/ai-scan" },
	"security.code-quality": { routes: "/code-quality" },
	"security.private-reports": { routes: "/private-vulnerability-reporting" },
	"security.immutable-releases": { routes: "/immutable-releases" },
	"security.copilot-review": { repository: "repositoryCopilotCodeReviewSettings" },
	"security.copilot-agent": { routes: "/copilot" },
	"security.org-configuration": { routes: "/code-security-configuration", org: "/code-security" },
	"security.alerts": { routes: "/code-scanning /secret-scanning /dependabot/alerts /code-scanning/alerts /code-scanning/alerts/{alert_number}/autofix /code-scanning/alerts/{alert_number}/instances /code-scanning/analyses /code-scanning/codeql/databases /code-scanning/codeql/variant-analyses/{codeql_variant_analysis_id} /code-scanning/codeql/variant-analyses/{codeql_variant_analysis_id}/repos/{repo_owner}/{repo_name} /code-scanning/sarifs /secret-scanning/alerts /secret-scanning/alerts/{alert_number}/locations /secret-scanning/scan-history", repository: "vulnerabilityAlert vulnerabilityAlerts" },
	"security.advisories": { routes: "/security-advisories" },
	"pages.site": { routes: "/pages", keys: "has_pages" }
};

/** In no entry, and why. */
export const NOT_HELD: Array<[string, Place]> = [
	["GitHub's addresses of the repo, which the new one gets", { routes: "/", repository: "url resourcePath mirrorUrl sshUrl", keys: "url" }],
	["GitHub's record of what happened, which starts anew", { routes: "/events /activity" }],
	[
		"about whoever asks, not about the repo",
		{
			routes: "/notifications /subscription",
			repository:
				"viewerCanAdminister viewerCanCreateIssues viewerCanCreateProjects viewerCanSeeIssueFields viewerCanSubscribe viewerCanUpdateTopics viewerContentWarning viewerDefaultCommitEmail viewerDefaultMergeMethod viewerHasStarred viewerPermission viewerPossibleCommitEmails viewerSubscription",
			issue:
				"viewerCanAssign viewerCanClose viewerCanDelete viewerCanLabel viewerCanReact viewerCanReopen viewerCanSetFields viewerCanSetMilestone viewerCanSetStatus viewerCanSubscribe viewerCanType viewerCanUpdate viewerCanUpdateMetadata viewerCannotUpdateReasons viewerDidAuthor viewerSubscription viewerThreadSubscriptionFormAction viewerThreadSubscriptionStatus isReadByViewer hovercard"
		}
	],
	[
		"a short-lived value or a state GitHub works out itself",
		{ repository: "tempCloneToken planFeatures", keys: "temp_clone_token anonymous_access_enabled" }
	],
	[
		"says what kind of repo it is, nothing to bring back",
		{ repository: "isDisabled isLocked isMirror isInOrganization isUserConfigurationRepository", keys: "disabled" }
	],
	[
		"ids and offers of GitHub's own",
		{ routes: "/issues/{issue_number}/suggestions", issue: "id databaseId fullDatabaseId repository pendingSuggestions suggestedActors" }
	],
	["a run of an import or a migration, not something the repo holds", { routes: "/import", org: "/migrations" }]
];

const spec = (): Record<string, Record<string, unknown>> =>
	JSON.parse(readFileSync(join(process.cwd(), "node_modules", "@octokit", "openapi", "generated", "api.github.com.deref.json"), "utf8"))
		.paths;

/** Everything the installed descriptions name, by surface. */
export function published(): Record<Surface, string[]> {
	const paths = spec();
	const repo = "/repos/{owner}/{repo}";
	const reads = Object.keys(paths).filter((path) => paths[path]!.get !== undefined);
	const update = paths[repo]!.patch as { requestBody: { content: Record<string, { schema: { properties: object } }> } };
	const full = paths[repo]!.get as { responses: Record<string, { content: Record<string, { schema: { properties: object } }> }> };
	const schema = JSON.parse(readFileSync(join(process.cwd(), "node_modules", "@octokit", "graphql-schema", "schema.json"), "utf8"));
	const fields = (type: string): string[] =>
		(schema.__schema.types as Array<{ name: string; fields: Array<{ name: string }> | null }>)
			.find((t) => t.name === type)!
			.fields!.map((f) => f.name);
	/** The names of an object's properties, with those inside `security_and_analysis`, each of which is a setting. */
	const named = (properties: object): string[] =>
		Object.entries(properties as Record<string, { properties?: object }>).flatMap(([name, value]) => [
			name,
			...(name === "security_and_analysis" ? Object.keys(value.properties!).map((inner) => `${name}.${inner}`) : [])
		]);
	return {
		routes: reads.filter((path) => path === repo || path.startsWith(`${repo}/`)).map((path) => path.slice(repo.length) || "/"),
		org: reads.filter((path) => path.startsWith("/orgs/{org}/") && path.includes("repositor")).map((path) => path.slice(11)),
		repository: fields("Repository"),
		issue: fields("Issue"),
		patch: named(update.requestBody.content["application/json"]!.schema.properties),
		keys: named(full.responses["200"]!.content["application/json"]!.schema.properties).filter((key) => !key.includes("_url"))
	};
}

/** Where each route is a setting of its own: a token takes a longer one only by its `{parameter}`s. */
const EACH =
	"/actions/permissions /actions/cache /code-scanning /secret-scanning /environments/{environment_name} /issues/{issue_number} /interaction-limits";
const takes = (token: string, name: string): boolean => {
	if (token === name) return true;
	if (token === "/" || !name.startsWith(`${token}/`)) return false;
	const rest = name.slice(token.length + 1).split("/");
	return !EACH.split(" ").some((group) => name.startsWith(`${group}/`)) || rest.every((part) => part.startsWith("{"));
};

/** The names of one surface that neither an entry nor a reason takes. */
export function unplaced(surface: Surface, names: string[]): string[] {
	const places = [...Object.values(KEPT), ...NOT_HELD.map(([, place]) => place)];
	const taken = places.flatMap((place) => place[surface]?.split(" ") ?? []);
	const paths = surface === "routes" || surface === "org";
	return names.filter((name) => !taken.some((token) => (paths ? takes(token, name) : token === name)));
}

/** The ids the map places something under that no entry has. */
export const strangers = (map: Record<string, Place>, ids: string[]): string[] => Object.keys(map).filter((id) => !ids.includes(id));
