/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settings-rules.test.vitest.mts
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

/** The rules of a repo that are read and not written back, the names of its branches and tags, and the custom roles. */

import { Octokit } from "@octokit/core";
import { describe, expect, it } from "vitest";
import { READ_SETTINGS, customRoles, protectionOf, settingReads } from "../src/core/verbs/scrub/settings.ts";
import { branchesAndTags, readRefs, refsOf } from "../src/core/verbs/scrub/refs.ts";
import { whyText } from "../src/scrub/reads.ts";

const AT = { owner: "example-org", repo: "repo" };
const R = "GET /repos/{owner}/{repo}";
const PROTECTION = `${R}/branches/{branch}/protection`;
const RULESETS = `${R}/rulesets`;
const ENVIRONMENTS = `${R}/environments`;
const APPS = `${ENVIRONMENTS}/{environment_name}/deployment_protection_rules`;
const UPGRADE = "Upgrade to GitHub Pro or make this repository public to enable this feature.";

const failure = (status: number, message: string): Error =>
	Object.assign(new Error(message), { status, response: { status, headers: {} } });

type Params = Record<string, unknown> & { query?: string; variables?: Record<string, unknown> };
type Reply = { data?: unknown } | Error;

/** Reads over a GitHub that `answer` speaks for, and what was asked of it. */
function github(answer: (route: string, params: Params) => Reply | undefined) {
	const asked: Array<[string, Params]> = [];
	const request = async (route: string, params: Params) => {
		asked.push([route, params]);
		const reply = answer(route, params);
		if (reply instanceof Error) throw reply;
		if (reply === undefined) throw failure(599, `unexpected route ${route}`);
		return { status: 200, data: reply.data, headers: {} };
	};
	return { reads: settingReads({ request } as never, AT), asked };
}

const page = (nodes: unknown[], after?: string, total = nodes.length) => ({
	totalCount: total,
	pageInfo: { hasNextPage: after !== undefined, endCursor: after ?? null },
	nodes
});
const BOOLEANS = [
	"allowsDeletions",
	"allowsForcePushes",
	"blocksCreations",
	"dismissesStaleReviews",
	"isAdminEnforced",
	"lockAllowsFetchAndMerge",
	"lockBranch",
	"requireLastPushApproval",
	"requiresApprovingReviews",
	"requiresCodeOwnerReviews",
	"requiresCommitSignatures",
	"requiresConversationResolution",
	"requiresDeployments",
	"requiresLinearHistory",
	"requiresStatusChecks",
	"requiresStrictStatusChecks",
	"restrictsPushes",
	"restrictsReviewDismissals"
];
const SETTINGS_OF_A_RULE = {
	pattern: "main",
	...Object.fromEntries(BOOLEANS.map((name) => [name, false])),
	requiredApprovingReviewCount: null,
	requiredDeploymentEnvironments: [],
	requiredStatusChecks: [{ context: "ci", app: null }]
};
const rule = (id: string) => ({ id, ...SETTINGS_OF_A_RULE });
const NO_ONE = {
	bypassForcePushAllowances: page([]),
	bypassPullRequestAllowances: page([]),
	pushAllowances: page([]),
	reviewDismissalAllowances: page([])
};
const actor = (id: string, type: string, named: object) => ({ id, actor: { __typename: type, id: `${type}_${id}`, ...named } });
const user = (id: string, login: string) => actor(id, "User", { login });

/** A repo whose GraphQL lists `rules`, with the default branch's protection answered by `branch`. */
function protection(repo: Record<string, unknown>, rules: unknown[], branch: Reply = { data: {} }, allowances = NO_ONE) {
	return github((route, { query }) => {
		if (route === R) return { data: repo };
		if (route === PROTECTION) return branch;
		if (route !== "POST /graphql") return undefined;
		if (query?.includes("branchProtectionRules")) return { data: { data: { repository: { branchProtectionRules: page(rules) } } } };
		return { data: { data: { node: allowances } } };
	});
}
const PUBLIC = { private: false, default_branch: "main" };
const PRIVATE = { private: true, default_branch: "main" };
const NOT_PROTECTED = failure(404, "Branch not protected");

