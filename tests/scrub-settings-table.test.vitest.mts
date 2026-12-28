/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settings-table.test.vitest.mts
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

/** How collaborators and teams are read, named, compared and written back. */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture, T0 } from "./helpers/scrub-restore-harness.mts";
import { restoreItemsOf } from "../src/scrub/service.ts";
import { readSnapshot } from "../src/core/verbs/scrub/snapshot.ts";
import type { ChainRecord, ChainSnapshot } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const onboarding = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) };

const COLLABORATORS = [
	{ login: "alice", role_name: "maintain" },
	{ login: "bob", role_name: "triage" }
];
const TEAMS = [
	{ slug: "infra", permission: "push" },
	{ slug: "docs", permission: "pull" }
];

const withKinds = (kinds: Record<string, unknown>): ChainSnapshot => ({
	...chain().snapshot!,
	kinds: { ...chain().snapshot!.kinds, ...kinds }
});

interface Setup {
	over?: Partial<ChainRecord>;
	collaborators?: unknown;
	teams?: unknown;
	/** What a write throws, by login or slug. */
	fails?: Record<string, Error>;
}

/** A harness whose log holds every pacer slot and every write, in order. */
function built({ over = {}, collaborators = COLLABORATORS, teams = TEAMS, fails = {} }: Setup = {}) {
	const log: string[] = [];
	const write = async (line: string, name: string): Promise<void> => {
		log.push(line);
		await Promise.resolve();
		log.push(`answered ${name}`);
		if (fails[name]) throw fails[name];
	};
	const gh: Partial<ScrubGithub> = {
		addCollaborator: vi.fn((fullName: string, login: string, permission: string) =>
			write(`collaborator ${fullName} ${login} ${permission}`, login)
		),
		addTeam: vi.fn((org: string, slug: string, owner: string, repo: string, permission: string) =>
			write(`team ${org} ${slug} ${owner}/${repo} ${permission}`, slug)
		)
	};
	const pacer = {
		acquires: 0,
		async acquire(): Promise<void> {
			pacer.acquires++;
			log.push("slot");
		}
	};
	const h = restoreHarness(scrubFixture([chain({ onboarding, snapshot: withKinds({ collaborators, teams }), ...over })]), gh, [], pacer);
	const restore = (...kinds: string[]) =>
		h.call(actionArgs({ action: "settings_restore", kinds })) as Promise<{
			restored: Record<string, string[]>;
			failed: Record<string, unknown[]>;
		}>;
	const stored = () => h.readState().scrubs["scrub-1"]!.chains[0]!;
	return { ...h, log, restore, stored };
}

/** One write as the log shows it. */
const sent = (line: string, name: string): string[] => ["slot", line, `answered ${name}`];
const ALICE = sent(`collaborator ${REPO} alice maintain`, "alice");
const BOB = sent(`collaborator ${REPO} bob triage`, "bob");
const INFRA = sent(`team example-org infra ${REPO} push`, "infra");
const DOCS = sent(`team example-org docs ${REPO} pull`, "docs");

const httpError = (status: number, message: string): Error =>
	Object.assign(new Error(message), { status, response: { status, headers: {} } });

