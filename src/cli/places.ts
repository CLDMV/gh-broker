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

import { MissingFolderError, resolveWriteTarget } from "../write-all.ts";

/** Where the installer's two files really are, worked out once per run (#438). */
export interface InstallPlaces {
	config: string;
	/** undefined when the secrets folder doesn't exist */
	secrets: string | undefined;
	/** set when the secrets folder doesn't exist: it only matters if the plaintext file is to be written */
	secretsFolderMissing: MissingFolderError | undefined;
}

/**
 * The real places of the config and the secrets file. Anything that can't be looked at throws; the one
 * exception is a secrets folder that doesn't exist, which is returned for the caller to decide.
 */
export function installPlaces(paths: { config: string; secrets: string }, trustedUid?: number): InstallPlaces {
	const config = resolveWriteTarget(paths.config, trustedUid, "GH_BROKER_CONFIG");
	try {
		return { config, secrets: resolveWriteTarget(paths.secrets, trustedUid), secretsFolderMissing: undefined };
	} catch (err) {
		if (err instanceof MissingFolderError) return { config, secrets: undefined, secretsFolderMissing: err };
		throw err;
	}
}
