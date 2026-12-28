/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-approval-said.test.vitest.mts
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

/** What an approval's text said is saved with it, worked out again before its code counts, and compared. */

import { writeFileSync, readFileSync } from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { cleanHarnessDirs, chainFixture, grantFixture, harness, iso, READ_SET, T0 } from "./scrub-batch-harness.mjs";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { unsaid } from "../src/scrub/approval.ts";
import { covers } from "../src/scrub/compare.ts";
import { furtherSessionText } from "../src/scrub/session-text.ts";
import type { ChainRecord, Said } from "../src/scrub/types.ts";
import { NO_SETTINGS } from "./helpers/scrub-settings.mts";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const REPO = "example-org/repo";
const PKG = "@example/pkg";
const DELETED = { delete: { attempted: iso(T0), confirmed: iso(T0) }, create: { attempted: iso(T0), confirmed: iso(T0) }, newId: 42 };
type H = ReturnType<typeof harness>;
type Kind = "open" | "further" | "delete" | "npm_ack";

const identities = (h: H, over: Record<string, Record<string, unknown> | undefined> = {}) => {
	const all: Record<string, Record<string, unknown> | undefined> = {
		[REPO]: { id: 11, fullName: REPO, private: true },
		"example-org/clean": { id: 12, fullName: "example-org/clean", private: true },
		...over
	};
	vi.mocked(h.github.identity).mockImplementation(async (name: string) => all[name] as never);
	// What a public repo's opening reads and sends.
	Object.assign(h.github, {
		readProtection: vi.fn(async () => ({ value: [] })),
		mayChangeVisibility: vi.fn(async () => true),
		makePrivate: vi.fn(async () => {})
	});
};
const pullStates = (h: H, live: Record<string, string>) => {
	const set = READ_SET({ pullRequests: Object.keys(live).length });
	vi.mocked(h.github.destructionSet).mockResolvedValue(set as never);
	Object.assign(h.github, { pullStates: vi.fn(async () => live) });
};
const npm = (h: H, provenance: boolean) =>
	vi.mocked(h.github.npmProvenance).mockResolvedValue({ provenance, packages: provenance ? [PKG] : [] });

/** Rewrites the saved state. */
const edit = (h: H, change: (state: any) => void) => {
	const state: any = structuredClone(h.readState());
	change(state);
	writeScrubFile(h.statePath, state, OWNER);
};
const chainOf = (state: any) => state.scrubs["scrub-1"].chains[0];
const snapshotWith = (environments: string[]) => ({
	takenAt: iso(T0),
	format: 1,
	kinds: {
		labels: [],
		meta: { private: false },
		environments: environments.map((name) => ({ name, detail: { protection_rules: [{ type: "wait_timer", wait_timer: 5 }] } }))
	},
	issueState: {},
	settings: NO_SETTINGS,
	// The repo reads as private and was public: what the switch changed has been read, and it changed nothing.
	switched: { at: iso(T0), settings: {} },
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
});

const SINGLE: Record<Kind, Record<string, unknown>> = {
	open: { kind: "open", scrubId: "scrub-1", budgets: { transfersOut: 10 } },
	further: { kind: "open", scrubId: "scrub-1", budgets: { transfersOut: 10 }, continuation: true },
	delete: { kind: "delete" },
	npm_ack: { kind: "npm_ack", packages: [PKG] }
};

