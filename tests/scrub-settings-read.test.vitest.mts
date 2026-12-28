/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settings-read.test.vitest.mts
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

/** The settings that are read and not written back: what each asks, and the three answers. */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { READ_SETTINGS, SETTINGS, readSettings, settingOf, settingReads } from "../src/core/verbs/scrub/settings.ts";
import { whyUnread } from "../src/core/verbs/scrub/rest.ts";
import { INVENTORY } from "../src/scrub/inventory.ts";

const AT = { owner: "example-org", repo: "repo" };
const R = "GET /repos/{owner}/{repo}";

interface Reply {
	status?: number;
	data?: unknown;
}
/** An HTTP failure as Octokit throws it. */
const failure = (status: number, message: string): Error =>
	Object.assign(new Error(message), { status, response: { status, headers: {} } });

const REPO = {
	private: false,
	has_pages: true,
	topics: ["one"],
	has_pull_requests: true,
	allow_forking: false,
	pull_request_creation_policy: "all"
};
const GRAPH = {
	issueCreationPolicy: "ALL",
	hasSponsorshipsEnabled: false,
	usesCustomOpenGraphImage: true,
	openGraphImageUrl: "https://example.com/card.png"
};
const POLICY = { id: 7, name: "pin", target: "repository", enforcement: "active", rules: [{ type: "example" }] };

/** What a public repo with one of everything answers. */
const answers = (): Record<string, unknown> => ({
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
	[`${R}/pages`]: {
		data: { build_type: "legacy", source: { branch: "main", path: "/" }, cname: null, https_enforced: true, public: true }
	}
});

/** Reads the settings from a GitHub that answers `over` in place of the usual, and lists what was asked. */
async function read(over: Record<string, unknown> = {}) {
	const table = { ...answers(), ...over };
	const asked: string[] = [];
	const sent: Record<string, Record<string, unknown>> = {};
	const request = async (route: string, params: Record<string, unknown>) => {
		asked.push(route);
		sent[route] = params;
		const rules = route === "POST /graphql" && String(params.query).includes("branchProtectionRules");
		const reply = table[rules ? "rules" : route];
		if (reply instanceof Error) throw reply;
		if (reply === undefined) throw failure(599, `unexpected route ${route}`);
		const { status = 200, data } = reply as Reply;
		return { status, data, headers: {} };
	};
	const got = await readSettings(AT, settingReads({ request } as never, AT));
	return { got, asked, sent };
}
const repoIs = (over: Record<string, unknown>) => ({ [R]: { data: { ...REPO, ...over } } });

const PUBLIC_VALUES = {
	"repo.topics": { topics: ["one"] },
	"repo.pulls-switch": { has_pull_requests: true },
	"repo.forking": { allow_forking: false },
	"repo.pulls-policy": { pulls: "all", issues: "ALL" },
	"repo.sponsor": { hasSponsorshipsEnabled: false },
	"repo.social-preview": { url: "https://example.com/card.png" },
	"repo.autolinks": [{ key_prefix: "T-", url_template: "https://example.com/<num>", is_alphanumeric: true }],
	"people.invitations": [{ login: "carol", permissions: "read", expired: false }],
	"people.deploy-keys": [{ title: "ci", key: "ssh-ed25519 AAAA", read_only: true, enabled: true }],
	"actions.token": { default_workflow_permissions: "read", can_approve_pull_request_reviews: false },
	"actions.log-retention": { days: 30 },
	"actions.fork-approval": { approval_policy: "first_time_contributors" },
	"actions.policies": [{ name: "pin", target: "repository", enforcement: "active", rules: [{ type: "example" }] }],
	"actions.oidc": { use_default: false, include_claim_keys: ["repo"] },
	"actions.disabled-workflows": [{ path: ".github/workflows/off.yml", state: "disabled_manually" }],
	"security.dependabot-alerts": { enabled: true },
	"security.dependabot-updates": { enabled: true, paused: false },
	"security.private-reports": { enabled: true },
	"security.immutable-releases": { enabled: false, enforced_by_owner: false },
	"rules.environment-apps": [],
	"rules.rulesets": [],
	"rules.branch-protection": [],
	"pages.site": { build_type: "legacy", cname: null, https_enforced: true, public: true, source: { branch: "main", path: "/" } }
};

