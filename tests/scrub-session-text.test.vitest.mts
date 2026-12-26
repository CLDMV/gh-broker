/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-session-text.test.vitest.mts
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

/** The approval text for a further session says where the scrub stands and what the session can do (#405). */

import { describe, it, expect, vi, afterAll } from "vitest";
import { ACTIONS, PHASE_ORDER, phaseAllowed, type ActionName } from "../src/scrub/phases.ts";
import type { ChainPhase, ChainRecord } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const ONBOARD = { workflow: "org-onboarding.yml", repo: "example-org/tools", phase: "walked", repoInput: null, inputs: {} };
const NOTES = { workflow: "sync-release-notes.yml", repo: "<session>", phase: "actions-on", repoInput: null, inputs: {} };
const BOTH = [ONBOARD, NOTES];
const NOTHING = {
	forks: 0,
	pullRequests: 0,
	discussions: 0,
	wiki: false,
	projects: 0,
	releases: 0,
	releaseAssets: 0,
	packages: 0,
	pages: false,
	actionsArtifacts: 0,
	securityAdvisories: 0,
	secrets: { repo: 0, environment: 0, dependabot: 0, codespaces: 0 },
	deployKeys: 0,
	stars: 0,
	watchers: 0
};

type Moved = ChainRecord["movedOut"];

/** `held` issues in holding, `rebuilt` of them already rebuilt. */
const moved = (held: number, rebuilt = 0): Moved =>
	Object.fromEntries(
		Array.from({ length: held }, (_, i) => [
			`node-${i + 1}`,
			{ originalNumber: i + 1, resolution: i < rebuilt ? ("rebuilt-pending" as const) : ("in-holding" as const) }
		])
	);

const unsent = { attempted: null, confirmed: null };
const before: Partial<ChainRecord> = { newId: null, create: unsent, delete: unsent, nextNumber: 1, movedOut: {} };
const deletedState: Partial<ChainRecord> = { phase: "deleted", newId: null, create: unsent, nextNumber: 1 };

interface Over {
	/** The id of the repo at the name; null when there is none. */
	live?: number | null;
	dispatch?: unknown[];
	grant?: { step: "delete" | "npm_ack"; status?: string; id?: number; revoked?: string; expiresAt?: string };
}

const UNTIL = "2026-12-24T02:00:00.000Z";

/** The summary of a further session's reserve for a chain like `of`. */
async function reserve(of: Partial<ChainRecord>, budgets: Record<string, number>, over: Over = {}): Promise<string[]> {
	const state = scrubFixture([chain(of)]);
	if (over.grant)
		state.grants = [
			{
				grantId: "g1",
				step: over.grant.step,
				scrubId: "scrub-1",
				session: "sess-1",
				connectionId: "c9",
				tokenHash: state.scrubs["scrub-1"]!.tokenHash,
				createdAt: iso(T0),
				expiresAt: over.grant.expiresAt ?? UNTIL,
				agent: "repo",
				...(over.grant.revoked ? { revoked: over.grant.revoked } : {}),
				items: [{ id: over.grant.id ?? 11, name: REPO, status: over.grant.status ?? "ready", destructionSet: NOTHING }]
			} as never
		];
	const live = over.live === undefined ? 11 : over.live;
	const identity = vi.fn(async () => (live === null ? undefined : { id: live, fullName: REPO }));
	const h = restoreHarness(state, { identity, destructionSet: vi.fn(async () => NOTHING) } as never, over.dispatch ?? []);
	Object.assign(h.service, { repoIds: () => ({ holdingId: 22, protectedIds: new Set<number>() }) });
	const out = (await h.call({
		action: "reserve",
		kind: "open",
		owner: "example-org",
		repo: "repo",
		scrubId: "scrub-1",
		session: "sess-1",
		budgets,
		continuation: true
	})) as { summary: string[] };
	return out.summary;
}

/** The lines under the first three, which name the call, say what matters and ask for the code. */
const under = (summary: string[]): string[] => summary.slice(3);

const HELD_NONE = "Holding: none of its issues.";
const NEEDS_CODE = "Deletes: nothing without a separate code. Deleting the repo needs its own.";
const POINT = "The first issue this session moves out is the point of no return: abort brings issues back under new numbers.";
const ORIGINALS = "rebuilt originals in the holding repo, each archived first";

type Example = [string, Partial<ChainRecord>, Record<string, number>, Over, string, string, string[]];

