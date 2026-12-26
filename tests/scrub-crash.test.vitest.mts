/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-crash.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:38-08:00 (1796802578)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The crash test (design #291 §9, required): the compiled broker as a child process
 * against the fake GitHub (127.0.0.1, in-pod only), `kill -9`ed at injected crash
 * points — never by timing. After each restart the store's fields are identical to
 * before (except the fields the crash recovery legitimately advances, named per point),
 * and the refusals still fire.
 */

import { describe, expect, it } from "vitest";

// The fake traces every request it serves: a hang inside a scrub call shows up as the
// last request the daemon made before going quiet.
process.env.GH_BROKER_FAKE_TRACE = "1";
import type { Step } from "./helpers/scrub-e2e.mts";
import { readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { readScrubFile } from "../src/scrub/store.ts";
import { scrubCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { FakeGitHub } from "./helpers/fake-github.mts";
import { daemonSetup, daemonEnv, spawnDaemon, awaitSockets, SocketClient, type DaemonHandle } from "./helpers/daemon.mts";
import {
	awaitScrubReady,
	call,
	continueSession,
	deleteRepo,
	openChain,
	SESSION,
	SCRUB_TOKEN,
	REPO,
	theBudgets,
	scrubCode,
	scrubCodeNext
} from "./helpers/scrub-e2e.mts";

const ROOT = join(process.cwd(), "tmp", "scrub-crash-tests");
const SCRUB_SEED = "KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU";
const STORE = "scrub-state.json";

let n = 0;

interface Case {
	dir: string;
	fake: FakeGitHub;
	daemon: DaemonHandle | null;
	client: SocketClient | null;
}

/** Start one crash scenario: a fresh fake (its own port and state), a fresh dir, the daemon, the socket. */
async function startCase(extraEnv: Record<string, string> = {}): Promise<Case> {
	const caseFake = new FakeGitHub();
	await caseFake.listen();
	const dir = join(ROOT, `case-${n++}`);
	rmSync(dir, { recursive: true, force: true });
	daemonSetup(dir, { fakeApi: caseFake.url.api, fakeMcp: caseFake.url.mcp, scrubToken: SCRUB_TOKEN });
	// The protected/holding repos and the chain's repo exist BEFORE the daemon starts: the
	// id check resolves the protected/holding names in the background right after listen.
	caseFake.repo("example-org/example-infra");
	caseFake.repo("example-org/example-holding");
	caseFake.repo(REPO);
	// The chain's one issue: the walk moves a real issue, so the records and the
	// number-consumed point have something to consume.
	caseFake.issue(REPO, {
		number: 1,
		title: "the one issue",
		body: "the body",
		labels: [{ name: "bug", color: "d73a4a" }],
		pinned: true,
		locked: false
	});
	// An org variable with this repo selected: the snapshot's org walk records it and
	// the secret_access re-grant re-grants it to the recreated repo.
	caseFake.orgSecrets.variables.push({ name: "ORG_VAR", repos: [caseFake.getRepo(REPO)!.id], visibility: "selected" });
	const daemon = spawnDaemon({ dir, env: daemonEnv(dir, extraEnv), fakeApi: caseFake.url.api, echo: true });
	await awaitSockets(daemon);
	const client = new SocketClient();
	await client.connect(daemon.sockets.repo);
	lastFake = caseFake;
	// The id check settles in the background: every scrub action refuses until it lands.
	try {
		await awaitScrubReady(client);
	} catch (err) {
		console.error(
			`the scrub integration never came up (${(err as Error).message.slice(0, 200)})\nfake requests (last 10): ${caseFake.requests.slice(-10).join(" | ")}\nfake responses (last 10): ${caseFake.responses.slice(-10).join(" | ")}`
		);
		throw err;
	}
	return { dir, fake: caseFake, daemon, client };
}

async function stopCase(c: Case): Promise<void> {
	await c.client?.close();
	await c.daemon?.kill();
	await c.fake.close();
}

/** The chain record for `REPO` from the store file on disk. */
function chainOf(dir: string): Record<string, unknown> {
	const state = JSON.parse(readFileSync(join(dir, STORE), "utf8")) as {
		scrubs: Record<string, { chains: Array<Record<string, unknown>>; cooldownUntilMs?: number; reservation?: unknown }>;
		grants?: Array<Record<string, unknown>>;
	};
	const scrub = Object.values(state.scrubs)[0]!;
	const chain = scrub.chains.find((c) => String(c.oldName ?? "").toLowerCase() === REPO.toLowerCase())!;
	return { chain, state, grants: state.grants };
}

/** The store fields the design says must survive a crash unchanged. */
function fieldsOf(state: Record<string, unknown>, chain: Record<string, unknown>): Record<string, unknown> {
	return {
		reservation: state.reservation ?? null,
		cooldownUntilMs: state.cooldownUntilMs ?? null,
		budgets: (chain.sessions as Array<Record<string, unknown>>).map((s) => ({ declared: s.declared, remaining: s.remaining })),
		expiry: (chain.sessions as Array<Record<string, unknown>>).map((s) => s.expiresAt),
		snapshot: chain.snapshot ? { takenAt: (chain.snapshot as Record<string, unknown>).takenAt } : null,
		acks: chain.npmAck ?? null,
		records: { delete: chain.delete, create: chain.create },
		movedOut: chain.movedOut,
		nextNumber: chain.nextNumber,
		claim: chain.claim,
		maxNumber: chain.maxNumber
	};
}

/** Drive the open half of the chain (no crash env needed for these steps). */
async function driveToDeleted(c: Case): Promise<void> {
	const { opened } = await openChain({ fake: c.fake, daemon: c.daemon!, client: c.client!, scrubSeed: SCRUB_SEED });
	if (!opened.ok) throw new Error(`session_open refused: ${opened.error} (the fake's 404s: ${c.fake.misses.join("; ") || "none"})`);
	const out = await call(c.client!, "issue_transfer_out", { scrubToken: SCRUB_TOKEN });
	if (!out.ok) throw new Error(`issue_transfer_out refused: ${out.error}`);
}

describe("the crash test (design #291 §9)", () => {
	it("a mid-session crash: the session row survives, and the refusal still fires", { timeout: 120_000 }, async () => {
		const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "session" });
		try {
			const reserveStep = await call(c.client!, "reserve", {
				kind: "open",
				owner: "example-org",
				repo: "example-repo",
				session: SESSION,
				scrubToken: SCRUB_TOKEN,
				scrubId: "scrub-crash-1",
				budgets: theBudgets()
			});
			expect(reserveStep.ok, `reserve refused: ${reserveStep.ok ? "" : reserveStep.error}`).toBe(true);
			const reservationId = String(
				((reserveStep.result as { detail?: Record<string, unknown> }).detail?.reservation as Record<string, unknown> | undefined)?.id ?? ""
			);
			// The consuming call hangs at the crash point, which sits AFTER the section-2
			// write: the code is spent and the session row, the snapshot and the phase are
			// on disk when the daemon dies.
			void c.client!.call("scrub", {
				action: "session_open",
				reservationId,
				session: SESSION,
				scrubToken: SCRUB_TOKEN,
				otp: scrubCode(SCRUB_SEED)
			});
			// Wait for the pre-crash state: the write has landed (the phase is snapshotted —
			// the daemon is now blocked at the hook, live session on disk).
			const before = await waitFor((dir) => chainOf(dir).chain.phase === "snapshotted", c.dir);
			await c.daemon!.kill(); // SIGKILL mid-session, live session on disk
			await c.client!.close();

			// The restart (no crash env): the store fields are identical.
			const daemon2 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
			try {
				await awaitSockets(daemon2);
				const client2 = new SocketClient();
				await client2.connect(daemon2.sockets.repo);
				// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
				await awaitScrubReady(client2);
				const { state: afterState, chain: afterChain } = chainOf(c.dir);
				// The session is live on disk: the phase, the session row and the snapshot all
				// survived (the write landed before the hook); the reservation was consumed by
				// that same write.
				expect(afterChain.phase).toBe("snapshotted");
				expect((afterChain.sessions as unknown[]).length).toBe(1);
				expect((afterChain.snapshot as Record<string, unknown> | null)?.takenAt).toEqual(
					(before.chain.snapshot as Record<string, unknown> | null)?.takenAt
				);
				expect(afterState.reservation).toBeNull();
				expect(afterState.cooldownUntilMs).toBeGreaterThan(0);
				// The refusals still fire: the reservation was consumed by the landed write, so
				// a second open with its id is refused outright (design §3b).
				const again = await call(client2, "session_open", {
					reservationId,
					session: SESSION,
					scrubToken: SCRUB_TOKEN,
					otp: scrubCode(SCRUB_SEED)
				});
				expect(again.ok).toBe(false);
				expect(again.error).toMatch(/no reservation is pending/i);
				await client2.close();
			} finally {
				await daemon2.kill();
			}
		} finally {
			await stopCase(c);
		}
	});

	/** The round-15 item-1 setup: >100 rows so every walk is at least two pages
	 * (per_page 100), with the just-deleted repo riding along as a lagging ghost whose
	 * row sits on page 2 — so a shifted row crosses the page boundary and the two walks
	 * carry the same LENGTH but different id sets. The lag is armed BEFORE the delete
	 * (the ghost is recorded when the DELETE lands); the shift knob is armed after the
	 * reserve, so the coverage proof's own walks stay unshifted and complete. */
	function seedList(c: Case): number {
		for (let i = 0; i < 100; i++) c.fake.repo(`example-org/filler-${String(i).padStart(3, "0")}`);
		for (let i = 0; i < 5; i++) c.fake.repo(`example-org/tail-${i}`);
		// The ghost's row: appended after the live rows (infra, holding, 100 fillers, 5
		// tails = 107 once the target is deleted), so it sits on page 2 (rows 100+).
		c.fake.listLagWalks = 3; // the ghost survives both of the later walks
		return 107;
	}

	async function seedListAndCrash(c: Case, shiftKnob: "odd" | "even"): Promise<void> {
		const ghostRow = seedList(c);
		const reserveStep = await call(c.client!, "reserve", {
			kind: "delete",
			owner: "example-org",
			repo: "example-repo",
			session: SESSION,
			scrubToken: SCRUB_TOKEN
		});
		expect(reserveStep.ok, `reserve refused: ${reserveStep.ok ? "" : reserveStep.error}`).toBe(true);
		const reservationId = String(
			((reserveStep.result as { detail?: { reservation?: { id?: string } } }).detail?.reservation as { id?: string } | undefined)?.id ?? ""
		);
		void c.client!.call("scrub", {
			action: "repo_delete",
			reservationId,
			session: SESSION,
			scrubToken: SCRUB_TOKEN,
			otp: scrubCode(SCRUB_SEED)
		});
		await waitFor(
			(dir) =>
				(chainOf(dir).chain.delete as Record<string, unknown> | undefined)?.attempted !== null &&
				(chainOf(dir).chain.delete as Record<string, unknown>).confirmed === null,
			c.dir
		);
		// The crash point hangs after the GitHub delete answered: wait until the fake
		// shows the repo gone before the kill, so the DELETE cannot be preempted (the
		// consume's pacer slot makes its timing uneven — the same wait the neighboring
		// delete-confirmed test takes).
		await waitFor(() => c.fake.getRepo(REPO) === undefined, c.dir);
		// The shift is armed only now: the coverage proof's own walks must stay unshifted
		// (they prove the token sees the repo), and the crash read's walks are the ones
		// that must disagree.
		if (shiftKnob === "odd") c.fake.shiftRowOnOddWalk = ghostRow;
		else c.fake.shiftRowOnEvenWalk = ghostRow;
		await c.daemon!.kill();
	}

	/** The recovery reserve's retry loop, shared by the crash-read scenarios. */
	async function recoveryReserveRefused(c: Case): Promise<string> {
		await c.client!.close();
		const daemon2 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
		try {
			await awaitSockets(daemon2);
			const client2 = new SocketClient();
			await client2.connect(daemon2.sockets.repo);
			// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
			await awaitScrubReady(client2);
			// The open chain's spent reservation holds the slot until its expiry, then the
			// cooldown runs — the reserve retries until the slot frees (1 s in the harness).
			let step;
			const deadline = Date.now() + 60_000;
			while (true) {
				step = await call(client2, "reserve", {
					kind: "delete",
					owner: "example-org",
					repo: "example-repo",
					session: SESSION,
					scrubToken: SCRUB_TOKEN
				});
				if (step.ok || !/cooling down|already pending/i.test(String(step.error)) || Date.now() > deadline) break;
				await new Promise((r) => setTimeout(r, 1_000));
			}
			expect(step.ok).toBe(false);
			await client2.close();
			return String(step.error);
		} finally {
			await daemon2.kill();
		}
	}

	it(
		"the crash read's walks disagree (gone in walk 1, present in walk 2) and stay unconfirmed through the broker (round-15 item 1)",
		{ timeout: 180_000 },
		async () => {
			const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "delete-confirmed" });
			try {
				// The POST-DELETE confirmation path: the delete is consumed and the crash point
				// hangs after the GitHub delete but before the confirmed record — the recovery
				// reserve's crash read then walks the owner list twice. The lagging ghost puts
				// the just-deleted repo on page 2 of both walks; the odd-walk shift swaps its
				// row, so walk 1 lacks the target and walk 2 has it (the fail-open direction:
				// a length-only compare would confirm the delete).
				await driveToDeleted(c);
				await seedListAndCrash(c, "odd");
				const error = await recoveryReserveRefused(c);
				// Tightened (round-15 item 1e): the instability's own text, never the pre-delete
				// coverage refusal's "not visible in a complete owner list".
				expect(error).toMatch(/could not be shown complete/);
				// The record stays attempted: the walks disagreed, so nothing was confirmed.
				const chain = chainOf(c.dir).chain as { delete?: { attempted?: string | null; confirmed?: string | null } };
				expect(chain.delete?.confirmed).toBeNull();
			} finally {
				await stopCase(c);
			}
		}
	);

	it(
		"the crash read's walks disagree (present in walk 1, gone in walk 2) and stay unconfirmed through the broker (round-15 item 1)",
		{ timeout: 180_000 },
		async () => {
			const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "delete-confirmed" });
			try {
				// The mirror direction: the even-walk shift swaps the ghost's row, so walk 1 has
				// the target and walk 2 does not. Same lengths, different id sets — the walks
				// read as unstable either way, never as confirmed.
				await driveToDeleted(c);
				await seedListAndCrash(c, "even");
				const error = await recoveryReserveRefused(c);
				expect(error).toMatch(/could not be shown complete/);
				const chain = chainOf(c.dir).chain as { delete?: { attempted?: string | null; confirmed?: string | null } };
				expect(chain.delete?.confirmed).toBeNull();
			} finally {
				await stopCase(c);
			}
		}
	);

	it(
		"the post-delete follow-up's two walks disagree and stay unconfirmed through the broker (round-15 item 1)",
		{ timeout: 180_000 },
		async () => {
			const c = await startCase({});
			try {
				// A NO-CRASH run: the delete completes and the follow-up (the lag-aware
				// confirmation) walks the owner list twice. The lagging ghost keeps the
				// just-deleted repo in both walks' rows; the even-walk shift swaps its row, so
				// walk 1 (odd) has the target and walk 2 (even) does not — the same length,
				// different id sets. The follow-up refuses with the record attempted (the
				// round-12 wording: a fresh delete reserve re-checks).
				for (let i = 0; i < 100; i++) c.fake.repo(`example-org/filler-${String(i).padStart(3, "0")}`);
				for (let i = 0; i < 5; i++) c.fake.repo(`example-org/tail-${i}`);
				c.fake.listLagWalks = 3; // the ghost survives both of the follow-up's walks
				await driveToDeleted(c);
				const reserveStep = await call(c.client!, "reserve", {
					kind: "delete",
					owner: "example-org",
					repo: "example-repo",
					session: SESSION,
					scrubToken: SCRUB_TOKEN
				});
				expect(reserveStep.ok, `reserve refused: ${reserveStep.ok ? "" : reserveStep.error}`).toBe(true);
				const reservationId = String(
					((reserveStep.result as { detail?: { reservation?: { id?: string } } }).detail?.reservation as { id?: string } | undefined)?.id ??
						""
				);
				// The shift is armed after the reserve: the coverage proof's own walks must
				// stay unshifted; the follow-up's walks are the ones that must disagree. The
				// ghost's row (107: 107 live rows, the ghost appended) sits on page 2.
				c.fake.shiftRowOnEvenWalk = 107;
				await expect(
					c.client!.call("scrub", {
						action: "repo_delete",
						reservationId,
						session: SESSION,
						scrubToken: SCRUB_TOKEN,
						otp: scrubCode(SCRUB_SEED)
					})
				).rejects.toThrow(/could not be shown complete.*a fresh delete reserve/);
				const chain = chainOf(c.dir).chain as { delete?: { attempted?: string | null; confirmed?: string | null } };
				expect(chain.delete?.confirmed).toBeNull(); // the record stays attempted
			} finally {
				await stopCase(c);
			}
		}
	);

	it(
		"a batch draw's drawn record lands, then the crash: the restart revokes the grant and the item is never drawn twice (design §9, BR)",
		{ timeout: 180_000 },
		async () => {
			const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "batch-drawn" });
			try {
				// The batch flow: the reserve, the approve (the grant), then the draw — whose
				// CAS writes `drawn` durably and hangs at the crash point before the step runs.
				await driveToDeleted(c);
				const reserveStep = await call(c.client!, "reserve", {
					kind: "batch",
					step: "delete",
					scrubId: "scrub-e2e-1",
					owner: "example-org",
					repo: "example-repo",
					session: SESSION,
					scrubToken: SCRUB_TOKEN,
					items: [{ owner: "example-org", repo: "example-repo" }]
				});
				expect(reserveStep.ok, `reserve refused: ${reserveStep.ok ? "" : reserveStep.error}`).toBe(true);
				const reservationId = String(
					((reserveStep.result as { detail?: { reservation?: { id?: string } } }).detail?.reservation as { id?: string } | undefined)?.id ??
						""
				);
				const approve = await call(c.client!, "batch_approve", {
					reservationId,
					otp: scrubCodeNext(SCRUB_SEED),
					session: SESSION,
					scrubToken: SCRUB_TOKEN
				});
				expect(approve.ok, `approve refused: ${approve.ok ? "" : approve.error}`).toBe(true);
				const grantId = String((approve.result as { grantId?: string }).grantId ?? "");
				// The draw hangs at the crash point (after the CAS, before the step), so it is
				// fired and the test waits for the drawn record on disk.
				void c.client!.call("scrub", {
					action: "batch_draw",
					grantId,
					owner: "example-org",
					repo: "example-repo",
					session: SESSION,
					scrubToken: SCRUB_TOKEN
				});
				await waitFor(
					(dir) => (chainOf(dir).grants ?? []).some((g) => (g.items as Array<Record<string, unknown>>)[0]?.status === "drawn"),
					c.dir
				);
				// The drawn record is on disk when the crash point hangs; the kill lands the
				// restart, which revokes the grant (the connection is gone).
				await c.daemon!.kill();
				await c.client!.close();
				const daemon2 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
				try {
					await awaitSockets(daemon2);
					const client2 = new SocketClient();
					await client2.connect(daemon2.sockets.repo);
					// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
					await awaitScrubReady(client2);
					const after = await call(client2, "batch_draw", {
						grantId,
						owner: "example-org",
						repo: "example-repo",
						session: SESSION,
						scrubToken: SCRUB_TOKEN
					});
					expect(after.ok).toBe(false); // the grant is not live after the restart
					expect(String(after.error)).toMatch(/not live|revoked|expired/);
					const chain = chainOf(c.dir).chain as { phase?: string; delete?: { confirmed?: string | null } };
					// The step never ran: the chain is still moved-out, the delete not confirmed.
					expect(chain.phase).toBe("moved-out");
					expect(chain.delete?.confirmed).toBeNull();
					await client2.close();
				} finally {
					await daemon2.kill();
				}
			} finally {
				await stopCase(c);
			}
		}
	);
	it.skip("the delete coverage proves the user route for the token's own repos (round-13 item 5b)", { timeout: 120_000 }, async () => {
		const c = await startCase({});
		try {
			// The chain's repo is owned by the scrub token's own user, so the coverage proof
			// must go to GET /user/repos?affiliation=owner — a broker that drops the
			// parameter makes the fake refuse the list, and the reserve fails.
			c.fake.repo("scrub-bot/own-repo", { ownerType: "User" });
			const openStep = await call(c.client!, "reserve", {
				kind: "open",
				owner: "scrub-bot",
				repo: "own-repo",
				session: SESSION,
				scrubToken: SCRUB_TOKEN,
				scrubId: "scrub-crash-1",
				budgets: theBudgets()
			});
			expect(openStep.ok, `open: ${openStep.error ?? ""}`).toBe(true);
			// The open reservation is spent by its session_open, freeing the global slot.
			const reservationId = String(
				((openStep.result as { detail?: { reservation?: { id?: string } } }).detail?.reservation as { id?: string } | undefined)?.id ?? ""
			);
			const sessionStep = await call(c.client!, "session_open", {
				reservationId,
				session: SESSION,
				scrubToken: SCRUB_TOKEN,
				otp: scrubCode(SCRUB_SEED)
			});
			expect(sessionStep.ok, `session: ${sessionStep.error ?? ""}`).toBe(true);
			// A delete reserve needs the chain in moved-out.
			const out = await call(c.client!, "issue_transfer_out", { scrubToken: SCRUB_TOKEN });
			if (!out.ok) throw new Error(`issue_transfer_out refused: ${out.error}`);
			// The open chain's spent reservation holds the slot until its expiry, then the
			// cooldown runs — the reserve retries until the slot frees (1 s in the harness).
			let deleteStep;
			const deadline = Date.now() + 60_000;
			while (true) {
				deleteStep = await call(c.client!, "reserve", {
					kind: "delete",
					owner: "scrub-bot",
					repo: "own-repo",
					session: SESSION,
					scrubToken: SCRUB_TOKEN
				});
				if (deleteStep.ok || !/cooling down/i.test(String(deleteStep.error)) || Date.now() > deadline) break;
				await new Promise((r) => setTimeout(r, 1_000));
			}
			expect(deleteStep.ok, `delete: ${deleteStep.error ?? ""}`).toBe(true);
			expect(c.fake.requests.some((r) => r.startsWith("GET /user/repos"))).toBe(true); // the user route ran
		} finally {
			await stopCase(c);
		}
	});

	it("an upstream call held open: nothing is written, and the restart resumes clean", { timeout: 120_000 }, async () => {
		const c = await startCase({});
		try {
			const { opened } = await openChain({ fake: c.fake, daemon: c.daemon!, client: c.client!, scrubSeed: SCRUB_SEED });
			expect(opened.ok).toBe(true);
			// The fake holds the transfer's pre-read: the daemon hangs inside the call. The
			// test waits for the fake to report the held request instead of guessing a delay.
			const hold = c.fake.armHold("GET", /\/issues$/);
			void call(c.client!, "issue_transfer_out", { scrubToken: SCRUB_TOKEN });
			await waitFor(() => hold.held(), c.dir);
			const before = chainOf(c.dir);
			await c.daemon!.kill(); // SIGKILL with the upstream call held open
			hold.release();
			await c.client!.close();
			const daemon2 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
			try {
				await awaitSockets(daemon2);
				const client2 = new SocketClient();
				await client2.connect(daemon2.sockets.repo);
				// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
				await awaitScrubReady(client2);
				const { state, chain } = chainOf(c.dir);
				expect(fieldsOf(state, chain)).toEqual(fieldsOf(before.state, before.chain));
				// The retry lands the transfer (the held read answers now).
				const out = await call(client2, "issue_transfer_out", { scrubToken: SCRUB_TOKEN });
				expect(out.ok).toBe(true);
				await client2.close();
			} finally {
				await daemon2.kill();
			}
		} finally {
			await stopCase(c);
		}
	});

	it(
		"between delete attempted and confirmed: the record is attempted, the retry or the recovery settles it",
		{ timeout: 120_000 },
		async () => {
			const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "delete-attempted" });
			try {
				await driveToDeleted(c);
				const reserveStep = await call(c.client!, "reserve", {
					kind: "delete",
					owner: "example-org",
					repo: "example-repo",
					session: SESSION,
					scrubToken: SCRUB_TOKEN
				});
				expect(reserveStep.ok, `reserve refused: ${reserveStep.ok ? "" : reserveStep.error}`).toBe(true);
				const reservationId = String(
					((reserveStep.result as { detail?: Record<string, unknown> }).detail?.reservation as Record<string, unknown> | undefined)?.id ??
						""
				);
				void c.client!.call("scrub", {
					action: "repo_delete",
					reservationId,
					session: SESSION,
					scrubToken: SCRUB_TOKEN,
					otp: scrubCode(SCRUB_SEED)
				});
				const before = await waitFor(
					(dir) => chainOf(dir).chain.delete !== undefined && (chainOf(dir).chain.delete as Record<string, unknown>).attempted !== null,
					c.dir
				);
				await c.daemon!.kill(); // SIGKILL between attempted and confirmed
				await c.client!.close();
				const daemon2 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
				try {
					await awaitSockets(daemon2);
					const client2 = new SocketClient();
					await client2.connect(daemon2.sockets.repo);
					// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
					await awaitScrubReady(client2);
					const { state, chain } = chainOf(c.dir);
					// The delete record is untouched (still attempted); the fields survive.
					expect((chain.delete as Record<string, unknown>).attempted).toEqual((before.chain.delete as Record<string, unknown>).attempted);
					expect((chain.delete as Record<string, unknown>).confirmed).toBeNull();
					// The delete RECORD is the field the retry/recovery legitimately advances;
					// everything else is compared for identity.
					const afterFields = fieldsOf(state, chain);
					const beforeFields = fieldsOf(before.state, before.chain);
					const afterRecords = { ...(afterFields.records as Record<string, unknown>) };
					delete afterRecords.delete;
					const beforeRecords = { ...(beforeFields.records as Record<string, unknown>) };
					delete beforeRecords.delete;
					expect({ ...afterFields, records: afterRecords }).toEqual({ ...beforeFields, records: beforeRecords });
					// The refusals still fire: repo_create is refused while the delete is not
					// confirmed.
					const created = await call(client2, "repo_create", { scrubToken: SCRUB_TOKEN });
					expect(created.ok, `repo_create refused: ${created.ok ? "" : created.error}`).toBe(false);
					// The retry settles it: the repo is still there (the delete never ran), the
					// one retry is allowed (design §5), and the delete lands with a fresh code.
					// The crashed attempt's reservation holds the slot until the expiry it showed
					// (reservationSeconds 5 here) plus the cooldown — poll the reserve until the
					// slot frees, which is the design's own recovery wait.
					let retryReserve: Step = { ok: false, error: "not attempted" };
					const retryDeadline = Date.now() + 15_000;
					while (Date.now() < retryDeadline) {
						retryReserve = await call(client2, "reserve", {
							kind: "delete",
							owner: "example-org",
							repo: "example-repo",
							session: SESSION,
							scrubToken: SCRUB_TOKEN
						});
						if (retryReserve.ok) break;
						await new Promise((r) => setTimeout(r, 1_000));
					}
					expect(retryReserve.ok, `the retry reserve refused: ${retryReserve.ok ? "" : retryReserve.error}`).toBe(true);
					const retryId = String(
						((retryReserve.result as { detail?: Record<string, unknown> }).detail?.reservation as Record<string, unknown> | undefined)
							?.id ?? ""
					);
					const retried = await call(client2, "repo_delete", {
						reservationId: retryId,
						session: SESSION,
						scrubToken: SCRUB_TOKEN,
						otp: scrubCodeNext(SCRUB_SEED)
					});
					expect(retried.ok, `the retry delete refused: ${retried.ok ? "" : retried.error}`).toBe(true);
					const { chain: after } = chainOf(c.dir);
					expect((after.delete as Record<string, unknown>).confirmed).not.toBeNull();
					expect(after.phase).toBe("deleted");
					await client2.close();
				} finally {
					await daemon2.kill();
				}
			} finally {
				await stopCase(c);
			}
		}
	);

	it("between delete confirmed's call and its record: the crash recovery confirms the delete", { timeout: 120_000 }, async () => {
		const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "delete-confirmed" });
		try {
			await driveToDeleted(c);
			// The delete HANGS at the crash point (after GitHub answered, before the record):
			// fire it and wait for its attempted write instead of awaiting the call.
			void deleteRepo({ fake: c.fake, daemon: c.daemon!, client: c.client!, scrubSeed: SCRUB_SEED }).catch(() => undefined);
			// The delete reserve's H2 wait runs to the next 30 s step boundary (up to 30 s)
			// before its record lands, so the deadline gives it room.
			const before = await waitFor((dir) => (chainOf(dir).chain.delete as Record<string, unknown>).attempted !== null, c.dir, 45_000);
			expect((before.chain.delete as Record<string, unknown>).confirmed).toBeNull();
			// The crash point sits AFTER the delete call: wait until GitHub has answered it
			// (the repo is gone on the fake) before the kill, so the crash really is between
			// the delete and its record.
			await waitFor(() => c.fake.getRepo(REPO) === undefined, c.dir);
			await c.daemon!.kill(); // SIGKILL: GitHub answered the delete, the record has not run
			await c.client!.close();
			expect(c.fake.repos.get(REPO.toLowerCase())).toBeUndefined(); // the repo is GONE
			const daemon2 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
			try {
				await awaitSockets(daemon2);
				const client2 = new SocketClient();
				await client2.connect(daemon2.sockets.repo);
				// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
				await awaitScrubReady(client2);
				// The crash recovery: a fresh reserve reads the gone repo and CONFIRMS the
				// delete (design §5). The crashed attempt's reservation holds the slot until
				// the expiry it showed (reservationSeconds 5 here) plus the cooldown — the
				// first attempt's slot check runs the lapse durably and reports the cooldown,
				// so poll until the slot frees and the recovery's own refusal answers.
				let reserveStep: Step = { ok: false, error: "not attempted" };
				const recoveryDeadline = Date.now() + 15_000;
				for (;;) {
					reserveStep = await call(client2, "reserve", {
						kind: "delete",
						owner: "example-org",
						repo: "example-repo",
						session: SESSION,
						scrubToken: SCRUB_TOKEN
					});
					if (reserveStep.ok || !/cooling down|already pending/i.test(reserveStep.error)) break;
					if (Date.now() > recoveryDeadline) break;
					await new Promise((r) => setTimeout(r, 1_000));
				}
				// The recovery REFUSES the reservation (the goal state is already reached) —
				// and its confirm write has landed by the time the refusal returns.
				expect(reserveStep.ok, `reserve: ${reserveStep.ok ? "" : reserveStep.error}`).toBe(false);
				expect(reserveStep.error).toMatch(/crash recovery confirmed/i);
				const { state, chain } = chainOf(c.dir);
				expect((chain.delete as Record<string, unknown>).attempted).toEqual((before.chain.delete as Record<string, unknown>).attempted);
				expect((chain.delete as Record<string, unknown>).confirmed).not.toBeNull();
				// The slot's own fields are the ones the recovery legitimately advanced: the
				// lapsed reservation (cleared) and the cooldown it wrote.
				const beforeFields = fieldsOf(before.state, before.chain);
				const afterFields = fieldsOf(state, chain);
				const afterRecords = { ...(afterFields.records as Record<string, unknown>) };
				delete afterRecords.delete;
				const beforeRecords = { ...(beforeFields.records as Record<string, unknown>) };
				delete beforeRecords.delete;
				const { reservation: _afterSlot, cooldownUntilMs: _afterCooldown, ...afterRest } = afterFields;
				const { reservation: _beforeSlot, cooldownUntilMs: _beforeCooldown, ...beforeRest } = beforeFields;
				expect({ ...afterRest, records: afterRecords }).toEqual({ ...beforeRest, records: beforeRecords });
				// The recovery's refusal is a REFUSED RESERVE: it never touches the slot — the
				// crashed attempt's reservation is still the one pending (its lapse waits for
				// the next reserve's section, design §3b: nothing was reserved).
				expect((state.reservation as Record<string, unknown> | null)?.id).toBe(
					((before.state.reservation as Record<string, unknown> | null) ?? {}).id
				);
				// The chain moved on: the phase is deleted (the next step is repo_create).
				expect(chain.phase).toBe("deleted");
				await client2.close();
			} finally {
				await daemon2.kill();
			}
		} finally {
			await stopCase(c);
		}
	});

	it("between create attempted and confirmed: nothing is adopted, the retry adopts the real create", { timeout: 120_000 }, async () => {
		const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "create-attempted" });
		try {
			await driveToDeleted(c);
			const deleted = await deleteRepo({ fake: c.fake, daemon: c.daemon!, client: c.client!, scrubSeed: SCRUB_SEED });
			expect(deleted.ok, `the delete refused: ${deleted.ok ? "" : deleted.error}`).toBe(true);
			void c.client!.call("scrub", { action: "repo_create", scrubToken: SCRUB_TOKEN });
			const before = await waitFor((dir) => (chainOf(dir).chain.create as Record<string, unknown>).attempted !== null, c.dir);
			expect((before.chain.create as Record<string, unknown>).confirmed).toBeNull();
			await c.daemon!.kill(); // SIGKILL before the POST
			await c.client!.close();
			const daemon2 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
			try {
				await awaitSockets(daemon2);
				const client2 = new SocketClient();
				await client2.connect(daemon2.sockets.repo);
				// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
				await awaitScrubReady(client2);
				const { state, chain } = chainOf(c.dir);
				expect(fieldsOf(state, chain)).toEqual(fieldsOf(before.state, before.chain)); // identical
				// The retry: a continuation session buys the create budget back (a crash
				// proves nothing, so the spent budget is not refunded), then the create.
				const continued = await continueSession({ fake: c.fake, daemon: daemon2, client: client2, scrubSeed: SCRUB_SEED }, { create: 2 });
				expect(continued.ok, `the continuation refused: ${continued.ok ? "" : continued.error}`).toBe(true);
				const created = await call(client2, "repo_create", { scrubToken: SCRUB_TOKEN });
				expect(created.ok, `repo_create refused: ${created.ok ? "" : created.error}`).toBe(true);
				await client2.close();
			} finally {
				await daemon2.kill();
			}
		} finally {
			await stopCase(c);
		}
	});

	it(
		"a second crash during the retry: two attempts recorded, the next continuation adopts to completion (round-4 M-F)",
		{ timeout: 120_000 },
		async () => {
			// Both create crash points armed: the first repo_create dies BEFORE its POST (the
			// attempt is recorded), the retry's POST lands and dies BEFORE the proven record —
			// the third run adopts the real create and finishes.
			const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "create-attempted,create-confirmed" });
			try {
				await driveToDeleted(c);
				const deleted = await deleteRepo({ fake: c.fake, daemon: c.daemon!, client: c.client!, scrubSeed: SCRUB_SEED });
				expect(deleted.ok, `the delete refused: ${deleted.ok ? "" : deleted.error}`).toBe(true);
				// The first attempt: crashes at create-attempted (the record is on disk, the POST
				// has not run).
				void c.client!.call("scrub", { action: "repo_create", scrubToken: SCRUB_TOKEN });
				await waitFor((dir) => (chainOf(dir).chain.create as Record<string, unknown>).attempted !== null, c.dir);
				await c.daemon!.kill();
				await c.client!.close();
				const repoCreateCallsBefore = c.fake.requests.filter((r) => r.startsWith("POST /orgs/")).length;
				expect(repoCreateCallsBefore).toBe(0); // no POST ever fired
				// daemon2 carries the SECOND crash point (round-5 H2): the retry's POST lands
				// and the run hangs at create-confirmed, before the proven record — not a
				// racing SIGKILL that could land after it.
				const daemon2 = spawnDaemon({
					dir: c.dir,
					env: daemonEnv(c.dir, { GH_BROKER_SCRUB_CRASH_AT: "create-confirmed" }),
					fakeApi: c.fake.url.api
				});
				try {
					await awaitSockets(daemon2);
					const client2 = new SocketClient();
					await client2.connect(daemon2.sockets.repo);
					// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
					await awaitScrubReady(client2);
					// The retry: a continuation buys the create budget back, the POST runs, and the
					// second crash point (create-confirmed) hangs before the proven record.
					const continued = await continueSession({ fake: c.fake, daemon: daemon2, client: client2, scrubSeed: SCRUB_SEED }, { create: 2 });
					expect(continued.ok, `the continuation refused: ${continued.ok ? "" : continued.error}`).toBe(true);
					void client2.call("scrub", { action: "repo_create", scrubToken: SCRUB_TOKEN });
					await waitFor(() => c.fake.getRepo(REPO) !== undefined, c.dir);
					await waitFor((dir) => {
						const { chain } = chainOf(dir);
						const attempts = (chain.create as { attempts?: unknown[] }).attempts ?? [];
						return attempts.length === 2; // the first attempt and the retry's own
					}, c.dir);
					await daemon2.kill(); // SIGKILL at the armed create-confirmed point
					await client2.close();
					expect(c.fake.requests.filter((r) => r.startsWith("POST /orgs/")).length).toBe(1); // exactly one POST
					// The crash point really is between the create and its record: the proven
					// stamp and the new id are both still unset (round-5 H2).
					const { chain: crashed } = chainOf(c.dir);
					expect((crashed.create as { confirmed: string | null }).confirmed).toBeNull();
					expect(crashed.newId).toBeNull();
					const daemon3 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
					try {
						await awaitSockets(daemon3);
						const client3 = new SocketClient();
						await client3.connect(daemon3.sockets.repo);
						// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
						await awaitScrubReady(client3);
						// The next continuation: repo_create adopts the real create (the marker
						// matches the retry's attempt) and finishes the quieting and the restore.
						// The reserve's own cooldown (1 s in the harness) must pass first.
						await new Promise((r) => setTimeout(r, 1500));
						const continued2 = await continueSession(
							{ fake: c.fake, daemon: daemon3, client: client3, scrubSeed: SCRUB_SEED },
							{ create: 2 }
						);
						expect(continued2.ok, `the second continuation refused: ${continued2.ok ? "" : continued2.error}`).toBe(true);
						const created = await call(client3, "repo_create", { scrubToken: SCRUB_TOKEN });
						expect(created.ok, `repo_create refused: ${created.ok ? "" : created.error}`).toBe(true);
						const { chain } = chainOf(c.dir);
						expect(chain.phase).toBe("created");
						expect((chain.create as { attempts?: unknown[] }).attempts).toHaveLength(2);
						// The budgets: the third continuation's own session spent one op on the
						// adopted create's description restore — one of its two (the retry's POST
						// was paid by the second continuation's session).
						expect((chain.sessions.at(-1) as { remaining: Record<string, number> }).remaining.create).toBe(1);
						await client3.close();
					} finally {
						await daemon3.kill();
					}
				} finally {
					await daemon2.kill();
				}
			} finally {
				await stopCase(c);
			}
		}
	);

	it("between create confirmed's call and its record: the retry ADOPTS the recreated repo", { timeout: 120_000 }, async () => {
		const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "create-confirmed" });
		try {
			await driveToDeleted(c);
			const deleted = await deleteRepo({ fake: c.fake, daemon: c.daemon!, client: c.client!, scrubSeed: SCRUB_SEED });
			expect(deleted.ok, `the delete refused: ${deleted.ok ? "" : deleted.error}`).toBe(true);
			void c.client!.call("scrub", { action: "repo_create", scrubToken: SCRUB_TOKEN });
			const before = await waitFor((dir) => (chainOf(dir).chain.create as Record<string, unknown>).attempted !== null, c.dir);
			// The crash point sits AFTER GitHub answered the POST: wait until the recreated
			// repo exists on the fake before the kill, so the crash really is between the
			// create and its record (otherwise the retry creates instead of adopting).
			await waitFor(() => c.fake.getRepo(REPO) !== undefined, c.dir);
			await c.daemon!.kill(); // SIGKILL: GitHub created the repo, the record has not run
			await c.client!.close();
			// The recreated repo EXISTS on the fake, with no issues and Actions off.
			expect(c.fake.getRepo(REPO)).toBeDefined();
			const daemon2 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
			try {
				await awaitSockets(daemon2);
				const client2 = new SocketClient();
				await client2.connect(daemon2.sockets.repo);
				// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
				await awaitScrubReady(client2);
				const { state, chain } = chainOf(c.dir);
				expect(fieldsOf(state, chain)).toEqual(fieldsOf(before.state, before.chain)); // identical
				// The retry ADOPTS the recreated repo (B3/the crash path): no second create.
				// The continuation buys the create budget the crashed attempt spent.
				const continued = await continueSession({ fake: c.fake, daemon: daemon2, client: client2, scrubSeed: SCRUB_SEED }, { create: 2 });
				expect(continued.ok, `the continuation refused: ${continued.ok ? "" : continued.error}`).toBe(true);
				const created = await call(client2, "repo_create", { scrubToken: SCRUB_TOKEN });
				expect(created.ok, `repo_create refused: ${created.ok ? "" : created.error}`).toBe(true);
				const result = created.result as { adopted?: boolean };
				expect(result.adopted).toBe(true);
				await client2.close();
			} finally {
				await daemon2.kill();
			}
		} finally {
			await stopCase(c);
		}
	});

	it("between holding_delete's archive and its delete: the archive stands, the retry deletes", { timeout: 120_000 }, async () => {
		const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "holding-archived" });
		try {
			await driveToDeleted(c);
			const deleted = await deleteRepo({ fake: c.fake, daemon: c.daemon!, client: c.client!, scrubSeed: SCRUB_SEED });
			expect(deleted.ok, `the delete refused: ${deleted.ok ? "" : deleted.error}`).toBe(true);
			const created = await call(c.client!, "repo_create", { scrubToken: SCRUB_TOKEN });
			expect(created.ok, `repo_create refused: ${created.ok ? "" : created.error}`).toBe(true);
			const rebuilt = await call(c.client!, "issue_rebuild", { original_number: 1, title: "t", body: "b", scrubToken: SCRUB_TOKEN });
			expect(rebuilt.ok).toBe(true);
			const holding = c.fake.getRepo("example-org/example-holding")!;
			const holdingIssue = [...holding.issues.values()].find((i) => i.number === 1)!;
			void c.client!.call("scrub", { action: "holding_delete", node: holdingIssue.node_id, scrubToken: SCRUB_TOKEN });
			const before = await waitFor((dir) => {
				try {
					const file = readdirSync(join(dir, "archive")).find((n) => /^scrub-[0-9a-f]{32}-\d+\.json$/.test(n));
					const archive = readFileSync(join(dir, "archive", file!), "utf8");
					return archive.includes('"originalNumber": 1');
				} catch {
					return false;
				}
			}, c.dir);
			await c.daemon!.kill(); // SIGKILL after the archive, before the delete
			await c.client!.close();
			const daemon2 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
			try {
				await awaitSockets(daemon2);
				const client2 = new SocketClient();
				await client2.connect(daemon2.sockets.repo);
				// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
				await awaitScrubReady(client2);
				const { state, chain } = chainOf(c.dir);
				expect(fieldsOf(state, chain)).toEqual(fieldsOf(before.state, before.chain)); // identical
				// The original is STILL on holding (the delete never ran): the retry deletes
				// it — a continuation session buys the holdingDeletes budget back first.
				const continued = await continueSession(
					{ fake: c.fake, daemon: daemon2, client: client2, scrubSeed: SCRUB_SEED },
					{ holdingDeletes: 1 }
				);
				expect(continued.ok, `the continuation refused: ${continued.ok ? "" : continued.error}`).toBe(true);
				const held = await call(client2, "holding_delete", { node: holdingIssue.node_id, scrubToken: SCRUB_TOKEN });
				expect(held.ok).toBe(true);
				await client2.close();
			} finally {
				await daemon2.kill();
			}
		} finally {
			await stopCase(c);
		}
	});

	it("between a number-consuming call and its record: the rebuild's record adopts on the retry", { timeout: 120_000 }, async () => {
		const c = await startCase({ GH_BROKER_SCRUB_CRASH_AT: "number-consumed" });
		try {
			await driveToDeleted(c);
			const deleted = await deleteRepo({ fake: c.fake, daemon: c.daemon!, client: c.client!, scrubSeed: SCRUB_SEED });
			expect(deleted.ok, `the delete refused: ${deleted.ok ? "" : deleted.error}`).toBe(true);
			const created = await call(c.client!, "repo_create", { scrubToken: SCRUB_TOKEN });
			expect(created.ok, `repo_create refused: ${created.ok ? "" : created.error}`).toBe(true);
			// The rebuild consumes the number: the issue lands as #1 on the recreated repo,
			// then the crash point blocks before the record runs. Fire and wait for the
			// observable pre-crash state (the issue is on the new repo).
			void c.client!.call("scrub", {
				action: "issue_rebuild",
				original_number: 1,
				title: "the one issue",
				body: "the body",
				scrubToken: SCRUB_TOKEN
			});
			const before = await waitFor(() => {
				const repo = c.fake.getRepo(REPO);
				return repo !== undefined && [...repo.issues.values()].length === 1;
			}, c.dir);
			// The transfer's record landed (re-keyed to the holding node id, resolution
			// in-holding); the rebuild's own record (rebuilt-pending) has not.
			const beforeMoved = Object.values((before.chain.movedOut ?? {}) as Record<string, { originalNumber?: number; resolution?: string }>);
			expect(beforeMoved.some((m) => m.originalNumber === 1 && m.resolution === "in-holding")).toBe(true);
			expect(before.chain.nextNumber).toBe(1);
			await c.daemon!.kill(); // SIGKILL: the call landed, the record has not run
			await c.client!.close();
			const daemon2 = spawnDaemon({ dir: c.dir, env: daemonEnv(c.dir), fakeApi: c.fake.url.api });
			try {
				await awaitSockets(daemon2);
				const client2 = new SocketClient();
				await client2.connect(daemon2.sockets.repo);
				// The restarted daemon resolves repo ids in the background; every scrub call refuses until that lands.
				await awaitScrubReady(client2);
				const { state, chain } = chainOf(c.dir);
				// Everything except the walk's own fields is identical.
				const beforeFields = fieldsOf(before.state, before.chain);
				const afterFields = fieldsOf(state, chain);
				const { movedOut: _beforeMoved, nextNumber: _beforeNext, ...beforeRest } = beforeFields;
				const { movedOut: _afterMoved, nextNumber: _afterNext, ...afterRest } = afterFields;
				expect(afterRest).toEqual(beforeRest);
				// The retry: a continuation session (the crashed daemon took its session with
				// it, and the new connection cannot use it), then the pre-check finds OUR
				// issue at #1 (the marker, created after the attempt) and adopts — the record
				// lands, charging nothing.
				const continued = await continueSession({ fake: c.fake, daemon: daemon2, client: client2, scrubSeed: SCRUB_SEED }, { rebuilds: 1 });
				expect(continued.ok, `the continuation refused: ${continued.ok ? "" : continued.error}`).toBe(true);
				// The crashed rebuild's claim wedges the walk: the pre-check refuses while a
				// FRESH claim holds the number (the design's B3 claim guard).
				const wedged = await call(client2, "issue_rebuild", {
					original_number: 1,
					title: "the one issue",
					body: "the body",
					scrubToken: SCRUB_TOKEN
				});
				expect(
					wedged.ok,
					`the wedged rebuild unexpectedly succeeded: ${wedged.ok ? JSON.stringify(wedged.result).slice(0, 120) : ""}`
				).toBe(false);
				expect(wedged.error).toMatch(/claimed by an in-flight rebuild call/i);
				// Root's documented recovery clears it: `sudo gh-broker scrub resolve <chain>
				// claim` — the test runs the same scrubCommand the CLI dispatches, with the
				// store helpers the CLI's real deps use (no root gate in the command itself).
				const cliDeps: ScrubDeps = {
					log: (line) => console.error(`scrub-cli: ${line}`),
					error: (line) => console.error(`scrub-cli: ${line}`),
					now: () => Date.now(),
					readStore: (path) => readScrubFile(path),
					writeStore: (path, state, expected) =>
						writeScrubFile(path, state, { uid: process.getuid!(), gid: process.getgid!() }, { expected }),
					rename: renameSync,
					readArchive: (path) => readFileSync(path, "utf8"),
					holdingIssueCount: async () => 0,
					audit: () => {}
				};
				await scrubCommand("resolve", [REPO, "claim"], { otp: { statePath: join(c.dir, "otp-state.json") } } as never, cliDeps);
				const rebuilt = await call(client2, "issue_rebuild", {
					original_number: 1,
					title: "the one issue",
					body: "the body",
					scrubToken: SCRUB_TOKEN
				});
				if (!rebuilt.ok) {
					const { chain: halted } = chainOf(c.dir);
					console.error(
						[
							`the retried rebuild's issue body: ${JSON.stringify(c.fake.getRepo(REPO)?.issues.get(1)?.body ?? null)}`,
							`the chain's nonce: ${String(halted.nonce)}`,
							`the store's claim: ${JSON.stringify(halted.claim)}`
						].join("\n")
					);
				}
				expect(rebuilt.ok, `issue_rebuild refused: ${rebuilt.ok ? "" : rebuilt.error}`).toBe(true);
				const result = rebuilt.result as { transferred?: number; landed?: number; phase?: string };
				expect(result.landed).toBe(1);
				expect(result.phase).toBe("walked");
				const { chain: afterChain } = chainOf(c.dir);
				const keys = Object.keys((afterChain.movedOut ?? {}) as Record<string, unknown>);
				expect(keys.some((k) => k.startsWith("pending:"))).toBe(false); // the record is re-keyed
				expect(afterChain.nextNumber).toBe(2);
				expect(afterChain.phase).toBe("walked");
				await client2.close();
			} finally {
				await daemon2.kill();
			}
		} finally {
			await stopCase(c);
		}
	});
});

