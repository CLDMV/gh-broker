/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/names.ts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The forms of the names a scrub call gives, and of a package name. */

import { PACKAGE_NAME_MAX } from "../npm-registry.ts";

/**
 * The Claude Code session name grammar (design §3c): every reserve — per-step and
 * batch — validates it. `session` is shown to the user as "self-reported"; anything
 * outside the grammar can't be told apart from another session's text.
 */
export const SESSION_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** A repo's owner, and its name without the owner. */
export const REPO_OWNER_RE = /^[A-Za-z0-9_-]+$/;
export const REPO_NAME_RE = /^(?!\.\.?$)[A-Za-z0-9._-]+$/;

/** Whether `full` is a repo as owner/name, each part by its own form. */
export const isRepoFullName = (full: string): boolean => {
	const [owner = "", name = "", ...more] = full.split("/");
	return more.length === 0 && REPO_OWNER_RE.test(owner) && REPO_NAME_RE.test(name);
};

/**
 * npm's package-name grammar (design §3c): what the registry accepts — lowercase,
 * URL-safe, no leading dot or underscore, an optional `@scope/` prefix. The reserve's
 * `packages` must match it, or the reserve is refused.
 */
export const PACKAGE_NAME_RE = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/** Whether `name` is a package name reserve accepts: npm's grammar and length limit. */
export const isPackageName = (name: string): boolean => name.length <= PACKAGE_NAME_MAX && PACKAGE_NAME_RE.test(name);
