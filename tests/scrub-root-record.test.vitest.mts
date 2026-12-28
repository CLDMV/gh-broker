/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-root-record.test.vitest.mts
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
 * Root's record of which issue a transfer made, where GitHub can't show it (#386 step 9): `scrub resolve --adopted
 * --reason`, what it leaves of a delete's approvals, and the delete that follows.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
import { READ_SET, chainFixture, cleanHarnessDirs, grantFixture, harness, T0 as BATCH_T0 } from "./scrub-batch-harness.mts";

afterAll(() => {
	cleanRestoreDirs();
	cleanHarnessDirs();
});

const REPO = "example-org/repo";
const HOLDING = "example-org/holding";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const AT = iso(T0);
const OLD_ID = 11;
const NEW_ID = 42;
const HOLDING_ID = 22;
const OTHER_ID = 33;

type Moved = ChainRecord["movedOut"];
type Listed = { nodeId: string; number: number; from: Array<number | null> };
type Node = { nodeId: string; number: number; repoDatabaseId: number } | undefined;
type Origin = (Listed & { repoDatabaseId: number; createdAt: string }) | undefined;
/** The fields a root record adds to a chain. */
type Recorded = ChainRecord & { confirmed?: Array<Record<string, unknown>> };

const inHolding = (originalNumber: number, createdAt: string = AT) => ({ originalNumber, resolution: "in-holding" as const, createdAt });
const listed = (nodeId: string, ...from: Array<number | null>): Listed => ({
	nodeId,
	number: 12,
	from: from.length > 0 ? from : [OLD_ID]
});
/** A chain before any delete. */
const moving = (movedOut: Moved, over: Partial<ChainRecord> = {}): ChainRecord =>
	chain({
		phase: "moved-out",
		newId: null,
		create: { attempted: null, confirmed: null },
		delete: { attempted: null, confirmed: null },
		movedOut,
		...over
	});

const delItem = (id: number, name: string) => ({ ...(grantFixture().items as Array<Record<string, unknown>>)[0], id, name });
const grant = (over: Record<string, unknown> = {}) => ({
	...grantFixture(),
	items: [delItem(OLD_ID, REPO), delItem(77, "example-org/other")],
	...over
});
const reservation = (over: Record<string, unknown> = {}) => ({
	id: "res-1",
	kind: "delete",
	owner: "example-org",
	repo: "repo",
	repoId: OLD_ID,
	agent: "repo",
	connectionId: "c1",
	session: "sess-1",
	tokenHash: scrubFixture([]).scrubs["scrub-1"]!.tokenHash,
	createdAt: AT,
	expiresAt: iso(T0 + 900_000),
	destructionSet: (grantFixture().items as Array<{ destructionSet: unknown }>)[0]!.destructionSet,
	issueCount: 0,
	npmProvenance: false,
	...over
});

/** The shared fixture, with no batch approval yet. */
const fixture = (chains: ChainRecord[]): ScrubState => ({ ...scrubFixture(chains), grants: [] });

interface Over {
	chain?: ChainRecord;
	state?: Partial<Record<string, unknown>>;
	node?: (id: string) => Promise<Node>;
	origin?: (id: string) => Promise<Origin>;
	holdingAt?: () => Promise<Listed[]>;
}

const fitting = async (nodeId: string): Promise<Origin> => ({ ...listed(nodeId), repoDatabaseId: HOLDING_ID, createdAt: AT });

/** Root's `resolve` of the record `pending:node-9`. */
function setup(over: Over = {}) {
	const start = over.chain ?? moving({ "pending:node-9": inHolding(4) });
	const h = restoreHarness({ ...fixture([start]), ...over.state } as ScrubState);
	const before = JSON.stringify(h.readState());
	const writeStore = vi.fn((path: string, next: ScrubState, expected: string) => writeScrubFile(path, next, OWNER, { expected }));
	const out: string[] = [];
	const deps = {
		log: (text: string) => out.push(text),
		error: (text: string) => out.push(text),
		now: () => T0 + 1_000,
		readStore: (path: string) => readScrubFile(path),
		writeStore,
		rename: (from: string, to: string) => renameSync(from, to),
		holdingRepoId: async () => HOLDING_ID,
		issueNodeById: over.node ?? (async () => undefined),
		issueOrigin: over.origin ?? fitting,
		holdingIssuesAt: over.holdingAt ?? (async () => [listed("node-77")])
	};
	const config = { otp: { statePath: join(h.dir, "otp.json") }, scrub: { holdingRepo: HOLDING } } as never;
	const command = (name: string, ...argv: string[]) => scrubCommand(name, argv, config, deps as never);
	const adopted = (...more: string[]) => command("resolve", REPO, "node-9", "--adopted", "node-77", ...more);
	const settle = () => adopted("--reason", "same title and text");
	const stored = () => h.readState().scrubs["scrub-1"]!.chains[0] as Recorded;
	const unchanged = () => {
		expect(writeStore).not.toHaveBeenCalled();
		expect(JSON.stringify(h.readState())).toBe(before);
	};
	return { h, out, command, adopted, settle, stored, unchanged, state: () => h.readState() };
}

const boom = (message: string) => async (): Promise<never> => {
	throw new Error(message);
};

describe("resolve --adopted --reason", () => {
	const pending = (originalNumber: number, createdAt: string = AT) => ({ "pending:node-9": inHolding(originalNumber, createdAt) });
	const origin = (over: Record<string, unknown>) => async (id: string) => ({ ...(await fitting(id))!, ...over });
	const reason = ["--reason", "same title and text"];

	it.each<[string, Over]>([
		["the record has no creation time", { chain: moving({ "pending:node-9": { originalNumber: 4, resolution: "in-holding" } }) }],
		["the creation time differs", { origin: origin({ createdAt: iso(T0 + 60_000) }) }],
		["another pending record of that second fits", { chain: moving({ ...pending(4), "pending:node-5": inHolding(5) }) }],
		["two issues of that second fit", { holdingAt: async () => [listed("node-77"), listed("node-88")] }],
		["GitHub hides the source", { origin: origin({ from: [null] }), holdingAt: async () => [listed("node-77", null)] }],
		[
			"the listing hits its page cap",
			{
				holdingAt: async () => {
					throw Object.assign(new Error("the search hit its page cap"), { pageCap: true });
				}
			}
		]
	])("settles a record although %s, and says what went unchecked", async (_name, over) => {
		const t = setup({ chain: moving(pending(4)), holdingAt: async () => [listed("node-77")], ...over });
		await expect(t.adopted(...reason)).resolves.toBe(0);
		expect(t.stored().movedOut["node-77"]).toMatchObject({ originalNumber: 4, resolution: "in-holding" });
		expect(t.stored().confirmed).toMatchObject([
			{ number: 4, node: "node-9", adopted: "node-77", holding: 12, reason: "same title and text" }
		]);
		expect((t.stored().confirmed![0]!.unchecked as string[]).length).toBeGreaterThan(0);
		expect(t.h.manual()).toContain(`${REPO}: issue #4 is recorded as matched by hand to holding issue #12 by root: same title and text`);
	});

	it.each<[string, Over, RegExp]>([
		["the node isn't in holding", { origin: origin({ repoDatabaseId: OTHER_ID }) }, /not in the holding repo/],
		["its history names only another repo", { origin: origin({ from: [OTHER_ID] }) }, /no transfer from/],
		[
			"the source issue is still in the old repo",
			{ node: async (id) => ({ nodeId: id, number: 4, repoDatabaseId: OLD_ID }) },
			/did not transfer/
		],
		["a read fails", { holdingAt: boom("list down") }, /could not list the holding issues.*list down/]
	])("is still refused when %s", async (_name, over, why) => {
		const t = setup({ chain: moving(pending(4)), holdingAt: async () => [listed("node-77")], ...over });
		await expect(t.adopted(...reason)).rejects.toThrow(why);
		t.unchanged();
	});

	it.each<[string, string[], RegExp]>([
		["an empty reason", ["node-9", "--adopted", "node-77", "--reason", " "], /--reason needs a value/],
		["a reason over the cap", ["node-9", "--adopted", "node-77", "--reason", "x".repeat(301)], /at most 300 characters/],
		["a reason for --not-transferred", ["node-9", "--not-transferred", "--reason", "r"], /takes no --reason/],
		["a reason for a claim", ["claim", "--reason", "r"], /takes no outcome flag/]
	])("takes no %s", async (_name, argv, why) => {
		const t = setup();
		await expect(t.command("resolve", REPO, ...argv)).rejects.toThrow(why);
		t.unchanged();
	});

	it.each<[string, Over, RegExp]>([
		["the listing's one fit is another issue", { holdingAt: async () => [listed("node-99")] }, /node-99/],
		[
			"a record without a creation time has a rival",
			{ chain: moving({ "pending:node-9": { originalNumber: 4, resolution: "in-holding" }, "pending:node-5": inHolding(5) }) },
			/node-5/
		]
	])("keeps and prints what speaks against it when %s", async (_name, over, what) => {
		const t = setup({ chain: moving(pending(4)), holdingAt: async () => [listed("node-77")], ...over });
		await expect(t.adopted(...reason)).resolves.toBe(0);
		expect((t.stored().confirmed![0]!.unchecked as string[]).join("; ")).toMatch(what);
		expect(t.out.join("\n")).toMatch(new RegExp(`not checked.*${what.source}`, "s"));
	});

	it("names the one issue that does fit when the named one doesn't", async () => {
		const t = setup({ chain: moving(pending(4)), holdingAt: async () => [listed("node-99")] });
		await expect(t.adopted()).rejects.toThrow(
			/the one that fits is #12 https:\/\/github\.com\/example-org\/holding\/issues\/12 \(node node-99/
		);
		t.unchanged();
	});

	it("dates the record by the store's clock", async () => {
		const t = setup({ chain: moving(pending(4)), holdingAt: async () => [listed("node-77")], state: { clockFloorMs: T0 + 3_600_000 } });
		await expect(t.adopted(...reason)).resolves.toBe(0);
		expect(t.stored().confirmed![0]!.at).toBe(iso(T0 + 3_600_000));
	});

	it("names the --reason command when two issues can't be told apart, with their links", async () => {
		const t = setup({ chain: moving(pending(4)), holdingAt: async () => [listed("node-77"), listed("node-88")] });
		await expect(t.adopted()).rejects.toThrow(
			/node-88.*https:\/\/github\.com\/example-org\/holding\/issues\/12.*resolve example-org\/repo node-9 --adopted node-77 --reason/s
		);
		t.unchanged();
	});
});

