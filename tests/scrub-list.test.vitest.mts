/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-list.test.vitest.mts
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

/** The list in an approval (#385): what a delete loses, what is left to do by hand, and what comes back. */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { cleanHarnessDirs, chainFixture, grantFixture, harness, iso, READ_SET, T0 } from "./scrub-batch-harness.mjs";
import { published, KEPT, NOT_HELD } from "./helpers/inventory-map.mts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { readDestructionSet, REPO_FIELDS } from "../src/core/verbs/scrub/destruction.ts";
import { INVENTORY, lineText } from "../src/scrub/inventory.ts";
import { readScrubFile } from "../src/scrub/store.ts";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const CODE = { otp: "123456", ...ARGS };
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const REPO = "example-org/repo";
const UNSAVED = " The settings are saved when the session opens, so their names aren't here yet.";
type H = ReturnType<typeof harness>;

const SECRETS = { repo: ["NPM_TOKEN", "DEPLOY_KEY"], environment: ["prod/KEY"], dependabot: ["BOT"], codespaces: ["DEV"] };
/** Something in every part of the destruction set, but no pull requests: those need the user's word. */
const FULL = {
	forks: 2,
	discussions: 4,
	wiki: true,
	projects: 1,
	releases: 2,
	releaseAssets: 5,
	pages: true,
	actionsArtifacts: 6,
	securityAdvisories: 1,
	secrets: { repo: 2, environment: 1, dependabot: 1, codespaces: 1 },
	deployKeys: 1,
	stars: 34,
	identities: { securityAdvisories: ["GHSA-aaaa-bbbb-cccc"], secrets: SECRETS },
	seen: { forks: ["example-user/repo", "example-user-2/repo"], fields: ["example_setting"] }
};
const named = (...names: string[]) => names.map((name) => ({ name }));
const KINDS = {
	meta: { private: true, description: "d" },
	labels: named("bug", "docs"),
	milestones: [{ title: "v1", number: 1 }],
	collaborators: [{ login: "octo-example", role_name: "write" }],
	teams: [{ slug: "core", permission: "push" }],
	webhooks: [{ id: 1, config: { url: "https://example.com/hook", secret: "********" } }],
	custom_properties: [],
	variables: { total_count: 1, variables: [{ name: "REGION", value: "x" }] },
	environments: [{ name: "prod", variables: { variables: [] }, branchPolicies: { branch_policies: [] } }]
};
const snapshot = (kinds: Record<string, unknown> = {}) => ({
	takenAt: iso(T0),
	format: 1,
	kinds: { ...KINDS, ...kinds },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
});

const identities = (h: H, isPrivate = true) =>
	vi.mocked(h.github.identity).mockImplementation(async (name: string) => {
		const id = { [REPO]: 11, "example-org/clean": 12, "example-org/third": 13 }[name];
		return (id === undefined ? undefined : { id, fullName: name, private: isPrivate }) as never;
	});
const reads = (h: H, over: Record<string, unknown> = FULL) => vi.mocked(h.github.destructionSet).mockResolvedValue(READ_SET(over) as never);

const reserveArgs = (args: Record<string, unknown>) => ({ action: "reserve", ...ARGS, ...args });
const DELETE = reserveArgs({ kind: "delete", owner: "example-org", repo: "repo" });
const FIRST_OPEN = reserveArgs({ kind: "open", owner: "example-org", repo: "repo", scrubId: "scrub-1", budgets: { transfersOut: 9 } });
const batch = (step: string, repos: string[] = ["repo"], over: Record<string, unknown> = {}) =>
	reserveArgs({
		kind: "batch",
		step,
		scrubId: "scrub-1",
		items: repos.map((repo) => ({ owner: "example-org", repo, ...(step === "open" ? { budgets: { transfersOut: 1 } } : {}) })),
		...over
	});

const budgets = { transfersOut: 5, snapshot: 3 };
/** A session that may take the snapshot again. */
const SESSIONS = [{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: budgets, remaining: budgets, globalShare: 500 }];
const ready = (chain: Record<string, unknown> = {}, over: Record<string, unknown> = FULL, grants: Array<Record<string, unknown>> = []) => {
	const h = harness({ chains: [chainFixture({ snapshot: snapshot(), ...chain })], grants });
	identities(h);
	reads(h, over);
	return h;
};
const summaryOf = async (h: H, args: Record<string, unknown>): Promise<string[]> => ((await h.call(args)) as { summary: string[] }).summary;
/** The list and what follows it. */
const listOf = (summary: string[]): string[] => {
	const from = summary.findIndex((line) => line.startsWith("The list.") || line.startsWith("For the repos above"));
	expect(from, summary.join("\n")).toBeGreaterThan(-1);
	return summary.slice(from);
};

const edit = (h: H, change: (chain: any) => void) => {
	const state: any = structuredClone(h.readState());
	change(state.scrubs["scrub-1"].chains[0]);
	writeScrubFile(h.statePath, state, OWNER);
};
const label = (h: H, name: string) => edit(h, (chain) => chain.snapshot.kinds.labels.push({ name }));

