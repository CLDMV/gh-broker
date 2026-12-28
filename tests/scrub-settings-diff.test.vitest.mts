/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settings-diff.test.vitest.mts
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

/** The settings a snapshot saved, compared with the new repo: what `settings_diff` and `finish` say of them. */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { ChainRecord, ChainSnapshot } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(cleanRestoreDirs);

const onboarding = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) };
/** A chain that `finish` takes. */
const DONE: Partial<ChainRecord> = {
	phase: "actions-on",
	restoreKinds: {
		meta: ["description", "homepage", "is_template", "web_commit_signoff_required"],
		features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
		default_branch: ["main"],
		merge: ["allow_squash_merge"],
		custom_properties: ["team"],
		variables: ["ENV"],
		environments: ["prod"],
		webhooks: ["9@hooks.example.com"],
		collaborators: ["alice"],
		teams: ["infra"],
		actions: ["actions"]
	},
	secretAccess: {
		at: iso(T0),
		done: [
			{ kind: "actions-secret", name: "DEPLOY_TOKEN", gone: false },
			{ kind: "org-variable", name: "ORG_VAR", gone: false }
		]
	}
};
const REFS = ["refs/heads/main", "refs/heads/old-work", "refs/tags/v1"];
const SAVED = {
	"repo.topics": { value: { topics: ["one"] } },
	"repo.forking": { value: { allow_forking: true } },
	"rules.rulesets": { unread: { why: "forbidden", text: "x" }, needs: "Administration" },
	"actions.log-retention": { value: { days: 90 } },
	"code.refs": { value: REFS }
};
const NOW = {
	...SAVED,
	"repo.topics": { value: { topics: ["two"] } },
	"rules.rulesets": { value: [] },
	"actions.log-retention": { unread: { why: "forbidden", text: "x" }, needs: "Administration" }
};

const snapshot = (settings?: Record<string, unknown>): ChainSnapshot => {
	const base = chain().snapshot!;
	const { settings: _, ...rest } = base;
	return (settings ? { ...rest, settings } : rest) as ChainSnapshot;
};

/** A chain `finish` takes, whose snapshot saved `saved` and whose new repo answers `now`. */
function built(saved: Record<string, unknown> | undefined, now: Record<string, unknown> | Error = NOW) {
	const taken = snapshot(saved);
	const readSettings = vi.fn(async () => {
		if (now instanceof Error) throw now;
		return now;
	});
	const readRefs = vi.fn(async () => {
		if (now instanceof Error) throw now;
		return now["code.refs"];
	});
	const gh = { readSettings, readRefs, readSnapshot: vi.fn(async () => taken) } as unknown as Partial<ScrubGithub>;
	const h = restoreHarness(scrubFixture([chain({ onboarding, ...DONE, snapshot: taken })]), gh);
	return { ...h, readSettings, readRefs };
}
type Built = ReturnType<typeof built>;
const call = async (h: Built, action: string) => (await h.call(actionArgs({ action }))) as Record<string, unknown>;
const stored = (h: Built): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
const NOT_THERE =
	"Not in the new repo, of the old repo's 3 branches and tags: 2 (refs/heads/old-work, refs/tags/v1). Push them, unless they were left out on purpose.";
const NO_LIST = "Not compared with the old repo's branches and tags: there is no list of them.";

describe("settings_diff over the saved settings", () => {
	it("says match, differs or unread for each, and unread is never a match", async () => {
		const out = await call(built(SAVED), "settings_diff");
		expect(out.settings).toEqual({
			"repo.topics": "differs",
			"repo.forking": "match",
			"rules.rulesets": "unread",
			"actions.log-retention": "unread"
		});
	});

	it("names what is left to do by hand", async () => {
		const out = await call(built(SAVED), "settings_diff");
		expect(out.hand).toEqual(["Topics", "Ruleset", "How long logs are kept"]);
	});

	it("keeps what differs and what couldn't be compared for finish to say", async () => {
		const h = built(SAVED);
		await call(h, "settings_diff");
		expect(stored(h).settingsDiff).toMatchObject({ unread: ["Ruleset", "How long logs are kept"] });
		const line = (await call(h, "finish")).settings;
		expect(line).toContain("Topics differ from the snapshot");
		expect(line).toContain("Couldn't compare: Ruleset, How long logs are kept.");
	});

	it("doesn't say all equal when one couldn't be compared", async () => {
		const h = built(SAVED, { ...SAVED });
		await call(h, "settings_diff");
		const line = (await call(h, "finish")).settings;
		expect(line).toContain("no difference found. Couldn't compare: Ruleset.");
	});

	it("says which branches and tags aren't there", async () => {
		const out = await call(built(SAVED, { ...NOW, "code.refs": { value: ["refs/heads/main"] } }), "settings_diff");
		expect(out.refs).toBe(NOT_THERE);
	});

	it("says that an older version's snapshot saved no settings", async () => {
		const h = built(undefined);
		const out = await call(h, "settings_diff");
		expect(out.settings).toBe("Not compared: the version that took the snapshot didn't save the settings.");
		expect(out.refs).toBe(NO_LIST);
		expect(h.readSettings).not.toHaveBeenCalled();
	});
});