describe("branch protection", () => {
	it("is every rule with all its settings and who is excepted, page after page", async () => {
		const { reads, asked } = github((route, { query, variables }) => {
			if (route === R) return { data: PRIVATE };
			if (query?.includes("branchProtectionRules")) {
				const list = variables?.after === "r1" ? page([rule("R2")], undefined, 2) : page([rule("R1")], "r1", 2);
				return { data: { data: { repository: { branchProtectionRules: list } } } };
			}
			const carol = variables?.push === "p1" ? page([user("A2", "dave")], undefined, 2) : page([user("A1", "carol")], "p1", 2);
			const node = variables?.id === "R1" ? { ...NO_ONE, pushAllowances: carol } : NO_ONE;
			return { data: { data: { node } } };
		});
		const none = { bypassForcePushAllowances: [], bypassPullRequestAllowances: [], reviewDismissalAllowances: [] };
		expect(await protectionOf(AT, reads)).toStrictEqual({
			value: [
				{
					...SETTINGS_OF_A_RULE,
					...none,
					pushAllowances: [
						{ id: "User_A1", type: "User", name: "carol" },
						{ id: "User_A2", type: "User", name: "dave" }
					]
				},
				{ ...SETTINGS_OF_A_RULE, ...none, pushAllowances: [] }
			]
		});
		expect(asked.map(([route]) => route)).not.toContain(PROTECTION);
	});

	it("keeps the ids a restore writes with, of everyone excepted and of a check's App", async () => {
		const pushAllowances = page([user("1", "carol"), actor("2", "Team", { slug: "core" }), actor("3", "App", { slug: "deploy-bot" })]);
		const bound = { ...rule("R1"), requiredStatusChecks: [{ context: "ci", app: { id: "App_9", slug: "ci-bot" } }] };
		const { reads, asked } = protection(PUBLIC, [bound], undefined, { ...NO_ONE, pushAllowances });
		expect(await protectionOf(AT, reads)).toMatchObject({
			value: [
				{
					requiredStatusChecks: [{ context: "ci", app: { id: "App_9", slug: "ci-bot" } }],
					pushAllowances: [
						{ id: "User_1", type: "User", name: "carol" },
						{ id: "Team_2", type: "Team", name: "core" },
						{ id: "App_3", type: "App", name: "deploy-bot" }
					]
				}
			]
		});
		const queries = asked.map(([, { query }]) => query ?? "").join("\n");
		expect(queries).toContain("requiredStatusChecks{context app{id slug}}");
		// Once for each of a rule's four lists.
		expect(queries.split("...on User{id login}...on Team{id slug}...on App{id slug}")).toHaveLength(5);
	});

	it("keeps somebody GitHub doesn't name as an empty entry", async () => {
		const pushAllowances = page([{ id: "1", actor: null }]);
		const { reads } = protection(PUBLIC, [rule("R1")], undefined, { ...NO_ONE, pushAllowances });
		const answer = await protectionOf(AT, reads);
		expect("value" in answer && (answer.value as Array<{ pushAllowances: unknown }>)[0]?.pushAllowances).toStrictEqual([{}]);
	});

	it("throws an actor without the id a restore writes with", async () => {
		const pushAllowances = page([{ id: "1", actor: { __typename: "User", login: "carol" } }]);
		const { reads } = protection(PUBLIC, [rule("R1")], undefined, { ...NO_ONE, pushAllowances });
		await expect(protectionOf(AT, reads)).rejects.toThrow("no usable id");
	});

	it.each([
		["a public repo whose default branch isn't protected", PUBLIC, NOT_PROTECTED, { value: [] }],
		[
			"an empty public repo, whose default branch isn't there",
			PUBLIC,
			failure(404, "Branch not found - https://docs.github.com/x"),
			{ value: [] }
		],
		["a public repo without a default branch", { private: false }, failure(599, "asked"), { value: [] }],
		["a private repo on a plan without it", PRIVATE, failure(403, UPGRADE), { unavailable: "plan" }],
		["a private repo that says its branch isn't protected", PRIVATE, NOT_PROTECTED, { value: [] }],
		["a private repo with a branch that isn't there", PRIVATE, failure(404, "Branch not found"), { value: [] }]
	])("says of %s what an empty list means there", async (_what, repo, branch, answer) => {
		expect(await protectionOf(AT, protection(repo, [], branch).reads)).toEqual(answer);
	});

	it.each([
		["a public repo whose default branch answers as protected", PUBLIC, { data: {} }],
		["a private repo that answers as protected", PRIVATE, { data: {} }],
		["a private repo without a default branch", { private: true }, failure(599, "asked")]
	])("never takes an empty list for none in %s", async (_what, repo, branch) => {
		const answer = await protectionOf(AT, protection(repo, [], branch).reads);
		expect(answer).toMatchObject({ unread: { why: "unsure" } });
		expect(answer).not.toHaveProperty("needs");
		expect("unread" in answer && whyText(answer.unread)).toMatch(/^GitHub listed no branch protection rule, /);
	});

	it("says that there is one where the default branch answers as protected", async () => {
		expect(await protectionOf(AT, protection(PUBLIC, [], { data: {} }).reads)).toHaveProperty("unread.found", true);
	});

	it.each([
		["a 404 that says something else", failure(404, "Not Found")],
		["a 404 that only starts like one that counts", failure(404, "Branch not found in this fork")],
		["a 502", failure(502, "Server Error")]
	])("takes %s from the default branch for no answer", async (_what, branch) => {
		await expect(protectionOf(AT, protection(PUBLIC, [], branch).reads)).rejects.toThrow(branch.message);
	});

	it("is the value of its entry, or the entry's answer", async () => {
		const entry = READ_SETTINGS["rules.branch-protection"];
		expect(await entry.read(AT, protection(PUBLIC, [], NOT_PROTECTED).reads)).toEqual([]);
		await expect(entry.read(AT, protection(PRIVATE, []).reads)).rejects.toHaveProperty("answer.unread.why", "unsure");
	});

	it('never says "none" for a setting GitHub left out', async () => {
		const { requiredStatusChecks: _gone, ...lacking } = rule("R1") as Record<string, unknown>;
		const answer = await protectionOf(AT, protection(PUBLIC, [lacking]).reads);
		expect("value" in answer && (answer.value as object[])[0]).not.toHaveProperty("requiredStatusChecks");
	});

	it("throws a rule that lacks a setting", async () => {
		const { lockBranch: _gone, ...lacking } = rule("R1") as Record<string, unknown>;
		await expect(protectionOf(AT, protection(PUBLIC, [lacking]).reads)).rejects.toThrow("no usable lockBranch");
	});
});

