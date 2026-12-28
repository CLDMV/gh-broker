/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/types.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:00:01-08:00 (1796191201)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub store's shape (design #291 §3/§3a): one file, scrub-state.json, holding every
 * live scrub, its chains and sessions, the single reservation slot, the cooldown and the
 * clock floor. This slice defines the shape and serves only empty collections — the
 * actions that fill them land in their own slices. A repo is identified by its numeric id
 * (§3); names are recorded beside the ids for the audit and the user's view.
 */

/** The chain's phases, in the order the broker enforces them (design #291 §4). */
export type ChainPhase =
	"open" | "snapshotted" | "moved-out" | "deleted" | "created" | "walked" | "restored" | "actions-on" | "finished" | "aborted";

/** The phase values the store accepts — an unknown one rejects the file. Kept in the order of the steps. */
const CHAIN_PHASES: ReadonlySet<string> = new Set<string>([
	"open",
	"snapshotted",
	"moved-out",
	"deleted",
	"created",
	"walked",
	"restored",
	"actions-on",
	"finished",
	"aborted"
]);

/** A phase's place in the order of the steps. */
export const phaseStep = (phase: ChainPhase): number => [...CHAIN_PHASES].indexOf(phase);

/** Where a transferred-out issue sits (design #291 §3a's moved-out map). */
export type MovedOutResolution = "in-holding" | "transferred-back" | "rebuilt-pending" | "rebuilt" | "returned";

/**
 * A chain's halt (design #291 §4c, Halt and resume): every action but `session_status` is
 * refused until root resumes the chain. The record carries what the resume applies.
 */
export interface HaltRecord {
	at: string;
	reason: string;
	/** What halted the walk: a foreign issue, a 410 on the expected number, our own issue
	 * landing on another number, a squatter holding the chain's name at repo_create — or
	 * a batch draw (§3c): a per-repo readiness failure halts `batch-refused`, the ground
	 * moving under the approval halts `batch-identity`. */
	kind: "foreign" | "gone" | "shift" | "squat" | "batch-refused" | "batch-identity";
	/** The grant whose draw recorded the halt (§3c), so the audit row names it. */
	grantId?: string;
	/** The item that failed, as the reserve rendered it. */
	item?: string;
	/** The action that was pending when the halt fired (a shift records its landing). */
	intent?: "transfer-back" | "rebuild" | "placeholder" | "pull";
	/** The number the walk expected (foreign/gone) or the original number (shift). */
	expected?: number;
	/** The number the issue landed on, when known (a shift). */
	landed?: number;
	/** The node id involved: the foreign issue's (foreign/gone) or ours (shift). */
	nodeId?: string;
	/** The original number of our own issue that landed on another number (a shift). */
	originalNumber?: number;
	/** The id a transfer back's answer gave our issue, when it landed on another number. */
	landedNode?: string;
	/** The create halt's own label (round-5 M1): the create halts carry which recovery
	 * applies — a squatter halt needs the repo at the name gone, a quieting halt recovers
	 * with the broker's own proven repo still there. */
	label?: "create-squatted" | "create-unproven" | "create-quieting";
}

/** One session of a chain: fixed times, declared and remaining budgets. */
export interface SessionRecord {
	openedAt: string;
	expiresAt: string;
	/** One non-negative integer per budget name, as the reservation declared them. */
	declared: Record<string, number>;
	remaining: Record<string, number>;
	/**
	 * The session's share of the broker-wide hourly write cap, in ops/hour (design #291 §3):
	 * fixed at its reserve, persisted here — the global pacer enforces it per session.
	 * Sessions opened before the pacer landed carry none.
	 */
	globalShare?: number;
	/** When `session_close` closed the session (design #291 §4): a closed session is no
	 * longer live — a continuation doesn't wait out the clock. */
	closedAt?: string;
}

/**
 * The destruction set the broker reads itself (design #291 §3b): counts and flags only.
 * Defined with the read that produces it (src/core/verbs/scrub/destruction.ts, so the
 * library boundary holds) and re-exported here, where the store and the chain record use
 * it. A `null` count is a field this slice's reads don't cover — the reserve result marks
 * it "not yet read" instead of claiming a count, and the growth check compares only the
 * fields both sides read.
 */
export type { DestructionSet, DestructionIdentities } from "../core/verbs/scrub/destruction.ts";
import {
	isPackageType,
	type DestructionSet,
	type DestructionIdentities,
	type LinkedPackage,
	type LookedName,
	type NameSource
} from "../core/verbs/scrub/destruction.ts";
import { isLockReason, type LockReason } from "../core/verbs/scrub/lock-reason.ts";
import type { PullState } from "../core/verbs/scrub/snapshot.ts";
import { isSavedSettings, type SavedSettings } from "./saved-settings.ts";

/** The npm ack recorded on a chain (design #291 §6). */
export interface NpmAckRecord {
	acknowledgedAt: string;
	packages: string[];
}

/** One chain's snapshot: kinds only are listed here; the values live per kind. */
export type SnapshotKind =
	| "meta"
	| "features"
	| "default_branch"
	| "merge"
	| "labels"
	| "milestones"
	| "custom_properties"
	| "variables"
	| "environments"
	| "webhooks"
	| "collaborators"
	| "teams"
	| "actions";

/** The format of the snapshots this version takes. A snapshot with no number, or a lower one,
 * was taken by a reader that could cut a list short without saying so: the delete reserve
 * refuses it, and the way out is abort and a new open. */
export const SNAPSHOT_FORMAT = 1;

/** The delete's word about the pull requests: how many the agent says it saved, and which were still open. */
export interface PullsWord {
	saved: number;
	open: number[];
}

/** Where a further session's approval says the scrub stands, as facts. */
export interface Stands {
	/** Where the original is, whether the recreate is proven, and which repo is at the name. */
	state: string;
	/** What the session can do; a second entry where it needs no other code for that. */
	can: string[];
	holding: string[];
	returned: string[];
	rebuilt: string[];
	notes: Record<string, number>;
	/** When a batch approval that covers the repo ends, per step. */
	until: Record<string, number>;
}

/** The facts behind the sentences of an approval (see `saidOf`): never its words. */
export interface Said {
	abort: string[];
	npm: string[];
	pulls: number[];
	waits: string[];
	/** The names in the saved settings, each as `<kind>:<name>`. */
	list: string[];
	locks: number[];
	stands: Stands;
}

const isListOf = <T>(v: unknown, is: (entry: unknown) => entry is T): v is T[] => Array.isArray(v) && v.every(is);
const isText = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isTexts = (v: unknown): v is string[] => isListOf(v, isText);
const isNumbers = (v: unknown): v is number[] => isListOf(v, isNumber);
const isCounts = (v: unknown): v is Record<string, number> => isObject(v) && Object.values(v).every(isNumber);
const isStands = (v: unknown): v is Stands =>
	isObject(v) &&
	isText(v.state) &&
	isTexts(v.can) &&
	isTexts(v.holding) &&
	isTexts(v.returned) &&
	isTexts(v.rebuilt) &&
	isCounts(v.notes) &&
	isCounts(v.until);
const SAID: { [K in keyof Said]: (v: unknown) => v is Said[K] } = {
	abort: isTexts,
	npm: isTexts,
	pulls: isNumbers,
	waits: isTexts,
	list: isTexts,
	locks: isNumbers,
	stands: isStands
};
const isSaid = (v: unknown): v is Partial<Said> =>
	isObject(v) && Object.entries(SAID).every(([line, is]) => v[line] === undefined || is(v[line]));

/** A chain's snapshot as the store holds it (design #291 §3a/§4): values stay opaque here. */
export interface ChainSnapshot {
	takenAt: string;
	/** The format number the open stamped; absent on a snapshot an older version took. */
	format?: number;
	kinds: Partial<Record<SnapshotKind, unknown>>;
	/** The repo's settings, by inventory id. Absent on a snapshot an older version took. */
	settings?: SavedSettings;
	/** What the switch to private changed of the settings, and when that was read. Absent: not read yet. */
	switched?: { at: string; settings: SavedSettings };
	/** Per-issue lock and pin state, by original number. */
	issueState: Record<string, { locked: boolean; pinned: boolean; activeLockReason: LockReason | null }>;
	/** Every pull request by number. Absent on a snapshot an older version took. */
	pulls?: Record<string, PullState>;
	/** The org secrets and variables whose selected-repos list held the repo (what
	 * `secret_access` re-grants) — an access-granting list, intersected on a retake. */
	orgSecretAccess?: { actions: string[]; dependabot: string[]; variables: string[] };
}

/** One archived issue (design #291 §4c, holding_delete's N4 archive): everything the
 * original carried, for `sudo gh-broker scrub show-archive <chain>`. */
export interface ArchivedIssue {
	originalNumber: number;
	nodeId: string;
	title: string | null;
	body: string | null;
	state: string;
	createdAt: string | null;
	closedAt: string | null;
	labels: string[];
	comments: Array<{ id: number; author: string; body: string; createdAt: string }>;
	archivedAt: string;
	/** The issue's author, from the read the archive makes anyway. An archive written before this field exists still reads. */
	author?: string;
	/** Set when the entry was written right before the issue was moved back into a repo a late DELETE may still hit. Such an entry is a copy for the restore: it is never proof that holding_delete ran. */
	movedBack?: boolean;
}

/**
 * A chain's archive file, 0600. Version 2 (archive/scrub-<hash of the scrub id>-<old repo id>.json,
 * the hash being the first 32 hex characters of the id's SHA-256) belongs to one chain of one
 * scrub: it names both, and its entries are matched by the original issue's node id. Version 1
 * (archive/<encoded chain>.json) was keyed by repo name alone, so a second scrub of the same
 * name wrote into the first one's file: it stays readable for show-archive but is never proof
 * for any scrub.
 */
export interface ChainArchive {
	version: 1 | 2;
	chain: string;
	/** Version 2 only. */
	scrubId?: string;
	/** The chain's old repo id. Version 2 only. */
	oldId?: number;
	issues: ArchivedIssue[];
}

/** Which scrub and which old repo an archive file belongs to. */
export interface ArchiveIdentity {
	scrubId: string;
	oldId: number;
}

/** One restore item's recorded failure. No `kind`: the item was tried. `mapping`: the snapshot could not be mapped onto
 * the API. `read`: the kind's list could not be read, so the item was not tried. */
