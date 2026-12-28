/** Reading issues with their earlier texts and titles (#536). */

import { describe, expect, it, vi } from "vitest";
import { scrubGithub } from "../src/scrub/github.ts";
import { issueHistories, type IssueHistory } from "../src/scrub/history.ts";

type Version = { diff: string | null; deletedAt?: string };
type Comment = { body: string; versions?: Version[]; over?: Record<string, unknown> };
type Issue = {
	title?: string;
	body?: string;
	versions?: Version[];
	comments?: Comment[];
	renames?: Array<[string, string]>;
	/** Fields of the node as GitHub gives them, over the ones made from the rest. */
	over?: Record<string, unknown>;
	/** Added to every count of the renames, and to `totalCount` alone. */
	miscount?: number;
	otherEvents?: number;
};
type Variables = {
	ids?: string[];
	id?: string;
	first?: number;
	versions?: number;
	comments?: number;
	inner?: number;
	renames?: number;
	after?: string | null;
};
type Envelope = { data?: Record<string, unknown>; errors?: Array<Record<string, unknown>> };
type Request = { query: string; variables: Variables };

const page = (list: unknown[], first: number, after: string | null | undefined, count = list.length) => {
	const from = Number(after ?? 0);
	const nodes = list.slice(from, from + first);
	return { totalCount: count, nodes, pageInfo: { hasNextPage: from + first < list.length, endCursor: String(from + nodes.length) } };
};
const versionsOf = (versions: Version[] = [], first: number, after?: string | null) =>
	page(
		versions.map((v, i) => ({ id: `v${i}`, deletedAt: v.deletedAt ?? null, diff: v.diff })),
		first,
		after
	);
const edited = (versions: Version[] = []) => ({
	lastEditedAt: versions.length > 0 ? "2026-11-02T00:00:00Z" : null,
	includesCreatedEdit: versions.length > 0
});

const commentsOf = (id: string, issue: Issue, first: number, inner: number, after?: string | null) =>
	page(
		(issue.comments ?? []).map((c, i) => ({
			id: `${id}.c${i}`,
			body: c.body,
			...edited(c.versions),
			userContentEdits: versionsOf(c.versions, inner),
			...c.over
		})),
		first,
		after
	);
/** As GitHub counts them, `filteredCount` is what is left from the cursor on. */
const renamesOf = (issue: Issue, first: number, after?: string | null) => {
	const nodes = (issue.renames ?? []).map(([previousTitle, currentTitle], i) => ({ id: `r${i}`, previousTitle, currentTitle }));
	const count = nodes.length + (issue.miscount ?? 0);
	return { ...page(nodes, first, after, count + (issue.otherEvents ?? 0)), filteredCount: count - Number(after ?? 0) };
};
const bare = (id: string, issue: Issue) => ({
	id,
	number: 7,
	title: issue.title ?? "a title",
	body: issue.body ?? "a text",
	createdAt: "2026-11-01T00:00:00Z",
	...edited(issue.versions),
	locked: false,
	activeLockReason: null,
	repository: { databaseId: 11 },
	...issue.over
});

/** GitHub with these issues. `answer` may replace an answer; it may throw. */
function github(issues: Record<string, Issue>, answer?: (request: Request, usual: () => Envelope) => Envelope) {
	const usual = ({ query, variables: v }: Request): Envelope => {
		const rateLimit = { remaining: 4000, limit: 5000 };
		if (v.ids === undefined && v.id === undefined) return { data: { rateLimit } };
		if (v.ids) {
			const nodes = v.ids.map((id) => {
				const issue = issues[id];
				if (!issue) return null;
				if (!query.includes("timelineItems")) return bare(id, issue);
				return {
					...bare(id, issue),
					userContentEdits: versionsOf(issue.versions, v.versions!),
					comments: commentsOf(id, issue, v.comments!, v.inner!),
					timelineItems: renamesOf(issue, v.renames!),
					...issue.over
				};
			});
			return { data: { rateLimit, nodes } };
		}
		const [id = "", comment] = v.id!.split(".c");
		const issue = issues[id]!;
		let node: Record<string, unknown>;
		if (query.includes("comments(")) node = { comments: commentsOf(id, issue, v.first!, v.inner!, v.after) };
		else if (query.includes("timelineItems(")) node = { timelineItems: renamesOf(issue, v.first!, v.after) };
		else {
			const versions = comment === undefined ? issue.versions : issue.comments![Number(comment)]!.versions;
			node = { userContentEdits: versionsOf(versions, v.first!, v.after) };
		}
		return { data: { rateLimit, node } };
	};
	const request = vi.fn(async (_route: string, params: Request) => ({
		data: answer ? answer(params, () => usual(params)) : usual(params)
	}));
	const read = async (...ids: string[]) => issueHistories({ request } as never, ids, () => undefined);
	const one = async (id = "I1"): Promise<IssueHistory | undefined> => (await read(id)).issues.get(id);
	return { request, read, one, asked: () => request.mock.calls.map(([, p]) => p.variables) };
}

