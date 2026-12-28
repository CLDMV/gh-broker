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
		items: repos.map((repo) => ({ owner: "example-org", repo, ...(step === "open" ? { budgets: { "issue.write": 1 } } : {}) })),
		...over
	});

const ready = (chain: Record<string, unknown> = {}, over: Record<string, unknown> = FULL, grants: Array<Record<string, unknown>> = []) => {
	const h = harness({ chains: [chainFixture({ snapshot: snapshot(), ...chain })], grants });
	identities(h);
	reads(h, over);
	return h;
};
const summaryOf = async (h: H, args: Record<string, unknown>): Promise<string[]> => ((await h.call(args)) as { summary: string[] }).summary;
/** The list and what follows it. */
const listOf = (summary: string[]): string[] => {
	const from = summary.findIndex((line) => line.startsWith("The list.") || line.startsWith("For every repo above:"));
	expect(from, summary.join("\n")).toBeGreaterThan(-1);
	return summary.slice(from);
};

const edit = (h: H, change: (chain: any) => void) => {
	const state: any = structuredClone(h.readState());
	change(state.scrubs["scrub-1"].chains[0]);
	writeScrubFile(h.statePath, state, OWNER);
};
const label = (h: H, name: string) => edit(h, (chain) => chain.snapshot.kinds.labels.push({ name }));

// The delete of `ready()`, section by section, by entry.
const DO_FIRST =
	"repo.private-fork code.old-clones code.lfs code.commit-comments issues.attachments discussions.all wiki.pages releases.notes releases.files actions.artifacts security.dismissed-alerts pages.domain people.codespaces";
const LOOK =
	"repo.topics repo.pulls-policy repo.pulls-switch repo.forking repo.sponsor repo.autolinks people.invitations secrets.agent-variables rules.environment-pins rules.rulesets rules.branch-protection actions.token actions.access actions.fork-workflows actions.log-retention actions.policies actions.oidc actions.cache-limits actions.disabled-workflows security.patterns security.code-scanning security.ai-scan security.code-quality security.immutable-releases security.dependabot-runner security.copilot-review";
const LOST =
	"repo.created repo.internal-id repo.origin repo.redirects repo.stars repo.watchers issues.followers repo.traffic code.commit-ids code.unreachable-commits code.commit-comment-history code.commit-comment-reactions code.checks code.statuses code.deployments code.attestations issues.rewritten-history discussions.history discussions.reactions discussions.polls discussions.votes releases.dates releases.authors releases.downloads releases.reactions people.deliveries rules.bypass-record actions.runs actions.logs actions.caches security.alerts";
const BY_HAND =
	"repo.visibility repo.social-preview code.refs issues.marks-rewritten issues.pins issues.history discussions.categories discussions.pins releases.marketplace packages.linked people.email-invitations people.webhook-secrets people.apps people.tokens secrets.actions secrets.environment secrets.dependabot secrets.codespaces secrets.agents secrets.org-codespaces secrets.org-agents rules.org-rulesets actions.org-list actions.runner-group actions.immutable-list actions.copilot-list actions.runners security.copilot-agent security.org-configuration issues.linked-branch issues.linked-pull actions.dependabot-list issues.assignees issues.type issues.parent issues.sub-order issues.blocked-by issues.relates-to issues.fields issues.pinned-comment issues.board-place issues.board-link people.deploy-keys security.dependabot-alerts security.dependabot-updates security.scanning pages.site issues.close-reason issues.status issues.hidden-comment";
const UNKNOWN =
	"repo.closing-issues repo.wiki-editing repo.lfs-downloads repo.push-limit repo.prebuilds repo.pull-approvers repo.reported-content repo.archive-program repo.dependabot-rules repo.dependency-submission issues.timeline issues.artifacts repo.field";
const BACK_NAMED = "issues.labels issues.milestones people.collaborators people.teams people.webhooks secrets.variables rules.environments";
const BACK =
	"repo.name repo.settings repo.features repo.merge repo.default-branch issues.all issues.numbers issues.marks issues.locks issues.reactions secrets.environment-variables secrets.org actions.permissions";
const NONE =
	"repo.custom-properties repo.interactions repo.pull-cap repo.public-forks code.immutable-tags pulls.numbers pulls.texts pulls.history pulls.reactions pulls.timeline people.webhook-unaddressed rules.environment-unset rules.environment-apps rules.admin-bypass actions.fork-approval security.private-reports security.advisories security.advisory-comments security.advisory-fork repo.archived code.sha256";

