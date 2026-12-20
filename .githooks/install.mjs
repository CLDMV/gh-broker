#!/usr/bin/env node
/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: .githooks/install.mjs
 *	@Date: 2026-11-22T19:38:37+00:00 (1795376317)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-20T07:56:30-08:00 (1797782190)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Installs the committed pre-commit hook into `.git/hooks/pre-commit`.
 *
 * Wire it into package.json so it runs on `npm install`. Use the guarded form
 * below — NOT a bare `node .githooks/install.mjs`: `prepare` also runs on
 * `npm pack` / `npm publish` against the packed tree, where `.githooks/` is
 * excluded from `files`, so a bare invocation fails module resolution and
 * aborts the publish before the guards below can run.
 *   "scripts": { "prepare": "node -e \"import('./.githooks/install.mjs').catch(()=>{})\"" }
 * Copy this file + `pre-commit` (from CLDMV/.github examples/git-hooks/) into
 * the repo's `.githooks/` directory.
 *
 * Why copy into `.git/hooks` rather than set `core.hooksPath`: a per-repo
 * `core.hooksPath` SHADOWS a global `core.hooksPath` dispatcher, silently
 * disabling any global commit policy (no-coauthor / no-unsigned-push) for that
 * repo. A global dispatcher instead CHAINS to `.git/hooks/<name>`, so installing
 * here composes with global policy instead of replacing it.
 *
 * Guards (each exits 0 — install is best-effort, never fails a build):
 *   - CI:                nothing commits on CI, skip.
 *   - inside node_modules: this package installed as a dependency, skip.
 *   - not a git checkout: tarball / export, or git isn't available, skip.
 *   - not the top of its checkout: this folder sits inside a different repo's
 *     tree (an extracted tarball, say) or below its own repo's root, skip
 *     rather than install for the wrong folder.
 *
 * The hook goes into the common git dir (`git rev-parse --git-common-dir`),
 * so it also works when `.git` is a worktree pointer file: every worktree of
 * the repo shares that one hooks folder.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, copyFileSync, chmodSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

if (process.env.CI) process.exit(0);
if (repoRoot.split(sep).includes("node_modules")) process.exit(0);

/**
 * Repo-location variables git exports to hooks (`git rev-parse --local-env-vars`).
 * An `npm install` run from inside a hook inherits them, and a GIT_DIR would
 * make git answer for that repo instead of the folder this script sits in.
 */
const gitLocalEnv = [
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_COMMON_DIR",
	"GIT_CONFIG",
	"GIT_CONFIG_COUNT",
	"GIT_CONFIG_PARAMETERS",
	"GIT_DIR",
	"GIT_GRAFT_FILE",
	"GIT_IMPLICIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_NO_REPLACE_OBJECTS",
	"GIT_OBJECT_DIRECTORY",
	"GIT_PREFIX",
	"GIT_REPLACE_REF_BASE",
	"GIT_SHALLOW_FILE",
	"GIT_WORK_TREE"
];
const gitEnv = { ...process.env };
for (const name of gitLocalEnv) delete gitEnv[name];

/**
 * Runs a git command in the repo root and returns its trimmed stdout, or null
 * when git isn't installed or the folder isn't a git checkout.
 * @param {string[]} args
 * @returns {string | null}
 */
function git(args) {
	try {
		return execFileSync("git", args, { cwd: repoRoot, env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return null;
	}
}

/**
 * Resolves a path to its real location for comparison. Windows paths compare
 * case-insensitively, since git and npm can disagree on drive-letter case.
 * @param {string} path
 * @returns {string}
 */
function samePathKey(path) {
	const real = realpathSync.native(path);
	return process.platform === "win32" ? real.toLowerCase() : real;
}

const topLevel = git(["rev-parse", "--show-toplevel"]);
if (!topLevel || samePathKey(topLevel) !== samePathKey(repoRoot)) process.exit(0);

const commonDir = git(["rev-parse", "--git-common-dir"]);
if (!commonDir) process.exit(0);

const hooksDir = join(resolve(repoRoot, commonDir), "hooks");
mkdirSync(hooksDir, { recursive: true });

const dest = join(hooksDir, "pre-commit");
copyFileSync(join(here, "pre-commit"), dest);
try {
	chmodSync(dest, 0o755);
} catch {
	/* Windows has no executable bit — ignore. */
}
console.log(`✓ installed ${dest} (CLDMV lint/format gate)`);
