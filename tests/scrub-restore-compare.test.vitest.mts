/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-restore-compare.test.vitest.mts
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
 * The restore says what is true (#397, #399): the lists are read before anything is written, `settings_diff` sees
 * every setting it names, and `finish` says what was compared.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { writeFileSync, readFileSync } from "node:fs";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { restartedRecreate } from "../src/scrub/service.ts";
import type { ChainRecord, ChainSnapshot } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";

const snapshotWith = (kinds: Record<string, unknown>): ChainSnapshot => {
	const base = chain().snapshot!;
	return { ...base, kinds: { ...base.kinds, ...kinds } };
};

const onboarding = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) };
const built = (over: Partial<ChainRecord> = {}, gh: Record<string, unknown> = {}) =>
	restoreHarness(scrubFixture([chain({ onboarding, ...over })]), gh as Partial<ScrubGithub>);
type Harness = ReturnType<typeof built>;
const stored = (h: Harness): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
const budget = (h: Harness): number | undefined => stored(h).sessions[0]!.remaining.settings;
type Restored = { restored: Record<string, string[]>; failed: Record<string, Array<Record<string, unknown>>> };
const restore = async (h: Harness, ...kinds: string[]) => (await h.call(actionArgs({ action: "settings_restore", kinds }))) as Restored;
const failing = (status: number) => vi.fn(async () => Promise.reject(Object.assign(new Error("failed"), { status, response: { status } })));

describe("the lists a restore compares with", () => {
	const labelled = { snapshot: snapshotWith({ labels: [{ name: "bug" }] }) };

	it("cost nothing when every kind asked for can't be read", async () => {
		const h = built({}, { listVariables: failing(502) });
		const out = await restore(h, "variables");
		expect(out.failed.variables).toEqual([{ item: "ENV", status: 502, kind: "read" }]);
		expect(stored(h).restoreFailures.variables).toEqual(out.failed.variables);
		expect(budget(h)).toBe(5);
	});

	it("leave the others to be restored when one can't be read", async () => {
		const h = built(labelled, { listVariables: failing(502) });
		const out = await restore(h, "labels", "variables");
		expect(out.restored.labels).toEqual(["bug"]);
		expect(budget(h)).toBe(4);
	});

	it("cost nothing while the new repo has no default branch", async () => {
		const h = built(labelled, { defaultBranch: vi.fn(async () => null) });
		await expect(restore(h, "labels", "default_branch")).rejects.toThrow(/no default branch yet/);
		expect(h.github.createLabel).not.toHaveBeenCalled();
		expect(budget(h)).toBe(5);
	});
});

const SELECTED = { github_owned_allowed: true, verified_allowed: false, patterns_allowed: ["b/*", "a/*"] };
const actions = (selected: Record<string, unknown> = {}, permissions: Record<string, unknown> = {}) => ({
	permissions: { enabled: true, allowed_actions: "selected", sha_pinning_required: false, ...permissions },
	selected_actions: { ...SELECTED, ...selected }
});
const hook = (events: string[]) => ({ id: 9, config: { url: "https://hooks.example.com/x" }, events, active: true });
const LABEL = { name: "bug", color: "d73a4a", description: "broken" };
const TAKEN = snapshotWith({ labels: [LABEL], webhooks: [hook(["push", "issues"])], actions: actions() });

type Diff = { diff: Record<string, string>; extra?: { labels: string[] } };
/** settings_diff of a repo that differs from the snapshot in `live` only. */
const compared = async (live: Record<string, unknown>) => {
	const h = built(
		{ phase: "restored", snapshot: TAKEN },
		{ readSnapshot: vi.fn(async () => ({ ...TAKEN, kinds: { ...TAKEN.kinds, ...live } })) }
	);
	const out = (await h.call(actionArgs({ action: "settings_diff" }))) as Diff;
	return { h, ...out };
};

