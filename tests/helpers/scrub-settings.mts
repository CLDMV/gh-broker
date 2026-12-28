/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/scrub-settings.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { READ_SETTINGS, readSettings, settingReads, type Answer } from "../../src/core/verbs/scrub/settings.ts";

/** "None" where it isn't an empty list. */
const NONE: Record<string, unknown> = {
	"repo.topics": { topics: [] },
	"repo.pull-cap": { enabled: false, max_open_pull_requests: 1, exempt: [] },
	"security.copilot-agent": null,
	"security.org-configuration": null
};

/** Every row was read, and the repo has none of it. */
export const NO_SETTINGS: Record<string, Answer> = Object.fromEntries(
	[...Object.keys(READ_SETTINGS), "code.refs"].map((id) => [id, { value: id in NONE ? NONE[id] : [] }])
);

export const AT = { owner: "example-org", repo: "repo" };
export const R = "GET /repos/{owner}/{repo}";

export interface Reply {
	status?: number;
	data?: unknown;
}
/** An HTTP failure as Octokit throws it. */
export const failure = (status: number, message: string): Error =>
	Object.assign(new Error(message), { status, response: { status, headers: {} } });

export const REPO = {
	private: false,
	has_pages: true,
	topics: ["one"],
	has_pull_requests: true,
	allow_forking: false,
	pull_request_creation_policy: "all"
};
export const GRAPH = {
	issueCreationPolicy: "ALL",
	hasSponsorshipsEnabled: false,
	usesCustomOpenGraphImage: true,
	openGraphImageUrl: "https://example.com/card.png"
};
const POLICY = { id: 7, name: "pin", target: "repository", enforcement: "active", rules: [{ type: "example" }] };

export const AGENT = {
	mcp_configuration: null,
	enabled_tools: { codeql: true, copilot_code_review: false },
	require_actions_workflow_approval: true,
	is_firewall_enabled: true,
	is_firewall_recommended_allowlist_enabled: true,
	custom_allowlist: [],
	is_automations_enabled: false,
	require_write_access_for_automation_triggers: true
};

/** What a public repo with one of everything answers. */
export const answers = (): Record<string, unknown> => ({
	[R]: { data: REPO },
	"POST /graphql": { data: { data: { repository: GRAPH } } },
	[`${R}/autolinks`]: { data: [{ id: 1, key_prefix: "T-", url_template: "https://example.com/<num>", is_alphanumeric: true }] },
	[`${R}/invitations`]: { data: [{ id: 2, invitee: { login: "carol" }, permissions: "read", expired: false }] },
	[`${R}/keys`]: { data: [{ id: 3, title: "ci", key: "ssh-ed25519 AAAA", read_only: true, enabled: true }] },
	[`${R}/actions/permissions/workflow`]: { data: { default_workflow_permissions: "read", can_approve_pull_request_reviews: false } },
	[`${R}/actions/permissions/artifact-and-log-retention`]: { data: { days: 30, maximum_allowed_days: 90 } },
	[`${R}/actions/permissions/access`]: { data: { access_level: "none" } },
	[`${R}/actions/permissions/fork-pr-workflows-private-repos`]: {
		data: {
			run_workflows_from_fork_pull_requests: false,
			send_write_tokens_to_workflows: false,
			send_secrets_and_variables: false,
			require_approval_for_fork_pr_workflows: true
		}
	},
	[`${R}/actions/permissions/fork-pr-contributor-approval`]: { data: { approval_policy: "first_time_contributors" } },
	[`${R}/actions/policies`]: { data: { total_count: 1, policies: [{ id: 7 }] } },
	[`${R}/actions/policies/{policy_id}`]: { data: POLICY },
	[`${R}/actions/oidc/customization/sub`]: { data: { use_default: false, include_claim_keys: ["repo"] } },
	[`${R}/actions/workflows`]: {
		data: {
			total_count: 2,
			workflows: [
				{ id: 4, path: ".github/workflows/on.yml", state: "active" },
				{ id: 5, path: ".github/workflows/off.yml", state: "disabled_manually" }
			]
		}
	},
	[`${R}/vulnerability-alerts`]: { status: 204, data: "" },
	[`${R}/automated-security-fixes`]: { data: { enabled: true, paused: false } },
	[`${R}/private-vulnerability-reporting`]: { data: { enabled: true } },
	[`${R}/immutable-releases`]: { data: { enabled: false, enforced_by_owner: false } },
	[`${R}/environments`]: { data: { total_count: 0, environments: [] } },
	[`${R}/rulesets`]: { data: [] },
	rules: { data: { data: { repository: { branchProtectionRules: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } } } },
	[`${R}/interaction-limits`]: { data: {} },
	[`${R}/interaction-limits/pulls/creation-cap`]: { data: { enabled: false, max_open_pull_requests: 1, include_drafts: false } },
	[`${R}/interaction-limits/pulls/bypass-list`]: { data: [] },
	[`${R}/agents/variables`]: { data: { total_count: 0, variables: [] } },
	[`${R}/actions/cache/retention-limit`]: { data: { max_cache_retention_days: 7 } },
	[`${R}/actions/cache/storage-limit`]: { data: { max_cache_size_gb: 10 } },
	[`${R}/secret-scanning/custom-patterns`]: { data: [] },
	[`${R}/code-scanning/default-setup`]: { data: { state: "not-configured", languages: [] } },
	[`${R}/code-scanning/ai-scan`]: { data: { pr_scan: "disabled" } },
	[`${R}/code-quality/setup`]: { data: { state: "not-configured" } },
	[`${R}/dependabot/runner-settings`]: { data: { runner_type: "standard", runner_labels: [], runner_group: null } },
	[`${R}/copilot/code-review/settings`]: { data: { review_effort: { configured: "low", effective: "low" }, mcp_enabled: false } },
	[`${R}/copilot/cloud-agent/configuration`]: { data: AGENT },
	[`${R}/code-security-configuration`]: { status: 204, data: "" },
	pins: { data: { data: { repository: { pinnedEnvironments: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } } } },
	[`${R}/pages`]: {
		data: { build_type: "legacy", source: { branch: "main", path: "/" }, cname: null, https_enforced: true, public: true }
	}
});

/** Reads the settings from a GitHub that answers `over` in place of the usual, and lists what was asked. */
export async function read(over: Record<string, unknown> = {}) {
	const table = { ...answers(), ...over };
	const asked: string[] = [];
	const sent: Record<string, Record<string, unknown>> = {};
	const request = async (route: string, params: Record<string, unknown>) => {
		asked.push(route);
		sent[route] = params;
		const query = route === "POST /graphql" ? String(params.query) : "";
		const key = query.includes("branchProtectionRules") ? "rules" : query.includes("pinnedEnvironments") ? "pins" : route;
		const found = table[key];
		// A function answers by what was asked, for a list of several pages.
		const reply: unknown = typeof found === "function" ? found(params) : found;
		if (reply instanceof Error) throw reply;
		if (reply === undefined) throw failure(599, `unexpected route ${route}`);
		const { status = 200, data } = reply as Reply;
		return { status, data, headers: {} };
	};
	const got = await readSettings(AT, settingReads({ request } as never, AT));
	return { got, asked, sent };
}
export const repoIs = (over: Record<string, unknown>) => ({ [R]: { data: { ...REPO, ...over } } });
