/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/service.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:40:30-08:00 (1796193630)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub tool's dispatcher (design #291 §1): one entry, `scrub({ action, ... })`, handed
 * over by the Router with the `otp` argument intact. This slice serves the state-free
 * actions — help (every action's schema and budget, no OTP), session_status and pending
 * (empty: no chains and no reservations exist yet) — and refuses every other action name
 * until its own slice lands. A corrupt store fails closed for scrub: every action is
 * refused, naming `sudo gh-broker scrub reset` as the fix.
 */

import type { Caller } from "../types.ts";
import type { ScrubVerbs } from "../router-core.ts";
import { SCRUB_ACTIONS, SCRUB_ACTION_ARG, SCRUB_ACTION_NAMES } from "../core/verbs/scrub/actions.ts";
import type { ScrubStore } from "./store.ts";
import type { ScrubRepoIds } from "./setup.ts";

/**
 * The daemon's concrete scrub service — the host implementation of the {@link ScrubVerbs}
 * seam. It owns the store, and works by repo id (design #291 §3): the resolved identities
 * arrive through `repoIds` once the startup id check settles, and every later slice reads
 * them from there, never by name. The actions that mutate the store land in their own
 * slices and run under the store mutex ({@link ScrubStore.run}) with a synchronous write.
 */
export class ScrubService implements ScrubVerbs {
	readonly store: ScrubStore;
	/** The resolved identities, or undefined until the startup id check settles. */
	readonly repoIds: () => ScrubRepoIds | undefined;
	/** Why the ids aren't usable yet ("resolving repo ids", or the failure), or undefined. */
	readonly idProblem: () => string | undefined;

	constructor(
		store: ScrubStore,
		repoIds: () => ScrubRepoIds | undefined = () => undefined,
		idProblem: () => string | undefined = () => undefined
	) {
		this.store = store;
		this.repoIds = repoIds;
		this.idProblem = idProblem;
	}

	async handle(rawArgs: Record<string, unknown>, _: Caller): Promise<unknown> {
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
				return { actions: SCRUB_ACTIONS };
			case "session_status":
				// No chains exist yet (the actions that create them land later); the shape is
				// what the real report will fill in: phase, budgets, expiry, numbers, counts.
				return { chains: [] };
			case "pending":
				// One global slot (design #291 §3b); nothing can hold it yet. The token-gated
				// reservation id comes with the reserve action's slice.
				return { reservation: null };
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
}