export type RestoreFailure = { item: string; status: number; kind?: "mapping" | "protected-env" | "read" };

/** An issue root recorded as lost. */
export interface LostIssue {
	number: number;
	node: string;
	at: string;
	reason: string;
	/** What GitHub couldn't answer. */
	unchecked: string[];
}

/** An issue transfer root settled on its own word. */
export interface ConfirmedIssue extends LostIssue {
	adopted: string;
	/** Its number in the holding repo. */
	holding: number;
}

/** One chain: the source repo's identity, its sessions, its walk state (design #291 §3a). */
/** The lock of an issue: GitHub's reason, or none. */
export interface IssueLock {
	reason: LockReason | null;
}

/** A lock as GitHub reports it. `unknown`: its reason is one this broker couldn't put back. */
export type ReadLock = IssueLock & { unknown?: true };

/** One saved word list (#536): the id of its file, how many words, and when it was sent. */
export interface WordsRef {
	id: string;
	count: number;
	at: string;
}

/** A chain's word list. The words are in a file of their own; the state never holds one. `approved` is the time of the
 * last approval and `print` the fingerprint of the approved words. `proposed` is a longer or other list sent after a
 * delete, not approved yet. */
export type ChainWords = WordsRef & { approved: string | null; print: string | null; proposed?: WordsRef };

/** Where an issue was when it was searched: the old repo, holding or the recreated one. */
export type SearchIn = "old" | "holding" | "new";
/** What a search result is valid for: the list, and the place and node the issue had. */
/** No `node` where a lookup by number gave no issue that is ours. */
export type SearchMark = { list: string; at: string; in: SearchIn; node?: string };
export type SearchCounts = { comments: number; versions: number; renames: number };

/** What `issue_search` saved for one original number (#536). Words are positions in the list. */
export interface SearchEntry {
	/** The last whole read. */
	result?: SearchMark & { node: string; words: number[]; kinds: string[]; counts: SearchCounts };
	/** A later read that couldn't read it all. */
	unreadable?: SearchMark & { why: string };
	/** Calls in a row that failed on this issue alone, at this node. */
	failed?: { node: string; calls: number };
	/** Counts that have to be seen again before they are believed, where and when they were first seen. */
	lower?: { counts: SearchCounts; at: string; node: string };
}

/** The switch of the original to private: what the owner approved for it, and what was sent. */
export interface PrivateRecord {
	/** When the code was used whose approval says that the broker makes the repo private. */
	approved?: string;
	/** When the broker first asked GitHub to. Kept from then on: it is since when the repo counts as made private. */
	asked?: string;
	/** When the latest switch that GitHub then confirmed was made. Missing where no answer and read proved one. */
	at?: string;
	/** What the approval named as unread and accepts to lose. */
	unread?: string[];
	kept?: KeptSettings;
	/** When a later scrub took this note over. */
	passed?: string;
}

/** The saved settings and kinds that depend on the repo being public, carried from one scrub of a repo to the next. */
export interface KeptSettings {
	kinds: Partial<Record<SnapshotKind, unknown>>;
	settings?: SavedSettings;
	why?: string;
	counts?: Pick<DestructionSet, "forks" | "securityAdvisories">;
}

export interface ChainRecord {
	private?: PrivateRecord;
	oldId: number;
	oldName: string;
	newId: number | null;
	/** The highest issue, PR or discussion number seen (they share the sequence). */
	maxNumber: number;
	agent: string;
	phase: ChainPhase;
	/** Whether the repo has npm provenance (recorded at the delete reserve, checked at the
	 * delete consume: a provenance repo needs its npm ack recorded first). */
	npmProvenance?: boolean;
	/** The repo's owner's GitHub type, recorded at the delete coverage proof (round-12
	 * item 7): the owner-list reads after the repo is gone use the recorded type, not a
	 * login comparison. */
	ownerType?: "User" | "Organization";
	/** The number the next transfer back, rebuild or placeholder must land on. */
	nextNumber: number;
	/** The number shift accepted with `resume --accept-shift` (design #291 §4). */
	offset: number;
	sessions: SessionRecord[];
	snapshot: ChainSnapshot | null;
	destructionSet: DestructionSet | null;
	npmAck: NpmAckRecord | null;
	delete: { attempted: string | null; confirmed: string | null; retries?: number };
	/** The DELETEs sent for this chain that aren't settled, one time each (the time `delete.attempted` had when it was sent). A call takes its own entry out after a refusal that proves nothing was written, or in the save that confirms its own successful DELETE. */
	deleteSent?: string[];
	/** The settings the DELETE was sent without having read, by id. */
	unreadAtDelete?: string[];
	/** Set by root's `resolve <chain> delete`, or by the save that confirms a lone unanswered DELETE: every entry up to this time is settled. An entry is open when it is later than this. */
	deleteCleared?: string;
	/** Moves sent and not yet confirmed, by the issue's node id: the time of the last request. Saved before it is sent; only shown
	 * and used for order. No time closes one. */
	transfers?: Record<string, string>;
	create: {
		attempted: string | null;
		confirmed: string | null;
		/** Round-9 M1: the stage-one write's unique id (random hex per call), beside the
		 * confirmed time. The settled compare-and-set uses it: two stage-one writes can
		 * share a millisecond, so the timestamp alone cannot tell them apart. Optional so
		 * a chain proven before this change still parses (undefined === undefined
		 * compares equal; the in-process guard is the first line anyway). */
		proofId?: string;
		/** Every create attempt (design #291 §4, PC): the durable `attempted` time and the
		 * 128-bit nonce whose marker the create carried. Append-only; the adoption matches
		 * the repo's description against one of these and its window. */
		attempts?: Array<{ at: string; nonce: string }>;
	};
	/** Keyed by node id; `pending:<source node id>` while a transfer is in flight (the
	 * adoption resolves it), carrying the original issue's creation time as the adoption
	 * key and, once it lands back, the number it landed on. */
	movedOut: Record<
		string,
		{ originalNumber: number; resolution: MovedOutResolution; createdAt?: string; landedNumber?: number; landedNode?: string }
	>;
	/** The holding nodes whose transfer back got no success, oldest failure first: `abort` reads where each one is before
	 * it sends it again. */
	retry?: string[];
	/**
	 * Issues the broker unlocked so that they could be moved, by original number, until each is locked again.
	 * `number` is where a returned issue landed, which its record doesn't keep.
	 */
	unlocked?: Record<string, IssueLock & { number?: number }>;
	/** The lock each issue last had when the broker put it back or root waived it, by original number. */
	locks?: Record<string, IssueLock>;
	/** The chain's halt, if any (design #291 §4c): every action but session_status is
	 * refused until root resumes with --accept-shift or --after-squat (the live session
	 * can still be closed — it writes nothing upstream, round-4 M-C). */
	halt: HaltRecord | null;
	/** The halts beyond the first (§3c: halts accumulate — a chain keeps every halt
	 * reason it has been given; each resume removes only its own reason and the chain
	 * stays halted while any remains). */
	haltMore?: HaltRecord[];
	/** The per-chain marker nonce (design #291 §4c, Number-consuming actions): the HMAC
	 * key for every walk marker's authenticator (rebuild, placeholder, comment). It never
	 * appears in any body or request — the authenticator does. Stored in the 0600 store
	 * like the scrub token's hash. */
	nonce: string;
	words?: ChainWords;
	/** By original number. */
	search?: Record<string, SearchEntry>;
	/** The number a number-consuming action has claimed and is calling upstream for (the
	 * concurrency guard for the walk): set under the mutex with the spend, cleared on the
	 * record or the refund. A second number-consuming call while a claim is held refuses.
	 * `at` is when the claim was taken: a claim whose holder died (a crash, a non-refundable
	 * error) would wedge the walk for good, so a retry may take over a STALE claim on the
	 * same number once the pre-check proves nothing landed there. */
	claim: { number: number; intent: "transfer-back" | "rebuild" | "placeholder" | "pull"; at: string } | null;
	/** original number → the rebuilt issue's node id. */
	rebuilt: Record<string, string>;
	/** Placeholder node ids this chain created. */
	placeholders: string[];
	/** The notices on pull requests' numbers, by original number. They stay, unlike the placeholders. `number` is
	 * where the notice landed; `gone` is one GitHub has proven is no longer in the repo. */
	pulls?: Record<string, { nodeId: string; number: number; closed: boolean; gone?: true }>;
	/** The restore kinds applied, with the items applied under each. */
	restoreKinds: Record<string, string[]>;
	/** Restore items the caller waived, per kind (design §4c, restore_waive): only for an
	 * item whose restore the broker itself saw fail with a recorded 404 or 422. */
	waivedItems: Record<string, Array<{ item: string; reason: string; by?: "root" | "agent" }>>;
	/** The restore failures the broker itself recorded, per kind (design §4c, B2): the
	 * only thing that authorizes a waive. */
	restoreFailures: Record<string, RestoreFailure[]>;
	/** When a restore began to switch Actions on, until its result is saved (#482). */
	switching?: { actions: string } | null;
	/** The org secret-access re-grant (design §4c, secret_access): when it ran and what
	 * was done (a gone secret or variable is recorded done and listed in manual.md). */
	secretAccess: { at: string; done: Array<{ kind: string; name: string; gone: boolean }> } | null;
	/** The onboarding run (design §4c, dispatch, M5): the org-onboarding dispatch with
	 * dry_run=false, bound ONLY by the run id the dispatch response returned. An unbound
	 * dispatch can never satisfy finish. `repo` is the org repo the run lives on. */
	onboarding: { workflow: string; repo: string; runId: number | null; bound: boolean; dispatchedAt: string } | null;
	/** Every dispatch this chain started, bound or not (the audit trail). */
	dispatches: Array<{ entry: string; workflow: string; repo: string; ref: string; runId: number | null; bound: boolean; at: string }>;
	/** When settings_diff ran (design §4c: restored onward). */
	settingsDiffAt: string | null;
	/** What the last settings_diff found different; null once a restore has written since. */
	/** `unread`: the saved settings that couldn't be compared, by name. */
	settingsDiff?: { at: string; differs: string[]; unread?: string[] } | null;
	/** When the chain finished (design §4c, finish). */
	finishedAt: string | null;
	/** When the chain aborted (design §4b, abort): the retention clock for an aborted chain
	 * (§3a Retention — a finished chain ages from finishedAt, an aborted one from here). */
	abortedAt: string | null;
	/** Set by root's `retire` when it left something behind for good: when, and how many issues are or may be in holding. */
	stranded?: { at: string; count: number };
	handedOver?: HandOverRecord;
	/** Issues root recorded as lost, and records root settled on its own word, each with its reason. */
	lost?: LostIssue[];
	confirmed?: ConfirmedIssue[];
	/** The single-use steps accepted for this chain. */
	stepsAccepted: number[];
	/** The foreign issues the walk found at numbers it expected to fill, recorded by
	 * `resume --accept-shift` (design #291 §4c: "the foreign node is recorded"). A `gone`
	 * number (a deleted issue held it) has no node to name — the record stands without
	 * one. */
	foreign: Array<{ nodeId?: string; number: number; at: string }>;
}

