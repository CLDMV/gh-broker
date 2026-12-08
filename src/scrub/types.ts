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

/** The phase values the store accepts — an unknown one rejects the file. */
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
	 * landing on another number, or a squatter holding the chain's name at repo_create. */
	kind: "foreign" | "gone" | "shift" | "squat";
	/** The action that was pending when the halt fired (a shift records its landing). */
	intent?: "transfer-back" | "rebuild" | "placeholder";
	/** The number the walk expected (foreign/gone) or the original number (shift). */
	expected?: number;
	/** The number the issue landed on, when known (a shift). */
	landed?: number;
	/** The node id involved: the foreign issue's (foreign/gone) or ours (shift). */
	nodeId?: string;
	/** The original number of our own issue that landed on another number (a shift). */
	originalNumber?: number;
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
export type { DestructionSet } from "../core/verbs/scrub/destruction.ts";
import type { DestructionSet } from "../core/verbs/scrub/destruction.ts";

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

/** A chain's snapshot as the store holds it (design #291 §3a/§4): values stay opaque here. */
export interface ChainSnapshot {
	takenAt: string;
	kinds: Partial<Record<SnapshotKind, unknown>>;
	/** Per-issue lock and pin state, by original number. */
	issueState: Record<string, { locked: boolean; pinned: boolean; activeLockReason: string | null }>;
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
}

/** A chain's archive file (design #291 §3a): archive/<encoded chain>.json, 0600. */
export interface ChainArchive {
	version: 1;
	chain: string;
	issues: ArchivedIssue[];
}

/** One chain: the source repo's identity, its sessions, its walk state (design #291 §3a). */
export interface ChainRecord {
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
	/** The number the next transfer back, rebuild or placeholder must land on. */
	nextNumber: number;
	/** The number shift accepted with `resume --accept-shift` (design #291 §4). */
	offset: number;
	sessions: SessionRecord[];
	snapshot: ChainSnapshot | null;
	destructionSet: DestructionSet | null;
	npmAck: NpmAckRecord | null;
	delete: { attempted: string | null; confirmed: string | null; retries?: number };
	create: { attempted: string | null; confirmed: string | null };
	/** Keyed by node id; `pending:<source node id>` while a transfer is in flight (the
	 * adoption resolves it), carrying the original issue's creation time as the adoption
	 * key and, once it lands back, the number it landed on. */
	movedOut: Record<string, { originalNumber: number; resolution: MovedOutResolution; createdAt?: string; landedNumber?: number }>;
	/** The chain's halt, if any (design #291 §4c): every action but session_status is
	 * refused until root resumes with --accept-shift or --after-squat. */
	halt: HaltRecord | null;
	/** The per-chain marker nonce (design #291 §4c, Number-consuming actions): the broker
	 * appends it to every rebuild and placeholder body, so a body from the agent cannot
	 * fake a marker. Stored in the 0600 store like the scrub token's hash. */
	nonce: string;
	/** The number a number-consuming action has claimed and is calling upstream for (the
	 * concurrency guard for the walk): set under the mutex with the spend, cleared on the
	 * record or the refund. A second number-consuming call while a claim is held refuses.
	 * `at` is when the claim was taken: a claim whose holder died (a crash, a non-refundable
	 * error) would wedge the walk for good, so a retry may take over a STALE claim on the
	 * same number once the pre-check proves nothing landed there. */
	claim: { number: number; intent: "transfer-back" | "rebuild" | "placeholder"; at: string } | null;
	/** original number → the rebuilt issue's node id. */
	rebuilt: Record<string, string>;
	/** Placeholder node ids this chain created. */
	placeholders: string[];
	/** The restore kinds applied, with the items applied under each. */
	restoreKinds: Record<string, string[]>;
	/** Restore items the caller waived, per kind (design §4c, restore_waive): only for an
	 * item whose restore the broker itself saw fail with a recorded 404 or 422. */
	waivedItems: Record<string, Array<{ item: string; reason: string; by?: "root" | "agent" }>>;
	/** The restore failures the broker itself recorded, per kind (design §4c, B2): the
	 * only thing that authorizes a waive. */
	restoreFailures: Record<string, Array<{ item: string; status: number; kind?: "mapping" | "protected-env" }>>;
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
	/** When the chain finished (design §4c, finish). */
	finishedAt: string | null;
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
}

