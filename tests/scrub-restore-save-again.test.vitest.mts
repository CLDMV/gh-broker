/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-restore-save-again.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * What `settings_restore` and `secret_access` did on GitHub is saved a second time when another writer got in between,
 * and said when it still can't be saved (#494).
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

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
const onboarding = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) };

/** Runs one action; the state file is written by another writer just before the first `times` saves after GitHub's answer. */
async function ran(method: "addTeam" | "grantOrgSecretRepo", args: Record<string, unknown>, times: number) {
	let answered = false;
	let left = times;
	const answer = vi.fn(async () => {
		answered = true;
	});
	const h = restoreHarness(scrubFixture([chain({ onboarding })]), { [method]: answer } as Partial<ScrubGithub>);
	const write = h.store.write.bind(h.store);
	vi.spyOn(h.store, "write").mockImplementation((state, lines) => {
		if (answered && left > 0) {
			left--;
			writeScrubFile(h.statePath, h.readState(), OWNER);
		}
		write(state, lines);
	});
	const said = await h.call(actionArgs(args)).then(
		() => "ran",
		(err: Error) => err.message
	);
	return { said, stored: h.readState().scrubs["scrub-1"]!.chains[0]! };
}

const restore = (times: number) => ran("addTeam", { action: "settings_restore", kinds: ["teams"] }, times);
const access = (times: number) => ran("grantOrgSecretRepo", { action: "secret_access" }, times);

describe("settings_restore with another writer in between", () => {
	it("records what ran on the second try", async () => {
		const { said, stored } = await restore(1);
		expect(said).toBe("ran");
		expect(stored.restoreKinds.teams).toEqual(["infra"]);
	});

	it("says the restore ran when it can't be recorded", async () => {
		const { said } = await restore(2);
		expect(said).toContain(`the restore ran on ${REPO} — this is not recorded: `);
	});
});

describe("secret_access with another writer in between", () => {
	it("records the grants on the second try", async () => {
		const { said, stored } = await access(1);
		expect(said).toBe("ran");
		expect(stored.secretAccess?.done.map((d) => d.name)).toEqual(["DEPLOY_TOKEN", "ORG_VAR"]);
	});

	it("says what was granted when it can't be recorded", async () => {
		const { said } = await access(2);
		expect(said).toContain(`the org secrets and variables were granted to ${REPO} — this is not recorded: `);
	});
});

describe("grants GitHub refused, when the result can't be recorded", () => {
	it.each([
		["some grants refused", ["DEPLOY_TOKEN"], `some org secrets and variables were granted to ${REPO}, others were refused`],
		["every grant refused", ["DEPLOY_TOKEN", "ORG_VAR"], `the grants to ${REPO} were refused`]
	])("%s", async (_name, refused, did) => {
		let answered = false;
		let left = 2;
		const grantOrgSecretRepo = vi.fn(async (_org: string, _kind: string, name: string) => {
			answered = true;
			if (refused.includes(name)) throw Object.assign(new Error("refused"), { status: 403 });
		});
		const h = restoreHarness(scrubFixture([chain({ onboarding })]), { grantOrgSecretRepo });
		const write = h.store.write.bind(h.store);
		vi.spyOn(h.store, "write").mockImplementation((state, lines) => {
			if (answered && left > 0) {
				left--;
				writeScrubFile(h.statePath, h.readState(), OWNER);
			}
			write(state, lines);
		});
		await expect(h.call(actionArgs({ action: "secret_access" }))).rejects.toThrow(`${did} — this is not recorded: `);
	});
});

describe("a grant whose secret is gone, when the result can't be recorded", () => {
	it("says some were granted and others are gone", async () => {
		let answered = false;
		let left = 2;
		const grantOrgSecretRepo = vi.fn(async (_org: string, _kind: string, name: string) => {
			answered = true;
			if (name === "ORG_VAR") throw Object.assign(new Error("Not Found"), { status: 404 });
		});
		const h = restoreHarness(scrubFixture([chain({ onboarding })]), { grantOrgSecretRepo });
		const write = h.store.write.bind(h.store);
		vi.spyOn(h.store, "write").mockImplementation((state, lines) => {
			// The 404's line for manual.md is written with its own lines; only the record's saves are refused.
			if (answered && lines === undefined && left > 0) {
				left--;
				writeScrubFile(h.statePath, h.readState(), OWNER);
			}
			write(state, lines);
		});
		await expect(h.call(actionArgs({ action: "secret_access" }))).rejects.toThrow(
			`some org secrets and variables were granted to ${REPO}, others are gone — this is not recorded: `
		);
	});
});