/** The broker-held lock on the holding repo (design #291 §4a): one per scrub, no token. */
export interface HoldingLock {
	scrubId: string;
	acquiredAt: string;
	/** The holder's user (design #291 §4a): the marker's `user` survives a phase change
	 * even when its merge cannot read the branch file — the store is the durable copy. */
	user?: string;
}

/** One scrub: its token hash, the holding lock, its chains (design #291 §3a). */
export interface ScrubRecord {
	scrubId: string;
	/** SHA-256 of the scrub token — the token itself never lands on disk. */
	tokenHash: string;
	/** The key hash the marker on holding carries, where a hand-over has changed the key since (#555). */
	markerHash?: string;
	holdingLock: HoldingLock | null;
	chains: ChainRecord[];
}

/** The key hash the marker on holding is compared with. */
export const markerHashOf = (scrub: Pick<ScrubRecord, "tokenHash" | "markerHash">): string => scrub.markerHash ?? scrub.tokenHash;

/** A chain root gave to another agent: the last time, from whom and to whom. */
export interface HandOverRecord {
	at: string;
	from: string;
	to: string;
}

/** The reservation's kinds (design #291 §3b): each backs exactly one consuming call;
 * `batch` backs `batch_approve` (§3c). */
export type ReservationKind = "open" | "delete" | "npm_ack" | "batch";

/** The batched reservation's steps (§3c): exactly one step type per batch. */
export type BatchStep = ReservationKind;

/** One batch item's recorded payload (§3c): the per-step values as for the kind in §3b,
 * minus the grant status. Shared by the reservation and the grant. */
export type BatchItemPayload = Omit<BatchGrantItem, "status" | "reason">;

/** One batch grant item's status (§3c): ready → drawn or dropped. A drawn item moves back to ready only when
 * its session ended before anything was sent or recorded. */
export type BatchItemStatus = "ready" | "drawn" | "dropped";

/** One recorded item of a batch grant (§3c): the repo id and canonical name the broker
 * read itself, its status, and the per-step payload as for the kind in §3b. */
export interface BatchGrantItem {
	id: number;
	name: string;
	status: BatchItemStatus;
	/** Why it dropped (§3c): the bucket-4 reason, `aborted`, `halted`, `revoked`, or
	 * the agent's own cancel. A drawn item keeps its step outcome here, or that
	 * a cancel came while it was being drawn. */
	reason?: string;
	/** The destruction set the broker read at reserve, re-read at every later check. */
	destructionSet: DestructionSet;
	/** `open`: the item's budgets and session length (an estimate; recomputed at draw). */
	budgets?: Record<string, number>;
	sessionLengthSeconds?: number;
	globalShare?: number;
	/** `delete`: the issue count that must be zero and the npm-provenance state. */
	issueCount?: number;
	npmProvenance?: boolean;
	/** `delete`: why the provenance answer is `none` when the registry doesn't know the package. */
	npm?: { note: string };
	/** `delete`: set when the repo has pull requests. */
	pulls?: PullsWord;
	/** `delete` and `open`: the settings named in `unread`. */
	unread?: NamedUnread[];
	/** `open`: the item's approval says what the broker does to keep the repo private. */
	private?: true;
	/** `npm_ack`: the package list checked at reserve (§6). */
	packages?: string[];
	/** The facts behind the item's sentences; absent from a grant an older version saved. */
	said?: Partial<Said>;
}

/** A setting a delete's approval names as unread. `who`: it was read, but not who is meant in it. `found`: the approval
 * said that there is one. */
export type NamedUnread = { id: string; who?: true; found?: true };
const isNamedUnread = (v: unknown): v is NamedUnread =>
	isObject(v) && typeof v.id === "string" && (v.who === undefined || v.who === true) && (v.found === undefined || v.found === true);

/** Why a grant is no longer live (§3c). */
export type BatchRevocation = "connection" | "restart" | "reset" | "import" | "revoke" | "cancel" | "halt" | "expiry";

/** The revocation values, for the parse (checked membership, no cast). */
export const BATCH_REVOCATIONS: readonly BatchRevocation[] = [
	"connection",
	"restart",
	"reset",
	"import",
	"revoke",
	"cancel",
	"halt",
	"expiry"
];

/** Whether `v` names one of the revocation reasons (the parse's narrowing). */
const revocationNames: ReadonlySet<string> = new Set(BATCH_REVOCATIONS);
export const isBatchRevocation = (v: unknown): v is BatchRevocation => typeof v === "string" && revocationNames.has(v);

/** One batch grant (§3c): one code approved one step type for a named repo list. */
export interface BatchGrantRecord {
	grantId: string;
	step: BatchStep;
	scrubId: string;
	/** The Claude Code session and the broker connection the approval bound. */
	session: string;
	connectionId: string;
	tokenHash: string;
	createdAt: string;
	/** Fixed at approval: approval + scrub.batchGrantSeconds, shown in the reserve result. */
	expiresAt: string;
	/** The agent the approve authenticated — the caller `session_status`/`pending` show. */
	agent: string;
	/** Set when the grant is no longer live, with the reason. */
	revoked?: BatchRevocation;
	items: BatchGrantItem[];
}

/** What every reservation records, whatever its kind (design #291 §3b). */
export interface ReservationCommon {
	id: string;
	kind: ReservationKind;
	owner: string;
	repo: string;
	/**
	 * The repo's numeric id at reserve (design #291 §3: repos are identified by id). The
	 * consuming call re-reads the live repo and refuses when the id differs — a delete and
	 * recreate of the name inside the hold can't spend the code against the squatter.
	 */
	repoId: number;
	/** The agent user that reserved, and the broker connection it reserved on. */
	agent: string;
	connectionId: string;
	/** The Claude Code session the agent named (self-reported). */
	session: string;
	/** SHA-256 of the scrub token presented at reserve. */
	tokenHash: string;
	createdAt: string;
	expiresAt: string;
	/**
	 * When the reservation's code was spent (design #291 review: a failed open write must
	 * not leave the reservation consumable after its code was spent). Set BEFORE the open's
	 * own write; a spent reservation is never consumable again.
	 */
	spentAt?: string;
	/** The facts behind the approval's sentences (a batch's stand on its items). */
	said?: Partial<Said>;
}

/** The kind-specific payload: `open` buys a session, `delete`/`npm_ack` carry their checks. */
export type ScrubReservation = ReservationCommon &
	(
		| {
				kind: "open";
				scrubId: string;
				budgets: Record<string, number>;
				sessionLengthSeconds: number;
				continuation: boolean;
				/** The session's share of the broker-wide write cap (ops/hour), fixed at reserve (§3). */
				globalShare: number;
				/** The approval says what the broker does to keep the repo private. */
				private?: true;
				unread?: NamedUnread[];
				destructionSet: DestructionSet;
		  }
		| {
				kind: "delete";
				issueCount: number;
				npmProvenance: boolean;
				npm?: { note: string };
				pulls?: PullsWord;
				unread?: NamedUnread[];
				destructionSet: DestructionSet;
		  }
		| { kind: "npm_ack"; packages: string[]; destructionSet: DestructionSet }
		| {
				kind: "batch";
				/** The one step type the code approves (§3c). */
				step: BatchStep;
				scrubId: string;
				items: BatchItemPayload[];
		  }
	);

/** The store file's whole content (design #291 §3a). */
/** The checked record narrowing for values read out of the store or a snapshot: the
 * guard (typeof) and the narrowing sit together, so a mistyped value reads as undefined
 * instead of a wrong-typed value. */
export const asRecord = (v: unknown): Record<string, unknown> | undefined => (isObject(v) ? v : undefined);

/** The checked list narrowing: only the object items survive; a mistyped list is empty. */
export const asRecords = (v: unknown): Array<Record<string, unknown>> =>
	Array.isArray(v) ? v.filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null) : [];

export interface ScrubState {
	version: 1;
	/**
	 * The highest wall time the store has seen (design #291 §3a): expiry and cooldown
	 * checks use the larger of this and now, so a clock that jumps back can't un-expire
	 * anything. Bumped on every write.
	 */
	clockFloorMs: number;
	/** When root last repaired the recorded time (`--clock`): a daemon that reads a new one takes over the file's time. */
	clockSet?: number;
	/**
	 * When the current cooldown ends (design #291 §3b), as ms since the epoch; 0 when none
	 * runs. Started on every lapse, void, consume and cancel — and on create, reset and
	 * import — and measured against the clock floor.
	 */
	cooldownUntilMs: number;
	/** The single pending reservation (one global slot), or null. */
	reservation: ScrubReservation | null;
	/** Live scrubs by id. */
	scrubs: Record<string, ScrubRecord>;
	/** The batch grants (§3c), newest last. A grant is live until revoked or expired. */
	grants: BatchGrantRecord[];
	/** The lines for manual.md that are saved but not yet written to the file. Absent means none. */
	manual?: ManualEntry[];
}

/** One line queued for manual.md: its text (without the leading "- ") and an id that tells it apart. */
export interface ManualEntry {
	id: string;
	line: string;
}

export function emptyScrubState(now = Date.now()): ScrubState {
	return { version: 1, clockFloorMs: now, cooldownUntilMs: 0, reservation: null, scrubs: {}, grants: [] };
}

