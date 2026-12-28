/** Whether what an approval was given for is still so, and the chain its code leaves. Nothing here reads, saves or voids. */

import { isUnread, type Unread } from "../core/verbs/scrub/rest.ts";
import type { RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import { grownFields, packagesLeftOut, withSnapshot } from "./reservations.ts";
import { iso } from "./narrow.ts";
import {
	type BatchItemPayload,
	type BatchStep,
	type ChainRecord,
	type ChainSnapshot,
	type DestructionSet,
	type ScrubReservation,
	type SessionRecord
} from "./types.ts";

export type Facts = {
	/** `undefined`: GitHub answered 404. */
	repo: { id: number; name?: string } | undefined;
	set: DestructionSet;
	provenance: { provenance: boolean; packages: string[] };
};
export type Approved = { kind: "open" | "further" | "delete" | "npm_ack"; facts: Partial<Facts> };

/** The facts of a current read, as {@link stillApproved} takes them. */
export const repoFact = (identity: RepoIdentity | undefined): Facts["repo"] => identity && { id: identity.id, name: identity.fullName };

export function approvedOf(r: ScrubReservation): Approved {
	if (r.kind === "batch") throw new Error("a batch is approved item by item");
	const repo = { id: r.repoId, name: `${r.owner}/${r.repo}` };
	if (r.kind === "npm_ack")
		return { kind: "npm_ack", facts: { repo, set: r.destructionSet, provenance: { provenance: true, packages: r.packages } } };
	if (r.kind === "delete") return { kind: "delete", facts: { repo, set: r.destructionSet } };
	if (!r.continuation) return { kind: "open", facts: { repo, set: r.destructionSet } };
	// A further session's tags aren't compared: the delete's reserve judges them.
	const { stops: ___stops, ...set } = r.destructionSet;
	return { kind: "further", facts: { repo, set } };
}

export function approvedItem(step: BatchStep, item: BatchItemPayload): Approved {
	const repo = { id: item.id, name: item.name };
	// No set is read for an ack at its reserve: the item carries a placeholder.
	if (step === "npm_ack") return { kind: "npm_ack", facts: { repo, provenance: { provenance: true, packages: item.packages ?? [] } } };
	return { kind: step === "delete" ? "delete" : "open", facts: { repo, set: item.destructionSet } };
}

export type Missing = { fact: keyof Facts; names: string[]; why?: Unread };
export type Change = { fact: keyof Facts; names: string[] };
export type Still = { is: "same" } | { is: "changed"; changes: Change[]; unread: Missing[] } | { is: "unread"; unread: Missing[] };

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
	const { repo, set, provenance } = approved.facts;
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
			// Stops that couldn't be read count for an open and a delete only: an ack is recorded without them.
			add("set", grew, approved.kind !== "npm_ack" && set.stops && !live.stops ? [...unknown, "stops"] : unknown);
		}
	}
	if (provenance && "provenance" in read) {
		const live = read.provenance;
		if (live === undefined || isUnread(live)) add("provenance", [], ["provenance"], live?.unread);
		else add("provenance", packagesLeftOut(provenance.packages, live));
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