describe("finish and the old repo's branches and tags", () => {
	it("names the missing ones first, and finishes", async () => {
		const h = built(SAVED, { "code.refs": { value: ["refs/heads/main"] } });
		const out = await call(h, "finish");
		expect(Object.entries(out)[0]).toEqual(["refs", NOT_THERE]);
		expect(stored(h).phase).toBe("finished");
	});

	it("reads the new repo's, and says nothing when all are there", async () => {
		const h = built(SAVED, { "code.refs": { value: [...REFS, "refs/heads/dev"] } });
		expect(await call(h, "finish")).not.toHaveProperty("refs");
		expect(h.readRefs).toHaveBeenCalledTimes(1);
		expect(h.readSettings).not.toHaveBeenCalled();
	});

	it.each([
		["a snapshot without settings", undefined],
		["a list that couldn't be read at the snapshot", { "code.refs": { unread: { why: "forbidden", text: "x" }, needs: "Contents" } }]
	])("says there is no list with %s", async (_what, saved) => {
		const h = built(saved);
		expect((await call(h, "finish")).refs).toBe(NO_LIST);
		expect(stored(h).phase).toBe("finished");
	});

	it.each([
		["the read fails", new Error("boom")],
		["the list isn't readable", { "code.refs": { unread: { why: "forbidden", text: "x" }, needs: "Contents" } }]
	])("says so and finishes when %s", async (_what, now) => {
		const h = built(SAVED, now);
		expect((await call(h, "finish")).refs).toBe("Not compared with the old repo's branches and tags: the new repo's couldn't be read.");
		expect(stored(h).phase).toBe("finished");
	});
});

describe("what was never compared is never equal", () => {
	const OTHERS = "no difference found in what the restore sets; the other saved settings were not compared.";

	it("after a settings_diff over an older version's snapshot", async () => {
		const h = built(undefined);
		await call(h, "settings_diff");
		expect((await call(h, "finish")).settings).toContain(OTHERS);
	});

	it.each([
		["equal", [], OTHERS],
		["different", ["labels"], "labels differ from the snapshot. Check them by hand. The other saved settings were not compared."]
	])("after a comparison saved by an earlier version, %s", async (_what, differs, text) => {
		const h = built(SAVED);
		const state = h.readState();
		state.scrubs["scrub-1"]!.chains[0]!.settingsDiff = { at: iso(T0), differs };
		writeScrubFile(h.statePath, state, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
		expect((await call(h, "finish")).settings).toContain(text);
	});

	const value = (more: Record<string, unknown> = {}) => ({ value: { approval_policy: "first_time_contributors", ...more } });
	const hidden = { unavailable: "visibility" };

	it.each([
		["a public repo, the new one private", "actions.fork-approval", value(), hidden, "Approval for forks (the new repo is still private)"],
		[
			"a public repo's reports",
			"security.private-reports",
			{ value: { enabled: true } },
			hidden,
			"Private vulnerability reports (the new repo is still private)"
		],
		[
			"what only a private repo has, now there",
			"actions.access",
			hidden,
			{ value: { access_level: "none" } },
			"Access from other repos (the new repo is still private)"
		],
		[
			"a private repo, the new one public",
			"actions.access",
			{ value: { access_level: "none" } },
			hidden,
			"Access from other repos (the new repo is public)"
		],
		[
			"a plan that has it for one only",
			"rules.rulesets",
			{ value: [] },
			{ unavailable: "plan" },
			"Ruleset (the plan has it for only one of the two repos)"
		],
		[
			"a preview picture",
			"repo.social-preview",
			{ value: { url: "https://example.com/a" } },
			{ value: { url: "https://example.com/b" } },
			"Social preview picture (look at it)"
		]
	])("%s", async (_what, id, was, is, text) => {
		const out = await call(built({ [id]: was }, { [id]: is }), "settings_diff");
		expect(out).toMatchObject({ settings: { [id]: "unread" }, hand: [text] });
	});

	it("a saved preview picture that the new repo lacks differs", async () => {
		const h = built({ "repo.social-preview": { value: { url: "https://example.com/a" } } }, { "repo.social-preview": { value: null } });
		expect((await call(h, "settings_diff")).settings).toEqual({ "repo.social-preview": "differs" });
	});

	it("the same reason on both sides is equal", async () => {
		const both = { "rules.rulesets": { unavailable: "plan" } };
		expect((await call(built(both, both), "settings_diff")).settings).toEqual({ "rules.rulesets": "match" });
	});

	it("a setting only one side has", async () => {
		const out = await call(built({ "repo.forking": SAVED["repo.forking"] }, { "repo.topics": SAVED["repo.topics"] }), "settings_diff");
		expect(out.settings).toEqual({ "repo.forking": "unread", "repo.topics": "unread" });
	});
});

describe("what the delete was sent without", () => {
	it("is said at finish with its page", async () => {
		const h = built(SAVED);
		const state = h.readState();
		state.scrubs["scrub-1"]!.chains[0]!.unreadAtDelete = ["rules.rulesets"];
		writeScrubFile(h.statePath, state, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
		expect(JSON.stringify(await call(h, "finish"))).toContain(
			"A delete was sent without reading these, so put back by hand what was noted: Ruleset (https://github.com/"
		);
		await h.store.flush();
		const written = readFileSync(join(dirname(h.statePath), "manual.md"), "utf8");
		expect(written).toContain("finished.");
		expect(written).not.toContain("sent without reading");
	});
});
