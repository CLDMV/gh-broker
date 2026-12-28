/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-saved-names.test.vitest.mts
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

/** What the approval's list and manual.md say of the settings the snapshot saved: their names, never their values. */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { READ_SET, T0, chainFixture, cleanHarnessDirs, harness, iso } from "./scrub-batch-harness.mts";
import { listBlocks, savedWord } from "../src/scrub/inventory.ts";
import { runCli } from "../src/cli/cli.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { takeWords } from "../src/scrub/words-store.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";
import { NO_SETTINGS } from "./helpers/scrub-settings.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(cleanHarnessDirs);

const who = { session: "sess-1", scrubToken: "tok-1" };
const NOT_SET = "This version doesn't set these again yet. Note them down before the delete; they can be set again afterwards: ";

/** One of each kind of name, and a value beside it that no list may show. */
const SAVED: Record<string, unknown> = {
	"repo.topics": { value: { topics: ["one", "two"] } },
	"repo.autolinks": { value: [{ key_prefix: "TICKET-", url_template: "https://example.com/value-a", is_alphanumeric: true }] },
	"people.invitations": {
		value: [
			{ login: "carol", permissions: "read" },
			{ login: null, permissions: "read" }
		]
	},
	"people.deploy-keys": { value: [{ title: "ci", key: "ssh-value-b", read_only: true }] },
	"actions.policies": { value: [{ name: "policy-a", target: "repository", enforcement: "active" }] },
	"actions.disabled-workflows": { value: [{ path: ".github/workflows/old.yml", state: "disabled_manually" }] },
	"rules.rulesets": { value: [{ name: "protect main", enforcement: "active", bypass_actors: [] }] },
	"rules.branch-protection": { value: [{ pattern: "release/*" }] },
	"rules.environment-apps": { value: [{ environment: "prod", apps: [{ id: 1, slug: "gate-app", enabled: true }] }] },
	"code.refs": { value: ["refs/heads/secret-branch", "refs/heads/main", "refs/tags/v1"] }
};

const snapshot = (settings: Record<string, unknown>) => ({
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] },
	settings: { ...NO_SETTINGS, ...settings }
});

/** The list in a delete's approval, over a snapshot and a repo that answer the same. */
async function listed(settings: Record<string, unknown>, batch = false): Promise<string[]> {
	const h = harness({ chains: [chainFixture({ snapshot: snapshot(settings) })] });
	h.github.readSettings = vi.fn(async () => snapshot(settings).settings) as never;
	const args = batch
		? { kind: "batch", step: "delete", scrubId: "scrub-1", items: [{ owner: "example-org", repo: "repo" }] }
		: { kind: "delete", owner: "example-org", repo: "repo" };
	return ((await h.call({ action: "reserve", ...args, ...who })) as { summary: string[] }).summary;
}
const holding = (lines: string[], text: string): string => lines.filter((line) => line.includes(text)).join("\n");

type H = ReturnType<typeof harness>;
const listWords = (h: H): void => {
	const chain = h.readState().scrubs["scrub-1"]!.chains[0]!;
	takeWords(h.store, h.readState(), "scrub-1", chain, { words: ["secretword"] }, { now: T0, cooldownUntilMs: T0 });
};

/** manual.md after a snapshot that saved `settings`. */
async function manual(settings: Record<string, unknown>, prepare: (h: H) => void = () => {}): Promise<string> {
	const open = chainFixture({
		destructionSet: READ_SET(),
		phase: "open",
		snapshot: null,
		movedOut: {},
		sessions: [
			{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: { snapshot: 3 }, remaining: { snapshot: 3 }, globalShare: 500 }
		]
	});
	const h = harness({ chains: [open] });
	vi.mocked(h.github.readSnapshot).mockResolvedValue({ ...snapshot(settings), kinds: { meta: { private: true } } } as never);
	prepare(h);
	await h.call({ action: "settings_snapshot", scrubToken: "tok-1" });
	await h.store.flush();
	const path = join(dirname(h.statePath), "manual.md");
	return existsSync(path) ? readFileSync(path, "utf8") : "";
}