/** One scrub: its token hash, the holding lock, its chains (design #291 §3a). */
export interface ScrubRecord {
	scrubId: string;
	/** SHA-256 of the scrub token — the token itself never lands on disk. */
	tokenHash: string;
	holdingLock: HoldingLock | null;
	chains: ChainRecord[];
}

/** The reservation's kinds (design #291 §3b): each backs exactly one consuming call. */
export type ReservationKind = "open" | "delete" | "npm_ack";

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
				destructionSet: DestructionSet;
		  }
		| { kind: "delete"; issueCount: number; npmProvenance: boolean; destructionSet: DestructionSet }
		| { kind: "npm_ack"; packages: string[]; destructionSet: DestructionSet }
	);

/** The store file's whole content (design #291 §3a). */
/** The checked record narrowing for values read out of the store or a snapshot: the
 * guard (typeof) and the narrowing sit together, so a mistyped value reads as undefined
 * instead of a wrong-typed value. */
export const asRecord = (v: unknown): Record<string, unknown> | undefined =>
	typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;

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
}

export function emptyScrubState(now = Date.now()): ScrubState {
	return { version: 1, clockFloorMs: now, cooldownUntilMs: 0, reservation: null, scrubs: {} };
}

const isIso = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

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
		watchers: v.watchers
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
	// The share is a positive finite number (the cap divided by live sessions + 1 can be
	// fractional); sessions opened before the pacer landed carry none.
	if (v.globalShare !== undefined && !(typeof v.globalShare === "number" && Number.isFinite(v.globalShare) && v.globalShare > 0))
		return undefined;
	if (v.closedAt !== undefined && !isIso(v.closedAt)) return undefined;
	return {
		openedAt: v.openedAt,
		expiresAt: v.expiresAt,
		declared,
		remaining,
		...(v.globalShare !== undefined ? { globalShare: v.globalShare as number } : {}),
		...(v.closedAt !== undefined ? { closedAt: v.closedAt as string } : {})
	};
}

