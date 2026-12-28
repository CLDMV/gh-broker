/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/real-place.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Which file a path means is decided by the system, never by the text (#438). Every shape of path
 * (links, linked folders, `..` behind a link, hard links) is built as text on real files, and each write
 * the installer makes must go to the file the service opens at that same text: what the service reads is
 * what was stored, the temp file lies in that file's real folder, every other file is byte for byte as
 * before, and nothing is left behind. The rows are in tests/helpers/real-place-rows.mts.
 */
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeSecretsFile, readSecretsFile } from "../src/cli/secret-store.ts";
import { writeConfigFile } from "../src/cli/system.ts";
import { storeSeed, writeStateAtomic } from "../src/cli/otp.ts";
import { readDeployedConfig } from "../src/cli/config-merge.ts";
import { isThere } from "../src/cli/exists.ts";
import { installPlaces } from "../src/cli/places.ts";
import { removeLeftoverTemps, resolveWriteTarget } from "../src/write-all.ts";
import { allRows, type Mods } from "./helpers/real-place-rows.mts";

const ROOT = join(process.cwd(), "tmp", "real-place-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const mods: Mods = {
	writeSecretsFile,
	readSecretsFile,
	writeConfigFile,
	storeSeed,
	writeStateAtomic,
	resolveWriteTarget,
	removeLeftoverTemps,
	readDeployedConfig,
	isThere,
	installPlaces,
	srcDir: join(process.cwd(), "src")
};

let dir = "";
beforeEach(() => {
	dir = mkdtempSync(join(ROOT, "case-"));
});

describe("every write goes to the file the service opens at that text", () => {
	for (const row of allRows()) {
		it(row.id, () => {
			expect(row.run(mods, dir)).toBeNull();
		});
	}
});