// The delete of `ready()`: what is to be done first is a line each, by entry.
const DO_FIRST =
	"repo.private-fork code.old-clones code.lfs code.commit-comments issues.attachments discussions.all wiki.pages releases.notes releases.files actions.artifacts security.dismissed-alerts security.advisories security.advisory-comments security.advisory-fork pages.domain people.codespaces";

const ids = (list: string): string[] => list.split(" ");
const entry = (id: string) => INVENTORY.find((e) => e.id === id)!;
const FOUND: Record<string, string[] | number> = {
	"repo.private-fork": ["example-user/repo", "example-user-2/repo"],
	"security.advisories": ["GHSA-aaaa-bbbb-cccc"],
	"security.advisory-comments": ["GHSA-aaaa-bbbb-cccc"],
	"security.advisory-fork": ["GHSA-aaaa-bbbb-cccc"],
	"discussions.all": 4,
	"releases.notes": 2,
	"releases.files": 5,
	"actions.artifacts": 6
};
const lines = (list: string): string[] =>
	ids(list).flatMap((id) => lineText({ entry: entry(id), found: FOUND[id] }, REPO).map((line) => `- ${line}`));

describe("the list in a delete's approval", () => {
	it("1: is exactly this, from its first line to END OF LIST", async () => {
		const list = listOf(await summaryOf(ready(), DELETE));
		expect(list).toEqual([
			"The list. What couldn't be looked at is listed too, whether the repo has it or not.",
			"DO FIRST, before you give the code. Afterwards it is too late",
			...lines(DO_FIRST),
			"- An issue that has to be written again loses these, and this version doesn't save them. Note them down before the delete; they can be set again afterwards: Type of an issue; Parent of an issue that is written again",
			'- A move may drop or change these, and this version doesn\'t save them yet. Note them down before the issues are moved: Order of sub-issues; "Relates to"; Status of an issue',
			"- This version saves only how many there are and doesn't restore them. Note down title, key and whether it may write, and add them again by hand: Deploy key (1) — https://github.com/example-org/repo/settings/keys",
			"- This version doesn't read these. Look before you give the code, and note down what is there: Topics; Who may open pull requests and issues; Whether pull requests are on; Whether forking is allowed; Sponsor button; Automatic link; Open invitation; Variable for agents; Pinned environments; Ruleset; Branch protection; Rights of the workflow token; Access from other repos; Workflows from forks in a private repo; How long logs are kept; Actions policy; Name format in cloud sign-in tokens; Cache limits; Workflow that was switched off; Own search pattern; Code scanning setup; AI scan; Code quality setup; Immutable releases; Dependabot runner choice; Copilot review settings",
			"LOST, and why",
			"- GitHub writes or sets these itself and takes no old ones: Creation date; Internal id; Traffic statistics; Release dates (2); Release authors; Download counts (5); Record of webhook deliveries; Record of who bypassed a rule; Workflow runs",
			"- GitHub sets it only when a repo is made from that one, and that would bring its content along: Link to the repo it was forked or generated from",
			"- They belong to the deleted repo, and GitHub has no call to read or make one: Redirects from earlier names",
			"- Everybody can only do this again themselves: Stars (34); Watchers (2); Who follows which issue; Reactions on comments on commits; Reactions in discussions, if any; Votes, if any; Reactions on releases, if any",
			"- The cleaned commits are new ones, and an old signature doesn't fit them: Commit ids and signatures",
			"- Git can't fetch them: Commits no branch, tag or pull request points to",
			"- They can contain the removed thing, and this version doesn't save them: Edit history of comments on commits; Edit history of discussions, if any; Logs",
			"- They belong to the old commits and runs, and aren't carried over: Checks on commits; Statuses on commits; Signed build attestations; Caches; Security alerts",
			"- A new entry would claim a deployment today that didn't happen: Deployment history",
			"- The new issue is in your name and dated today. The old author and date stand there only as text, if they were written into it: Author, dates, reactions, edit history and timeline of an issue that is written again",
			"- No call creates or sets these: Polls, if any",
			"BY HAND, and why",
			"- The new repo is private. If the old one was public or internal, change it after looking at the result: Visibility — https://github.com/example-org/repo/settings",
			"- These can only be set on the website: Social preview picture https://github.com/example-org/repo/settings; Listing on the Marketplace, if any",
			"- The agent does these, and nothing checks that it did. Look afterwards: Branches, tags and commits; Labels, milestone and closed state of an issue that is written again; Pinned issues",
			"- A move keeps it. An older text with the removed thing can still show there: Edit history of moved issues",
			"- No call creates or sets these: Own discussion categories, if any; Pinned discussions, if any; Copilot coding agent settings",
			"- GitHub may delete them with the repo or leave them without a link to it. The approval names each one after 'Packages found': Packages",
			"- GitHub's call takes only an account name, not an address: Invitation sent to an e-mail address — https://github.com/example-org/repo/settings/access",
			"- GitHub shows only `********`. The webhook stays switched off until it is entered and you switch it on: Secret of a webhook (1@example.com) — https://github.com/example-org/repo/settings/hooks",
			"- GitHub doesn't say whether this repo is one of them: An App limited to chosen repos",
			"- Only their owners can see and change them: Other people's tokens limited to this repo",
			"- GitHub never gives its value out: Secret of the repo (NPM_TOKEN, DEPLOY_KEY) https://github.com/example-org/repo/settings/secrets/actions; Secret of an environment (prod/KEY) https://github.com/example-org/repo/settings/environments; Dependabot secret (BOT) https://github.com/example-org/repo/settings/secrets/dependabot; Codespaces secret (DEV) https://github.com/example-org/repo/settings/secrets/codespaces; Secret for agents",
			"- Setting these again needs a right in the organization that the scrub token lacks: An organization secret for Codespaces; An organization secret or variable for agents; An organization ruleset that names this repo; The organization's list for Actions; A runner group; The organization's list for immutable releases; The organization's list for the Copilot agent; The organization's security configuration https://github.com/example-org/repo/settings/security_analysis; The organization's list of repos Dependabot may read",
			"- The machine itself has to sign in again with a new token: A runner of the repo — https://github.com/example-org/repo/settings/actions/runners",
			"- GitHub's call makes a new branch and can't link one that exists: A branch linked to an issue",
			"- The link needs the old pull request, which is gone: A pull request linked to an issue",
			'- An issue that has to be written again loses these, and this version doesn\'t set them there yet: Assignees of a rebuilt issue; "Blocked by" of an issue that is written again; Issue fields of an issue that is written again; Pinned comment; Place of an issue on a board; Close reason; Hidden comment',
			"- The board stays, but this version doesn't link it to the new repo yet: Board linked to the repo",
			"- Scrub switches them off for the move, and this version doesn't switch them on again yet: Dependabot alerts; Dependabot security updates — https://github.com/example-org/repo/settings/security_analysis",
			"- This version sets it while the new repo is still private, where GitHub offers it only with a paid product. Check it once the repo is public: Secret scanning, push protection, Advanced Security and Code Security — https://github.com/example-org/repo/settings/security_analysis",
			"- This version doesn't switch Pages on yet. Do it once the repo is public: Pages — https://github.com/example-org/repo/settings/pages",
			"GITHUB DOESN'T SAY. Look yourself: https://github.com/example-org/repo/settings",
			"- Only on the website, no call reads or sets these: Closing issues when a pull request merges; Wiki editing for collaborators only; LFS files in downloads; Limit on refs per push; Codespaces prebuilds; Who may approve pull requests; Reported content; Archive Program; The repo's own Dependabot rules; Automatic dependency submission",
			"- GitHub doesn't document whether a move keeps it: Timeline of moved issues",
			"- GitHub doesn't document whether a move keeps it. It can contain the removed thing: An artifact attached to an issue",
			"- This version doesn't know it, so it can't say what it is or bring it back: Field (example_setting)",
			"COMES BACK",
			"- Label: bug; docs",
			"- Milestone: v1",
			"- Collaborator: octo-example",
			"- Team: core",
			"- Webhook: 1@example.com",
			"- Variable of the repo: REGION",
			"- Environment: prod",
			"- Name and owner; Description, homepage, template switch and sign-off switch; Which features are on; Merge settings and default merge messages; Default branch; Issues: 1; Issue numbers; Labels and milestone of a moved issue; Locked issues; Reactions on moved issues; Variables of environments; Organization secrets and variables for Actions and Dependabot shared with the repo; Actions on or off, and allowed actions",
			"CHECKED, AND THERE IS NONE: Custom property; Tags of immutable releases; Numbers of pull requests; Texts, comments and reviews of pull requests; Edit history of pull requests; Reactions on pull requests; Timeline of pull requests; Webhook without a usable address; Part of an environment's protection; App's rule on an environment; \"Administrators may bypass\" off; Archived mark; SHA-256 format",
			"ONLY IN PUBLIC REPOS, so not here: Interaction limit; Limit on open pull requests; Public forks; Approval for forks; Private vulnerability reports",
			"END OF LIST"
		]);
	});

	it("2: leaves out no entry of the table, and gives each reason one line", async () => {
		const list = listOf(await summaryOf(ready(), DELETE));
		const text = list.join("\n");
		for (const { id, label: name } of INVENTORY) expect(text, id).toContain(name);
	});

	it("3: a first open has the list without saved names, and says why", async () => {
		const h = harness({ chains: [] });
		identities(h);
		reads(h);
		const summary = await summaryOf(h, FIRST_OPEN);
		const list = listOf(summary);
		expect(list[0]!.endsWith(UNSAVED)).toBe(true);
		expect(list.at(-1)).toBe("END OF LIST");
		expect(list.join("\n")).toContain("Secret of the repo (NPM_TOKEN, DEPLOY_KEY) " + at("settings/secrets/actions"));
		expect(list.filter((line) => line.startsWith("- Label:"))).toEqual([]);
	});

	const at = (page: string): string => `https://github.com/${REPO}/${page}`;

	it("4: two secrets stand in one line with their reason; a batch names them once below the repo", async () => {
		const reason = "- GitHub never gives its value out: Secret of the repo";
		const single = (await summaryOf(ready(), DELETE)).filter((line) => line.startsWith(reason));
		expect(single).toHaveLength(1);
		expect(single[0]).toContain(
			`${reason} (NPM_TOKEN, DEPLOY_KEY) ${at("settings/secrets/actions")}; Secret of an environment (prod/KEY) `
		);
		const many = await summaryOf(ready(), batch("delete"));
		const repo = many.findIndex((line) => line.startsWith(`1. ${REPO} (id 11)`));
		const common = many.findIndex((line) => line.startsWith("For the repos above"));
		expect(many.slice(repo + 1, common)).toContain("- Secret of the repo: NPM_TOKEN; DEPLOY_KEY");
		// Below a repo's line stand names only: its counts are in the line itself.
		expect(many.slice(repo + 1, common).filter((line) => /: \d+$/.test(line))).toEqual([]);
		const once = many.slice(common).filter((line) => line.startsWith(reason));
		expect(once).toHaveLength(1);
		expect(once[0]).toContain("Secret of the repo https://github.com/<repo>/settings/secrets/actions; ");
		expect(once[0]).not.toContain("NPM_TOKEN");
	});

	it("5: private forks stand first with their owners; those of a public repo are a number", async () => {
		const list = listOf(await summaryOf(ready(), DELETE));
		expect(list[2]).toContain("- Private fork example-user/repo — ");
		expect(list[3]).toContain("- Private fork example-user-2/repo — ");
		const unseen = listOf(await summaryOf(ready({}, { ...FULL, hidden: { forks: 3 } }), DELETE));
		expect(unseen[4]).toContain("- Private fork 3 more that the scrub token can't see — ");
		const h = ready({}, { ...FULL, seen: undefined });
		identities(h, false);
		const open = listOf(await summaryOf(h, DELETE));
		// One line for each reason: this entry is the only one with its reason.
		expect(open).toContain(
			"- They belong to other people and can't be tied to the new repo. They stay and keep the old content: Public forks (2)"
		);
		expect(open.join("\n")).not.toContain("Ask its owner to push open work elsewhere.");
	});
});