describe("a root record and the delete's approvals", () => {
	it("drops the repo's ready delete item and leaves the other repo's", async () => {
		const t = setup({ state: { grants: [grant()] } });
		await expect(t.settle()).resolves.toBe(0);
		expect(t.state().grants![0]!.items.map((i) => [i.name, i.status])).toEqual([
			[REPO, "dropped"],
			["example-org/other", "ready"]
		]);
		expect((t.state().grants![0]!.items[0] as { reason?: string }).reason).toBe("an issue record was changed by root");
	});

	it.each<[string, Record<string, unknown>]>([
		["a delete reservation", reservation()],
		["a batch delete reservation", { ...reservation(), kind: "batch", step: "delete", scrubId: "scrub-1", items: [delItem(OLD_ID, REPO)] }]
	])("voids %s that waits for its code", async (_name, waiting) => {
		const t = setup({ state: { reservation: waiting } });
		await expect(t.settle()).resolves.toBe(0);
		expect(t.state().reservation).toBeNull();
		expect(t.state().cooldownUntilMs).toBeGreaterThan(T0);
	});

	it("leaves another repo's reservation", async () => {
		const t = setup({ state: { reservation: reservation({ repo: "other", repoId: 77 }) } });
		await expect(t.settle()).resolves.toBe(0);
		expect(t.state().reservation).not.toBeNull();
	});

	it("is refused while the repo's delete code is being used", async () => {
		const t = setup({ state: { reservation: reservation({ spentAt: AT }) } });
		await expect(t.settle()).rejects.toThrow(/a delete of example-org\/repo is in flight/);
		t.unchanged();
	});
});

