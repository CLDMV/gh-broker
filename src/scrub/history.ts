/**
 * Issues read by node id with every text they hold, the earlier ones too (#536): title, text, comments, the versions
 * of both and the titles of each rename. It knows no list, state or earlier result.
 */

import { tokenRefused } from "../core/verbs/scrub/token-refused.ts";
import type { Octokit } from "@octokit/core";
import {
	answerStatus,
	gql,
	gqlArray,
	gqlNumber,
	gqlObject,
	gqlString,
	GraphqlReadError,
	recordOf,
	repeated
} from "../core/verbs/scrub/rest.ts";
import { lockIn } from "./lock-read.ts";
import type { ReadLock } from "./types.ts";
import type { Place } from "./words.ts";

export type IssueHistory =
	| {
			is: "read";
			node: string;
			number: number;
			repoId: number;
			createdAt: string;
			lock?: ReadLock;
			places: Place[];
			counts: { comments: number; versions: number; renames: number };
	  }
	/** GitHub says NOT_FOUND for exactly this node. */
	| { is: "missing" }
	/** A complete answer, but something in it can't be read. */
	| { is: "unreadable"; why: string }
	/** `smallest`: this issue alone, read in the smallest pieces, still failed. */
	| { is: "try again"; why: string; smallest: boolean };

export type IssueHistories = {
	issues: Map<string, IssueHistory>;
	/** The hour's points as the last answer gave them; `resetAt` is when they are back. */
	rate?: { remaining: number; limit: number; resetAt?: string };
};

type Signal = () => { signal?: AbortSignal } | undefined;
type Fields = Record<string, unknown>;

/** How much one request asks for. `split`: the issue without its lists, each then read by itself. */
type Level = { versions: number; comments: number; inner: number; renames: number; split: boolean };

const GROUP = 10;
const LEVELS: readonly Level[] = [
	{ versions: 100, comments: 50, inner: 10, renames: 50, split: false },
	{ versions: 25, comments: 10, inner: 5, renames: 25, split: false },
	{ versions: 25, comments: 10, inner: 5, renames: 25, split: true }
];

const ISSUES = `query($ids:[ID!]!$versions:Int!$comments:Int!$inner:Int!$renames:Int!){rateLimit{remaining limit resetAt}nodes(ids:$ids){... on Issue{
 id number title body createdAt lastEditedAt includesCreatedEdit locked activeLockReason repository{databaseId}
 userContentEdits(first:$versions){totalCount nodes{id deletedAt diff}pageInfo{hasNextPage endCursor}}
 comments(first:$comments){totalCount nodes{id body lastEditedAt includesCreatedEdit
  userContentEdits(first:$inner){totalCount nodes{id deletedAt diff}pageInfo{hasNextPage endCursor}}}pageInfo{hasNextPage endCursor}}
 timelineItems(first:$renames itemTypes:[RENAMED_TITLE_EVENT]){totalCount filteredCount nodes{... on RenamedTitleEvent{id previousTitle currentTitle}}pageInfo{hasNextPage endCursor}}}}}`;

const BARE_ISSUES = `query($ids:[ID!]!){rateLimit{remaining limit resetAt}nodes(ids:$ids){... on Issue{
 id number title body createdAt lastEditedAt includesCreatedEdit locked activeLockReason repository{databaseId}}}}`;

const VERSIONS = `query($id:ID!$first:Int!$after:String){rateLimit{remaining limit resetAt}node(id:$id){
 ... on Issue{userContentEdits(first:$first after:$after){totalCount nodes{id deletedAt diff}pageInfo{hasNextPage endCursor}}}
 ... on IssueComment{userContentEdits(first:$first after:$after){totalCount nodes{id deletedAt diff}pageInfo{hasNextPage endCursor}}}}}`;

const COMMENTS = `query($id:ID!$first:Int!$inner:Int!$after:String){rateLimit{remaining limit resetAt}node(id:$id){... on Issue{
 comments(first:$first after:$after){totalCount nodes{id body lastEditedAt includesCreatedEdit
  userContentEdits(first:$inner){totalCount nodes{id deletedAt diff}pageInfo{hasNextPage endCursor}}}pageInfo{hasNextPage endCursor}}}}}`;

const RENAMES = `query($id:ID!$first:Int!$after:String){rateLimit{remaining limit resetAt}node(id:$id){... on Issue{
 timelineItems(first:$first after:$after itemTypes:[RENAMED_TITLE_EVENT]){totalCount filteredCount nodes{... on RenamedTitleEvent{id previousTitle currentTitle}}pageInfo{hasNextPage endCursor}}}}}`;

const ALIVE = `query{rateLimit{remaining limit resetAt}}`;

/** A request that may work with less in it. The message is the kind of failure, never a text of GitHub's.
 * `silent`: GitHub gave no answer to it, which an outage does to any request. */
class TooHeavy extends Error {
	constructor(
		message: string,
		readonly silent = false
	) {
		super(message);
	}
}
/** No further request is made. */
class Stopped extends Error {}
/** The entries read don't add up to GitHub's count. */
class Incomplete extends Error {}