describe("the delete's list names what the snapshot saved", () => {
	it.each([
		["topics", "Topics (one, two)"],
		["automatic links", "Automatic link (TICKET-)"],
		["invitations with a login", "Open invitation (carol)"],
		["Actions policies", "Actions policy (policy-a)"],
		["switched-off workflows", "Workflow that was switched off (.github/workflows/old.yml)"],
		["rulesets", "Ruleset (protect main)"],
		["branch protection", "Branch protection (release/*)"]
	])("%s, as something not set again", async (_what, text) => {
		expect(holding(await listed(SAVED), NOT_SET)).toContain(text);
	});

	it("an invitation to an e-mail address counted apart", async () => {
		const list = await listed(SAVED);
		expect(holding(list, "Invitation sent to an e-mail address (1)")).toContain("takes only an account name");
		expect(holding(list, "an e-mail address)")).toBe("");
	});

	it("no invitation to an e-mail address when none went to one", async () => {
		const none = holding(await listed({ "people.invitations": { value: [] } }), "CHECKED, AND THERE IS NONE");
		expect(none).toContain("Invitation sent to an e-mail address");
	});

	it("an App's rule from the saved rules, though the environments show none", async () => {
		expect((await listed(SAVED)).join("\n")).toContain("App's rule on an environment (prod (gate-app))");
	});

	it("a deploy key without a title, by its position", async () => {
		const keys = [{ title: "ci" }, { title: "" }];
		expect((await listed({ "people.deploy-keys": { value: keys } })).join("\n")).toContain("Deploy key (ci, key 2, without a title)");
	});

	it("a new deploy key in the table's words", async () => {
		expect(savedWord("people.deploy-keys:ci")).toBe("Deploy key ci");
	});

	it("the number of branches and tags in a batch too", async () => {
		expect(await listed(SAVED, true)).toContain("- Branches, tags and commits: 3");
	});

	it("deploy keys by title", async () => {
		const list = await listed(SAVED);
		expect(holding(list, "Deploy key (ci)")).toContain("This version doesn't restore them.");
		expect(holding(list, "This version saves only how many")).toBe("");
	});

	it("no value of a setting", async () => {
		const text = (await listed(SAVED)).join("\n");
		expect(text).toContain("TICKET-");
		expect(text).not.toMatch(/value-a|ssh-value-b/);
	});

	it("branches and tags as a number and what becomes of them, without their names", async () => {
		const list = await listed(SAVED);
		expect(holding(list, "Branches, tags and commits (3)")).toContain("pushes the branches and tags again from its copy");
		expect(list.join("\n")).not.toContain("secret-branch");
	});

	it("in a batch, below the repo's line", async () => {
		const list = await listed(SAVED, true);
		expect(list).toContain("- Ruleset: protect main");
		expect(list).toContain("- Topics: one; two");
	});

	it("what there is none of, as checked", async () => {
		const none = holding(await listed({ "repo.social-preview": { value: null } }), "CHECKED, AND THERE IS NONE");
		for (const label of ["Topics", "Ruleset", "Branch protection", "Social preview picture"]) expect(none).toContain(label);
	});

	it.each([
		["single", false],
		["batch", true]
	])("what the plan doesn't have, in a %s approval", async (_what, batch) => {
		const list = await listed({ "rules.rulesets": { unavailable: "plan" } }, batch);
		expect(holding(list, "Ruleset (not available)")).not.toBe("");
	});

	it("what isn't known never as none", () => {
		const sources = { saved: { "rules.environment-apps": [] }, unsaid: { "rules.environment-apps": "couldn't be read" } };
		const text = Object.values(listBlocks("example-org/repo", sources as never, { step: "delete" })).flat();
		expect(holding(text, "App's rule on an environment (couldn't be read)")).not.toContain("CHECKED, AND THERE IS NONE");
		expect(holding(text, "App's rule on an environment (couldn't be read)")).not.toBe("");
	});

	it("an answer of nothing as GitHub not saying", () => {
		const list = listBlocks("example-org/repo", { saved: {}, unsaid: { "repo.topics": "GitHub didn't say" } } as never, {
			step: "delete"
		});
		expect(Object.values(list).flat().join("\n")).toContain("Topics (GitHub didn't say)");
	});
});

describe("manual.md", () => {
	it("names what the snapshot saved", async () => {
		expect(await manual(SAVED)).toContain("Ruleset protect main");
	});

	const PROTECTED = { "rules.branch-protection": { value: [{ pattern: "release/*" }, { pattern: "fix/secretword" }] } };

	it("masks a pattern that holds a listed word", async () => {
		const text = await manual(PROTECTED, (h) => void listWords(h));
		expect(text).toContain("Branch protection release/*");
		expect(text).toContain("Branch protection Branch protection entry 2");
		expect(text).not.toContain("secretword");
	});

	it("masks every name when the word list is gone", async () => {
		const text = await manual(PROTECTED, (h) => {
			listWords(h);
			rmSync(join(dirname(h.statePath), "words"), { recursive: true });
		});
		expect(text).toContain("Branch protection Branch protection entry 1");
		expect(text).not.toContain("release/*");
	});

	it.each([
		["what couldn't be read", { unread: { why: "forbidden", text: "x" }, needs: "Administration" }, "Ruleset (couldn't be read)"],
		["what the plan doesn't have", { unavailable: "plan" }, "Ruleset (not available)"],
		["an answer of nothing", { value: {} }, "Ruleset (GitHub didn't say)"]
	])("says %s", async (_what, answer, text) => {
		expect(await manual({ "rules.rulesets": answer })).toContain(text);
	});
});

describe("show-snapshot", () => {
	it("prints the saved settings, a name with a listed word masked", async () => {
		const settings = { "rules.branch-protection": { value: [{ pattern: "fix/secretword" }, { pattern: "release/*" }] } };
		const h = harness({ chains: [chainFixture({ snapshot: snapshot(settings) })] });
		listWords(h);
		const { d, out } = makeDeps({
			readConfig: () => ({ otp: { statePath: join(dirname(h.statePath), "otp-state.json") } }),
			now: () => T0,
			readStore: () => readScrubFile(h.statePath)
		});
		await runCli(["scrub", "show-snapshot", "example-org/repo"], d);
		expect(out.join("\n")).toContain("release/*");
		expect(out.join("\n")).toContain("[holds a listed word]");
		expect(out.join("\n")).not.toContain("secretword");
	});
});
