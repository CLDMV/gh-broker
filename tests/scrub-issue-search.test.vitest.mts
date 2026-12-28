/** `issue_search`: the list comes in, every issue's texts are searched, and the answer says by number what holds a word (#536). */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { scrubGithub } from "../src/scrub/github.ts";
import { issueHistories, type IssueHistory } from "../src/scrub/history.ts";
import { listPrint, readList } from "../src/scrub/words-store.ts";
import { chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture, T0 } from "./helpers/scrub-restore-harness.mts";

afterAll(cleanRestoreDirs);

/** A made-up word. */
const WORD = "qzhost-alpha";
const OTHER = "qzhost-beta";
const MINUTE = 60_000;
const NOT_DELETED = { delete: { attempted: null, confirmed: null }, create: { attempted: null, confirmed: null }, newId: null };

type Counts = { comments: number; versions: number; renames: number };
type Seen = { repo?: number; text?: string; comment?: string; counts?: Partial<Counts>; is?: IssueHistory };

const history = (node: string, { repo = 42, text = "clean", comment, counts }: Seen): IssueHistory => ({
	is: "read",
	node,
	number: 1,
	repoId: repo,
	createdAt: iso(T0),
	places: [{ kind: "text", text }, ...(comment === undefined ? [] : [{ kind: "comment", text: comment }])],
	counts: { comments: 2, versions: 3, renames: 1, ...counts }
});

/** A chain in the created phase with `movedOut`, and a GitHub that shows `seen` for a node: the recreated repo is 42, the
 * holding repo 2 and the original 11. */
function setup(over: Record<string, unknown> = {}) {
	const seen = new Map<string, Seen>();
	const listed: Array<{ number: number; nodeId: string }> = [];
	const rate = { remaining: 4000, limit: 5000, resetAt: iso(T0 + 30 * MINUTE) };
	const step = { ms: 0 };
	const gh = {
		issueHistories: vi.fn(async (ids: string[]) => {
			h.clock.t += step.ms;
			const issues = new Map(ids.map((id) => [id, seen.get(id)?.is ?? history(id, seen.get(id) ?? {})] as const));
			return { issues, rate: { ...rate } };
		}),
		issueNodes: vi.fn(async () => [...listed]),
		// The lookup of a landed issue by its number has rows of its own (scrub-search-finish): here it fails.
		issueNode: vi.fn(async () => {
			throw new Error("no answer");
		})
	};
	const movedOut = { n1: { originalNumber: 1, resolution: "transferred-back" as const, landedNumber: 1, landedNode: "new-1" } };
	// With the `grants` list a parsed state always has: a send before the delete reads it.
	const h = restoreHarness({ ...scrubFixture([chain({ phase: "created", movedOut, ...over })]), grants: [] }, gh);
	// The harness resolves no repo ids.
	Object.assign(h.service, { repoIds: () => ({ holdingId: 2 }) });
	const search = async (args: Record<string, unknown> = {}): Promise<any> => h.call({ action: "issue_search", ...args });
	const record = (): any => h.readState().scrubs["scrub-1"]!.chains[0];
	const change = (more: Record<string, unknown>): void => {
		const state = h.readState();
		h.store.write({ ...state, scrubs: { "scrub-1": { ...state.scrubs["scrub-1"]!, chains: [{ ...record(), ...more }] } } });
	};
	/** Approves the list the chain holds, as the delete's code will. */
	const approve = (): void => {
		const held = record().words;
		expect(held, "no list was saved").toBeDefined();
		const file = readList(h.statePath, "scrub-1", 11, held.id)!;
		change({ words: { ...held, approved: iso(T0), print: listPrint("nonce-1", file) } });
	};
	/** The list is sent and approved without a search, which leaves no result behind. */
	const list = async (words = [WORD, OTHER]): Promise<void> => {
		await search({ words }).catch(() => undefined);
		approve();
	};
	const asked = (): string[] => gh.issueHistories.mock.calls.flatMap(([ids]) => ids);
	return { ...h, gh, seen, listed, rate, step, search, record, change, approve, list, asked };
}