const isIso = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const isIssueState = (v: unknown): v is ChainSnapshot["issueState"] =>
	isObject(v) &&
	Object.entries(v).every(([number, entry]) => {
		if (!isObject(entry) || typeof entry.locked !== "boolean" || typeof entry.pinned !== "boolean") return false;
		// The lock reason is one of GitHub's own values, or absent — anything else rejects
		// the file (fail closed), so no foreign string ever reaches the PATCH
		// (round-3 item 5).
		const reason = entry.activeLockReason;
		return isCount(Number(number)) && (reason === undefined || reason === null || isLockReason(reason));
	});
/** The store's issueState entries carry `activeLockReason: string | null`; an entry that
 * predates the field normalizes its undefined to null (round-3 item 10). */
function normalizeIssueState(v: ChainSnapshot["issueState"]): ChainSnapshot["issueState"] {
	const out: ChainSnapshot["issueState"] = {};
	for (const [number, entry] of Object.entries(v)) out[number] = { ...entry, activeLockReason: entry.activeLockReason ?? null };
	return out;
}
const isPullStates = (v: unknown): v is Record<string, PullState> =>
	isObject(v) && Object.values(v).every((state) => state === "open" || state === "closed" || state === "merged");
const isNotices = (v: unknown): v is NonNullable<ChainRecord["pulls"]> =>
	isObject(v) &&
	Object.values(v).every(
		(n) =>
			isObject(n) &&
			typeof n.nodeId === "string" &&
			isCount(n.number) &&
			typeof n.closed === "boolean" &&
			(n.gone === undefined || n.gone === true)
	);
function isPullsWord(v: unknown): v is PullsWord {
	return isObject(v) && isCount(v.saved) && Array.isArray(v.open) && v.open.every((n) => isCount(n));
}
const isChainSnapshot = (v: unknown): v is ChainSnapshot =>
	isObject(v) &&
	(v.pulls === undefined || isPullStates(v.pulls)) &&
	isIso(v.takenAt) &&
	(v.format === undefined || (typeof v.format === "number" && Number.isInteger(v.format))) &&
	isObject(v.kinds) &&
	(v.settings === undefined || isSavedSettings(v.settings)) &&
	(v.switched === undefined || (isObject(v.switched) && isIso(v.switched.at) && isSavedSettings(v.switched.settings))) &&
	isIssueState(v.issueState) &&
	(v.orgSecretAccess === undefined ||
		(isObject(v.orgSecretAccess) &&
			Array.isArray(v.orgSecretAccess.actions) &&
			v.orgSecretAccess.actions.every((x) => typeof x === "string") &&
			Array.isArray(v.orgSecretAccess.dependabot) &&
			v.orgSecretAccess.dependabot.every((x) => typeof x === "string") &&
			Array.isArray(v.orgSecretAccess.variables) &&
			v.orgSecretAccess.variables.every((x) => typeof x === "string")));
const isKept = (v: unknown): v is KeptSettings =>
	isObject(v) &&
	isObject(v.kinds) &&
	(v.settings === undefined || isSavedSettings(v.settings)) &&
	(v.why === undefined || typeof v.why === "string") &&
	(v.counts === undefined ||
		(isObject(v.counts) && [v.counts.forks, v.counts.securityAdvisories].every((n) => n === null || typeof n === "number")));
const isChainPhase = (v: unknown): v is ChainPhase => typeof v === "string" && CHAIN_PHASES.has(v);
/** A map whose values are all strings (the rebuilt map's shape). */
const isStringMap = (v: unknown): v is Record<string, string> =>
	isObject(v) && Object.values(v).every((value) => typeof value === "string");
/** A map whose values are all string arrays (the restoreKinds' shape). */
const isStringArrayList = (v: unknown): v is Record<string, string[]> =>
	isObject(v) && Object.values(v).every((value) => Array.isArray(value) && value.every((item) => typeof item === "string"));
/** The delete/create stamps' shape (validated, then built without a cast). */
const isStampable = (
	v: Record<string, unknown>
): v is {
	attempted: string | null;
	confirmed: string | null;
	proofId?: string;
	retries?: number;
	/** Not validated here — the create attempts have their own guard at the call site. */
	attempts?: unknown;
} =>
	(v.attempted === null || isIso(v.attempted)) &&
	(v.confirmed === null || isIso(v.confirmed)) &&
	// Round-9 M1: optional, so a state file proven before proofId existed still parses.
	(v.proofId === undefined || typeof v.proofId === "string") &&
	(v.retries === undefined || isCount(v.retries));
/** The create attempts' shape (design #291 §4, PC): an ISO time and a non-empty nonce,
 * or the file is corrupt (fail closed). */
const isCreateAttempts = (v: unknown): v is Array<{ at: string; nonce: string }> =>
	Array.isArray(v) && v.every((a) => isObject(a) && isIso(a.at) && typeof a.nonce === "string" && a.nonce !== "");
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isLost = (v: unknown): v is LostIssue =>
	isObject(v) &&
	isCount(v.number) &&
	typeof v.node === "string" &&
	isIso(v.at) &&
	typeof v.reason === "string" &&
	isStringList(v.unchecked);
const isConfirmed = (v: unknown): v is ConfirmedIssue => isObject(v) && isLost(v) && typeof v.adopted === "string" && isCount(v.holding);
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

const isStranded = (v: unknown): v is NonNullable<ChainRecord["stranded"]> => isObject(v) && isIso(v.at) && isCount(v.count);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const isNameSource = (v: unknown): v is NameSource => {
	if (!isObject(v)) return false;
	if (v.by === "agent") return v.source === "history" || v.source === "logs" || v.source === "other";
	if (v.by !== "broker") return false;
	if (v.source === "repo" || v.source === "open") return true;
	return (v.source === "file" || v.source === "run") && typeof v.file === "string" && isCount(v.line);
};
const isLookedName = (v: unknown): v is LookedName =>
	isObject(v) &&
	isPackageType(v.type) &&
	typeof v.name === "string" &&
	isNameSource(v.from) &&
	(v.link === undefined || v.link === "here" || v.link === "elsewhere");
const isLinkedPackage = (v: unknown): v is LinkedPackage =>
	isObject(v) &&
	isCount(v.id) &&
	typeof v.type === "string" &&
	typeof v.name === "string" &&
	typeof v.visibility === "string" &&
	(v.versions === undefined || isCount(v.versions)) &&
	(v.url === undefined || typeof v.url === "string");

/** The linked packages of a stored destruction set, or undefined when any part is wrong. */
export function parseLinked(v: unknown): DestructionSet["linked"] {
	if (!isObject(v)) return undefined;
	const { packages, looked, gaps } = v;
	if (!Array.isArray(packages) || !packages.every(isLinkedPackage)) return undefined;
	if (!Array.isArray(looked) || !looked.every(isLookedName)) return undefined;
	if (gaps !== undefined && !isStringList(gaps)) return undefined;
	return { packages, looked, ...(gaps !== undefined ? { gaps } : {}) };
}

/** The destructive-set shape as the validator sees it: counts may be null (not read yet), flags may not. */
function parseDestructionSet(v: unknown): DestructionSet | undefined {
	if (!isObject(v)) return undefined;
	const n = (x: unknown): x is number | null => x === null || isCount(x);
	const s = v.secrets;
	if (!isObject(s) || !n(s.repo) || !n(s.environment) || !n(s.dependabot) || !n(s.codespaces)) return undefined;
	if (
		!n(v.forks) ||
		!n(v.pullRequests) ||
		!n(v.discussions) ||
		typeof v.wiki !== "boolean" ||
		!n(v.projects) ||
		!n(v.releases) ||
		!n(v.releaseAssets) ||
		!n(v.packages) ||
		typeof v.pages !== "boolean" ||
		!n(v.actionsArtifacts) ||
		!n(v.securityAdvisories) ||
		!n(v.deployKeys) ||
		!n(v.stars) ||
		!n(v.watchers)
	)
		return undefined;
	// The identities (should-fix 1): a deleted fork replaced by a new one is growth — the
	// field must survive the store's round-trip, else a reload reads false growth and
	// halts chains. Present but malformed rejects the file (fail closed).
	let identities: DestructionIdentities | undefined;
	if (v.identities !== undefined) {
		const iv = v.identities;
		if (!isObject(iv)) return undefined;
		const isStrList = (x: unknown): x is string[] => Array.isArray(x) && x.every((t) => typeof t === "string");
		const optList = (x: unknown): x is string[] | undefined => x === undefined || isStrList(x);
		if (!optList(iv.forks) || !optList(iv.releases) || !optList(iv.deployKeys) || !optList(iv.packages) || !optList(iv.securityAdvisories))
			return undefined;
		let secrets: DestructionIdentities["secrets"];
		if (iv.secrets !== undefined) {
			if (!isObject(iv.secrets)) return undefined;
			if (
				!optList(iv.secrets.repo) ||
				!optList(iv.secrets.environment) ||
				!optList(iv.secrets.dependabot) ||
				!optList(iv.secrets.codespaces)
			)
				return undefined;
			const { repo, environment, dependabot, codespaces } = iv.secrets;
			secrets = {
				...(repo !== undefined ? { repo } : {}),
				...(environment !== undefined ? { environment } : {}),
				...(dependabot !== undefined ? { dependabot } : {}),
				...(codespaces !== undefined ? { codespaces } : {})
			};
		}
		identities = {
			...(iv.forks !== undefined ? { forks: iv.forks } : {}),
			...(iv.releases !== undefined ? { releases: iv.releases } : {}),
			...(iv.deployKeys !== undefined ? { deployKeys: iv.deployKeys } : {}),
			...(iv.packages !== undefined ? { packages: iv.packages } : {}),
			...(iv.securityAdvisories !== undefined ? { securityAdvisories: iv.securityAdvisories } : {}),
			...(secrets !== undefined ? { secrets } : {})
		};
	}
	let stops: DestructionSet["stops"];
	if (v.stops !== undefined) {
		if (!isObject(v.stops)) return undefined;
		const { archived, format, immutable } = v.stops;
		if (typeof archived !== "boolean" || (format !== "sha1" && format !== "sha256")) return undefined;
		if (!Array.isArray(immutable) || !immutable.every((t): t is string => typeof t === "string")) return undefined;
		stops = { archived, format, immutable };
	}
	// `hidden`: kept when well-formed, dropped otherwise.
	const shown = isObject(v.hidden) ? v.hidden : {};
	const hidden: NonNullable<DestructionSet["hidden"]> = {
		...(isCount(shown.forks) && shown.forks > 0 ? { forks: shown.forks } : {}),
		...(shown.discussions === "off" || shown.discussions === "unknown" ? { discussions: shown.discussions } : {})
	};
	// The linked packages: present but malformed, or not matching the count, rejects the file.
	let linked: DestructionSet["linked"];
	if (v.linked !== undefined) {
		linked = parseLinked(v.linked);
		if (!linked || linked.packages.length !== v.packages) return undefined;
	}
	return {
		forks: v.forks,
		pullRequests: v.pullRequests,
		discussions: v.discussions,
		wiki: v.wiki,
		projects: v.projects,
		releases: v.releases,
		releaseAssets: v.releaseAssets,
		packages: v.packages,
		pages: v.pages,
		actionsArtifacts: v.actionsArtifacts,
		securityAdvisories: v.securityAdvisories,
		secrets: { repo: s.repo, environment: s.environment, dependabot: s.dependabot, codespaces: s.codespaces },
		deployKeys: v.deployKeys,
		stars: v.stars,
		watchers: v.watchers,
		...(linked !== undefined ? { linked } : {}),
		...(identities !== undefined ? { identities } : {}),
		...(stops !== undefined ? { stops } : {}),
		...(Object.keys(hidden).length > 0 ? { hidden } : {})
	};
}

