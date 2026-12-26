/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/runtime-deps.ts
 *	@Date: 2026-11-28T10:51:30-08:00 (1795891890)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T10:55:08-08:00 (1795892108)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The daemon's runtime dependencies, for the /opt/gh-broker deploy.
 *
 * dist/ is one file per module and imports the package's dependencies from node_modules, so the
 * deployed tree needs them next to it. `runtimeDepDirs` walks `dependencies` (plus optional and
 * peer dependencies that are installed) from the package root the way Node resolves them, and
 * returns each package's folder relative to the root. `copyRuntimeDeps` copies exactly those
 * folders to the same relative paths under another root, so resolution there finds the versions
 * the package was installed and tested with, with no npm run and no network at deploy time.
 * Dev dependencies are never copied.
 */
import { cpSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { isThere } from "./exists.ts";

interface Manifest {
	dependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
}

const readManifest = (dir: string): Manifest => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;

/** The installed folder of `name` as seen from the package folder `from`, searched up to `root` like Node does. */
function locate(name: string, from: string, root: string): string | undefined {
	for (let dir = from; ; dir = dirname(dir)) {
		if (basename(dir) !== "node_modules") {
			const candidate = join(dir, "node_modules", name);
			if (isThere(join(candidate, "package.json"))) return candidate;
		}
		if (dir === root || !dir.startsWith(root + sep)) return undefined;
	}
}

/** Every runtime dependency folder of the package at `root`, relative to it and sorted. Throws on a missing required one. */
export function runtimeDepDirs(root: string): string[] {
	const found = new Set<string>();
	const queue: string[] = [root];
	while (queue.length) {
		const from = queue.shift() as string;
		const manifest = readManifest(from);
		const required = Object.keys(manifest.dependencies ?? {});
		const optional = [...Object.keys(manifest.optionalDependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})];
		for (const [names, needed] of [
			[required, true],
			[optional, false]
		] as const) {
			for (const name of names) {
				const dir = locate(name, from, root);
				if (!dir) {
					if (needed) throw new Error(`runtime dependency ${name} (needed by ${relative(root, from) || "the package"}) is not installed`);
					continue;
				}
				const rel = relative(root, dir);
				if (found.has(rel)) continue;
				found.add(rel);
				queue.push(dir);
			}
		}
	}
	return [...found].sort();
}

/**
 * Copy the runtime dependencies of the package at `root` to the same relative paths under `dest`.
 * Each package folder is copied without its own node_modules: the nested packages it needs are in
 * the list themselves, and nothing else in there (dev-only packages, .bin links) belongs in a deploy.
 */
export function copyRuntimeDeps(root: string, dest: string, dirs: string[] = runtimeDepDirs(root)): void {
	for (const rel of dirs) {
		const from = join(root, rel);
		cpSync(from, join(dest, rel), {
			recursive: true,
			dereference: true,
			filter: (path) => path === from || basename(path) !== "node_modules"
		});
	}
}