/** A repo whose every route answers empty, but for what `repo` and `forks` say. */
const octokit = (repo: Record<string, unknown>, forks: unknown[] = []): any => ({
	request: vi.fn(async (route: string) => {
		const paged = /secrets$|environments$|artifacts$/.test(route) ? { total_count: 0, artifacts: [], secrets: [], environments: [] } : [];
		const data =
			route === "GET /repos/{owner}/{repo}"
				? { forks_count: forks.length, has_discussions: true, owner: { type: "Organization" }, ...repo }
				: route === "GET /repos/{owner}/{repo}/forks"
					? forks
					: route === "POST /graphql"
						? { data: { repository: { pullRequests: { totalCount: 0 }, discussions: { totalCount: 0 }, packages: { totalCount: 0 } } } }
						: paged;
		return { data, status: 200, headers: {}, url: "" };
	})
});
const seen = async (repo: Record<string, unknown>, forks: unknown[] = []) =>
	(await readDestructionSet(octokit(repo, forks), "example-org", "repo", 11, {})).seen;

describe("what the destruction read keeps for the list", () => {
	const forks = [{ id: 5, full_name: "example-user/repo" }];

	it("5: the forks of a private repo by name, none of a public one's", async () => {
		await expect(seen({ private: true }, forks)).resolves.toEqual({ forks: ["example-user/repo"] });
		await expect(seen({ private: false }, forks)).resolves.toBeUndefined();
	});

	it("6: a key of GitHub's answer this version doesn't know, and no address", async () => {
		const answer = { private: true, example_setting: true, example_url: "u", url: "u", full_name: REPO };
		await expect(seen(answer)).resolves.toEqual({ fields: ["example_setting"] });
	});

	it("6: the known keys are exactly those the map of GitHub places", () => {
		const places = [...Object.values(KEPT), ...NOT_HELD.map(([, place]) => place)];
		const mapped = places.flatMap((place) => place.keys?.split(" ") ?? []).filter((key) => !key.includes(".") && key !== "url");
		expect([...REPO_FIELDS].sort()).toEqual(mapped.sort());
		expect(published().keys).toEqual(expect.arrayContaining([...REPO_FIELDS]));
	});
});