/** Issue 1, moved back. */
const LANDED = { n1: { originalNumber: 1, resolution: "transferred-back", landedNumber: 1, landedNode: "new-1" } };

const records = (count: number): Record<string, unknown> =>
	Object.fromEntries(
		Array.from({ length: count }, (_, i) => [
			`n${i + 1}`,
			{ originalNumber: i + 1, resolution: "transferred-back", landedNumber: i + 1, landedNode: `new-${i + 1}` }
		])
	);

describe("the list that is sent", () => {
	it.each([
		["no list yet", {}, /no word list was sent yet/],
		["a reason alone", { reason: "nothing" }, /"reason" is taken only with an empty "words" list/],
		["a reason beside words", { words: [WORD], reason: "nothing" }, /"reason" is taken only with an empty "words" list/],
		["an empty list without a reason", { words: [] }, /an empty "words" list is taken only with a "reason"/],
		["faulty words, all at once by position", { words: [WORD, "ab", WORD] }, /word 2 is shorter than 4.*word 3 is the same as word 1/]
	])("is refused: %s", async (_name, args, message) => {
		const t = setup();
		const err: Error = await t.search(args).then(
			() => new Error("ran"),
			(e) => e
		);
		expect(err.message).toMatch(message);
		expect(err.message).not.toContain(WORD);
		expect(t.record().words).toBeUndefined();
		expect(t.asked()).toEqual([]);
	});

	it("empty with a reason searches nothing", async () => {
		const t = setup({ phase: "moved-out", ...NOT_DELETED });
		await expect(t.search({ words: [], reason: "only build output" })).resolves.toMatchObject({
			text: expect.stringMatching(/nothing to search for/)
		});
		expect(t.asked()).toEqual([]);
		expect(t.gh.issueNodes).not.toHaveBeenCalled();
	});

	it("after the delete and not approved is saved, and searches nothing", async () => {
		const t = setup();
		await expect(t.search({ words: [WORD] })).rejects.toThrow(/the list isn't approved yet.*session_open.*call issue_search again/s);
		expect(t.record().words).toMatchObject({ count: 1, approved: null });
		expect(t.asked()).toEqual([]);
	});

	it("longer, after the delete, waits: the approved one is searched", async () => {
		const t = setup();
		await t.list([WORD]);
		t.seen.set("new-1", { text: `${WORD} ${OTHER}` });
		await expect(t.search({ words: [WORD, OTHER] })).resolves.toMatchObject({
			hits: [{ issue: 1, words: [1] }],
			proposal: expect.stringMatching(/isn't approved yet/)
		});
	});

	it("whose file is lost has to come again", async () => {
		const t = setup();
		await t.list();
		const folder = t.statePath.replace("scrub-state.json", "words");
		writeFileSync(`${folder}/${readdirSync(folder)[0]}`, "{}");
		await expect(t.search()).rejects.toThrow(/gone or damaged: send it again/);
		expect(t.asked()).toEqual([]);
	});

	it("changed voids what was found with the other one", async () => {
		const t = setup({ phase: "moved-out", ...NOT_DELETED, movedOut: {} });
		t.listed.push({ number: 1, nodeId: "old-1" });
		t.seen.set("old-1", { repo: 11 });
		await expect(t.search({ words: [WORD] })).resolves.toMatchObject({ searched: 1 });
		await t.search({ words: [OTHER] });
		expect(t.asked()).toEqual(["old-1", "old-1"]);
	});
});

describe("which issues are read, and where", () => {
	it("each from the place it is in now; one without a known id stays unsearched", async () => {
		const movedOut = {
			"hold-1": { originalNumber: 1, resolution: "in-holding" },
			"was-2": { originalNumber: 2, resolution: "transferred-back", landedNumber: 2, landedNode: "new-2" },
			"was-3": { originalNumber: 3, resolution: "rebuilt-pending", landedNumber: 3 },
			"was-4": { originalNumber: 4, resolution: "rebuilt", landedNumber: 4 },
			"was-5": { originalNumber: 5, resolution: "transferred-back", landedNumber: 5 },
			"pending:was-6": { originalNumber: 6, resolution: "in-holding" }
		};
		const t = setup({ movedOut, rebuilt: { "3": "new-3", "4": "new-4" } });
		await t.list();
		t.seen.set("hold-1", { repo: 2 });
		await expect(t.search()).resolves.toMatchObject({ searched: 3 });
		t.clock.t += MINUTE;
		const got = await t.search();
		expect(t.asked()).toEqual(["hold-1", "new-2", "new-3", "new-4", "hold-1"]);
		expect(got).toMatchObject({ searched: 4, of: 6, notSearched: [5, 6], hits: [], unreadable: [] });
		expect(Object.entries(t.record().search).map(([n, e]: [string, any]) => [n, e.result.in])).toEqual([
			["1", "holding"],
			["2", "new"],
			["3", "new"],
			["4", "new"]
		]);
		expect(got.text).not.toMatch(/Call it again/);
		expect(got.text).toMatch(/2 can't be looked up/);
		expect(t.gh.issueNodes).not.toHaveBeenCalled();
	});

	it("before the delete the repo's own list too, without what a record already stands for", async () => {
		const movedOut = {
			"hold-1": { originalNumber: 1, resolution: "in-holding" },
			"was-2": { originalNumber: 2, resolution: "returned", landedNode: "back-2" }
		};
		const t = setup({ phase: "moved-out", ...NOT_DELETED, movedOut });
		t.listed.push({ number: 8, nodeId: "back-2" }, { number: 3, nodeId: "old-3" });
		t.seen.set("hold-1", { repo: 2 });
		t.seen.set("back-2", { repo: 11 });
		t.seen.set("old-3", { repo: 11 });
		await expect(t.search({ words: [WORD] })).resolves.toMatchObject({ searched: 2, of: 3, notSearched: [1] });
		t.clock.t += MINUTE;
		await expect(t.search()).resolves.toMatchObject({ searched: 3, of: 3, notSearched: [], unreadable: [] });
		expect(t.asked()).toEqual(["hold-1", "back-2", "old-3", "hold-1"]);
	});

	it("an issue that is new since the list was read shows as not searched", async () => {
		const t = setup({ phase: "moved-out", ...NOT_DELETED, movedOut: {} });
		t.listed.push({ number: 1, nodeId: "old-1" });
		t.seen.set("old-1", { repo: 11 });
		t.gh.issueNodes.mockResolvedValueOnce([...t.listed]).mockResolvedValue([...t.listed, { number: 2, nodeId: "old-2" }]);
		await expect(t.search({ words: [WORD] })).resolves.toMatchObject({
			searched: 1,
			of: 2,
			notSearched: [2],
			text: expect.stringMatching(/Call it again/)
		});
	});

	it.each([
		["the list was cut", "the list was cut"],
		[`text with ${WORD}`, "(a line with a listed word)"]
	])("a repo that can't be listed gives no answer about it: %s", async (message, why) => {
		const t = setup({ phase: "moved-out", ...NOT_DELETED, movedOut: {} });
		t.gh.issueNodes.mockRejectedValue(Object.assign(new Error(message), { status: 500 }));
		const err: Error = await t.search({ words: [WORD] }).then(
			() => new Error("ran"),
			(e) => e
		);
		expect(err.message).toContain(`couldn't be listed (${why})`);
		expect(err.message).not.toContain(WORD);
	});

	it.each([409, 422])("a list GitHub answers with %i says that GitHub refused it", async (status) => {
		const t = setup({ phase: "moved-out", ...NOT_DELETED, movedOut: {} });
		t.gh.issueNodes.mockRejectedValue(Object.assign(new Error(`text with ${WORD}`), { status }));
		const err: Error = await t.search({ words: [WORD] }).then(
			() => new Error("ran"),
			(e) => e
		);
		expect(err.message).toContain("couldn't be listed (GitHub refused it), so nothing can be said");
		expect(err.message).not.toContain(WORD);
	});

	it.each(["open", "deleted"])("isn't run in the %s phase", async (phase) => {
		const t = setup({ phase: phase as never });
		await expect(t.search({ words: [WORD] })).rejects.toThrow(/issue_search runs/);
		expect(t.record().words).toBeUndefined();
	});
});

describe("the answer", () => {
	it("says by number what holds a word, and never the word", async () => {
		const t = setup({ movedOut: records(3) });
		await t.list();
		t.seen.set("new-1", { text: `on ${OTHER}`, comment: `${WORD} and ${OTHER}` });
		t.seen.set("new-2", { is: { is: "unreadable", why: "a version has no text and isn't marked as deleted" } });
		const got = await t.search();
		expect(got.hits).toEqual([{ issue: 1, words: [1, 2], in: ["text", "comment"] }]);
		expect(got.unreadable).toEqual([{ issue: 2, why: "a version has no text and isn't marked as deleted" }]);
		expect(got.words).toEqual([
			{ word: 1, issues: 1 },
			{ word: 2, issues: 1 }
		]);
		expect(got.text).toBe("searched 3 of 3: 1 hold a listed word, 1 can't be read.");
		for (const text of [JSON.stringify(got), readFileSync(t.statePath, "utf8")]) {
			expect(text).not.toContain(WORD);
			expect(text).not.toContain(OTHER);
		}
	});

	it("an entry of a wrong form rejects the state", async () => {
		const t = setup();
		const state = JSON.parse(readFileSync(t.statePath, "utf8"));
		state.scrubs["scrub-1"].chains[0].search = { "1": { result: { words: ["x"] } } };
		writeFileSync(t.statePath, JSON.stringify(state));
		expect(t.store.read().ok).toBe(false);
	});
});

describe("over several calls", () => {
	it("goes on where it ended, a minute at a time", async () => {
		const t = setup({ movedOut: records(25) });
		await t.list();
		t.step.ms = MINUTE;
		await expect(t.search()).resolves.toMatchObject({ searched: 10, of: 25, text: expect.stringMatching(/Call it again/) });
		await expect(t.search()).resolves.toMatchObject({ searched: 20 });
		await expect(t.search()).resolves.toMatchObject({ searched: 25 });
		expect(new Set(t.asked()).size).toBe(25);
		expect(t.asked()).toHaveLength(25);
	});

	it("reads hits and unreadable ones again, once all are searched", async () => {
		const t = setup({ movedOut: records(3) });
		await t.list();
		t.seen.set("new-1", { text: WORD });
		t.seen.set("new-2", { is: { is: "missing" } });
		await t.search();
		t.gh.issueHistories.mockClear();
		t.seen.set("new-1", {});
		await expect(t.search()).resolves.toMatchObject({ hits: [], unreadable: [{ issue: 2 }] });
		expect(t.asked()).toEqual(["new-1", "new-2"]);
	});

	it.each([
		[
			"the points are nearly used up",
			{ remaining: 499 },
			/^searched 10 of 25: .* GitHub's GraphQL points are nearly used up; they are back at 2026-12-01T10:30:00.000Z\. Call it again after that\.$/
		],
		["GitHub stopped answering", { is: { is: "try again", why: "GitHub answered 403", smallest: false } }, /GitHub answered 403/]
	])("stops when %s", async (_name, given, text) => {
		const t = setup({ movedOut: records(25) });
		await t.list();
		if ("remaining" in given) t.rate.remaining = given.remaining;
		else for (let n = 1; n <= 25; n++) t.seen.set(`new-${n}`, given as Seen);
		const got = await t.search();
		expect(got.text).toMatch(text);
		expect(t.asked()).toHaveLength(10);
	});

	const TRY = { is: "try again", why: "GitHub gave no answer", smallest: true } as const;

	it.each([
		["that fails alone in two calls is unreadable", [TRY, TRY], 1],
		["that failed in one call isn't", [TRY], 0],
		[
			"that GitHub didn't get to is never unreadable",
			[
				{ ...TRY, smallest: false },
				{ ...TRY, smallest: false }
			],
			0
		],
		["shown in another repo is", [history("new-1", { repo: 11 })], 1]
	] as const)("an issue %s", async (_name, answers, unreadable) => {
		const t = setup();
		await t.list();
		let got: any;
		for (const is of answers) {
			t.seen.set("new-1", { is: is as IssueHistory });
			got = await t.search();
		}
		expect(got.unreadable).toHaveLength(unreadable);
		expect(got.searched).toBe(unreadable);
	});

	it("an unreadable read takes neither the hit nor the counts away, and a good one clears it", async () => {
		const t = setup();
		await t.list();
		t.seen.set("new-1", { text: WORD });
		await t.search();
		t.seen.set("new-1", { is: { is: "missing" } });
		await expect(t.search()).resolves.toMatchObject({ hits: [{ issue: 1 }], unreadable: [{ issue: 1 }] });
		expect(t.record().search["1"].result.counts).toEqual({ comments: 2, versions: 3, renames: 1 });
		t.seen.set("new-1", {});
		await expect(t.search()).resolves.toMatchObject({ hits: [], unreadable: [] });
		expect(t.record().search["1"]).not.toHaveProperty("unreadable");
	});
});

describe("what is read a second time", () => {
	const held = { n1: { originalNumber: 1, resolution: "in-holding" } };

	it("an issue first read in holding counts only when the same counts come a minute later", async () => {
		const t = setup({ movedOut: held });
		await t.list();
		t.seen.set("n1", { repo: 2, counts: { comments: 0 } });
		await expect(t.search()).resolves.toMatchObject({ searched: 0 });
		t.clock.t += MINUTE;
		t.seen.set("n1", { repo: 2, comment: WORD });
		await expect(t.search()).resolves.toMatchObject({ searched: 0, hits: [] });
		t.clock.t += MINUTE;
		await expect(t.search()).resolves.toMatchObject({ searched: 1, hits: [{ issue: 1 }] });
	});

	it("one with a result from the old repo needs one read in holding", async () => {
		const t = setup({ phase: "moved-out", ...NOT_DELETED, movedOut: {} });
		t.listed.push({ number: 1, nodeId: "n1" });
		t.seen.set("n1", { repo: 11 });
		await expect(t.search({ words: [WORD] })).resolves.toMatchObject({ searched: 1 });
		t.change({ movedOut: held });
		t.seen.set("n1", { repo: 2 });
		await expect(t.search()).resolves.toMatchObject({ searched: 1 });
	});

	it("lower counts seen before a move don't count after it", async () => {
		const t = setup({ movedOut: held });
		await t.list();
		t.seen.set("n1", { repo: 2, text: WORD });
		await t.search();
		t.clock.t += MINUTE;
		await t.search();
		t.seen.set("n1", { repo: 2, counts: { comments: 1 } });
		await t.search();
		t.change({ movedOut: LANDED });
		t.clock.t += 10 * MINUTE;
		t.seen.set("new-1", { counts: { comments: 1 } });
		await expect(t.search()).resolves.toMatchObject({ searched: 0 });
	});

	it("a failure before a move and one after it aren't two", async () => {
		const t = setup({ movedOut: held });
		await t.list();
		const fails = { is: { is: "try again", why: "GitHub gave no answer", smallest: true } } as const;
		t.seen.set("n1", fails);
		await t.search();
		t.change({ movedOut: LANDED });
		t.seen.set("new-1", fails);
		await expect(t.search()).resolves.toMatchObject({ unreadable: [] });
	});

	it("the one read longest ago first", async () => {
		const t = setup({ movedOut: records(15) });
		await t.list();
		for (let n = 1; n <= 15; n++) t.seen.set(`new-${n}`, { text: WORD });
		t.step.ms = MINUTE;
		for (let call = 1; call <= 3; call++) await t.search();
		t.gh.issueHistories.mockClear();
		await t.search();
		expect(t.asked()[0]).toBe("new-11");
	});
});

describe("text written into an issue after its search", () => {
	const rebuilt = { n1: { originalNumber: 1, resolution: "rebuilt", landedNumber: 1 } };
	const comment = { action: "comment_rebuild", issue_number: 1, comment: 5, body: "text" };

	it.each(["answered", "without an answer"])("a comment rebuilt, %s, makes the issue unsearched", async (how) => {
		const t = setup({ movedOut: rebuilt, rebuilt: { "1": "new-1" } });
		await t.list();
		await expect(t.search()).resolves.toMatchObject({ searched: 1, hits: [] });
		if (how !== "answered") vi.mocked(t.github.addComment).mockRejectedValueOnce(new Error("no answer"));
		await t.call(comment).catch(() => undefined);
		expect(t.record().search).toEqual({});
		t.seen.set("new-1", { comment: WORD });
		await expect(t.search()).resolves.toMatchObject({ searched: 1, hits: [{ issue: 1, in: ["comment"] }] });
	});

	it("so does the retry that finds it posted", async () => {
		const t = setup({ movedOut: rebuilt, rebuilt: { "1": "new-1" } });
		await t.list();
		vi.mocked(t.github.addComment).mockRejectedValueOnce(new Error("no answer"));
		await t.call(comment).catch(() => undefined);
		await t.search();
		const body = vi.mocked(t.github.addComment).mock.calls[0]?.[2] ?? "";
		vi.mocked(t.github.issueComments).mockResolvedValue([{ id: 9, body }] as never);
		await expect(t.call(comment)).resolves.toMatchObject({ adopted: true });
		expect(t.record().search).toEqual({});
	});

	it("so does an edit", async () => {
		const t = setup({ phase: "walked", movedOut: LANDED });
		await t.list();
		await expect(t.search()).resolves.toMatchObject({ searched: 1 });
		vi.mocked(t.github.issueBody).mockResolvedValue("text");
		await t.call({ action: "issue_edit", issue: 1, body: "text" });
		expect(t.record().search).toEqual({});
	});
});

describe("a chain that changes while it is read", () => {
	it("a session that runs out loses neither the results nor the answer", async () => {
		const t = setup({ movedOut: records(25) });
		await t.list();
		t.step.ms = 5_000_000;
		await expect(t.search()).resolves.toMatchObject({ searched: 10, of: 25 });
		expect(Object.keys(t.record().search)).toHaveLength(10);
	});

	it("an ended chain stops the reading", async () => {
		const t = setup({ movedOut: records(25) });
		await t.list();
		t.gh.issueHistories.mockImplementationOnce(async () => {
			t.change({ phase: "aborted" });
			return { issues: new Map(), rate: { ...t.rate } };
		});
		await expect(t.search()).rejects.toThrow(/no longer open/);
		expect(t.gh.issueHistories).toHaveBeenCalledTimes(1);
	});
});

describe("the list of the repo's issues", () => {
	const row = (number: number, more: Record<string, unknown> = {}) => ({ number, node_id: `I${number}`, ...more });
	const nodes = (pages: unknown[][], total = 0) => {
		const request = async (route: string, params: { page?: number }) => {
			if (route === "POST /graphql") return { data: { data: { repository: { hasIssuesEnabled: true, issues: { totalCount: total } } } } };
			const page = params.page ?? 1;
			return { data: pages[page - 1] ?? [], headers: { link: page < pages.length ? '<next>; rel="next"' : "" } };
		};
		return scrubGithub(() => ({ request }) as never, "example-org/holding").issueNodes("example-org/repo");
	};

	it("has every page, without the pull requests", async () => {
		await expect(nodes([[row(1), row(2, { pull_request: {} })], [row(3)]])).resolves.toEqual([
			{ number: 1, nodeId: "I1" },
			{ number: 3, nodeId: "I3" }
		]);
	});

	it("throws on a row without a node id", async () => {
		await expect(nodes([[{ number: 1 }]])).rejects.toThrow(/no number or node id/);
	});

	it("throws when it is empty and GitHub counts issues", async () => {
		await expect(nodes([[]], 3)).rejects.toThrow(/GitHub counts 3 issues/);
	});
});

describe("fewer entries than at the last good read", () => {
	const FEWER = { comments: 1 };
	const RENAMES = { renames: 0 };

	it.each([
		[
			"comments, short of ten minutes",
			[
				[FEWER, 0],
				[FEWER, 10 * MINUTE - 1]
			],
			false
		],
		[
			"comments, after ten minutes",
			[
				[FEWER, 0],
				[FEWER, 10 * MINUTE]
			],
			true
		],
		[
			"versions, short of ten minutes",
			[
				[{ versions: 2 }, 0],
				[{ versions: 2 }, MINUTE]
			],
			false
		],
		[
			"renames only, short of a minute",
			[
				[RENAMES, 0],
				[RENAMES, MINUTE - 1]
			],
			false
		],
		[
			"renames only, after a minute",
			[
				[RENAMES, 0],
				[RENAMES, MINUTE]
			],
			true
		],
		[
			"other counts the second time",
			[
				[FEWER, 0],
				[{ comments: 0 }, 10 * MINUTE]
			],
			false
		]
	] as const)("%s", async (_name, reads, believed) => {
		// A hit, so that every call reads it again.
		const t = setup();
		await t.list();
		t.seen.set("new-1", { text: WORD });
		await t.search();
		for (const [counts, later] of reads) {
			t.clock.t += later;
			t.seen.set("new-1", { counts });
			await t.search();
		}
		const entry = t.record().search["1"];
		expect(entry.result.words).toEqual(believed ? [] : [0]);
		expect("lower" in entry).toBe(!believed);
	});

	it.each([
		["a moved issue is held to the counts of where it was", {}, 0],
		["a rebuilt one is another issue", { rebuilt: true }, 1]
	])("%s", async (_name, { rebuilt }: { rebuilt?: boolean }, searched) => {
		const held = { originalNumber: 1, resolution: "in-holding" as const };
		const t = setup({ movedOut: { n1: held } });
		await t.list();
		t.seen.set("n1", { repo: 2 });
		await t.search();
		t.clock.t += MINUTE;
		await expect(t.search()).resolves.toMatchObject({ searched: 1 });
		const record = rebuilt
			? { ...held, resolution: "rebuilt", landedNumber: 1 }
			: { ...held, resolution: "transferred-back", landedNode: "new-1" };
		t.change({ movedOut: { n1: record }, ...(rebuilt ? { rebuilt: { "1": "new-1" } } : {}) });
		t.seen.set("new-1", { counts: { comments: 0, versions: 0, renames: 0 } });
		await expect(t.search()).resolves.toMatchObject({ searched });
	});
});

describe("the reader", () => {
	it("says when GitHub's points are back", async () => {
		const resetAt = "2026-12-01T11:00:00Z";
		const request = vi.fn(async (___route: string, ___params: { query: string }) => ({
			data: { data: { rateLimit: { remaining: 1, limit: 5000, resetAt }, nodes: [null] } }
		}));
		await expect(issueHistories({ request } as never, ["I1"], () => undefined)).resolves.toMatchObject({ rate: { resetAt } });
		expect(request.mock.calls[0]?.[1].query).toContain("resetAt");
	});
});