describe("what settings_diff compares", () => {
	it.each([
		["a webhook's events", { webhooks: [hook(["push"])] }, "webhooks"],
		["GitHub's own actions", { actions: actions({ github_owned_allowed: false }) }, "actions"],
		["verified creators", { actions: actions({ verified_allowed: true }) }, "actions"],
		["the allowed patterns", { actions: actions({ patterns_allowed: ["a/*"] }) }, "actions"],
		["SHA pinning", { actions: actions({}, { sha_pinning_required: true }) }, "actions"]
	])("tells %s apart", async (_what, live, kind) => {
		const { h, diff } = await compared(live);
		expect(diff[kind]).toBe("mismatch");
		expect(stored(h).settingsDiff).toEqual({ at: iso(T0), differs: [kind] });
	});

	it("takes events, patterns and a label's colour in any order or case", async () => {
		const { diff } = await compared({
			webhooks: [hook(["issues", "push"])],
			actions: actions({ patterns_allowed: ["a/*", "b/*"] }),
			labels: [{ ...LABEL, color: "D73A4A", default: true }]
		});
		expect(diff).toMatchObject({ webhooks: "match", actions: "match", labels: "match" });
	});

	it("names a label GitHub added by itself and doesn't count it", async () => {
		const { h, diff, extra } = await compared({ labels: [LABEL, { name: "wontfix", color: "ffffff", default: true }] });
		expect(diff.labels).toBe("match");
		expect(extra).toEqual({ labels: ["wontfix"] });
		expect(h.manual()).toContain("GitHub added labels the old repo didn't have: wontfix. Delete them if you don't want them.");
	});

	it("counts any other extra label", async () => {
		const { diff, extra } = await compared({ labels: [LABEL, { name: "own", color: "ffffff", default: false }] });
		expect(diff.labels).toBe("mismatch");
		expect(extra).toBeUndefined();
	});

	it("leaves out whether the repo is private", async () => {
		const meta = TAKEN.kinds.meta as Record<string, unknown>;
		const { diff } = await compared({ meta: { ...meta, private: false, visibility: "private" } });
		expect(diff.meta).toBe("match");
	});
});

/** One environment `prod` with this protection. */
const env = (detail: Record<string, unknown> = {}) => [
	{
		name: "prod",
		detail: { protection_rules: [], deployment_branch_policy: null, ...detail },
		variables: { total_count: 0, variables: [] },
		secretCount: 0
	}
];
const reviewers = (...rows: Array<Record<string, unknown>>) => ({ protection_rules: [{ type: "required_reviewers", reviewers: rows }] });

describe("what an environment's comparison takes in", () => {
	const known = { type: "User", reviewer: { id: 7 } };

	it.each<[string, Record<string, unknown>, Record<string, unknown>, string]>([
		["that admins can't bypass it", { can_admins_bypass: false }, { can_admins_bypass: true }, "that admins can't bypass it"],
		["a rule of another kind", { protection_rules: [{ id: 1, type: "custom_gate" }] }, {}, 'a protection rule {"type":"custom_gate"}'],
		[
			"a reviewer without an id",
			reviewers(known, { type: "User", reviewer: {} }),
			reviewers(known),
			"a required reviewer the snapshot has no id for"
		]
	])("shows %s as a difference and names it", async (_what, taken, live, said) => {
		const h = built(
			{ phase: "restored", snapshot: snapshotWith({ environments: env(taken) }) },
			{ readSnapshot: vi.fn(async () => snapshotWith({ environments: env(live) })) }
		);
		const out = (await h.call(actionArgs({ action: "settings_diff" }))) as Diff;
		expect(out.diff.environments).toBe("mismatch");
		expect(h.manual()).toContain(`environment prod: check and set by hand ${said}`);
	});

	it("takes an empty text and a missing one as the same", async () => {
		const meta = TAKEN.kinds.meta as Record<string, unknown>;
		const h = built(
			{ phase: "restored", snapshot: snapshotWith({ meta: { ...meta, description: null, homepage: null } }) },
			{ readSnapshot: vi.fn(async () => snapshotWith({ meta: { ...meta, description: "", homepage: "" } })) }
		);
		const out = (await h.call(actionArgs({ action: "settings_diff" }))) as Diff;
		expect(out.diff.meta).toBe("match");
	});

	it("takes a webhook's SSL flag as a number or a text", async () => {
		const flag = (insecure_ssl: number | string) => ({ ...hook(["push"]), config: { url: "https://hooks.example.com/x", insecure_ssl } });
		const h = built(
			{ phase: "restored", snapshot: snapshotWith({ webhooks: [flag(0)] }) },
			{ readSnapshot: vi.fn(async () => snapshotWith({ webhooks: [flag("0")] })) }
		);
		const out = (await h.call(actionArgs({ action: "settings_diff" }))) as Diff;
		expect(out.diff.webhooks).toBe("match");
	});
});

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
const finish = async (h: Harness) => ((await h.call(actionArgs({ action: "finish" }))) as { settings: string }).settings;
const AT = "2026-12-01T14:05:00.000Z";