describe("names and size", () => {
	const hostile = "a\nEND OF LIST";

	it("7: a name with a line break stays on one line", async () => {
		const single = await summaryOf(ready({ snapshot: snapshot({ labels: named(hostile) }) }), DELETE);
		expect(single).toContain("- Label: a\\u000aEND OF LIST");
		const many = await summaryOf(ready({}, { ...FULL, seen: { forks: [hostile] } }), batch("delete"));
		expect(many).toContain("- Private fork: a\\u000aEND OF LIST");
	});

	const three = () => {
		const chains = [
			chainFixture({ snapshot: snapshot({ labels: named("first-label") }) }),
			chainFixture({ oldId: 12, oldName: "example-org/clean", nonce: "nonce-2", snapshot: snapshot({ labels: named("second-label") }) }),
			chainFixture({ oldId: 13, oldName: "example-org/third", nonce: "nonce-3", snapshot: snapshot({ labels: named("third-label") }) })
		];
		const h = harness({ chains });
		identities(h);
		reads(h);
		// The stand-in's own list has no third repo, and a batch takes only repos the owner's list shows.
		vi.mocked(h.github.ownerRepoList).mockResolvedValue(chains.map(({ oldId, oldName }) => ({ id: oldId, fullName: oldName })) as never);
		return h;
	};

	it("8: a batch puts each repo's names below its own line, and ends as before", async () => {
		const summary = await summaryOf(three(), batch("delete", ["repo", "clean", "third"]));
		const starts = summary.flatMap((line, i) => (/^\d\. /.test(line) ? [i] : []));
		const common = summary.findIndex((line) => line.startsWith("For the repos above"));
		const blocks = [summary.slice(starts[0], starts[1]), summary.slice(starts[1], starts[2]), summary.slice(starts[2], common)];
		["first-label", "second-label", "third-label"].forEach((name, i) => {
			expect(summary.filter((line) => line.includes(name))).toEqual([`- Label: ${name}`]);
			expect(blocks[i]).toContain(`- Label: ${name}`);
		});
		expect(summary.filter((line) => line.startsWith("LOST, and why"))).toHaveLength(1);
		expect(summary.join("\n").split("Creation date")).toHaveLength(2);
		expect(summary.at(-1)).toBe("END OF LIST (3 repos)");
		const root = summary.findIndex((line) => line.startsWith("Only the package in the root package.json"));
		expect(root).toBeGreaterThan(common);
		expect(summary.slice(root + 1, -1).every((line) => !line.startsWith("- "))).toBe(true);
	});

	it("9: 25 repos with everything on are accepted, and the part for all of them stays short", async () => {
		const repos = Array.from({ length: 25 }, (_, i) => `repo-${i}`);
		const h = harness({ chains: [] });
		vi.mocked(h.github.identity).mockImplementation(async (name: string) => {
			const n = /\/repo-(\d+)$/.exec(name)?.[1];
			return (n === undefined ? undefined : { id: 100 + Number(n), fullName: name, private: true }) as never;
		});
		reads(h);
		const summary = await summaryOf(h, batch("open", repos));
		const common = listOf(summary).filter((line) => !line.startsWith("END OF") && !line.startsWith("Not ruled out"));
		expect(common.join("\n").length).toBeLessThan(16_000);
		expect(summary.filter((line) => line === "- Secret of the repo: NPM_TOKEN; DEPLOY_KEY")).toHaveLength(25);
	});

	const long = (prefix: string): string[] => Array.from({ length: 1000 }, (_, i) => `${prefix}-${i}-`.padEnd(50, "x"));
	const manyLabels = () => snapshot({ labels: named(...long("label")) });

	it("M4: too many names to come back are counted, the names are in the detail, and a new one still ends it", async () => {
		const h = ready({ snapshot: manyLabels() });
		const result = (await h.call(DELETE)) as { summary: string[]; detail: { comesBack: Record<string, string[]> } };
		expect(result.summary).toContain("- Label: 1000, by name in the detail");
		expect(result.detail.comesBack.Label).toEqual(long("label"));
		expect(result.summary.join("\n")).toContain("Secret of the repo (NPM_TOKEN, DEPLOY_KEY)");
		label(h, "feature");
		const use = h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, ...CODE });
		await expect(use).rejects.toThrow("these saved settings: Label feature.");
	});

	it("M4: a batch counts them below each repo", async () => {
		const h = ready({ snapshot: manyLabels() });
		const result = (await h.call(batch("delete"))) as { summary: string[]; detail: { comesBack: Record<string, any> } };
		expect(result.summary).toContain("- Label: 1000, by name in the detail");
		expect(result.detail.comesBack[REPO].Label).toHaveLength(1000);
	});

	it("M4: names that are never counted refuse it, and the refusal names a way on", async () => {
		const identities_ = { securityAdvisories: [], secrets: { ...SECRETS, repo: long("SECRET") } };
		const h = ready({}, { ...FULL, identities: identities_ });
		await expect(h.call(DELETE)).rejects.toThrow(
			/40,000 is the most that stays readable\. Nothing was reserved\. Remove entries, take settings_snapshot again and reserve again, or run abort\.$/
		);
		expect(h.readState().reservation).toBeNull();
	});

	it("M4: with a delete already sent, the refusal names retire and not settings_snapshot", async () => {
		const identities_ = { securityAdvisories: [], secrets: { ...SECRETS, repo: long("SECRET") } };
		const h = ready({ delete: { attempted: iso(T0), confirmed: null } }, { ...FULL, identities: identities_ });
		const said = await h.call(DELETE).then(
			() => "",
			(err: Error) => err.message
		);
		expect(said).toContain("that stays readable. Nothing was reserved. To go on, retire the chain: sudo gh-broker scrub retire ");
		expect(said).not.toContain("settings_snapshot");
	});
});

