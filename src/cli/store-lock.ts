/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/store-lock.ts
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
 * The one lock for the config and both credential storages (#453), and the writes of the `gh-broker`
 * commands that run under it. The installer, `otp rotate`, `otp setup --scrub` and the config write of
 * `agent add` and `agent sync` use it.
 */
import { readFileSync } from "node:fs";
import { withLock } from "../lock.ts";
import { resolveWriteTarget } from "../write-all.ts";
import type { SeedIo } from "./otp.ts";

/** How long a command waits for the lock, in ms. */
const WAIT_MS = 5000;

export class StoreBusy extends Error {
	constructor(holder: number | undefined) {
		super(`another gh-broker command is writing${holder === undefined ? "" : ` (process ${holder})`}; run it again.`);
		this.name = "StoreBusy";
	}
}

export class StoreLockLost extends Error {
	constructor() {
		super("the lock was taken over while writing; run the command again.");
		this.name = "StoreLockLost";
	}
}

/** The real place of the config, so a link and its target share one lock. */
export const configPlaceOf = (path: string): string => resolveWriteTarget(path);

/**
 * Run synchronous work under the lock. `check` stands directly before each write. Never call this from
 * inside such work: a second lock in the same process counts as left over and is taken over.
 */
export function withStoreLock<T>(configPlace: string, work: (check: () => void) => T, wait: number = WAIT_MS): T {
	const r = withLock(configPlace, wait, (lock) => {
		const value = work(() => {
			if (!lock.still()) throw new StoreLockLost();
		});
		if (typeof (value as { then?: unknown } | undefined)?.then === "function") throw new Error("withStoreLock takes synchronous work only");
		return value;
	});
	if (r.busy) throw new StoreBusy(r.holder);
	return r.value;
}

/** The config changed since the command read it. */
function assertUnchanged(path: string, seen: string | undefined, read: (path: string) => string): void {
	if (seen !== undefined && read(path) !== seen)
		throw new Error(`the config ${path} was changed meanwhile; nothing was written over it. Run the command again.`);
}

/**
 * A command's read and write of the config: the write is made under the lock, and only over the text
 * that was read.
 */
export function guardedConfig(o: {
	path: () => string;
	write: (path: string, text: string, place: string) => void;
	read?: (path: string) => string;
	placeOf?: (path: string) => string;
}): { read: () => string; write: (text: string) => void; assertUnchanged: () => void } {
	const read = o.read ?? ((path: string) => readFileSync(path, "utf8"));
	const placeOf = o.placeOf ?? configPlaceOf;
	let seen: string | undefined;
	return {
		read: () => (seen = read(o.path())),
		write(text: string): void {
			const path = o.path();
			const place = placeOf(path);
			withStoreLock(place, (check) => {
				assertUnchanged(path, seen, read);
				check();
				o.write(path, text, place);
				seen = text;
			});
		},
		assertUnchanged: () => assertUnchanged(o.path(), seen, read)
	};
}

/** The effects of `storeSeed` with a check that the lock is still held before each writing one. */
export function checkedSeedIo(io: SeedIo, check: () => void): SeedIo {
	const checked =
		<A extends unknown[]>(write: (...args: A) => void) =>
		(...args: A): void => {
			check();
			write(...args);
		};
	return {
		...io,
		writeSecretsFile: checked(io.writeSecretsFile),
		encrypt: checked(io.encrypt),
		rename: checked(io.rename),
		writeDropin: checked(io.writeDropin)
	};
}
