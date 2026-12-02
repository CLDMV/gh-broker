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
import type { Caller, OtpAudit } from "../types.ts";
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
	constructor(message: string, opts: { coalesced?: boolean; scrub?: ScrubAudit } = {}) {
		super(message);
		this.name = "ScrubRefusal";
		this.coalesced = opts.coalesced ?? false;
		this.scrub = opts.scrub;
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

/** The audit context of a call, for the Router's row (design #291 §8) — the seam's ScrubAudit. */
type CallAudit = ScrubAudit;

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
			throw new ScrubRefusal('scrub reserve kind "open" needs "budgets": one non-negative integer per budget name');
		const out: Record<string, number> = {};
		for (const [name, n] of Object.entries(v as Record<string, unknown>)) {
			if (!SCRUB_BUDGETS.has(name))
				throw new ScrubRefusal(`budget "${name}" is not one of this broker's scrub budgets (${[...SCRUB_BUDGETS].sort().join(", ")})`);
			if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
				throw new ScrubRefusal(`budget "${name}" must be a non-negative integer`);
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
		if (kind === undefined) throw new ScrubRefusal('scrub reserve needs a "kind": "open" (delete and npm_ack come later)');
		if (kind !== "open") throw new ScrubRefusal(`scrub reserve kind "${kind}" is not implemented yet`);
		const owner = str(rawArgs.owner);
		const repo = str(rawArgs.repo);
		const session = str(rawArgs.session);
		const token = str(rawArgs.scrubToken);
		const scrubId = str(rawArgs.scrubId);
		if (!owner || !repo || !session || !token || !scrubId)
			throw new ScrubRefusal(
				'scrub reserve kind "open" needs non-empty "owner", "repo", "session", "scrubToken" and "scrubId" (the CLI generates the scrub id)'
			);
		if (rawArgs.continuation !== undefined && typeof rawArgs.continuation !== "boolean")
			throw new ScrubRefusal('scrub reserve "continuation" must be a boolean');
		const continuation = rawArgs.continuation === true;
		if (rawArgs.budgets === undefined) throw new ScrubRefusal('scrub reserve kind "open" needs "budgets"');
		const budgets = this.parseBudgets(rawArgs.budgets);
		const sum = Object.values(budgets).reduce((a, b) => a + b, 0);
		if (sum > this.limits.maxOps)
			throw new ScrubRefusal(
				`the budgets sum to ${sum}, over scrub.maxOps (${this.limits.maxOps}) — the plan's counts plus headroom must fit`
			);
		if (!this.github) throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker; nothing can be reserved");
		if (!caller.connection)
			throw new ScrubRefusal("scrub reserve needs a broker connection id — the reservation is bound to the connection that made it");
		const fullName = `${owner}/${repo}`;
		const github = this.github;

		// The slot state, checked before the reads too: no second reserve while one is
		// pending (or the cooldown runs), whatever the kind, repo or agent.
		this.checkSlotFree(this.mustRead(), caller);

		const identity = await github.identity(fullName);
		if (!identity)
			throw new ScrubRefusal(
				`scrub reserve: no repo at ${fullName} (or the scrub credential cannot see it). The reservation arguments are the user's view — check the name. Nothing was reserved.`
			);
		if (identity.fullName.toLowerCase() !== fullName.toLowerCase())
			throw new ScrubRefusal(
				`scrub reserve: ${fullName} redirects to ${identity.fullName} — a rename. Reserve the canonical name. Nothing was reserved.`
			);
		const ids = this.repoIds();
		if (!ids) throw new ScrubRefusal("the repo ids are not resolved (the id gate passed, but the closure raced) — refusing fail closed");
		if (identity.id === ids.holdingId || ids.protectedIds.has(identity.id))
			throw new ScrubRefusal(
				`scrub reserve: ${fullName} (id ${identity.id}) is the holding repo or a protected repo — it is never scrubbed. Nothing was reserved.`
			);
		let destruction: DestructionSet;
		try {
			destruction = await github.destructionSet(fullName);
		} catch (err) {
			throw new ScrubRefusal(
				`scrub reserve: the destruction set could not be read (${(err as Error).message}) — the user's code acknowledges what the broker read, so nothing is reserved until it reads.`
			);
		}
		const tokenHash = hashToken(token);

		const claimed = await this.store.run(() => {
			let state = this.mustRead();
			state = this.lapse(state);
			const now = this.effectiveNow(state);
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
							: `the unfinished chain at ${fullName} belongs to scrub ${found[0]!.scrubId}, not ${scrubId}`
					);
				chain = mine[0]!.chain;
				if (chain.agent !== caller.user)
					throw new ScrubRefusal(`the chain at ${fullName} belongs to agent ${chain.agent}, not ${caller.user}`);
			} else if (found.length > 0) {
				throw new ScrubRefusal(
					`${fullName} (id ${identity.id}) already has an unfinished scrub chain (scrub ${found[0]!.scrubId}, phase ${found[0]!.chain.phase}) — one unfinished chain per repo. Nothing was reserved.`
				);
			}
			const existing = state.scrubs[scrubId];
			if (existing && existing.tokenHash !== tokenHash)
				throw new ScrubRefusal(`scrub ${scrubId} already exists with a different scrub token`);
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
		if (!reservationId || !token) throw new ScrubRefusal('scrub cancel needs "reservationId" and "scrubToken"');
		const tokenHash = hashToken(token);
		return this.store.run(() => {
			let state = this.mustRead();
			state = this.lapse(state);
			const r = state.reservation;
			if (!r) throw new ScrubRefusal("no reservation is pending — nothing to cancel");
			if (r.id !== reservationId) throw new ScrubRefusal(`no pending reservation with id ${reservationId}`);
			if (caller.user !== r.agent) throw new ScrubRefusal(`the pending reservation belongs to agent ${r.agent}`);
			if (r.tokenHash !== tokenHash) throw new ScrubRefusal("the scrub token does not match the pending reservation");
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
	 * A legitimate caller's refusal: void the reservation (it consumed nothing, so a retry
	 * always needs a new reserve the user can see) and refuse (design #291 §3b, H2).
	 */
	private voidAndRefuse(state: ScrubState, message: string, context: CallAudit): never {
		const now = this.effectiveNow(state);
		this.store.write({
			...state,
			reservation: null,
			cooldownUntilMs: now + this.limits.cooldownSeconds * 1000
		});
		throw new ScrubRefusal(`${message} The reservation is voided.`, { scrub: context });
	}

	/**
	 * `session_open` (design #291 §3b/§4/§4a): consume the open reservation through
	 * `authorizeOnce` (notBefore = the reservation's createdAt), then create the chain
	 * record in phase `open` — the first open of a scrub also registers the scrub and
	 * acquires the holding lock, with the SCRUB-LOCK.json marker written after the store.
	 * One durable write covers the consume and the open.
	 */
	private async sessionOpen(rawArgs: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome> {
		const reservationId = str(rawArgs.reservationId);
		const token = str(rawArgs.scrubToken);
		const otp = rawArgs.otp;
		if (!reservationId || !token) throw new ScrubRefusal('scrub session_open needs "reservationId" and "scrubToken"');
		if (!this.gate?.authorizeOnce) throw new ScrubRefusal("scrub's single-use gate is not wired on this broker");
		if (!this.github) throw new ScrubRefusal("scrub's GitHub reads are not wired on this broker");
		const github = this.github;
		const tokenHash = hashToken(token);

		const opened = await this.store.run(async () => {
			let state = this.mustRead();
			state = this.lapse(state);
			const now = this.effectiveNow(state);
			const r = state.reservation;
			if (!r) throw new ScrubRefusal("no reservation is pending — reserve first, and give one code for it");
			// A call that names the wrong reservation, or presents the wrong token, is refused
			// WITHOUT voiding: it never identified the pending reservation, so it cannot be a
			// legitimate retry either (design #291 §3b).
			if (r.id !== reservationId) throw new ScrubRefusal(`no pending reservation with id ${reservationId}`);
			if (r.tokenHash !== tokenHash) throw new ScrubRefusal("the scrub token does not match the pending reservation");
			// From here the caller is legitimate: every refusal voids the reservation (design #291 §3b, H2).
			const context: CallAudit = {
				action: "session_open",
				...(r.kind === "open" ? { scrubId: r.scrubId } : {}),
				session: r.session,
				target: `${r.owner}/${r.repo}`
			};
			// Annotated on the variable: TS treats only an explicitly-never-typed function as
			// never-returning, which is what makes every `refuse(...)` below a terminator.
			const refuse: (message: string) => never = (message) => this.voidAndRefuse(state, message, context);
			if (r.kind !== "open") refuse(`reservation ${r.id} is a ${r.kind} reservation, not an open one — an open code never deletes or acks`);
			if (caller.user !== r.agent) refuse(`the reservation belongs to agent ${r.agent}, not ${caller.user}`);
			if (!caller.connection || caller.connection !== r.connectionId)
				refuse(
					"the reservation is bound to the connection that reserved it — a reconnect or another session cannot consume it; recover it with pending + cancel"
				);
			if (now > Date.parse(r.expiresAt)) refuse(`reservation ${r.id} expired at ${r.expiresAt}`);

			// The destruction set, re-read: growth since the reserve refuses (and voids).
			let destruction: DestructionSet;
			try {
				destruction = await github.destructionSet(`${r.owner}/${r.repo}`);
			} catch (err) {
				refuse(`the destruction set could not be re-read (${(err as Error).message})`);
			}
			if (destructionGrown(r.destructionSet, destruction))
				refuse("the destruction set grew since the reserve — reserve again so the user sees the new set");

			// The code: one from the SCRUB seed, spent at once. The gate writes its own state
			// first (§3a's order: OTP state, then the store, then GitHub). Every refusal — a
			// bad, spent or too-old code included — voids the reservation.
			try {
				this.gate!.authorizeOnce!("session_open", otp, caller.user, Date.parse(r.createdAt));
			} catch (err) {
				refuse(`the code was refused: ${(err as Error).message}`);
			}

			// The chain (design #291 §3/§4): the live repo re-read first (its id and canonical
			// name recorded here); a continuation resolves its own chain; a first open needs a
			// repo with no unfinished chain anywhere.
			const fullName = `${r.owner}/${r.repo}`;
			let identity;
			try {
				identity = await github.identity(fullName);
			} catch (err) {
				refuse(`the repo could not be re-read at open (${(err as Error).message})`);
			}
			if (!identity || identity.fullName.toLowerCase() !== fullName.toLowerCase())
				refuse(`the repo could not be re-read as ${fullName} at open`);
			// The id is the reservation's anchor (design #291 §3): a delete and recreate of the
			// name inside the hold must not spend the code against the squatter.
			if (identity.id !== r.repoId)
				refuse(
					`the live repo at ${fullName} is id ${identity.id}, not the reserved id ${r.repoId} — the name changed hands since the reserve`
				);
			const found = this.findChains(state, fullName, identity.id);
			const existing = state.scrubs[r.scrubId];
			let chain: ChainRecord;
			let record: {
				scrubId: string;
				tokenHash: string;
				holdingLock: { scrubId: string; acquiredAt: string } | null;
				chains: ChainRecord[];
			};
			if (r.continuation) {
				const mine = found.filter((f) => f.scrubId === r.scrubId);
				if (mine.length !== 1)
					refuse(
						found.length === 0
							? `no unfinished chain of scrub ${r.scrubId} at ${fullName} — a continuation names an existing chain`
							: `the unfinished chain at ${fullName} belongs to scrub ${found[0]!.scrubId}, not ${r.scrubId}`
					);
				const foundChain = mine[0]!.chain;
				if (foundChain.agent !== caller.user) refuse(`the chain belongs to agent ${foundChain.agent}`);
				if (identity.id !== foundChain.oldId && !(foundChain.newId !== null && identity.id === foundChain.newId))
					refuse(`the live repo (id ${identity.id}) is neither the chain's old id (${foundChain.oldId}) nor its new id`);
				chain = { ...foundChain, sessions: [...foundChain.sessions, buildSession(r, now)] };
				// The chain was found under this scrub, so the scrub record exists; fresh copies,
				// so a failed write leaves the state exactly as it was.
				record = { ...existing!, chains: existing!.chains.map((c) => (c === foundChain ? chain : c)) };
			} else {
				if (found.length > 0)
					refuse(
						`${fullName} already has an unfinished scrub chain (scrub ${found[0]!.scrubId}, phase ${found[0]!.chain.phase}) — one unfinished chain per repo`
					);
				if (existing && existing.tokenHash !== r.tokenHash) refuse(`scrub ${r.scrubId} already exists with a different scrub token`);
				// maxNumber is the broker's own read (design #291 §3) — a failed read fails the
				// open, and the code is spent (the reservation voids with it). NOTE: this read
				// counts issues and PRs but not discussions (GraphQL-only) — the snapshot slice
				// re-derives maxNumber at its first use and must not trust this stored value.
				let maxNumber: number;
				try {
					maxNumber = await github.maxIssueNumber(fullName);
				} catch (err) {
					refuse(`the repo's highest issue number could not be read (${(err as Error).message})`);
				}
				chain = {
					oldId: identity.id,
					oldName: identity.fullName,
					newId: null,
					maxNumber,
					agent: caller.user,
					phase: "open",
					nextNumber: 1,
					offset: 0,
					sessions: [buildSession(r, now)],
					snapshot: null,
					destructionSet: r.destructionSet,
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
					: { scrubId: r.scrubId, tokenHash: r.tokenHash, holdingLock: null, chains: [chain] };
			}

			// The first open of a scrub acquires the holding lock (design #291 §4a): zero
			// issues on holding, and no other scrub's lock — in the store or on the marker.
			let acquired = false;
			let markerSha: string | undefined;
			if (record.holdingLock === null) {
				const otherLock = Object.values(state.scrubs).find((s) => s.holdingLock !== null && s.scrubId !== r.scrubId);
				if (otherLock)
					refuse(
						`another scrub (${otherLock.scrubId}) holds the holding lock — clear it with: sudo gh-broker scrub lock-clear ${otherLock.scrubId}`
					);
				let issues: number;
				try {
					issues = await github.holdingIssues();
				} catch (err) {
					refuse(`the holding repo's issue count could not be read (${(err as Error).message})`);
				}
				if (issues > 0) refuse(`the holding repo has at least ${issues} open issue(s) — a scrub lock needs a zero-issue holding`);
				let marker;
				try {
					marker = await github.holdingMarker();
				} catch (err) {
					refuse(`the holding lock marker could not be read (${(err as Error).message})`);
				}
				if (marker && marker.content.scrubId !== r.scrubId)
					refuse(
						`another scrub (${marker.content.scrubId}) holds the holding lock — clear it with: sudo gh-broker scrub lock-clear ${marker.content.scrubId}`
					);
				acquired = true;
				markerSha = marker?.sha;
			}
			if (acquired) record.holdingLock = { scrubId: r.scrubId, acquiredAt: iso(now) };

			// The accepted step joins the chain's record (design #291 §3a), when the gate can say it.
			const step = this.gate!.lastScrubStep?.();
			if (step !== undefined && !chain.stepsAccepted.includes(step)) chain.stepsAccepted = [...chain.stepsAccepted, step];

			// One durable write covers the consume and the open (design #291 §3b): reservation
			// gone, cooldown started, scrub + chain + session persisted.
			this.store.write({
				...state,
				reservation: null,
				cooldownUntilMs: now + this.limits.cooldownSeconds * 1000,
				scrubs: { ...state.scrubs, [r.scrubId]: record }
			});

			// The visible marker's content travels out of the section: it is written AFTER the
			// store (§3a's order) and with the store mutex RELEASED, so a slow write never
			// wedges another session's ops.
			const marker = acquired
				? {
						content: {
							scrubId: r.scrubId,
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
					scrubId: r.scrubId,
					chain: { repo: chain.oldName, repoId: chain.oldId, phase: chain.phase },
					session: {
						openedAt: iso(now),
						expiresAt: iso(now + r.sessionLengthSeconds * 1000),
						budgets: { ...r.budgets },
						globalShare: r.globalShare
					},
					holdingLock: acquired ? "acquired" : "held"
				},
				audit,
				marker
			};
		});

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
		return { result: opened.result, audit: opened.audit };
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