class Reader {
	readonly issues = new Map<string, IssueHistory>();
	rate: IssueHistories["rate"];
	private readonly reread = new Set<string>();

	constructor(
		private readonly octokit: Octokit,
		private readonly signal: Signal
	) {}

	/** Reads the issues at one level; what fails is asked for again with less. */
	async group(ids: string[], level: number): Promise<void> {
		const size = LEVELS[level] ?? LEVELS[0];
		if (!size) return;
		const { split, ...sizes } = size;
		let answer: Awaited<ReturnType<Reader["ask"]>>;
		try {
			answer = await this.ask(split ? BARE_ISSUES : ISSUES, split ? { ids } : { ids, ...sizes });
		} catch (err) {
			if (err instanceof TooHeavy) return this.smaller(ids, level, err);
			throw err;
		}
		const nodes = answer.data?.nodes;
		const own = new Map<number, Fields[]>();
		let whole = !Array.isArray(nodes);
		for (const error of answer.errors) {
			const path = Array.isArray(error.path) ? error.path : [];
			const index: unknown = path[1];
			if (path[0] === "nodes" && typeof index === "number") own.set(index, [...(own.get(index) ?? []), error]);
			else whole = true;
		}
		if (whole || !Array.isArray(nodes)) return this.smaller(ids, level, new TooHeavy("GitHub sent an error beside the data, or no data"));
		for (const [index, id] of ids.entries()) {
			const errors = own.get(index);
			if (!errors) await this.one(id, nodes[index], level, size);
			else if (errors.every((e) => e.type === "NOT_FOUND" && Array.isArray(e.path) && e.path.length === 2))
				this.issues.set(id, { is: "missing" });
			else await this.smaller([id], level, new TooHeavy("GitHub sent an error beside the data"));
		}
	}

	private async smaller(ids: string[], level: number, cause: TooHeavy): Promise<void> {
		if (ids.length > 1) {
			const half = Math.ceil(ids.length / 2);
			await this.group(ids.slice(0, half), level);
			await this.group(ids.slice(half), level);
		} else if (level + 1 < LEVELS.length) await this.group(ids, level + 1);
		else {
			if (cause.silent) await this.answers(cause.message);
			for (const id of ids) this.issues.set(id, { is: "try again", why: cause.message, smallest: true });
		}
	}

	/** Stops the read where GitHub doesn't answer a request with nothing in it either: then no issue is to blame. */
	private async answers(why: string): Promise<void> {
		try {
			await this.ask(ALIVE, {});
		} catch (err) {
			if (err instanceof TooHeavy) throw new Stopped(why);
			throw err;
		}
	}

	private async one(id: string, value: unknown, level: number, size: Level): Promise<void> {
		const node = recordOf(value);
		// A node of another kind comes back without the fields.
		if (!node || typeof node.id !== "string") {
			this.issues.set(id, { is: "unreadable", why: "GitHub shows no issue there" });
			return;
		}
		try {
			this.issues.set(id, await this.history(id, node, size));
		} catch (err) {
			if (err instanceof TooHeavy) return this.smaller([id], level, err);
			if (err instanceof GraphqlReadError) this.issues.set(id, { is: "unreadable", why: err.message });
			else if (!(err instanceof Incomplete)) throw err;
			else if (this.reread.has(id)) this.issues.set(id, { is: "unreadable", why: "a list doesn't hold as many entries as GitHub counts" });
			else {
				this.reread.add(id);
				await this.group([id], level);
			}
		}
	}

	private async history(id: string, node: Fields, size: Level): Promise<IssueHistory> {
		const nodeId = gqlString(node, "id", "issue");
		const places: Place[] = [
			{ kind: "title", text: gqlString(node, "title", "issue") },
			{ kind: "text", text: gqlString(node, "body", "issue") }
		];
		let versions = await this.versions(nodeId, node, "earlier text", size.versions, places);
		const comments = await this.entries(node.comments, ["totalCount"], (after) =>
			this.follow(COMMENTS, { id: nodeId, first: size.comments, inner: size.inner, after }, "comments")
		);
		for (const comment of comments) {
			places.push({ kind: "comment", text: gqlString(comment, "body", "comment") });
			versions += await this.versions(gqlString(comment, "id", "comment"), comment, "earlier comment", size.versions, places);
		}
		// Which of the two counts leaves the other events of a timeline out isn't documented: the entries have to be
		// as many as one of them. Neither can be smaller than the renames there are.
		const renames = await this.entries(node.timelineItems, ["totalCount", "filteredCount"], (after) =>
			this.follow(RENAMES, { id: nodeId, first: size.renames, after }, "timelineItems")
		);
		for (const rename of renames)
			for (const field of ["previousTitle", "currentTitle"])
				places.push({ kind: "earlier title", text: gqlString(rename, field, "rename") });
		return {
			is: "read",
			node: id,
			number: gqlNumber(node, "number", "issue"),
			repoId: gqlNumber(gqlObject(node.repository, "issue.repository"), "databaseId", "issue.repository"),
			createdAt: gqlString(node, "createdAt", "issue"),
			...lockIn(node),
			places,
			counts: { comments: comments.length, versions, renames: renames.length }
		};
	}

