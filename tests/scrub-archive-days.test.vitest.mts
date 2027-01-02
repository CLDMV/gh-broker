/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-archive-days.test.vitest.mts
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
 * A finished or aborted chain's archive is kept for 30 days of the time the retention sweep measures with, the later of
 * the clock and the recorded time, and the day that is named is the day it goes (#522).
 */

import { describe, it, expect, afterAll, vi } from "vitest";
import { join } from "node:path";
import { renameSync } from "node:fs";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture, T0 } from "./helpers/scrub-restore-harness.mts";

const DAY = 86_400_000;
const AHEAD = 10 * DAY;
const KEPT = 30 * DAY;
const REPO = "example-org/repo";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

afterAll(cleanRestoreDirs);

/** A chain whose session is still live at the recorded time. */
const open = (over: Partial<ChainRecord> = {}): ChainRecord => {
	const base = chain();
	return chain({ sessions: base.sessions.map((s) => ({ ...s, expiresAt: iso(T0 + 60 * DAY) })), ...over });
};

/** The clock stands at T0 and the recorded time is 10 days ahead of it. */
const world = (over: Partial<ChainRecord> = {}, gh: Parameters<typeof restoreHarness>[1] = {}) =>
	restoreHarness({ ...scrubFixture([open(over)]), clockFloorMs: T0 + AHEAD, grants: [] }, gh);
type Harness = ReturnType<typeof restoreHarness>;

const notice = (end: number): string => `is deleted on ${iso(end + KEPT).slice(0, 10)} (UTC)`;

/** Root's command on the harness's state file, at the harness's clock. */
const root = async (h: Harness, command: string, ...rest: string[]): Promise<string> => {
	const lines: string[] = [];
	const config: any = {
		otp: { seed: "cred:otp-seed", statePath: join(h.dir, "otp-state.json") },
		scrub: {
			agents: ["repo"],
			credential: "cred:scrub-pat",
			otpSeed: "cred:scrub-seed",
			holdingRepo: "example-org/holding",
			cooldownSeconds: 0
		}
	};
	await scrubCommand(command, rest, config, {
		log: (line: string) => lines.push(line),
		error: () => {},
		now: () => h.clock.t,
		rename: renameSync,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		audit: vi.fn()
	} as any);
	return lines.join("\n");
};

/** The sweep keeps the chain up to 30 days after `end`, and takes it right after. */
const goesAfter = async (h: Harness, end: number): Promise<void> => {
	const left = async (at: number): Promise<number> => {
		h.clock.t = at;
		await h.store.prune();
		return h.readState().scrubs["scrub-1"]!.chains.length;
	};
	expect(await left(end + KEPT)).toBe(1);
	expect(await left(end + KEPT + 1)).toBe(0);
};

const finishing: Partial<ChainRecord> = {
	phase: "actions-on",
	restoreKinds: {
		teams: ["infra"],
		variables: ["ENV"],
		collaborators: ["alice"],
		webhooks: ["9@hooks.example.com"],
		custom_properties: ["team"],
		environments: ["prod"],
		merge: ["allow_squash_merge"],
		meta: ["description", "homepage", "is_template", "web_commit_signoff_required"],
		features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
		default_branch: ["main"],
		labels: [],
		milestones: []
	},
	secretAccess: {
		at: iso(T0),
		done: [
			{ kind: "actions-secret", name: "DEPLOY_TOKEN", gone: false },
			{ kind: "org-variable", name: "ORG_VAR", gone: false }
		]
	},
	onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) }
};

/** A chain whose repo is not deleted yet, so that abort is open to it. */
const beforeDelete: Partial<ChainRecord> = {
	phase: "moved-out",
	newId: null,
	delete: { attempted: null, confirmed: null },
	create: { attempted: null, confirmed: null }
};

describe("an archive's 30 days, with the recorded time ahead of the clock", () => {
	it("finish", async () => {
		const h = world(finishing);
		const out = (await h.call(actionArgs({ action: "finish" }))) as { archive?: { until: string } };
		expect(out.archive).toEqual({ until: iso(T0 + AHEAD + KEPT).slice(0, 10) });
		await goesAfter(h, T0 + AHEAD);
	});

	it("abort with nothing to bring back", async () => {
		const h = world({ ...beforeDelete, movedOut: {} });
		await h.call(actionArgs({ action: "abort" }));
		await goesAfter(h, T0 + AHEAD);
	});

	it("abort that brings the last issue back", async () => {
		const movedOut = { "node-1": { originalNumber: 1, resolution: "in-holding" as const } };
		const h = world({ ...beforeDelete, movedOut }, { identity: vi.fn(async () => ({ id: 11, fullName: REPO, private: true })) });
		await h.call(actionArgs({ action: "abort" }));
		await goesAfter(h, T0 + AHEAD);
	});

	it("root's retire, which names the day", async () => {
		const h = world({ ...beforeDelete, movedOut: {} });
		expect(await root(h, "retire", REPO)).toContain(notice(T0 + AHEAD));
		await goesAfter(h, T0 + AHEAD);
	});
});

describe("abort names the day its archive is deleted", () => {
	const named = async (h: Harness): Promise<void> => {
		const out = (await h.call(actionArgs({ action: "abort" }))) as { archive?: { until: string } };
		expect(out.archive).toEqual({ until: iso(T0 + AHEAD + KEPT).slice(0, 10) });
		await h.store.flush();
		expect(h.manual()).toContain(`the chain was aborted. The archive, if there is one, ${notice(T0 + AHEAD)}`);
	};

	it("with nothing to bring back", async () => {
		await named(world({ ...beforeDelete, movedOut: {} }));
	});

	it("when it brings the last issue back", async () => {
		const movedOut = { "node-1": { originalNumber: 1, resolution: "in-holding" as const } };
		await named(world({ ...beforeDelete, movedOut }, { identity: vi.fn(async () => ({ id: 11, fullName: REPO, private: true })) }));
	});
});

describe("an archive's 30 days after import --clock", () => {
	it("start again from the clock for an end stamped later than it, and the new day is named", async () => {
		const h = world({ ...beforeDelete, movedOut: {} });
		await root(h, "retire", REPO);
		h.clock.t = T0 + DAY;
		expect(await root(h, "import", h.statePath, "--clock")).toContain(notice(T0 + DAY));
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.abortedAt).toBe(iso(T0 + DAY));
		await goesAfter(h, T0 + DAY);
	});

	it("queue the new day on manual.md for a finished chain whose stamp moved", async () => {
		const h = world(finishing);
		await h.call(actionArgs({ action: "finish" }));
		await h.store.flush();
		expect(h.manual()).toContain(notice(T0 + AHEAD));
		h.clock.t = T0 + DAY;
		expect(await root(h, "import", h.statePath, "--clock")).toContain(notice(T0 + DAY));
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.finishedAt).toBe(iso(T0 + DAY));
		expect(h.manual()).toContain(`${REPO}: import --clock moved the day. The archive, if there is one, ${notice(T0 + DAY)}`);
		await goesAfter(h, T0 + DAY);
	});

	it("stay as they were for an end the clock has passed", async () => {
		const h = world({ ...beforeDelete, movedOut: {} });
		await root(h, "retire", REPO);
		const stamped = h.readState().scrubs["scrub-1"]!.chains[0]!.abortedAt;
		h.clock.t = T0 + AHEAD + DAY;
		expect(await root(h, "import", h.statePath, "--clock")).not.toContain("is deleted on");
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.abortedAt).toBe(stamped);
	});
});
