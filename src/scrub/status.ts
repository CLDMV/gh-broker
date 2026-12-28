/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/status.ts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** Where an agent's scrubs stand, as `session_status` shows it. It reads the state it is given and changes nothing. */

import { cleanHaltText } from "../escape-text.ts";
import { iso } from "./narrow.ts";
import { haltsOf } from "./phases.ts";
import { rootRecords, sessionIsLive, sessionLiveUntil } from "./reservations.ts";
import { standing } from "./search.ts";
// The service imports this file too: every one of these is a function, used only when called.
import { requireReadableKinds, restoreCompleteOf } from "./service.ts";
import { givenUpForPrivate } from "./settle.ts";
import { hiddenValues, putBack, putText } from "./switches.ts";
import type { BatchGrantItem, ChainRecord, HaltRecord, ScrubState } from "./types.ts";

/** A chain's report of what its search says, where it has a list. */
const searchShown = (chain: ChainRecord): { search?: ReturnType<typeof standing> } => {
	// Before the repo is recreated, nothing is back.
	const search = chain.newId === null ? undefined : standing(chain);
	return search ? { search } : {};
};

/** The environment items root gave up because the repo stays private, for `session_status`. */
export function givenUpItems(chain: ChainRecord): string[] {
	const waived = (chain.waivedItems.environments ?? []).filter((w) => w.by === "root").map((w) => w.item);
	try {
		return waived.filter((item) => givenUpForPrivate(chain, item));
	} catch {
		// A snapshot that can't be read is shown by restoreComplete.
		return [];
	}
}

/** A grant's item as `pending` and `session_status` show it. */
export const itemView = (i: BatchGrantItem) => ({
	name: i.name,
	id: i.id,
	status: i.status,
	reason: i.reason === undefined ? null : cleanHaltText(i.reason)
});
/** `session_status` shows one chain's completeness; a snapshot that cannot be read shows
 * "unreadable" for that chain only, so one bad snapshot does not hide the others. */
function restoreCompleteShown(chain: ChainRecord): boolean | "unreadable" {
	try {
		requireReadableKinds(chain);
		return restoreCompleteOf(chain);
	} catch {
		return "unreadable";
	}
}

/**
 * The parts of a chain's report that say what has happened to it, shared by `session_status`
 * and the locked-out `otp_status` view so the two never drift (issue #361):
 * - `halts`: every halt the chain holds (the primary and the accumulated ones), the
 *   same set `isHalted` and `haltReason` read; empty when the chain is not halted.
 * - `npm`: whether the npm acknowledgement is recorded, and the packages it covers.
 * - `unresolved`: the `pending:` transfer records, transfer records whose outcome isn't settled yet; the next `issue_transfer_out` or `abort` settles them, and refuses, naming root's `resolve`, only if it can't; the delete refuses while any remain. They are not halts.
 * - `recreated`: the new repo's id once the create is PROVEN (the id and the proof
 *   stamp are written together); null while it is not started, attempted or ambiguous.
 * Halt reasons are broker-built text (names, numbers, node ids) and the quieting halt's
 * upstream error message; token-shaped strings are masked on the way out regardless.
 */
export function chainOutcomes(chain: ChainRecord): {
	halts: Array<{ kind: HaltRecord["kind"]; reason: string }>;
	npm: { recorded: boolean; packages: string[] };
	recreated: { id: number } | null;
	unresolved: { count: number; items: Array<{ issue: number; node: string }> };
	root?: { records: string[] };
} {
	const halts = haltsOf(chain).map((h) => ({ kind: h.kind, reason: cleanHaltText(h.reason) }));
	// A `pending:` record is normal during a transfer and is settled by the next
	// issue_transfer_out or abort; it is not a halt, so it is reported apart from `halts`.
	const pending = Object.entries(chain.movedOut)
		.filter(([key]) => key.startsWith("pending:"))
		.map(([key, record]) => ({ issue: record.originalNumber, node: key.slice("pending:".length) }));
	return {
		halts,
		npm: { recorded: chain.npmAck !== null, packages: chain.npmAck ? [...chain.npmAck.packages] : [] },
		recreated: chain.newId !== null && chain.create.confirmed !== null ? { id: chain.newId } : null,
		unresolved: { count: pending.length, items: pending },
		...rootShown(chain)
	};
}

/** The chain's root records as a result carries them; absent where there are none. */
export function rootShown(chain: ChainRecord): { root?: { records: string[] } } {
	const records = rootRecords(chain).map((r) => r.line);
	return records.length > 0 ? { root: { records } } : {};
}

function putBackShown(statePath: string, scrubId: string, chain: ChainRecord): { putBack?: string[] } {
	const lines = putBack(chain, hiddenValues(statePath, scrubId, chain));
	return lines.length > 0 ? { putBack: putText(lines) } : {};
}

/** The pending reservation's user-facing part for one chain, or null. Never the connection id. */
function pendingForChain(state: ScrubState, scrubId: string, chain: ChainRecord): Record<string, unknown> | null {
	const r = state.reservation;
	if (!r) return null;
	const byName = `${r.owner}/${r.repo}`.toLowerCase() === chain.oldName.toLowerCase();
	if (r.kind === "open") {
		if (r.scrubId !== scrubId || !r.continuation || !byName) return null;
	} else if (!byName) return null;
	return { kind: r.kind, session: r.session, expiresAt: r.expiresAt };
}

/** What `session_status` shows one agent (design #291 §3), and root's `scrub status` shows for each: no connection id anywhere. */
export function sessionView(state: ScrubState, user: string, now: number, statePath: string) {
	const chains = [];
	for (const scrub of Object.values(state.scrubs)) {
		for (const chain of scrub.chains) {
			if (chain.agent !== user) continue;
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
				restoreComplete: restoreCompleteShown(chain),
				...(givenUpItems(chain).length > 0 ? { waived: { private: givenUpItems(chain) } } : {}),
				secretAccessRun: chain.secretAccess !== null,
				onboarding: chain.onboarding
					? { workflow: chain.onboarding.workflow, runId: chain.onboarding.runId, bound: chain.onboarding.bound }
					: null,
				pendingReservation: pendingForChain(state, scrub.scrubId, chain),
				...putBackShown(statePath, scrub.scrubId, chain),
				...chainOutcomes(chain),
				...searchShown(chain)
			});
		}
	}
	// The caller's grants (§3c), each with its items' statuses and reasons: only the
	// grants whose recorded approving agent matches this Linux user (the agent is
	// recorded at batch_approve).
	const grants = state.grants
		.filter((g) => g.agent === user)
		.map((g) => ({
			grantId: g.grantId,
			step: g.step,
			scrubId: g.scrubId,
			session: g.session,
			expiresAt: g.expiresAt,
			revoked: g.revoked ?? null,
			items: g.items.map(itemView)
		}));
	return { chains, grants };
}
