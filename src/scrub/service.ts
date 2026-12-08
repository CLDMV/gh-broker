/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/service.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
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

import { randomBytes } from "node:crypto";
import { audit } from "../audit.ts";
import { OtpRefusal, type Caller, type OtpAudit } from "../types.ts";
import type { ScrubAudit, ScrubCallOutcome, ScrubVerbs } from "../router-core.ts";
import { SCRUB_ACTIONS, SCRUB_ACTION_ARG, SCRUB_ACTION_NAMES, SCRUB_BUDGETS, SCRUB_TOOL } from "../core/verbs/scrub/actions.ts";
import type { ScrubStore } from "./store.ts";
import type { ScrubRepoIds } from "./setup.ts";
import {
	effectiveNow,
	type ChainRecord,
	type DestructionSet,
	type ScrubReservation,
	type ScrubState,
	type SessionRecord
} from "./types.ts";
import type { RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import type { HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import type { ScrubGithub } from "./github.ts";
import {
	countLiveSessions,
	destructionGrown,
	globalShare,
	hashToken,
	nextStepBoundary,
	remainingReservations,
	reserveResult,
	sessionIsLive,
	sessionLengthSeconds,
	sessionLiveUntil,
	scrubLimits,
	type ScrubLimits
} from "./reservations.ts";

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

/** What a host injects: the gate and GitHub reads are the daemon's; clock and sleep are the tests'. */
export interface ScrubServiceOptions {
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
}

/** What the open's section hands back: the tool result, its audit context, the OTP audit, and the marker to write. */
interface OpenOutcome {
	result: Record<string, unknown>;
	audit: ScrubAudit;
	otp: OtpAudit;
	marker: { content: HoldingMarker; sha?: string } | undefined;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);
const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * The daemon's concrete scrub service — the host implementation of the {@link ScrubVerbs}
 * seam. It owns the store, and works by repo id (design #291 §3): the resolved identities
 * arrive through `repoIds` once the startup id check settles.
 */
export class ScrubService implements ScrubVerbs {
	readonly store: ScrubStore;
	/** The resolved identities, or undefined until the startup id check settles. */
	readonly repoIds: () => ScrubRepoIds | undefined;
	/** Why the ids aren't usable yet ("resolving repo ids", or the failure), or undefined. */
	readonly idProblem: () => string | undefined;
	private readonly gate?: ScrubServiceOptions["gate"];
	private readonly github?: ScrubGithub;
	private readonly limits: ScrubLimits;
	private readonly now: () => number;
	private readonly sleep: (ms: number) => Promise<void>;
	/** Last reserve-refusal audit per connection, for the one-row-per-minute coalescing (§3b). */
	private readonly refusalAudits = new Map<string, number>();
	/**
	 * Reservations whose code was spent but whose spend could not be recorded durably: every
	 * later consume is refused in-process (the disk may still hold them pending). Process-local.
	 */
	private readonly burned = new Set<string>();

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
		this.github = options.github;
		this.limits = options.limits ?? scrubLimits();
		this.now = options.now ?? Date.now;
		this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	}

	async handle(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const action = typeof rawArgs[SCRUB_ACTION_ARG] === "string" ? rawArgs[SCRUB_ACTION_ARG] : undefined;
		if (action === undefined) {
			throw new Error(
				`scrub requires "${SCRUB_ACTION_ARG}": call scrub({ ${SCRUB_ACTION_ARG}: "help" }) for every action with its schema and budget`
			);
		}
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
		if (!read.ok) {
			throw new Error(
				`scrub is unavailable: its state file (${this.store.path}) is unreadable or corrupt. Ask the user to run "sudo gh-broker scrub reset" on the host, or "sudo gh-broker scrub import <file>" to restore the old state. Nothing was run.`
			);
		}
		switch (action) {
			case "help":
				return { result: { actions: SCRUB_ACTIONS }, audit: { action } };
			case "session_status":
				return { result: this.sessionStatus(caller), audit: { action } };
			case "pending":
				return this.pending(rawArgs);
			case "reserve":
				return this.reserve(rawArgs, caller);
			case "cancel":
				return this.cancel(rawArgs, caller);
			case "session_open":
				return this.sessionOpen(rawArgs, caller);
			default:
				// Refused, never silently ignored: an unimplemented action name is a bug or an
				// older agent, and both deserve the straight answer.
				if (!SCRUB_ACTION_NAMES.has(action))
					throw new Error(
						`scrub action "${action}" is not one of this broker's scrub actions; scrub({ ${SCRUB_ACTION_ARG}: "help" }) lists them`
					);
				throw new Error(`scrub action "${action}" is not implemented yet`);
		}
	}

	/** The effective now for expiry and cooldown checks: the larger of the store's floor and this clock. */
	private effectiveNow(state: ScrubState): number {
		return effectiveNow(state, this.now());
	}

	/** A usable state, re-read inside the section; the dispatcher checked it, so this fails closed only on a race. */
	private mustRead(): ScrubState {
		const read = this.store.read();
		if (!read.ok)
			throw new ScrubRefusal(`scrub's state file became unreadable: ask the user to run "sudo gh-broker scrub reset". Nothing was run.`);
		return read.state;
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
		// cooldown that follows (from the expiry itself) is what this check then reports.
		const pending = state.reservation && Date.parse(state.reservation.expiresAt) > now ? state.reservation : undefined;
		if (pending) {
			const r = pending;
			const key = `${caller.connection ?? ""}:reserve`;
			const last = this.refusalAudits.get(key) ?? 0;
			const coalesced = now - last < 60_000;
			this.refusalAudits.set(key, now);
			throw new ScrubRefusal(
				`a reservation is already pending: ${r.kind} ${r.owner}/${r.repo} for agent ${r.agent} (session ${r.session}, self-reported), reserved ${r.createdAt}, expires ${r.expiresAt} — the slot is global. Nothing was reserved.`,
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
		if (now < state.cooldownUntilMs) {
			throw new ScrubRefusal(
				`the reservation slot is cooling down until ${iso(state.cooldownUntilMs)}: a code generated for an earlier reservation could still be valid. Nothing was reserved.`,
				{ scrub: { action: "reserve" } }
			);
		}
	}

	/** Every unfinished chain whose name or id matches, across all scrubs (design #291 §3, one unfinished chain per repo). */
	private findChains(state: ScrubState, fullName: string, repoId: number): Array<{ scrubId: string; chain: ChainRecord }> {
		const name = fullName.toLowerCase();
		const out: Array<{ scrubId: string; chain: ChainRecord }> = [];
		for (const scrub of Object.values(state.scrubs))
			for (const chain of scrub.chains) {
				if (chain.phase === "finished" || chain.phase === "aborted") continue;
				if (chain.oldName.toLowerCase() === name || chain.oldId === repoId || (chain.newId !== null && chain.newId === repoId))
					out.push({ scrubId: scrub.scrubId, chain });
			}
		return out;
	}

	private parseBudgets(v: unknown): Record<string, number> {
		if (typeof v !== "object" || v === null || Array.isArray(v))
			throw new ScrubRefusal('scrub reserve kind "open" needs "budgets": one non-negative integer per budget name', {
				scrub: { action: "reserve" }
			});
		const out: Record<string, number> = {};
		for (const [name, n] of Object.entries(v as Record<string, unknown>)) {
			if (!SCRUB_BUDGETS.has(name))
				throw new ScrubRefusal(`budget "${name}" is not one of this broker's scrub budgets (${[...SCRUB_BUDGETS].sort().join(", ")})`, {
					scrub: { action: "reserve" }
				});
			if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
				throw new ScrubRefusal(`budget "${name}" must be a non-negative integer`, { scrub: { action: "reserve" } });
			out[name] = n;
		}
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
			throw new ScrubRefusal('scrub reserve needs a "kind": "open" (delete and npm_ack come later)', { scrub: { action: "reserve" } });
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
		if (rawArgs.continuation !== undefined && typeof rawArgs.continuation !== "boolean")
			throw new ScrubRefusal('scrub reserve "continuation" must be a boolean', { scrub: { action: "reserve" } });
		const continuation = rawArgs.continuation === true;
		if (rawArgs.budgets === undefined)
			throw new ScrubRefusal('scrub reserve kind "open" needs "budgets"', { scrub: { action: "reserve" } });
		const budgets = this.parseBudgets(rawArgs.budgets);
		const sum = Object.values(budgets).reduce((a, b) => a + b, 0);
		if (sum > this.limits.maxOps)
			throw new ScrubRefusal(
				`the budgets sum to ${sum}, over scrub.maxOps (${this.limits.maxOps}) — the plan's counts plus headroom must fit`,
				{ scrub: { action: "reserve" } }
			);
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

		const identity = await github.identity(fullName);
		if (!identity)
			throw new ScrubRefusal(
				`scrub reserve: no repo at ${fullName} (or the scrub credential cannot see it). The reservation arguments are the user's view — check the name. Nothing was reserved.`,
				{ scrub: { action: "reserve", target: fullName } }
			);
		if (identity.fullName.toLowerCase() !== fullName.toLowerCase())
			throw new ScrubRefusal(
				`scrub reserve: ${fullName} redirects to ${identity.fullName} — a rename. Reserve the canonical name. Nothing was reserved.`,
				{ scrub: { action: "reserve", target: fullName } }
			);
		const ids = this.repoIds();
		if (!ids)
			throw new ScrubRefusal("the repo ids are not resolved (the id gate passed, but the closure raced) — refusing fail closed", {
				scrub: { action: "reserve" }
			});
		if (identity.id === ids.holdingId || ids.protectedIds.has(identity.id))
			throw new ScrubRefusal(
				`scrub reserve: ${fullName} (id ${identity.id}) is the holding repo or a protected repo — it is never scrubbed. Nothing was reserved.`,
				{ scrub: { action: "reserve", target: `${fullName} (id ${identity.id})` } }
			);
		let destruction: DestructionSet;
		try {
			destruction = await github.destructionSet(fullName);
		} catch (err) {
			throw new ScrubRefusal(
				`scrub reserve: the destruction set could not be read (${(err as Error).message}) — the user's code acknowledges what the broker read, so nothing is reserved until it reads.`,
				{ scrub: { action: "reserve", target: fullName } }
			);
		}
		const tokenHash = hashToken(token);

		const claimed = await this.store.run(() => {
			let state = this.mustRead();
			state = this.lapse(state);
			const now = this.effectiveNow(state);
			// notBefore compares a code's step against the FLOOR-derived createdAt; when the
			// real clock is behind the floor, every code generated now could never pass, so
			// refuse instead of selling a reservation whose codes can't work (design #291 review).
			if (this.now() < state.clockFloorMs)
				throw new ScrubRefusal(
					`the broker's clock (${iso(this.now())}) is behind the store's clock floor (${iso(state.clockFloorMs)}) — a code generated now could never pass the reservation's notBefore; fix the clock. Nothing was reserved.`,
					{ scrub: { action: "reserve" } }
				);
			this.checkSlotFree(state, caller);
			// One unfinished chain per repo (design #291 §3): a first open needs a repo with
			// none; a continuation resolves exactly its own chain, under its own scrub id.
			const found = this.findChains(state, fullName, identity.id);
			let chain: ChainRecord | undefined;
			if (continuation) {
				const mine = found.filter((f) => f.scrubId === scrubId);
				if (mine.length !== 1)
					throw new ScrubRefusal(
						found.length === 0
							? `no unfinished chain of scrub ${scrubId} at ${fullName} — a continuation names an existing chain`
							: `the unfinished chain at ${fullName} belongs to scrub ${found[0]!.scrubId}, not ${scrubId}`,
						{ scrub: { action: "reserve", target: fullName } }
					);
				chain = mine[0]!.chain;
				if (chain.agent !== caller.user)
					throw new ScrubRefusal(`the chain at ${fullName} belongs to agent ${chain.agent}, not ${caller.user}`, {
						scrub: { action: "reserve", target: fullName }
					});
			} else if (found.length > 0) {
				throw new ScrubRefusal(
					`${fullName} (id ${identity.id}) already has an unfinished scrub chain (scrub ${found[0]!.scrubId}, phase ${found[0]!.chain.phase}) — one unfinished chain per repo. Nothing was reserved.`,
					{ scrub: { action: "reserve", target: `${fullName} (id ${identity.id})` } }
				);
			}
			const existing = state.scrubs[scrubId];
			if (existing && existing.tokenHash !== tokenHash)
				throw new ScrubRefusal(`scrub ${scrubId} already exists with a different scrub token`, {
					scrub: { action: "reserve", target: fullName }
				});
			const share = globalShare(this.limits.hourlyWriteCap, countLiveSessions(state, now));
			const length = sessionLengthSeconds(budgets, remainingReservations(chain), share, this.limits);
			const createdAt = nextStepBoundary(now);
			const reservation: ScrubReservation = {
				id: randomBytes(6).toString("hex"),
				kind: "open",
				owner,
				repo,
				repoId: identity.id,
				agent: caller.user,
				connectionId: caller.connection!,
				session,
				tokenHash,
				createdAt: iso(createdAt),
				expiresAt: iso(createdAt + this.limits.reservationSeconds * 1000),
				scrubId,
				budgets,
				sessionLengthSeconds: length,
				continuation,
				globalShare: share,
				destructionSet: destruction
			};
			this.store.write({ ...state, reservation });
			const audit: ScrubAudit = {
				action: "reserve",
				scrubId,
				...(chain ? { chain: chain.oldName } : {}),
				session,
				target: `${fullName} (id ${identity.id})`
			};
			return { reservation, createdAt, identity, chain, audit };
		});

		// The mutex is released: the wait runs outside it, so other sessions' ops never stall.
		await this.sleep(Math.max(0, claimed.createdAt - this.now()));
		return {
			result: reserveResult({ reservation: claimed.reservation, identity: claimed.identity, budgets, chainPhase: claimed.chain?.phase }),
			audit: claimed.audit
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
			if (r.id !== reservationId) throw new ScrubRefusal(`no pending reservation with id ${reservationId}`, { scrub: cancelContext });
			if (caller.user !== r.agent) throw new ScrubRefusal(`the pending reservation belongs to agent ${r.agent}`, { scrub: cancelContext });
			if (r.tokenHash !== tokenHash)
				throw new ScrubRefusal("the scrub token does not match the pending reservation", { scrub: cancelContext });
			// The slot stays held until the reservation's original expiry (every reservation the
			// user has seen holds the slot that long), then the cooldown runs (design #291 §3b, H1).
			const cooldownUntil = Date.parse(r.expiresAt) + this.limits.cooldownSeconds * 1000;
			this.store.write({ ...state, reservation: null, cooldownUntilMs: cooldownUntil });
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
					cooldownUntil: iso(cooldownUntil)
				},
				audit
			};
		});
	}

	/** `pending` (design #291 §3b): the slot's holder; the reservation id only for the right scrub token. */
	private pending(rawArgs: Record<string, unknown>): ScrubCallOutcome {
		const state = this.mustRead();
		const r = state.reservation;
		if (!r) return { result: { reservation: null }, audit: { action: "pending" } };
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
			return { result: { reservation: view }, audit: { action: "pending", session: r.session, target: `${r.owner}/${r.repo}` } };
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
			result: { reservation: { ...view, id: r.id } },
			audit: { action: "pending", ...(r.kind === "open" ? { scrubId: r.scrubId } : {}), session: r.session, target: `${r.owner}/${r.repo}` }
		};
	}

	/** `session_status` (design #291 §3): the caller's chains — no connection id anywhere. */
	private sessionStatus(caller: Caller): unknown {
		const state = this.mustRead();
		const now = this.effectiveNow(state);
		const chains = [];
		for (const scrub of Object.values(state.scrubs)) {
			for (const chain of scrub.chains) {
				if (chain.agent !== caller.user) continue;
				const current = chain.sessions.at(-1);
				const live = current && sessionIsLive(chain, current, state, now) ? current : undefined;
				chains.push({
					scrubId: scrub.scrubId,
					repo: chain.oldName,
					repoId: chain.oldId,
					phase: chain.phase,
					nextNumber: chain.nextNumber,
					maxNumber: chain.maxNumber,
					expiry: live ? iso(sessionLiveUntil(chain, live, state)) : null,
					globalShare: live?.globalShare ?? null,
					budgets: live
						? Object.entries(live.declared).map(([name, declared]) => ({
								name,
								declared,
								used: declared - (live.remaining[name] ?? 0),
								remaining: live.remaining[name] ?? 0
							}))
						: [],
					snapshotKinds: chain.snapshot ? Object.keys(chain.snapshot.kinds) : [],
					pendingReservation: this.pendingForChain(state, scrub.scrubId, chain)
				});
			}
		}
		return { chains };
	}

	/** The pending reservation's user-facing part for one chain, or null. Never the connection id. */
	private pendingForChain(state: ScrubState, scrubId: string, chain: ChainRecord): Record<string, unknown> | null {
		const r = state.reservation;
		if (!r) return null;
		const byName = `${r.owner}/${r.repo}`.toLowerCase() === chain.oldName.toLowerCase();
		if (r.kind === "open") {
			if (r.scrubId !== scrubId || !r.continuation || !byName) return null;
		} else if (!byName) return null;
		return { kind: r.kind, session: r.session, expiresAt: r.expiresAt };
	}

	/**
	 * `session_open` (design #291 §3b/§4/§4a): consume the open reservation and open the
	 * chain's next session. The binding is three-way — the reservation's session name
	 * (exact), the reserving broker connection and the scrub token — and the name is
	 * checked before the code is spent. Following reserve's pattern, the GitHub reads run
	 * OUTSIDE the store mutex (each bounded by its timeout, each failure voiding through a
	 * short section), and the mutex is taken only for the re-checks, the code spend and the
	 * writes — so a slow read can never wedge another session's ops.
	 *
	 * The code's spend is recorded durably BEFORE the open's own write: once
	 * `authorizeOnce` has accepted a code, the reservation can never be consumed again,
	 * whatever happens to the open — a failed final write leaves a spent reservation that
	 * every later consume refuses. If even the spend record cannot be written, the
	 * reservation is burned in-process and voided.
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
			throw new ScrubRefusal('scrub\'s state file became unreadable: ask the user to run "sudo gh-broker scrub reset". Nothing was run.', {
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
		if (r.id !== reservationId) throw new ScrubRefusal(`no pending reservation with id ${reservationId}`, { scrub: pendingContext });
		if (r.tokenHash !== tokenHash)
			throw new ScrubRefusal("the scrub token does not match the pending reservation", { scrub: pendingContext });
		// From here the caller is legitimate: every refusal voids the reservation (design #291 §3b, H2)
		// — through a short mutex section, never across I/O.
		const context: ScrubAudit = {
			action: "session_open",
			...(r.kind === "open" ? { scrubId: r.scrubId } : {}),
			session: r.session,
			target: `${r.owner}/${r.repo}`
		};
		const refuse: (message: string, otpAudit?: OtpAudit) => Promise<never> = (message, otpAudit) =>
			this.voidAndRefuse(r.id, message, context, otpAudit);
		// A spent reservation (its code was accepted but the open failed) is never consumable
		// again — on disk when the spend record landed, in-process when it could not.
		if (this.burned.has(r.id) || r.spentAt !== undefined)
			await refuse("this reservation's code was already spent (an earlier open failed after the spend); reserve again");
		if (r.kind !== "open")
			await refuse(`reservation ${r.id} is a ${r.kind} reservation, not an open one — an open code never deletes or acks`);
		// (await-refuse cannot narrow, so the open-typed view is pinned explicitly.)
		const openReservation = r as ScrubReservation & { kind: "open" };
		if (caller.user !== r.agent) await refuse(`the reservation belongs to agent ${r.agent}, not ${caller.user}`);
		if (!caller.connection || caller.connection !== r.connectionId)
			await refuse(
				"the reservation is bound to the connection that reserved it — a reconnect or another session cannot consume it; recover it with pending + cancel"
			);
		// The session name, exact, before the code is spent (design #291 §3b).
		if (sessionName !== r.session)
			await refuse(`the session name does not match the reservation — the reserve was made for "${r.session}" (self-reported)`);

		// The reads, outside the mutex (fix: up to five of them used to hold it).
		const fullName = `${r.owner}/${r.repo}`;
		const destruction = await this.readForOpen(
			r.id,
			context,
			() => github.destructionSet(fullName),
			(err) => `the destruction set could not be re-read (${err.message})`
		);
		const identity = await this.readForOpen(
			r.id,
			context,
			() => github.identity(fullName),
			(err) => `the repo could not be re-read at open (${err.message})`
		);
		if (!identity || identity.fullName.toLowerCase() !== fullName.toLowerCase())
			await refuse(`the repo could not be re-read as ${fullName} at open`);
		// The id is the reservation's anchor (design #291 §3): a delete and recreate of the
		// name inside the hold must not spend the code against the squatter. (identity is
		// defined here at runtime; the checks above refused the undefined case.)
		if (identity!.id !== openReservation.repoId)
			await refuse(
				`the live repo at ${fullName} is id ${identity!.id}, not the reserved id ${openReservation.repoId} — the name changed hands since the reserve`
			);
		// The holding reads only when the lock is not already held: a continuation whose
		// scrub holds the lock must not have a failed read void it for nothing.
		const lockHeld = pre.state.scrubs[openReservation.scrubId]?.holdingLock != null;
		const issues = lockHeld
			? undefined
			: await this.readForOpen(
					r.id,
					context,
					() => github.holdingIssues(),
					(err) => `the holding repo's issue count could not be read (${err.message})`
				);
		const marker = lockHeld
			? undefined
			: await this.readForOpen(
					r.id,
					context,
					() => github.holdingMarker(),
					(err) => `the holding lock marker could not be read (${err.message})`
				);
		// A first open also reads the chain's maxNumber (design #291 §3) — outside the mutex.
		const maxNumber = openReservation.continuation
			? undefined
			: await this.readForOpen(
					r.id,
					context,
					() => github.maxIssueNumber(fullName),
					(err) => `the repo's highest issue number could not be read (${err.message})`
				);

		// ---- The short section: re-check, spend, record the spend, write the open.
		let opened: OpenOutcome;
		try {
			opened = await this.openSection(caller, sessionName, otp, r, context, fullName, destruction, identity!, issues, marker, maxNumber);
		} catch (err) {
			// A burned reservation (its code spent but not durably recordable) is voided from
			// OUTSIDE the section; the original refusal is what the caller sees either way.
			if (err instanceof ScrubRefusal && this.burned.has(r.id)) {
				const voided = await this.voidReservation(r.id).catch(() => false);
				if (!voided)
					console.error(`gh-broker: the burned reservation ${r.id} could not be voided; every consume of it is refused in-process`);
			}
			throw err;
		}

		// The marker write (design #291 §4a): after the store and outside the store mutex,
		// with a failed write logged, retried once, and never blocking the scrub.
		if (opened.marker) {
			try {
				await github.writeHoldingMarker(opened.marker.content, opened.marker.sha);
			} catch (err) {
				console.error(`gh-broker: the SCRUB-LOCK.json marker write failed (${(err as Error).message}); retrying once`);
				try {
					await github.writeHoldingMarker(opened.marker.content, opened.marker.sha);
				} catch (retryErr) {
					console.error(
						`gh-broker: the SCRUB-LOCK.json marker write failed again (${(retryErr as Error).message}); the scrub continues, the marker is written at the next phase change`
					);
				}
			}
		}
		return { result: opened.result, audit: opened.audit, otp: opened.otp };
	}

	/**
	 * The open's store section: the re-checks, the code spend, the durable spend record and
	 * the consume+open write. Short by construction — every GitHub read ran outside the
	 * mutex; the only other write inside is the gate's own state file.
	 */
	private async openSection(
		caller: Caller,
		sessionName: string,
		otp: unknown,
		r: ScrubReservation,
		context: ScrubAudit,
		fullName: string,
		destruction: DestructionSet,
		identity: RepoIdentity,
		issues: number | undefined,
		marker: { sha: string; content: HoldingMarker } | undefined,
		maxNumber: number | undefined
	): Promise<OpenOutcome> {
		return this.store.run(async () => {
			let state = this.mustRead();
			state = this.lapse(state);
			const now = this.effectiveNow(state);
			const r2 = state.reservation;
			if (!r2 || r2.id !== r.id)
				throw new ScrubRefusal("no reservation is pending — it cleared while the checks ran; nothing was spent", { scrub: context });
			// The spent check runs HERE, under the mutex: two interleaved opens with the first
			// one's final write failing must not let the second through (its phase-A snapshot
			// predates the spend, so only the section sees the durable spentAt).
			if (this.burned.has(r2.id) || r2.spentAt !== undefined)
				this.voidHere(state, "this reservation's code was already spent (an earlier open failed after the spend); reserve again", context);
			// The re-checks (the reads ran outside the mutex, so the state may have moved).
			const refuseHere: (message: string, otpAudit?: OtpAudit) => never = (message, otpAudit) =>
				this.voidHere(state, message, context, otpAudit);
			if (r2.kind !== "open")
				refuseHere(`reservation ${r2.id} is a ${r2.kind} reservation, not an open one — an open code never deletes or acks`);
			if (caller.user !== r2.agent) refuseHere(`the reservation belongs to agent ${r2.agent}, not ${caller.user}`);
			if (!caller.connection || caller.connection !== r2.connectionId)
				refuseHere(
					"the reservation is bound to the connection that reserved it — a reconnect or another session cannot consume it; recover it with pending + cancel"
				);
			// The session name, exact, before the code is spent (design #291 §3b).
			if (sessionName !== r2.session)
				refuseHere(`the session name does not match the reservation — the reserve was made for "${r2.session}" (self-reported)`);
			if (identity.id !== r2.repoId)
				refuseHere(
					`the live repo at ${fullName} is id ${identity.id}, not the reserved id ${r2.repoId} — the name changed hands since the reserve`
				);
			if (destructionGrown(r2.destructionSet, destruction))
				refuseHere("the destruction set grew since the reserve — reserve again so the user sees the new set");

			// The code: one from the SCRUB seed, spent at once. The gate writes its own state
			// first (§3a's order: OTP state, then the store, then GitHub). Every refusal — a
			// bad, spent or too-old code included — voids the reservation, and carries the
			// gate's audit fields (otp: "single-use") onto the row.
			let otpAudit: OtpAudit;
			try {
				otpAudit = this.gate!.authorizeOnce!("session_open", otp, caller.user, Date.parse(r2.createdAt));
			} catch (err) {
				refuseHere(`the code was refused: ${(err as Error).message}`, err instanceof OtpRefusal ? err.audit : undefined);
			}

			// The durable spend record: write #1 marks the reservation spent, so once a code
			// has been accepted it can never be consumed again — a failed open write (write
			// #2) leaves a SPENT reservation that every later consume refuses.
			const spent: ScrubReservation = { ...r2, spentAt: iso(now) };
			try {
				this.store.write({ ...state, reservation: spent });
			} catch (err) {
				// No nested store.run here (it would deadlock on the mutex): burn in-process,
				// throw, and void from OUTSIDE the section (the caller's catch does it).
				this.burned.add(r2.id);
				throw new ScrubRefusal(
					`the code was spent, but the spend could not be recorded (${(err as Error).message}) — every consume of this reservation is refused; reserve again`,
					{ scrub: context, ...(otpAudit ? { otp: otpAudit } : {}) }
				);
			}

			// The chain (design #291 §3/§4): a continuation resolves its own chain; a first
			// open needs a repo with no unfinished chain anywhere.
			const found = this.findChains(state, fullName, identity.id);
			const existing = state.scrubs[r2.scrubId];
			let chain: ChainRecord;
			let record: {
				scrubId: string;
				tokenHash: string;
				holdingLock: { scrubId: string; acquiredAt: string } | null;
				chains: ChainRecord[];
			};
			if (r2.continuation) {
				const mine = found.filter((f) => f.scrubId === r2.scrubId);
				if (mine.length !== 1)
					refuseHere(
						found.length === 0
							? `no unfinished chain of scrub ${r2.scrubId} at ${fullName} — a continuation names an existing chain`
							: `the unfinished chain at ${fullName} belongs to scrub ${found[0]!.scrubId}, not ${r2.scrubId}`
					);
				const foundChain = mine[0]!.chain;
				if (foundChain.agent !== caller.user) refuseHere(`the chain belongs to agent ${foundChain.agent}`);
				if (identity.id !== foundChain.oldId && !(foundChain.newId !== null && identity.id === foundChain.newId))
					refuseHere(`the live repo (id ${identity.id}) is neither the chain's old id (${foundChain.oldId}) nor its new id`);
				chain = { ...foundChain, sessions: [...foundChain.sessions, buildSession(r2, now)] };
				// The chain was found under this scrub, so the scrub record exists; fresh copies,
				// so a failed write leaves the state exactly as it was.
				record = { ...existing!, chains: existing!.chains.map((c) => (c === foundChain ? chain : c)) };
			} else {
				if (found.length > 0)
					refuseHere(
						`${fullName} already has an unfinished scrub chain (scrub ${found[0]!.scrubId}, phase ${found[0]!.chain.phase}) — one unfinished chain per repo`
					);
				if (existing && existing.tokenHash !== r2.tokenHash) refuseHere(`scrub ${r2.scrubId} already exists with a different scrub token`);
				// maxNumber was read outside the mutex (phase A). NOTE: that read counts issues
				// and PRs but not discussions (GraphQL-only) — the snapshot slice re-derives
				// maxNumber at its first use and must not trust this stored value.
				chain = {
					oldId: identity.id,
					oldName: identity.fullName,
					newId: null,
					maxNumber: maxNumber!,
					agent: caller.user,
					phase: "open",
					nextNumber: 1,
					offset: 0,
					sessions: [buildSession(r2, now)],
					snapshot: null,
					destructionSet: r2.destructionSet,
					npmAck: null,
					delete: { attempted: null, confirmed: null },
					create: { attempted: null, confirmed: null },
					movedOut: {},
					rebuilt: {},
					placeholders: [],
					restoreKinds: {},
					stepsAccepted: []
				};
				record = existing
					? { ...existing, chains: [...existing.chains, chain] }
					: { scrubId: r2.scrubId, tokenHash: r2.tokenHash, holdingLock: null, chains: [chain] };
			}

			// The first open of a scrub acquires the holding lock (design #291 §4a): zero
			// issues on holding, and no other scrub's lock — in the store or on the marker,
			// both recognised by the TOKEN HASH (the scrub id is the agent's choice).
			let acquired = false;
			let markerSha: string | undefined;
			if (record.holdingLock === null) {
				const otherLock = Object.values(state.scrubs).find((s) => s.holdingLock !== null && s.tokenHash !== r2.tokenHash);
				if (otherLock)
					refuseHere(
						`another scrub (${otherLock.scrubId}) holds the holding lock — clear it with: sudo gh-broker scrub lock-clear ${otherLock.scrubId}`
					);
				if (issues === undefined) refuseHere("the holding repo's issue count was not read — reserve again");
				if (issues > 0) refuseHere(`the holding repo has at least ${issues} open issue(s) — a scrub lock needs a zero-issue holding`);
				if (marker && marker.content.tokenHash === undefined)
					refuseHere(
						`a holding lock marker without a token hash (scrub ${marker.content.scrubId}) cannot be verified — clear it with: sudo gh-broker scrub lock-clear ${marker.content.scrubId}`
					);
				if (marker && marker.content.tokenHash !== r2.tokenHash)
					refuseHere(
						`another scrub (${marker.content.scrubId}) holds the holding lock — clear it with: sudo gh-broker scrub lock-clear ${marker.content.scrubId}`
					);
				acquired = true;
				markerSha = marker?.sha;
			}
			if (acquired) record.holdingLock = { scrubId: r2.scrubId, acquiredAt: iso(now) };

			// The accepted step joins the chain's record (design #291 §3a), when the gate can say it.
			const step = this.gate!.lastScrubStep?.();
			if (step !== undefined && !chain.stepsAccepted.includes(step)) chain.stepsAccepted = [...chain.stepsAccepted, step];

			// Write #2 — one durable write covers the consume and the open (design #291 §3b):
			// reservation gone, cooldown started, scrub + chain + session persisted. The
			// spend of write #1 is already on disk, so a failure here can never leave the
			// reservation consumable.
			try {
				this.store.write({
					...state,
					reservation: null,
					cooldownUntilMs: now + this.limits.cooldownSeconds * 1000,
					scrubs: { ...state.scrubs, [r2.scrubId]: record }
				});
			} catch (err) {
				// Write #1 recorded the spend, so the disk itself now refuses every retry; no
				// burn and no void — the spent reservation stays pending until its lapse.
				throw new ScrubRefusal(
					`the open's write failed (${(err as Error).message}) — the code's spend IS recorded, so this reservation can never be consumed; reserve again`,
					{ scrub: context, ...(otpAudit ? { otp: otpAudit } : {}) }
				);
			}

			// The visible marker's content travels out of the section: it is written AFTER the
			// store (§3a's order) and with the store mutex RELEASED, so a slow write never
			// wedges another session's ops.
			const markerOut = acquired
				? {
						content: {
							scrubId: r2.scrubId,
							tokenHash: r2.tokenHash,
							user: caller.user,
							chains: record.chains.map((c) => ({ repo: c.oldName, phase: c.phase })),
							acquiredAt: iso(now)
						},
						sha: markerSha
					}
				: undefined;
			const audit: ScrubAudit = { ...context, chain: chain.oldName, target: `${fullName} (id ${chain.oldId})` };
			return {
				result: {
					scrubId: r2.scrubId,
					chain: { repo: chain.oldName, repoId: chain.oldId, phase: chain.phase },
					session: {
						name: r2.session,
						openedAt: iso(now),
						expiresAt: iso(now + r2.sessionLengthSeconds * 1000),
						budgets: { ...r2.budgets },
						globalShare: r2.globalShare
					},
					holdingLock: acquired ? "acquired" : "held"
				},
				audit,
				otp: otpAudit,
				marker: markerOut
			};
		});
	}

	/**
	 * Run one GitHub read for an open, OUTSIDE the store mutex; a failure voids the
	 * reservation (a short section, never across I/O) and refuses.
	 */
	private async readForOpen<T>(
		reservationId: string,
		context: ScrubAudit,
		read: () => Promise<T>,
		message: (err: Error) => string
	): Promise<T> {
		try {
			return await read();
		} catch (err) {
			await this.voidAndRefuse(reservationId, message(err as Error), context);
		}
		// Unreachable: voidAndRefuse always throws.
		throw new Error("unreachable");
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
			console.error(`gh-broker: the reservation ${reservationId} could not be voided: ${(err as Error).message}`);
			return false;
		});
		throw new ScrubRefusal(`${message}${voided ? " The reservation is voided." : ""}`, {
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
		this.store.write({
			...state,
			reservation: null,
			cooldownUntilMs: now + this.limits.cooldownSeconds * 1000
		});
		throw new ScrubRefusal(`${message} The reservation is voided.`, { scrub: context, ...(otpAudit ? { otp: otpAudit } : {}) });
	}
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
