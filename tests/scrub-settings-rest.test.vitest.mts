/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settings-rest.test.vitest.mts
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

/** The last settings a snapshot reads: each one's answer, none, no permission, no answer and change. */

import { describe, expect, it } from "vitest";
import { gapOf, savedSettingNames, settingsChanged } from "../src/scrub/saved-settings.ts";
import { INVENTORY } from "../src/scrub/inventory.ts";
import { AGENT, R, failure, read, repoIs } from "./helpers/scrub-settings.mts";

const FORBIDDEN = "Resource not accessible by personal access token";
const reply = (data: unknown) => ({ data });
const limits = `${R}/interaction-limits`;
const cap = `${limits}/pulls/creation-cap`;
const bypass = `${limits}/pulls/bypass-list`;
const agentVariables = `${R}/agents/variables`;
const days = `${R}/actions/cache/retention-limit`;
const size = `${R}/actions/cache/storage-limit`;
const patterns = `${R}/secret-scanning/custom-patterns`;
const scanning = `${R}/code-scanning/default-setup`;
const aiScan = `${R}/code-scanning/ai-scan`;
const quality = `${R}/code-quality/setup`;
const runner = `${R}/dependabot/runner-settings`;
const review = `${R}/copilot/code-review/settings`;
const agent = `${R}/copilot/cloud-agent/configuration`;
const orgConfiguration = `${R}/code-security-configuration`;

const variables = (...list: Array<[string, string]>) =>
	reply({ total_count: list.length, variables: list.map(([name, value]) => ({ name, value })) });
const pins = (...names: Array<[string, number]>) =>
	reply({
		data: {
			repository: {
				pinnedEnvironments: {
					totalCount: names.length,
					pageInfo: { hasNextPage: false },
					nodes: names.map(([name, position]) => ({ id: `E_${name}`, position, environment: { name } }))
				}
			}
		}
	});
const pattern = (text: string) => ({ id: 1, name: "token", pattern: text, state: "published", push_protection_enabled: true });
const attached = (name: string) => reply({ status: "attached", configuration: { id: 4, name } });
const mcp = (...args: string[]) => ({ ...AGENT, mcp_configuration: { mcpServers: { one: { command: "run", args } } } });

interface Case {
	id: string;
	label: string;
	route: string;
	needs: string;
	/** What GitHub answers, and what is saved of it. */
	some: unknown;
	value: unknown;
	/** The answer for "there is none", and what is saved of that. */
	none: unknown;
	empty: unknown;
	/** Another answer than `some`. */
	other: unknown;
}

