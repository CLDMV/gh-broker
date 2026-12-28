/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-inventory.test.vitest.mts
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
 * The table of what a scrub brings back, loses or leaves to be done by hand (#385): nothing of GitHub is missing in
 * it, `docs/scrub.md` shows it, and `manual.md` is built from it.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { INVENTORY, handLines, lineText, listBlocks, sorted, type Entry, type Section, type Sources } from "../src/scrub/inventory.ts";
import { savedNames } from "../src/scrub/service.ts";
import { SETTINGS } from "../src/core/verbs/scrub/settings.ts";
import { KEPT, NOT_HELD, published, strangers, unplaced, type Surface } from "./helpers/inventory-map.mts";
import { READ_SET, chainFixture, cleanHarnessDirs, grantFixture, harness, iso, T0 } from "./scrub-batch-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => cleanHarnessDirs());

const SECTIONS: Section[] = ["first", "lost", "byHand", "later", "unknown", "back", "none", "onlyPublic", "onlyPrivate"];
const ids = (): string[] => INVENTORY.map((entry) => entry.id);
const entry = (id: string): Entry => {
	const found = INVENTORY.find((e) => e.id === id);
	expect(found, id).toBeDefined();
	return found!;
};
/** The section an entry stands in, and what was found of it. */
const standing = (sources: Sources, id: string): { section: Section; label: string; found: unknown } => {
	const all = sorted(sources);
	for (const section of SECTIONS) {
		const line = all[section].find((l) => l.entry.id === id);
		if (line) return { section, label: line.entry.label, found: line.found };
	}
	return expect.fail(`${id} stands in no section`);
};

describe("nothing of GitHub is missing in the table", () => {
	it("1: every route, field, argument and key is an entry's or has a reason", () => {
		const all = published();
		for (const surface of Object.keys(all) as Surface[]) {
			expect(all[surface].length, surface).toBeGreaterThan(10);
			expect(unplaced(surface, all[surface]), surface).toEqual([]);
		}
		expect(strangers(KEPT, ids())).toEqual([]);
		for (const [reason] of NOT_HELD) expect(reason).not.toBe("");
	});

	it("2: a route, a field and a key made up here are named, and an id no entry has", () => {
		expect(unplaced("routes", ["/actions/secrets", "/made-up", "/made-up/{id}"])).toEqual(["/made-up", "/made-up/{id}"]);
		expect(unplaced("routes", ["/actions/permissions/made-up", "/environments/{environment_name}/made-up"])).toHaveLength(2);
		expect(unplaced("keys", ["security_and_analysis.made_up"])).toEqual(["security_and_analysis.made_up"]);
		expect(unplaced("repository", ["name", "madeUpField"])).toEqual(["madeUpField"]);
		expect(unplaced("keys", ["topics", "made_up_key"])).toEqual(["made_up_key"]);
		const unknown = strangers({ "made.up": {}, "repo.stars": {} }, ids());
		expect(unknown).toContain("made.up");
		expect(unknown).not.toContain("repo.stars");
	});
});

describe("the table", () => {
	it("3: ids are unique, every row has an entry, and every reason is one to four sentences", () => {
		expect(new Set(ids()).size).toBe(INVENTORY.length);
		for (const id of ids()) expect(id).toMatch(/^[a-z0-9]+\.[a-z0-9-]+$/);
		const rows = new Set(INVENTORY.map((e) => e.row));
		expect(Array.from({ length: 102 }, (_, i) => i + 1).filter((row) => !rows.has(row))).toEqual([]);
		for (const e of INVENTORY) {
			expect(e.label, e.id).not.toBe("");
			if (e.result === "back" || e.result === "look") continue;
			const sentences = e.reason.split(/[.!?](?:\s|$)/).filter((part) => part !== "");
			expect(sentences.length, e.id).toBeGreaterThanOrEqual(1);
			expect(sentences.length, e.id).toBeLessThanOrEqual(4);
			expect(e.reason, e.id).toMatch(/[.!?]$/);
			expect(e.reason, e.id).not.toMatch(/not built/i);
		}
	});

	it("3: the texts that were decided for a rewritten issue's type and parent, and for packages", () => {
		const rewritten =
			"An issue that has to be written again loses these, and this version doesn't save them. Note them down before the delete; they can be set again afterwards.";
		for (const id of ["issues.type", "issues.parent"]) expect(entry(id)).toMatchObject({ result: "later", reason: rewritten });
		expect(entry("issues.assignees")).toMatchObject({
			reason: "An issue that has to be written again loses these, and this version doesn't set them there yet."
		});
		expect(entry("packages.linked")).toMatchObject({
			result: "hand",
			reason: "GitHub may delete them with the repo or leave them without a link to it. The approval names each one after 'Packages found'."
		});
	});

	it("3: what a person or a later version still has to do doesn't stand under comes back", () => {
		const results: Record<Entry["result"], string[]> = {
			later: ["security.dependabot-alerts", "security.dependabot-updates", "security.scanning", "rules.environment-apps"],
			hand: ["issues.pins", "issues.marks-rewritten", "code.refs"],
			lost: ["issues.rewritten-history", "code.commit-ids"],
			back: ["issues.marks", "issues.locks"],
			look: ["security.ai-scan"],
			first: [],
			unknown: []
		};
		for (const [result, list] of Object.entries(results)) for (const id of list) expect(entry(id), id).toMatchObject({ result });
		expect(entry("issues.marks").label).toBe("Labels and milestone of a moved issue");
		expect(entry("people.webhook-secrets")).toMatchObject({
			reason: "GitHub shows only `********`. The webhook stays switched off until it is entered and you switch it on."
		});
	});

	it("4: the table in docs/scrub.md is the one from the entries", () => {
		const WORDS: Record<Entry["result"], string> = {
			first: "Do first",
			lost: "Lost",
			hand: "By hand",
			later: "Not done by this version yet",
			unknown: "GitHub doesn't say",
			back: "Comes back",
			look: "Not read by this version"
		};
		const doc = readFileSync(join(process.cwd(), "docs", "scrub.md"), "utf8");
		const section = doc.split("### What comes back, and what doesn't")[1]?.split(/\n###? /)[0] ?? "";
		const table = section
			.split("\n")
			.filter((line) => line.startsWith("|"))
			.slice(2)
			.map((line) =>
				line
					.split("|")
					.slice(1, -1)
					.map((cell) => cell.trim())
			);
		expect(table).toEqual(INVENTORY.map((e) => [e.label, WORDS[e.result], "reason" in e ? e.reason : ""]));
	});
});

const SEEN = READ_SET({
	forks: 2,
	pullRequests: 3,
	discussions: 4,
	wiki: true,
	releases: 1,
	releaseAssets: 2,
	actionsArtifacts: 5,
	securityAdvisories: 1,
	deployKeys: 1,
	stars: 34,
	watchers: 2,
	pages: true,
	stops: { archived: false, format: "sha1", immutable: ["v1"] },
	linked: { packages: [{ id: 1, type: "npm", name: "pkg", visibility: "public" }], looked: [] },
	identities: {
		securityAdvisories: ["GHSA-aaaa-bbbb-cccc"],
		secrets: { repo: ["NPM_TOKEN", "DEPLOY_KEY"], environment: ["prod/KEY"], dependabot: ["BOT"], codespaces: ["DEV"] }
	}
}) as NonNullable<Sources["set"]>;

const NOTHING = READ_SET({
	stars: 0,
	watchers: 0,
	linked: { packages: [], looked: [] },
	identities: { securityAdvisories: [], secrets: { repo: [], environment: [], dependabot: [], codespaces: [] } }
}) as NonNullable<Sources["set"]>;

const KINDS = [
	"collaborators",
	"teams",
	"webhooks",
	"webhooks.secret",
	"webhooks.unaddressed",
	"labels",
	"milestones",
	"variables",
	"environments",
	"environments.unset",
	"custom_properties"
];
const saved = (names: string[]): Record<string, string[]> => Object.fromEntries(KINDS.map((kind) => [kind, names]));

describe("which section an entry stands in", () => {
	it("a setting the restore writes is never said not to be read", () => {
		for (const name of Object.keys(SETTINGS)) {
			const results = INVENTORY.filter(({ id, kind }) => id === name || kind === name).map(({ result }) => result);
			expect(results, name).toEqual(["back"]);
		}
	});

	it("5: every entry stands in exactly one, whatever was read", () => {
		const all: Sources[] = [
			{},
			{ set: NOTHING, saved: saved([]), issues: 0 },
			{ set: SEEN, saved: saved(["one"]), issues: 1 },
			{ set: SEEN, saved: saved(["one"]), issues: 1, private: true },
			{ set: SEEN, saved: saved(["one"]), issues: 1, private: false }
		];
		for (const sources of all) {
			const found = SECTIONS.flatMap((section) => sorted(sources)[section].map((l) => l.entry.id));
			expect(found.sort()).toEqual(ids().sort());
		}
		expect(standing({ private: true }, "repo.public-forks")).toMatchObject({ section: "onlyPublic", label: "Public forks" });
		expect(standing({ private: false }, "repo.private-fork")).toMatchObject({
			section: "onlyPrivate",
			label: "Private fork"
		});
		expect(standing({ private: false }, "repo.public-forks")).toMatchObject({ section: "lost", label: "Public forks" });
		expect(standing({}, "repo.private-fork").section).toBe("first");
		// What the plan decides isn't decided here.
		for (const isPrivate of [true, false]) expect(standing({ private: isPrivate }, "rules.rulesets").section).toBe("later");
		expect(standing({ set: NOTHING }, "repo.stars").section).toBe("none");
		expect(standing({ set: SEEN }, "repo.stars")).toMatchObject({ section: "lost", found: 34 });
		expect(standing({ set: SEEN }, "secrets.actions")).toMatchObject({ section: "byHand", found: ["NPM_TOKEN", "DEPLOY_KEY"] });
		expect(standing({ saved: saved([]) }, "issues.labels").section).toBe("none");
	});

	it("5: a line per name, one for a count, one without either, with its page", () => {
		const keys = entry("people.deploy-keys");
		const reason = "This version doesn't restore them. Note down title, key and whether it may write, and add them again by hand.";
		expect(lineText({ entry: keys, found: 2 })).toEqual([`Deploy key: 2 — ${reason} (settings/keys)`]);
		expect(lineText({ entry: keys, found: undefined }, "example-org/repo")).toEqual([
			`Deploy key — ${reason} https://github.com/example-org/repo/settings/keys`
		]);
		expect(lineText({ entry: entry("secrets.actions"), found: ["A", "B"] }, "<repo>")).toEqual([
			"Secret of the repo A — GitHub never gives its value out. https://github.com/<repo>/settings/secrets/actions",
			"Secret of the repo B — GitHub never gives its value out. https://github.com/<repo>/settings/secrets/actions"
		]);
		expect(lineText({ entry: entry("issues.labels"), found: ["bug"] })).toEqual(["Label bug"]);
	});

	it("6: what wasn't read is never none", () => {
		for (const id of ["issues.labels", "people.collaborators", "secrets.actions", "repo.stars"])
			expect(standing({}, id).section, id).not.toBe("none");
		const unread = READ_SET({ stars: null, deployKeys: null, discussions: 0, hidden: { discussions: "off" } }) as NonNullable<
			Sources["set"]
		>;
		for (const id of ["repo.stars", "people.deploy-keys", "discussions.all", "discussions.polls", "packages.linked"])
			expect(standing({ set: unread }, id), id).toMatchObject({ found: undefined });
		expect(standing({ set: NOTHING }, "discussions.all").section).toBe("none");
		expect(standing({ set: NOTHING }, "packages.linked").section).toBe("none");
		const gaps = READ_SET({ linked: { packages: [], looked: [], gaps: ["a gap"] } }) as NonNullable<Sources["set"]>;
		expect(standing({ set: gaps }, "packages.linked").section).toBe("byHand");
		// A fork the token can't see is a fork.
		const hidden = READ_SET({ forks: 0, hidden: { forks: 2 } }) as NonNullable<Sources["set"]>;
		expect(standing({ set: hidden }, "repo.public-forks")).toMatchObject({ section: "lost", found: 2 });
		// A switched-off wiki keeps its pages.
		expect(standing({ set: NOTHING }, "wiki.pages")).toMatchObject({ section: "first", found: undefined });
		const unreadPages = READ_SET({ unread: { pages: "a reason" } }) as NonNullable<Sources["set"]>;
		expect(standing({ set: unreadPages }, "pages.site")).toMatchObject({ section: "later", found: undefined });
		expect(standing({ set: NOTHING }, "pages.site").section).toBe("none");
		// An empty list can mean no right to see the drafts.
		for (const id of ["security.advisories", "security.advisory-comments", "security.advisory-fork"])
			expect(standing({ set: NOTHING, private: false }, id), id).toMatchObject({ section: "first", found: undefined });
	});
});

const LOOK = "This version doesn't read these, so look at the old repo's settings before the delete: ";

const hook = (id: number, over: Record<string, unknown> = {}) => ({ id, config: { url: "https://hooks.example.com/a", ...over } });
const prod = {
	name: "prod",
	detail: {
		can_admins_bypass: false,
		protection_rules: [{ type: "made_up" }, { type: "required_reviewers", reviewers: [{ type: "User", reviewer: {} }] }],
		deployment_branch_policy: null
	}
};
const kinds = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	meta: { private: false },
	labels: [{ name: "bug" }],
	webhooks: [],
	environments: [prod],
	...over
});