function parseSession(v: unknown): SessionRecord | undefined {
	if (!isObject(v) || !isIso(v.openedAt) || !isIso(v.expiresAt) || !isObject(v.declared) || !isObject(v.remaining)) return undefined;
	const budgets = (b: Record<string, unknown>): Record<string, number> | undefined => {
		const out: Record<string, number> = {};
		for (const [name, n] of Object.entries(b)) {
			if (!isCount(n)) return undefined;
			out[name] = n;
		}
		return out;
	};
	const declared = budgets(v.declared);
	const remaining = budgets(v.remaining);
	if (!declared || !remaining) return undefined;
	// Sessions opened before the pacer landed carry none.
	const globalShare = v.globalShare;
	if (globalShare !== undefined && !isShare(globalShare)) return undefined;
	const closedAt = v.closedAt;
	if (closedAt !== undefined && !isIso(closedAt)) return undefined;
	return {
		openedAt: v.openedAt,
		expiresAt: v.expiresAt,
		declared,
		remaining,
		...(globalShare !== undefined ? { globalShare } : {}),
		...(closedAt !== undefined ? { closedAt } : {})
	};
}

/** Where the part that rejected a file sits, when the parse can say. A place never holds a value from the file. */
export interface Place {
	at?: string;
}

/** Note the place and reject. */
const refuse = (place: Place, at: string): undefined => void (place.at = at);

/** A key of the file as a place shows it: a short plain name, or "?" (anything longer could be a token). */
const keyName = (key: string): string => (/^[A-Za-z0-9_.-]{1,36}$/.test(key) ? key : "?");

/** A word list's reference; the id goes into a file name, so only its own form is taken. */
const isWordsRef = (v: unknown): v is WordsRef =>
	isObject(v) && typeof v.id === "string" && /^[0-9a-f]{32}$/.test(v.id) && isCount(v.count) && isIso(v.at);
const isSearchCounts = (v: unknown): v is SearchCounts => isObject(v) && isCount(v.comments) && isCount(v.versions) && isCount(v.renames);
const isSearchMark = (v: unknown): v is SearchMark & Record<string, unknown> =>
	isObject(v) &&
	typeof v.list === "string" &&
	isIso(v.at) &&
	(v.in === "old" || v.in === "holding" || v.in === "new") &&
	(v.node === undefined || typeof v.node === "string");
const isSearchEntry = (v: unknown): v is SearchEntry =>
	isObject(v) &&
	(v.result === undefined ||
		(isSearchMark(v.result) &&
			typeof v.result.node === "string" &&
			Array.isArray(v.result.words) &&
			v.result.words.every(isCount) &&
			Array.isArray(v.result.kinds) &&
			v.result.kinds.every((kind) => typeof kind === "string") &&
			isSearchCounts(v.result.counts))) &&
	(v.unreadable === undefined || (isSearchMark(v.unreadable) && typeof v.unreadable.why === "string")) &&
	(v.failed === undefined || (isObject(v.failed) && typeof v.failed.node === "string" && isCount(v.failed.calls))) &&
	(v.lower === undefined || (isObject(v.lower) && typeof v.lower.node === "string" && isIso(v.lower.at) && isSearchCounts(v.lower.counts)));
const isSearch = (v: unknown): v is Record<string, SearchEntry> => isObject(v) && Object.values(v).every(isSearchEntry);

const isChainWords = (v: unknown): v is ChainWords =>
	isWordsRef(v) &&
	"approved" in v &&
	"print" in v &&
	(v.approved === null ? v.print === null : isIso(v.approved) && typeof v.print === "string") &&
	// A proposal stands only beside an approved list.
	(!("proposed" in v) || (v.approved !== null && isWordsRef(v.proposed)));

const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
const isOwnerType = (v: unknown): v is NonNullable<ChainRecord["ownerType"]> => v === "User" || v === "Organization";
/** A session's share of the write cap: it can be a fraction. */
const isShare = (v: unknown): v is number => isNumber(v) && v > 0;
const isBudgetMap = (v: unknown): v is Record<string, number> => isObject(v) && Object.values(v).every((n) => isCount(n));

/** How one optional field is read: undefined refuses it, and without `is` it is left out. */
type Field<T> = (value: unknown) => { is?: T } | undefined;
type OptionalKey<T> = { [K in keyof T]-?: Record<never, never> extends Pick<T, K> ? K : never }[keyof T];
type Optional<T> = Pick<T, OptionalKey<T>>;
/** A line for every field of `T`: one that is missing doesn't compile, so none is saved and then dropped on reading. */
type Fields<T> = { [K in keyof T]-?: Field<Exclude<T[K], null | undefined>> };

/** A field kept as it stands, a list that is copied, and a field with a parser of its own. */
function when<T>(is: (v: unknown) => v is T): Field<T> {
	return (v) => (is(v) ? { is: v } : undefined);
}
function listed<T>(is: (entry: unknown) => entry is T): Field<T[]> {
	return (v) => (isListOf(v, is) ? { is: [...v] } : undefined);
}
function parsed<T>(parse: (v: unknown) => T | undefined): Field<T> {
	return (v) => {
		const is = parse(v);
		return is === undefined ? undefined : { is };
	};
}
/** A map, rebuilt entry by entry. */
const mapped =
	<T>(read: (entry: unknown, key: string) => T | undefined): Field<Record<string, T>> =>
	(v) => {
		if (!isObject(v)) return undefined;
		const out: Record<string, T> = {};
		for (const [key, entry] of Object.entries(v)) {
			const got = read(entry, key);
			if (got === undefined) return undefined;
			out[key] = got;
		}
		return { is: out };
	};

/** The table's fields that the value has (or those `names` asks for); `bad` is the first that can't be read. */
function readFields<T>(value: Record<string, unknown>, fields: Fields<T>, names?: Array<keyof T>): { read: Partial<T> } | { bad: keyof T } {
	const read: Partial<T> = {};
	for (const name in fields) {
		const raw = value[name];
		if (raw === undefined || (names && !names.includes(name))) continue;
		const got = fields[name](raw);
		if (!got) return { bad: name };
		if (got.is !== undefined) read[name] = got.is;
	}
	return { read };
}

const lockAt = (entry: unknown, key: string): IssueLock | undefined =>
	isCount(Number(key)) && isObject(entry) && (entry.reason === null || isLockReason(entry.reason)) ? { reason: entry.reason } : undefined;

const CHAIN_FIELDS: Fields<Optional<ChainRecord>> = {
	retry: listed(isText),
	npmProvenance: when(isBoolean),
	ownerType: when(isOwnerType),
	pulls: when(isNotices),
	words: when(isChainWords),
	search: when(isSearch),
	// A note of a switch on (#482) or of a settings_diff: null means none.
	switching: (v) => (v === null ? {} : isObject(v) && isIso(v.actions) ? { is: { actions: v.actions } } : undefined),
	settingsDiff: (v) =>
		v === null
			? {}
			: isObject(v) && isIso(v.at) && isTexts(v.differs) && (v.unread === undefined || isTexts(v.unread))
				? { is: { at: v.at, differs: [...v.differs], ...(v.unread === undefined ? {} : { unread: [...v.unread] }) } }
				: undefined,
	deleteSent: listed(isIso),
	unreadAtDelete: listed(isText),
	deleteCleared: when(isIso),
	transfers: mapped((at) => (isIso(at) ? at : undefined)),
	unlocked: mapped((debt, key) => {
		const lock = lockAt(debt, key);
		if (!lock || !isObject(debt)) return undefined;
		if (debt.number === undefined) return lock;
		return isCount(debt.number) ? { ...lock, number: debt.number } : undefined;
	}),
	locks: mapped(lockAt),
	stranded: (v) => (isStranded(v) ? { is: { at: v.at, count: v.count } } : undefined),
	handedOver: (v) => (isHandOver(v) ? { is: { at: v.at, from: v.from, to: v.to } } : undefined),
	lost: listed(isLost),
	confirmed: listed(isConfirmed),
	// A silently dropped halt reason could un-halt a chain through `resume --after-batch` (BR review item 8).
	haltMore: parsed(parseHalts),
	private: (v) => {
		if (!isObject(v)) return undefined;
		const out: PrivateRecord = {};
		for (const name of ["approved", "asked", "at", "passed"] as const) {
			const time = v[name];
			if (time === undefined) continue;
			if (!isIso(time)) return undefined;
			out[name] = time;
		}
		if (v.unread !== undefined) {
			if (!isTexts(v.unread)) return undefined;
			out.unread = [...v.unread];
		}
		if (v.kept !== undefined) {
			if (!isKept(v.kept)) return undefined;
			out.kept = v.kept;
		}
		return { is: out };
	}
};

type ChainField = keyof typeof CHAIN_FIELDS;
/** The chain fields whose refusal names the chain only. */
const UNNAMED = new Set<ChainField>([
	"npmProvenance",
	"ownerType",
	"pulls",
	"deleteSent",
	"unreadAtDelete",
	"deleteCleared",
	"transfers",
	"haltMore"
]);

