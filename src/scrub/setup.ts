/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/setup.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T21:41:44-08:00 (1796190104)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Why the scrub tool can't run on this broker, or undefined when it is ready (design #291
 * §7). The host-side availability facts a bare Capability.has cannot answer: whether the
 * scrub credential and seed are stored, whether the seed decodes, and whether the
 * protected and holding repos resolve to repo ids. The id resolution is a GitHub read, so
 * it is injected ({@link RepoIdResolver}) and the daemon computes the whole check once at
 * startup — resolving on every call would cost a GitHub GET per scrub call, and the
 * config reload re-runs it (the daemon has no reload today, so startup is that moment).
 */

import type { Config, SecretStore } from "../types.ts";
import { base32Decode } from "../otp/totp.ts";

/**
 * The id seam (design #291 §7): a full name ("owner/repo") to its numeric repo id, or
 * undefined when no such repo exists. Tests mock it; the daemon backs it with
 * repoIdentity (src/core/verbs/scrub/repo-id.ts) over the scrub credential.
 */
export type RepoIdResolver = (fullName: string) => Promise<number | undefined>;

/**
 * The scrub availability facts, computed once (see the module comment). Fails closed:
 * any unresolved name, unstored credential or undecodable seed leaves scrub unavailable.
 */
export async function scrubSetupProblem(config: Config, secrets: SecretStore, resolveId: RepoIdResolver): Promise<string | undefined> {
	const scrub = config.scrub;
	if (!scrub) return undefined; // no config: availability reports "not configured" without this check
	const credential = scrub.credential.replace(/^cred:/, "");
	if (!secrets.has(scrub.credential)) {
		return `its credential "${credential}" is not stored (re-run the installer or 'sudo gh-broker agent add' with the scrub section configured)`;
	}
	const seed = scrub.otpSeed.replace(/^cred:/, "");
	if (!secrets.has(scrub.otpSeed)) {
		return `its OTP seed credential "${seed}" is not stored (run: sudo gh-broker otp setup --scrub)`;
	}
	try {
		if (base32Decode(secrets.resolve(scrub.otpSeed).trim()).length === 0) throw new Error("empty seed");
	} catch {
		return `the stored scrub OTP seed "${seed}" is not valid base32 (run: sudo gh-broker otp setup --scrub to replace it)`;
	}
	const names = [...(scrub.protectedRepos ?? []), ...(scrub.holdingRepo ? [scrub.holdingRepo] : [])];
	const unresolved: string[] = [];
	for (const name of names) {
		try {
			if ((await resolveId(name)) === undefined) unresolved.push(name);
		} catch {
			unresolved.push(name);
		}
	}
	if (unresolved.length > 0) {
		return `these protected/holding repos could not be resolved to repo ids: ${unresolved.join(", ")} — check the names and the scrub credential's access, then restart the broker`;
	}
	return undefined;
}