describe("what is read", () => {
	it("answers every setting of a public repo with its value, and asks nothing of a private one", async () => {
		const { got, asked } = await read();
		const expected = Object.fromEntries(Object.entries(PUBLIC_VALUES).map(([id, value]) => [id, { value }]));
		expect(got).toEqual({
			...expected,
			"actions.access": { unavailable: "visibility" },
			"actions.fork-workflows": { unavailable: "visibility" }
		});
		expect(asked.filter((route) => route === R || route === "POST /graphql")).toEqual([R, "POST /graphql", "POST /graphql"]);
		expect(asked).not.toContain(`${R}/actions/permissions/access`);
		expect(asked).not.toContain(`${R}/actions/permissions/fork-pr-workflows-private-repos`);
	});

	it("asks a private repo what only it has, and not what only a public one has", async () => {
		const { got, asked } = await read(repoIs({ private: true }));
		expect(got["actions.access"]).toEqual({ value: { access_level: "none" } });
		expect(got["actions.fork-workflows"]).toEqual({
			value: {
				run_workflows_from_fork_pull_requests: false,
				send_write_tokens_to_workflows: false,
				send_secrets_and_variables: false,
				require_approval_for_fork_pr_workflows: true
			}
		});
		for (const [id, route] of [
			["actions.fork-approval", "actions/permissions/fork-pr-contributor-approval"],
			["security.private-reports", "private-vulnerability-reporting"]
		] as const) {
			expect(got[id], id).toEqual({ unavailable: "visibility" });
			expect(asked, id).not.toContain(`${R}/${route}`);
		}
	});
});

describe("what a value leaves out", () => {
	it("is null for a repo without a preview picture of its own", async () => {
		const graph = { ...GRAPH, usesCustomOpenGraphImage: false };
		const { got } = await read({ "POST /graphql": { data: { data: { repository: graph } } } });
		expect(got["repo.social-preview"]).toEqual({ value: null });
	});

	it("asks only for the repo's own Actions policies", async () => {
		const { sent } = await read();
		expect(sent[`${R}/actions/policies`]).toMatchObject({ has_parents: false });
	});
});

describe("what GitHub says only in part", () => {
	const OIDC = `${R}/actions/oidc/customization/sub`;

	it("keeps whether a sign-in token names the repo by id, and not the claim's prefix", async () => {
		const data = { use_default: true, use_immutable_subject: true, sub_claim_prefix: "repo:example-org@1/repo@2" };
		const { got } = await read({ [OIDC]: { data } });
		expect(got["actions.oidc"]).toStrictEqual({ value: { use_default: true, use_immutable_subject: true } });
	});

	it("leaves out who may open issues where GitHub says null", async () => {
		const graph = { ...GRAPH, issueCreationPolicy: null };
		const { got } = await read({ "POST /graphql": { data: { data: { repository: graph } } } });
		expect(got["repo.pulls-policy"]).toStrictEqual({ value: { pulls: "all" } });
	});

	it("reads 100 autolinks and more, which GitHub doesn't page", async () => {
		const links = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, key_prefix: `K${i}-`, url_template: "u", is_alphanumeric: true }));
		const { got, asked } = await read({ [`${R}/autolinks`]: { data: links } });
		expect(got["repo.autolinks"]).toHaveProperty("value.length", 120);
		expect(asked.filter((route) => route === `${R}/autolinks`)).toHaveLength(1);
	});
});

