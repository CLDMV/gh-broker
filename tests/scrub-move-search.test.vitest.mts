/** An issue is read again and searched for the listed words right before it moves back into the recreated repo (#536). */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { IssueHistory } from "../src/scrub/history.ts";
import type { ChainRecord } from "../src/scrub/types.ts";
import type { Place } from "../src/scrub/words.ts";
import { listPrint, scrubKey } from "../src/scrub/words-store.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(cleanRestoreDirs);

const REPO = "example-org/repo";
const HOLDING_ID = 22;
/** A made-up word. */
const WORD = "qzhost-alpha";
const LIST = "a".repeat(32);
/** When an earlier request of an open move went out. */
const BEFORE = iso(T0 - 3_600_000);
const COUNTS = { comments: 0, versions: 0, renames: 0 };
const BACK = { originalNumber: 1 };
const RESOLVED = { reason: "resolved" as const };

type Options = {
	over?: Partial<ChainRecord>;
	words?: string[] | null;
	approved?: boolean;
	/** Whether an earlier search left counts for the issue. */
	seen?: boolean;
	locked?: boolean;
};
type Read = Partial<Extract<IssueHistory, { is: "read" }>>;

/** A chain with issue 1 in the holding repo, next in the walk, with an approved list that was searched once. */
function setup({ over = {}, words = [WORD], approved = true, seen = true, locked = false }: Options = {}, gh: Partial<ScrubGithub> = {}) {
	const reads: Array<Read | IssueHistory> = [];
	const history = (): IssueHistory => {
		const next = reads.length > 1 ? reads.shift() : reads[0];
		if (next && "is" in next && next.is !== "read") return next;
		return {
			is: "read",
			node: "node-1",
			number: 12,
			repoId: HOLDING_ID,
			createdAt: iso(T0),
			places: [{ kind: "text", text: "clean" }],
			counts: COUNTS,
			...(locked ? { lock: RESOLVED } : {}),
			...next
		};
	};
	const issueHistories = vi.fn(async (___ids: string[]) => ({ issues: new Map([["node-1", history()]]) }));
	const held = words && {
		id: LIST,
		count: words.length,
		at: BEFORE,
		approved: approved ? BEFORE : null,
		print: approved ? listPrint("nonce-1", { words }) : null
	};
	const result = { list: LIST, at: BEFORE, in: "holding" as const, node: "node-1", words: [], kinds: [], counts: COUNTS };
	const start = chain({
		phase: "created",
		movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } },
		nextNumber: 1,
		...(held ? { words: held } : {}),
		...(held && seen ? { search: { "1": { result } } } : {}),
		...over
	});
	const h = restoreHarness(
		{ ...scrubFixture([start]), grants: [] },
		{
			identity: vi.fn(async () => ({ id: start.newId ?? start.oldId, fullName: REPO, private: true })),
			issueNodeById: vi.fn(async () => ({
				nodeId: "node-1",
				number: 12,
				repoDatabaseId: HOLDING_ID,
				...(locked ? { lock: RESOLVED } : {})
			})),
			transferNode: vi.fn(async () => ({ number: 1, fullName: REPO, nodeId: "node-back" })),
			issueHistories,
			...gh
		}
	);
	// The harness names no repo ids, and a move reads which repo an issue is in.
	Object.assign(h.service, { repoIds: () => ({ holdingId: HOLDING_ID }) });
	if (words) {
		const dir = join(dirname(h.statePath), "words");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, `${scrubKey("scrub-1")}-11-${LIST}.json`), JSON.stringify({ words }));
	}
	const stored = (): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
	const change = (more: Partial<ChainRecord>): void => {
		const state = h.readState();
		state.scrubs["scrub-1"]!.chains[0] = { ...stored(), ...more };
		h.store.write(state);
	};
	const act = (action = "issue_transfer_back", more: Record<string, unknown> = BACK) => h.call(actionArgs({ action, ...more }));
	const refusal = async (): Promise<string> =>
		act().then(
			() => "it moved",
			(err: Error) => err.message
		);
	return { h, stored, change, act, refusal, reads, search: issueHistories, send: vi.mocked(h.github.transferNode) };
}
type Setup = ReturnType<typeof setup>;

