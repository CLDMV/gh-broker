/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/service.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T21:41:44-08:00 (1796190104)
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

/**
 * The daemon's concrete scrub service — the host implementation of the {@link ScrubVerbs}
 * seam. It owns the store; the actions that mutate it land in their own slices and run
 * under the store mutex ({@link ScrubStore.run}) with a synchronous write.
 */
export class ScrubService implements ScrubVerbs {
	private readonly store: ScrubStore;

	constructor(store: ScrubStore) {
		this.store = store;
	}

	async handle(rawArgs: Record<string, unknown>, _: Caller): Promise<unknown> {
		const action = typeof rawArgs[SCRUB_ACTION_ARG] === "string" ? rawArgs[SCRUB_ACTION_ARG] : undefined;
		// The store is the source of truth for everything scrub does, so even the state-free
		// actions refuse while it is unusable (design #291 §3a: fails closed for scrub only).
		const read = this.store.read();
		if (!read.ok) {
			throw new Error(
				`scrub is unavailable: its state file (${this.store.path}) is unreadable or corrupt. Ask the user to run "sudo gh-broker scrub reset" on the host, or "sudo gh-broker scrub import <file>" to restore the old state. Nothing was run.`
			);
		}
		if (action === undefined) {
			throw new Error(
				`scrub requires "${SCRUB_ACTION_ARG}": call scrub({ ${SCRUB_ACTION_ARG}: "help" }) for every action with its schema and budget`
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