describe("writing back", () => {
	it("goes by the call's kinds and the snapshot's rows, one slot before each write, one write at a time", async () => {
		const h = built();
		const out = await h.restore("teams", "collaborators");
		expect(h.log).toEqual([...INFRA, ...DOCS, ...ALICE, ...BOB]);
		expect(out.restored).toEqual({ teams: ["infra", "docs"], collaborators: ["alice", "bob"] });
		expect(out.failed).toEqual({ teams: [], collaborators: [] });
	});

	it("sends a restored item again when the kind is asked again", async () => {
		const h = built();
		await h.restore("teams");
		await h.restore("teams");
		expect(h.log).toEqual([...INFRA, ...DOCS, ...INFRA, ...DOCS]);
	});

	it("records a row without a usable role, with no slot and no write for it, and goes on", async () => {
		const h = built({
			collaborators: [{ login: "carol" }, { login: "dan", role_name: "" }, ...COLLABORATORS],
			teams: [{ slug: "odd", permission: "deploy-only" }, { slug: "none" }, ...TEAMS]
		});
		const out = await h.restore("collaborators", "teams");
		expect(h.log).toEqual([...ALICE, ...BOB, ...INFRA, ...DOCS]);
		expect(out.failed).toEqual({
			collaborators: [
				{ item: "carol", status: 0 },
				{ item: "dan", status: 0 }
			],
			teams: [
				{ item: "odd", status: 0 },
				{ item: "none", status: 0 }
			]
		});
		expect(h.manual()).toContain('the restore of collaborators "carol" failed without an HTTP status from GitHub');
		expect(h.manual()).toContain('the restore of teams "none" failed without an HTTP status from GitHub');
	});

	it("reads a team's role_name when the row has no permission", async () => {
		const h = built({ teams: [{ slug: "infra", role_name: "write" }] });
		await h.restore("teams");
		expect(h.log).toEqual(INFRA);
	});

	it("records every team when the chain's name is no owner/repo", async () => {
		const h = built({ over: { oldName: "repo" } });
		const out = await h.restore("teams");
		expect(h.log).toEqual([]);
		expect(out.failed.teams).toEqual([{ item: "teams", status: 0 }]);
	});

	it("records a failure with its item and writes the rest", async () => {
		const h = built({ fails: { alice: httpError(500, "no"), infra: httpError(500, "no") } });
		const out = await h.restore("collaborators", "teams");
		expect(h.log).toEqual([...ALICE, ...BOB, ...INFRA, ...DOCS]);
		expect(out.restored).toEqual({ collaborators: ["bob"], teams: ["docs"] });
		expect(out.failed).toEqual({ collaborators: [{ item: "alice", status: 500 }], teams: [{ item: "infra", status: 500 }] });
		expect(h.stored().restoreFailures.collaborators).toEqual([{ item: "alice", status: 500 }]);
	});

	it("stops at a rate limit and keeps what was written before it", async () => {
		const h = built({ fails: { bob: httpError(429, "slow down") } });
		await expect(h.restore("collaborators", "teams")).rejects.toThrow(
			"the restore failed (slow down) — nothing past the failure was written, and "
		);
		expect(h.log).toEqual([...ALICE, ...BOB]);
		expect(h.stored().restoreKinds).toEqual({ collaborators: ["alice"] });
		expect(h.stored().restoreFailures.collaborators ?? []).toEqual([]);
	});
});

describe("the names", () => {
	it.each([
		["collaborators", COLLABORATORS, ["alice", "bob"]],
		["teams", TEAMS, ["infra", "docs"]]
	])("%s: in the rows' order, none without the kind", (kind, rows, names) => {
		expect(restoreItemsOf(kind, rows)).toEqual(names);
		expect(restoreItemsOf(kind, undefined)).toEqual([]);
	});

	it.each([
		["collaborators", [{ role_name: "write" }]],
		["teams", [{ slug: "" }]]
	])("%s: a row without its name throws", (kind, rows) => {
		expect(() => restoreItemsOf(kind, rows)).toThrow(`the snapshot's ${kind} cannot be read — nothing is counted as restored`);
	});
});

describe("every entry of the table", () => {
	const TABLE = "../src/core/verbs/scrub/settings.ts";
	// Saved values for each entry: `good` has a row whose write is refused, `bad` can't be read.
	const samples: Record<string, { good: unknown; bad: unknown }> = {
		collaborators: { good: [...COLLABORATORS, { login: "carol" }], bad: [{ role_name: "write" }] },
		teams: { good: [...TEAMS, { slug: "none" }], bad: [{ permission: "push" }] }
	};

	it("writes the items it names, in that order, and a value that can't be read throws in both", async () => {
		const { SETTINGS } = await import(TABLE);
		expect(Object.keys(SETTINGS)).toEqual(Object.keys(samples));
		for (const [kind, { good, bad }] of Object.entries(samples)) {
			const entry = SETTINGS[kind];
			const unreadable = `the snapshot's ${kind} cannot be read`;
			expect(() => entry.items(bad), kind).toThrow(unreadable);
			if (!entry.write) continue;
			const written = entry.write({ fullName: REPO }, good).map((write: { item: string }) => write.item);
			expect(written, kind).toEqual(entry.items(good));
			expect(() => entry.write({ fullName: REPO }, bad), kind).toThrow(unreadable);
		}
	});
});

