/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/secrets-file-daemon.test.vitest.mts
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

/** The compiled broker started on a secrets file that doesn't parse. Every value here is made up. */

import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { daemonEnv, daemonSetup, spawnDaemon } from "./helpers/daemon.mts";

const VALUE = "ghp_MADEUPVALUE12345";
const CASES: Array<[string, string, number | undefined]> = [
	["an unquoted value", `{\n  "cldmv-read": "x",\n  "cldmv-write": ${VALUE}\n}\n`, 3],
	["a missing comma", `{\n  "cldmv-read": "${VALUE}"\n  "cldmv-write": "y"\n}\n`, 3],
	["a cut-off file", `{\n  "cldmv-read": "x",\n  "cldmv-write": "${VALUE}`, 3]
];

describe("the compiled daemon, started on a secrets file that doesn't parse", () => {
	const ROOT = join(process.cwd(), "tmp", "secrets-file-errors");
	afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

	for (const [name, text, line] of CASES) {
		it(`prints the file and line and nothing of its content (${name})`, async () => {
			const dir = join(ROOT, name.replace(/\W+/g, "-"));
			rmSync(dir, { recursive: true, force: true });
			mkdirSync(dir, { recursive: true });
			daemonSetup(dir, { fakeApi: "http://127.0.0.1:9", fakeMcp: "http://127.0.0.1:9", scrubToken: "made-up" });
			writeFileSync(join(dir, "secrets.json"), text);
			const daemon = spawnDaemon({ dir, env: daemonEnv(dir), fakeApi: "http://127.0.0.1:9" });
			const exit = await daemon.exited;
			const output = daemon.lines.join("\n");
			expect(exit.code).not.toBe(0);
			expect(output).toContain(`cannot read/parse secrets file ${join(dir, "secrets.json")}: not valid JSON`);
			if (line !== undefined) expect(output).toContain(`(line ${line})`);
			expect(output).not.toContain("MADEUP");
			expect(output).not.toContain("ghp_");
			await daemon.kill();
		}, 30_000);
	}
});