const httpError = (status: number) => Object.assign(new Error("secret text of GitHub"), { status, response: { status } });
const places = (history: IssueHistory | undefined) => (history?.is === "read" ? history.places : []);

describe("an issue", () => {
	const full: Issue = {
		title: "now",
		body: "text",
		versions: [{ diff: "text" }, { diff: "first text" }],
		comments: [{ body: "said", versions: [{ diff: "said" }, { diff: "said first" }] }, { body: "more" }],
		renames: [["old", "now"]]
	};

	it("gives every kind of text, and counts what it lists", async () => {
		const got = await github({ I1: full }).read("I1");
		expect(got.rate).toEqual({ remaining: 4000, limit: 5000 });
		expect(got.issues.get("I1")).toEqual({
			is: "read",
			node: "I1",
			number: 7,
			repoId: 11,
			createdAt: "2026-11-01T00:00:00Z",
			counts: { comments: 2, versions: 4, renames: 1 },
			places: [
				{ kind: "title", text: "now" },
				{ kind: "text", text: "text" },
				{ kind: "earlier text", text: "text" },
				{ kind: "earlier text", text: "first text" },
				{ kind: "comment", text: "said" },
				{ kind: "earlier comment", text: "said" },
				{ kind: "earlier comment", text: "said first" },
				{ kind: "comment", text: "more" },
				{ kind: "earlier title", text: "old" },
				{ kind: "earlier title", text: "now" }
			]
		});
	});

	it("is read to the end of its comments and of the versions of each", async () => {
		const versions = Array.from({ length: 60 }, (_, i) => ({ diff: `version ${i}` }));
		const comments = Array.from({ length: 101 }, (_, i) => ({ body: `comment ${i}`, ...(i === 100 ? { versions } : {}) }));
		const got = await github({ I1: { comments } }).one();
		expect(got).toMatchObject({ is: "read", counts: { comments: 101, versions: 60, renames: 0 } });
		expect(places(got)).toContainEqual({ kind: "comment", text: "comment 100" });
		expect(places(got)).toContainEqual({ kind: "earlier comment", text: "version 59" });
	});

	it("leaves out a deleted version without text, and reads one that still has it", async () => {
		const got = await github({
			I1: {
				versions: [
					{ diff: null, deletedAt: "2026-11-03T00:00:00Z" },
					{ diff: "still here", deletedAt: "2026-11-03T00:00:00Z" }
				]
			}
		}).one();
		expect(got).toMatchObject({ is: "read", counts: { versions: 2 } });
		expect(places(got).filter((p) => p.kind === "earlier text")).toEqual([{ kind: "earlier text", text: "still here" }]);
	});

	it("reads an empty text as a text", async () => {
		const got = await github({ I1: { body: "", versions: [{ diff: "" }] } }).one();
		expect(places(got)).toContainEqual({ kind: "earlier text", text: "" });
	});

	it("takes a list of versions that isn't there for a text never edited", async () => {
		await expect(github({ I1: { over: { userContentEdits: null } } }).one()).resolves.toMatchObject({ is: "read" });
	});

	it.each<[string, Issue]>([
		["a version without text that isn't deleted", { versions: [{ diff: null }] }],
		["an edit without a list", { over: { lastEditedAt: "2026-11-02T00:00:00Z", includesCreatedEdit: true, userContentEdits: null } }],
		["an edit without versions", { over: { lastEditedAt: "2026-11-02T00:00:00Z", includesCreatedEdit: true } }],
		["a missing first version", { versions: [{ diff: "a" }], over: { includesCreatedEdit: false } }],
		[
			"a comment's edit without versions",
			{ comments: [{ body: "b", over: { lastEditedAt: "2026-11-02T00:00:00Z", includesCreatedEdit: true } }] }
		],
		["a mistyped field", { over: { number: "7" } }],
		["another kind of node", { over: { id: undefined } }]
	])("can't be read with %s", async (_name, issue) => {
		await expect(github({ I1: issue }).one()).resolves.toMatchObject({ is: "unreadable" });
	});

	it.each([0, 3])("has its renames counted by either count, with %i other events", async (otherEvents) => {
		await expect(github({ I1: { renames: [["a", "b"]], otherEvents } }).one()).resolves.toMatchObject({ counts: { renames: 1 } });
	});

	it("is read a second time where the entries don't add up, and then can't be read", async () => {
		const g = github({ I1: { renames: [["a", "b"]], miscount: 1 } });
		await expect(g.one()).resolves.toMatchObject({ is: "unreadable" });
		expect(g.request).toHaveBeenCalledTimes(2);
	});

	it("is read when the second count is right", async () => {
		const issue: Issue = { renames: [["a", "b"]], miscount: 1 };
		const g = github({ I1: issue }, (_request, usual) => {
			const got = usual();
			delete issue.miscount;
			return got;
		});
		await expect(g.one()).resolves.toMatchObject({ is: "read" });
		expect(g.request).toHaveBeenCalledTimes(2);
	});

	type Listed = { totalCount: number; filteredCount?: number; nodes: Array<{ id: string }>; pageInfo: { hasNextPage: boolean } };
	const list = (got: Envelope, field: string): Listed | undefined => (got.data?.node as Record<string, Listed> | undefined)?.[field];
	const comments = Array.from({ length: 60 }, (_, i) => ({ body: `comment ${i}` }));
	const renames = (count: number) => Array.from({ length: count }, (_, i): [string, string] => [`title ${i}`, `title ${i + 1}`]);

	it("can't be read where the total changes between pages", async () => {
		const g = github({ I1: { comments } }, (_request, usual) => {
			const got = usual();
			const later = list(got, "comments");
			if (later) later.totalCount = 61;
			return got;
		});
		await expect(g.one()).resolves.toMatchObject({ is: "unreadable" });
	});

	it("can't be read where a list gives an entry twice", async () => {
		const g = github({ I1: { comments } }, (_request, usual) => {
			const got = usual();
			const later = list(got, "comments")?.nodes[0];
			if (later) later.id = "I1.c0";
			return got;
		});
		await expect(g.one()).resolves.toMatchObject({ is: "unreadable" });
	});

	it("reads renames over two pages, counted by the first of them", async () => {
		await expect(github({ I1: { renames: renames(60), otherEvents: 3 } }).one()).resolves.toMatchObject({ counts: { renames: 60 } });
	});

	it("can't be read where a later page of renames holds none of the rest", async () => {
		const g = github({ I1: { renames: renames(100), otherEvents: 3 } }, (_request, usual) => {
			const got = usual();
			const later = list(got, "timelineItems");
			if (later) Object.assign(later, { nodes: [], pageInfo: { hasNextPage: false, endCursor: "50" } });
			return got;
		});
		await expect(g.one()).resolves.toMatchObject({ is: "unreadable" });
	});

	it("marks a lock reason the broker doesn't know", async () => {
		const got = await github({ I1: { over: { locked: true, activeLockReason: "OTHER" } } }).one();
		expect(got).toMatchObject({ is: "read", lock: { reason: null, unknown: true } });
	});
});

