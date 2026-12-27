/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/otp-cli.ts
 *	@Date: 2026-11-02T09:12:00-08:00 (1793639520)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:21:30-08:00 (1796192490)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * `gh-broker otp unlock | status | list | rotate` (#143, contract v2): the root-side half of the OTP gate.
 * Lock state is per agent user, in the state file the daemon writes. Every effect is injected (see
 * src/cli/real-deps.ts for the real wiring), so the commands are testable without root.
 */
import type { OtpState } from "../otp/state.ts";
import type { ConfigLayer } from "./config-merge.ts";
import type { Group } from "./agents.ts";
import type { StateReading } from "./otp.ts";
import { parseOtpOptions, stepOtp } from "@cldmv/lib-otp";
import {
	SeedStoredError,
	DEFAULT_STATE_PATH,
	DEFAULT_MAX_FAILURES,
	DEFAULT_MAX_LOCKOUTS,
	SCRUB_ENTRY,
	describeScrubUsers,
	describeUsers,
	scrubRecordMeaningful,
	emptyState,
	formatStatus,
	generateSeed,
	personOf,
	secondsUntilFreshCode,
	seedCredName,
	showSeed,
	loweredStep,
	scrubHalf,
	spendRecentCodes,
	spentAhead,
	userOf,
	withoutUser,
	withoutUsers,
	StateBusy,
	saveLocked
} from "./otp.ts";
import { assertAgentName, registeredAgents, versionWarning } from "./agents.ts";

/**
 * The machine the CLI drives its unlock event through. The daemon's own machine config maps
 * config.otp explicitly (src/otp/gate.ts machineConfig); the unlock's outcome and the global
 * spend don't read any of the mapped limits — the period and skew are the daemon's fixed
 * 30 s/±1 — so the defaults are the same machine.
 */
const UNLOCK_MACHINE = parseOtpOptions();

/** The effects the `otp` commands use. */
export interface OtpDeps {
	log: (line: string) => void;
	error: (line: string) => void;
	now: () => number;
	host: () => string;
	groups: () => Group[];
	readState: (path: string) => StateReading;
	writeState: (path: string, state: OtpState) => void;
	/** Runs a read, a decision and a write with the state file's lock held; throws when it can't have it. Only stores in tests leave it out. */
	exclusive?: <T>(path: string, work: () => T) => T;
	versions: () => { pkg: string | undefined; deployed: string | undefined };
	/** Journal entry for an unlock (never fatal when it fails). */
	audit: (entry: { ts: string; decision: string; by?: string; user?: string; detail?: string }) => void;
	sudoUser: () => string | undefined;
	/** Replaces the seed generator (tests). */
	newSeed?: () => string;
	/** Replaces the QR renderer (tests). */
	qr?: (uri: string) => Promise<string>;
	storeSeed: (config: ConfigLayer, name: string, seed: string) => unknown;
	restart: () => void;
}

export const statePathOf = (config: ConfigLayer): string => config.otp?.statePath ?? DEFAULT_STATE_PATH;
export const limitsOf = (config: ConfigLayer): { maxFailures: number; maxLockouts: number } => ({
	maxFailures: config.otp?.maxFailures ?? DEFAULT_MAX_FAILURES,
	maxLockouts: config.otp?.maxLockouts ?? DEFAULT_MAX_LOCKOUTS
});

/** The command that makes a new key of each seed. */
const NEW_KEY = { normal: "sudo gh-broker otp rotate", scrub: "sudo gh-broker otp setup --scrub" } as const;

/** Each configured seed whose codes are marked as spent far ahead of the clock. */
function seedsAhead(config: ConfigLayer, state: OtpState, now: number) {
	const seeds = [
		{ key: "normal", name: seedCredName(config), step: state.lastAcceptedStep },
		{ key: "scrub", name: scrubSeedCredName(config), step: scrubHalf(state).lastAcceptedStep }
	] as const;
	return seeds.flatMap(({ key, name, step }) => {
		const until = name === undefined ? undefined : spentAhead(step, now);
		return until ? [{ key, until }] : [];
	});
}

const aheadLine = ({ key, until }: ReturnType<typeof seedsAhead>[number]): string =>
	`Codes of the ${key} key are marked as spent until ${until}. If the clock is right now, make a new key: ${NEW_KEY[key]}.`;

/** The lines for every key marked as spent far ahead of the clock, for a command outside `otp`. */
export function aheadLines(config: ConfigLayer, d: Pick<OtpDeps, "readState" | "now">): string[] {
	if (!config.otp) return [];
	const path = statePathOf(config);
	const unchecked = (why: string): string[] => [
		`Marks ahead of the clock weren't checked: the OTP state file ${path} can't be read${why}. See "sudo gh-broker otp status".`
	];
	try {
		const read = d.readState(path);
		if (read.status === "ok") return seedsAhead(config, read.state, d.now()).map(aheadLine);
		return read.status === "missing" ? [] : unchecked("");
	} catch (err) {
		return unchecked(` (${err instanceof Error ? err.message : String(err)})`);
	}
}

/** Run one `otp` subcommand. Returns the exit code; throws on a failure the dispatcher reports. */
export async function otpCommand(command: string, rest: string[], config: ConfigLayer, d: OtpDeps): Promise<number> {
	if (command === "status") return status(config, rest, d);
	if (command === "unlock") return unlock(config, rest, d);
	if (command === "list") return list(config, rest, d);
	if (command === "setup") return setup(config, rest, d);
	return rotate(config, d);
}

function status(config: ConfigLayer, rest: string[], d: OtpDeps): number {
	const only = rest.find((a) => !a.startsWith("-"));
	const statePath = statePathOf(config);
	const read = d.readState(statePath);
	const known = registeredAgents(d.groups()).map((a) => a.user);
	const users = describeUsers(read, only ? [only] : known, limitsOf(config), d.now()).filter((u) => !only || u.user === only);
	// The scrub seed's half (design #291 §2): its own bad-code counter and short lockouts,
	// kept separately per seed — a user locked by a scrub code shows it here, since the
	// shared hard lock is the only part the normal block can see.
	const scrub = describeScrubUsers(read, only ? [only] : known, limitsOf(config), d.now()).filter((u) => !only || u.user === only);
	const configured = seedCredName(config) !== undefined;
	const warn = versionWarning(d.versions().pkg, d.versions().deployed);
	const ahead = seedsAhead(config, read.state, d.now());
	if (rest.includes("--json")) {
		d.log(
			JSON.stringify(
				{ configured, statePath, fileStatus: read.status, users, scrub, unlockCommand: "sudo gh-broker otp unlock <user>" },
				null,
				"\t"
			)
		);
	} else {
		for (const line of formatStatus(users, { statePath, fileStatus: read.status, configured })) d.log(line);
		for (const u of scrub.filter(scrubRecordMeaningful)) {
			d.log(
				`  scrub (separate seed): bad codes so far: ${u.failures} of ${u.maxFailures}, short lockouts in the last 24 h: ${u.lockoutsLast24h} of ${u.maxLockouts}${u.lockedUntil ? `, short lockout until ${u.lockedUntil}` : ""}`
			);
		}
		for (const seed of ahead) d.log(aheadLine(seed));
	}
	if (warn) d.error(warn);
	return 0;
}

/** Who is locked out right now (short lockout or hard lock), with the command that clears each. */
function list(config: ConfigLayer, rest: string[], d: OtpDeps): number {
	const statePath = statePathOf(config);
	const read = d.readState(statePath);
	const known = registeredAgents(d.groups()).map((a) => a.user);
	const locked = [
		// The normal seed's lock state, plus the scrub seed's own short lockouts (the shared
		// hard lock is already in the normal record).
		...describeUsers(read, known, limitsOf(config), d.now()).map((u) => ({ scrub: false as const, ...u })),
		...describeScrubUsers(read, known, limitsOf(config), d.now())
			.filter((u) => u.lockedUntil !== null)
			.map((u) => ({ scrub: true as const, ...u }))
	]
		.filter((u) => u.locked)
		.map((u) => ({
			user: u.user,
			scrub: u.scrub,
			corrupt: Boolean(u.corrupt),
			hardLock: u.hardLock,
			lockedUntil: u.lockedUntil,
			unlockCommand: u.corrupt ? "sudo gh-broker otp unlock --all" : `sudo gh-broker otp unlock ${u.user}`
		}));
	if (rest.includes("--json")) {
		d.log(JSON.stringify({ statePath, fileStatus: read.status, locked }, null, "\t"));
		return 0;
	}
	if (locked.length === 0) d.log("nobody is locked out");
	for (const u of locked) {
		const why = u.corrupt
			? `locked: ${statePath} is corrupt`
			: u.hardLock
				? `hard-locked since ${u.hardLock.since} after ${u.hardLock.lockouts} lockouts`
				: u.scrub
					? `scrub-locked until ${u.lockedUntil} (the scrub seed's own lockout)`
					: `locked until ${u.lockedUntil}`;
		d.log(`${u.user}  ${why}  unlock: ${u.unlockCommand}`);
	}
	return 0;
}

/** Record an unlock in the journal next to the daemon's audit log (never fatal). */
function auditUnlock(d: OtpDeps, user: string, detail?: string): void {
	try {
		d.audit({
			ts: new Date(d.now()).toISOString(),
			decision: "otp-unlock",
			user,
			by: d.sudoUser() || "root",
			...(detail ? { detail } : {})
		});
	} catch (err) {
		d.error(`warning: the unlock could not be written to the journal: ${(err as Error).message}`);
	}
}

/** What to tell the operator after a write that spent the recent codes (a code that is refused counts as a bad one). */
const afterUnlock = (now: number, ahead: ReturnType<typeof seedsAhead> = []): string =>
	[
		...(ahead.some((seed) => seed.key === "normal")
			? []
			: [`The code the authenticator shows now won't work, nor the one after it: wait ${secondsUntilFreshCode(now)} s for a fresh code.`]),
		...ahead.map(aheadLine)
	].join("\n");

function unlock(config: ConfigLayer, rest: string[], d: OtpDeps): number {
	const all = rest.includes("--all");
	const user = rest.find((a) => !a.startsWith("-"));
	if (all === Boolean(user)) throw new Error('name the agent to unlock ("sudo gh-broker otp unlock <user>") or pass --all');
	if (user) assertAgentName(user);
	const statePath = statePathOf(config);
	// The journal entry and the output come after the lock is released: they can be slow.
	const after: Array<() => void> = [];
	saveLocked(d.exclusive, statePath, () => unlockDecision(config, user, all, d, after));
	for (const f of after) f();
	return 0;
}

/** What `otp unlock` saves for the state as it reads: the write, or nothing. What it says goes to `after`. */
function unlockDecision(
	config: ConfigLayer,
	user: string | undefined,
	all: boolean,
	d: OtpDeps,
	after: Array<() => void>
): (() => void) | undefined {
	const statePath = statePathOf(config);
	const read = d.readState(statePath);
	if (read.status === "missing") {
		after.push(() => d.log(`nothing to unlock: no state file at ${statePath}`));
		return;
	}
	const now = d.now();
	if (read.status === "corrupt") {
		if (!all)
			throw new Error(`${statePath} is corrupt, so every user is locked; run "sudo gh-broker otp unlock --all" to rewrite it clean`);
		return () => {
			// The old lastAcceptedStep can't be read back, so spend everything up to now instead.
			d.writeState(statePath, spendRecentCodes(emptyState(), now));
			after.push(() => auditUnlock(d, "*", "rewrote a corrupt state file"));
			after.push(() => d.log(`rewrote the corrupt state file at ${statePath}; everyone is unlocked. ${afterUnlock(now)}`));
		};
	}
	// An unlock never lowers a mark, so one that is ahead stays and is named.
	const ahead = seedsAhead(config, read.state, now);
	if (all) {
		return () => {
			d.writeState(statePath, spendRecentCodes(withoutUsers(read.state), now));
			after.push(() => auditUnlock(d, "*"));
			after.push(() => d.log(`cleared the lock state of every user in ${statePath}. ${afterUnlock(now, ahead)}`));
		};
	}
	if (!Object.hasOwn(read.state.users, user!)) {
		after.push(() => d.log([`${user} has no lock state; nothing to clear`, ...ahead.map(aheadLine)].join("\n")));
		return;
	}
	return () => {
		// The unlock runs through the machine's admin-unlock event (its spend lands on the record's
		// own counter, which is discarded here — the entry is deleted outright — and the global step
		// is spent below, which is the spend that matters across users). Today's outcome keys off the
		// entry's existence rather than the record's emptiness, so a machine "no-entry" for an
		// all-zero entry still clears it.
		const { outcome } = stepOtp(
			personOf(userOf(read.state, user!)),
			{ kind: "admin-unlock", by: d.sudoUser() || "root", now },
			UNLOCK_MACHINE
		);
		const result = outcome?.reason === "unlocked" ? `unlocked ${user}` : `cleared ${user}'s counters (not hard-locked)`;
		d.writeState(statePath, spendRecentCodes(withoutUser(read.state, user!), now));
		after.push(() => auditUnlock(d, user!));
		after.push(() => d.log(`${result}. ${afterUnlock(now, ahead)}`));
	};
}

/**
 * What to say when the new seed is stored and a step after it failed: the key shown is the one to keep. A rotated
 * seed is already named in the unit's drop-in, so the next start delivers it; a first scrub seed may not be yet.
 */
function seedStored(what: "seed" | "SCRUB seed", reason: string, command: string): string {
	const again = `run "sudo gh-broker otp ${command}" again. That shows another new key, which then replaces this one`;
	const next =
		what === "seed"
			? `keep the key above, it is the one in use from the next start of the service. The service wasn't restarted; ${again}`
			: `keep the key above. The service wasn't restarted and may not get the new seed yet; ${again}`;
	return `the new ${what} is stored, but a later step failed (${reason}); ${next}`;
}

/**
 * After the restart the broker holds only the new seed, none of whose codes was used, so a mark far ahead from the
 * old one can go. Never before the restart, and never the other seed's mark.
 */
function lowerMark(config: ConfigLayer, seed: "normal" | "scrub", d: OtpDeps): void {
	const statePath = statePathOf(config);
	const lower = (): OtpState | undefined => {
		const read = d.readState(statePath);
		return read.status === "ok" ? loweredStep(read.state, seed, d.now()) : undefined;
	};
	const write = (): boolean => {
		const state = lower();
		if (state) d.writeState(statePath, state);
		return state !== undefined;
	};
	try {
		// Looked at without the lock first: with no mark ahead there is nothing to wait for.
		if (!lower() || !(d.exclusive ? d.exclusive(statePath, write) : write())) return;
	} catch (err) {
		throw new Error(
			`the new key is in use, but the OTP state could not be brought up to date (${err instanceof StateBusy ? err.held : (err as Error).message}), so its codes may still be refused as spent. Run "${NEW_KEY[seed]}" again; that makes another new key.`,
			{ cause: err }
		);
	}
	d.log(`Codes were marked as spent ahead of the clock; that mark is set back. Wait ${secondsUntilFreshCode(d.now())} s for a fresh code.`);
}

async function rotate(config: ConfigLayer, d: OtpDeps): Promise<number> {
	const name = seedCredName(config);
	if (!name) throw new Error("OTP is not configured (no otp.seed in the config); re-run the installer first");
	const seed = d.newSeed ? d.newSeed() : generateSeed();
	// Shown before it is stored: storing replaces the old seed, so a failure after the store
	// would otherwise leave a seed nobody has.
	await showSeed({ seed, host: d.host(), log: d.log, ...(d.qr ? { qr: d.qr } : {}) });
	try {
		d.storeSeed(config, name, seed);
	} catch (err) {
		if (err instanceof SeedStoredError) throw new Error(seedStored("seed", err.message, "rotate"), { cause: err });
		throw new Error(
			`storing the new seed failed (${(err as Error).message}); the key above is not in use and the old seed is still the stored one. Nothing was restarted; run "sudo gh-broker otp rotate" again`,
			{ cause: err }
		);
	}
	d.restart();
	d.log("service restarted. The old authenticator entry no longer works; remove it from your app.");
	lowerMark(config, "normal", d);
	return 0;
}

/** The scrub seed's cred name (config.scrub.otpSeed), or undefined when scrub isn't configured. */
export function scrubSeedCredName(config: ConfigLayer): string | undefined {
	const ref = (config as { scrub?: { otpSeed?: unknown } }).scrub?.otpSeed;
	return typeof ref === "string" && ref.startsWith("cred:") ? ref.slice("cred:".length) : undefined;
}

/**
 * `gh-broker otp setup --scrub` (design #291 §2): generate the SCRUB seed, show it once as
 * its own authenticator entry ("gh-broker SCRUB"), store it under config.scrub.otpSeed's
 * credential, restart. The main seed is not touched — that is `otp rotate`.
 */
async function setup(config: ConfigLayer, rest: string[], d: OtpDeps): Promise<number> {
	if (!rest.includes("--scrub")) {
		throw new Error('only "--scrub" is supported (the main seed is replaced with: sudo gh-broker otp rotate)');
	}
	const name = scrubSeedCredName(config);
	if (!name) throw new Error("scrub is not configured (no config.scrub with otpSeed); add the scrub section to the config first");
	const seed = d.newSeed ? d.newSeed() : generateSeed();
	// Shown before it is stored: storing replaces the old seed, so a failure after the store
	// would otherwise leave a seed nobody has.
	await showSeed({ seed, host: d.host(), log: d.log, ...(d.qr ? { qr: d.qr } : {}), entry: SCRUB_ENTRY });
	try {
		d.storeSeed(config, name, seed);
	} catch (err) {
		if (err instanceof SeedStoredError) throw new Error(seedStored("SCRUB seed", err.message, "setup --scrub"), { cause: err });
		throw new Error(
			`storing the new SCRUB seed failed (${(err as Error).message}); the key above is not in use and the old seed is still the stored one. Nothing was restarted; run "sudo gh-broker otp setup --scrub" again`,
			{ cause: err }
		);
	}
	d.restart();
	d.log("service restarted. The old SCRUB authenticator entry no longer works; remove it from your app.");
	lowerMark(config, "scrub", d);
	return 0;
}
