/** What is back after a scrub's move has to be searched before `finish`, which names what holds a listed word (#536). */

import { afterAll, describe, expect, it, vi } from "vitest";
import type { IssueHistory } from "../src/scrub/history.ts";
import type { ChainRecord } from "../src/scrub/types.ts";
import { listPrint, readList } from "../src/scrub/words-store.ts";
import { caller, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture, T0 } from "./helpers/scrub-restore-harness.mts";

afterAll(cleanRestoreDirs);

/** A made-up word. */
const WORD = "qzhost-alpha";
const MINUTE = 60_000;

type Seen = { repo?: number; text?: string; comments?: number; is?: IssueHistory };
type Records = ChainRecord["movedOut"];

const history = (node: string, { repo = 42, text = "clean", comments = 2 }: Seen): IssueHistory => ({
	is: "read",
	node,
	number: 1,
	repoId: repo,
	createdAt: iso(T0),
	places: [{ kind: "comment", text }],
	counts: { comments, versions: 3, renames: 1 }
});

/** Issue 1 moved back, issue 2 rebuilt. */
const BACK: Records = {
	n1: { originalNumber: 1, resolution: "transferred-back", landedNumber: 1, landedNode: "new-1", createdAt: iso(T0) },
	n2: { originalNumber: 2, resolution: "rebuilt", landedNumber: 2, createdAt: iso(T0) }
};

/** A chain that has nothing left to do but what `over` changes. */
function setup(over: Partial<ChainRecord> = {}) {
	const seen = new Map<string, Seen>();
	const gh = {
		identity: vi.fn(async (): Promise<{ id: number; fullName: string; private: boolean } | undefined> => ({
			id: 42,
			fullName: "example-org/repo",
			private: true
		})),
		issueHistories: vi.fn(async (ids: string[]) => ({
			issues: new Map(ids.map((id) => [id, seen.get(id)?.is ?? history(id, seen.get(id) ?? {})] as const))
		})),
		issueNode: vi.fn(async () => ({ nodeId: "found", repoId: 42, createdAt: iso(T0) })),
		issueNodes: vi.fn(async () => []),
		pinIssue: vi.fn<(node: string) => Promise<void>>(async () => undefined)
	};
	const done = chain({
		phase: "actions-on",
		movedOut: BACK,
		rebuilt: { "2": "new-2" },
		snapshot: { ...chain().snapshot!, kinds: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } },
		secretAccess: { at: iso(T0), done: [] },
		onboarding: { workflow: "org-onboarding.yml", repo: "example-org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
		...over
	});
	// With the `grants` list a parsed state always has: `session_status` reads it.
	const h = restoreHarness({ ...scrubFixture([done]), grants: [] }, gh);
	Object.assign(h.service, { repoIds: () => ({ holdingId: 2 }) });
	const act = async (action: string, args: Record<string, unknown> = {}): Promise<any> => h.call({ action, ...args });
	const record = (): any => h.readState().scrubs["scrub-1"]!.chains[0];
	const change = (more: Record<string, unknown>): void => {
		const state = h.readState();
		h.store.write({ ...state, scrubs: { "scrub-1": { ...state.scrubs["scrub-1"]!, chains: [{ ...record(), ...more }] } } });
	};
	/** The list is sent, which leaves no result behind, and approved as the delete's code will. */
	const list = async (words = [WORD]): Promise<void> => {
		await act("issue_search", { words, ...(words.length === 0 ? { reason: "nothing" } : {}) }).catch(() => undefined);
		const held = record().words;
		expect(held, "no list was saved").toBeDefined();
		const file = readList(h.statePath, "scrub-1", 11, held.id)!;
		change({ words: { ...held, approved: iso(T0), print: listPrint("nonce-1", file) } });
	};
	// `session_status` takes no token, which `act` sends.
	const status = async (): Promise<any> => ((await h.service.handle({ action: "session_status" }, caller)).result as any).chains[0];
	return { ...h, gh, seen, act, record, change, list, status };
}