// With a release: what there is none of has no line.
const OPENED = () => READ_SET({ releases: 1 });
const OPEN = chainFixture({
	destructionSet: OPENED(),
	phase: "open",
	snapshot: null,
	movedOut: {},
	sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: { snapshot: 3 }, remaining: { snapshot: 3 }, globalShare: 500 }]
});

type Harness = ReturnType<typeof harness>;
const read = (h: Harness, what: Record<string, unknown>): void => {
	vi.mocked(h.github.readSnapshot).mockResolvedValue({
		kinds: what,
		issueState: {},
		orgSecretAccess: { actions: [], dependabot: [], variables: [] }
	} as never);
};
/** The lines of manual.md, without the scrub and the repo in front. */
const manual = async (h: Harness): Promise<string[]> => {
	await h.store.flush();
	const path = join(dirname(h.statePath), "manual.md");
	const text = existsSync(path) ? readFileSync(path, "utf8") : "";
	return text
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => line.replace("- scrub-1 example-org/repo: ", ""));
};
const snapshot = { action: "settings_snapshot", scrubToken: "tok-1" };
const single = async (what: Record<string, unknown>): Promise<{ h: Harness; lines: string[] }> => {
	const h = harness({ chains: [OPEN] });
	read(h, what);
	await h.call(snapshot);
	return { h, lines: await manual(h) };
};
const starting = (lines: string[], start: string): string[] => lines.filter((line) => line.startsWith(start));