/** A chain's optional fields, all of them or those `names` asks for; notes the place of one that can't be read. */
function chainFields(v: Record<string, unknown>, place: Place, ...names: ChainField[]) {
	const got = readFields(v, CHAIN_FIELDS, names.length > 0 ? names : undefined);
	if ("read" in got) return got.read;
	if (!UNNAMED.has(got.bad)) place.at = got.bad;
	return undefined;
}

/** What a reserved item and a granted one may carry, by step; a reservation uses some of the same lines. */
const APPROVAL_FIELDS: Fields<Optional<BatchItemPayload>> = {
	budgets: when(isBudgetMap),
	sessionLengthSeconds: when(isCount),
	globalShare: when(isShare),
	issueCount: when(isCount),
	npmProvenance: when(isBoolean),
	npm: parsed(parseNpmNote),
	pulls: when(isPullsWord),
	unread: listed(isNamedUnread),
	packages: when(isTexts),
	said: when(isSaid),
	private: when((v): v is true => v === true)
};
const ITEM_FIELDS: Fields<Optional<Omit<BatchGrantItem, keyof BatchItemPayload>>> = { reason: when(isText) };
/** Every reservation's optional fields, and each kind's own. */
const COMMON_FIELDS: Fields<Optional<ReservationCommon>> = {
	spentAt: when(isIso),
	said: APPROVAL_FIELDS.said
};
type OwnFields<K extends ReservationKind> = Fields<Optional<Omit<Extract<ScrubReservation, { kind: K }>, keyof ReservationCommon>>>;
const KIND_FIELDS: { [K in ReservationKind]: OwnFields<K> } = {
	open: { private: APPROVAL_FIELDS.private, unread: APPROVAL_FIELDS.unread },
	delete: { npm: APPROVAL_FIELDS.npm, pulls: APPROVAL_FIELDS.pulls, unread: APPROVAL_FIELDS.unread },
	npm_ack: {},
	batch: {}
};

function parseChain(v: unknown, place: Place): ChainRecord | undefined {
	if (!isObject(v)) return undefined;
	if (!isCount(v.oldId) || typeof v.oldName !== "string") return undefined;
	if (v.newId !== null && !isCount(v.newId)) return undefined;
	if (!isCount(v.maxNumber) || typeof v.agent !== "string") return undefined;
	if (!isChainPhase(v.phase) || !isCount(v.nextNumber) || !isCount(v.offset)) return undefined;
	// A missing nonce would leave a chain's markers forgeable (design #291 §4c): every
	// chain carries one, so a pre-nonce store fails closed (§3a: `sudo gh-broker scrub
	// reset` names the recovery).
	if (typeof v.nonce !== "string" || !v.nonce) return undefined;
	// The moved-out map and the halt must parse exactly (design #291 §3a): anything off
	// the shape rejects the file, fail closed.
	const movedOut = parseMovedOut(v.movedOut, place);
	if (movedOut === undefined) return undefined;
	let halt = parseHalt(v.halt);
	if (halt === undefined) return undefined;
	const claim = parseClaim(v.claim);
	if (claim === undefined) return undefined;
	// The optional fields are read at the end. Those asked for on the way only keep their turn among the refusals.
	if (!chainFields(v, place, "retry", "npmProvenance", "ownerType")) return undefined;
	if (!Array.isArray(v.sessions) || !v.sessions.every((s) => parseSession(s) !== undefined)) return undefined;
	if (v.snapshot !== null && !isChainSnapshot(v.snapshot)) return undefined;
	if (!chainFields(v, place, "pulls", "words", "search")) return undefined;
	if (v.destructionSet !== null && parseDestructionSet(v.destructionSet) === undefined) return undefined;
	if (!chainFields(v, place, "switching", "settingsDiff")) return undefined;
	let npmAck: NpmAckRecord | null = null;
	if (v.npmAck !== null) {
		if (!isObject(v.npmAck)) return undefined;
		const acknowledgedAt = v.npmAck.acknowledgedAt;
		if (!isIso(acknowledgedAt)) return undefined;
		if (!Array.isArray(v.npmAck.packages) || !v.npmAck.packages.every((p) => typeof p === "string")) return undefined;
		npmAck = { acknowledgedAt, packages: v.npmAck.packages.filter((p): p is string => typeof p === "string") };
	}
	if (!isStringMap(v.rebuilt) || !Array.isArray(v.placeholders) || !isStringArrayList(v.restoreKinds)) return undefined;
	const placeholders: string[] = [];
	for (const [i, p] of v.placeholders.entries()) {
		if (typeof p !== "string") return refuse(place, `placeholders[${i}]`);
		placeholders.push(p);
	}
	const waivedItems = parseWaivedItems(v.waivedItems, place);
	const restoreFailures = parseRestoreFailures(v.restoreFailures, place);
	const secretAccess = parseSecretAccess(v.secretAccess, place);
	const onboarding = parseOnboarding(v.onboarding);
	if (onboarding === undefined) return refuse(place, "onboarding");
	if (!waivedItems || !restoreFailures || secretAccess === undefined) return undefined;
	// A missing time means none; anything else must be text or null.
	const times = { settingsDiffAt: v.settingsDiffAt ?? null, finishedAt: v.finishedAt ?? null, abortedAt: v.abortedAt ?? null };
	for (const [name, at] of Object.entries(times)) if (at !== null && typeof at !== "string") return refuse(place, name);
	if (!Array.isArray(v.stepsAccepted) || !v.stepsAccepted.every(isCount)) return undefined;
	if (!isObject(v.delete) || !isObject(v.create) || !isStampable(v.delete) || !isStampable(v.create)) return undefined;
	if (!chainFields(v, place, "deleteSent", "deleteCleared", "transfers", "unlocked", "locks")) return undefined;
	// The create attempts (design #291 §4, PC): a malformed list rejects the file (fail closed).
	if (v.create.attempts !== undefined && !isCreateAttempts(v.create.attempts)) return undefined;
	if (!chainFields(v, place, "stranded", "handedOver", "lost", "confirmed", "private")) return undefined;
	// The foreign records: one per number a foreign issue or a 410 holds, the node id
	// optional (a 410 has none). Malformed entries reject the file (fail closed).
	const foreign: ChainRecord["foreign"] = [];
	if (v.foreign !== undefined) {
		if (!Array.isArray(v.foreign)) return undefined;
		for (const f of v.foreign) {
			if (!isObject(f) || !isCount(f.number)) return undefined;
			const nodeId = f.nodeId;
			if (nodeId !== undefined && typeof nodeId !== "string") return undefined;
			const at = f.at;
			if (at !== undefined && typeof at !== "string") return undefined;
			foreign.push({ ...(nodeId !== undefined ? { nodeId } : {}), number: f.number, at: at ?? "" });
		}
	}
	// The dispatch rows: one per dispatched workflow, the run id null when unbound.
	const dispatches: ChainRecord["dispatches"] = [];
	if (v.dispatches !== undefined) {
		if (!Array.isArray(v.dispatches)) return undefined;
		for (const d of v.dispatches) {
			if (
				!isObject(d) ||
				typeof d.entry !== "string" ||
				typeof d.workflow !== "string" ||
				typeof d.repo !== "string" ||
				typeof d.ref !== "string" ||
				(d.runId !== null && typeof d.runId !== "number") ||
				typeof d.bound !== "boolean" ||
				typeof d.at !== "string"
			)
				return undefined;
			dispatches.push({ entry: d.entry, workflow: d.workflow, repo: d.repo, ref: d.ref, runId: d.runId, bound: d.bound, at: d.at });
		}
	}
	const optional = chainFields(v, place);
	if (!optional) return undefined;
	const { haltMore: accumulated, ...others } = optional;
	let haltMore = accumulated;
	// A null primary halt with a non-empty haltMore is normalized: haltMore[0] is
	// promoted to the primary (the accumulated halts are ordered, so the head is the
	// oldest). Without this the resume CLI's "not halted" throw would reject a chain the
	// parser itself accepts.
	if (halt === null && haltMore && haltMore.length > 0) {
		const [promoted, ...rest] = haltMore;
		halt = promoted;
		haltMore = rest.length > 0 ? rest : undefined;
	}
	return {
		oldId: v.oldId,
		oldName: v.oldName,
		...others,
		...(haltMore !== undefined ? { haltMore } : {}),
		newId: v.newId,
		maxNumber: v.maxNumber,
		agent: v.agent,
		phase: v.phase,
		nextNumber: v.nextNumber,
		offset: v.offset,
		sessions: v.sessions.flatMap((s) => {
			const parsed = parseSession(s);
			return parsed ? [parsed] : [];
		}),
		snapshot: v.snapshot ? { ...v.snapshot, issueState: normalizeIssueState(v.snapshot.issueState) } : null,
		destructionSet: v.destructionSet === null ? null : (parseDestructionSet(v.destructionSet) ?? null),
		npmAck,
		delete: {
			attempted: v.delete.attempted,
			confirmed: v.delete.confirmed,
			...(v.delete.retries !== undefined ? { retries: v.delete.retries } : {})
		},
		create: {
			attempted: v.create.attempted,
			confirmed: v.create.confirmed,
			...(v.create.proofId !== undefined ? { proofId: v.create.proofId } : {}),
			...(v.create.retries !== undefined ? { retries: v.create.retries } : {}),
			...(v.create.attempts !== undefined ? { attempts: v.create.attempts } : {})
		},
		movedOut,
		halt: halt ?? null,
		claim,
		nonce: v.nonce,
		rebuilt: v.rebuilt,
		placeholders,
		foreign,
		restoreKinds: v.restoreKinds,
		waivedItems,
		restoreFailures,
		secretAccess,
		onboarding,
		dispatches,
		settingsDiffAt: typeof times.settingsDiffAt === "string" ? times.settingsDiffAt : null,
		finishedAt: typeof times.finishedAt === "string" ? times.finishedAt : null,
		abortedAt: typeof times.abortedAt === "string" ? times.abortedAt : null,
		stepsAccepted: [...v.stepsAccepted]
	};
}

function isHandOver(v: unknown): v is HandOverRecord {
	return isObject(v) && isIso(v.at) && typeof v.from === "string" && v.from !== "" && typeof v.to === "string" && v.to !== "";
}