const ids = (list: string): string[] => list.split(" ");
const entry = (id: string) => INVENTORY.find((e) => e.id === id)!;
const FOUND: Record<string, string[] | number> = {
	"repo.private-fork": ["example-user/repo", "example-user-2/repo"],
	"repo.stars": 34,
	"repo.watchers": 2,
	"discussions.all": 4,
	"discussions.history": 4,
	"discussions.reactions": 4,
	"discussions.polls": 4,
	"discussions.votes": 4,
	"discussions.categories": 4,
	"discussions.pins": 4,
	"releases.notes": 2,
	"releases.files": 5,
	"releases.dates": 2,
	"releases.authors": 2,
	"releases.downloads": 5,
	"releases.reactions": 2,
	"releases.marketplace": 2,
	"actions.artifacts": 6,
	"people.deploy-keys": 1,
	"people.webhook-secrets": ["1@example.com"],
	"secrets.actions": SECRETS.repo,
	"secrets.environment": SECRETS.environment,
	"secrets.dependabot": SECRETS.dependabot,
	"secrets.codespaces": SECRETS.codespaces,
	"repo.field": ["example_setting"]
};
const lines = (list: string): string[] =>
	ids(list).flatMap((id) => lineText({ entry: entry(id), found: FOUND[id] }, REPO).map((line) => `- ${line}`));