async function single(
	kind: Kind,
	setup: (h: H) => void = () => {},
	chain: Record<string, unknown> = {},
	grants: Array<Record<string, unknown>> = [],
	args: Record<string, unknown> = {}
) {
	const h = harness({ chains: kind === "open" ? [] : [chainFixture(chain)], grants });
	identities(h);
	if (kind === "npm_ack") npm(h, true);
	setup(h);
	await h.call({ action: "reserve", owner: "example-org", repo: "repo", ...ARGS, ...SINGLE[kind], ...args });
	const action = kind === "delete" ? "repo_delete" : kind === "npm_ack" ? "npm_ack" : "session_open";
	const consume = () => h.call({ action, reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
	return { h, consume, said: () => h.readState().reservation!.said };
}

/** The call is refused with `words` and nothing was checked; the reservation stays, as it couldn't be compared. */
async function keeps(h: H, consume: () => Promise<unknown>, words: string) {
	await expect(consume()).rejects.toThrow(words);
	expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	expect(h.readState().reservation).not.toBeNull();
}

/** The call is refused with `words`, nothing was checked and the reservation is gone. */
async function voids(h: H, consume: () => Promise<unknown>, words: string) {
	await expect(consume()).rejects.toThrow(words);
	expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	expect(h.readState().reservation).toBeNull();
}

describe("what a reserve saves", () => {
	it.each<[Kind, string[]]>([
		["open", ["abort"]],
		["further", ["abort", "stands"]],
		["delete", ["list", "locks", "npm", "pulls", "waits"]]
	])("%s: every fact of its kind, empty ones too", async (kind, facts) => {
		const { said } = await single(kind);
		expect(Object.keys(said()!).sort()).toEqual(facts);
	});

	it.each<[string, string[]]>([
		["open", ["abort"]],
		["delete", ["list", "locks", "npm", "pulls", "waits"]]
	])("batch %s: on each item, and not in the result", async (step, facts) => {
		const h = harness({ chains: step === "open" ? [] : [chainFixture()] });
		identities(h);
		const out: any = await h.call({
			action: "reserve",
			kind: "batch",
			step,
			scrubId: "scrub-1",
			items: [{ owner: "example-org", repo: "repo" }],
			...ARGS
		});
		const reservation: any = h.readState().reservation;
		expect(Object.keys(reservation.items[0].said).sort()).toEqual(facts);
		expect(out.detail.items[0]).not.toHaveProperty("said");
	});
});

describe("covered or not", () => {
	it.each<[string, unknown, unknown, string]>([
		["a number less", 2, 1, "yes"],
		["a number the same", 2, 2, "yes"],
		["a number more", 2, 3, "no"],
		["a flag gone off", true, false, "yes"],
		["a flag come on", false, true, "no"],
		["a list with less", ["a", "b"], ["a"], "yes"],
		["a list with a new member", ["a"], ["a", "b"], "no"],
		["a record with less", { x: 2, y: ["a"] }, { x: 1, y: [] }, "yes"],
		["a record with more in one entry", { x: 2, y: 1 }, { x: 1, y: 2 }, "no"],
		["a record with a new entry that holds nothing", {}, { x: 0 }, "yes"],
		["a record with a new entry", {}, { x: 1 }, "no"],
		["a number not known", 2, null, "unread"],
		["a record with an entry not known", { x: 1, y: 1 }, { x: 1, y: undefined }, "unread"],
		["a list not known", ["a"], undefined, "unread"]
	])("%s: %j against %j", (_name, approved, now, answer) => {
		expect(covers(approved, now)).toBe(answer);
	});

	it("compares the facts that were saved, and says which one can't be worked out", () => {
		const approved = { kind: "delete" as const, facts: { said: { waits: [] } } };
		expect(unsaid(approved, { waits: [], locks: [4] })).toBeUndefined();
		expect(unsaid(approved, {})).toMatchObject({
			keeps: true,
			text: expect.stringContaining("The snapshot's environments can't be read, so the approval can't be compared.")
		});
	});
});

describe("a first open", () => {
	const repo = (over: Record<string, unknown>) => ({ [REPO]: { id: 11, fullName: REPO, ...over } });
	const open = (at: Record<string, unknown>) => single("open", (h) => identities(h, repo(at)));

	it.each<[string, Record<string, unknown>, Record<string, unknown>, string]>([
		["private, now public", { private: true }, { private: false }, "the approval didn't say what making it private costs"],
		["public, now a public fork", { private: false }, { private: false, fork: true }, "GitHub can't make a public fork private"]
	])("is void when %s", async (_name, before, after, words) => {
		const { h, consume } = await open(before);
		identities(h, repo(after));
		await voids(h, consume, words);
		expect(h.readState().scrubs["scrub-1"]!.chains).toEqual([]);
	});

	it("goes through when a public repo was made private", async () => {
		const { h, consume } = await open({ private: false });
		identities(h, repo({ private: true }));
		await consume();
		expect(h.readState().scrubs["scrub-1"]!.chains).toHaveLength(1);
	});
});

describe("a further session", () => {
	it.each<[string, (state: any) => void]>([
		["an issue was moved out", (s) => (chainOf(s).movedOut["node-2"] = { originalNumber: 2, resolution: "in-holding" })],
		["an issue went back", (s) => (chainOf(s).movedOut["node-1"].resolution = "returned")],
		["the delete was sent", (s) => (chainOf(s).delete.attempted = iso(T0))],
		["a batch approval covers the delete now", (s) => s.grants.push(grantFixture())]
	])("is void when %s", async (_name, change) => {
		const { h, consume } = await single("further");
		edit(h, change);
		await voids(h, consume, "The scrub has moved on since the approval was asked for");
	});

	it("says how many more issues are in the holding repo", async () => {
		const { h, consume } = await single("further");
		edit(h, (s) => {
			for (const n of [2, 3, 4]) chainOf(s).movedOut[`node-${n}`] = { originalNumber: n, resolution: "in-holding" };
		});
		await voids(h, consume, "with more issues in the holding repo: 3. If a session is running, let it stop first, then reserve again.");
	});

	it("goes through when the batch approval that covered the delete has ended", async () => {
		const { h, consume } = await single("further", () => {}, {}, [grantFixture()]);
		edit(h, (s) => (s.grants[0].revoked = "revoke"));
		await consume();
		expect(chainOf(h.readState()).sessions).toHaveLength(2);
	});

	// Every state the text tells apart is told apart by the facts too.
	it("has other facts wherever its text differs in more than the phase's name", () => {
		const chain = (over: Record<string, unknown>) => chainFixture(over) as unknown as ChainRecord;
		const held = (n: number, resolution = "in-holding") =>
			Object.fromEntries(Array.from({ length: n }, (_, i) => [`node-${i + 1}`, { originalNumber: i + 1, resolution }]));
		const base = { budgets: { transfersOut: 9, holdingDeletes: 9, placeholderDeletes: 9 }, liveId: 11 as number | undefined };
		const variants: Array<[Record<string, unknown>, Record<string, unknown>]> = [
			[{}, {}],
			[{ movedOut: held(2) }, {}],
			[{ movedOut: held(1, "returned") }, {}],
			[{ movedOut: held(1, "rebuilt-pending") }, {}],
			[{ delete: { attempted: iso(T0), confirmed: null } }, {}],
			[{ phase: "deleted", delete: { attempted: iso(T0), confirmed: iso(T0) } }, { liveId: undefined }],
			[{}, { liveId: 42 }],
			[{}, { unproven: true }],
			[{}, { covered: { delete: iso(T0 + 86_400_000), npmAck: undefined } }],
			[{}, { covered: { delete: undefined, npmAck: iso(T0 + 86_400_000) } }],
			[{ offset: 2 }, {}],
			[{ lost: [{ originalNumber: 3 }] }, {}],
			[{}, { waived: true }],
			[{}, { budgets: { transfersOut: 9 } }]
		];
		const made = variants.map(([over, input]) => {
			const of = chain(over);
			const out = furtherSessionText({
				chain: of,
				...base,
				unproven: false,
				covered: { delete: undefined, npmAck: undefined },
				dispatch: [],
				skippable: [],
				waived: false,
				note: "",
				...input
			} as never);
			const text = JSON.stringify([out.matter, out.rest, out.workflows]).replaceAll(of.phase, "PHASE");
			return { text, stands: JSON.stringify(out.stands) };
		});
		for (const a of made) for (const b of made) if (a.text !== b.text) expect(a.stands, a.text + b.text).not.toBe(b.stands);
	});

	it.each<[string, Record<string, unknown>, Record<string, unknown>, string, string]>([
		["the covered delete once", {}, { covered: { delete: iso(T0 + 86_400_000) } }, "delete the original", "repo_delete"],
		[
			"comments that are named with their issues",
			{ phase: "created", ...DELETED },
			{ liveId: 42 },
			"comment_rebuild",
			"delete the original"
		]
	])("counts %s", (_name, over, input, there, absent) => {
		const { stands } = furtherSessionText({
			chain: chainFixture(over),
			budgets: { transfersOut: 9, rebuilds: 9, rebuildComments: 9 },
			liveId: 11,
			unproven: false,
			covered: {},
			dispatch: [],
			skippable: [],
			waived: false,
			note: "",
			...input
		} as never);
		expect(stands.can).toContain(there);
		expect(stands.can).not.toContain(absent);
	});

	// The same within each later phase. Named exception: a setting that failed is skipped in "failed" words, else in "fails" words.
	it.each(["created", "walked", "restored", "actions-on"])("has other facts wherever its text differs, in %s", (phase) => {
		const chain = (over: Record<string, unknown>) => chainFixture({ phase, ...DELETED, ...over }) as unknown as ChainRecord;
		const budgets = { transfersBack: 9, settings: 9, holdingDeletes: 9, placeholderDeletes: 9, dispatches: 9 };
		const variants: Array<[Record<string, unknown>, Record<string, unknown>]> = [
			[{}, {}],
			[{ movedOut: {} }, {}],
			[{ offset: 2 }, {}],
			[{ lost: [{ originalNumber: 3 }] }, {}],
			[{}, { waived: true }],
			[{}, { unproven: true }],
			[{}, { liveId: 77 }],
			[{}, { budgets: { transfersBack: 9 } }],
			[{}, { dispatch: [{ repo: "<session>", workflow: "ci.yml", phase }] }],
			[{}, { skippable: true }]
		];
		const made = variants.map(([over, input]) => {
			const out = furtherSessionText({
				chain: chain(over),
				budgets,
				liveId: 42,
				unproven: false,
				covered: { delete: undefined, npmAck: undefined },
				dispatch: [],
				skippable: [],
				waived: false,
				note: "",
				...input
			} as never);
			const text = JSON.stringify([out.matter, out.rest, out.workflows]).replaceAll("that failed with", "that fails with");
			return { text, stands: JSON.stringify(out.stands) };
		});
		for (const a of made) for (const b of made) if (a.text !== b.text) expect(a.stands, a.text + b.text).not.toBe(b.stands);
	});

	const moveOn = async (chain: Record<string, unknown>, to: Record<string, unknown>, grants: Array<Record<string, unknown>> = []) => {
		const { h, consume } = await single("further", () => {}, chain, grants);
		edit(h, (s) => Object.assign(chainOf(s), to));
		await consume();
		expect(chainOf(h.readState()).sessions).toHaveLength(2);
	};

	it("goes through when only the snapshot was taken since", async () => {
		await moveOn({ phase: "open", snapshot: null, movedOut: {} }, { phase: "snapshotted", snapshot: snapshotWith([]) });
	});

	it("goes through when what was said to run later runs now", async () => {
		await moveOn({ phase: "snapshotted", movedOut: {} }, { phase: "moved-out" }, [grantFixture()]);
	});

	it("goes through when the walk ended and the comments were named with the issues", async () => {
		const past = {
			phase: "created",
			newId: 42,
			delete: { attempted: iso(T0), confirmed: iso(T0) },
			create: { attempted: iso(T0), confirmed: iso(T0) }
		};
		const at = (h: H) => identities(h, { [REPO]: { id: 42, fullName: REPO, private: true } });
		const { h, consume } = await single("further", at, past, [], { budgets: { rebuilds: 3, rebuildComments: 5 } });
		edit(h, (s) => (chainOf(s).phase = "walked"));
		await consume();
		expect(chainOf(h.readState()).sessions).toHaveLength(2);
	});

	it("is void when another repo is at the name, while a recreate isn't proven", async () => {
		const unproven = {
			phase: "deleted",
			delete: { attempted: iso(T0), confirmed: iso(T0) },
			create: { attempted: iso(T0), confirmed: null }
		};
		const at = (id: number) => ({ [REPO]: { id, fullName: REPO, private: true } });
		const { h, consume } = await single("further", (h) => identities(h, at(77)), unproven);
		identities(h, at(99));
		await voids(h, consume, "The scrub has moved on since the approval was asked for. If a session is running, let it stop first");
	});

	it("past the delete says nothing about a public repo, so one made public since goes through", async () => {
		const past = {
			phase: "created",
			newId: 42,
			delete: { attempted: iso(T0), confirmed: iso(T0) },
			create: { attempted: iso(T0), confirmed: iso(T0) }
		};
		const at = (isPrivate: boolean) => ({ [REPO]: { id: 42, fullName: REPO, private: isPrivate } });
		const { h, consume, said } = await single("further", (h) => identities(h, at(true)), past);
		expect(said()).not.toHaveProperty("abort");
		identities(h, at(false));
		await consume();
		expect(chainOf(h.readState()).sessions).toHaveLength(2);
	});
});

describe("a delete", () => {
	const acked = { npmAck: { acknowledgedAt: iso(T0), packages: [PKG] } };

	it("is void when a pull request was opened", async () => {
		const { h, consume } = await single(
			"delete",
			(h) => pullStates(h, { "9": "closed" }),
			{
				snapshot: { ...snapshotWith([]), pulls: { "9": "closed" } }
			},
			[],
			{ pulls: { saved: 1 } }
		);
		pullStates(h, { "9": "open" });
		await voids(h, consume, "The approval didn't say these open pull requests: 9.");
	});

	it("goes through when the open pull request was closed", async () => {
		const { h, consume } = await single(
			"delete",
			(h) => pullStates(h, { "9": "open" }),
			{
				snapshot: { ...snapshotWith([]), pulls: { "9": "open" } }
			},
			[],
			{ pulls: { saved: 1 } }
		);
		pullStates(h, { "9": "merged" });
		await consume();
		expect(chainOf(h.readState()).delete.confirmed).not.toBeNull();
	});

	it("is void when the package got provenance that the ack covers", async () => {
		const { h, consume } = await single("delete", () => {}, acked);
		npm(h, true);
		await voids(h, consume, "The approval didn't say that the root package has npm provenance.");
	});

	it("is void when an environment waits now", async () => {
		const { h, consume } = await single("delete", () => {}, { snapshot: snapshotWith([]) });
		edit(h, (s) => (chainOf(s).snapshot = snapshotWith(["production"])));
		await voids(h, consume, "The approval didn't say that these environments wait: production.");
	});

	it("is kept when the environments could be read at the reserve and can't be now", async () => {
		const { h, consume } = await single("delete", () => {}, { snapshot: snapshotWith([]) });
		edit(h, (s) => (chainOf(s).snapshot.kinds.environments = { unreadable: true }));
		await keeps(h, consume, "The snapshot's environments can't be read, so the approval can't be compared.");
	});

	const withEnvironments = (environments: unknown) => {
		const snapshot = snapshotWith([]);
		return { ...snapshot, kinds: { ...snapshot.kinds, environments } };
	};

	it.each<[string, unknown, string]>([
		["the list", { unreadable: true }, "the snapshot's environments can't be read."],
		[
			"one environment's rules",
			[{ name: "production", detail: { protection_rules: {} } }],
			"the snapshot's environment \"production\" protection can't be read."
		]
	])("isn't reserved while %s can't be read", async (_what, environments, why) => {
		const snapshot = withEnvironments(environments);
		await expect(single("delete", () => {}, { snapshot })).rejects.toThrow(
			`${why} Take settings_snapshot again, then reserve again. Nothing was reserved.`
		);
		const h = harness({ chains: [chainFixture({ snapshot })] });
		identities(h);
		const items = [{ owner: "example-org", repo: "repo" }];
		await expect(h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items, ...ARGS })).rejects.toThrow(
			`item 1: example-org/repo: ${why}`
		);
		expect(h.readState().reservation).toBeNull();
	});

	it("names the way out instead of a new snapshot once a delete was sent", async () => {
		const chain = { snapshot: withEnvironments({ unreadable: true }), delete: { attempted: iso(T0), confirmed: null } };
		await expect(single("delete", () => {}, chain)).rejects.toThrow("To go on, retire the chain: sudo gh-broker scrub retire ");
	});

	it("is void when an issue to be locked again turns up while the reads run", async () => {
		const { h, consume } = await single("delete");
		vi.mocked(h.github.npmProvenance).mockImplementation(async () => {
			edit(h, (s) => (chainOf(s).unlocked = { "4": { reason: null } }));
			return { provenance: false, packages: [] };
		});
		await voids(h, consume, "these issues are locked again: #4.");
	});

	it("is void when an issue is to be locked again", async () => {
		const { h, consume } = await single("delete");
		edit(h, (s) => (chainOf(s).unlocked = { "4": { reason: null } }));
		await voids(h, consume, "The approval didn't say that these issues are locked again: #4.");
	});

	it("goes through with an environment and a lock fewer", async () => {
		const { h, consume } = await single("delete", () => {}, {
			snapshot: snapshotWith(["production"]),
			unlocked: { "4": { reason: null } }
		});
		edit(h, (s) => {
			chainOf(s).snapshot = snapshotWith([]);
			delete chainOf(s).unlocked;
		});
		await consume();
		expect(chainOf(h.readState()).delete.confirmed).not.toBeNull();
	});

	it("that has landed is confirmed whatever npm answers now", async () => {
		const { h, consume } = await single("delete", () => {}, { delete: { attempted: iso(T0), confirmed: null } });
		// There at the first look, gone at the crash check's.
		vi.mocked(h.github.identity)
			.mockResolvedValueOnce({ id: 11, fullName: REPO, private: true } as never)
			.mockResolvedValue(undefined);
		vi.mocked(h.github.ownerRepoList).mockResolvedValue([]);
		npm(h, true);
		await expect(consume()).rejects.toThrow("the crash recovery confirmed it");
		expect(chainOf(h.readState()).delete.confirmed).not.toBeNull();
	});
});