describe("saved settings that grew end the approval", () => {
	const reason = "The approval didn't say these saved settings: Label feature.";
	const single = async () => {
		const h = ready();
		await h.call(DELETE);
		const use = () => h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, ...CODE });
		return { h, use };
	};

	it("11: repo_delete sends nothing and the approval is void", async () => {
		const { h, use } = await single();
		label(h, "feature");
		await expect(use()).rejects.toThrow(reason);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.readState().reservation).toBeNull();
	});

	it("11: with the same names, or fewer, it goes on", async () => {
		const { h, use } = await single();
		edit(h, (chain) => chain.snapshot.kinds.labels.pop());
		await use();
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
	});

	it("12: batch_approve gives no grant", async () => {
		const h = ready();
		await h.call(batch("delete"));
		label(h, "feature");
		const reservationId = h.readState().reservation!.id;
		await expect(h.call({ action: "batch_approve", reservationId, ...CODE })).rejects.toThrow(reason);
		expect(h.readState().grants).toEqual([]);
	});

	it("12: a draw drops the item and halts no chain", async () => {
		const saidNothing = { locks: [], npm: [], pulls: [], waits: [], list: [] };
		const item = {
			id: 11,
			name: REPO,
			status: "ready",
			destructionSet: READ_SET(),
			issueCount: 0,
			npmProvenance: false,
			said: saidNothing
		};
		const h = ready({ snapshot: snapshot({ labels: named("feature") }) }, {}, [grantFixture({ items: [item] })]);
		const draw = h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS });
		await expect(draw).rejects.toThrow("these saved settings: ");
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.readState().grants[0]!.items[0]!.status).not.toBe("ready");
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
	});

	it("13: more stars, runs and a new field don't end it", async () => {
		const { h, use } = await single();
		reads(h, { ...FULL, stars: 90, actionsArtifacts: 6, watchers: 9, seen: { fields: ["example_setting", "another"] } });
		await use();
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
	});

	it.each([
		["single", DELETE],
		["batch", batch("delete")]
	])("14: a %s delete isn't reserved while the labels can't be read", async (_what, args) => {
		const h = ready({ snapshot: snapshot({ labels: { unreadable: true } }) });
		await expect(h.call(args)).rejects.toThrow("the saved settings can't be read (");
		expect(h.readState().reservation).toBeNull();
	});

	it("15: an approval saved without the names is used as before", async () => {
		const { h, use } = await single();
		const state: any = structuredClone(h.readState());
		delete state.reservation.said.list;
		writeScrubFile(h.statePath, state, OWNER);
		label(h, "feature");
		await use();
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
	});

	it("15: a file whose names are of a wrong shape isn't loaded", async () => {
		const { h } = await single();
		const state = JSON.parse(readFileSync(h.statePath, "utf8"));
		expect(readScrubFile(h.statePath).status).toBe("ok");
		state.reservation.said.list = [1];
		writeFileSync(h.statePath, JSON.stringify(state));
		expect(readScrubFile(h.statePath).status).toBe("corrupt");
	});

	it.each([
		["a further session", reserveArgs({ ...FIRST_OPEN, continuation: true })],
		["an npm_ack", reserveArgs({ kind: "npm_ack", owner: "example-org", repo: "repo", packages: ["@example/pkg"] })]
	])("16: %s has no list", async (_what, args) => {
		const h = ready();
		vi.mocked(h.github.npmProvenance).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
		const summary = await summaryOf(h, args);
		expect(summary.filter((line) => line.startsWith("The list.") || line.startsWith("END OF LIST"))).toEqual([]);
	});
});

