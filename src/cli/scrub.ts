/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/scrub.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:40:28-08:00 (1796193628)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * `sudo gh-broker scrub reset | import <file>` (design #291 §3a/§8): the root-side half of
 * the scrub store. Reset moves the current store aside and starts fresh; import restores a
 * moved-aside (or otherwise exported) store. Each starts a fresh cooldown, recorded in the
 * store file — the actions that consume it land with the reservation slice. Both refuse to
 * run while the broker is mid-write (a compare-and-swap on the file's signature), so a
 * CLI edit can never clobber a state the daemon just replaced.
 */

import type { ConfigLayer } from "./config-merge.ts";
import { SCRUB_DEFAULTS } from "../core/config.ts";
import { fileSignature, writeFileAtomic, type AtomicWriteIo } from "./otp.ts";
import type { ScrubFileReading } from "../scrub/store.ts";
import { scrubStatePath } from "../scrub/paths.ts";
import { emptyScrubState, type ScrubState } from "../scrub/types.ts";

/** The effects the `scrub` commands use. */
export interface ScrubDeps {
	log: (line: string) => void;
	error: (line: string) => void;
	now: () => number;
	/** Reads a store file: ok/missing/corrupt, with the same acceptance as the daemon. */
	readStore: (path: string) => ScrubFileReading;
	/**
	 * Writes a store file atomically as 0600, chowned to the service user: temp → fsync →
	 * rename → fsync the folder, with the compare-and-swap immediately before the rename —
	 * `expected` is the file signature this write may replace ("missing" once the old store
	 * moved aside), so a broker write that landed since the command's read is never clobbered.
	 * `aside`, when the old store was moved aside, is named in the refusal so the operator
	 * can restore it.
	 */
	writeStore: (path: string, state: ScrubState, expected: string, aside?: string) => void;
	/** Renames a file (moving the old store aside). */
	rename: (from: string, to: string) => void;
}

/** Run one `scrub` subcommand. Returns the exit code; throws on a failure the dispatcher reports. */
export function scrubCommand(command: string, rest: string[], config: ConfigLayer, d: ScrubDeps): number {
	if (command === "reset") return reset(config, d);
	if (command === "import") return importStore(config, rest, d);
	throw new Error(`unknown scrub command "${command}" (expected "reset" or "import <file>")`);
}

/** The cooldown the fresh store records (design #291 §3b). */
function cooldownMs(config: ConfigLayer, now: number): number {
	const seconds = config.scrub?.cooldownSeconds ?? SCRUB_DEFAULTS.cooldownSeconds;
	return now + seconds * 1000;
}

/** A filesystem-safe name for the moved-aside store. */
function asidePath(path: string, now: number): string {
	return `${path}.${new Date(now).toISOString().replace(/[:.]/g, "-")}.bak`;
}

/** The move-aside result: the path the old store took, and the signature the write may replace. */
interface Replaced {
	aside?: string;
	expected: string;
}

/** Move the store's file aside: the signature the command saw is the only thing it may replace. */
function replaceStore(d: ScrubDeps, path: string, seen: string, now: number): Replaced {
	// The check sits immediately before the rename (the destructive step): a daemon write
	// since the command's read — or a file that appeared where there was none — aborts the
	// command, so a CLI edit can never clobber a state the daemon just replaced. The write
	// re-checks against `expected` right before its own rename.
	const current = fileSignature(path);
	if (current !== seen)
		throw new Error(`${path} changed while this command ran (the broker wrote to it); nothing was changed, run the command again`);
	if (current === "missing") return { expected: "missing" };
	const aside = asidePath(path, now);
	d.rename(path, aside);
	return { aside, expected: "missing" };
}

/** `sudo gh-broker scrub reset`: move the current store aside, start fresh, start a cooldown. */
function reset(config: ConfigLayer, d: ScrubDeps): number {
	const path = scrubStatePath(config);
	const now = d.now();
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	const { aside, expected } = replaceStore(d, path, seen, now);
	if (aside) d.log(`moved the previous scrub state to ${aside}${reading.status === "corrupt" ? " (it was corrupt)" : ""}`);
	else if (reading.status === "missing") d.log(`no scrub state file at ${path}; starting fresh`);
	// The fresh floor never goes back: the highest wall time the old readable store carried
	// survives a reset, so a clock that jumped back before it can't un-expire what it saw.
	const floor = Math.max(reading.status === "ok" ? reading.state.clockFloorMs : 0, now);
	d.writeStore(path, { ...emptyScrubState(now), clockFloorMs: floor, cooldownUntilMs: cooldownMs(config, now) }, expected, aside);
	d.log(`scrub state reset at ${path}; a fresh cooldown is running. Every scrub reservation, chain and budget from before is gone.`);
	return 0;
}

/** `sudo gh-broker scrub import <file>`: restore a store file, start a cooldown. */
function importStore(config: ConfigLayer, rest: string[], d: ScrubDeps): number {
	const from = rest.find((a) => !a.startsWith("-"));
	if (!from) throw new Error("name the store file to import: sudo gh-broker scrub import <file>");
	const now = d.now();
	const path = scrubStatePath(config);
	// The store as it stood when the command started is the only thing it may replace.
	const seen = fileSignature(path);
	// The old readable store's floor survives the import too: neither command may lower it.
	const current = d.readStore(path);
	const reading = d.readStore(from);
	if (reading.status === "missing") throw new Error(`${from} does not exist`);
	if (reading.status === "corrupt")
		throw new Error(`${from} is not a valid scrub state file; import refuses it (reset starts fresh instead)`);
	const { aside, expected } = replaceStore(d, path, seen, now);
	d.writeStore(
		path,
		{
			...reading.state,
			clockFloorMs: Math.max(current.status === "ok" ? current.state.clockFloorMs : 0, reading.state.clockFloorMs, now),
			cooldownUntilMs: cooldownMs(config, now)
		},
		expected,
		aside
	);
	d.log(
		`imported ${from} into ${path}${aside ? ` (the previous state moved to ${aside})` : ""}; a fresh cooldown is running, so no new reservation can start until it ends.`
	);
	return 0;
}

/**
 * The store writer the CLI uses: the shared atomic writer at 0600, chowned to the service
 * user, with the store's own discipline — temp → fsync → rename → fsync the folder — and
 * the compare-and-swap immediately before the rename when `expected` is given.
 */
export function writeScrubFile(
	path: string,
	state: ScrubState,
	owner: { uid: number; gid: number },
	{ expected, aside, ...io }: AtomicWriteIo & { expected?: string; aside?: string } = {}
): void {
	writeFileAtomic(
		path,
		`${JSON.stringify(state, null, "\t")}\n`,
		{ ...owner, mode: 0o600 },
		{
			...io,
			syncDir: true,
			beforeRename: () => {
				if (expected !== undefined && fileSignature(path) !== expected) {
					// The old store was already moved aside and the broker has since written its
					// own file: the command did not clobber it, and the moved-aside copy is the
					// operator's to restore (import starts a fresh cooldown, the safe path).
					const restore = aside
						? ` The previous state was moved to ${aside} and can be restored with: sudo gh-broker scrub import ${aside}`
						: "";
					throw new Error(
						`${path} changed while this command ran (the broker wrote to it); nothing was changed, run the command again.${restore}`
					);
				}
				io.beforeRename?.();
			}
		}
	);
}