describe("settings_diff", () => {
	const diffOf = async (live: Record<string, unknown>, saved: Record<string, unknown> = {}) => {
		const snapshot = withKinds({ collaborators: COLLABORATORS, teams: TEAMS, ...saved });
		const h = restoreHarness(scrubFixture([chain({ phase: "restored", onboarding, snapshot })]), {
			readSnapshot: vi.fn(async () => ({ ...snapshot, kinds: { ...snapshot.kinds, ...live } }))
		});
		const out = (await h.call(actionArgs({ action: "settings_diff" }))) as { diff: Record<string, string> };
		return { collaborators: out.diff.collaborators, teams: out.diff.teams };
	};

	it("takes no notice of order or of other fields", async () => {
		const live = {
			collaborators: [...COLLABORATORS].reverse().map((c, id) => ({ ...c, id, permission: "x" })),
			teams: [...TEAMS].reverse().map((t, id) => ({ ...t, id, role_name: "x" }))
		};
		expect(await diffOf(live)).toEqual({ collaborators: "match", teams: "match" });
	});

	it("does not take something that is no list for an empty one", async () => {
		const none = { collaborators: [], teams: [] };
		expect(await diffOf({ collaborators: {}, teams: null }, none)).toEqual({ collaborators: "mismatch", teams: "mismatch" });
	});

	it("sees a team's other right where the rows give it as role_name", async () => {
		const teams = [{ slug: "infra", role_name: "write" }];
		expect((await diffOf({ teams: [{ slug: "infra", role_name: "admin" }] }, { teams })).teams).toBe("mismatch");
	});

	it.each<[string, unknown[], unknown[]]>([
		["another role", [COLLABORATORS[0], { login: "bob", role_name: "admin" }], [TEAMS[0], { slug: "docs", permission: "admin" }]],
		["a name added", [...COLLABORATORS, { login: "eve", role_name: "triage" }], [...TEAMS, { slug: "eve", permission: "pull" }]],
		["a name gone", [COLLABORATORS[0]], [TEAMS[0]]]
	])("sees %s", async (_name, collaborators, teams) => {
		expect(await diffOf({ collaborators })).toEqual({ collaborators: "mismatch", teams: "match" });
		expect(await diffOf({ teams })).toEqual({ collaborators: "match", teams: "mismatch" });
	});
});

describe("reading", () => {
	it("asks for the lists in one order, the direct collaborators only", async () => {
		const asked: unknown[] = [];
		const answers: Record<string, unknown> = {
			"GET /repos/{owner}/{repo}": { owner: { type: "User" }, security_and_analysis: null },
			"GET /repos/{owner}/{repo}/properties/values": [],
			"GET /repos/{owner}/{repo}/actions/variables": { total_count: 0, variables: [] },
			"GET /repos/{owner}/{repo}/environments": { total_count: 0, environments: [] },
			"GET /repos/{owner}/{repo}/actions/permissions": { enabled: false },
			"POST /graphql": { data: { repository: { pinnedIssues: { nodes: [] } } } }
		};
		const request = async (route: string, params: Record<string, unknown>) => {
			asked.push([route.replace("GET /repos/{owner}/{repo}", ""), params.affiliation ?? null]);
			if (route.endsWith("/teams")) return { data: [{ slug: "infra", permission: "push" }] };
			if (route.endsWith("/collaborators")) return { data: [{ login: "alice", role_name: "write" }] };
			return { data: answers[route] ?? [] };
		};
		const read = await readSnapshot({ request } as never, "example-org", "repo", 11, { light: true });
		expect(asked.slice(0, 6)).toEqual([
			["", null],
			["/labels", null],
			["/milestones", null],
			["/hooks", null],
			["/collaborators", "direct"],
			["/teams", null]
		]);
		expect(read.kinds.collaborators).toEqual([{ login: "alice", role_name: "write" }]);
		expect(read.kinds.teams).toEqual([{ slug: "infra", permission: "push" }]);
	});
});