const MATCHED = {
	number: 7,
	node: "node-7",
	adopted: "node-70",
	holding: 12,
	at: new Date(BATCH_T0 - 60_000).toISOString(),
	reason: 'same "title"\nand text',
	unchecked: ["its creation time differs"]
};
const LINES = ['#7 matched by hand to holding issue #12: "same \\"title\\"\\nand text" (not checked: its creation time differs)'];
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const recordedChain = () => chainFixture({ movedOut: {}, confirmed: [MATCHED] });

describe("the delete after a root record", () => {
	it("lists each record with its reason when the delete is reserved", async () => {
		const h = harness({ chains: [recordedChain()] });
		const result = (await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS })) as {
			summary: string[];
		};
		expect(result.summary.slice(-3, -1)).toEqual([`Recorded by root in ${REPO}:`, ...LINES]);
	});

	it("lists them in a batch delete reserve", async () => {
		const h = harness({ chains: [recordedChain()] });
		const result = (await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			...ARGS,
			items: [{ owner: "example-org", repo: "repo" }]
		})) as { summary: string[] };
		expect(result.summary.join("\n")).toContain(`recorded by root: ${LINES.join("; ")}`);
	});

	it("lists a record saved while the batch delete reserve was reading", async () => {
		const h = harness({ chains: [chainFixture({ movedOut: {} })] });
		vi.mocked(h.github.destructionSet).mockImplementationOnce(async () => {
			const state = h.readState();
			const scrub = state.scrubs["scrub-1"]!;
			const chains = scrub.chains.map((c) => ({ ...c, confirmed: [MATCHED] }));
			h.store.write({ ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains } } } as ScrubState);
			return READ_SET();
		});
		const result = (await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			...ARGS,
			items: [{ owner: "example-org", repo: "repo" }]
		})) as { summary: string[] };
		expect(result.summary.join("\n")).toContain(`recorded by root: ${LINES.join("; ")}`);
	});

	it.each<[string, number, boolean]>([
		["before the approval was asked for", -1, true],
		["at the same time", 0, false],
		["after it", 1, false]
	])("decides a delete by a record written %s", async (_name, offset, sent) => {
		for (const mode of ["single", "draw"] as const) {
			const h = harness({ chains: [chainFixture({ movedOut: {} })], grants: mode === "draw" ? [grantFixture()] : [] });
			let reservationId = "";
			if (mode === "single") {
				await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
				reservationId = h.readState().reservation!.id;
			}
			const state = h.readState();
			const asked = Date.parse(mode === "single" ? state.reservation!.createdAt : state.grants![0]!.createdAt);
			const scrub = state.scrubs["scrub-1"]!;
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...scrub,
						chains: scrub.chains.map((c) => ({ ...c, confirmed: [{ ...MATCHED, at: new Date(asked + offset).toISOString() }] }))
					}
				}
			} as ScrubState);
			const send =
				mode === "single"
					? h.call({ action: "repo_delete", reservationId, otp: "123456", ...ARGS })
					: h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS });
			if (sent) await send;
			else await expect(send).rejects.toThrow(/root recorded an issue of this repo after this approval was asked for/);
			expect(h.github.repoDelete).toHaveBeenCalledTimes(sent ? 1 : 0);
		}
	});
});

