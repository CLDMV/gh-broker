/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/report.ts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * What `gh-broker search` sends back (#536). It comes through the agent's user, so every field is checked here for its
 * form and size, and nothing of a value is passed on. A refusal names the field only.
 */

import { goneWiki, masked, OID, refsDigest, type Found, type FoundKind, type Searched } from "./git-search.ts";
import { isCount, isObject } from "./types.ts";
import type { WikiRefs } from "./wiki.ts";
import type { WordList } from "./words.ts";

export type SearchReport = Searched & { list: string; rules: string; wiki: Searched | null | "unsure" | "unread" };

const KINDS: Record<FoundKind, true> = { file: true, path: true, message: true, author: true, committer: true, tag: true, name: true };
const SEARCHED = ["counted", "unread", "found", "places", "refs"];

const isKind = (v: unknown): v is FoundKind => typeof v === "string" && Object.hasOwn(KINDS, v);

class Wrong {
	constructor(readonly field: string) {}
}
function wrong(field: string): never {
	throw new Wrong(field);
}

/** An object with no key but these. */
function object(value: unknown, keys: readonly string[], field: string): Record<string, unknown> {
	return isObject(value) && Object.keys(value).every((key) => keys.includes(key)) ? value : wrong(field);
}

const count = (value: unknown, field: string): number => (isCount(value) ? value : wrong(field));
const matching = (value: unknown, form: RegExp, field: string): string =>
	typeof value === "string" && form.test(value) ? value : wrong(field);

/** What one search found, of the repo or of its wiki; `at` goes before a field's name. */
function searched(held: Record<string, unknown>, list: WordList, at: string): Searched {
	const counted = object(held.counted, ["commits", "files", "refs"], `${at}counted`);
	const unread = object(held.unread, ["binary", "lfs", "large", "encoding", "commits", "tags"], `${at}unread`);
	const seen = (key: string): number => count(counted[key], `${at}counted.${key}`);
	const missed = (key: string): number => count(unread[key], `${at}unread.${key}`);
	const { found } = held;
	if (!Array.isArray(found) || found.length > 40) wrong(`${at}found`);
	const places = count(held.places, `${at}places`);
	if (places < found.length) wrong(`${at}places`);
	return {
		counted: { commits: seen("commits"), files: seen("files"), refs: seen("refs") },
		unread: {
			binary: missed("binary"),
			lfs: missed("lfs"),
			large: missed("large"),
			encoding: missed("encoding"),
			commits: missed("commits"),
			tags: missed("tags")
		},
		found: found.map((value: unknown, i): Found => {
			const name = `${at}found[${i}]`;
			const { kind, path, commit, words } = object(value, ["kind", "path", "commit", "words"], name);
			if (!isKind(kind)) wrong(`${name}.kind`);
			const many = count(words, `${name}.words`);
			if (many < 1 || many > list.words.length) wrong(`${name}.words`);
			if (path !== undefined && (typeof path !== "string" || path.length > 500)) wrong(`${name}.path`);
			return {
				kind,
				...(path === undefined ? {} : { path: masked(list, Buffer.from(path)) }),
				...(commit === undefined ? {} : { commit: matching(commit, OID, `${name}.commit`) }),
				words: many
			};
		}),
		places,
		refs: matching(held.refs, /^[0-9a-f]{64}$/, `${at}refs`)
	};
}

/** The report as it is saved, its paths masked again with `list`, or the field that isn't in form. */
export function readReport(value: unknown, list: WordList): { report: SearchReport } | { field: string } {
	try {
		const held = object(value, ["list", "rules", "wiki", ...SEARCHED], "report");
		const given = held.wiki;
		let wiki: SearchReport["wiki"];
		if (given === null || given === "unsure" || given === "unread") wiki = given;
		else {
			const part = object(given, SEARCHED, "wiki");
			if (!SEARCHED.every((key) => key in part)) wrong("wiki");
			wiki = searched(part, list, "wiki.");
		}
		const listId = matching(held.list, /^[0-9a-f]{32}$/, "list");
		const rules = matching(held.rules, /^[0-9a-f]{64}$/, "rules");
		return { report: { list: listId, rules, ...searched(held, list, ""), wiki } };
	} catch (err) {
		if (err instanceof Wrong) return { field: err.field };
		throw err;
	}
}

export type WikiVerdict = "same" | "unsure" | "unread" | null;

/**
 * What is saved for the wiki: what the command said, held against the broker's own read. `repo` is what GitHub says of
 * the repo. Undefined when the two don't agree. A report that already says the wiki wasn't read isn't asked about.
 */
export async function wikiVerdict(
	said: SearchReport["wiki"],
	read: () => Promise<WikiRefs>,
	repo: { private: boolean; hasWiki: boolean }
): Promise<{ verdict: WikiVerdict } | undefined> {
	if (typeof said === "string") return { verdict: said };
	const found = await read();
	if (found === "unread") return { verdict: "unread" };
	if (found === "absent") return said ? undefined : { verdict: goneWiki(repo.private, repo.hasWiki) };
	return said && refsDigest(found.refs) === said.refs ? { verdict: "same" } : undefined;
}
