/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/dist-smoke.mjs
 *	@Date: 2026-11-16T17:07:22-08:00 (1794877642)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:25-08:00 (1795935265)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Runs the built output once, so a build that can't even load fails the build instead
 * of an install. v0.11.0 shipped a dist/index.mjs whose inlined CommonJS dependency called
 * require("fs") and crashed at startup, while every unit test passed against src/ (#208).
 *
 * dist/ and bin/ are one file per src/ module (scripts/build.mjs), so it checks that layout first:
 * every built file has its source and nothing else (no bundle, no chunk files). Then it runs the
 * daemon the way /opt/gh-broker does — from a copy holding only dist/, package.json and the runtime
 * dependencies the installer copies (copyRuntimeDeps, the same code) — runs the CLI once, and loads
 * the library from ESM (the exports map's "." and "./core") and through a CJS consumer's require()
 * (require(esm); the core has no top-level await to block it).
 *
 * Usage: node tests/dist-smoke.mjs (run by `npm run build` after scripts/build.mjs).
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const run = (file, args) => execFileSync(process.execPath, [file, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
// The installer copies dist/, package.json and the runtime dependencies into /opt/gh-broker, so
// run the daemon from a copy that has those and nothing else to resolve packages from. It sits
// outside the checkout: anywhere under it, Node's lookup would climb to the checkout's own
// node_modules and hide a dependency the copy is missing.
const isolated = mkdtempSync(join(tmpdir(), "gh-broker-dist-smoke-"));
const built = (dir, ext) =>
	readdirSync(join(root, dir), { recursive: true })
		.map(String)
		.filter((file) => file.endsWith(ext))
		.sort();

try {
	// One output file per source module: src/bin/*.ts → bin/*.mjs, every other src/**.ts → dist/**.mjs.
	const sources = built("src", ".ts");
	const expected = sources.filter((f) => !f.startsWith("bin/")).map((f) => f.replace(/\.ts$/, ".mjs"));
	const actual = built("dist", ".mjs");
	if (JSON.stringify(actual) !== JSON.stringify(expected))
		throw new Error(
			`dist/ does not mirror src/: extra ${actual.filter((f) => !expected.includes(f)).join(", ") || "none"}, missing ${expected.filter((f) => !actual.includes(f)).join(", ") || "none"}`
		);
	const bins = sources.filter((f) => f.startsWith("bin/")).map((f) => f.slice(4).replace(/\.ts$/, ".mjs"));
	if (JSON.stringify(built("bin", ".mjs")) !== JSON.stringify(bins))
		throw new Error(`bin/ holds ${built("bin", ".mjs").join(", ")}, expected ${bins.join(", ")}`);
	cpSync(join(root, "dist"), join(isolated, "dist"), { recursive: true });
	cpSync(join(root, "package.json"), join(isolated, "package.json"));
	const { copyRuntimeDeps } = await import(join(root, "dist", "cli", "runtime-deps.mjs"));
	copyRuntimeDeps(root, isolated);
	if (existsSync(join(isolated, "node_modules", "typescript"))) throw new Error("the deploy copy carries a dev dependency (typescript)");
	const paths = JSON.parse(run(join(isolated, "dist", "index.mjs"), ["--print-paths"]));
	if (typeof paths.config !== "string" || typeof paths.secrets !== "string")
		throw new Error(`dist/index.mjs --print-paths printed ${JSON.stringify(paths)}`);
	run(join(root, "bin", "gh-broker.mjs"), ["--help"]);
	// The library subpath (§6), from the package root. The public entry surface must be on
	// the barrel: the star-export that pulls invoke.ts in must not have silently dropped a
	// name to an ambiguity.
	const core = await import(join(root, "dist", "core", "index.mjs"));
	for (const name of ["createBroker", "InvokeError", "perCallUpstream", "buildCatalog", "parseConfigLib"]) {
		if (typeof core[name] !== "function") throw new Error(`dist/core/index.mjs is missing its public ${name} export`);
	}
	const broker = core.createBroker({ tools: [], owners: {} });
	if (typeof broker.invoke !== "function" || typeof broker.run !== "function")
		throw new Error("createBroker did not return its invoke/run entry");
	// A CJS consumer's require() of the core entry reaches the same ESM module via
	// require(esm) — the core has no top-level await, so the sync require works.
	execFileSync(
		process.execPath,
		[
			"-e",
			`const m = require(${JSON.stringify(join(root, "dist", "core", "index.mjs"))}); if (typeof m.createBroker !== "function" || typeof m.InvokeError !== "function" || typeof m.perCallUpstream !== "function") throw new Error("require(esm) of dist/core/index.mjs is missing the public entry surface")`
		],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
	);
	// The CommonJS entry (the generic CLDMV shim, copied next to the core bundle): require() of
	// the package returns the module object, with the same keys and the same values as `import`.
	// Run in a plain child process, the way a CJS consumer loads it, for both exports entries.
	for (const subpath of ["dist/core/index.cjs", "dist/core/index.mjs"]) {
		const out = execFileSync(
			process.execPath,
			[
				"-e",
				`const esm = require(${JSON.stringify(join(root, "dist", "core", "index.mjs"))}); const cjs = require(${JSON.stringify(join(root, subpath))});
				const keys = (o) => Object.keys(o).filter((k) => k !== "__esModule").sort();
				if (typeof cjs !== "object" || cjs === null) throw new Error("require() did not return the module object");
				if (JSON.stringify(keys(cjs)) !== JSON.stringify(keys(esm))) throw new Error("require() keys differ from the ESM namespace");
				for (const k of keys(esm)) if (cjs[k] !== esm[k]) throw new Error("require() value differs from the ESM export " + k);
				console.log(keys(cjs).length)`
			],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
		);
		if (!(Number(out) > 5)) throw new Error(`${subpath}: unexpectedly few exports (${out.trim()})`);
	}
	// And through the package's own name, so the exports map's "require" condition is what resolves.
	const pkgOut = execFileSync(
		process.execPath,
		[
			"-e",
			`const cjs = require("@cldmv/gh-broker"); const sub = require("@cldmv/gh-broker/core"); import("@cldmv/gh-broker").then((esm) => {
				for (const k of Object.keys(esm)) if (cjs[k] !== esm[k] || sub[k] !== esm[k]) throw new Error("name-resolved require() differs on " + k);
				console.log("ok");
			})`
		],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd: root }
	);
	if (pkgOut.trim() !== "ok") throw new Error("require by package name failed");
} catch (err) {
	console.error(`dist smoke test failed: ${err.stderr || err.message}`);
	process.exitCode = 1;
} finally {
	rmSync(isolated, { recursive: true, force: true });
}
if (process.exitCode === 1) process.exit(1);
console.log(
	"dist smoke test: dist/ and bin/ mirror src/; dist/index.mjs (from a deploy copy), dist/core/index.mjs and bin/gh-broker.mjs load"
);
