/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/marker.ts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The one place that keeps SCRUB-LOCK.json on the holding repo in line with the state file.
 * The state decides who holds the lock; the marker is a copy of that for people and other
 * brokers. A run reads the marker, then the state, and makes the marker match when it is
 * ours or absent. Someone else's marker is never touched, and a marker of ours is deleted
 * only when the scrub that wrote it is over and holding is empty.
 */

import { tokenRefused } from "../core/verbs/scrub/token-refused.ts";
import type { HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import type { ScrubGithub } from "./github.ts";
import { answerStatus } from "../core/verbs/scrub/rest.ts";
import { errMessage, errStatus } from "./narrow.ts";
import { ownWrite, type OwnWrite } from "./own-write.ts";
import type { Pacer } from "./pacer.ts";
import type { ScrubStore } from "./store.ts";
import { markerHashOf, type ScrubRecord, type ScrubState } from "./types.ts";

/** How often the timer looks at whether anything is due. */
export const MARKER_TICK_MS = 60_000;
/** A held lock is compared with the marker at least this often, and once more this long after a write. */
export const MARKER_CHECK_MS = 15 * 60_000;
const BACKOFF_FIRST_MS = 60_000;
const BACKOFF_LAST_MS = 60 * 60_000;
/** A run never goes round more often than this, however fast the state moves. */
const MAX_ROUNDS = 8;

/** What the status calls say when the marker isn't simply as wanted. */
export interface MarkerStatus {
	state: "behind" | "other";
	why: string;
}

/** The scrub whose lock the state holds, if any. */
function holderOf(state: ScrubState): ScrubRecord | undefined {
	return Object.values(state.scrubs).find((s) => s.holdingLock !== null);
}

/** A scrub's chains as the marker names them. */
const markerChains = (scrub: ScrubRecord) => scrub.chains.map((c) => ({ repo: c.oldName, phase: c.phase, id: c.oldId }));

/** The marker the state calls for, or undefined when no scrub holds the lock. `chains` is the state's, in its order. */
export function wantedMarker(state: ScrubState): HoldingMarker | undefined {
	const holder = holderOf(state);
	const lock = holder?.holdingLock;
	if (!holder || !lock) return undefined;
	return {
		scrubId: holder.scrubId,
		tokenHash: markerHashOf(holder),
		...(lock.user !== undefined ? { user: lock.user } : {}),
		acquiredAt: lock.acquiredAt,
		chains: markerChains(holder)
	};
}

/**
 * Everything in the state a run looks at: the marker wanted, and, while no scrub holds the
 * lock, each scrub's chains (a delete depends on them). Two states with the same signature
 * need the same marker.
 */
export function markerSignature(state: ScrubState): string {
	const want = wantedMarker(state);
	if (want) return JSON.stringify(want);
	return JSON.stringify(Object.values(state.scrubs).map((s) => [markerHashOf(s), s.chains.map((c) => [c.oldName, c.oldId, c.phase])]));
}

/** The fields compared, not the bytes: a `user` only the marker has is no difference. */
function sameContent(found: HoldingMarker, want: HoldingMarker): boolean {
	if (found.scrubId !== want.scrubId || found.tokenHash !== want.tokenHash || found.acquiredAt !== want.acquiredAt) return false;
	if (want.user !== undefined && found.user !== want.user) return false;
	const a = found.chains ?? [];
	const b = want.chains ?? [];
	return a.length === b.length && a.every((c, i) => c.repo === b[i]?.repo && c.phase === b[i]?.phase && c.id === b[i]?.id);
}

/** A chain entry's text for the log. */
const chainText = (c: { repo: string; phase: string; id?: number }): string =>
	`${c.repo}${c.id !== undefined ? `#${c.id}` : ""}:${c.phase}`;

/** Whether a failed call is worth one more look: the file changed, appeared or went (409, 422, 404), GitHub failed or the call timed out. */
function worthAnotherLook(err: unknown): boolean {
	const status = errStatus(err);
	return status === undefined || status === 404 || status === 409 || status === 422 || status >= 500;
}

const minutes = (ms: number): string => {
	const m = Math.max(1, Math.round(ms / 60_000));
	return `${m} minute${m === 1 ? "" : "s"}`;
};

/** What one look at the two records did. */
interface Look {
	/** The state's signature the look was based on. */
	signature: string;
	/** Whether a write or delete went out. */
	wrote: boolean;
	status: MarkerStatus | undefined;
}

export interface MarkerKeeperDeps {
	store: ScrubStore;
	/** The GitHub seam, or undefined when it isn't wired. */
	github: () => ScrubGithub | undefined;
	pacer: Pick<Pacer, "acquire">;
	now: () => number;
	/** The holding repo's name, for the audit rows. */
	holding: () => string | undefined;
}

export class MarkerKeeper {
	private readonly deps: MarkerKeeperDeps;
	private running: Promise<void> | undefined;
	private dirty = false;
	private current: MarkerStatus | undefined;
	/** The state signature of the last look that went through. */
	private confirmed: string | undefined;
	private lastCheckAt = 0;
	private recheckAt = 0;
	private failures = 0;
	private nextTryAt = 0;
	private blocked = false;
	/** What this process last wrote or saw equal to what it wanted, to tell content someone else wrote. */
	private known: string | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(deps: MarkerKeeperDeps) {
		this.deps = deps;
	}

	/** What the marker's state is, or undefined when there is nothing to say. */
	status(): MarkerStatus | undefined {
		return this.current;
	}

	/** Whether the last look went through for exactly this state. */
	confirms(state: ScrubState): boolean {
		return this.confirmed === markerSignature(state);
	}

	/** Waits for a run in progress. */
	async idle(): Promise<void> {
		while (this.running) await this.running;
	}

	/**
	 * Brings the marker up to date. One run at a time: a call that finds one in progress marks it
	 * dirty so that run goes round again, and only waits for it when `wait` is set. Never throws.
	 * After a 403 or 429 nothing goes out until the wait is over.
	 */
	async sync(opts: { wait?: boolean } = {}): Promise<void> {
		this.dirty = true;
		if (this.running) {
			if (opts.wait) await this.running;
			return;
		}
		if (this.blocked && this.deps.now() < this.nextTryAt) return;
		const run = this.loop();
		this.running = run;
		await run;
	}

	/** The timer's body: looks at GitHub only when something is due. */
	async tick(): Promise<void> {
		if (this.running) return;
		const read = this.deps.store.read();
		if (!read.ok) return;
		const now = this.deps.now();
		if (now < this.nextTryAt) return;
		const holder = holderOf(read.state);
		const failed = this.failures > 0;
		const moved = markerSignature(read.state) !== this.confirmed;
		const aging = (holder !== undefined || this.current !== undefined) && now - this.lastCheckAt >= MARKER_CHECK_MS;
		const again = this.recheckAt > 0 && now >= this.recheckAt;
		if (failed || moved || aging || again) await this.sync();
	}

	/** Looks at once, then every minute. The timer doesn't keep the process alive. */
	start(): void {
		if (this.timer) return;
		this.timer = setInterval(() => void this.tick(), MARKER_TICK_MS);
		this.timer.unref();
		void this.sync();
	}

	/** Stops the timer and waits for a run in progress. */
	async stop(): Promise<void> {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		await this.idle();
	}

	private async loop(): Promise<void> {
		await Promise.resolve();
		try {
			let retried = false;
			for (let round = 0; round < MAX_ROUNDS; round++) {
				this.dirty = false;
				let look: Look | undefined;
				try {
					look = await this.look();
				} catch (err) {
					if (!retried && worthAnotherLook(err)) {
						retried = true;
						this.dirty = true;
						continue;
					}
					this.fail(err);
					return;
				}
				if (!look) return; // nothing to do: no GitHub seam, or an unreadable state file
				this.failures = 0;
				this.nextTryAt = 0;
				this.blocked = false;
				this.lastCheckAt = this.deps.now();
				this.confirmed = look.signature;
				this.current = look.status;
				this.recheckAt = look.wrote ? this.deps.now() + MARKER_CHECK_MS : 0;
				const after = this.deps.store.read();
				const moved = after.ok && markerSignature(after.state) !== look.signature;
				if (!this.dirty && !moved) return;
			}
		} finally {
			// Cleared in the same turn as the last check of `dirty`, so a call can't be lost in between.
			this.running = undefined;
		}
	}

	private fail(err: unknown): void {
		const status = errStatus(err);
		const answered = answerStatus(err);
		this.failures += 1;
		const wait = Math.min(BACKOFF_FIRST_MS * 2 ** (this.failures - 1), BACKOFF_LAST_MS);
		this.nextTryAt = this.deps.now() + wait;
		this.blocked = status === 401 || status === 403 || status === 429;
		const said = answered !== undefined ? `GitHub answered ${answered}` : errMessage(err);
		const why = `${tokenRefused(err, "scrub") ?? said}; next try in ${minutes(wait)}`;
		this.current = { state: "behind", why };
		console.error(`gh-broker: the SCRUB-LOCK.json marker is not up to date (${errMessage(err)}); next try in ${minutes(wait)}`);
	}

	/** One look at the two records, and the write or delete it calls for. Throws on a failed GitHub call. */
	private async look(): Promise<Look | undefined> {
		const gh = this.deps.github();
		if (!gh) return undefined;
		const first = this.deps.store.read();
		if (!first.ok) return undefined;
		// The marker first, the state second: a change that lands in between is in what is compared.
		const found = await gh.holdingMarker();
		const read = this.deps.store.read();
		if (!read.ok) return undefined;
		const state = read.state;
		const signature = markerSignature(state);
		const holder = holderOf(state);
		const owner =
			found?.content.tokenHash === undefined
				? undefined
				: Object.values(state.scrubs).find((s) => markerHashOf(s) === found.content.tokenHash);
		if (holder) {
			const want = wantedMarker(state);
			if (!want) return undefined; // a holder always has a wanted marker; nothing to compare otherwise
			if (!found) {
				await this.put(gh, want, undefined);
				return { signature, wrote: true, status: undefined };
			}
			const id = found.content.scrubId;
			if (!owner) return { signature, wrote: false, status: { state: "other", why: `the marker on holding is another scrub's (${id})` } };
			if (found.content.tokenHash !== markerHashOf(holder))
				return {
					signature,
					wrote: false,
					status: { state: "other", why: `the marker on holding is of scrub ${id}, not the one that holds the lock` }
				};
			const at = found.content.acquiredAt === undefined ? Number.NaN : Date.parse(found.content.acquiredAt);
			if (!Number.isNaN(at) && at > Date.parse(want.acquiredAt ?? ""))
				return { signature, wrote: false, status: { state: "other", why: `the marker on holding is newer than this lock (${id})` } };
			if (sameContent(found.content, want)) {
				this.known = JSON.stringify(found.content);
				return { signature, wrote: false, status: undefined };
			}
			const next: HoldingMarker = {
				...want,
				...(want.user === undefined && found.content.user !== undefined ? { user: found.content.user } : {})
			};
			this.logReplaced(found.content, next);
			await this.put(gh, next, found.sha);
			return { signature, wrote: true, status: undefined };
		}
		if (!found || !owner) return { signature, wrote: false, status: undefined };
		// No scrub holds the lock and the marker is ours: it goes only when its scrub is over and holding is empty.
		const why = this.keepReason(found.content, owner);
		if (why) return { signature, wrote: false, status: { state: "behind", why } };
		const issues = await gh.holdingIssues();
		if (issues > 0)
			return {
				signature,
				wrote: false,
				status: {
					state: "behind",
					why: `holding still has at least ${issues} issue(s), so the marker of scrub ${found.content.scrubId} stays`
				}
			};
		await this.deps.pacer.acquire();
		// Named from the state: what the marker file says can be anyone's text.
		const gone = { scrubId: owner.scrubId, chains: markerChains(owner) };
		await ownWrite(this.row("marker_delete", "delete", gone), () => gh.deleteHoldingMarker(found.sha));
		this.known = undefined;
		console.error(
			`gh-broker: deleted the SCRUB-LOCK.json marker of scrub ${found.content.scrubId} (its scrub is over and holding is empty)`
		);
		return { signature, wrote: true, status: undefined };
	}

	/** Why a marker of ours stays while no scrub holds the lock, or undefined when it may go (holding's count is checked next). */
	private keepReason(marker: HoldingMarker, owner: ScrubRecord): string | undefined {
		if (owner.chains.length === 0) return `the marker of scrub ${marker.scrubId} stays: that scrub has no chain in the state`;
		const open = owner.chains.filter((c) => c.phase !== "finished" && c.phase !== "aborted");
		if (open.length > 0)
			return `the marker of scrub ${marker.scrubId} stays: ${open.map((c) => `${c.oldName} is in ${c.phase}`).join(", ")}`;
		for (const named of marker.chains ?? []) {
			const known = owner.chains.some((c) =>
				named.id !== undefined ? c.oldId === named.id : c.oldName.toLowerCase() === named.repo.toLowerCase()
			);
			if (!known) return `the marker of scrub ${marker.scrubId} stays: it names ${named.repo}, which the state doesn't know`;
		}
		return undefined;
	}

	/** What the audit row of a marker write says: the chains are the ones the marker names. */
	private row(action: string, verb: string, marker: HoldingMarker): OwnWrite {
		const chains = marker.chains ?? [];
		return {
			action,
			what: `${verb} SCRUB-LOCK.json (${chains.map(chainText).join(", ") || "no chains"})`,
			repo: this.deps.holding(),
			scrubId: marker.scrubId,
			chain: chains.map((c) => c.repo).join(", ")
		};
	}

	private async put(gh: ScrubGithub, content: HoldingMarker, sha: string | undefined): Promise<void> {
		await this.deps.pacer.acquire();
		const row = this.row("marker_write", sha === undefined ? "create" : "update", content);
		await ownWrite(row, () => gh.writeHoldingMarker(content, sha));
		this.known = JSON.stringify(content);
	}

	/** The old chains go to the log when the write replaces content this process didn't write, drops a chain, or moves a phase back. */
	private logReplaced(old: HoldingMarker, next: HoldingMarker): void {
		const order = ["open", "snapshotted", "moved-out", "deleted", "created", "walked", "restored", "actions-on", "finished", "aborted"];
		const same = (a: { id?: number; repo: string }, b: { id?: number; repo: string }): boolean => a.id === b.id && a.repo === b.repo;
		const dropped = (old.chains ?? []).some((c) => !(next.chains ?? []).some((n) => same(n, c)));
		const back = (old.chains ?? []).some((c) => {
			const n = (next.chains ?? []).find((x) => same(x, c));
			return n !== undefined && order.indexOf(n.phase) < order.indexOf(c.phase);
		});
		if (!dropped && !back && JSON.stringify(old) === this.known) return;
		console.error(
			`gh-broker: SCRUB-LOCK.json of scrub ${old.scrubId} is replaced by what the state says; the chains it had: ${(old.chains ?? []).map(chainText).join(", ") || "none"}`
		);
	}
}
