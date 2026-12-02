/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/paths.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1764566400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T00:00:00-08:00 (1764566400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Where the scrub store lives (design #291 §3a): scrub-state.json next to the OTP state
 * file, so one StateDirectory holds both, with the archive folder beside them.
 */

import { dirname, join } from "node:path";
import type { Config } from "../types.ts";
import { DEFAULT_STATE_PATH } from "../otp/policy.ts";

/** The OTP state file's path for `config` (the scrub store is placed beside it). */
export function otpStatePath(config: Pick<Config, "otp">): string {
	return config.otp?.statePath ?? DEFAULT_STATE_PATH;
}

/** The scrub store's path: scrub-state.json next to the OTP state file. */
export function scrubStatePath(config: Pick<Config, "otp">): string {
	return join(dirname(otpStatePath(config)), "scrub-state.json");
}