const places = (...kinds: Place["kind"][]): Read => ({ places: kinds.map((kind) => ({ kind, text: `x ${WORD} x` })) });

/** Nothing was sent, and the entry, the claim and the op are as before. */
function givenBack(t: Setup, transfers: ChainRecord["transfers"] = undefined): void {
	expect(t.send).not.toHaveBeenCalled();
	expect(t.stored().transfers).toEqual(transfers);
	expect(t.stored().claim).toBeNull();
	expect(t.stored().sessions[0]!.remaining.transfersBack).toBe(5);
}

describe("the order of a move back", () => {
	it.each([
		["an issue without a lock", false, 1],
		["a locked issue", true, 2]
	])("takes its slots, searches, saves, and only then touches %s", async (_name, locked, slots) => {
		const seen: unknown[] = [];
		let taken = 0;
		const t = setup({ locked });
		Object.assign(t.h.service, { pacer: { acquire: async () => void taken++ } });
		const read = t.search.getMockImplementation()!;
		t.search.mockImplementation(async (ids) => {
			seen.push(["search", taken, t.stored().transfers]);
			return read(ids);
		});
		vi.mocked(t.h.github.unlockIssue).mockImplementation(async () => void seen.push(["unlock", t.stored().transfers !== undefined]));
		t.send.mockImplementation(async () => {
			seen.push(["send", t.stored().transfers !== undefined]);
			return { number: 1, fullName: REPO, nodeId: "node-back" };
		});
		vi.mocked(t.h.github.identity).mockImplementation(async () => {
			if (t.search.mock.calls.length > 0) seen.push(["look", t.stored().transfers !== undefined]);
			return { id: 42, fullName: REPO, private: true };
		});
		await t.act();
		expect(seen).toEqual([["search", slots, undefined], ...(locked ? [["unlock", true]] : []), ["look", true], ["send", true]]);
		expect(t.search).toHaveBeenCalledWith(["node-1"]);
		expect(t.stored().search?.["1"]?.result?.at).toBe(iso(T0));
	});
});

const OPENING = "Issue #1 was not moved back: ";
const AGAIN_REBUILD = "Nothing was sent. Write it again with issue_rebuild, then its comments with comment_rebuild.";
const DELETE = " Or a person deletes that version in the holding repo, and you run issue_transfer_back again.";