describe("rulesets", () => {
	const SET = { id: 9, name: "keep", target: "branch", enforcement: "active", bypass_actors: [], conditions: {}, rules: [] };
	const read = (detail: unknown) => {
		const gh = github((route) => {
			if (route === RULESETS) return { data: [{ id: 9 }] };
			return route === `${RULESETS}/{ruleset_id}` ? { data: detail } : undefined;
		});
		return { got: READ_SETTINGS["rules.rulesets"].read(AT, gh.reads), asked: gh.asked };
	};

	it("are the repo's own, each read by itself", async () => {
		const { got, asked } = read(SET);
		const { id: _id, ...kept } = SET;
		expect(await got).toStrictEqual([kept]);
		expect(asked[0]?.[1]).toMatchObject({ includes_parents: false });
	});

	it("aren't read where who may bypass one is left out", async () => {
		const { bypass_actors: _left, ...lacking } = SET;
		await expect(read(lacking).got).rejects.toHaveProperty("answer", {
			unread: { why: "unsure", text: "GitHub didn't say who may bypass a ruleset; that takes Administration: read and write", found: true },
			needs: "Administration: read and write"
		});
	});

	it("aren't available on a plan without them", () => {
		expect(READ_SETTINGS["rules.rulesets"].absent).toEqual({
			status: 403,
			text: "Upgrade to GitHub Pro",
			answer: { unavailable: "plan" }
		});
	});
});

