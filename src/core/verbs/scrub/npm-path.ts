/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/npm-path.ts
 *	@Date: 2026-12-07T00:00:00-08:00 (1796630400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-07T00:00:00-08:00 (1796630400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A package name as one npm registry URL path segment. An unscoped name is
 * percent-encoded whole; a scoped one keeps its leading @ literal and
 * percent-encodes the rest, slash included (`@scope%2Fname`), since the registry
 * answers 404 for an encoded @ (https://docs.npmjs.com/registry-package-format).
 * Every other character is encoded, so a name read from a repo's package.json
 * can't add a path segment.
 */
export function npmRegistryPath(name: string): string {
	return name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
}