describe("manual.md leaves out what there is none of", () => {
	const KEYS = "Deploy key: 1 — This version saves only how many there are";
	const manual = (h: H): string => readFileSync(join(dirname(h.statePath), "manual.md"), "utf8");

	it.each([
		["single", DELETE],
		["batch", batch("delete")]
	])("17: at the snapshot, and a %s delete's reserve adds what is there by then", async (_what, args) => {
		const h = ready({ destructionSet: READ_SET(), sessions: SESSIONS }, {});
		await h.call({ action: "settings_snapshot", scrubToken: "tok-1" });
		await h.store.flush();
		expect(manual(h)).not.toContain(KEYS);
		reads(h, { deployKeys: 1 });
		await h.call(args);
		await h.store.flush();
		expect(manual(h)).toContain(KEYS);
	});
});

const between = (list: string[], from: string, to: string): string[] => {
	const start = list.findIndex((line) => line.startsWith(from));
	const end = list.findIndex((line) => line.startsWith(to));
	expect(start, from).toBeGreaterThan(-1);
	expect(end, to).toBeGreaterThan(start);
	return list.slice(start, end);
};
const one = (list: string[], start: string): string => {
	const found = list.filter((line) => line.startsWith(start));
	expect(found, start).toHaveLength(1);
	return found[0]!;
};