function parseChain(v: unknown): ChainRecord | undefined {
	if (!isObject(v)) return undefined;
	if (!isCount(v.oldId) || typeof v.oldName !== "string") return undefined;
	if (v.newId !== null && !isCount(v.newId)) return undefined;
	if (!isCount(v.maxNumber) || typeof v.agent !== "string") return undefined;
	if (typeof v.phase !== "string" || !CHAIN_PHASES.has(v.phase) || !isCount(v.nextNumber) || !isCount(v.offset)) return undefined;
	// A missing nonce would leave a chain's markers forgeable (design #291 §4c): every
	// chain carries one, so a pre-nonce store fails closed (§3a: `sudo gh-broker scrub
	// reset` names the recovery).
	if (typeof v.nonce !== "string" || !v.nonce) return undefined;
	// The moved-out map and the halt must parse exactly (design #291 §3a): anything off
	// the shape rejects the file, fail closed.
	const movedOut = parseMovedOut(v.movedOut);
	if (movedOut === undefined) return undefined;
	const halt = parseHalt(v.halt);
	if (halt === undefined) return undefined;
	const claim = parseClaim(v.claim);
	if (claim === undefined) return undefined;
	if (v.npmProvenance !== undefined && typeof v.npmProvenance !== "boolean") return undefined;
	if (!Array.isArray(v.sessions) || !v.sessions.every((s) => parseSession(s) !== undefined)) return undefined;
	if (v.snapshot !== null && !isObject(v.snapshot)) return undefined;
	if (v.destructionSet !== null && parseDestructionSet(v.destructionSet) === undefined) return undefined;
	if (
		v.npmAck !== null &&
		!(
			isObject(v.npmAck) &&
			isIso(v.npmAck.acknowledgedAt) &&
			Array.isArray(v.npmAck.packages) &&
			v.npmAck.packages.every((p) => typeof p === "string")
		)
	)
		return undefined;
	if (!isObject(v.movedOut) || !isObject(v.rebuilt) || !Array.isArray(v.placeholders) || !isObject(v.restoreKinds)) return undefined;
	if (!Array.isArray(v.stepsAccepted) || !v.stepsAccepted.every(isCount)) return undefined;
	if (!isObject(v.delete) || !isObject(v.create)) return undefined;
	const stamp = (r: Record<string, unknown>): boolean =>
		(r.attempted === null || isIso(r.attempted)) && (r.confirmed === null || isIso(r.confirmed));
	if (!stamp(v.delete) || !stamp(v.create)) return undefined;
	return {
		oldId: v.oldId,
		oldName: v.oldName,
		newId: v.newId as ChainRecord["newId"],
		maxNumber: v.maxNumber,
		agent: v.agent,
		phase: v.phase as ChainPhase,
		...(v.npmProvenance !== undefined ? { npmProvenance: v.npmProvenance as boolean } : {}),
		nextNumber: v.nextNumber,
		offset: v.offset,
		sessions: v.sessions.map((s) => parseSession(s)!) as SessionRecord[],
		snapshot: (v.snapshot as ChainSnapshot | null) ?? null,
		destructionSet: v.destructionSet ? (parseDestructionSet(v.destructionSet) as DestructionSet) : null,
		npmAck: v.npmAck ? { acknowledgedAt: v.npmAck.acknowledgedAt as string, packages: [...(v.npmAck.packages as string[])] } : null,
		delete: {
			attempted: (v.delete as { attempted: string | null }).attempted,
			confirmed: (v.delete as { confirmed: string | null }).confirmed,
			...((v.delete as { retries?: number }).retries !== undefined ? { retries: (v.delete as { retries: number }).retries } : {})
		},
		create: v.create as ChainRecord["create"],
		movedOut,
		halt,
		claim,
		nonce: v.nonce as string,
		rebuilt: v.rebuilt as ChainRecord["rebuilt"],
		placeholders: [...v.placeholders],
		foreign: Array.isArray(v.foreign)
			? (v.foreign as unknown[]).flatMap((f) =>
					isObject(f) &&
					typeof (f as { number?: unknown }).number === "number" &&
					(typeof (f as { nodeId?: unknown }).nodeId === "string" || (f as { nodeId?: unknown }).nodeId === undefined)
						? [
								{
									...((f as { nodeId?: string }).nodeId !== undefined ? { nodeId: (f as { nodeId: string }).nodeId } : {}),
									number: (f as { number: number }).number,
									at: String((f as { at?: unknown }).at ?? "")
								}
							]
						: []
				)
			: [],
		restoreKinds: v.restoreKinds as ChainRecord["restoreKinds"],
		// The parsers return undefined on a malformed entry, and the caller rejects the
		// whole file (fail closed) before this object is ever built.
		waivedItems: parseWaivedItems(v.waivedItems) ?? {}, // the guard above rejected undefined already
		restoreFailures: parseRestoreFailures(v.restoreFailures) ?? {},
		secretAccess: parseSecretAccess(v.secretAccess) ?? null,
		onboarding: parseOnboarding(v.onboarding) ?? null,
		dispatches: Array.isArray(v.dispatches)
			? (v.dispatches as unknown[]).flatMap((d) =>
					isObject(d) &&
					typeof (d as { entry?: unknown }).entry === "string" &&
					typeof (d as { workflow?: unknown }).workflow === "string" &&
					typeof (d as { repo?: unknown }).repo === "string" &&
					typeof (d as { ref?: unknown }).ref === "string" &&
					((d as { runId?: unknown }).runId === null || typeof (d as { runId?: unknown }).runId === "number") &&
					typeof (d as { bound?: unknown }).bound === "boolean" &&
					typeof (d as { at?: unknown }).at === "string"
						? [
								{
									entry: (d as { entry: string }).entry,
									workflow: (d as { workflow: string }).workflow,
									repo: (d as { repo: string }).repo,
									ref: (d as { ref: string }).ref,
									runId: (d as { runId: number | null }).runId,
									bound: (d as { bound: boolean }).bound,
									at: (d as { at: string }).at
								}
							]
						: []
				)
			: [],
		settingsDiffAt: typeof v.settingsDiffAt === "string" ? v.settingsDiffAt : null,
		finishedAt: typeof v.finishedAt === "string" ? v.finishedAt : null,
		stepsAccepted: [...v.stepsAccepted]
	};
}

