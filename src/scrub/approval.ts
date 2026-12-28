/** Whether what an approval was given for is still so, and the chain its code leaves. Nothing here reads, saves or voids. */

import { isUnread, type Unread } from "../core/verbs/scrub/rest.ts";
import type { RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import { covers } from "./compare.ts";
import { savedWord } from "./inventory.ts";
import { escapeText, namedUpTo } from "../escape-text.ts";
import { grownFields, issueList, packagesLeftOut, unknownDestructionText, withoutPackages, withSnapshot } from "./reservations.ts";
import { iso } from "./narrow.ts";
import {
	type BatchItemPayload,
	type BatchStep,
	type ChainRecord,
	type ChainSnapshot,
	type DestructionSet,
	type Said,
	type ScrubReservation,
	type SessionRecord
} from "./types.ts";

export type Facts = {
	/** `undefined`: GitHub answered 404. */
	repo: { id: number; name?: string } | undefined;
	set: DestructionSet;
	provenance: { provenance: boolean; packages: string[] };
	/** The facts behind the approval's sentences: a line that couldn't be worked out now is left out. */
	said: Partial<Said>;
};
export type Approved = { kind: "open" | "further" | "delete" | "npm_ack"; facts: Partial<Facts> };

/** The facts of a current read, as {@link stillApproved} takes them. */
export const repoFact = (identity: RepoIdentity | undefined): Facts["repo"] => identity && { id: identity.id, name: identity.fullName };

export function approvedOf(r: ScrubReservation): Approved {
	if (r.kind === "batch") throw new Error("a batch is approved item by item");
	const repo = { id: r.repoId, name: `${r.owner}/${r.repo}` };
	const said = r.said && { said: r.said };
	if (r.kind === "npm_ack")
		return { kind: "npm_ack", facts: { repo, set: r.destructionSet, provenance: { provenance: true, packages: r.packages } } };
	if (r.kind === "delete") return { kind: "delete", facts: { repo, set: r.destructionSet, ...said } };
	if (!r.continuation) return { kind: "open", facts: { repo, set: r.destructionSet, ...said } };
	// A further session's tags aren't compared: the delete's reserve judges them.
	const { stops: ___stops, ...set } = r.destructionSet;
	return { kind: "further", facts: { repo, set, ...said } };
}

export function approvedItem(step: BatchStep, item: BatchItemPayload): Approved {
	const repo = { id: item.id, name: item.name };
	// No set is read for an ack at its reserve: the item carries a placeholder.
	if (step === "npm_ack") return { kind: "npm_ack", facts: { repo, provenance: { provenance: true, packages: item.packages ?? [] } } };
	return {
		kind: step === "delete" ? "delete" : "open",
		facts: { repo, set: item.destructionSet, ...(item.said && { said: item.said }) }
	};
}

export type Missing = { fact: keyof Facts; names: string[]; why?: Unread };
export type Change = { fact: keyof Facts; names: string[] };
export type Still = { is: "same" } | { is: "changed"; changes: Change[]; unread: Missing[] } | { is: "unread"; unread: Missing[] };

/** An approval judged without its set's packages, against a read passed through {@link withoutPackages} too. */
export const withoutPackagesOf = (approved: Approved): Approved =>
	approved.facts.set ? { ...approved, facts: { ...approved.facts, set: withoutPackages(approved.facts.set) } } : approved;

/** What GitHub hides that holds more than the approval said: forks counted but not shown, and discussions switched off
 * since, whose old ones are no longer counted. */
function hiddenSince(approved: DestructionSet, live: DestructionSet): { grew: string[]; unknown: string[] } {
	const grew: string[] = [];
	const unknown: string[] = [];
	if (covers(approved.hidden?.forks ?? 0, live.hidden?.forks ?? 0) === "no") grew.push("forks");
	if (approved.hidden?.discussions === undefined) {
		if (live.hidden?.discussions === "off") grew.push("discussions");
		if (live.hidden?.discussions === "unknown") unknown.push("discussions");
	}
	return { grew, unknown };
}

/** Why a use of a code doesn't go on. `keeps`: nothing was seen to have changed, only not everything could be read or
 * worked out, and `text` then ends without a way on: each use of a code has its own. `packagesOnly`: of a set, only the
 * packages grew. */
export type Refusal = { text: string; keeps: boolean; packagesOnly?: boolean };

/** The one place that says which comparisons keep an approval: those that saw no change. */
const refusal = (still: Still, text: string): Refusal => ({ text, keeps: still.is !== "changed" });

const READ_AGAIN = "Reserve again and read the new text.";

const added = <T>(before: T[] | undefined, after: T[] | undefined): T[] => (after ?? []).filter((x) => !before?.includes(x));

/** How many new names a refusal gives. */
const NAMED = 10;

const UNSAID: Partial<Record<keyof Said, (approved: Partial<Said>, now: Partial<Said>) => string>> = {
	abort: (approved) =>
		approved.abort?.length === 0 ? "that the repo is public" : "what abort can still do for this public repo as it is now",
	npm: (approved, now) =>
		added(approved.npm, now.npm).includes("attested")
			? "that the root package has npm provenance"
			: "what npm now answers for the root package",
	pulls: (approved, now) => `these open pull requests: ${namedUpTo(added(approved.pulls, now.pulls).map(String), NAMED)}`,
	waits: (approved, now) => `that these environments wait: ${namedUpTo(added(approved.waits, now.waits), NAMED)}`,
	list: (approved, now) => `these saved settings: ${namedUpTo(added(approved.list, now.list).map(savedWord), NAMED, "; ")}`,
	locks: (approved, now) => `that these issues are locked again: ${issueList(added(approved.locks, now.locks), NAMED)}`
};

/** What can't be worked out any more, said for the lines that can be unread. */
const UNREAD: Partial<Record<keyof Said, string>> = {
	abort: "GitHub doesn't say now whether the repo is public",
	waits: "The snapshot's environments can't be read",
	list: "The saved settings can't be read"
};

/** What a changed settling says, one line for each thing that is new or different. */
export const settleChanged = (what: string[]): string =>
	["What was approved has changed:", ...what.map((line) => `- ${escapeText(line)}`), "Nothing was settled. Reserve again."].join("\n");

/** What holds now that the approval's sentences didn't say, `undefined` when they still cover it. */
export function unsaid(approved: Approved, now: Partial<Said>): Refusal | undefined {
	const { said } = approved.facts;
	if (!said) return undefined;
	const still = stillApproved(approved, { said: now });
	if (still.is === "same") return undefined;
	const [changed] = changedNames(still);
	if (changed === undefined) {
		const unread = still.unread.flatMap((u) => u.names);
		const [, why = "Part of what the approval said can't be worked out now"] =
			Object.entries(UNREAD).find(([line]) => unread.includes(line)) ?? [];
		return refusal(still, `${why}, so the approval can't be compared.`);
	}
	if (changed === "settle") {
		// Only what holds now is named: nothing that is gone is repeated.
		const fresh = Object.entries(now.settle ?? {}).filter(([thing, seen]) => said.settle?.[thing] !== seen);
		return refusal(still, settleChanged(fresh.map(([thing]) => thing)));
	}
	if (changed === "stands") {
		const more = added(said.stands?.holding, now.stands?.holding).length;
		const count = more === 0 ? "" : `, with more issues in the holding repo: ${more}`;
		const text = `The scrub has moved on since the approval was asked for${count}. If a session is running, let it stop first, then reserve again.`;
		return refusal(still, text);
	}
	const [, what] = Object.entries(UNSAID).find(([line]) => line === changed) ?? [];
	const text = `The approval didn't say ${what ? what(said, now) : `what holds now for "${changed}"`}. ${READ_AGAIN}`;
	return refusal(still, text);
}

/** Why a destruction set isn't the approved one, `undefined` when it is. A growth that was seen is said first. */
export function setRefusal(
	approved: Approved,
	set: DestructionSet,
	words: { read: string; grew: string; failed: (gap: string) => string }
): Refusal | undefined {
	const still = stillApproved(approved, { set });
	if (still.is === "changed") {
		const packagesOnly = still.changes.every((c) => c.names.every((n) => n === "packages"));
		return { ...refusal(still, words.grew), packagesOnly };
	}
	const unknown = unknownDestructionText(set);
	if (unknown) return refusal(still, `${words.read} ${unknown}, so the set cannot be compared`);
	// Stops that couldn't be read are a failed read, for an open and a delete: an ack is recorded without them.
	if (!set.stops && (approved.kind === "open" || approved.kind === "delete"))
		return { text: words.failed(set.gap ?? "the stops could not be read"), keeps: true };
	if (still.is === "same") return undefined;
	const names = still.unread.flatMap((u) => u.names).join(", ");
	return refusal(still, `${words.read} couldn't tell about ${names}, so the set cannot be compared`);
}

/** The names of what changed, empty when nothing was seen to. */
export const changedNames = (still: Still): string[] => (still.is === "changed" ? still.changes.flatMap((c) => c.names) : []);

type Now<K extends keyof Facts> = { [P in K]: Facts[P] | { unread: Unread } };

/** Whether two repo names differ; GitHub doesn't tell them apart by case. */
export const otherName = (name: string, other: string): boolean => name.toLowerCase() !== other.toLowerCase();

/** Compares the facts the caller has read with the approved ones. A change that was seen wins over an unknown field. */
export function stillApproved<K extends keyof Facts>(approved: Approved, now: Now<K>): Still {
	const changes: Change[] = [];
	const unread: Missing[] = [];
	const add = (fact: keyof Facts, grew: string[], unknown: string[] = [], why?: Unread): void => {
		if (grew.length > 0) changes.push({ fact, names: grew });
		if (unknown.length > 0) unread.push({ fact, names: unknown, ...(why ? { why } : {}) });
	};
	const read: Partial<{ [P in keyof Facts]: Facts[P] | { unread: Unread } }> = now;
	const { repo, set, provenance, said } = approved.facts;
	if (repo && "repo" in read) {
		const live = read.repo;
		if (isUnread(live)) add("repo", [], ["repo"], live.unread);
		else if (!live) add("repo", ["gone"]);
		else {
			const renamed = live.name !== undefined && repo.name !== undefined && otherName(live.name, repo.name);
			// After a create the chain's new id is the live one, so a further session's caller judges the id.
			add("repo", [...(renamed ? ["name"] : []), ...(approved.kind !== "further" && live.id !== repo.id ? ["id"] : [])]);
		}
	}
	if (set && "set" in read) {
		const live = read.set;
		if (live === undefined || isUnread(live)) add("set", [], ["set"], live?.unread);
		else {
			const { grew, unknown } = grownFields(set, live);
			const hidden = hiddenSince(set, live);
			grew.push(...hidden.grew);
			unknown.push(...hidden.unknown);
			// Stops that couldn't be read count for an open and a delete only: an ack is recorded without them.
			add("set", grew, approved.kind !== "npm_ack" && set.stops && !live.stops ? [...unknown, "stops"] : unknown);
		}
	}
	if (provenance && "provenance" in read) {
		const live = read.provenance;
		if (live === undefined || isUnread(live)) add("provenance", [], ["provenance"], live?.unread);
		else add("provenance", packagesLeftOut(provenance.packages, live));
	}
	if (said && "said" in read) {
		const live = read.said;
		if (live === undefined || isUnread(live)) add("said", [], Object.keys(said), live?.unread);
		else {
			const now = new Map(Object.entries(live));
			const lines = Object.entries(said).map(([line, value]) => ({ line, answer: covers(value, now.get(line)) }));
			const answered = (answer: string): string[] => lines.filter((l) => l.answer === answer).map((l) => l.line);
			add("said", answered("no"), answered("unread"));
		}
	}
	if (changes.length > 0) return { is: "changed", changes, unread };
	return unread.length > 0 ? { is: "unread", unread } : { is: "same" };
}

/** The whole chain as an open's code leaves it, before `advance`: live sessions closed, the new one added. */
export function approvedChange(
	r: ScrubReservation & { kind: "open" },
	chain: ChainRecord,
	at: { now: number; live: (session: SessionRecord) => boolean; recorded?: ChainSnapshot }
): ChainRecord {
	const sessions = [...chain.sessions.map((s) => (at.live(s) ? { ...s, closedAt: iso(at.now) } : s)), buildSession(r, at.now)];
	const base: ChainRecord = at.recorded ? { ...withSnapshot(chain, at.recorded), phase: "snapshotted" } : chain;
	return { ...base, sessions };
}

/** The session a consumed open reservation buys: fixed times, the budgets as declared, the share fixed at reserve. */
function buildSession(reservation: ScrubReservation & { kind: "open" }, now: number): SessionRecord {
	return {
		openedAt: iso(now),
		expiresAt: iso(now + reservation.sessionLengthSeconds * 1000),
		declared: { ...reservation.budgets },
		remaining: { ...reservation.budgets },
		globalShare: reservation.globalShare
	};
}
