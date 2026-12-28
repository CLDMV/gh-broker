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

type Moved = ChainRecord["movedOut"][string];

/** Whether a record's issue came back as a new one, not by a move. */
export const isRebuilt = (record: Moved): boolean => record.resolution === "rebuilt" || record.resolution === "rebuilt-pending";

/** GitHub's id of the issue a move back or a rebuild made, where it is on record. */
export function landedNodeOf(chain: ChainRecord, record: Moved): string | undefined {
	return (isRebuilt(record) ? chain.rebuilt[String(record.originalNumber)] : record.landedNode) || undefined;
}

/** An issue by its original number, with the one it landed on where that is another. */
export function issueName(chain: ChainRecord, original: number): string {
	const landed = Object.values(chain.movedOut).find((record) => record.originalNumber === original)?.landedNumber;
	return landed === undefined || landed === original ? `#${original}` : `#${original} (now #${landed})`;
}

const placeOf = (chain: ChainRecord, key: string, record: Moved): Target => {
	const number = record.originalNumber;
	const node = landedNodeOf(chain, record);
	const known = node ? { node } : {};
	// A move that isn't settled: the issue may have either of two ids.
	if (key.startsWith("pending:")) return { number, in: "holding" };
	switch (record.resolution) {
		case "in-holding":
			return { number, in: "holding", node: key };
		case "returned":
			return { number, in: "old", ...known };
		case "transferred-back":
			return { number, in: "new", ...known };
		case "rebuilt-pending":
		case "rebuilt":
			return { number, in: "new", rebuilt: true, ...known };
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

/** A rebuilt issue is a new one, so only its own earlier counts say anything. */
const countsBefore = (was: SearchEntry, target: Target): SearchCounts | undefined =>
	was.result && (!target.rebuilt || was.result.node === target.node) ? was.result.counts : undefined;

/** How long counts have to stand before a read that shows them is believed; 0 for at once. */
function waitFor(was: SearchEntry, target: Target, counts: SearchCounts): number {
	const before = countsBefore(was, target);
	if (before && (counts.comments < before.comments || counts.versions < before.versions)) return FEWER_AFTER_MS;
	return (before ? counts.renames < before.renames : target.in === "holding") ? AGAIN_AFTER_MS : 0;
}

/** When counts first seen as `lower` are due to be read again. */
const dueAt = (was: SearchEntry, target: Target, lower: { counts: SearchCounts; at: string }): number =>
	Date.parse(lower.at) + waitFor(was, target, lower.counts);

/** The saved entry after one read. Only a whole read replaces a result: an unreadable one stands beside it. */
export function entryAfter(
	was: SearchEntry,
	target: Target & { node: string },
	read: IssueHistory,
	{ list, repo, now }: ReadWith
): SearchEntry {
	const mark = { list: list.id, at: new Date(now).toISOString(), in: target.in, node: target.node };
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
	const { counts } = read;
	const wait = waitFor(was, target, counts);
	if (wait > 0) {
		const seen = lower?.node === target.node && sameCounts(lower.counts, counts) ? lower : { counts, at: mark.at, node: target.node };
		if (now - Date.parse(seen.at) < wait) return { ...was, failed: undefined, lower: seen };
	}
	const hits = wordsIn(list, read.places);
	const words = [...new Set(hits.flatMap((hit) => hit.words))].sort((a, b) => a - b);
	return { ...kept, result: { ...mark, words, kinds: hits.map((hit) => hit.kind), counts } };
}

/** Whether an issue may move, by one read of it. */
export type Clearance =
	| { is: "clear" }
	| { is: "hit"; words: number; in: string[] }
	/** `whole`: the read was complete, and something in the issue can't be read. */
	| { is: "unreadable"; why: string; whole: boolean }
	| { is: "again"; why: string; after?: string };

/** The entry to save after the read right before a move, and what that read says. Only a whole read of this one clears. */
export function clearance(was: SearchEntry, target: Target & { node: string }, read: IssueHistory, held: ReadWith) {
	const entry = entryAfter(was, target, read, held);
	const answer = ((): Clearance => {
		const { result, unreadable, lower } = entry;
		if (result && result !== was.result)
			return result.words.length > 0 ? { is: "hit", words: result.words.length, in: result.kinds } : { is: "clear" };
		if (unreadable && unreadable !== was.unreadable) return { is: "unreadable", why: unreadable.why, whole: read.is === "unreadable" };
		if (read.is === "try again") return { is: "again", why: `GitHub couldn't be read (${read.why})` };
		const after = lower && new Date(dueAt(was, target, lower)).toISOString();
		return { is: "again", why: "its history has to be read twice, at least a minute apart", after };
	})();
	return { entry, answer };
}

/** Why a move back isn't let through, and the way on. `open`: an earlier request of it got no answer. Never a word. */
export function keptBack(answer: Exclude<Clearance, { is: "clear" }>, open: boolean): string {
	const again = "Run issue_transfer_back again";
	const rebuild = "Write it again with issue_rebuild, then its comments with comment_rebuild.";
	if (answer.is === "again") return `${answer.why}. ${again}${answer.after ? ` after ${answer.after}` : ""}.`;
	if (answer.is === "unreadable") {
		// Where the read wasn't complete, the issue may be elsewhere: writing it again would make a second one.
		const unsure = `${again}. If this stays, look where the issue is before you write it again.`;
		return `it can't be read whole (${answer.why}). ${!answer.whole ? unsure : open ? `${again}.` : rebuild}`;
	}
	const kinds = [...new Set(answer.in)];
	const found = `${answer.words === 1 ? "1 listed word is" : `${answer.words} listed words are`} in: ${kinds.join(", ")}.`;
	// An earlier title can't be deleted by anybody.
	const earlier = kinds.every((kind) => kind === "earlier text" || kind === "earlier comment");
	const deletes = "deletes that version in the holding repo, and you run issue_transfer_back again.";
	if (!open) return `${found} ${rebuild}${earlier ? ` Or a person ${deletes}` : ""}`;
	if (kinds.some((kind) => kind.endsWith("title")))
		return `${found} A title stays in the issue's history, so this issue can't be moved. It has to be written again.`;
	const takes =
		"A person takes it out in the holding repo and deletes the earlier version that the edit leaves behind; then run issue_transfer_back again.";
	return `${found} ${earlier ? `A person ${deletes}` : takes}`;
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
	const readAt = (issue: (typeof known)[number]): string => (issue.unreadable ?? issue.hit)?.at ?? "";
	const again = known.filter((issue) => issue.hit ?? issue.unreadable);
	return again.sort((a, b) => readAt(a).localeCompare(readAt(b))).map((issue) => issue.target);
}

/** The chain without what was found in an issue: for the save before text is written into it. */
export function withoutSearch(chain: ChainRecord, original: number | undefined): ChainRecord {
	if (original === undefined || !chain.search?.[String(original)]) return chain;
	const { [String(original)]: _dropped, ...search } = chain.search;
	return { ...chain, search };
}

/** Why a call stopped early, and whether the next one has to wait. */
export type Paused = { why: string; later?: true };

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
	// Read, but not believed from one read: when the first of them is due.
	const due = open.flatMap((target) => {
		const entry = chain.search?.[String(target.number)];
		const lower = entry?.lower;
		return lower && lower.node === target.node ? [dueAt(entry, target, lower)] : [];
	});
	const wait = due.length > 0 ? [`Read, and to be read again after ${new Date(Math.min(...due)).toISOString()}: ${due.length}.`] : [];
	const later = paused?.later === true || due.length === open.length - lost;
	const call = !more ? [] : [later ? "Call it again after that." : "Call it again."];
	const text = [
		`searched ${targets.length - open.length} of ${targets.length}: ${hits.length} hold a listed word, ${unreadable.length} can't be read.`,
		...(lost > 0 ? [`${lost} can't be looked up: their move isn't settled, or GitHub's id for them isn't on record.`] : []),
		...wait,
		...(paused ? [paused.why] : []),
		...call
	].join(" ");
	const proposal = chain.words?.proposed
		? { proposal: "another list was sent after the delete; it isn't approved yet, so it isn't searched" }
		: {};
	const notSearched = open.map((target) => target.number);
	return { text, searched: targets.length - open.length, of: targets.length, hits, unreadable, notSearched, words, ...proposal };
}

/** What the search says about the moved issues, by number; undefined without a list in force that has words. */
export function standing(chain: ChainRecord) {
	if (!wordsInForce(chain)?.count) return undefined;
	const { hits, unreadable, notSearched } = searchReport(chain, searchTargets(chain));
	return { hits, unreadable, notSearched };
}

/** The `manual.md` lines for the issues that are back and need a look. */
export const backLines = (chain: ChainRecord, { hits, unreadable }: NonNullable<ReturnType<typeof standing>>): string[] =>
	[
		...hits.map((hit) => `Issue ${issueName(chain, hit.issue)} is back and holds a listed word in: ${hit.in.join(", ")}.`),
		...unreadable.map((issue) => `Issue ${issueName(chain, issue.issue)} is back and couldn't be read whole (${issue.why}).`)
	].map((line) => `${line} Look at it before you make the repo public.`);
