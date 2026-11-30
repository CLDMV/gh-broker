/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/runtime-deps.test.vitest.mts
 *	@Date: 2026-11-28T10:54:17-08:00 (1795892057)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T10:55:15-08:00 (1795892115)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyRuntimeDeps, runtimeDepDirs } from "../src/cli/runtime-deps.ts";

let dir: string;
let root: string;

/** Write a package.json (and an index.js) at `rel` under the fake package root. */
function pkg(rel: string, manifest: Record<string, unknown>): void {
	mkdirSync(join(root, rel), { recursive: true });
	writeFileSync(join(root, rel, "package.json"), JSON.stringify(manifest));
	writeFileSync(join(root, rel, "index.js"), `// ${rel}\n`);
}

beforeEach(() => {
	mkdirSync(join(process.cwd(), "tmp", "agents"), { recursive: true });
	dir = mkdtempSync(join(process.cwd(), "tmp", "agents", "runtime-deps-test-"));
	root = join(dir, "pkg");
	pkg(".", {
		name: "app",
		dependencies: { a: "1", b: "1" },
		optionalDependencies: { "not-installed": "1" },
		devDependencies: { dev: "1" }
	});
	// a needs c@2, nested under a because the hoisted c is 1 (which b needs).
	pkg("node_modules/a", { name: "a", dependencies: { c: "2" }, peerDependencies: { b: "1", "absent-peer": "1" } });
	pkg("node_modules/a/node_modules/c", { name: "c", version: "2" });
	pkg("node_modules/b", { name: "b", dependencies: { c: "1", "@s/d": "1" } });
	pkg("node_modules/c", { name: "c", version: "1" });
	pkg("node_modules/@s/d", { name: "@s/d" });
	pkg("node_modules/dev", { name: "dev" });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("runtimeDepDirs", () => {
	it("walks dependencies the way Node resolves them, never dev dependencies", () => {
		expect(runtimeDepDirs(root)).toEqual([
			"node_modules/@s/d",
			"node_modules/a",
			"node_modules/a/node_modules/c",
			"node_modules/b",
			"node_modules/c"
		]);
	});

	it("throws on a missing required dependency, naming who needs it", () => {
		rmSync(join(root, "node_modules", "@s"), { recursive: true });
		expect(() => runtimeDepDirs(root)).toThrow("runtime dependency @s/d (needed by node_modules/b) is not installed");
		rmSync(join(root, "node_modules", "a"), { recursive: true });
		expect(() => runtimeDepDirs(root)).toThrow("runtime dependency a (needed by the package) is not installed");
	});

	it("never resolves a package from outside the package root", () => {
		pkg("../node_modules/outside", { name: "outside" });
		pkg("node_modules/b", { name: "b", dependencies: { outside: "1" } });
		expect(() => runtimeDepDirs(root)).toThrow("runtime dependency outside (needed by node_modules/b) is not installed");
	});

	it("handles a package with no dependency fields at all", () => {
		writeFileSync(join(root, "package.json"), JSON.stringify({ name: "bare" }));
		expect(runtimeDepDirs(root)).toEqual([]);
	});
});

describe("copyRuntimeDeps", () => {
	it("copies each runtime package to the same relative path, without its own node_modules beyond the list", () => {
		pkg("node_modules/b/node_modules/stray", { name: "stray" });
		const dest = join(dir, "opt");
		copyRuntimeDeps(root, dest);
		expect(readFileSync(join(dest, "node_modules/a/node_modules/c/package.json"), "utf8")).toContain('"version":"2"');
		expect(readFileSync(join(dest, "node_modules/c/package.json"), "utf8")).toContain('"version":"1"');
		expect(existsSync(join(dest, "node_modules/@s/d/index.js"))).toBe(true);
		expect(existsSync(join(dest, "node_modules/dev"))).toBe(false);
		expect(existsSync(join(dest, "node_modules/b/node_modules"))).toBe(false);
	});

	it("copies only the folders it is given", () => {
		const dest = join(dir, "opt");
		copyRuntimeDeps(root, dest, ["node_modules/c"]);
		expect(existsSync(join(dest, "node_modules/c/index.js"))).toBe(true);
		expect(existsSync(join(dest, "node_modules/a"))).toBe(false);
	});
});
