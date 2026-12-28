/** Whether what an approval was given for is still so, and the chain its code leaves. Nothing here reads, saves or voids. */

import { isUnread, type Unread } from "../core/verbs/scrub/rest.ts";
import type { RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import { covers } from "./compare.ts";
import { whenUnread } from "./reads.ts";
import { grownFields, issueList, packagesLeftOut, unknownDestructionText, withSnapshot } from "./reservations.ts";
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

/** What was found that the approval's sentences didn't say, and the way on. */
export type Unsaid = { saw: string; wayOn: string; keeps: boolean };

const READ_AGAIN = "The reservation is voided; reserve again and read the new text.";

const added = <T>(before: T[] | undefined, after: T[] | undefined): T[] => (after ?? []).filter((x) => !before?.includes(x));

/** "1 issue is", "3 issues are": the words around a count or a list. */
const several = (n: number): { s: string; are: string } => (n === 1 ? { s: "", are: "is" } : { s: "s", are: "are" });

const UNSAID: Partial<Record<keyof Said, (approved: Partial<Said>, now: Partial<Said>) => string>> = {
	abort: (approved) =>
		approved.abort?.length === 0 ? "that the repo is public" : "what abort can still do for this public repo as it is now",
	npm: (approved, now) =>
		added(approved.npm, now.npm).includes("attested")
			? "that the root package has npm provenance"
			: "what npm now answers for the root package",
	pulls: (approved, now) => {
		const numbers = added(approved.pulls, now.pulls);
		const { s, are } = several(numbers.length);
		return `that pull request${s} ${numbers.join(", ")} ${are} open`;
	},
	waits: (approved, now) => {
		const names = added(approved.waits, now.waits);
		return `that environment${several(names.length).s} ${names.join(", ")} wait${names.length === 1 ? "s" : ""}`;
	},
	locks: (approved, now) => {
		const numbers = added(approved.locks, now.locks);
		const { s, are } = several(numbers.length);
		return `that issue${s} ${issueList(numbers)} ${are} locked again`;
	}
};

/** What holds now that the approval's sentences didn't say, for its refusal; `undefined` when they still cover it. */
export function unsaid(approved: Approved, now: Partial<Said>): Unsaid | undefined {
	const { said } = approved.facts;
	if (!said) return undefined;
	const still = stillApproved(approved, { said: now });
	if (still.is === "same") return undefined;
	const [changed] = changedNames(still);
	if (changed === undefined) {
		const [unread] = still.unread.flatMap((u) => u.names);
		const saw = `What the approval said about "${unread}" can't be read now, so it can't be compared`;
		return { saw, wayOn: whenUnread("code").tail, keeps: true };
	}
	if (changed === "stands") {
		const more = added(said.stands?.holding, now.stands?.holding).length;
		const { s, are } = several(more);
		return {
			saw: `The scrub has moved on since the approval was asked for${more === 0 ? "" : `: ${more} more issue${s} ${are} in the holding repo`}`,
			wayOn: "Let the running session stop first, then reserve again.",
			keeps: false
		};
	}
	const [, what] = Object.entries(UNSAID).find(([line]) => line === changed) ?? [];
	return { saw: `The approval didn't say ${what ? what(said, now) : `what holds now for "${changed}"`}`, wayOn: READ_AGAIN, keeps: false };
}

/** {@link unsaid} as one refusal. */
export const unsaidRefusal = (found: Unsaid): string => `${found.saw}. ${found.wayOn}`;

/** Why a destruction set isn't the approved one, `undefined` when it is. `keeps`: nothing was seen to have changed,
 * only not everything could be read. */
export function setRefusal(
	approved: Approved,
	set: DestructionSet,
	words: { read: string; grew: string }
): { message: string; keeps: boolean } | undefined {
	const still = stillApproved(approved, { set });
	const unknown = unknownDestructionText(set);
	if (still.is === "same" && !unknown) return undefined;
	const keeps = still.is !== "changed";
	if (unknown) return { message: `${words.read} ${unknown}, so the set cannot be compared`, keeps };
	if (still.is === "changed") return { message: words.grew, keeps };
	const names = still.is === "unread" ? still.unread.flatMap((u) => u.names).join(", ") : "";
	return { message: `${words.read} couldn't tell about ${names}, so the set cannot be compared`, keeps };
}

/** The names of what changed, empty when nothing was seen to. */
export const changedNames = (still: Still): string[] => (still.is === "changed" ? still.changes.flatMap((c) => c.names) : []);

type Now<K extends keyof Facts> = { [P in K]: Facts[P] | { unread: Unread } };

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
			const renamed = live.name !== undefined && repo.name !== undefined && live.name.toLowerCase() !== repo.name.toLowerCase();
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