/** The waived restore items, per kind. A malformed entry rejects the file (fail closed). */
function parseWaivedItems(v: unknown, place: Place): ChainRecord["waivedItems"] | undefined {
	if (v === undefined) return {};
	if (!isObject(v)) return refuse(place, "waivedItems");
	const out: ChainRecord["waivedItems"] = {};
	for (const [kind, items] of Object.entries(v)) {
		const at = `waivedItems.${keyName(kind)}`;
		if (!Array.isArray(items)) return refuse(place, at);
		const parsed: Array<{ item: string; reason: string }> = [];
		for (const [i, item] of items.entries()) {
			if (!isObject(item) || typeof item.item !== "string" || typeof item.reason !== "string") return refuse(place, `${at}[${i}]`);
			const by = item.by;
			if (by !== undefined && by !== "root" && by !== "agent") return refuse(place, `${at}[${i}].by`);
			parsed.push({
				item: item.item,
				reason: item.reason,
				...(by !== undefined ? { by } : {})
			});
		}
		out[kind] = parsed;
	}
	return out;
}

/** The broker-recorded restore failures, per kind. A malformed entry rejects the file. */
function parseRestoreFailures(v: unknown, place: Place): ChainRecord["restoreFailures"] | undefined {
	if (v === undefined) return {};
	if (!isObject(v)) return refuse(place, "restoreFailures");
	const out: ChainRecord["restoreFailures"] = {};
	for (const [kind, items] of Object.entries(v)) {
		const at = `restoreFailures.${keyName(kind)}`;
		if (!Array.isArray(items)) return refuse(place, at);
		const parsed: RestoreFailure[] = [];
		for (const [i, item] of items.entries()) {
			if (!isObject(item) || typeof item.item !== "string" || typeof item.status !== "number") return refuse(place, `${at}[${i}]`);
			const failureKind = item.kind;
			if (failureKind !== undefined && failureKind !== "mapping" && failureKind !== "protected-env" && failureKind !== "read")
				return refuse(place, `${at}[${i}].kind`);
			parsed.push({
				item: item.item,
				status: item.status,
				...(failureKind !== undefined ? { kind: failureKind } : {})
			});
		}
		out[kind] = parsed;
	}
	return out;
}

/** The org secret-access record. A malformed entry rejects the file. */
function parseSecretAccess(v: unknown, place: Place): ChainRecord["secretAccess"] | undefined {
	if (v === undefined || v === null) return null;
	if (!isObject(v) || typeof v.at !== "string" || !Array.isArray(v.done)) return refuse(place, "secretAccess");
	const done: Array<{ kind: string; name: string; gone: boolean }> = [];
	for (const [i, d] of v.done.entries()) {
		if (!isObject(d) || typeof d.kind !== "string" || typeof d.name !== "string" || (d.gone !== undefined && typeof d.gone !== "boolean"))
			return refuse(place, `secretAccess.done[${i}]`);
		done.push({ kind: d.kind, name: d.name, gone: d.gone === true });
	}
	return { at: v.at, done };
}

/** The onboarding run's record. A malformed entry rejects the file. */
function parseOnboarding(v: unknown): ChainRecord["onboarding"] | undefined {
	if (v === undefined || v === null) return null;
	if (!isObject(v)) return undefined;
	if (
		typeof v.workflow !== "string" ||
		typeof v.repo !== "string" ||
		(v.runId !== null && typeof v.runId !== "number") ||
		typeof v.bound !== "boolean" ||
		typeof v.dispatchedAt !== "string"
	)
		return undefined;
	return { workflow: v.workflow, repo: v.repo, runId: v.runId, bound: v.bound, dispatchedAt: v.dispatchedAt };
}

/** The moved-out map: every entry must be a number, a known resolution, and (when set)
 * a string creation time and a numeric landing. Anything else rejects the file. */
function parseMovedOut(v: unknown, place: Place): ChainRecord["movedOut"] | undefined {
	if (!isObject(v)) return undefined;
	const out: ChainRecord["movedOut"] = {};
	for (const [key, value] of Object.entries(v)) {
		if (!isObject(value)) return undefined;
		const m = value;
		if (typeof m.originalNumber !== "number" || !Number.isInteger(m.originalNumber) || m.originalNumber <= 0) return undefined;
		if (
			m.resolution !== "in-holding" &&
			m.resolution !== "transferred-back" &&
			m.resolution !== "rebuilt-pending" &&
			m.resolution !== "rebuilt" &&
			m.resolution !== "returned"
		)
			return undefined;
		if (m.createdAt !== undefined && typeof m.createdAt !== "string") return undefined;
		if (m.landedNumber !== undefined && (typeof m.landedNumber !== "number" || !Number.isInteger(m.landedNumber))) return undefined;
		if (m.landedNode !== undefined && typeof m.landedNode !== "string") return refuse(place, `movedOut.${keyName(key)}.landedNode`);
		out[key] = {
			originalNumber: m.originalNumber,
			resolution: m.resolution,
			...(m.createdAt !== undefined ? { createdAt: m.createdAt } : {}),
			...(m.landedNumber !== undefined ? { landedNumber: m.landedNumber } : {}),
			...(m.landedNode !== undefined ? { landedNode: m.landedNode } : {})
		};
	}
	return out;
}

/** The walk's number claim: the expected number, the pending intent and when it was
 * taken. A claim without `at` (an old store, pre-timestamp) parses as null rather than
 * trusted — a retry then re-runs the pre-check and re-claims. */
function parseClaim(v: unknown): ChainRecord["claim"] | undefined {
	if (v === null || v === undefined) return null;
	if (!isObject(v)) return undefined;
	if (!isCount(v.number)) return undefined;
	if (v.intent !== "transfer-back" && v.intent !== "rebuild" && v.intent !== "placeholder" && v.intent !== "pull") return undefined;
	if (typeof v.at !== "string" || v.at === "") return null;
	return { number: v.number, intent: v.intent, at: v.at };
}

/**
 * The accumulated halts (design §3): every entry must parse, or the file is rejected —
 * a silently dropped reason would let `resume --after-batch` un-halt a chain that is
 * still halted for another reason.
 */
function parseHalts(v: unknown): HaltRecord[] | undefined {
	if (!Array.isArray(v)) return undefined;
	const halts: HaltRecord[] = [];
	for (const h of v) {
		const parsed = parseHalt(h);
		// A haltMore entry is always a record — a null primary halt is a different field.
		if (parsed === undefined || parsed === null) return undefined;
		halts.push(parsed);
	}
	return halts;
}

/** The halt record: the shape the resume applies must be exactly the design's. */
function parseHalt(v: unknown): ChainRecord["halt"] | undefined {
	if (v === null || v === undefined) return null;
	if (!isObject(v)) return undefined;
	if (typeof v.at !== "string" || !v.at || typeof v.reason !== "string" || !v.reason) return undefined;
	if (
		v.kind !== "foreign" &&
		v.kind !== "gone" &&
		v.kind !== "shift" &&
		v.kind !== "squat" &&
		v.kind !== "batch-refused" &&
		v.kind !== "batch-identity"
	)
		return undefined;
	if (v.grantId !== undefined && typeof v.grantId !== "string") return undefined;
	if (v.item !== undefined && typeof v.item !== "string") return undefined;
	if (v.intent !== undefined && v.intent !== "transfer-back" && v.intent !== "rebuild" && v.intent !== "placeholder" && v.intent !== "pull")
		return undefined;
	if (v.expected !== undefined && (typeof v.expected !== "number" || !Number.isInteger(v.expected))) return undefined;
	if (v.landed !== undefined && (typeof v.landed !== "number" || !Number.isInteger(v.landed))) return undefined;
	if (v.nodeId !== undefined && typeof v.nodeId !== "string") return undefined;
	if (v.originalNumber !== undefined && (typeof v.originalNumber !== "number" || !Number.isInteger(v.originalNumber))) return undefined;
	if (v.landedNode !== undefined && typeof v.landedNode !== "string") return undefined;
	if (v.label !== undefined && v.label !== "create-squatted" && v.label !== "create-unproven" && v.label !== "create-quieting")
		return undefined;
	return {
		at: v.at,
		reason: v.reason,
		kind: v.kind,
		...(v.grantId !== undefined ? { grantId: v.grantId } : {}),
		...(v.item !== undefined ? { item: v.item } : {}),
		...(v.intent !== undefined ? { intent: v.intent } : {}),
		...(v.expected !== undefined ? { expected: v.expected } : {}),
		...(v.landed !== undefined ? { landed: v.landed } : {}),
		...(v.nodeId !== undefined ? { nodeId: v.nodeId } : {}),
		...(v.originalNumber !== undefined ? { originalNumber: v.originalNumber } : {}),
		...(v.landedNode !== undefined ? { landedNode: v.landedNode } : {}),
		...(v.label !== undefined ? { label: v.label } : {})
	};
}

function parseScrub(v: unknown, place: Place): ScrubRecord | undefined {
	if (!isObject(v) || typeof v.scrubId !== "string" || !v.scrubId || typeof v.tokenHash !== "string") return undefined;
	let holdingLock: ScrubRecord["holdingLock"] = null;
	if (v.holdingLock !== null) {
		if (!isObject(v.holdingLock) || typeof v.holdingLock.scrubId !== "string" || !isIso(v.holdingLock.acquiredAt)) return undefined;
		if (v.holdingLock.user !== undefined && typeof v.holdingLock.user !== "string") return undefined;
		const { scrubId, acquiredAt, user } = v.holdingLock;
		holdingLock = { scrubId, acquiredAt, ...(user !== undefined ? { user } : {}) };
	}
	if (v.markerHash !== undefined && (typeof v.markerHash !== "string" || !v.markerHash)) return undefined;
	if (!Array.isArray(v.chains)) return undefined;
	const chains: ChainRecord[] = [];
	for (const [i, c] of v.chains.entries()) {
		const inner: Place = {};
		const parsed = parseChain(c, inner);
		// A malformed chain rejects the whole file (fail closed, design §3a) — never a
		// silent drop.
		if (!parsed) return refuse(place, `.chains[${i}]${inner.at ? `.${inner.at}` : ""}`);
		chains.push(parsed);
	}
	const { markerHash } = v;
	return { scrubId: v.scrubId, tokenHash: v.tokenHash, ...(markerHash !== undefined ? { markerHash } : {}), holdingLock, chains };
}