describe("manual.md is built from the table", () => {
	it("7: the lines of by hand, not yet, GitHub doesn't say, and one for what isn't read", async () => {
		const { lines } = await single(kinds());
		const table = handLines({ private: false, saved: { "webhooks.secret": [], "webhooks.unaddressed": [] } });
		expect(table.length).toBeGreaterThan(40);
		expect(starting(lines, "Social preview picture — ")).toHaveLength(1);
		expect(starting(lines, "Listing on the Marketplace, if any — ")).toHaveLength(1);
		expect(starting(lines, LOOK)).toHaveLength(1);
		expect(starting(lines, LOOK)[0]).toContain("Cache limits, ");
		// Each part of one environment's protection stands once.
		expect(lines.filter((line) => /bypass/.test(line) && line.includes("prod"))).toEqual([
			'"Administrators may bypass" off prod — No call creates or sets these. (settings/environments)'
		]);
		expect(starting(lines, "Part of an environment's protection ")).toEqual([
			"Part of an environment's protection prod (made_up) — GitHub or this version can't set it back. (settings/environments)",
			expect.stringContaining("a required reviewer the snapshot has no id for")
		]);
		for (const label of [
			"Dependabot alerts — ",
			"Dependabot security updates — ",
			"Secret scanning, push protection, Advanced Security and Code Security — "
		])
			expect(starting(lines, label), label).toHaveLength(1);
		expect(starting(lines, "Workflows from forks")).toEqual([]);
		expect(new Set(lines).size).toBe(lines.length);
		// Nothing about webhooks for a repo without any; nothing of the private repos for a public one; no unnamed field.
		expect(lines.filter((line) => /webhook/i.test(line) && !line.startsWith(LOOK))).toEqual([]);
		expect(starting(lines, "The organization's list of repos Dependabot may read")).toEqual([]);
		expect(starting(lines, "Field")).toEqual([]);
		// The table's lines carry no address; the one about the waiting environments does.
		expect(lines.filter((line) => !line.startsWith("environment(s) ")).join("\n")).not.toContain("://");
	});

	it("7: a repo without environments has no line about one, a private one has the forks' workflows named", async () => {
		const { lines } = await single(kinds({ meta: { private: true }, environments: [] }));
		expect(lines.filter((line) => /environment/i.test(line) && !line.startsWith(LOOK))).toEqual([]);
		expect(starting(lines, "Workflows from forks in a private repo — ")).toHaveLength(1);
		expect(starting(lines, LOOK)[0]).not.toContain("environment");
	});

	it("7: no webhook is named twice", async () => {
		const { lines } = await single(kinds({ webhooks: [hook(12, { secret: "********" }), hook(13, { url: "" })] }));
		expect(starting(lines, "the snapshot holds 1 webhook(s)")).toHaveLength(1);
		expect(starting(lines, "webhook(s) 13 have no URL")).toHaveLength(1);
		expect(starting(lines, "Secret of a webhook")).toEqual([]);
		expect(starting(lines, "Webhook without a usable address")).toEqual([]);
	});

	it("7: an address that can't be read is said apart from a missing one, and never printed", async () => {
		const { lines } = await single(kinds({ webhooks: [hook(13, { url: "" }), hook(16, { url: "unreadable-hook-value" }), { id: 17 }] }));
		expect(starting(lines, "webhook(s) ")).toEqual([
			"webhook(s) 13, 17 have no URL in the snapshot and are not recreated — check them by hand",
			"webhook(s) 16 have an address in the snapshot that can't be read, and are not recreated — check them by hand"
		]);
		expect(lines.join("\n")).not.toContain("unreadable-hook-value");
		expect(entry("people.webhook-unaddressed")).toMatchObject({
			label: "Webhook without a usable address",
			reason: "This version can't create it again."
		});
	});

	it("7: a snapshot kind that can't be read leaves the lines without names", async () => {
		const { lines } = await single(kinds({ labels: {} }));
		expect(starting(lines, "Part of an environment's protection — ")).toHaveLength(1);
		expect(starting(lines, "Social preview picture — ")).toHaveLength(1);
	});

	it("8: a second snapshot adds no line twice", async () => {
		const { h, lines } = await single(kinds());
		await h.call(snapshot);
		expect(await manual(h)).toEqual(lines);
	});

	it("9: a batch open's draw writes the same lines as a single open", async () => {
		const item = { id: 11, name: "example-org/repo", status: "ready", destructionSet: OPENED(), budgets: { transfersOut: 1 } };
		const h = harness({ chains: [], grants: [grantFixture({ step: "open", items: [item] })] });
		read(h, kinds());
		await h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		const drawn = await manual(h);
		expect(drawn).toEqual((await single(kinds())).lines);
	});
});

