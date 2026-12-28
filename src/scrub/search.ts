/**
 * What `issue_search` knows about a chain (#536): where each issue is now, what one read makes of the saved entry, which
 * issues are read next, and the answer by number. No I/O. A word never stands in anything made here, only its position.
 */

import type { IssueHistory } from "./history.ts";
import type { ChainRecord, SearchCounts, SearchEntry, SearchIn, SearchMark } from "./types.ts";
import { wordsIn, type WordList } from "./words.ts";
import { wordsInForce } from "./words-store.ts";

/** An issue of the old repo's own list. */
export type Listed = { number: number; nodeId: string };

/** One issue by its original number: where it is, and its node where that is known. */
export type Target = { number: number; in: SearchIn; node?: string; rebuilt?: true };

/** Fewer comments or versions are believed when the same counts come this long after they were first seen. Fewer renames
 * alone, which a move may drop, and the first read of an issue in holding, which GitHub may still be copying, after the
 * second time span. */
const FEWER_AFTER_MS = 10 * 60_000;
const AGAIN_AFTER_MS = 60_000;
/** Calls in a row that fail on one issue alone before it counts as unreadable. */
const FAILED_MOST = 2;

const placeOf = (chain: ChainRecord, key: string, record: ChainRecord["movedOut"][string]): Target => {
	const number = record.originalNumber;
	const known = (node: string | undefined): { node?: string } => (node ? { node } : {});
	// A move that isn't settled: the issue may have either of two ids.
	if (key.startsWith("pending:")) return { number, in: "holding" };
	switch (record.resolution) {
		case "in-holding":
			return { number, in: "holding", node: key };
		case "returned":
			return { number, in: "old", ...known(record.landedNode) };
		case "transferred-back":
			return { number, in: "new", ...known(record.landedNode) };
		case "rebuilt-pending":
		case "rebuilt":
			return { number, in: "new", rebuilt: true, ...known(chain.rebuilt[String(number)]) };
	}
};

/** Every issue there is to search, by original number: the recorded ones, and those of `listed` no record stands for. */
export function searchTargets(chain: ChainRecord, listed: readonly Listed[] = []): Target[] {
	const records = Object.entries(chain.movedOut);
	const targets = records.map(([key, record]) => placeOf(chain, key, record));
	const nodes = new Set(records.flatMap(([key, record]) => [key.replace(/^pending:/, ""), record.landedNode]));
	const numbers = new Set(targets.map((target) => target.number));
	for (const { number, nodeId } of listed)
		if (!numbers.has(number) && !nodes.has(nodeId)) targets.push({ number, in: "old", node: nodeId });
	return targets.sort((a, b) => a.number - b.number);
}

/** What the saved entry of an issue says for the list in force and the place the issue is in now. */
export function resultFor(chain: ChainRecord, target: Target): Pick<SearchEntry, "result" | "unreadable"> {
	const entry = chain.search?.[String(target.number)];
	const list = wordsInForce(chain)?.id;
	const still = <T extends SearchMark>(mark: T | undefined): T | undefined =>
		mark && mark.list === list && mark.in === target.in && mark.node === target.node ? mark : undefined;
	const result = still(entry?.result);
	const unreadable = still(entry?.unreadable);
	return { ...(result ? { result } : {}), ...(unreadable ? { unreadable } : {}) };
}

/** What one read of an issue is held to: the list, the repo its place is in and the time. */
export type ReadWith = { list: WordList; repo: number | null; now: number };

const sameCounts = (a: SearchCounts, b: SearchCounts): boolean =>
	a.comments === b.comments && a.versions === b.versions && a.renames === b.renames;

/** The saved entry after one read. Only a whole read replaces a result: an unreadable one stands beside it. */
export function entryAfter(
	was: SearchEntry,
	target: Target & { node: string },
	read: IssueHistory,
	{ list, repo, now }: ReadWith
): SearchEntry {
	const mark: SearchMark = { list: list.id, at: new Date(now).toISOString(), in: target.in, node: target.node };
	const unreadable = (why: string): SearchEntry => ({ ...was, unreadable: { ...mark, why } });
	if (read.is === "try again") {
		// Where GitHub answered nothing at all, no issue is to blame.
		if (!read.smallest) return was;
		const failed = { node: target.node, calls: (was.failed?.node === target.node ? was.failed.calls : 0) + 1 };
		return failed.calls < FAILED_MOST ? { ...was, failed } : { ...unreadable(read.why), failed };
	}
	if (read.is === "missing") return unreadable("GitHub shows no issue there");
	if (read.is === "unreadable") return unreadable(read.why);
	if (read.repoId !== repo) return unreadable("the issue isn't in the repo it should be in");
	const { failed: _failed, lower, unreadable: _unreadable, ...kept } = was;
	// A rebuilt issue is a new one, so only its own earlier counts say anything.
	const before = was.result && (!target.rebuilt || was.result.node === target.node) ? was.result.counts : undefined;
	const { counts } = read;
	const fewer = before && (counts.comments < before.comments || counts.versions < before.versions);
	const again = before ? counts.renames < before.renames : target.in === "holding";
	const wait = fewer ? FEWER_AFTER_MS : again ? AGAIN_AFTER_MS : 0;
	if (wait > 0) {
		const seen = lower?.node === target.node && sameCounts(lower.counts, counts) ? lower : { counts, at: mark.at, node: target.node };
		if (now - Date.parse(seen.at) < wait) return { ...was, failed: undefined, lower: seen };
	}
	const hits = wordsIn(list, read.places);
	const words = [...new Set(hits.flatMap((hit) => hit.words))].sort((a, b) => a - b);
	return { ...kept, result: { ...mark, words, kinds: hits.map((hit) => hit.kind), counts } };
}