describe("an ack on its own", () => {
	it.each<[string, Record<string, unknown> | undefined, string]>([
		["another id", { id: 99, fullName: REPO }, "is id 99, not the reserved id 11"],
		["another name", { id: 11, fullName: "example-org/renamed" }, "redirects to example-org/renamed"],
		["no repo", undefined, "is gone (404)"]
	])("is void with %s at the name", async (_name, at, words) => {
		const { h, consume } = await single("npm_ack");
		identities(h, { [REPO]: at });
		await voids(h, consume, words);
	});
});

async function batch(step: "open" | "delete" | "npm_ack", setup: (h: H) => void = () => {}) {
	const clean = chainFixture({ oldId: 12, oldName: "example-org/clean", nonce: "nonce-2" });
	const h = harness({ chains: step === "open" ? [] : [chainFixture(), clean] });
	identities(h);
	if (step === "npm_ack") npm(h, true);
	setup(h);
	const items = ["repo", "clean"].map((repo) => ({
		owner: "example-org",
		repo,
		...(step === "npm_ack" ? { packages: [PKG] } : {})
	}));
	await h.call({ action: "reserve", kind: "batch", step, scrubId: "scrub-1", items, ...ARGS });
	const approve = () => h.call({ action: "batch_approve", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
	const draw = (repo: string) =>
		h.call({ action: "batch_draw", grantId: h.readState().grants[0]!.grantId, owner: "example-org", repo, ...ARGS });
	return { h, approve, draw };
}

describe("a batch approve", () => {
	const renamed = { "example-org/clean": { id: 12, fullName: "example-org/other" } };
	const isPublic = { "example-org/clean": { id: 12, fullName: "example-org/clean", private: false } };
	const isPrivate = { "example-org/clean": { id: 12, fullName: "example-org/clean", private: true } };

	it.each<[string, "open" | "delete" | "npm_ack", (h: H) => void, string]>([
		["a renamed repo (open)", "open", (h) => identities(h, renamed), "redirects to example-org/other"],
		["a renamed repo (delete)", "delete", (h) => identities(h, renamed), "redirects to example-org/other"],
		["a renamed repo (ack)", "npm_ack", (h) => identities(h, renamed), "redirects to example-org/other"],
		[
			"a repo made public",
			"open",
			(h) => identities(h, isPublic),
			"item 2 (example-org/clean): The repo is public now, and the approval didn't say what making it private costs."
		],
		[
			"provenance on the second item",
			"delete",
			(h) =>
				vi.mocked(h.github.npmProvenance).mockImplementation(async (name: string) => ({
					provenance: name === "example-org/clean",
					packages: name === "example-org/clean" ? [PKG] : []
				})),
			"item 2 (example-org/clean): The approval didn't say that the root package has npm provenance."
		],
		[
			"a new attested package",
			"npm_ack",
			(h) => vi.mocked(h.github.npmProvenance).mockResolvedValue({ provenance: true, packages: [PKG, "@example/new"] }),
			"@example/new"
		]
	])("is void with %s, and no grant", async (_name, step, change, words) => {
		const { h, approve } = await batch(step);
		change(h);
		await voids(h, approve, words);
		expect(h.readState().grants).toEqual([]);
	});

	/** Open pull requests of the second item only, in the snapshot's list as `open`. */
	const secondPulls = (h: H, open: boolean) => {
		vi.mocked(h.github.destructionSet).mockImplementation(
			async (name: string) => READ_SET({ pullRequests: name === "example-org/clean" ? 1 : 0 }) as never
		);
		Object.assign(h.github, { pullStates: vi.fn(async () => ({ "9": open ? "open" : "closed" })) });
	};
	const withPulls = async (open: boolean) => {
		const snapshot = { ...snapshotWith([]), pulls: { "9": open ? "open" : "closed" } };
		const clean = { oldId: 12, oldName: "example-org/clean", nonce: "nonce-2", snapshot };
		const h = harness({ chains: [chainFixture({ snapshot }), chainFixture(clean)] });
		identities(h);
		secondPulls(h, open);
		const items = [
			{ owner: "example-org", repo: "repo" },
			{ owner: "example-org", repo: "clean", pulls: { saved: 1 } }
		];
		await h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items, ...ARGS });
		const approve = () => h.call({ action: "batch_approve", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		return { h, approve };
	};

	it("is void when the second item's pull request was opened", async () => {
		const { h, approve } = await withPulls(false);
		secondPulls(h, true);
		await voids(h, approve, "item 2 (example-org/clean): The approval didn't say these open pull requests: 9.");
	});

	it("goes through when the second item's pull request was closed", async () => {
		const { h, approve } = await withPulls(true);
		secondPulls(h, false);
		await approve();
		expect(h.readState().grants).toHaveLength(1);
	});

	it("is void when the first item gains a lock while the second is read", async () => {
		const { h, approve } = await batch("delete");
		vi.mocked(h.github.npmProvenance).mockImplementation(async (name: string) => {
			if (name === "example-org/clean") edit(h, (s) => (chainOf(s).unlocked = { "4": { reason: null } }));
			return { provenance: false, packages: [] };
		});
		await voids(h, approve, "item 1 (example-org/repo): The approval didn't say that these issues are locked again: #4.");
	});

	it("goes through when a public repo was made private", async () => {
		const { h, approve } = await batch("open", (h) => identities(h, isPublic));
		identities(h, isPrivate);
		await approve();
		expect(h.readState().grants).toHaveLength(1);
	});

	it.each<["public" | "private"]>([["public"], ["private"]])("at a draw of an open, a repo made %s in between", async (now) => {
		const { h, approve, draw } = await batch("open", (h) => identities(h, now === "public" ? isPrivate : isPublic));
		await approve();
		identities(h, now === "public" ? isPublic : isPrivate);
		const item = () => h.readState().grants[0]!.items.find((i) => i.name === "example-org/clean")!;
		if (now === "private") {
			await draw("clean");
			expect(item().status).toBe("drawn");
			return;
		}
		await expect(draw("clean")).rejects.toThrow(
			"The repo is public now, and the approval didn't say what making it private costs. Reserve again. The item is dropped;"
		);
		expect(item().status).toBe("dropped");
		expect(h.readState().scrubs["scrub-1"]!.chains).toEqual([]);
		await draw("repo");
		expect(h.readState().grants[0]!.items.find((i) => i.name === REPO)!.status).toBe("drawn");
	});
});

describe("a repo GitHub doesn't call public or private", () => {
	const silent = { [REPO]: { id: 11, fullName: REPO } };
	const words = "GitHub doesn't say now whether the repo is public, so the approval can't be compared.";

	it("keeps an open whose approval said which it is", async () => {
		const { h, consume } = await single("open");
		identities(h, silent);
		await keeps(h, consume, words);
	});

	it("leaves the item of an open draw ready when its approval said which it is", async () => {
		const { h, approve, draw } = await batch("open");
		await approve();
		identities(h, silent);
		await expect(draw("repo")).rejects.toThrow(words);
		expect(h.readState().grants[0]!.items.find((i) => i.name === REPO)!.status).toBe("ready");
	});

	it("saves nothing about abort when it wasn't known at the reserve", async () => {
		const { said } = await single("open", (h) => identities(h, silent));
		expect(said()).not.toHaveProperty("abort");
	});
});

describe("what GitHub hides", () => {
	const hiding = (hidden: Record<string, unknown> | undefined) => (h: H) =>
		vi.mocked(h.github.destructionSet).mockResolvedValue(READ_SET(hidden ? { hidden } : {}) as never);

	it.each<[string, Record<string, unknown> | undefined, Record<string, unknown>]>([
		["more hidden forks", { forks: 1 }, { forks: 2 }],
		["discussions switched off since", undefined, { discussions: "off" }]
	])("voids an open: %s", async (_name, before, after) => {
		const { h, consume } = await single("open", hiding(before));
		hiding(after)(h);
		await voids(h, consume, "the destruction set grew since the reserve");
	});

	it.each<[string, Record<string, unknown>, Record<string, unknown> | undefined]>([
		["fewer hidden forks", { forks: 2 }, { forks: 1 }],
		["discussions switched on again, without any", { discussions: "off" }, undefined]
	])("keeps an open: %s", async (_name, before, after) => {
		const { h, consume } = await single("open", hiding(before));
		hiding(after)(h);
		await consume();
		expect(h.readState().scrubs["scrub-1"]!.chains).toHaveLength(1);
	});
});

describe("a saved approval", () => {
	const isPublic = { [REPO]: { id: 11, fullName: REPO, private: false } };

	it.each(["without what it said, as an older version saved it", "without one fact"])("goes through %s", async (how) => {
		const { h, consume } = await single("open", (h) => identities(h, { [REPO]: { id: 11, fullName: REPO, private: true } }));
		edit(h, (s) => {
			if (how === "without one fact") delete (s.reservation.said as Partial<Said>).abort;
			else delete s.reservation.said;
		});
		identities(h, isPublic);
		await consume();
		expect(h.readState().scrubs["scrub-1"]!.chains).toHaveLength(1);
	});

	it.each<[string, unknown]>([
		["a text for a list", { abort: "stars" }],
		["a number for a name", { waits: [4] }],
		["half of where the scrub stands", { stands: { state: "there" } }],
		["a list for the facts", []]
	])("doesn't load with %s", async (_name, said) => {
		const { h } = await single("open");
		const file = JSON.parse(readFileSync(h.statePath, "utf8"));
		const reservation = file.reservation ?? file.state.reservation;
		reservation.said = said;
		writeFileSync(h.statePath, JSON.stringify(file));
		expect(h.store.read().ok).toBe(false);
	});
});