describe("what there is none of, and what isn't looked at", () => {
	const ADVISORIES = ["Security advisory", "Internal comments of an advisory", "Private fork of an advisory"];

	it("M1: a private repo's advisory stands to be done first, not among what there is none of", async () => {
		const list = listOf(await summaryOf(ready(), DELETE));
		const todo = between(list, "DO FIRST", "LOST, and why").join("\n");
		for (const name of ADVISORIES) expect(todo).toContain(`- ${name} GHSA-aaaa-bbbb-cccc — `);
		expect(one(list, "CHECKED, AND THERE IS NONE: ")).not.toContain("advisory");
	});

	it("M1: a private repo's advisories read and empty are checked; unread they are to be done first", async () => {
		const empty = { ...FULL, securityAdvisories: 0, identities: { securityAdvisories: [], secrets: SECRETS } };
		const none = listOf(await summaryOf(ready({}, empty), DELETE));
		expect(one(none, "CHECKED, AND THERE IS NONE: ")).toContain("Security advisory; ");
		const unread = listOf(await summaryOf(ready({}, { ...FULL, identities: { secrets: SECRETS } }), DELETE));
		expect(between(unread, "DO FIRST", "LOST, and why").join("\n")).toContain("- Security advisory — ");
	});

	it("M1: what only the other visibility has is not called checked", async () => {
		const list = listOf(await summaryOf(ready(), DELETE));
		expect(one(list, "ONLY IN PUBLIC REPOS, so not here: ")).toContain("Interaction limit; ");
		expect(one(list, "CHECKED, AND THERE IS NONE: ")).not.toContain("Interaction limit");
		const h = ready();
		identities(h, false);
		const open = listOf(await summaryOf(h, DELETE));
		expect(one(open, "ONLY IN PRIVATE REPOS, so not here: ")).toContain("Private fork");
	});

	it("M2: the delete's approval sends nobody to the approval of the delete", async () => {
		const summary = await summaryOf(ready(), DELETE);
		expect(summary.join("\n")).toContain("The approval names each one after 'Packages found': Packages");
		expect(summary.join("\n")).not.toContain("approval of the delete");
	});
});

describe("what has to be done before the code stands first", () => {
	const MARKED = [
		"This version doesn't read these. Look before you give the code",
		"Type of an issue",
		"Note them down before the issues are moved",
		"Note down title, key and whether it may write"
	];
	const check = (list: string[]): void => {
		const todo = between(list, "DO FIRST", "LOST, and why");
		const hand = between(list, "BY HAND, and why", "GITHUB DOESN'T SAY").join("\n");
		for (const text of MARKED) {
			expect(
				list.filter((line) => line.includes(text)),
				text
			).toHaveLength(1);
			expect(todo.join("\n")).toContain(text);
		}
		expect(todo.at(-1)).toContain("This version doesn't read these.");
		expect(hand).not.toMatch(/before you give the code|before the delete/i);
	};

	it.each([
		["delete", DELETE],
		["open", FIRST_OPEN],
		["batch delete", batch("delete")]
	])("M3: in a %s", async (what, args) => {
		const h = what === "open" ? harness({ chains: [] }) : ready();
		identities(h);
		reads(h);
		check(listOf(await summaryOf(h, args)));
	});

	it.each([
		["single", FIRST_OPEN],
		["batch", batch("open")]
	])("S3: a %s open's heading speaks of the move, not of this code", async (_what, args) => {
		const h = harness({ chains: [] });
		identities(h);
		reads(h);
		const summary = await summaryOf(h, args);
		expect(summary).toContain("DO FIRST, before the issues are moved and the repo is deleted");
		expect(summary.join("\n")).not.toContain("Afterwards it is too late");
	});
});

