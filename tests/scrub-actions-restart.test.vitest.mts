/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-actions-restart.test.vitest.mts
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
 * A broker that stops while a restore switches Actions on (#482): a note is saved before the switch-on,
 * and a note no running call holds is settled by switching Actions off on the chain's own new repo.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, waive, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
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
const SETTINGS = `https://github.com/${REPO}/settings/actions`;
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const NOTE = { actions: iso(T0) };

const failWith = (status: number) => Object.assign(new Error("failed"), { status });
const failing = (status: number) =>
	vi.fn(async () => {
		throw failWith(status);
	});

/** A chain ready for `actions`: every protected environment is applied. */
const ready: Partial<ChainRecord> = {
	phase: "restored",
	onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
	restoreKinds: { environments: ["prod", "prod/var/REGION", "prod/policy/main"] }
};

const built = (over: Partial<ChainRecord> = {}, gh: Record<string, unknown> = {}) => {
	const h = restoreHarness(scrubFixture([chain({ ...ready, ...over })]), {
		setActionsPermissions: vi.fn(async () => {}),
		actionsEnabled: vi.fn(async () => true),
		ownerRepoList: vi.fn(async () => []),
		authenticatedLogin: vi.fn(async () => "scrub-login"),
		...gh
	} as Partial<ScrubGithub>);
	return Object.assign(h, { puts: () => vi.mocked(h.github.setActionsPermissions).mock.calls.map((c) => [c[0], c[1].enabled]) });
};
type Harness = ReturnType<typeof built>;
const stored = (h: Harness): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
const status = (h: Harness) => h.call({ action: "session_status" });
const restore = (h: Harness, ...kinds: string[]) => h.call(actionArgs({ action: "settings_restore", kinds }));

/** Root's commands against the harness's store. */
const rootDeps = (h: Harness, out: string[]) =>
	({
		log: (line: string) => void out.push(line),
		error: (line: string) => void out.push(line),
		now: () => h.clock.t,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		actionsEnabled: async () => false,
		audit: () => {}
	}) as never;
const rootConfig = (h: Harness) => ({ otp: { statePath: join(h.dir, "otp.json") } }) as never;

describe("the note of a switch on", () => {
	it("is saved before Actions is switched on, and gone with the saved result", async () => {
		let during: unknown;
		const h: Harness = built(
			{},
			{
				setActionsPermissions: vi.fn(async () => {
					during = stored(h).switching;
				})
			}
		);
		await restore(h, "actions");
		expect(during).toEqual(NOTE);
		expect(stored(h).switching ?? null).toBeNull();
		expect(stored(h).restoreKinds.actions).toEqual(["actions"]);
	});

	it("that can't be saved means no switch on", async () => {
		const h = built();
		const write = h.store.write.bind(h.store);
		h.store.write = (state, lines) => {
			if (state.scrubs["scrub-1"]?.chains[0]?.switching) throw new Error("the disk is full");
			write(state, lines);
		};
		await expect(restore(h, "actions")).rejects.toThrow(/disk is full/);
		expect(h.puts()).toEqual([]);
	});

	it("is not settled while the call that wrote it still runs", async () => {
		let done = () => {};
		const h = built(
			{},
			{
				setActionsPermissions: vi.fn(
					() =>
						new Promise<void>((resolve) => {
							done = resolve;
						})
				)
			}
		);
		const running = restore(h, "actions");
		await vi.waitFor(() => expect(h.puts()).toHaveLength(1));
		await h.service.settleSwitches();
		await status(h);
		expect(h.puts()).toEqual([[REPO, true]]);
		done();
		await running;
	});

	it("is kept by root's waive, so a stop after it is still caught", async () => {
		const h = built({ switching: NOTE, restoreFailures: { actions: [{ item: "actions", status: 403 }] } });
		await expect(waive([REPO, "actions", "actions", "--reason", "checked"], rootConfig(h), rootDeps(h, []))).resolves.toBe(0);
		expect(stored(h).switching).toEqual(NOTE);
	});

	it("anything but the note's shape refuses the file", () => {
		const h = built({ switching: { actions: 5 } as never });
		expect(readScrubFile(join(h.dir, "scrub-state.json")).status).toBe("corrupt");
		expect(stored(built({ switching: NOTE })).switching).toEqual(NOTE);
	});
});

describe("a note no call holds", () => {
	it("switches Actions off with the next call, whatever it is", async () => {
		const h = built({ switching: NOTE });
		await status(h);
		expect(h.puts()).toEqual([[REPO, false]]);
		expect(stored(h).switching ?? null).toBeNull();
		expect(h.manual()).toContain("Actions was switched off");
	});

	it("takes back an earlier applied `actions`", async () => {
		const h = built({ switching: NOTE, phase: "actions-on", restoreKinds: { ...ready.restoreKinds, actions: ["actions"] } });
		await status(h);
		expect(stored(h).restoreKinds.actions).toEqual([]);
		expect(stored(h).phase).toBe("restored");
	});

	it("follows the new repo by its id, never a name that leads to another", async () => {
		const h = built(
			{ switching: NOTE },
			{
				identity: vi.fn(async () => ({ id: 99, fullName: REPO })),
				ownerRepoList: vi.fn(async () => [{ id: 42, fullName: "example-org/moved" }])
			}
		);
		await status(h);
		expect(h.puts()).toEqual([["example-org/moved", false]]);
	});

	it("is dropped when the new repo is gone", async () => {
		const h = built({ switching: NOTE }, { identity: vi.fn(async () => undefined) });
		await status(h);
		expect(h.puts()).toEqual([]);
		expect(stored(h).switching ?? null).toBeNull();
	});

	it("stays when the repo can't be found for sure", async () => {
		const h = built({ switching: NOTE }, { identity: vi.fn(async () => undefined), ownerRepoList: failing(500) });
		await status(h);
		expect(h.puts()).toEqual([]);
		expect(stored(h).switching).toEqual(NOTE);
		expect(stored(h).restoreFailures.actions).toEqual([{ item: "actions:off", status: 0 }]);
	});

	it("stays when GitHub doesn't answer in time", async () => {
		const h = built({ switching: NOTE }, { identity: vi.fn(() => new Promise(() => {})) });
		Object.assign(h.service, { createTimeoutMs: 5 });
		await status(h);
		expect(stored(h).switching).toEqual(NOTE);
	});

	it("that can't be settled refuses the chain's actions, not status or closing the session", async () => {
		const h = built(
			{ switching: NOTE, waivedItems: { actions: [{ item: "actions", reason: "checked", by: "root" }] } },
			{ setActionsPermissions: failing(403) }
		);
		await expect(restore(h, "merge")).rejects.toThrow(`Actions may still be on in ${REPO}`);
		expect(stored(h).restoreFailures.actions).toEqual([{ item: "actions:off", status: 403 }]);
		expect(stored(h).waivedItems.actions).toEqual([]);
		await expect(status(h)).resolves.toBeDefined();
		await expect(h.call(actionArgs({ action: "session_close" }))).resolves.toBeDefined();
	});

	it("refuses finish too", async () => {
		const h = built({ switching: NOTE, phase: "actions-on" }, { setActionsPermissions: failing(403) });
		await expect(h.call(actionArgs({ action: "finish" }))).rejects.toThrow(`Actions may still be on in ${REPO}`);
	});

	it("is dropped once Actions reads off, though the switch off is refused", async () => {
		const h = built({ switching: NOTE }, { setActionsPermissions: failing(403), actionsEnabled: vi.fn(async () => false) });
		await status(h);
		expect(stored(h).switching ?? null).toBeNull();
	});

	it("is named by root's retire as something to switch off by hand", async () => {
		const h = built({ switching: NOTE });
		const out: string[] = [];
		await expect(scrubCommand("retire", [REPO], rootConfig(h), rootDeps(h, out))).resolves.toBe(0);
		expect(out.join("\n")).toContain(`switch it off by hand at ${SETTINGS}`);
		expect(h.manual()).toContain(`switch it off by hand at ${SETTINGS}`);
	});
});