const CASES: Case[] = [
	{
		id: "repo.interactions",
		label: "Interaction limit",
		route: limits,
		needs: "Administration",
		some: reply({ limit: "existing_users", origin: "repository", expires_at: "2027-01-01T00:00:00Z" }),
		value: { limit: "existing_users", origin: "repository", expires_at: "2027-01-01T00:00:00Z" },
		none: reply({}),
		empty: null,
		other: reply({ limit: "collaborators_only", origin: "repository", expires_at: "2027-01-01T00:00:00Z" })
	},
	{
		id: "repo.pull-cap",
		label: "Limit on open pull requests",
		route: cap,
		needs: "Administration",
		some: reply({ enabled: true, max_open_pull_requests: 3, include_drafts: true }),
		value: { enabled: true, max_open_pull_requests: 3, include_drafts: true, exempt: [] },
		none: reply({ enabled: false, max_open_pull_requests: 1, include_drafts: false }),
		empty: { enabled: false, max_open_pull_requests: 1, include_drafts: false, exempt: [] },
		other: reply({ enabled: true, max_open_pull_requests: 4, include_drafts: true })
	},
	{
		id: "secrets.agent-variables",
		label: "Variable for agents",
		route: agentVariables,
		needs: "Agent variables",
		some: variables(["MODE", "fast"]),
		value: [{ name: "MODE", value: "fast" }],
		none: variables(),
		empty: [],
		other: variables(["MODE", "slow"])
	},
	{
		id: "rules.environment-pins",
		label: "Pinned environments",
		route: "pins",
		needs: "Actions",
		some: pins(["prod", 0], ["test", 1]),
		value: [
			{ name: "prod", position: 0 },
			{ name: "test", position: 1 }
		],
		none: pins(),
		empty: [],
		other: pins(["test", 0], ["prod", 1])
	},
	{
		id: "actions.cache-limits",
		label: "Cache limits",
		route: days,
		needs: "Administration",
		some: reply({ max_cache_retention_days: 3 }),
		value: { max_cache_retention_days: 3, max_cache_size_gb: 10 },
		none: reply({ max_cache_retention_days: 7 }),
		empty: { max_cache_retention_days: 7, max_cache_size_gb: 10 },
		other: reply({ max_cache_retention_days: 4 })
	},
	{
		id: "security.patterns",
		label: "Own search pattern",
		route: patterns,
		needs: "Administration",
		some: reply([pattern("abc[0-9]+")]),
		value: [{ name: "token", pattern: "abc[0-9]+", state: "published", push_protection_enabled: true }],
		none: reply([]),
		empty: [],
		other: reply([pattern("abd[0-9]+")])
	},
	{
		id: "security.code-scanning",
		label: "Code scanning setup",
		route: scanning,
		needs: "Administration",
		some: reply({ state: "configured", languages: ["ruby"], query_suite: "default", schedule: "weekly", updated_at: "x" }),
		value: { state: "configured", languages: ["ruby"], query_suite: "default", schedule: "weekly" },
		none: reply({ state: "not-configured", languages: ["ruby"] }),
		empty: { state: "not-configured" },
		other: reply({ state: "configured", languages: ["ruby"], query_suite: "extended", schedule: "weekly" })
	},
	{
		id: "security.ai-scan",
		label: "AI scan",
		route: aiScan,
		needs: "Code scanning alerts",
		some: reply({ pr_scan: "enabled" }),
		value: { pr_scan: "enabled" },
		none: reply({ pr_scan: "disabled" }),
		empty: { pr_scan: "disabled" },
		other: reply({ pr_scan: "disabled" })
	},
	{
		id: "security.code-quality",
		label: "Code quality setup",
		route: quality,
		needs: "Administration",
		some: reply({ state: "configured", languages: ["ruby"], ai_findings_option: "on_push" }),
		value: { state: "configured", languages: ["ruby"], ai_findings_option: "on_push" },
		none: reply({ state: "not-configured", languages: ["ruby"] }),
		empty: { state: "not-configured" },
		other: reply({ state: "configured", languages: ["ruby"], ai_findings_option: "disabled" })
	},
	{
		id: "security.dependabot-runner",
		label: "Dependabot runner choice",
		route: runner,
		needs: "Administration",
		some: reply({ runner_type: "labeled", runner_labels: ["dependabot"], runner_group: "one" }),
		value: { runner_type: "labeled", runner_labels: ["dependabot"], runner_group: "one" },
		none: reply({ runner_type: "standard", runner_labels: [], runner_group: null }),
		empty: { runner_type: "standard", runner_labels: [], runner_group: null },
		other: reply({ runner_type: "labeled", runner_labels: ["other"], runner_group: "one" })
	},
	{
		id: "security.copilot-review",
		label: "Copilot review settings",
		route: review,
		needs: "Administration",
		some: reply({ review_effort: { configured: "high", effective: "low" }, severity_filter: "all", mcp_enabled: true }),
		value: { configured: "high", severity_filter: "all", mcp_enabled: true },
		none: reply({ review_effort: { configured: null }, mcp_enabled: false }),
		empty: { configured: null, mcp_enabled: false },
		other: reply({ review_effort: { configured: "high" }, severity_filter: "all", mcp_enabled: false })
	},
	{
		id: "security.copilot-agent",
		label: "Copilot coding agent settings",
		route: agent,
		needs: "Administration",
		some: reply(mcp("a", "b")),
		value: mcp("a", "b"),
		none: reply(AGENT),
		empty: AGENT,
		other: reply(mcp("b", "a"))
	},
	{
		id: "security.org-configuration",
		label: "The organization's security configuration",
		route: orgConfiguration,
		needs: "Administration",
		some: attached("strict"),
		value: { name: "strict", status: "attached" },
		none: { status: 204, data: "" },
		empty: null,
		other: attached("loose")
	}
];