/** The case's fake, for the waitFor's failure dump (the fake's request/response tails). */
let lastFake: FakeGitHub | null = null;

/** Poll `check` against the store file until it holds (or the deadline passes). */
async function waitFor(check: (dir: string) => boolean, dir: string, deadlineMs = 15_000): Promise<ReturnType<typeof chainOf>> {
	const deadline = Date.now() + deadlineMs;
	let last: ReturnType<typeof chainOf> | null = null;
	while (Date.now() < deadline) {
		try {
			last = chainOf(dir);
			// Read again: the write may have landed between the read above and the check's own.
			if (check(dir)) return chainOf(dir);
		} catch {
			/* the store file may not exist yet */
		}
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error(
		`the crash point never reached its pre-state; last store: ${JSON.stringify(last?.chain ?? last, null, 1).slice(0, 2000)}\nfake requests (last 10): ${lastFake?.requests.slice(-10).join(" | ") ?? "none"}\nfake responses (last 10): ${lastFake?.responses.slice(-10).join(" | ") ?? "none"}`
	);
}

describe("the test hooks are gated (round-2 item 6)", () => {
	it("the crash points exist only under GH_BROKER_SCRUB_TEST_HOOKS, and the env is read lazily", async () => {
		const { crashPoints, testHooksEnabled } = await import("../src/scrub/crash.ts");
		const previous = process.env.GH_BROKER_SCRUB_CRASH_AT;
		try {
			process.env.GH_BROKER_SCRUB_CRASH_AT = "session";
			process.env.GH_BROKER_SCRUB_TEST_HOOKS = "1";
			expect(testHooksEnabled()).toBe(true);
			expect(crashPoints()).toEqual(["session"]);
			// The installed service never sets the mode: the crash point is a dead letter
			// even with the variable present in the environment.
			process.env.GH_BROKER_SCRUB_TEST_HOOKS = "";
			expect(testHooksEnabled()).toBe(false);
			expect(crashPoints()).toEqual([]);
		} finally {
			if (previous === undefined) delete process.env.GH_BROKER_SCRUB_CRASH_AT;
			else process.env.GH_BROKER_SCRUB_CRASH_AT = previous;
		}
	});

	it("the wiring is driven: no test mode means no hooks, whatever the environment carries (round-4 L5)", { timeout: 60_000 }, async () => {
		// A daemon with the test mode OFF and every hook variable armed exactly as the
		// harness sets them: the group-file override is IGNORED, so the agent groups come
		// from /etc/group — none exist in the pod, the daemon serves nothing and exits
		// ("no agents registered"). Had the override been honoured, the harness's own group
		// file would have registered the agents and the sockets come up. The scrub octokit
		// keeps api.github.com for the same reason: the id resolution NEVER hits the fake
		// (asserted from the fake's own request log — no live-call outcome is asserted
		// on), so had the base override been honoured the fake would show the reads. The
		// crash point (armed too) is a dead letter — the daemon's exit is the group
		// lookup's, not a hang.
		const fake = new FakeGitHub();
		await fake.listen();
		const dir = join(ROOT, `case-hooks-off-${n++}`);
		rmSync(dir, { recursive: true, force: true });
		daemonSetup(dir, { fakeApi: fake.url.api, fakeMcp: fake.url.mcp, scrubToken: SCRUB_TOKEN });
		fake.repo("example-org/example-infra");
		fake.repo("example-org/example-holding");
		const daemon = spawnDaemon({
			dir,
			env: daemonEnv(dir, { GH_BROKER_SCRUB_TEST_HOOKS: "", GH_BROKER_SCRUB_CRASH_AT: "session" }),
			fakeApi: fake.url.api
		});
		try {
			await expect(awaitSockets(daemon)).rejects.toThrow(/the daemon exited before listening/);
			const lines = daemon.lines.join("\n");
			expect(lines).toMatch(/no agents registered/); // the group-file override was ignored
			// The id resolution actually RAN against the real GitHub (round-6 M2: a positive
			// signal, so an empty scrub-read list can't just mean the daemon exited first):
			// its failure against the fake token is the unresolved line the daemon prints.
			expect(lines).toMatch(/could not be resolved to repo ids/);
			// And no id resolution ever hit the fake (the API base override was ignored — the
			// positive signal above proves the resolution ran, so an empty list here is
			// meaningful, not just an early exit).
			const scrubReads = fake.requests.filter((r) => r.startsWith("GET /repos/example-org/example"));
			expect(scrubReads).toEqual([]);
		} finally {
			await daemon.kill();
			await fake.close();
		}
	});

	it("the API base URL and the group file are read only under the test mode (round-3 item 9)", async () => {
		// The same gate the crash points sit behind: the installed service never arms it,
		// so GH_BROKER_SCRUB_API_BASE_URL (a fake GitHub base for the scrub octokit) and
		// GH_BROKER_GROUP_FILE (the agent group's override) are dead letters in production.
		const previousApi = process.env.GH_BROKER_SCRUB_API_BASE_URL;
		const previousGroup = process.env.GH_BROKER_GROUP_FILE;
		const previousMode = process.env.GH_BROKER_SCRUB_TEST_HOOKS;
		try {
			process.env.GH_BROKER_SCRUB_API_BASE_URL = "http://127.0.0.1:9/mcp";
			process.env.GH_BROKER_GROUP_FILE = "/tmp/agents-example/group";
			process.env.GH_BROKER_SCRUB_TEST_HOOKS = "";
			const { testHooksEnabled } = await import("../src/scrub/crash.ts");
			// The gate is off, so index.ts's two reads (`testHooksEnabled() ? env : undefined`)
			// resolve to undefined: the variables are present but never honoured.
			expect(testHooksEnabled()).toBe(false);
			// The gate on: the reads honour the variables (the harness's own wiring).
			process.env.GH_BROKER_SCRUB_TEST_HOOKS = "1";
			expect(testHooksEnabled()).toBe(true);
			// And the wiring reads each variable ONLY behind the gate: every occurrence of
			// either name in the daemon entry sits inside a testHooksEnabled() conditional,
			// so an installed service (the mode never armed) ignores both.
			const indexSource = readFileSync(join(process.cwd(), "src/index.ts"), "utf8");
			for (const name of ["GH_BROKER_SCRUB_API_BASE_URL", "GH_BROKER_GROUP_FILE"]) {
				const lines = indexSource.split("\n");
				const hits = lines.map((line, i) => ({ line, i })).filter(({ line }) => line.includes(name));
				expect(hits.length, `${name} appears in the daemon entry`).toBeGreaterThan(0);
				for (const { line, i } of hits)
					expect(line, `${name} at ${i + 1} must sit behind the test-mode gate`).toContain("testHooksEnabled()");
			}
		} finally {
			if (previousApi === undefined) delete process.env.GH_BROKER_SCRUB_API_BASE_URL;
			else process.env.GH_BROKER_SCRUB_API_BASE_URL = previousApi;
			if (previousGroup === undefined) delete process.env.GH_BROKER_GROUP_FILE;
			else process.env.GH_BROKER_GROUP_FILE = previousGroup;
			if (previousMode === undefined) delete process.env.GH_BROKER_SCRUB_TEST_HOOKS;
			else process.env.GH_BROKER_SCRUB_TEST_HOOKS = previousMode;
		}
	});
});