describe("several issues", () => {
	const three = { I1: {}, I2: {}, I3: {} };
	const states = (got: { issues: Map<string, IssueHistory> }) => Object.fromEntries([...got.issues].map(([id, h]) => [id, h.is]));

	it("are asked for ten at a time", async () => {
		const ids = Array.from({ length: 11 }, (_, i) => `I${i}`);
		const g = github(Object.fromEntries(ids.map((id) => [id, {}])));
		await g.read(...ids);
		expect(g.asked().map((v) => v.ids?.length)).toEqual([10, 1]);
	});

	it("say which one GitHub doesn't find", async () => {
		const g = github(three, (_request, usual) => ({ ...usual(), errors: [{ type: "NOT_FOUND", path: ["nodes", 1] }] }));
		expect(states(await g.read("I1", "I2", "I3"))).toEqual({ I1: "read", I2: "missing", I3: "read" });
		expect(g.request).toHaveBeenCalledTimes(1);
	});

	it("keep an error that names one of them to that one", async () => {
		const g = github(three, ({ variables }, usual) => {
			const at = variables.ids?.indexOf("I2") ?? -1;
			return at < 0 ? usual() : { ...usual(), errors: [{ type: "SERVICE_UNAVAILABLE", path: ["nodes", at, "comments"] }] };
		});
		const got = await g.read("I1", "I2", "I3");
		expect(states(got)).toEqual({ I1: "read", I2: "try again", I3: "read" });
		expect(g.asked().filter((v) => v.ids?.includes("I1"))).toHaveLength(1);
		expect(got.issues.get("I2")).toMatchObject({ smallest: true });
	});

	it("are halved on an error beside the data that names none", async () => {
		const g = github(three, ({ variables }, usual) =>
			(variables.ids?.length ?? 1) > 1 ? { ...usual(), errors: [{ message: "Something went wrong" }] } : usual()
		);
		expect(states(await g.read("I1", "I2", "I3"))).toEqual({ I1: "read", I2: "read", I3: "read" });
	});

	it("are halved, then asked for in smaller pages, then list by list, and only that one is the smallest", async () => {
		const g = github({ I1: {}, I2: {} }, ({ variables }, usual) => {
			if (variables.ids?.includes("I1")) throw httpError(502);
			return usual();
		});
		const got = await g.read("I1", "I2");
		expect(
			g
				.asked()
				.filter((v) => v.ids?.includes("I1"))
				.map((v) => [v.ids!.length, v.versions])
		).toEqual([
			[2, 100],
			[1, 100],
			[1, 25],
			[1, undefined]
		]);
		expect(got.issues.get("I1")).toEqual({ is: "try again", why: "GitHub answered 502", smallest: true });
		expect(got.issues.get("I2")).toMatchObject({ is: "read" });
	});

	it("are read list by list where only that works", async () => {
		const g = github({ I1: { versions: [{ diff: "a" }], comments: [{ body: "b" }], renames: [["c", "d"]] } }, ({ query }, usual) => {
			if (query.includes("nodes(ids") && query.includes("timelineItems")) throw new Error("timed out");
			return usual();
		});
		await expect(g.one()).resolves.toMatchObject({ is: "read", counts: { comments: 1, versions: 1, renames: 1 } });
	});

	it("stop at a rate limit, and nothing is asked for again", async () => {
		const ids = Array.from({ length: 25 }, (_, i) => `I${i}`);
		const g = github(Object.fromEntries(ids.map((id) => [id, {}])), ({ variables }, usual) =>
			variables.ids?.includes("I10") ? { errors: [{ type: "RATE_LIMITED" }] } : usual()
		);
		const got = await g.read(...ids);
		expect(g.request).toHaveBeenCalledTimes(2);
		expect(got.issues.get("I9")).toMatchObject({ is: "read" });
		for (const id of ["I10", "I24"]) expect(got.issues.get(id)).toMatchObject({ is: "try again", smallest: false });
	});

	it.each([403, 429, 401])("stop at an answer %i", async (status) => {
		const g = github(three, () => {
			throw httpError(status);
		});
		const got = await g.read("I1", "I2", "I3");
		expect(g.request).toHaveBeenCalledTimes(1);
		const refused = 'GitHub refused the scrub token as expired or revoked (401); renew it with: "sudo gh-broker scrub renew"';
		expect(got.issues.get("I3")).toEqual({ is: "try again", why: status === 401 ? refused : `GitHub answered ${status}`, smallest: false });
	});

	it.each<[string, () => Error]>([
		["no answer", () => new Error("timed out")],
		["a server error", () => httpError(503)]
	])("aren't called the smallest where GitHub gives %s to everything", async (_name, failure) => {
		const g = github(three, () => {
			throw failure();
		});
		const got = await g.read("I1", "I2", "I3");
		for (const id of ["I1", "I2", "I3"]) expect(got.issues.get(id)).toMatchObject({ is: "try again", smallest: false });
	});

	it("ask for a new signal before every request", async () => {
		const signal = vi.fn(() => undefined);
		const g = github({ I1: { comments: Array.from({ length: 60 }, () => ({ body: "b" })) } });
		await issueHistories({ request: g.request } as never, ["I1"], signal);
		expect(g.request).toHaveBeenCalledTimes(2);
		expect(signal).toHaveBeenCalledTimes(2);
	});

	it("are read through the scrub's GitHub calls", async () => {
		const g = github({ I1: {} });
		const got = await scrubGithub(() => ({ request: g.request }) as never, "example-org/holding").issueHistories(["I1"]);
		expect(got.issues.get("I1")).toMatchObject({ is: "read" });
	});
});
