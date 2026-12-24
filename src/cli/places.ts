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

import { realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { MissingFolderError, resolveWriteTarget } from "../write-all.ts";

/** A folder the install makes or sets itself, with what it has once that is done. */
export interface InstalledFolder {
	path: string;
	uid: number;
	gid: number;
	mode: number;
}

/** Stands for the service's user and group while they aren't made yet. No folder has it. */
export const ID_TO_BE = -1;

/**
 * The folders the install sets, in one place: the config folder, the app folder and the folder of the broker's
 * own node. `ensureDirs` makes the first two from this, and every check made before that judges them by it,
 * not as they are found. The write itself looks at the real folder.
 */
export function installedFolders(o: {
	config: string;
	app: string;
	node: string;
	/** Root's user id. */
	root: number;
	/** The service's ids, when the user and group exist already. */
	service: { uid?: number; gid?: number };
}): [InstalledFolder, InstalledFolder, InstalledFolder] {
	const uid = o.service.uid ?? ID_TO_BE;
	const gid = o.service.gid ?? ID_TO_BE;
	return [
		{ path: o.config, uid: o.root, gid, mode: 0o750 },
		{ path: o.app, uid, gid, mode: 0o755 },
		{ path: o.node, uid: o.root, gid: 0, mode: 0o755 }
	];
}

/** The entry for a folder, also when it is reached under another name. */
export function installedAs(folder: string, folders: InstalledFolder[] = []): InstalledFolder | undefined {
	return folders.find((f) => {
		if (f.path === folder) return true;
		const a = statSync(f.path, { throwIfNoEntry: false });
		const b = statSync(folder, { throwIfNoEntry: false });
		return a !== undefined && b !== undefined && a.dev === b.dev && a.ino === b.ino;
	});
}

/** Whether a folder that is missing is one the install makes. */
export function willBeMade(folder: string, folders: InstalledFolder[] = []): boolean {
	return folders.some((f) => {
		const inside = placeToBe(join(f.path, "file"));
		return inside !== undefined && dirname(inside) === folder;
	});
}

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
 * folder that is simply missing is made by this run. A secrets folder that doesn't exist and isn't one the
 * install makes is returned for the caller to decide. `folders` are judged as the install leaves them.
 */
export function installPlaces(
	paths: { config: string; secrets: string },
	trustedUid?: number,
	folders: InstalledFolder[] = []
): InstallPlaces {
	const folderAs = (folder: string): InstalledFolder | undefined => installedAs(folder, folders);
	let config: string;
	let toBeMade: string | undefined;
	try {
		config = resolveWriteTarget(paths.config, trustedUid, folderAs);
	} catch (err) {
		const planned = err instanceof MissingFolderError ? placeToBe(paths.config) : undefined;
		if (planned === undefined) throw err;
		config = planned;
		toBeMade = dirname(planned);
	}
	const found = { config, toBeMade, secretsFolderMissing: undefined };
	try {
		return { ...found, secrets: resolveWriteTarget(paths.secrets, trustedUid, folderAs) };
	} catch (err) {
		if (!(err instanceof MissingFolderError)) throw err;
		const planned = placeToBe(paths.secrets);
		if (planned !== undefined && willBeMade(dirname(planned), folders)) return { ...found, secrets: planned };
		return { ...found, secrets: undefined, secretsFolderMissing: err };
	}
}