const EXAMPLES: Example[] = [
	[
		"open, the snapshot missing",
		{ ...before, phase: "open", snapshot: null },
		{ snapshot: 1, transfersOut: 40, abortTransfers: 40 },
		{},
		"open",
		`Nothing has been moved or deleted. ${POINT}`,
		[
			"Now: read the repo's settings again.",
			"Later: move up to 40 issues to the holding repo; bring up to 40 back with abort.",
			NEEDS_CODE,
			"Workflows: none.",
			"Repo: the original (id 11) was found. Holding: 0 of its issues."
		]
	],
	[
		"snapshotted, nothing moved",
		{ ...before, phase: "snapshotted" },
		{ snapshot: 1, holdingMeta: 1, transfersOut: 40, abortTransfers: 40, create: 2, transfersBack: 40, rebuilds: 10, holdingDeletes: 10 },
		{},
		"snapshotted",
		`Nothing has been moved or deleted. ${POINT}`,
		[
			"Now: move up to 40 issues to the holding repo; copy labels there (1 time); read the settings again (1 time); bring up to 40 back with abort.",
			"Later, after a separate code deletes the repo: recreate it; move up to 40 issues back; rebuild up to 10.",
			`Deletes: nothing without a separate code. After it: up to 10 ${ORIGINALS}.`,
			"Workflows: none.",
			"Repo: the original (id 11) was found. Holding: 0 of its issues."
		]
	],
	[
		"snapshotted, partly moved",
		{ ...before, phase: "snapshotted", movedOut: moved(12) },
		{ transfersOut: 40, abortTransfers: 40, create: 2, transfersBack: 40 },
		{},
		"snapshotted",
		"12 issues are in the holding repo, and more may still be in the original. Nothing has been deleted. Abort would bring them back under new numbers.",
		[
			"Now: move up to 40 more issues out; bring up to 40 back with abort.",
			"Later, after a separate code deletes the repo: recreate it; move up to 40 issues back.",
			NEEDS_CODE,
			"Workflows: none.",
			"Repo: the original (id 11) was found. Holding: 12 of its issues."
		]
	],
	[
		"moved-out",
		{ ...before, phase: "moved-out", movedOut: moved(39) },
		{ abortTransfers: 40, create: 2, transfersBack: 40, rebuilds: 10, holdingDeletes: 10 },
		{},
		"moved-out",
		"The original's issues are in the holding repo and the original still exists. Abort would bring them back under new numbers.",
		[
			"Now: bring up to 40 issues back with abort.",
			"Later, after a separate code deletes the repo: recreate it; move up to 40 issues back; rebuild up to 10.",
			`Deletes: nothing without a separate code. After it: up to 10 ${ORIGINALS}.`,
			"Workflows: none.",
			"Repo: the original (id 11) was found. Holding: 39 of its issues."
		]
	],
	[
		"moved-out, a batch approval covering the delete",
		{ ...before, phase: "moved-out", movedOut: moved(40) },
		{ abortTransfers: 40, create: 2, transfersBack: 40, rebuilds: 10, holdingDeletes: 10 },
		{ grant: { step: "delete" } },
		"moved-out",
		`This session can delete ${REPO} with no further code: a batch approval given earlier covers it until Dec 23, 2026, 6:00:00 PM PST.`,
		[
			"Now: delete the repo; bring up to 40 issues back with abort.",
			"Later: recreate the repo; move up to 40 issues back; rebuild up to 10.",
			`Deletes: the original repo (id 11), with no further code; then up to 10 ${ORIGINALS}.`,
			"Workflows: none.",
			"Repo: the original (id 11) was found. Holding: 40 of its issues."
		]
	],
	[
		"deleted",
		{ ...deletedState, movedOut: moved(38) },
		{
			create: 2,
			transfersBack: 40,
			rebuilds: 10,
			placeholders: 5,
			placeholderDeletes: 5,
			holdingDeletes: 10,
			settings: 5,
			dispatches: 2
		},
		{ live: null, dispatch: [ONBOARD] },
		"deleted",
		"The original repo is deleted. This session recreates it and can go on to delete issues in the holding repo.",
		[
			`Now: recreate ${REPO}.`,
			"Later: move up to 40 issues back; rebuild up to 10; create up to 5 placeholders; restore settings and switch Actions on, which can start workflows.",
			`Deletes: up to 10 ${ORIGINALS}; up to 5 placeholders in the new repo.`,
			"Workflows: org-onboarding.yml in example-org/tools, up to 2 runs.",
			"Repo: none is at the name yet. Holding: 38 of its issues."
		]
	],
	[
		"deleted, the recreate not confirmed",
		{ ...deletedState, create: { attempted: iso(T0), confirmed: null }, movedOut: moved(38) },
		{ create: 2, transfersBack: 40, rebuilds: 10, holdingDeletes: 10 },
		{ live: 42 },
		"deleted",
		"The original repo is deleted. A recreate was sent and its result isn't known yet.",
		[
			"Now: only the recreate, which first checks whether it already worked.",
			"Later, once it is confirmed: move up to 40 issues back; rebuild up to 10.",
			`Deletes: up to 10 ${ORIGINALS}.`,
			"Workflows: none.",
			"Repo: a repo (id 42) is at the name; whether it is the recreated one is not proven. Holding: 38 of its issues."
		]
	],
	[
		"created",
		{ phase: "created", nextNumber: 1, movedOut: moved(21, 3) },
		{
			transfersBack: 30,
			rebuilds: 10,
			rebuildComments: 60,
			placeholders: 5,
			placeholderDeletes: 5,
			holdingDeletes: 10,
			settings: 5,
			secretAccess: 1,
			dispatches: 2
		},
		{ live: 42, dispatch: BOTH },
		"created",
		"The original repo is deleted. This session moves its issues back and can delete rebuilt originals from the holding repo.",
		[
			"Now: move up to 30 issues back; rebuild up to 10 with up to 60 comments; create up to 5 placeholders; restore labels and milestones.",
			"Later: restore settings and switch Actions on, which can start workflows; give the repo its org secrets back.",
			`Deletes: up to 10 ${ORIGINALS}; up to 5 placeholders in the new repo.`,
			`Workflows: org-onboarding.yml in example-org/tools; sync-release-notes.yml in ${REPO}. Up to 2 runs in all.`,
			"Repo: the recreated repo (id 42) was found. Holding: 21 of its issues, 3 of them already rebuilt."
		]
	],
	[
		"walked",
		{ offset: 1, movedOut: moved(3, 3), restoreFailures: { teams: [{ item: "infra", status: 404 }] } },
		{ settings: 5, secretAccess: 1, edits: 10, holdingDeletes: 3, dispatches: 2 },
		{ live: 42, dispatch: BOTH },
		"walked",
		"Issues are back (numbers shifted by 1). This session restores settings and can delete the rebuilt originals still in holding.",
		[
			"Now: restore settings (up to 5 calls); give the repo its org secrets back; edit up to 10 issues; skip a setting that failed with 404 or 422.",
			"Later: switch Actions on, which can start workflows.",
			`Deletes: up to 3 ${ORIGINALS}.`,
			`Workflows: org-onboarding.yml in example-org/tools; sync-release-notes.yml in ${REPO}. Up to 2 runs in all.`,
			"Repo: the recreated repo (id 42) was found. Holding: 3 of its issues, all already rebuilt."
		]
	],
	[
		"restored",
		{
			phase: "restored",
			waivedItems: {
				teams: [
					{ item: "a", reason: "r" },
					{ item: "b", reason: "r" }
				]
			}
		},
		{ settings: 2, secretAccess: 1, dispatches: 1 },
		{ live: 42, dispatch: [NOTES] },
		"restored",
		"Settings are applied or skipped (2 skipped). This session can switch Actions on, which can start workflows.",
		[
			"Now: restore settings, Actions included (up to 2 calls); give the repo its org secrets back.",
			"Deletes: nothing.",
			`Workflows: sync-release-notes.yml in ${REPO}, up to 1 run, once Actions is on.`,
			`Repo: the recreated repo (id 42) was found. ${HELD_NONE}`
		]
	],
	[
		"actions-on",
		{
			phase: "actions-on",
			restoreKinds: { actions: ["actions"] },
			waivedItems: {
				teams: [
					{ item: "a", reason: "r" },
					{ item: "b", reason: "r" }
				]
			}
		},
		{ settings: 1, dispatches: 1 },
		{ live: 42, dispatch: [NOTES] },
		"actions-on",
		"Settings are done (2 skipped). This session can switch Actions on again, which can start workflows.",
		[
			"Now: restore settings again, Actions included (up to 1 call).",
			"Deletes: nothing.",
			`Workflows: sync-release-notes.yml in ${REPO}, up to 1 run.`,
			`Repo: the recreated repo (id 42) was found. ${HELD_NONE}`
		]
	],
	[
		"actions-on, Actions waived",
		{
			phase: "actions-on",
			waivedItems: {
				actions: [{ item: "actions", reason: "r" }],
				teams: [
					{ item: "a", reason: "r" },
					{ item: "b", reason: "r" }
				]
			}
		},
		{ settings: 1, dispatches: 1 },
		{ live: 42, dispatch: [NOTES] },
		"actions-on",
		"Settings are done (2 skipped, Actions left off by the broker). This session is for the last steps.",
		[
			"Now: restore settings again, without Actions (up to 1 call).",
			"Deletes: nothing.",
			`Workflows: sync-release-notes.yml in ${REPO}, up to 1 run. It needs Actions on, and the broker doesn't switch it on.`,
			`Repo: the recreated repo (id 42) was found. ${HELD_NONE}`
		]
	]
];