describe("not available here", () => {
	it.each([
		["actions.fork-approval", "actions/permissions/fork-pr-contributor-approval", "Validation Failed", false],
		["actions.access", "actions/permissions/access", "Access policy only applies to internal and private repositories.", true],
		[
			"actions.fork-workflows",
			"actions/permissions/fork-pr-workflows-private-repos",
			"Fork PR workflow settings is not allowed for public repositories.",
			true
		]
	])("%s: a listed 422 says so, another text is unread", async (id, route, text, isPrivate) => {
		const over = { ...repoIs({ private: isPrivate }), [`${R}/${route}`]: failure(422, `${text} - https://docs.github.com/x`) };
		expect((await read(over)).got[id]).toEqual({ unavailable: "visibility" });
		const other = await read({ ...over, [`${R}/${route}`]: failure(422, "Something else") });
		expect(other.got[id]).toMatchObject({ unread: { why: "refused" } });
	});

	it("hands on an entry's own answer, where an empty list of protection rules proves nothing", async () => {
		const { got } = await read(repoIs({ private: true }));
		expect(got["rules.branch-protection"]).toMatchObject({ unread: { why: "unsure" }, needs: "Administration" });
	});

	it("names Actions where the environments can't be listed", async () => {
		const { got } = await read({ [`${R}/environments`]: failure(403, "Resource not accessible by personal access token") });
		expect(got["rules.environment-apps"]).toEqual({ unread: { why: "forbidden" }, needs: "Actions" });
	});

	it("takes switched-off Dependabot alerts for off, and any other 404 for unread", async () => {
		const route = `${R}/vulnerability-alerts`;
		const off = await read({ [route]: failure(404, "Vulnerability alerts are disabled.") });
		expect(off.got["security.dependabot-alerts"]).toEqual({ value: { enabled: false } });
		const gone = await read({ [route]: failure(404, "Not Found") });
		expect(gone.got["security.dependabot-alerts"]).toEqual({ unread: { why: "missing" }, needs: "Administration" });
	});

	it("takes a 404 from Pages for no site only when the repo says it has none", async () => {
		const route = `${R}/pages`;
		const none = await read({ ...repoIs({ has_pages: false }), [route]: failure(404, "Not Found") });
		expect(none.got["pages.site"]).toEqual({ value: null });
		const has = await read({ [route]: failure(404, "Not Found") });
		expect(has.got["pages.site"]).toEqual({ unread: { why: "missing" }, needs: "Pages" });
	});
});

describe("unread and thrown", () => {
	const KEYS = `${R}/keys`;

	it("names the permission where one is missing, and reads the rest", async () => {
		const { got } = await read({ [KEYS]: failure(403, "Resource not accessible by personal access token") });
		expect(got["people.deploy-keys"]).toEqual({ unread: { why: "forbidden" }, needs: "Administration" });
		expect(got["repo.autolinks"]).toHaveProperty("value");
	});

	it.each([400, 402, 405, 409, 422])("takes a %i for unread, with its reason", async (status) => {
		const { got } = await read({ [KEYS]: failure(status, "Refused") });
		expect(got["people.deploy-keys"]).toEqual({ unread: { why: "refused" }, needs: "Administration" });
		expect(got["repo.autolinks"]).toHaveProperty("value");
	});

	it("throws a rate limit that GraphQL reports, as a limit", async () => {
		const errors = [{ type: "RATE_LIMITED", message: "limit" }];
		const thrown = await read({ "POST /graphql": { data: { errors } } }).catch((err: unknown) => err);
		expect(String(thrown)).toContain("GitHub's rate limit was reached");
		expect(whyUnread(thrown).why).toBe("limit");
	});

	it("says the same of a GraphQL answer that is forbidden", async () => {
		const errors = [{ type: "FORBIDDEN", message: "Resource not accessible by personal access token" }];
		const { got } = await read({ "POST /graphql": { data: { errors } } });
		expect(got["repo.sponsor"]).toEqual({ unread: { why: "forbidden" }, needs: "Metadata" });
		expect(got["repo.topics"]).toHaveProperty("value");
	});

	it.each([
		["a 502", failure(502, "Server Error"), "noanswer", "Server Error"],
		["a rate limit", failure(429, "slow down"), "limit", "GitHub's rate limit was reached"],
		["a 401", failure(401, "Bad credentials"), "token", "GitHub refused the token"],
		["no answer", new Error("socket hang up"), "noanswer", "socket hang up"],
		["a 408", failure(408, "Request Timeout"), "noanswer", "Request Timeout"],
		["a rate limit as a 403", failure(403, "You have exceeded a secondary rate limit"), "limit", "GitHub's rate limit was reached"]
	])("throws %s on, and says the call can be repeated", async (_what, error, why, said) => {
		const thrown = await read({ [KEYS]: error }).catch((err: unknown) => err);
		expect(String(thrown)).toContain(`people.deploy-keys was not read: ${said}. The call can be repeated.`);
		expect(whyUnread(thrown).why).toBe(why);
	});

	it("throws the same way when the repo itself can't be read", async () => {
		await expect(read({ [R]: failure(502, "Server Error") })).rejects.toThrow("the repo was not read: Server Error");
	});

	it.each([
		["topics", repoIs({ topics: [1] }), "repo.topics", "topics"],
		[
			"claim keys that are texts",
			{ [`${R}/actions/oidc/customization/sub`]: { data: { use_default: false, include_claim_keys: [1] } } },
			"actions.oidc",
			"include_claim_keys"
		],
		["a switch that is one", repoIs({ allow_forking: "no" }), "repo.forking", "allow_forking"],
		["the visibility", repoIs({ private: undefined }), "the repo", "private"],
		["a GraphQL field", { "POST /graphql": { data: { data: { repository: {} } } } }, "repo.pulls-policy", "issueCreationPolicy"],
		["a field of a single answer", { [`${R}/immutable-releases`]: { data: {} } }, "security.immutable-releases", "enabled"],
		["a field of a row", { [KEYS]: { data: [{ id: 3, title: "ci", key: "k" }] } }, "people.deploy-keys", "read_only"],
		[
			"an invitee's name",
			{ [`${R}/invitations`]: { data: [{ id: 2, invitee: {}, permissions: "read", expired: false }] } },
			"people.invitations",
			"login"
		],
		["a site's branch", { [`${R}/pages`]: { data: { cname: null, public: true, source: { path: "/" } } } }, "pages.site", "branch"]
	])("throws an answer without %s as malformed", async (_what, over, id, field) => {
		await expect(read(over)).rejects.toThrow(`${id} was not read: GitHub's answer has no usable ${field}`);
	});

	it.each([
		["topics", repoIs({ topics: undefined }), "repo.topics", {}],
		["a switch", repoIs({ has_pull_requests: undefined }), "repo.pulls-switch", {}],
		["forking", repoIs({ allow_forking: undefined }), "repo.forking", {}],
		["the pull request policy", repoIs({ pull_request_creation_policy: undefined }), "repo.pulls-policy", { issues: "ALL" }],
		[
			"an invitation's expired",
			{ [`${R}/invitations`]: { data: [{ id: 2, invitee: null, permissions: "read" }] } },
			"people.invitations",
			[{ login: null, permissions: "read" }]
		],
		[
			"a key's enabled",
			{ [KEYS]: { data: [{ id: 3, title: "ci", key: "k", read_only: true }] } },
			"people.deploy-keys",
			[{ title: "ci", key: "k", read_only: true }]
		],
		[
			"the claim keys",
			{ [`${R}/actions/oidc/customization/sub`]: { data: { use_default: false } } },
			"actions.oidc",
			{ use_default: false }
		],
		["a site's optional fields", { [`${R}/pages`]: { data: { cname: null, public: true } } }, "pages.site", { cname: null, public: true }],
		[
			"a policy's rules",
			{ [`${R}/actions/policies/{policy_id}`]: { data: { id: 7, name: "pin", target: "repository", enforcement: "active" } } },
			"actions.policies",
			[{ name: "pin", target: "repository", enforcement: "active" }]
		]
	])("leaves %s out of the value when GitHub didn't say", async (_what, over, id, value) => {
		const { got } = await read(over);
		expect(got[id]).toStrictEqual({ value });
	});

	it("takes anything but a 204 for no answer about Dependabot alerts", async () => {
		await expect(read({ [`${R}/vulnerability-alerts`]: { status: 200, data: {} } })).rejects.toThrow(
			"security.dependabot-alerts was not read"
		);
	});
});