describe("finish, on a chain with a word list", () => {
	it("is refused until every issue that is back has been searched", async () => {
		const t = setup();
		await t.list();
		await expect(t.act("finish")).rejects.toThrow(/Not searched since they came back: #1, #2\. Call issue_search/);
		expect(t.record().phase).toBe("actions-on");
	});

	it("a result from before an issue came back doesn't count", async () => {
		const t = setup({ movedOut: { n1: { originalNumber: 1, resolution: "in-holding" } }, rebuilt: {} });
		await t.list();
		t.seen.set("n1", { repo: 2 });
		await t.act("issue_search");
		t.clock.t += MINUTE;
		await expect(t.act("issue_search")).resolves.toMatchObject({ searched: 1 });
		t.change({ movedOut: { n1: BACK.n1 } });
		await expect(t.act("finish")).rejects.toThrow(/Not searched since they came back: #1\./);
	});

	it("isn't stopped by a hit or an unreadable issue, and names both", async () => {
		const t = setup();
		await t.list();
		t.seen.set("new-1", { text: WORD });
		t.seen.set("new-2", { is: { is: "unreadable", why: "a version is hidden" } });
		await t.act("issue_search");
		const named = { hits: [{ issue: 1, words: [1], in: ["comment"] }], unreadable: [{ issue: 2, why: "a version is hidden" }] };
		await expect(t.status()).resolves.toMatchObject({ search: { ...named, notSearched: [] } });
		await expect(t.act("finish")).resolves.toMatchObject({ phase: "finished", search: named });
		expect(t.manual()).toContain("Issue #1 is back and holds a listed word in: comment. Look at it before you make the repo public.");
		expect(t.manual()).toContain(
			"Issue #2 is back and couldn't be read whole (a version is hidden). Look at it before you make the repo public."
		);
		expect(t.manual()).not.toContain(WORD);
		await expect(t.status()).resolves.toMatchObject({ search: named });
	});

	it("names the number an issue landed on where it is another", async () => {
		const t = setup({ movedOut: { n1: { ...BACK.n1!, landedNumber: 2 }, n2: { ...BACK.n2!, landedNumber: 3 } } });
		await t.list();
		await expect(t.act("finish")).rejects.toThrow("Not searched since they came back: #1 (now #2), #2 (now #3).");
		t.seen.set("new-1", { text: WORD });
		t.seen.set("new-2", { is: { is: "unreadable", why: "a version is hidden" } });
		await t.act("issue_search");
		await t.act("finish");
		expect(t.manual()).toContain("Issue #1 (now #2) is back and holds a listed word in: comment.");
		expect(t.manual()).toContain("Issue #2 (now #3) is back and couldn't be read whole (a version is hidden).");
	});

	it("goes on with a list that was sent and never approved", async () => {
		const t = setup();
		await t.act("issue_search", { words: [WORD] }).catch(() => undefined);
		expect(t.record().words).toMatchObject({ approved: null });
		await expect(t.act("finish")).resolves.toMatchObject({ phase: "finished" });
	});

	it("says nothing about a search before the repo is recreated", async () => {
		const t = setup({ phase: "snapshotted", newId: null, movedOut: {}, rebuilt: {} });
		await t.list();
		await expect(t.status()).resolves.not.toHaveProperty("search");
	});

	it.each([
		["without a list", undefined],
		["with an empty one", [] as string[]]
	])("goes on %s, and says nothing about a search", async (_name, words) => {
		const t = setup();
		if (words) await t.list(words);
		await expect(t.status()).resolves.not.toHaveProperty("search");
		const got = await t.act("finish");
		expect(got).toMatchObject({ phase: "finished" });
		expect(got).not.toHaveProperty("search");
	});
});

describe("a landed issue whose node isn't on record", () => {
	const moved = { originalNumber: 1, resolution: "transferred-back" as const, landedNumber: 7, createdAt: iso(T0) };
	const lost = { movedOut: { n1: moved }, rebuilt: {} };
	const good = { nodeId: "found", repoId: 42, createdAt: iso(T0) };
	const failure = (status: number): Error => Object.assign(new Error("no"), { status });

	it.each([
		["moved back", lost],
		[
			"rebuilt, stored empty",
			{ movedOut: { n1: { ...moved, resolution: "rebuilt" as const, createdAt: iso(T0 - MINUTE) } }, rebuilt: { "1": "" } }
		],
		["without a creation time", { movedOut: { n1: { ...moved, createdAt: undefined } }, rebuilt: {} }],
		["with an empty creation time", { movedOut: { n1: { ...moved, createdAt: "" } }, rebuilt: {} }]
	])("is looked up by its number and saved: %s", async (_name, over) => {
		const t = setup(over);
		await t.list();
		await expect(t.act("issue_search")).resolves.toMatchObject({ searched: 1, notSearched: [] });
		expect(t.gh.issueNode).toHaveBeenCalledWith("example-org/repo", 7);
		const chain = t.record();
		expect(over.rebuilt["1"] === "" ? chain.rebuilt["1"] : chain.movedOut.n1.landedNode).toBe("found");
	});

	it.each([
		["a number that isn't there", undefined, "GitHub shows no issue there"],
		["another second", { ...good, createdAt: iso(T0 + 1000) }, "the issue at that number was created at another time"],
		["another repo", { ...good, repoId: 99 }, "the issue isn't in the repo it should be in"]
	])("is named unreadable and doesn't stop finish: %s", async (_name, at, why) => {
		const t = setup(lost);
		if (at) t.gh.issueNode.mockResolvedValue(at);
		else t.gh.issueNode.mockRejectedValue(failure(404));
		await t.list();
		const named = [{ issue: 1, why }];
		await expect(t.act("issue_search")).resolves.toMatchObject({ searched: 1, notSearched: [], unreadable: named });
		expect(t.record().movedOut.n1).not.toHaveProperty("landedNode");
		await expect(t.status()).resolves.toMatchObject({ search: { unreadable: named } });
		await expect(t.act("finish")).resolves.toMatchObject({ phase: "finished", search: { unreadable: named } });
		expect(t.manual()).toContain(`Issue #1 (now #7) is back and couldn't be read whole (${why}).`);
	});

	it("is searched once a later lookup finds it", async () => {
		const t = setup(lost);
		t.gh.issueNode.mockRejectedValueOnce(failure(404));
		await t.list();
		await t.act("issue_search");
		t.seen.set("found", { text: WORD });
		await expect(t.act("issue_search")).resolves.toMatchObject({ unreadable: [], hits: [{ issue: 1 }] });
		expect(t.record().movedOut.n1.landedNode).toBe("found");
	});

	it.each([
		["no answer", 502, /Looking up #1 \(now #7\) failed \(noanswer\)\. Call issue_search again\./],
		["a limit", 429, /Looking up #1 \(now #7\) failed \(limit\)\. Call issue_search again later\./]
	])("still stops finish, and says why, on %s", async (_name, status, said) => {
		const t = setup(lost);
		t.gh.issueNode.mockRejectedValue(failure(status));
		await t.list();
		const got = await t.act("issue_search");
		expect(got).toMatchObject({ searched: 0, notSearched: [1] });
		expect(got.text).toMatch(said);
		await expect(t.act("finish")).rejects.toThrow("Not searched since they came back: #1 (now #7).");
	});

	it("keeps naming it when a later lookup fails", async () => {
		const t = setup(lost);
		t.gh.issueNode.mockRejectedValueOnce(failure(404)).mockRejectedValue(failure(502));
		await t.list();
		await t.act("issue_search");
		const named = [{ issue: 1, why: "GitHub shows no issue there" }];
		await expect(t.act("issue_search")).resolves.toMatchObject({ notSearched: [], unreadable: named });
		await expect(t.act("finish")).resolves.toMatchObject({ phase: "finished", search: { unreadable: named } });
	});

	it("stops looking after a minute, and goes on at the next call", async () => {
		const movedOut = Object.fromEntries([1, 2, 3].map((n) => [`n${n}`, { ...moved, originalNumber: n, landedNumber: n }]));
		const t = setup({ movedOut, rebuilt: {} });
		t.gh.issueNode.mockImplementation((async (_name: string, number: number) => {
			t.clock.t += 40_000;
			return { ...good, nodeId: `found-${number}` };
		}) as never);
		await t.list();
		const got = await t.act("issue_search");
		expect(got).toMatchObject({ searched: 2, notSearched: [3] });
		expect(got.text).toContain("The lookup stopped after a minute. Call issue_search again.");
		await expect(t.act("issue_search")).resolves.toMatchObject({ searched: 3 });
	});
});

describe("a recreated repo the broker doesn't see at its name", () => {
	const unknown = { originalNumber: 2, resolution: "transferred-back" as const, landedNumber: 2, createdAt: iso(T0) };

	it.each([
		["isn't visible", undefined],
		["is another one", { id: 99, fullName: "example-org/repo", private: true }]
	])("is not searched when it %s, and nothing found is replaced", async (_name, live) => {
		const t = setup({ movedOut: { n1: BACK.n1!, n2: unknown }, rebuilt: {} });
		t.gh.issueNode.mockRejectedValue(new Error("no answer"));
		await t.list();
		t.seen.set("new-1", { text: WORD });
		await t.act("issue_search");
		const before = t.record().search;
		expect(before).toHaveProperty("1.result");
		t.clock.t += MINUTE;
		t.gh.identity.mockResolvedValue(live);
		t.gh.issueNode.mockRejectedValue(Object.assign(new Error("no"), { status: 404 }));
		t.seen.set("new-1", { is: { is: "missing" } });
		await expect(t.act("issue_search")).rejects.toThrow(/is not the chain's recorded new id 42/);
		expect(t.record().search).toEqual(before);
	});

	it("is not finished when it isn't visible, with everything searched before", async () => {
		const t = setup();
		await t.list();
		await t.act("issue_search");
		t.gh.identity.mockResolvedValue(undefined);
		await expect(t.act("finish")).rejects.toThrow(/is not the chain's recorded new id 42/);
		expect(t.record().phase).toBe("actions-on");
	});
});

describe("relink pin of a rebuilt issue whose node isn't on record", () => {
	const snapshot = { ...chain().snapshot!, issueState: { "1": { locked: false, pinned: true, activeLockReason: null } } };
	const rebuilt = { originalNumber: 1, resolution: "rebuilt" as const, landedNumber: 7, createdAt: iso(T0) };
	const over = { phase: "walked" as const, snapshot, movedOut: { n1: rebuilt }, rebuilt: { "1": "" } };
	const pin = { original: 1, field: "pin" };

	it("is refused before anything is spent when the look finds none", async () => {
		const t = setup(over);
		t.gh.issueNode.mockRejectedValue(new Error("no answer"));
		const before = t.record().sessions[0].remaining.relinks;
		await expect(t.act("relink", pin)).rejects.toThrow(/GitHub's id of issue #1 \(now #7\) isn't on record/);
		expect(t.gh.pinIssue).not.toHaveBeenCalled();
		expect(t.record().sessions[0].remaining.relinks).toBe(before);
	});

	it("pins the issue found at its landed number", async () => {
		const t = setup(over);
		await t.act("relink", pin);
		expect(t.gh.pinIssue).toHaveBeenCalledWith("found");
	});
});

describe("an answer while a second read is due", () => {
	const held: Records = { n1: { originalNumber: 1, resolution: "in-holding" } };
	const due = (minutes: number, count = 1): string => `Read, and to be read again after ${iso(T0 + minutes * MINUTE)}: ${count}.`;

	it("says when, and asks for no call before", async () => {
		const t = setup({ movedOut: held, rebuilt: {} });
		await t.list();
		t.seen.set("n1", { repo: 2 });
		await expect(t.act("issue_search")).resolves.toMatchObject({
			text: `searched 0 of 1: 0 hold a listed word, 0 can't be read. ${due(1)} Call it again after that.`
		});
	});

	it("asks for a call at once when another issue needs one", async () => {
		const t = setup({ movedOut: { ...held, n2: { ...BACK.n1!, originalNumber: 2 } }, rebuilt: {} });
		await t.list();
		t.seen.set("n1", { repo: 2 });
		t.seen.set("new-1", { is: { is: "try again", why: "GitHub gave no answer", smallest: true } });
		const got = await t.act("issue_search");
		expect(got.text).toContain(`${due(1)} Call it again.`);
	});

	it("gives fewer comments their ten minutes", async () => {
		const t = setup({ movedOut: held, rebuilt: {} });
		await t.list();
		t.seen.set("n1", { repo: 2 });
		await t.act("issue_search");
		t.clock.t += MINUTE;
		await t.act("issue_search");
		t.change({ movedOut: { n1: BACK.n1 } });
		t.seen.set("new-1", { comments: 1 });
		const got = await t.act("issue_search");
		expect(got.text).toContain(`${due(11)} Call it again after that.`);
	});
});
