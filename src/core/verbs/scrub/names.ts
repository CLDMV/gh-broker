/** The forms of the names a scrub call gives. */

import { PACKAGE_NAME_MAX } from "../npm-registry.ts";

/**
 * The Claude Code session name grammar (design §3c): every reserve — per-step and
 * batch — validates it. `session` is shown to the user as "self-reported"; anything
 * outside the grammar can't be told apart from another session's text.
 */
export const SESSION_RE = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * npm's package-name grammar (design §3c): what the registry accepts — lowercase,
 * URL-safe, no leading dot or underscore, an optional `@scope/` prefix. The reserve's
 * `packages` must match it, or the reserve is refused.
 */
export const PACKAGE_NAME_RE = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/** Whether `name` is a package name reserve accepts: npm's grammar and length limit. */
export const isPackageName = (name: string): boolean => name.length <= PACKAGE_NAME_MAX && PACKAGE_NAME_RE.test(name);