describe("the table", () => {
	it("holds only entries that are read, and none of them restores", () => {
		for (const [id, entry] of Object.entries(READ_SETTINGS)) {
			expect(entry, id).not.toHaveProperty("write");
			expect(settingOf(id), id).toBeUndefined();
			expect(Object.keys(SETTINGS), id).not.toContain(id);
		}
	});

	it("names each entry as the inventory does", () => {
		const known = new Set(INVENTORY.map((entry) => entry.id));
		for (const id of Object.keys(READ_SETTINGS)) expect(known, id).toContain(id);
	});

	it("skips a visibility exactly where the inventory says the repo must have the other", () => {
		const inventory = new Map(INVENTORY.map((entry) => [entry.id, entry.repo]));
		for (const [id, entry] of Object.entries(READ_SETTINGS)) {
			const repo = inventory.get(id);
			// "plan" isn't a visibility: GitHub is asked and answers for itself.
			expect(entry.only, id).toBe(repo === "plan" ? undefined : repo);
		}
	});

	it("needs only permissions that are on the docs' list for the scrub token", () => {
		const docs = readFileSync("docs/scrub.md", "utf8");
		const list = docs.slice(docs.indexOf("### The scrub PAT's permissions"), docs.indexOf("### The packages token"));
		// Every fine-grained token has Metadata.
		const missing = Object.entries(READ_SETTINGS).filter(([, { needs }]) => needs !== "Metadata" && !list.includes(`- **${needs}:**`));
		expect(missing.map(([id]) => id)).toEqual([]);
	});
});
