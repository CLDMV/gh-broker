/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/scrub-e2e.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:36-08:00 (1796802576)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The chain drive for the crash test and the two-agent e2e (design #291 §9): one issue,
 * driven from `reserve` through `finish` over the daemon's own socket, with real codes
 * from the scrub OTP seed for the consuming calls. Every call rides the scrub tool.
 */

import { base32Decode, totpAt } from "../../src/otp/totp.ts";
import type { FakeGitHub } from "./fake-github.mts";
import { SocketClient, type DaemonHandle } from "./daemon.mts";

export const SESSION = "sess-e2e";
export const SCRUB_TOKEN = "scrub-tok-e2e";
export const REPO = "example-org/example-repo";

/** A valid single-use code from the scrub seed, right now. */
export function scrubCode(seedBase32: string): string {
	return totpAt(base32Decode(seedBase32), Date.now());
}

/** A valid code for the NEXT step: two consuming calls inside one 30-second step would
 * spend the same step twice (the gate refuses a spent step), so the second call asks
 * for the next step's code — valid when it arrives, one step apart. */
export function scrubCodeNext(seedBase32: string): string {
	return totpAt(base32Decode(seedBase32), Date.now() + 31_000);
}

/** The budgets the drive asks for: enough of everything the one-issue chain spends. */
export function theBudgets(): Record<string, number> {
	return {
		transfersOut: 2,
		transfersBack: 2,
		rebuilds: 2,
		rebuildComments: 2,
		edits: 2,
		relinks: 4,
		placeholders: 2,
		placeholderDeletes: 2,
		abortTransfers: 2,
		holdingMeta: 2,
		holdingDeletes: 2,
		snapshot: 2,
		settings: 12,
		secretAccess: 2,
		dispatches: 2,
		// The create's two ops: the POST and the description restore (round-4 L3).
		create: 2
	};
}

/** One step's result (the scrub tool returns the JSON payload). */
export type Step = { ok: true; result: unknown } | { ok: false; error: string };

/** Wait for the scrub integration to come up: the daemon settles the protected/holding
 * repo ids in the background after listen, and every scrub action refuses while it runs
 * ("scrub is unavailable right now: resolving repo ids"). Poll a read-only action until
 * the refusal clears. */
export async function awaitScrubReady(client: SocketClient, deadlineMs = 30_000): Promise<void> {
	const deadline = Date.now() + deadlineMs;
	for (;;) {
		try {
			await client.call("scrub", { action: "pending" });
			return;
		} catch (err) {
			const message = (err as Error).message;
			if (!/unavailable/i.test(message)) throw err;
			if (Date.now() > deadline) {
				throw new Error(`the scrub integration did not come up within ${deadlineMs}ms; last refusal: ${message}`, { cause: err });
			}
			await new Promise((r) => setTimeout(r, 250));
		}
	}
}

/** Reserve, waiting out any slot hold: a voided or expired reservation keeps the slot
 * until the expiry it showed plus the cooldown, so a probe's void means the next reserve
 * must poll. Throws on any other refusal. */
export async function reserveWhenFree(
	client: SocketClient,
	args: Record<string, unknown>,
	deadlineMs = 30_000
): Promise<Record<string, unknown>> {
	const deadline = Date.now() + deadlineMs;
	for (;;) {
		const step = await call(client, "reserve", args);
		if (step.ok) return step.result as Record<string, unknown>;
		if (!/cooling down|already pending/i.test(step.error) || Date.now() > deadline) throw new Error(`reserve refused: ${step.error}`);
		await new Promise((r) => setTimeout(r, 500));
	}
}

/** Drive one scrub action on `client`; a refusal resolves with { ok: false }. Each call
 * is traced, so a hang localizes to the step that never answered. */
export async function call(client: SocketClient, action: string, args: Record<string, unknown>): Promise<Step> {
	console.error(`scrub-drive: ${action} ...`);
	try {
		const step = { ok: true as const, result: await client.call("scrub", { action, ...args }) };
		console.error(`scrub-drive: ${action} ok`);
		return step;
	} catch (err) {
		console.error(`scrub-drive: ${action} REFUSED: ${(err as Error).message.slice(0, 300)}`);
		return { ok: false, error: (err as Error).message };
	}
}

export interface Drive {
	fake: FakeGitHub;
	daemon: DaemonHandle;
	client: SocketClient;
	scrubSeed: string;
}

/** Open the chain: reserve (open) + the user's code (session_open). Returns the reserve
 * result (the §3b fields the tests assert) and the session. */
export async function openChain(drive: Drive): Promise<{ reserve: Record<string, unknown>; opened: Step }> {
	const reserveStep = await call(drive.client, "reserve", {
		kind: "open",
		owner: "example-org",
		repo: "example-repo",
		session: SESSION,
		scrubToken: SCRUB_TOKEN,
		scrubId: "scrub-e2e-1", // the CLI generates the scrub id (the reserve's own argument)
		budgets: theBudgets()
	});
	if (!reserveStep.ok) throw new Error(`reserve refused: ${reserveStep.error}`);
	const reserve = reserveStep.result as { detail?: Record<string, unknown>; summary?: string[] };
	const reservationId = String((reserve.detail?.reservation as Record<string, unknown> | undefined)?.id ?? "");
	const opened = await call(drive.client, "session_open", {
		reservationId,
		session: SESSION,
		scrubToken: SCRUB_TOKEN,
		otp: scrubCode(drive.scrubSeed)
	});
	return { reserve, opened };
}

/** The delete: reserve (delete) + the user's code (repo_delete). */
export async function deleteRepo(drive: Drive): Promise<Step> {
	const reserveStep = await call(drive.client, "reserve", {
		kind: "delete",
		owner: "example-org",
		repo: "example-repo",
		session: SESSION,
		scrubToken: SCRUB_TOKEN
	});
	if (!reserveStep.ok) throw new Error(`the delete reserve refused: ${reserveStep.error}`);
	const reservationId = String(
		((reserveStep.result as { detail?: Record<string, unknown> }).detail?.reservation as Record<string, unknown> | undefined)?.id ?? ""
	);
	return call(drive.client, "repo_delete", {
		reservationId,
		session: SESSION,
		scrubToken: SCRUB_TOKEN,
		otp: scrubCodeNext(drive.scrubSeed)
	});
}

/** A continuation session: the crashed attempt's budget stays spent (a crash proves
 * nothing, so nothing is refunded), so the retry buys a continuation session first. */
export async function continueSession(drive: Drive, budgets: Record<string, number>): Promise<Step> {
	const reserveStep = await call(drive.client, "reserve", {
		kind: "open",
		owner: "example-org",
		repo: "example-repo",
		session: SESSION,
		scrubToken: SCRUB_TOKEN,
		scrubId: "scrub-e2e-1",
		budgets,
		continuation: true
	});
	if (!reserveStep.ok) return { ok: false, error: `the continuation reserve refused: ${reserveStep.error}` };
	const reservationId = String(
		((reserveStep.result as { detail?: Record<string, unknown> }).detail?.reservation as Record<string, unknown> | undefined)?.id ?? ""
	);
	// The code for the NEXT step: the crashed session_open spent the current step (a
	// spent step is refused), so the continuation asks for the following one.
	return call(drive.client, "session_open", {
		reservationId,
		session: SESSION,
		scrubToken: SCRUB_TOKEN,
		otp: scrubCodeNext(drive.scrubSeed)
	});
}

/** The full one-issue chain: open → transfer out → delete → create → rebuild →
 * holding_delete → dispatch → settings_restore → secret_access → finish. */
export async function driveChain(drive: Drive, opts: { stopBefore?: string; skipOpen?: boolean } = {}): Promise<void> {
	const { fake, client } = drive;
	const repo = fake.getRepo(REPO) ?? fake.repo(REPO);
	if ([...repo.issues.values()].length === 0)
		fake.issue(REPO, {
			number: 1,
			title: "the one issue",
			body: "the body",
			labels: [{ name: "bug", color: "d73a4a" }],
			pinned: true,
			locked: false
		});

	if (!opts.skipOpen) {
		const { opened } = await openChain(drive);
		if (!opened.ok) throw new Error(`session_open refused: ${opened.error} (the fake's last miss: ${drive.fake.lastMiss})`);
	}

	const labelled = await call(client, "holding_labels", { scrubToken: SCRUB_TOKEN });
	if (!labelled.ok) throw new Error(`holding_labels refused: ${labelled.error}`);
	// The walk out: the issue transfers to holding (the phase moves to moved-out).
	const out = await call(client, "issue_transfer_out", { scrubToken: SCRUB_TOKEN });
	if (!out.ok) throw new Error(`issue_transfer_out refused: ${out.error}`);

	if (opts.stopBefore === "transfer_out") return;

	// The delete: reserve + the code + repo_delete.
	const deleted = await deleteRepo(drive);
	if (!deleted.ok) throw new Error(`repo_delete refused: ${deleted.error}`);

	if (opts.stopBefore === "repo_delete") return;

	// The create: the recreated repo takes the old name.
	const created = await call(client, "repo_create", { scrubToken: SCRUB_TOKEN });
	if (!created.ok) throw new Error(`repo_create refused: ${created.error}`);

	if (opts.stopBefore === "repo_create") return;

	// The rebuild: the issue lands as #1 on the new repo. The body is deliberately LONG
	// (round-5 L11): the walk marker lands after it, so the body scan's coverage of a
	// long body's end is real.
	const rebuilt = await call(client, "issue_rebuild", {
		original_number: 1,
		title: "the one issue",
		body: `rebuild body: ${"the long walk of the issue body goes on and on and on and on and on ".repeat(30)}END-OF-LONG-BODY`,
		scrubToken: SCRUB_TOKEN
	});
	if (!rebuilt.ok) throw new Error(`issue_rebuild refused: ${rebuilt.error}`);
	const rebuiltResult = rebuilt.result as { landed?: number };
	if (rebuiltResult.landed !== 1) throw new Error(`the rebuild landed on ${rebuiltResult.landed}, not 1`);

	if (opts.stopBefore === "rebuild") return;

	// The holding_delete: the original in holding goes away (its archive stays). The
	// lookup is read-only — fake.repo() REPLACES a repo and would wipe the transfer.
	const holding = fake.getRepo("example-org/example-holding") ?? fake.repo("example-org/example-holding");
	const holdingIssue = [...holding.issues.values()].find((i) => i.number === 1);
	if (!holdingIssue) throw new Error("the transferred issue is not on holding");
	const held = await call(client, "holding_delete", { node: holdingIssue.node_id, scrubToken: SCRUB_TOKEN });
	if (!held.ok) throw new Error(`holding_delete refused: ${held.error}`);

	if (opts.stopBefore === "holding_delete") return;

	// The pre-walk restore: the label and milestone ROWS the relink needs (the relink
	// refuses "the restore creates them first" otherwise — design §4c).
	const preRestore = await call(client, "settings_restore", { kinds: ["labels", "milestones"], scrubToken: SCRUB_TOKEN });
	if (!preRestore.ok) throw new Error(`settings_restore pre-walk refused: ${preRestore.error}`);

	// The relink: the label comes back on the rebuilt issue.
	const relinked = await call(client, "relink", { original: 1, field: "labels", value: ["bug"], scrubToken: SCRUB_TOKEN });
	if (!relinked.ok) throw new Error(`relink refused: ${relinked.error}`);

	if (opts.stopBefore === "relink") return;

	// The onboarding dispatch (the config's entry) — with dry_run explicitly "false":
	// a dry run (or an omitted input) never counts as the onboarding run (design §4c, M5).
	const dispatched = await call(client, "dispatch", {
		entry: "org-onboarding.yml",
		inputs: { dry_run: "false" },
		scrubToken: SCRUB_TOKEN
	});
	if (!dispatched.ok) throw new Error(`dispatch refused: ${dispatched.error}`);

	// The settings restore: everything except actions first, then actions.
	const restored = await call(client, "settings_restore", {
		kinds: [
			"custom_properties",
			"variables",
			"environments",
			"webhooks",
			"collaborators",
			"teams",
			"merge",
			"meta",
			"features",
			"default_branch"
		],
		scrubToken: SCRUB_TOKEN
	});
	if (!restored.ok) throw new Error(`settings_restore refused: ${restored.error}`);
	const actions = await call(client, "settings_restore", { kinds: ["actions"], scrubToken: SCRUB_TOKEN });
	if (!actions.ok) throw new Error(`settings_restore actions refused: ${actions.error}`);

	if (opts.stopBefore === "settings_restore") return;

	// The secret access re-grant.
	const secrets = await call(client, "secret_access", { scrubToken: SCRUB_TOKEN });
	if (!secrets.ok) throw new Error(`secret_access refused: ${secrets.error}`);

	if (opts.stopBefore === "secret_access") return;

	// The finish.
	const finished = await call(client, "finish", { scrubToken: SCRUB_TOKEN });
	if (!finished.ok) throw new Error(`finish refused: ${finished.error}`);
}