describe("an issue that isn't clear", () => {
	it.each([
		["in its title", places("title"), "1 listed word is in its title", ""],
		["twice", { places: [{ kind: "text", text: `${WORD} qzhost-beta` }] } satisfies Read, "2 listed words are in its text", ""],
		["in its text and a comment", places("text", "comment", "comment"), "1 listed word is in its text and a comment", ""],
		[
			"in earlier versions only",
			places("earlier text", "earlier comment"),
			"1 listed word is in an earlier version of its text and an earlier version of a comment",
			DELETE
		],
		[
			"in an earlier title",
			places("earlier text", "earlier title"),
			"1 listed word is in an earlier version of its text and an earlier title",
			""
		]
	])("isn't moved with a word %s", async (_name, read, where, way) => {
		const t = setup({ words: [WORD, "qzhost-beta"] });
		t.reads.push(read);
		expect(await t.refusal()).toBe(`${OPENING}${where}. ${AGAIN_REBUILD}${way} The op is refunded.`);
		givenBack(t);
		expect(t.stored().search?.["1"]?.result?.words).toContain(0);
		expect(JSON.stringify(t.h.readState())).not.toContain(WORD);
	});

	it("isn't moved when it can't be read whole, and keeps the last good result", async () => {
		const t = setup();
		t.reads.push({ is: "unreadable", why: "a version has no text" });
		expect(await t.refusal()).toBe(`${OPENING}it can't be read whole (a version has no text). ${AGAIN_REBUILD} The op is refunded.`);
		givenBack(t);
		expect(t.stored().search?.["1"]).toMatchObject({ result: { at: BEFORE }, unreadable: { why: "a version has no text" } });
	});

	it("is tried again after a failed read, and counts as unreadable after the second", async () => {
		const t = setup();
		t.reads.push({ is: "try again", why: "GitHub answered 502", smallest: true });
		expect(await t.refusal()).toBe(
			`${OPENING}GitHub couldn't be read (GitHub answered 502). Nothing was sent. Run issue_transfer_back again. The op is refunded.`
		);
		givenBack(t);
		expect(t.stored().search?.["1"]).toMatchObject({ result: { at: BEFORE }, failed: { calls: 1 } });
		expect(await t.refusal()).toContain("it can't be read whole (GitHub answered 502)");
		givenBack(t);
	});

	it("waits for a second read where the issue was never searched", async () => {
		const t = setup({ seen: false });
		expect(await t.refusal()).toBe(
			`${OPENING}its history has to be read twice, at least a minute apart. Nothing was sent. Run issue_transfer_back again after ${iso(T0 + 60_000)}. The op is refunded.`
		);
		givenBack(t);
		t.h.clock.t += 60_000;
		await t.act();
		expect(t.send).toHaveBeenCalledOnce();
	});

	it("isn't moved when a lock shows up that the move didn't see, and is by the next call", async () => {
		const t = setup();
		t.reads.push({ lock: RESOLVED }, {});
		expect(await t.refusal()).toBe(
			`${OPENING}it was locked while the call ran. Nothing was sent. Run issue_transfer_back again. The op is refunded.`
		);
		givenBack(t);
		await t.act();
		expect(t.send).toHaveBeenCalledOnce();
	});
});

describe("what changes while the issue is read", () => {
	const during = (t: Setup, meanwhile: () => unknown): void => {
		const read = t.search.getMockImplementation()!;
		t.search.mockImplementation(async (ids) => {
			await meanwhile();
			return read(ids);
		});
	};

	it("refuses a second call for the same issue", async () => {
		const t = setup();
		let second: unknown;
		during(t, async () => (second = await t.act().catch((err: unknown) => err)));
		await t.act();
		expect(second).toBeInstanceOf(Error);
		expect(t.send).toHaveBeenCalledOnce();
	});

	it("sends nothing after a new list", async () => {
		const t = setup();
		during(t, () => t.change({ words: { ...t.stored().words!, id: "b".repeat(32) } }));
		expect(await t.refusal()).toBe(
			`${OPENING}the word list was changed while it was read. Nothing was sent. Run issue_transfer_back again. The op is refunded.`
		);
		givenBack(t);
	});

	it("sends and saves nothing on a chain halted meanwhile", async () => {
		const t = setup();
		during(t, () => t.change({ halt: { at: BEFORE, reason: "halted meanwhile", kind: "foreign" } }));
		expect(await t.refusal()).toMatch(/the chain is halted/);
		expect(t.send).not.toHaveBeenCalled();
		expect(t.stored().transfers).toBeUndefined();
		expect(t.stored().search?.["1"]?.result?.at).toBe(BEFORE);
	});

	it("sends nothing for a session that ran out meanwhile", async () => {
		const t = setup();
		during(t, () => (t.h.clock.t += 5_000_000));
		expect(await t.refusal()).toMatch(/no live session/);
		givenBack(t);
	});
});