describe("a further session's approval text", () => {
	it.each(EXAMPLES)("%s", async (_name, of, budgets, over, phase, matter, lines) => {
		const summary = await reserve(of, budgets, over);
		expect(summary[0]).toMatch(
			new RegExp(
				`^SCRUB OPEN, further session: ${REPO} \\(original id 11\\), now at "${phase}" — reservation [0-9a-f]+ — session sess-1 \\(self-reported\\), connection c1$`
			)
		);
		expect(summary[1]).toBe(matter);
		expect(summary[2]).toMatch(
			/^Give ONE code from the gh-broker SCRUB authenticator entry, only in reply to this call, before .+, and only after reading the lines below\.$/
		);
		expect(under(summary)).toEqual(lines);
	});
});

/** What a line says when it offers the action. */
const SAID: Partial<Record<ActionName, RegExp>> = {
	settings_snapshot: /read the (repo's )?settings/,
	holding_labels: /copy labels/,
	issue_transfer_out: /move up to 9 (more issues out|issues to the holding repo)/,
	abort: /with abort/,
	repo_create: /recreate (it|the repo|example-org)/,
	issue_transfer_back: /move up to 9 issues back/,
	issue_rebuild: /rebuild up to 9 with/,
	comment_rebuild: /(with|rebuild) up to 9 comments/,
	placeholder_create: /create up to 9 placeholders/,
	placeholder_delete: /placeholders in the new repo/,
	relink: /relink up to 9/,
	settings_restore: /restore (settings|labels)|switch Actions on/,
	secret_access: /org secrets back/,
	issue_edit: /edit up to 9 issues/,
	restore_waive: /failed with 404 or 422/,
	holding_delete: /rebuilt originals/,
	dispatch: /Workflows: org|Workflows: sync/
};

const failed = { restoreFailures: { teams: [{ item: "infra", status: 404 }] } };
const PHASES: Array<[ChainPhase, Partial<ChainRecord>, number | null]> = [
	["open", { ...before, snapshot: null }, 11],
	["snapshotted", before, 11],
	["moved-out", { ...before, movedOut: moved(2) }, 11],
	["deleted", { ...deletedState, movedOut: moved(2) }, null],
	["created", { nextNumber: 1, movedOut: moved(2) }, 42],
	["walked", {}, 42],
	["restored", {}, 42],
	["actions-on", {}, 42]
];
const ALL = Object.fromEntries(Object.values(ACTIONS).flatMap((a) => (a.budget === null ? [] : [[a.budget, 9]])));

describe("a further session's lines against the action table", () => {
	it.each(PHASES)("%s: names each action that can still run, and no other", async (phase, of, live) => {
		const text = under(await reserve({ ...of, ...failed, phase }, ALL, { live, dispatch: BOTH }))
			.slice(0, -1)
			.join("\n");
		const ahead = PHASE_ORDER.slice(PHASE_ORDER.indexOf(phase));
		for (const [action, said] of Object.entries(SAID) as Array<[ActionName, RegExp]>)
			expect([action, said.test(text)]).toEqual([action, ahead.some((p) => phaseAllowed(action, p))]);
		expect(text).not.toMatch(/finish|compar|acknowledg/);
		const now = text.split("\n").find((l) => l.startsWith("Now: ")) ?? "";
		for (const [action, said] of Object.entries(SAID) as Array<[ActionName, RegExp]>)
			if (!["holding_delete", "placeholder_delete", "dispatch", "comment_rebuild"].includes(action))
				expect([action, said.test(now)]).toEqual([action, phaseAllowed(action, phase)]);
	});

	it.each<[string, Record<string, number>]>([
		["a walk budget with no recreate", { transfersBack: 9 }],
		["a holding delete with no recreate", { holdingDeletes: 9 }],
		["a settings budget with no way to the walk", { settings: 9 }]
	])("offers nothing that %s can't reach", async (_name, budgets) => {
		expect(under(await reserve({ ...before, phase: "moved-out", movedOut: moved(2) }, budgets))).toEqual([
			NEEDS_CODE,
			"Workflows: none.",
			"Repo: the original (id 11) was found. Holding: 2 of its issues."
		]);
	});

	it("names no settings past the walk when nothing in the session can finish it", async () => {
		const summary = await reserve({ phase: "created", nextNumber: 1, movedOut: moved(2) }, { settings: 1 }, { live: 42 });
		expect(under(summary).slice(0, -1)).toEqual(["Now: restore labels and milestones.", "Deletes: nothing.", "Workflows: none."]);
	});

	it("reads the phase the open leaves the chain in", async () => {
		const summary = await reserve({ snapshot: { ...chain().snapshot!, kinds: {} } }, { settings: 1 }, { live: 42 });
		expect(summary[0]).toContain('now at "restored"');
		expect(summary[1]).toMatch(/^Settings are applied or skipped/);
	});

	it("says a delete that was sent is not confirmed, and offers no abort", async () => {
		const summary = await reserve(
			{ ...before, phase: "moved-out", movedOut: moved(2), delete: { attempted: iso(T0), confirmed: null } },
			{ abortTransfers: 9 },
			{ live: null }
		);
		expect(summary[1]).toBe("The original's delete was sent and is not confirmed.");
		expect(under(summary).join(" ")).not.toContain("abort");
		expect(summary.at(-1)).toContain("none was found at the name. It is gone, or the scrub credential can't see it.");
	});

	it("says another repo at the name would be refused", async () => {
		const summary = await reserve({}, {}, { live: 99 });
		expect(summary.at(-1)).toContain("a different repo (id 99) is at the name, not the recreated one (id 42). The code would be refused.");
	});

	it("says there were no issues to move back", async () => {
		expect((await reserve({ movedOut: {} }, {}, { live: 42 }))[1]).toMatch(/^There were no issues to move back\./);
	});
});

describe("what a further session's text can't know", () => {
	it("says an issue whose transfer isn't confirmed is not confirmed", async () => {
		const movedOut = { ...moved(1), "pending:node-9": { originalNumber: 9, resolution: "in-holding" as const } };
		const summary = await reserve({ ...before, phase: "moved-out", movedOut }, {});
		expect(summary.at(-1)).toContain("Holding: 2 of its issues, 1 of them not confirmed.");
	});

	it("says the snapshot doesn't say whether Actions was on", async () => {
		const snapshot = { ...chain().snapshot!, kinds: { teams: [{ slug: "infra", permission: "push" }] } };
		const summary = await reserve({ snapshot }, { settings: 1 }, { live: 42 });
		expect(under(summary)).toContain("Later: switch Actions on if it was on (the snapshot doesn't say), which can start workflows.");
	});

	it("offers no switching on of Actions that were off", async () => {
		const snapshot = { ...chain().snapshot!, kinds: { ...chain().snapshot!.kinds, actions: { permissions: { enabled: false } } } };
		const summary = await reserve({ snapshot }, { settings: 1 }, { live: 42 });
		expect(under(summary)[0]).toBe("Now: restore settings (up to 1 call).");
		expect(summary.join(" ")).not.toContain("switch Actions on");
	});
});

describe("a batch approval in a further session's text", () => {
	const at: Partial<ChainRecord> = { ...before, phase: "moved-out", movedOut: moved(2) };

	it("names a covered npm acknowledgement", async () => {
		const summary = await reserve(at, { abortTransfers: 9 }, { grant: { step: "npm_ack" } });
		expect(under(summary)[0]).toBe("Now: bring up to 9 issues back with abort. The npm acknowledgement is covered too.");
	});

	it.each<[string, Over["grant"]]>([
		["has expired", { step: "delete", expiresAt: iso(T0 - 1000) }],
		["was revoked", { step: "delete", revoked: "revoke" }],
		["was drawn", { step: "delete", status: "drawn" }],
		["was dropped", { step: "delete", status: "dropped" }],
		["is for another repo", { step: "delete", id: 12 }]
	])("doesn't count one that %s", async (_name, grant) => {
		const summary = await reserve(at, {}, { grant });
		expect(summary[1]).toMatch(/^The original's issues are in the holding repo/);
		expect(under(summary)).toContain(NEEDS_CODE);
	});
});

describe("a further session's text stays short", () => {
	it("names three workflows and counts the rest, and no line runs long", async () => {
		const many = Array.from({ length: 30 }, (_, i) => ({ ...ONBOARD, workflow: `w${i}.yml` }));
		const summary = await reserve({ ...failed, nextNumber: 1, phase: "created", movedOut: moved(2) }, ALL, { live: 42, dispatch: many });
		expect(summary).toContain(
			"Workflows: w0.yml in example-org/tools; w1.yml in example-org/tools; w2.yml in example-org/tools; and 27 more. Up to 9 runs in all."
		);
		expect(summary.length).toBeLessThanOrEqual(8);
		for (const line of summary) expect(line.length).toBeLessThanOrEqual(500);
	});
});
