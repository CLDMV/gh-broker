/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settings-forms.test.vitest.mts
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

/** An answer in another form, and settings that change or run out without anybody changing them. */

import { describe, expect, it } from "vitest";
import { gapOf, namedRefusal, savedSettingNames, settingsChanged, type SavedSettings } from "../src/scrub/saved-settings.ts";
import { INVENTORY } from "../src/scrub/inventory.ts";
import { AGENT, R, failure, read, repoIs } from "./helpers/scrub-settings.mts";

const reply = (data: unknown) => ({ data });
const FORM = "GitHub's answer has a form this version doesn't know";
const runner = `${R}/dependabot/runner-settings`;
const patterns = `${R}/secret-scanning/custom-patterns`;
const days = `${R}/actions/cache/retention-limit`;
const size = `${R}/actions/cache/storage-limit`;
const configuration = `${R}/code-security-configuration`;
const agent = `${R}/copilot/cloud-agent/configuration`;
const pins = (pinnedEnvironments: unknown) => reply({ data: { repository: { pinnedEnvironments } } });
const entry = (id: string) => INVENTORY.find((e) => e.id === id);
const reason = (id: string): string => {
	const found = entry(id);
	return found && "reason" in found ? found.reason : "";
};

describe("an answer in a form this version doesn't know", () => {
	it.each([
		["a field of another type", { [runner]: reply({ runner_type: "standard", runner_labels: null }) }, "security.dependabot-runner"],
		["a list that is none", { [`${R}/keys`]: reply({}) }, "people.deploy-keys"],
		["a row without its id", { [`${R}/keys`]: reply([{ title: "ci" }]) }, "people.deploy-keys"],
		["a topic that is no text", repoIs({ topics: [1] }), "repo.topics"],
		["another status than the one that says on", { [`${R}/vulnerability-alerts`]: reply({}) }, "security.dependabot-alerts"],
		["no list of pins", { pins: pins(null) }, "rules.environment-pins"],
		[
			"an unknown word for a configuration's state",
			{ [configuration]: reply({ status: "new-word", configuration: { name: "a" } }) },
			"security.org-configuration"
		]
	])("%s is unread and can be named", async (_what, over, id) => {
		await expect(read(over)).resolves.toHaveProperty(["got", id], { unread: { why: "form", text: expect.any(String) } });
		const { got } = await read(over);
		expect(gapOf(id, got[id]!)?.said).toBe(FORM);
		expect(namedRefusal([id], got)).toBeUndefined();
		expect(got["repo.autolinks"]).toHaveProperty("value");
	});
});

describe("search patterns", () => {
	it("takes a null where a pattern has no test texts", async () => {
		const row = { id: 1, name: "a", pattern: "b", state: "published", push_protection_enabled: false };
		const over = { [patterns]: reply([{ ...row, must_match: null, must_not_match: null }]) };
		await expect(read(over)).resolves.toHaveProperty(["got", "security.patterns", "value", 0, "must_match"], null);
	});

	it("are said to be able to hold the removed thing", () => {
		expect(reason("security.patterns")).toContain("It can contain the removed thing.");
	});
});

describe("cache limits", () => {
	it("keeps the days where only the size asks for payment, and says it wasn't read", async () => {
		const { got } = await read({ [size]: failure(402, "Please ensure your account has a valid payment method on file.") });
		expect(got["actions.cache-limits"]).toEqual({ value: { max_cache_retention_days: 7 } });
		expect(gapOf("actions.cache-limits", got["actions.cache-limits"]!)?.said).toBe("GitHub didn't say");
		const none = await read({ [days]: failure(402, "Please ensure your account has a valid payment method on file.") });
		expect(none.got["actions.cache-limits"]).toEqual({ unavailable: "plan" });
	});
});

describe("an interaction limit that ran out", () => {
	const limit = (expires_at: string): SavedSettings => ({
		"repo.interactions": { value: { limit: "existing_users", origin: "repository", expires_at } }
	});
	const gone: SavedSettings = { "repo.interactions": { value: null } };

	it("is no change, while one lifted early is", () => {
		expect(settingsChanged(limit("2020-01-01T00:00:00Z"), gone)).toBeUndefined();
		expect(savedSettingNames(limit("2020-01-01T00:00:00Z")).names["repo.interactions"]).toEqual([]);
		expect(settingsChanged(limit("2999-01-01T00:00:00Z"), gone)).toContain("Interaction limit");
	});
});

describe("the coding agent", () => {
	it("is only said to have settings, with where to see them", async () => {
		const set = { ...AGENT, custom_allowlist: ["example.com"] };
		const { got } = await read({ [agent]: reply(set) });
		expect(savedSettingNames(got).names["security.copilot-agent"]).toBeUndefined();
		expect(reason("security.copilot-agent")).toContain("`scrub show-snapshot`");
	});

	it("keeps the order of every list of the MCP configuration", async () => {
		const mcp = (...list: string[]) => reply({ ...AGENT, mcp_configuration: { servers: { one: { steps: list } } } });
		const before = (await read({ [agent]: mcp("a", "b") })).got;
		const after = (await read({ [agent]: mcp("b", "a") })).got;
		expect(settingsChanged(before, after)).toEqual(expect.stringContaining("Copilot coding agent settings"));
	});
});

describe("the organization's security configuration", () => {
	const at = async (status: string) => (await read({ [configuration]: reply({ status, configuration: { id: 1, name: "strict" } }) })).got;

	it("is unchanged while GitHub works on it", async () => {
		const attached = await at("attached");
		for (const status of ["attaching", "updating", "enforced", "failed"])
			expect(settingsChanged(await at(status), attached), status).toBeUndefined();
	});

	it("is changed, and no longer a thing to set, once it is taken off", async () => {
		const removed = await at("removed");
		expect(settingsChanged(await at("attached"), removed)).toContain("security configuration");
		expect(savedSettingNames(removed).names["security.org-configuration"]).toEqual([]);
	});
});

it("links the runner choice to the page it is on", () => {
	expect(entry("security.dependabot-runner")?.page).toBe("settings/security_analysis");
});
