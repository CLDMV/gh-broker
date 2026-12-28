/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/service.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T23:01:25-08:00 (1798441285)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub tool's dispatcher (design #291 §1/§3/§3b/§4a): one entry, `scrub({ action, ... })`,
 * handed over by the Router with the `otp` argument intact. This slice serves the
 * state-free actions (help), the report actions (session_status, pending), and the
 * reservation slot: `reserve` (kind `open` only — the delete and npm_ack kinds come
 * later), `cancel`, and the consuming `session_open`, which spends one code from the
 * separate SCRUB seed through the gate's `authorizeOnce` and creates the chain record,
 * acquiring the holding lock on the first open of a scrub.
 *
 * Ordering rules the service enforces (design #291 §3a/§3b):
 * - The single global slot is claimed atomically under the store mutex, and the mutex is
 *   released before the step-boundary wait, so other sessions' ops never stall.
 * - A reservation clears in exactly four ways: lapse at its expiry, consume, a refusal
 *   from a caller presenting the RIGHT scrub token (voided), or a cancel that keeps the
 *   slot until the original expiry and then starts the cooldown.
 * - Every single-use call runs OTP state → store → GitHub, and a failed store write
 *   refuses the call leaving nothing behind.
 * - A repo is identified by id (design #291 §3): the identities arrive through `repoIds`
 *   once the startup id check settles; a corrupt store fails closed for scrub.
 */

import { recordedNames, type PackageLook } from "../core/verbs/scrub/destruction.ts";
import { changeable, day, lackedMarks, sameMilestone, sameName } from "./marks.ts";
import { environmentProblem } from "../core/verbs/scrub/snapshot.ts";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { heldText } from "../lock.ts";
import { audit } from "../audit.ts";
import { ownWrite, type OwnWrite } from "./own-write.ts";
import {
	PROTECTION,
	approvedPrivate,
	changedPatterns,
	copiesBeforePrivate,
	keptProtection,
	lostToSwitch,
	lostWith,
	neverReadLine,
	takeOver,
	visibilityNote,
	wasPublic,
	whichRepo,
	withKept
} from "./private-first.ts";
import { OtpRefusal, type Caller, type OtpAudit } from "../types.ts";
import type { ScrubAudit, ScrubCallOutcome, ScrubVerbs } from "../router-core.ts";
import type { ScrubDispatchEntry } from "../core/types.ts";
import { SCRUB_ACTIONS, SCRUB_TOOL } from "../core/verbs/scrub/actions.ts";
import { checkCall, type ScrubCall } from "../core/verbs/scrub/check.ts";
import {
	archiveNotice,
	busyReading,
	clockHint,
	saveRefused,
	SCRUB_RETENTION_MS,
	unreadReason,
	unreadRefusal,
	type ScrubStore
} from "./store.ts";
import type { ScrubRepoIds } from "./setup.ts";
import {
	effectiveNow,
	type BatchGrantItem,
	type BatchStep,
	type BatchGrantRecord,
	type NamedUnread,
	type BatchItemPayload,
	type BatchRevocation,
	type ChainPhase,
	type ChainRecord,
	type SearchIn,
	type IssueLock,
	type ReadLock,
	type RestoreFailure,
	type ChainSnapshot,
	type DestructionSet,
	type ScrubRecord,
	type Said,
	type ScrubReservation,
	type ScrubState,
	type SessionRecord,
	type HaltRecord,
	type PullsWord,
	type PrivateRecord,
	SNAPSHOT_FORMAT,
	markerHashOf,
	asRecord,
	asRecords
} from "./types.ts";
import type { PullState } from "../core/verbs/scrub/snapshot.ts";
import { crashPoint } from "./crash.ts";
import { type RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import type { HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import { chainOutcomes, givenUpItems, itemView, rootShown, sessionView } from "./status.ts";
import { acquiredAtOf } from "./lock-check.ts";
import { MARKER_TICK_MS, MarkerKeeper, markerSignature } from "./marker.ts";
import type { SnapshotRead } from "../core/verbs/scrub/snapshot.ts";
import { givenUp, SearchCantTell, type ScrubGithub } from "./github.ts";
import { Pacer } from "./pacer.ts";
import { ACTIONS, dispatchLater, dispatchRefusal, isOnboardingEntry, phaseRefusal, resumeCommand, type ActionName } from "./phases.ts";
import {
	endChain,
	liveShares,
	issuesInHolding,
	globalShare,
	grantExpiry,
	grantLive,
	unknownDestructionText,
	blockLines,
	grownPackagesText,
	newPackagesText,
	packagesTexts,
	withoutPackages,
	hashToken,
	nextStepBoundary,
	remainingReservations,
	reserveResult,
	type Blocks,
	sessionIsLive,
	sessionLengthSeconds,
	sessionLiveUntil,
	scrubLimits,
	type ScrubLimits,
	walkComplete,
	noticeText,
	noticesToMake,
	plannedWrites,
	numberKind,
	openNotices,
	pullListRefusal,
	pullsWord,
	recordStandIn,
	walkBound,
	withSnapshot,
	ackCovers,
	packagesLeftOut,
	chainOver,
	issueList,
	lockDue,
	owedLock,
	lockOf,
	lockWrites,
	owing,
	paid,
	recordedFor,
	claimStale,
	sameChain,
	recordedNodes,
	retireWay,
	recordSecond,
	publicNote,
	openPulls,
	saidOf,
	withoutDeleteApprovals
} from "./reservations.ts";
import { archiveHolds } from "./store.ts";
import { furtherSessionText } from "./session-text.ts";
import { answerStatus } from "../core/verbs/scrub/rest.ts";
import { batchList, comesBack, handLines, listBlocks, type Sources } from "./inventory.ts";
import {
	compareSettings,
	notReadLine,
	refNames,
	refsLine,
	savedSettingNames,
	namedRefusal,
	namedUnreadOf,
	unreadLines,
	gapOf,
	gapRefusal,
	settingsChanged,
	switchedRows,
	type SavedSettings
} from "./saved-settings.ts";
import { actionsOnRefusal, unreadWhy, waived, waiveRefusal, waiveWords, type RepoPrivacy } from "./settle.ts";

export { restartedRecreate } from "./settle.ts";
import { errMessage, errStatus, isRecord, isRecordArray, iso, secondOf } from "./narrow.ts";
import {
	ackShortText,
	createUnprovenWindow,
	holdingExtraText,
	isHalted,
	oldSnapshotText,
	isChainOf,
	sameSessionLive,
	stopOf,
	retakeWay
} from "./stops.ts";
import {
	changedNames,
	approvedChange,
	approvedItem,
	approvedOf,
	repoFact,
	stillApproved,
	setRefusal,
	withoutPackagesOf,
	type Refusal
} from "./approval.ts";
import { ownerList, readNow, whenUnread, whereIs, whyText, type Stage } from "./reads.ts";
import { differences, hookForm, labelForm, otherRules, sameKind } from "./compare.ts";
import { SETTINGS, customRoles, settingOf, snapshotRows, type Answer, type Write } from "../core/verbs/scrub/settings.ts";
import { isLimit403, whyUnread } from "../core/verbs/scrub/rest.ts";
import { cleanHaltText, escapeText, sentence, UPSTREAM_LIMIT } from "../escape-text.ts";
import { shellQuote } from "../shell-quote.ts";
import {
	awaitsConfirm,
	confirmDelete,
	askRootForDelete,
	DAY_MS,
	deleteWentUnanswered,
	goneByEarlierDelete,
	lateDeleteLine,
	openUntil,
	openDeletes,
	withoutOwnDelete
} from "./unanswered.ts";
import {
	backRepoId,
	confirmMove,
	lookAt,
	lookEach,
	moveBeforeCreate,
	moveBeforeRepo,
	moveText,
	notFound,
	openMoves,
	recordArrival,
	landedAs,
	retireIfItStays,
	settleMoves,
	withoutTransfer,
	withTransfer,
	type Arrival,
	type LookContext,
	type MovedRecord,
	type Seen,
	type MoveHost,
	type OpenMove,
	type Outcome,
	type Request,
	type Sending,
	type Settled,
	sentBack
} from "./moves.ts";
import {
	backLines,
	entryAfter,
	isRebuilt,
	issueName,
	landedNodeOf,
	resultFor,
	moreToRead,
	searchReport,
	searchTargets,
	standing,
	toRead,
	withoutSearch,
	type Listed,
	type Paused
} from "./search.ts";
import { wordFaults } from "./words.ts";
import { holdsListed, listedMark, savedList, takeWords, wordsInForce, type WordsFile } from "./words-store.ts";

/** The issues one `abort` call goes past before it stops. */
const ABORT_SKIPS = 10;

/**
 * A refusal the scrub dispatcher produced. `scrub` carries the audit context (design #291
 * §8) for the row; `coalesced` marks a repeat refusal (the same connection refused again
 * within a minute) whose audit row is skipped — one row per minute.
 */
export class ScrubRefusal extends Error {
	readonly coalesced: boolean;
	readonly scrub: ScrubAudit | undefined;
	/** The single-use gate's audit fields, when the refusal came from the code check (design #291 §2). */
	readonly otp: OtpAudit | undefined;
	constructor(message: string, opts: { coalesced?: boolean; scrub?: ScrubAudit; otp?: OtpAudit } = {}) {
		super(message);
		this.name = "ScrubRefusal";
		this.coalesced = opts.coalesced ?? false;
		this.scrub = opts.scrub;
		this.otp = opts.otp;
	}
}

/** How long one `issue_search` reads, and how many issues it saves at a time. */
const SEARCH_CALL_MS = 60_000;
const SEARCH_BATCH = 10;

/** The list a call of `issue_search` brings, undefined for none, or why it isn't taken: all word faults at once. */
function sentWords(words: unknown, reason: unknown): WordsFile | string | undefined {
	const why = typeof reason === "string" ? reason : undefined;
	// The call's check has already refused a list with anything but texts.
	const list = Array.isArray(words) ? words.map(String) : undefined;
	if (why !== undefined && list?.length !== 0) return '"reason" is taken only with an empty "words" list';
	if (!list) return undefined;
	if (list.length === 0) return why === undefined ? 'an empty "words" list is taken only with a "reason"' : { words: list, reason: why };
	const faults = wordFaults(list);
	return faults.length > 0 ? `the word list was not saved: ${faults.join("; ")}` : { words: list };
}

/** A list of one as its entry. */
const oneOf = (list: number[]): number | number[] => (list.length === 1 && list[0] !== undefined ? list[0] : list);

/** An approval whose "used" mark could not be saved: no code was checked, and the caller voids the reservation from outside the section. */
class ApprovalNotSaved extends ScrubRefusal {}

/** What a host injects: the gate and GitHub reads are the daemon's; clock and sleep are the tests'. */
export interface ScrubServiceOptions {
	/** Ends what the start must end (setup.ts); resolves to the read it couldn't use. */
	settleStart?: () => Promise<{ busy?: string } | undefined>;
	/** The single-use gate (design #291 §2). Absent: the consuming actions refuse fail closed. */
	gate?: { authorizeOnce?(tool: string, code: unknown, user: string, notBefore: number): OtpAudit; lastScrubStep?(): number | undefined };
	/** The GitHub reads (design #291 §3b: the broker reads the destruction set itself). Absent: reserve and open refuse fail closed. */
	github?: ScrubGithub;
	/** The config's scrub numbers (§7). Absent: the defaults. */
	limits?: ScrubLimits;
	/** Clock, ms — the same clock the store and the gate run on. Defaults to Date.now. */
	now?: () => number;
	/**
	 * The step-boundary wait (§3b, H2): reserve sleeps until the next step has started, with
	 * the store mutex released. Defaults to a real timer.
	 */
	sleep?: (ms: number) => Promise<void>;
	/** The holding repo's full name (§4a): holding_delete's archive reads it by name. */
	holdingRepo?: string;
	/** The configured dispatch entries (§7): the `dispatch` action runs only these. */
	dispatch?: ScrubDispatchEntry[];
	/**
	 * A pacer override (round-4 M-B's test): the tests inject a counting pacer to assert
	 * slots == upstream writes over a flow. Defaults to the real one.
	 */
	pacer?: Pick<Pacer, "acquire">;
	/**
	 * The GitHub calls' timeout in ms (design #291 §4, PC): the create attempt's window
	 * runs to the attempt's time plus THIS timeout plus 30 s of clock skew, so the wiring
	 * must pass the same value the GitHub seam calls with. Defaults to 10_000.
	 */
	createTimeoutMs?: number;
}

/** What the open's FIRST section hands back: the chain and lock state, and the spent code. */
interface OpenSection1 {
	/** Give back the chain's entry this open took. */
	release: () => void;
	record: {
		scrubId: string;
		tokenHash: string;
		holdingLock: { scrubId: string; acquiredAt: string; user?: string } | null;
		chains: ChainRecord[];
	};
	chain: ChainRecord;
	/** The chain had no sessions yet: this open takes the snapshot. */
	firstOpen: boolean;
	acquired: boolean;
	otpAudit: OtpAudit;
	context: ScrubAudit;
}

/** What the open's SECOND section hands back: the tool result, its audit context, the OTP audit, and the marker to write. */
interface OpenOutcome {
	result: Record<string, unknown>;
	audit: ScrubAudit;
	otp: OtpAudit;
	marker: HoldingMarker | undefined;
}

/** The write tools addressed only by NODE id (design #291 §4c): the guard resolves the
 * node through GraphQL before allowing them. Every OTHER write tool the router hands the
 * guard carries owner/repo in its args, so no name list is needed — "and the rest" is the
 * fall-through. */
const NODE_ID_TOOLS = new Set(["minimize_comment", "resolve_review_thread", "reply_review_thread"]);

/** What a call that just halted a chain says: why, and root's way out. */
const haltedWords = (why: string, name: string, kind: HaltRecord["kind"]): string =>
	`${sentence(why)} The chain is halted; the recovery is root's "${resumeCommand(name, kind)}"`;

/** What a save that failed says of a move back GitHub answered. */
const transferredBack = (original: number, landed: number | string): string => `issue #${original} was transferred back as #${landed}`;

/** Record one restore item's failure (finding: deadlocks): any failed item is recorded
 * with its status, so it can be retried — or waived when it is a 404 or 422. */
function recordItemFailure(failed: RestoreFailure[], item: string, err: unknown): void {
	failed.push({ item, status: itemStatus(err) });
}

/** The status recorded for a failed restore item: GitHub's answer, or 0 when none came (Octokit's own network errors carry 500). */
function itemStatus(err: unknown): number {
	return answerStatus(err) ?? 0;
}

/**
 * Every refusal for a state that can't be used, the guard's included. A read that failed once never advises a reset.
 * "call" is an action before anything, "run" and "drawn" a first read, "started" a call that may have done something,
 * "unsent" a call that counted its op and has changed nothing on GitHub; its text takes the caller's ending.
 */
function unusableState(
	read: { busy?: string; gone?: string },
	at: "call" | "guard" | "run" | "drawn" | "started" | "unsent",
	path = ""
): string {
	const sent = "This call's result was not saved. If it had already sent something to GitHub, that stands";
	if (read.gone !== undefined) {
		const why = `${at === "guard" ? "scrub guard" : "scrub is unavailable"}: ${read.gone}.`;
		if (at === "unsent") return `${why} Nothing was changed on GitHub`;
		return at === "started" ? `${why} ${sent}.` : `${why} Nothing was ${at === "drawn" ? "drawn" : "run"}.`;
	}
	if (read.busy !== undefined) {
		const who = at === "guard" ? "scrub guard" : at === "call" ? "scrub is unavailable" : "scrub";
		if (at === "unsent") return `${who}: ${busyReading(read.busy)}, so nothing was changed on GitHub`;
		const why = `${who}: ${busyReading(read.busy)}.`;
		if (at === "started") return `${why} ${sent}; look at session_status before trying again.`;
		return `${why} Nothing was ${at === "drawn" ? "drawn" : "run"}; try again.`;
	}
	if (at === "guard")
		return 'scrub guard: the scrub\'s state file is unreadable — writes are refused until root runs "sudo gh-broker scrub reset"';
	if (at === "call")
		return `scrub is unavailable: its state file (${path}) is unreadable or corrupt. Ask the user to run "sudo gh-broker scrub reset" on the host, or "sudo gh-broker scrub import <file>" to restore the old state. Nothing was run.`;
	const advice = `scrub's state file became unreadable: ask the user to run "sudo gh-broker scrub reset".`;
	if (at === "unsent") return `${advice} Nothing was changed on GitHub`;
	return at === "started" ? `${advice} ${sent}.` : `${advice} Nothing was ${at}.`;
}

/** What `secret_access` did on GitHub, for a record that can't be saved; nothing to say when it did nothing. */
function grantWords(name: string, granted: number, refused: number, gone: number): string {
	if (granted === 0) return refused > 0 ? `the grants to ${name} were refused` : "";
	const others = [...(refused > 0 ? ["were refused"] : []), ...(gone > 0 ? ["are gone"] : [])].join(" or ");
	return others
		? `some org secrets and variables were granted to ${name}, others ${others}`
		: `the org secrets and variables were granted to ${name}`;
}

/** The words of a save that failed after GitHub did `did`. A message that says itself the result wasn't saved stays. */
function unsavedWords(message: string, did: string, warn: string): string {
	const said = !did || message.includes("result was not saved");
	const words = said ? message : `${did}${message.includes("is not recorded") ? "" : " — this is not recorded"}: ${message}`;
	return warn ? `${sentence(words)} ${warn}` : words;
}

/** What a refund that was saved says, and the one place that reads it back. */
const REFUNDED = "the op is refunded";
const STAYS_COUNTED = "the op stays counted, as the chain is halted";
const wasRefunded = (words: string): boolean => words === REFUNDED;

const refundUnsaved = (why: string): string => `the refund could not be saved (${why}), so the op stays counted`;
/** What is added when a move's entry could not be taken back. */
const entryUnsaved = (why: string): string => `; the transfer's entry could not be taken back (${why})`;
/** GitHub's refusal with what could not be saved after it: a save that fails is always told (#401). */
const withUnsaved = (err: unknown, unsaved: string): unknown => {
	if (err instanceof Error) err.message += unsaved;
	return err;
};

/** Why a refund has nowhere to go, or nothing to say when it has. */
function notRefunded(start: StartScope, live: ChainRecord | undefined, session: SessionRecord): string | undefined {
	if (!live)
		return `the op is not refunded and nothing was saved: the chain this call started on at ${start.chain.oldName} is no longer open`;
	if (live.sessions.some((s) => s.openedAt === session.openedAt)) return undefined;
	return "the op is not refunded: its session is no longer in the chain";
}

/** A mapping failure (a snapshot field that cannot be read or mapped onto the API's
 * shape): ROOT-waivable, never the agent's — the agent must not waive away access. */
function recordMappingFailure(failed: RestoreFailure[], item: string): void {
	failed.push({ item, status: 0, kind: "mapping" });
}

/** A block that holds an inner list (`{ variables: [...] }`): absent is empty, a present value
 * that is not an object is unreadable. */
function snapshotBlock(kind: string, value: unknown): Record<string, unknown> {
	if (value === undefined) return {};
	if (!isRecord(value) || Array.isArray(value)) throw new Error(`the snapshot's ${kind} cannot be read — nothing is counted as restored`);
	return value;
}

/** The item names one snapshot kind holds — what "applied or waived" is counted over.
 * Values never leave here; only names. Throws when the kind is present but unreadable. */
export function restoreItemsOf(kind: string, value: unknown): string[] {
	const setting = settingOf(kind);
	if (setting) return setting.items(value);
	if (kind === "meta") {
		const m = isRecord(value) ? value : {};
		return ["description", "homepage", "is_template", "web_commit_signoff_required"].filter((k) => m[k] !== undefined);
	}
	if (kind === "features") return ["has_issues", "has_wiki", "has_projects", "has_discussions"];
	if (kind === "merge") return Object.keys(isRecord(value) ? value : {});
	const names = (rows: Array<Record<string, unknown>>, key: string): string[] => rows.map((row) => String(row[key]));
	if (kind === "custom_properties") return names(snapshotRows(kind, value, "property_name"), "property_name");
	if (kind === "variables") return names(snapshotRows(kind, snapshotBlock(kind, value).variables, "name"), "name");
	if (kind === "environments")
		return snapshotRows(kind, value, "name").flatMap((e) => {
			const name = String(e.name);
			const vars = snapshotRows(`${kind} variables`, snapshotBlock(`${kind} variables`, e.variables).variables, "name");
			const policies = snapshotRows(
				`${kind} branch policies`,
				snapshotBlock(`${kind} branch policies`, e.branchPolicies).branch_policies,
				"name"
			);
			return [name, ...names(vars, "name").map((v) => `${name}/var/${v}`), ...names(policies, "name").map((p) => `${name}/policy/${p}`)];
		});
	if (kind === "webhooks")
		// The item key is the snapshot's hook id plus the TARGET HOST only (design §4c):
		// a full URL never becomes an item name, an audit target or a manual line.
		return snapshotRows(kind, value)
			.map((h) => {
				const id = String(h.id ?? "");
				const host = webhookHost(h);
				return id && host ? `${id}@${host}` : "";
			})
			.filter(Boolean);
	if (kind === "labels") return names(snapshotRows(kind, value, "name"), "name");
	if (kind === "milestones") return names(snapshotRows(kind, value, "title"), "title");
	if (kind === "default_branch") return typeof value === "string" && value ? [value] : [];
	return [];
}

interface Unset {
	key: "environments.bypass" | "environments.apps" | "environments.unset";
	/** As the sentence says it. */
	said: string;
	/** As `savedNames` names it. */
	name: string;
}

/** What an environment's protection holds that the restore can't set back, environment by environment and part by
 * part. */
function notSetBack(environments: unknown): Array<{ environment: string; parts: Unset[] }> {
	return asRecords(environments).flatMap((e) => {
		const environment = String(e.name);
		const detail = isRecord(e.detail) ? e.detail : {};
		const rules = asRecords(detail.protection_rules);
		const parts: Unset[] = [];
		if (detail.can_admins_bypass === false)
			parts.push({ key: "environments.bypass", said: "that admins can't bypass it", name: environment });
		for (const said of otherRules(rules)) {
			const rule = asRecord(JSON.parse(said));
			const app = asRecord(rule?.app)?.slug;
			// An App's rule is listed from the settings, which read the rules themselves.
			const key = app === undefined ? "environments.unset" : "environments.apps";
			parts.push({ key, said: `a protection rule ${said}`, name: `${environment} (${String(app ?? rule?.type)})` });
		}
		const noId = "a required reviewer the snapshot has no id for";
		for (const r of rules.flatMap((rule) => asRecords(rule.reviewers)))
			if (typeof asRecord(r.reviewer)?.id !== "number")
				parts.push({ key: "environments.unset", said: noId, name: `${environment} (${noId})` });
		return parts.length > 0 ? [{ environment, parts }] : [];
	});
}

/** {@link notSetBack} as a sentence for each environment. */
const notSetBackLines = (environments: unknown): string[] =>
	notSetBack(environments).map(
		({ environment, parts }) => `environment ${environment}: check and set by hand ${parts.map((part) => part.said).join(", ")}`
	);

/** The host a webhook sends to, empty without an address. The restore creates only a hook that has one; a full URL
 * never leaves this function. */
function webhookHost(hook: Record<string, unknown>): string {
	try {
		return new URL(String((isRecord(hook.config) ? hook.config : {}).url ?? "")).host;
	} catch {
		return "";
	}
}

/** The webhooks a snapshot holds without a usable address; `missing`: there is no URL at all. */
function unaddressedHooks(snapshot: ChainSnapshot): Array<{ id: string; missing: boolean }> {
	return snapshotRows("webhooks", snapshot.kinds.webhooks)
		.filter((hook) => webhookHost(hook) === "")
		.map((hook) => {
			const url = asRecord(hook.config)?.url;
			return { id: String(hook.id), missing: url === undefined || url === null || url === "" };
		});
}

/** What {@link Sources} takes from a snapshot: the names by kind and, of the settings, by id, why one gives none, and the
 * number of branches and tags. Nothing without a snapshot. A kind the snapshot lacks has no key, nor have the names taken
 * from it. Throws when a kind can't be read. */
function savedSources(snapshot: ChainSnapshot | null): Pick<Sources, "saved" | "unsaid" | "refs"> {
	if (!snapshot) return {};
	const saved: Record<string, string[]> = {};
	for (const [kind, value] of Object.entries(snapshot.kinds))
		if (kind !== "actions" && value !== undefined) saved[kind] = restoreItemsOf(kind, value);
	const { names, ...settings } = savedSettingNames(snapshot.settings ?? {});
	Object.assign(saved, names);
	const { webhooks, environments } = snapshot.kinds;
	if (webhooks !== undefined) {
		saved["webhooks.secret"] = restoreItemsOf("webhooks", snapshotRows("webhooks", webhooks).filter(hasSecret));
		saved["webhooks.unaddressed"] = unaddressedHooks(snapshot).map((hook) => hook.id);
	}
	if (environments !== undefined) {
		const parts = notSetBack(environments).flatMap((e) => e.parts);
		for (const key of ["environments.bypass", "environments.unset"] as const)
			saved[key] = [...new Set(parts.filter((part) => part.key === key).map((part) => part.name))];
	}
	return { saved, ...settings };
}

/** The names of {@link savedSources}; `undefined` without a snapshot. */
export const savedNames = (snapshot: ChainSnapshot | null): Record<string, string[]> | undefined => savedSources(snapshot).saved;

/** The saved settings' names as an approval keeps them, or why they can't be read; empty before the first snapshot. */
function readNames(chain: ChainRecord | undefined): { list: string[] } | { why: string } {
	try {
		const saved = savedNames(chain?.snapshot ?? null) ?? {};
		return {
			list: Object.entries(saved)
				.flatMap(([kind, names]) => names.map((name) => `${kind}:${name}`))
				.sort()
		};
	} catch (err) {
		return { why: `the saved settings can't be read (${errMessage(err)})` };
	}
}

const listNow = (chain: ChainRecord | undefined): string[] | undefined => {
	const read = readNames(chain);
	return "list" in read ? read.list : undefined;
};

/** What the list of one repo's approval is made of; `chain` is given for a delete, which takes what it holds. */
function listSources(set: DestructionSet, isPrivate: boolean | undefined, chain?: ChainRecord, named?: Record<string, string>): Sources {
	return {
		...(named ? { named } : {}),
		set,
		private: isPrivate,
		...(chain ? savedSources(chain.snapshot) : {}),
		...(chain ? { issues: Object.keys(chain.movedOut).length } : {})
	};
}

const NPM_LINE = "the repo has npm provenance — check the npm Trusted Publisher registration by hand";

/** The lines of the table for a snapshot's manual.md, without what `set` says there is none of. Never throws over a kind that can't be read: the lines then stand
 * without names. */
function tableLines(snapshot: ChainSnapshot, set: DestructionSet | undefined): string[] {
	let sources: Pick<Sources, "saved" | "unsaid" | "refs">;
	try {
		sources = savedSources(snapshot);
	} catch {
		// A kind that can't be read: the lines stand without names.
		sources = {};
	}
	const { saved, ...rest } = sources;
	const isPrivate = asRecord(snapshot.kinds.meta)?.private;
	return handLines({
		...(set ? { set } : {}),
		...rest,
		...(typeof isPrivate === "boolean" ? { private: isPrivate } : {}),
		// The webhooks have lines of their own below.
		...(saved ? { saved: { ...saved, "webhooks.secret": [], "webhooks.unaddressed": [] } } : {})
	});
}

/** Throws unless every snapshot kind (actions aside) can be read: it goes through every kind's
 * items without stopping at the first one not yet restored, so a malformed kind behind an
 * unrestored one is found at the first call. An environment's protection is read the way the
 * restore reads it: a `protection_rules` that is not a list of objects, or a
 * `deployment_branch_policy` that is not an object with both booleans, would come back as an
 * environment with no rules, so a snapshot holding one is unreadable. */
export function requireReadableKinds(chain: ChainRecord): void {
	if (!chain.snapshot) return;
	for (const [kind, value] of Object.entries(chain.snapshot.kinds)) {
		if (kind === "actions") continue;
		restoreItemsOf(kind, value);
		if (kind !== "environments") continue;
		const name = unreadableEnvironment(value);
		if (name !== undefined)
			throw new Error(`the snapshot's environment "${name}" protection cannot be read — nothing is counted as restored`);
	}
}

/** The first environment of a snapshot whose protection can't be read, by name. Throws when the list itself can't be. */
function unreadableEnvironment(value: unknown): string | undefined {
	const env = snapshotRows("environments", value, "name").find(
		({ detail }) => detail !== undefined && environmentProblem(detail, { reviewers: false }) !== undefined
	);
	return env && String(env.name);
}

/** What keeps a snapshot's environments from being read, `undefined` when all of them can be. */
function environmentsUnread(chain: Pick<ChainRecord, "snapshot">): string | undefined {
	try {
		const name = unreadableEnvironment(chain.snapshot?.kinds.environments);
		return name === undefined ? undefined : `the snapshot's environment "${escapeText(name)}" protection can't be read`;
	} catch {
		return "the snapshot's environments can't be read";
	}
}

/** The snapshot items neither applied nor waived, actions aside. Throws at a kind that can't be read. */
function* unrestoredItems(chain: ChainRecord): Generator<string> {
	for (const [kind, value] of Object.entries(chain.snapshot?.kinds ?? {})) {
		if (kind === "actions") continue;
		const settled = new Set([...(chain.restoreKinds[kind] ?? []), ...(chain.waivedItems[kind] ?? []).map((w) => w.item)]);
		for (const item of restoreItemsOf(kind, value)) if (!settled.has(item)) yield item;
	}
}

/** Whether every snapshot kind's items (except actions) are applied or waived — the
 * completeness rule the restore's phase ladder and `finish` both count on. */
export function restoreCompleteOf(chain: ChainRecord): boolean {
	return chain.snapshot !== null && unrestoredItems(chain).next().done === true;
}

/** How many settings are not restored, actions included. Throws like the restore does. */
export function settingsLeft(chain: ChainRecord): number {
	const actions = chain.snapshot?.kinds.actions !== undefined && !actionsSettled(chain) ? 1 : 0;
	return [...unrestoredItems(chain)].length + actions;
}

/** Whether `actions` is applied or waived: the last item that moves a restored chain on. */
function actionsSettled(chain: ChainRecord): boolean {
	if ((chain.restoreKinds.actions ?? []).includes("actions")) return true;
	// A failed switch back off leaves Actions on: waiving the item does not settle it while that is recorded.
	if ((chain.restoreFailures.actions ?? []).some((f) => f.item === "actions:off")) return false;
	return actionsWaived(chain);
}

function actionsWaived(chain: ChainRecord): boolean {
	return (chain.waivedItems.actions ?? []).some((w) => w.item === "actions");
}

/** The kinds that give someone or something access to the repo. */
export const ACCESS_KINDS = [
	"meta",
	"features",
	"merge",
	"custom_properties",
	"variables",
	"environments",
	"webhooks",
	"collaborators",
	"teams"
];

/** The snapshot environments that have protection rules: access control, which only root may leave unapplied. */
export function protectedEnvironments(chain: Pick<ChainRecord, "snapshot">): string[] {
	return snapshotRows("environments", chain.snapshot?.kinds.environments)
		.filter((e) => {
			const rules = asRecord(e.detail)?.protection_rules;
			return Array.isArray(rules) && rules.length > 0;
		})
		.map((e) => String(e.name ?? ""));
}

/** The protected environments of a repo that was public: GitHub ignores or refuses their protection in a private
 * repo on most plans, so they wait until the recreated repo is public (#397). */
export function waitingEnvironments(chain: Pick<ChainRecord, "private" | "snapshot">): string[] {
	return wasPublic(chain) ? protectedEnvironments(chain) : [];
}

/** How the repo can stay private with these environments, in the state `chain` is in: what to do with the workflows,
 * and root's waive for each open item. A command is named only where root's waive takes it now. */
function privateWay(chain: ChainRecord, names: string[]): string {
	const applied = new Set(chain.restoreKinds.environments ?? []);
	const rootWaived = new Set((chain.waivedItems.environments ?? []).filter((w) => w.by === "root").map((w) => w.item));
	const rows = snapshotRows("environments", chain.snapshot?.kinds.environments);
	const commands: string[] = [];
	const later: string[] = [];
	for (const name of names)
		for (const item of restoreItemsOf(
			"environments",
			rows.filter((r) => r.name === name)
		)) {
			// A restored part is done; a restored environment still counts, its protection is ignored.
			if (rootWaived.has(item) || (item !== name && applied.has(item))) continue;
			const [, part, ...rest] = item === name ? [] : ["", ...item.slice(name.length + 1).split("/")];
			const what =
				part === undefined ? `environment ${name}` : `${part === "var" ? "variable" : "branch policy"} ${rest.join("/")} of ${name}`;
			if (waiveRefusal(chain, "environments", item, "root") === undefined)
				commands.push(`${what}: "${waiveWords(chain, "environments", item, "--reason <text>")}"`);
			else later.push(what);
		}
	const restored = names.filter((n) => applied.has(n) && !rootWaived.has(n));
	const open = names.filter((n) => !applied.has(n));
	let line = "";
	if (restored.length > 0)
		line += ` If the repo is to stay private, GitHub ignores the protection of ${restored.join(", ")}, which was already restored: remove it from the workflows, or accept that they run without it.`;
	if (open.length > 0)
		line += ` If the repo is to stay private, first remove ${open.join(", ")} from the workflows. A workflow that names a missing environment creates it without protection.`;
	if (commands.length > 0) line += ` Then have root waive each: ${commands.join("; ")}.`;
	if (later.length > 0)
		line += ` Root can't waive these yet: ${later.join(", ")}. Have the agent run settings_restore for environments once; its answer then names the commands.`;
	return line;
}

/** What a person can do about environments that wait: make the repo public, or {@link privateWay}. */
const waitingLine = (chain: ChainRecord, names: string[]): string =>
	`environment(s) ${names.join(", ")} on ${chain.oldName} wait until the repo is public: GitHub ignores or refuses their protection in a private repo on most plans. Once the cleaned code is pushed and the other settings are back, make the repo public: https://github.com/${chain.oldName}/settings. Then have the agent run settings_restore for environments again.${privateWay(chain, names)}`;

/** The waiting environments that are not done: the environment or a part recorded as waiting is neither restored nor
 * waived by root. */
function stillWaiting(chain: ChainRecord): string[] {
	const rootWaived = (chain.waivedItems.environments ?? []).filter((w) => w.by === "root").map((w) => w.item);
	const done = new Set([...(chain.restoreKinds.environments ?? []), ...rootWaived]);
	const open = (chain.restoreFailures.environments ?? []).filter((f) => f.kind === "protected-env" && !done.has(f.item));
	return waitingEnvironments(chain).filter((n) => !done.has(n) || open.some((f) => f.item.startsWith(`${n}/`)));
}

/** Why `actions` stays off over the snapshot's protected environments, or undefined. `hidden`: the repo was public and
 * is private now, so GitHub ignores the protection also where it was restored. */
function environmentsRefusal(chain: ChainRecord, hidden: boolean): string | undefined {
	const applied = new Set(chain.restoreKinds.environments ?? []);
	// Only a ROOT waive satisfies the gate for a protected environment: the agent's waive cannot waive access
	// control away (round-5 item 1).
	const waivedByRoot = new Set((chain.waivedItems.environments ?? []).filter((w) => w.by === "root").map((w) => w.item));
	const blocked = protectedEnvironments(chain).filter((n) => n && !waivedByRoot.has(n) && (hidden || !applied.has(n)));
	if (blocked.length === 0) return undefined;
	if (blocked.every((n) => applied.has(n)))
		return `settings_restore actions is refused while the repo is private: GitHub ignores the protection of ${blocked.join(", ")}. Make the repo public again.${privateWay(chain, blocked)}`;
	return `settings_restore actions is refused while snapshot environment(s) with protection rules are neither applied nor root-waived: ${blocked.join(", ")} — have root waive with "sudo gh-broker scrub waive <chain> environments <name> --reason <text>". For a name that starts with a dash, use --reason <text> -- <chain> environments <name>.`;
}

/** What `finish` says about the settings: what was compared, and for a repo that was public what to do. */
function finishedLine(chain: ChainRecord, notRead?: string): string {
	const compared = chain.settingsDiff;
	const when = compared ? `${compared.at.slice(11, 16)} UTC on ${compared.at.slice(0, 10)}` : "";
	const unread = compared?.unread?.length ? ` Couldn't compare: ${compared.unread.join(", ")}. Check them by hand.` : "";
	// Without the field, nobody compared the settings the restore doesn't set.
	const others = compared && compared.unread === undefined ? "the other saved settings were not compared." : "";
	const equal = others
		? `no difference found in what the restore sets; ${others}`
		: unread
			? `no difference found.${unread}`
			: "all equal.";
	const beside = others ? ` ${others.charAt(0).toUpperCase()}${others.slice(1)}` : unread;
	const said = !compared
		? "Settings were not compared with the snapshot since the last restore."
		: compared.differs.length === 0
			? `Settings compared at ${when}: ${equal}`
			: `Settings compared at ${when}: ${compared.differs.join(", ")} differ from the snapshot. Check them by hand.${beside}`;
	// Where root gave environments up, the repo stays private: nobody is told to make it public.
	const bePublic = wasPublic(chain) && givenUpItems(chain).length === 0;
	const never = neverReadLine(chain);
	return `finished. ${notRead ? `${notRead} ` : ""}${said}${never ? ` ${never}` : ""}${bePublic ? ` The repo was public. If it is still private, make it public by hand: https://github.com/${chain.oldName}/settings` : ""}`;
}

/** The reads a restore compares with. */
type RestoreReads = Pick<ScrubGithub, "labels" | "milestones" | "defaultBranch" | "listVariables" | "listWebhooks">;

export const actionsSettings = (fullName: string): string => `https://github.com/${fullName}/settings/actions`;

/** The org secrets and variables `secret_access` has nothing left to do for: granted, gone or waived. */
function settledSecrets(chain: ChainRecord): Set<string> {
	const done = (chain.secretAccess?.done ?? []).map((d) => `${d.kind}:${d.name}`);
	return new Set([...done, ...(chain.waivedItems.secret_access ?? []).map((w) => w.item)]);
}

/** The org secrets and variables of the snapshot's repo access that are neither granted again, gone nor waived, by name. */
export function unsettledAccess(chain: ChainRecord): string[] {
	const access = chain.snapshot?.orgSecretAccess;
	if (!access) return [];
	const done = settledSecrets(chain);
	const open = (kind: string, names: string[], label: string): string[] =>
		names.filter((name) => !done.has(`${kind}:${name}`)).map((name) => `${label} ${name}`);
	return [
		...open("actions-secret", access.actions, "org Actions secret"),
		...open("dependabot-secret", access.dependabot, "org Dependabot secret"),
		...open("org-variable", access.variables, "org variable")
	];
}

/** Whether a snapshot webhook had a secret: only such a hook leaves anything to do by hand. */
function hasSecret(hook: Record<string, unknown>): boolean {
	const secret = asRecord(hook.config)?.secret;
	return typeof secret === "string" && secret.length > 0;
}

/** Whether some recorded failure is one restore_waive would take from the agent, and isn't waived yet. */
function skippable(chain: ChainRecord): boolean {
	return Object.entries(chain.restoreFailures).some(([kind, list]) =>
		list.some(
			(f) => !(chain.waivedItems[kind] ?? []).some((w) => w.item === f.item) && waiveRefusal(chain, kind, f.item, "agent") === undefined
		)
	);
}

/** Whether the live repo at the chain's name is the one the chain recreated. */
const isRecreated = (chain: Pick<ChainRecord, "newId">, live: { id: number }): boolean => live.id === chain.newId;
const notRecreated = (chain: Pick<ChainRecord, "oldName" | "newId">): string =>
	`the repo at ${chain.oldName} is not the chain's recorded new id ${chain.newId}`;

/** What GitHub says the chain's repo at its name is now: the recreated one, or the original before its delete. */
export async function repoPrivacy(
	chain: Pick<ChainRecord, "oldName" | "oldId" | "newId">,
	read: () => Promise<{ id: number; private?: boolean } | undefined>,
	which: "recreated" | "original" = "recreated"
): Promise<RepoPrivacy> {
	try {
		const live = await read();
		if (!live) return { unread: `there is no repo at ${chain.oldName}` };
		if (which === "recreated" && !isRecreated(chain, live)) return { unread: notRecreated(chain) };
		if (which === "original" && live.id !== chain.oldId)
			return { unread: `the repo at ${chain.oldName} is not the chain's original id ${chain.oldId}` };
		if (live.private === undefined) return { unread: "GitHub's answer doesn't say" };
		return live.private ? "private" : "public";
	} catch (err) {
		return { unread: errMessage(err) };
	}
}

/** The way on from a repo that doesn't read as private; `ways` is what to do about a public one. */
function wayOn(privacy: Exclude<RepoPrivacy, "private">, action: string, ways: string): string {
	return privacy === "public" ? ways : ` Read it again: run ${action} again.`;
}

/** The way on for a repo that has to be made private again before the same call. */
function privateAgain(name: string, action: string): string {
	return ` Make the repo private again, at the bottom of https://github.com/${name}/settings, then run ${action} again. You can make it public once every issue is back.`;
}

/** GitHub transfers no issue from a private repo to a public one. Refuses a transfer back unless the repo reads as
 * private; `ways` says what to do about a public one. */
function refuseUnlessPrivate(privacy: RepoPrivacy, name: string, action: string, ways: string, context: ScrubAudit, why = ""): void {
	if (privacy === "private") return;
	const found =
		privacy === "public"
			? `${name} is public, and GitHub doesn't transfer issues from a private repo to a public one`
			: `Can't tell whether ${name} is private (${escapeText(privacy.unread)})`;
	// Why a public repo wasn't made private goes first.
	const first = privacy === "public" && why ? `${why} ` : "";
	throw new ScrubRefusal(`${first}${found}. Nothing was moved back and nothing was spent.${wayOn(privacy, action, ways)}`, {
		scrub: context
	});
}

/** How a call that couldn't switch goes on: an opening's code is used and can't be run again. */
const tryAgain = (action: string): string =>
	action === "session_open" || action === "batch_draw" ? "The next issue_transfer_out tries again." : `Run ${action} again.`;

/** Why the last read before a transfer stops it, or undefined: the repo may have been made public meanwhile. It only
 * refuses: a switch here would wait with the request's slots taken. */
async function madePublic(
	chain: Pick<ChainRecord, "oldName" | "oldId" | "newId">,
	read: () => Promise<RepoIdentity | undefined>,
	which: "recreated" | "original",
	to: "holding" | "back",
	action: string
): Promise<{ error: Error; way: string } | undefined> {
	const privacy = await repoPrivacy(chain, read, which);
	if (privacy === "private") return undefined;
	const name = chain.oldName;
	const out = to === "holding";
	let why = `${name} doesn't read as private, and GitHub doesn't transfer issues from a private repo to a public one`;
	if (out)
		why =
			privacy === "public"
				? `${name} doesn't read as private any more`
				: `Can't tell whether ${name} is private (${escapeText(privacy.unread)})`;
	const error = Object.assign(new Error(why), { status: 422 }); // nothing was sent, so the budget goes back
	return { error, way: out ? " Nothing was sent; try again." : wayOn(privacy, action, privateAgain(name, action)) };
}

/** An earlier applied `actions` no longer holds, so a chain at `actions-on` is `restored` again. */
function dropActionsApplied(chain: ChainRecord): ChainRecord {
	const phase = chain.phase === "actions-on" ? "restored" : chain.phase;
	return { ...chain, phase, restoreKinds: { ...chain.restoreKinds, actions: [] } };
}

/** A switch back off that failed leaves Actions on: a waive of `actions` no longer holds either. */
function dropActionsWaiver(chain: ChainRecord): ChainRecord {
	return { ...dropActionsApplied(chain), waivedItems: { ...chain.waivedItems, actions: [] } };
}

/** When a switch on whose result isn't saved began, or undefined: every reader of the note asks here (#482). */
export const actionsSwitch = (chain: ChainRecord): string | undefined => chain.switching?.actions;

/** What a chain with such a note is told about Actions. */
const mayBeOn = (chain: ChainRecord): string => `Actions may still be on in ${chain.oldName} (a switch on's result was never saved)`;

/** Where root or the user switches Actions off by hand, for a chain with such a note. */
export const switchLeft = (chain: ChainRecord): string => `${mayBeOn(chain)}: switch it off by hand at ${actionsSettings(chain.oldName)}`;

/**
 * The one place a chain's phase moves forward after the repo is recreated (it goes back only in `dropActionsApplied`
 * and `restartedRecreate`), one step per call: `created` to
 * `walked` when the walk is complete (a repo with nothing to walk is complete at once), `walked` to `restored`
 * when every restore item is applied or waived, and `restored` to `actions-on` when `actions` is applied or
 * waived. Every action that changes the records those rules read, and the open of a further session, writes
 * the phase this returns. A snapshot kind that cannot be read leaves `walked` where it is.
 */
export function advance(chain: ChainRecord): ChainRecord {
	let phase = chain.phase;
	if (chain.phase === "created" && walkComplete(chain)) phase = "walked";
	else if (chain.phase === "walked") {
		try {
			if (restoreCompleteOf(chain)) phase = "restored";
		} catch {
			// An unreadable kind is refused where the restore reads it; the phase stays.
		}
	} else if (chain.phase === "restored" && actionsSettled(chain)) phase = "actions-on";
	return phase === chain.phase ? chain : { ...chain, phase };
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);
/** Where `offset` of a text is, counted from 1. */
const placeIn = (text: string, offset: number): string => {
	const before = text.slice(0, offset).split("\n");
	return `line ${before.length}, character ${(before.at(-1)?.length ?? 0) + 1}`;
};
/** Whether a reserve takes a loss on in `accept`; the check holds it to the names there are. */
const acceptsTags = (accept: unknown): boolean => Array.isArray(accept) && accept.length > 0;
/** What a delete's reserve keeps of `unread`, and the lines its approval says of it. */
type SettingsAsked = { lines: Record<string, string>; named: NamedUnread[] };
/** The settings a delete's reserve names in `unread`; the check holds them to texts. */
const namedUnread = (unread: unknown): string[] => (Array.isArray(unread) ? unread.map(String) : []);
/** The chain without the settings `added` to its unread ones, for a DELETE that GitHub plainly refused. */
const withoutUnread = (chain: ChainRecord, added: readonly string[]): ChainRecord => {
	const { unreadAtDelete, ...rest } = chain;
	const left = (unreadAtDelete ?? []).filter((id) => !added.includes(id));
	return left.length > 0 ? { ...rest, unreadAtDelete: left } : rest;
};

/**
 * The daemon's concrete scrub service — the host implementation of the {@link ScrubVerbs}
 * seam. It owns the store, and works by repo id (design #291 §3): the resolved identities
 * arrive through `repoIds` once the startup id check settles.
 */
/** The section's audit context with the in-mutex scope's scrub id (H1's guard shares it). */
function sectionContextOf(context: ScrubAudit, scope2: { scrub: ScrubRecord }): ScrubAudit {
	return { ...context, scrubId: scope2.scrub.scrubId };
}

/** What a call started on, named so that no later look-up can end on another chain. */
type StartScope = { scrub: Pick<ScrubRecord, "scrubId">; chain: Pick<ChainRecord, "oldId" | "nonce" | "oldName" | "newId"> };

/** What `ensurePrivate` found or did. `stuck`: the broker can't get past it, so the steps by hand apply. */
type Switched = { is: "done" } | { is: "not"; why: string; stuck?: true } | { is: "ended"; why: string };

/** What an opening's reserve read of a public original. */
type OpeningPrivacy = { may: boolean | undefined; named: NamedUnread[] };

/** The lock a move takes off, and where it takes it off. */
type LockedIssue = { lock: IssueLock; repo: string; number: number };

/** The lock to take off an issue before its move. One with a reason this broker couldn't put back stays. */
function lockToTakeOff(lock: ReadLock | undefined, original: number, action: string, context: ScrubAudit): IssueLock | undefined {
	if (!lock) return undefined;
	if (lock.unknown)
		throw new ScrubRefusal(
			`issue #${original} is locked for a reason this broker doesn't know, so it was neither unlocked nor moved. Unlock it or change its reason by hand, then run ${action} again.`,
			{ scrub: context }
		);
	return { reason: lock.reason };
}

/** What a call put back of the locks the broker took off, and which issues it couldn't. */
type LocksPaid = { relocked?: number; unlocked?: number[]; why?: string };

/** What a refusal ends with when a lock was to be put back. */
const lockWords = ({ unlocked, why = "it wasn't tried" }: LocksPaid): string =>
	unlocked
		? `; issue ${issueList(unlocked)} was unlocked for the move and could not be locked again (${why}), so the next move or finish does it`
		: "";

/** The reason on a drawn item that a cancel named while it was being drawn: it is never put back to ready. */
const CANCEL_MIDWAY = "cancel came while it was being drawn";

/** The way on after an ended session, for a call that works by a reservation. */
const REOPEN = "a continuation session first, then reserve again";

/** What the open draw reads before its compare-and-set. */
interface OpenReads {
	issues: number | undefined;
	marker: { sha: string; content: HoldingMarker } | undefined;
	maxNumber: number;
}

export class ScrubService implements ScrubVerbs {
	readonly store: ScrubStore;
	/** The resolved identities, or undefined until the startup id check settles. */
	readonly repoIds: () => ScrubRepoIds | undefined;
	/** Why the ids aren't usable yet ("resolving repo ids", or the failure), or undefined. */
	readonly idProblem: () => string | undefined;
	private readonly gate?: ScrubServiceOptions["gate"];
	private readonly github?: ScrubGithub;
	private readonly settleStart?: ScrubServiceOptions["settleStart"];

	/** The owner half of a chain's "owner/repo" name, or a refusal — the split is
	 * always two halves by construction (the reserve validates the name), and the
	 * narrowing is a throw (round-2 review item 1). */
	private orgOf(fullName: string): string {
		const owner = fullName.split("/")[0];
		if (!owner) throw new ScrubRefusal(`"${fullName}" is not owner/repo — the org cannot be read`, { scrub: { action: "reserve" } });
		return owner;
	}

	/** The wired GitHub seam, or a refusal — no non-null assertion, the narrowing is a
	 * throw (round-2 review item 1). */
	private get gh(): ScrubGithub {
		if (!this.github)
			throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker; nothing can be reserved", {
				scrub: { action: "reserve" }
			});
		return this.github;
	}

	/** The wired single-use gate's authorize call, or a refusal. Bound to its gate: the
	 * method is a class method and needs its `this`. */
	private get authorizeOnce(): (tool: string, code: unknown, user: string, notBefore: number) => OtpAudit {
		const gate = this.gate;
		if (!gate?.authorizeOnce)
			throw new ScrubRefusal("scrub's single-use gate is not wired on this broker", { scrub: { action: "session_open" } });
		return gate.authorizeOnce.bind(gate);
	}
	private readonly limits: ScrubLimits;
	private readonly now: () => number;
	private readonly sleep: (ms: number) => Promise<void>;
	/** Last reserve-refusal audit per connection, for the one-row-per-minute coalescing (§3b). */
	/** Per chain nonce, the issues `abort` went past when it last stopped at its limit, to be looked at after the others.
	 * Only an order, so it isn't stored: after a restart the next call starts at the top again. */
	private readonly abortSkipped = new Map<string, string[]>();
	private readonly refusalAudits = new Map<string, number>();
	/** The broker-wide write pacer (design #291 §3): every scrub GitHub write takes a slot
	 * here after its durable write and before the call, so parallel chains stay inside
	 * GitHub's secondary limit. */
	private readonly pacer: Pick<Pacer, "acquire">;
	private readonly holdingRepoName: string | undefined;
	/** The GitHub calls' timeout (design #291 §4, PC): the create attempt's window bound. */
	private readonly createTimeoutMs: number;
	private readonly dispatchEntries: ScrubDispatchEntry[];
	/** The one place that keeps SCRUB-LOCK.json in line with the state file. */
	readonly markers: MarkerKeeper;
	private manualTimer: ReturnType<typeof setInterval> | undefined;
	/**
	 * The reservations whose call has used the approval and is still running, by id (#383, #403):
	 * `lapse` leaves them alone, the slot check counts them as pending, and `cancel` marks them
	 * so a running open knows it was withdrawn. Process-local; nothing is running after a restart.
	 */
	private readonly running = new Map<string, { cancelled: boolean }>();

	constructor(
		store: ScrubStore,
		repoIds: () => ScrubRepoIds | undefined = () => undefined,
		idProblem: () => string | undefined = () => undefined,
		options: ScrubServiceOptions = {}
	) {
		this.store = store;
		this.repoIds = repoIds;
		this.idProblem = idProblem;
		this.gate = options.gate;
		this.settleStart = options.settleStart;
		this.github = options.github;
		this.limits = options.limits ?? scrubLimits();
		this.now = options.now ?? Date.now;
		this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
		this.pacer = options.pacer ?? new Pacer(this.limits.hourlyWriteCap, this.limits.pacingSeconds, this.now, this.sleep);
		this.holdingRepoName = options.holdingRepo;
		this.createTimeoutMs = options.createTimeoutMs ?? 10_000;
		this.dispatchEntries = options.dispatch ?? [];
		const holding = (): string | undefined => this.holdingRepoName;
		this.markers = new MarkerKeeper({ store, github: () => this.github, pacer: this.pacer, now: this.now, holding });
	}

	/** Starts the marker's own checks: one now, then every minute. Call once the repo ids are settled. */
	start(): void {
		this.markers.start();
		if (this.manualTimer) return;
		void this.settleManual();
		this.manualTimer = setInterval(() => void this.settleManual(), MARKER_TICK_MS);
		this.manualTimer.unref();
	}

	/** Stops the timer and waits for a marker run in progress. */
	async stop(): Promise<void> {
		if (this.manualTimer) clearInterval(this.manualTimer);
		this.manualTimer = undefined;
		await this.markers.stop();
	}

	/** Waits until no marker run is in progress. */
	async settleMarker(): Promise<void> {
		await this.markers.idle();
	}

	/** A call runs only if {@link checkCall} takes all of it; a refused one reads and spends nothing. */
	async handle(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const checked = checkCall(rawArgs);
		if (!checked.ok) {
			// An unknown action has no name that may go into the audit row.
			if (checked.action === undefined) throw new Error(checked.text);
			throw new ScrubRefusal(checked.text, { scrub: { action: checked.action } });
		}
		return this.run(checked.call, caller);
	}

	/** A call that passed the check. @internal {@link handle} is its only caller. */
	async run({ action, args }: ScrubCall, caller: Caller): Promise<ScrubCallOutcome> {
		// The id state gates every call but help (design #291 §3): the catalog lists scrub on
		// the static facts alone — it is built once, before the background id check lands —
		// so a listed agent's calls are refused here, with the reason, while the ids resolve
		// and after the check failed.
		if (action !== "help") {
			const problem = this.idProblem();
			if (problem) throw new Error(`scrub is unavailable right now: ${problem} Nothing was run.`);
		}
		// The store is the source of truth for everything scrub does, so even the state-free
		// actions refuse while it is unusable (design #291 §3a: fails closed for scrub only).
		const read = this.store.read();
		if (!read.ok) throw new Error(unusableState(read, "call", this.store.path));
		// No await where nothing is wired to settle: it would only reorder calls that run side by side.
		if (action !== "help" && this.settleStart) await this.endOldGrants();
		// Retention (design #291 §3a): finished/aborted chains past their 30 days go, with
		// their archives. The sweep rides every call but help — the daemon is the store's
		// only writer, so this is the cadence the design's single-store model gives — and is
		// best-effort: a failure is logged and never blocks the action.
		if (action !== "help") await this.pruneRetention();
		// Only where there is something to settle: an await on every call would reorder calls that run side by side.
		const stale = action !== "help" && Object.values(read.state.scrubs).some((s) => s.chains.some((c) => this.unsettled(c)));
		if (stale) await this.settleSwitches();
		const before = markerSignature(read.state);
		try {
			return await this.dispatch(action, args, caller);
		} finally {
			await this.settleManual();
			// An action that changed what the marker should say brings it up to date, a refusal included.
			const after = this.store.read();
			if (after.ok && markerSignature(after.state) !== before && !this.markers.confirms(after.state)) await this.markers.sync();
		}
	}

	/** No action runs while a grant from before the start may still be live. */
	private async endOldGrants(): Promise<void> {
		let unread: { busy?: string } | undefined;
		try {
			unread = await this.settleStart?.();
		} catch (err) {
			throw new Error(`scrub: the grants from before the restart could not be ended (${errMessage(err)}). Nothing was run; try again.`, {
				cause: err
			});
		}
		if (unread) throw new Error(unusableState(unread, "call", this.store.path));
	}

	/** The action's own body. */
	private async dispatch(action: string, rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		switch (action) {
			case "help":
				return { result: { actions: SCRUB_ACTIONS }, audit: { action } };
			case "session_status": {
				const marker = this.markers.status();
				const state = this.mustRead();
				const view = sessionView(state, caller.user, this.effectiveNow(state));
				return { result: { ...view, ...(marker ? { marker } : {}) }, audit: { action } };
			}
			case "pending":
				return this.pending(rawArgs, caller);
			case "reserve":
				return this.reserve(rawArgs, caller);
			case "cancel":
				return this.cancel(rawArgs, caller);
			case "batch_approve":
				return this.batchApprove(rawArgs, caller);
			case "batch_draw":
				return this.batchDraw(rawArgs, caller);
			case "batch_cancel":
				return this.batchCancel(rawArgs, caller);
			case "session_open":
				return this.sessionOpen(rawArgs, caller);
			case "settings_snapshot":
				return this.guarded(action, caller, () => this.settingsSnapshot(rawArgs, caller));
			case "holding_labels":
				return this.guarded(action, caller, () => this.holdingLabels(rawArgs, caller));
			case "issue_transfer_out":
				return this.guarded(action, caller, () => this.issueTransferOut(rawArgs, caller));
			case "abort":
				return this.guarded(action, caller, () => this.abort(rawArgs, caller));
			case "repo_delete":
				return this.byReservation(action, rawArgs, () => this.repoDelete(rawArgs, caller));
			case "npm_ack":
				return this.byReservation(action, rawArgs, () => this.npmAck(rawArgs, caller));
			case "session_close":
				return this.sessionClose(rawArgs, caller);
			case "repo_create":
				return this.guarded(action, caller, () => this.repoCreate(rawArgs, caller));
			case "settings_restore":
				return this.guarded(action, caller, () => this.settingsRestore(rawArgs, caller));
			case "issue_transfer_back":
				return this.guarded(action, caller, () => this.issueTransferBack(rawArgs, caller));
			case "issue_rebuild":
				return this.guarded(action, caller, () => this.issueRebuild(rawArgs, caller));
			case "comment_rebuild":
				return this.guarded(action, caller, () => this.commentRebuild(rawArgs, caller));
			case "placeholder_create":
				return this.guarded(action, caller, () => this.placeholderCreate(rawArgs, caller));
			case "placeholder_delete":
				return this.guarded(action, caller, () => this.placeholderDelete(rawArgs, caller));
			case "holding_delete":
				return this.guarded(action, caller, () => this.holdingDelete(rawArgs, caller));
			case "relink":
				return this.guarded(action, caller, () => this.relink(rawArgs, caller));
			case "issue_edit":
				return this.guarded(action, caller, () => this.issueEdit(rawArgs, caller));
			case "issue_search":
				return this.guarded(action, caller, () => this.issueSearch(rawArgs, caller));
			case "lock_release":
				return this.lockRelease(rawArgs);
			case "settings_diff":
				return this.guarded(action, caller, () => this.settingsDiff(rawArgs, caller));
			case "secret_access":
				return this.guarded(action, caller, () => this.secretAccess(rawArgs, caller));
			case "dispatch":
				return this.guarded(action, caller, () => this.dispatchAction(rawArgs, caller));
			case "restore_waive":
				return this.guarded(action, caller, () => this.restoreWaive(rawArgs, caller));
			case "finish":
				return this.guarded(action, caller, () => this.finishAction(rawArgs, caller));
			default:
				// Refused, never silently ignored: a listed action without a case is a bug.
				throw new Error(`scrub action "${action}" is not implemented yet`);
		}
	}

	/**
	 * The actions running on a chain in this daemon, keyed by the chain's old id. Every
	 * action that changes a chain holds its repo's entry while it runs, so a second one
	 * can't read the state, wait for GitHub and save over the first one's result. It
	 * refuses and never waits, and a restart leaves nothing held. Reading, session_close,
	 * cancel, batch_cancel, batch_approve and a closed connection never take it: they are
	 * the way out.
	 */
	private readonly createInFlight = new Map<
		number,
		{ action: string; repo: string; since: string; reservationId?: string; grantId?: string }
	>();

	/** Refuse while an action holds the chain's entry. */
	private checkInFlight(oldId: number, context: ScrubAudit): void {
		const running = this.createInFlight.get(oldId);
		if (running !== undefined)
			throw new ScrubRefusal(
				`a ${running.action} is already in flight for ${running.repo} in this daemon — its earlier call is still running; retry when it finishes. Nothing was run. It has been running since ${running.since}.`,
				{ scrub: context }
			);
	}

	/** The same check for a caller that has only the repo's name. */
	private checkInFlightAt(repo: string, context: ScrubAudit): void {
		for (const [oldId, running] of this.createInFlight)
			if (running.repo.toLowerCase() === repo.toLowerCase()) this.checkInFlight(oldId, context);
	}

	/**
	 * Take the chain's entry, and mark the call as running while the state's lock is held: no mark, no call. The returned
	 * function gives back this entry and no other, and removes the mark.
	 */
	private enterInFlight(
		oldId: number,
		action: string,
		repo: string,
		context: ScrubAudit,
		reservationId?: string,
		grantId?: string
	): () => void {
		this.checkInFlight(oldId, context);
		const entry = { action, repo, since: iso(this.now()), ...(reservationId !== undefined ? { reservationId } : {}), grantId };
		const unmark = this.underLock(context, () => {
			try {
				return this.store.markRunning();
			} catch (err) {
				throw new ScrubRefusal(`Nothing was run: the mark of this call could not be made (${errMessage(err)}). Restart the broker.`, {
					scrub: context
				});
			}
		});
		this.createInFlight.set(oldId, entry);
		return () => {
			if (this.createInFlight.get(oldId) === entry) this.createInFlight.delete(oldId);
			unmark();
		};
	}

	/** Runs `work` with the state's lock held; without it the refusal says that nothing was run. */
	private underLock<T>(context: ScrubAudit, work: () => T): T {
		return this.store.locked(
			work,
			(r) => new ScrubRefusal(`Nothing was run: ${heldText(this.store.path, r.holder, r.lockFile, r.error)}`, { scrub: context })
		);
	}

	/**
	 * The call's entry and mark, then the save, for a caller that holds the state's lock over both: the mark is there
	 * before the save, so root sees it or has saved first. A failed save gives entry and mark back.
	 */
	private enterAndSave(enter: () => () => void, save: () => void): () => void {
		const release = enter();
		try {
			save();
		} catch (err) {
			release();
			throw err;
		}
		return release;
	}

	/** A refusal `guarded`'s look got. The action's own look repeats it, so it never runs without the entry. */
	private refusedLook: { error: unknown } | undefined;

	/** Run an action that works in the caller's live session, holding its chain's entry. */
	private async guarded(action: string, caller: Caller, run: () => Promise<ScrubCallOutcome>): Promise<ScrubCallOutcome> {
		let scope: { scrub: ScrubRecord; chain: ChainRecord } | undefined;
		try {
			scope = this.resolveActionScope(caller, action);
		} catch (error) {
			// The action makes this refusal itself, after its argument checks.
			this.refusedLook = { error };
		}
		if (!scope) {
			// The action looks before its first wait, so the refusal is dropped once it has started.
			const running = run();
			this.refusedLook = undefined;
			return running;
		}
		const { oldId, oldName } = scope.chain;
		// A note that is still there after the call's settling, with no call holding the chain.
		// The switch off may have landed with only its save lost: the next call looks again.
		if (this.unsettled(scope.chain))
			throw new ScrubRefusal(
				`${mayBeOn(scope.chain)}: call again, and if this comes back switch it off by hand at ${actionsSettings(oldName)}`,
				{ scrub: { action, chain: oldName } }
			);
		const release = this.enterInFlight(oldId, action, oldName, {
			action,
			scrubId: scope.scrub.scrubId,
			chain: oldName,
			target: oldName
		});
		try {
			return await run();
		} finally {
			release();
		}
	}

	/** Run a consuming call, holding the entry of the repo its reservation names. */
	private async byReservation(
		action: string,
		rawArgs: Record<string, unknown>,
		run: () => Promise<ScrubCallOutcome>
	): Promise<ScrubCallOutcome> {
		const pre = this.store.read();
		const reservation = pre.ok ? pre.state.reservation : null;
		if (!reservation || reservation.id !== str(rawArgs.reservationId) || reservation.kind === "batch") return run();
		const target = `${reservation.owner}/${reservation.repo}`;
		const release = this.enterInFlight(reservation.repoId, action, target, { action, session: reservation.session, target });
		try {
			return await run();
		} finally {
			release();
		}
	}

	/** With the clock behind the recorded time, no code generated now could pass a reservation's notBefore. */
	private checkClock(state: ScrubState): void {
		if (this.now() >= state.clockFloorMs) return;
		throw new ScrubRefusal(
			`the broker's clock (${iso(this.now())}) is behind the store's clock floor (${iso(state.clockFloorMs)}) — a code generated now could never pass the reservation's notBefore; fix the clock. Nothing was reserved. ${clockHint(this.store.path)}`,
			{ scrub: { action: "reserve" } }
		);
	}

	/** The effective now for expiry and cooldown checks: the larger of the store's floor and this clock. */
	private effectiveNow(state: ScrubState): number {
		return effectiveNow(state, this.now());
	}

	/** A usable state, re-read inside the section; the dispatcher checked it, so this fails closed only on a race. */
	private mustRead(): ScrubState {
		const read = this.store.read();
		if (!read.ok) throw unreadRefusal(read, new ScrubRefusal(unusableState(read, "started")));
		return read.state;
	}

	/**
	 * The retention sweep (design #291 §3a): finished/aborted chains past their 30 days are
	 * pruned with their archives (the store's prune, under its mutex). The sweep rides every
	 * scrub call but help, and is best-effort — a failure is logged and never blocks the
	 * action that triggered it. Each pruned chain gets its own audit row.
	 */
	private async pruneRetention(): Promise<void> {
		let pruned: Awaited<ReturnType<ScrubStore["prune"]>>;
		try {
			pruned = await this.store.prune();
		} catch (err) {
			console.error(`gh-broker: the scrub retention sweep failed (${errMessage(err)}); continuing`);
			return;
		}
		for (const p of pruned)
			audit({
				tool: SCRUB_TOOL,
				decision: "custom",
				ok: true,
				detail: `scrub chain ${p.chain} passed its ${p.days ?? SCRUB_RETENTION_MS / DAY_MS}-day retention — pruned with its archive`,
				scrub: { action: "prune", scrubId: p.scrubId, chain: p.chain }
			});
	}

	/** Settles every note of a switch on that no running call holds: the broker stopped before it saved the result, so
	 * Actions is switched off again. Tried once; a failure keeps the note. Also run when the daemon starts. */
	async settleSwitches(): Promise<void> {
		const read = this.store.read();
		if (!read.ok) return;
		const scrubs = Object.values(read.state.scrubs);
		const settle = (scrub: ScrubRecord, chain: ChainRecord): Promise<void> =>
			this.settleSwitch(scrub, chain).catch((err) => console.error(`gh-broker: settling a switch of Actions failed (${errMessage(err)})`));
		await Promise.all(scrubs.flatMap((scrub) => scrub.chains.map((chain) => settle(scrub, chain))));
	}

	/** A note of a switch on that no running call holds, on a chain that has not ended. */
	private unsettled(chain: ChainRecord): boolean {
		return actionsSwitch(chain) !== undefined && !chainOver(chain) && !this.createInFlight.has(chain.oldId);
	}

	private async settleSwitch(scrub: ScrubRecord, chain: ChainRecord): Promise<void> {
		if (!this.unsettled(chain)) return;
		const context: ScrubAudit = { action: "actions_off", scrubId: scrub.scrubId, chain: chain.oldName, target: chain.oldName };
		const release = this.enterInFlight(chain.oldId, "switch of Actions back off", chain.oldName, context);
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			// Past the limit the old work must not write: its requests are aborted, and it asks before the switch-off.
			const gaveUp = new AbortController();
			const limit = new Promise<number>((resolve) => {
				timer = setTimeout(() => {
					gaveUp.abort();
					resolve(0);
				}, this.createTimeoutMs);
			});
			// The chain's entry is this settling's until the limit; the note has to be the one it read.
			const still = (): boolean => {
				const read = this.store.read();
				const now = read.ok ? this.startedChain(read.state, { scrub, chain }) : undefined;
				return !gaveUp.signal.aborted && now !== undefined && actionsSwitch(now.chain) === actionsSwitch(chain);
			};
			const row = { action: context.action, what: "switch Actions off", scrubId: scrub.scrubId, chain: chain.oldName };
			const off = givenUp.run(gaveUp.signal, () => this.actionsOffById(chain, still, row));
			const ended = await Promise.race([off.catch((err) => errStatus(err) ?? 0), limit]);
			if (ended === "stale") return;
			const record = (state: ScrubState): void => {
				const scope = this.startedChain(state, { scrub, chain });
				if (!scope) return;
				const emit = (line: string): void => this.manualLine(scrub.scrubId, chain.oldName, line);
				if (typeof ended === "number") {
					this.recordRestoreResult(state, scope, {}, { actions: [{ item: "actions:off", status: ended }] }, emit);
					return;
				}
				const failures = (scope.chain.restoreFailures.actions ?? []).filter((f) => f.item !== "actions:off");
				const restoreFailures = { ...scope.chain.restoreFailures, actions: failures };
				const said = {
					off: "Actions was switched off: a switch on's result was never saved. Run settings_restore actions again.",
					gone: `Actions could not be switched off after a switch on's result was never saved: the new repository (id ${chain.newId}) was not found at its name or in its owner's list. If it still exists, check Actions by hand: ${actionsSettings(chain.oldName)}`
				};
				emit(said[ended]);
				this.writeChain(state, scrub.scrubId, advance(dropActionsApplied({ ...scope.chain, switching: null, restoreFailures })));
			};
			// What GitHub answered is saved as every such result is: a second time, and said when it can't be.
			const did = ended === "off" ? `Actions was switched off on ${chain.oldName}` : "";
			await this.savingAnswer(did, record);
		} finally {
			clearTimeout(timer);
			release();
		}
	}

	/** Switches Actions off on the chain's own new repo, found by its id; a name that leads to another id is never
	 * written to. Returns how it ended: "off", "gone", "stale" (no longer to be written), or the failing status. */
	private async actionsOffById(
		chain: ChainRecord,
		still: () => boolean,
		row: Omit<OwnWrite, "repo">
	): Promise<"off" | "gone" | "stale" | number> {
		if (chain.newId === null) return "gone";
		const at = await this.gh.identity(chain.oldName);
		let name = at?.id === chain.newId ? at.fullName : undefined;
		if (name === undefined) {
			const [owner = ""] = chain.oldName.split("/");
			const listed = await ownerList(this.gh, { owner, id: chain.newId, ownerType: chain.ownerType });
			if (!listed.present) return listed.complete ? "gone" : 0;
			name = listed.currentFullName;
			// A repo the list shows without a name can't be written to: the note stays.
			if (name === undefined) return 0;
		}
		const failed: RestoreFailure[] = [];
		const logged = (send: () => Promise<void>): Promise<void> => ownWrite({ ...row, repo: name }, send);
		if (await this.switchActionsOff(chain, failed, name, still, logged)) return "off";
		const [refused] = failed;
		if (refused === undefined) return "stale";
		// Refused, but someone may have switched it off by hand.
		return (await this.gh.actionsEnabled(name)) ? refused.status : "off";
	}

	/**
	 * Lapse the pending reservation if it is past its expiry (design #291 §3b): the slot
	 * frees with the cooldown starting at the expiry itself. The lapse is its own durable
	 * write (inside the calling section), so a later refusal in the section cannot un-lapse
	 * it; returns the new state for the section to carry on with.
	 */
	private lapse(state: ScrubState): ScrubState {
		const reservation = state.reservation;
		if (!reservation) return state;
		const now = this.effectiveNow(state);
		if (Date.parse(reservation.expiresAt) > now) return state;
		// A call that has used the approval and is still running keeps its reservation.
		if (this.running.has(reservation.id)) return state;
		audit({
			tool: SCRUB_TOOL,
			user: reservation.agent,
			decision: "deny",
			ok: false,
			detail: `scrub reservation ${reservation.id} (${reservation.kind} ${reservation.owner}/${reservation.repo}) lapsed at its expiry`,
			scrub: {
				action: "lapse",
				...(reservation.kind === "open" ? { scrubId: reservation.scrubId } : {}),
				session: reservation.session,
				target: `${reservation.owner}/${reservation.repo}`
			}
		});
		const lapsed = {
			...state,
			reservation: null,
			cooldownUntilMs: Date.parse(reservation.expiresAt) + this.limits.cooldownSeconds * 1000
		};
		this.store.write(lapsed);
		return lapsed;
	}

	/** The slot-free check, run before the reads and again inside the atomic claim (design #291 §3b). */
	private checkSlotFree(state: ScrubState, caller: Caller): void {
		const now = this.effectiveNow(state);
		// A reservation past its expiry is not pending: the section's lapse clears it, and the
		// cooldown that follows (from the expiry itself) is what this check then reports. The
		// cooldown is honored HERE, before any lapse runs: a code generated for the expired
		// reservation is still valid until its expiry plus the cooldown.
		const pending =
			state.reservation && (Date.parse(state.reservation.expiresAt) > now || this.running.has(state.reservation.id))
				? state.reservation
				: undefined;
		if (pending) {
			const r = pending;
			const key = `${caller.connection ?? ""}:reserve`;
			const last = this.refusalAudits.get(key) ?? 0;
			const coalesced = now - last < 60_000;
			this.refusalAudits.set(key, now);
			const shown = r.kind === "batch" ? `batch ${r.step}, ${r.items.length} repos` : `${r.kind} ${r.owner}/${r.repo}`;
			throw new ScrubRefusal(
				`a reservation is already pending: ${shown} for agent ${r.agent} (session ${r.session}, self-reported), reserved ${r.createdAt}, expires ${r.expiresAt} — the slot is global. Nothing was reserved.`,
				{
					coalesced,
					scrub: {
						action: "reserve",
						...(r.kind === "open" ? { scrubId: r.scrubId } : {}),
						session: r.session,
						target: `${r.owner}/${r.repo}`
					}
				}
			);
		}
		// An expired reservation is not pending: this check stays PURE (it runs outside the
		// store mutex at the pre-read sites) and falls through — the atomic section lapses
		// it durably and then refuses on the cooldown the lapse wrote.
		if (now < state.cooldownUntilMs) {
			throw new ScrubRefusal(
				`the reservation slot is cooling down until ${iso(state.cooldownUntilMs)}: a code generated for an earlier reservation could still be valid. Nothing was reserved.`,
				{ scrub: { action: "reserve" } }
			);
		}
	}

	/** How a refusal names the repo a reserve asked for: as a chain holds it, or by its arguments. */
	private repoRef(state: ScrubState, given: string): { shown: string; held?: string } {
		const chains = Object.values(state.scrubs).flatMap((scrub) => scrub.chains);
		const held = chains.find((chain) => chain.oldName.toLowerCase() === given.toLowerCase())?.oldName;
		return held === undefined ? { shown: 'the "owner" and "repo" given' } : { shown: escapeText(held), held };
	}

	/** A refusal shows an issue's number only where the chain has it on record. */
	private notInHolding(chain: ChainRecord, number: number, argument: string): string {
		const held = Object.values(chain.movedOut).some((m) => m.originalNumber === number);
		return `no in-holding issue of this chain has ${held ? `original number ${number}` : `this "${argument}"`}`;
	}

	/** Every unfinished chain whose name or id matches, across all scrubs (design #291 §3, one unfinished chain per repo). */
	private findChains(state: ScrubState, fullName: string, repoId: number): Array<{ scrubId: string; chain: ChainRecord }> {
		const name = fullName.toLowerCase();
		const out: Array<{ scrubId: string; chain: ChainRecord }> = [];
		for (const scrub of Object.values(state.scrubs))
			for (const chain of scrub.chains) {
				if (chainOver(chain)) continue;
				if (chain.oldName.toLowerCase() === name || chain.oldId === repoId || (chain.newId !== null && chain.newId === repoId))
					out.push({ scrubId: scrub.scrubId, chain });
			}
		return out;
	}

	private parseBudgets(v: unknown): Record<string, number> {
		const out: Record<string, number> = {};
		for (const [name, count] of Object.entries(isRecord(v) ? v : {})) if (typeof count === "number") out[name] = count;
		return out;
	}

	/**
	 * `reserve` (design #291 §3b), kind `open` only: one global slot, held 15 minutes from a
	 * step boundary the call waits for (the mutex released before the wait), bound to the
	 * caller's session name and connection, with the destruction set the broker reads
	 * itself. No OTP — the code comes at the consuming call.
	 */
	private async reserve(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const kind = str(rawArgs.kind);
		if (kind === undefined)
			throw new ScrubRefusal('scrub reserve needs a "kind": "open", "delete" or "npm_ack"', { scrub: { action: "reserve" } });
		if (kind === "delete" || kind === "npm_ack") {
			// The chain's entry is held for the length of this call, never until the code arrives.
			const held: Array<() => void> = [];
			try {
				return await this.reserveConsuming(kind, rawArgs, caller, held);
			} finally {
				for (const release of held) release();
			}
		}
		if (kind === "batch") return await this.reserveBatch(rawArgs, caller);
		if (kind !== "open") throw new ScrubRefusal(`scrub reserve kind "${kind}" is not implemented yet`, { scrub: { action: "reserve" } });
		const owner = str(rawArgs.owner);
		const repo = str(rawArgs.repo);
		const session = str(rawArgs.session);
		const token = str(rawArgs.scrubToken);
		const scrubId = str(rawArgs.scrubId);
		if (!owner || !repo || !session || !token || !scrubId)
			throw new ScrubRefusal(
				'scrub reserve kind "open" needs non-empty "owner", "repo", "session", "scrubToken" and "scrubId" (the CLI generates the scrub id)',
				{ scrub: { action: "reserve" } }
			);
		const continuation = rawArgs.continuation === true;
		const accepted = acceptsTags(rawArgs.accept);
		const budgets = this.parseBudgets(rawArgs.budgets);
		const sum = Object.values(budgets).reduce((a, b) => a + b, 0);
		if (sum > this.limits.maxOps)
			throw new ScrubRefusal(`the budgets' sum is over scrub.maxOps (${this.limits.maxOps}) — the plan's counts plus headroom must fit`, {
				scrub: { action: "reserve" }
			});
		if (!this.github)
			throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker; nothing can be reserved", {
				scrub: { action: "reserve" }
			});
		if (!caller.connection)
			throw new ScrubRefusal("scrub reserve needs a broker connection id — the reservation is bound to the connection that made it", {
				scrub: { action: "reserve" }
			});
		const fullName = `${owner}/${repo}`;
		const github = this.github;

		// The slot state, checked before the reads too: no second reserve while one is
		// pending (or the cooldown runs), whatever the kind, repo or agent.
		this.checkSlotFree(this.mustRead(), caller);

		// The identity read: the live repo before the delete; a CONTINUATION after the
		// delete resolves the chain by its recorded name instead (design §3b) — the repo
		// is gone, and the chain's own records are the authority. The seam answers a 404
		// (the name is free) with undefined, so nothing is caught here.
		const identity = await github.identity(fullName);
		if (stopOf("gone", "open reserve")(identity) && !continuation) {
			const { shown, held } = this.repoRef(this.mustRead(), fullName);
			throw new ScrubRefusal(
				`scrub reserve: no repo at ${shown} (or the scrub credential cannot see it). The reservation arguments are the user's view — check the name. Nothing was reserved.`,
				{ scrub: { action: "reserve", target: held } }
			);
		}
		if (identity && stopOf("renamed", "open reserve")(identity, fullName))
			throw new ScrubRefusal(
				`scrub reserve: the name given by "owner" and "repo" redirects to ${identity.fullName} — a rename. Reserve the canonical name. Nothing was reserved.`,
				{ scrub: { action: "reserve", target: identity.fullName } }
			);
		const ids = this.repoIds();
		if (!ids)
			throw new ScrubRefusal("the repo ids are not resolved (the id gate passed, but the closure raced) — refusing fail closed", {
				scrub: { action: "reserve" }
			});
		if (identity && stopOf("protected", "open reserve")(identity.id, ids))
			throw new ScrubRefusal(
				`scrub reserve: ${fullName} (id ${identity.id}) is the holding repo or a protected repo — it is never scrubbed. Nothing was reserved.`,
				{ scrub: { action: "reserve", target: `${fullName} (id ${identity.id})` } }
			);
		// Only a first open: a chain under way needs its further sessions whatever the repo is now.
		const wrongKind = identity && !continuation && stopOf("repoKind", "open reserve")(identity);
		if (wrongKind) throw new ScrubRefusal(`${wrongKind} Nothing was reserved.`, { scrub: { action: "reserve", target: fullName } });
		// The session's length counts the reservations the chain still needs: an ack the registry has outgrown needs a
		// new one. The read only sizes the session, so a failed read refuses nothing: the ack then counts as not covering.
		const known = continuation
			? this.findChains(this.mustRead(), fullName, identity?.id ?? -1).find((f) => f.scrubId === scrubId)?.chain
			: undefined;
		let sizingLive: { provenance: boolean; packages: string[] } | null | undefined;
		if (continuation && identity) {
			if (known && known.npmAck !== null && known.delete.confirmed === null) {
				try {
					sizingLive = await github.npmProvenance(fullName);
				} catch {
					sizingLive = null;
				}
			}
		}
		const opening = await this.openingPrivacy(
			identity,
			!known || identity?.id === known.oldId,
			!continuation,
			namedUnread(rawArgs.unread),
			"scrub reserve: "
		);
		let destruction: DestructionSet;
		if (!identity) {
			// A continuation after the delete: the repo is gone, there is nothing left to
			// destroy, and the snapshot was taken at the first open.
			// Every count is null (marked "not read") — nothing is claimed.
			destruction = {
				forks: null,
				pullRequests: null,
				discussions: null,
				wiki: false,
				projects: null,
				releases: null,
				releaseAssets: null,
				packages: null,
				pages: false,
				actionsArtifacts: null,
				securityAdvisories: null,
				secrets: { repo: null, environment: null, dependabot: null, codespaces: null },
				deployKeys: null,
				stars: null,
				watchers: null
			};
		} else
			try {
				// A first open reads everything; a further session the lists and the repo's name.
				destruction = await github.destructionSet(
					fullName,
					identity.id,
					...(continuation ? [] : [this.packageLook(new Map(), 1, undefined, true)])
				);
			} catch (err) {
				throw new ScrubRefusal(
					`scrub reserve: the destruction set could not be read (${errMessage(err)}) — the user's code acknowledges what the broker read, so nothing is reserved until it reads.`,
					{ scrub: { action: "reserve", target: fullName } }
				);
			}
		// A continuation after the delete has nothing live to read: its all-null set stands for "nothing left".
		if (identity) {
			// A further session after the confirmed delete isn't held up by packages: issues may still wait in holding.
			const deleted = continuation && this.deleteConfirmed(this.mustRead(), fullName, identity.id, scrubId);
			this.refuseUnknownDestruction(deleted ? withoutPackages(destruction) : destruction, "scrub reserve: ", {
				scrub: { action: "reserve", target: fullName }
			});
		}
		const tokenHash = hashToken(token);

		const claimed = await this.store.run(() => {
			let state = this.mustRead();
			state = this.lapse(state);
			const now = this.effectiveNow(state);
			// notBefore compares a code's step against the FLOOR-derived createdAt; when the
			// real clock is behind the floor, every code generated now could never pass, so
			// refuse instead of selling a reservation whose codes can't work (design #291 review).
			this.checkClock(state);
			this.checkSlotFree(state, caller);
			// The live-grant hold, against the section's own state.
			if (!continuation && identity) this.checkGrantHolds(state, "open", identity.id, scrubId, { action: "reserve" });
			// One unfinished chain per repo (design #291 §3): a first open needs a repo with
			// none; a continuation resolves exactly its own chain, under its own scrub id.
			// The chain resolves by the live id, or — when the repo is gone (a continuation
			// after the delete) — by the recorded name alone.
			const found = identity ? this.findChains(state, fullName, identity.id) : this.findChains(state, fullName, -1);
			let chain: ChainRecord | undefined;
			if (continuation) {
				const mine = found.filter((f) => f.scrubId === scrubId);
				const mineEntry = mine[0];
				if (!mineEntry)
					throw new ScrubRefusal(
						found.length === 0
							? "no unfinished chain of this scrub — a continuation names an existing chain"
							: `the unfinished chain at ${found[0]?.chain.oldName} belongs to scrub ${found[0]?.scrubId}, not to the one in "scrubId"`,
						{ scrub: { action: "reserve", target: identity?.fullName } }
					);
				// One unfinished chain per repo (design §3, N10) makes this unreachable; a
				// second one would make the continuation's target ambiguous — refuse, never
				// pick silently.
				if (mine.length > 1)
					throw new ScrubRefusal(`${mine.length} unfinished chains of scrub ${scrubId} at ${fullName} — refusing fail closed`, {
						scrub: { action: "reserve", target: fullName }
					});
				chain = mineEntry.chain;
				if (chain.agent !== caller.user)
					throw new ScrubRefusal(`the chain at ${fullName} belongs to agent ${chain.agent}, not ${caller.user}`, {
						scrub: { action: "reserve", target: fullName }
					});
				// PC (design #291 §4c): a halted chain reserves nothing — any kind, continuations
				// included; the recovery is root's resume, never a new reservation.
				if (stopOf("halted", "open reserve")(chain))
					throw new ScrubRefusal(`the chain is halted: ${this.haltReason(chain)} — nothing was reserved.`, {
						scrub: { action: "reserve", scrubId, chain: chain.oldName, target: fullName }
					});
				if (!this.liveIsChains(chain, identity))
					throw new ScrubRefusal(
						`the repo at ${fullName} (id ${identity?.id}) is neither the chain's old id (${chain.oldId}) nor its new id. Nothing was reserved.`,
						{ scrub: { action: "reserve", scrubId, chain: chain.oldName, target: fullName } }
					);
			} else if (stopOf("hasChain", "open reserve")(found[0]?.chain)) {
				const clash = found[0];
				// PC (design #291 §4c): the refusal names a halt when there is one.
				if (clash && stopOf("halted", "open reserve")(clash.chain))
					throw new ScrubRefusal(
						`${fullName} already has an unfinished scrub chain (scrub ${clash.scrubId}) and it is halted: ${this.haltReason(clash.chain)} — nothing was reserved.`,
						{ scrub: { action: "reserve", target: fullName } }
					);
				const pcWindow = clash ? createUnprovenWindow(clash.chain) : false;
				throw new ScrubRefusal(
					`${fullName}${identity ? ` (id ${identity.id})` : ""} already has an unfinished scrub chain (scrub ${clash?.scrubId}, phase ${clash?.chain.phase})${pcWindow ? " — its create is attempted and not proven yet (PC): only a continuation of that chain may open, and its session may run only the repo_create retry" : ""} — one unfinished chain per repo. Nothing was reserved.`,
					{ scrub: { action: "reserve", target: fullName } }
				);
			}
			// Only a first open: a further session deletes nothing, and the delete's reserve judges the stops.
			const stopped =
				identity && !continuation && stopOf("repoKind", "open reserve")(identity, { set: destruction, step: "open", accepted });
			if (stopped) throw new ScrubRefusal(`${stopped} Nothing was reserved.`, { scrub: { action: "reserve", target: fullName } });
			const existing = state.scrubs[scrubId];
			if (existing && existing.tokenHash !== tokenHash)
				throw new ScrubRefusal(`scrub ${scrubId} already exists with a different scrub token`, {
					scrub: { action: "reserve", target: fullName }
				});
			// One token = one scrub (should-fix 6): a NEW scrubId cannot register on a token
			// an existing scrub already holds.
			if (!existing) {
				const clash = stopOf("keyTaken", "open reserve")(state.scrubs, tokenHash);
				if (clash) throw new ScrubRefusal(clash, { scrub: { action: "reserve", target: fullName } });
			}
			// A continuation does not compete with its own chain: the chain's live sessions are
			// superseded by it, so they do not count against the share it inherits (round-2
			// item 9's floor would otherwise refuse every crash recovery). The exclusion is
			// by scrub id plus chain id (round-3 item 3): a second cycle's chain at the same
			// repo never inherits it.
			const live = liveShares(
				state,
				now,
				this.limits.hourlyWriteCap,
				continuation && chain ? { scrubId, chainOldId: chain.oldId } : undefined
			);
			// The session's own floor (round-3 item 8, round-4 L7): the smallest share whose
			// length formula still fits maxSeconds — the share-dependent term inverted with
			// the FIXED waits and the MARGIN included. A session with no declared writes
			// needs no share; a plan whose pacing or fixed waits alone exceed the budget
			// fits no share at all.
			const notices = noticesToMake(chain, destruction?.pullRequests);
			const unbudgeted = lockWrites(chain);
			const budgetSum = plannedWrites(budgets, notices) + unbudgeted;
			const fixedWaits =
				remainingReservations(chain, sizingLive) * (this.limits.cooldownSeconds + this.limits.reservationSeconds + 30) +
				this.limits.onboardingAllowanceSeconds;
			const budgetSeconds = this.limits.maxSeconds / (1 + this.limits.marginPercent / 100) - fixedWaits;
			const minShare =
				budgetSum === 0
					? 0
					: budgetSeconds <= 0 || budgetSum * this.limits.pacingSeconds > budgetSeconds
						? Number.POSITIVE_INFINITY
						: Math.ceil((budgetSum * 3600) / budgetSeconds);
			const share = globalShare(this.limits.hourlyWriteCap, live, minShare);
			if (share === undefined)
				throw new ScrubRefusal(
					Number.isFinite(minShare)
						? `the broker's hourly write cap cannot give this session its ${minShare}/h floor (the cap minus the ${live.length} live session(s)' shares is ${this.limits.hourlyWriteCap - live.reduce((a, b) => a + b, 0)}/h) — wait for one to expire, shrink the plan, or have root raise the cap`
						: "the chain's remaining reservations and the margin already exceed maxSeconds — no share can fit; finish or retire a chain, or have root raise maxSeconds",
					{ scrub: { action: "reserve" } }
				);
			const length = sessionLengthSeconds(budgets, remainingReservations(chain, sizingLive), share, this.limits, notices, unbudgeted);
			const createdAt = nextStepBoundary(now);
			const connection = caller.connection;
			if (!connection)
				throw new ScrubRefusal("reserve runs on the caller's own connection — it is not connected", { scrub: { action: "reserve" } });
			const stands =
				continuation && chain ? this.furtherFor(state, chain, { scrubId, budgets, identity, now, may: opening.may }) : undefined;
			// A further session has no list: what it loses is said with the rest.
			const further = stands && { ...stands, rest: [...stands.rest, ...lostWith(opening.named)] };
			const reservation: ScrubReservation = {
				id: randomBytes(6).toString("hex"),
				kind: "open",
				owner,
				repo,
				// The recorded id: the live repo's before the delete, the chain's own after.
				repoId: chain ? chain.oldId : (identity?.id ?? 0),
				agent: caller.user,
				connectionId: connection,
				session,
				tokenHash,
				createdAt: iso(createdAt),
				expiresAt: iso(createdAt + this.limits.reservationSeconds * 1000),
				scrubId,
				budgets,
				sessionLengthSeconds: length,
				continuation,
				globalShare: share,
				destructionSet: destruction,
				...(identity?.private === undefined || further?.silent ? {} : { private: true }),
				...(opening.named.length > 0 ? { unread: opening.named } : {}),
				said: saidOf({ open: { identity, stands: further?.stands, silent: further?.silent ?? false } })
			};
			// A further session's text says where the scrub stands: it has no list and names no packages.
			const list =
				continuation || !identity
					? undefined
					: this.fitList(
							identity.fullName,
							{ ...listSources(destruction, identity.private), lost: lostWith(opening.named) },
							"open",
							undefined,
							{
								scrub: { action: "reserve", target: fullName }
							}
						);
			this.store.write({ ...state, reservation });
			const audit: ScrubAudit = {
				action: "reserve",
				scrubId,
				...(chain ? { chain: chain.oldName } : {}),
				session,
				target: `${fullName}${identity ? ` (id ${identity.id})` : ""}`
			};
			return { reservation, createdAt, identity, chain, audit, further, list };
		});

		// The mutex is released: the wait runs outside it, so other sessions' ops never stall.
		await this.sleep(Math.max(0, claimed.createdAt - this.now()));
		return {
			result: reserveResult({
				reservation: claimed.reservation,
				// A continuation after the delete has no live identity: the chain's recorded
				// name and id are the user's view (the design's resolution rule).
				identity: claimed.identity ?? { id: claimed.chain?.oldId ?? 0, fullName: claimed.chain?.oldName ?? "" },
				may: opening.may,
				budgets,
				chainPhase: claimed.chain?.phase,
				recorded: [recordedFor("open", claimed.chain)],
				...claimed.list,
				further:
					claimed.further && claimed.chain
						? { ...claimed.further, oldId: claimed.chain.oldId, phase: advance(claimed.chain).phase }
						: undefined
			}),
			audit: claimed.audit
		};
	}

	/** A read the reserve needs: when it throws (a failed request, or an answer the reader
	 * refused to vouch for) the reserve is refused with the reason and nothing is reserved. */
	private async readOrRefuse<T>(
		what: string,
		context: { scrub: ScrubAudit },
		read: () => Promise<T>,
		prefix = "scrub reserve: ",
		stage: Stage = "reserve"
	): Promise<T> {
		const got = await readNow(read);
		if ("read" in got) return got.read;
		if (got.cause instanceof ScrubRefusal) throw got.cause;
		throw new ScrubRefusal(`${prefix}${what} could not be read (${got.text}). ${whenUnread(stage)}`, context);
	}

	/** What a reserve has the packages reader look up beside the repo's own name: what the chain's open recorded. */
	private packageLook(lists: PackageLook["lists"], repos: number, chain: ChainRecord | undefined, files: boolean): PackageLook {
		return { repos, files, names: recordedNames(chain?.destructionSet?.linked), lists };
	}

	/** The one limit on an approval's text, asked before anything is reserved. */
	private refuseTooLong(
		blocks: Blocks[],
		sets: ReadonlyArray<DestructionSet>,
		way: { batch: boolean; chain?: ChainRecord | undefined },
		context: { scrub: ScrubAudit }
	): void {
		try {
			blockLines(blocks, packagesTexts(sets, way));
		} catch (err) {
			const why = errMessage(err);
			if (way.batch) throw new ScrubRefusal(`${why} Split the batch.`, context);
			if (!way.chain) throw new ScrubRefusal(why, context);
			const on = retakeWay(way.chain, ". Remove entries, take ", " and reserve again, or run abort");
			throw new ScrubRefusal(`${why}${on.slice(1)}.`, context);
		}
	}

	/** A list with the names that come back, or else with their number; refused when that is still too long. */
	private shortEnough<T extends { under: Blocks[] }>(
		build: (counted: boolean) => T,
		sets: ReadonlyArray<DestructionSet>,
		way: { batch: boolean; chain?: ChainRecord | undefined },
		context: { scrub: ScrubAudit }
	): T & { counted: boolean } {
		const full = build(false);
		try {
			blockLines(full.under, packagesTexts(sets, way));
			return { ...full, counted: false };
		} catch {
			const short = build(true);
			this.refuseTooLong(short.under, sets, way, context);
			return { ...short, counted: true };
		}
	}

	/** One repo's list, for its open or its delete. */
	private fitList(
		repo: string,
		sources: Sources,
		step: "open" | "delete",
		chain: ChainRecord | undefined,
		context: { scrub: ScrubAudit }
	): { blocks: Blocks[]; comesBack?: unknown } {
		const list = this.shortEnough(
			(counted) => ({ under: [listBlocks(repo, sources, { step, counted })] }),
			sources.set ? [sources.set] : [],
			{ batch: false, chain },
			context
		);
		return { blocks: list.under, ...(list.counted ? { comesBack: comesBack(sources) } : {}) };
	}

	/** Whether this scrub's chain at the repo has its delete confirmed: no package is left to lose then. */
	private deleteConfirmed(state: ScrubState, fullName: string, repoId: number, scrubId: string): boolean {
		return this.findChains(state, fullName, repoId).some((f) => f.scrubId === scrubId && f.chain.delete.confirmed !== null);
	}

	/** A destruction set with an unknown field is never reserved: the user's code acknowledges
	 * what the broker read, and every later use of the code would be refused for it. */
	private refuseUnknownDestruction(set: DestructionSet, prefix: string, context: { scrub: ScrubAudit }): void {
		const unknownText = unknownDestructionText(set);
		if (unknownText)
			throw new ScrubRefusal(
				`${prefix}the destruction read ${unknownText}. The user's code acknowledges what the broker read, so nothing is reserved until it reads.`,
				context
			);
	}

	/**
	 * A consuming reserve (design #291 §3b): kind `delete` or `npm_ack`. The arguments
	 * resolve the chain — by the live repo before the delete — and every check is the
	 * user's view: the live id must be the chain's old id and the phase moved-out (H6), so
	 * a doomed reservation never appears in the transcript. npm_ack checks the registry at
	 * reserve (§6): a list that leaves out a provenance-attested package is refused. The
	 * crash path: a delete recorded as attempted whose repo is gone confirms the delete
	 * (the recovery) instead of reserving.
	 */
	private async reserveConsuming(
		kind: "delete" | "npm_ack",
		rawArgs: Record<string, unknown>,
		caller: Caller,
		held: Array<() => void>
	): Promise<ScrubCallOutcome> {
		const word = rawArgs.pulls;
		const owner = str(rawArgs.owner);
		const repo = str(rawArgs.repo);
		const session = str(rawArgs.session);
		const token = str(rawArgs.scrubToken);
		if (!owner || !repo || !session || !token)
			throw new ScrubRefusal(`scrub reserve kind "${kind}" needs non-empty "owner", "repo", "session" and "scrubToken"`, {
				scrub: { action: "reserve" }
			});
		if (!this.github)
			throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker; nothing can be reserved", {
				scrub: { action: "reserve" }
			});
		if (!caller.connection)
			throw new ScrubRefusal("scrub reserve needs a broker connection id — the reservation is bound to the connection that made it", {
				scrub: { action: "reserve" }
			});
		const accepted = acceptsTags(rawArgs.accept);
		const unread = namedUnread(rawArgs.unread);
		let settled: SettingsAsked = { lines: {}, named: [] };
		const github = this.github;
		const fullName = `${owner}/${repo}`;
		this.checkInFlightAt(fullName, { action: "reserve", target: fullName });
		// The slot state, checked before the reads too.
		this.checkSlotFree(this.mustRead(), caller);
		// The chain: the scrub resolves by TOKEN HASH, and the chain by name OR by the id
		// sitting at the requested name — a renamed repo keeps its id, so a reserve under
		// the new name still finds the chain and runs the coverage proof (round-12 item 1).
		// The crash path still runs before the identity checks: a gone repo with an
		// attempted delete is the recovery, not a typo (design #291 §5, N9).
		const pre = this.mustRead();
		const scrub = Object.values(pre.scrubs).find((s) => s.tokenHash === hashToken(token));
		if (!scrub)
			throw new ScrubRefusal(`no scrub with this scrub token — a ${kind} reserve names an existing scrub's chain. Nothing was reserved.`, {
				scrub: { action: "reserve" }
			});
		// PC (design #291 §4c): a halted chain reserves nothing — any kind. The check runs
		// BEFORE the identity read (round-13 item 8): a 5xx on a halted chain must give the
		// halt refusal, not a raw error.
		const byName = this.findUnfinishedChain(scrub.chains, (c) => c.oldName.toLowerCase() === fullName.toLowerCase());
		if (byName && stopOf("halted", "reserve")(byName))
			throw new ScrubRefusal(`the chain is halted: ${this.haltReason(byName)} — nothing was reserved.`, {
				scrub: { action: "reserve", scrubId: scrub.scrubId, chain: byName.oldName, target: fullName }
			});
		const hold = (chain: ChainRecord): void => {
			held.push(
				this.enterInFlight(chain.oldId, "reserve", chain.oldName, {
					action: "reserve",
					chain: chain.oldName,
					target: fullName
				})
			);
			// Root may have saved another key before the mark was there.
			const current = this.mustRead().scrubs[scrub.scrubId];
			if (current && current.tokenHash !== scrub.tokenHash)
				throw new ScrubRefusal("the scrub was handed over to another key while this call ran. Nothing was reserved.", {
					scrub: { action: "reserve", scrubId: scrub.scrubId, target: fullName }
				});
		};
		if (byName) hold(byName);
		// The one identity read the reserve needs: the chain resolution (a renamed repo
		// keeps its id, so a reserve under the new name still finds the chain — round-12
		// item 1), the crash path's still-there check, and the coverage proof's owner type
		// (item 7) all read the same repo at the same name.
		const identity = await github.identity(fullName);
		// ONE predicate resolves the chain everywhere (round-13 item 2): the coverage proof
		// and the reservation must land on the SAME chain — preferring the name here while
		// the claim below takes the first id-or-name match let a reserve land on a chain
		// whose coverage proof never ran.
		// Read again: an action that ran while GitHub answered has saved its result.
		const fresh = this.mustRead().scrubs[scrub.scrubId]?.chains ?? [];
		const chainByName = this.findUnfinishedChain(fresh, isChainOf(identity?.id, fullName));
		if (chainByName && chainByName.oldId !== byName?.oldId) hold(chainByName);
		// A chain found only by id can also be halted (round-13 item 8).
		if (chainByName && chainByName !== byName && stopOf("halted", "reserve")(chainByName))
			throw new ScrubRefusal(`the chain is halted: ${this.haltReason(chainByName)} — nothing was reserved.`, {
				scrub: { action: "reserve", scrubId: scrub.scrubId, chain: chainByName.oldName, target: fullName }
			});
		if (chainByName && stopOf("gone", "reserve")(identity)) {
			const earlier = stopOf("goneByDelete", "reserve")(chainByName, this.now());
			if (earlier)
				throw new ScrubRefusal(`${earlier} Nothing was reserved.`, {
					scrub: { action: "reserve", scrubId: scrub.scrubId, chain: chainByName.oldName, target: fullName }
				});
		}
		// Round-DC (the coverage proof): the delete reserve requires the old id to appear
		// in a complete owner list — this proves the token and this list path see this
		// exact repo, so a later "absent" from the same list means something. It applies
		// only to a pre-delete reserve: a chain with an attempted delete is the crash
		// path, where the repo is already gone and the crash read's own list check governs.
		if (kind === "delete" && chainByName && chainByName.delete.attempted === null) {
			// Item 7: the owner's type comes from the identity read (reusing the rename
			// case's read when it happened) and is recorded on the chain for every later
			// list read — including the crash reads after the repo is gone.
			// Round-16 item 2, round-17 must-fix 2: the recorded name must be well-formed
			// owner/repo. At this site a wrong-owner walk reads absent and the proof REFUSES
			// (it can never confirm a delete here), so the check is defence in depth.
			if (!/^[^/]+\/[^/]+$/.test(chainByName.oldName))
				throw new ScrubRefusal(
					`the chain's recorded name is not owner/repo (${chainByName.oldName}) — the coverage proof refuses. Nothing was reserved.`,
					{ scrub: { action: "reserve", scrubId: scrub.scrubId, chain: chainByName.oldName, target: fullName } }
				);
			const oldOwner = chainByName.oldName.split("/")[0];
			if (!oldOwner)
				throw new ScrubRefusal(`the chain's recorded name is not owner/repo (${chainByName.oldName}). Nothing was reserved.`, {
					scrub: { action: "reserve", scrubId: scrub.scrubId, chain: chainByName.oldName, target: fullName }
				});
			const coverage = await ownerList(this.gh, { owner: oldOwner, id: chainByName.oldId, ownerType: identity?.ownerType });
			if (stopOf("unshown", "reserve")(coverage))
				throw new ScrubRefusal(
					coverage.capHit
						? `the owner has more than 1000 repos — too many to prove coverage for the old id (${chainByName.oldId}); the list cannot be shown complete. Nothing was reserved.`
						: `the old id (${chainByName.oldId}) is not visible in a complete owner list — the token can't see the repo, or the list failed. Nothing was reserved.`,
					{ scrub: { action: "reserve", scrubId: scrub.scrubId, chain: chainByName.oldName, target: fullName } }
				);
			if (identity?.ownerType && chainByName.ownerType === undefined) {
				const chainFound = chainByName;
				await this.store.run(() => {
					const state = this.mustRead();
					const scrub2 = state.scrubs[scrub.scrubId];
					if (!scrub2) return;
					const chain2 = this.startedChain(state, { scrub, chain: chainFound })?.chain;
					if (chain2 && chain2.ownerType === undefined) this.writeChain(state, scrub.scrubId, { ...chain2, ownerType: identity.ownerType });
				});
			}
		}
		if (chainByName && chainByName.delete.attempted !== null && chainByName.delete.confirmed === null) {
			// The crash path (design #291 §5, N9): the repo is looked up by the recorded
			// NAME and the id compared — a squatter at the old name has a different id, and
			// a rename follows the old name's redirect with the same id. Gone, either way,
			// confirms the delete; still ours allows the one retry (round-3 item 4).
			const stillThere = identity;
			if (stillThere && stillThere.id !== chainByName.oldId)
				// M-E (round 4): a different id at the name is NOT a confirmed delete — the old
				// repo may have been renamed and the name taken. The record stays attempted;
				// the recovery is a human's call: remove the repo at the name, or retire.
				throw new ScrubRefusal(
					`a different repo (id ${stillThere.id}) sits at ${fullName} — the delete's outcome is not settled; the record stays attempted. Remove the repo at the name, or retire the chain. Nothing was reserved.`,
					{ scrub: { action: "reserve", scrubId: scrub.scrubId, chain: chainByName.oldName, target: fullName } }
				);
			if (!stillThere) {
				// Round-DC: the name 404s, but the NAME is not proof — the original may have
				// been renamed and a squatter removed. The confirm needs the old id ABSENT
				// from the owner's complete repo list.
				const where = await whereIs(
					this.gh,
					{ owner, id: chainByName.oldId, name: chainByName.oldName, ownerType: chainByName.ownerType },
					{ name: "free" }
				);
				const retrySpent = (chainByName.delete.retries ?? 0) >= 1;
				const listed = where.list;
				if (where.is !== "gone")
					throw new ScrubRefusal(
						`${this.unconfirmedDeleteWhy(
							listed.present,
							listed.complete,
							listed.capHit,
							listed.currentFullName,
							retrySpent,
							chainByName.oldName,
							`the repo with id ${chainByName.oldId} under ${owner}`
						)} — before treating a delete confirmed after a crash as final, check the original wasn't transferred. Nothing was reserved.`,
						{ scrub: { action: "reserve", scrubId: scrub.scrubId, chain: chainByName.oldName, target: fullName } }
					);
				await this.savingAnswer("", (state) => {
					const scrub2 = state.scrubs[scrub.scrubId];
					if (!scrub2)
						throw new ScrubRefusal("the scrub's record vanished while the section ran — refusing fail closed", {
							scrub: { action: "reserve" }
						});
					const chain2 = this.startedChain(state, { scrub, chain: chainByName })?.chain;
					if (!chain2)
						throw new ScrubRefusal(`the chain at ${fullName} vanished while the reserve ran. Nothing was reserved.`, {
							scrub: { action: "reserve", target: fullName }
						});
					if (!awaitsConfirm(chain2)) return;
					this.writeChain(state, scrub.scrubId, confirmDelete(chain2, this.now(), false));
				});
				throw new ScrubRefusal(
					"the delete landed while its record was still attempted — the crash recovery confirmed it (the old id is absent from the owner's complete repo list); before treating this as final, check the original wasn't transferred. The next step is repo_create. Nothing was reserved.",
					{ scrub: { action: "reserve", scrubId: scrub.scrubId, chain: chainByName.oldName, target: fullName } }
				);
			}
			// A 200: the ONE retry (design #291 §5). A second retry needs root — the delete
			// record's retries counter gates it, bumped durably in the section below.
			if ((chainByName.delete.retries ?? 0) >= 1)
				throw new ScrubRefusal(
					"the delete was already retried once with the repo still there — one retry is allowed; the recovery now needs root. Nothing was reserved.",
					{ scrub: { action: "reserve", scrubId: scrub.scrubId, chain: chainByName.oldName, target: fullName } }
				);
		}
		if (stopOf("gone", "reserve")(identity)) {
			const { shown, held: name } = this.repoRef(this.mustRead(), fullName);
			throw new ScrubRefusal(
				`scrub reserve: no repo at ${shown} (or the scrub credential cannot see it). The reservation arguments are the user's view — check the name. Nothing was reserved.`,
				{ scrub: { action: "reserve", target: name } }
			);
		}
		if (stopOf("renamed", "reserve")(identity, fullName))
			throw new ScrubRefusal(
				`scrub reserve: the name given by "owner" and "repo" redirects to ${identity.fullName} — a rename. Reserve the canonical name. Nothing was reserved.`,
				{
					scrub: { action: "reserve", target: identity.fullName }
				}
			);
		const ids = this.repoIds();
		if (!ids)
			throw new ScrubRefusal("the repo ids are not resolved (the id gate passed, but the closure raced) — refusing fail closed", {
				scrub: { action: "reserve" }
			});
		if (stopOf("protected", "reserve")(identity.id, ids))
			throw new ScrubRefusal(
				`scrub reserve: ${fullName} (id ${identity.id}) is the holding repo or a protected repo — it is never scrubbed. Nothing was reserved.`,
				{
					scrub: { action: "reserve", target: `${fullName} (id ${identity.id})` }
				}
			);
		let chain = this.findUnfinishedChain(fresh, isChainOf(identity.id, fullName));
		if (stopOf("noChain", "reserve")(chain))
			throw new ScrubRefusal(
				`no chain of this scrub at ${fullName} — the chain must exist and be in the moved-out phase. Nothing was reserved.`,
				{
					scrub: { action: "reserve", target: fullName }
				}
			);
		const context: ScrubAudit = {
			action: "reserve",
			scrubId: scrub.scrubId,
			chain: chain.oldName,
			target: `${fullName} (id ${identity.id})`
		};
		// H6: the live id must be the chain's old id — a delete or ack naming the recreated
		// repo is refused. In a live PC window the repo at the name is usually our own
		// unproven create (the POST landed, the record did not), so this is THE refusal a
		// consuming reserve meets there — it carries the window note (round-5 X6).
		if (stopOf("otherId", "reserve")(identity.id, chain))
			throw new ScrubRefusal(
				`the live repo at ${fullName} is id ${identity.id}, not the chain's old id ${chain.oldId} — a ${kind} reserve names the chain's own repo${createUnprovenWindow(chain) ? "; while the create is unproven (PC), only a continuation's open reserve and its repo_create retry are allowed" : ""}. Nothing was reserved.`,
				{ scrub: context }
			);
		if (stopOf("confirmed", "reserve")(chain))
			throw new ScrubRefusal(
				`the chain at ${fullName} is already deleted (confirmed) — the next step is repo_create, not another reserve${createUnprovenWindow(chain) ? "; while the create is unproven (PC), only a continuation's open reserve and its repo_create retry are allowed" : ""}`,
				{ scrub: context }
			);
		const runs = kind === "delete" ? "repo_delete" : "npm_ack";
		if (stopOf("phase", "reserve")(chain, runs))
			throw new ScrubRefusal(`a ${kind} reserve runs in the moved-out phase (the chain is ${chain.phase}). Nothing was reserved.`, {
				scrub: context
			});
		this.refuseClosedSession(chain, context, "Nothing was reserved.");
		if (kind === "delete") {
			// An open move means an issue may be in holding with no record of it, or on its way back: a delete would
			// strand it, or take it with the repo.
			const looked = await this.lookBeforeDelete(
				"reserve",
				{ scrub, chain },
				context,
				"Nothing was reserved.",
				stopOf("moveOpen", "reserve")
			);
			if (looked.waits !== undefined) throw new ScrubRefusal(looked.waits, { scrub: context });
			chain = looked.chain;
			if (stopOf("oldSnapshot", "reserve")(chain)) throw new ScrubRefusal(oldSnapshotText(fullName), { scrub: context });
			this.refuseUnread(chain, stopOf("noSnapshot", "reserve"), fullName, "", context);
		}
		// npm_ack: the packages argument and the registry check (design #291 §6).
		let packages: string[] = [];
		let ackLive: { provenance: boolean; packages: string[] } | undefined;
		if (kind === "npm_ack") {
			const raw = rawArgs.packages;
			if (!Array.isArray(raw) || raw.length === 0 || !raw.every((p) => typeof p === "string" && p.length > 0))
				throw new ScrubRefusal('scrub reserve kind "npm_ack" needs "packages": the non-empty package names the ack covers', {
					scrub: { action: "reserve", target: fullName }
				});
			packages = raw.filter((p): p is string => typeof p === "string"); // validated above
			const provenance = await this.readOrRefuse("the npm provenance", { scrub: { action: "reserve", target: fullName } }, () =>
				github.npmProvenance(fullName)
			);
			ackLive = provenance;
			// An ack that already names every package with provenance needs no new one; one that leaves a package
			// out is replaced by the new ack once its code is accepted.
			if (ackCovers(chain.npmAck, provenance))
				throw new ScrubRefusal(`the npm ack at ${fullName} is already recorded — nothing to ack. Nothing was reserved.`, {
					scrub: context
				});
			const leftOut = packagesLeftOut(packages, provenance);
			if (leftOut.length > 0)
				throw new ScrubRefusal(
					`the ack list leaves out ${leftOut.join(", ")}, which ${provenance.packages.length > 1 ? "have" : "has"} a provenance-attested version on the registry — ack every package with provenance. Nothing was reserved.`,
					{ scrub: { action: "reserve", target: fullName } }
				);
		}
		let provenance = false;
		let npmNote: string | undefined;
		let issueCount = 0;
		if (kind === "delete") {
			// The npm-provenance state and the live issue count, read by the broker (§5's
			// checks 3 and 5 consume them; the reserve result shows the count). Issues left
			// behind — open or closed — would be destroyed, so the reserve refuses until
			// they are moved out.
			const npmRead = await this.readOrRefuse("the npm provenance", { scrub: context }, () => github.npmProvenance(fullName));
			provenance = npmRead.provenance;
			npmNote = npmRead.note;
			issueCount = (await this.readOrRefuse("the repo's issues", { scrub: context }, () => github.allIssues(fullName))).count;
			if (stopOf("issues", "reserve")(issueCount))
				throw new ScrubRefusal(
					`the repo still has ${issueCount} issue(s) — transfer them out (issue_transfer_out) before the delete. Nothing was reserved.`,
					{ scrub: context }
				);
			// Holding must not have more issues than the scrub recorded: one may be a transfer that finished late.
			const recordedBefore = this.recordedInHolding(scrub);
			const holdingBefore = await this.readOrRefuse("the holding repo's issue count", { scrub: context }, () => github.holdingIssues());
			if (stopOf("extra", "reserve")(holdingBefore, recordedBefore))
				throw new ScrubRefusal(
					`${holdingExtraText(holdingBefore, recordedBefore, scrub, this.holdingName(), this.now())} Nothing was reserved.`,
					{ scrub: context }
				);
		}
		// The destruction set, read by the broker.
		let pulls: PullsWord | undefined;
		let destruction: DestructionSet;
		try {
			destruction = await github.destructionSet(
				fullName,
				identity.id,
				...(kind === "delete" ? [this.packageLook(new Map(), 1, chain, true)] : [])
			);
		} catch (err) {
			throw new ScrubRefusal(
				`scrub reserve: the destruction set could not be read (${errMessage(err)}) — the user's code acknowledges what the broker read, so nothing is reserved until it reads.`,
				{ scrub: { action: "reserve", target: fullName } }
			);
		}
		this.refuseUnknownDestruction(destruction, "scrub reserve: ", { scrub: { action: "reserve", target: fullName } });
		const stopped = kind === "delete" && stopOf("repoKind", "reserve")(identity, { set: destruction, step: "delete", chain, accepted });
		if (stopped) throw new ScrubRefusal(`${stopped} Nothing was reserved.`, { scrub: context });
		if (kind === "delete") {
			pulls = await this.pullsForReserve(github, chain, fullName, destruction, word, "", context);
			const ask = stopOf("settings", "reserve");
			settled = await this.settingsForReserve(github, chain, fullName, "", context, ask, unread, identity.private);
		}
		const tokenHash = hashToken(token);
		const claimed = await this.store.run(() => {
			let state = this.mustRead();
			state = this.lapse(state);
			const now = this.effectiveNow(state);
			// The real clock behind the floor: no code could ever pass notBefore.
			this.checkClock(state);
			this.checkSlotFree(state, caller);
			// The live-grant hold, against the section's own state.
			this.checkGrantHolds(state, kind, identity.id, scrub.scrubId, { action: "reserve" });
			const scrub2 = state.scrubs[scrub.scrubId];
			if (!scrub2)
				throw new ScrubRefusal("the scrub's record vanished while the section ran — refusing fail closed", {
					scrub: { action: "reserve" }
				});
			const chain2 = this.findUnfinishedChain(scrub2.chains, isChainOf(identity.id, fullName));
			if (stopOf("noChain", "reserve")(chain2) || stopOf("replaced", "reserve")(chain2, chain))
				throw new ScrubRefusal(`the chain at ${fullName} vanished while the reserve ran. Nothing was reserved.`, { scrub: context });
			if (stopOf("phase", "reserve")(chain2, runs))
				throw new ScrubRefusal(`the chain at ${fullName} is not in the moved-out phase anymore. Nothing was reserved.`, { scrub: context });
			// session_close takes no entry, so it can land while the reserve reads.
			this.refuseClosedSession(chain2, context, "Nothing was reserved.");
			if (kind === "npm_ack" && ackLive !== undefined && ackCovers(chain2.npmAck, ackLive))
				throw new ScrubRefusal(`the npm ack at ${fullName} is already recorded. Nothing was reserved.`, { scrub: context });
			const createdAt = nextStepBoundary(now);
			const connection = caller.connection;
			if (!connection) throw new ScrubRefusal("reserve runs on the caller's own connection — it is not connected", { scrub: context });
			const base = {
				id: randomBytes(6).toString("hex"),
				kind,
				owner,
				repo,
				repoId: identity.id,
				agent: caller.user,
				connectionId: connection,
				session,
				tokenHash,
				createdAt: iso(createdAt),
				expiresAt: iso(createdAt + this.limits.reservationSeconds * 1000),
				destructionSet: destruction
			};
			const reservation: ScrubReservation =
				kind === "delete"
					? {
							...base,
							kind: "delete",
							issueCount,
							npmProvenance: provenance,
							...(npmNote !== undefined ? { npm: { note: npmNote } } : {}),
							...(pulls ? { pulls } : {}),
							...(settled.named.length > 0 ? { unread: settled.named } : {}),
							said: this.reserveDeleteSaid({ provenance, note: npmNote }, pulls?.open ?? [], chain2, "", context)
						}
					: { ...base, kind: "npm_ack", packages };
			const refused = { scrub: { action: "reserve" as const, target: fullName } };
			let list: { blocks: Blocks[]; comesBack?: unknown } | undefined;
			if (kind === "delete") {
				const lost = this.switchLost(scrub.scrubId, chain2, destruction);
				const sources = { ...listSources(destruction, identity.private, chain2, settled.lines), lost };
				list = this.fitList(fullName, sources, "delete", chain2, refused);
			} else this.refuseTooLong([], [destruction], { batch: false }, refused);
			if (kind === "delete") this.queueTable(scrub.scrubId, chain2, destruction);
			// The Trusted Publisher check is human work (design §4c, Manual): the delete reserve is
			// where provenance is first known, so the manual line is saved with the reservation —
			// not only at the snapshot, whose npmProvenance field is only set by this very reserve.
			if (kind === "delete" && provenance) this.manualLine(scrub.scrubId, fullName, NPM_LINE, true);
			this.store.write({
				...state,
				reservation,
				scrubs: {
					...state.scrubs,
					[scrub.scrubId]: {
						...scrub2,
						// Round-6 H2: only the LIVE chain with this old id — a retired chain
						// sharing it (the retire-then-continue case) is history.
						chains: scrub2.chains.map((c) =>
							!chainOver(c) && c.oldId === identity.id
								? {
										...c,
										npmProvenance: kind === "delete" ? provenance : c.npmProvenance,
										delete: chain2.delete
									}
								: c
						)
					}
				}
			});
			const audit: ScrubAudit = { ...context, session, target: `${fullName} (id ${identity.id})` };
			const recorded = [recordedFor(kind, chain2)];
			return { reservation, createdAt, identity, audit, provenance, kind, chainName: fullName, recorded, list };
		});
		// Nothing more is saved, so the chain's entry is not kept for the wait.
		for (const release of held.splice(0)) release();
		await this.sleep(Math.max(0, claimed.createdAt - this.now()));
		return {
			result: reserveResult({
				reservation: claimed.reservation,
				identity: claimed.identity,
				waits: () => claimed.reservation.said?.waits,
				recorded: claimed.recorded,
				...claimed.list
			}),
			audit: claimed.audit
		};
	}

	/**
	 * The batched reserve (design #291 §3c): one SCRUB code approves one step type for a
	 * named list of repos. No OTP — the code comes at `batch_approve`. The whole batch is
	 * refused, and nothing recorded, if any item fails a reserve-time check; the checks
	 * run per item at reserve (the identity, the protections, the chains, the live grants
	 * and the pending reservation for the same step), and the reads (the destruction set,
	 * the npm-provenance state, the package list) are the broker's own. The session
	 * grammar applies to every reserve; the step-boundary wait, the slot and the cooldown
	 * are §3b unchanged.
	 */
	private async reserveBatch(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const step = str(rawArgs.step);
		if (step !== "open" && step !== "delete" && step !== "npm_ack")
			throw new ScrubRefusal(
				'scrub reserve kind "batch" needs a "step": "open", "delete" or "npm_ack" (a continuation open uses the per-step path)',
				{ scrub: { action: "reserve" } }
			);
		const session = str(rawArgs.session);
		const token = str(rawArgs.scrubToken);
		const scrubId = str(rawArgs.scrubId);
		if (!session || !token || !scrubId)
			throw new ScrubRefusal('scrub reserve kind "batch" needs non-empty "scrubId", "session" and "scrubToken"', {
				scrub: { action: "reserve" }
			});
		if (!this.github)
			throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker; nothing can be reserved", {
				scrub: { action: "reserve" }
			});
		if (!caller.connection)
			throw new ScrubRefusal("scrub reserve needs a broker connection id — the reservation is bound to the connection that made it", {
				scrub: { action: "reserve" }
			});
		const github = this.github;
		const rawItems = rawArgs.items;
		if (!Array.isArray(rawItems) || rawItems.length === 0)
			throw new ScrubRefusal('scrub reserve kind "batch" needs "items": a non-empty array of {owner, repo}', {
				scrub: { action: "reserve" }
			});
		if (rawItems.length > this.limits.batchMaxRepos)
			throw new ScrubRefusal(
				`the batch is over scrub.batchMaxRepos (${this.limits.batchMaxRepos}) — split the family into several batches. Nothing was reserved.`,
				{ scrub: { action: "reserve" } }
			);
		// The items: {owner, repo}, plus the step's own argument (budgets for open,
		// packages for npm_ack), validated per item.
		const parsed: Array<{
			owner: string;
			repo: string;
			accepted: boolean;
			budgets?: Record<string, number>;
			packages?: string[];
			pulls?: unknown;
			unread: string[];
		}> = [];
		for (const [i, raw] of rawItems.entries()) {
			const item = asRecord(raw);
			if (!item) throw new ScrubRefusal(`items[${i}] is not an object`, { scrub: { action: "reserve" } });
			const owner = str(item.owner);
			const repo = str(item.repo);
			if (!owner || !repo) throw new ScrubRefusal(`items[${i}] needs non-empty "owner" and "repo"`, { scrub: { action: "reserve" } });
			const entry: (typeof parsed)[number] = {
				owner,
				repo,
				accepted: acceptsTags(item.accept),
				pulls: item.pulls,
				unread: namedUnread(item.unread)
			};
			if (step === "open") {
				const budgets = this.parseBudgets(item.budgets ?? {});
				const sum = Object.values(budgets).reduce((a, b) => a + b, 0);
				if (sum > this.limits.maxOps)
					throw new ScrubRefusal(
						`items[${i}]'s budgets' sum is over scrub.maxOps (${this.limits.maxOps}) — the plan's counts plus headroom must fit`,
						{ scrub: { action: "reserve" } }
					);
				entry.budgets = budgets;
			}
			if (step === "npm_ack") {
				const rawPackages = item.packages;
				if (!Array.isArray(rawPackages) || rawPackages.length === 0 || !rawPackages.every((x) => typeof x === "string" && x.length > 0))
					throw new ScrubRefusal(`items[${i}] needs "packages": the non-empty package names the ack covers`, {
						scrub: { action: "reserve" }
					});
				entry.packages = rawPackages.filter((x): x is string => typeof x === "string");
			}
			parsed.push(entry);
		}
		for (const entry of parsed) {
			const target = `${entry.owner}/${entry.repo}`;
			this.checkInFlightAt(target, { action: "reserve", target });
		}
		// The slot state, checked before the reads too: a batch takes the single global
		// slot like any reservation (§3c).
		this.checkSlotFree(this.mustRead(), caller);
		const tokenHash = hashToken(token);
		// An existing scrubId must match this scrub token (the same token-hash check as
		// §3b); a NEW scrubId is registered at batch_approve, not here.
		const pre = this.mustRead();
		const preNow = this.effectiveNow(pre);
		const existingScrub = pre.scrubs[scrubId];
		if (existingScrub && existingScrub.tokenHash !== hashToken(token))
			throw new ScrubRefusal(`scrub ${scrubId} already exists with a different scrub token`, { scrub: { action: "reserve" } });
		// One token = one scrub (should-fix 6): a NEW scrubId cannot reserve on a token an
		// existing scrub already holds.
		if (!existingScrub) {
			const clash = stopOf("keyTaken", "batch reserve")(pre.scrubs, tokenHash);
			if (clash) throw new ScrubRefusal(clash, { scrub: { action: "reserve" } });
		}
		// Round-3 nit: a scrub with a PC-halted chain cannot approve a batch (the approve
		// refuses before the spend), so the reserve refuses too — a user is never shown a
		// batch they cannot approve.
		const [pcHalted] = (existingScrub?.chains ?? []).flatMap((chain) => {
			const halt = chainOver(chain) ? undefined : stopOf("pcHalt", "batch reserve")(chain);
			return halt ? [{ chain, halt }] : [];
		});
		if (pcHalted)
			throw new ScrubRefusal(
				`scrub ${scrubId} has a PC-halted chain at ${pcHalted.chain.oldName} (${pcHalted.halt.label}) — only the create's retry runs against a PC halt; resume it first. Nothing was reserved.`,
				{ scrub: { action: "reserve" } }
			);
		const ids = this.repoIds();
		if (!ids)
			throw new ScrubRefusal("the repo ids are not resolved (the id gate passed, but the closure raced) — refusing fail closed", {
				scrub: { action: "reserve" }
			});
		// The ready items in every scrub's live grants (§3c), by step, gathered once: an
		// item already ready in a live grant for this step is refused (the grant holds it).
		const readyKeys = new Set<string>();
		for (const grant of pre.grants)
			if (grantLive(grant, preNow)) for (const item of grant.items) if (item.status === "ready") readyKeys.add(`${grant.step}:${item.id}`);
		const pending = pre.reservation && Date.parse(pre.reservation.expiresAt) > preNow ? pre.reservation : undefined;
		const pendingHolds = (repoId: number): boolean =>
			pending !== undefined &&
			((pending.kind === step && pending.repoId === repoId) ||
				(pending.kind === "batch" && pending.step === step && pending.items.some((it) => it.id === repoId)));
		// The per-item checks and reads. Any failure refuses the WHOLE batch.
		const payloads: BatchItemPayload[] = [];
		/** Per item, what the call named as unread. */
		const settled: SettingsAsked[] = [];
		// By repo id, for the list.
		const isPrivate = new Map<number, boolean | undefined>();
		const notes: string[] = [];
		const seenIds = new Set<number>();
		// The owner-type recordings (M5), collected during the loop and written after it:
		// a later item's refusal must not leave an owner type behind on an otherwise
		// refused batch.
		const ownerTypes: Array<{ oldId: number; nonce: string; ownerType: "User" | "Organization" }> = [];
		// One read of each owner's package lists for the whole batch.
		const lists: PackageLook["lists"] = new Map();
		for (const [i, entry] of parsed.entries()) {
			const fullName = `${entry.owner}/${entry.repo}`;
			// The chain's recorded npm ack, judged against the registry once that is read below.
			let recordedAck: ChainRecord["npmAck"] = null;
			// The delete item's chain, for what its open recorded.
			let under: ChainRecord | undefined;
			const identity = await github.identity(fullName);
			if (stopOf("gone", "batch reserve")(identity))
				throw new ScrubRefusal(
					`item ${i + 1}: no repo at ${this.repoRef(pre, fullName).shown} (or the scrub credential cannot see it). The whole batch is refused — the code covers the list the user read. Nothing was reserved.`,
					{ scrub: { action: "reserve" } }
				);
			if (stopOf("renamed", "batch reserve")(identity, fullName))
				throw new ScrubRefusal(
					`item ${i + 1}: the name given by "owner" and "repo" redirects to ${identity.fullName} — a rename. The batch must name the canonical names. Nothing was reserved.`,
					{ scrub: { action: "reserve" } }
				);
			if (stopOf("protected", "batch reserve")(identity.id, ids))
				throw new ScrubRefusal(
					`item ${i + 1}: ${fullName} (id ${identity.id}) is the holding repo or a protected repo — it is never scrubbed. Nothing was reserved.`,
					{ scrub: { action: "reserve" } }
				);
			const wrongKind = step === "open" && stopOf("repoKind", "batch reserve")(identity);
			if (wrongKind) throw new ScrubRefusal(`item ${i + 1}: ${wrongKind} Nothing was reserved.`, { scrub: { action: "reserve" } });
			if (seenIds.has(identity.id))
				throw new ScrubRefusal(
					`item ${i + 1}: ${fullName} (id ${identity.id}) is already listed in this batch — duplicates are refused. Nothing was reserved.`,
					{ scrub: { action: "reserve" } }
				);
			seenIds.add(identity.id);
			if (readyKeys.has(`${step}:${identity.id}`))
				throw new ScrubRefusal(
					`item ${i + 1}: ${fullName} (id ${identity.id}) is a ready item in a live batch grant for this step — drop it from the grant first (batch_cancel). Nothing was reserved.`,
					{ scrub: { action: "reserve" } }
				);
			if (pendingHolds(identity.id))
				throw new ScrubRefusal(
					`item ${i + 1}: ${fullName} (id ${identity.id}) is in the pending reservation for this step. Nothing was reserved.`,
					{ scrub: { action: "reserve" } }
				);
			// The chains. An open item creates its chain at approve, so the repo must have
			// none; a delete/npm_ack item's chain (if any) must belong to this scrub and be
			// unhalted, unattempted on create and not past moved-out.
			const found = this.findChains(pre, fullName, identity.id);
			if (step === "open") {
				if (stopOf("hasChain", "batch reserve")(found[0]?.chain)) {
					const clash = found[0];
					throw new ScrubRefusal(
						`item ${i + 1}: ${fullName} already has an unfinished scrub chain (scrub ${clash?.scrubId}, phase ${clash?.chain.phase}) — one unfinished chain per repo. Nothing was reserved.`,
						{ scrub: { action: "reserve" } }
					);
				}
				// §3c: a first open (per-step or batch) for another scrub is refused while the
				// repo is a ready item in any live grant of a different scrub.
				const grant = stopOf("heldElsewhere", "batch reserve")(pre.grants, scrubId, identity.id, preNow);
				if (grant)
					throw new ScrubRefusal(
						`item ${i + 1}: ${fullName} (id ${identity.id}) is a ready item in a live grant of scrub ${grant.scrubId} — a first open for another scrub is refused while that grant holds it. Nothing was reserved.`,
						{ scrub: { action: "reserve" } }
					);
			} else {
				const others = found.filter((f) => f.scrubId !== scrubId);
				if (others.length > 0)
					throw new ScrubRefusal(
						`item ${i + 1}: the chain at ${fullName} belongs to scrub ${others[0]?.scrubId}, not ${existingScrub ? scrubId : 'the one in "scrubId"'} — every item belongs to one scrub. Nothing was reserved.`,
						{ scrub: { action: "reserve" } }
					);
				const chain = found.find((f) => f.scrubId === scrubId)?.chain;
				if (chain) {
					if (stopOf("halted", "batch reserve")(chain))
						throw new ScrubRefusal(`item ${i + 1}: the chain at ${fullName} is halted: ${this.haltReason(chain)} — nothing was reserved.`, {
							scrub: { action: "reserve", scrubId, chain: chain.oldName }
						});
					if (stopOf("createSent", "batch reserve")(chain))
						throw new ScrubRefusal(
							`item ${i + 1}: the chain at ${fullName} has an attempted create (PC) — the batch cannot cover it. Nothing was reserved.`,
							{ scrub: { action: "reserve", scrubId, chain: chain.oldName } }
						);
					// The design's "isn't past moved-out": open, snapshotted and moved-out may
					// batch; later phases may not.
					if (stopOf("pastMovedOut", "batch reserve")(chain))
						throw new ScrubRefusal(
							`item ${i + 1}: the chain at ${fullName} is in phase ${chain.phase}, past moved-out — the batch cannot cover it. Nothing was reserved.`,
							{ scrub: { action: "reserve", scrubId, chain: chain.oldName } }
						);
					// M4: a batch delete is never a crashed delete's retry — that recovery runs
					// through §3b, where the crash read and the one-retry gate live.
					if (stopOf("attempted", "batch reserve")(chain))
						throw new ScrubRefusal(
							`item ${i + 1}: the chain at ${fullName} has an attempted delete — a crashed delete's retry needs a §3b reservation, not a batch. Nothing was reserved.`,
							{ scrub: { action: "reserve", scrubId, chain: chain.oldName } }
						);
					if (step === "delete" && stopOf("oldSnapshot", "batch reserve")(chain))
						throw new ScrubRefusal(`item ${i + 1}: ${oldSnapshotText(fullName)}`, {
							scrub: { action: "reserve", scrubId, chain: chain.oldName }
						});
					// H6 (M5's id switch dropped the per-step backstop): the live repo at the
					// name must be the chain's old id — a delete+recreate at the name is not
					// this chain's repo, and a batch would delete the wrong repo.
					if (stopOf("otherId", "batch reserve")(identity.id, chain))
						throw new ScrubRefusal(
							`item ${i + 1}: the live repo at ${fullName} is id ${identity.id}, not the chain's old id ${chain.oldId} — a delete reserve names the chain's own repo. Nothing was reserved.`,
							{ scrub: { action: "reserve", scrubId, chain: chain.oldName } }
						);
					// Nit: an already-acked chain acks nothing — the reserve refuses before the
					// item can land in a grant and fail after the CAS.
					if (step === "npm_ack") recordedAck = chain.npmAck;
					under = chain;
				}
				// The DC coverage proof, per delete item (M5: whether or not a chain exists): a
				// delete reserve requires the id to appear in a complete owner list — this
				// proves the token and this list path see this exact repo, so a later "absent"
				// means something. The whole batch refuses when an item's list cannot show it —
				// every batch item runs the same per-item delete checks, no shortcut.
				if (step === "delete") {
					if (!/^[^/]+\/[^/]+$/.test(fullName))
						throw new ScrubRefusal(
							`item ${i + 1}: the repo name is not owner/repo (${fullName}) — the coverage proof refuses. Nothing was reserved.`,
							{ scrub: { action: "reserve" } }
						);
					// The shape test above proves a "/" separator exists, so the slice before
					// it is the non-empty owner — no narrowing needed.
					const proofOwner = fullName.slice(0, fullName.indexOf("/"));
					const coverage = await ownerList(this.gh, { owner: proofOwner, id: identity.id, ownerType: identity.ownerType });
					if (stopOf("unshown", "batch reserve")(coverage))
						throw new ScrubRefusal(
							coverage.capHit
								? `item ${i + 1}: the owner has more than 1000 repos — too many to prove coverage for the id (${identity.id}); the list cannot be shown complete. Nothing was reserved.`
								: `item ${i + 1}: the id (${identity.id}) is not visible in a complete owner list — the token can't see the repo, or the list failed. Nothing was reserved.`,
							{ scrub: { action: "reserve" } }
						);
					// The owner type is recorded onto an existing chain that lacks it, like the
					// single reserve does (M5) — COLLECTED here, written after the loop, so a
					// later item's refusal does not leave an owner type behind on an otherwise
					// refused batch.
					if (chain && identity.ownerType && chain.ownerType === undefined)
						ownerTypes.push({ oldId: chain.oldId, nonce: chain.nonce, ownerType: identity.ownerType });
					// After the coverage proof: an id no list shows is the first thing to hear.
					this.refuseUnread(chain, stopOf("noSnapshot", "batch reserve"), fullName, `item ${i + 1}: `, { action: "reserve" });
				}
			}
			// The reads (§3c): the destruction set for open and delete, the npm-provenance
			// state for delete, the §6 registry check for npm_ack.
			let destruction: DestructionSet | undefined;
			if (step === "open" || step === "delete") {
				try {
					const chain = step === "delete" ? found.find((f) => f.scrubId === scrubId)?.chain : undefined;
					destruction = await github.destructionSet(fullName, identity.id, this.packageLook(lists, parsed.length, chain, true));
				} catch (err) {
					throw new ScrubRefusal(
						`item ${i + 1}: the destruction set could not be read (${errMessage(err)}) — the user's code acknowledges what the broker read, so nothing is reserved until it reads.`,
						{ scrub: { action: "reserve" } }
					);
				}
				this.refuseUnknownDestruction(destruction, `item ${i + 1}: `, { scrub: { action: "reserve" } });
				const stopped = stopOf("repoKind", "batch reserve")(identity, { set: destruction, step, chain: under, accepted: entry.accepted });
				if (stopped) throw new ScrubRefusal(`item ${i + 1}: ${stopped} Nothing was reserved.`, { scrub: { action: "reserve" } });
			}
			const opening = step === "open" ? await this.openingPrivacy(identity, true, true, entry.unread, `item ${i + 1}: `) : undefined;
			notes[i] = publicNote(identity, opening ? opening.may : true);
			if (opening) settled[i] = { lines: {}, named: opening.named };
			let npmProvenance: boolean | undefined;
			let npmNote: string | undefined;
			const itemContext: { scrub: ScrubAudit } = { scrub: { action: "reserve" } };
			const itemPrefix = `item ${i + 1}: `;
			if (step === "delete") {
				const npmRead = await this.readOrRefuse("the npm provenance", itemContext, () => github.npmProvenance(fullName), itemPrefix);
				npmProvenance = npmRead.provenance;
				npmNote = npmRead.note;
			}
			let pulls: PullsWord | undefined;
			if (step === "delete" && destruction) {
				const chain = found.find((f) => f.scrubId === scrubId)?.chain;
				pulls = await this.pullsForReserve(github, chain, fullName, destruction, entry.pulls, itemPrefix, itemContext.scrub);
				const ask = stopOf("settings", "batch reserve");
				const { private: isPrivate } = identity;
				settled[i] = await this.settingsForReserve(github, chain, fullName, itemPrefix, itemContext.scrub, ask, entry.unread, isPrivate);
			}
			if (step === "npm_ack" && entry.packages) {
				const provenance = await this.readOrRefuse("the npm provenance", itemContext, () => github.npmProvenance(fullName), itemPrefix);
				// An ack that names every package with provenance acks nothing more; one that leaves a package out is renewed.
				if (ackCovers(recordedAck, provenance))
					throw new ScrubRefusal(`item ${i + 1}: the npm ack at ${fullName} is already recorded — nothing to ack. Nothing was reserved.`, {
						scrub: { action: "reserve", scrubId }
					});
				const leftOut = packagesLeftOut(entry.packages ?? [], provenance);
				if (leftOut.length > 0)
					throw new ScrubRefusal(
						`item ${i + 1}: the ack list leaves out ${leftOut.join(", ")}, which have a provenance-attested version on the registry — ack every package with provenance. Nothing was reserved.`,
						{ scrub: { action: "reserve" } }
					);
			}
			// The open items' session-length estimate: the share is recomputed at the draw;
			// the estimate uses the share this reserve would get now.
			let lengthEstimate: number | undefined;
			let shareEstimate: number | undefined;
			if (step === "open" && entry.budgets) {
				const live = liveShares(pre, preNow, this.limits.hourlyWriteCap);
				const share = globalShare(this.limits.hourlyWriteCap, live, 0);
				if (share === undefined)
					throw new ScrubRefusal(
						"the broker's hourly write cap cannot give the batch's open items a floor — wait for a live session to expire, or have root raise the cap. Nothing was reserved.",
						{ scrub: { action: "reserve" } }
					);
				shareEstimate = share;
				const notices = noticesToMake(undefined, destruction?.pullRequests);
				lengthEstimate = sessionLengthSeconds(entry.budgets, remainingReservations(undefined), share, this.limits, notices);
			}
			isPrivate.set(identity.id, identity.private);
			payloads.push({
				...(step === "open" ? { said: saidOf({ open: { identity } }) } : {}),
				...(step === "open" && identity.private !== undefined ? { private: true as const } : {}),
				...(settled[i]?.named.length ? { unread: settled[i].named } : {}),
				id: identity.id,
				name: identity.fullName,
				destructionSet: destruction ?? {
					forks: null,
					pullRequests: null,
					discussions: null,
					wiki: false,
					projects: null,
					releases: null,
					releaseAssets: null,
					packages: null,
					pages: false,
					actionsArtifacts: null,
					securityAdvisories: null,
					secrets: { repo: null, environment: null, dependabot: null, codespaces: null },
					deployKeys: null,
					stars: null,
					watchers: null
				},
				...(entry.budgets !== undefined ? { budgets: entry.budgets } : {}),
				...(lengthEstimate !== undefined ? { sessionLengthSeconds: lengthEstimate, globalShare: shareEstimate } : {}),
				...(npmProvenance !== undefined ? { npmProvenance } : {}),
				...(npmNote !== undefined ? { npm: { note: npmNote } } : {}),
				...(pulls ? { pulls } : {}),
				...(entry.packages !== undefined ? { packages: entry.packages } : {})
			});
		}
		const sets = step === "npm_ack" ? [] : payloads.map((p) => p.destructionSet);
		// The collected owner types, written after the loop: a later item's refusal there
		// must not leave them behind. What the save below refuses keeps them: they are GitHub's answer.
		if (ownerTypes.length > 0) {
			await this.store.run(() => {
				const state = this.mustRead();
				const scrub2 = state.scrubs[scrubId];
				if (!scrub2) return;
				const chains = scrub2.chains.map((c) => {
					if (chainOver(c)) return c;
					const found = ownerTypes.find((o) => o.oldId === c.oldId && o.nonce === c.nonce);
					return found && c.ownerType === undefined ? { ...c, ownerType: found.ownerType } : c;
				});
				this.store.write({ ...state, scrubs: { ...state.scrubs, [scrubId]: { ...scrub2, chains } } });
			});
		}
		const claimed = await this.store.run(() => {
			let state = this.mustRead();
			state = this.lapse(state);
			const now = this.effectiveNow(state);
			// notBefore compares a code's step against the FLOOR-derived createdAt (§3b).
			this.checkClock(state);
			this.checkSlotFree(state, caller);
			const scrub2 = state.scrubs[scrubId];
			if (scrub2 && scrub2.tokenHash !== tokenHash)
				throw new ScrubRefusal(`scrub ${scrubId} already exists with a different scrub token`, { scrub: { action: "reserve" } });
			// The live-grant and pending re-checks, against the section's own state: the
			// ground may have moved while the reads ran.
			const readyNow = new Set<string>();
			for (const grant of state.grants)
				if (grantLive(grant, now)) for (const item of grant.items) if (item.status === "ready") readyNow.add(`${grant.step}:${item.id}`);
			for (const [i, payload] of payloads.entries()) {
				if (readyNow.has(`${step}:${payload.id}`))
					throw new ScrubRefusal(
						`item ${i + 1}: ${payload.name} (id ${payload.id}) became a ready item in a live batch grant for this step while the batch read — nothing was reserved.`,
						{ scrub: { action: "reserve" } }
					);
				const pendingNow = state.reservation && Date.parse(state.reservation.expiresAt) > now ? state.reservation : undefined;
				if (
					pendingNow &&
					((pendingNow.kind === step && pendingNow.repoId === payload.id) ||
						(pendingNow.kind === "batch" && pendingNow.step === step && pendingNow.items.some((it) => it.id === payload.id)))
				)
					throw new ScrubRefusal(
						`item ${i + 1}: ${payload.name} (id ${payload.id}) is in the pending reservation for this step. Nothing was reserved.`,
						{ scrub: { action: "reserve" } }
					);
			}
			const createdAt = nextStepBoundary(now);
			const connection = caller.connection;
			if (!connection)
				throw new ScrubRefusal("reserve runs on the caller's own connection — it is not connected", { scrub: { action: "reserve" } });
			// owner/repo/repoId name the FIRST item for the pending reservation's display;
			// the batch's real list is `items` (§3c). payloads is non-empty (checked above).
			const first = payloads[0];
			if (!first)
				throw new ScrubRefusal("the batch's item list vanished while the section ran — refusing fail closed", {
					scrub: { action: "reserve" }
				});
			const chainOf = (p: BatchItemPayload) => this.findChains(state, p.name, p.id).find((f) => f.scrubId === scrubId)?.chain;
			const items =
				step !== "delete"
					? payloads
					: payloads.map((p, i) => ({
							...p,
							said: this.reserveDeleteSaid(
								{ provenance: p.npmProvenance === true, note: p.npm?.note },
								p.pulls?.open ?? [],
								chainOf(p),
								`item ${i + 1}: ${p.name}: `,
								{ action: "reserve" }
							)
						}));
			const reservation: ScrubReservation = {
				id: randomBytes(6).toString("hex"),
				kind: "batch",
				owner: first.name.split("/")[0] ?? "",
				repo: first.name.split("/")[1] ?? first.name,
				repoId: first.id,
				agent: caller.user,
				connectionId: connection,
				session,
				tokenHash,
				createdAt: iso(createdAt),
				expiresAt: iso(createdAt + this.limits.reservationSeconds * 1000),
				step,
				scrubId,
				items
			};
			let list: ReturnType<typeof batchList> | undefined;
			let back: Record<string, unknown> | undefined;
			const refused = { scrub: { action: "reserve" as const } };
			if (step !== "npm_ack") {
				const sources = payloads.map((p, i) => ({
					...listSources(p.destructionSet, isPrivate.get(p.id), step === "delete" ? chainOf(p) : undefined, settled[i]?.lines),
					...(step === "open" && settled[i]?.named.length ? { lost: lostWith(settled[i].named) } : {}),
					...(step === "delete" ? { lost: this.switchLost(scrubId, chainOf(p), p.destructionSet) } : {})
				}));
				const short = this.shortEnough((counted) => batchList(sources, { step, counted }), sets, { batch: true }, refused);
				if (short.counted) back = Object.fromEntries(payloads.map((p, i) => [p.name, comesBack(sources[i] ?? {})]));
				list = short;
			} else this.refuseTooLong([], sets, { batch: true }, refused);
			if (step === "delete")
				for (const p of payloads) {
					const chain = chainOf(p);
					if (chain) this.queueTable(scrubId, chain, p.destructionSet);
				}
			this.store.write({ ...state, reservation });
			const audit: ScrubAudit = {
				action: "reserve",
				scrubId,
				session,
				target: `batch ${step}, ${payloads.length} repos`
			};
			// From the state the reservation is saved against: a record written while the batch read is shown.
			const recorded = payloads.map((p) => recordedFor(step, chainOf(p)));
			// The draw's own test: without a live session it drops the item.
			const idle = payloads.filter((p) => {
				const chain = chainOf(p);
				return chain !== undefined && !this.startSessionLive(state, chain, chain.sessions.at(-1));
			});
			return { reservation, createdAt, audit, recorded, list, back, idle: idle.map((p) => p.name) };
		});
		// The mutex is released: the wait runs outside it (§3b).
		await this.sleep(Math.max(0, claimed.createdAt - this.now()));
		const result = reserveResult({
			reservation: claimed.reservation,
			identity: { id: claimed.reservation.repoId, fullName: claimed.reservation.owner + "/" + claimed.reservation.repo },
			grantSeconds: this.limits.batchGrantSeconds,
			waits: (id) => (claimed.reservation.kind === "batch" ? claimed.reservation.items.find((i) => i.id === id)?.said?.waits : undefined),
			notes,
			recorded: claimed.recorded,
			blocks: claimed.list?.under,
			common: claimed.list?.common,
			comesBack: claimed.back
		});
		if (claimed.idle.length > 0)
			result.detail.note = `no live session at ${claimed.idle.join(", ")}. After batch_approve, open a continuation session there before the draw: a draw without a live session drops the item and halts the chain`;
		return { result, audit: claimed.audit };
	}

	/**
	 * `batch_approve` (design #291 §3c): the consuming call for a batch reservation. It
	 * runs every §3b consume check (the pending reservation of kind batch, the same
	 * connection, session name and token, not expired), plus, for every item: the live
	 * repo at the name still has the recorded id, the destruction set hasn't grown, and
	 * its chain (if one exists) isn't halted and has no unproven create. Any item failing
	 * voids the WHOLE reservation (H2) — the code was for the whole list, so the broker
	 * never approves a quiet subset. On success the reservation is consumed (cooldown as
	 * usual) and a grant is created, in one durable write; a batch open registers a new
	 * scrubId here, with its token hash.
	 */
	private async batchApprove(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "batch_approve";
		const reservationId = str(rawArgs.reservationId);
		const sessionName = str(rawArgs.session);
		const token = str(rawArgs.scrubToken);
		const otp = rawArgs.otp;
		if (!reservationId || !sessionName || !token)
			throw new ScrubRefusal(
				'scrub batch_approve needs "reservationId", "session" (the exact name the reserve was made with) and "scrubToken"',
				{
					scrub: { action }
				}
			);
		if (!this.gate?.authorizeOnce) throw new ScrubRefusal("scrub's single-use gate is not wired on this broker", { scrub: { action } });
		if (!this.github) throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker", { scrub: { action } });
		const github = this.github;
		const tokenHash = hashToken(token);
		const pre = this.store.read();
		if (!pre.ok)
			throw new ScrubRefusal(unusableState(pre, "run"), {
				scrub: { action }
			});
		const r = pre.state.reservation;
		const preNow = this.effectiveNow(pre.state);
		const pendingContext: ScrubAudit = r
			? {
					action,
					...(r.kind === "batch" ? { scrubId: r.scrubId } : r.kind === "open" ? { scrubId: r.scrubId } : {}),
					session: r.session,
					target: r.kind === "batch" ? `batch ${r.step}, ${r.items.length} repos` : `${r.owner}/${r.repo}`
				}
			: { action };
		if (!r)
			throw new ScrubRefusal("no reservation is pending — reserve the batch first, and give one code for it", { scrub: pendingContext });
		if (r.id !== reservationId) throw new ScrubRefusal("no pending reservation with this id", { scrub: pendingContext });
		if (r.tokenHash !== tokenHash)
			throw new ScrubRefusal("the scrub token does not match the pending reservation", { scrub: pendingContext });
		const context: ScrubAudit = {
			action,
			...(r.kind === "batch" || r.kind === "open" ? { scrubId: r.scrubId } : {}),
			session: r.session,
			target: r.kind === "batch" ? `batch ${r.step}, ${r.items.length} repos` : `${r.owner}/${r.repo}`
		};
		const refuse: (message: string, otpAudit?: OtpAudit) => Promise<never> = (message, otpAudit) =>
			this.voidAndRefuse(r.id, message, context, otpAudit);
		if (r.spentAt !== undefined)
			return refuse("this reservation's code was already spent (an earlier open failed after the spend); reserve again");
		await this.refuseIfExpired(pre.state, r, context);
		if (r.kind !== "batch")
			return refuse(`reservation ${r.id} is a ${r.kind} reservation, not a batch one — a batch code never consumes a per-step reservation`);
		if (caller.user !== r.agent) return refuse(`the reservation belongs to agent ${r.agent}, not ${caller.user}`);
		if (!caller.connection || caller.connection !== r.connectionId)
			return refuse(
				"the reservation is bound to the connection that reserved it — a reconnect or another session cannot consume it; recover it with pending + cancel"
			);
		if (sessionName !== r.session)
			return refuse(`the session name does not match the reservation — the reserve was made for "${r.session}" (self-reported)`);
		// The per-item checks (§3c), every one before authorizeOnce: the live repo at the
		// name still has the recorded id, the destruction set hasn't grown, and the chain
		// (if one exists) isn't halted and has no unproven create.
		const ids = this.repoIds();
		if (!ids) return refuse("the repo ids are not resolved (the id gate passed, but the closure raced) — refusing fail closed");
		// Each owner's package lists are read once for the whole approve.
		const lists: PackageLook["lists"] = new Map();
		const saidAgain: Array<{ item: string; again: (chains: ChainRecord[]) => Refusal | undefined }> = [];
		for (const [i, item] of r.items.entries()) {
			const identity = await this.approvalRead(
				context,
				() => github.identity(item.name),
				(err) => `item ${i + 1} (${item.name}): the repo could not be read (${err})`
			);
			if (stopOf("gone", "batch approve")(identity))
				return refuse(`item ${i + 1} (${item.name}): no repo at that name for the batch approve`);
			const approved = approvedItem(r.step, item);
			// The id only: the name isn't compared here.
			if (stopOf("changed", "batch approve")(approved, { repo: { id: identity.id } }).is !== "same")
				return refuse(
					`item ${i + 1}: the repo at ${item.name} is id ${identity.id}, not the recorded ${item.id} — the ground moved under the approval. Nothing is approved.`
				);
			if (stopOf("protected", "batch approve")(identity.id, ids))
				return refuse(`item ${i + 1} (${item.name}, id ${identity.id}) is the holding repo or a protected repo — it is never scrubbed`);
			// An ack deletes nothing: its reserve read no set, and none is compared.
			let pullCount = 0;
			if (r.step !== "npm_ack") {
				const after: DestructionSet = await this.approvalRead(
					context,
					() => github.destructionSet(item.name, item.id, this.packageLook(lists, r.items.length, undefined, false)),
					(err) => `item ${i + 1} (${item.name}): the destruction set could not be read (${err}) — the broker must read it to approve`
				);
				// Should-fix 2: a capped read cannot prove "not grown" — the code must not be
				// spent on a set the broker could not fully read.
				const why = stopOf("setGrew", "batch approve")(approved, after, {
					read: `item ${i + 1} (${item.name}): the destruction read`,
					grew: `item ${i + 1} (${item.name}): the destruction set has grown since the reserve${grownPackagesText(item.destructionSet, after)} — the code was for the list as it stood`,
					failed: (gap) =>
						`item ${i + 1} (${item.name}): the destruction set could not be read (${gap}) — the broker must read it to approve`
				});
				const refused = this.toVoid(r, why, context);
				if (refused) return refuse(refused);
				pullCount = after.pullRequests ?? 0;
			}
			// §3c: a first open (per-step or batch) for another scrub is refused while the
			// repo is a ready item in any live grant of a different scrub — the ground can
			// move between the reserve and the approve.
			if (r.step === "open") {
				const g = stopOf("heldElsewhere", "batch approve")(pre.state.grants, r.scrubId, item.id, preNow);
				if (g)
					return refuse(
						`item ${i + 1} (${item.name}, id ${item.id}) is a ready item in a live grant of scrub ${g.scrubId} — a first open for another scrub is refused while that grant holds it`
					);
			}
			// The item's chain, if one exists, in THIS scrub (every item belongs to one
			// scrub): not halted, and no unproven create (PC).
			const chainAmong = (chains: ChainRecord[]): ChainRecord | undefined =>
				this.findUnfinishedChain(chains, isChainOf(item.id, item.name));
			const chain = chainAmong(pre.state.scrubs[r.scrubId]?.chains ?? []);
			if (chain && stopOf("halted", "batch approve")(chain))
				return refuse(`item ${i + 1} (${item.name}): the chain is halted: ${this.haltReason(chain)}`);
			if (chain && stopOf("window", "batch approve")(chain))
				return refuse(`item ${i + 1} (${item.name}): the chain's create is attempted and not proven yet (PC)`);
			// Asked last: the name, and what the approval said about this item.
			if (changedNames(stopOf("changed", "batch approve")(approved, { repo: repoFact(identity) })).includes("name"))
				return refuse(
					`item ${i + 1}: ${item.name} redirects to ${identity.fullName} — a rename moved the ground under the approval. Nothing is approved.`
				);
			const itemRead = <T>(what: string, read: () => Promise<T>): Promise<T> =>
				this.approvalRead(context, read, (err) => `item ${i + 1} (${item.name}): ${what} could not be read (${err})`);
			let said: Partial<Said> | undefined;
			if (r.step === "open") said = saidOf({ open: { identity } });
			if (r.step === "delete") {
				const npm = await itemRead("the npm provenance", () => github.npmProvenance(item.name));
				const pulls = await itemRead("the list of pull requests", () => this.readPulls(github, item.name, pullCount));
				const open = openPulls(pulls);
				said = this.deleteSaid(npm, open, chain);
				// Asked again in the section: the chain may gain something while the other items are read.
				saidAgain.push({
					item: `item ${i + 1} (${item.name}): `,
					again: (chains) => stopOf("unsaid", "batch approve")(approved, this.deleteSaid(npm, open, chainAmong(chains)))
				});
			}
			if (r.step === "npm_ack") {
				const provenance = await itemRead("the npm provenance", () => github.npmProvenance(item.name));
				const leftOut = changedNames(stillApproved(approved, { provenance }));
				if (leftOut.length > 0) return refuse(`item ${i + 1}: ${ackShortText(item.name, leftOut)}`);
			}
			const found = said && stopOf("unsaid", "batch approve")(approved, said);
			const notSaid = this.toVoid(r, found, context, `item ${i + 1} (${item.name}): `);
			if (notSaid) return refuse(notSaid);
		}
		// N1: a PRE-EXISTING PC halt anywhere in the scrub costs no code — the create
		// continuation is the only thing that may run, and a batch approve is not it. The
		// per-item loop above already refused the item's own halted chains (any reason);
		// this scrub-wide check catches the unrelated ones, before the spend.
		const scrubChains = pre.state.scrubs[r.scrubId]?.chains ?? [];
		const [pcHalted] = scrubChains.flatMap((chain) => {
			const halt = chainOver(chain) ? undefined : stopOf("pcHalt", "batch approve")(chain);
			return halt ? [{ chain, halt }] : [];
		});
		if (pcHalted)
			return refuse(
				`scrub ${r.scrubId} has a PC-halted chain at ${pcHalted.chain.oldName} (${pcHalted.halt.label}) — only the create's retry runs against a PC halt; resume it first. Nothing was spent.`
			);
		// One section: every check on the saved state, the approval used, the code checked, and the
		// grant written (a batch open registers a new scrubId here, with its token hash). The code is
		// the one for the whole list: notBefore = the reserve's step boundary (§3b).
		const claimed = await this.voidIfUnsaved(r.id, () =>
			this.store.run(() => {
				const approved = this.useApproval({
					reservationId: r.id,
					kind: "batch",
					wrongKind: "not a batch one — a batch code never consumes a per-step reservation",
					caller,
					sessionName,
					tokenHash,
					tool: action,
					otp,
					context,
					check: (state: ScrubState, r2: ScrubReservation, refuseHere: (message: string) => never): void => {
						if (r2.kind !== "batch") return refuseHere("the pending reservation is not a batch one — refusing fail closed");
						const existing = state.scrubs[r2.scrubId];
						if (!existing) {
							// One token = one scrub (should-fix 6): a NEW scrubId cannot register on a
							// token an existing scrub already holds.
							const clash = stopOf("keyTaken", "batch approve")(state.scrubs, r2.tokenHash);
							if (clash) refuseHere(clash);
						} else if (existing.tokenHash !== r2.tokenHash) refuseHere(`scrub ${r2.scrubId} already exists with a different scrub token`);
						// N1: the section re-checks the batch's OWN item chains before the grant is
						// written — a halt (any reason) or a PC window landing on one of them since the
						// reads costs no code. Unrelated chains' halts are the agents' ongoing
						// business: an unrelated batch-refused halt does not block this batch.
						const itemChains = new Set(r2.items.map((item) => item.id));
						for (const c of existing?.chains ?? []) {
							if (chainOver(c)) continue;
							const own = itemChains.has(c.oldId) || r2.items.some((item) => item.name.toLowerCase() === c.oldName.toLowerCase());
							if (own && stopOf("halted", "batch approve")(c))
								refuseHere(`the chain at ${c.oldName} is halted: ${this.haltReason(c)} — nothing is approved`);
							if (own && stopOf("window", "batch approve")(c))
								refuseHere(`the chain at ${c.oldName} is in the PC window (create attempted, not proven) — nothing is approved`);
							// A PC-labelled halt on an UNRELATED chain still refuses scrub-wide: the whole
							// scrub is in the create-continuation window (SF4's original ask).
							const pc = stopOf("pcHalt", "batch approve")(c);
							if (!own && pc) refuseHere(`scrub ${r2.scrubId} has a PC-halted chain at ${c.oldName} (${pc.label}) — nothing is approved`);
						}
						for (const { item, again } of saidAgain) {
							const notSaid = this.toVoid(r2, again(existing?.chains ?? []), context, item);
							if (notSaid) refuseHere(notSaid);
						}
					}
				});
				const state = approved.state;
				const r2 = approved.reservation;
				if (r2.kind !== "batch")
					throw new ScrubRefusal("the pending reservation is not a batch one — refusing fail closed", {
						scrub: context,
						otp: approved.otpAudit
					});
				const now = this.effectiveNow(state);
				// A batch open registers the new scrubId (§3c), under the same token-hash check as §3b.
				const scrubs = state.scrubs[r2.scrubId]
					? state.scrubs
					: { ...state.scrubs, [r2.scrubId]: { scrubId: r2.scrubId, tokenHash: r2.tokenHash, holdingLock: null, chains: [] } };
				const grant: BatchGrantRecord = {
					grantId: randomBytes(6).toString("hex"),
					step: r2.step,
					scrubId: r2.scrubId,
					session: r2.session,
					connectionId: r2.connectionId,
					tokenHash: r2.tokenHash,
					createdAt: iso(now),
					expiresAt: iso(grantExpiry(now, this.limits)),
					agent: caller.user,
					items: r2.items.map((p) => ({ ...p, status: "ready" as const }))
				};
				try {
					this.store.write({
						...state,
						reservation: null,
						cooldownUntilMs: now + this.limits.cooldownSeconds * 1000,
						scrubs,
						grants: [...state.grants, grant]
					});
				} catch (err) {
					throw new ScrubRefusal(
						`the grant could not be recorded (${errMessage(err)}). The code was used and the reservation is spent; reserve again.`,
						{ scrub: context, otp: approved.otpAudit }
					);
				}
				const audit: ScrubAudit = { ...context, target: `${context.target ?? ""} — grant ${grant.grantId}` };
				return { grant, audit, otpAudit: approved.otpAudit };
			})
		);
		return {
			result: {
				grantId: claimed.grant.grantId,
				step: claimed.grant.step,
				scrubId: claimed.grant.scrubId,
				expiresAt: claimed.grant.expiresAt,
				items: claimed.grant.items.map((i) => ({ name: i.name, id: i.id, status: i.status }))
			},
			audit: claimed.audit,
			otp: claimed.otpAudit
		};
	}

	private endedGrants(state: ScrubState, scrubId: string, reason: BatchRevocation) {
		const now = this.effectiveNow(state);
		return state.grants.map((g) => {
			if (g.scrubId !== scrubId || !grantLive(g, now)) return g;
			// M6: a revocation drops the grant's ready items, like the binding-mismatch
			// path does — a revoked grant draws nothing.
			return {
				...g,
				revoked: reason,
				items: g.items.map((i) => (i.status === "ready" ? { ...i, status: "dropped" as const, reason: "revoked" } : i))
			};
		});
	}

	/**
	 * Revoke every live grant bound to one broker connection (§3c): the approving socket
	 * closed. Called from the connection-close hook; a failed write logs and leaves the
	 * grants live — the next draw's bucket-1 binding check still refuses them.
	 */
	async revokeGrantsForConnection(connectionId: string): Promise<void> {
		try {
			await this.store.run(() => {
				const state = this.mustRead();
				const now = this.effectiveNow(state);
				const revoked: string[] = [];
				const grants = state.grants.map((g) => {
					if (g.connectionId !== connectionId || !grantLive(g, now)) return g;
					revoked.push(g.grantId);
					// M6: the ready items drop with the revocation — a closed connection's
					// grant draws nothing.
					return {
						...g,
						revoked: "connection" as const,
						items: g.items.map((i) => (i.status === "ready" ? { ...i, status: "dropped" as const, reason: "revoked" } : i))
					};
				});
				if (revoked.length > 0) {
					this.store.write({ ...state, grants });
					console.error(`gh-broker: connection ${connectionId} closed — grants revoked: ${revoked.join(", ")}`);
				}
			});
		} catch (err) {
			console.error(`gh-broker: the grants of connection ${connectionId} could not be revoked: ${errMessage(err)}`);
		}
	}

	/**
	 * `batch_cancel` (design #291 §3c): the agent drops items, or the whole grant. It
	 * needs the scrub token and must run on the approving connection with the same
	 * session name. Dropping is the only change a grant accepts.
	 */
	private async batchCancel(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "batch_cancel";
		const grantId = str(rawArgs.grantId);
		const sessionName = str(rawArgs.session);
		const token = str(rawArgs.scrubToken);
		if (!grantId || !sessionName || !token)
			throw new ScrubRefusal('scrub batch_cancel needs "grantId", "session" (the approving name) and "scrubToken"', {
				scrub: { action }
			});
		const tokenHash = hashToken(token);
		const rawItems = rawArgs.items;
		if (rawItems !== undefined && !Array.isArray(rawItems))
			throw new ScrubRefusal('scrub batch_cancel "items" must be an array of repo names (or absent: the whole grant)', {
				scrub: { action }
			});
		const wanted = Array.isArray(rawItems) ? rawItems.filter((x): x is string => typeof x === "string") : undefined;
		return await this.store.run(() => {
			let state = this.mustRead();
			state = this.lapse(state);
			const now = this.effectiveNow(state);
			const grant = state.grants.find((g) => g.grantId === grantId);
			const context: ScrubAudit = grant
				? { action, scrubId: grant.scrubId, session: grant.session, target: `grant ${grantId}` }
				: { action };
			if (!grant) throw new ScrubRefusal("no batch grant with this id", { scrub: context });
			if (grant.tokenHash !== tokenHash) throw new ScrubRefusal("the scrub token does not match the grant", { scrub: context });
			if (!caller.connection || caller.connection !== grant.connectionId)
				throw new ScrubRefusal("the grant is bound to the connection that approved it — a reconnect or another session cannot cancel it", {
					scrub: context
				});
			if (sessionName !== grant.session)
				throw new ScrubRefusal(`the session name does not match the grant — it was approved for "${grant.session}" (self-reported)`, {
					scrub: context
				});
			// One liveness check (BR review item 10): the grant must be live to cancel —
			// the second throw's message is the only one, for every caller.
			if (!grantLive(grant, now))
				throw new ScrubRefusal(`grant ${grantId} is not live (revoked${grant.revoked ? `: ${grant.revoked}` : ""} or expired)`, {
					scrub: context
				});
			// Drop the wanted items (all of them when none were named), and revoke the
			// grant when nothing is left ready.
			const names = wanted ? new Set(wanted.map((n) => n.toLowerCase())) : undefined;
			// A drawn item can go back to ready while its step runs: the cancel is kept on it, so it doesn't.
			const running: string[] = [];
			const items = grant.items.map((item) => {
				if (names && !names.has(item.name.toLowerCase())) return item;
				if (item.status === "drawn" && [...this.createInFlight.values()].some((r) => r.grantId === grantId && r.repo === item.name)) {
					running.push(item.name);
					return { ...item, reason: CANCEL_MIDWAY };
				}
				if (item.status !== "ready") return item;
				return { ...item, status: "dropped" as const, reason: "cancelled" };
			});
			const anyReady = items.some((i) => i.status === "ready");
			const grants = state.grants.map((g) =>
				g.grantId === grantId ? { ...g, items, ...(anyReady ? {} : { revoked: "cancel" as const }) } : g
			);
			this.store.write({ ...state, grants });
			const dropped = items.filter((i) => i.status === "dropped" && i.reason === "cancelled").map((i) => i.name);
			const note = `already being drawn: ${running.join(", ")}. That step may still finish; the item is not put back to ready`;
			const extra = { ...(anyReady ? {} : { revoked: true }), ...(running.length > 0 ? { note } : {}) };
			return {
				result: { grantId, dropped, ...extra, items: items.map((i) => ({ name: i.name, status: i.status })) },
				audit: { ...context, target: `grant ${grantId} — dropped ${dropped.length} item(s)` }
			};
		});
	}

	/**
	 * `batch_draw` (design #291 §3c): runs the grant's step for one item, with no code.
	 * The checks run in the four buckets, in order, before anything is written; then
	 * `ready → drawn` is a compare-and-set under the store mutex, written durably before
	 * any upstream call, so two concurrent draws of one item run the step once. A step
	 * that fails after that follows the per-step action's own rules; the item stays
	 * `drawn` with the outcome recorded, never `dropped`. The exception is `putBack`: a session
	 * that ended before anything was sent or recorded leaves the item `ready`.
	 */
	private async batchDraw(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "batch_draw";
		const grantId = str(rawArgs.grantId);
		const owner = str(rawArgs.owner);
		const repo = str(rawArgs.repo);
		const sessionName = str(rawArgs.session);
		const token = str(rawArgs.scrubToken);
		if (!grantId || !owner || !repo || !sessionName || !token)
			throw new ScrubRefusal('scrub batch_draw needs "grantId", "owner", "repo", "session" (the approving name) and "scrubToken"', {
				scrub: { action }
			});
		// No OTP: the draw runs with no code. The hard lock blocks every draw too — the
		// router's own hardLockRefusal gates every call (the draw included), so nothing to
		// check here (§3c).
		if (!this.github) throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker", { scrub: { action } });
		const github = this.github;
		const tokenHash = hashToken(token);
		const fullName = `${owner}/${repo}`;
		const pre = this.store.read();
		if (!pre.ok)
			throw new ScrubRefusal(unusableState(pre, "drawn"), {
				scrub: { action }
			});
		const preNow = this.effectiveNow(pre.state);
		const grant = pre.state.grants.find((g) => g.grantId === grantId);
		const context: ScrubAudit = grant ? { action, scrubId: grant.scrubId, session: grant.session, target: `grant ${grantId}` } : { action };
		// ---- Bucket 1: the binding. Each failure mode has its own effect (§3c). The token
		// is checked BEFORE the expiry write: a tokenless caller must not be able to mark
		// the grant expired.
		if (!grant) throw new ScrubRefusal("no batch grant with this id", { scrub: context });
		if (grant.tokenHash !== tokenHash)
			throw new ScrubRefusal("the scrub token does not match the grant — nothing was drawn", { scrub: context });
		if (grant.revoked !== undefined)
			throw new ScrubRefusal(`grant ${grantId} is not live (revoked: ${grant.revoked}) — nothing was drawn`, { scrub: context });
		if (Date.parse(grant.expiresAt) <= preNow) {
			// Expired: mark it (visibility), refuse with no effect.
			await this.store.run(() => {
				const state = this.mustRead();
				this.store.write({
					...state,
					grants: state.grants.map((g) => (g.grantId === grantId ? { ...g, revoked: "expiry" as const } : g))
				});
			});
			throw new ScrubRefusal(`grant ${grantId} expired at ${grant.expiresAt} — nothing was drawn`, { scrub: context });
		}
		if (!caller.connection || caller.connection !== grant.connectionId || sessionName !== grant.session) {
			// The binding mismatch: the grant is revoked (every ready item dropped), no chain
			// is halted, nothing is written upstream.
			await this.store.run(() => {
				const state = this.mustRead();
				this.store.write({
					...state,
					grants: state.grants.map((g) =>
						g.grantId === grantId
							? {
									...g,
									revoked: "connection" as const,
									items: g.items.map((i) => (i.status === "ready" ? { ...i, status: "dropped" as const, reason: "revoked" } : i))
								}
							: g
					)
				});
			});
			throw new ScrubRefusal(
				"the draw is not on the approving connection, or the session name differs — the grant is revoked; the repos left need a new batch or the per-step path",
				{ scrub: context }
			);
		}
		// ---- Bucket 2: the item status. A drawn or dropped item is refused with no effect,
		// returning its recorded status (a retry after a lost response changes nothing).
		const item = grant.items.find((i) => i.name.toLowerCase() === fullName.toLowerCase());
		if (!item)
			throw new ScrubRefusal(`the repo named by "owner" and "repo" is not listed in grant ${grant.grantId} — nothing was drawn`, {
				scrub: context
			});
		if (item.status !== "ready")
			throw new ScrubRefusal(
				`the item ${item.name} is ${item.status}${item.reason ? ` (${cleanHaltText(item.reason)})` : ""} — a drawn or dropped item is refused with no effect`,
				{ scrub: context }
			);
		// ---- Bucket 3: the identity and PC. The ground moving under the approval revokes
		// the grant and halts the item's chain (only when the chain belongs to the grant's
		// scrub — a chain of another scrub is never touched). Nothing is written upstream.
		const preStateChains = pre.state.scrubs[grant.scrubId]?.chains ?? [];
		let chain = this.findUnfinishedChain(preStateChains, isChainOf(item.id, item.name));
		const foreignChain = Object.values(pre.state.scrubs)
			.filter((s) => s.scrubId !== grant.scrubId)
			.flatMap((s) => s.chains)
			.find((c) => !chainOver(c) && isChainOf(item.id, item.name)(c));
		// Another action on this repo leaves the item ready: looked at here, before any read,
		// before either halt below is saved, and again in the compare-and-set.
		const heldId = chain?.oldId ?? item.id;
		this.checkInFlight(heldId, context);
		/** A draw without a live session drops the item and halts the chain, so a session that went
		 * during the reads is refused with the way on, and the item stays ready. */
		const requireSession = (state: ScrubState, now: ChainRecord | undefined): void => {
			if (grant.step !== "open" && now && !stopOf("sameSession", "draw cas")(now, now.sessions.at(-1), state, this.effectiveNow(state)))
				throw new ScrubRefusal(this.drawSessionText(fullName, grant.session), { scrub: context });
		};
		/** The item still ready and its chain as the first read had it: the draw decided on that. An
		 * action that started and ended during a read leaves no entry to see, only this. */
		const sameGround = (state: ScrubState): void => {
			const status = state.grants.find((g) => g.grantId === grantId)?.items.find((i) => i.name === item.name)?.status;
			const now = this.findUnfinishedChain(state.scrubs[grant.scrubId]?.chains ?? [], isChainOf(item.id, item.name));
			if (status !== "ready" || JSON.stringify(now) !== JSON.stringify(chain)) {
				if (status === "ready") requireSession(state, now);
				throw new ScrubRefusal(
					`the item ${item.name} or its chain changed while this call ran — nothing was drawn and nothing was saved; draw it again if the item is still ready`,
					{ scrub: context }
				);
			}
		};
		// A read that fails before the CAS leaves the item ready: the refusal says so.
		const drawRead = <T>(what: string, read: () => Promise<T>): Promise<T> =>
			this.readOrRefuse(what, { scrub: context }, read, `${item.name}: `, "draw");
		/** What couldn't be read or compared leaves the item ready: nothing is halted for it. */
		const stays: (text: string) => never = (text) => {
			throw new ScrubRefusal(`${sentence(text)} ${whenUnread("draw")}`, { scrub: context });
		};
		const identity = await drawRead("the repo", () => github.identity(item.name));
		const bucket3 = async (why: string, haltKind: "batch-identity" | undefined): Promise<never> => {
			await this.store.run(() => {
				this.checkInFlight(heldId, context);
				const state = this.mustRead();
				sameGround(state);
				let grants = state.grants.map((g) =>
					g.grantId === grantId
						? {
								...g,
								revoked: "connection" as const,
								items: g.items.map((i) => (i.status === "ready" ? { ...i, status: "dropped" as const, reason: "revoked" } : i))
							}
						: g
				);
				let scrubs = state.scrubs;
				if (haltKind && chain) {
					// The chain is halted batch-identity (halts accumulate), and its ready
					// items are dropped from every grant (dropped: halted).
					const halt: HaltRecord = {
						at: iso(this.now()),
						reason: why,
						kind: haltKind,
						grantId,
						item: `${item.name} (id ${item.id})`
					};
					const rec = state.scrubs[grant.scrubId];
					if (rec)
						scrubs = {
							...scrubs,
							[grant.scrubId]: {
								...rec,
								chains: rec.chains.map((c) => (!chainOver(c) && c.oldId === heldId ? this.applyHalt(c, halt) : c))
							}
						};
					grants = grants.map((g) => ({
						...g,
						items: g.items.map((i) =>
							i.status === "ready" && (i.id === item.id || i.name.toLowerCase() === item.name.toLowerCase())
								? { ...i, status: "dropped" as const, reason: "halted" }
								: i
						)
					}));
				}
				this.store.write({ ...state, grants, scrubs });
			});
			throw new ScrubRefusal(`${sentence(cleanHaltText(why, Infinity))} The grant is revoked; nothing was written upstream.`, {
				scrub: context
			});
		};
		if (stopOf("gone", "draw")(identity))
			return await bucket3(`the repo at ${item.name} is gone (404) — the ground moved under the approval`, "batch-identity");
		const approved = approvedItem(grant.step, item);
		const still = stopOf("changed", "draw")(approved, { repo: repoFact(identity) });
		const moved = changedNames(still);
		if (moved.includes("id"))
			return await bucket3(
				`the repo at ${item.name} is id ${identity.id}, not the recorded ${item.id} — the ground moved under the approval`,
				"batch-identity"
			);
		if (moved.includes("name"))
			return await bucket3(
				`${item.name} redirects to ${identity.fullName} — a rename moved the ground under the approval`,
				"batch-identity"
			);
		if (foreignChain)
			return await bucket3(
				`the chain at ${item.name} belongs to scrub ${foreignChain ? (Object.values(pre.state.scrubs).find((s) => s.chains.includes(foreignChain))?.scrubId ?? "another") : "another"} — the grant's item cannot draw against it`,
				undefined
			);
		if (chain && stopOf("createUnproven", "draw")(chain))
			return await bucket3(`the chain at ${item.name} has an attempted create that is not proven yet (PC)`, undefined);
		const pcHalt = chain ? stopOf("pcHalt", "draw")(chain) : undefined;
		if (pcHalt) return await bucket3(`the chain at ${item.name} carries a PC halt: ${cleanHaltText(pcHalt.reason)}`, undefined);
		// ---- Bucket 4: the per-repo readiness, every per-repo check of the per-step action,
		// in its own order. Failure: the item drops with the reason, the repo's chain (of
		// this scrub) halts batch-refused with its ready items dropped everywhere, and
		// nothing is written upstream — the rest of the batch carries on.
		// `halts` false: only the item is dropped, with `reason`, and no chain halts.
		const bucket4 = async (why: string, halts = true, reason = why): Promise<never> => {
			await this.store.run(() => {
				this.checkInFlight(heldId, context);
				const state = this.mustRead();
				sameGround(state);
				const halt: HaltRecord = { at: iso(this.now()), reason: why, kind: "batch-refused", grantId, item: `${item.name} (id ${item.id})` };
				let scrubs = state.scrubs;
				if (chain && halts) {
					const rec = state.scrubs[grant.scrubId];
					if (rec)
						scrubs = {
							...scrubs,
							[grant.scrubId]: {
								...rec,
								chains: rec.chains.map((c) => (!chainOver(c) && c.oldId === heldId ? this.applyHalt(c, halt) : c))
							}
						};
				}
				const grants = state.grants.map((g) => ({
					...g,
					items: g.items.map((i) =>
						i.status === "ready" && (i.id === item.id || i.name.toLowerCase() === item.name.toLowerCase())
							? { ...i, status: "dropped" as const, reason: halts ? "halted" : reason }
							: i
					)
				}));
				// No cooldown write here (BR review item 2): a bucket-4 refusal is not a code
				// spend — a cooldown an H2 void started seconds ago must keep running, and the
				// spread below preserves it.
				this.store.write({ ...state, grants, scrubs });
			});
			throw new ScrubRefusal(
				`${sentence(cleanHaltText(why, Infinity))} ${halts ? "The item is dropped and its chain is halted batch-refused" : "The item is dropped"}; the rest of the batch carries on.`,
				{
					scrub: context
				}
			);
		};
		if (chain && stopOf("halted", "draw")(chain)) return await bucket4(`the chain at ${item.name} is halted: ${this.haltReason(chain)}`);
		// The open step's reads, taken here (before the CAS) so a failed read can't use the item up.
		let openReads: OpenReads | undefined;
		if (grant.step === "open") {
			// The §3 one-chain rule: the repo must have no unfinished chain (the draw opens
			// its own); the §4a lock rule: holding has zero issues, or the lock is this
			// scrub's own.
			const anyChain = Object.values(pre.state.scrubs)
				.flatMap((s) => s.chains)
				.find((c) => !chainOver(c) && isChainOf(item.id, item.name)(c));
			if (stopOf("hasChain", "draw")(anyChain))
				return await bucket4(`${item.name} already has an unfinished scrub chain — one unfinished chain per repo`);
			// §3c: a first open for another scrub is refused while the repo is a ready item
			// in any live grant of a different scrub.
			const held = stopOf("heldElsewhere", "draw")(pre.state.grants, grant.scrubId, item.id, preNow);
			if (held)
				return await bucket4(
					`${item.name} is a ready item in a live grant of scrub ${held.scrubId} — a first open for another scrub is refused while that grant holds it`
				);
			const scrubRec = pre.state.scrubs[grant.scrubId];
			if (scrubRec?.holdingLock === null) {
				const lockText = stopOf("otherLock", "draw")(pre.state.scrubs, grant.tokenHash);
				if (lockText) return await bucket4(lockText);
			}
		}
		if (grant.step === "delete") {
			// The §5 checks, in their own order: the phase, the live session, the snapshot,
			// the unresolved transfers, the issue count, npm, then the coverage proof.
			if (stopOf("noChain", "draw")(chain)) return await bucket4(`no chain of scrub ${grant.scrubId} at ${item.name} for the delete`);
			if (stopOf("phase", "draw")(chain, "repo_delete"))
				return await bucket4(`the chain at ${item.name} is in phase ${chain.phase}, not moved-out`);
			// H6: the live repo must be the chain's old id — a recreated repo at the name is
			// not this chain's repo.
			if (stopOf("otherId", "draw")(identity.id, chain))
				return await bucket4(`the live repo at ${item.name} is id ${identity.id}, not the chain's old id ${chain.oldId}`);
			// M4: a batch draw never deletes over an attempted delete — that recovery is §3b's.
			if (stopOf("attempted", "draw")(chain))
				return await bucket4(
					`the chain at ${item.name} has an attempted delete — a crashed delete's retry is a §3b recovery, not a batch draw`
				);
			const liveSession = chain.sessions.at(-1);
			if (!liveSession || !stopOf("live", "draw")(chain, liveSession, pre.state, preNow))
				return await bucket4(`the chain at ${item.name} has no live session — the delete draws only into one`);
			if (stopOf("noSnapshot", "draw")(chain)) return await bucket4(`the chain at ${item.name} has no snapshot`);
			// An open move leaves the item ready: nothing is halted, and it is drawn again once the move is confirmed.
			const scrubRecord = pre.state.scrubs[grant.scrubId];
			if (!scrubRecord) return await bucket4(`no chain of scrub ${grant.scrubId} at ${item.name} for the delete`);
			const looked = await this.lookBeforeDelete(
				action,
				{ scrub: scrubRecord, chain },
				context,
				"The item stays ready.",
				stopOf("moveOpen", "draw")
			);
			if (looked.waits !== undefined) throw new ScrubRefusal(looked.waits, { scrub: context });
			chain = looked.chain;
			const issues = await drawRead("the repo's issues", () => github.allIssues(item.name));
			if (stopOf("issues", "draw")(issues.count)) return await bucket4(`${item.name} still has at least ${issues.count} issue(s)`);
			// Holding must not hold more than the scrub recorded (#408): the item stays ready, nothing is halted.
			const holdingCount = await drawRead("the holding repo's issue count", () => github.holdingIssues());
			const recordedCount = this.recordedInHolding(pre.state.scrubs[grant.scrubId]);
			if (stopOf("extra", "draw")(holdingCount, recordedCount))
				throw new ScrubRefusal(
					`${holdingExtraText(holdingCount, recordedCount, pre.state.scrubs[grant.scrubId], this.holdingName(), this.now())} The item stays ready.`,
					{ scrub: context }
				);
			const provWhy = stopOf("npm", "draw")(
				await drawRead("the npm provenance", () => github.npmProvenance(item.name)),
				item.name,
				chain,
				item.name
			);
			if (provWhy) return await bucket4(`${provWhy}.`);
			// M5: the coverage proof again, before the CAS writes attempted — the same list
			// that will later read "absent" must show the repo now.
			if (!/^[^/]+\/[^/]+$/.test(item.name)) return await bucket4(`the grant item's name is not owner/repo (${item.name})`);
			const proofOwner = item.name.slice(0, item.name.indexOf("/"));
			const where = await whereIs(
				this.gh,
				{ owner: proofOwner, id: item.id, name: item.name, ownerType: identity.ownerType },
				{ name: "notread" }
			);
			// A list that failed or changed between its reads proves nothing either way: the item stays ready.
			if (where.is === "unread" && where.why !== "toomany") {
				const what = where.why === "failed" ? `could not be read (${where.text})` : "changed between two reads";
				stays(`${item.name}: the owner's repo list ${what}`);
			}
			const coverage = where.list;
			if (stopOf("unshown", "draw")(coverage))
				return await bucket4(
					coverage.capHit
						? `the owner has more than 1000 repos — too many to prove coverage for the id (${item.id})`
						: `the id (${item.id}) is not visible in a complete owner list — the token can't see the repo, or the list failed`
				);
		}
		if (grant.step === "npm_ack") {
			// The §6 re-check: the phase, the live session, and the registry's attested
			// packages all covered by the item's recorded list.
			if (!chain) return await bucket4(`no chain of scrub ${grant.scrubId} at ${item.name} for the ack`);
			if (chain.phase !== "moved-out") return await bucket4(`the chain at ${item.name} is in phase ${chain.phase}, not moved-out`);
			const liveSession = chain.sessions.at(-1);
			if (!liveSession || !sessionIsLive(chain, liveSession, pre.state, preNow))
				return await bucket4(`the chain at ${item.name} has no live session — the ack draws only into one`);
			const provenance = await drawRead("the npm provenance", () => github.npmProvenance(item.name));
			const covered = stillApproved(approved, { provenance });
			const leftOut = changedNames(covered);
			if (leftOut.length > 0) return await bucket4(ackShortText(item.name, leftOut, item.name));
			// Checked before the CAS: an ack that covers what the registry shows now acks nothing more.
			if (ackCovers(chain.npmAck, provenance)) return await bucket4(`the npm ack at ${item.name} is already recorded — nothing to ack`);
		}
		let pulls: Record<string, PullState> = {};
		if (grant.step === "open" || grant.step === "delete") {
			// The destruction set has not grown since the reserve (identities included),
			// and no total is unknown (should-fix 2): a capped read cannot prove "not grown".
			const after = await drawRead("the destruction set", () => github.destructionSet(item.name, item.id));
			const why = stopOf("setGrew", "draw")(approved, after, {
				read: `${item.name}'s destruction read`,
				grew: `${item.name}'s destruction set has grown since the reserve${grownPackagesText(item.destructionSet, after)}`,
				failed: (gap) => `${item.name}: the destruction set could not be read (${gap})`
			});
			if (why?.keeps) return stays(why.text);
			// A package the approval doesn't cover, with nothing else grown, drops the item and halts no chain.
			if (why?.packagesOnly) return await bucket4(why.text, false, "a package isn't in the approval");
			if (why) return await bucket4(why.text);
			if (grant.step === "delete") {
				const count = after.pullRequests ?? 0;
				pulls = await drawRead("the list of pull requests", () => this.readPulls(github, item.name, count));
				const pullsWhy = stopOf("pulls", "draw")(chain, count, pulls);
				if (pullsWhy) return await bucket4(`${item.name}: ${pullsWhy}`);
				// The settings and their names: nothing was sent, so no chain halts.
				const list = item.said?.list;
				const other = list && stopOf("unsaid", "draw")({ ...approved, facts: { said: { list } } }, { list: listNow(chain) });
				if (other?.keeps) return stays(`${item.name}: ${other.text}`);
				if (other) return await bucket4(`${item.name}: ${other.text}`, false);
				const settings = await drawRead("the repo's settings", () => github.readSettings(item.name));
				const why = stopOf("settings", "draw")(chain, settings, item.unread, "use", identity.private);
				if (why?.keeps) return stays(`${item.name}: ${why.text}`);
				if (why) return await bucket4(`${item.name}: ${why.text}`, false);
			}
		}
		if (grant.step === "open") {
			// The open step's reads come last, right before the CAS (session_open's order): an issue put
			// in holding, or another scrub's marker written, while the destruction set was read is seen.
			// A failed read refuses here, before anything is drawn.
			const lockFree = !pre.state.scrubs[grant.scrubId]?.holdingLock;
			let issues: number | undefined;
			let marker: OpenReads["marker"];
			if (lockFree) {
				issues = await drawRead("the holding repo's issue count", () => github.holdingIssues());
				if (stopOf("holdingUsed", "draw")(issues))
					return await bucket4(`the holding repo has at least ${issues} issue(s) — a scrub lock needs a zero-issue holding`);
				marker = await drawRead("the holding lock marker", () => github.holdingMarker());
				const markerText = stopOf("marker", "draw")(marker?.content, grant.tokenHash, pre.state.scrubs);
				if (markerText) return await bucket4(markerText);
			}
			const maxNumber = await drawRead("the repo's highest number", () => github.maxIssueNumber(item.name));
			openReads = { issues, marker, maxNumber };
			const wrongKind = stopOf("repoKind", "draw")(identity);
			if (wrongKind) return await bucket4(wrongKind, false);
			// Asked last. There is no chain of this repo yet, so nothing is halted.
			const found = stopOf("unsaid", "draw")(approved, saidOf({ open: { identity } }));
			if (found?.keeps) return stays(found.text);
			if (found) return await bucket4(found.text, false);
		}
		// The write slot is taken before the item is marked drawn, so the wait can't use the item up.
		if (grant.step === "delete") await this.pacer.acquire();
		// A delete draw takes the repo's one running slot in the section that marks the item drawn, and is
		// refused there, with the item still ready, when something else is running.
		// ---- The CAS: ready → drawn under the store mutex, durably before any upstream
		// call. Two concurrent draws of one item run the step once.
		let release: (() => void) | undefined;
		await this.store.run(() => {
			const state = this.mustRead();
			const grant2 = state.grants.find((g) => g.grantId === grantId);
			const item2 = grant2?.items.find((i) => i.name.toLowerCase() === fullName.toLowerCase());
			if (!grant2 || !item2 || item2.status !== "ready") {
				const why =
					item2?.status === "dropped" ? `it was dropped${item2.reason ? `: ${item2.reason}` : ""}` : "a concurrent draw ran the step";
				throw new ScrubRefusal(`the item ${item.name} is not ready anymore — ${why}`, { scrub: context });
			}
			// M6: the ground re-checked under the mutex — a revocation, a halt, a PC window
			// or a phase change landing during the reads must stop the draw before the CAS
			// writes drawn.
			const now2 = this.effectiveNow(state);
			if (stopOf("grantOver", "draw cas")(grant2, now2))
				throw new ScrubRefusal(
					`the grant is no longer live (revoked${grant2.revoked ? `: ${grant2.revoked}` : ""} or expired) — the item is not drawn`,
					{ scrub: context }
				);
			const chainNow = this.findUnfinishedChain(state.scrubs[grant.scrubId]?.chains ?? [], isChainOf(item.id, fullName));
			if (chainNow && stopOf("halted", "draw cas")(chainNow))
				throw new ScrubRefusal(`the chain at ${fullName} is halted: ${this.haltReason(chainNow)} — the item is not drawn`, {
					scrub: context
				});
			if (chainNow && stopOf("window", "draw cas")(chainNow))
				throw new ScrubRefusal(`the chain at ${fullName} is in the PC window (create attempted, not proven) — the item is not drawn`, {
					scrub: context
				});
			if (grant.step === "open" && !state.scrubs[grant.scrubId]?.holdingLock && openReads?.issues === undefined)
				throw new ScrubRefusal(
					`${fullName}: the lock became free after the holding repo was looked at, and it was not read. Nothing was drawn; the item stays ready, so draw it again.`,
					{ scrub: context }
				);
			if (grant.step === "delete" && (stopOf("noChain", "draw cas")(chainNow) || stopOf("phase", "draw cas")(chainNow, "repo_delete")))
				throw new ScrubRefusal(`the chain at ${fullName} is not in moved-out — the item is not drawn`, { scrub: context });
			this.checkInFlight(heldId, context);
			sameGround(state);
			// A session can run out on the clock alone during the reads, which changes no record.
			requireSession(state, chainNow);
			if (grant.step === "delete" && chainNow) {
				const waiting = stopOf("moveOpen", "draw cas")(chainNow, this.now(), "The item stays ready.");
				if (waiting) throw new ScrubRefusal(waiting, { scrub: context });
			}
			release = this.underLock(context, () =>
				this.enterAndSave(
					() => this.enterInFlight(heldId, "batch_draw", item.name, context, undefined, grant.grantId),
					() =>
						this.store.write({
							...state,
							grants: state.grants.map((g) =>
								g.grantId === grantId
									? {
											...g,
											items: g.items.map((i) =>
												i.name.toLowerCase() === fullName.toLowerCase() && i.status === "ready" ? { ...i, status: "drawn" as const } : i
											)
										}
									: g
							)
						})
				)
			);
		});
		try {
			return await this.drawStep(grant, item, caller, context, chain, identity, openReads, pulls);
		} finally {
			release?.();
		}
	}

	/** The step a drawn item runs, with the outcome of a failed one recorded on the item. */
	private async drawStep(
		grant: BatchGrantRecord,
		item: BatchGrantItem,
		caller: Caller,
		context: ScrubAudit,
		chain: ChainRecord | undefined,
		identity: RepoIdentity,
		openReads: OpenReads | undefined,
		pulls: Record<string, PullState>
	): Promise<ScrubCallOutcome> {
		const { grantId } = grant;
		const fullName = item.name;
		// The crash point (design #291 §9): between the `drawn` record and the step.
		// ---- The step runs (§3c): the per-step action's body, with no code.
		try {
			await crashPoint("batch-drawn");
			if (grant.step === "open" && openReads) return await this.drawOpenStep(grant, item, caller, context, identity, openReads);
			if (grant.step === "delete") {
				if (!chain) throw new ScrubRefusal(`no chain of scrub ${grant.scrubId} at ${item.name} for the delete`, { scrub: context });
				return await this.drawDeleteStep(grant, item, caller, context, chain, pulls);
			}
			if (!chain) throw new ScrubRefusal(`no chain of scrub ${grant.scrubId} at ${item.name} for the ack`, { scrub: context });
			return await this.drawNpmAckStep(grant, item, caller, context, chain);
		} catch (err) {
			// The step failed after the CAS: a drawn item stays drawn with the outcome recorded
			// (never dropped), and the per-step action's own rules govern the ground.
			const reason = cleanHaltText(errMessage(err), 200);
			await this.store
				.run(() => {
					const state = this.mustRead();
					this.store.write({
						...state,
						grants: state.grants.map((g) =>
							g.grantId === grantId
								? {
										...g,
										// An item put back to ready has no outcome to keep.
										items: g.items.map((i) =>
											i.name.toLowerCase() === fullName.toLowerCase() && i.status === "drawn" ? { ...i, reason: `failed: ${reason}` } : i
										)
									}
								: g
						)
					});
				})
				.catch(() => undefined);
			throw err;
		}
	}

	/** The open draw's step (§3c): session_open's body for one item — the chain creation,
	 * the §4a lock acquire, the item's budgets with the length recomputed from the live
	 * share, the snapshot, and the phase. No reservation, no code, no cooldown. */
	private async drawOpenStep(
		grant: BatchGrantRecord,
		item: BatchGrantItem,
		caller: Caller,
		context: ScrubAudit,
		identity: RepoIdentity,
		reads: OpenReads
	): Promise<ScrubCallOutcome> {
		const github = this.github;
		if (!github) throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker", { scrub: { action: "batch_draw" } });
		const fullName = item.name;
		// The reads were taken before the CAS (the holding reads only when the lock was not
		// held, and the chain's maxNumber), so a failed read could not use the item up.
		const pre = this.store.read();
		if (!pre.ok) throw new ScrubRefusal(unusableState(pre, "started"), { scrub: context });
		const { issues, marker, maxNumber } = reads;
		// The session length: recomputed at the draw from the live share (§3c), the reserve
		// showed it as an estimate.
		const preNow = this.effectiveNow(pre.state);
		const live = liveShares(pre.state, preNow, this.limits.hourlyWriteCap);
		const share = globalShare(this.limits.hourlyWriteCap, live, 0);
		if (share === undefined)
			throw new ScrubRefusal("the broker's hourly write cap cannot give the draw's session a floor", { scrub: context });
		const notices = noticesToMake(undefined, item.destructionSet.pullRequests);
		const length = sessionLengthSeconds(item.budgets ?? {}, 0, share, this.limits, notices);
		// The section: the chain creation, the lock acquire, the session record.
		const section = await this.store.run(() => {
			const state = this.mustRead();
			const now = this.effectiveNow(state);
			// The note of an earlier scrub that made this repo private goes to the new chain in the one save that creates it.
			const taken = takeOver(state.scrubs, item.id, iso(now), identity.private);
			let scrubs = taken.scrubs;
			const existing = scrubs[grant.scrubId];
			// The chain literal mirrors openSection's first-open record (the same fields).
			const covers = approvedPrivate(item, undefined, iso(now));
			const note = covers || taken.record ? { ...covers, ...taken.record } : undefined;
			let chain: ChainRecord = {
				...(note ? { private: note } : {}),
				oldId: item.id,
				oldName: item.name,
				newId: null,
				maxNumber,
				agent: caller.user,
				ownerType: identity.ownerType,
				phase: "open",
				nextNumber: 1,
				offset: 0,
				halt: null,
				nonce: randomBytes(16).toString("hex"),
				sessions: [],
				snapshot: null,
				destructionSet: item.destructionSet,
				npmProvenance: item.npmProvenance,
				npmAck: null,
				delete: { attempted: null, confirmed: null },
				...this.takenOverDeletes(state, item.id, item.name),
				create: { attempted: null, confirmed: null },
				movedOut: {},
				rebuilt: {},
				placeholders: [],
				foreign: [],
				claim: null,
				restoreKinds: {},
				waivedItems: {},
				restoreFailures: {},
				secretAccess: null,
				onboarding: null,
				dispatches: [],
				settingsDiffAt: null,
				finishedAt: null,
				abortedAt: null,
				stepsAccepted: []
			};
			let record: ScrubRecord = existing ?? { scrubId: grant.scrubId, tokenHash: grant.tokenHash, holdingLock: null, chains: [] };
			// The one-chain rule, re-checked under the mutex, across ALL scrubs (should-fix
			// 5) — a chain in another scrub at the same repo blocks the open the same way
			// openSection's check does.
			const clash = this.findChains(state, item.name, item.id)[0]?.chain;
			if (stopOf("hasChain", "draw open")(clash))
				throw new ScrubRefusal(`${item.name} already has an unfinished scrub chain — one unfinished chain per repo`, { scrub: context });
			// The lock acquire (design #291 §4a), re-checked under the mutex.
			let acquired = false;
			if (record.holdingLock === null) {
				const lockText = stopOf("otherLock", "draw open")(state.scrubs, grant.tokenHash);
				if (lockText) throw new ScrubRefusal(lockText, { scrub: context });
				if (issues === undefined) throw new ScrubRefusal("the holding repo's issue count was not read — draw again", { scrub: context });
				if (stopOf("holdingUsed", "draw open")(issues))
					throw new ScrubRefusal(`the holding repo has at least ${issues} issue(s) — a scrub lock needs a zero-issue holding`, {
						scrub: context
					});
				const markerText = stopOf("marker", "draw open")(marker?.content, grant.tokenHash, state.scrubs);
				if (markerText) throw new ScrubRefusal(markerText, { scrub: context });
				acquired = true;
			}
			if (acquired)
				record = {
					...record,
					holdingLock: { scrubId: grant.scrubId, acquiredAt: iso(acquiredAtOf(now, marker?.content)), user: caller.user }
				};
			const sessions: SessionRecord[] = [
				{
					openedAt: iso(now),
					expiresAt: iso(now + length * 1000),
					declared: { ...(item.budgets ?? {}) },
					remaining: { ...(item.budgets ?? {}) },
					globalShare: share
				}
			];
			chain = { ...chain, sessions, maxNumber: Math.max(maxNumber, 0) };
			record = { ...record, chains: [...record.chains, chain] };
			scrubs = { ...scrubs, [grant.scrubId]: record };
			this.store.write({ ...state, scrubs });
			return { record, chain, acquired, firstOpen: true };
		});
		if (section.acquired) await this.markers.sync({ wait: true });
		// The snapshot: the chain's first session takes it; a failed read fails the open and
		// the item stays drawn with the outcome recorded.
		let snapshot: SnapshotRead | undefined;
		try {
			snapshot = await github.readSnapshot(fullName, item.id);
		} catch (err) {
			throw new ScrubRefusal(
				`the snapshot read failed (${errMessage(err)}) — the open failed; the item stays drawn. The session is live: run settings_snapshot to take the snapshot, or reserve a further session`,
				{ scrub: context }
			);
		}
		await this.store.run(() => {
			const state = this.mustRead();
			const now = this.effectiveNow(state);
			const scrub = state.scrubs[grant.scrubId];
			if (!scrub) throw new ScrubRefusal("the scrub's record vanished while the snapshot ran", { scrub: context });
			const chain2 = this.startedChain(state, { scrub: { scrubId: grant.scrubId }, chain: section.chain })?.chain;
			if (!chain2) throw new ScrubRefusal("the chain vanished while the snapshot ran", { scrub: context });
			const recorded = snapshot ? this.recordSnapshot(grant.scrubId, chain2, snapshot, now, SNAPSHOT_FORMAT) : undefined;
			const phase = snapshot ? "snapshotted" : chain2.phase;
			this.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					[grant.scrubId]: {
						...scrub,
						chains: scrub.chains.map((c) =>
							!chainOver(c) && c.oldId === item.id
								? {
										...(recorded ? withSnapshot(c, recorded) : c),
										phase
									}
								: c
						)
					}
				}
			});
		});
		const switched = await this.switchAtOpen(grant.scrubId, section.chain, "batch_draw", context);
		return {
			result: {
				...switched,
				opened: fullName,
				repoId: item.id,
				phase: "snapshotted",
				grantId: grant.grantId,
				budgets: item.budgets ?? {},
				sessionLengthSeconds: length
			},
			audit: { ...context, chain: item.name, target: `${fullName} (id ${item.id})` }
		};
	}

	/**
	 * Sends one delete: the single `repo_delete` (after its code) and the batch draw (after the item is
	 * drawn) both end here. The last reads come first, in this order: the identity, the issue count in the
	 * old repo, the highest number, the current name. Then ONE save checks again and writes `attempted`
	 * (adding one to `retries` only if it replaces an earlier attempt), and only then does the DELETE go
	 * out. A refusal before the save records nothing and leaves the retry unused (#365).
	 */
	private async sendDelete(a: {
		mode: "single" | "draw";
		fullName: string;
		repoId: number;
		owner: string;
		/** The chain the call started on: both saves go to it and no other. The DELETE is sent only
		 * while the session it started in is still live. */
		start: StartScope & { session: SessionRecord | undefined };
		/** The chain's recorded highest number. */
		maxNumber: number;
		/** The pull requests as the last check before this send listed them. Their states replace the snapshot's. */
		pulls: Record<string, PullState>;
		/** What the call saw of `attempted` before it started; the save refuses any other value. */
		saw: string | null;
		context: ScrubAudit;
		otpAudit?: OtpAudit;
		/** A single delete: the reservation that has to still be its own. */
		reservationId?: string;
		/** A draw: the grant that has to be live. */
		grantId?: string;
		ownerType?: ChainRecord["ownerType"];
		/** The set the user's approval names. */
		approved: DestructionSet;
		/** The settings the approval names as unread. */
		unread: NamedUnread[];
	}): Promise<ScrubCallOutcome> {
		const github = this.github;
		if (!github) throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker", { scrub: a.context });
		const single = a.mode === "single";
		const { fullName, context, otpAudit } = a;
		const idWord = single ? "reserved" : "recorded";
		const fail = (message: string): Promise<never> =>
			single && a.reservationId !== undefined
				? this.voidAndRefuse(a.reservationId, message, context, otpAudit)
				: Promise.reject(new ScrubRefusal(message, { scrub: context }));
		if (!single && !/^[^/]+\/[^/]+$/.test(fullName))
			return fail(`the grant item's name is not owner/repo (${fullName}) — the confirmation's list read refuses. Nothing was deleted.`);
		const lastRead = async <T>(what: string, read: () => Promise<T>): Promise<T> => {
			const got = await readNow(read);
			if ("read" in got) return got.read;
			if (got.cause instanceof ScrubRefusal) throw got.cause;
			return fail(`the TOCTOU re-check: ${what} could not be read (${got.text}). ${whenUnread(single ? "sent" : "drawn")}`);
		};
		const goneText = (): string =>
			a.saw === null
				? `the repo (id ${a.repoId}) was gone before this call sent a delete, so this call did not delete it and nothing was recorded. Find out whether the repo was deleted or moved. If that can't be told, ask root to run \`sudo gh-broker scrub retire ${fullName}\`.`
				: `the repo (id ${a.repoId}) is gone before the delete — the crash recovery confirms it; the next step is repo_create`;
		const approvedRepo: Parameters<typeof stillApproved>[0] = { kind: "delete", facts: { repo: { id: a.repoId } } };
		const tocIdentity = await lastRead("the repo's identity", () => github.identity(fullName));
		if (stopOf("gone", "send")(tocIdentity)) return fail(goneText());
		if (stopOf("changed", "send")(approvedRepo, { repo: repoFact(tocIdentity) }).is !== "same")
			return fail(`the live repo is not the ${idWord} id ${a.repoId} anymore — the TOCTOU re-check refuses the delete`);
		const tocIssues = await lastRead("the repo's issues", () => github.allIssues(fullName));
		if (stopOf("issues", "send")(tocIssues.count))
			return fail("the repo gained issue(s) since the checks — the TOCTOU re-check refuses the delete");
		const recordedBefore = await this.store.run(() => {
			const scrubNow = this.mustRead().scrubs[a.start.scrub.scrubId];
			return scrubNow ? this.recordedInHolding(scrubNow) : 0;
		});
		const holdingNow = await lastRead("the holding repo's issue count", () => github.holdingIssues());
		const tocMax = await lastRead("the repo's highest number", () => github.maxIssueNumber(fullName));
		if (stopOf("highest", "send")(tocMax, a.maxNumber))
			return fail(`the repo's highest number grew to ${tocMax} since the reserve — the TOCTOU re-check refuses the delete`);
		// The DELETE is addressed by the id-resolved CURRENT name: the id is the identity, and the name may
		// have moved since the checks. If the id is already gone here, the repo was deleted out from under
		// us — the crash recovery (the reserve) confirms it.
		const dest = await lastRead("the repo's current name", () => github.identity(fullName));
		if (stopOf("gone", "send")(dest) || stopOf("changed", "send")(approvedRepo, { repo: repoFact(dest) }).is !== "same")
			return fail(goneText());
		// The lists once more: a package published since the last check is in no approval. A set saved without
		// the list was refused before this.
		if (a.approved.linked) {
			const linked = await lastRead("the packages", async () => {
				const got = await github.linkedNow(dest.fullName, a.repoId);
				if (!got.known) throw new Error(got.why);
				return got.linked;
			});
			const grown = stopOf("newPackages", "send")(a.approved.linked, linked);
			if (grown.length > 0)
				return fail(`${newPackagesText(grown)} — the last check refuses the delete. ${whenUnread(single ? "sent" : "drawn")}`);
		}
		// ---- The one save: it checks the ground again and writes `attempted`.
		const sent = await this.store.run(() => {
			const state = this.mustRead();
			const refuseSave = (message: string): never => {
				if (single)
					this.voidHere(
						state,
						`${sentence(message)} The code was used; nothing was deleted and nothing is recorded as sent.`,
						context,
						otpAudit
					);
				throw new ScrubRefusal(message, { scrub: context });
			};
			// When this delete's approval was asked for: a root record since then was never shown with it.
			let asked: string;
			if (single) {
				const r2 = state.reservation;
				if (!r2 || r2.id !== a.reservationId)
					throw new ScrubRefusal("the reservation cleared after its code was used; nothing was deleted and nothing is recorded as sent", {
						scrub: context,
						...(otpAudit ? { otp: otpAudit } : {})
					});
				asked = r2.createdAt;
			} else {
				const grant2 = state.grants.find((g) => g.grantId === a.grantId);
				asked = grant2?.createdAt ?? "";
				if (!grant2 || stopOf("grantOver", "send save")(grant2, this.effectiveNow(state)))
					refuseSave(
						`the grant is no longer live (revoked${grant2?.revoked ? `: ${grant2.revoked}` : ""} or expired) — the attempted write refuses`
					);
			}
			const scrub2 = state.scrubs[a.start.scrub.scrubId];
			if (!scrub2)
				throw new ScrubRefusal("the scrub's record vanished while the delete ran — refusing fail closed", {
					scrub: context,
					...(otpAudit ? { otp: otpAudit } : {})
				});
			const chain2 = this.startedChain(state, a.start)?.chain;
			if (stopOf("noChain", "send save")(chain2) || stopOf("phase", "send save")(chain2, "repo_delete"))
				return refuseSave("the chain is not in the moved-out phase anymore");
			if (stopOf("halted", "send save")(chain2))
				return refuseSave(`the chain is halted: ${this.haltReason(chain2)} — the attempted write refuses`);
			if (stopOf("window", "send save")(chain2))
				return refuseSave("the chain is in the PC window (create attempted, not proven) — the attempted write refuses");
			// Under the store's lock nothing is read: an open move only refuses.
			const waiting = stopOf("moveOpen", "send save")(chain2, this.now(), "Nothing was deleted");
			if (waiting) return refuseSave(waiting);
			const recordedSave = Math.max(recordedBefore, this.recordedInHolding(scrub2));
			if (stopOf("extra", "send save")(holdingNow, recordedSave))
				return refuseSave(holdingExtraText(holdingNow, recordedSave, scrub2, this.holdingName(), this.now()));
			if (stopOf("attemptedSince", "send save")(chain2, a.saw))
				return refuseSave("the chain's delete is already attempted — the attempted write refuses a second record");
			if (!stopOf("sameSession", "send save")(chain2, a.start.session, state, this.effectiveNow(state))) {
				const back = single ? undefined : this.putBack(state, a.grantId, fullName);
				if (back !== undefined) throw new ScrubRefusal(back, { scrub: context });
				return refuseSave(this.sessionEndedText("the attempted write refuses"));
			}
			if (stopOf("rootRecord", "send save")(chain2, asked))
				return refuseSave(
					"root recorded an issue of this repo after this delete was approved — reserve the delete again, which shows the record"
				);
			const attempted = iso(this.now());
			const retries = a.saw !== null ? (chain2.delete.retries ?? 0) + 1 : chain2.delete.retries;
			const unread = a.unread.map(({ id }) => id);
			const added = unread.filter((id) => !(chain2.unreadAtDelete ?? []).includes(id));
			try {
				// Saved with the record of the DELETE: a chain that root retires has the line too.
				const notRead = added.length > 0 ? notReadLine(chain2.oldName, [...(chain2.unreadAtDelete ?? []), ...added]) : undefined;
				if (notRead) this.manualLine(a.start.scrub.scrubId, chain2.oldName, notRead, true);
				this.store.write({
					...state,
					scrubs: {
						...state.scrubs,
						[a.start.scrub.scrubId]: {
							...scrub2,
							chains: scrub2.chains.map((c) =>
								!chainOver(c) && c.oldId === chain2.oldId
									? {
											...c,
											...(c.snapshot ? { snapshot: { ...c.snapshot, pulls: { ...c.snapshot.pulls, ...a.pulls } } } : {}),
											delete: { attempted, confirmed: c.delete.confirmed, retries },
											deleteSent: [...(c.deleteSent ?? []), attempted],
											// Every DELETE's: an earlier one may be the one that took the repo.
											...(unread.length > 0 ? { unreadAtDelete: [...(c.unreadAtDelete ?? []), ...added] } : {})
										}
									: c
							)
						}
					}
				});
			} catch (err) {
				throw new ScrubRefusal(
					`the attempted record could not be saved (${errMessage(err)}). Nothing was sent. ${single ? "The code was used; reserve the delete again." : "The batch item is used up; reserve the delete on its own."}`,
					{ scrub: context, ...(otpAudit ? { otp: otpAudit } : {}) }
				);
			}
			return { attempted, added, retriesUsed: (retries ?? 0) >= 1, ownerType: chain2.ownerType ?? a.ownerType };
		});
		// The one message for a DELETE that did not clearly succeed. Facts only: GitHub's answer as it came,
		// what the read after it saw, and always the same step (wait, then reserve the delete).
		const time = iso(openUntil(sent.attempted));
		const answerText = (deleteErr: unknown): string => {
			const status = answerStatus(deleteErr);
			return status !== undefined ? `GitHub answered ${status}.` : "No answer came from GitHub.";
		};
		const notDone = (deleteErr: unknown, readErr?: { err: unknown }): string => {
			const seen = readErr
				? `the repo could not be read afterwards: the delete's follow-up read failed (${errMessage(readErr.err)}) — the record stays attempted`
				: "the repo is still there";
			const answer = answerText(deleteErr);
			const next = sent.retriesUsed
				? `The one retry is used. After ${time}, reserve the delete: if the repo is gone, that confirms it; if it is still there, delete it on GitHub, then reserve the delete again.`
				: `After ${time}, reserve the delete again: if the repo is gone, that confirms it.`;
			return `the delete failed (${errMessage(deleteErr)}) — ${seen}. ${answer} Until ${time} do nothing: no abort, and no deleting, renaming or transferring the repo by hand. ${next} Before repo_create, look at the repo.`;
		};
		// The crash point: the delete is on disk as `attempted`, the call has not run.
		await crashPoint("delete-attempted");
		let deleteFailed: { err: unknown } | undefined;
		// Ends the refusal where the refused DELETE's entry is still on the chain.
		let kept = "";
		try {
			await github.repoDelete(dest.fullName);
		} catch (err) {
			deleteFailed = { err };
			// GitHub clearly refused it (404, 422, 429, a rate-limit 403): nothing was written, so its entry goes at once.
			// `attempted` stays for the retry.
			// A save that fails leaves the entry, which holds abort back: GitHub's answer is still reported, with the way out.
			if (this.isRefundable(err))
				kept = await this.savingAfter(
					(state) => {
						this.changeStartedChain(state, a.start, (c) => withoutUnread(withoutOwnDelete(c, sent.attempted), sent.added));
						return "";
					},
					(why) => {
						const left = openDeletes({ deleteSent: [sent.attempted] }, this.now());
						const way = left ? ` ${askRootForDelete(a.start.chain, left)}` : "";
						return ` The entry of this DELETE, sent ${sent.attempted}, could not be taken off the chain (${why}), so abort is refused while it is there.${way}`;
					}
				);
			// A 404 on the DELETE is NOT confirmation on its own: the record confirms only when the repo
			// with the old id is really gone. A follow-up read that fails settles nothing.
			const gone = await (async () => {
				try {
					return await github.identity(fullName);
				} catch (readErr) {
					return fail(`${notDone(err, { err: readErr })}${kept}`);
				}
			})();
			// M-E (round 4): only a 404 confirms here — a different id at the name means the delete's
			// outcome is not settled (the old repo may live renamed).
			if (gone && gone.id !== a.repoId)
				throw new ScrubRefusal(
					`a different repo (id ${gone.id}) sits at ${fullName} — the delete's outcome is not settled; the record stays attempted. Remove the repo at the name, or retire the chain.${kept}`,
					{ scrub: context, ...(otpAudit ? { otp: otpAudit } : {}) }
				);
			if (gone) return fail(`${notDone(err)}${kept}`);
			// The name is gone: the goal state is reached, the record confirms below.
		}
		// The crash point: GitHub answered the delete, the `confirmed` record has not run.
		await crashPoint("delete-confirmed");
		// Round-DC: the listing can lag just after a delete, so the record confirms only once the old id is
		// absent from the owner's complete repo list, after a short wait. Until then it stays attempted.
		await this.sleep(2_000); // the design's "short wait": a delete can lag the list a moment
		const where = await whereIs(this.gh, { owner: a.owner, id: a.repoId, name: fullName, ownerType: sent.ownerType }, { name: "notread" });
		if (where.is !== "gone") {
			const followUp = where.list;
			// "The delete landed" is said only when the DELETE itself succeeded. After a failed DELETE the name is
			// gone, which is all that is known: GitHub's answer comes first, and the next step follows the repo's
			// current name (when the list shows it) and the retry.
			if (!deleteFailed)
				return fail(`the delete landed, but ${this.unconfirmedDeleteWhy(followUp.present, followUp.complete, followUp.capHit)}`);
			return fail(
				`the delete failed (${errMessage(deleteFailed.err)}) — ${answerText(deleteFailed.err)} The name ${fullName} is gone, but ${this.unconfirmedDeleteWhy(
					followUp.present,
					followUp.complete,
					followUp.capHit,
					followUp.currentFullName,
					sent.retriesUsed,
					fullName
				)}`
			);
		}
		await this.savingAnswer("", (state) => {
			const fresh = (message: string): ScrubRefusal =>
				new ScrubRefusal(message, { scrub: context, ...(otpAudit ? { otp: otpAudit } : {}) });
			const scrub2 = state.scrubs[a.start.scrub.scrubId];
			if (!scrub2) throw fresh("the scrub's record vanished while the delete ran — refusing fail closed");
			const chain2 = this.startedChain(state, a.start)?.chain;
			if (!chain2)
				throw fresh("the chain vanished while the delete ran — the delete was sent and the repo is gone, and nothing was recorded");
			// The final write re-checks the phase under the mutex: a delete confirms only on a moved-out chain.
			if (chain2.phase !== "moved-out")
				throw fresh(`the chain is not in the moved-out phase anymore (it is ${chain2.phase}) — the delete's record does not confirm`);
			// The reservation clears only if it is this call's own.
			const own = single && state.reservation?.id === a.reservationId;
			try {
				this.store.write({
					...state,
					...(own ? { reservation: null, cooldownUntilMs: this.effectiveNow(state) + this.limits.cooldownSeconds * 1000 } : {}),
					scrubs: {
						...state.scrubs,
						[a.start.scrub.scrubId]: {
							...scrub2,
							chains: scrub2.chains.map((c) =>
								!chainOver(c) && c.oldId === chain2.oldId ? confirmDelete(c, this.now(), deleteFailed === undefined) : c
							)
						}
					}
				});
			} catch (err) {
				const refusal = fresh(
					`the delete was sent and the repo is gone, but its confirmed record could not be saved (${errMessage(err)}). ${
						single ? "Reserve the delete again: that confirms it." : "Reserve the delete on its own: that confirms it."
					}`
				);
				throw Object.assign(refusal, { cause: err });
			}
		});
		return {
			result: single
				? { deleted: fullName, repoId: a.repoId, phase: "deleted" }
				: { deleted: fullName, repoId: a.repoId, phase: "deleted", grantId: a.grantId },
			audit: { ...context, ...(single ? {} : { chain: fullName }), target: `${fullName} (id ${a.repoId})` },
			...(single && otpAudit ? { otp: otpAudit } : {})
		};
	}

	/** The delete draw's step (§3c): §5's steps 2 to 5 — the last reads, the attempted record, the
	 * DELETE, the lag-aware confirmation, all in `sendDelete`. §5's step 1 (the code) is the one
	 * thing skipped; the per-step rules govern the ground (the crash path, the one retry
	 * through a fresh §3b reserve). No reservation is cleared and no cooldown runs. */
	private async drawDeleteStep(
		grant: BatchGrantRecord,
		item: BatchGrantItem,
		caller: Caller,
		context: ScrubAudit,
		chain: ChainRecord,
		pulls: Record<string, PullState>
	): Promise<ScrubCallOutcome> {
		void caller;
		return this.sendDelete({
			mode: "draw",
			fullName: item.name,
			repoId: item.id,
			owner: item.name.split("/")[0] ?? "",
			start: { scrub: { scrubId: grant.scrubId }, chain, session: chain.sessions.at(-1) },
			maxNumber: chain.maxNumber,
			pulls,
			saw: chain.delete.attempted,
			context,
			grantId: grant.grantId,
			ownerType: chain.ownerType,
			approved: item.destructionSet,
			unread: item.unread ?? []
		});
	}

	/** The npm_ack draw's step (§3c): the §6 registry check re-run against the item's
	 * recorded package list, then the ack recorded on the chain. No upstream write. */
	private async drawNpmAckStep(
		grant: BatchGrantRecord,
		item: BatchGrantItem,
		caller: Caller,
		context: ScrubAudit,
		started: ChainRecord
	): Promise<ScrubCallOutcome> {
		const github = this.github;
		if (!github) throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker", { scrub: { action: "batch_draw" } });
		const provenance = await github.npmProvenance(item.name);
		const covered = stillApproved(approvedItem(grant.step, item), { provenance });
		const leftOut = changedNames(covered);
		if (leftOut.length > 0) throw new ScrubRefusal(ackShortText(item.name, leftOut), { scrub: context });
		await this.store.run(() => {
			const state = this.mustRead();
			const scrub = state.scrubs[grant.scrubId];
			if (!scrub) throw new ScrubRefusal("the scrub's record vanished while the draw ran", { scrub: context });
			const chain = this.startedChain(state, { scrub: { scrubId: grant.scrubId }, chain: started })?.chain;
			if (!chain || chain.phase !== "moved-out")
				throw new ScrubRefusal("the chain is not in the moved-out phase anymore", { scrub: context });
			// The CAS re-checked the halt at the draw's start; the ack write re-checks under
			// the mutex — a halt landing between the two refuses the record (the other
			// step sections do the same).
			if (isHalted(chain))
				throw new ScrubRefusal(`the chain is halted: ${this.haltReason(chain)} — the ack write refuses`, { scrub: context });
			if (ackCovers(chain.npmAck, provenance)) throw new ScrubRefusal("the npm ack is already recorded", { scrub: context });
			if (!this.startSessionLive(state, chain, started.sessions.at(-1)))
				throw new ScrubRefusal(this.putBack(state, grant.grantId, item.name) ?? this.sessionEndedText("the ack write refuses"), {
					scrub: context
				});
			this.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					[grant.scrubId]: {
						...scrub,
						chains: scrub.chains.map((c) =>
							!chainOver(c) && c.oldId === chain.oldId
								? { ...c, npmAck: { acknowledgedAt: iso(this.now()), packages: item.packages ?? [] } }
								: c
						)
					}
				}
			});
		});
		return {
			result: { acked: item.name, packages: item.packages ?? [], grantId: grant.grantId },
			audit: { ...context, chain: item.name, target: `${item.name} (id ${item.id})` }
		};
	}

	/** `cancel` (design #291 §3b, H1): withdraw the reservation, keep the slot until the original expiry plus the cooldown. */
	private async cancel(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const reservationId = str(rawArgs.reservationId);
		const token = str(rawArgs.scrubToken);
		if (!reservationId || !token)
			throw new ScrubRefusal('scrub cancel needs "reservationId" and "scrubToken"', { scrub: { action: "cancel" } });
		const tokenHash = hashToken(token);
		return this.store.run(() => {
			let state = this.mustRead();
			state = this.lapse(state);
			const r = state.reservation;
			if (!r) throw new ScrubRefusal("no reservation is pending — nothing to cancel", { scrub: { action: "cancel" } });
			const cancelContext: ScrubAudit = {
				action: "cancel",
				...(r.kind === "open" ? { scrubId: r.scrubId } : {}),
				session: r.session,
				target: `${r.owner}/${r.repo}`
			};
			if (r.id !== reservationId) throw new ScrubRefusal("no pending reservation with this id", { scrub: cancelContext });
			if (caller.user !== r.agent) throw new ScrubRefusal(`the pending reservation belongs to agent ${r.agent}`, { scrub: cancelContext });
			if (r.tokenHash !== tokenHash)
				throw new ScrubRefusal("the scrub token does not match the pending reservation", { scrub: cancelContext });
			// The slot stays held until the reservation's original expiry (every reservation the
			// user has seen holds the slot that long), then the cooldown runs (design #291 §3b, H1).
			const cooldownUntil = Date.parse(r.expiresAt) + this.limits.cooldownSeconds * 1000;
			this.store.write({ ...state, reservation: null, cooldownUntilMs: cooldownUntil });
			// A running call that has used this approval learns it was withdrawn (an open then refuses).
			const running = this.running.get(r.id);
			if (running) running.cancelled = true;
			const audit: ScrubAudit = {
				action: "cancel",
				...(r.kind === "open" ? { scrubId: r.scrubId } : {}),
				session: r.session,
				target: `${r.owner}/${r.repo}`
			};
			return {
				result: {
					cancelled: r.id,
					kind: r.kind,
					repo: `${r.owner}/${r.repo}`,
					slotHeldUntil: r.expiresAt,
					cooldownUntil: iso(cooldownUntil),
					...(r.spentAt !== undefined ? { note: "Its code was already used. A delete that was already sent isn't stopped by this." } : {})
				},
				audit
			};
		});
	}

	/** `pending` (design #291 §3b): the slot's holder; the reservation id only for the right scrub token. */
	private pending(rawArgs: Record<string, unknown>, caller: Caller): ScrubCallOutcome {
		const state = this.mustRead();
		const r = state.reservation;
		// The caller's grants (§3c): only the grants whose recorded approving agent matches
		// this Linux user, with each item's status — the same view session_status shows.
		const grants = state.grants
			.filter((g) => g.agent === caller.user)
			.map((g) => ({
				grantId: g.grantId,
				step: g.step,
				scrubId: g.scrubId,
				session: g.session,
				expiresAt: g.expiresAt,
				revoked: g.revoked ?? null,
				items: g.items.map(itemView)
			}));
		if (!r) return { result: { reservation: null, grants }, audit: { action: "pending" } };
		const now = this.effectiveNow(state);
		const view = {
			kind: r.kind,
			repo: `${r.owner}/${r.repo}`,
			agent: r.agent,
			session: r.session,
			createdAt: r.createdAt,
			expiresAt: r.expiresAt,
			expired: Date.parse(r.expiresAt) <= now
		};
		const token = rawArgs.scrubToken;
		if (token === undefined || token === null || token === "")
			return {
				result: { reservation: view, grants },
				audit: { action: "pending", session: r.session, target: `${r.owner}/${r.repo}` }
			};
		if (typeof token !== "string" || hashToken(token) !== r.tokenHash)
			throw new ScrubRefusal("the scrub token does not match the pending reservation", {
				scrub: {
					action: "pending",
					...(r.kind === "open" ? { scrubId: r.scrubId } : {}),
					session: r.session,
					target: `${r.owner}/${r.repo}`
				}
			});
		return {
			result: { reservation: { ...view, id: r.id }, grants },
			audit: { action: "pending", ...(r.kind === "open" ? { scrubId: r.scrubId } : {}), session: r.session, target: `${r.owner}/${r.repo}` }
		};
	}

	/**
	 * `session_open` (design #291 §3b/§4/§4a): consume the open reservation and open the
	 * chain's next session. The binding is three-way — the reservation's session name
	 * (exact), the reserving broker connection and the scrub token — and the name is
	 * checked before the code is spent. Following reserve's pattern, the GitHub reads run
	 * OUTSIDE the store mutex (each bounded by its timeout, a failure refusing with the reservation
	 * kept), and the mutex is taken only for the re-checks, the code spend and the
	 * writes — so a slow read can never wedge another session's ops.
	 *
	 * The approval is saved as used BEFORE the code is checked (`useApproval`): once the code
	 * has been accepted, the reservation can never be consumed again, whatever happens to the
	 * open — a failed final write leaves a spent reservation that every later consume
	 * refuses. If the "used" mark itself cannot be saved, no code is checked and the
	 * reservation is voided.
	 */
	private async sessionOpen(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const reservationId = str(rawArgs.reservationId);
		const sessionName = str(rawArgs.session);
		const token = str(rawArgs.scrubToken);
		const otp = rawArgs.otp;
		if (!reservationId || !sessionName || !token)
			throw new ScrubRefusal(
				'scrub session_open needs "reservationId", "session" (the exact name the reserve was made with) and "scrubToken"',
				{ scrub: { action: "session_open" } }
			);
		if (!this.gate?.authorizeOnce)
			throw new ScrubRefusal("scrub's single-use gate is not wired on this broker", { scrub: { action: "session_open" } });
		if (!this.github) throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker", { scrub: { action: "session_open" } });
		const github = this.github;
		const tokenHash = hashToken(token);

		// ---- Outside the mutex: identify the reservation. A call that names the wrong
		// reservation, or presents the wrong token, is refused WITHOUT voiding — it never
		// identified the pending reservation, so it cannot be a legitimate retry either.
		const pre = this.store.read();
		if (!pre.ok)
			throw new ScrubRefusal(unusableState(pre, "run"), {
				scrub: { action: "session_open" }
			});
		const r = pre.state.reservation;
		const pendingContext: ScrubAudit = r
			? {
					action: "session_open",
					...(r.kind === "open" ? { scrubId: r.scrubId } : {}),
					session: r.session,
					target: `${r.owner}/${r.repo}`
				}
			: { action: "session_open" };
		if (!r) throw new ScrubRefusal("no reservation is pending — reserve first, and give one code for it", { scrub: pendingContext });
		if (r.id !== reservationId) throw new ScrubRefusal("no pending reservation with this id", { scrub: pendingContext });
		if (r.tokenHash !== tokenHash)
			throw new ScrubRefusal("the scrub token does not match the pending reservation", { scrub: pendingContext });
		// From here the caller is legitimate: a refusal voids the reservation (design #291 §3b, H2), through a short
		// mutex section, never across I/O. What couldn't be read or compared before the code refuses and keeps it.
		const context: ScrubAudit = {
			action: "session_open",
			...(r.kind === "open" ? { scrubId: r.scrubId } : {}),
			session: r.session,
			target: `${r.owner}/${r.repo}`
		};
		const refuse: (message: string, otpAudit?: OtpAudit) => Promise<never> = (message, otpAudit) =>
			this.voidAndRefuse(r.id, message, context, otpAudit);
		// A spent reservation (its code was accepted but the open failed) is never consumable again.
		if (r.spentAt !== undefined)
			return refuse("this reservation's code was already spent (an earlier open failed after the spend); reserve again");
		// An expired reservation is refused before any read.
		await this.refuseIfExpired(pre.state, r, context);
		if (r.kind !== "open")
			return refuse(`reservation ${r.id} is a ${r.kind} reservation, not an open one — an open code never deletes or acks`);
		const openReservation = r;
		if (caller.user !== r.agent) return refuse(`the reservation belongs to agent ${r.agent}, not ${caller.user}`);
		if (!caller.connection || caller.connection !== r.connectionId)
			return refuse(
				"the reservation is bound to the connection that reserved it — a reconnect or another session cannot consume it; recover it with pending + cancel"
			);
		// The session name, exact, before the code is spent (design #291 §3b).
		if (sessionName !== r.session)
			return refuse(`the session name does not match the reservation — the reserve was made for "${r.session}" (self-reported)`);

		// Another action on this repo refuses the open before anything is read, and leaves the
		// reservation pending. A repeated session_open goes on to the "already spent" answer.
		this.refuseOtherThanOpen(r.repoId, r.id, context);
		// The chain a continuation starts on: the section after the reads opens a session in it
		// and no other.
		const started = openReservation.continuation
			? this.findUnfinishedChain(pre.state.scrubs[openReservation.scrubId]?.chains ?? [], (c) => c.oldId === r.repoId)
			: undefined;
		if (openReservation.continuation && !started)
			return refuse(
				`no unfinished chain of scrub ${openReservation.scrubId} at ${r.owner}/${r.repo} — a continuation names an existing chain`
			);
		const startNonce = started?.nonce;
		// The reads, outside the mutex (fix: up to five of them used to hold it).
		//
		// A CONTINUATION whose repo is GONE (the chain is past the delete — the design's
		// crash recovery) has no live repo to re-read: the growth check and the id check are
		// meaningless against a deleted repo, and the chain's own records are the authority.
		// The identity read answers 404 there; any other error of the read refuses and keeps the reservation.
		const fullName = `${r.owner}/${r.repo}`;
		// A 404 is not a failure: the seam answers it with undefined, which the continuation path below handles.
		const identity: RepoIdentity | undefined = await this.approvalRead(
			context,
			() => github.identity(fullName),
			(err) => `the repo could not be re-read at open (${err})`
		);
		if (stopOf("gone", "session_open")(identity) && !openReservation.continuation)
			return refuse(`the repo could not be re-read at open (${fullName}) — the code is not spent`);
		const destruction: DestructionSet = identity
			? await this.approvalRead(
					context,
					() => github.destructionSet(fullName, r.repoId),
					(err) => `the destruction set could not be re-read (${err})`
				)
			: // Nothing live to grow: the reservation's own set stands.
				openReservation.destructionSet;
		if (identity) {
			const still = stopOf("changed", "session_open")(approvedOf(openReservation), { repo: repoFact(identity) });
			const moved = changedNames(still);
			if (moved.includes("name")) return refuse(`the repo could not be re-read as ${fullName} at open`);
			// The id is the reservation's anchor (design #291 §3): a delete and recreate of
			// the name inside the hold must not spend the code against the squatter. A
			// CONTINUATION defers to the section below — the chain's recorded NEW id is the
			// legitimate live id after the create (design §3's re-GET on continuation).
			if (moved.includes("id"))
				return refuse(
					`the live repo at ${fullName} is id ${identity.id}, not the reserved id ${openReservation.repoId} — the name changed hands since the reserve`
				);
		}
		// The holding reads only when the lock is not already held: a continuation whose
		// scrub holds the lock doesn't depend on them.
		const lockHeld = pre.state.scrubs[openReservation.scrubId]?.holdingLock != null;
		const issues = lockHeld
			? undefined
			: await this.approvalRead(
					context,
					() => github.holdingIssues(),
					(err) => `the holding repo's issue count could not be read (${err})`
				);
		const marker = lockHeld
			? undefined
			: await this.approvalRead(
					context,
					() => github.holdingMarker(),
					(err) => `the holding lock marker could not be read (${err})`
				);
		// A first open also reads the chain's maxNumber (design #291 §3) — outside the mutex.
		const maxNumber = openReservation.continuation
			? undefined
			: await this.approvalRead(
					context,
					() => github.maxIssueNumber(fullName),
					(err) => `the repo's highest issue number could not be read (${err})`
				);

		// ---- The short section: the checks, the approval used, the chain written. From the moment
		// the approval is used until the call ends, a repeated call can't take the reservation
		// away from this one (`running`).
		const run = { cancelled: false };
		let release: (() => void) | undefined;
		try {
			const section1 = await this.voidIfUnsaved(r.id, () =>
				this.openSection(
					caller,
					sessionName,
					tokenHash,
					otp,
					r,
					context,
					fullName,
					destruction,
					identity,
					issues,
					marker,
					maxNumber,
					run,
					startNonce
				)
			);
			release = section1.release;
			// The marker write for the acquire (design #291 §4a): after the store and outside the
			// store mutex, logged, retried once, and never blocking the scrub. The content is
			// built inside the mutex from the store's committed state (review item 7).
			if (section1.acquired) await this.markers.sync({ wait: true });
			// The snapshot (design #291 §4b): the chain's FIRST session takes it, every kind plus
			// the per-issue lock and pin state, recorded only when every read succeeded — a
			// failed read fails the open, and the code stays spent (the recovery is a
			// continuation reserve, which retakes it).
			let snapshot: SnapshotRead | undefined;
			if (section1.firstOpen) {
				try {
					snapshot = await this.gh.readSnapshot(fullName, r.repoId);
				} catch (err) {
					throw new ScrubRefusal(
						`the snapshot read failed (${errMessage(err)}) — the open failed and the code is spent; the recovery is a continuation reserve (it retakes the snapshot)`,
						{ scrub: context, otp: section1.otpAudit }
					);
				}
			}
			const opened = await this.openConsume(openReservation, section1, fullName, snapshot);
			const switched = await this.switchAtOpen(openReservation.scrubId, opened.chain, "session_open", section1.context, section1.otpAudit);

			// The marker write for the phase change to snapshotted.
			return { result: { ...opened.result, ...switched }, audit: opened.audit, otp: opened.otp };
		} finally {
			// Only this call's own entry: a refused repeated call never took the reservation's.
			if (this.running.get(r.id) === run) this.running.delete(r.id);
			release?.();
		}
	}

	/** Makes the chain's repo private where it reads as public and the owner approved that; the one place that does. The
	 * original's branch protection is saved or named first, and `asked` before the request: "it was public" is never lost. */
	private async switchPrivate(scope: StartScope, action: string): Promise<Switched> {
		let chain = this.resolveSentScope(this.mustRead(), action, scope, "nothing more was done").chain;
		let which = whichRepo(chain);
		const name = chain.oldName;
		let live: RepoIdentity | undefined;
		const look = (): Promise<RepoPrivacy> => repoPrivacy(chain, async () => (live = await this.gh.identity(name)), which);
		const settled = (privacy: RepoPrivacy): Switched | undefined => {
			if (privacy === "public") return undefined;
			if (privacy === "private") return { is: "done" };
			return { is: "not", why: `Can't tell whether ${name} is private (${escapeText(privacy.unread)}).` };
		};
		let privacy = await look();
		const before = settled(privacy);
		if (before) return before;
		if (live?.fork)
			return { is: "not", why: `${name} is a public fork, which GitHub can't make private, so no issue leaves it.`, stuck: true };
		if (chain.private?.approved === undefined)
			return {
				is: "not",
				why: `${name} is public, and no issue leaves a public repo. Reserve a further session: its approval covers making the repo private.`
			};
		await copiesBeforePrivate(chain);
		// The slot comes before the last reads. The chain may have been halted or ended during the wait.
		await this.pacer.acquire();
		chain = this.resolveSentScope(this.mustRead(), action, scope, "nothing more was done").chain;
		which = whichRepo(chain);
		// The protection is read before the look, so that a list taken from a repo made private meanwhile isn't believed.
		const read = which === "original" ? (await Promise.allSettled([this.gh.readProtection(name)]))[0] : undefined;
		privacy = await look();
		const after = settled(privacy);
		if (after) return after;
		if (!live) return { is: "not", why: `Can't tell whether ${name} is private (the repo couldn't be read).` };
		if (read) {
			const why = await this.protectionBeforePrivate(scope, action, read);
			if (why !== undefined) return { is: "not", why };
		}
		const noted = which === "original" ? await this.noteAsked(scope, action) : undefined;
		const fullName = live.fullName;
		const row = { action, what: "made the repo private", repo: fullName, scrubId: scope.scrub.scrubId, chain: name };
		let said: string | undefined;
		let refused = false;
		try {
			await ownWrite(row, () => this.gh.makePrivate(fullName));
		} catch (err) {
			// Whatever the answer was, the reads below decide. A clear refusal is told apart from no answer.
			said = cleanHaltText(errMessage(err), 200);
			refused = errStatus(err) === 422 || this.isForbidden(err);
		}
		for (const wait of [0, 2000, 5000]) {
			if (wait > 0) await this.sleep(wait);
			privacy = await look();
			if (privacy === "private") break;
		}
		if (privacy === "private") {
			if (which === "original")
				await this.savePrivate(scope, action, (record) => ({ ...record, asked: record.asked ?? iso(this.now()), at: iso(this.now()) }));
			return { is: "done" };
		}
		const reason = said === undefined ? "" : ` (${said})`;
		if (!refused || privacy !== "public") return { is: "not", why: `${name} still doesn't read as private${reason}. ${tryAgain(action)}` };
		// Nothing was switched, so this call's own note goes, unless another call switched meanwhile.
		if (noted !== undefined)
			await this.savePrivate(scope, action, (record) => {
				const { asked, ...rest } = record;
				return asked === noted && rest.at === undefined ? rest : record;
			});
		const told = `GitHub refused to make ${name} private${reason}.`;
		const ended = which === "original" ? await this.endUnmoved(scope, action) : undefined;
		if (!ended) return { is: "not", why: told, stuck: true };
		const settings = `https://github.com/organizations/${name.split("/")[0]}/settings/member_privileges`;
		const release = ended.last ? " It was the scrub's last chain: lock_release releases the holding lock." : "";
		return {
			is: "ended",
			why: `${told} No issue had moved, so its scrub ended. If that is why: let the scrub token change whether a repo is public (${settings}), then reserve again.${release}`
		};
	}

	/** The switch, where one is due, and then the reading of what it changed. */
	private async ensurePrivate(scope: StartScope, action: string): Promise<Switched> {
		const got = await this.switchPrivate(scope, action);
		if (got.is === "done") await this.readSwitched(scope, action);
		return got;
	}

	/** Before the switch: saves that it was asked for and drops the earlier reading and delete approvals. Gives a newly noted time. */
	private async noteAsked(scope: StartScope, action: string): Promise<string | undefined> {
		return this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveSentScope(state, action, scope, "nothing more was done");
			const { chain } = scope2;
			const noted = chain.private?.asked === undefined ? iso(this.now()) : undefined;
			const voided = this.withoutDeletes(state, chain, "the repo was made private again after this approval; reserve the delete again");
			const record = noted === undefined ? chain.private : { ...chain.private, asked: noted };
			let next = chain;
			if (chain.snapshot) {
				const { switched: _, ...rest } = chain.snapshot;
				next = withSnapshot(chain, rest);
			}
			this.writeChain(voided, scope2.scrub.scrubId, { ...next, ...(record ? { private: record } : {}) });
			return noted;
		});
	}

	/** The state without the delete's approvals of a chain. */
	private withoutDeletes(state: ScrubState, chain: ChainRecord, why: string): ScrubState {
		const now = this.effectiveNow(state);
		return withoutDeleteApprovals(state, chain, now, now + this.limits.cooldownSeconds * 1000, why);
	}

	/** Saves what the switch changed, where that isn't saved yet: with a switch, or at the next call that needs a private repo. */
	private async readSwitched(scope: StartScope, action: string): Promise<void> {
		const chain = this.resolveSentScope(this.mustRead(), action, scope, "nothing more was done").chain;
		const { snapshot, oldName } = chain;
		if (whichRepo(chain) !== "original" || !wasPublic(chain) || !snapshot?.settings || snapshot.switched) return;
		if ((await repoPrivacy(chain, () => this.gh.identity(oldName), "original")) !== "private") return;
		let now: SavedSettings;
		try {
			now = await this.gh.readSettings(oldName);
		} catch {
			// Nothing is saved, so the next call reads again and the delete refuses meanwhile.
			return;
		}
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveSentScope(state, action, scope, "nothing more was done");
			const current = scope2.chain.snapshot;
			if (!current?.settings || current.switched || current.takenAt !== snapshot.takenAt) return;
			const switched = { at: iso(this.now()), settings: switchedRows(current.settings, now) };
			const changed = Object.keys(switched.settings).length > 0;
			const why = "what the switch to private changed was read after this approval; reserve the delete again";
			const voided = changed ? this.withoutDeletes(state, scope2.chain, why) : state;
			this.writeChain(voided, scope2.scrub.scrubId, withSnapshot(scope2.chain, { ...current, switched }));
		});
	}

	/** What a delete's approval says the switch to private changed or took. */
	private switchLost(scrubId: string, chain: ChainRecord | undefined, set: DestructionSet): string[] {
		if (!chain) return [];
		const holds = holdsListed(this.store.path, scrubId, chain);
		return lostToSwitch(chain, set, (text) => listedMark(holds, text));
	}

	/** Why the original's branch protection doesn't let the switch go on, or undefined. A new reading is saved. */
	private async protectionBeforePrivate(
		scope: StartScope,
		action: string,
		read: PromiseSettledResult<Answer>
	): Promise<string | undefined> {
		const chain = this.resolveSentScope(this.mustRead(), action, scope, "nothing more was done").chain;
		const name = chain.oldName;
		const saved = chain.snapshot?.settings;
		if (!saved) return `${name} stays public: its settings aren't saved yet. Run settings_snapshot. ${tryAgain(action)}`;
		const named = chain.private?.unread?.includes(PROTECTION) === true;
		const unread = (why: string): string =>
			`${name} stays public: its branch protection could not be read (${why}). Run settings_snapshot, or reserve a further session with unread: ["${PROTECTION}"].`;
		if (read.status === "rejected") return unread(cleanHaltText(errMessage(read.reason), 200));
		const answer = read.value;
		const gap = gapOf(PROTECTION, answer);
		if (gap) return named ? undefined : unread(gap.why);
		const next = keptProtection(chain.private?.asked !== undefined, saved, { ...saved, [PROTECTION]: answer }, true) ?? saved;
		if (settingsChanged(saved, next) === undefined) return undefined;
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveSentScope(state, action, scope, "nothing more was done");
			const snapshot = scope2.chain.snapshot;
			if (snapshot) this.writeChain(state, scope2.scrub.scrubId, withSnapshot(scope2.chain, { ...snapshot, settings: next }));
		});
		const before = saved[PROTECTION];
		// What the approval accepted as unread can be read after all: there was nothing to compare with.
		if (named && before && gapOf(PROTECTION, before)) return undefined;
		const patterns = changedPatterns(before, answer);
		const which = patterns.length > 0 ? ` (${escapeText(patterns.join(", "))})` : "";
		return `${name} stays public: branch protection changed since it was read${which}. The new reading is saved. ${tryAgain(action)}`;
	}

	/** Saves what `change` makes of the chain's record of the switch. */
	private async savePrivate(scope: StartScope, action: string, change: (record: PrivateRecord) => PrivateRecord): Promise<void> {
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveSentScope(state, action, scope, "nothing more was done");
			this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, private: change(scope2.chain.private ?? {}) });
		});
	}

	/** Ends a chain with no issue in holding as `aborted`, inside a section. */
	private endAborted(state: ScrubState, scrubId: string, chain: ChainRecord): ReturnType<typeof archiveNotice> {
		const ended = endChain(chain, "aborted", state, this.now());
		const archive = this.abortedArchive(scrubId, ended);
		this.writeChain(state, scrubId, ended);
		// Abort ends coverage (§3c): the chain's ready items drop from every grant
		// (dropped: aborted), so a later chain on the same repo needs fresh approval.
		// The write reads FRESH: the section's own state is stale after writeChain.
		const fresh = this.mustRead();
		const grants = fresh.grants.map((g) => ({
			...g,
			items: g.items.map((i) =>
				i.status === "ready" && (i.id === chain.oldId || i.name.toLowerCase() === chain.oldName.toLowerCase())
					? { ...i, status: "dropped" as const, reason: "aborted" }
					: i
			)
		}));
		this.store.write({ ...fresh, grants });
		return archive;
	}

	/** Ends the chain as `aborted` where nothing has a record of a move and no delete can finish; `last`: no other chain. */
	private async endUnmoved(scope: StartScope, action: string): Promise<{ last: boolean } | undefined> {
		return this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveSentScope(state, action, scope, "nothing more was done");
			const { chain } = scope2;
			if (Object.keys(chain.movedOut).length > 0) return undefined;
			if (chain.delete.attempted !== null || openDeletes(chain, this.now()) || this.deleteInFlight(state, chain)) return undefined;
			this.endAborted(state, scope2.scrub.scrubId, chain);
			const chains = this.mustRead().scrubs[scope2.scrub.scrubId]?.chains ?? [];
			return { last: chains.every((c) => c.oldId === chain.oldId || chainOver(c)) };
		});
	}

	/** An opening's own switch, where its approval covers one: what to add to its result. */
	private async switchAtOpen(
		scrubId: string,
		chain: ChainRecord,
		action: string,
		context: ScrubAudit,
		otp?: OtpAudit
	): Promise<{ visibility?: string; takeover?: string }> {
		const why = chain.private?.kept?.why;
		const takeover = why === undefined ? {} : { takeover: why };
		// A recreated repo is switched only right before an issue moves back: the owner makes it public once the walk is done.
		// Without the approval there is nothing to switch. After a sent delete no retake can read, so this opening does.
		if (whichRepo(chain) !== "original" || (chain.private?.approved === undefined && chain.delete.attempted === null)) return takeover;
		let got: Switched;
		try {
			got = await this.ensurePrivate({ scrub: { scrubId }, chain }, action);
		} catch (err) {
			// The session is open and its code used: a failure is said, not thrown. A refusal says itself what holds now.
			const next = err instanceof ScrubRefusal ? "" : ` ${tryAgain(action)}`;
			return { visibility: `The switch to private is not finished (${cleanHaltText(errMessage(err), 200)}).${next}`, ...takeover };
		}
		if (got.is === "ended") throw new ScrubRefusal(got.why, { scrub: context, ...(otp ? { otp } : {}) });
		return got.is === "not" ? { visibility: got.why, ...takeover } : takeover;
	}

	/** Before a move out: it goes on only from a repo that reads as private. */
	private async requirePrivate(scope: StartScope, action: string, context: ScrubAudit): Promise<void> {
		const got = await this.ensurePrivate(scope, action);
		if (got.is !== "done") throw new ScrubRefusal(got.is === "not" ? `${got.why} No issue was moved.` : got.why, { scrub: context });
	}

	/** Before a move back: a public repo is made private again where that was approved, or `why` says why not. */
	private async privateForReturn(
		scope: StartScope & { chain: ChainRecord },
		action: string,
		context: ScrubAudit,
		privacy: RepoPrivacy
	): Promise<{ privacy: RepoPrivacy; why?: string; stuck?: boolean }> {
		if (privacy !== "public" || scope.chain.private?.approved === undefined) return { privacy };
		const got = await this.ensurePrivate(scope, action);
		if (got.is === "done") return { privacy: "private" };
		return { privacy, why: got.why, stuck: got.is === "not" && got.stuck === true };
	}

	/** What an opening's reserve reads of a public original before any code: the token's right, and the branch protection. */
	private async openingPrivacy(
		identity: RepoIdentity | undefined,
		original: boolean,
		first: boolean,
		unread: string[],
		prefix: string
	): Promise<OpeningPrivacy> {
		const refused = (text: string): ScrubRefusal =>
			new ScrubRefusal(`${prefix}${text} Nothing was reserved.`, { scrub: { action: "reserve" } });
		if (!original || identity?.private !== false || identity.fork) {
			if (unread.length > 0) throw refused('reserve: an opening takes "unread" only for a public repo\'s branch protection; leave it out.');
			return { may: true, named: [] };
		}
		const other = unread.findIndex((id) => id !== PROTECTION);
		if (other >= 0) throw refused(`reserve: unread number ${other + 1}: an opening takes "${PROTECTION}" only.`);
		const github = this.github;
		const ids = this.repoIds();
		if (!github || !ids) throw refused("scrub's GitHub reads are not wired on this broker.");
		const owner = identity.fullName.split("/")[0] ?? "";
		let may: boolean | undefined;
		try {
			may = await github.mayChangeVisibility(owner, ids.scrubLogin);
		} catch {
			// The approval says that it couldn't be read.
			may = undefined;
		}
		// A further session goes on: with issues in holding it is the way to the steps that are left.
		if (may === false && first)
			throw refused(
				`${owner} lets only its owners change whether a repo is public, and the scrub token isn't an owner's (https://github.com/organizations/${owner}/settings/member_privileges).`
			);
		const answer = await this.readOrRefuse(
			"the branch protection",
			{ scrub: { action: "reserve" } },
			() => github.readProtection(identity.fullName),
			prefix
		);
		const now = { [PROTECTION]: answer };
		const wrong = namedRefusal(unread, now);
		if (wrong) throw refused(`reserve: ${wrong}.`);
		const gap = gapOf(PROTECTION, answer);
		if (gap && unread.length === 0) throw refused(gapRefusal(identity.fullName, [gap], [], "reserve"));
		return { may, named: namedUnreadOf(unread, now) };
	}

	/** session_open's look at its repo's entry: every holder refuses it but a session_open of the
	 * same reservation, whose repeat goes on to the "already spent" answer. */
	private refuseOtherThanOpen(oldId: number, reservationId: string, context: ScrubAudit): void {
		if (this.createInFlight.get(oldId)?.reservationId !== reservationId) this.checkInFlight(oldId, context);
	}

	/**
	 * The open's store section: the checks on the saved state, the approval used, the chain
	 * written. Short by construction — every GitHub read ran outside the mutex; the only other
	 * write inside is the gate's own state file.
	 */
	private async openSection(
		caller: Caller,
		sessionName: string,
		tokenHash: string,
		otp: unknown,
		r: ScrubReservation,
		context: ScrubAudit,
		fullName: string,
		destruction: DestructionSet,
		identity: RepoIdentity | undefined,
		issues: number | undefined,
		marker: { sha: string; content: HoldingMarker } | undefined,
		maxNumber: number | undefined,
		running: { cancelled: boolean },
		startNonce: string | undefined
	): Promise<OpenSection1> {
		return this.store.run(() => {
			// What the checks work out, for the write after the code.
			let chain: ChainRecord | undefined;
			let record:
				| {
						scrubId: string;
						tokenHash: string;
						holdingLock: { scrubId: string; acquiredAt: string; user?: string } | null;
						chains: ChainRecord[];
				  }
				| undefined;
			let passedOn: ScrubState["scrubs"] | undefined;
			let acquired = false;
			this.refuseOtherThanOpen(r.repoId, r.id, context);
			const approved = this.useApproval({
				reservationId: r.id,
				kind: "open",
				wrongKind: "not an open one — an open code never deletes or acks",
				caller,
				sessionName,
				tokenHash,
				tool: "session_open",
				otp,
				context,
				running,
				check: (state: ScrubState, r2: ScrubReservation, refuseHere: (message: string) => never): void => {
					// The checks run twice (before and after the code): each run works it out afresh.
					acquired = false;
					if (r2.kind !== "open") return refuseHere("the pending reservation is not an open one — refusing fail closed");
					const now = this.effectiveNow(state);
					// The re-checks (the reads ran outside the mutex, so the state may have moved).
					const approved = approvedOf(r2);
					// The name was compared before this section.
					if (identity && stopOf("changed", "session_open lock")(approved, { repo: { id: identity.id } }).is !== "same")
						refuseHere(
							`the live repo at ${fullName} is id ${identity.id}, not the reserved id ${r2.repoId} — the name changed hands since the reserve`
						);
					// The set is compared for a LIVE read only: the continuation's recorded fallback (nothing was live to read at
					// the reserve) is null by design and compares against itself. A growth voids here; what couldn't be read in
					// full is refused at the end, after every answer that voids.
					// After the confirmed delete nothing of the packages is left to lose: both sides are judged without them.
					const deleted = identity !== undefined && this.deleteConfirmed(state, fullName, identity.id, r2.scrubId);
					const live = deleted ? withoutPackages(destruction) : destruction;
					const setWhy = identity
						? stopOf("setGrew", "session_open lock")(deleted ? withoutPackagesOf(approved) : approved, live, {
								read: "the destruction read",
								grew: `the destruction set grew since the reserve${grownPackagesText(r2.destructionSet, live)} — reserve again so the user sees the new set`,
								failed: (gap) => `the destruction set could not be re-read (${gap})`
							})
						: undefined;
					if (setWhy && !setWhy.keeps) refuseHere(setWhy.text);

					const wrongKind = !r2.continuation && identity && stopOf("repoKind", "session_open lock")(identity);
					if (wrongKind) refuseHere(wrongKind);

					// PC (design #291 §4c): no code is ever spent against a halted chain.
					const foundNow = identity ? this.findChains(state, fullName, identity.id) : this.findChains(state, fullName, -1);
					const haltNow = (r2.continuation ? foundNow.find((f) => f.scrubId === r2.scrubId)?.chain : foundNow[0]?.chain) ?? undefined;
					if (haltNow && stopOf("halted", "session_open lock")(haltNow))
						refuseHere(`the chain is halted: ${this.haltReason(haltNow)} — nothing was spent`);

					// The chain (design #291 §3/§4): a continuation resolves its own chain; a first
					// open needs a repo with no unfinished chain anywhere.
					// The chain resolves by the live id, or — when the repo is gone (a continuation
					// past the delete) — by the recorded name alone.
					const found = identity ? this.findChains(state, fullName, identity.id) : this.findChains(state, fullName, -1);
					// The record exists for a continuation (the reserve wrote it) and is created here
					// for a first open — its absence is the normal path, never a refusal.
					// A new chain takes an earlier scrub's note over, and the notes are marked, in the save that creates it.
					const taken = r2.continuation || !identity ? undefined : takeOver(state.scrubs, identity.id, iso(now), identity.private);
					passedOn = taken?.scrubs;
					const existing = (taken?.scrubs ?? state.scrubs)[r2.scrubId];
					if (r2.continuation) {
						const mine = found.filter((f) => f.scrubId === r2.scrubId);
						const mineEntry = mine[0];
						if (!mineEntry)
							refuseHere(
								found.length === 0
									? `no unfinished chain of scrub ${r2.scrubId} at ${fullName} — a continuation names an existing chain`
									: `the unfinished chain at ${fullName} belongs to scrub ${found[0]?.scrubId}, not ${r2.scrubId}`
							);
						// One unfinished chain per repo (design §3, N10) makes this unreachable; a
						// second one would make the continuation's target ambiguous — refuse, never
						// pick silently.
						if (mine.length > 1)
							refuseHere(`${mine.length} unfinished chains of scrub ${r2.scrubId} at ${fullName} — refusing fail closed`);
						const foundChain = mineEntry.chain;
						if (startNonce !== undefined && foundChain.nonce !== startNonce)
							refuseHere(`the chain this call started on at ${fullName} was replaced while the repo was read — nothing was opened`);
						if (foundChain.agent !== caller.user) refuseHere(`the chain belongs to agent ${foundChain.agent}`);
						if (identity && !this.liveIsChains(foundChain, identity))
							refuseHere(`the live repo (id ${identity.id}) is neither the chain's old id (${foundChain.oldId}) nor its new id`);
						const scrubRecord = state.scrubs[r2.scrubId];
						if (!scrubRecord) refuseHere("the scrub's record vanished while the checks ran — refusing fail closed");
						chain = { ...foundChain };
						const own = chain;
						// The chain was found under this scrub, so the scrub record exists; fresh copies,
						// so a failed write leaves the state exactly as it was.
						record = { ...scrubRecord, chains: scrubRecord.chains.map((c) => (c === foundChain ? own : c)) };
					} else {
						const clash = found[0];
						if (stopOf("hasChain", "session_open lock")(clash?.chain) && clash)
							refuseHere(
								`${fullName} already has an unfinished scrub chain (scrub ${clash.scrubId}, phase ${clash.chain.phase})${createUnprovenWindow(clash.chain) ? " — its create is attempted and not proven yet (PC): only a continuation of that chain may open, and its session may run only the repo_create retry" : ""} — one unfinished chain per repo`
							);
						if (existing && existing.tokenHash !== r2.tokenHash)
							refuseHere(`scrub ${r2.scrubId} already exists with a different scrub token`);
						// A hand-over may have given this key to another scrub while the reservation waited.
						const held = existing ? undefined : stopOf("keyTaken", "session_open lock")(state.scrubs, r2.tokenHash);
						if (held) refuseHere(held);
						// maxNumber was read outside the mutex (phase A).
						const openIdentity = identity;
						if (!openIdentity) refuseHere("the repo could not be re-read at open");
						if (maxNumber === undefined) refuseHere("the repo's highest issue number could not be read at open");
						chain = {
							...(taken?.record ? { private: taken.record } : {}),
							oldId: openIdentity.id,
							oldName: openIdentity.fullName,
							newId: null,
							maxNumber,
							agent: caller.user,
							phase: "open",
							nextNumber: 1,
							offset: 0,
							halt: null,
							nonce: randomBytes(16).toString("hex"),
							sessions: [],
							snapshot: null,
							destructionSet: r2.destructionSet,
							npmAck: null,
							delete: { attempted: null, confirmed: null },
							...this.takenOverDeletes(state, openIdentity.id, openIdentity.fullName),
							create: { attempted: null, confirmed: null },
							movedOut: {},
							rebuilt: {},
							placeholders: [],
							foreign: [],
							claim: null,
							restoreKinds: {},
							waivedItems: {},
							restoreFailures: {},
							secretAccess: null,
							onboarding: null,
							dispatches: [],
							settingsDiffAt: null,
							finishedAt: null,
							abortedAt: null,
							stepsAccepted: []
						};
						record = existing
							? { ...existing, chains: [...existing.chains, chain] }
							: { scrubId: r2.scrubId, tokenHash: r2.tokenHash, holdingLock: null, chains: [chain] };
					}

					// The first open of a scrub acquires the holding lock (design #291 §4a): zero
					// issues on holding, and no other scrub's lock — in the store or on the marker,
					// both recognised by the TOKEN HASH (the scrub id is the agent's choice).
					if (record.holdingLock === null) {
						const lockText = stopOf("otherLock", "session_open lock")(state.scrubs, r2.tokenHash);
						if (lockText) refuseHere(lockText);
						if (issues === undefined) refuseHere("the holding repo's issue count was not read — reserve again");
						if (stopOf("holdingUsed", "session_open lock")(issues))
							refuseHere(`the holding repo has at least ${issues} issue(s) — a scrub lock needs a zero-issue holding`);
						const markerText = stopOf("marker", "session_open lock")(marker?.content, r2.tokenHash, state.scrubs);
						if (markerText) refuseHere(markerText);
						acquired = true;
					}
					if (acquired)
						record.holdingLock = { scrubId: r2.scrubId, acquiredAt: iso(acquiredAtOf(now, marker?.content)), user: caller.user };
					const covers = chain && approvedPrivate(r2, chain.private, iso(now));
					if (chain && covers) chain.private = covers;
					// Asked last: what the approval's sentences said, worked out again from what holds now.
					const further =
						r2.continuation && chain
							? this.furtherFor(state, chain, { scrubId: r2.scrubId, budgets: r2.budgets, identity, now: this.effectiveNow(state) })
							: undefined;
					const notSaid = stopOf("unsaid", "session_open lock")(approvedOf(r2), saidOf({ open: { identity, stands: further?.stands } }));
					if (notSaid && !notSaid.keeps) refuseHere(notSaid.text);
					// After the code a kept refusal isn't true any more: it voids.
					const unfinished = this.toVoid(r2, setWhy ?? notSaid, context);
					if (unfinished) refuseHere(unfinished);
				}
			});
			// The checks all ran, so both exist; a missing one would be a hole in them, refused fail closed.
			if (!chain || !record)
				throw new ScrubRefusal("the open's chain was not worked out — refusing fail closed", { scrub: context, otp: approved.otpAudit });
			const opening = chain;

			// The accepted step joins the chain's record (design #291 §3a), when the gate can say it.
			const step = this.gate?.lastScrubStep?.();
			if (step !== undefined && !opening.stepsAccepted.includes(step)) opening.stepsAccepted = [...opening.stepsAccepted, step];

			// The chain, the lock and the reservation (still pending, marked used) in one write. The
			// consume and the session belong to section 2, AFTER the snapshot reads (a failed
			// snapshot fails the open, and the code stays spent).
			const written = record;
			// Held from here to the end of the call, the snapshot reads included.
			let release: () => void;
			try {
				release = this.store.locked(() =>
					this.enterAndSave(
						() => this.enterInFlight(opening.oldId, "session_open", opening.oldName, context, r.id),
						() => this.store.write({ ...approved.state, scrubs: { ...(passedOn ?? approved.state.scrubs), [written.scrubId]: written } })
					)
				);
			} catch (err) {
				// A refused mark says that nothing was run: the code was used all the same.
				const still = err instanceof ScrubRefusal ? " all the same" : "";
				throw new ScrubRefusal(
					`the open's write failed (${errMessage(err)}) — the code's spend IS recorded${still}, so this reservation can never be consumed; reserve again`,
					{ scrub: context, otp: approved.otpAudit }
				);
			}
			return {
				release,
				record,
				chain: opening,
				firstOpen: opening.phase === "open" && opening.snapshot === null,
				acquired,
				otpAudit: approved.otpAudit,
				context: { ...context, chain: opening.oldName, target: `${fullName} (id ${opening.oldId})` }
			};
		});
	}

	/**
	 * The action scope (design #291 §4's shorthand): the caller's chain with a LIVE session,
	 * and its scrub. An action without a chain argument resolves to exactly one live
	 * session — none is refused, more than one is refused as ambiguous.
	 *
	 * For an action's FIRST read only: it reads the store itself and takes no state, so no
	 * later section can use it. A later section names the chain the action started on
	 * (resolveStartedScope before a write, resolveSentScope after one).
	 */
	private resolveActionScope(
		caller: Caller,
		action: string
	): { scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord; state: ScrubState } {
		if (this.refusedLook) throw this.refusedLook.error;
		const pre = this.store.read();
		if (!pre.ok)
			throw new ScrubRefusal(unusableState(pre, "run"), {
				scrub: { action }
			});
		const state = pre.state;
		const now = this.effectiveNow(state);
		const live: Array<{ scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord }> = [];
		for (const scrub of Object.values(state.scrubs))
			for (const chain of scrub.chains) {
				if (chain.agent !== caller.user) continue;
				const current = chain.sessions.at(-1);
				if (current && sessionIsLive(chain, current, state, now)) live.push({ scrub, chain, session: current });
			}
		const context: ScrubAudit = { action };
		if (live.length === 0)
			throw new ScrubRefusal(`no live session in any of your chains — reserve and session_open first`, { scrub: context });
		if (live.length > 1)
			throw new ScrubRefusal(
				`you have live sessions in ${live.length} chains (${live.map((l) => l.chain.oldName).join(", ")}) — ${action} needs exactly one; close or finish all but one`,
				{ scrub: context }
			);
		const scope = live[0];
		if (!scope) throw new ScrubRefusal(`no live session in any of your chains — reserve and session_open first`, { scrub: context });
		// A halted chain refuses every action but session_status and session_close (design
		// #291 §4c, Halt and resume; round-4 M-C): only root's resume or resolve can move
		// the chain, but the agent must always be able to close the live session — it
		// writes nothing upstream, and a stuck session holds its share until expiry and
		// blocks every other chain's actions with the "live sessions in 2 chains" refusal.
		if (isHalted(scope.chain) && action !== "session_close")
			throw new ScrubRefusal(`the chain is halted: ${this.haltReason(scope.chain)}`, {
				scrub: { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName }
			});
		this.pcGate(scope, action);
		return { ...scope, state };
	}

	/** The chain an action started on, as `state` has it now: the same scrub, the same old id and
	 * the same nonce, still unfinished. A chain that was reset or replaced under the same name is
	 * another chain, and so is one whose recreated repo root started over while the call ran. */
	private startedChain(state: ScrubState, start: StartScope): { scrub: ScrubRecord; chain: ChainRecord } | undefined {
		const same = this.openChain(state, start);
		const dropped = start.chain.newId !== null && same?.chain.newId !== start.chain.newId;
		return dropped ? undefined : same;
	}

	/** The same chain by its own marks, also when its recreated repo has been started over since the call began. */
	private openChain(state: ScrubState, start: StartScope): { scrub: ScrubRecord; chain: ChainRecord } | undefined {
		const scrub = state.scrubs[start.scrub.scrubId];
		const chain = sameChain(state, start.scrub.scrubId, start.chain);
		return scrub && chain && !chainOver(chain) ? { scrub, chain } : undefined;
	}

	/**
	 * The scope of a later section that goes on to work: the chain the action started on, with
	 * the session it started in still live. A session elsewhere is never taken in its place.
	 * `done` says what the call already did on GitHub, for the refusal.
	 */
	private resolveStartedScope(
		state: ScrubState,
		caller: Caller,
		action: string,
		start: StartScope & { session: SessionRecord },
		done: string
	): { scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord } {
		const context: ScrubAudit = { action, scrubId: start.scrub.scrubId, chain: start.chain.oldName, target: start.chain.oldName };
		const found = this.startedChain(state, start);
		if (!found)
			throw new ScrubRefusal(
				`the chain this call started on at ${start.chain.oldName} is no longer open — nothing was saved here. ${done}`,
				{
					scrub: context
				}
			);
		if (isHalted(found.chain))
			throw new ScrubRefusal(`the chain is halted: ${this.haltReason(found.chain)} — nothing was saved here. ${done}`, { scrub: context });
		this.pcGate(found, action);
		const session = found.chain.sessions.at(-1);
		if (
			!session ||
			session.openedAt !== start.session.openedAt ||
			found.chain.agent !== caller.user ||
			!sessionIsLive(found.chain, session, state, this.effectiveNow(state))
		)
			throw new ScrubRefusal(
				`no live session in the chain this call started on (${start.chain.oldName}): it was closed, ran out or was replaced while the call ran — nothing was saved here. ${done}`,
				{ scrub: context }
			);
		return { ...found, session };
	}

	/**
	 * The scope for saving what a write already did (#441): the chain the action started on,
	 * whether or not its session is still live. GitHub has done the work, so the record must not
	 * depend on the session. An action that goes on to another section resolves that one through
	 * resolveStartedScope, which wants the session; the writes of one section's loop (a restore,
	 * the secret grants, the holding labels, the quieting) run to their end. A halted chain
	 * refuses here as it does there.
	 */
	private resolveSentScope(
		state: ScrubState,
		action: string,
		sent: StartScope,
		done = "what this call did on GitHub is not recorded in it"
	): { scrub: ScrubRecord; chain: ChainRecord } {
		const context: ScrubAudit = { action, scrubId: sent.scrub.scrubId, chain: sent.chain.oldName, target: sent.chain.oldName };
		const found = this.startedChain(state, sent);
		if (!found)
			throw new ScrubRefusal(`the chain this call started on at ${sent.chain.oldName} is no longer open — ${done}`, { scrub: context });
		if (isHalted(found.chain))
			throw new ScrubRefusal(`the chain is halted: ${this.haltReason(found.chain)} — ${done}`, {
				scrub: context
			});
		this.pcGate(found, action);
		return found;
	}

	/**
	 * Whether a further session may work on the repo at the chain's name: the chain's old id or
	 * its new one, or nothing at the name. While the create isn't proven any repo may be there:
	 * the broker's own POST may have landed unrecorded, and repo_create's adoption checks it.
	 */
	private liveIsChains(chain: ChainRecord, identity: { id: number } | undefined): boolean {
		return !identity || identity.id === chain.oldId || identity.id === chain.newId || createUnprovenWindow(chain);
	}

	/** PC (design §4c, the continuation exception): while the chain is in `deleted` with
	 * its create attempted and not proven, the session this continuation opened may run
	 * ONLY the repo_create retry (plus the consume that opened it and, since round-4 M-C,
	 * session_close — it writes nothing upstream, and a stuck session holds its share and
	 * blocks the agent's other chains) — the create proves or halts the chain. Everything
	 * else is refused with exactly what is allowed said plainly. Every scope resolver runs
	 * this: resolveActionScope for the walk actions, and session_close's own live loop. */
	private pcGate(scope: { scrub: ScrubRecord; chain: ChainRecord }, action: string): void {
		if (createUnprovenWindow(scope.chain) && action !== "repo_create" && action !== "session_close")
			throw new ScrubRefusal(
				"the chain's create is attempted and not proven yet (PC) — the only action this session may run is the repo_create retry; a halt ends the exception",
				{ scrub: { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName } }
			);
	}

	/** The chain lookup for the consuming actions: only an UNFINISHED chain qualifies — a
	 * finished or aborted chain never blocks a second cycle on the same repo (design #291 §3). */
	private findUnfinishedChain(chains: ChainRecord[], match: (c: ChainRecord) => boolean): ChainRecord | undefined {
		return chains.find((c) => !chainOver(c) && match(c));
	}

	/** The environments of the repo's live chain that will wait for the recreated repo to be public, for the delete's
	 * reserve. `undefined` for a snapshot that can't be read. */
	private waitsFor(chain: ChainRecord | undefined): string[] | undefined {
		if (!chain) return [];
		return environmentsUnread(chain) === undefined ? waitingEnvironments(chain) : undefined;
	}

	/** The facts behind a delete approval's sentences, for its reserve and for the call that uses it. */
	private deleteSaid(npm: { provenance: boolean; note?: string | undefined }, pulls: number[], chain: ChainRecord | undefined) {
		const facts = { npm: { attested: npm.provenance, note: npm.note }, pulls, waits: this.waitsFor(chain), list: listNow(chain), chain };
		return saidOf({ delete: facts });
	}

	/** {@link deleteSaid} for a reserve, which doesn't ask for a code while the environments that will wait or the saved
	 * settings are unknown. */
	private reserveDeleteSaid(
		npm: { provenance: boolean; note?: string | undefined },
		pulls: number[],
		chain: ChainRecord | undefined,
		item: string,
		context: ScrubAudit
	): Partial<Said> {
		const saved = readNames(chain);
		const why = (chain && environmentsUnread(chain)) ?? ("why" in saved ? saved.why : undefined);
		if (chain && why !== undefined) {
			const way = retakeWay(chain, ". Take ", ", then reserve again");
			throw new ScrubRefusal(`${item}${why}${way}. Nothing was reserved.`, { scrub: context });
		}
		return this.deleteSaid(npm, pulls, chain);
	}

	/** At a delete's reserve the repo is read anew: what manual.md left out at the open and is there now is added. */
	private queueTable(scrubId: string, chain: ChainRecord, set: DestructionSet): void {
		if (chain.snapshot) for (const line of tableLines(chain.snapshot, set)) this.manualLine(scrubId, chain.oldName, line, true);
	}

	/** A further session's text and facts, for its reserve and for the open that uses it. */
	private furtherFor(
		state: ScrubState,
		chain: ChainRecord,
		at: { scrubId: string; budgets: Record<string, number>; identity: RepoIdentity | undefined; now: number; may?: boolean | undefined }
	): ReturnType<typeof furtherSessionText> {
		const covering = (step: BatchStep): string | undefined =>
			state.grants.find(
				(g) =>
					g.step === step &&
					g.scrubId === at.scrubId &&
					grantLive(g, at.now) &&
					g.items.some((i) => i.status === "ready" && i.id === chain.oldId)
			)?.expiresAt;
		return furtherSessionText({
			// As the open leaves it: the open moves the phase on where the records already allow it.
			chain: advance(chain),
			budgets: at.budgets,
			liveId: at.identity?.id,
			unproven: createUnprovenWindow(chain),
			covered: { delete: covering("delete"), npmAck: covering("npm_ack") },
			dispatch: this.dispatchEntries,
			skippable: skippable(advance(chain)),
			waived: actionsWaived(chain),
			note: publicNote(at.identity, "may" in at ? at.may : true)
		});
	}

	/** The reason the chain is halted: the primary halt, else the first accumulated one.
	 * Every caller checks isHalted first, so one of the two is present; the fallback text
	 * only covers a race between the check and this read. */
	private haltReason(chain: ChainRecord): string {
		return cleanHaltText(chain.halt?.reason ?? chain.haltMore?.[0]?.reason ?? "the chain is halted (no reason recorded)");
	}

	/** M1: a halt lands on the primary slot first; later ones accumulate in haltMore. */
	private applyHalt(c: ChainRecord, raw: HaltRecord): ChainRecord {
		const halt = { ...raw, reason: cleanHaltText(raw.reason) };
		return c.halt === null ? { ...c, halt } : { ...c, haltMore: [...(c.haltMore ?? []), halt] };
	}

	/** Whether `chain` is still live (round-5 H1): a retired or finished chain is history —
	 * its record is the only memory of its issues, and a second cycle's chain can share its
	 * old id, so every lookup and write that means "this chain" must never touch it. */
	/**
	 * The live-grant refusal for a §3b reserve (§3c): a repo that is a `ready` item in a
	 * live grant of one scrub for this step cannot get a per-step reservation for the same
	 * step — the agent drops it from the grant first (batch_cancel). A repo that is a
	 * `ready` item in any live grant of one scrub cannot get a first open (per-step or
	 * batch) for another scrub. Reads the passed state; the reserve sites call it before
	 * and inside their sections.
	 */
	private checkGrantHolds(
		state: ScrubState,
		step: "open" | "delete" | "npm_ack",
		repoId: number,
		scrubId: string,
		context: ScrubAudit
	): void {
		const now = this.effectiveNow(state);
		for (const grant of state.grants) {
			if (!grantLive(grant, now)) continue;
			const hit = grant.items.find((i) => i.status === "ready" && i.id === repoId);
			if (!hit) continue;
			if (grant.step === step && grant.scrubId === scrubId)
				throw new ScrubRefusal(
					`${hit.name} (id ${repoId}) is a ready item in grant ${grant.grantId} (step ${step}) — drop it from the grant first (batch_cancel), or draw it from the grant`,
					{ scrub: { ...context, scrubId: grant.scrubId } }
				);
			if (step === "open" && grant.scrubId !== scrubId)
				throw new ScrubRefusal(
					`${hit.name} (id ${repoId}) is a ready item in a live grant of scrub ${grant.scrubId} — a first open for another scrub is refused while that grant holds it`,
					{ scrub: { ...context, scrubId: grant.scrubId } }
				);
		}
	}

	/** The action's phase check: refuses with the action's own wording when the chain is in a phase the action table doesn't list. */
	private requirePhase(action: ActionName, chain: ChainRecord, context: ScrubAudit, suffix = ""): void {
		// A chain in the open phase takes its snapshot only while it has none.
		const hasSnapshot = action === "settings_snapshot" && chain.phase === "open" && chain.snapshot !== null;
		const text = hasSnapshot ? ACTIONS[action].refusal(chain.phase) : phaseRefusal(action, chain.phase);
		if (text !== undefined) throw new ScrubRefusal(`${text}${suffix}`, { scrub: context });
	}

	/** The action's token check: the caller's scrub token must hash to the scrub's. */
	private requireToken(scope: { scrub: ScrubRecord; chain: ChainRecord }, tokenHash: string, context: ScrubAudit): void {
		if (scope.scrub.tokenHash !== tokenHash) throw new ScrubRefusal("the scrub token does not match this scrub", { scrub: context });
	}

	/** Spend one op of `budget` on the session (inside a section; the caller's write carries
	 * it). A budget at zero is refused (design #291 §3). */
	private spendBudget(session: SessionRecord, budget: string, context: ScrubAudit): SessionRecord {
		const remaining = session.remaining[budget] ?? 0;
		if (remaining <= 0) throw new ScrubRefusal(`the ${budget} budget is at zero — a continuation reserve buys more`, { scrub: context });
		// A fresh record: the cached store state is never mutated in place.
		return { ...session, remaining: { ...session.remaining, [budget]: remaining - 1 } };
	}

	/** The unconfirmed refusals' shared text (round-DC). The recovery (round-13 item 3):
	 * when the list still shows the old id, the original exists under its current name
	 * and a fresh delete reserve under THAT name is the design's one retry — say so; when
	 * the list could not be shown complete (a failed page, a rate limit, the cap), the
	 * answer is "unconfirmed, retry". Root's retire is NOT the recovery anywhere a fresh
	 * reserve can still work. */
	private unconfirmedDeleteWhy(
		present: boolean,
		complete: boolean,
		capHit = false,
		currentFullName?: string,
		retrySpent = false,
		chainName?: string,
		repoRef?: string
	): string {
		const list = capHit
			? "has more than 1000 repos — too many to prove coverage"
			: complete
				? present
					? "still shows the old id"
					: "does not show the old id"
				: "could not be shown complete";
		// Round-16 item 1: the spent-retry wording fires only when the list is complete AND
		// still shows the old id — there, a fresh reserve under the current name hits
		// reserveConsuming's spent-retry refusal, so root is the recovery. The repo the
		// user must remove is the one the LIST shows — under its CURRENT name (the old name
		// already 404s; that is why the read is present) — so the advice renders the
		// matching row's full name, falling back to the repo id plus the owner when no row
		// is at hand. When the list was incomplete, capped or lagging, a fresh reserve
		// under the OLD name still works (the name 404s, so it goes back to the crash
		// read's list check first).
		const how =
			retrySpent && complete && present
				? `the retry is already spent — the delete was already retried once with the repo still there, and a fresh per-step reserve refuses a second retry; the recovery is root's: remove ${currentFullName ? `the repo at \`${currentFullName}\`` : (repoRef ?? "the repo in the owner's list")} by hand (the crash read then confirms), or \`sudo gh-broker scrub retire ${chainName ?? "<chain>"}\``
				: complete && present && currentFullName
					? `the recovery is to reserve again under \`${currentFullName}\` — the design's one retry`
					: "the recovery is a fresh delete reserve, whose crash read re-checks";
		return `the delete's outcome is not settled: the owner's repo list ${list} — the record stays attempted, unconfirmed; ${how}`;
	}

	/** The state, or the reason it can't be read, for a save that follows an error from GitHub. */
	private readOrReason(): ScrubState {
		const read = this.store.read();
		if (!read.ok) throw unreadRefusal(read, new Error(unreadReason(read)));
		return read.state;
	}

	/**
	 * The save of what GitHub answered: the section gets a fresh read. A save refused because of another writer runs
	 * the section once more, with all its checks, under the lock: it waits for that writer, or tries once when a wait
	 * for the same one already ran out. `did` says what GitHub did, if it did something; `warn` what must not be done
	 * for the record's sake.
	 */
	private savingAnswer<T>(
		did: string,
		section: (state: ScrubState) => T,
		{ read = (): ScrubState => this.mustRead(), warn = "" } = {}
	): Promise<T> {
		return this.store.run(() => {
			try {
				try {
					return section(read());
				} catch (err) {
					if (!saveRefused(err)) throw err;
					return this.store.locked(() => section(read()));
				}
			} catch (err) {
				if (err instanceof Error) err.message = unsavedWords(err.message, did, warn);
				throw err;
			}
		});
	}

	/**
	 * A save made after GitHub refused: a claim release, a partial record or a refund. It reads the state itself,
	 * never throws, and returns the words for the end of the message, so it never takes the place of GitHub's error.
	 */
	private async savingAfter(section: (state: ScrubState) => string, unsaved: (why: string) => string): Promise<string> {
		try {
			return await this.savingAnswer("", section, { read: () => this.readOrReason() });
		} catch (err) {
			return unsaved(errMessage(err));
		}
	}

	/**
	 * Save what a counted call read from GitHub, while it has changed nothing there; when `section` throws, give its op back.
	 * A state write that throws leaves the state file as it was. An archive write can throw with the new archive already in
	 * place (its folder can't be synced), and the op is given back all the same.
	 * `done` ends a refusal of the scope, `untouched` says what stays. With `written`, what the call had already changed
	 * on GitHub, nothing is given back.
	 */
	private async saveOrRefund(
		start: StartScope & { session: SessionRecord },
		caller: Caller,
		context: ScrubAudit,
		spent: SessionRecord,
		budget: string,
		texts: { done: string; untouched: string; written?: string },
		section: (state: ScrubState, found: { scrub: ScrubRecord; chain: ChainRecord }) => void
	): Promise<void> {
		let busy = false;
		// Not `mustRead`: its refusal would keep the op counted.
		const unsent = (): ScrubState => {
			busy = false;
			const read = this.store.read();
			if (!read.ok) {
				busy = read.busy !== undefined;
				throw unreadRefusal(read, new Error(unusableState(read, texts.written === undefined ? "unsent" : "started")));
			}
			return read.state;
		};
		const saving = this.savingAnswer(
			"",
			(state) => {
				// A halted chain gets nothing back until root settles it.
				const live = this.startedChain(state, start)?.chain;
				const kept = live && isHalted(live) ? " The op stays counted." : "";
				section(state, this.resolveStartedScope(state, caller, context.action, start, `${texts.done}${kept}`));
			},
			{ read: unsent }
		);
		await saving.catch(async (err) => {
			if (err instanceof ScrubRefusal) throw err;
			if (texts.written !== undefined)
				throw new ScrubRefusal(`${errMessage(err)} — ${texts.written}, so the op stays spent`, { scrub: context });
			const refund = await this.refundBudget(start, spent, budget);
			const again = busy && wasRefunded(refund) ? "; try again" : "";
			throw new ScrubRefusal(`${errMessage(err)} — ${texts.untouched}, and ${refund}${again}`, { scrub: context });
		});
	}

	/** Refund one op of `budget` (a short section): the response proved nothing was written. */
	private refundBudget(
		start: StartScope,
		session: SessionRecord,
		budget: string,
		also?: Partial<ChainRecord>,
		// Nothing was sent: the op goes back to its session even where the recreated repo was started over.
		unsent = false
	): Promise<string> {
		return this.savingAfter((state) => {
			const scrubId = start.scrub.scrubId;
			// Round-6 H2: only the unfinished chain the action started on — a retired chain
			// sharing its old id must never receive the refund.
			const live = (unsent ? this.openChain(state, start) : this.startedChain(state, start))?.chain;
			const kept = notRefunded(start, live, session);
			if (kept !== undefined || !live) return kept ?? "";
			const sessions = live.sessions.map((s) =>
				s.openedAt === session.openedAt ? { ...s, remaining: { ...s.remaining, [budget]: (s.remaining[budget] ?? 0) + 1 } } : s
			);
			this.writeChain(state, scrubId, { ...live, ...also, sessions });
			return REFUNDED;
		}, refundUnsaved);
	}

	/** What a look at the moves of the chain a call started on reads. */
	private lookContext(scope: StartScope, action: string, done?: string, chain?: ChainRecord): LookContext {
		return {
			reads: {
				issueNodeById: (id) => this.gh.issueNodeById(id),
				findTransferredIssue: (repoId, createdAt, leftOut) => this.gh.findTransferredIssue(repoId, createdAt, leftOut),
				issuesAt: (fullName, repoId, createdAt) => this.gh.issuesAt(fullName, repoId, createdAt),
				issueAt: (fullName, number) => this.gh.issueAt(fullName, number)
			},
			scrubId: scope.scrub.scrubId,
			chain: chain ?? this.resolveSentScope(this.mustRead(), action, scope, done).chain,
			state: () => this.mustRead(),
			holdingId: () => this.holdingIdFor(`${action}'s look`),
			holdingIssuesAt: (createdAt) => this.gh.issuesAt(this.holdingName(), this.holdingIdFor(`${action}'s look`), createdAt)
		};
	}

	/** One request of a move. Its time is saved before it goes out: without an answer the next call looks first. */
	private moveRequest(
		scope: StartScope,
		action: string,
		context: ScrubAudit,
		move: Pick<OpenMove, "nodeId" | "record" | "to">,
		// A new move out has just had the marker read, before anything was spent, and the issue with it.
		marked?: { lock: LockedIssue | undefined }
	): Request & { previous: () => string | undefined; stopped: () => string | undefined } {
		let destination = "";
		let stop: { error: Error; way: string } | undefined;
		let previous: string | undefined;
		let first = true;
		return {
			previous: () => previous,
			stopped: () => stop?.way,
			held: () => stop && `${stop.error.message}.${stop.way}`,
			prepare: async () => {
				const known = first ? marked : undefined;
				if (move.to === "holding" && !known) await this.requireOurMarker(context);
				const current = () => this.resolveSentScope(this.mustRead(), action, scope, "nothing more was done").chain;
				// The lock is read before the wait, and every slot is taken before anything is saved.
				const locked = known ? known.lock : await this.lockBeforeMove(current(), move, action, context);
				// A first move out of a locked issue took its two before its record was saved.
				if (!known?.lock) await this.pacer.acquire();
				if (locked && !known) await this.pacer.acquire();
				// Read after the wait: a chain halted meanwhile gets no request.
				const chain = current();
				// The entry, and with it what is owed for a lock, is saved before anything about the issue changes.
				const mark = async () => {
					const saved = await this.markTransfer(scope, action, move.nodeId, iso(this.now()), {
						number: move.record.originalNumber,
						lock: locked?.lock
					});
					if (first) previous = saved.previous;
					first = false;
				};
				if (locked) {
					await mark();
					await this.gh.unlockIssue(locked.repo, locked.number);
				}
				if (move.to === "holding") {
					stop = await madePublic(chain, () => this.gh.identity(chain.oldName), "original", move.to, action);
					if (stop) throw stop.error;
				}
				if (move.to === "back") {
					// The destination is the live repo at the chain's recorded name, its id compared (a squatter at the name has a
					// different id; a rename follows the redirect with the same id): the transfer can land on nothing else.
					const id = backRepoId(chain);
					const dest = await this.gh.identity(chain.oldName);
					if (!dest || dest.id !== id) {
						const which = chain.delete.confirmed === null ? "the chain's old repo" : "the recreated repo";
						throw Object.assign(
							new Error(`${which} (id ${id}) is gone — the transfer back has nowhere to land${this.lateDeleteSuffix(chain)}`),
							{ status: 404 }
						);
					}
					// The last look, right before every request: nothing is sent into a repo that stopped reading as private.
					stop = await madePublic(chain, async () => dest, whichRepo(chain), move.to, action);
					if (stop) throw stop.error;
					destination = dest.fullName;
				}
				if (!locked) await mark();
			},
			send: () => (move.to === "holding" ? this.gh.transferIssueToHolding(move.nodeId) : this.gh.transferNode(move.nodeId, destination))
		};
	}

	/** The lock on the issue a request is about to move, read where the request takes it from. */
	private async lockBeforeMove(
		chain: ChainRecord,
		move: Pick<OpenMove, "nodeId" | "record" | "to">,
		action: string,
		context: ScrubAudit
	): Promise<LockedIssue | undefined> {
		const node = await this.gh.issueNodeById(move.nodeId);
		const lock = lockToTakeOff(node?.lock, move.record.originalNumber, action, context);
		if (!node || !lock) return undefined;
		const from =
			move.to === "holding"
				? { id: chain.oldId, name: chain.oldName }
				: { id: this.holdingIdFor(`${action}'s unlock`), name: this.holdingName() };
		// It is unlocked by number, so it has to be where that number is its own.
		if (node.repoDatabaseId !== from.id)
			throw new ScrubRefusal(
				`issue #${move.record.originalNumber} is locked and GitHub shows it in repo id ${node.repoDatabaseId}, not in ${from.name}, so it was neither unlocked nor moved. Run this again in a few minutes.`,
				{ scrub: context }
			);
		return { lock, repo: from.name, number: node.number };
	}

	/**
	 * Locks again what the broker unlocked and can be locked now. It never fails its caller: what could not be
	 * locked stays owed and is named in `unlocked`.
	 */
	private async payLocks(start: StartScope, { rebuilt = false } = {}): Promise<LocksPaid> {
		const chainNow = (): ChainRecord | undefined => {
			const read = this.store.read();
			return read.ok ? sameChain(read.state, start.scrub.scrubId, start.chain) : undefined;
		};
		const before = chainNow();
		const owed = Object.keys(before?.unlocked ?? {}).map(Number);
		if (!before || owed.length === 0) return {};
		let relocked = 0;
		let why: string | undefined;
		let ours = false;
		for (const number of owed) {
			const chain = chainNow();
			// A halted chain gets no write.
			if (!chain || isHalted(chain)) break;
			const due = lockDue(chain, number, { rebuilt });
			if (!due) continue;
			try {
				if (!ours) {
					const live = await this.gh.identity(due.repo);
					if (live?.id !== backRepoId(chain)) throw new Error(`the repo at ${due.repo} is not the chain's`);
					ours = true;
				}
				await this.pacer.acquire();
				await this.gh.lockIssue(due.repo, due.number, due.reason);
				relocked++;
			} catch (err) {
				why = errMessage(err);
				if (this.isRateLimit(err) || this.isForbidden(err)) break;
				continue;
			}
			// A debt that stays after its lock is paid again, which changes nothing.
			await this.savingAfter((state) => {
				// An ended chain's lines told root to lock it by hand.
				if (chainOver(chain))
					this.manualLine(start.scrub.scrubId, chain.oldName, `${owedLock(chain, number)}: the broker has locked it again`);
				this.dropDebt(state, start, number);
				return "";
			}, entryUnsaved);
		}
		// A chain that has ended has no later action: every debt left is named, tried or not.
		const after = chainNow() ?? before;
		const left = Object.keys(after.unlocked ?? {})
			.map(Number)
			.filter((number) => chainOver(after) || lockDue(after, number, { rebuilt }) !== undefined);
		return { ...(relocked > 0 ? { relocked } : {}), ...(left.length > 0 ? { unlocked: left, why } : {}) };
	}

	/** Take one debt off the chain a call started on, ended or not: an ended chain is no live one to `writeChain`. */
	private dropDebt(state: ScrubState, start: StartScope, number: number): void {
		const scrub = state.scrubs[start.scrub.scrubId];
		if (!scrub) return;
		const chains = scrub.chains.map((c) => (c.oldId === start.chain.oldId && c.nonce === start.chain.nonce ? paid(c, number) : c));
		this.store.write({ ...state, scrubs: { ...state.scrubs, [scrub.scrubId]: { ...scrub, chains } } });
	}

	/** A move action's answer, after the locks that are due have been put back. */
	private async andLock(start: StartScope, outcome: ScrubCallOutcome & { result: object }): Promise<ScrubCallOutcome> {
		const { relocked, unlocked } = await this.payLocks(start);
		if (relocked === undefined && unlocked === undefined) return outcome;
		return {
			...outcome,
			result: { ...outcome.result, ...(relocked === undefined ? {} : { relocked }), ...(unlocked ? { unlocked } : {}) }
		};
	}

	/** The parts of a send that are the same for every move: whether a second request may go, the pause and the refusals. */
	private moveRules(
		caller: Caller,
		action: string,
		scope: StartScope & { session: SessionRecord }
	): Pick<Sending, "again" | "sleep" | "refused" | "stops"> {
		return {
			again: async () => {
				try {
					const state = this.mustRead();
					const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was sent again.");
					this.refuseDeleteInFlight(state, scope2.chain, { action });
					return true;
				} catch (err) {
					if (err instanceof ScrubRefusal) return false;
					throw err;
				}
			},
			sleep: (ms) => this.sleep(ms),
			refused: (err) => this.moveRefused(err),
			stops: (err) => this.isRateLimit(err) || this.isForbidden(err)
		};
	}

	/** Write what looks and answers have found, in one section. `end` lets a last issue back end the chain (abort). */
	private async saveArrivals(
		scope: StartScope,
		action: string,
		context: ScrubAudit,
		arrivals: readonly Arrival[],
		{ end = false, did = "" } = {}
	): Promise<ChainPhase> {
		const { phase, halt } = await this.savingAnswer(did, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			const taken = recordedNodes(state);
			const lost = arrivals.flatMap((a) => (a.searched ? a.nodes : [])).find((n) => n.nodeId !== undefined && taken.has(n.nodeId));
			if (lost)
				throw new ScrubRefusal(
					`node ${lost.nodeId} was recorded while it was being looked for, so nothing was saved — run the action again`,
					{
						scrub: context
					}
				);
			// Root's `resolve` can settle a record while the search runs.
			if (arrivals.some((a) => a.keys.some((k) => scope2.chain.movedOut[k] === undefined)))
				throw new ScrubRefusal("a transfer record was settled while the adoption ran, so nothing was saved — run the action again", {
					scrub: context
				});
			let chain = scope2.chain;
			let shifted: HaltRecord | undefined;
			for (const arrival of arrivals) {
				const applied = this.applyArrival(scope.scrub.scrubId, chain, arrival, { at: iso(this.effectiveNow(state)), end });
				shifted = applied.halt ?? shifted;
				chain = applied.chain;
			}
			this.writeChain(state, scope.scrub.scrubId, chain);
			return { phase: chain.phase, halt: shifted };
		});
		if (halt)
			throw new ScrubRefusal(haltedWords(cleanHaltText(halt.reason, Infinity), scope.chain.oldName, halt.kind), {
				scrub: context
			});
		return phase;
	}

	/** What `settleMoves` reads and writes for a call. */
	private moveHost(scope: StartScope, action: string, context: ScrubAudit): MoveHost {
		return {
			recorded: () => this.startedChain(this.mustRead(), scope)?.chain,
			context: (unsent) => this.lookContext(scope, action, unsent ? "nothing was spent or sent" : undefined),
			save: async (arrivals, sent) => {
				const landed = arrivals.flatMap((a) => a.nodes.map((n) => `#${n.number}`)).join(", ");
				const where = sent?.to === "holding" ? "to holding" : `back as ${landed}`;
				const did = sent ? `issue #${sent.record.originalNumber} was transferred ${where}` : "";
				await this.saveArrivals(scope, action, context, arrivals, { did });
			}
		};
	}

	/** Look up the open moves of `about` and record what has arrived, without sending anything. */
	private look(action: string, scope: StartScope, context: ScrubAudit, about: (move: OpenMove) => boolean = () => true): Promise<Settled> {
		return settleMoves(this.moveHost(scope, action, context), about, undefined, this.now());
	}

	/** The same, and at most one issue that is still where it was is moved on. */
	private settle(
		caller: Caller,
		action: string,
		scope: StartScope & { session: SessionRecord },
		context: ScrubAudit,
		about: (move: OpenMove) => boolean = () => true
	): Promise<Settled> {
		const rules = this.moveRules(caller, action, scope);
		return settleMoves(
			this.moveHost(scope, action, context),
			about,
			{
				...rules,
				requestOf: (move) => {
					const request = this.moveRequest(scope, action, context, move);
					if (move.to === "holding") return request;
					return {
						prepare: async () => {
							const chain = this.resolveSentScope(this.mustRead(), action, scope).chain;
							await this.archiveBeforeMoveBack({ scrub: scope.scrub, chain }, move.nodeId, move.record.originalNumber, context);
							await request.prepare();
						},
						send: request.send,
						held: request.held
					};
				}
			},
			this.now()
		);
	}

	/** Before a delete: open moves are looked up, and the chain as it is then says whether one is still open. */
	private async lookBeforeDelete(
		action: string,
		scope: { scrub: ScrubRecord; chain: ChainRecord },
		context: ScrubAudit,
		tail: string,
		waitsOn: ReturnType<typeof stopOf<"moveOpen">>
	): Promise<{ chain: ChainRecord; waits: string | undefined; unread?: string }> {
		const settled = await this.look(action, scope, context);
		if (settled.is === "none") return { chain: scope.chain, waits: waitsOn(scope.chain, this.now(), tail) };
		const { chain } = this.resolveSentScope(this.mustRead(), action, scope);
		const waits = waitsOn(chain, this.now(), tail);
		const outcome = settled.is === "open" ? settled.outcome : undefined;
		const failed = outcome?.is === "unreachable" ? outcome.error : outcome?.is === "unknown" ? outcome.unread : undefined;
		// The one place that says whether GitHub couldn't be asked, for a move out and a move back.
		if (waits === undefined || settled.is !== "open" || failed === undefined || failed instanceof SearchCantTell) return { chain, waits };
		const number = settled.move.record.originalNumber;
		return {
			chain,
			waits,
			unread: `Issue #${number} is being moved and GitHub couldn't be asked where it is (${escapeText(errMessage(failed))}).`
		};
	}

	/** The refusal for a move this call could not confirm. */
	private openRefusal(
		scope: { scrub: ScrubRecord; chain: ChainRecord },
		action: string,
		context: ScrubAudit,
		move: Pick<OpenMove, "to" | "record">,
		outcome: Outcome
	): ScrubRefusal {
		// A refusal of the broker's own, from before a request, says it all.
		if ("error" in outcome && outcome.error instanceof ScrubRefusal) return outcome.error;
		const chain = this.resolveSentScope(this.mustRead(), action, scope).chain;
		return new ScrubRefusal(moveText(chain, move, outcome, action), { scrub: context });
	}

	/**
	 * An issue is never recorded twice: one that may be an issue the chain has recorded as in holding is not moved
	 * out. It may be when it was created in the same second, its history shows a move from holding, and its own id is
	 * recorded nowhere; then each such record is read, and it is another issue only when all are in holding.
	 * `known` are records this call has just found there.
	 */
	private async refuseRecordedTwice(
		chain: ChainRecord,
		node: { nodeId: string; createdAt: string },
		number: number,
		known: ReadonlySet<string>,
		context: ScrubAudit
	): Promise<void> {
		const refuse = (which: number, why: string): never => {
			throw new ScrubRefusal(
				`issue #${number} of ${chain.oldName} ${why} issue #${which}, which the chain has as in the holding repo. It was not moved, so that it isn't recorded twice. Run issue_transfer_out again in a few minutes, as this can be an old read. If it stays, run abort, which puts the recorded issues back.`,
				{ scrub: context }
			);
		};
		const same = chain.movedOut[node.nodeId];
		if (same?.resolution === "in-holding") refuse(same.originalNumber, "is");
		const second = recordSecond(node);
		if (second === undefined) return;
		const matching = Object.entries(chain.movedOut).filter(
			([k, m]) => m.resolution === "in-holding" && !k.startsWith("pending:") && !known.has(k) && recordSecond(m) === second
		);
		const [first] = matching;
		if (!first || recordedNodes(this.mustRead()).has(node.nodeId)) return;
		const holdingId = this.holdingIdFor("issue_transfer_out's check");
		try {
			const origin = await this.gh.issueOrigin(node.nodeId);
			if (origin && !origin.from.includes(holdingId) && !origin.from.includes(null)) return;
			for (const [key, record] of matching) {
				const read = await this.gh.issueNodeById(key);
				if (read?.repoDatabaseId !== holdingId) refuse(record.originalNumber, "may be");
			}
		} catch (err) {
			if (err instanceof ScrubRefusal) throw err;
			refuse(first[1].originalNumber, `could not be told apart (${escapeText(errMessage(err))}) from`);
		}
	}

	/**
	 * Undo a transfer-out's pre-record and refund the op (a short section): the pre-record
	 * exists only while the transfer is in flight, so the undo removes exactly that entry.
	 */
	private undoTransferRecord(
		start: StartScope,
		key: string,
		session: SessionRecord,
		// Undefined: the op stays spent.
		budget: string | undefined,
		entry?: { nodeId: string; previous: string | undefined }
	): Promise<string> {
		const spent = budget === undefined;
		return this.savingAfter(
			(state) => {
				const scrubId = start.scrub.scrubId;
				// Round-6 H2: only the unfinished chain the action started on — a retired chain
				// sharing its old id must never have its records undone (they are the only memory
				// of its issues).
				const live = this.startedChain(state, start)?.chain;
				const kept = notRefunded(start, live, session);
				if (kept !== undefined || !live) return spent ? "" : (kept ?? "");
				const movedOut = { ...live.movedOut };
				delete movedOut[key];
				const sessions = live.sessions.map((s) =>
					budget !== undefined && s.openedAt === session.openedAt
						? { ...s, remaining: { ...s.remaining, [budget]: (s.remaining[budget] ?? 0) + 1 } }
						: s
				);
				const undone = entry ? withoutTransfer(live, entry.nodeId, entry.previous) : live;
				this.writeChain(state, scrubId, { ...undone, movedOut, sessions });
				return spent ? "" : REFUNDED;
			},
			spent ? entryUnsaved : refundUnsaved
		);
	}

	/**
	 * Whether GitHub clearly refused a move, so that nothing was moved: the one decision that lets a request end a
	 * move's entry. Anything else is no answer, and the issue is looked up.
	 */
	private moveRefused(err: unknown): boolean {
		if (isRecord(err) && isRecordArray(err.graphqlErrors)) return this.refusedWhole(err, "transferIssue", err.graphqlErrors);
		return this.isRefundable(err) || this.isForbidden(err);
	}

	/**
	 * Whether a GraphQL answer refuses the whole of `mutation`: its field has no data, every error is about the
	 * mutation itself and every error is of a refusing kind. A missing right refuses too, though it isn't refunded.
	 */
	private refusedWhole(err: Record<string, unknown>, mutation: string, errors: Array<Record<string, unknown>>): boolean {
		const data = isRecord(err.answer) && isRecord(err.answer.data) ? err.answer.data[mutation] : undefined;
		const aboutIt = ({ path }: Record<string, unknown>): boolean =>
			path === undefined || (Array.isArray(path) && path.length === 1 && path[0] === mutation);
		const refusing = new Set<unknown>(["RATE_LIMITED", "NOT_FOUND", "UNPROCESSABLE", "FORBIDDEN"]);
		return (
			(data === undefined || data === null) &&
			errors.length > 0 &&
			errors.every((e) => aboutIt(e)) &&
			errors.every((e) => refusing.has(e.type ?? (isRecord(e.extensions) ? e.extensions.code : undefined)))
		);
	}

	private isRateLimit(err: unknown): boolean {
		// A node read that hit the GraphQL limit says so itself: it stays an unknown outcome for a refund.
		if (isRecord(err) && err.rateLimited === true) return true;
		return whyUnread(err).why === "limit" && this.isRefundable(err);
	}

	/** GitHub won't let this token do it: a 403 that is no rate limit, or a GraphQL `FORBIDDEN`. */
	private isForbidden(err: unknown): boolean {
		return whyUnread(err).why === "forbidden";
	}

	/** One read a restore kind needs before it writes. When it fails, every item of the kind not yet applied is recorded as a read
	 * failure and the caller leaves the kind; a rate limit stops the call. */
	private async listRead<T>(chain: ChainRecord, kind: string, failed: RestoreFailure[], read: () => Promise<T>): Promise<T | undefined> {
		try {
			return await read();
		} catch (err) {
			if (this.isRateLimit(err)) throw err;
			const status = itemStatus(err);
			const applied = new Set(chain.restoreKinds[kind] ?? []);
			for (const item of restoreItemsOf(kind, asRecord(chain.snapshot?.kinds)?.[kind]))
				if (!applied.has(item)) failed.push({ item, status, kind: "read" });
			return undefined;
		}
	}

	/** Whether the upstream response proves nothing was written (design #291 §3, Q6): the
	 * REST 403/429 rate-limit and 404/422 refusals, or a GraphQL failure carrying its parsed
	 * errors with EVERY error RATE_LIMITED, NOT_FOUND or UNPROCESSABLE and no data (the
	 * helper throws GraphqlNoDataError only when the data is unusable). 5xx, timeouts,
	 * dropped connections and GraphQL partial successes are never refunded. */
	private isRefundable(err: unknown): boolean {
		const status = errStatus(err);
		if (status === 429 || status === 404 || status === 422) return true;
		// Only a rate-limit 403 proves nothing was written; any other 403 (a permission wall, a
		// terms-of-service block) does not.
		if (status === 403) return isLimit403(err);
		const graphqlErrors = isRecord(err) && isRecordArray(err.graphqlErrors) ? err.graphqlErrors : undefined;
		if (graphqlErrors === undefined) return false;
		// An answer to a mutation also has to refuse the whole of it.
		const mutation = isRecord(err) && isRecord(err.answer) ? err.answer.mutation : undefined;
		if (isRecord(err) && typeof mutation === "string" && !this.refusedWhole(err, mutation, graphqlErrors)) return false;
		return (
			graphqlErrors.length > 0 &&
			graphqlErrors.every((e) => {
				const extensions = isRecord(e.extensions) ? e.extensions : {};
				const code = e.type ?? extensions.code;
				return code === "RATE_LIMITED" || code === "NOT_FOUND" || code === "UNPROCESSABLE";
			})
		);
	}

	private holdingIdFor(what: string): number {
		const holdingId = this.repoIds()?.holdingId;
		if (holdingId === undefined) throw new Error(`the holding repo's id is not resolved — ${what} cannot run`);
		return holdingId;
	}

	/** The issue `abort` returns next. Ones not in `retry` and with no open move go first, lowest number first, with no
	 * read. Then those, oldest failure first, each looked up: one in holding is sent again (`holding` is its number there,
	 * `open` says that its request is out), one in the old repo is back already (`back`), and every other answer skips it
	 * with the reason; ones GitHub doesn't find are then looked for in the old repo. */
	private async nextToReturn(
		scope: { scrub: ScrubRecord; chain: ChainRecord },
		action: string,
		context: ScrubAudit & { scrubId: string }
	): Promise<{
		pick?: string;
		holding?: number;
		open?: boolean;
		back?: { keys: string[]; nodes: Array<{ number: number; nodeId?: string }> };
		skipped: string[];
		/** Set when the call stopped at its limit of skipped issues. */
		more?: boolean;
		/** Set when a skipped issue is one that running `abort` again alone won't return. */
		retire?: boolean;
	}> {
		const ctx = this.lookContext(scope, action);
		const { chain } = ctx;
		const out = Object.entries(chain.movedOut).filter(([k, v]) => v.resolution === "in-holding" && !k.startsWith("pending:"));
		const open = openMoves(chain, this.now())
			.filter((m) => m.to === "back")
			.map((m) => m.key);
		const queued = [...new Set([...(chain.retry ?? []), ...open])];
		const skipped: string[] = [];
		const passed: string[] = [];
		let stopped: ScrubRefusal | undefined;
		// Set when an issue's place or marks weren't looked at: the lost ones can't be counted then.
		let unread = false;
		const halt = (what: string, err: unknown): never => {
			stopped = new ScrubRefusal(
				`abort stopped and sent nothing: ${what} could not be read (${escapeText(errMessage(err))}). Run abort again later.`,
				{ scrub: context }
			);
			throw stopped;
		};
		// What every issue is compared with is read once a call, and a failure of it ends the call.
		const once = <T>(what: string, read: () => Promise<T>): (() => Promise<T>) => {
			let answer: Promise<T> | undefined;
			return () =>
				(answer ??= read().catch((err: unknown) => {
					if (err === stopped) throw err;
					return halt(what, err);
				}));
		};
		const identity = once(chain.oldName, () => this.gh.identity(chain.oldName));
		// With the old repo gone there is nothing to lack a mark: the transfer refuses and names the way out.
		const there = async <T>(read: () => Promise<T>): Promise<T | undefined> =>
			(await identity())?.id === chain.oldId ? read() : undefined;
		const lists = {
			labels: once(`the labels of ${chain.oldName}`, () => there(() => this.gh.labels(chain.oldName))),
			milestones: once(`the milestones of ${chain.oldName}`, () => there(() => this.gh.milestones(chain.oldName))),
			/** A failed read of one issue only skips it, unless GitHub asks to stop. */
			stop: (err: unknown, what: string): void => {
				if (err === stopped) throw err;
				if (this.isRateLimit(err)) halt(what, err);
				unread = true;
			}
		};
		// An issue that would lose a label or its milestone, or whose marks can't be read, is skipped like any other.
		const movable = async (nodeId: string, number: number): Promise<boolean> => {
			const why = await this.marksWhy(
				nodeId,
				chain.oldName,
				number,
				"Create or change it there",
				(lacked) =>
					// What is taken off is gone with the abort, so it is written down.
					this.manualLine(
						context.scrubId,
						chain.oldName,
						`abort: issue #${number} has ${lacked}, which ${chain.oldName} lacks. If it is taken off to move it back, put it on again by hand.`,
						true
					),
				lists
			);
			if (why === undefined) return true;
			skipped.push(why);
			passed.push(nodeId);
			return false;
		};
		let retire = false;
		let more = false;
		// Asked before another issue is looked at.
		const full = (): boolean => {
			if (skipped.length < ABORT_SKIPS) return false;
			more = true;
			return true;
		};
		const seen = this.abortSkipped.get(chain.nonce) ?? [];
		// What an earlier call went past comes after the rest, the longest ago first.
		const turn = (key: string): number => seen.indexOf(key);
		const fresh = out
			.filter(([k]) => !queued.includes(k))
			.sort((a, b) => turn(a[0]) - turn(b[0]) || a[1].originalNumber - b[1].originalNumber);
		const moves = [...queued]
			.sort((a, b) => turn(a) - turn(b))
			.flatMap((nodeId): Array<Omit<OpenMove, "at">> => {
				const record = out.find(([k]) => k === nodeId)?.[1];
				return record ? [{ key: nodeId, nodeId, record, to: "back" }] : [];
			});
		const passedBefore = fresh.filter(([k]) => turn(k) >= 0);
		// Those to send again are looked up together, so they come before or after the passed fresh ones as one.
		const beforeMoves = moves.every((m) => turn(m.key) > Math.min(...passedBefore.map(([k]) => turn(k))));
		type Pick = { pick?: string; holding?: number; open?: boolean; back?: Extract<Seen, { is: "arrived" }>; skipped: string[] };
		const fromFresh = async (records: typeof fresh): Promise<Pick | undefined> => {
			for (const [nodeId, record] of records) {
				if (full()) break;
				if (await movable(nodeId, record.originalNumber)) return { pick: nodeId, skipped };
			}
			return undefined;
		};
		const fromMoves = async (): Promise<Pick | undefined> => {
			const limit = {
				full,
				// Lost issues aren't matched by number unless every issue was looked at.
				unlooked: (): string | undefined =>
					more ? ": looked up in the old repo once ten or fewer others are left to skip" : unread ? "" : undefined
			};
			for await (const looked of lookEach(ctx, moves, [], limit)) {
				const { seen: found } = looked;
				const [move] = looked.moves;
				if (!move) continue;
				if (looked.lost) retire = true;
				if (found.is === "there") {
					// A request that is out was checked when it was sent.
					const sent = open.includes(move.key);
					if (sent || (await movable(move.key, move.record.originalNumber)))
						return { pick: move.key, holding: found.number, open: sent, skipped };
					continue;
				}
				if (found.is === "arrived") return { pick: found.keys[0], back: found, skipped };
				if (found.is === "unreachable") lists.stop(found.error, `issue #${move.record.originalNumber}`);
				// One that was read and is passed goes to the end of the queue. One GitHub doesn't find stays.
				if (!looked.lost) passed.push(move.key);
				if (found.is === "unknown") {
					skipped.push(found.why);
					if (found.apart) retire = true;
				} else if (looked.lost) {
					const group = looked.moves.map((m): [string, ChainRecord["movedOut"][string]] => [m.key, m.record]);
					const why = looked.unasked ? "" : `, and could not be looked up (${escapeText(errMessage(found.error))})`;
					skipped.push(`${notFound(group)}${why}`);
				} else skipped.push(`#${move.record.originalNumber} could not be read (${escapeText(errMessage(found.error))}): run abort again`);
			}
			return undefined;
		};
		const steps = [
			() => fromFresh(fresh.filter(([k]) => turn(k) < 0)),
			() => fromFresh(beforeMoves ? passedBefore : []),
			fromMoves,
			() => fromFresh(beforeMoves ? [] : passedBefore)
		];
		for (const step of steps) {
			const picked = await step();
			if (picked) return picked;
		}
		if (more) this.abortSkipped.set(chain.nonce, [...seen.filter((n) => !passed.includes(n)), ...passed]);
		return { skipped, retire, more };
	}

	/** What one arrival makes of the chain: the record, the halt it may bring, the phase and the line for `manual.md`. */
	private applyArrival(
		scrubId: string,
		chain: ChainRecord,
		arrival: Arrival,
		{ at, end = false, note = "" }: { at: string; end?: boolean; note?: string }
	): { chain: ChainRecord; halt?: HaltRecord } {
		const recorded = recordArrival(chain, arrival, { at, end });
		if (recorded.halt) return { chain: { ...this.applyHalt(chain, recorded.halt), claim: null }, halt: recorded.halt };
		const written = advance(recorded.chain);
		if (recorded.line) this.manualLine(scrubId, written.oldName, `${recorded.line}${note}`);
		return { chain: written };
	}

	/**
	 * Write one arrival, in the caller's section. `record` stands in for a record that is no longer there, and
	 * `end` lets a last issue back end the chain.
	 */
	private writeArrival(
		state: ScrubState,
		scope: { scrub: ScrubRecord; chain: ChainRecord },
		arrival: Arrival,
		{ record, deleted, end, note }: { record?: MovedRecord; deleted?: ChainRecord["delete"]; end?: boolean; note?: string }
	): { chain: ChainRecord; archive: ReturnType<typeof archiveNotice> } {
		const [key] = arrival.keys;
		const movedOut = { ...scope.chain.movedOut };
		if (record && key !== undefined) movedOut[key] ??= record;
		const chain = { ...scope.chain, movedOut, ...(deleted ? { delete: deleted } : {}) };
		const applied = this.applyArrival(scope.scrub.scrubId, chain, arrival, {
			at: iso(this.effectiveNow(state)),
			...(end ? { end } : {}),
			...(note ? { note } : {})
		});
		const ended = applied.chain.phase === "aborted" && scope.chain.phase !== "aborted";
		const archive = ended ? this.abortedArchive(scope.scrub.scrubId, applied.chain) : undefined;
		this.writeChain(state, scope.scrub.scrubId, applied.chain);
		return { chain: applied.chain, archive };
	}

	/**
	 * Change the chain a call started on in a short section of its own, and no other chain. Returns false when it is
	 * no longer open.
	 */
	private async patchStartedChain(start: StartScope, change: (chain: ChainRecord) => ChainRecord): Promise<boolean> {
		return this.store.run(() => this.changeStartedChain(this.mustRead(), start, change));
	}

	/** Change the chain a call started on in the state given. False when it is no longer open. */
	private changeStartedChain(state: ScrubState, start: StartScope, change: (chain: ChainRecord) => ChainRecord): boolean {
		const found = this.startedChain(state, start);
		if (!found) return false;
		this.writeChain(state, found.scrub.scrubId, change(found.chain));
		return true;
	}

	/**
	 * Archive one in-holding issue before it goes back into a repo a late DELETE may still hit (design #383):
	 * the archive is read once first (a broken file stops the call with its own text), then the issue is
	 * archived, marked `movedBack` so neither holding_delete nor the relink treats it as proof of a delete.
	 * Only a chain that has a \`deleteSent\` needs it. Nothing is sent or spent when it fails.
	 */
	private async archiveBeforeMoveBack(
		scope: { scrub: Pick<ScrubRecord, "scrubId">; chain: ChainRecord },
		nodeId: string,
		original: number,
		context: ScrubAudit
	): Promise<void> {
		if (!deleteWentUnanswered(scope.chain)) return;
		const identity = { scrubId: scope.scrub.scrubId, oldId: scope.chain.oldId };
		const archiveFile = this.store.archivePath(scope.chain.oldName, identity);
		try {
			this.store.readArchive(scope.chain.oldName, identity);
		} catch (err) {
			throw new ScrubRefusal(
				`The archive ${archiveFile} can't be read (${errMessage(err)}), so issue #${original} was not moved back. It is safe in the holding repo. Ask root to look at that file and to move it aside, not delete it: it may hold the only copy of other issues. Then run this again.`,
				{ scrub: context }
			);
		}
		const fail = (why: string): never => {
			throw new ScrubRefusal(
				`Issue #${original} could not be archived (${why}), so it was not moved back. A delete of ${scope.chain.oldName} was never answered, and without the archive the issue could be lost with the repo. It is safe in the holding repo. Try again.`,
				{ scrub: context }
			);
		};
		let read: Awaited<ReturnType<ScrubGithub["issueArchive"]>>;
		try {
			const node = await this.gh.issueNodeById(nodeId);
			if (!node) return fail("its node was not found");
			// Not in holding any more: say where it is, instead of calling it safe there.
			if (node.repoDatabaseId !== this.repoIds()?.holdingId)
				throw new ScrubRefusal(
					`Issue #${original} is not in the holding repo: it is ${node.repoDatabaseId === scope.chain.oldId ? `back in ${scope.chain.oldName} (an earlier transfer arrived)` : `in the repo with id ${node.repoDatabaseId}`}. Nothing was moved. Ask root to end this chain: sudo gh-broker scrub retire ${shellQuote(scope.chain.oldName)}.`,
					{ scrub: context }
				);
			read = await this.gh.issueArchive(this.holdingName(), node.number);
		} catch (err) {
			if (err instanceof ScrubRefusal) throw err;
			return fail(errMessage(err));
		}
		if (read.nodeId !== nodeId) return fail("the issue read back is not the recorded one");
		try {
			await this.store.run(() => {
				this.store.appendArchive(
					scope.chain.oldName,
					{
						originalNumber: original,
						nodeId,
						title: read.title,
						body: read.body,
						state: read.state,
						createdAt: read.createdAt,
						closedAt: read.closedAt,
						labels: read.labels,
						comments: read.comments,
						archivedAt: iso(this.now()),
						...(read.author !== undefined ? { author: read.author } : {}),
						movedBack: true
					},
					identity
				);
			});
		} catch (err) {
			return fail(errMessage(err));
		}
	}

	/**
	 * The DELETEs a new chain takes over from chains that ended for the same old repo (same id or same name; the name
	 * counts because a DELETE goes by name, and a repo created again has a new id). With open entries it takes the open ones
	 * of all of them, and \`deleteCleared\` only when none is open, so a retire does not get around the stop.
	 */
	private takenOverDeletes(
		state: ScrubState,
		oldId: number,
		oldName: string
	): Partial<Pick<ChainRecord, "deleteSent" | "deleteCleared" | "unreadAtDelete">> {
		const ended = Object.values(state.scrubs)
			.flatMap((sc) => sc.chains)
			.filter((c) => chainOver(c) && isChainOf(oldId, oldName)(c))
			.filter((c) => deleteWentUnanswered(c));
		if (ended.length === 0) return {};
		const open = ended.flatMap((c) => openDeletes(c, this.now())?.sent ?? []).sort();
		const unread = [...new Set(ended.flatMap((c) => c.unreadAtDelete ?? []))];
		const named = unread.length > 0 ? { unreadAtDelete: unread } : {};
		if (open.length > 0) return { deleteSent: open, ...named };
		const cleared = ended
			.map((c) => c.deleteCleared)
			.filter((at): at is string => at !== undefined)
			.sort()
			.at(-1);
		return {
			deleteSent: ended.flatMap((c) => c.deleteSent ?? []).sort(),
			...(cleared !== undefined ? { deleteCleared: cleared } : {}),
			...named
		};
	}

	/** The issues the scrub's chains have recorded as in holding: moved out and not yet back or deleted, rebuilt-pending, or pending adoption. */
	private recordedInHolding(scrub: ScrubRecord | undefined): number {
		let count = 0;
		for (const chain of scrub?.chains ?? [])
			for (const [key, record] of Object.entries(chain.movedOut))
				if (key.startsWith("pending:") || record.resolution === "in-holding" || record.resolution === "rebuilt-pending") count++;
		return count;
	}

	/** What a repo that vanished during a move back adds when a DELETE of its name never got an answer. */
	private lateDeleteSuffix(chain: ChainRecord): string {
		const sent = chain.deleteSent?.[0];
		return sent === undefined
			? ""
			: `. A delete of ${chain.oldName} was sent at ${sent} and GitHub didn't confirm it. It may have finished late. manual.md says how to restore the repo`;
	}

	/** Save a transfer's entry (the time it is sent) in a short section of its own, directly before the request. Returns the entry it replaced. */
	private async markTransfer(
		start: StartScope,
		action: string,
		nodeId: string,
		at: string,
		issue: { number: number; lock: IssueLock | undefined }
	): Promise<{ previous: string | undefined }> {
		let previous: string | undefined;
		const done = await this.patchStartedChain(start, (c) => {
			const marked = withTransfer(owing(c, issue.number, issue.lock), nodeId, at);
			previous = marked.previous;
			return marked.chain;
		});
		if (!done)
			throw new ScrubRefusal(`the chain this call started on at ${start.chain.oldName} is no longer open — the transfer was not sent`, {
				scrub: { action, scrubId: start.scrub.scrubId, chain: start.chain.oldName, target: start.chain.oldName }
			});
		return { previous };
	}

	/**
	 * The failure of a move that was never sent and doesn't read as GitHub's own refusal, which
	 * {@link neverSent} ends. One that does read so ends as a refusal of the request.
	 */
	private heldUnsent(outcome: Outcome): { error: unknown } | undefined {
		return outcome.is === "unsent" && !this.isRefundable(outcome.error) ? { error: outcome.error } : undefined;
	}

	/**
	 * The end of a move whose request never went out. `undo` takes back what the call recorded for it and gives the
	 * op back, or says why not; a halted chain gets nothing back until root settles it.
	 */
	private async neverSent(
		start: StartScope,
		what: string,
		error: unknown,
		context: ScrubAudit,
		undo: (halted: boolean, replaced: boolean) => Promise<string>
	): Promise<ScrubRefusal> {
		const read = this.store.read();
		const live = read.ok ? this.openChain(read.state, start)?.chain : undefined;
		const replaced = read.ok && live !== undefined && !this.startedChain(read.state, start);
		const why = replaced ? "the chain this call started on was replaced while it ran" : errMessage(error);
		const words = await undo(live !== undefined && isHalted(live), replaced);
		return new ScrubRefusal(`${what} was not sent: ${why} — ${words}`, { scrub: context });
	}

	/** Put a transfer's entry back to what it was, after a refusal that proves nothing was written. */
	private unmarkTransfer(start: StartScope, nodeId: string, previous: string | undefined, also?: Partial<ChainRecord>): Promise<string> {
		return this.savingAfter((state) => {
			this.changeStartedChain(state, start, (c) => ({ ...withoutTransfer(c, nodeId, previous), ...also }));
			return "";
		}, entryUnsaved);
	}

	/** Write the section's chain back with fresh copies (a failed write leaves the state
	 * exactly as it was). */
	private writeChain(state: ScrubState, scrubId: string, chain: ChainRecord): void {
		const scrub = state.scrubs[scrubId];
		if (!scrub)
			throw new ScrubRefusal("the scrub's record vanished while the section ran — refusing fail closed", { scrub: { action: "reserve" } });
		// Round-5 H1: the write replaces only the LIVE chain with this old id. A retired or
		// finished chain sharing it (the retire-then-continue case) is history — overwriting
		// it would lose the only record of its issues.
		// Saved with the write that ends the chain, so that no rate limit or crash before a lock leaves one unnamed.
		if (chain.phase === "aborted")
			for (const number of Object.keys(chain.unlocked ?? {}).map(Number))
				this.manualLine(
					scrubId,
					chain.oldName,
					`${owedLock(chain, number)}: unlocked by the broker, so lock it by hand unless a later line says the broker did`
				);
		this.store.write({
			...state,
			scrubs: {
				...state.scrubs,
				[scrubId]: { ...scrub, chains: scrub.chains.map((c) => (!chainOver(c) && c.oldId === chain.oldId ? chain : c)) }
			}
		});
	}

	/** The abort mapping and the like go to manual.md beside the store — never into a repo,
	 * never into the audit. A failed write is logged and does not block the action. */
	/**
	 * The chain's snapshot record for a read, and the manual.md lines that go with it: the custom roles and the
	 * checklist of what the restore never does. The single open, the batch draw and `settings_snapshot` all build
	 * theirs here, so every way of taking a snapshot leaves the same checklist.
	 */
	private recordSnapshot(
		scrubId: string,
		chain: ChainRecord,
		read: Pick<ChainSnapshot, "kinds" | "issueState" | "orgSecretAccess" | "pulls" | "settings">,
		takenAt: number,
		format: number | undefined,
		readPublic = false
	): ChainSnapshot {
		const { kinds, settings } = withKept(chain, read, readPublic);
		// A reading of a private repo that was public is the one of what the switch changed: nothing is read twice.
		const meta = read.kinds.meta;
		const switched =
			settings && read.settings && wasPublic(chain) && isRecord(meta) && meta.private === true
				? { at: iso(takenAt), settings: switchedRows(settings, read.settings) }
				: undefined;
		const snapshot: ChainSnapshot = {
			takenAt: iso(takenAt),
			...(switched ? { switched } : {}),
			...(format !== undefined ? { format } : {}),
			kinds,
			...(settings ? { settings } : {}),
			issueState: read.issueState,
			...(read.pulls ? { pulls: read.pulls } : {}),
			orgSecretAccess: read.orgSecretAccess
		};
		const customRoles = this.customRolesLine(snapshot);
		// Once each: a later snapshot would write them again.
		if (customRoles) this.manualLine(scrubId, chain.oldName, customRoles, true);
		for (const line of this.manualItemsLines(snapshot, chain.npmProvenance === true, chain))
			this.manualLine(scrubId, chain.oldName, line, true);
		return snapshot;
	}

	/** The manual.md items the restore never performs (design §4c, Manual): written when
	 * the snapshot is taken, so the human checklist exists from the start. */
	private manualItemsLines(snapshot: ChainSnapshot, npmProvenance: boolean, chain: ChainRecord): string[] {
		const hooks = isRecordArray(snapshot.kinds.webhooks) ? snapshot.kinds.webhooks.filter(hasSecret).length : 0;
		const lines = tableLines(snapshot, chain?.destructionSet ?? undefined);
		if (hooks > 0)
			lines.push(`the snapshot holds ${hooks} webhook(s) — they are recreated inactive; turn each on by hand when its secret is back`);
		if (npmProvenance) lines.push(NPM_LINE);
		lines.push(...this.urllessWebhooksLines(snapshot));
		const waiting = waitingEnvironments({ ...chain, snapshot });
		if (waiting.length > 0) lines.push(waitingLine({ ...chain, snapshot }, waiting));
		return lines;
	}

	/** The pull requests read now; an empty list without a read when GitHub counts none. */
	private async readPulls(github: ScrubGithub, fullName: string, count: number): Promise<Record<string, PullState>> {
		return count === 0 ? {} : await github.pullStates(fullName);
	}

	/** A delete is approved only over a snapshot's list, so a repo without one isn't reserved, single and batch. */
	private refuseUnread(
		chain: ChainRecord | undefined,
		ask: ReturnType<typeof stopOf<"noSnapshot">>,
		fullName: string,
		prefix: string,
		context: ScrubAudit
	): void {
		if (chain && !ask(chain)) return;
		// The open takes the snapshot itself: a chain without one is an open whose read failed.
		const first = chain ? "Take settings_snapshot" : "Open it first";
		throw new ScrubRefusal(
			`${prefix}${fullName} hasn't been read yet, so there is no list to approve. ${first}, then reserve its delete. Nothing was reserved.`,
			{ scrub: context }
		);
	}

	/** The delete reserve's look at the settings, single and batch. */
	private async settingsForReserve(
		github: ScrubGithub,
		chain: ChainRecord | undefined,
		fullName: string,
		prefix: string,
		context: ScrubAudit,
		ask: ReturnType<typeof stopOf<"settings">>,
		unread: string[],
		isPrivate: boolean | undefined
	): Promise<SettingsAsked> {
		const now = await this.readOrRefuse("the repo's settings", { scrub: context }, () => github.readSettings(fullName), prefix);
		const refused = (text: string): ScrubRefusal => new ScrubRefusal(`${prefix}${text} Nothing was reserved.`, { scrub: context });
		const wrong = namedRefusal(unread, now);
		if (wrong) throw refused(`reserve: ${wrong}.`);
		const named = namedUnreadOf(unread, now);
		const why = ask(chain, now, named, "reserve", isPrivate);
		if (why) throw refused(why.text);
		return { lines: unreadLines(chain?.oldName ?? fullName, unread, now, chain?.snapshot?.settings), named };
	}

	/** The delete reserve's checks on the pull requests, single and batch: the snapshot lists them all, and the word matches. */
	private async pullsForReserve(
		github: ScrubGithub,
		chain: ChainRecord | undefined,
		fullName: string,
		destruction: DestructionSet,
		word: unknown,
		prefix: string,
		context: ScrubAudit
	): Promise<PullsWord | undefined> {
		const count = destruction.pullRequests ?? 0;
		const live = await this.readOrRefuse(
			"the list of pull requests",
			{ scrub: context },
			() => this.readPulls(github, fullName, count),
			prefix
		);
		const listed = pullListRefusal(chain, count, live);
		const said = pullsWord(word, count, live);
		const refusal = listed ?? ("refusal" in said ? said.refusal : undefined);
		if (refusal) throw new ScrubRefusal(`${prefix}${refusal}. Nothing was reserved.`, { scrub: context });
		return "refusal" in said ? undefined : said.pulls;
	}

	/** The webhooks the restore skips: without a URL (GitHub's schema allows one), or with an address that can't be
	 * read. Ids only, never a URL. */
	private urllessWebhooksLines(snapshot: ChainSnapshot): string[] {
		const hooks = unaddressedHooks(snapshot);
		const line = (missing: boolean, what: string): string[] => {
			const ids = hooks.filter((hook) => hook.missing === missing).map((hook) => hook.id);
			return ids.length > 0 ? [`webhook(s) ${ids.join(", ")} ${what} — check them by hand`] : [];
		};
		return [
			...line(true, "have no URL in the snapshot and are not recreated"),
			...line(false, "have an address in the snapshot that can't be read, and are not recreated")
		];
	}

	/**
	 * The custom roles in a snapshot: the roles of collaborators and teams that are not on
	 * the standard ladder. A custom role's definition is org-level
	 * and can change between the snapshot and the restore, so the snapshot names them in
	 * manual.md instead of trusting the mapping.
	 */
	private customRolesLine(snapshot: ChainSnapshot): string | undefined {
		const roles = customRoles(snapshot.kinds);
		if (roles.length === 0) return undefined;
		return `the snapshot carries custom role(s) ${roles.map((r) => `"${r}"`).join(", ")} — their definitions are org-level and can change before the restore`;
	}

	/** Queues a line for manual.md: saved with the state write of the section it is called in, or at once. Never throws. */
	private manualLine(scrubId: string, chainName: string, line: string, once = false): void {
		this.store[once ? "queueOnce" : "queue"](`${scrubId} ${chainName}: ${line}`);
	}

	/** The day an aborted chain's archive is deleted, queued for manual.md; undefined for a chain that is kept. */
	private abortedArchive(scrubId: string, chain: ChainRecord): ReturnType<typeof archiveNotice> {
		const archive = archiveNotice(chain);
		if (archive) this.manualLine(scrubId, chain.oldName, `the chain was aborted. ${archive.text}`);
		return archive;
	}

	/** Appends everything queued; a failure is logged, never thrown (the timer calls this with no one to catch it). */
	private async settleManual(): Promise<void> {
		try {
			await this.store.flush();
		} catch (err) {
			console.error(`gh-broker: the manual entry could not be written (${errMessage(err)})`);
		}
	}

	/**
	 * The open's SECOND section: consume the (durably spent) reservation and open the
	 * session — the session record, the snapshot taken in between, and the phase change to
	 * `snapshotted` all land in one durable write with the consume. The reservation's spent
	 * marker makes every other consume refuse.
	 */
	private async openConsume(
		r: ScrubReservation & { kind: "open" },
		section1: OpenSection1,
		fullName: string,
		snapshot: SnapshotRead | undefined
	): Promise<OpenOutcome & { phaseChanged: boolean; chain: ChainRecord }> {
		const context = section1.context;
		return this.store.run(async () => {
			const state = this.mustRead();
			const now = this.effectiveNow(state);
			const r2 = state.reservation;
			const run = this.running.get(r.id);
			// A repeated call can clear this reservation while the open runs ("already spent" voids
			// it). The open goes on without it while the slot is still empty and nobody called
			// `cancel`; with the slot taken by someone else, or after a `cancel`, it refuses.
			const clearedByRepeat = r2 === null && run !== undefined && !run.cancelled;
			if (!clearedByRepeat && (!r2 || r2.id !== r.id))
				throw new ScrubRefusal("no reservation is pending — it cleared while the snapshot ran; the code is spent and the open failed", {
					scrub: context,
					otp: section1.otpAudit
				});
			if (r2 && r2.spentAt === undefined)
				this.voidHere(state, "the reservation's spend record vanished — refusing fail closed", context, section1.otpAudit);
			// The reservation is the same one section 1 spent (checked above); the open kind
			// is pinned by the state the reserve wrote.
			if (r2 && r2.kind !== "open")
				throw new ScrubRefusal("the pending reservation is not an open one — refusing fail closed", {
					scrub: context,
					otp: section1.otpAudit
				});
			const openR2 = r2 ?? r;
			const scrub = state.scrubs[section1.record.scrubId];
			if (!scrub)
				throw new ScrubRefusal("the scrub's record vanished while the section ran — refusing fail closed", {
					scrub: { action: "reserve" },
					otp: section1.otpAudit
				});
			const chain = this.startedChain(state, { scrub: section1.record, chain: section1.chain })?.chain;
			if (!chain) throw new ScrubRefusal("the chain vanished while the snapshot ran", { scrub: context, otp: section1.otpAudit });
			// One durable write covers the consume and the open (design #291 §3b): reservation
			// gone, cooldown started, session + snapshot + phase persisted.
			// A continuation supersedes the chain's earlier sessions (round-3 item 2): the new
			// session carries the share the chain already committed, so the earlier ones stop
			// being live here — otherwise a crashed session and its continuation would both
			// hold the whole cap and the earlier session's length math would starve it.
			const recorded = snapshot ? this.recordSnapshot(section1.record.scrubId, chain, snapshot, now, SNAPSHOT_FORMAT) : undefined;
			const changed = approvedChange(openR2, chain, {
				now,
				live: (session) => sessionIsLive(chain, session, state, now),
				...(recorded ? { recorded } : {})
			});
			// A chain this further session finds stuck (an empty walk, an Actions waiver) moves on here.
			const opened = advance(changed);
			const phase = opened.phase;
			try {
				this.store.write({
					...state,
					reservation: null,
					// A reservation that isn't this call's own was cleared by a repeated call: the cooldown
					// that follows can't be made shorter by this save.
					cooldownUntilMs: r2
						? now + this.limits.cooldownSeconds * 1000
						: Math.max(state.cooldownUntilMs, now + this.limits.cooldownSeconds * 1000),
					scrubs: {
						...state.scrubs,
						[section1.record.scrubId]: {
							...scrub,
							chains: scrub.chains.map((c) => (!chainOver(c) && c.oldId === section1.chain.oldId ? opened : c))
						}
					}
				});
				// The crash point: the write landed — the session row, the snapshot and the
				// phase are on disk; the session is live and nothing else has happened yet.
				await crashPoint("session");
			} catch (err) {
				// The spend (section 1) is durable, so the disk itself refuses every retry; the
				// chain exists in phase open with no session — the recovery is a continuation
				// reserve, which reopens and retakes the snapshot.
				throw new ScrubRefusal(
					`the open's write failed (${errMessage(err)}) — the code's spend IS recorded, so this reservation can never be consumed; reserve again`,
					{ scrub: context, ...(section1.otpAudit ? { otp: section1.otpAudit } : {}) }
				);
			}
			return {
				result: {
					scrubId: section1.record.scrubId,
					chain: { repo: chain.oldName, repoId: chain.oldId, phase },
					session: {
						name: openR2.session,
						openedAt: iso(now),
						expiresAt: iso(now + openR2.sessionLengthSeconds * 1000),
						budgets: { ...openR2.budgets },
						globalShare: openR2.globalShare
					},
					holdingLock: section1.acquired ? "acquired" : "held"
				},
				audit: { ...context, target: `${fullName} (id ${chain.oldId})` },
				otp: section1.otpAudit,
				marker: undefined,
				phaseChanged: phase !== chain.phase,
				chain: opened
			};
		});
	}

	/**
	 * The one place an approval is used (#383, #403): inside one locked section, every check
	 * on the saved state, then the approval is saved as used, then the code is checked. There
	 * is no await between the steps, so nothing else can run in between. `session_open`,
	 * `repo_delete`, `npm_ack` and `batch_approve` all go through it.
	 *
	 * - The reservation must be this one, not used, not expired, and match the kind, the user,
	 *   the connection, the session name and the token.
	 * - `check` is the action's own checks on the same state. Its `refuse` voids the reservation:
	 *   no code was checked, so nothing was spent.
	 * - The "used" mark is saved first. If that fails the code is not checked (`ApprovalNotSaved`;
	 *   the caller voids the reservation from outside the section).
	 * - A refused code voids the reservation and carries the gate's audit fields.
	 *
	 * It returns the state as it is now (read again, after the code check) and the code's result,
	 * which every refusal after this point has to carry.
	 */
	private useApproval(a: {
		reservationId: string;
		kind: ScrubReservation["kind"];
		/** The text after "reservation <id> is a <kind> reservation, " when the kind is wrong. */
		wrongKind: string;
		caller: Caller;
		sessionName: string;
		tokenHash: string;
		tool: string;
		otp: unknown;
		context: ScrubAudit;
		check?: (state: ScrubState, reservation: ScrubReservation, refuse: (message: string) => never) => void;
		/** Keep the reservation in `running` under this entry until the caller removes it (a call that goes on after this section). */
		running?: { cancelled: boolean };
	}): { state: ScrubState; reservation: ScrubReservation; otpAudit: OtpAudit } {
		let state = this.mustRead();
		const r2 = state.reservation;
		if (!r2 || r2.id !== a.reservationId)
			throw new ScrubRefusal("no reservation is pending — it cleared while the checks ran; nothing was spent", { scrub: a.context });
		const refuse = (message: string, otpAudit?: OtpAudit): never => this.voidHere(state, message, a.context, otpAudit);
		if (r2.spentAt !== undefined)
			refuse("this reservation's code was already spent (an earlier open failed after the spend); reserve again");
		const now = this.effectiveNow(state);
		if (Date.parse(r2.expiresAt) <= now) {
			this.lapse(state);
			throw new ScrubRefusal(`The reservation expired at ${r2.expiresAt}. The code was not checked. Reserve again.`, { scrub: a.context });
		}
		if (r2.kind !== a.kind) refuse(`reservation ${r2.id} is a ${r2.kind} reservation, ${a.wrongKind}`);
		if (a.caller.user !== r2.agent) refuse(`the reservation belongs to agent ${r2.agent}, not ${a.caller.user}`);
		if (!a.caller.connection || a.caller.connection !== r2.connectionId)
			refuse(
				"the reservation is bound to the connection that reserved it — a reconnect or another session cannot consume it; recover it with pending + cancel"
			);
		if (a.sessionName !== r2.session)
			refuse(`the session name does not match the reservation — the reserve was made for "${r2.session}" (self-reported)`);
		if (r2.tokenHash !== a.tokenHash) refuse("the scrub token does not match the pending reservation");
		a.check?.(state, r2, refuse);
		// The approval is used from here: saved before the code is checked, so a code that was
		// accepted can never be used a second time, whatever happens to the rest of the call.
		const spent: ScrubReservation = { ...r2, spentAt: iso(now) };
		try {
			this.store.write({ ...state, reservation: spent });
		} catch (err) {
			throw new ApprovalNotSaved(`The approval could not be marked as used (${errMessage(err)}), so the code was not checked.`, {
				scrub: a.context
			});
		}
		state = this.mustRead();
		let otpAudit: OtpAudit;
		try {
			otpAudit = this.authorizeOnce(a.tool, a.otp, a.caller.user, Date.parse(r2.createdAt));
		} catch (err) {
			// Busy: the code was not looked at, so the reservation stays and the code is sent again. The
			// used mark is taken back for that (still inside the same section).
			if (err instanceof OtpRefusal && err.busy) {
				try {
					this.store.write({ ...state, reservation: r2 });
				} catch (writeErr) {
					return refuse(
						`The code was not checked because the OTP state was busy, and the used mark could not be taken back (${errMessage(writeErr)}), so this reservation can't be used again. Reserve again.`,
						err.audit
					);
				}
				throw new ScrubRefusal(err.message, { scrub: a.context, otp: err.audit });
			}
			return refuse(`the code was refused: ${errMessage(err)}`, err instanceof OtpRefusal ? err.audit : undefined);
		}
		// After the code, the state is read again and the action's own checks run once more on it: a
		// change that landed while the code was checked (a halt, a retire or a reset by root) is seen
		// instead of being written over. Every refusal from here carries the code's result.
		let fresh: ScrubState;
		try {
			fresh = this.mustRead();
		} catch (err) {
			throw new ScrubRefusal(
				`The state could not be read after the code was checked (${errMessage(err)}). The code was used; reserve again.`,
				{
					scrub: a.context,
					otp: otpAudit
				}
			);
		}
		state = fresh;
		const current = fresh.reservation;
		if (!current || current.id !== r2.id)
			throw new ScrubRefusal("The reservation cleared while the code was checked. The code was used; nothing was done.", {
				scrub: a.context,
				otp: otpAudit
			});
		if (a.check) {
			const refuseAfter = (message: string): never =>
				refuse(
					`${sentence(message.replace(/\s*(—\s*)?nothing (was spent|is approved)\.?/gi, "").trim())} The code was used; nothing was done.`,
					otpAudit
				);
			try {
				a.check(fresh, current, refuseAfter);
			} catch (err) {
				if (err instanceof ScrubRefusal && !err.otp) throw new ScrubRefusal(err.message, { scrub: err.scrub, otp: otpAudit });
				throw err;
			}
		}
		if (a.running) this.running.set(r2.id, a.running);
		return { state: fresh, reservation: spent, otpAudit };
	}

	/**
	 * An approval that could not be marked as used checked no code: void its reservation from
	 * outside the section (a nested section would deadlock), and let the refusal through.
	 */
	private async voidIfUnsaved<T>(reservationId: string, run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (err) {
			if (err instanceof ApprovalNotSaved) {
				// A void that can't be saved leaves the reservation, unused: the code can be sent again.
				const stays = await this.voidReservation(reservationId).then(
					() => false,
					() => true
				);
				if (stays)
					console.error(`gh-broker: the reservation ${reservationId} could not be voided after its approval could not be marked as used`);
				err.message += stays ? " The reservation stays: send the code again." : " Reserve again.";
			}
			throw err;
		}
	}

	/**
	 * The start of a consuming call, before any read: an expired reservation is lapsed through the
	 * existing `lapse` (the slot frees exactly as it does for an open) and refused. Nothing is
	 * written outside the section, and nothing when the reservation is not past its expiry.
	 */
	private async refuseIfExpired(state: ScrubState, r: ScrubReservation, context: ScrubAudit): Promise<void> {
		if (Date.parse(r.expiresAt) > this.effectiveNow(state)) return;
		await this.store.run(() => {
			const fresh = this.mustRead();
			if (fresh.reservation?.id === r.id) this.lapse(fresh);
		});
		throw new ScrubRefusal(`The reservation expired at ${r.expiresAt}. The code was not checked. Reserve again.`, { scrub: context });
	}

	/** A read a waiting approval rests on, before its code counts: a failure, a refusal included, refuses and keeps it. */
	private async approvalRead<T>(context: ScrubAudit, read: () => Promise<T>, message: (err: string) => string): Promise<T> {
		const got = await readNow(read);
		if ("read" in got) return got.read;
		return this.keep(message(got.text), context);
	}

	/** Refuses with the approval kept, before its code is used: the one place that says nothing was spent. */
	private keep(text: string, context: ScrubAudit): never {
		throw new ScrubRefusal(`${sentence(text)} ${whenUnread("code")}`, { scrub: context });
	}

	/**
	 * The text to void an approval with, `undefined` when there is nothing to refuse. Where nothing was seen to have
	 * changed and the code isn't used yet, this refuses instead and the approval stays.
	 */
	private toVoid(r: Pick<ScrubReservation, "spentAt">, found: Refusal | undefined, context: ScrubAudit, item = ""): string | undefined {
		if (!found) return undefined;
		const text = `${item}${found.text}`;
		if (found.keeps && r.spentAt === undefined) this.keep(text, context);
		return text;
	}

	/** A read an action needs: any failure refuses it. */
	private async actionRead<T>(context: ScrubAudit, read: () => Promise<T>, message: (err: string) => string): Promise<T> {
		const got = await readNow(read);
		if ("read" in got) return got.read;
		throw new ScrubRefusal(message(got.text), { scrub: context });
	}

	/**
	 * Void the reservation with `id`: a SHORT mutex section (re-reading, so a concurrent
	 * consume is never clobbered), never across I/O. True when it was pending and got voided.
	 */
	private async voidReservation(reservationId: string): Promise<boolean> {
		let voided = false;
		await this.store.run(() => {
			const state = this.mustRead();
			if (state.reservation?.id === reservationId) {
				const now = this.effectiveNow(state);
				this.store.write({ ...state, reservation: null, cooldownUntilMs: now + this.limits.cooldownSeconds * 1000 });
				voided = true;
			}
		});
		return voided;
	}

	/** Void the reservation with `id` and refuse (design #291 §3b, H2). */
	private async voidAndRefuse(reservationId: string, message: string, context: ScrubAudit, otpAudit?: OtpAudit): Promise<never> {
		const voided = await this.voidReservation(reservationId).catch((err) => {
			console.error(`gh-broker: the reservation ${reservationId} could not be voided: ${errMessage(err)}`);
			return false;
		});
		throw new ScrubRefusal(voided ? `${sentence(message)} The reservation is voided.` : message, {
			scrub: context,
			...(otpAudit ? { otp: otpAudit } : {})
		});
	}

	/**
	 * Void from INSIDE a store section (the section's own state and write — a nested
	 * store.run here would deadlock on the mutex) and refuse.
	 */
	private voidHere(state: ScrubState, message: string, context: ScrubAudit, otpAudit?: OtpAudit): never {
		const now = this.effectiveNow(state);
		try {
			this.store.write({
				...state,
				reservation: null,
				cooldownUntilMs: now + this.limits.cooldownSeconds * 1000
			});
		} catch (err) {
			throw new ScrubRefusal(`${sentence(message)} The reservation could not be voided (${errMessage(err)}).`, {
				scrub: context,
				...(otpAudit ? { otp: otpAudit } : {})
			});
		}
		throw new ScrubRefusal(`${sentence(message)} The reservation is voided.`, { scrub: context, ...(otpAudit ? { otp: otpAudit } : {}) });
	}

	/**
	 * `settings_snapshot` (design #291 §4b): retake the snapshot, replacing it only on a
	 * full success; not allowed once a delete is recorded; the access-granting kinds
	 * (collaborators, teams, webhooks, the secret-access lists) keep the intersection of
	 * the open-time snapshot and the retake, so a retake can never widen access. A failed
	 * read refunds the op (nothing was written) and leaves the snapshot as it was.
	 */
	private async settingsSnapshot(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "settings_snapshot";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		if (scope.chain.delete.attempted !== null)
			throw new ScrubRefusal("a delete is already recorded — the snapshot cannot be retaken after it", { scrub: context });
		this.requirePhase("settings_snapshot", scope.chain, context);
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was sent to GitHub by this call.");
			const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
			this.requireToken(scope2, tokenHash, sectionContext);
			if (scope2.chain.delete.attempted !== null)
				throw new ScrubRefusal("a delete is already recorded — the snapshot cannot be retaken after it", { scrub: sectionContext });
			this.requirePhase("settings_snapshot", scope2.chain, sectionContext);
			// Fresh copies; the decrement rides on the section's write — through the budget
			// helper, so an exhausted budget refuses here instead of going negative.
			const spentSession = this.spendBudget(scope2.session, "snapshot", sectionContext);
			const sessions = scope2.chain.sessions.map((s) => (s === scope2.session ? spentSession : s));
			this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, sessions });
		});
		// For a repo that was public, a reading counts as public only if the repo read so before and after it.
		const readsPublic = async (): Promise<boolean> =>
			wasPublic(scope.chain) && (await repoPrivacy(scope.chain, () => this.gh.identity(scope.chain.oldName), "original")) === "public";
		const publicBefore = await readsPublic();
		let read: SnapshotRead;
		try {
			read = await this.gh.readSnapshot(scope.chain.oldName, scope.chain.oldId);
		} catch (err) {
			const refund = await this.refundBudget(scope, scope.session, "snapshot");
			throw new ScrubRefusal(`the snapshot read failed (${errMessage(err)}) — nothing was replaced, and ${refund}`, {
				scrub: context
			});
		}
		const readPublic = publicBefore && (await readsPublic());
		let accessGranting: Record<string, number> | undefined;
		// Why an approval ended with this retake, for the caller.
		let approval: string | undefined;
		// What the new snapshot holds and doesn't take over, by name or id, never by URL.
		let skipped: Record<string, string[]> = {};
		const skip = (what: string, name: unknown, how: string): void => void (skipped[what] ??= []).push(`${String(name)} (${how})`);
		const stays = scope.chain.snapshot === null ? "the chain still has no snapshot" : "the earlier snapshot still counts";
		const texts = { done: "The snapshot was read; nothing was changed on GitHub.", untouched: `GitHub was only read and ${stays}` };
		await this.saveOrRefund(scope, caller, context, scope.session, "snapshot", texts, (state, scope2) => {
			// The save may run this a second time, so it starts over and leaves what was read as it was.
			skipped = {};
			accessGranting = undefined;
			let { orgSecretAccess } = read;
			const open = scope2.chain.snapshot;
			// The retake writes kinds back per key; the record stays the snapshot's own type.
			const kinds: Record<string, unknown> = { ...read.kinds };
			if (open) {
				// The access-granting kinds keep the intersection with the open-time snapshot —
				// on the WHOLE record, not just the identity: a retake must not grant a
				// permission raise, and a webhook that changed must not slip past its ack.
				const before = isRecord(open.kinds) ? open.kinds : {};
				// The lower of the two snapshots' roles is what the retake keeps. A role that doesn't rank keeps the
				// open-time record — fail closed.
				for (const kind of ["collaborators", "teams"] as const) {
					const entry = SETTINGS[kind];
					const beforeItems = asRecords(before[kind]);
					kinds[kind] = asRecords(read.kinds[kind]).flatMap((item) => {
						const r = item;
						const id = String(r[entry.key] ?? "").toLowerCase();
						const old = beforeItems.find((b) => String(b[entry.key] ?? "").toLowerCase() === id);
						if (!old) {
							skip(kind, r[entry.key], "new");
							return [];
						}
						const a = entry.level(r);
						const b = entry.level(old);
						if (a === undefined || b === undefined) {
							if (entry.role(r) !== entry.role(old)) skip(kind, r[entry.key], "changed");
							return [{ ...old }];
						}
						if (a > b) skip(kind, r[entry.key], "raised");
						return [a <= b ? r : { ...old }];
					});
				}
				const beforeHooks = asRecords(before.webhooks);
				// A webhook compares on the CONFIG fields only — events, config.url, the
				// content type, insecure_ssl and active — never the whole JSON: the record
				// carries last_response and updated_at, which differ on every delivery.
				const hookKey = (h: Record<string, unknown>): string => {
					const config = isRecord(h.config) ? h.config : {};
					return JSON.stringify({
						events: h.events ?? null,
						url: config.url ?? null,
						content_type: config.content_type ?? null,
						insecure_ssl: config.insecure_ssl ?? null,
						active: h.active ?? null
					});
				};
				kinds.webhooks = asRecords(read.kinds.webhooks).flatMap((item) => {
					const r = item;
					const old = beforeHooks.find((b) => String(b.url ?? "").toLowerCase() === String(r.url ?? "").toLowerCase());
					if (!old) {
						skip("webhooks", r.id, "new");
						return [];
					}
					// Anything differing in the config fields keeps the open-time record.
					if (hookKey(old) === hookKey(r)) return [r];
					skip("webhooks", r.id, "changed");
					return [{ ...old }];
				});
				const orgBefore = open.orgSecretAccess;
				if (orgBefore) {
					const inter = (a: string[], b: string[]) => b.filter((n) => a.includes(n));
					for (const scope of ["actions", "dependabot", "variables"] as const)
						for (const name of read.orgSecretAccess[scope].filter((n) => !orgBefore[scope].includes(n)))
							skip(scope === "variables" ? "variables" : "secrets", name, scope === "variables" ? "new" : `new, ${scope}`);
					orgSecretAccess = {
						actions: inter(orgBefore.actions, read.orgSecretAccess.actions),
						dependabot: inter(orgBefore.dependabot, read.orgSecretAccess.dependabot),
						variables: inter(orgBefore.variables, read.orgSecretAccess.variables)
					};
				}
				// What a private repo shows and the lists kept from before lack isn't set back by the restore, so it is named too.
				const kept = withKept(scope2.chain, { kinds }, readPublic).kinds;
				for (const kind of ["environments", "merge"] as const) {
					// By name, with what is compared of it: a variable's value is compared and never named.
					const items = (value: unknown): Map<string, string> => {
						if (kind === "merge") return new Map(Object.entries(asRecord(value) ?? {}).map(([key, set]) => [key, JSON.stringify(set)]));
						const held = new Map(value === undefined ? [] : restoreItemsOf(kind, value).map((item): [string, string] => [item, ""]));
						for (const e of asRecords(value))
							for (const v of asRecords(asRecord(e.variables)?.variables))
								held.set(`${String(e.name)}/var/${String(v.name)}`, JSON.stringify(v.value));
						return held;
					};
					const had = items(kept[kind]);
					for (const [item, now] of items(read.kinds[kind]))
						if (had.get(item) !== now) skip(kind, item, had.has(item) ? "changed" : "not in the saved ones");
				}
				accessGranting = {
					collaborators: asRecords(kinds.collaborators).length,
					teams: asRecords(kinds.teams).length,
					webhooks: asRecords(kinds.webhooks).length
				};
				const named = Object.entries(skipped).map(([what, names]) => {
					const label = what === "secrets" || what === "variables" ? `org ${what}` : what;
					return `${label} ${names.join(", ")}`;
				});
				if (named.length > 0)
					this.manualLine(
						scope2.scrub.scrubId,
						scope2.chain.oldName,
						`the new snapshot leaves out access that the snapshot before it didn't have: ${named.join("; ")}. Set it by hand after the restore.`
					);
			}
			// The retake's per-issue state covers only the issues it can still see (state=all
			// minus what already transferred out): union the open-time entries for the numbers
			// the retake no longer lists, so lock/pin state is never lost.
			const issueState = { ...read.issueState };
			if (open)
				for (const [number, record] of Object.entries(open.issueState)) if (issueState[number] === undefined) issueState[number] = record;
			// A retake keeps the open-time snapshot's format number: an old snapshot stays old. A snapshot taken
			// for a chain that has none is a current one.
			const snapshot = this.recordSnapshot(
				scope2.scrub.scrubId,
				scope2.chain,
				// The settings are replaced as a whole: none of them is written back yet.
				{
					kinds, // the access-granting kinds are filtered in place above
					settings: read.settings,
					issueState,
					pulls: read.pulls,
					orgSecretAccess
				},
				this.now(),
				open ? open.format : SNAPSHOT_FORMAT,
				readPublic
			);
			// The owner approved a delete over the snapshot this one replaces: the same save ends that approval.
			const why = "the settings were read again after this approval; reserve the delete again";
			const voided = this.withoutDeletes(state, scope2.chain, why);
			if (JSON.stringify([voided.reservation, voided.grants]) !== JSON.stringify([state.reservation, state.grants])) approval = why;
			// A chain that was opened without its snapshot is snapshotted once it has one.
			this.writeChain(voided, scope2.scrub.scrubId, {
				...withSnapshot(scope2.chain, snapshot),
				...(scope2.chain.phase === "open" ? { phase: "snapshotted" as const } : {})
			});
		});
		const switched = await this.switchAtOpen(scope.scrub.scrubId, scope.chain, action, context);
		return {
			result: {
				...switched,
				retaken: true,
				takenAt: iso(this.now()),
				kinds: Object.keys(read.kinds),
				...(approval ? { approval } : {}),
				...(accessGranting ? { accessGranting } : {}),
				...(Object.keys(skipped).length > 0 ? { skipped } : {})
			},
			audit: context
		};
	}

	/**
	 * `holding_labels` (design #291 §4b): create the snapshot's labels and milestones that
	 * the holding repo lacks — create-if-absent only, on holding, with the lock held, in the
	 * snapshotted phase. Every creation is paced; a create that proves nothing was written
	 * refunds the op.
	 */
	private async holdingLabels(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "holding_labels";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: "holding" };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("holding_labels", scope.chain, context);
		if (scope.scrub.holdingLock === null)
			throw new ScrubRefusal("the holding lock is not held — the first open of the scrub acquires it", { scrub: context });
		if (scope.chain.snapshot === null) throw new ScrubRefusal("the chain has no snapshot — the first open takes it", { scrub: context });
		this.requireReadableSnapshot(scope.chain, context);
		await this.requireOurMarker(context);
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was sent to GitHub by this call.");
			const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
			this.requireToken(scope2, tokenHash, sectionContext);
			this.requirePhase("holding_labels", scope2.chain, sectionContext);
			if (scope2.scrub.holdingLock === null) throw new ScrubRefusal("the holding lock is not held", { scrub: sectionContext });
			const spentSession = this.spendBudget(scope2.session, "holdingMeta", sectionContext);
			const sessions = scope2.chain.sessions.map((s) => (s === scope2.session ? spentSession : s));
			this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, sessions });
		});
		const snapshot = scope.chain.snapshot;
		let holding: { labels: unknown[]; milestones: unknown[] };
		try {
			holding = { labels: await this.gh.holdingLabels(), milestones: await this.gh.holdingMilestones() };
		} catch (err) {
			const refund = await this.refundBudget(scope, scope.session, "holdingMeta");
			throw new ScrubRefusal(`the holding labels could not be read (${errMessage(err)}) — nothing was created, and ${refund}`, {
				scrub: context
			});
		}
		let created = 0;
		/** What becomes of the counted op when the call ends early: given back only while nothing was created. */
		const counted = async (): Promise<string> =>
			created === 0 ? `and ${await this.refundBudget(scope, scope.session, "holdingMeta")}` : "so the op stays spent";
		const create = async (what: string, call: () => Promise<void>): Promise<void> => {
			await this.pacer.acquire();
			try {
				await call();
				created++;
			} catch (err) {
				if (this.isRefundable(err)) {
					const wrote = created === 0 ? "nothing was written" : `${created} item(s) were created first`;
					throw new ScrubRefusal(`${what} could not be created (${errMessage(err)}) — ${wrote}, ${await counted()}`, {
						scrub: context
					});
				}
				throw err;
			}
		};
		for (const item of snapshotRows("labels", snapshot.kinds.labels)) {
			const name = item.name;
			if (typeof name !== "string" || holding.labels.some((l) => isRecord(l) && sameName(name, l.name))) continue;
			await create(`the label "${name}"`, () =>
				this.gh.createHoldingLabel({
					name,
					...(typeof item.color === "string" ? { color: item.color } : {}),
					...(typeof item.description === "string" ? { description: item.description } : {})
				})
			);
		}
		// A milestone of the name with another day, left from an earlier scrub, gets this day when nothing relies on it.
		// The holding lock keeps every other scrub out; this scrub's other chains are looked at.
		const used: string[] = [];
		for (const item of snapshotRows("milestones", snapshot.kinds.milestones)) {
			const title = item.title;
			const due_on = item.due_on;
			if (typeof title !== "string" || holding.milestones.some((m) => sameMilestone({ title, due_on }, m))) continue;
			let change: number | undefined;
			if (holding.milestones.some((m) => isRecord(m) && sameName(title, m.title))) {
				// Read again right before the change: issues may have arrived since. A date can't be taken off.
				const now = await this.gh.holdingMilestones().catch(async (err: unknown) => {
					const why = `the holding milestones could not be read (${errMessage(err)}) — ${created} item(s) were created, ${await counted()}`;
					throw new ScrubRefusal(why, { scrub: context });
				});
				let relied: Array<Record<string, unknown>> = [];
				const sofar = `${created} item(s) were created`;
				const texts = {
					done: `${sofar}.`,
					untouched: "nothing was created",
					...(created === 0 ? {} : { written: sofar })
				};
				await this.saveOrRefund(scope, caller, context, scope.session, "holdingMeta", texts, (state) => {
					relied = (state.scrubs[scope.scrub.scrubId]?.chains ?? [])
						// The chains with issues still to move: those that can transfer out, and those with issues in holding.
						.filter((c) => phaseRefusal("issue_transfer_out", c.phase) === undefined || issuesInHolding(c).length > 0)
						.flatMap((c) => snapshotRows("milestones", c.snapshot?.kinds.milestones));
				});
				const row = now.find((m) => isRecord(m) && sameName(title, m.title));
				const held = isRecord(row) ? day(row.due_on) : null;
				change = held !== null && typeof due_on !== "string" ? undefined : changeable(row, relied);
				if (change === undefined) {
					used.push(`"${escapeText(title)}" (here ${day(due_on) ?? "no due date"}, in the holding repo ${held ?? "no due date"})`);
					continue;
				}
			}
			await create(`the milestone "${title}"`, () =>
				this.gh.createHoldingMilestone({
					...(change === undefined ? {} : { change }),
					title,
					...(item.state === "open" || item.state === "closed" ? { state: item.state } : {}),
					...(typeof item.due_on === "string" ? { due_on: item.due_on } : {}),
					...(typeof item.description === "string" ? { description: item.description } : {})
				})
			);
		}
		if (used.length > 0) {
			throw new ScrubRefusal(
				`the holding repo has the milestone ${used.join(", ")} and can't change it now: issues there use it, a repo of this scrub still has issues to move with it, or its date would have to be taken off (do that by hand). Finish the other repo first: once its issues are back, holding_labels changes it and nothing is lost. If nothing will free it, note it down, take it off the issues of ${scope.chain.oldName} and move them without it. ${created} item(s) were created or changed, ${await counted()}.`,
				{ scrub: context }
			);
		}
		return { result: { created, phase: scope.chain.phase }, audit: context };
	}

	/** After a move out: a repo with no issues left moves the chain to moved-out. Answers the phase the call reports. */
	private async movedOutWhenEmpty(
		action: string,
		scope: { scrub: ScrubRecord; chain: ChainRecord }
	): Promise<{ phase: ChainPhase; note?: string }> {
		let phase = scope.chain.phase;
		try {
			const after = await this.gh.allIssues(scope.chain.oldName);
			if (after.count === 0) {
				const unsaved = await this.savingAfter(
					(state) => {
						const scope2 = this.resolveSentScope(state, action, scope);
						if (scope2.chain.phase === "snapshotted") {
							this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, phase: "moved-out" });
							phase = "moved-out";
						}
						return "";
					},
					(why) => `The issue is moved, but the chain's move to moved-out was not saved (${why}). The next issue_transfer_out saves it.`
				);
				if (unsaved) return { phase, note: unsaved };
			}
		} catch (err) {
			// The transfer landed and is recorded; the phase change happens on the next call.
			console.error(`gh-broker: the zero-issues check failed after the transfer (${errMessage(err)})`);
		}
		return { phase };
	}

	/** Why this issue can't move into `into` (the holding repo when undefined) without losing a label or its milestone,
	 * or undefined when it can. A read that fails is a reason too. An issue GitHub no longer has is left to the transfer
	 * back, which finds that out; the way out refuses it. */
	private async marksWhy(
		nodeId: string,
		into: string | undefined,
		issue: number,
		make: string,
		told?: (lacked: string) => void,
		shared?: {
			labels: () => Promise<unknown[] | undefined>;
			milestones: () => Promise<unknown[] | undefined>;
			stop: (err: unknown, what: string) => void;
		}
	): Promise<string | undefined> {
		let found: ReturnType<typeof lackedMarks>;
		try {
			const marks = await this.gh.issueMarks(nodeId);
			if (!marks) return into ? undefined : `issue #${issue} is not there to read, so it was not moved`;
			const lists = shared ?? {
				labels: () => (into ? this.gh.labels(into) : this.gh.holdingLabels()),
				milestones: () => (into ? this.gh.milestones(into) : this.gh.holdingMilestones())
			};
			const labels = marks.labels.length === 0 ? [] : await lists.labels();
			const milestones = marks.milestone ? await lists.milestones() : [];
			if (!labels || !milestones) return undefined;
			const where = into ?? `${this.holdingRepoName ?? "the holding repo"} (once no other repo's issues there carry it)`;
			found = lackedMarks(marks, labels, milestones, where);
		} catch (err) {
			shared?.stop(err, `issue #${issue}`);
			return `the labels and milestone of issue #${issue} could not be read (${escapeText(errMessage(err))}), so it was not moved`;
		}
		if (found.lacked.length === 0) return undefined;
		const names = found.lacked.join(" and ");
		told?.(names);
		const from = into ? ` in ${this.holdingRepoName ?? "the holding repo"}` : "";
		return `issue #${issue} has ${names}, which ${into ?? "the holding repo"} lacks, so moving it would drop that.${found.byHand ? "" : ` ${make}.`} If it can't be made the same there, note it down, take it off the issue${from}, then run this again`;
	}

	/**
	 * `issue_transfer_out` (design #291 §4b): transfer the session repo's lowest-numbered
	 * issue (open or closed — closed ones are destroyed just as dead) to holding, one per
	 * call. The broker reads the node first (its database id must be the old id, its
	 * creation time rides along as the adoption key), records the transfer BEFORE the call
	 * under a `pending:` key, and adopts (or drops) such records on the next call — abort
	 * never transfers by one. Raises maxNumber if needed; moves the chain to moved-out
	 * once the repo has zero issues (PRs excluded) — a late issue is moved out in
	 * moved-out too.
	 */
	private async issueTransferOut(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "issue_transfer_out";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("issue_transfer_out", scope.chain, context);
		if (scope.scrub.holdingLock === null)
			throw new ScrubRefusal("the holding lock is not held — the first open of the scrub acquires it", { scrub: context });
		// Where the approval covers the switch, or an open move would be sent again, private comes first of all. Any other
		// chain may still finish with nothing to move.
		const early = scope.chain.private?.approved !== undefined || openMoves(scope.chain, this.now()).some((move) => move.to === "holding");
		if (early) await this.requirePrivate(scope, action, context);
		// First, an open move: nothing that depends on it runs before it is confirmed. One sent by this call ends the call.
		const settled = await this.settle(caller, action, scope, context);
		if (settled.is === "open") throw this.openRefusal(scope, action, context, settled.move, settled.outcome);
		if (settled.is === "settled" && settled.sent) {
			const { move, arrival } = settled.sent;
			const moved = await this.movedOutWhenEmpty(action, scope);
			const [node] = arrival.nodes;
			const original = move.record.originalNumber;
			return this.andLock(scope, {
				result:
					move.to === "holding"
						? { transferred: original, nodeId: node?.nodeId, numberInHolding: node?.number, ...moved }
						: { returned: original, numberAfterReturn: node?.number, ...moved },
				audit: context
			});
		}
		// Issues a look has just found in holding.
		const found = new Set(
			(settled.is === "settled" ? settled.arrivals : []).flatMap((arrival) =>
				arrival.to === "holding" ? arrival.nodes.flatMap((n) => n.nodeId ?? []) : []
			)
		);
		// The zero-check next: a repo with zero issues moves the chain to moved-out (the
		// transition the design ties to this action), spending nothing.
		const before = await this.gh.allIssues(scope.chain.oldName);
		if (before.count === 0) {
			await this.store.run(() => {
				const state = this.mustRead();
				const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was sent to GitHub by this call.");
				const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
				this.requireToken(scope2, tokenHash, sectionContext);
				if (scope2.chain.phase === "snapshotted") this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, phase: "moved-out" });
			});
			return this.andLock(scope, { result: { transferred: 0, phase: "moved-out" }, audit: context });
		}
		if (!early) await this.requirePrivate(scope, action, context);
		// The budget is checked before any upstream call: an exhausted budget refuses here
		// (the section's spendBudget re-checks under the mutex).
		if ((scope.session.remaining.transfersOut ?? 0) <= 0) throw new ScrubRefusal(`the transfersOut budget is at zero`, { scrub: context });
		// The zero-check above guarantees a lowest issue; narrowing it here keeps the
		// compiler honest (no assertion, round-2 review item 1).
		const lowest = before.lowest;
		if (lowest === undefined)
			throw new ScrubRefusal("the repo's lowest issue could not be read — refusing fail closed", { scrub: context });
		// The node read comes BEFORE the spend: its database id is the check, and its
		// creation time is the adoption key the pre-record carries. A failure here has
		// spent nothing and recorded nothing.
		await this.pacer.acquire();
		const node = await this.gh.issueNode(scope.chain.oldName, lowest);
		if (node.repoId !== scope.chain.oldId)
			throw new ScrubRefusal(`issue #${lowest}'s repository is id ${node.repoId}, not the chain's old id ${scope.chain.oldId}`, {
				scrub: context
			});
		await this.refuseRecordedTwice(this.resolveSentScope(this.mustRead(), action, scope).chain, node, lowest, found, context);
		const make =
			scope.chain.phase === "snapshotted"
				? "Run holding_labels first (settings_snapshot before it, for one added since)"
				: "Create or change it there by hand";
		const why = await this.marksWhy(node.nodeId, undefined, lowest, make);
		if (why) throw new ScrubRefusal(`${why}. Nothing was spent.`, { scrub: context });
		await this.requireOurMarker(context);
		// The unlock and the move: nothing waits for a slot once the record is saved.
		const seenLock = lockToTakeOff(node.lock, lowest, action, context);
		if (seenLock) {
			await this.pacer.acquire();
			await this.pacer.acquire();
		}
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was sent to GitHub by this call.");
			const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
			this.requireToken(scope2, tokenHash, sectionContext);
			this.requirePhase("issue_transfer_out", scope2.chain, sectionContext);
			if (scope2.scrub.holdingLock === null) throw new ScrubRefusal("the holding lock is not held", { scrub: sectionContext });
			const spentSession = this.spendBudget(scope2.session, "transfersOut", sectionContext);
			const sessions = scope2.chain.sessions.map((s) => (s === scope2.session ? spentSession : s));
			// The map records the transfer BEFORE the call, keyed by the SOURCE ISSUE'S node
			// id (read above, already checked) with the original issue's creation time: a
			// lost response or a crash between the call and the record cannot orphan the
			// issue in holding — the next call adopts (or drops) the record, and abort never
			// transfers by a `pending:` key.
			const movedOut = {
				...scope2.chain.movedOut,
				[`pending:${node.nodeId}`]: {
					originalNumber: lowest,
					resolution: "in-holding" as const,
					createdAt: node.createdAt
				}
			};
			const next = owing({ ...scope2.chain, sessions, movedOut }, lowest, seenLock);
			this.writeChain(state, scope2.scrub.scrubId, next);
		});
		// The transfer, by the node id just checked (a re-read by number could pick up another issue), and until it is
		// confirmed: look, and only then ask again.
		const move: OpenMove = {
			key: `pending:${node.nodeId}`,
			nodeId: node.nodeId,
			record: { originalNumber: lowest, resolution: "in-holding", createdAt: node.createdAt },
			to: "holding",
			at: undefined
		};
		const lock = seenLock ? { lock: seenLock, repo: scope.chain.oldName, number: lowest } : undefined;
		const request = this.moveRequest(scope, action, context, move, { lock });
		const outcome = await confirmMove({
			open: false,
			request,
			look: () => lookAt(this.lookContext(scope, action), move),
			...this.moveRules(caller, action, scope)
		});
		const entry = () => ({ nodeId: node.nodeId, previous: request.previous() });
		const unsent = this.heldUnsent(outcome);
		if (unsent)
			throw await this.neverSent(scope, `the transfer of #${before.lowest}`, unsent.error, context, async (halted) => {
				const words = await this.undoTransferRecord(scope, move.key, scope.session, halted ? undefined : "transfersOut", entry());
				const locks = lockWords(await this.payLocks(scope));
				return `${halted ? STAYS_COUNTED : ""}${words}${locks}`;
			});
		if (outcome.is === "refused" || outcome.is === "unsent") {
			const refundable = this.isRefundable(outcome.error);
			const refund = await this.undoTransferRecord(scope, move.key, scope.session, refundable ? "transfersOut" : undefined, entry());
			// The issue stays where it was, so it gets its lock back at once.
			const locks = lockWords(await this.payLocks(scope));
			if (!refundable) throw withUnsaved(outcome.error, `${refund}${locks}`);
			throw new ScrubRefusal(
				`the transfer of #${before.lowest} failed (${errMessage(outcome.error)}) — nothing was written, and ${refund}${locks}${request.stopped() === undefined ? "" : `.${request.stopped()}`}`,
				{ scrub: context }
			);
		}
		if (outcome.is !== "answered" && outcome.is !== "seen") throw this.openRefusal(scope, action, context, move, outcome);
		const landed = outcome.is === "answered" ? outcome.answer : outcome.arrival.nodes[0];
		const transferred = { nodeId: landed?.nodeId ?? node.nodeId, number: landed?.number ?? 0 };
		// The record: the transfer's node id is canonical (an issue transfer can mint a new
		// node id) — re-key the pre-record when they differ.
		await this.savingAnswer(`issue #${lowest} was transferred to holding`, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			this.writeArrival(state, scope2, { to: "holding", keys: [move.key], nodes: [transferred] }, { record: move.record });
		});
		const moved = await this.movedOutWhenEmpty(action, scope);
		return this.andLock(scope, {
			result: {
				transferred: before.lowest,
				nodeId: transferred.nodeId,
				numberInHolding: transferred.number,
				...moved
			},
			audit: context
		});
	}

	/**
	 * `abort` (design #291 §4b): transfer one in-holding node back to the old repo — the
	 * lowest original number first — recording `returned` and writing the old→new mapping
	 * to manual.md (returned issues get new numbers, so #N references break). When none are
	 * left, the chain goes to `aborted`. An in-flight delete blocks abort (a delete whose
	 * code is spent may fire mid-transfer), and a delete recorded as attempted is settled
	 * by the crash rule first: the old repo looked up BY ID — gone means the delete landed,
	 * still there with zero issues puts the record back to moved-out and makes abort
	 * available again.
	 */
	private async abort(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "abort";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		if (scope.chain.delete.confirmed !== null)
			throw new ScrubRefusal("the delete is confirmed — abort is not available", { scrub: context });
		this.requirePhase("abort", scope.chain, context);
		// An in-flight delete blocks abort: a code spent and not yet settled means the DELETE
		// may fire while this transfer is running — the returned issue could be destroyed.
		// The block lifts when the delete settles (its record confirmed, or its reservation
		// lapsed or voided) and the crash rule below clears the attempt. The check runs on
		// the LAPSED view — an expired spent reservation has settled by the clock and keeps
		// nothing in flight — and it repeats inside the section below, so a delete that
		// spends its code after this read still blocks the transfer.
		this.refuseDeleteInFlight(scope.state, scope.chain, context);
		let clearAttempted = false;
		if (scope.chain.delete.attempted !== null) {
			// The crash path: the delete was attempted but never confirmed. The repo is
			// looked up by the recorded name and the id compared — a squatter at the old
			// name has a different id, and a rename follows the old name's redirect with
			// the same id. The repo still existing with zero issues puts the record back to
			// moved-out (round-3 item 4).
			const stillThere = await this.gh.identity(scope.chain.oldName);
			// M-E (round 4): a different id at the name is NOT a settled delete — the old repo
			// may have been renamed and the name taken. The record stays attempted; the
			// recovery is a human's call: remove the repo at the name, or retire.
			if (stillThere && stillThere.id !== scope.chain.oldId)
				throw new ScrubRefusal(
					`a different repo (id ${stillThere.id}) sits at ${scope.chain.oldName} — the delete's outcome is not settled; the record stays attempted. Remove the repo at the name, or retire the chain.`,
					{ scrub: context }
				);
			if (!stillThere) {
				// Round-DC: the name 404s, but the NAME is not proof — the confirm needs the
				// old id absent from the owner's complete repo list.
				// Round-16 item 2: the recorded name must be well-formed owner/repo (fail
				// closed — a malformed name would walk the wrong owner and confirm).
				if (!/^[^/]+\/[^/]+$/.test(scope.chain.oldName))
					throw new ScrubRefusal(
						`the chain's recorded name is not owner/repo (${scope.chain.oldName}) — the record stays attempted. Remove the repo at the name, or retire the chain.`,
						{ scrub: context }
					);
				const oldOwner = scope.chain.oldName.split("/")[0];
				if (!oldOwner)
					throw new ScrubRefusal(
						`the chain's recorded name is not owner/repo (${scope.chain.oldName}) — the record stays attempted. Remove the repo at the name, or retire the chain.`,
						{ scrub: context }
					);
				const where = await whereIs(
					this.gh,
					{ owner: oldOwner, id: scope.chain.oldId, name: scope.chain.oldName, ownerType: scope.chain.ownerType },
					{ name: "free" }
				);
				const retrySpent = (scope.chain.delete.retries ?? 0) >= 1;
				const listed = where.list;
				if (where.is !== "gone")
					throw new ScrubRefusal(
						`${this.unconfirmedDeleteWhy(
							listed.present,
							listed.complete,
							listed.capHit,
							listed.currentFullName,
							retrySpent,
							scope.chain.oldName,
							`the repo with id ${scope.chain.oldId} under ${oldOwner}`
						)} — before treating a delete confirmed after a crash as final, check the original wasn't transferred`,
						{ scrub: context }
					);
				await this.savingAnswer(`the delete landed: the old repo is gone`, (state) => {
					const chain2 = this.resolveSentScope(state, action, scope).chain;
					if (!awaitsConfirm(chain2)) return;
					this.writeChain(state, scope.scrub.scrubId, confirmDelete(chain2, this.now(), false));
				});
				throw new ScrubRefusal(
					"the delete landed while its record was still attempted — abort's check confirmed it (the old id is absent from the owner's complete repo list); before treating this as final, check the original wasn't transferred. repo_create continues",
					{ scrub: context }
				);
			}
			const issues = await this.gh.allIssues(stillThere.fullName);
			if (issues.count > 0)
				throw new ScrubRefusal("a delete is recorded and the repo still has issues — the record does not go back to moved-out", {
					scrub: context
				});
			clearAttempted = true;
		}
		// A DELETE nobody has settled can still finish: moving an issue back now could lose it with the repo.
		const deletes = openDeletes(scope.chain, this.now());
		if (deletes) {
			const earlier = goneByEarlierDelete(scope.chain, this.now());
			if (earlier && !(await this.gh.identity(scope.chain.oldName)))
				throw new ScrubRefusal(`${earlier} Nothing was moved.`, { scrub: context });
			throw new ScrubRefusal(
				`A delete of ${scope.chain.oldName} was sent at ${deletes.first} and GitHub didn't confirm it. It can still finish, so no issue was moved back. They are safe in the holding repo. ${askRootForDelete(scope.chain, deletes)} Then open a session again and run abort.`,
				{ scrub: context }
			);
		}
		// An open move out that is sent again leaves a private repo only. What this doesn't reach, the last look refuses.
		let unswitched: string | undefined;
		if (openMoves(scope.chain, this.now()).some((move) => move.to === "holding") && scope.chain.private?.approved !== undefined) {
			const got = await this.ensurePrivate(scope, action);
			if (got.is !== "done") unswitched = got.why;
		}
		// An open move out first: abort never transfers back by a `pending:` key. One sent by this call ends it. Abort's
		// own open moves back come last, in `nextToReturn`.
		const settled = await this.settle(caller, action, scope, context, (move) => move.to === "holding")
			.then((found) => {
				if (found.is === "open") throw this.openRefusal(scope, action, context, found.move, found.outcome);
				return found;
			})
			.catch((err: unknown) => {
				// Why the repo stayed public goes first: the refusal of the move alone would say the same on every call.
				if (unswitched === undefined) throw err;
				throw new ScrubRefusal(`${unswitched} ${errMessage(err)}`, { scrub: context });
			});
		if (settled.is === "settled" && settled.sent) {
			const original = settled.sent.move.record.originalNumber;
			return this.andLock(scope, { result: { returned: 0, transferred: original, phase: scope.chain.phase }, audit: context });
		}
		const current = this.resolveSentScope(this.mustRead(), action, scope);
		const { chain } = current;
		const next = await this.nextToReturn(current, action, { ...context, scrubId: scope.scrub.scrubId });
		if (next.pick === undefined && next.skipped.length > 0)
			throw new ScrubRefusal(
				`abort can't return what is left on ${chain.oldName}, and sent nothing: ${next.skipped.join("; ")}${next.more ? `. It stopped after ${ABORT_SKIPS} issues: run abort again for the next ones` : ""}${next.retire ? retireIfItStays(chain, action) : ""}`,
				{ scrub: context }
			);
		// Before anything is spent; an issue that is back already needs no transfer.
		if (next.pick !== undefined && !next.back) await this.requireReturnable({ scrub: scope.scrub, chain }, context);
		// With a DELETE that was never settled, an issue still in holding is archived before it goes back. The section
		// below checks that it is still the one to send.
		let archivedNode: string | undefined;
		if (deleteWentUnanswered(scope.chain) && next.pick !== undefined && !next.back) {
			const live = this.resolveStartedScope(this.mustRead(), caller, action, scope, "Nothing was sent to GitHub by this call.");
			const record = live.chain.movedOut[next.pick];
			if (record) {
				await this.archiveBeforeMoveBack(live, next.pick, record.originalNumber, context);
				archivedNode = next.pick;
			}
		}
		let aborted = false;
		let archive: ReturnType<typeof archiveNotice>;
		/** What abort's answer says of the archive of a chain it ended. */
		const kept = (): { archive?: { until: string } } => (archive ? { archive: { until: archive.until } } : {});
		let transfer: { nodeId: string; originalNumber: number; record: ChainRecord["movedOut"][string] } | undefined;
		// The retry list as it was before this call, and whether GitHub already showed the issue back.
		let retryBefore: string[] | undefined;
		let landed: { returned: number | number[]; numberAfterReturn: number | number[] } | undefined;
		let phaseChanged = false;
		const transferUsed = (): { nodeId: string } => {
			if (!transfer)
				throw new ScrubRefusal("the transfer to return vanished before its section ran — refusing fail closed", { scrub: context });
			return transfer;
		};
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was sent to GitHub by this call.");
			const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
			this.requireToken(scope2, tokenHash, sectionContext);
			this.requirePhase("abort", scope2.chain, sectionContext);
			// The in-flight delete check repeats under the mutex: a delete that spent its
			// code after abort's first read blocks the transfer here (nothing is transferred).
			this.refuseDeleteInFlight(state, scope2.chain, sectionContext);
			const unresolved = Object.keys(scope2.chain.movedOut).filter((k) => k.startsWith("pending:"));
			if (unresolved.length > 0) {
				const firstUnresolved = unresolved[0];
				throw new ScrubRefusal(
					`${unresolved.length} pending transfer record(s) are still unresolved — the adoption failed; nothing is returned. The recovery is root's "sudo gh-broker scrub resolve ${shellQuote(scope2.chain.oldName)} ${shellQuote(firstUnresolved?.slice("pending:".length) ?? "")}"`,
					{ scrub: sectionContext }
				);
			}
			const pending = Object.entries(scope2.chain.movedOut).filter(([, v]) => v.resolution === "in-holding");
			if (pending.length === 0) {
				// Nothing left to return: the chain goes to aborted (the phase is snapshotted
				// or moved-out here, never aborted yet). Its open sessions close with it, so
				// they free their share of the cap (round-3 item 3).
				aborted = true;
				archive = this.endAborted(state, scope2.scrub.scrubId, scope2.chain);
				return;
			}
			const first = pending.find(([nodeId]) => nodeId === next.pick);
			if (!first)
				throw new ScrubRefusal("the pending transfers vanished while the section ran — refusing fail closed", { scrub: sectionContext });
			const [nodeId, record] = first;
			if (deleteWentUnanswered(scope2.chain)) {
				if (!next.back && archivedNode !== nodeId)
					throw new ScrubRefusal(
						`the issue to move back changed while #${record.originalNumber} was being archived. Nothing was moved. Run this again.`,
						{ scrub: sectionContext }
					);
			}
			transfer = { nodeId, originalNumber: record.originalNumber, record };
			const reset = clearAttempted ? { attempted: null, confirmed: null, retries: scope2.chain.delete.retries } : scope2.chain.delete;
			if (next.back) {
				const { keys, nodes } = next.back;
				const originals = pending.filter(([k]) => keys.includes(k)).map(([, m]) => m.originalNumber);
				landed = { returned: oneOf(originals), numberAfterReturn: oneOf(nodes.map((n) => n.number)) };
				const back = this.writeArrival(state, scope2, { to: "back", keys, nodes }, { deleted: reset, end: true });
				phaseChanged = back.chain.phase !== scope2.chain.phase;
				archive = back.archive;
				return;
			}
			retryBefore = scope2.chain.retry;
			// A move whose request is already out has had its op spent.
			if (next.open) {
				if (clearAttempted) this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, delete: reset });
				return;
			}
			const spentSession = this.spendBudget(scope2.session, "abortTransfers", sectionContext);
			// The first issue back: the line that says what to do if the repo disappears later. After the budget
			// check, and once per chain: `retry` is saved before a request, so one sent for any issue has written it.
			const sentBefore = (retryBefore ?? []).length > 0 || Object.values(scope2.chain.movedOut).some((v) => v.resolution === "returned");
			if (deleteWentUnanswered(scope2.chain) && !sentBefore)
				this.manualLine(scope2.scrub.scrubId, scope2.chain.oldName, lateDeleteLine(scope2.chain, false));
			const sessions = scope2.chain.sessions.map((s) => (s === scope2.session ? spentSession : s));
			this.writeChain(state, scope2.scrub.scrubId, {
				...scope2.chain,
				sessions,
				// Recorded before it is sent: without an answer the next call reads first. Last, so the others go before it.
				retry: [...(retryBefore ?? []).filter((n) => n !== nodeId), nodeId],
				// Should-fix 7: the reset keeps the retry counter — the one-retry allowance is
				// not re-armed by an abort.
				delete: reset
			});
		});
		if (!transfer) {
			return this.andLock(scope, { result: { returned: 0, phase: aborted ? "aborted" : scope.chain.phase, ...kept() }, audit: context });
		}
		const done = (issues: NonNullable<typeof landed>) =>
			this.andLock(scope, {
				result: {
					...issues,
					phase: phaseChanged ? "aborted" : scope.chain.phase,
					...kept(),
					...(next.skipped.length > 0
						? {
								skipped: { count: next.skipped.length, first: next.skipped.slice(0, 3), note: "skipped in this call" }
							}
						: {})
				},
				audit: context
			});
		if (landed) return done(landed);
		const move: OpenMove = { key: transfer.nodeId, nodeId: transfer.nodeId, record: transfer.record, to: "back", at: undefined };
		const request = this.moveRequest(scope, action, context, move);
		const outcome = await confirmMove({
			open: next.open === true,
			...(next.open && next.holding !== undefined ? { seen: { is: "there" as const, number: next.holding } } : {}),
			request,
			look: () => lookAt(this.lookContext(scope, action), move, openMoves(this.lookContext(scope, action).chain, this.now())),
			...this.moveRules(caller, action, scope)
		});
		if (outcome.is !== "answered" && outcome.is !== "seen") {
			const err = "error" in outcome ? outcome.error : undefined;
			const unsent = this.heldUnsent(outcome);
			if (unsent)
				throw await this.neverSent(scope, `the transfer back of #${transfer.originalNumber}`, unsent.error, context, async (halted) => {
					// A request that never went out leaves the order of the issues as it was.
					const marked = await this.unmarkTransfer(scope, move.nodeId, request.previous(), { retry: retryBefore });
					const refund = halted ? STAYS_COUNTED : await this.refundBudget(scope, scope.session, "abortTransfers");
					return `${refund}${marked}`;
				});
			const refused = outcome.is === "refused" || outcome.is === "unsent";
			const gone = refused && err instanceof Error && err.message.startsWith("the chain's old repo");
			const why = escapeText(errMessage(err));
			// The last look stopped it: nothing was asked of GitHub, and this is what to do about it.
			const stopped = request.stopped();
			const way = stopped === undefined ? "" : `.${stopped}`;
			// After a read put it in holding, a refusal of the transfer itself is one a person can get past.
			const byHand =
				outcome.is === "refused" && next.holding !== undefined && this.holdingRepoName && !gone && way === "" && !this.isRateLimit(err)
					? `GitHub refused to transfer issue #${transfer.originalNumber} back to ${scope.chain.oldName} (${why}). It was in the holding repo when this call read it. Do it by hand:\n1. Open https://github.com/${this.holdingRepoName}/issues/${next.holding}\n2. Choose "Transfer issue" in the right-hand column, then ${scope.chain.oldName}.\n3. Run abort again. It finds the issue there and goes on.`
					: undefined;
			if (!refused) throw this.openRefusal(scope, action, context, move, outcome);
			// Nothing is out: the entry goes.
			const marked = await this.unmarkTransfer(scope, transfer.nodeId, request.previous());
			if (this.isRefundable(err)) {
				// A rate limit or a missing old repo says nothing about the issue, so it isn't one to read first.
				const unmarked = gone || way !== "" || this.isRateLimit(err) ? { retry: retryBefore } : undefined;
				const refund = await this.refundBudget(scope, scope.session, "abortTransfers", unmarked);
				const failure = `the transfer back of #${transfer.originalNumber} failed (${errMessage(err)}) — nothing was written, and ${refund}${marked}`;
				// The steps by hand say nothing of the refund, so one that was not saved is added.
				const unsaved = byHand !== undefined && !wasRefunded(refund) ? `\n${refund}` : "";
				// An entry that could not be taken back is said after either text.
				throw new ScrubRefusal(
					byHand !== undefined ? `${byHand}${unsaved}${marked}` : `${failure}${gone ? retireWay(scope.chain) : ""}${way}`,
					{
						scrub: context
					}
				);
			}
			if (byHand) throw new ScrubRefusal(`${byHand}${marked}`, { scrub: context });
			throw withUnsaved(err, marked);
		}
		const returned = outcome.is === "answered" ? [outcome.answer] : outcome.arrival.nodes;
		const keys = outcome.is === "answered" ? [transferUsed().nodeId] : outcome.arrival.keys;
		await this.savingAnswer(transferredBack(transfer.originalNumber, returned.map((n) => n.number).join(", #")), (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			const back = this.writeArrival(state, scope2, { to: "back", keys, nodes: returned }, { end: true });
			phaseChanged = back.chain.phase !== scope2.chain.phase;
			archive = back.archive;
		});
		return done({ returned: transfer.originalNumber, numberAfterReturn: oneOf(returned.map((n) => n.number)) });
	}

	/** `abort` sends issues into the original, which has to be private for that. Another repo, or none, at the name is
	 * left to the transfer itself, which names the way to end the chain. */
	private async requireReturnable(scope: StartScope & { chain: ChainRecord }, context: ScrubAudit): Promise<void> {
		const { chain } = scope;
		const seen: { answered?: boolean; live?: RepoIdentity | undefined } = {};
		const read = async () => {
			seen.live = await this.gh.identity(chain.oldName);
			seen.answered = true;
			return seen.live;
		};
		const found = await repoPrivacy(chain, read, "original");
		if (seen.answered && seen.live?.id !== chain.oldId) return;
		const { privacy, why, stuck } = await this.privateForReturn(scope, "abort", context, found);
		const name = chain.oldName;
		const count = issuesInHolding(chain).length;
		const safe = count === 1 ? "The issue is" : `The ${count} issues are`;
		const ways = seen.live?.fork
			? `\nIt is a fork, and GitHub doesn't let a fork be made private. Go on with the scrub, or have root end it: sudo gh-broker scrub retire ${shellQuote(name)} --strand ${count}. The issues can then be moved by hand into another private repo.`
			: `\nTo bring them back:\n1. Make the repo private, at the bottom of https://github.com/${name}/settings. This erases its stars and watchers, detaches its public forks and unpublishes its Pages site.\n2. Run abort again until no issue is left.\n3. You can then make it public again. Stars and watchers don't come back.\nOr go on with the scrub. Deleting the repo loses the stars and watchers too.`;
		// What the broker held back itself isn't done by hand: the steps go only with what it can't get past.
		refuseUnlessPrivate(privacy, name, "abort", ` ${safe} safe in the holding repo.${why && !stuck ? "" : ways}`, context, why);
	}

	/**
	 * An in-flight delete blocks abort (and any other action that moves issues while the
	 * DELETE may fire): the check runs on the LAPSED VIEW of the state — an expired spent
	 * reservation has settled by the clock and blocks nothing. The view is computed
	 * WITHOUT writing: the first check runs outside the mutex, where nothing may write the
	 * store (the section's own write covers the lapse when one runs).
	 */
	private refuseDeleteInFlight(state: ScrubState, chain: ChainRecord, context: ScrubAudit): void {
		if (this.deleteInFlight(state, chain))
			throw new ScrubRefusal("a delete is in flight (its code is spent) — abort waits for it to settle", { scrub: context });
	}

	private deleteInFlight(state: ScrubState, chain: ChainRecord): boolean {
		const reservation = state.reservation;
		const inFlight =
			reservation && (Date.parse(reservation.expiresAt) > this.effectiveNow(state) || this.running.has(reservation.id))
				? reservation
				: undefined;
		return (
			inFlight?.kind === "delete" &&
			inFlight.spentAt !== undefined &&
			(inFlight.repoId === chain.oldId || `${inFlight.owner}/${inFlight.repo}`.toLowerCase() === chain.oldName.toLowerCase())
		);
	}

	/** The live-session requirement (design #291 §4's shorthand): the chain needs a live
	 * session owned by the caller — the pending keep-alive reservation extends it. */
	/** The rule for a DELETE and an npm ack: the session the call started in (same openedAt) is still
	 * the chain's and still live, closed and run out alike. */
	private startSessionLive(state: ScrubState, chain: ChainRecord, session: SessionRecord | undefined): boolean {
		return sameSessionLive(chain, session, state, this.effectiveNow(state));
	}

	/** The refusal of a single call whose session ended while it ran. */
	private sessionEndedText(done: string): string {
		return `the session this call started in was closed or ran out while the call ran — ${done}; open ${REOPEN}`;
	}

	/** A closed session is never live again, so no delete or ack reservation brings it back. */
	private refuseClosedSession(chain: ChainRecord, context: ScrubAudit, then: string): void {
		if (chain.sessions.at(-1)?.closedAt === undefined) return;
		throw new ScrubRefusal(`the chain has no live session: the last one was closed. Open ${REOPEN}. ${then}`, { scrub: context });
	}

	/** A draw refused because its session is gone: nothing happened, and this is the way on. */
	private drawSessionText(fullName: string, approved: string): string {
		return `the chain at ${fullName} has no live session anymore — nothing was drawn and nothing was saved; the item stays ready. Open a continuation session first, while the grant is still live, then draw it again under the session name the grant was approved for ("${approved}"): another name revokes the whole grant, and a draw without a live session drops the item and halts the chain`;
	}

	/** A drawn item whose session ended before anything was sent or recorded goes back to ready, in the
	 * caller's own section, and the refusal's text is returned. A canceled item, or one under a grant that isn't
	 * live, stays used up. */
	private putBack(state: ScrubState, grantId: string | undefined, fullName: string): string | undefined {
		const grant = state.grants.find((g) => g.grantId === grantId);
		if (!grant || !grantLive(grant, this.effectiveNow(state))) return undefined;
		if (grant.items.some((i) => i.name.toLowerCase() === fullName.toLowerCase() && i.reason === CANCEL_MIDWAY)) return undefined;
		const items = grant.items.map((i) => (i.name.toLowerCase() === fullName.toLowerCase() ? { ...i, status: "ready" as const } : i));
		this.store.write({ ...state, grants: state.grants.map((g) => (g === grant ? { ...g, items } : g)) });
		return this.drawSessionText(fullName, grant.session);
	}

	private requireLiveSession(state: ScrubState, chain: ChainRecord, caller: Caller, context: ScrubAudit): SessionRecord {
		const now = this.effectiveNow(state);
		const current = chain.sessions.at(-1);
		this.refuseClosedSession(chain, context, "Cancel this reservation before that: it holds the one slot.");
		if (!current || !stopOf("live", "repo_delete")(chain, current, state, now))
			throw new ScrubRefusal(
				"the chain has no live session — a delete or ack consumes against one; the pending reservation keeps it alive",
				{ scrub: context }
			);
		if (chain.agent !== caller.user) throw new ScrubRefusal(`the chain belongs to agent ${chain.agent}`, { scrub: context });
		return current;
	}

	/**
	 * `repo_delete` (design #291 §5): the checks run in order BEFORE the code — the
	 * reservation (kind delete, this chain, by this caller with this token), the repo (the
	 * live id = the RESERVED id, the canonical name, neither holding nor protected), the
	 * phase (moved-out, zero issues with PRs excluded — closed issues count too, the
	 * snapshot present), the destruction set (not grown), npm (a provenance repo needs its
	 * ack recorded). Then the code, `attempted`, the paced TOCTOU re-check, the DELETE —
	 * addressed by the recorded name — and `confirmed`; a 404 on the DELETE is not
	 * confirmation: the record confirms only when the name reads gone (a rename follows
	 * the old name's redirect with the same id; a different id at the name refuses, M-E),
	 * and a failed delete with the repo still there allows one retry with a fresh
	 * reservation.
	 */
	private async repoDelete(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "repo_delete";
		const reservationId = str(rawArgs.reservationId);
		const sessionName = str(rawArgs.session);
		const token = str(rawArgs.scrubToken);
		const otp = rawArgs.otp;
		if (!reservationId || !sessionName || !token)
			throw new ScrubRefusal(
				'scrub repo_delete needs "reservationId", "session" (the exact name the reserve was made with) and "scrubToken"',
				{
					scrub: { action }
				}
			);
		if (!this.gate?.authorizeOnce) throw new ScrubRefusal("scrub's single-use gate is not wired on this broker", { scrub: { action } });
		if (!this.github) throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker", { scrub: { action } });
		const github = this.github;
		const tokenHash = hashToken(token);
		const pre = this.store.read();
		if (!pre.ok)
			throw new ScrubRefusal(unusableState(pre, "run"), {
				scrub: { action }
			});
		const r = pre.state.reservation;
		const pendingContext: ScrubAudit = r
			? { action, ...(r.kind === "open" ? { scrubId: r.scrubId } : {}), session: r.session, target: `${r.owner}/${r.repo}` }
			: { action };
		if (!r) throw new ScrubRefusal("no reservation is pending — reserve first, and give one code for it", { scrub: pendingContext });
		if (r.id !== reservationId) throw new ScrubRefusal("no pending reservation with this id", { scrub: pendingContext });
		if (r.tokenHash !== tokenHash)
			throw new ScrubRefusal("the scrub token does not match the pending reservation", { scrub: pendingContext });
		const context: ScrubAudit = {
			action,
			...(r.kind === "open" ? { scrubId: r.scrubId } : {}),
			session: r.session,
			target: `${r.owner}/${r.repo}`
		};
		const refuse: (message: string, otpAudit?: OtpAudit) => Promise<never> = (message, otpAudit) =>
			this.voidAndRefuse(r.id, message, context, otpAudit);
		if (r.spentAt !== undefined)
			return refuse("this reservation's code was already spent (an earlier open failed after the spend); reserve again");
		await this.refuseIfExpired(pre.state, r, context);
		if (r.kind !== "delete")
			return refuse(`reservation ${r.id} is a ${r.kind} reservation, not a delete one — a delete code never opens or acks`);
		if (caller.user !== r.agent) return refuse(`the reservation belongs to agent ${r.agent}, not ${caller.user}`);
		if (!caller.connection || caller.connection !== r.connectionId)
			return refuse(
				"the reservation is bound to the connection that reserved it — a reconnect or another session cannot consume it; recover it with pending + cancel"
			);
		if (sessionName !== r.session)
			return refuse(`the session name does not match the reservation — the reserve was made for "${r.session}" (self-reported)`);
		const fullName = `${r.owner}/${r.repo}`;
		// (2) The repo: the live id is the old id, the canonical name matches, neither holding
		// nor protected — by id (design #291 §5).
		// The reads before the code is spent cost nothing when they fail: the reservation stays
		// pending, so the call can be repeated.
		const identity = await this.readOrRefuse(
			"the repo's identity",
			{ scrub: context },
			() => github.identity(fullName),
			"repo_delete: ",
			"code"
		);
		const approved = approvedOf(r);
		const still = stopOf("changed", "repo_delete")(approved, { repo: repoFact(identity) });
		const moved = changedNames(still);
		if (stopOf("gone", "repo_delete")(identity) || moved.includes("name"))
			return refuse(`the repo could not be read as ${fullName} for the delete`);
		// Check 2's core: the live id is the RESERVED id (the reserve validated it against
		// the chain's old id) — a delete never runs against a different repo, and this
		// refuses before the code is spent.
		if (moved.includes("id")) return refuse(`the live repo is id ${identity.id}, not the reserved id ${r.repoId}`);
		const ids = this.repoIds();
		if (!ids) return refuse("the repo ids are not resolved (the id gate passed, but the closure raced) — refusing fail closed");
		if (stopOf("protected", "repo_delete")(identity.id, ids))
			return refuse(`${fullName} (id ${identity.id}) is the holding repo or a protected repo — it is never deleted`);
		// The chain the reservation names — the scrub resolves by TOKEN HASH (a delete
		// reservation carries no scrub id): the phase and the snapshot gate it, and the live
		// session (kept alive by this pending delete reservation) is required.
		const scrub = Object.values(pre.state.scrubs).find((s) => s.tokenHash === tokenHash);
		if (!scrub) return refuse("no scrub with this scrub token — the reservation's scrub is gone");
		const chain = this.findUnfinishedChain(scrub.chains, isChainOf(r.repoId, fullName));
		if (stopOf("noChain", "repo_delete")(chain)) return refuse(`no chain of this scrub at ${fullName} for this delete`);
		const session = this.requireLiveSession(pre.state, chain, caller, context);
		const deletePhase = stopOf("phase", "repo_delete")(chain, "repo_delete");
		if (deletePhase !== undefined) return refuse(deletePhase);
		if (stopOf("confirmed", "repo_delete")(chain)) return refuse("the delete is already confirmed");
		if (stopOf("noSnapshot", "repo_delete")(chain)) return refuse("the chain has no snapshot — the delete refuses without it");
		// An open move means an issue may be in holding with no record of it, or on its way back: looked up before the
		// code is used.
		const looked = await this.lookBeforeDelete(
			action,
			{ scrub, chain },
			context,
			"Nothing was deleted.",
			stopOf("moveOpen", "repo_delete")
		);
		if (looked.unread !== undefined) return this.keep(looked.unread, context);
		if (looked.waits !== undefined) return refuse(looked.waits);
		// (3) The live issue count: zero, PRs excluded.
		const issues = await this.readOrRefuse(
			"the issue count",
			{ scrub: context },
			() => github.allIssues(fullName),
			"repo_delete: ",
			"code"
		);
		if (stopOf("issues", "repo_delete")(issues.count))
			return refuse(`the repo still has at least ${issues.count} issue(s) — repo_delete needs zero`);
		// (4) The destruction set has not grown.
		const destruction = await this.readOrRefuse(
			"the destruction set",
			{ scrub: context },
			() => github.destructionSet(fullName, r.repoId),
			"repo_delete: ",
			"code"
		);
		// A capped read cannot prove "not grown"; a growth that was seen voids all the same.
		const setWhy = this.toVoid(
			r,
			stopOf("setGrew", "repo_delete")(approved, destruction, {
				read: "the destruction read",
				grew: `the destruction set grew since the reserve${grownPackagesText(r.destructionSet, destruction)} — reserve again so the user sees the new set`,
				failed: (gap) => `repo_delete: the destruction set could not be read (${gap})`
			}),
			context
		);
		if (setWhy) return refuse(setWhy);
		const pullCount = destruction.pullRequests ?? 0;
		const livePulls = await this.readOrRefuse(
			"the list of pull requests",
			{ scrub: context },
			() => this.readPulls(github, fullName, pullCount),
			"repo_delete: ",
			"code"
		);
		const pullsWhy = stopOf("pulls", "repo_delete")(chain, pullCount, livePulls);
		if (pullsWhy) return refuse(pullsWhy);
		// (5) npm: a provenance repo needs its ack recorded first — re-read live (M3).
		// After the provenance check comes what the approval's sentences said: asked last, so a delete that has landed
		// is still confirmed below.
		let npmRead: { provenance: boolean; note?: string | undefined } | undefined;
		const saidWhy = (now: ScrubReservation, at: ChainRecord): string | undefined => {
			if (!npmRead) return undefined;
			const said = this.deleteSaid(npmRead, openPulls(livePulls), at);
			return this.toVoid(now, stopOf("unsaid", "repo_delete")(approved, said), context);
		};
		const provenanceWhy = async (): Promise<string | undefined> => {
			const npm = await this.readOrRefuse(
				"the npm provenance",
				{ scrub: context },
				() => github.npmProvenance(fullName),
				"repo_delete: ",
				"code"
			);
			const provWhy = stopOf("npm", "repo_delete")(npm, fullName, chain);
			if (provWhy) return `${provWhy}.`;
			npmRead = npm;
			// What the approval no longer says ends it before the settings are looked at.
			const changed = saidWhy(r, chain);
			if (changed) return changed;
			const settings = await this.readOrRefuse(
				"the repo's settings",
				{ scrub: context },
				() => github.readSettings(fullName),
				"repo_delete: ",
				"code"
			);
			return this.toVoid(r, stopOf("settings", "repo_delete")(chain, settings, r.unread, "use", identity.private), context);
		};
		if (chain.delete.attempted === null) {
			const why = await provenanceWhy();
			if (why) return refuse(why);
		}
		// The crash path: a delete recorded as attempted whose GET now 404s was confirmed by
		// the crash; a 200 allows this retry (the checks above ran on the fresh reservation).
		if (chain.delete.attempted !== null) {
			// The crash check: the repo is looked up by the recorded name and the id
			// compared — a rename follows the old name's redirect with the same id. Gone
			// means the delete landed (the recovery); still ours means this is the one
			// retry; a DIFFERENT id at the name is not a settled delete — the original may
			// live renamed — so refuse and keep the record attempted (round-5 X1, matching
			// round-4 M-E).
			// A read that fails here costs nothing: the reservation stays pending (the one retry is
			// counted at the reserve, and a void would use it up), so the call can be repeated.
			const stillThere = await this.readOrRefuse(
				`the crash check's read of ${fullName}`,
				{ scrub: context },
				() => github.identity(fullName),
				"repo_delete: ",
				"code"
			);
			if (stillThere && stillThere.id !== r.repoId)
				return refuse(
					`a different repo (id ${stillThere.id}) sits at ${fullName} — the delete's outcome is not settled; the record stays attempted. Remove the repo at the name, or retire the chain.`
				);
			if (stillThere) {
				// The one retry still DELETES: the live provenance re-read applies to it too
				// (round-2 item 1) — a package attested after the ack must not be deleted
				// unacked. The confirm branch (the repo gone) skips it: nothing is left to ack.
				const why = await provenanceWhy();
				if (why) return refuse(why);
			}
			if (!stillThere) {
				// Round-DC: the name 404s, but the NAME is not proof — the confirm needs the
				// old id absent from the owner's complete repo list.
				const chainForType = scrub.chains.find((c) => !chainOver(c) && c.oldId === r.repoId);
				const where = await whereIs(
					this.gh,
					{ owner: r.owner, id: r.repoId, name: `${r.owner}/${r.repo}`, ownerType: chainForType?.ownerType },
					{ name: "free" }
				);
				const retrySpent = (chainForType?.delete.retries ?? 0) >= 1;
				const listed = where.list;
				if (where.is !== "gone")
					await this.voidAndRefuse(
						r.id,
						`${this.unconfirmedDeleteWhy(
							listed.present,
							listed.complete,
							listed.capHit,
							listed.currentFullName,
							retrySpent,
							chainForType?.oldName,
							`the repo with id ${r.repoId} under ${r.owner}`
						)} — before treating a delete confirmed after a crash as final, check the original wasn't transferred`,
						context
					);
				// 404 and absent: the delete landed — record confirmed (and the phase) without deleting again.
				await this.savingAnswer("", (state) => {
					const scrub2 = state.scrubs[scrub.scrubId];
					if (!scrub2)
						throw new ScrubRefusal("the scrub's record vanished while the section ran — refusing fail closed", {
							scrub: { action: "reserve" }
						});
					const chain2 = this.startedChain(state, { scrub, chain })?.chain;
					if (!chain2) throw new ScrubRefusal("the chain vanished while the delete was looked up — nothing was saved", { scrub: context });
					if (!awaitsConfirm(chain2)) return;
					this.writeChain(state, scrub.scrubId, confirmDelete(chain2, this.now(), false));
				});
				await this.voidAndRefuse(
					r.id,
					"the delete landed while its record was still attempted — the crash recovery confirmed it (the old id is absent from the owner's complete repo list); before treating this as final, check the original wasn't transferred. The next step is repo_create",
					context
				);
			}
		}
		// The write slot is taken before the approval is used, so a slow wait can't cost the code.
		await this.pacer.acquire();
		// Every check on the saved state, then the approval is used, then the code is checked (one
		// section). The last reads, `attempted`, the DELETE and `confirmed` follow in `sendDelete`.
		const run = { cancelled: false };
		try {
			const approved = await this.voidIfUnsaved(r.id, () =>
				this.store.run(() =>
					this.useApproval({
						reservationId: r.id,
						kind: "delete",
						wrongKind: "not a delete one — a delete code never opens or acks",
						caller,
						sessionName,
						tokenHash,
						tool: "repo_delete",
						otp,
						context,
						running: run,
						check: (state: ScrubState, r2: ScrubReservation, refuseHere: (message: string) => never): void => {
							const scrub2 = state.scrubs[scrub.scrubId];
							if (!scrub2)
								throw new ScrubRefusal("the scrub's record vanished while the section ran — refusing fail closed", {
									scrub: { action: "reserve" }
								});
							const chain2 = this.startedChain(state, { scrub, chain })?.chain;
							if (stopOf("noChain", "repo_delete lock")(chain2) || stopOf("phase", "repo_delete lock")(chain2, "repo_delete"))
								throw new ScrubRefusal("the chain is not in the moved-out phase anymore", { scrub: context });
							// A halt landing during the reads, or an attempted record that is not the one
							// this call saw (the crash-path retry sees its own), costs no code.
							if (stopOf("halted", "repo_delete lock")(chain2))
								refuseHere(`the chain is halted: ${this.haltReason(chain2)} — nothing was spent`);
							if (stopOf("attemptedSince", "repo_delete lock")(chain2, chain.delete.attempted))
								refuseHere("the chain's delete is already attempted — the attempted write refuses a second record");
							if (!stopOf("sameSession", "repo_delete lock")(chain2, session, state, this.effectiveNow(state)))
								refuseHere(`${this.sessionEndedText("nothing was spent")}.`);
							// Asked again: the chain may have gained something while the reads ran.
							const notSaid = saidWhy(r2, chain2);
							if (notSaid) refuseHere(notSaid);
						}
					})
				)
			);
			const otpAudit = approved.otpAudit;
			return await this.sendDelete({
				mode: "single",
				fullName,
				repoId: r.repoId,
				owner: r.owner,
				start: { scrub, chain, session },
				maxNumber: chain.maxNumber,
				pulls: livePulls,
				saw: chain.delete.attempted,
				context,
				otpAudit,
				reservationId: r.id,
				ownerType: chain.ownerType,
				approved: r.destructionSet,
				unread: r.unread ?? []
			});
		} finally {
			if (this.running.get(r.id) === run) this.running.delete(r.id);
		}
	}

	/** `npm_ack` (design #291 §6): record that the repo's npm provenance is acknowledged —
	 * the ack runs in the moved-out phase, against a live session, with the packages the
	 * reservation carried echoed back. No upstream call. */
	private async npmAck(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "npm_ack";
		const reservationId = str(rawArgs.reservationId);
		const sessionName = str(rawArgs.session);
		const token = str(rawArgs.scrubToken);
		const otp = rawArgs.otp;
		if (!reservationId || !sessionName || !token)
			throw new ScrubRefusal('scrub npm_ack needs "reservationId", "session" (the exact name the reserve was made with) and "scrubToken"', {
				scrub: { action }
			});
		if (!this.gate?.authorizeOnce) throw new ScrubRefusal("scrub's single-use gate is not wired on this broker", { scrub: { action } });
		const tokenHash = hashToken(token);
		const pre = this.store.read();
		if (!pre.ok)
			throw new ScrubRefusal(unusableState(pre, "run"), {
				scrub: { action }
			});
		const r = pre.state.reservation;
		const pendingContext: ScrubAudit = r
			? { action, ...(r.kind === "open" ? { scrubId: r.scrubId } : {}), session: r.session, target: `${r.owner}/${r.repo}` }
			: { action };
		if (!r) throw new ScrubRefusal("no reservation is pending — reserve first, and give one code for it", { scrub: pendingContext });
		if (r.id !== reservationId) throw new ScrubRefusal("no pending reservation with this id", { scrub: pendingContext });
		if (r.tokenHash !== tokenHash)
			throw new ScrubRefusal("the scrub token does not match the pending reservation", { scrub: pendingContext });
		const context: ScrubAudit = {
			action,
			...(r.kind === "open" ? { scrubId: r.scrubId } : {}),
			session: r.session,
			target: `${r.owner}/${r.repo}`
		};
		const refuse: (message: string, otpAudit?: OtpAudit) => Promise<never> = (message, otpAudit) =>
			this.voidAndRefuse(r.id, message, context, otpAudit);
		if (r.spentAt !== undefined)
			return refuse("this reservation's code was already spent (an earlier open failed after the spend); reserve again");
		await this.refuseIfExpired(pre.state, r, context);
		if (r.kind !== "npm_ack")
			return refuse(`reservation ${r.id} is a ${r.kind} reservation, not an npm_ack one — an ack code never opens or deletes`);
		const ackReservation = r;
		if (caller.user !== r.agent) return refuse(`the reservation belongs to agent ${r.agent}, not ${caller.user}`);
		if (!caller.connection || caller.connection !== r.connectionId)
			return refuse(
				"the reservation is bound to the connection that reserved it — a reconnect or another session cannot consume it; recover it with pending + cancel"
			);
		if (sessionName !== r.session)
			return refuse(`the session name does not match the reservation — the reserve was made for "${r.session}" (self-reported)`);
		const scrub = Object.values(pre.state.scrubs).find((s) => s.tokenHash === tokenHash);
		if (!scrub) return refuse("no scrub with this scrub token — the reservation's scrub is gone");
		const chain = this.findUnfinishedChain(scrub.chains, isChainOf(r.repoId, `${r.owner}/${r.repo}`));
		if (!chain) return refuse(`no chain of this scrub at ${r.owner}/${r.repo} for this ack`);
		const session = this.requireLiveSession(pre.state, chain, caller, context);
		const ackPhase = phaseRefusal("npm_ack", chain.phase);
		if (ackPhase !== undefined) return refuse(ackPhase);
		// The registry is read first: an ack that leaves a package out no longer covers it, and a new one may be given.
		const live = await this.approvalRead(
			context,
			() => this.gh.npmProvenance(`${r.owner}/${r.repo}`),
			(err) => `the npm provenance could not be read (${err})`
		);
		if (ackCovers(chain.npmAck, live)) return refuse("the npm ack is already recorded");
		// A package attested since the reserve would make the ack short: refused before the code is used.
		const approved = approvedOf(r);
		const covered = stillApproved(approved, { provenance: live });
		const leftOut = changedNames(covered);
		if (leftOut.length > 0) return refuse(ackShortText(`${r.owner}/${r.repo}`, leftOut));
		// The destruction set has not grown since the reserve (§3b: every consuming call).
		const destruction = await this.approvalRead(
			context,
			() => this.gh.destructionSet(`${r.owner}/${r.repo}`, r.repoId),
			(err) => `the destruction set could not be re-read (${err})`
		);
		// A capped read cannot prove "not grown" either.
		const setWhy = this.toVoid(
			r,
			setRefusal(approved, destruction, {
				read: "the destruction read",
				grew: `the destruction set grew since the reserve${grownPackagesText(r.destructionSet, destruction)} — reserve again so the user sees the new set`,
				failed: (gap) => `the destruction set could not be read (${gap})`
			}),
			context
		);
		if (setWhy) return refuse(setWhy);
		const fullName = `${r.owner}/${r.repo}`;
		const identity = await this.approvalRead(
			context,
			() => this.gh.identity(fullName),
			(err) => `the repo could not be re-read (${err})`
		);
		const moved = changedNames(stillApproved(approved, { repo: repoFact(identity) }));
		if (!identity) return refuse(`the repo at ${fullName} is gone (404) since the reserve`);
		if (moved.includes("id"))
			return refuse(
				`the live repo at ${fullName} is id ${identity.id}, not the reserved id ${r.repoId} — the name changed hands since the reserve`
			);
		if (moved.includes("name")) return refuse(`${fullName} redirects to ${identity.fullName} — a rename since the reserve`);
		// Every check on the saved state, the approval used and the ack recorded, in one section: a
		// repeated call can't end it in between. PC (design #291 §4c): a halt recorded since the
		// reserve costs no code.
		const otpAudit = await this.voidIfUnsaved(r.id, () =>
			this.store.run(() => {
				const approved = this.useApproval({
					reservationId: r.id,
					kind: "npm_ack",
					wrongKind: "not an npm_ack one — an ack code never opens or deletes",
					caller,
					sessionName,
					tokenHash,
					tool: "npm_ack",
					otp,
					context,
					check: (state: ScrubState, _r2: ScrubReservation, refuseHere: (message: string) => never): void => {
						const scrub2 = state.scrubs[scrub.scrubId];
						if (!scrub2)
							throw new ScrubRefusal("the scrub's record vanished while the section ran — refusing fail closed", {
								scrub: { action: "reserve" }
							});
						const chain2 = this.startedChain(state, { scrub, chain })?.chain;
						if (!chain2 || chain2.phase !== "moved-out")
							throw new ScrubRefusal("the chain is not in the moved-out phase anymore", { scrub: context });
						if (isHalted(chain2)) refuseHere(`the chain is halted: ${this.haltReason(chain2)} — nothing was spent`);
						if (ackCovers(chain2.npmAck, live)) refuseHere("the npm ack is already recorded");
						if (!this.startSessionLive(state, chain2, session)) refuseHere(`${this.sessionEndedText("nothing was spent")}.`);
					}
				});
				const state = approved.state;
				const scrub2 = state.scrubs[scrub.scrubId];
				if (!scrub2)
					throw new ScrubRefusal("the scrub's record vanished while the section ran — refusing fail closed", {
						scrub: { action: "reserve" },
						otp: approved.otpAudit
					});
				try {
					this.store.write({
						...state,
						reservation: null,
						cooldownUntilMs: this.effectiveNow(state) + this.limits.cooldownSeconds * 1000,
						scrubs: {
							...state.scrubs,
							[scrub.scrubId]: {
								...scrub2,
								chains: scrub2.chains.map((c) =>
									!chainOver(c) && c.oldId === chain.oldId
										? { ...c, npmAck: { acknowledgedAt: iso(this.now()), packages: [...ackReservation.packages] } }
										: c
								)
							}
						}
					});
				} catch (err) {
					throw new ScrubRefusal(
						`the ack could not be recorded (${errMessage(err)}). The code was used and the reservation is spent; reserve again.`,
						{ scrub: context, otp: approved.otpAudit }
					);
				}
				return approved.otpAudit;
			})
		);
		return {
			result: { acknowledged: `${r.owner}/${r.repo}`, packages: [...ackReservation.packages], phase: "moved-out" },
			audit: { ...context, target: `${r.owner}/${r.repo} (id ${r.repoId})` },
			otp: otpAudit
		};
	}

	/**
	 * `session_close` (design #291 §4): close the caller's live session in this chain, so a
	 * continuation doesn't wait out the clock. With several live sessions the caller names
	 * the chain's repo to disambiguate; the closed session stays in the record as history
	 * and is never live again.
	 */
	private async sessionClose(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "session_close";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const repoArg = str(rawArgs.repo);
		const tokenHash = hashToken(token);
		const pre = this.store.read();
		if (!pre.ok)
			throw new ScrubRefusal(unusableState(pre, "run"), {
				scrub: { action }
			});
		const now = this.effectiveNow(pre.state);
		const live: Array<{ scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord }> = [];
		for (const scrub of Object.values(pre.state.scrubs))
			for (const chain of scrub.chains) {
				if (chain.agent !== caller.user) continue;
				const current = chain.sessions.at(-1);
				if (current && sessionIsLive(chain, current, pre.state, now)) live.push({ scrub, chain, session: current });
			}
		const context: ScrubAudit = { action };
		if (live.length === 0) throw new ScrubRefusal("no live session in any of your chains — nothing to close", { scrub: context });
		let chosen = live;
		if (live.length > 1 && !repoArg)
			throw new ScrubRefusal(
				`you have live sessions in ${live.length} chains (${live.map((l) => l.chain.oldName).join(", ")}) — name the chain's repo to close it`,
				{ scrub: context }
			);
		if (repoArg) {
			chosen = live.filter(
				(l) =>
					l.chain.oldName.toLowerCase() === `${repoArg}`.toLowerCase() ||
					l.chain.oldName.toLowerCase().endsWith(`/${repoArg.toLowerCase()}`)
			);
			if (chosen.length === 0)
				throw new ScrubRefusal(
					`no live session of yours in a chain at the "repo" given — your live chains: ${live.map((l) => l.chain.oldName).join(", ")}`,
					{ scrub: context }
				);
			if (chosen.length > 1)
				throw new ScrubRefusal(`the repo argument matches ${chosen.length} chains — name it exactly (owner/repo)`, { scrub: context });
		}
		const scope = chosen[0];
		if (!scope) throw new ScrubRefusal("the chain's scope vanished while the checks ran — refusing fail closed", { scrub: context });
		const closeContext: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		// PC (design §4c): the gate runs here too; session_close is exempt (round-4 M-C —
		// the close writes nothing upstream, and the agent must always be able to close).
		this.pcGate(scope, action);
		if (scope.scrub.tokenHash !== tokenHash) throw new ScrubRefusal("the scrub token does not match this scrub", { scrub: closeContext });
		await this.store.run(() => {
			const state = this.mustRead();
			const scrub2 = state.scrubs[scope.scrub.scrubId];
			if (!scrub2)
				throw new ScrubRefusal("the scrub's record vanished while the section ran — refusing fail closed", {
					scrub: { action: "reserve" }
				});
			const chain2 = this.startedChain(state, scope)?.chain;
			if (!chain2) throw new ScrubRefusal("the chain vanished while the close ran", { scrub: closeContext });
			// The session is matched by its openedAt stamp, not by object identity (round-5
			// L-a): the pre-mutex and in-mutex reads build fresh objects, and a write in
			// between would make an identity match a silent no-op that still reports closed.
			// Round-6 L1 (reachable per round-8 M4's probe): if the matched session is
			// already closed (or a continuation replaced it), nothing open was stamped —
			// refuse instead of reporting closed.
			const target = chain2.sessions.find((s) => s.openedAt === scope.session.openedAt);
			if (!target || target.closedAt !== undefined)
				throw new ScrubRefusal("the session was already closed or replaced while the close ran — nothing was closed", {
					scrub: closeContext
				});
			const sessions = chain2.sessions.map((s) => (s.openedAt === scope.session.openedAt ? { ...s, closedAt: iso(this.now()) } : s));
			this.writeChain(state, scope.scrub.scrubId, { ...chain2, sessions });
		});
		return { result: { closed: scope.chain.oldName, closedAt: iso(this.now()), ...visibilityNote(scope.chain) }, audit: closeContext };
	}
	/**
	 * `repo_create` (design #291 §4c, Proven create): the chain's canonical name is created
	 * with the CREATE MARKER as its description — `repo-scrub create <chain> <nonce>` for a
	 * fresh 128-bit nonce durably recorded with the attempt — and nothing may touch the
	 * re-created repo until the create is PROVEN: the create returned it, or the repo at
	 * the name passes the adoption test against a recorded attempt (the marker, the
	 * attempt's window, private, empty (no commits), zero issues and PRs — Actions is NOT
	 * part of the proof, round-4 H-B). A 422 (the name
	 * exists) applies the adoption test and halts `create-squatted` on failure; an
	 * uncertain outcome (a timeout, a 5xx, a crash after `attempted`) leaves the attempt
	 * recorded and the retry GETs the name — 404 records a fresh attempt, a repo there is
	 * adopted or halts `create-unproven`. Once proven, the quieting runs and the
	 * description and homepage come back from the snapshot, then the chain moves to
	 * `created`. The recovery from either halt is root's `--after-squat` alone.
	 */
	private async repoCreate(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "repo_create";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		if (scope.chain.delete.confirmed === null)
			throw new ScrubRefusal("the delete is not confirmed — repo_create runs once the delete is confirmed", { scrub: context });
		// H-A (round 4): repo_create runs ONLY in the deleted phase. In created/walked/
		// restored/actions-on the chain's repo already exists and is recorded — a create
		// here would reset the proven record, re-run the quieting on the live repo and
		// rewind nextNumber, with no budget spent.
		this.requirePhase("repo_create", scope.chain, context, " — nothing was run");
		// A DELETE that was sent and never settled goes by name: a repo created now is the one it would hit.
		const deletes = openDeletes(scope.chain, this.now());
		if (deletes) {
			const one = deletes.sent.length === 1;
			throw new ScrubRefusal(
				`${one ? "A delete" : `${deletes.sent.length} deletes`} of ${scope.chain.oldName} ${one ? "was" : "were"} sent without GitHub confirming ${one ? "it" : "them"} (last at ${deletes.last}). The repo is gone, but ${one ? "that request" : "one of them"} can still arrive, and it goes by name. Nothing was created. The issues are safe in the holding repo. ${askRootForDelete(scope.chain, deletes)} Until then, don't create a repo of that name by hand. Then open a session again and run repo_create.`,
				{ scrub: context }
			);
		}
		const settled = await this.look(action, scope, context);
		if (settled.is === "open")
			throw new ScrubRefusal(moveBeforeRepo(this.resolveSentScope(this.mustRead(), action, scope).chain, settled.move), {
				scrub: context
			});
		const identity = await this.actionRead(
			context,
			() => this.gh.identity(scope.chain.oldName),
			(err) => `the repo could not be read (${err})`
		);
		if (identity)
			return this.adoptOrCreate(identity, scope, caller, action, context, tokenHash, "create-unproven", {
				confirmed: scope.chain.create.confirmed,
				attempts: (scope.chain.create.attempts ?? []).length
			});
		// The name is free: a fresh attempt — the nonce exists only in the store until the
		// create call carries it in the description, so nobody can pre-place a marker. The
		// pacer slot is taken FIRST and `attemptedAt` is read immediately before the
		// attempt is recorded (M-A, round 4): the attempt's window anchors on the time the
		// POST actually fires, not on a moment queued writes may have already pushed past.
		await this.pacer.acquire();
		const nonce = randomBytes(16).toString("hex");
		const attemptedAt = iso(this.now());
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was sent to GitHub by this call.");
			const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
			this.requireToken(scope2, tokenHash, sectionContext);
			if (scope2.chain.delete.confirmed === null) throw new ScrubRefusal("the delete is not confirmed anymore", { scrub: sectionContext });
			// M2 (round 5): the phase and the proven stamp are re-checked INSIDE the mutex —
			// a concurrent repo_create that finished between this call's pre-mutex read and
			// this section must never be undone (its proven record reset to null, the phase
			// back to deleted).
			this.requirePhase("repo_create", scope2.chain, sectionContext);
			if (scope2.chain.create.confirmed !== null)
				throw new ScrubRefusal("the create is already recorded — repo_create runs once", { scrub: sectionContext });
			// M1 (round 6): the budget must cover the WHOLE call before the POST — the create
			// and its description restore. A session with one op would POST, prove, and then
			// refuse at the restore, leaving a proven repo that is not quieted.
			if ((scope2.session.remaining.create ?? 0) < 2)
				throw new ScrubRefusal(
					"the create budget cannot cover the create and its description restore — a new continuation session buys more; nothing was spent",
					{ scrub: sectionContext }
				);
			const spentSession = this.spendBudget(scope2.session, "create", sectionContext);
			if (deleteWentUnanswered(scope2.chain))
				this.manualLine(scope2.scrub.scrubId, scope2.chain.oldName, lateDeleteLine(scope2.chain, true));
			const sessions = scope2.chain.sessions.map((s) => (s === scope2.session ? spentSession : s));
			this.writeChain(state, scope2.scrub.scrubId, {
				...scope2.chain,
				sessions,
				create: {
					attempted: attemptedAt,
					confirmed: null,
					attempts: [...(scope2.chain.create.attempts ?? []), { at: attemptedAt, nonce }]
				}
			});
		});
		// The crash point: the attempt is on disk with its nonce, the POST has not run.
		await crashPoint("create-attempted");
		const marker = `repo-scrub create ${scope.chain.oldName} ${nonce}`;
		let created: RepoIdentity;
		try {
			// The create POST rides the slot taken above (M-A): the attempt's time IS the
			// slot's instant.
			created = await this.gh.repoCreate(scope.chain.oldName, { description: marker, homepage: null });
		} catch (err) {
			if (errStatus(err) === 422) {
				// Definite refusal (PC): the name exists. This call's POST provably wrote
				// nothing, so its op refunds; the attempts stay recorded — a slow earlier
				// attempt of this chain can be sitting at the name, and the adoption test
				// decides between it and a squatter.
				const refund = await this.refundBudget(scope, scope.session, "create");
				const note = wasRefunded(refund) ? "" : `; the create was refused (the name exists), and ${refund}`;
				if (note) console.error(`gh-broker: repo_create${note}`);
				const there = await this.actionRead(
					context,
					() => this.gh.identity(scope.chain.oldName),
					(e) => `the repo could not be read (${e})${note}`
				);
				if (!there)
					throw new ScrubRefusal(
						`the create was refused (the name exists) but no repo is at ${scope.chain.oldName} now — retry repo_create${note}`,
						{
							scrub: context
						}
					);
				// The call's own attempt section added one attempt since the pre-mutex read:
				// the compare-and-set judges against the store as this call left it.
				return this.adoptOrCreate(there, scope, caller, action, context, tokenHash, "create-squatted", {
					confirmed: scope.chain.create.confirmed,
					attempts: (scope.chain.create.attempts ?? []).length + 1
				}).catch((refused: Error) => {
					refused.message += note;
					throw refused;
				});
			}
			if (this.isRefundable(err)) {
				// A provable no-write (a rate limit): the op refunds; the attempt stays
				// recorded as history — its window expires and its nonce matches nothing.
				const refund = await this.refundBudget(scope, scope.session, "create");
				throw new ScrubRefusal(`the create failed (${errMessage(err)}) — nothing was proven written, and ${refund}`, {
					scrub: context
				});
			}
			// Uncertain (a timeout, a 5xx, a dropped connection): the create MAY have landed
			// — the attempt and its nonce stay recorded, and the retry GETs the name.
			throw err;
		}
		// The crash point: GitHub created the repo, the proven record has not run.
		await crashPoint("create-confirmed");
		// Definite success: the returned id is the proof, verified — the read requires that
		// id AND the marker. A failed verification read is uncertain (the retry adopts); a
		// failed verification halts `create-unproven`.
		const proof = await this.actionRead(
			context,
			() => this.gh.repoFacts(scope.chain.oldName),
			(err) => `the created repo could not be verified (${err})`
		);
		if (!proof || proof.id !== created.id)
			throw new ScrubRefusal(
				`the create returned id ${created.id} but the repo at ${scope.chain.oldName} reads ${proof ? `id ${proof.id}` : "gone"} — the create is not proven; retry repo_create`,
				{ scrub: context }
			);
		if (proof.description !== marker)
			throw await this.haltCreate(
				scope,
				caller,
				action,
				context,
				`the repo at ${scope.chain.oldName} (id ${created.id}) does not carry this attempt's create marker`,
				"create-unproven",
				{ mode: "matched", matched: nonce }
			);
		return this.provenCreate(scope, caller, action, context, tokenHash, created.id, { mode: "matched", matched: nonce });
	}

	/** Round-8 M2: what the stage-one compare-and-set expects. `pre` — the call's pre-read
	 * proven stamp and attempt count (the 422 and adoption sites, where the call has no
	 * matched attempt of its own); `matched` — the nonce of the attempt whose marker the
	 * proof read matched (the definite-create sites, where A's own POST returned the id
	 * carrying A's marker). */
	private casExpectation(pre: { confirmed: string | null; attempts: number }): {
		mode: "pre";
		confirmed: string | null;
		attempts: number;
	} {
		return { mode: "pre", confirmed: pre.confirmed, attempts: pre.attempts };
	}

	/**
	 * The proven record and the create's finish (design #291 §4c, PC, round-4 H-B
	 * ruling): stage one records the new id and the proven stamp durably — from here the
	 * re-created repo may be touched. Stage two is the QUIETING, the very next upstream
	 * writes before any other chain action; a failure halts (`create-quieting`). Stage
	 * three restores the description and homepage (the create budget's second op); a
	 * failure there is a retryable refusal (the chain is proven and quieted, not created
	 * yet). Stage four moves the chain to `created`.
	 */
	private async provenCreate(
		scope: { scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord },
		caller: Caller,
		action: string,
		context: ScrubAudit,
		tokenHash: string,
		newId: number,
		cas: { mode: "pre"; confirmed: string | null; attempts: number } | { mode: "matched"; matched: string },
		adopted = false
	): Promise<ScrubCallOutcome> {
		const chain = scope.chain;
		let confirmed = ""; // the stage-one stamp's time component, written into the record (the proofId beside it is what the settled compare reads back)
		let proofId = ""; // the stamp's unique id — the settled compare-and-set's actual discriminator
		await this.savingAnswer(`the repo ${scope.chain.oldName} (id ${newId}) was created`, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			// H1 (round 7): compare-and-set inside the mutex against what this call judged.
			// The pre-read's proven stamp and attempt count must still be the store's, or a
			// concurrent repo_create moved the chain between this call's pre-mutex read and
			// this section — re-proving it would reset a concurrent call's record.
			if (cas.mode === "matched") this.requireCreateAttempt(scope2, sectionContextOf(context, scope2), cas, "stage one");
			else
				this.requireCreateSection(
					scope2,
					sectionContextOf(context, scope2),
					{ confirmed: cas.confirmed, attempts: cas.attempts },
					"stage one"
				);
			confirmed = iso(this.now());
			// Round-9 M1: the stage-one write's unique id — random hex per call, beside the
			// confirmed time. The settled compare-and-set uses THIS, not the timestamp:
			// two stage-one writes can share a millisecond, and the timestamp alone cannot
			// tell them apart.
			proofId = randomBytes(6).toString("hex");
			this.writeChain(state, scope2.scrub.scrubId, {
				...scope2.chain,
				newId,
				create: {
					attempted: scope2.chain.create.attempted,
					confirmed,
					proofId,
					attempts: scope2.chain.create.attempts
				},
				nextNumber: 1
			});
		});
		// M3 (round 5): the budget is checked BEFORE any write — a retry whose session
		// cannot cover the description restore refuses up front (nothing was written), and
		// the recovery is a new continuation session, not a half-applied call.
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveStartedScope(
				state,
				caller,
				action,
				scope,
				"The repo is created and recorded, but not quieted: retry repo_create."
			);
			const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
			this.requireToken(scope2, tokenHash, sectionContext);
			if ((scope2.session.remaining.create ?? 0) < 1)
				throw new ScrubRefusal(
					"the create budget cannot cover the description restore — a new continuation session buys more; nothing was written",
					{ scrub: sectionContext }
				);
		});
		// Stage two: the QUIETING — the very next upstream writes after `proven`, before
		// any other chain action (round-4 H-B ruling): Actions off, discussions off,
		// Dependabot security updates off, vulnerability alerts off. One pacer slot per
		// write (M-B). A failure here HALTS the chain (`create-quieting`); nothing else
		// runs — the recovery is root's resume, then repo_create adopts the proven repo
		// and re-runs the quieting idempotently. The retry re-runs these four writes even
		// when a previous call already quieted: the chain carries no quieted stamp, and
		// after a resume the repo's settings are unknown — re-applying the idempotent
		// quieting before any other write is the safe order.
		try {
			await this.pacer.acquire();
			await this.gh.setActionsPermissions(chain.oldName, { enabled: false });
			await this.pacer.acquire();
			await this.gh.setRepoFeatures(chain.oldName, { has_discussions: false });
			await this.pacer.acquire();
			await this.gh.setSecurityUpdates(chain.oldName, false);
			await this.pacer.acquire();
			await this.gh.setVulnerabilityAlerts(chain.oldName, false);
		} catch (err) {
			throw await this.haltCreate(
				scope,
				caller,
				action,
				context,
				`the repo at ${chain.oldName} (id ${newId}) is created and proven, but its quieting failed (${cleanHaltText(errMessage(err), UPSTREAM_LIMIT)})`,
				"create-quieting",
				cas, // the call's own expectation, in either form (round-8 X12: nothing dead)
				{ proofId, newId }
			);
		}
		// Stage three: the description and homepage restore — the create budget's second
		// op (round-4 L3): the create POST spent the first, this spends the second. A
		// failure here is a retryable refusal (the chain is proven and quieted, not
		// created yet); the retry adopts the proven repo and re-runs both idempotently.
		const meta = isRecord(chain.snapshot?.kinds.meta) ? chain.snapshot.kinds.meta : {};
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveStartedScope(
				state,
				caller,
				action,
				scope,
				"The repo is created and quieted, but its description is not restored: retry repo_create."
			);
			const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
			this.requireToken(scope2, tokenHash, sectionContext);
			const spentSession = this.spendBudget(scope2.session, "create", sectionContext);
			const sessions = scope2.chain.sessions.map((s) => (s === scope2.session ? spentSession : s));
			this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, sessions });
		});
		try {
			await this.pacer.acquire();
			await this.gh.setRepoMeta(chain.oldName, {
				description: typeof meta.description === "string" ? meta.description : null,
				homepage: typeof meta.homepage === "string" ? meta.homepage : null
			});
		} catch (err) {
			throw new ScrubRefusal(
				`the repo at ${chain.oldName} (id ${newId}) is created, proven and quieted, but its description restore failed (${errMessage(err)}) — retry repo_create: it adopts the proven repo and re-runs the quieting and the restore`,
				{ scrub: context }
			);
		}
		let createdPhase: ChainPhase = "created";
		await this.savingAnswer(`the repo ${chain.oldName} (id ${newId}) was created, quieted and described`, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			// H1 (round 7): stage four compares the in-mutex stamp against the one this
			// call's stage one wrote — the chain that reaches `created` here is the one
			// this call proved, never one a concurrent call re-proved in between.
			this.requireCreateSettled(scope2, sectionContextOf(context, scope2), { proofId, newId }, "stage four");
			const created = advance({ ...scope2.chain, phase: "created" });
			createdPhase = created.phase;
			this.writeChain(state, scope2.scrub.scrubId, created);
		});
		return {
			result: { created: chain.oldName, repoId: newId, phase: createdPhase, nextNumber: 1, ...(adopted ? { adopted: true } : {}) },
			audit: { ...context, target: `${chain.oldName} (id ${newId})` }
		};
	}

	/** H1 (round 7): the create sections' compare-and-set, stage-one form. The chain must
	 * still be in the deleted phase with the pre-read's proven stamp and attempt count —
	 * anything else means a concurrent repo_create moved it between this call's pre-mutex
	 * read and this section. Writing or halting it would reset a proven create, re-quiet a
	 * created repo, or halt our own chain on a repo that is already ours. Each site gets
	 * its own refusal text, so a test can tell the guards apart. */
	private requireCreateSection(
		scope2: { chain: ChainRecord },
		context: ScrubAudit,
		pre: { confirmed: string | null; attempts: number },
		stage: string
	): void {
		// A halt landing between the scope resolution and this validator must refuse the
		// write, not be clobbered by it (the same race requireCreateSettled exists for).
		if (isHalted(scope2.chain))
			throw new ScrubRefusal(
				`the chain is halted: ${this.haltReason(scope2.chain)} — a halt landed while this call ran; nothing was ${
					stage === "halt" ? "halted" : `written by this call's ${stage}`
				}`,
				{ scrub: context }
			);
		const moved =
			scope2.chain.phase !== "deleted" ||
			scope2.chain.create.confirmed !== pre.confirmed ||
			(scope2.chain.create.attempts ?? []).length !== pre.attempts;
		if (moved)
			// Round-8 L-c, round-9 L4: the recovery differs by phase — a repo at the name
			// while the chain is deleted is adopted by a retry; a created chain is done.
			throw new ScrubRefusal(
				`the chain moved on while this call ran (the chain is ${scope2.chain.phase}, its proven stamp or attempt count changed) — a concurrent repo_create is in flight; nothing was ${
					stage === "halt" ? "halted" : `written by this call's ${stage}`
				}. ${
					scope2.chain.phase === "created"
						? "The chain is already created — repo_create refuses; the create is done"
						: "If a repo now exists at the name, a retry adopts it"
				}`,
				{ scrub: context }
			);
	}

	/** Round-8 M2: the fresh-create sites' compare-and-set. The id this call is about to
	 * prove was created by a POST whose description matched one of the chain's recorded
	 * attempts (the adoption's marker match, or this call's own POST). Three checks: the
	 * chain is still in the deleted phase; no proven stamp has landed (`confirmed` is
	 * still null — a concurrent stage one would be overwritten); and that matched attempt
	 * is still in the store. The count compare stays for the already-proven and
	 * identity-found sites, where the call has no matched attempt to point at. */
	private requireCreateAttempt(scope2: { chain: ChainRecord }, context: ScrubAudit, expectation: { matched: string }, stage: string): void {
		// The same halt race as requireCreateSection.
		if (isHalted(scope2.chain))
			throw new ScrubRefusal(
				`the chain is halted: ${this.haltReason(scope2.chain)} — a halt landed while this call ran; nothing was ${
					stage === "halt" ? "halted" : `written by this call's ${stage}`
				}`,
				{ scrub: context }
			);
		const moved =
			scope2.chain.phase !== "deleted" ||
			scope2.chain.create.confirmed !== null ||
			!(scope2.chain.create.attempts ?? []).some((a) => a.nonce === expectation.matched);
		if (moved)
			throw new ScrubRefusal(
				`the chain moved on while this call ran (the chain is ${scope2.chain.phase}, its proven stamp changed, or the matched attempt is gone) — a concurrent repo_create is in flight; nothing was ${
					stage === "halt" ? "halted" : `written by this call's ${stage}`
				}. ${
					scope2.chain.phase === "created"
						? "The chain is already created — repo_create refuses; the create is done"
						: "If a repo now exists at the name, a retry adopts it"
				}`,
				{ scrub: context }
			);
	}

	/** Round-9 M1: the create sections' compare-and-set, settled form. The in-mutex
	 * record must still carry THIS call's stage-one proofId and new id — a concurrent
	 * repo_create that re-proved the chain in between (its own proofId) must not be
	 * overwritten or halted, even when both stage ones landed in the same millisecond.
	 * The restore-failure retry passes: the chain's proofId is still the one its stage
	 * one wrote, and the quieting-halt resume's too. */
	private requireCreateSettled(
		scope2: { chain: ChainRecord },
		context: ScrubAudit,
		stamp: { proofId: string; newId: number },
		stage: string
	): void {
		// Round-8 M1 (the parent's amendment): a halt written while this call was parked in
		// the quieting means the chain must NOT reach `created` on this call's write — the
		// halt is the store's truth until root's resume clears it. Round-9 L1: these checks
		// are unreachable today (fail-closed) — resolveActionScope's halt gate, which every
		// section's scope resolution runs, refuses the call first, and the sections run
		// synchronously inside the store mutex, so no sub-window exists between the gate
		// and here. They stay: a future refactor that adds an await between the scope
		// resolution and the write would otherwise land a halt on a settled chain.
		// Round-9 M1: the proofId is the discriminator — two stage-one writes can share a
		// millisecond, so the timestamp alone cannot tell this call's write from a
		// concurrent re-proof. A chain proven before proofId compares undefined ===
		// undefined (fine: the in-process guard is the first line).
		const moved =
			scope2.chain.phase !== "deleted" ||
			isHalted(scope2.chain) ||
			scope2.chain.create.proofId !== stamp.proofId ||
			scope2.chain.newId !== stamp.newId;
		if (moved)
			throw new ScrubRefusal(
				stage === "halt"
					? `the chain moved on while this call ran (the chain is ${scope2.chain.phase}, its proven stamp changed or a halt was written) — a concurrent repo_create is in flight; nothing was halted`
					: `this call's create did not finish: the chain's proven stamp changed or a halt was written while the restore ran (the chain may already be created by a concurrent call, or halted) — retry repo_create, which adopts what is there`,
				{ scrub: context }
			);
	}

	/** Record a create halt durably (`create-squatted` on a 422's adoption failure,
	 * `create-unproven` otherwise — both root's `--after-squat` recovery), then refuse. */
	private async haltCreate(
		scope: { scrub: ScrubRecord; chain: ChainRecord },
		caller: Caller,
		action: string,
		context: ScrubAudit,
		why: string,
		label: "create-squatted" | "create-unproven" | "create-quieting",
		pre: { mode: "pre"; confirmed: string | null; attempts: number } | { mode: "matched"; matched: string },
		stamp?: { proofId: string; newId: number }
	): Promise<ScrubRefusal> {
		await this.savingAnswer(why, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			// Round-7 H1, updated round-9 M1: the halt refuses inside the mutex when the
			// chain moved on — a concurrent repo_create that finished between this call's
			// pre-mutex read and this section must never be halted on a repo that is
			// already ours. A squatted or unproven halt compares the pre-read's proven
			// stamp and attempt count, or the matched attempt (the fresh-create sites); a
			// quieting halt compares the proofId THIS call's stage one wrote.
			if (stamp) this.requireCreateSettled(scope2, sectionContextOf(context, scope2), stamp, "halt");
			else if (pre.mode === "matched") this.requireCreateAttempt(scope2, sectionContextOf(context, scope2), pre, "halt");
			else this.requireCreateSection(scope2, sectionContextOf(context, scope2), pre, "halt");
			// M1: the halt lands through applyHalt — the primary slot first, later ones
			// accumulated — never a direct write that clobbers haltMore.
			// A PC halt (design §4c, §3c): every live grant of this scrub is revoked at the
			// moment the halt is recorded, in the same write.
			const grants = this.endedGrants(state, scope2.scrub.scrubId, "halt");
			this.writeChain(
				{ ...state, grants },
				scope2.scrub.scrubId,
				this.applyHalt(scope2.chain, { at: iso(this.now()), reason: `${why} (${label})`, kind: "squat", label })
			);
		});
		// The recovery differs by label (round-5 M1): a squatter halt needs a human to
		// remove the repo at the name; a quieting halt's repo IS the broker's own proven
		// repo — deleting it would turn a recoverable chain into retire-only.
		const recovery =
			label === "create-quieting"
				? `the repo at ${scope.chain.oldName} is the broker's own proven repo — nothing to delete; the recovery is root's "${resumeCommand(scope.chain.oldName, "squat")}" (it clears the halt; the next repo_create re-runs the quieting)`
				: `the chain is halted; once a human has removed the repo at the name, the recovery is root's "${resumeCommand(scope.chain.oldName, "squat")}"`;
		return new ScrubRefusal(`${cleanHaltText(why, Infinity)} (${label}). ${recovery}`, { scrub: context });
	}

	/**
	 * The create's adoption (design #291 §4c, PC): the name is taken, so it is either the
	 * broker's own create whose response was lost (or a slow earlier attempt that landed
	 * after a retry's 404), or a squatter. The repo is adopted as `proven` only when ALL
	 * of these hold against ONE recorded attempt: its description is exactly that
	 * attempt's create marker, its id is not the old id, its created_at falls in that
	 * attempt's window (the attempt's time minus 30 s of clock skew to that time plus the
	 * create call's timeout plus 30 s), it is private and EMPTY (no commits, so no
	 * workflow files), and it has zero issues and PRs. Actions is NOT part of the proof
	 * (round-4 H-B ruling): the create can't turn it off, so the broker's own repo always
	 * starts with Actions on — the quieting that follows `proven` turns it off. Anything
	 * else halts the chain (`create-squatted` when the call got a 422, `create-unproven`
	 * otherwise) for root's `--after-squat`. A repo that is already the recorded proven id
	 * (the quieting halt's recovery, after root's resume) finishes the create instead: the
	 * quieting and the description restore are idempotent.
	 */
	private async adoptOrCreate(
		identity: RepoIdentity,
		scope: { scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord },
		caller: Caller,
		action: string,
		context: ScrubAudit,
		tokenHash: string,
		haltLabel: "create-squatted" | "create-unproven",
		pre: { confirmed: string | null; attempts: number }
	): Promise<ScrubCallOutcome> {
		const chain = scope.chain;
		/** Record the halt durably (a short section), then refuse with the recovery. */
		const halt = async (why: string): Promise<ScrubRefusal> =>
			this.haltCreate(
				scope,
				caller,
				action,
				context,
				`the repo at ${chain.oldName} (id ${identity.id}) cannot be adopted: ${why}`,
				haltLabel,
				{ mode: "pre", confirmed: pre.confirmed, attempts: pre.attempts }
			);
		if (chain.newId !== null && chain.create.confirmed !== null && identity.id === chain.newId) {
			// Already proven (the proven record landed, the created one did not): the repo
			// IS the chain's — finish the quieting and the description restore. The
			// emptiness is re-checked too (round-5 L-b): the reads are cheap, and a repo
			// that grew between the proven record and this call is not the repo we proved.
			const commits = await this.actionRead(
				context,
				() => this.gh.commitCount(chain.oldName),
				(err) => `the repo's commits could not be read (${err})`
			);
			if (commits > 0) throw await halt(`it has commits already (the repo is not empty)`);
			const issues = await this.actionRead(
				context,
				() => this.gh.allIssues(chain.oldName),
				(err) => `the repo's issues could not be read (${err})`
			);
			if (issues.count > 0) throw await halt(`it has ${issues.count} issue(s) already`);
			const pulls = await this.actionRead(
				context,
				() => this.gh.pullCount(chain.oldName),
				(err) => `the repo's PR count could not be read (${err})`
			);
			if (pulls > 0) throw await halt(`it has ${pulls} PR(s) already`);
			return this.provenCreate(scope, caller, action, context, tokenHash, identity.id, this.casExpectation(pre), true);
		}
		if (identity.id === chain.oldId) throw await halt("it is the chain's old repo, which the delete confirmed gone");
		if (chain.newId !== null && identity.id !== chain.newId)
			throw await halt(`its id (${identity.id}) is not the recorded new id ${chain.newId}`);
		// The facts read is RETRYABLE, not a halt (round-4 L6): a failed read says nothing
		// about the repo — the retry re-reads it (and a repo that vanished between the
		// reads recovers as a fresh attempt).
		const facts = await this.actionRead(
			context,
			() => this.gh.repoFacts(chain.oldName),
			(err) => `the repo could not be inspected (${err})`
		);
		if (!facts) throw new ScrubRefusal(`the repo at ${chain.oldName} could not be inspected — retry repo_create`, { scrub: context });
		// The two reads must agree on WHICH repo sits at the name: a disagreement means it
		// moved between them — fail closed, never adopt against a stale id (round-4 finding 2).
		if (facts.id !== identity.id) throw await halt(`the repo at the name moved between the reads (id ${identity.id} then ${facts.id})`);
		const attempts = chain.create.attempts ?? [];
		// Round-10 L5: a raced adoption that finds the winner's marker leaves exactly the
		// same state as a call recovering its own slow attempt after a 422 — the two cases
		// are indistinguishable by state, and the adopted repo always carries this chain's
		// own marker (never a squatter's). This is accepted under the single-writer guard:
		// the in-process createInFlight set serializes concurrent calls, and the durable
		// compare-and-set is the second line.
		const attempt = attempts.find((a) => facts.description === `repo-scrub create ${chain.oldName} ${a.nonce}`);
		if (!attempt)
			throw await halt(
				attempts.length === 0
					? "there is no create attempt of this broker's to compare against — the repo at the name predates the first repo_create"
					: "its description is not the create marker of any recorded attempt"
			);
		const createdAt = facts.createdAt === null ? Number.NaN : Date.parse(facts.createdAt);
		const from = Date.parse(attempt.at) - 30_000;
		const to = Date.parse(attempt.at) + this.createTimeoutMs + 30_000;
		if (!(createdAt >= from && createdAt <= to))
			throw await halt(`it was created at ${facts.createdAt ?? "an unknown time"}, outside the attempt's window`);
		if (facts.private !== true) throw await halt("it is not private");
		// Empty means no COMMITS (round-4 H-B ruling): an empty repo has no workflow files,
		// so nothing can run on it before the quieting that follows `proven`. Actions is
		// NOT part of the proof — the create can't turn it off, so the broker's own repo
		// always starts with Actions on.
		const commits = await this.actionRead(
			context,
			() => this.gh.commitCount(chain.oldName),
			(err) => `the repo's commits could not be read (${err})`
		);
		if (commits > 0) throw await halt(`it has commits already (the repo is not empty)`);
		const issues = await this.actionRead(
			context,
			() => this.gh.allIssues(chain.oldName),
			(err) => `the repo's issues could not be read (${err})`
		);
		if (issues.count > 0) throw await halt(`it has ${issues.count} issue(s) already`);
		// The emptiness is zero issues AND PRs (design #291 §4c, PC): the issues read
		// deliberately skips PRs (§5's zero-issue delete check wants that), so the PRs —
		// which share the number sequence the walk is about to fill — are counted here.
		const pulls = await this.actionRead(
			context,
			() => this.gh.pullCount(chain.oldName),
			(err) => `the repo's PR count could not be read (${err})`
		);
		if (pulls > 0) throw await halt(`it has ${pulls} PR(s) already`);
		// The adoption charges no create op for the POST (the uncertain attempt that
		// produced this repo already spent it); the description restore inside
		// provenCreate spends the budget's second op (round-4 L3).
		return this.provenCreate(scope, caller, action, context, tokenHash, identity.id, this.casExpectation(pre), true);
	}

	/**
	 * `settings_restore` in the `created` phase (design #291 §4c): the pre-walk kinds only —
	 * labels and milestones, which grant no access. Idempotent: what the recreated repo
	 * already has is skipped, and re-applying is allowed within the budget. The chain's
	 * identity is re-checked first (B1: the live repo must be the recorded new id).
	 */
	private async settingsRestore(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "settings_restore";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const kinds = Array.isArray(rawArgs.kinds) ? rawArgs.kinds.filter((k): k is string => typeof k === "string") : [];
		if (kinds.length === 0) throw new ScrubRefusal('scrub settings_restore needs "kinds"', { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requireCreateDone(scope, context);
		this.requireReadableSnapshot(scope.chain, context);
		const requireEnvironments = (hidden: boolean): void => {
			const why = environmentsRefusal(scope.chain, hidden);
			if (why !== undefined) throw new ScrubRefusal(why, { scrub: context });
		};
		const phase = scope.chain.phase;
		const later = kinds.filter((k) => k !== "labels" && k !== "milestones" && k !== "actions");
		if (phase === "created") {
			const unsupported = kinds.filter((k) => k !== "labels" && k !== "milestones");
			if (unsupported.length > 0)
				throw new ScrubRefusal(
					`the pre-walk restore applies only labels and milestones (the chain is created, not walked) — ${unsupported.join(", ")} come later`,
					{ scrub: context }
				);
		} else if (phase === "walked" || phase === "restored" || phase === "actions-on") {
			if (kinds.includes("actions") && phase === "walked") {
				const waits = stillWaiting(scope.chain);
				const more = waits.length > 0 ? `. ${waitingLine(scope.chain, waits)}` : "";
				throw new ScrubRefusal(`settings_restore actions runs once the chain is restored — every other kind first${more}`, {
					scrub: context
				});
			}
			// Environments must never end up less protected than the snapshot: Actions goes
			// back on only when every snapshot environment WITH protection rules is applied
			// or root-waived (design §4c — the agent's waive cannot reach a protected env).
			// For a repo that was public this waits for the read of the live repo below.
			if (kinds.includes("actions") && waitingEnvironments(scope.chain).length === 0) requireEnvironments(false);
		} else {
			this.requirePhase("settings_restore", scope.chain, context);
		}
		const requireNotWaived = (chain: ChainRecord, at: ScrubAudit): void => {
			if (kinds.includes("actions") && actionsWaived(chain))
				throw new ScrubRefusal(
					`actions was waived, so the broker doesn't switch Actions on. Leave it out, or switch it on by hand: ${actionsSettings(chain.oldName)}`,
					{ scrub: at }
				);
		};
		requireNotWaived(scope.chain, context);
		if (phase !== "created" && later.some((k) => ACCESS_KINDS.includes(k)) && !(await this.onboardingOk(scope.chain)))
			throw new ScrubRefusal(
				"the access-granting kinds restore only once the onboarding run concluded success — dispatch org-onboarding.yml first (a dry run never counts)",
				{ scrub: context }
			);
		// B1: the live repo must be the chain's recorded new id.
		const live = await this.actionRead(
			context,
			() => this.gh.identity(scope.chain.oldName),
			(err) => `the repo could not be read (${err})`
		);
		if (!live || !isRecreated(scope.chain, live))
			throw new ScrubRefusal(notRecreated(scope.chain), {
				scrub: context
			});
		// A repo whose privacy GitHub doesn't state is taken for private.
		const waiting = live.private !== false ? waitingEnvironments(scope.chain) : [];
		if (kinds.includes("actions") && waitingEnvironments(scope.chain).length > 0) requireEnvironments(waiting.length > 0);
		const spentSession = await this.spendInAction(scope, caller, action, context, tokenHash, "settings", (chain, at, suffix) => {
			this.requirePhase(action, chain, at, suffix);
			requireNotWaived(chain, at);
		});
		// Read before anything is written. An operation with nothing to write is given back (#397).
		const giveBack = (): Promise<string> => this.refundBudget(scope, spentSession, "settings");
		const { reads, unread } = await this.readFirst(scope.chain, kinds, context).catch(async (err: unknown) => {
			const refund = await giveBack();
			if (err instanceof Error) err.message = `${err.message} (nothing was written, and ${refund})`;
			throw err;
		});
		const applied: Record<string, string[]> = {};
		const failed: Record<string, RestoreFailure[]> = {};
		// What a person still has to do, for the answer as well as manual.md.
		const notes: string[] = [];
		try {
			for (const kind of kinds) {
				applied[kind] = [];
				failed[kind] = [];
				if (kind === "actions") {
					// Saved first: a switch on with no saved note could be left on by a stop (#482).
					if (asRecord(asRecord(scope.chain.snapshot?.kinds.actions)?.permissions)?.enabled === true) await this.noteActionsSwitch(scope);
					// "actions" is applied ONLY when the whole kind landed — a failed restore
					// is a recorded failure (waivable), never an applied item.
					if (await this.restoreActions(scope.chain, failed[kind], scope.scrub.scrubId)) applied[kind].push("actions");
					continue;
				}
				await this.restoreKind(scope.chain, kind, applied[kind], failed[kind], context, notes, waiting, reads);
			}
		} catch (err) {
			// The refund is only for a proven no-write (design §3, Q6); a 5xx or a timeout
			// is not refunded. Either way, what was applied before the failure is recorded
			// durably — a resume re-applies the rest idempotently.
			const appliedSoFar: Record<string, string[]> = {};
			for (const kind of kinds) if (applied[kind]?.length) appliedSoFar[kind] = applied[kind];
			let unsaved = "";
			if (Object.keys(appliedSoFar).length > 0 || Object.values(failed).some((f) => f.length > 0)) {
				unsaved = await this.saveRestore(scope, appliedSoFar, failed, { did: "", read: () => this.readOrReason() }).then(
					() => "",
					(why: unknown) => `; what this call restored could not be recorded (${errMessage(why)})`
				);
			}
			if (this.isRefundable(err)) {
				const refund = await this.refundBudget(scope, spentSession, "settings");
				throw new ScrubRefusal(`the restore failed (${errMessage(err)}) — nothing past the failure was written, and ${refund}${unsaved}`, {
					scrub: context
				});
			}
			if (unsaved) throw new ScrubRefusal(`the restore failed (${errMessage(err)})${unsaved}`, { scrub: context });
			throw err;
		}
		const nextPhase = await this.saveRestore(scope, applied, failed, { did: `the restore ran on ${scope.chain.oldName}` });
		if (unread === kinds.length) notes.push(`nothing could be read, so nothing was written, and ${await giveBack()}`);
		return {
			result: { restored: applied, failed, phase: nextPhase, ...(notes.length > 0 ? { notes } : {}) },
			audit: { ...context, target: `${scope.chain.oldName} (id ${scope.chain.newId})` }
		};
	}

	/** The reads a restore compares with, made before anything is written (#397); each then answers again what it
	 * answered here. `unread` counts the kinds whose read failed for good. A rate limit ends the reading. */
	private async readFirst(chain: ChainRecord, kinds: string[], context: ScrubAudit): Promise<{ reads: RestoreReads; unread: number }> {
		const reads: RestoreReads = {
			labels: (name) => this.gh.labels(name),
			milestones: (name) => this.gh.milestones(name),
			defaultBranch: (name) => this.gh.defaultBranch(name),
			listVariables: (name) => this.gh.listVariables(name),
			listWebhooks: (name) => this.gh.listWebhooks(name)
		};
		let unread = 0;
		let limited = false;
		const once = async <T>(read: (name: string) => Promise<T>): Promise<() => Promise<T>> => {
			const answer = read(chain.oldName);
			try {
				await answer;
			} catch (err) {
				if (this.isRateLimit(err)) limited = true;
				else unread++;
			}
			return () => answer;
		};
		const branch = chain.snapshot?.kinds.default_branch;
		for (const kind of kinds) {
			if (limited) break;
			if (kind === "labels") reads.labels = await once((name) => this.gh.labels(name));
			else if (kind === "milestones") reads.milestones = await once((name) => this.gh.milestones(name));
			else if (kind === "variables") reads.listVariables = await once((name) => this.gh.listVariables(name));
			else if (kind === "webhooks") reads.listWebhooks = await once((name) => this.gh.listWebhooks(name));
			else if (kind === "default_branch" && typeof branch === "string" && branch) {
				reads.defaultBranch = await once((name) => this.gh.defaultBranch(name));
				if ((await reads.defaultBranch(chain.oldName).catch(() => undefined)) === null)
					throw new ScrubRefusal("the recreated repo has no default branch yet — push the rewritten refs first", { scrub: context });
			}
		}
		return { reads, unread };
	}

	private async noteActionsSwitch(scope: { scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord }): Promise<void> {
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveSentScope(state, "settings_restore", scope);
			this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, switching: { actions: iso(this.now()) } });
		});
	}

	/** Saves what a restore call applied and saw fail. When `actions` was waived while the call was switching Actions
	 * on, Actions is switched off again first. */
	private async saveRestore(
		scope: { scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord },
		applied: Record<string, string[]>,
		failed: Record<string, RestoreFailure[]>,
		{ did, read }: { did: string; read?: () => ScrubState }
	): Promise<ChainPhase> {
		// A switch on that failed may still have landed, so a try counts, whatever it answered.
		let tried = Boolean(applied.actions?.length || failed.actions?.length);
		// The saved result settles the switch on's note.
		const settled: Partial<ChainRecord> = tried ? { switching: null } : {};
		const save = (warn = "") =>
			this.savingAnswer(
				did,
				(state): ChainPhase | undefined => {
					const scope2 = this.resolveSentScope(state, "settings_restore", scope);
					if (tried && actionsWaived(scope2.chain)) return undefined;
					const emit = (line: string): void => this.manualLine(scope.scrub.scrubId, scope.chain.oldName, line);
					return this.recordRestoreResult(state, scope2, applied, failed, emit, settled).phase;
				},
				{ read, warn }
			);
		const phase = await save();
		if (phase !== undefined) return phase;
		const switched = await this.switchActionsOff(scope.chain, (failed.actions ??= []));
		if (switched) failed.actions = failed.actions.filter((f) => f.item !== "actions:off");
		applied.actions = [];
		tried = false;
		// Said whenever this save fails, on either path: what Actions is now is not in the record then.
		const off = switched ? "Actions was switched off again" : "Switching Actions off again failed, so Actions may be on";
		const saved = await save(off);
		if (saved === undefined) throw new Error("the restore result was not saved — run settings_restore again");
		return saved;
	}

	/** Record one restore call's applied items and broker-seen failures, and settle the
	 * phase (walked → restored once every non-actions item is applied or waived; the
	 * actions kind moves restored → actions-on). Returns the new phase; the manual lines the
	 * recorded failures earn go to `emit` before the write, so they are saved with it. */
	private recordRestoreResult(
		state: ScrubState,
		scope2: { scrub: ScrubRecord; chain: ChainRecord },
		applied: Record<string, string[]>,
		failed: Record<string, RestoreFailure[]>,
		emit: (line: string) => void,
		more: Partial<ChainRecord> = {}
	): { phase: ChainPhase } {
		const chain = scope2.chain;
		const restoreKinds = { ...chain.restoreKinds };
		const restoreFailures = { ...chain.restoreFailures };
		for (const [kind, items] of Object.entries(applied)) {
			if (!items.length) continue;
			// `secret_access` keeps its own record of what it granted.
			if (kind !== "secret_access") restoreKinds[kind] = [...new Set([...(restoreKinds[kind] ?? []), ...items])];
			if (restoreFailures[kind]) restoreFailures[kind] = restoreFailures[kind].filter((f) => !items.includes(f.item));
		}
		for (const [kind, items] of Object.entries(failed)) {
			if (!items.length) continue;
			let known = [...(restoreFailures[kind] ?? [])];
			for (const f of items) {
				// A real try replaces a read failure; a read failure never replaces a real one.
				if (f.kind === "read" && known.some((k) => k.item === f.item && k.kind !== "read")) continue;
				const same = (k: RestoreFailure): boolean => k.item === f.item && k.status === f.status && k.kind === f.kind;
				const again = known.some(same);
				// The newest try goes last, also when it failed as an earlier one did.
				known = [...known.filter((k) => !same(k) && (k.item !== f.item || k.kind !== "read")), f];
				// A waiting environment has its own line, written by the restore.
				if (again || f.kind === "protected-env") continue;
				const seen = { ...chain, restoreFailures: { ...restoreFailures, [kind]: known } };
				const next =
					f.item === "actions:off"
						? "switch Actions off by hand"
						: waiveRefusal(seen, kind, f.item, "agent") === undefined
							? "waivable with restore_waive"
							: f.kind === "read"
								? `${unreadWhy(kind)}, run settings_restore again`
								: "only root can waive it";
				emit(
					f.status === 0 && f.kind === undefined
						? `the restore of ${kind} "${f.item}" failed without an HTTP status from GitHub — retry settings_restore`
						: `the restore of ${kind} "${f.item}" failed with ${f.status} — ${next}`
				);
			}
			restoreFailures[kind] = known;
		}
		const saved = { ...chain, ...more, restoreKinds, restoreFailures };
		const off = failed.actions?.some((f) => f.item === "actions:off") === true;
		const next = off && actionsWaived(chain) ? dropActionsWaiver(saved) : saved;
		const phase = advance(next).phase;
		this.writeChain(state, scope2.scrub.scrubId, { ...next, phase });
		return { phase };
	}

	/** Refuse, before anything is spent or written, when a snapshot kind is present but cannot
	 * be read. A malformed kind is never counted as an empty one, so a restore over it could
	 * not be shown complete. */
	private requireReadableSnapshot(chain: ChainRecord, context: ScrubAudit): void {
		try {
			requireReadableKinds(chain);
		} catch (err) {
			throw new ScrubRefusal(
				`${sentence(errMessage(err))} Nothing was run. The chain cannot finish with it: ask root to end it with "sudo gh-broker scrub retire ${chain.oldName}".`,
				{ scrub: context }
			);
		}
	}

	/** The item names one snapshot kind holds — what "applied or waived" is counted over.
	 * Values never leave here; only names. */
	/** Apply one kind's snapshot items, one call per item: a 404 or 422 (a team gone, a
	 * reviewer gone) is RECORDED and the walk goes on — the caller can waive it; any
	 * other failure throws (the restore aborts, the refund rules apply). */
	private async restoreKind(
		chain: ChainRecord,
		kind: string,
		applied: string[],
		failed: RestoreFailure[],
		context: ScrubAudit,
		notes: string[],
		waiting: string[],
		reads: RestoreReads
	): Promise<void> {
		const kinds = chain.snapshot?.kinds ?? {};
		// Every failed item is RECORDED (finding: a default_branch 422, a label/milestone
		// create error, a collaborator 403 — none may wedge the restore); a waive still
		// only follows a 404 or 422. Refundable transport failures (a rate limit) still
		// abort through the caller's catch.
		const recordFailure = (item: string, err: unknown): void => {
			// Only a RATE-LIMIT transport failure aborts the kind (the caller's catch refunds
			// it); a 404 or 422 is recorded (waivable, per the finding), and a 5xx or a
			// plain 403 is recorded (retriable) — no item failure wedges the restore.
			if (this.isRateLimit(err)) throw err;
			recordItemFailure(failed, item, err);
		};
		// Every item's write is paced (design #291 §3): the restore is a burst of writes
		// against the org, one op at a time.
		const setting = settingOf(kind);
		if (setting) return this.writeSetting(setting.write({ fullName: chain.oldName }, asRecord(kinds)?.[kind]), applied, recordFailure);
		if (kind === "labels") return this.restoreLabels(chain, applied, failed, context, reads);
		if (kind === "milestones") return this.restoreMilestones(chain, applied, failed, reads);
		if (kind === "default_branch") {
			const branch = kinds.default_branch;
			if (typeof branch !== "string" || !branch) return;
			// "walked, once the branch exists": the push has happened. A failed read is recorded, as a list's is.
			const exists = await this.listRead(chain, kind, failed, () => reads.defaultBranch(chain.oldName));
			if (!exists) return;
			await this.pacer.acquire();
			try {
				await this.gh.setDefaultBranch(chain.oldName, branch);
			} catch (err) {
				// A 422 (the branch ref not accepted, say) is a RECORDED failure, not a wedge
				// (finding: deadlocks) — the retry or a waive settles it.
				recordFailure(branch, err);
				return;
			}
			applied.push(branch);
			return;
		}
		if (kind === "meta") {
			const meta = isRecord(kinds.meta) ? kinds.meta : {};
			// `private` and `visibility` are NOT restored: a person makes the repo public
			// (manual.md's visibility item). Each key's value is checked
			// against the docs' shape; a mistyped snapshot value is a recorded failure.
			for (const key of ["description", "homepage", "is_template", "web_commit_signoff_required"] as const) {
				const value = meta[key];
				if (value === undefined) continue;
				await this.pacer.acquire();
				try {
					if (key === "description" || key === "homepage") {
						if (value !== null && typeof value !== "string") throw new Error(`the snapshot's ${key} is not a string or null`);
						await this.gh.setRepoMeta(chain.oldName, key === "description" ? { description: value } : { homepage: value });
					} else {
						if (typeof value !== "boolean") throw new Error(`the snapshot's ${key} is not a boolean`);
						await this.gh.setRepoMeta(
							chain.oldName,
							key === "is_template" ? { is_template: value } : { web_commit_signoff_required: value }
						);
					}
					applied.push(key);
				} catch (err) {
					recordFailure(key, err);
				}
			}
			return;
		}
		if (kind === "features") {
			const features = isRecord(kinds.features) ? kinds.features : {};
			for (const key of ["has_issues", "has_wiki", "has_projects", "has_discussions"] as const) {
				const value = features[key];
				if (value === undefined) continue;
				await this.pacer.acquire();
				try {
					if (typeof value !== "boolean") throw new Error(`the snapshot's ${key} is not a boolean`);
					const patch =
						key === "has_issues"
							? { has_issues: value }
							: key === "has_wiki"
								? { has_wiki: value }
								: key === "has_projects"
									? { has_projects: value }
									: { has_discussions: value };
					await this.gh.setRepoFeatures(chain.oldName, patch);
					applied.push(key);
				} catch (err) {
					recordFailure(key, err);
				}
			}
			return;
		}
		if (kind === "merge") {
			const merge = isRecord(kinds.merge) ? kinds.merge : {};
			for (const [key, value] of Object.entries(merge)) {
				await this.pacer.acquire();
				try {
					await this.gh.setMergeSettings(chain.oldName, { [key]: value });
					applied.push(key);
				} catch (err) {
					recordFailure(key, err);
				}
			}
			return;
		}
		if (kind === "custom_properties") {
			const customProps = kinds.custom_properties;
			for (const prop of snapshotRows("custom_properties", customProps)) {
				// The snapshot's rows are opaque here; a row off the docs' shape (a string
				// name, a string/string[]/null value) is a recorded failure, never a cast.
				const propertyName = typeof prop.property_name === "string" ? prop.property_name : "";
				const value = prop.value;
				if (!propertyName || (typeof value !== "string" && !Array.isArray(value) && value !== null)) {
					recordFailure(propertyName || "unknown", new Error("the snapshot's custom property row is not the docs' shape"));
					continue;
				}
				const name = propertyName;
				await this.pacer.acquire();
				try {
					await this.gh.setCustomProperties(chain.oldName, [{ property_name: propertyName, value }]);
					applied.push(name);
				} catch (err) {
					recordFailure(name, err);
				}
			}
			return;
		}
		if (kind === "variables") {
			// The SNAPSHOT's value wins (design §4c, Order step 10): a variable that exists
			// with the same value is satisfied; one that differs is UPDATED, never skipped.
			const listed = await this.listRead(chain, kind, failed, () => reads.listVariables(chain.oldName));
			if (!listed) return;
			const live = new Map(listed.map((v) => [v.name, v.value]));
			const variablesOuter = snapshotBlock("variables", kinds.variables);
			const variableRows = snapshotRows("variables", variablesOuter.variables);
			for (const v of variableRows) {
				const name = String(v.name ?? "");
				const value = String(v.value ?? "");
				if (!name) continue;
				if (live.get(name) === value) {
					applied.push(name);
					continue;
				}
				await this.pacer.acquire();
				try {
					if (live.has(name)) await this.gh.updateVariable(chain.oldName, name, value);
					else await this.gh.createVariable(chain.oldName, { name, value });
					applied.push(name);
				} catch (err) {
					recordFailure(name, err);
				}
			}
			return;
		}
		if (kind === "environments") {
			for (const env of snapshotRows("environments", kinds.environments)) {
				const name = String(env.name ?? "");
				if (!name) continue;
				// The wait timer and the reviewers come from the detail's protection_rules[]
				// (the docs' environment GET shape:
				// https://docs.github.com/en/rest/deployments/environments#get-an-environment):
				// the wait_timer rule carries wait_timer in MINUTES (the create-or-update body's
				// wait_timer is minutes too); prevent_self_review lives on the
				// required_reviewers rule, whose reviewers are [{type, reviewer:{id}}] — the
				// body wants reviewers[{type, id}] (the reviewer's id lifted up).
				const detail = isRecord(env.detail) ? env.detail : {};
				const rules = Array.isArray(detail.protection_rules) ? (isRecordArray(detail.protection_rules) ? detail.protection_rules : []) : [];
				let waitTimer: number | undefined;
				let preventSelfReview: boolean | undefined;
				let reviewers: Array<{ type: "User" | "Team"; id: number }> | undefined;
				const dropped: string[] = [];
				for (const rule of rules) {
					if (rule.type === "wait_timer" && typeof rule.wait_timer === "number") waitTimer = rule.wait_timer;
					if (rule.type === "required_reviewers") {
						// prevent_self_review rides the required_reviewers rule.
						if (rule.prevent_self_review === true) preventSelfReview = true;
						if (Array.isArray(rule.reviewers)) {
							const mapped: Array<{ type: "User" | "Team"; id: number }> = [];
							for (const r of rule.reviewers) {
								const reviewer = isRecord(r) && isRecord(r.reviewer) ? r.reviewer : undefined;
								const id = reviewer?.id;
								const type = isRecord(r) ? r.type : undefined;
								if (typeof id !== "number" || (type !== "User" && type !== "Team")) {
									dropped.push(String(type ?? "reviewer")); // this reviewer cannot be mapped
									continue;
								}
								mapped.push({ type, id });
							}
							if (mapped.length > 0) reviewers = mapped;
						}
					}
				}
				// The environment is created BEFORE Actions goes back on, with every protection
				// that can be applied (the timer, the policies, the reviewers that resolve).
				const dpb = isRecord(detail.deployment_branch_policy) ? detail.deployment_branch_policy : undefined;
				const deploymentBranchPolicy =
					dpb && typeof dpb.protected_branches === "boolean" && typeof dpb.custom_branch_policies === "boolean"
						? { protected_branches: dpb.protected_branches, custom_branch_policies: dpb.custom_branch_policies }
						: undefined;
				// The environment's variables and branch policies are items of their own, sent through their own
				// endpoints; one the chain already has as restored isn't sent again.
				const envVarRows = snapshotRows("environment variables", snapshotBlock("environment variables", env.variables).variables);
				const policiesOuter = snapshotBlock("environment branch policies", env.branchPolicies);
				const policyRows = snapshotRows("environment branch policies", policiesOuter.branch_policies);
				const done = new Set(chain.restoreKinds.environments ?? []);
				const parts: Array<{ item: string; send: () => Promise<unknown> }> = [];
				for (const v of envVarRows) {
					const varName = String(v.name ?? "");
					const body = { name: varName, value: String(v.value ?? "") };
					if (varName)
						parts.push({ item: `${name}/var/${varName}`, send: () => this.gh.createEnvironmentVariable(chain.oldName, name, body) });
				}
				for (const policy of policyRows) {
					const pattern = String(policy.name ?? "");
					// The policy's type (branch|tag) is kept from the snapshot (the docs' create body carries it).
					const body = { name: pattern, type: policy.type === "tag" ? ("tag" as const) : ("branch" as const) };
					if (pattern)
						parts.push({ item: `${name}/policy/${pattern}`, send: () => this.gh.createDeploymentBranchPolicy(chain.oldName, name, body) });
				}
				const left = parts.filter((p) => !done.has(p.item));
				if (waiting.includes(name)) {
					// Nothing is sent: an accepted request would prove nothing while the repo is private.
					const waived = new Set((chain.waivedItems.environments ?? []).map((w) => w.item));
					for (const item of [name, ...left.map((p) => p.item)])
						if (!done.has(item) && !waived.has(item)) failed.push({ item, status: 0, kind: "protected-env" });
					continue;
				}
				// A waived environment is left alone: sending it again could undo what was added by hand.
				if (!(chain.waivedItems.environments ?? []).some((w) => w.item === name)) {
					await this.pacer.acquire();
					try {
						await this.gh.createEnvironment(chain.oldName, name, {
							...(waitTimer !== undefined ? { wait_timer: waitTimer } : {}),
							...(preventSelfReview ? { prevent_self_review: true } : {}),
							...(reviewers !== undefined ? { reviewers } : {}),
							...(deploymentBranchPolicy !== undefined ? { deployment_branch_policy: deploymentBranchPolicy } : {})
						});
					} catch (err) {
						// What can't be sent without it fails with it, so each can be tried again or waived (#419).
						for (const item of [name, ...left.map((p) => p.item)]) recordFailure(item, err);
						continue;
					}
					// With a reviewer missing the environment is less protected than the snapshot: only root can waive it.
					if (dropped.length > 0) {
						const line = `environment ${name} on ${chain.oldName}: ${dropped.length} required reviewer(s) could not be mapped (${dropped.join(", ")}) and are NOT protecting it. Add the missing reviewer by hand: https://github.com/${chain.oldName}/settings/environments. Then: ${waiveWords(chain, "environments", name, '--reason "reviewer added by hand"')}`;
						this.manualLine(context.scrubId ?? "", chain.oldName, line);
						notes.push(line);
						recordMappingFailure(failed, name);
					} else applied.push(name);
				}
				for (const { item, send } of left) {
					await this.pacer.acquire();
					try {
						await send();
						applied.push(item);
					} catch (err) {
						recordFailure(item, err);
					}
				}
			}
			const held = waiting.filter((n) => failed.some((f) => f.item === n || f.item.startsWith(`${n}/`)));
			if (held.length > 0) {
				// The line goes by what this call recorded, which is saved with it.
				const known = [...(chain.restoreFailures.environments ?? []), ...failed];
				const line = waitingLine({ ...chain, restoreFailures: { ...chain.restoreFailures, environments: known } }, held);
				this.manualLine(context.scrubId ?? "", chain.oldName, line);
				notes.push(line);
			}
			return;
		}
		if (kind === "webhooks") {
			// The key is the SNAPSHOT's hook id plus the target's HOST only (design §4c): a
			// full URL is a secret-carrier at worst and noise at best, so it never reaches a
			// response, an audit target or manual.md. The hook's content_type and
			// insecure_ssl live UNDER config (the docs' GET shape).
			const live = await this.listRead(chain, kind, failed, () => reads.listWebhooks(chain.oldName));
			if (!live) return;
			for (const hook of snapshotRows("webhooks", kinds.webhooks)) {
				const id = String(hook.id ?? "");
				const hookConfig = isRecord(hook.config) ? hook.config : {};
				const url = String(hookConfig.url ?? "");
				const host = webhookHost(hook);
				const item = `${id}@${host}`;
				if (!id || !host) continue;
				// An existing hook counts as already applied ONLY when its whole CONFIG
				// matches (url, content_type, insecure_ssl, events) — NOT `active`: our
				// recreated hook is inactive until the snapshot's active is set, so a
				// config-matching hook is UPDATED to the snapshot's active, never re-created.
				const want = JSON.stringify(hookForm(hook));
				const same = live.find((h) => JSON.stringify(hookForm({ ...h })) === want);
				if (same) {
					// A hook we did NOT create is left exactly as it is — its active is the
					// operator's, never ours to flip (round-5 item 2). Recorded in manual.md.
					this.manualLine(
						context.scrubId ?? "",
						chain.oldName,
						`webhook ${item}: a hook with the same config already existed (active ${same.active === true}) — left as-is; check it by hand`
					);
					applied.push(item); // a config-identical hook exists: satisfied
					continue;
				}
				await this.pacer.acquire();
				try {
					// The hook is created WITHOUT its secret (design §4c): the secret goes on
					// manual.md for re-entry, never through the API. The create sends
					// active: false; the snapshot's active is then set with a PATCH on the
					// created id — never a re-create. The create and the activation are TWO
					// upstream writes: the activation takes its own pacer slot (M-B, round 4).
					const created = await this.gh.createWebhook(chain.oldName, {
						config: {
							url,
							...(typeof hookConfig.content_type === "string" ? { content_type: hookConfig.content_type } : {}),
							...(typeof hookConfig.insecure_ssl === "string" || typeof hookConfig.insecure_ssl === "number"
								? { insecure_ssl: hookConfig.insecure_ssl }
								: {})
						},
						...(Array.isArray(hook.events) ? { events: hook.events.filter((e): e is string => typeof e === "string") } : {})
					});
					// A recreated hook stays INACTIVE whenever the snapshot hook had a secret:
					// firing it without the secret would drop deliveries (design §4c). The
					// activation is a manual.md step AFTER the secret is re-entered.
					const hadSecret = hasSecret(hook);
					if (hook.active === true && !hadSecret) {
						await this.pacer.acquire();
						await this.gh.updateWebhook(chain.oldName, created.id, { active: true });
					}
					applied.push(item);
					if (hadSecret)
						this.manualLine(
							context.scrubId ?? "",
							chain.oldName,
							`webhook ${item}: its secret is NOT restored and it stays INACTIVE — re-enter the secret by hand, then switch it on`
						);
				} catch (err) {
					recordFailure(item, err);
				}
			}
			return;
		}
		throw new ScrubRefusal(`settings_restore kind "${kind}" is not one this broker applies`, { scrub: context });
	}

	/** The one loop that writes a table entry's items: a slot before each write, and each failure with its item. */
	private async writeSetting(writes: Write[], applied: string[], recordFailure: (item: string, err: unknown) => void): Promise<void> {
		for (const write of writes) {
			if ("refused" in write) {
				recordFailure(write.item, { status: 0, message: write.refused });
				continue;
			}
			await this.pacer.acquire();
			try {
				await write.send(this.gh);
				applied.push(write.item);
			} catch (err) {
				recordFailure(write.item, err);
			}
		}
	}

	/** settings_restore `actions` (design §4c): turn Actions back on with the snapshot's
	 * permissions. An org policy that refuses them is recorded, the org-allowed setting is
	 * applied instead, and the refusal goes on manual.md. */
	/** settings_restore `actions` (design §4c): turn Actions back on with the snapshot's
	 * permissions, and NEVER widen. When the snapshot's setting cannot be applied (an org
	 * policy refuses it), Actions is left OFF — the quieted state — the failure is recorded
	 * as waivable and goes on manual.md; the org's own allowed_actions is never applied. */
	/** Applies the snapshot's Actions permissions. Returns TRUE only when the whole kind
	 * landed (the caller pushes "actions" to applied on that alone). Never widens: on a
	 * failure the quieted OFF state is restored, the failure is recorded (waivable like
	 * any 404/422/403), and manual.md says what Actions ACTUALLY ended up as. The org's
	 * allowed_actions is deliberately NOT read here. */
	private async restoreActions(chain: ChainRecord, failed: RestoreFailure[], scrubId: string): Promise<boolean> {
		const actions = isRecord(chain.snapshot?.kinds.actions) ? chain.snapshot.kinds.actions : {};
		const permissions = isRecord(actions.permissions) ? actions.permissions : {};
		const enabled = permissions.enabled === true;
		const allowed =
			permissions.allowed_actions === "all" || permissions.allowed_actions === "selected" || permissions.allowed_actions === "local_only"
				? permissions.allowed_actions
				: undefined;
		const shaPinning = permissions.sha_pinning_required === true;
		const body: { enabled: boolean; allowed_actions?: "all" | "selected" | "local_only"; sha_pinning_required?: boolean } = {
			enabled,
			...(allowed !== undefined ? { allowed_actions: allowed } : {}),
			...(shaPinning ? { sha_pinning_required: true } : {})
		};
		const retry = (): string => {
			const seen = {
				...chain,
				restoreFailures: { ...chain.restoreFailures, actions: [...(chain.restoreFailures.actions ?? []), ...failed] }
			};
			const agent = waiveRefusal(seen, "actions", "actions", "agent") === undefined;
			return `retry settings_restore actions or ${agent ? "waive it" : "have root waive it"}`;
		};
		const describe = () => `enabled ${enabled}${allowed ? `, ${allowed}` : ""}${shaPinning ? ", sha_pinning_required" : ""}`;
		try {
			await this.pacer.acquire();
			await this.gh.setActionsPermissions(chain.oldName, body);
		} catch (err) {
			// Never widen: Actions stays OFF (the quieted state), the failure is recorded so
			// the item can be retried — or waived — and manual.md matches reality.
			failed.push({ item: "actions", status: itemStatus(err) });
			this.manualLine(
				scrubId,
				chain.oldName,
				`the Actions permissions the snapshot held (${describe()}) could not be applied (${errMessage(err)}) — Actions stays OFF; ${retry()}`
			);
			return false;
		}
		try {
			await this.setSelectedActions(chain, actions.selected_actions);
			return true;
		} catch (err) {
			// The permissions PUT SUCCEEDED — Actions may now be ON with an incomplete
			// selection. Put Actions back OFF (the true, never-widening state) BEFORE
			// writing manual.md, so the manual line says what Actions actually ended up as.
			const undid = await this.switchActionsOff(chain, failed);
			failed.push({ item: "actions", status: itemStatus(err) });
			this.manualLine(
				scrubId,
				chain.oldName,
				`the snapshot's selected actions could not be applied (${errMessage(err)}) — ${undid ? "Actions was put back OFF" : "putting Actions back OFF FAILED; set them off by hand"}; ${retry()}`
			);
			return false;
		}
	}

	/** Switches Actions off again; a failure to is recorded as `actions:off`. */
	private async switchActionsOff(
		chain: ChainRecord,
		failed: RestoreFailure[],
		at = chain.oldName,
		still = () => true,
		logged = (send: () => Promise<void>): Promise<void> => send()
	): Promise<boolean> {
		const permissions = asRecord(asRecord(chain.snapshot?.kinds.actions)?.permissions);
		const pinned = permissions?.sha_pinning_required === true;
		try {
			await this.pacer.acquire();
			// Asked last, with nothing awaited before the write.
			if (!still()) return false;
			await logged(() => this.gh.setActionsPermissions(at, { enabled: false, ...(pinned ? { sha_pinning_required: true } : {}) }));
			return true;
		} catch (err) {
			failed.push({ item: "actions:off", status: itemStatus(err) });
			return false;
		}
	}

	/** The selected-actions list (design §4c, the `actions` kind): PUT to
	 * /repos/{owner}/{repo}/actions/permissions/selected-actions with the docs' body
	 * fields (github_owned_allowed / verified_allowed / patterns_allowed) from the
	 * snapshot's GET — a `selected` repo whose list is never PUT ends with an empty
	 * selection. */
	private async setSelectedActions(chain: ChainRecord, selected: unknown): Promise<void> {
		if (selected === undefined || selected === null) return;
		const selectedActions = isRecord(selected) ? selected : {};
		const selection: { github_owned_allowed?: boolean; verified_allowed?: boolean; patterns_allowed?: string[] } = {
			...(selectedActions.github_owned_allowed !== undefined
				? { github_owned_allowed: selectedActions.github_owned_allowed === true }
				: {}),
			...(selectedActions.verified_allowed !== undefined ? { verified_allowed: selectedActions.verified_allowed === true } : {}),
			...(Array.isArray(selectedActions.patterns_allowed)
				? { patterns_allowed: selectedActions.patterns_allowed.filter((p): p is string => typeof p === "string") }
				: {})
		};
		await this.pacer.acquire();
		await this.gh.setSelectedActions(chain.oldName, selection);
	}

	/** The router guard against other tools (design §4c, N2/M4): while any chain is
	 * unfinished, non-scrub WRITES touching a chain's name or holding are refused, an
	 * actions_run_trigger for a scrub.dispatch workflow is refused, forks from or into a
	 * chain's name are refused, and node-id writes are refused unless a GraphQL lookup
	 * resolves the node to a repo that is neither a chain's repo nor holding — an
	 * unresolvable node is refused too. Reads are unaffected. Returns the refusal message,
	 * or null to allow.
	 *
	 * Gap the design names explicitly (§4c): a write sent to a repo's PREVIOUS name is
	 * redirected by GitHub and isn't caught — the name is reserved as a whole precisely
	 * because the guard can't follow GitHub's redirects. Before the delete, the late-issue
	 * handling covers that (M2); after the delete, adoption refuses a recreated name. */
	async guardWrite(tool: string, args: Record<string, unknown>): Promise<string | null> {
		const state = this.store.read();
		if (!state.ok)
			// Fail closed: an unreadable store may be hiding an unfinished chain — the guard
			// refuses writes rather than silently lifting.
			return unusableState(state, "guard");
		const chains = Object.values(state.state.scrubs)
			.flatMap((s) => s.chains)
			.filter((c) => c.phase !== "finished" && c.phase !== "aborted");
		if (chains.length === 0) return null;
		const reserved = new Set(chains.map((c) => c.oldName.toLowerCase()));
		if (this.holdingRepoName) reserved.add(this.holdingRepoName.toLowerCase());
		const chainFor = (name: string): string | undefined => chains.find((c) => c.oldName.toLowerCase() === name)?.oldName;
		const refuse = (why: string): string => `scrub guard: ${why} (a scrub is running on this broker)`;
		const lower = (v: unknown): string | undefined => (typeof v === "string" && v.includes("/") ? v.toLowerCase() : undefined);
		// create_repository: the target name is reserved for the whole cycle. Without an
		// organization the repo lands in the CALLER's namespace (unresolvable from the args),
		// so the NAME is matched against the chains' names too.
		if (tool === "create_repository") {
			const owner = typeof args.organization === "string" ? args.organization.toLowerCase() : undefined;
			const name = typeof args.name === "string" ? args.name.toLowerCase() : undefined;
			if ((name && reserved.has(`${owner ?? "*"}/${name}`)) || (name && chains.some((c) => c.oldName.toLowerCase().split("/")[1] === name)))
				return refuse(
					`create_repository may not take the reserved name ${owner ? `${owner}/` : ""}${name} — it belongs to an unfinished scrub chain`
				);
			return null;
		}
		// fork_repository: the source is refused outright; the destination's NAME defaults to
		// the source's name, and its owner is the organization when given, else the CALLER's
		// namespace (unresolvable from the args) — so the name is matched against the chains'
		// names too, and the full name whenever the owner is known.
		if (tool === "fork_repository") {
			const source = lower(`${String(args.owner ?? "")}/${String(args.repo ?? "")}`);
			if (source && reserved.has(source)) return refuse(`fork_repository may not fork ${source} — it is an unfinished scrub chain's repo`);
			const sourceName = source?.split("/")[1];
			const destName = (typeof args.name === "string" && args.name ? args.name : sourceName)?.toLowerCase();
			const destOwner = typeof args.organization === "string" ? args.organization.toLowerCase() : undefined;
			if (destName && chains.some((c) => c.oldName.toLowerCase().split("/")[1] === destName))
				return refuse(
					`fork_repository may not create ${destOwner ? `${destOwner}/` : ""}${destName} — that name belongs to an unfinished scrub chain`
				);
			if (destOwner && destName && reserved.has(`${destOwner}/${destName}`))
				return refuse(`fork_repository may not create ${destOwner}/${destName} — that name belongs to an unfinished scrub chain`);
			return null;
		}
		// sub_issue_write: the numeric sub_issue_id is the CHILD issue's database id —
		// resolved against holding and the chain repos, and refused when it sits there
		// (design §4c: the guard covers writes addressed to the moved issues by any id).
		if (tool === "sub_issue_write" && typeof args.sub_issue_id === "number") {
			const childId = args.sub_issue_id;
			// The owner/repo NAME check runs FIRST, before any lookup: a write addressed at a
			// chain's repo or holding is refused on the name alone.
			const target = lower(`${String(args.owner ?? "")}/${String(args.repo ?? "")}`);
			if (target && reserved.has(target))
				return refuse(`sub_issue_write may not write to ${target} — the name belongs to an unfinished scrub chain`);
			if (childId === 0) return null;
			if (!this.github)
				return refuse("the scrub guard cannot resolve the sub-issue id (no GitHub seam) — the write is refused fail closed");
			const repos = [this.holdingRepoName, ...chains.map((c) => c.oldName)].filter((n): n is string => typeof n === "string");
			for (const repo of repos) {
				try {
					const ids = await this.github.listIssueDatabaseIds(repo);
					if (ids.includes(childId))
						return refuse(`sub_issue_write's child (${childId}) is an issue of ${repo} — the guard refuses the write`);
				} catch (err) {
					if (errStatus(err) === 404) {
						// The repo does not exist right now (between the delete and the create):
						// the lookup proves nothing about the child, and the name check above
						// already refused every chain/holding target — so this 404 refuses
						// nothing else (a whole-org refusal would block unrelated writes).
						continue;
					}
					return refuse(`the sub-issue id lookup failed — the write is refused (design #291 §4c)`);
				}
			}
			return null;
		}
		// actions_run_trigger: any workflow the scrub dispatches is the broker's to run. The
		// MCP takes the workflow file name OR a numeric id — a bare number can't be matched
		// against the config's names, so the TARGET REPO decides: a trigger aimed at any
		// scrub.dispatch entry's repo is refused outright.
		if (tool === "actions_run_trigger") {
			const workflow =
				typeof args.workflow_id === "string" ? args.workflow_id : typeof args.workflow === "string" ? args.workflow : undefined;
			if (workflow && this.dispatchEntries.some((e) => e.workflow === workflow || `${e.repo}/${e.workflow}` === workflow))
				return refuse(`actions_run_trigger may not run "${workflow}" — the scrub dispatches it (design #291 §4c)`);
			// A trigger aimed at a chain's repo or holding is a write to it too, and so is a
			// trigger at any dispatch entry's repo ("<session>" entries dispatch the chain's
			// own repo — a numeric workflow id can't be name-matched, so the repo decides).
			const target = lower(`${String(args.owner ?? "")}/${String(args.repo ?? "")}`);
			const entryRepos = new Set(
				this.dispatchEntries.flatMap((e) => (e.repo === "<session>" ? chains.map((c) => c.oldName.toLowerCase()) : [e.repo.toLowerCase()]))
			);
			if (target && (reserved.has(target) || entryRepos.has(target)))
				return refuse(`actions_run_trigger may not write to ${target} — the scrub dispatches there or it is an unfinished chain's repo`);
			return null;
		}
		// Node-id writes: resolve the node to a repo, refuse when it is a chain's repo or
		// holding, and refuse when the lookup cannot settle (fail closed).
		if (NODE_ID_TOOLS.has(tool)) {
			const nodeId = typeof args.commentId === "string" ? args.commentId : typeof args.threadId === "string" ? args.threadId : undefined;
			if (nodeId) {
				if (!this.github) return refuse("the scrub guard cannot resolve the node id (no GitHub seam) — the write is refused fail closed");
				try {
					const repoName = await this.github.repoNameOfNode(nodeId);
					if (!repoName) return refuse(`the node id could not be resolved to a repo — the write is refused (design #291 §4c)`);
					if (reserved.has(repoName)) {
						const name = chainFor(repoName);
						return refuse(
							`the write's node belongs to ${repoName}${name ? ` — the unfinished chain at ${name}` : " — the scrub's holding repo"}`
						);
					}
					return null; // resolves somewhere safe
				} catch {
					return refuse("the node id lookup failed — the write is refused (design #291 §4c)");
				}
			}
			// No node in the args (minimize_comment's REST form names owner/repo): the name
			// check below still applies.
		}
		// Every other WRITE names its repo in the args.
		{
			const owner = typeof args.owner === "string" ? args.owner.toLowerCase() : undefined;
			const repo = typeof args.repo === "string" ? args.repo.toLowerCase() : undefined;
			if (owner && repo && reserved.has(`${owner}/${repo}`)) {
				const name = chainFor(`${owner}/${repo}`);
				return refuse(
					`${tool} may not write to ${owner}/${repo}${name ? ` — the unfinished chain at ${name}` : " — the scrub's holding repo"}`
				);
			}
		}
		return null;
	}

	/** The caller's scrub sessions for otp_status (design §8): the same per-chain view
	 * session_status gives. */
	scrubSessionCounts(user: string): unknown {
		// An unreadable store must not break otp_status (design §8: otp_status survives an
		// unreadable OTP state the same way): the section is simply absent.
		if (!this.store.read().ok) return undefined;
		const state = this.mustRead();
		const now = this.effectiveNow(state);
		const chains = [];
		for (const scrub of Object.values(state.scrubs)) {
			for (const chain of scrub.chains) {
				if (chain.agent !== user) continue;
				const current = chain.sessions.at(-1);
				const live = current && sessionIsLive(chain, current, state, now) ? current : undefined;
				chains.push({
					scrubId: scrub.scrubId,
					repo: chain.oldName,
					phase: chain.phase,
					live: live !== undefined,
					expiry: live ? iso(sessionLiveUntil(chain, live, state)) : null,
					...chainOutcomes(chain)
				});
			}
		}
		return { liveSessions: chains.filter((c) => c.live).length, chains };
	}

	/** The onboarding run's conclusion, read live (design §4c, M5): only a BOUND run —
	 * one whose dispatch response returned a run id — can have one; unbound means the
	 * requirement can never be satisfied. */
	private async onboardingOk(chain: ChainRecord): Promise<boolean> {
		const run = chain.onboarding;
		if (!run?.bound || run.runId === null) return false;
		const [owner, repo] = run.repo.split("/");
		if (!owner || !repo) return false;
		const state = await this.gh.runState(owner, repo, run.runId);
		return state.conclusion === "success";
	}

	/** `restore_waive` (design §4c): waive one snapshot item's restore, per item, and only
	 * for an item whose restore this broker itself saw fail with a recorded 404 or 422.
	 * Listed in manual.md. Re-checks the chain's phase after the waive. */
	private async restoreWaive(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "restore_waive";
		const token = str(rawArgs.scrubToken);
		const kind = str(rawArgs.kind);
		const item = str(rawArgs.item);
		const reason = str(rawArgs.reason);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		if (!kind || !item || !reason) throw new ScrubRefusal('scrub restore_waive needs "kind", "item" and "reason"', { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("restore_waive", scope.chain, context);
		this.requireReadableSnapshot(scope.chain, context);
		const refuse = (why: string | undefined): void => {
			if (why !== undefined) throw new ScrubRefusal(why, { scrub: context });
		};
		refuse(waiveRefusal(scope.chain, kind, item, "agent"));
		if (kind === "actions") refuse(await actionsOnRefusal(scope.chain.oldName, () => this.gh.actionsEnabled(scope.chain.oldName)));
		let resultPhase: ChainPhase = scope.chain.phase;
		await this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was changed on GitHub by this call.");
			refuse(waiveRefusal(scope2.chain, kind, item, "agent"));
			const next = waived(scope2.chain, kind, item, reason, "agent");
			resultPhase = next.phase;
			this.manualLine(scope.scrub.scrubId, scope.chain.oldName, `the restore of ${kind} "${item}" was waived: ${reason}`);
			this.writeChain(state, scope2.scrub.scrubId, next);
		});
		return {
			result: { waived: { kind, item }, phase: resultPhase },
			audit: { ...context, target: `${scope.chain.oldName} ${kind}/${item}` }
		};
	}

	/** `secret_access` (design §4c): add the new repo id to the org Actions secrets, org
	 * Dependabot secrets and org variables whose selected-repos list held the old id at
	 * snapshot. Never touches values. A secret or variable that is gone (404) is recorded
	 * done and listed in manual.md. */
	private async secretAccess(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "secret_access";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("secret_access", scope.chain, context);
		if (scope.chain.newId === null) throw new ScrubRefusal("the chain has no new id — repo_create runs first", { scrub: context });
		const access = scope.chain.snapshot?.orgSecretAccess;
		if (!access) throw new ScrubRefusal("the snapshot has no org secret-access lists — nothing to re-grant", { scrub: context });
		const org = scope.chain.oldName.split("/")[0];
		if (!org) throw new ScrubRefusal("the chain's name is not owner/repo — the org cannot be read", { scrub: context });
		if (scope.chain.newId === null)
			throw new ScrubRefusal("the chain's new id is not known — the grants need the recreated repo's id", { scrub: context });
		const newId: number = scope.chain.newId;
		const done: Array<{ kind: string; name: string; gone: boolean }> = [];
		const failed: RestoreFailure[] = [];
		const settled = settledSecrets(scope.chain);
		const record = (state: ScrubState): void => {
			const scope2 = this.resolveSentScope(state, action, scope);
			const granted = done.map((d) => `${d.kind}:${d.name}`);
			const secretAccess = { at: iso(this.now()), done: [...(scope2.chain.secretAccess?.done ?? []), ...done] };
			const emit = (line: string): void => this.manualLine(scope.scrub.scrubId, scope.chain.oldName, line);
			this.recordRestoreResult(state, scope2, { secret_access: granted }, { secret_access: failed }, emit, { secretAccess });
		};
		const save = (did: string) => this.savingAnswer(did, record);
		const spentSession = await this.spendInAction(scope, caller, action, context, tokenHash, "secretAccess");
		try {
			const families: Array<{ list: string; kind: "actions-secret" | "dependabot-secret" | "org-variable"; names: string[] }> = [
				{ list: "actions/secrets", kind: "actions-secret", names: access.actions },
				{ list: "dependabot/secrets", kind: "dependabot-secret", names: access.dependabot },
				{ list: "actions/variables", kind: "org-variable", names: access.variables }
			];
			for (const family of families) {
				for (const name of family.names) {
					const item = `${family.kind}:${name}`;
					if (settled.has(item)) continue;
					await this.pacer.acquire();
					try {
						// The snapshot is the authority: the broker grants PER ITEM, on the
						// family's own per-repository route — never a whole-list PUT, never a
						// live-list read (the old id need not be on it any more).
						await this.gh.grantOrgSecretRepo(org, family.kind, name, newId);
						done.push({ kind: family.kind, name, gone: false });
					} catch (err) {
						if (errStatus(err) === 404) {
							done.push({ kind: family.kind, name, gone: true });
							this.manualLine(
								scope.scrub.scrubId,
								scope.chain.oldName,
								`the org ${family.kind} "${name}" is gone (404) — recorded done, nothing to re-grant`
							);
							continue;
						}
						if (!this.isRateLimit(err)) {
							const status = errStatus(err) ?? 0;
							failed.push({ item, status });
							// A refusal of this one grant leaves the rest to be tried; anything else stops the call.
							if (status >= 400 && status < 500) continue;
						}
						throw err;
					}
				}
			}
		} catch (err) {
			// Partial progress is recorded: the re-grants that landed stand.
			let unsaved = "";
			if (done.length > 0 || failed.length > 0) {
				unsaved = await this.savingAfter(
					(state) => {
						record(state);
						return "";
					},
					(why) => `; the re-grants so far could not be recorded (${why})`
				);
			}
			if (this.isRefundable(err)) {
				const refund = await this.refundBudget(scope, spentSession, "secretAccess");
				const kept = unsaved ? "" : "the re-grants so far are recorded, and ";
				throw new ScrubRefusal(`the secret access failed (${errMessage(err)}) — ${kept}${refund}${unsaved}`, {
					scrub: context
				});
			}
			if (unsaved) throw new ScrubRefusal(`the secret access failed (${errMessage(err)})${unsaved}`, { scrub: context });
			throw err;
		}
		const granted = done.filter((d) => !d.gone).length;
		await save(grantWords(scope.chain.oldName, granted, failed.length, done.length - granted));
		return {
			result: { granted: done.length, gone: done.filter((d) => d.gone).length, ...(failed.length ? { failed } : {}) },
			audit: { ...context, target: `${scope.chain.oldName} (id ${scope.chain.newId})` }
		};
	}

	/** `dispatch` (design §4c): one configured workflow entry. The repo, workflow, ref and
	 * input allowlist are the config's; the ref is the TARGET repo's default branch, never
	 * caller-supplied; the input naming the session repo must match it exactly. The run is
	 * bound ONLY by the run id the dispatch response returns — the docs' shape is a bare
	 * 204 (https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event),
	 * so a dispatch without an id is recorded unbound and can never satisfy finish. */
	private async dispatchAction(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "dispatch";
		const token = str(rawArgs.scrubToken);
		const entryName = str(rawArgs.entry);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		if (!entryName) throw new ScrubRefusal('scrub dispatch needs "entry" (the config.scrub.dispatch workflow)', { scrub: { action } });
		const inputs: Record<string, string> = {};
		for (const [name, value] of Object.entries(isRecord(rawArgs.inputs) ? rawArgs.inputs : {}))
			if (typeof value === "string") inputs[name] = value;
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		const entry = this.dispatchEntries.find((e) => e.workflow === entryName);
		if (!entry)
			throw new ScrubRefusal(
				`"entry" isn't in the config's dispatch list (it is not one of config.scrub.dispatch's workflows) — only configured entries can be dispatched`,
				{ scrub: context }
			);
		// The input naming the session repo must match it EXACTLY — checked first, so a
		// near-miss gets the straight answer rather than the allowlist's.
		if (entry.repoInput && inputs[entry.repoInput] !== undefined && inputs[entry.repoInput] !== scope.chain.oldName)
			throw new ScrubRefusal(`the input naming the session repo ("${entry.repoInput}") must match it exactly (${scope.chain.oldName})`, {
				scrub: context
			});
		// The inputs: only the allowlisted names, only allowlisted values; the repoInput is
		// forced to the session repo's name, exactly.
		const sent: Record<string, string> = {};
		for (const [name, value] of Object.entries(inputs)) {
			if (name === entry.repoInput) continue; // the session-repo input: exactness is checked above
			const allowed = Object.hasOwn(entry.inputs, name) ? entry.inputs[name] : undefined;
			if (!allowed)
				throw new ScrubRefusal(`one of the "inputs" given is not allowlisted for the "${entry.workflow}" dispatch`, { scrub: context });
			if (!allowed.includes(value))
				throw new ScrubRefusal(
					`input "${name}" has a value that is not one of the "${entry.workflow}" dispatch's allowed values (${allowed.join(", ")})`,
					{
						scrub: context
					}
				);
			sent[name] = value;
		}
		if (entry.repoInput) sent[entry.repoInput] = scope.chain.oldName;
		// Past its own phase the onboarding entry runs again only while no run of it has succeeded.
		const onboarded = dispatchLater(entry, scope.chain.phase)
			? await this.actionRead(
					context,
					() => this.onboardingOk(scope.chain),
					(err) => `the onboarding run could not be read (${err})`
				)
			: false;
		// Asked here and again before the dispatch is spent, as the phase can move while the reads run.
		const requireEntryPhase = (chain: ChainRecord, at: ScrubAudit, suffix = ""): void => {
			const why = dispatchRefusal(entry, chain.phase, onboarded);
			if (why !== undefined) throw new ScrubRefusal(`${why}${suffix}`, { scrub: at });
		};
		requireEntryPhase(scope.chain, context);
		this.requireCreateDone(scope, context);
		// The target repo: a "<session>" entry dispatches the session repo itself; a fixed
		// entry dispatches the org repo the config names.
		const targetRepo = entry.repo === "<session>" ? scope.chain.oldName : entry.repo;
		// The ref is the target repo's default branch, read live — never caller-supplied.
		const ref = await this.actionRead(
			context,
			() => this.gh.defaultBranch(targetRepo),
			(err) => `the target repo's default branch could not be read (${err})`
		);
		if (!ref) throw new ScrubRefusal(`the repo at ${targetRepo} has no default branch yet — the dispatch requires one`, { scrub: context });
		// The onboarding run runs the org's onboarding workflow against the SESSION repo —
		// which needs the session repo's OWN default branch set first (design §4c, Order
		// steps 6 and 9: default_branch before the onboarding dispatches).
		if (entry.repoInput && entry.repo !== "<session>") {
			const sessionBranch = await this.actionRead(
				context,
				() => this.gh.defaultBranch(scope.chain.oldName),
				(err) => `the session repo's default branch could not be read (${err})`
			);
			if (!sessionBranch)
				throw new ScrubRefusal(
					`the session repo has no default branch yet — push the rewritten refs and run settings_restore default_branch before the onboarding dispatch`,
					{ scrub: context }
				);
		}
		const [owner, repo] = targetRepo.split("/");
		if (!owner || !repo) throw new ScrubRefusal(`the dispatch target "${targetRepo}" is not an owner/repo name`, { scrub: context });
		// The budget is spent BEFORE the dispatch, under the usual refund rules: a retry
		// loop that never pays would hammer real org runs for free (each dispatch is a
		// genuine workflow run on the org's repo).
		const spentSession = await this.spendInAction(scope, caller, action, context, tokenHash, "dispatches", requireEntryPhase);
		await this.pacer.acquire();
		let runId: number | null;
		try {
			({ runId } = await this.gh.dispatchWorkflow(owner, repo, entry.workflow, ref, sent));
		} catch (err) {
			if (this.isRefundable(err)) {
				const refund = await this.refundBudget(scope, spentSession, "dispatches");
				throw new ScrubRefusal(`the dispatch failed (${errMessage(err)}) — nothing was dispatched, and ${refund}`, {
					scrub: context
				});
			}
			// Not refundable: the dispatch MAY have run — but its run id was never returned,
			// so it is recorded unbound and can never satisfy the onboarding requirement.
			throw err;
		}
		const bound = runId !== null;
		// The onboarding run: the org-onboarding dispatch with dry_run=false. A dry run
		// never counts (M5) — it is recorded in dispatches only.
		const isOnboarding = isOnboardingEntry(entry);
		// The onboarding run counts ONLY when dry_run was sent as an explicit "false" (M5):
		// a dry run never counts, and neither does an omitted input.
		const explicitFalse = sent.dry_run === "false";
		await this.savingAnswer(
			`the workflow ${entry.workflow} was dispatched on ${targetRepo}@${ref} (run ${runId ?? "id not returned"})`,
			(state) => {
				const scope2 = this.resolveSentScope(state, action, scope);
				const chain = scope2.chain;
				const dispatches = [
					...chain.dispatches,
					{ entry: entryName, workflow: entry.workflow, repo: targetRepo, ref, runId, bound, at: iso(this.now()) }
				];
				let onboarding = chain.onboarding;
				if (isOnboarding && explicitFalse)
					onboarding = { workflow: entry.workflow, repo: targetRepo, runId, bound, dispatchedAt: iso(this.now()) };
				this.writeChain(state, scope2.scrub.scrubId, { ...chain, dispatches, ...(onboarding !== chain.onboarding ? { onboarding } : {}) });
			},
			{ warn: `The workflow was started (run ${runId ?? "id not returned"}): don't send it again just for the record.` }
		);
		return {
			result: { entry: entryName, repo: targetRepo, ref, runId, bound, ...(isOnboarding && explicitFalse ? { onboarding: true } : {}) },
			audit: { ...context, target: `${targetRepo}@${ref} ${entry.workflow}` }
		};
	}

	/** `settings_diff` (design §4c, restored onward): compare the live settings with the
	 * snapshot — match or mismatch per kind, never values — and record the rulesets and
	 * branch protection that exist (onboarding applies the standard ones; a difference
	 * goes on manual.md). */
	private async settingsDiff(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "settings_diff";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("settings_diff", scope.chain, context);
		if (!scope.chain.snapshot) throw new ScrubRefusal("the chain has no snapshot to diff against", { scrub: context });
		// The snapshot read throws on a failed request — a live read that cannot be made
		// refuses the diff rather than reporting false matches. The LIGHT read: no issue walk
		// (the diff compares settings, not issues) and no org-secret walk (its lists are keyed
		// to the deleted old id — unreadable there, and not part of the compare).
		const liveRead = await this.gh.readSnapshot(scope.chain.oldName, scope.chain.oldId, { light: true });
		const snapshotKinds = scope.chain.snapshot.kinds;
		const liveKinds: Record<string, unknown> = { ...liveRead.kinds };
		const diff: Record<string, "match" | "mismatch"> = {};
		// A new repo gets GitHub's default labels, also those the old one had removed: named, not a difference.
		const wanted = new Set(asRecords(snapshotKinds.labels).map((l) => String(l.name).toLowerCase()));
		const added = asRecords(liveKinds.labels).filter((l) => l.default === true && !wanted.has(String(l.name).toLowerCase()));
		if (added.length > 0) liveKinds.labels = asRecords(liveKinds.labels).filter((l) => !added.includes(l));
		const extra = added.map((l) => String(l.name));
		// actions is compared too: the restore applied the snapshot's permissions.
		const found = differences(
			snapshotKinds,
			liveKinds,
			Object.keys(snapshotKinds).map((kind) => ({
				name: kind,
				of: (side: Record<string, unknown>) => side[kind],
				same: settingOf(kind)?.same ?? sameKind
			}))
		);
		const differing = new Set([...found.changed, ...found.unread.map((row) => row.name)]);
		for (const kind of Object.keys(snapshotKinds)) diff[kind] = differing.has(kind) ? "mismatch" : "match";
		// The rulesets and branch protection exist only after onboarding; whatever is
		// present goes on manual.md (the design: "any difference goes on manual.md").
		// The checked response-field reader (defined beside the diff below).
		const fieldOf = (v: unknown, key: string): unknown => (isRecord(v) ? v[key] : undefined);
		const rulesets = await this.gh.listRulesets(scope.chain.oldName);
		const branch = await this.gh.defaultBranch(scope.chain.oldName);
		const protection = branch ? await this.gh.branchProtection(scope.chain.oldName, branch) : null;
		const manual: string[] = [];
		const never = neverReadLine(scope.chain);
		if (never) manual.push(never);
		// What this version reads and doesn't write back: compared, and left to be done by hand.
		const { settings } = scope.chain.snapshot;
		const now = settings && (await this.gh.readSettings(scope.chain.oldName));
		const compared = settings && now && compareSettings(settings, now);
		const refs = refsLine(refNames(settings), refNames(now));
		if (extra.length > 0)
			manual.push(`GitHub added labels the old repo didn't have: ${extra.join(", ")}. Delete them if you don't want them.`);
		if (diff.environments === "mismatch") manual.push(...notSetBackLines(snapshotKinds.environments));
		if (rulesets.length > 0)
			manual.push(
				`${rulesets.length} ruleset(s) exist on the recreated repo (${rulesets.map((r) => String(fieldOf(r, "name") ?? "?")).join(", ")}) — compare with the org's standard`
			);
		if (protection === "unknown") manual.push(`the default branch (${branch})'s protection could not be read (403) — check it by hand`);
		else if (protection) manual.push(`the default branch (${branch}) has branch protection — compare with the org's standard`);
		await this.savingAnswer("", (state) => {
			const scope2 = this.resolveStartedScope(state, caller, action, scope, "The settings were read; nothing was changed on GitHub.");
			for (const line of manual) this.manualLine(scope.scrub.scrubId, scope.chain.oldName, line);
			const at = iso(this.now());
			const differs = [...Object.keys(diff).filter((kind) => diff[kind] === "mismatch"), ...(compared?.differs ?? [])];
			const settingsDiff = { at, differs, ...(compared ? { unread: compared.unread } : {}) };
			this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, settingsDiffAt: at, settingsDiff });
		});
		return {
			result: {
				...(refs ? { refs } : {}),
				...(never ? { neverRead: never } : {}),
				diff,
				settings: compared?.read ?? "Not compared: the version that took the snapshot didn't save the settings.",
				...(compared ? { hand: [...compared.differs, ...compared.unread] } : {}),
				rulesets: rulesets.length,
				branchProtection: protection !== null && protection !== "unknown",
				...(extra.length > 0 ? { extra: { labels: extra } } : {})
			},
			audit: { ...context, target: scope.chain.oldName }
		};
	}

	/** `finish` (design §4c): close the chain. Refused unless every moved-out node is
	 * transferred back or rebuilt, no placeholder remains, every restore item (except
	 * actions) is applied or waived, secret_access has run, and the onboarding run
	 * concluded success. → finished. */
	private async finishAction(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "finish";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		const openOnes = openNotices(scope.chain);
		if (openOnes.length > 0)
			throw new ScrubRefusal(
				`the notice(s) for pull request(s) ${openOnes.join(", ")} are still open — call placeholder_create with kind "pull" to close them`,
				{ scrub: context }
			);
		this.requirePhase("finish", scope.chain, context);
		// A look only: what has arrived is recorded, and what hasn't stays unsettled below.
		await this.look(action, scope, context);
		const { chain } = this.resolveSentScope(this.mustRead(), action, scope);
		const unresolved = Object.values(chain.movedOut).filter((m) => m.resolution !== "transferred-back" && m.resolution !== "rebuilt");
		if (unresolved.length > 0)
			throw new ScrubRefusal(
				`${unresolved.length} moved-out node(s) are not settled (${unresolved.map((m) => `#${m.originalNumber}:${m.resolution}`).join(", ")}) — finish needs every node transferred back or rebuilt: run issue_transfer_back (or issue_rebuild) for each`,
				{
					scrub: context
				}
			);
		if (chain.placeholders.length > 0)
			throw new ScrubRefusal(`${chain.placeholders.length} placeholder(s) remain — delete them first`, { scrub: context });
		// With a word list, every issue that is back has been searched where it is now (#536). A hit doesn't block.
		const search = standing(chain);
		// The findings may be from an earlier call, and the repo may have gone out of sight since.
		if (search) await this.requireNewIdentity(scope, action, context);
		if (search && search.notSearched.length > 0)
			throw new ScrubRefusal(
				`Not searched since they came back: ${search.notSearched.map((n) => issueName(chain, n)).join(", ")}. Call issue_search until all are searched, then finish`,
				{ scrub: context }
			);
		this.requireReadableSnapshot(chain, context);
		if (!restoreCompleteOf(chain))
			throw new ScrubRefusal("not every restore item is applied or waived — settings_restore and restore_waive first", { scrub: context });
		if (!chain.secretAccess) throw new ScrubRefusal("secret_access has not run", { scrub: context });
		// A PARTIAL run (a mid-loop failure recorded some re-grants) is not done: every
		// org secret/variable the snapshot held must appear in the record.
		const missing = unsettledAccess(chain);
		if (missing.length > 0)
			throw new ScrubRefusal(`secret_access has not re-granted ${missing.length} item(s) (${missing.join(", ")}) — run it again`, {
				scrub: context
			});
		if (!(await this.onboardingOk(chain)))
			throw new ScrubRefusal(
				chain.onboarding?.bound
					? "the onboarding run has not concluded success yet — check session_status"
					: "the onboarding dispatch is unbound (no run id returned) — dispatch it again",
				{ scrub: context }
			);
		// Branches and tags that are missing are said, never a stop: a scrub can leave some out on purpose. A read that
		// fails is said as such.
		const old = refNames(chain.snapshot?.settings);
		const now = old?.length
			? await this.gh.readRefs(chain.oldName).then(
					(answer) => refNames({ "code.refs": answer }),
					() => undefined
				)
			: undefined;
		const refs = refsLine(old, now);
		// Last of the checks, as it writes to GitHub.
		const locks = await this.payLocks(scope, { rebuilt: true });
		const owed = Object.keys(this.resolveSentScope(this.mustRead(), action, scope).chain.unlocked ?? {}).map(Number);
		if (owed.length > 0)
			throw new ScrubRefusal(
				`issue ${issueList(owed)} was unlocked for its move and is not locked again${locks.why ? ` (${locks.why})` : ""}. Run finish again, or have root waive it: sudo gh-broker scrub waive ${shellQuote(chain.oldName)} lock <number> --reason <text>`,
				{ scrub: context }
			);
		let archive: ReturnType<typeof archiveNotice>;
		let line = "";
		await this.savingAnswer("", (state) => {
			const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was changed on GitHub by this call.");
			// The sessions close with the chain (round-3 item 3): a finished chain frees its
			// share of the cap.
			const done = endChain(scope2.chain, "finished", state, this.now());
			archive = archiveNotice(done);
			const archived = archive ? ` ${archive.text}` : "";
			// manual.md has what wasn't read from the DELETE's own save.
			this.manualLine(scope.scrub.scrubId, chain.oldName, `${finishedLine(scope2.chain)}${archived}`);
			line = finishedLine(scope2.chain, notReadLine(chain.oldName, scope2.chain.unreadAtDelete));
			const notices = Object.values(chain.pulls ?? {}).filter((notice) => !notice.gone).length;
			if (notices > 0)
				this.manualLine(
					scope.scrub.scrubId,
					chain.oldName,
					`${notices} pull request number(s) hold a notice issue: the texts were not brought back, and the broker keeps no copy of them`
				);
			for (const back of search ? backLines(chain, search) : []) this.manualLine(scope.scrub.scrubId, chain.oldName, back);
			this.writeChain(state, scope2.scrub.scrubId, done);
		});
		return {
			result: {
				...(refs ? { refs } : {}),
				...(search ? { search: { hits: search.hits, unreadable: search.unreadable } } : {}),
				finished: chain.oldName,
				phase: "finished",
				settings: line,
				...(archive ? { archive: { until: archive.until } } : {}),
				...rootShown(chain),
				...(locks.relocked === undefined ? {} : { relocked: locks.relocked })
			},
			audit: { ...context, target: chain.oldName }
		};
	}

	/**
	 * `issue_search` (#536): take the word list if the call brings one, then read issues and save what each holds, for
	 * about a minute. It writes nothing on GitHub and spends nothing. The answer names issues and positions, never a word.
	 */
	private async issueSearch(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "issue_search";
		const sent = sentWords(rawArgs.words, rawArgs.reason);
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const scope = this.resolveActionScope(caller, action);
		const { scrubId } = scope.scrub;
		const context: ScrubAudit = { action, scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, hashToken(token), context);
		this.requirePhase(action, scope.chain, context);
		const refused = (why: string): ScrubRefusal => new ScrubRefusal(why, { scrub: context });
		if (typeof sent === "string") throw refused(sent);
		const current = (): ChainRecord =>
			this.resolveStartedScope(this.mustRead(), caller, action, scope, "Nothing was changed on GitHub by this call.").chain;
		let chain = await this.store.run(() => {
			const before = current();
			if (!sent) return before;
			const state = this.mustRead();
			const now = this.effectiveNow(state);
			try {
				takeWords(this.store, state, scrubId, before, sent, { now, cooldownUntilMs: now + this.limits.cooldownSeconds * 1000 });
			} catch (err) {
				throw refused(errMessage(err));
			}
			return current();
		});
		if (!chain.words) throw refused('no word list was sent yet: call issue_search with "words"');
		const ref = wordsInForce(chain);
		if (!ref)
			throw refused(
				"the list isn't approved yet, so nothing is searched with it (what was sent is saved): reserve a continuation and open it with session_open and a code, which approves the list, then call issue_search again"
			);
		const file = savedList(this.store.path, scrubId, chain);
		if (!file) throw refused("the saved word list of this repo is gone or damaged: send it again");
		if (file.words.length === 0) return { result: { text: "the word list is empty: there is nothing to search for" }, audit: context };

		// GitHub answers "not found" for everything in a repo the token can't see, which would be saved as findings.
		if (chain.newId !== null) await this.requireNewIdentity({ ...scope, chain }, action, context);

		const started = this.now();
		const unfound = await this.findLanded(scope, chain, ref.id, started + SEARCH_CALL_MS);
		chain = current();

		// The repo's own issues count while it is there, so that one that is new shows up as not searched.
		const list = async (): Promise<Listed[]> => {
			if (chain.phase !== "snapshotted" && chain.phase !== "moved-out") return [];
			const read = await readNow(() => this.gh.issueNodes(chain.oldName));
			if ("unread" in read)
				throw refused(
					`the issues of ${chain.oldName} couldn't be listed (${whyText(read.unread)}), so nothing can be said about which are searched. Call issue_search again.`
				);
			return read.read;
		};
		let listed = await list();
		const queue = toRead(chain, searchTargets(chain, listed));
		const words = { id: ref.id, words: file.words };
		const repoOf = (where: SearchIn): number | null =>
			where === "holding" ? this.holdingIdFor(action) : where === "new" ? chain.newId : chain.oldId;
		let paused: Paused | undefined;
		for (let at = 0; at < queue.length && !paused && (at === 0 || this.now() - started < SEARCH_CALL_MS); at += SEARCH_BATCH) {
			const batch = queue.slice(at, at + SEARCH_BATCH);
			const { issues, rate } = await this.gh.issueHistories(batch.map((target) => target.node));
			const now = this.effectiveNow(this.mustRead());
			const saved = await this.patchStartedChain(scope, (held) => {
				const search = { ...held.search };
				for (const target of batch) {
					const read = issues.get(target.node);
					const key = String(target.number);
					if (read) search[key] = entryAfter(search[key] ?? {}, target, read, { list: words, repo: repoOf(target.in), now });
				}
				return { ...held, search };
			});
			// The chain ended or was started over: the refusal below says so.
			if (!saved) break;
			const stopped = [...issues.values()].find((read) => read.is === "try again" && !read.smallest);
			if (stopped?.is === "try again") paused = { why: `The read stopped: ${stopped.why}.` };
			else if (rate && rate.remaining < rate.limit / 10)
				paused = { why: `GitHub's GraphQL points are nearly used up; they are back at ${rate.resetAt ?? "the next hour"}.`, later: true };
		}
		// What was read is saved, so a session that ran out meanwhile doesn't lose the answer.
		const last = this.startedChain(this.mustRead(), scope)?.chain;
		if (!last) throw refused(`the chain this call started on at ${chain.oldName} is no longer open`);
		// "All searched" is said only over a list read after the reads; otherwise the next call lists anyway.
		if (queue.length > 0 && !moreToRead(last, searchTargets(last, listed))) listed = await list();
		const why = [unfound, paused?.why].filter(Boolean).join(" ");
		const stop: Paused | undefined = why ? { ...paused, why } : undefined;
		return { result: searchReport(last, searchTargets(last, listed), stop), audit: context };
	}

	/**
	 * The issue a move back or a rebuild left at `number`, as GitHub shows it now. The number and the repo are the proof:
	 * `landedNumber` is written only once the issue has landed there, and GitHub gives a number out once. A moved issue's
	 * creation second is a further check; a rebuilt one is new and has a time of its own. `gone` is GitHub's clear answer
	 * that the issue isn't there, `failed` a read that says nothing about it (#536).
	 */
	private async lookUpLanded(
		chain: ChainRecord,
		record: ChainRecord["movedOut"][string],
		number: number
	): Promise<{ node: string } | { gone: string } | { failed: string }> {
		const second = isRebuilt(record) ? undefined : recordSecond(record);
		const read = await readNow(async () => {
			const at = await this.gh.issueNode(chain.oldName, number);
			if (at.repoId !== chain.newId) return { gone: "the issue isn't in the repo it should be in" };
			return second === undefined || secondOf(at.createdAt, "the creation time") === second
				? { node: at.nodeId }
				: { gone: "the issue at that number was created at another time" };
		});
		if (!("unread" in read)) return read.read;
		return read.unread.why === "missing" ? { gone: "GitHub shows no issue there" } : { failed: read.unread.why };
	}

	/**
	 * Every moved issue whose new node isn't on record is looked up by its number (#536). A node found is saved; where
	 * GitHub clearly has no such issue, that is saved as unreadable, and the next call looks again. Returns why any are
	 * left.
	 */
	private async findLanded(scope: StartScope, chain: ChainRecord, list: string, until: number): Promise<string | undefined> {
		const lost = Object.entries(chain.movedOut).flatMap(([key, record]) => {
			const number = record.landedNumber;
			if (number === undefined || key.startsWith("pending:") || record.resolution === "in-holding" || landedNodeOf(chain, record))
				return [];
			const known = resultFor(chain, { number: record.originalNumber, in: "new" }).unreadable;
			return [{ key, record, number, known }];
		});
		// Those nothing is known of yet go first, so that the others can't use up the time.
		lost.sort((a, b) => Number(Boolean(a.known)) - Number(Boolean(b.known)));
		let stopped = false;
		const failed: Array<{ original: number; why: string }> = [];
		for (const { key, record, number, known } of lost) {
			if (this.now() >= until) {
				stopped = !known;
				break;
			}
			const look = await this.lookUpLanded(chain, record, number);
			if ("failed" in look) {
				if (!known) failed.push({ original: record.originalNumber, why: look.failed });
				// Every further read would meet the same limit.
				if (look.failed === "limit") break;
				continue;
			}
			const original = String(record.originalNumber);
			const at = new Date(this.effectiveNow(this.mustRead())).toISOString();
			await this.patchStartedChain(scope, (held) => {
				if ("gone" in look) {
					const unreadable = { list, at, in: "new" as const, why: look.gone };
					return { ...held, search: { ...held.search, [original]: { ...held.search?.[original], unreadable } } };
				}
				return isRebuilt(record)
					? { ...held, rebuilt: { ...held.rebuilt, [original]: look.node } }
					: { ...held, movedOut: { ...held.movedOut, [key]: { ...record, landedNode: look.node } } };
			});
		}
		const why: string[] = [];
		if (failed.length > 0) {
			const names = failed.map((issue) => issueName(chain, issue.original)).join(", ");
			const whys = [...new Set(failed.map((issue) => issue.why))];
			const later = whys.includes("limit") ? " later" : "";
			why.push(`Looking up ${names} failed (${whys.join(", ")}). Call issue_search again${later}.`);
		}
		if (stopped) why.push("The lookup stopped after a minute. Call issue_search again.");
		return why.length > 0 ? why.join(" ") : undefined;
	}

	/** The snapshot's labels that the recreated repo lacks, created one paced call at a time. */
	// The created names accumulate into `applied` as they land, so a failure mid-walk
	// records what was created before it (the caller's catch reads the same array).
	private async restoreLabels(
		chain: ChainRecord,
		applied: string[],
		failed: RestoreFailure[],
		context: ScrubAudit,
		reads: RestoreReads
	): Promise<void> {
		const snapshotLabels = snapshotRows("labels", chain.snapshot?.kinds.labels);
		const listed = await this.listRead(chain, "labels", failed, () => reads.labels(chain.oldName));
		if (!listed) return;
		const have = new Map(listed.map((l) => [l.name.toLowerCase(), l]));
		for (const label of snapshotLabels) {
			const name = typeof label.name === "string" ? label.name : "";
			const color = typeof label.color === "string" ? label.color : undefined;
			const description = typeof label.description === "string" ? label.description : undefined;
			// A new repo carries GitHub's default labels: one with the snapshot's name can still differ.
			const live = have.get(name.toLowerCase());
			const want = labelForm(label);
			const got = live && labelForm({ ...live });
			// A colour only one side gives isn't compared, and that is said.
			const oneColour = (want.color === null) !== (got?.color === null);
			if (got && got.name === name && got.description === want.description && (oneColour || got.color === want.color)) {
				if (oneColour)
					this.manualLine(context.scrubId ?? "", chain.oldName, `label ${name}: its colour was not compared, check it by hand`);
				applied.push(name);
				continue;
			}
			await this.pacer.acquire();
			try {
				const look = color === undefined ? {} : { color };
				if (live) await this.gh.updateLabel(chain.oldName, live.name, { new_name: name, ...look, description: description ?? "" });
				else await this.gh.createLabel(chain.oldName, { name, ...look, ...(description === undefined ? {} : { description }) });
				applied.push(name);
			} catch (err) {
				// A create error is a RECORDED failure (finding: deadlocks), never a wedge —
				// but a rate-limit transport failure still aborts for the caller's refund.
				if (this.isRateLimit(err)) throw err;
				recordItemFailure(failed, name, err);
			}
		}
	}

	/** The snapshot's milestones that the recreated repo lacks, by title and due day. */
	private async restoreMilestones(chain: ChainRecord, applied: string[], failed: RestoreFailure[], reads: RestoreReads): Promise<void> {
		const snapshotMilestones = snapshotRows("milestones", chain.snapshot?.kinds.milestones);
		const listed = await this.listRead(chain, "milestones", failed, () => reads.milestones(chain.oldName));
		if (!listed) return;
		for (const milestone of snapshotMilestones) {
			const title = typeof milestone.title === "string" ? milestone.title : "";
			if (listed.some((m) => sameMilestone({ title, due_on: milestone.due_on }, m))) {
				// Already there: the item is satisfied — record it applied.
				applied.push(title);
				continue;
			}
			await this.pacer.acquire();
			try {
				await this.gh.createMilestone(chain.oldName, {
					title,
					...(milestone.state === "open" || milestone.state === "closed" ? { state: milestone.state } : {}),
					...(typeof milestone.due_on === "string" ? { due_on: milestone.due_on } : {}),
					...(typeof milestone.description === "string" ? { description: milestone.description } : {})
				});
				applied.push(title);
			} catch (err) {
				if (this.isRateLimit(err)) throw err;
				recordItemFailure(failed, title, err);
			}
		}
	}

	/**
	 * The number-consuming actions' spend (design #291 §4c, B3): under the mutex, re-check
	 * the phase, the entry and `nextNumber`, spend the budget, and CLAIM the expected
	 * number — an in-flight marker on the chain. The claim is cleared on the record or the
	 * refund; while a FRESH claim is held, a second number-consuming call is refused, so
	 * two parallel calls for one number cannot both call upstream. A STALE claim on the
	 * same number is taken over — the pre-check that ran before this section proved
	 * nothing landed on the number (otherwise it adopted or halted), so the dead holder
	 * provably wrote nothing and the walk must not wedge on it.
	 */
	private async claimInAction(
		scope: { scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord },
		caller: Caller,
		action: string,
		context: ScrubAudit,
		tokenHash: string,
		budget: string,
		expectedNumber: number,
		intent: "transfer-back" | "rebuild" | "placeholder" | "pull"
	): Promise<SessionRecord> {
		return this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was sent to GitHub by this call.");
			const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
			this.requireToken(scope2, tokenHash, sectionContext);
			this.requirePhase(
				intent === "rebuild" ? "issue_rebuild" : intent === "transfer-back" ? "issue_transfer_back" : "placeholder_create",
				scope2.chain,
				sectionContext
			);
			const held = scope2.chain.claim;
			if (held && !(claimStale(held, this.now()) && held.number === expectedNumber))
				throw new ScrubRefusal(
					`number ${held.number} is already claimed by a ${held.intent} call that is still running — one number-consuming call at a time; if the holder is gone for good, root clears it with "sudo gh-broker scrub resolve ${shellQuote(scope2.chain.oldName)} claim"`,
					{ scrub: sectionContext }
				);
			if (scope2.chain.nextNumber !== expectedNumber)
				throw new ScrubRefusal(`nextNumber moved to ${scope2.chain.nextNumber} while the checks ran — the walk went on without this call`, {
					scrub: sectionContext
				});
			const spentSession = this.spendBudget(scope2.session, budget, sectionContext);
			const sessions = scope2.chain.sessions.map((s) => (s === scope2.session ? spentSession : s));
			this.writeChain(state, scope2.scrub.scrubId, {
				...scope2.chain,
				sessions,
				claim: { number: expectedNumber, intent, at: iso(this.now()) }
			});
			return spentSession;
		});
	}

	/** Clear the claim (a short section): the number's outcome is recorded or refunded. */
	private releaseClaim(scope: { scrub: ScrubRecord; chain: ChainRecord }, caller: Caller, action: string): Promise<string> {
		return this.savingAfter(
			(state) => {
				const scope2 = this.resolveSentScope(state, action, scope);
				if (scope2.chain.claim) this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, claim: null });
				return "";
			},
			(why) => `; the chain's claim was not released (${why})`
		);
	}

	/** Spend one op of a session's budget for an action, returning the spent session
	 * record (a short section: check, decrement, durable write, under the mutex). */
	private async spendInAction(
		scope: { scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord },
		caller: Caller,
		action: ActionName,
		context: ScrubAudit,
		tokenHash: string,
		budget: string,
		// root's waive can move the phase while the call reads. dispatch brings its own check: its phase is its config entry's.
		phaseCheck = (chain: ChainRecord, at: ScrubAudit, suffix: string): void => this.requirePhase(action, chain, at, suffix),
		// The issue the action writes text into: what a search found in it no longer holds (#536).
		rewrites?: number
	): Promise<SessionRecord> {
		return this.store.run(() => {
			const state = this.mustRead();
			const scope2 = this.resolveStartedScope(state, caller, action, scope, "Nothing was sent to GitHub by this call.");
			const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
			this.requireToken(scope2, tokenHash, sectionContext);
			phaseCheck(scope2.chain, sectionContext, ". Nothing was sent to GitHub by this call.");
			const spentSession = this.spendBudget(scope2.session, budget, sectionContext);
			const sessions = scope2.chain.sessions.map((s) => (s === scope2.session ? spentSession : s));
			// A comparison from before a restore says nothing once one begins, also if the broker stops in it.
			const stale = action === "settings_restore" && scope2.chain.settingsDiff ? { settingsDiff: null } : {};
			this.writeChain(state, scope2.scrub.scrubId, { ...withoutSearch(scope2.chain, rewrites), ...stale, sessions });
			return spentSession;
		});
	}

	/** The marker's authenticator (round-2 review item 4): HMAC-SHA256 keyed by the
	 * chain's nonce over the marker's fields, truncated to 128 bits. The nonce itself
	 * never appears in any issue or comment body, so a reader of the repo cannot mint a
	 * marker for another number, kind or comment — a copied marker fails the compare. */
	private markerAuth(kind: string, chain: ChainRecord, originalNumber: number, seq?: number): string {
		return createHmac("sha256", chain.nonce)
			.update(`${kind}|${chain.oldName}|${originalNumber}${seq !== undefined ? `|${seq}` : ""}`)
			.digest("hex")
			.slice(0, 32);
	}

	/** The walk's marker format (design #291 §4c, Number-consuming actions):
	 * `<!-- repo-scrub <kind> <chain> <original number> <authenticator> -->`. */
	private marker(kind: "rebuild" | "placeholder" | "pull", chain: ChainRecord, originalNumber: number): string {
		return `<!-- repo-scrub ${kind} ${chain.oldName} ${originalNumber} ${this.markerAuth(kind, chain, originalNumber)} -->`;
	}

	/** The comment marker: `<!-- repo-scrub comment <chain> <n> <original comment id>
	 * <authenticator> -->` — the authenticator covers the comment id, so comment 12 never
	 * adopts the marker of comment 123 (the numbers share a prefix). */
	private commentMarker(chain: ChainRecord, original: number, sourceComment: number): string {
		return `<!-- repo-scrub comment ${chain.oldName} ${original} ${sourceComment} ${this.markerAuth("comment", chain, original, sourceComment)} -->`;
	}

	/** Whether a body carries THIS chain's marker of the kind, original number and (for
	 * comments) the comment id. The authenticator is compared in constant time; a body
	 * that merely contains a similar marker (another number, kind or comment) fails. */
	private hasMarker(
		body: string | null,
		kind: "rebuild" | "placeholder" | "pull" | "comment",
		chain: ChainRecord,
		originalNumber: number,
		seq?: number
	): boolean {
		if (body === null) return false;
		// The marker's tail is the fixed-length hex authenticator; the prefix is bounded
		// by the chain's own name, so the match is exact, never a prefix of a longer number.
		// A comment's marker carries the source comment's id between the original number
		// and the authenticator (design #291 §4c) — without it the comment dedup below
		// never matched and every retry posted a duplicate.
		const seqPart = seq !== undefined ? ` ${seq}` : "";
		const match = body.match(
			new RegExp(
				`repo-scrub ${kind} ${chain.oldName.replace(/[/\\^$*+?.()|[\]{}]/g, "\\$&")} ${originalNumber}${seqPart} ([0-9a-f]{32}) -->`
			)
		);
		const actual = match?.[1];
		if (!actual) return false;
		const expected = Buffer.from(this.markerAuth(kind, chain, originalNumber, seq), "hex");
		return timingSafeEqual(expected, Buffer.from(actual, "hex"));
	}

	/**
	 * Halt the chain durably (a short section) and refuse, naming the resume recovery.
	 * The halt record carries what `resume --accept-shift` applies (design #291 §4c).
	 */
	private async haltChain(
		scope: { scrub: ScrubRecord; chain: ChainRecord },
		caller: Caller,
		action: string,
		context: ScrubAudit,
		tokenHash: string,
		halt: HaltRecord,
		why: string
	): Promise<never> {
		await this.savingAnswer(why, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			const sectionContext: ScrubAudit = { ...context, scrubId: scope2.scrub.scrubId };
			this.requireToken(scope2, tokenHash, sectionContext);
			this.writeChain(state, scope2.scrub.scrubId, { ...this.applyHalt(scope2.chain, halt), claim: null });
		});
		throw new ScrubRefusal(haltedWords(why, scope.chain.oldName, halt.kind), {
			scrub: context
		});
	}

	/** Before a cleaned copy or a placeholder takes a number: a move back that is open is only looked up. The open move
	 * takes the original to that very number, so finishing it here would do what the rebuild is meant to avoid. */
	private async lookBeforeCreate(action: string, scope: { scrub: ScrubRecord; chain: ChainRecord }, context: ScrubAudit): Promise<void> {
		const settled = await this.look(action, scope, context, (move) => move.to === "back");
		if (settled.is === "none") return;
		const { chain } = this.resolveSentScope(this.mustRead(), action, scope);
		if (settled.is === "open") {
			if ("error" in settled.outcome && settled.outcome.error instanceof ScrubRefusal) throw settled.outcome.error;
			throw new ScrubRefusal(moveBeforeCreate(chain, settled.move), { scrub: context });
		}
		const arrived = settled.arrivals.flatMap((a) => a.keys.flatMap((k) => chain.movedOut[k]?.originalNumber ?? []));
		throw new ScrubRefusal(
			`${arrived.map((n) => `issue #${n}`).join(", ")} had already arrived in ${chain.oldName} and is recorded as transferred back. Nothing was created.`,
			{ scrub: context }
		);
	}

	/**
	 * The number-consuming pre-check (design #291 §4c, B3): GET issue `nextNumber` in the
	 * session repo. Absent: proceed. Present and ours — the expected transfer node, or an
	 * issue carrying this chain's marker of the pending kind for this number, created
	 * after the create attempt — adopt it and advance `nextNumber` without calling again.
	 * Present and not ours, or a 410 (a deleted issue still holds its number): halt.
	 * Returns whether the pending action already landed (the caller records it and
	 * returns, never calling upstream again).
	 */
	/** The create gate (design §4c): nothing walks or restores while the create is
	 * UNCONFIRMED — the quieting may still be failing, and writing against a repo the
	 * broker has not finished adopting would build on sand. */
	private requireCreateDone(scope: { chain: ChainRecord }, context: ScrubAudit): number {
		if (scope.chain.newId === null) throw new ScrubRefusal("the chain has no new id — repo_create runs first", { scrub: context });
		if (!scope.chain.create.confirmed)
			throw new ScrubRefusal(
				`the create is not confirmed yet — repo_create's quieting has not finished; retry repo_create (it adopts the recorded repo and re-runs the quieting)`,
				{ scrub: context }
			);
		return scope.chain.newId;
	}

	private async preCheckNumber(
		scope: { scrub: ScrubRecord; chain: ChainRecord },
		caller: Caller,
		action: string,
		context: ScrubAudit,
		tokenHash: string,
		intent: "transfer-back" | "rebuild" | "placeholder" | "pull",
		expectedNumber: number,
		expectedNode: string | undefined,
		// The issue's own move back is open: its claim is this call's own to go on with.
		open = false
		// The issue at the number when it is ours.
	): Promise<false | { nodeId: string }> {
		const chain = scope.chain;
		// The claim guard (design §4c, B3): while a FRESH claim holds this number, another
		// in-flight call owns its outcome — this pre-check must not adopt it (the holder's
		// record may still be in flight) and must never HALT it as foreign (its write may
		// land a moment later). A stale claim's holder is dead: the checks below run, and
		// whatever they prove (nothing landed → the claim is taken over; something landed →
		// adopt or halt as usual) settles the number honestly.
		const held = chain.claim;
		if (!open && held && held.number === expectedNumber && !claimStale(held, this.now()))
			throw new ScrubRefusal(
				`number ${expectedNumber} is claimed by an in-flight ${held.intent} call — its outcome is not settled yet; retry once it finishes, or root clears it with "sudo gh-broker scrub resolve ${shellQuote(chain.oldName)} claim"`,
				{ scrub: context }
			);
		const at = await this.gh.issueAt(chain.oldName, expectedNumber);
		if (at === undefined) return false; // the number is free: proceed
		const attempted = chain.create.attempted ? Date.parse(chain.create.attempted) - 120_000 : Number.NEGATIVE_INFINITY;
		if (at.gone) {
			return this.haltChain(
				scope,
				caller,
				action,
				context,
				tokenHash,
				{
					at: iso(this.now()),
					reason: `a deleted issue still holds number ${expectedNumber} in ${chain.oldName} (410)`,
					kind: "gone",
					expected: expectedNumber,
					intent
				},
				`number ${expectedNumber} is held by a deleted issue (410)`
			);
		}
		const original = expectedNumber - chain.offset;
		// The transfer landed: adopt.
		if (intent === "transfer-back" && expectedNode !== undefined)
			if (at.nodeId === expectedNode || (await this.cameBackAs(action, scope, expectedNode, at.nodeId, context))) return at;
		if (intent !== "transfer-back") {
			// The adoption (design §4c, B3): the marker authenticates the content, never the
			// issuer — a repo-writer squatter can paste a copied marker into their own issue
			// at the number. So the issue must carry this chain's marker AND be CREATED BY
			// THE SCRUB PAT after the create attempt. An unknown author, or an unresolved
			// scrub login, never adopts — fail closed.
			const ids = this.repoIds();
			if (
				this.hasMarker(at.body, intent, chain, original) &&
				Date.parse(at.createdAt) >= attempted &&
				ids !== undefined &&
				at.author === ids.scrubLogin
			)
				return at; // our issue is already there: adopt
		}
		return this.haltChain(
			scope,
			caller,
			action,
			context,
			tokenHash,
			{
				at: iso(this.now()),
				reason: `issue #${expectedNumber} in ${chain.oldName} is not this chain's ${intent} (node ${at.nodeId})`,
				kind: "foreign",
				expected: expectedNumber,
				nodeId: at.nodeId,
				intent
			},
			`issue #${expectedNumber} in the recreated repo is not ours (a foreign issue took the number)`
		);
	}

	/** Whether `nodeId` in the recreated repo is the issue of the record `source` under a new id: a transfer back that
	 * landed without an answer (#397). No is a complete lookup that says so. One that can't be completed refuses and
	 * records nothing, so the next call looks again. Once the issue is shown to be from holding but which record is its
	 * can't be told, the refusal names root's way on: a halt would have root accept our own issue as a foreign one. */
	private async cameBackAs(
		action: string,
		scope: { scrub: ScrubRecord; chain: ChainRecord },
		source: string,
		nodeId: string,
		context: ScrubAudit
	): Promise<boolean> {
		const { chain } = scope;
		const createdAt = chain.movedOut[source]?.createdAt;
		if (createdAt === undefined || recordSecond({ createdAt }) === undefined || chain.newId === null) return false;
		const refuse = (message: string): ScrubRefusal => new ScrubRefusal(message, { scrub: context });
		try {
			const holdingId = this.holdingIdFor("the lookup");
			// While the old id still leads to another issue than this one, ours is there.
			const still = await this.gh.issueNodeById(source);
			if (still && still.nodeId !== nodeId) return false;
			const ctx = { ...this.lookContext(scope, action, undefined, chain), holdingId: () => holdingId };
			const back = await sentBack(ctx, createdAt, source, nodeId);
			if (back.is === "unclear") throw refuse(back.why);
			return back.is === "ours";
		} catch (err) {
			if (err instanceof ScrubRefusal) throw err;
			throw refuse(
				`whether the issue at this number is this chain's couldn't be read (${escapeText(errMessage(err))}): run it again. Nothing was recorded`
			);
		}
	}

	/** B1 after the create: the live repo must be the chain's recorded new id. Returns what was read. */
	private async requireNewIdentity(
		scope: { scrub: ScrubRecord; chain: ChainRecord },
		action: string,
		context: ScrubAudit
	): Promise<RepoIdentity> {
		this.requireCreateDone(scope, context);
		const live = await this.actionRead(
			context,
			() => this.gh.identity(scope.chain.oldName),
			(err) => `the repo could not be read (${err})`
		);
		if (!live || !isRecreated(scope.chain, live))
			throw new ScrubRefusal(notRecreated(scope.chain), {
				scrub: context
			});
		return live;
	}

	/**
	 * `issue_transfer_back` (design #291 §4c): transfer one in-holding issue of this chain
	 * back to the recreated repo. The original number plus the accepted offset must equal
	 * `nextNumber`; the pre-check adopts a transfer that already landed; the node must
	 * live on holding (N1); the landed number must equal `nextNumber` (N6) — anything else
	 * halts the chain for root's `--accept-shift`.
	 */
	private async issueTransferBack(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "issue_transfer_back";
		const token = str(rawArgs.scrubToken);
		const original = typeof rawArgs.originalNumber === "number" ? rawArgs.originalNumber : Number(rawArgs.originalNumber);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		if (typeof original !== "number" || !Number.isInteger(original) || original <= 0)
			throw new ScrubRefusal("scrub issue_transfer_back needs an integer originalNumber", { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("issue_transfer_back", scope.chain, context);
		this.requireCreateDone(scope, context);
		// Only an IN-HOLDING entry qualifies (N1: a number is transferred back or rebuilt,
		// never both — a rebuilt-pending node is holding_delete's, not a transfer's).
		const entry = Object.entries(scope.chain.movedOut).find(([, m]) => m.originalNumber === original && m.resolution === "in-holding");
		if (!entry) throw new ScrubRefusal(this.notInHolding(scope.chain, original, "originalNumber"), { scrub: context });
		const sourceNodeId = entry[0];
		if (original + scope.chain.offset !== scope.chain.nextNumber)
			throw new ScrubRefusal(
				`issue #${original} is not next in the walk: nextNumber is ${scope.chain.nextNumber} (offset ${scope.chain.offset}) — the walk goes in number order`,
				{ scrub: context }
			);
		const repo = await this.requireNewIdentity(scope, action, context);
		const open = openMoves(scope.chain, this.now()).find((m) => m.key === sourceNodeId);
		const move: OpenMove = open ?? { key: sourceNodeId, nodeId: sourceNodeId, record: entry[1], to: "back", at: undefined };
		const look = (): Promise<Seen> => lookAt(this.lookContext(scope, action), move);
		// The pre-check of the number. It reads, adopts or halts: an adoption charges nothing and a halt spends nothing.
		const taken = (): Promise<false | { nodeId: string }> =>
			this.preCheckNumber(
				scope,
				caller,
				action,
				context,
				tokenHash,
				"transfer-back",
				scope.chain.nextNumber,
				sourceNodeId,
				open !== undefined
			);
		// An open move is looked up first, by every means a look has: the issue can have a new id by now. Its number
		// is read only while the look still finds it in holding, and if it holds this issue after all, the look is retaken.
		let seen = open && (await look());
		if (seen && seen.is === "there" && (await taken())) seen = await look();
		const there = !open && (await taken());
		if (there) {
			const landed = scope.chain.nextNumber;
			let phase: ChainPhase = "created";
			await this.store.run(() => {
				const state = this.mustRead();
				const scope2 = this.resolveStartedScope(
					state,
					caller,
					action,
					scope,
					"The issue had already landed on GitHub; a later call adopts it."
				);
				const arrival: Arrival = { to: "back", keys: [sourceNodeId], nodes: [{ nodeId: there.nodeId, number: landed }] };
				phase = this.writeArrival(state, scope2, arrival, { record: entry[1], note: " (adopted from an earlier transfer)" }).chain.phase;
			});
			return { result: { transferred: original, landed, adopted: true, phase }, audit: context };
		}
		// A move that is out has passed these checks and had its op spent; the look says where the issue is now.
		let spentSession = scope.session;
		// A move that is out and still in holding is sent again, so an approved switch comes first for it too.
		if (!open || (seen?.is === "there" && scope.chain.private?.approved !== undefined)) {
			const name = scope.chain.oldName;
			const found = await repoPrivacy(scope.chain, async () => repo);
			const { privacy, why: unswitched, stuck } = await this.privateForReturn(scope, action, context, found);
			refuseUnlessPrivate(privacy, name, action, unswitched && !stuck ? "" : privateAgain(name, action), context, unswitched);
		}
		if (!open) {
			// The node must live on holding (N1) — a node that moved elsewhere is refused.
			const node = await this.actionRead(
				context,
				() => this.gh.issueNodeById(sourceNodeId),
				(err) => `the issue's node could not be read (${err})`
			);
			const holdingDatabaseId = this.repoIds()?.holdingId;
			if (holdingDatabaseId === undefined)
				throw new ScrubRefusal("the holding repo's id is not resolved — refusing fail closed", { scrub: context });
			if (node && node.repoDatabaseId !== holdingDatabaseId)
				throw new ScrubRefusal(`issue #${original} (node ${sourceNodeId}) is not on holding (its repo is id ${node.repoDatabaseId})`, {
					scrub: context
				});
			const make = "Run settings_restore for labels and milestones, or create or change it there by hand";
			const why = node ? await this.marksWhy(sourceNodeId, scope.chain.oldName, original, make) : undefined;
			if (why) throw new ScrubRefusal(`${why}. Nothing was spent.`, { scrub: context });
			await this.archiveBeforeMoveBack(scope, sourceNodeId, original, context);
			spentSession = await this.claimInAction(
				scope,
				caller,
				action,
				context,
				tokenHash,
				"transfersBack",
				scope.chain.nextNumber,
				"transfer-back"
			);
		}
		const request = this.moveRequest(scope, action, context, move);
		const outcome = await confirmMove({
			open: open !== undefined,
			seen,
			request,
			look,
			...this.moveRules(caller, action, scope)
		});
		const unsent = this.heldUnsent(outcome);
		if (unsent)
			throw await this.neverSent(scope, `the transfer back of #${original}`, unsent.error, context, async (halted, replaced) => {
				const unmarked = await this.unmarkTransfer(scope, sourceNodeId, request.previous());
				// A chain that was replaced has lost the claim already.
				const claim = replaced ? "" : await this.releaseClaim(scope, caller, action);
				const refund = halted ? STAYS_COUNTED : await this.refundBudget(scope, spentSession, "transfersBack", undefined, replaced);
				return `${refund}${claim}${unmarked}`;
			});
		if (outcome.is === "refused" || outcome.is === "unsent") {
			// Nothing is out: the entry and the claim go.
			const unmarked = await this.unmarkTransfer(scope, sourceNodeId, request.previous());
			const claim = await this.releaseClaim(scope, caller, action);
			if (!this.isRefundable(outcome.error)) throw withUnsaved(outcome.error, `${claim}${unmarked}`);
			const refund = await this.refundBudget(scope, spentSession, "transfersBack");
			throw new ScrubRefusal(
				`the transfer back of #${original} failed (${errMessage(outcome.error)}) — nothing was written, and ${refund}${claim}${request.stopped() === undefined ? "" : `.${request.stopped()}`}${unmarked}`,
				{ scrub: context }
			);
		}
		if (outcome.is !== "answered" && outcome.is !== "seen") throw this.openRefusal(scope, action, context, move, outcome);
		const arrived = outcome.is === "answered" ? outcome.answer : outcome.arrival.nodes[0];
		const landed = arrived?.number ?? 0;
		const landedNode = arrived?.nodeId;
		// The crash point: the number-consuming call answered, the moved-out record and the
		// nextNumber write have not run.
		await crashPoint("number-consumed");
		if (landed !== scope.chain.nextNumber) {
			await this.haltChain(
				scope,
				caller,
				action,
				context,
				tokenHash,
				{
					at: iso(this.now()),
					reason: `the transfer back of #${original} landed on #${landed}, not #${scope.chain.nextNumber}`,
					kind: "shift",
					intent: "transfer-back",
					expected: scope.chain.nextNumber,
					landed,
					nodeId: sourceNodeId,
					...landedAs(landedNode),
					originalNumber: original
				},
				`issue #${original} landed on #${landed}, not the expected #${scope.chain.nextNumber}`
			);
		}
		let writtenPhase: ChainPhase = scope.chain.phase;
		await this.savingAnswer(transferredBack(original, landed), (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			const arrival: Arrival = {
				to: "back",
				keys: [sourceNodeId],
				nodes: [{ number: landed, ...(landedNode === undefined ? {} : { nodeId: landedNode }) }]
			};
			writtenPhase = this.writeArrival(state, scope2, arrival, { record: entry[1] }).chain.phase;
		});
		// Found by this call's first look: an earlier request landed it.
		const adopted = seen?.is === "arrived" ? { adopted: true } : {};
		return this.andLock(scope, { result: { transferred: original, landed, ...adopted, phase: writtenPhase }, audit: context });
	}

	/**
	 * `issue_rebuild` (design #291 §4c): recreate one issue as a NEW issue in the
	 * recreated repo — for issues with leaks that must never be transferred back. The
	 * original number plus the offset must equal `nextNumber`; the body carries the
	 * broker's hidden marker (kind, chain, original number, nonce); the landed number is
	 * checked (N6) and the original is marked rebuilt-pending. A number is transferred
	 * back or rebuilt, never both (N1).
	 */
	private async issueRebuild(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "issue_rebuild";
		const token = str(rawArgs.scrubToken);
		const original = typeof rawArgs.original_number === "number" ? rawArgs.original_number : Number(rawArgs.original_number);
		const title = typeof rawArgs.title === "string" ? rawArgs.title : undefined;
		const body = typeof rawArgs.body === "string" ? rawArgs.body : undefined;
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		if (typeof original !== "number" || !Number.isInteger(original) || original <= 0 || title === undefined || body === undefined)
			throw new ScrubRefusal('scrub issue_rebuild needs integer "original_number" and non-empty "title" and "body"', { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("issue_rebuild", scope.chain, context);
		this.requireCreateDone(scope, context);
		const entry = Object.entries(scope.chain.movedOut).find(([, m]) => m.originalNumber === original && m.resolution === "in-holding");
		if (!entry) throw new ScrubRefusal(this.notInHolding(scope.chain, original, "original_number"), { scrub: context });
		if (original + scope.chain.offset !== scope.chain.nextNumber)
			throw new ScrubRefusal(
				`issue #${original} is not next in the walk: nextNumber is ${scope.chain.nextNumber} (offset ${scope.chain.offset}) — the walk goes in number order`,
				{ scrub: context }
			);
		await this.requireNewIdentity(scope, action, context);
		// B3 first: the pre-check reads, adopts or halts — an adoption charges nothing (the
		// uncertain attempt that landed it already paid) and a halt spends nothing.
		await this.lookBeforeCreate(action, scope, context);
		const there = await this.preCheckNumber(scope, caller, action, context, tokenHash, "rebuild", scope.chain.nextNumber, undefined);
		if (there) {
			const landed = scope.chain.nextNumber;
			const { nodeId } = there;
			let phase: ChainPhase = "created";
			await this.store.run(() => {
				const state = this.mustRead();
				const scope2 = this.resolveStartedScope(
					state,
					caller,
					action,
					scope,
					"The issue had already landed on GitHub; a later call adopts it."
				);
				// The ORIGINAL node (in holding) is marked rebuilt-pending; the rebuilt issue's
				// node id lands in the rebuilt map (N1: a number is rebuilt, never both).
				const movedOut = {
					...scope2.chain.movedOut,
					[entry[0]]: { ...entry[1], resolution: "rebuilt-pending" as const, landedNumber: landed }
				};
				phase = advance({ ...scope2.chain, movedOut, nextNumber: landed + 1, claim: null }).phase;
				this.manualLine(
					scope.scrub.scrubId,
					scope.chain.oldName,
					`issue #${original} rebuilt as #${landed} (adopted from an earlier rebuild)`
				);
				this.writeChain(state, scope2.scrub.scrubId, {
					...scope2.chain,
					movedOut,
					rebuilt: { ...scope2.chain.rebuilt, [String(original)]: nodeId },
					nextNumber: landed + 1,
					phase,
					claim: null
				});
			});
			return { result: { rebuilt: original, landed, adopted: true, phase }, audit: context };
		}
		const spentSession = await this.claimInAction(scope, caller, action, context, tokenHash, "rebuilds", scope.chain.nextNumber, "rebuild");
		await this.pacer.acquire();
		let landed: number;
		let nodeId: string;
		try {
			const created = await this.gh.createIssue(scope.chain.oldName, title, `${body}\n\n${this.marker("rebuild", scope.chain, original)}`);
			landed = created.number;
			nodeId = created.nodeId;
		} catch (err) {
			if (this.isRefundable(err)) {
				const claim = await this.releaseClaim(scope, caller, action);
				const refund = await this.refundBudget(scope, spentSession, "rebuilds");
				throw new ScrubRefusal(`the rebuild of #${original} failed (${errMessage(err)}) — nothing was written, and ${refund}${claim}`, {
					scrub: context
				});
			}
			throw err; // the rebuild MAY have landed: the pre-check adopts it next call
		}
		// The crash point: the number-consuming call answered, the moved-out record and the
		// nextNumber write have not run.
		await crashPoint("number-consumed");
		if (landed !== scope.chain.nextNumber) {
			await this.haltChain(
				scope,
				caller,
				action,
				context,
				tokenHash,
				{
					at: iso(this.now()),
					reason: `the rebuild of #${original} landed on #${landed}, not #${scope.chain.nextNumber}`,
					kind: "shift",
					intent: "rebuild",
					expected: scope.chain.nextNumber,
					landed,
					nodeId,
					originalNumber: original
				},
				`the rebuild of #${original} landed on #${landed}, not the expected #${scope.chain.nextNumber}`
			);
		}
		let writtenPhase: ChainPhase = scope.chain.phase;
		await this.savingAnswer(`issue #${original} was rebuilt as #${landed}`, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			const nextNumber = landed + 1;
			// The ORIGINAL node (in holding) is marked rebuilt-pending; the rebuilt issue's
			// node id lands in the rebuilt map (N1: a number is rebuilt, never both).
			const movedOut = {
				...scope2.chain.movedOut,
				[entry[0]]: { ...entry[1], resolution: "rebuilt-pending" as const, landedNumber: landed }
			};
			const phase = advance({ ...scope2.chain, movedOut, nextNumber, claim: null }).phase;
			writtenPhase = phase;
			this.manualLine(scope.scrub.scrubId, scope.chain.oldName, `issue #${original} rebuilt as #${landed}`);
			this.writeChain(state, scope2.scrub.scrubId, {
				...scope2.chain,
				movedOut,
				rebuilt: { ...scope2.chain.rebuilt, [String(original)]: nodeId },
				nextNumber,
				phase,
				claim: null
			});
		});
		return { result: { rebuilt: original, landed, phase: writtenPhase }, audit: context };
	}

	/**
	 * `comment_rebuild` (design #291 §4c): recreate one comment on an issue this chain
	 * rebuilt, named by the ORIGINAL comment's id from the archive. The comment carries
	 * the hidden marker `<!-- repo-scrub comment <chain> <n> <original comment id> <nonce>
	 * -->`, so a retry after an uncertain outcome dedups on it instead of posting a
	 * duplicate — and two same-text comments are two different originals, so both post.
	 * The original number is mapped through the chain's records.
	 */
	private async commentRebuild(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "comment_rebuild";
		const token = str(rawArgs.scrubToken);
		const original = typeof rawArgs.issue_number === "number" ? rawArgs.issue_number : Number(rawArgs.issue_number);
		const sourceComment = typeof rawArgs.comment === "number" ? rawArgs.comment : Number(rawArgs.comment);
		const body = typeof rawArgs.body === "string" ? rawArgs.body : undefined;
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		if (
			typeof original !== "number" ||
			!Number.isInteger(original) ||
			original <= 0 ||
			body === undefined ||
			typeof sourceComment !== "number" ||
			!Number.isInteger(sourceComment) ||
			sourceComment <= 0
		)
			throw new ScrubRefusal('scrub comment_rebuild needs integer "issue_number", the original "comment" id, and non-empty "body"', {
				scrub: { action }
			});
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("comment_rebuild", scope.chain, context);
		this.requireCreateDone(scope, context);
		// Only an issue this chain REBUILT carries comments to rebuild: the mapping is the
		// rebuilt map (original number → the rebuilt node id), shifted numbers included.
		const landedNode = scope.chain.rebuilt[String(original)];
		if (!landedNode) throw new ScrubRefusal('the issue in "issue_number" is not one this chain rebuilt', { scrub: context });
		const landedRecord = Object.values(scope.chain.movedOut).find((m) => m.originalNumber === original);
		const landedNumber = landedRecord?.landedNumber;
		if (landedNumber === undefined)
			throw new ScrubRefusal(`issue #${original}'s landed number is not recorded — the walk has not reached it`, { scrub: context });
		await this.requireNewIdentity(scope, action, context);
		// The reads run before the spend: a failure costs nothing. The dedup (design #291
		// §4c) keys on the ORIGINAL comment's id, which the caller names and the marker's
		// authenticator (HMAC-keyed by the chain's nonce, never carrying it) binds — two
		// same-text comments are two different originals, so both post.
		const comments = await this.actionRead(
			context,
			() => this.gh.issueComments(scope.chain.oldName, landedNumber),
			(err) => `the issue's comments could not be read (${err})`
		);
		const own = comments.filter((c) => this.hasMarker(c.body, "comment", scope.chain, original, sourceComment));
		const ownComment = own[0];
		if (own.length > 0 && ownComment) {
			// An earlier attempt with an uncertain outcome already posted THIS comment, perhaps after a search read the issue.
			if (scope.chain.search?.[String(original)]) await this.patchStartedChain(scope, (held) => withoutSearch(held, original));
			return {
				result: { comment: original, sourceComment, commentId: ownComment.id, adopted: true, phase: scope.chain.phase },
				audit: context
			};
		}
		const spentSession = await this.spendInAction(scope, caller, action, context, tokenHash, "rebuildComments", undefined, original);
		const marked = `${body}\n\n${this.commentMarker(scope.chain, original, sourceComment)}`;
		await this.pacer.acquire();
		try {
			const posted = await this.gh.addComment(scope.chain.oldName, landedNumber, marked);
			return { result: { comment: original, sourceComment, commentId: posted.id, phase: scope.chain.phase }, audit: context };
		} catch (err) {
			if (this.isRefundable(err)) {
				const refund = await this.refundBudget(scope, spentSession, "rebuildComments");
				throw new ScrubRefusal(`the comment rebuild failed (${errMessage(err)}) — nothing was written, and ${refund}`, {
					scrub: context
				});
			}
			// Not refundable: the comment MAY have landed with this marker. The retry's
			// dedup adopts it instead of posting a duplicate.
			throw err;
		}
	}

	/**
	 * `placeholder_create` (design #291 §4c): hold a number that no moved-out issue will
	 * claim (a PR's number, or a gap), so the walk preserves the sequence. Only while
	 * `nextNumber` is within the bound the chain must preserve (M2), with the pre-check
	 * (B3) and the landed number checked (N6).
	 */
	private async placeholderCreate(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "placeholder_create";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("placeholder_create", scope.chain, context);
		this.requireCreateDone(scope, context);
		const wanted = rawArgs.kind;
		if (wanted !== undefined && wanted !== "pull")
			throw new ScrubRefusal(`scrub ${action}: "kind" is "pull" or left out`, { scrub: context });
		const intent = wanted === "pull" ? "pull" : "placeholder";
		// An open notice is closed before anything else is made, and such a call does only that.
		const open = openNotices(scope.chain)[0];
		if (intent === "pull" && open !== undefined) return this.noticeClose(scope, caller, context, tokenHash, Number(open));
		const what = intent === "pull" ? "notice" : "placeholder";
		const original = scope.chain.nextNumber - scope.chain.offset;
		const stood = numberKind(scope.chain, original);
		if (stood === "issue")
			throw new ScrubRefusal(
				`number ${original} already has a moved-out node — issue_transfer_back or issue_rebuild claims it, not a placeholder`,
				{
					scrub: context
				}
			);
		const bound = walkBound(scope.chain);
		if (scope.chain.nextNumber > bound)
			throw new ScrubRefusal(
				`number ${original} is past the highest number the chain must preserve (${bound}) — no placeholder goes there`,
				{
					scrub: context
				}
			);
		if (stood === "pull" && intent !== "pull")
			throw new ScrubRefusal(
				`number ${original} was a pull request's — call placeholder_create with kind "pull". A plain placeholder is deleted later, and the number would be lost`,
				{ scrub: context }
			);
		if (stood !== "pull" && intent === "pull")
			throw new ScrubRefusal(`number ${original} is not on the snapshot's list of pull requests — leave "kind" out`, { scrub: context });
		await this.requireNewIdentity(scope, action, context);
		// B3 first: the pre-check reads, adopts or halts — an adoption charges nothing and
		// a halt spends nothing.
		await this.lookBeforeCreate(action, scope, context);
		const adopted = await this.preCheckNumber(scope, caller, action, context, tokenHash, intent, scope.chain.nextNumber, undefined);
		if (adopted) {
			const landed = scope.chain.nextNumber;
			const { nodeId } = adopted;
			// A notice without its node id can't be found again.
			if (intent === "pull" && !nodeId)
				throw new ScrubRefusal(`the notice at #${landed} was read without its node id — nothing was recorded; read again`, {
					scrub: context
				});
			let phase: ChainPhase = "created";
			await this.store.run(() => {
				const state = this.mustRead();
				const scope2 = this.resolveStartedScope(
					state,
					caller,
					action,
					scope,
					`The ${what} had already landed on GitHub; a later call adopts it.`
				);
				const next = { ...recordStandIn(scope2.chain, intent, original, nodeId, landed), nextNumber: landed + 1, claim: null };
				phase = advance(next).phase;
				this.writeChain(state, scope2.scrub.scrubId, { ...next, phase });
			});
			if (intent === "pull") return this.noticeClose(scope, caller, context, tokenHash, original, "made");
			return { result: { placeholder: original, landed, adopted: true, phase }, audit: context };
		}
		const spentSession = await this.claimInAction(
			scope,
			caller,
			action,
			context,
			tokenHash,
			"placeholders",
			scope.chain.nextNumber,
			intent
		);
		await this.pacer.acquire();
		let landed: number;
		let nodeId: string;
		try {
			const notice = intent === "pull" ? noticeText(original, scope.chain.snapshot?.pulls?.[String(original)]) : undefined;
			const marker = this.marker(intent, scope.chain, original);
			const created = await this.gh.createIssue(
				scope.chain.oldName,
				notice?.title ?? `placeholder for #${original} (repo-scrub)`,
				notice ? `${notice.body}\n\n${marker}` : marker
			);
			landed = created.number;
			nodeId = created.nodeId;
		} catch (err) {
			if (this.isRefundable(err)) {
				const claim = await this.releaseClaim(scope, caller, action);
				const refund = await this.refundBudget(scope, spentSession, "placeholders");
				throw new ScrubRefusal(`the ${what} at #${original} failed (${errMessage(err)}) — nothing was written, and ${refund}${claim}`, {
					scrub: context
				});
			}
			throw err; // the placeholder MAY have landed: the pre-check adopts it next call
		}
		if (landed !== scope.chain.nextNumber) {
			await this.haltChain(
				scope,
				caller,
				action,
				context,
				tokenHash,
				{
					at: iso(this.now()),
					reason: `the ${what} for #${original} landed on #${landed}, not #${scope.chain.nextNumber}`,
					kind: "shift",
					intent,
					expected: scope.chain.nextNumber,
					landed,
					nodeId,
					originalNumber: original
				},
				`the ${what} landed on #${landed}, not the expected #${scope.chain.nextNumber}`
			);
		}
		let writtenPhase: ChainPhase = scope.chain.phase;
		await this.savingAnswer(`the ${what} was created as #${landed}`, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			const next = { ...recordStandIn(scope2.chain, intent, original, nodeId, landed), nextNumber: landed + 1, claim: null };
			writtenPhase = advance(next).phase;
			this.writeChain(state, scope2.scrub.scrubId, { ...next, phase: writtenPhase });
		});
		if (intent === "pull") return this.noticeClose(scope, caller, context, tokenHash, original, "made");
		return { result: { placeholder: original, landed, phase: writtenPhase }, audit: context };
	}

	/** Close the notice on `original`'s number. The call that made or took over the notice has paid for it and closes it
	 * by the number GitHub just gave; a later call reads where it is first, and pays one op. A notice counts as gone only
	 * when GitHub proves it: its node is in another repo, or its number answers 410 or holds another issue. */
	private async noticeClose(
		scope: { scrub: ScrubRecord; chain: ChainRecord; session: SessionRecord },
		caller: Caller,
		context: ScrubAudit,
		tokenHash: string,
		original: number,
		made?: "made"
	): Promise<ScrubCallOutcome> {
		const action = "placeholder_create";
		const notice = this.resolveActionScope(caller, action).chain.pulls?.[String(original)];
		if (!notice) throw new ScrubRefusal(`number ${original} holds no notice of this chain`, { scrub: context });
		let number = notice.number;
		let gone = false;
		// What this call itself spent. The notice it just made spent its one op on the create, which happened.
		let spent: SessionRecord | undefined;
		if (!made) {
			const newId = this.requireCreateDone(scope, context);
			await this.requireNewIdentity(scope, action, context);
			const read = <T>(what: () => Promise<T>): Promise<T> =>
				this.actionRead(context, what, (err) => `the notice could not be read (${err})`);
			const node = await read(() => this.gh.issueNodeById(notice.nodeId));
			if (node) {
				gone = node.repoDatabaseId !== newId;
				number = node.number;
			} else {
				const at = await read(() => this.gh.issueAt(scope.chain.oldName, notice.number));
				if (!at || (!at.gone && at.nodeId === notice.nodeId))
					throw new ScrubRefusal(
						`the notice for pull request ${original} can't be read at the moment — nothing was spent; read again later`,
						{ scrub: context }
					);
				gone = true;
			}
			spent = await this.spendInAction(scope, caller, action, context, tokenHash, "placeholders");
		}
		if (!gone) {
			await this.pacer.acquire();
			try {
				await this.gh.setIssueState(scope.chain.oldName, number, "closed");
			} catch (err) {
				// A refused close gives the op back; with no clear answer it stays counted.
				let refund = "";
				if (spent)
					refund = this.isRefundable(err) ? `, and ${await this.refundBudget(scope, spent, "placeholders")}` : ", so the op stays spent";
				const next = `the notice for pull request ${original} is made but still open (${errMessage(err)})${refund} — call placeholder_create with kind "pull" again`;
				return { result: { notice: original, closed: false, next }, audit: context };
			}
		}
		let phase: ChainPhase = scope.chain.phase;
		const did = gone ? "" : `the notice for pull request ${original} was closed`;
		await this.savingAnswer(did, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			if (gone)
				this.manualLine(
					scope2.scrub.scrubId,
					scope2.chain.oldName,
					`the notice on pull request ${original}'s number is gone from the repo`
				);
			const settled = gone ? { ...notice, gone: true as const } : { ...notice, closed: true };
			const pulls = { ...scope2.chain.pulls, [String(original)]: settled };
			phase = advance({ ...scope2.chain, pulls }).phase;
			this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, pulls, phase });
		});
		return { result: { notice: original, closed: !gone, gone, phase }, audit: context };
	}

	/**
	 * `placeholder_delete` (design #291 §4c): delete one placeholder this chain created —
	 * only while it has no comments and no user content edits, and was created after the
	 * create attempt. All placeholders must be gone before the chain reaches walked.
	 */
	private async placeholderDelete(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "placeholder_delete";
		const token = str(rawArgs.scrubToken);
		const node = str(rawArgs.node);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		if (!node) throw new ScrubRefusal(`scrub placeholder_delete needs the placeholder's "node" id`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("placeholder_delete", scope.chain, context);
		this.requireCreateDone(scope, context);
		const kept = Object.entries(scope.chain.pulls ?? {}).find(([, notice]) => notice.nodeId === node);
		if (kept) throw new ScrubRefusal(`node ${node} is the notice on pull request ${kept[0]}'s number — it stays`, { scrub: context });
		if (!scope.chain.placeholders.includes(node))
			throw new ScrubRefusal('the "node" given is not a placeholder this chain created', { scrub: context });
		await this.requireNewIdentity(scope, action, context);
		// The reads run before the spend: a failure costs nothing. A node that is GONE was
		// our placeholder (design #291 §4c): an earlier attempt's delete landed — record it
		// as deleted instead of wedging the walk on a refusal.
		const nodeRead = await this.actionRead(
			context,
			() => this.gh.issueNodeById(node),
			(err) => `the placeholder's node could not be read (${err})`
		);
		if (!nodeRead) {
			let phase: ChainPhase = scope.chain.phase;
			await this.store.run(() => {
				const state = this.mustRead();
				const scope2 = this.resolveStartedScope(
					state,
					caller,
					action,
					scope,
					"The placeholder was already gone from GitHub; a later call records it."
				);
				const placeholders = scope2.chain.placeholders.filter((n) => n !== node);
				phase = advance({ ...scope2.chain, placeholders }).phase;
				this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, placeholders, phase });
			});
			return { result: { deleted: node, recovered: true, phase }, audit: context };
		}
		const metaRead = await this.actionRead(
			context,
			() => this.gh.issueMeta(scope.chain.oldName, nodeRead.number),
			(err) => `the placeholder's metadata could not be read (${err})`
		);
		if (metaRead.comments > 0)
			throw new ScrubRefusal(
				`the placeholder (node ${node}) has ${metaRead.comments} comment(s) — it is not deletable until they are gone`,
				{ scrub: context }
			);
		if (metaRead.userContentEdits > 0)
			throw new ScrubRefusal(`the placeholder (node ${node}) has ${metaRead.userContentEdits} user content edit(s) — it is not deletable`, {
				scrub: context
			});
		if (scope.chain.create.attempted && Date.parse(metaRead.createdAt) < Date.parse(scope.chain.create.attempted) - 120_000)
			throw new ScrubRefusal(`the placeholder (node ${node}) was created before the create attempt — it is not this chain's`, {
				scrub: context
			});
		const spentSession = await this.spendInAction(scope, caller, action, context, tokenHash, "placeholderDeletes");
		await this.pacer.acquire();
		try {
			await this.gh.deleteIssue(node);
		} catch (err) {
			if (this.isRefundable(err)) {
				const refund = await this.refundBudget(scope, spentSession, "placeholderDeletes");
				throw new ScrubRefusal(`the placeholder delete failed (${errMessage(err)}) — nothing was written, and ${refund}`, {
					scrub: context
				});
			}
			throw err; // the delete MAY have landed: the node read refuses the retry's stale placeholder
		}
		let writtenPhase: ChainPhase = scope.chain.phase;
		await this.savingAnswer(`the placeholder ${node} was deleted`, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			const placeholders = scope2.chain.placeholders.filter((n) => n !== node);
			const phase = advance({ ...scope2.chain, placeholders }).phase;
			writtenPhase = phase;
			this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, placeholders, phase });
		});
		return { result: { deleted: node, phase: writtenPhase }, audit: context };
	}

	/**
	 * `holding_delete` (design #291 §4c): delete one rebuilt issue's original from
	 * holding — only a node marked rebuilt-pending, whose repository is holding (N1). The
	 * original is ARCHIVED first (N4) into the chain's archive file, then deleted; a
	 * NOT_FOUND after the archive is recorded counts as rebuilt (crash recovery).
	 */
	private async holdingDelete(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "holding_delete";
		const token = str(rawArgs.scrubToken);
		const node = str(rawArgs.node);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		if (!node) throw new ScrubRefusal(`scrub holding_delete needs the original's "node" id`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("holding_delete", scope.chain, context);
		const record = scope.chain.movedOut[node];
		if (!record || record.resolution !== "rebuilt-pending")
			throw new ScrubRefusal(
				`${record ? `node ${escapeText(node)}` : 'the "node" given'} is not a rebuilt issue's original of this chain (its resolution is ${record?.resolution ?? "not recorded"})`,
				{
					scrub: context
				}
			);
		await this.requireNewIdentity(scope, action, context);
		const holdingDatabaseId = this.repoIds()?.holdingId;
		if (holdingDatabaseId === undefined)
			throw new ScrubRefusal("the holding repo's id is not resolved — refusing fail closed", { scrub: context });
		// The node must live on holding (N1). A gone node whose archive exists is the crash
		// recovery: the delete landed, the record marks rebuilt. The read runs BEFORE the
		// spend, so a failure here costs nothing.
		const nodeRead = await this.actionRead(
			context,
			() => this.gh.issueNodeById(node),
			(err) => `the original's node could not be read (${err})`
		);
		if (!nodeRead) {
			// The proof is this scrub's own archive for this old repo id, and this original's node:
			// an older name-keyed archive, or another scrub's, never counts.
			const archived = archiveHolds(
				this.store.readArchive(scope.chain.oldName, { scrubId: scope.scrub.scrubId, oldId: scope.chain.oldId }),
				node
			);
			if (archived) {
				let phase: ChainPhase = scope.chain.phase;
				await this.store.run(() => {
					const state = this.mustRead();
					const scope2 = this.resolveStartedScope(
						state,
						caller,
						action,
						scope,
						"The original was already gone from holding; a later call records it."
					);
					const movedOut = { ...scope2.chain.movedOut, [node]: { ...record, resolution: "rebuilt" as const } };
					phase = advance({ ...scope2.chain, movedOut }).phase;
					this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, movedOut, phase });
				});
				return { result: { deleted: node, recovered: true, phase }, audit: context };
			}
			throw new ScrubRefusal(
				`the original (node ${node}) is gone from holding and not archived — nothing to delete. An archive an older version wrote does not count as proof (show-archive prints it): a scrub that was mid-walk during an upgrade has to be retired, or, if the issue is lost, have root record that: sudo gh-broker scrub resolve ${shellQuote(scope.chain.oldName)} ${shellQuote(node)} --gone --reason <text>`,
				{ scrub: context }
			);
		}
		if (nodeRead.repoDatabaseId !== holdingDatabaseId)
			throw new ScrubRefusal(`the original (node ${node}) is not on holding (its repo is id ${nodeRead.repoDatabaseId})`, {
				scrub: context
			});
		const spentSession = await this.spendInAction(scope, caller, action, context, tokenHash, "holdingDeletes");
		// N4: the archive is written BEFORE the delete. The archive read runs after the
		// spend, so a failure there refunds: nothing upstream was written yet.
		const holdingName = this.holdingName();
		let original: Awaited<ReturnType<ScrubGithub["issueArchive"]>>;
		try {
			original = await this.gh.issueArchive(holdingName, nodeRead.number);
		} catch (err) {
			const refund = await this.refundBudget(scope, spentSession, "holdingDeletes");
			throw new ScrubRefusal(`the original could not be read for the archive (${errMessage(err)}) — nothing was written, and ${refund}`, {
				scrub: context
			});
		}
		// The archive write runs under the store mutex, so two holding_deletes of one chain
		// cannot interleave their file writes.
		await this.saveOrRefund(
			scope,
			caller,
			context,
			spentSession,
			"holdingDeletes",
			{ done: "The original was read; nothing was deleted.", untouched: "the original issue was not touched" },
			() => {
				this.store.appendArchive(
					scope.chain.oldName,
					{
						originalNumber: record.originalNumber,
						nodeId: node,
						title: original.title,
						body: original.body,
						state: original.state,
						createdAt: original.createdAt,
						closedAt: original.closedAt,
						labels: original.labels,
						comments: original.comments,
						archivedAt: iso(this.now())
					},
					{ scrubId: scope.scrub.scrubId, oldId: scope.chain.oldId }
				);
			}
		);
		// The crash point: the archive is written, the delete has not run.
		await crashPoint("holding-archived");
		await this.pacer.acquire();
		try {
			await this.gh.deleteIssue(node);
		} catch (err) {
			if (this.isRefundable(err)) {
				const refund = await this.refundBudget(scope, spentSession, "holdingDeletes");
				throw new ScrubRefusal(`the holding delete failed (${errMessage(err)}) — the archive stands, and ${refund}`, {
					scrub: context
				});
			}
			// Not refundable: the delete MAY have landed. Re-read the node: gone confirms
			// the delete (the archive stands, so the record marks rebuilt); still there is
			// a failed delete with nothing proven written — refund and refuse. A re-read
			// that FAILS is not "gone" — the outcome is unknown, and the record must never
			// mark rebuilt on a guess (the retry or root settles it).
			let still: Awaited<ReturnType<ScrubGithub["issueNodeById"]>> | undefined;
			let rereadFailed = false;
			try {
				still = await this.gh.issueNodeById(node);
			} catch {
				rereadFailed = true;
			}
			if (still) {
				const refund = await this.refundBudget(scope, spentSession, "holdingDeletes");
				throw new ScrubRefusal(`the holding delete failed (${errMessage(err)}) and the original is still on holding — ${refund}`, {
					scrub: context
				});
			}
			if (rereadFailed)
				throw new ScrubRefusal(
					`the holding delete failed (${errMessage(err)}) and the original's state could not be re-read — the outcome is unknown; retry holding_delete (the archive stands) or recover with root`,
					{ scrub: context }
				);
		}
		let phase: ChainPhase = scope.chain.phase;
		await this.savingAnswer(`the original ${node} was deleted from holding`, (state) => {
			const scope2 = this.resolveSentScope(state, action, scope);
			const movedOut = { ...scope2.chain.movedOut, [node]: { ...record, resolution: "rebuilt" as const } };
			phase = advance({ ...scope2.chain, movedOut }).phase;
			this.writeChain(state, scope2.scrub.scrubId, { ...scope2.chain, movedOut, phase });
		});
		return { result: { deleted: node, original: record.originalNumber, phase }, audit: context };
	}

	/** The holding repo's full name, from the config-derived identity closure. */
	private holdingName(): string {
		const name = this.holdingRepoName;
		if (!name)
			throw new ScrubRefusal("the holding repo's name is not resolved — refusing fail closed", { scrub: { action: "holding_delete" } });
		return name;
	}

	/**
	 * The original → landed mapping for the post-walk actions: the landed number comes
	 * from the moved-out record, the landed node from the map's key or the rebuilt map.
	 */
	private landedFor(
		chain: ChainRecord,
		original: number
	): { landedNumber: number; landedNode: string | undefined; record: ChainRecord["movedOut"][string] } | undefined {
		const entry = Object.entries(chain.movedOut).find(([, m]) => m.originalNumber === original);
		if (!entry || entry[1].landedNumber === undefined) return undefined;
		// The key is the id the issue had before; it stands in where a moved one's new id isn't on record. A rebuilt
		// issue's key names the original, which is another issue.
		const landedNode = landedNodeOf(chain, entry[1]) ?? (isRebuilt(entry[1]) ? undefined : entry[0]);
		return { landedNumber: entry[1].landedNumber, landedNode, record: entry[1] };
	}

	/**
	 * `relink` (design #291 §4c): re-apply one relation on a rebuilt or transferred-back
	 * issue, addressed by its ORIGINAL number and mapped through the chain's records.
	 * sub_issue maps both ends; issue_type must exist in the org; labels and the milestone
	 * must exist in the repo; state is set as given; lock and pin take NO value — the
	 * snapshot's per-issue state is their only source.
	 */
	private async relink(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "relink";
		const token = str(rawArgs.scrubToken);
		const original = typeof rawArgs.original === "number" ? rawArgs.original : Number(rawArgs.original);
		const field = str(rawArgs.field);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		if (typeof original !== "number" || !Number.isInteger(original) || original <= 0 || !field)
			throw new ScrubRefusal('scrub relink needs integer "original" and a "field"', { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("relink", scope.chain, context);
		this.requireCreateDone(scope, context);
		const landed = this.landedFor(scope.chain, original);
		if (!landed)
			throw new ScrubRefusal(`the issue in "original"'s landing is not recorded — the walk has not reached it`, { scrub: context });
		await this.requireNewIdentity(scope, action, context);
		// The READS run before the spend: a network failure on one of them costs nothing.
		// Each branch computes the write it will make; the write runs after the spend.
		let write: () => Promise<void>;
		if (field === "sub_issue") {
			const other = typeof rawArgs.value === "number" ? rawArgs.value : Number(rawArgs.value);
			if (typeof other !== "number" || !Number.isInteger(other) || other <= 0)
				throw new ScrubRefusal("relink sub_issue needs the other end's original number as its value", { scrub: context });
			const otherLanded = this.landedFor(scope.chain, other);
			if (!otherLanded)
				throw new ScrubRefusal('the landing of the issue in "value" is not recorded — the walk has not reached it', {
					scrub: context
				});
			// original is the parent; value names the child. The child's numeric id is
			// what the sub-issue API takes (POST /repos/{owner}/{repo}/issues/{n}/sub_issues).
			const child = await this.actionRead(
				context,
				() => this.gh.issueAt(scope.chain.oldName, otherLanded.landedNumber),
				(err) => `the child issue could not be read (${err})`
			);
			if (!child || child.gone)
				throw new ScrubRefusal(`issue #${other} (landed #${otherLanded.landedNumber}) is not readable`, { scrub: context });
			write = () => this.gh.addSubIssue(scope.chain.oldName, landed.landedNumber, child.id);
		} else if (field === "issue_type") {
			const type = typeof rawArgs.value === "string" ? rawArgs.value : undefined;
			if (!type) throw new ScrubRefusal("relink issue_type needs the type's name as its value", { scrub: context });
			const types = await this.actionRead(
				context,
				() => this.gh.orgIssueTypes(this.orgOf(scope.chain.oldName)),
				(err) => `the org's issue types could not be read (${err})`
			);
			if (!types.includes(type)) throw new ScrubRefusal('the org has no issue type of the name in "value"', { scrub: context });
			write = () => this.gh.setIssueType(scope.chain.oldName, landed.landedNumber, type);
		} else if (field === "labels") {
			const names = Array.isArray(rawArgs.value) ? rawArgs.value.filter((v): v is string => typeof v === "string") : [];
			if (names.length === 0) throw new ScrubRefusal("relink labels needs the label names as its value", { scrub: context });
			const labelRows = await this.actionRead(
				context,
				() => this.gh.labels(scope.chain.oldName),
				(err) => `the repo's labels could not be read (${err})`
			);
			const have = new Set(labelRows.map((l) => String(l.name ?? "").toLowerCase()));
			const missing = names.findIndex((n) => !have.has(n.toLowerCase()));
			if (missing !== -1)
				throw new ScrubRefusal(`"value" entry ${missing + 1} is not a label of the repo — the restore creates it first`, {
					scrub: context
				});
			write = () => this.gh.setLabels(scope.chain.oldName, landed.landedNumber, names);
		} else if (field === "milestone") {
			const title = typeof rawArgs.value === "string" ? rawArgs.value : undefined;
			if (!title) throw new ScrubRefusal("relink milestone needs the milestone's title as its value", { scrub: context });
			const milestones = await this.actionRead(
				context,
				() => this.gh.milestones(scope.chain.oldName),
				(err) => `the repo's milestones could not be read (${err})`
			);
			const match = milestones.find((m) => m.title === title);
			if (!match)
				throw new ScrubRefusal('the repo has no milestone of the title in "value" — the restore creates it first', { scrub: context });
			write = () => this.gh.setMilestone(scope.chain.oldName, landed.landedNumber, match.number);
		} else if (field === "state") {
			// The design (§4c): state applies only to REBUILT issues, and the state comes
			// from the ARCHIVE — the original's recorded state, never from the caller.
			const found = Object.entries(scope.chain.movedOut).find(([, m]) => m.originalNumber === original);
			const record = found?.[1];
			if (!found || !record || (record.resolution !== "rebuilt" && record.resolution !== "rebuilt-pending"))
				throw new ScrubRefusal(`relink state applies only to rebuilt issues — #${original} was not rebuilt`, { scrub: context });
			// This scrub's own archive for this old repo id, and this original's node (the record's key).
			const archived = this.store
				.readArchive(scope.chain.oldName, { scrubId: scope.scrub.scrubId, oldId: scope.chain.oldId })
				?.issues.find((i) => i.nodeId === found[0] && i.movedBack !== true);
			if (!archived)
				throw new ScrubRefusal(
					`issue #${original}'s original is not in the archive of this scrub — holding_delete records it first, unless the original was already deleted under an older version: that archive does not count as proof, and such a scrub has to be finished or retired`,
					{ scrub: context }
				);
			const state = archived.state;
			if (state !== "open" && state !== "closed")
				throw new ScrubRefusal(`issue #${original}'s archived state ("${state}") is not settable`, { scrub: context });
			write = () => this.gh.setIssueState(scope.chain.oldName, landed.landedNumber, state);
		} else if (field === "lock" || field === "pin") {
			// Lock and pin come from the snapshot's per-issue state, nothing else (§4c).
			if (rawArgs.value !== undefined)
				throw new ScrubRefusal(`relink ${field} takes no value — the snapshot's per-issue state is the only source`, { scrub: context });
			const state = scope.chain.snapshot?.issueState[String(original)];
			// The lock the broker took off stands where the snapshot saw another, or none.
			const lock = field === "lock" ? lockOf(scope.chain, original) : undefined;
			if (!state && !lock) throw new ScrubRefusal(`the snapshot has no per-issue state for #${original}`, { scrub: context });
			// Nothing to apply spends nothing: the refusal-shaped short-circuit returns
			// before the claim on the budget.
			if (field === "lock" && !lock)
				return { result: { relinked: original, field, landed: landed.landedNumber, applied: false }, audit: context };
			if (field === "pin" && !state?.pinned)
				return { result: { relinked: original, field, landed: landed.landedNumber, applied: false }, audit: context };
			if (lock) write = () => this.gh.lockIssue(scope.chain.oldName, landed.landedNumber, lock.reason);
			else {
				const look =
					landed.landedNode === undefined
						? await this.lookUpLanded(scope.chain, landed.record, landed.landedNumber)
						: { node: landed.landedNode };
				if (!("node" in look))
					throw new ScrubRefusal(
						`GitHub's id of issue ${issueName(scope.chain, original)} isn't on record, and the look for it found none (${"gone" in look ? look.gone : `the read failed: ${look.failed}`}) — nothing was pinned`,
						{ scrub: context }
					);
				write = () => this.gh.pinIssue(look.node);
			}
		} else {
			throw new ScrubRefusal(`relink field "${field}" is not one of sub_issue, issue_type, labels, milestone, state, lock, pin`, {
				scrub: context
			});
		}
		const spentSession = await this.spendInAction(scope, caller, action, context, tokenHash, "relinks");
		await this.pacer.acquire();
		try {
			await write();
		} catch (err) {
			if (this.isRefundable(err)) {
				const refund = await this.refundBudget(scope, spentSession, "relinks");
				throw new ScrubRefusal(`the relink failed (${errMessage(err)}) — nothing was written, and ${refund}`, {
					scrub: context
				});
			}
			throw err;
		}
		if (field === "lock")
			await this.savingAfter((state) => {
				this.dropDebt(state, scope, original);
				return "";
			}, entryUnsaved);
		return { result: { relinked: original, field, landed: landed.landedNumber, applied: true, phase: scope.chain.phase }, audit: context };
	}

	/**
	 * A maximal run of hex characters: the tokens issue_edit may swap (design #291 §4c,
	 * D4). Everything else is the skeleton, which must be identical between the current
	 * and the new text.
	 */
	private hexTokens(text: string): Array<{ token: string; start: number }> {
		const out: Array<{ token: string; start: number }> = [];
		// A token could be a commit sha: LOWERCASE hex, 7 to 40 characters, with at least
		// one digit and at least one letter a-f (design #291 §4c, D4). Words like "decade",
		// decimal amounts and IP octets are not tokens and cannot be swapped at all — they
		// stay in the skeleton, so touching them is refused.
		const re = /[0-9a-f]+/g;
		for (let m = re.exec(text); m !== null; m = re.exec(text)) {
			const token = m[0];
			if (token.length < 7 || token.length > 40) continue;
			if (!/[0-9]/.test(token) || !/[a-f]/.test(token)) continue;
			out.push({ token, start: m.index });
		}
		return out;
	}

	/** The skeleton: the text with every hex run removed — it must match exactly. */
	private hexSkeleton(text: string, tokens: Array<{ token: string; start: number }>): string {
		let out = "";
		let at = 0;
		for (const t of tokens) {
			out += text.slice(at, t.start);
			at = t.start + t.token.length;
		}
		return out + text.slice(at);
	}

	/**
	 * `issue_edit` (design #291 §4c, D4): edit a transferred-back issue's body, or one of
	 * its comments' bodies — but the new text may differ from the current ONLY by
	 * same-length hex tokens, and every changed token must resolve to a commit in the new
	 * repo (SHA remapping). This keeps Q9's "never to remove a leak" enforceable and stops
	 * hex-looking parts of addresses being changed. Refused until the default branch
	 * exists and the commits resolve.
	 */
	private async issueEdit(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = "issue_edit";
		const token = str(rawArgs.scrubToken);
		const original = typeof rawArgs.issue === "number" ? rawArgs.issue : Number(rawArgs.issue);
		const commentId = typeof rawArgs.comment === "number" ? rawArgs.comment : undefined;
		const body = typeof rawArgs.body === "string" ? rawArgs.body : undefined;
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		if (typeof original !== "number" || !Number.isInteger(original) || original <= 0 || body === undefined)
			throw new ScrubRefusal('scrub issue_edit needs integer "issue" and non-empty "body"', { scrub: { action } });
		const tokenHash = hashToken(token);
		const scope = this.resolveActionScope(caller, action);
		const context: ScrubAudit = { action, scrubId: scope.scrub.scrubId, chain: scope.chain.oldName, target: scope.chain.oldName };
		this.requireToken(scope, tokenHash, context);
		this.requirePhase("issue_edit", scope.chain, context);
		this.requireCreateDone(scope, context);
		const record = Object.entries(scope.chain.movedOut).find(([, m]) => m.originalNumber === original);
		if (!record || record[1].resolution !== "transferred-back")
			throw new ScrubRefusal(`the issue in "issue" is not one this chain transferred back — only those (and their comments) are editable`, {
				scrub: context
			});
		const landed = this.landedFor(scope.chain, original);
		if (!landed)
			throw new ScrubRefusal(`the issue in "issue"'s landing is not recorded — the walk has not reached it`, {
				scrub: context
			});
		await this.requireNewIdentity(scope, action, context);
		// The default branch must exist (the push has happened) before any text is edited.
		const branch = await this.actionRead(
			context,
			() => this.gh.defaultBranch(scope.chain.oldName),
			(err) => `the repo's default branch could not be read (${err})`
		);
		if (!branch) throw new ScrubRefusal("the recreated repo has no default branch yet — push the rewritten refs first", { scrub: context });
		// The current text, and the swap check.
		let current: string | null;
		if (commentId !== undefined) {
			// The comment must belong to the transferred-back issue.
			const commentIssue = await this.actionRead(
				context,
				() => this.gh.commentIssue(scope.chain.oldName, commentId),
				(err) => `the comment could not be read (${err})`
			);
			if (commentIssue !== landed.landedNumber)
				throw new ScrubRefusal(`the "comment" given does not belong to issue #${original}'s landing (#${landed.landedNumber})`, {
					scrub: context
				});
			current = await this.actionRead(
				context,
				() => this.gh.commentBody(scope.chain.oldName, commentId),
				(err) => `the comment's body could not be read (${err})`
			);
		} else {
			current = await this.actionRead(
				context,
				() => this.gh.issueBody(scope.chain.oldName, landed.landedNumber),
				(err) => `the issue's body could not be read (${err})`
			);
		}
		const oldTokens = this.hexTokens(current ?? "");
		const newTokens = this.hexTokens(body);
		if (this.hexSkeleton(current ?? "", oldTokens) !== this.hexSkeleton(body, newTokens))
			throw new ScrubRefusal("the edit changes more than hex tokens — only same-length hex swaps are accepted", { scrub: context });
		if (oldTokens.length !== newTokens.length)
			throw new ScrubRefusal("the edit changes the number of hex tokens — only same-length swaps are accepted", { scrub: context });
		for (let i = 0; i < oldTokens.length; i++) {
			const was = oldTokens[i];
			const now = newTokens[i];
			if (!was || !now) continue;
			if (was.token === now.token) continue;
			// The token must sit where the old one sat: the skeleton check pins the offsets
			// by construction (equal skeletons cut the runs at the same places), so this
			// guard is defensive — it turns any future drift in the pairing into a refusal
			// instead of a swap at the wrong position.
			if (was.start !== now.start)
				throw new ScrubRefusal(`the hex token at offset ${now.start} does not sit at the old token's offset ${was.start}`, {
					scrub: context
				});
			if (was.token.length !== now.token.length)
				throw new ScrubRefusal(
					`the hex token at ${placeIn(body, now.start)} of "body" changed length — only same-length swaps are accepted`,
					{
						scrub: context
					}
				);
			const exists = await this.actionRead(
				context,
				() => this.gh.commitResolves(scope.chain.oldName, now.token),
				(err) => `the commit check failed (${err})`
			);
			if (!exists)
				throw new ScrubRefusal(
					`the new hex token at ${placeIn(body, now.start)} of "body" is not a commit in the new repo — a swap must resolve (SHA remapping)`,
					{
						scrub: context
					}
				);
		}
		const spentSession = await this.spendInAction(scope, caller, action, context, tokenHash, "edits", undefined, original);
		await this.pacer.acquire();
		try {
			if (commentId !== undefined) await this.gh.setCommentBody(scope.chain.oldName, commentId, body);
			else await this.gh.setIssueBody(scope.chain.oldName, landed.landedNumber, body);
		} catch (err) {
			if (this.isRefundable(err)) {
				const refund = await this.refundBudget(scope, spentSession, "edits");
				throw new ScrubRefusal(`the edit failed (${errMessage(err)}) — nothing was written, and ${refund}`, {
					scrub: context
				});
			}
			throw err;
		}
		return {
			result: {
				edited: original,
				...(commentId !== undefined ? { comment: commentId } : {}),
				landed: landed.landedNumber,
				phase: scope.chain.phase
			},
			audit: context
		};
	}

	/**
	 * Only chains of the scrub that holds the lock may touch holding (design #291 §4a), and the
	 * marker is what another broker's lock looks like from here: another scrub's marker stops
	 * the call before anything is spent. A marker of any scrub in this state goes on: a failed
	 * marker write never blocks a scrub. A marker that can't be read stops it too, to try again.
	 */
	private async requireOurMarker(context: ScrubAudit): Promise<void> {
		let found: Awaited<ReturnType<ScrubGithub["holdingMarker"]>>;
		try {
			found = await this.gh.holdingMarker();
		} catch (err) {
			throw new ScrubRefusal(`the holding lock marker could not be read (${errMessage(err)}) — nothing was spent; try again`, {
				scrub: context
			});
		}
		if (!found) return;
		const hash = found.content.tokenHash;
		if (hash !== undefined && Object.values(this.mustRead().scrubs).some((s) => markerHashOf(s) === hash)) return;
		const id = found.content.scrubId;
		throw new ScrubRefusal(
			`another scrub (${id}) holds the lock on the holding repo — nothing was spent. Moving issues back and abort still work; once holding is empty, clear it with: sudo gh-broker scrub lock-clear ${id}`,
			{ scrub: context }
		);
	}

	/**
	 * `lock_release` (design #291 §4a): release the scrub's lock on the holding repo —
	 * refused while holding has issues or any chain of the scrub is unfinished. The marker
	 * is deleted after the store, logged, retried once, and never blocking.
	 */
	private async lockRelease(rawArgs: Record<string, unknown>): Promise<ScrubCallOutcome> {
		const action = "lock_release";
		const token = str(rawArgs.scrubToken);
		if (!token) throw new ScrubRefusal(`scrub ${action} needs "scrubToken"`, { scrub: { action } });
		const tokenHash = hashToken(token);
		const pre = this.store.read();
		if (!pre.ok)
			throw new ScrubRefusal(unusableState(pre, "run"), {
				scrub: { action }
			});
		const noScrub = (): ScrubRefusal => new ScrubRefusal("no scrub with this scrub token — nothing to release", { scrub: { action } });
		const scrub = Object.values(pre.state.scrubs).find((s) => s.tokenHash === tokenHash);
		if (!scrub) throw noScrub();
		const context: ScrubAudit = { action, scrubId: scrub.scrubId };
		this.refuseUnfinishedChains(scrub, context);
		const issues = await this.gh.holdingIssues();
		if (issues > 0)
			throw new ScrubRefusal(`the holding repo has at least ${issues} issue(s) — the lock releases only from a zero-issue holding`, {
				scrub: context
			});
		// An unreadable marker means the lock's state on holding is unknown: refuse, release nothing.
		try {
			await this.gh.holdingMarker();
		} catch (err) {
			throw new ScrubRefusal(
				`the holding lock marker could not be read (${errMessage(err)}). The lock is not released and nothing changed. Fix or delete the SCRUB-LOCK.json file on the holding repo and try again, or ask root to run \`sudo gh-broker scrub lock-clear ${scrub.scrubId}\`.`,
				{ scrub: context }
			);
		}
		await this.store.run(() => {
			const state = this.mustRead();
			const scrub2 = state.scrubs[scrub.scrubId];
			if (!scrub2)
				throw new ScrubRefusal("the scrub's record vanished while the section ran — refusing fail closed", {
					scrub: { action: "reserve" }
				});
			// This call has no mark, so root may have handed the scrub over during the reads: the key is compared again.
			if (scrub2.tokenHash !== tokenHash) throw noScrub();
			// Again, right before the save: a chain may have opened during the reads.
			this.refuseUnfinishedChains(scrub2, context);
			if (scrub2.holdingLock === null) return;
			this.store.write({ ...state, scrubs: { ...state.scrubs, [scrub.scrubId]: { ...scrub2, holdingLock: null } } });
		});
		// The marker follows the state: this run deletes it, or says why it is still there.
		await this.markers.sync({ wait: true });
		const markerStatus = this.markers.status();
		return {
			result: {
				released: scrub.scrubId,
				chains: scrub.chains.map((c) => ({ repo: c.oldName, phase: c.phase })),
				...(markerStatus ? { marker: markerStatus } : {})
			},
			audit: context
		};
	}

	/** lock_release's condition: every chain of the scrub is finished or aborted. */
	private refuseUnfinishedChains(scrub: ScrubRecord, context: ScrubAudit): void {
		const unfinished = scrub.chains.filter((c) => c.phase !== "finished" && c.phase !== "aborted");
		if (unfinished.length > 0)
			throw new ScrubRefusal(
				`the scrub still has unfinished chains (${unfinished.map((c) => `${c.oldName} in ${c.phase}`).join(", ")}) — lock_release needs every chain finished or aborted`,
				{ scrub: context }
			);
	}
}
