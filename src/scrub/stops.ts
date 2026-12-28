/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/stops.ts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** What stops a delete or an opening of a repo, and what each of those refusals says. */

import { refuseRepoKind, type RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import { heldBy, markerRefusal, stateLockRefusal } from "./lock-check.ts";
import { otherName, setRefusal, stillApproved, unsaid, type Refusal } from "./approval.ts";
import { deleteWaits } from "./moves.ts";
import { iso } from "./narrow.ts";
import { haltsOf, phaseRefusal, resumeCommand } from "./phases.ts";
import { shownByList } from "./reads.ts";
import { wasPublic } from "./private-first.ts";
import { gapOf, gapRefusal, gapsBeside, hiddenRows, sameReading, settingsChanged, type SavedSettings } from "./saved-settings.ts";
import {
	ackCovers,
	grantLive,
	newPackages,
	packagesLeftOut,
	pullListRefusal,
	retireWay,
	rootRecords,
	sessionIsLive
} from "./reservations.ts";
import {
	SNAPSHOT_FORMAT,
	type BatchGrantRecord,
	type ChainRecord,
	type HaltRecord,
	type ScrubRecord,
	type ScrubState,
	type SessionRecord,
	type NamedUnread
} from "./types.ts";
import { goneByEarlierDelete, openDeletes } from "./unanswered.ts";

/** The way on when the registry shows a package the ack, or the list to be acked, doesn't name. `haltedAt` is the
 * repo whose chain a failed batch draw halts: root's resume comes before the reservation there. */
const ackWayOn = (which: "an" | "a new", haltedAt?: string): string => {
	const what = `${which} npm_ack naming every package with provenance`;
	return haltedAt === undefined
		? `Reserve ${what}`
		: `Its chain is halted now: root first runs ${resumeCommand(haltedAt, "batch-refused")}, then reserve ${what}`;
};

/** The refusal for an approved ack list that no longer names every package with provenance. */
export function ackShortText(fullName: string, leftOut: string[], haltedAt?: string): string {
	return `${fullName}'s ack list leaves out ${leftOut.join(", ")} — provenance appeared where the reserve rendered none. ${ackWayOn("a new", haltedAt)}.`;
}

/** M3: the §5 check 5, live: re-read npm provenance at the name; a provenance-attested
 * repo deletes only with a recorded ack whose packages cover every live one. Returns
 * the refusal reason, or null to allow. */
export function provenanceRefusal(
	live: { provenance: boolean; packages: string[] },
	fullName: string,
	chain: ChainRecord,
	haltedAt?: string
): string | null {
	if (!live.provenance) return null;
	const ack = chain.npmAck;
	if (ackCovers(ack, live)) return null;
	if (ack === null) return `${fullName} has npm provenance and no recorded npm_ack. ${ackWayOn("an", haltedAt)}`;
	return `${fullName}'s npm ack does not cover ${packagesLeftOut(ack.packages, live).join(", ")} — packages attested after the ack need a new one. ${ackWayOn("a new", haltedAt)}`;
}

/** The refusal for a holding repo with more issues than the scrub recorded (#408): one may be a transfer that finished late. */
export function holdingExtraText(
	holding: number,
	recorded: number,
	scrub: ScrubRecord | undefined,
	holdingName: string,
	now: number
): string {
	// An open DELETE of any chain of the scrub: moving an issue back by hand could put it into a repo about to go.
	const open = (scrub?.chains ?? [])
		.flatMap((c) => {
			const deletes = openDeletes(c, now);
			return deletes ? [{ name: c.oldName, deletes }] : [];
		})
		.map(
			({ name, deletes }) =>
				` A delete of ${name} was sent at ${deletes.first} and GitHub didn't confirm it. Don't transfer anything back to it before ${iso(deletes.release)}.`
		);
	return `The holding repo has ${holding} issues, but only ${recorded} are recorded. One may be a transfer that finished late, so nothing was deleted. Find it in https://github.com/${holdingName}/issues. Its timeline names the repo it came from. Transfer it back there, then run issue_transfer_out for that repo.${open.join("")}`;
}

/** Whether the chain holds a snapshot an older version took (no format number, or a lower
 * one): its lists can be short with nothing to show it. A chain with no snapshot at all is
 * refused where it is today, at the consume and the draw. */
export function oldSnapshot(chain: ChainRecord): boolean {
	return chain.snapshot !== null && (chain.snapshot.format ?? 0) < SNAPSHOT_FORMAT;
}

export function oldSnapshotText(fullName: string): string {
	return `the snapshot at ${fullName} was taken by an older version and can miss settings — run abort until the issues are back (they get new numbers), then open the scrub again. settings_snapshot does not repair it. Nothing was reserved.`;
}

/** How to go on: a retake is refused once a delete was sent. */
export function retakeWay(chain: ChainRecord, take: string, then: string, lead?: string): string {
	return chain.delete.attempted === null ? `${take}settings_snapshot again${then}` : retireWay(chain, lead);
}

/**
 * Why the settings read now don't let a delete go on: they have to be the saved ones, both ways, and all read or named in
 * `unread`. A change ends an approval. What can't be read keeps one that names nothing, and ends one that names others.
 */
export function settingsStop(
	chain: ChainRecord | undefined,
	now: SavedSettings,
	named: readonly NamedUnread[] = [],
	at: "reserve" | "use" = "use",
	isPrivate?: boolean
): Refusal | undefined {
	if (!chain?.snapshot) return undefined;
	const saved = chain.snapshot.settings;
	const way = (take: string): string => {
		const sent = "A delete was already sent and the repo is still there, so no new snapshot can be taken. To go on";
		return `${retakeWay(chain, take, " yourself, then reserve again: the owner has nothing to do", sent)}.`;
	};
	// A snapshot an older version took has no settings.
	if (!saved) return { keeps: false, text: `the snapshot at ${chain.oldName} has no saved settings${way(" — take ")}` };
	const switched = chain.snapshot.switched?.settings;
	// The reading is made with a switch, an opening, a move or a retake, never here. In public everything shows without it.
	if (!switched && isPrivate !== false && wasPublic(chain)) {
		const unread = "what the switch to private changed in the settings hasn't been read yet";
		const further = ". A delete was already sent, so no new snapshot can be taken. Reserve a further session: its opening reads it.";
		return { keeps: true, text: `${unread}${chain.delete.attempted === null ? way(". Run ") : further}` };
	}
	// A marked setting that was never read and holds nothing now is no change; the approval lists it.
	const hidden = wasPublic(chain) ? hiddenRows(saved).map((id) => ({ id })) : [];
	const changed = settingsChanged(saved, now, [...named, ...hidden], switched);
	if (changed) return { keeps: false, text: `${changed}${way(". Run ")}` };
	// A gap the switch made is left out, one the snapshot already had is still named.
	const gaps = gapsBeside(now, named).filter(({ id }) => (saved[id] && gapOf(id, saved[id])) || !sameReading(id, switched?.[id], now[id]));
	if (gaps.length === 0) return undefined;
	return { keeps: named.length === 0, text: gapRefusal(chain.oldName, gaps, named, at) };
}

/** M1: the ONE halt gate — the primary halt or any accumulated one halts the chain.
 * Every gate reads this, never `chain.halt` alone. */
export function isHalted(chain: ChainRecord): boolean {
	return chain.halt !== null || (chain.haltMore?.length ?? 0) > 0;
}

/** PC (design §4c, round-4 M-D): the ONE predicate for the unproven-create
 * continuation window — the chain is in `deleted` with its create attempted and not
 * proven, and not halted. The reserve's clash refusals, the consume's identity check
 * and pcGate all read this; nothing else treats an unproven create as recoverable. */
export function createUnprovenWindow(chain: ChainRecord): boolean {
	return chain.phase === "deleted" && createUnproven(chain) && !isHalted(chain);
}

/** Round-3 SF2: the chain's first PC-labelled halt — the primary or an accumulated one.
 * The primary-only reads missed a PC halt buried in haltMore; this is the one PC
 * question, asked the same way everywhere (and the label the messages name). */
export function pcHaltOf(c: ChainRecord): HaltRecord | undefined {
	return haltsOf(c).find((h) => h.label !== undefined);
}

// ---- The questions. ----

/** GitHub shows no repo at the name, or the credential can't see it. */
const gone = (identity: RepoIdentity | undefined): identity is undefined => !identity;

/** The name redirects elsewhere: the repo was renamed or moved. */
const renamed = (identity: RepoIdentity, name: string): boolean => otherName(identity.fullName, name);

/** The holding repo and the protected repos are never scrubbed. */
const isProtected = (repoId: number, ids: { holdingId: number; protectedIds: ReadonlySet<number> }): boolean =>
	repoId === ids.holdingId || ids.protectedIds.has(repoId);

/** The repo at the name is not the one the chain is for. */
const otherId = (repoId: number, chain: ChainRecord): boolean => repoId !== chain.oldId;

/** Whether a chain is the one for the repo at `name` with id `repoId`: by the id, or by the recorded name. */
export const isChainOf =
	(repoId: number | undefined, name: string) =>
	(chain: ChainRecord): boolean =>
		chain.oldId === repoId || !otherName(chain.oldName, name);

const noChain = (chain: ChainRecord | undefined): chain is undefined => !chain;

/** Another chain has taken the place of the one the call started on. */
const replaced = (now: ChainRecord, was: ChainRecord): boolean => now.nonce !== was.nonce;

/** Why the action can't run in the chain's phase, or undefined where it can. */
const phaseStop = (chain: ChainRecord, action: "repo_delete" | "npm_ack"): string | undefined => phaseRefusal(action, chain.phase);

/** A batch covers a chain up to moved-out. */
const pastMovedOut = (chain: ChainRecord): boolean =>
	chain.phase !== "open" && chain.phase !== "snapshotted" && chain.phase !== "moved-out";

/** A create was asked for, confirmed or not. */
const createSent = (chain: ChainRecord): boolean => chain.create.attempted !== null;

const createUnproven = (chain: ChainRecord): boolean => createSent(chain) && chain.create.confirmed === null;

const confirmed = (chain: ChainRecord): boolean => chain.delete.confirmed !== null;

/** A DELETE was sent. */
const attempted = (chain: ChainRecord): boolean => chain.delete.attempted !== null;

/** The record of a DELETE is not the one the call saw when it started. */
const attemptedSince = (chain: ChainRecord, saw: string | null): boolean => chain.delete.attempted !== saw;

const noSnapshot = (chain: ChainRecord): boolean => chain.snapshot === null;

/** The session the call started in is still the chain's last one, and live. */
export function sameSessionLive(chain: ChainRecord, session: SessionRecord | undefined, state: ScrubState, now: number): boolean {
	const current = chain.sessions.at(-1);
	return current !== undefined && current.openedAt === session?.openedAt && sessionIsLive(chain, current, state, now);
}

const issuesLeft = (count: number): boolean => count > 0;

/** Holding has more issues than the scrub recorded (#408). */
const holdingExtra = (holding: number, recorded: number): boolean => holding > recorded;

const numberGrew = (now: number, recorded: number): boolean => now > recorded;

/** The owner's repo list doesn't show the id, so a later "absent" would prove nothing. */
const unshown = (coverage: Parameters<typeof shownByList>[0]): boolean => !shownByList(coverage);

const grantOver = (grant: Parameters<typeof grantLive>[0], now: number): boolean => !grantLive(grant, now);

/** Root recorded an issue of this repo since `asked`, so the approval never showed it. */
const rootRecordedSince = (chain: ChainRecord, asked: string): boolean =>
	rootRecords(chain).some((r) => !(Date.parse(r.at) < Date.parse(asked)));

/** A repo has at most one unfinished chain; this one was found for it. */
const hasChain = (chain: ChainRecord | undefined): chain is ChainRecord => chain !== undefined;

/** A live grant of another scrub that holds the repo as a ready item. */
export function otherScrubsGrant(
	grants: readonly BatchGrantRecord[],
	scrubId: string,
	repoId: number,
	now: number
): BatchGrantRecord | undefined {
	return grants.find((g) => grantLive(g, now) && g.scrubId !== scrubId && g.items.some((it) => it.status === "ready" && it.id === repoId));
}

// ---- Who asks what. ----

/** Where in the service a question is asked. */
export type Entry =
	| "open reserve"
	| "session_open"
	| "session_open lock"
	| "draw open"
	| "reserve"
	| "batch reserve"
	| "batch approve"
	| "repo_delete"
	| "repo_delete lock"
	| "draw"
	| "draw cas"
	| "send"
	| "send save";

const row = <E extends Entry, Ask>(ask: Ask, ...entries: E[]): { ask: Ask; entries: readonly E[] } => ({ ask, entries });

/**
 * Each question, and every place that asks it. A place that is not listed doesn't ask it, and the compiler refuses
 * one that tries. What it answers with is up to the place: its own ending and its own words.
 *
 * Some questions are also asked inside functions of their own, not through here: the closed session
 * (`refuseClosedSession`), the chain's owner (`requireLiveSession`), a halt met while an open move is looked up
 * (`resolveSentScope`, inside `lookBeforeDelete`), unknown totals (`refuseUnknownDestruction`), the pull list of a
 * reserve (`pullsForReserve`) and a live grant's hold (`checkGrantHolds`).
 */
export const STOPS = {
	gone: row(gone, "reserve", "batch reserve", "batch approve", "repo_delete", "draw", "send", "open reserve", "session_open"),
	goneByDelete: row(goneByEarlierDelete, "reserve"),
	renamed: row(renamed, "reserve", "batch reserve", "open reserve"),
	changed: row(stillApproved, "batch approve", "repo_delete", "draw", "send", "session_open", "session_open lock"),
	// The draw and the send don't ask, and neither does session_open: the list comes from the config, which only a
	// restart reads, and a restart ends the grants and the connection a reservation is bound to.
	protected: row(isProtected, "reserve", "batch reserve", "batch approve", "repo_delete", "open reserve"),
	otherId: row(otherId, "reserve", "batch reserve", "draw"),
	noChain: row(noChain, "reserve", "repo_delete", "repo_delete lock", "draw", "draw cas", "send save"),
	replaced: row(replaced, "reserve"),
	phase: row(phaseStop, "reserve", "repo_delete", "repo_delete lock", "draw", "draw cas", "send save"),
	pastMovedOut: row(pastMovedOut, "batch reserve"),
	halted: row(
		isHalted,
		"reserve",
		"batch reserve",
		"batch approve",
		"repo_delete lock",
		"draw",
		"draw cas",
		"send save",
		"open reserve",
		"session_open lock"
	),
	pcHalt: row(pcHaltOf, "batch reserve", "batch approve", "draw"),
	createSent: row(createSent, "batch reserve"),
	createUnproven: row(createUnproven, "draw"),
	window: row(createUnprovenWindow, "batch approve", "draw cas", "send save"),
	live: row(sessionIsLive, "repo_delete", "draw"),
	sameSession: row(sameSessionLive, "repo_delete lock", "draw cas", "send save"),
	noSnapshot: row(noSnapshot, "reserve", "batch reserve", "repo_delete", "draw"),
	oldSnapshot: row(oldSnapshot, "reserve", "batch reserve"),
	settings: row(settingsStop, "reserve", "batch reserve", "repo_delete", "draw"),
	confirmed: row(confirmed, "reserve", "repo_delete"),
	attempted: row(attempted, "batch reserve", "draw"),
	attemptedSince: row(attemptedSince, "repo_delete lock", "send save"),
	moveOpen: row(deleteWaits, "reserve", "repo_delete", "draw", "draw cas", "send save"),
	issues: row(issuesLeft, "reserve", "repo_delete", "draw", "send"),
	extra: row(holdingExtra, "reserve", "draw", "send save"),
	highest: row(numberGrew, "send"),
	unshown: row(unshown, "reserve", "batch reserve", "draw"),
	repoKind: row(refuseRepoKind, "reserve", "batch reserve", "open reserve", "session_open lock", "draw"),
	setGrew: row(setRefusal, "batch approve", "repo_delete", "draw", "session_open lock"),
	newPackages: row(newPackages, "send"),
	pulls: row(pullListRefusal, "repo_delete", "draw"),
	npm: row(provenanceRefusal, "repo_delete", "draw"),
	unsaid: row(unsaid, "batch approve", "repo_delete", "draw", "session_open lock"),
	grantOver: row(grantOver, "draw cas", "send save"),
	rootRecord: row(rootRecordedSince, "send save"),
	hasChain: row(hasChain, "open reserve", "batch reserve", "session_open lock", "draw", "draw open"),
	heldElsewhere: row(otherScrubsGrant, "batch reserve", "batch approve", "draw"),
	keyTaken: row(heldBy, "open reserve", "batch reserve", "batch approve", "session_open lock"),
	otherLock: row(stateLockRefusal, "draw", "session_open lock", "draw open"),
	holdingUsed: row(issuesLeft, "draw", "session_open lock", "draw open"),
	marker: row(markerRefusal, "draw", "session_open lock", "draw open")
};

/** The question `fact`, for `___entry`, which has to be listed for it. */
export function stopOf<F extends keyof typeof STOPS>(fact: F, ___entry: (typeof STOPS)[F]["entries"][number]): (typeof STOPS)[F]["ask"] {
	return STOPS[fact].ask;
}