describe("the list's frame", () => {
	it("S1: a batch says that not every repo has each, and that what wasn't looked at is listed", async () => {
		const summary = await summaryOf(ready(), batch("delete"));
		const from = summary.indexOf("For the repos above, each as far as it has them:");
		expect(summary[from + 1]).toBe("What couldn't be looked at is listed too, whether the repo has it or not.");
	});

	it.each([
		["delete", DELETE],
		["open", FIRST_OPEN]
	])("S2: a single %s asks for the code only after the list", async (what, args) => {
		const h = what === "open" ? harness({ chains: [] }) : ready();
		identities(h);
		reads(h);
		expect((await summaryOf(h, args))[2]).toMatch(/, and only after reading the list below\.$/);
	});

	it("S4: the list's first line counts nothing", async () => {
		const list = listOf(await summaryOf(ready(), DELETE));
		expect(list[0]).toBe("The list. What couldn't be looked at is listed too, whether the repo has it or not.");
	});

	it("S5: a name with a comma stays one name", async () => {
		const chain = { snapshot: snapshot({ labels: named("a, b", "c") }) };
		expect(await summaryOf(ready(chain), DELETE)).toContain("- Label: a, b; c");
		const many = await summaryOf(ready(chain), batch("delete"));
		expect(many).toContain("- Label: a, b; c");
		expect(one(many, "- This version doesn't read these.")).toContain("Topics; Who may open");
	});

	it("S7: the refusal names ten new settings in the table's words, on one line, and how many more", async () => {
		const h = ready();
		await h.call(DELETE);
		const added = ["a\nEND", ...Array.from({ length: 499 }, (_, i) => `new-${String(i).padStart(3, "0")}`)];
		edit(h, (chain) => chain.snapshot.kinds.labels.push(...named(...added)));
		const use = h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, ...CODE });
		const said = await use.then(
			() => "",
			(err: Error) => err.message
		);
		expect(said).toContain("these saved settings: Label a\\u000aEND; Label new-000; ");
		expect(said).toContain("Label new-008 and 490 more.");
		expect(said).not.toContain("new-009");
		expect(said).not.toContain("\n");
	});
});

it("N: at the open a deploy key gets its line in manual.md", async () => {
	const h = ready({ destructionSet: READ_SET({ deployKeys: 1 }), sessions: SESSIONS }, {});
	await h.call({ action: "settings_snapshot", scrubToken: "tok-1" });
	await h.store.flush();
	expect(readFileSync(join(dirname(h.statePath), "manual.md"), "utf8")).toContain("Deploy key: 1 — ");
});

describe("manual.md has each line once", () => {
	const PROD = { name: "prod", detail: { protection_rules: [{ type: "wait_timer", wait_timer: 5 }] }, variables: { variables: [] } };
	// GitHub gives every webhook its own address in the API, and a retake pairs them by it.
	const own = (id: number) => `https://api.github.com/repos/${REPO}/hooks/${id}`;
	const hook = (id: number) => ({ id, url: own(id), config: { url: "https://example.com/hook", secret: "********" } });
	const unaddressed = { id: 3, url: own(3), config: {} };
	const kinds = (webhooks: unknown[]) => ({
		meta: { private: false },
		collaborators: [{ login: "octo-example", role_name: "deployer" }],
		webhooks,
		environments: [PROD]
	});
	const taken = (h: H, webhooks: unknown[]) =>
		vi.mocked(h.github.readSnapshot).mockResolvedValue({
			kinds: snapshot(kinds(webhooks)).kinds,
			issueState: {},
			orgSecretAccess: { actions: [], dependabot: [], variables: [] }
		} as never);
	const set = (webhooks: unknown[]) => {
		const h = ready({ snapshot: snapshot(kinds(webhooks)), sessions: SESSIONS, npmProvenance: true });
		identities(h, false);
		vi.mocked(h.github.npmProvenance).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
		taken(h, webhooks);
		return h;
	};
	const written = async (h: H): Promise<string[]> => {
		await h.store.flush();
		return readFileSync(join(dirname(h.statePath), "manual.md"), "utf8")
			.split("\n")
			.filter((line) => line !== "");
	};
	const take = (h: H) => h.call({ action: "settings_snapshot", scrubToken: "tok-1" });
	const reserve = async (h: H) => {
		await h.call(DELETE);
		const state: any = structuredClone(h.readState());
		state.reservation = null;
		writeScrubFile(h.statePath, state, OWNER);
	};

	it("L2: after two snapshots and two delete reserves", async () => {
		const h = set([hook(1), unaddressed]);
		await take(h);
		await take(h);
		await reserve(h);
		await reserve(h);
		const all = await written(h);
		for (const part of [
			"environment(s) prod",
			"the snapshot holds 1 webhook(s)",
			"webhook(s) 3 have no URL",
			'custom role(s) "deployer"',
			"the repo has npm provenance"
		])
			expect(
				all.filter((line) => line.includes(part)),
				part
			).toHaveLength(1);
		expect(new Set(all).size).toBe(all.length);
	});

	// A retake never adds a webhook, so the count can only shrink.
	it("L2: a changed number of webhooks gets its own line", async () => {
		const h = set([hook(1), hook(2)]);
		await take(h);
		taken(h, [hook(1)]);
		await take(h);
		const all = await written(h);
		expect(all.filter((line) => line.includes("the snapshot holds 2 webhook(s)"))).toHaveLength(1);
		expect(all.filter((line) => line.includes("the snapshot holds 1 webhook(s)"))).toHaveLength(1);
	});
});