describe("Apps' rules on environments", () => {
	it("are listed by environment, without the ones that have none", async () => {
		const gh = github((route, params) => {
			if (route === ENVIRONMENTS) return { data: { total_count: 2, environments: [{ name: "prod" }, { name: "dev" }] } };
			if (route !== APPS) return undefined;
			const rules = params.environment_name === "prod" ? [{ id: 1, enabled: true, app: { id: 7, slug: "gate" } }] : [];
			return { data: { total_count: rules.length, custom_deployment_protection_rules: rules } };
		});
		expect(await READ_SETTINGS["rules.environment-apps"].read(AT, gh.reads)).toStrictEqual([
			{ environment: "prod", apps: [{ id: 7, slug: "gate", enabled: true }] }
		]);
	});
});

describe("the names of branches and tags", () => {
	const sha = "a".repeat(40);
	const ref = (name: string) => ({ ref: name, sha });

	it("leave out what changes by itself, in one order", () => {
		const listed = ["refs/tags/v1", "HEAD", "refs/pull/1/merge", "refs/tags/v1^{}", "refs/pull/1/head", "refs/heads/main"].map(ref);
		expect(refsOf(listed)).toEqual(["refs/heads/main", "refs/pull/1/head", "refs/tags/v1"].map(ref));
		expect(branchesAndTags(listed)).toEqual(["refs/heads/main", "refs/tags/v1"].map(ref));
	});

	it("are all read from one answer, however many there are", async () => {
		const rows = Array.from({ length: 511 }, (_, i) => ({ ref: `refs/heads/b${i}`, object: { sha } }));
		const gh = github(() => ({ data: rows }));
		expect(await readRefs(AT, gh.reads)).toHaveLength(511);
		expect(gh.asked).toHaveLength(1);
	});

	it("are asked for at the route that lists every ref", async () => {
		const urls: string[] = [];
		const fetch = async (url: string): Promise<Response> => {
			urls.push(new URL(url).pathname);
			return new Response("[]", { headers: { "content-type": "application/json" } });
		};
		await readRefs(AT, settingReads(new Octokit({ request: { fetch } }), AT));
		expect(urls).toEqual(["/repos/example-org/repo/git/matching-refs/"]);
	});

	it("are none in an empty repo, and any other 409 is thrown", async () => {
		expect(await readRefs(AT, github(() => failure(409, "Git Repository is empty.")).reads)).toEqual([]);
		await expect(readRefs(AT, github(() => failure(409, "Something else")).reads)).rejects.toThrow("Something else");
	});

	it("throw a ref without a commit", async () => {
		await expect(readRefs(AT, github(() => ({ data: [{ ref: "refs/heads/a" }] })).reads)).rejects.toThrow("no usable sha");
	});
});

describe("custom roles", () => {
	it("are what neither grant call takes, from collaborators and teams", () => {
		const kinds = {
			collaborators: [
				{ login: "a", role_name: "deployer" },
				{ login: "b", role_name: "triage_plus" },
				{ login: "c", role_name: "Write" }
			],
			teams: [
				{ slug: "d", permission: "deployer" },
				{ slug: "e", role_name: "release" },
				{ slug: "f", permission: "push" }
			]
		};
		expect(customRoles(kinds)).toEqual(["deployer", "Write", "release"]);
		expect(customRoles({})).toEqual([]);
	});
});