type Known = Target & { node: string };
const isKnown = (target: Target): target is Known => target.node !== undefined;

const found = <T extends Target>(chain: ChainRecord, target: T) => {
	const { result, unreadable } = resultFor(chain, target);
	return { target, searched: Boolean(result ?? unreadable), hit: result && result.words.length > 0 ? result : undefined, unreadable };
};

/** Whether an issue with a known node has no result yet. */
export const moreToRead = (chain: ChainRecord, targets: readonly Target[]): boolean =>
	targets.filter(isKnown).some((target) => !found(chain, target).searched);

/** The issues to read now: those with no result, and once there are none, those with a hit or that couldn't be read, the
 * one read longest ago first. */
export function toRead(chain: ChainRecord, targets: readonly Target[]): Known[] {
	const known = targets.filter(isKnown).map((target) => found(chain, target));
	const open = known.filter((issue) => !issue.searched);
	if (open.length > 0) return open.map((issue) => issue.target);
	const readAt = ({ target }: { target: Target }): string => {
		const { result, unreadable } = resultFor(chain, target);
		return (unreadable ?? result)?.at ?? "";
	};
	const again = known.filter((issue) => issue.hit ?? issue.unreadable);
	return again.sort((a, b) => readAt(a).localeCompare(readAt(b))).map((issue) => issue.target);
}

/** The chain without what was found in an issue: for the save before text is written into it. */
export function withoutSearch(chain: ChainRecord, original: number | undefined): ChainRecord {
	if (original === undefined || !chain.search?.[String(original)]) return chain;
	const { [String(original)]: _dropped, ...search } = chain.search;
	return { ...chain, search };
}

/** Why a call stopped early: GitHub's points, with when they are back, or what GitHub answered. */
export type Paused = { points: string } | { stopped: string };

/** The answer: every issue by number, every word by its position counted from 1. */
export function searchReport(chain: ChainRecord, targets: readonly Target[], paused?: Paused) {
	const issues = targets.map((target) => found(chain, target));
	const hits = issues.flatMap(({ target, hit }) =>
		hit ? [{ issue: target.number, words: hit.words.map((word) => word + 1), in: hit.kinds }] : []
	);
	const unreadable = issues.flatMap(({ target, unreadable: mark }) => (mark ? [{ issue: target.number, why: mark.why }] : []));
	const open = issues.filter((issue) => !issue.searched).map(({ target }) => target);
	const lost = open.filter((target) => target.node === undefined).length;
	const words = Array.from({ length: wordsInForce(chain)?.count ?? 0 }, (_, i) => ({
		word: i + 1,
		issues: hits.filter((hit) => hit.words.includes(i + 1)).length
	}));
	const more = moreToRead(chain, targets);
	const why = !paused
		? []
		: "stopped" in paused
			? [`The read stopped: ${paused.stopped}.`]
			: [`GitHub's GraphQL points are nearly used up; they are back at ${paused.points}.`];
	const call = !more ? [] : paused && "points" in paused ? ["Call it again after that."] : ["Call it again."];
	const text = [
		`searched ${targets.length - open.length} of ${targets.length}: ${hits.length} hold a listed word, ${unreadable.length} can't be read.`,
		...(lost > 0 ? [`${lost} can't be looked up: their move isn't settled, or GitHub's id for them isn't on record.`] : []),
		...why,
		...call
	].join(" ");
	const proposal = chain.words?.proposed
		? { proposal: "another list was sent after the delete; it isn't approved yet, so it isn't searched" }
		: {};
	const notSearched = open.map((target) => target.number);
	return { text, searched: targets.length - open.length, of: targets.length, hits, unreadable, notSearched, words, ...proposal };
}
