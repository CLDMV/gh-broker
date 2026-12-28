/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-discussions-off.test.vitest.mts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The delete's approval while Discussions isn't on (#484): the count can't vouch for old discussions,
 * so the approval says so. It refuses nothing.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { readDestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { harness, cleanHarnessDirs, chainFixture, READ_SET, iso, T0 } from "./scrub-batch-harness.mjs";
import { NO_SETTINGS } from "./helpers/scrub-saved-settings.mts";

const sentence = (state: string) => `Discussions is ${state}, so old discussions may not show here and would be lost. Turn it on to check.`;
const OFF = sentence("off");
const UNKNOWN = sentence("off or unknown");
const SNAPSHOT = {
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
	issueState: {},
	settings: NO_SETTINGS,
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
};

afterAll(() => cleanHarnessDirs());

describe("what the destruction read says of Discussions", () => {
	const REST: Record<string, unknown> = {
		"GET /repos/{owner}/{repo}/actions/artifacts": { total_count: 0, artifacts: [] },
		"GET /repos/{owner}/{repo}/actions/secrets": { total_count: 0, secrets: [] },
		"GET /repos/{owner}/{repo}/dependabot/secrets": { total_count: 0, secrets: [] },
		"GET /repos/{owner}/{repo}/codespaces/secrets": { total_count: 0, secrets: [] }
	};
	const read = (repo: Record<string, unknown>, forks = 0) => {
		const request = vi.fn(async (route: string) => {
			if (route === "POST /graphql") return { data: { data: { repository: {} } } };
			if (route === "GET /repos/{owner}/{repo}") return { data: { owner: { type: "User" }, forks_count: forks, ...repo } };
			return { data: REST[route] ?? [] };
		});
		return readDestructionSet({ request } as never, "example-org", "repo", 11, {});
	};

	it.each([
		["off", { has_discussions: false }, "off"],
		["not answered", {}, "unknown"]
	])("%s: it is noted as hidden", async (_name, repo, discussions) => {
		expect((await read(repo)).hidden).toEqual({ discussions });
	});

	it("beside forks the list doesn't show, both are kept", async () => {
		expect((await read({ has_discussions: false }, 2)).hidden).toEqual({ forks: 2, discussions: "off" });
	});

	it("on: nothing to say", async () => {
		expect((await read({ has_discussions: true })).hidden).toBeUndefined();
	});
});

describe("the delete's approval", () => {
	const reserve = async (hidden: Record<string, unknown> | undefined, args: Record<string, unknown>) => {
		const h = harness({ chains: [chainFixture({ snapshot: SNAPSHOT })] });
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET(hidden ? { hidden } : {}));
		const out = (await h.call({ action: "reserve", session: "sess-1", scrubToken: "tok-1", ...args })) as { summary: string[] };
		return { lines: out.summary, stored: h.readState().reservation as unknown as Record<string, unknown> };
	};
	const single = { kind: "delete", owner: "example-org", repo: "repo" };
	const batch = { kind: "batch", step: "delete", scrubId: "scrub-1", items: [{ owner: "example-org", repo: "repo" }] };

	it.each([
		["off", "off", OFF],
		["not answered", "unknown", UNKNOWN]
	])("single, %s: the sentence", async (_name, discussions, line) => {
		expect((await reserve({ discussions }, single)).lines).toContain(line);
	});

	it.each([
		["off", "off", "Discussions off", OFF],
		["not answered", "unknown", "Discussions off or unknown", UNKNOWN]
	])("batch, %s: a mark on the repo's line and the sentence once before the end", async (_name, discussions, mark, line) => {
		const { lines } = await reserve({ discussions }, batch);
		const repo = lines.find((l) => l.startsWith("1. example-org/repo "))!;
		expect(repo.endsWith(` — ${mark}`)).toBe(true);
		expect(lines.filter((l) => l.includes("would be lost. Turn it on"))).toEqual([line]);
		expect(lines.indexOf(line)).toBe(lines.length - 2);
	});

	it.each([
		["forks alone", { forks: 2 }],
		["discussions alone", { discussions: "off" }],
		["both", { forks: 2, discussions: "unknown" }]
	])("the reservation keeps %s", async (_name, hidden) => {
		const { stored } = await reserve(hidden, single);
		expect((stored.destructionSet as { hidden?: unknown }).hidden).toEqual(hidden);
	});

	it.each([
		["single", single],
		["batch", batch]
	])("%s: nothing while Discussions is on", async (_name, args) => {
		expect((await reserve(undefined, args)).lines.join("\n")).not.toContain("Discussions is");
	});
});
