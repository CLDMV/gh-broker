/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-dash-names.test.vitest.mts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A name that starts with a dash (#483): `--` ends a scrub command's flags, and a command the broker
 * prints has it when a word needs it.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../src/cli/cli.ts";
import { waive, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ScrubState } from "../src/scrub/types.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";
import { actionArgs, chain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

const built = () => restoreHarness(scrubFixture([chain({ restoreFailures: { labels: [{ item: "-old", status: 403 }] } })]));

/** Root's waive with `args` as typed, against the harness's store. */
const rootWaive = (h: ReturnType<typeof restoreHarness>, args: string[]) =>
	waive(
		args,
		{ otp: { statePath: join(h.dir, "otp.json") } } as never,
		{
			log: () => {},
			error: () => {},
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
			rename: (from: string, to: string) => renameSync(from, to),
			audit: () => {}
		} as never
	);

describe("`--` ends a scrub command's flags", () => {
	it("root waives an item whose name starts with a dash", async () => {
		const h = built();
		await expect(rootWaive(h, ["--reason", "checked", "--", REPO, "labels", "-old"])).resolves.toBe(0);
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.waivedItems.labels).toEqual([{ item: "-old", reason: "checked", by: "root" }]);
	});

	it("a flag before it is still refused when unknown, and the words after it are still counted", async () => {
		const h = built();
		await expect(rootWaive(h, ["--typo", "--", REPO, "labels", "-old"])).rejects.toThrow(/unknown flag "--typo"/);
		await expect(rootWaive(h, ["--reason", "checked", "--", REPO, "labels", "-old", "-new"])).rejects.toThrow(
			/unexpected extra argument "-new"/
		);
	});

	it("`--help` after it is a name, not a request for help", async () => {
		const { d, out } = makeDeps({
			readConfig: () => {
				throw new Error("no config");
			}
		});
		await runCli(["scrub", "waive", "--reason", "checked", "--", REPO, "labels", "--help"], d).catch(() => {});
		expect(out.join("\n")).not.toContain("Usage:");
	});
});

describe("a printed command has `--` when a word starts with a dash", () => {
	it("root's waive, as the agent is told it", async () => {
		const h = built();
		const refused = h.call(actionArgs({ action: "restore_waive", kind: "labels", item: "-old", reason: "checked" }));
		await expect(refused).rejects.toThrow(`"sudo gh-broker scrub waive --reason <text> -- ${REPO} labels -old"`);
	});

	it.each([
		["-old stuff", `'-old stuff'`],
		["-it's", `'-it'\\''s'`]
	])("the dash is seen before %s is quoted", async (item, quoted) => {
		const h = restoreHarness(scrubFixture([chain({ restoreFailures: { labels: [{ item, status: 403 }] } })]));
		const refused = h.call(actionArgs({ action: "restore_waive", kind: "labels", item, reason: "checked" }));
		await expect(refused).rejects.toThrow(`"sudo gh-broker scrub waive --reason <text> -- ${REPO} labels ${quoted}"`);
	});

	it("an unknown flag's refusal says where such a name goes", async () => {
		await expect(rootWaive(built(), [REPO, "labels", "-old", "--reason", "checked"])).rejects.toThrow(
			/unknown flag "-old" \(put -- before a name that starts with a dash\)/
		);
	});
});