describe("what else shows a root record", () => {
	const records = { confirmed: [MATCHED] };

	it("counts them in a further session's approval text", async () => {
		const h = restoreHarness(fixture([chain({ ...(records as Partial<ChainRecord>), phase: "walked", sessions: [] })]), {
			identity: async () => ({ id: NEW_ID, fullName: REPO }),
			destructionSet: async () => READ_SET()
		});
		Object.assign(h.service, { repoIds: () => ({ holdingId: HOLDING_ID, protectedIds: new Set<number>() }) });
		const out = (await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			scrubId: "scrub-1",
			session: "sess-2",
			budgets: { settings: 1 },
			continuation: true
		})) as { summary: string[] };
		expect(out.summary.join("\n")).toContain("(1 matched by hand)");
	});

	it("gives them in session_status", async () => {
		const h = restoreHarness(fixture([chain(records as Partial<ChainRecord>)]));
		const out = JSON.stringify(await h.call({ action: "session_status" }));
		expect(out).toContain("#7 matched by hand to holding issue #12");
	});

	it("gives them in finish's result", async () => {
		const done = chain({
			...(records as Partial<ChainRecord>),
			phase: "actions-on",
			snapshot: { ...chain().snapshot!, kinds: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } },
			secretAccess: { at: AT, done: [] },
			onboarding: { workflow: "org-onboarding.yml", repo: "example-org/tools", runId: 5, bound: true, dispatchedAt: AT }
		});
		const h = restoreHarness(fixture([done]));
		await expect(h.call({ action: "finish" })).resolves.toMatchObject({ phase: "finished", root: { records: LINES } });
	});
});