function parseReservation(v: unknown): ScrubReservation | null | undefined {
	if (v === null) return null;
	if (!isObject(v)) return undefined;
	// The common fields: every string field is non-empty, the id a count, the kind one of
	// the three — each checked as its own narrowing, no casts.
	const isNonEmptyString = (x: unknown): x is string => typeof x === "string" && x !== "";
	if (
		!isNonEmptyString(v.id) ||
		!isNonEmptyString(v.owner) ||
		!isNonEmptyString(v.repo) ||
		!isNonEmptyString(v.agent) ||
		!isNonEmptyString(v.connectionId) ||
		!isNonEmptyString(v.session) ||
		!isNonEmptyString(v.tokenHash)
	)
		return undefined;
	// The timestamps are ISO or the file is corrupt (fail closed, design §3a): a non-date
	// createdAt reaches authorizeOnce as notBefore (NaN passes nothing), and a non-date
	// expiry makes every lapse and keep-alive comparison NaN.
	if (!isIso(v.createdAt) || !isIso(v.expiresAt)) return undefined;
	if (!isCount(v.repoId)) return undefined;
	if (v.kind !== "open" && v.kind !== "delete" && v.kind !== "npm_ack" && v.kind !== "batch") return undefined;
	// A field of another kind isn't looked at.
	const optional = readFields<Record<string, unknown>>(v, { ...COMMON_FIELDS, ...KIND_FIELDS[v.kind] });
	if ("bad" in optional) return undefined;
	const common: ReservationCommon = {
		id: v.id,
		kind: v.kind,
		owner: v.owner,
		repo: v.repo,
		repoId: v.repoId,
		agent: v.agent,
		connectionId: v.connectionId,
		session: v.session,
		tokenHash: v.tokenHash,
		createdAt: v.createdAt,
		expiresAt: v.expiresAt,
		...optional.read
	};
	const set = parseDestructionSet(v.destructionSet);
	if (common.kind === "batch") return parseBatchReservation(v, common);
	if (common.kind === "open") {
		if (!isObject(v.budgets)) return undefined;
		const budgets: Record<string, number> = {};
		for (const [name, n] of Object.entries(v.budgets)) {
			if (!isCount(n)) return undefined;
			budgets[name] = n;
		}
		if (!isCount(v.sessionLengthSeconds) || !set || typeof v.continuation !== "boolean") return undefined;
		// The share is fixed at reserve (design #291 §3) and rides on the reservation.
		if (!isShare(v.globalShare)) return undefined;
		if (typeof v.scrubId !== "string" || !v.scrubId) return undefined;
		return {
			...common,
			kind: "open",
			scrubId: v.scrubId,
			budgets,
			sessionLengthSeconds: v.sessionLengthSeconds,
			continuation: v.continuation,
			globalShare: v.globalShare,
			destructionSet: set
		};
	}
	if (common.kind === "delete") {
		if (!isCount(v.issueCount) || typeof v.npmProvenance !== "boolean" || !set) return undefined;
		return {
			...common,
			kind: "delete",
			issueCount: v.issueCount,
			npmProvenance: v.npmProvenance,
			destructionSet: set
		};
	}
	if (!Array.isArray(v.packages) || !v.packages.every((p) => typeof p === "string") || !set) return undefined;
	return { ...common, kind: "npm_ack", packages: [...v.packages], destructionSet: set };
}

/** The npm note of a delete reserve: `{ note: text }`, nothing else. */
function parseNpmNote(v: unknown): { note: string } | undefined {
	return isObject(v) && typeof v.note === "string" && v.note !== "" ? { note: v.note } : undefined;
}

/** One batch reservation item's parse (§3c): the recorded id, canonical name and
 * per-step payload. */
function parseBatchItemPayload(v: unknown): BatchItemPayload | undefined {
	if (!isObject(v)) return undefined;
	if (!isCount(v.id) || typeof v.name !== "string" || !v.name) return undefined;
	// Should-fix 9: the item name is owner/repo — anything else would walk a wrong
	// owner's list at the confirmation.
	if (!/^[^/]+\/[^/]+$/.test(v.name)) return undefined;
	const destructionSet = parseDestructionSet(v.destructionSet);
	if (!destructionSet) return undefined;
	const optional = readFields(v, APPROVAL_FIELDS);
	if ("bad" in optional) return undefined;
	return { id: v.id, name: v.name, destructionSet, ...optional.read };
}

/** The batch reservation (§3c): the step, the scrub id and the item list. */
function parseBatchReservation(raw: unknown, common: ReservationCommon): ScrubReservation | undefined {
	const v = asRecord(raw);
	if (!v) return undefined;
	if (v.step !== "open" && v.step !== "delete" && v.step !== "npm_ack") return undefined;
	if (typeof v.scrubId !== "string" || !v.scrubId) return undefined;
	if (!Array.isArray(v.items) || v.items.length === 0) return undefined;
	const items: BatchItemPayload[] = [];
	for (const item of v.items) {
		const parsed = parseBatchItemPayload(item);
		if (!parsed) return undefined;
		items.push(parsed);
	}
	return { ...common, kind: "batch", step: v.step, scrubId: v.scrubId, items };
}

/** One batch grant item, as the store holds it (§3c): a reserved item with its status. */
function parseBatchItem(v: unknown): BatchGrantItem | undefined {
	const item = parseBatchItemPayload(v);
	if (!item || !isObject(v)) return undefined;
	if (v.status !== "ready" && v.status !== "drawn" && v.status !== "dropped") return undefined;
	const optional = readFields(v, ITEM_FIELDS);
	if ("bad" in optional) return undefined;
	return { ...item, status: v.status, ...optional.read };
}

/** One batch grant, as the store holds it (§3c). */
function parseBatchGrant(v: unknown): BatchGrantRecord | undefined {
	if (!isObject(v)) return undefined;
	const isNonEmptyString = (x: unknown): x is string => typeof x === "string" && x !== "";
	if (!isNonEmptyString(v.grantId) || !isNonEmptyString(v.scrubId)) return undefined;
	if (v.step !== "open" && v.step !== "delete" && v.step !== "npm_ack") return undefined;
	if (!isNonEmptyString(v.session) || !isNonEmptyString(v.connectionId) || !isNonEmptyString(v.tokenHash)) return undefined;
	if (!isNonEmptyString(v.agent)) return undefined;
	if (!isIso(v.createdAt) || !isIso(v.expiresAt)) return undefined;
	if (v.revoked !== undefined && !isBatchRevocation(v.revoked)) return undefined;
	if (!Array.isArray(v.items) || !v.items.every((i) => parseBatchItem(i) !== undefined)) return undefined;
	return {
		grantId: v.grantId,
		step: v.step,
		scrubId: v.scrubId,
		session: v.session,
		connectionId: v.connectionId,
		tokenHash: v.tokenHash,
		createdAt: v.createdAt,
		expiresAt: v.expiresAt,
		agent: v.agent,
		...(v.revoked !== undefined && BATCH_REVOCATIONS.includes(v.revoked) ? { revoked: v.revoked } : {}),
		items: v.items.flatMap((i) => {
			const parsed = parseBatchItem(i);
			return parsed ? [parsed] : [];
		})
	};
}

/**
 * Validate a parsed store file. The top-level contract is checked in full; a malformed
 * scrub, chain, session, destruction set or reservation rejects the file, and the daemon
 * fails closed for scrub only (src/scrub/store.ts). Unknown extra keys are ignored.
 */
export function parseScrubState(raw: unknown, place: Place = {}): ScrubState | undefined {
	if (!isObject(raw)) return undefined;
	if (raw.version !== 1) return refuse(place, "version");
	if (!isCount(raw.clockFloorMs)) return refuse(place, "clockFloorMs");
	if (!isCount(raw.cooldownUntilMs)) return refuse(place, "cooldownUntilMs");
	if (raw.clockSet !== undefined && !isCount(raw.clockSet)) return refuse(place, "clockSet");
	const reservation = parseReservation(raw.reservation);
	if (reservation === undefined) return refuse(place, "reservation");
	if (!isObject(raw.scrubs)) return refuse(place, "scrubs");
	const scrubs: Record<string, ScrubRecord> = {};
	for (const [i, [id, record]] of Object.entries(raw.scrubs).entries()) {
		const inner: Place = {};
		const s = parseScrub(record, inner);
		// The key must agree with the record's id: a renamed key would orphan the scrub.
		// An id that isn't shown is told apart by its position.
		if (!s || s.scrubId !== id) return refuse(place, `${keyName(id) === "?" ? `scrubs[${i}]` : `scrubs."${id}"`}${inner.at ?? ""}`);
		scrubs[id] = s;
	}
	// The batch grants (§3c): a store written before BR has no field — it parses as empty
	// (a pre-BR file cannot name a grant). A malformed entry rejects the file (fail closed).
	const grants: BatchGrantRecord[] = [];
	if (raw.grants !== undefined) {
		if (!Array.isArray(raw.grants)) return refuse(place, "grants");
		for (const [i, g] of raw.grants.entries()) {
			const parsed = parseBatchGrant(g);
			if (!parsed) return refuse(place, `grants[${i}]`);
			grants.push(parsed);
		}
	}
	// The manual.md queue: absent means empty, a malformed one rejects the file (as grants do).
	const manual: ManualEntry[] = [];
	if (raw.manual !== undefined) {
		if (!Array.isArray(raw.manual)) return refuse(place, "manual");
		for (const [i, entry] of raw.manual.entries()) {
			if (!isObject(entry) || typeof entry.id !== "string" || entry.id === "" || typeof entry.line !== "string")
				return refuse(place, `manual[${i}]`);
			manual.push({ id: entry.id, line: entry.line });
		}
	}
	return {
		version: 1,
		clockFloorMs: raw.clockFloorMs,
		...(raw.clockSet !== undefined ? { clockSet: raw.clockSet } : {}),
		cooldownUntilMs: raw.cooldownUntilMs,
		reservation,
		scrubs,
		grants,
		...(manual.length > 0 ? { manual } : {})
	};
}

/** Whether `v` is a well-formed version 1 scrub state: the same acceptance as {@link parseScrubState}. */
export function validScrubState(v: unknown): v is ScrubState {
	return parseScrubState(v) !== undefined;
}

/** The effective now for expiry and cooldown checks: the larger of the floor and now (§3a). */
export function effectiveNow(state: ScrubState, now: number): number {
	return Math.max(state.clockFloorMs, now);
}
