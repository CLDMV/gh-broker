/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/run-vitest.mjs
 *	@Date: 2026-08-02T16:55:52-07:00 (1785714952)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:27-08:00 (1795935267)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview OOM-safe Vitest runner — delegates to @cldmv/vitest-runner, which
 * spawns each test file in its own child process and (under coverage) uses a
 * blob-per-file + `--mergeReports` strategy so a single process never holds
 * coverage for the whole suite.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "@cldmv/vitest-runner";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The newest modification time of any file under `dir` (0 when it has none). */
function newestMtime(dir) {
	let newest = 0;
	for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
		if (entry.isFile()) newest = Math.max(newest, statSync(path.join(entry.parentPath, entry.name)).mtimeMs);
	}
	return newest;
}

// The daemon tests spawn the compiled broker (dist/index.mjs), so dist/ has to exist and
// match src/ before any test file starts. Building here, once, in the parent process keeps
// the per-file test processes from racing each other over dist/. CI runs the tests before
// its own build step, and a local dist/ left over from an older checkout would run old code.
const entry = path.join(root, "dist", "index.mjs");
let built = 0;
try {
	built = statSync(entry).mtimeMs;
} catch {
	/* no dist/ yet */
}
if (built < newestMtime(path.join(root, "src"))) {
	console.log("dist/ is missing or older than src/; building it first (node scripts/build.mjs)");
	execFileSync(process.execPath, [path.join(root, "scripts", "build.mjs")], { cwd: root, stdio: "inherit" });
}
const argv = process.argv.slice(2);

const delimiter = argv.indexOf("--");
const forwarded = delimiter === -1 ? argv.filter((a) => a.startsWith("-")) : argv.slice(0, delimiter);
const testPatterns = delimiter === -1 ? argv.filter((a) => !a.startsWith("-")) : argv.slice(delimiter + 1);

const coverageQuiet = forwarded.includes("--coverage-quiet");
const coverage = coverageQuiet || forwarded.includes("--coverage");
const passthrough = forwarded.filter((a) => a !== "--coverage" && a !== "--coverage-quiet");

const parsedWorkers = parseInt(process.env.VITEST_WORKERS ?? "", 10);
const workers = Number.isInteger(parsedWorkers) && parsedWorkers > 0 ? parsedWorkers : 4;

const code = await run({
	cwd: root,
	testDir: "tests",
	vitestConfig: ".configs/vitest.config.mjs",
	testFilePattern: /\.test\.vitest\.mts$/,
	testPatterns,
	workers,
	coverageQuiet,
	vitestArgs: [...(coverage ? ["--coverage"] : []), ...passthrough],
	nodeEnv: process.env.NODE_ENV || "development"
});
process.exit(code);
