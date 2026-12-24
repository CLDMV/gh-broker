/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/cred-files.ts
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

/** Where the systemd-creds storage keeps a credential: the one place that says it. */
import { dirname, join } from "node:path";
import { listIfThere } from "./exists.ts";

const SUFFIX = ".cred";

/** The credentials folder inside a config folder. */
export const credsIn = (configDir: string): string => join(configDir, "creds");

/** The credentials folder beside a config file. */
export const credsDirOf = (configPath: string): string => credsIn(dirname(configPath));

/** The `.cred` file of a name. */
export const credFile = (credsDir: string, name: string): string => join(credsDir, `${name}${SUFFIX}`);

/** The names that have a `.cred` file; none for a folder that doesn't exist. */
export const credNamesIn = (dir: string): string[] =>
	listIfThere(dir)
		.filter((f) => f.endsWith(SUFFIX))
		.map((f) => f.slice(0, -SUFFIX.length));