	/** Adds the earlier versions of one text to the places, and says how many are listed. */
	private async versions(id: string, owner: Fields, kind: string, first: number, places: Place[]): Promise<number> {
		const fetch = (after: string | null): Promise<unknown> => this.follow(VERSIONS, { id, first, after }, "userContentEdits");
		const page = owner.userContentEdits === undefined ? await fetch(null) : owner.userContentEdits;
		const edited = owner.lastEditedAt !== null;
		const listed = page === null ? [] : await this.entries(page, ["totalCount"], fetch);
		if (edited && listed.length === 0) throw new GraphqlReadError("a text was edited, but no versions of it are listed");
		if (edited && owner.includesCreatedEdit !== true) throw new GraphqlReadError("the first version of an edited text is missing");
		for (const version of listed) {
			if (typeof version.diff === "string") places.push({ kind, text: version.diff });
			else if (typeof version.deletedAt !== "string") throw new GraphqlReadError("a version has no text and isn't marked as deleted");
		}
		return listed.length;
	}

	/** Every entry of one list, from its first page on (read too where it didn't come with its owner). `counts`: the
	 * fields of the first page one of which the entries have to be as many as; the first of them is the total. A later
	 * page's `filteredCount` is only what is left after its cursor, so just the total has to stay the same. */
	private async entries(first: unknown, counts: string[], fetch: (after: string | null) => Promise<unknown>): Promise<Fields[]> {
		let page = first === undefined ? await fetch(null) : first;
		const all: Fields[] = [];
		const cursors = new Set<string>();
		let totals: number[] | undefined;
		for (;;) {
			const list = gqlObject(page, "list");
			const nodes = gqlArray(list, "nodes", "list");
			for (const value of nodes) {
				const entry = recordOf(value);
				if (!entry) throw new Incomplete();
				all.push(entry);
			}
			const info = gqlObject(list.pageInfo, "list.pageInfo");
			totals ??= counts.map((name) => gqlNumber(list, name, "list"));
			if (gqlNumber(list, "totalCount", "list") !== totals[0]) throw new Incomplete();
			if (all.length > Math.max(...totals) || repeated(all.map((entry) => gqlString(entry, "id", "entry")))) throw new Incomplete();
			if (info.hasNextPage === false) {
				if (!totals.includes(all.length)) throw new Incomplete();
				return all;
			}
			const after = gqlString(info, "endCursor", "list.pageInfo");
			if (nodes.length === 0 || cursors.has(after)) throw new Incomplete();
			cursors.add(after);
			page = await fetch(after);
		}
	}

	/** One further page of a list of one node. */
	private async follow(query: string, variables: Fields, field: string): Promise<unknown> {
		const { data, errors } = await this.ask(query, variables);
		if (errors.length > 0) throw new TooHeavy("GitHub sent an error beside the data");
		return gqlObject(data?.node, "node")[field];
	}

	private async ask(query: string, variables: Fields): Promise<{ data: Fields | undefined; errors: Fields[] }> {
		let envelope: Awaited<ReturnType<typeof gql>>;
		try {
			envelope = await gql(this.octokit, query, variables, this.signal());
		} catch (err) {
			const status = answerStatus(err);
			if (status === undefined) throw new TooHeavy("GitHub gave no answer", true);
			if (status >= 500) throw new TooHeavy(`GitHub answered ${status}`, true);
			// A rate limit, or a refusal that the next request would meet too.
			throw new Stopped(tokenRefused(err, "scrub") ?? `GitHub answered ${status}`);
		}
		if (!envelope) throw new TooHeavy("GitHub's answer was empty", true);
		const errors = envelope.errors ?? [];
		if (errors.some((e) => e.type === "RATE_LIMITED")) throw new Stopped("GitHub's rate limit is reached");
		const rate = recordOf(envelope.data?.rateLimit);
		if (typeof rate?.remaining === "number" && typeof rate.limit === "number") {
			const resetAt = typeof rate.resetAt === "string" ? { resetAt: rate.resetAt } : {};
			this.rate = { remaining: rate.remaining, limit: rate.limit, ...resetAt };
		}
		return { data: envelope.data, errors };
	}
}

/** Reads the issues, ten in a request while GitHub takes that. `signal` is asked before every request. */
export async function issueHistories(octokit: Octokit, nodeIds: string[], signal: Signal): Promise<IssueHistories> {
	const reader = new Reader(octokit, signal);
	const ids = [...new Set(nodeIds)];
	try {
		for (let at = 0; at < ids.length; at += GROUP) await reader.group(ids.slice(at, at + GROUP), 0);
	} catch (err) {
		if (!(err instanceof Stopped)) throw err;
		for (const id of ids) if (!reader.issues.has(id)) reader.issues.set(id, { is: "try again", why: err.message, smallest: false });
	}
	return { issues: reader.issues, ...(reader.rate ? { rate: reader.rate } : {}) };
}
