/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/places.ts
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

import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { MissingFolderError, resolveWriteTarget } from "../write-all.ts";

/** Where the installer's two files really are, worked out once per run (#438). */
export interface InstallPlaces {
	config: string;
	/** undefined when the secrets folder doesn't exist */
	secrets: string | undefined;
	/** set when the secrets folder doesn't exist: it only matters if the plaintext file is to be written */
	secretsFolderMissing: MissingFolderError | undefined;
	/** the config folder, when it doesn't exist yet and this run will make it */
	toBeMade: string | undefined;
}

/**
 * The place a file will have once its folder has been made: the real place of the nearest folder that is
 * there, plus the rest. Only for a folder that {@link resolveWriteTarget} found simply missing, with no
 * link on the way. Undefined when the rest has a `.` or `..` in it.
 */
export function placeToBe(path: string): string | undefined {
	const rest = [basename(path)];
	let folder = dirname(path);
	for (;;) {
		try {
			return join(realpathSync.native(folder), ...rest);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			const name = basename(folder);
			if (name === "." || name === "..") return undefined;
			rest.unshift(name);
			folder = dirname(folder);
		}
	}
}

/**
 * The real places of the config and the secrets file. Anything that can't be looked at throws. A config
 * folder that is simply missing is made by this run. A secrets folder that doesn't exist and isn't that
 * one is returned for the caller to decide.
 */
export function installPlaces(paths: { config: string; secrets: string }, trustedUid?: number): InstallPlaces {
	let config: string;
	let toBeMade: string | undefined;
	try {
		config = resolveWriteTarget(paths.config, trustedUid);
	} catch (err) {
		const planned = err instanceof MissingFolderError ? placeToBe(paths.config) : undefined;
		if (planned === undefined) throw err;
		config = planned;
		toBeMade = dirname(planned);
	}
	const found = { config, toBeMade, secretsFolderMissing: undefined };
	try {
		return { ...found, secrets: resolveWriteTarget(paths.secrets, trustedUid) };
	} catch (err) {
		if (!(err instanceof MissingFolderError)) throw err;
		const planned = toBeMade === undefined ? undefined : placeToBe(paths.secrets);
		if (planned !== undefined && dirname(planned) === toBeMade) return { ...found, secrets: planned };
		return { ...found, secrets: undefined, secretsFolderMissing: err };
	}
}