/** The waived restore items, per kind. A malformed entry rejects the file (fail closed). */
function parseWaivedItems(v: unknown): ChainRecord["waivedItems"] | undefined {
	if (v === undefined) return {};
	if (!isObject(v)) return undefined;
	const out: ChainRecord["waivedItems"] = {};
	for (const [kind, items] of Object.entries(v)) {
		if (!Array.isArray(items)) return undefined;
		const parsed: Array<{ item: string; reason: string }> = [];
		for (const item of items) {
			if (
				!isObject(item) ||
				typeof (item as { item?: unknown }).item !== "string" ||
				typeof (item as { reason?: unknown }).reason !== "string"
			)
				return undefined;
			const by = (item as { by?: unknown }).by;
			parsed.push({
				item: (item as { item: string }).item,
				reason: (item as { reason: string }).reason,
				...(by === "root" || by === "agent" ? { by } : {})
			});
		}
		out[kind] = parsed;
	}
	return out;
}

/** The broker-recorded restore failures, per kind. A malformed entry rejects the file. */
function parseRestoreFailures(v: unknown): ChainRecord["restoreFailures"] | undefined {
	if (v === undefined) return {};
	if (!isObject(v)) return undefined;
	const out: ChainRecord["restoreFailures"] = {};
	for (const [kind, items] of Object.entries(v)) {
		if (!Array.isArray(items)) return undefined;
		const parsed: Array<{ item: string; status: number; kind?: "mapping" | "protected-env" }> = [];
		for (const item of items) {
			if (
				!isObject(item) ||
				typeof (item as { item?: unknown }).item !== "string" ||
				typeof (item as { status?: unknown }).status !== "number"
			)
				return undefined;
			const failureKind = (item as { kind?: unknown }).kind;
			parsed.push({
				item: (item as { item: string }).item,
				status: (item as { status: number }).status,
				...(failureKind === "mapping" || failureKind === "protected-env" ? { kind: failureKind } : {})
			});
		}
		out[kind] = parsed;
	}
	return out;
}

/** The org secret-access record. A malformed entry rejects the file. */
function parseSecretAccess(v: unknown): ChainRecord["secretAccess"] | undefined {
	if (v === undefined || v === null) return null;
	if (!isObject(v) || typeof (v as { at?: unknown }).at !== "string") return undefined;
	if (!Array.isArray((v as { done?: unknown }).done)) return undefined;
	const done: Array<{ kind: string; name: string; gone: boolean }> = [];
	for (const d of (v as { done: unknown[] }).done) {
		if (!isObject(d) || typeof (d as { kind?: unknown }).kind !== "string" || typeof (d as { name?: unknown }).name !== "string")
			return undefined;
		done.push({ kind: (d as { kind: string }).kind, name: (d as { name: string }).name, gone: (d as { gone?: unknown }).gone === true });
	}
	return { at: (v as { at: string }).at, done };
}

/** The onboarding run's record. A malformed entry rejects the file. */
function parseOnboarding(v: unknown): ChainRecord["onboarding"] | undefined {
	if (v === undefined || v === null) return null;
	if (!isObject(v)) return undefined;
	const o = v as { workflow?: unknown; repo?: unknown; runId?: unknown; bound?: unknown; dispatchedAt?: unknown };
	if (
		typeof o.workflow !== "string" ||
		typeof o.repo !== "string" ||
		(o.runId !== null && typeof o.runId !== "number") ||
		typeof o.bound !== "boolean" ||
		typeof o.dispatchedAt !== "string"
	)
		return undefined;
	return { workflow: o.workflow, repo: o.repo, runId: o.runId, bound: o.bound, dispatchedAt: o.dispatchedAt };
}