describe("the list in a delete's approval", () => {
	it("1: is exactly this, from its first line to END OF LIST", async () => {
		const list = listOf(await summaryOf(ready(), DELETE));
		const look = ids(LOOK).map((id) => entry(id).label);
		const none = ids(NONE).map((id) => {
			const { label: text, repo } = entry(id);
			return repo === "public" ? `${text} (public repos only)` : text;
		});
		expect(list).toEqual([
			"The list. DO FIRST: 14. LOST: 31. BY HAND: 52. GITHUB DOESN'T SAY: 13. What couldn't be looked at is listed too, whether the repo has it or not.",
			"DO FIRST, before you give the code. Afterwards it is too late",
			...lines(DO_FIRST),
			"LOST, and why",
			...lines(LOST),
			"BY HAND, and why",
			`- This version doesn't read these. Look before you give the code, and note down what is there: ${look.join(", ")}`,
			...lines(BY_HAND),
			`GITHUB DOESN'T SAY. Look yourself: https://github.com/${REPO}/settings`,
			...lines(UNKNOWN),
			"COMES BACK",
			"- Label: bug, docs",
			"- Milestone: v1",
			"- Collaborator: octo-example",
			"- Team: core",
			"- Webhook: 1@example.com",
			"- Variable of the repo: REGION",
			"- Environment: prod",
			"- Name and owner, Description, homepage, template switch and sign-off switch, Which features are on, Merge settings and default merge messages, Default branch, Issues: 1, Issue numbers, Labels and milestone of a moved issue, Locked issues, Reactions on moved issues, Variables of environments, Organization secrets and variables for Actions and Dependabot shared with the repo, Actions on or off, and allowed actions",
			`CHECKED, AND THERE IS NONE: ${none.join(", ")}`,
			"END OF LIST"
		]);
	});

	it("2: has every entry of the table in one section", () => {
		const all = [DO_FIRST, LOOK, LOST, BY_HAND, UNKNOWN, BACK_NAMED, BACK, NONE].flatMap(ids);
		expect(all.sort()).toEqual(INVENTORY.map((e) => e.id).sort());
	});

	it("3: a first open has the list without saved names, and says why", async () => {
		const h = harness({ chains: [] });
		identities(h);
		reads(h);
		const summary = await summaryOf(h, FIRST_OPEN);
		const list = listOf(summary);
		expect(list[0]!.endsWith(UNSAVED)).toBe(true);
		expect(list.at(-1)).toBe("END OF LIST");
		expect(list).toContain("- Secret of the repo NPM_TOKEN — GitHub never gives its value out. " + at("settings/secrets/actions"));
		expect(list.filter((line) => line.startsWith("- Label:"))).toEqual([]);
	});

	const at = (page: string): string => `https://github.com/${REPO}/${page}`;

	it("4: two secrets have two lines, each with the reason; a batch names them once below the repo", async () => {
		const single = await summaryOf(ready(), DELETE);
		for (const name of SECRETS.repo)
			expect(single).toContain(`- Secret of the repo ${name} — GitHub never gives its value out. ${at("settings/secrets/actions")}`);
		const many = await summaryOf(ready(), batch("delete"));
		const repo = many.findIndex((line) => line.startsWith(`1. ${REPO} (id 11)`));
		const common = many.findIndex((line) => line.startsWith("For every repo above:"));
		expect(many.slice(repo + 1, common)).toContain("- Secret of the repo: NPM_TOKEN, DEPLOY_KEY");
		expect(many.filter((line) => line.startsWith("- Secret of the repo —"))).toEqual([
			"- Secret of the repo — GitHub never gives its value out. https://github.com/<repo>/settings/secrets/actions"
		]);
	});

	it("5: private forks stand first with their owners; those of a public repo are a number", async () => {
		const list = listOf(await summaryOf(ready(), DELETE));
		expect(list[2]).toContain("- Private fork example-user/repo — ");
		expect(list[3]).toContain("- Private fork example-user-2/repo — ");
		const unseen = listOf(await summaryOf(ready({}, { ...FULL, hidden: { forks: 3 } }), DELETE));
		expect(unseen[4]).toContain("- Private fork 3 more that the scrub token can't see — ");
		const h = ready({}, { ...FULL, seen: undefined });
		identities(h, false);
		const open = listOf(await summaryOf(h, DELETE)).join("\n");
		expect(open).toContain("- Public forks: 2 — ");
		expect(open).not.toContain("- Private fork ");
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
		return h;
	};

	it("8: a batch puts each repo's names below its own line, and ends as before", async () => {
		const summary = await summaryOf(three(), batch("delete", ["repo", "clean", "third"]));
		const starts = summary.flatMap((line, i) => (/^\d\. /.test(line) ? [i] : []));
		const common = summary.findIndex((line) => line.startsWith("For every repo above:"));
		const blocks = [summary.slice(starts[0], starts[1]), summary.slice(starts[1], starts[2]), summary.slice(starts[2], common)];
		["first-label", "second-label", "third-label"].forEach((name, i) => {
			expect(summary.filter((line) => line.includes(name))).toEqual([`- Label: ${name}`]);
			expect(blocks[i]).toContain(`- Label: ${name}`);
		});
		expect(summary.filter((line) => line.startsWith("LOST, and why"))).toHaveLength(1);
		expect(summary.at(-1)).toBe("END OF LIST (3 repos)");
		const root = summary.findIndex((line) => line.startsWith("Only the package in the root package.json"));
		expect(root).toBeGreaterThan(common);
		expect(summary.slice(root + 1, -1).every((line) => !line.startsWith("- "))).toBe(true);
	});

	it("9: 25 repos with everything on are accepted, and the part for all of them stays short", async () => {
		const repos = Array.from({ length: 25 }, (_, i) => `repo-${i}`);
		const h = harness({ chains: [] });
		vi.mocked(h.github.identity).mockImplementation(async (name: string) => {
			return { id: 100 + Number(name.split("-").at(-1)), fullName: name, private: true } as never;
		});
		reads(h);
		const summary = await summaryOf(h, batch("open", repos));
		const common = listOf(summary).filter((line) => !line.startsWith("END OF") && !line.startsWith("Not ruled out"));
		expect(common.join("\n").length).toBeLessThan(16_000);
		expect(summary.filter((line) => line === "- Secret of the repo: NPM_TOKEN, DEPLOY_KEY")).toHaveLength(25);
	});

	it("10: names that make the text too long are refused, and nothing is reserved", async () => {
		const h = ready({ snapshot: snapshot({ labels: named("A".repeat(30_000)) }) });
		await expect(h.call(DELETE)).rejects.toThrow(/40,000 is the most that stays readable\. Nothing was reserved\.$/);
		expect(h.readState().reservation).toBeNull();
	});
});

describe("saved settings that grew end the approval", () => {
	const reason = "The approval didn't say these saved settings: labels:feature.";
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

	it("13: more stars, runs, artifacts and a new field don't end it", async () => {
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
		state.reservation.said.list = [1];
		writeFileSync(h.statePath, JSON.stringify(state));
		expect(() => readScrubFile(h.statePath)).toThrow();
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
	const KEYS = "deploy keys are not restored yet";
	const manual = (h: H): string => readFileSync(join(dirname(h.statePath), "manual.md"), "utf8");

	it.each([
		["single", DELETE],
		["batch", batch("delete")]
	])("17: at the snapshot, and a %s delete's reserve adds what is there by then", async (_what, args) => {
		const h = ready({ destructionSet: READ_SET() }, {});
		await h.call({ action: "settings_snapshot", scrubToken: "tok-1" });
		await h.store.flush();
		expect(manual(h)).not.toContain(KEYS);
		edit(h, (chain) => (chain.snapshot.kinds.labels = []));
		reads(h, { deployKeys: 1 });
		await h.call(args);
		await h.store.flush();
		expect(manual(h)).toContain(KEYS);
	});
});