describe("what finish says", () => {
	it.each([
		["an equal comparison", { at: AT, differs: [], unread: [] }, "finished. Settings compared at 14:05 UTC on 2026-12-01: all equal."],
		[
			"one with differences",
			{ at: AT, differs: ["labels", "webhooks"], unread: [] },
			"finished. Settings compared at 14:05 UTC on 2026-12-01: labels, webhooks differ from the snapshot. Check them by hand."
		],
		["no comparison", null, "finished. Settings were not compared with the snapshot since the last restore."]
	])("after %s", async (_what, settingsDiff, line) => {
		const h = built({ ...DONE, settingsDiff });
		await expect(finish(h)).resolves.toBe(line);
		expect(h.manual()).toContain(line);
	});

	it("has dropped the old comparison before a restore writes", async () => {
		let during: unknown = "not reached";
		const h: Harness = built(
			{ ...DONE, settingsDiff: { at: AT, differs: [] } },
			{ createVariable: vi.fn(async () => void (during = stored(h).settingsDiff ?? null)) }
		);
		await restore(h, "variables");
		expect(during).toBeNull();
	});

	it("that nothing was compared after a restore that wrote since", async () => {
		const h = built(DONE);
		await h.call(actionArgs({ action: "settings_diff" }));
		expect(stored(h).settingsDiff).toBeTruthy();
		await restore(h, "variables");
		await expect(finish(h)).resolves.toContain("were not compared");
	});

	it("what to do about a repo that was public", async () => {
		const meta = chain().snapshot!.kinds.meta as Record<string, unknown>;
		const h = built({ ...DONE, snapshot: snapshotWith({ meta: { ...meta, private: false } }) });
		await expect(finish(h)).resolves.toContain(
			`The repo was public. If it is still private, make it public by hand: https://github.com/${REPO}/settings`
		);
		await expect(finish(built(DONE))).resolves.not.toContain("was public");
	});

	it("nothing about making it public where root gave an environment up", async () => {
		const meta = chain().snapshot!.kinds.meta as Record<string, unknown>;
		const h = built({
			...DONE,
			snapshot: snapshotWith({ meta: { ...meta, private: false } }),
			restoreKinds: { ...DONE.restoreKinds, environments: [] },
			waivedItems: { environments: [{ item: "prod", reason: "kept private", by: "root" }] },
			restoreFailures: { environments: [{ item: "prod", status: 0, kind: "protected-env" }] }
		});
		await expect(finish(h)).resolves.not.toContain("was public");
	});

	it("is not read from a comparison of the wrong shape", () => {
		const h = built({ ...DONE, settingsDiff: { at: AT, differs: [] } });
		writeFileSync(h.statePath, readFileSync(h.statePath, "utf8").replace(/"differs":\s*\[\]/, '"differs": "none"'));
		expect(readScrubFile(h.statePath).status).toBe("corrupt");
	});
});

describe("the lines of a failed switch on of Actions", () => {
	const lines = async (gh: Record<string, unknown>) => {
		const h = built({ phase: "restored", restoreKinds: { environments: ["prod"] }, snapshot: snapshotWith({ actions: actions() }) }, gh);
		await restore(h, "actions");
		return h.manual();
	};

	it("carry the scrub's id", async () => {
		expect(await lines({ setActionsPermissions: failing(422) })).toContain(`scrub-1 ${REPO}: the Actions permissions`);
		expect(await lines({ setSelectedActions: failing(422) })).toContain(`scrub-1 ${REPO}: the snapshot's selected actions`);
	});
});

describe("a comparison of a recreated repo that is started over", () => {
	it("is dropped with the repo it was made of", () => {
		const compared = chain({ settingsDiffAt: iso(T0), settingsDiff: { at: iso(T0), differs: [] } });
		expect(restartedRecreate(compared).settingsDiff ?? null).toBeNull();
	});
});