describe("the saved settings' names", () => {
	const taken = (what: Record<string, unknown>): Parameters<typeof savedNames>[0] => ({
		takenAt: iso(T0),
		kinds: what,
		issueState: {},
		orgSecretAccess: { actions: [], dependabot: [], variables: [] }
	});

	it("10: by kind, the webhooks and the parts that need a hand apart", () => {
		expect(savedNames(null)).toBeUndefined();
		const names = savedNames(
			taken(kinds({ webhooks: [hook(12, { secret: "********" }), hook(13, { url: "" }), hook(14), hook(15, { url: "not an address" })] }))
		);
		expect(names).toMatchObject({
			labels: ["bug"],
			"webhooks.secret": ["12@hooks.example.com"],
			"webhooks.unaddressed": ["13", "15"],
			"environments.bypass": ["prod"],
			"environments.unset": ["prod (made_up)", "prod (a required reviewer the snapshot has no id for)"]
		});
		expect(names).not.toHaveProperty("teams");
		expect(() => savedNames(taken({ labels: {} }))).toThrow("cannot be read");
	});
});

it("a number stands only where the name says what it counts", () => {
	const set = READ_SET({ releases: 2, releaseAssets: 5, discussions: 4, pullRequests: 3 }) as NonNullable<Sources["set"]>;
	const text = Object.values(listBlocks("example-org/repo", { set, private: true }, { step: "delete" }))
		.flat()
		.join("\n");
	const maybe = [
		"Listing on the Marketplace",
		"Reactions on releases",
		"Edit history of pull requests",
		"Reactions on pull requests",
		"Edit history of discussions",
		"Reactions in discussions",
		"Own discussion categories",
		"Pinned discussions",
		"Polls",
		"Votes"
	];
	for (const label of maybe) expect(text, label).toContain(`${label}, if any`);
	for (const label of [...maybe, "Release authors", "Texts, comments and reviews of pull requests"]) {
		expect(text, label).toContain(label);
		expect(text, label).not.toContain(`${label} (`);
		expect(text, label).not.toContain(`${label}: `);
	}
	// What the number does count keeps it.
	for (const counted of ["Notes of releases: 2", "Release dates (2)", "Download counts (5)", "Timeline of pull requests (3)"])
		expect(text).toContain(counted);
	const none = listBlocks("example-org/repo", { set: READ_SET() as NonNullable<Sources["set"]>, private: true }, { step: "delete" });
	expect(Object.values(none).flat().join("\n")).not.toContain(", if any");
});