describe("an open move", () => {
	const open = (options: Options = {}, gh: Partial<ScrubGithub> = {}) =>
		setup({ ...options, over: { transfers: { "node-1": BEFORE } } }, gh);
	const HEAD = "The move of issue #1 got no answer and isn't repeated: ";

	// Also what a crash between the save and the request leaves.
	it("is searched again and then repeated", async () => {
		const t = open();
		await t.act();
		expect(t.search).toHaveBeenCalledOnce();
		expect(t.send).toHaveBeenCalledOnce();
	});

	const BY_HAND =
		"A person takes it out in the holding repo and deletes the earlier version that the edit leaves behind; then run issue_transfer_back again.";
	const STUCK = "A title stays in the issue's history, so this issue can't be moved. It has to be written again.";
	it.each([
		["a hit in a comment", places("earlier comment"), `1 listed word is in an earlier version of a comment. ${BY_HAND}`],
		["a hit in its title", places("title"), `1 listed word is in its title. ${STUCK}`],
		["a text that can't be read", { is: "unreadable", why: "no text" } as const, "it can't be read whole (no text)."]
	])("stays open with %s", async (_name, read, why) => {
		const t = open();
		t.reads.push(read);
		expect(await t.refusal()).toBe(`${HEAD}${why}`);
		expect(t.send).not.toHaveBeenCalled();
		expect(t.stored().transfers).toEqual({ "node-1": BEFORE });
	});

	it("keeps its earlier time when the last look fails", async () => {
		const identity = vi
			.fn()
			.mockResolvedValueOnce({ id: 42, fullName: REPO, private: true })
			.mockResolvedValue({ id: 42, fullName: REPO, private: false });
		const t = open({}, { identity });
		await expect(t.act()).rejects.toThrow(/private/);
		expect(t.send).not.toHaveBeenCalled();
		expect(t.stored().transfers).toEqual({ "node-1": BEFORE });
	});

	it("keeps its earlier time and the lock it is owed when the unlock fails", async () => {
		const unlockIssue = vi.fn(async () => {
			throw Object.assign(new Error("no unlock"), { status: 422 });
		});
		const t = open({ locked: true }, { unlockIssue });
		await expect(t.act()).rejects.toThrow(/no unlock/);
		expect(t.stored().transfers).toEqual({ "node-1": BEFORE });
		expect(t.stored().unlocked).toEqual({ "1": RESOLVED });
	});

	it("isn't sent a second time in one call when a word shows up after the first", async () => {
		const t = setup();
		t.reads.push({}, places("comment"));
		t.send.mockRejectedValue(new Error("timed out"));
		expect(await t.refusal()).toContain(`It was not sent again: ${HEAD}1 listed word is in a comment.`);
		expect(t.send).toHaveBeenCalledOnce();
		expect(t.stored().transfers).toEqual({ "node-1": iso(T0) });
	});
});

describe("which chains and moves are searched", () => {
	it("moves an issue out on abort without a search, though the list isn't approved", async () => {
		const before = { delete: { attempted: null, confirmed: null }, create: { attempted: null, confirmed: null }, newId: null };
		const t = setup({ over: { ...before, phase: "moved-out" }, approved: false });
		t.reads.push(places("title"));
		await t.act("abort", {});
		expect(t.send).toHaveBeenCalledOnce();
		expect(t.search).not.toHaveBeenCalled();
	});

	it.each([
		["no list", { words: null }],
		["an empty list", { words: [] }]
	])("moves an issue of a chain with %s without a search", async (_name, options) => {
		const t = setup(options);
		await t.act();
		expect(t.send).toHaveBeenCalledOnce();
		expect(t.search).not.toHaveBeenCalled();
	});

	it.each([
		["isn't approved", { approved: false }, "the list isn't approved yet, so nothing is searched with it"],
		[
			"is gone",
			{ over: { words: { id: "c".repeat(32), count: 1, at: BEFORE, approved: BEFORE, print: "p" } } },
			"the saved word list of this repo is gone or damaged: send it again"
		]
	])("refuses where the list %s", async (_name, options, why) => {
		const t = setup(options);
		expect(await t.refusal()).toContain(why);
		givenBack(t);
	});
});