/** The moved-out map: every entry must be a number, a known resolution, and (when set)
 * a string creation time and a numeric landing. Anything else rejects the file. */
function parseMovedOut(v: unknown): ChainRecord["movedOut"] | undefined {
	if (!isObject(v)) return undefined;
	const out: ChainRecord["movedOut"] = {};
	for (const [key, value] of Object.entries(v)) {
		if (!isObject(value)) return undefined;
		const m = value as { originalNumber?: unknown; resolution?: unknown; createdAt?: unknown; landedNumber?: unknown };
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
		out[key] = {
			originalNumber: m.originalNumber,
			resolution: m.resolution,
			...(m.createdAt !== undefined ? { createdAt: m.createdAt } : {}),
			...(m.landedNumber !== undefined ? { landedNumber: m.landedNumber } : {})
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
	const c = v as { number?: unknown; intent?: unknown; at?: unknown };
	if (!isCount(c.number)) return undefined;
	if (c.intent !== "transfer-back" && c.intent !== "rebuild" && c.intent !== "placeholder") return undefined;
	if (typeof c.at !== "string" || c.at === "") return null;
	return { number: c.number, intent: c.intent, at: c.at };
}

/** The halt record: the shape the resume applies must be exactly the design's. */
function parseHalt(v: unknown): ChainRecord["halt"] | undefined {
	if (v === null || v === undefined) return null;
	if (!isObject(v)) return undefined;
	const h = v as {
		at?: unknown;
		reason?: unknown;
		kind?: unknown;
		intent?: unknown;
		expected?: unknown;
		landed?: unknown;
		nodeId?: unknown;
		originalNumber?: unknown;
	};
	if (typeof h.at !== "string" || !h.at || typeof h.reason !== "string" || !h.reason) return undefined;
	if (h.kind !== "foreign" && h.kind !== "gone" && h.kind !== "shift" && h.kind !== "squat") return undefined;
	if (h.intent !== undefined && h.intent !== "transfer-back" && h.intent !== "rebuild" && h.intent !== "placeholder") return undefined;
	if (h.expected !== undefined && (typeof h.expected !== "number" || !Number.isInteger(h.expected))) return undefined;
	if (h.landed !== undefined && (typeof h.landed !== "number" || !Number.isInteger(h.landed))) return undefined;
	if (h.nodeId !== undefined && typeof h.nodeId !== "string") return undefined;
	if (h.originalNumber !== undefined && (typeof h.originalNumber !== "number" || !Number.isInteger(h.originalNumber))) return undefined;
	return {
		at: h.at,
		reason: h.reason,
		kind: h.kind,
		...(h.intent !== undefined ? { intent: h.intent } : {}),
		...(h.expected !== undefined ? { expected: h.expected } : {}),
		...(h.landed !== undefined ? { landed: h.landed } : {}),
		...(h.nodeId !== undefined ? { nodeId: h.nodeId } : {}),
		...(h.originalNumber !== undefined ? { originalNumber: h.originalNumber } : {})
	};
}

function parseScrub(v: unknown): ScrubRecord | undefined {
	if (!isObject(v) || typeof v.scrubId !== "string" || !v.scrubId || typeof v.tokenHash !== "string") return undefined;
	if (v.holdingLock !== null && !(isObject(v.holdingLock) && typeof v.holdingLock.scrubId === "string" && isIso(v.holdingLock.acquiredAt)))
		return undefined;
	if (!Array.isArray(v.chains) || !v.chains.every((c) => parseChain(c) !== undefined)) return undefined;
	return {
		scrubId: v.scrubId,
		tokenHash: v.tokenHash,
		holdingLock: (v.holdingLock as ScrubRecord["holdingLock"]) ?? null,
		chains: v.chains.map((c) => parseChain(c)!) as ChainRecord[]
	};
}

function parseReservation(v: unknown): ScrubReservation | null | undefined {
	if (v === null) return null;
	if (!isObject(v)) return undefined;
	const common: ReservationCommon = {
		id: v.id as string,
		kind: v.kind as ReservationKind,
		owner: v.owner as string,
		repo: v.repo as string,
		repoId: v.repoId as number,
		agent: v.agent as string,
		connectionId: v.connectionId as string,
		session: v.session as string,
		tokenHash: v.tokenHash as string,
		createdAt: v.createdAt as string,
		expiresAt: v.expiresAt as string,
		...(v.spentAt !== undefined ? { spentAt: v.spentAt as string } : {})
	};
	for (const [key, value] of Object.entries(common)) {
		if (key === "repoId") continue; // the one non-string: checked as a count below
		if (typeof value !== "string" || !value) return undefined;
	}
	if (common.spentAt !== undefined && !isIso(common.spentAt)) return undefined;
	// The id is the identity that matters (design #291 §3): a reservation without it (an old
	// file) rejects, like any other shape drift.
	if (!isCount(common.repoId)) return undefined;
	if (common.kind !== "open" && common.kind !== "delete" && common.kind !== "npm_ack") return undefined;
	if (!isIso(common.createdAt) || !isIso(common.expiresAt)) return undefined;
	const set = parseDestructionSet(v.destructionSet);
	if (common.kind === "open") {
		if (!isObject(v.budgets)) return undefined;
		const budgets: Record<string, number> = {};
		for (const [name, n] of Object.entries(v.budgets)) {
			if (!isCount(n)) return undefined;
			budgets[name] = n;
		}
		if (!isCount(v.sessionLengthSeconds) || !set || typeof v.continuation !== "boolean") return undefined;
		// The share is fixed at reserve (design #291 §3) and rides on the reservation.
		if (!(typeof v.globalShare === "number" && Number.isFinite(v.globalShare) && v.globalShare > 0)) return undefined;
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
		return { ...common, kind: "delete", issueCount: v.issueCount, npmProvenance: v.npmProvenance, destructionSet: set };
	}
	if (!Array.isArray(v.packages) || !v.packages.every((p) => typeof p === "string") || !set) return undefined;
	return { ...common, kind: "npm_ack", packages: [...v.packages], destructionSet: set };
}

/**
 * Validate a parsed store file. The top-level contract is checked in full; a malformed
 * scrub, chain, session, destruction set or reservation rejects the file, and the daemon
 * fails closed for scrub only (src/scrub/store.ts). Unknown extra keys are ignored.
 */
export function parseScrubState(raw: unknown): ScrubState | undefined {
	if (!isObject(raw) || raw.version !== 1 || !isCount(raw.clockFloorMs) || !isCount(raw.cooldownUntilMs)) return undefined;
	const reservation = parseReservation(raw.reservation);
	if (reservation === undefined) return undefined;
	if (!isObject(raw.scrubs)) return undefined;
	const scrubs: Record<string, ScrubRecord> = {};
	for (const [id, record] of Object.entries(raw.scrubs)) {
		const s = parseScrub(record);
		// The key must agree with the record's id: a renamed key would orphan the scrub.
		if (!s || s.scrubId !== id) return undefined;
		scrubs[id] = s;
	}
	return { version: 1, clockFloorMs: raw.clockFloorMs, cooldownUntilMs: raw.cooldownUntilMs, reservation, scrubs };
}

/** Whether `v` is a well-formed version 1 scrub state: the same acceptance as {@link parseScrubState}. */
export function validScrubState(v: unknown): v is ScrubState {
	return parseScrubState(v) !== undefined;
}

/** The effective now for expiry and cooldown checks: the larger of the floor and now (§3a). */
export function effectiveNow(state: ScrubState, now: number): number {
	return Math.max(state.clockFloorMs, now);
}