const forbidden = (route: string) =>
	route === "pins" ? reply({ errors: [{ type: "FORBIDDEN", message: FORBIDDEN }] }) : failure(403, FORBIDDEN);

describe.each(CASES)("$id", ({ id, label, route, needs, some, value, none, empty, other }) => {
	it("is saved as GitHub answers it", async () => {
		expect((await read({ [route]: some })).got[id]).toStrictEqual({ value });
	});

	it("says there is none where GitHub does", async () => {
		const { got } = await read({ [route]: none });
		expect(got[id]).toStrictEqual({ value: empty });
		expect(gapOf(id, got[id]!)).toBeUndefined();
	});

	it("is unread, with its permission, where the token may not", async () => {
		expect((await read({ [route]: forbidden(route) })).got[id]).toEqual({ unread: { why: "forbidden" }, needs });
	});

	it("fails the whole read where GitHub gives no answer", async () => {
		await expect(read({ [route]: failure(502, "Server Error") })).rejects.toThrow(`${id} was not read`);
	});

	it("is named as changed when GitHub answers otherwise before the delete", async () => {
		const before = (await read({ [route]: some })).got;
		const after = (await read({ [route]: other })).got;
		expect(settingsChanged(before, after)).toBe(`these settings changed since the snapshot: ${label}`);
	});
});

describe("what only looks like none", () => {
	it.each([
		["repo.interactions", limits],
		["repo.pull-cap", cap]
	])("%s: a 405 is a repo that is private, another 405 is unread", async (id, route) => {
		expect((await read({ [route]: failure(405, "Server Error") })).got[id]).toEqual({ unavailable: "visibility" });
		expect((await read({ [route]: failure(405, "Else") })).got[id]).toMatchObject({ unread: { why: "refused" } });
	});

	it.each([days, size])("cache limits: a 402 about payment is the plan, at %s", async (route) => {
		const text = "Please ensure your account has a valid payment method on file to access this service.";
		expect((await read({ [route]: failure(402, text) })).got["actions.cache-limits"]).toEqual({ unavailable: "plan" });
		expect((await read({ [route]: failure(402, "Else") })).got["actions.cache-limits"]).toMatchObject({ unread: { why: "refused" } });
	});

	it("patterns: only the 404 about the feature is the plan", async () => {
		const told = await read({ [patterns]: failure(404, "Feature not available in this repository.") });
		expect(told.got["security.patterns"]).toEqual({ unavailable: "plan" });
		const other = await read({ [patterns]: failure(404, "Not Found") });
		expect(other.got["security.patterns"]).toEqual({ unread: { why: "missing" }, needs: "Administration" });
	});

	it("code scanning: only the 403 about Advanced Security is the plan", async () => {
		const text = "Advanced Security must be enabled for this repository to use code scanning.";
		expect((await read({ [scanning]: failure(403, text) })).got["security.code-scanning"]).toEqual({ unavailable: "plan" });
	});

	it("AI scan: a 404 is the plan in a private repo and unread in a public one", async () => {
		const gone = { [aiScan]: failure(404, "Not Found") };
		const inPrivate = await read({ ...repoIs({ private: true }), ...gone });
		expect(inPrivate.got["security.ai-scan"]).toEqual({ unavailable: "plan" });
		expect((await read(gone)).got["security.ai-scan"]).toEqual({ unread: { why: "missing" }, needs: "Code scanning alerts" });
	});

	it.each([
		["actions.cache-limits", size, reply({})],
		["security.code-scanning", scanning, reply({})],
		["security.code-quality", quality, reply({ languages: [] })],
		["security.copilot-agent", agent, reply({ ...AGENT, custom_allowlist: undefined })],
		["security.org-configuration", orgConfiguration, reply({ status: "attached", configuration: {} })]
	])("%s: a field GitHub leaves out is not said", async (id, route, answer) => {
		const { got } = await read({ [route]: answer });
		expect(got[id] && gapOf(id, got[id])?.said).toBe("GitHub didn't say");
	});
});

describe("lists", () => {
	it("reads every page of the agents' variables", async () => {
		const all = Array.from({ length: 35 }, (_, i) => ({ name: `V${i}`, value: "x" }));
		const page = (params: Record<string, unknown>) =>
			reply({ total_count: 35, variables: params.page === 1 ? all.slice(0, 30) : all.slice(30) });
		const { got } = await read({ [agentVariables]: page });
		expect(got["secrets.agent-variables"]).toHaveProperty("value.length", 35);
	});

	it("reads the exempt accounts, which GitHub doesn't page", async () => {
		const users = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, login: `user-${i}` }));
		const { got, asked } = await read({ [bypass]: reply(users) });
		expect(got["repo.pull-cap"]).toHaveProperty("value.exempt.length", 100);
		expect(asked.filter((route) => route === bypass)).toHaveLength(1);
	});

	it("reads 100 search patterns in one request", async () => {
		const many = Array.from({ length: 100 }, (_, i) => ({ ...pattern("a"), id: i + 1, name: `p${i}` }));
		const { got } = await read({ [patterns]: reply(many) });
		expect(got["security.patterns"]).toHaveProperty("value.length", 100);
	});
});

describe("the names a list shows", () => {
	const named = async (over: Record<string, unknown>) => savedSettingNames((await read(over)).got).names;

	it("gives names and never a value", async () => {
		const names = await named({ [agentVariables]: variables(["MODE", "private-value"]), [patterns]: reply([pattern("private-text")]) });
		expect(names["secrets.agent-variables"]).toEqual(["MODE"]);
		expect(names["security.patterns"]).toEqual(["token"]);
	});

	it("says no value of a variable that changed", async () => {
		const before = (await read({ [agentVariables]: variables(["MODE", "first-value"]) })).got;
		const after = (await read({ [agentVariables]: variables(["MODE", "second-value"]) })).got;
		expect(settingsChanged(before, after)).toBe("these settings changed since the snapshot: Variable for agents");
	});

	it("gives the pins in GitHub's order", async () => {
		expect((await named({ pins: pins(["test", 1], ["prod", 0]) }))["rules.environment-pins"]).toEqual(["prod", "test"]);
	});

	it("gives the limit and who is exempt, and nothing for a limit that is off", async () => {
		const some = reply({ enabled: true, max_open_pull_requests: 3 });
		const names = await named({ [cap]: some, [bypass]: reply([{ id: 1, login: "alice" }]) });
		expect(names["repo.pull-cap"]).toEqual(["3 per person", "exempt: alice"]);
		expect((await named({}))["repo.pull-cap"]).toEqual([]);
	});

	it("gives the coding agent's settings, and says of the MCP servers only that there are some", async () => {
		const set = { ...mcp("private-argument"), custom_allowlist: ["example.com"] };
		expect((await named({ [agent]: reply(set) }))["security.copilot-agent"]).toEqual([
			"review tools: codeql",
			"workflow approval on",
			"firewall on",
			"recommended allowlist on",
			"allowed address example.com",
			"automations off",
			"write access to trigger automations on",
			"MCP servers configured"
		]);
	});

	it("gives the security configuration's name, and none without one", async () => {
		expect((await named({ [orgConfiguration]: attached("strict") }))["security.org-configuration"]).toEqual(["strict (attached)"]);
		expect((await named({}))["security.org-configuration"]).toEqual([]);
	});
});

it("leaves no entry of the list that nothing reads", () => {
	expect(INVENTORY.filter((entry) => String(entry.result) === "look").map(({ id }) => id)).toEqual([]);
});
