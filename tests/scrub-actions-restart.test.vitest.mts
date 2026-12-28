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
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrubCommand, waive, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { createScrub } from "../src/scrub/setup.ts";
import { givenUp, scrubGithub, type ScrubGithub } from "../src/scrub/github.ts";
import { restartedRecreate } from "../src/scrub/service.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import {
	T0,
	actionArgs,
	chain,
	cleanRestoreDirs,
	githubMock,
	iso,
	restoreHarness,
	scrubFixture
} from "./helpers/scrub-restore-harness.mts";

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

const failWith = (status: number) => Object.assign(new Error("failed"), { status, response: { status } });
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
	// With the empty grant list a state read from disk has: the store serves what it was last given.
	const h = restoreHarness({ ...scrubFixture([chain({ ...ready, ...over })]), grants: [] }, {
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
		// The settling steps aside, rather than being turned away by the running call.
		expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("settling a switch of Actions failed"));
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

describe("the client under a signal", () => {
	it("gives each request a signal that the caller's abort reaches", async () => {
		let sent: AbortSignal | undefined;
		const request = vi.fn(async (_route: string, params: { request?: { signal?: AbortSignal } }) => {
			sent = params.request?.signal;
			return { data: {}, status: 204, headers: {}, url: "" };
		});
		const client = scrubGithub((() => ({ request })) as never, "example-org/holding", { timeoutMs: 60_000 });
		expect(givenUp).toBeDefined();
		const gaveUp = new AbortController();
		await givenUp.run(gaveUp.signal, () => client.setActionsPermissions(REPO, { enabled: false }));
		expect(sent?.aborted).toBe(false);
		gaveUp.abort();
		expect(sent?.aborted).toBe(true);
	});
});

describe("the daemon's start", () => {
	it("settles a note that the last run left", async () => {
		const folder = mkdtempSync(join(tmpdir(), "gh-broker-switch-start-"));
		const config = {
			scrub: {
				credential: "cred:scrub-pat",
				otpSeed: "cred:scrub-seed",
				holdingRepo: "example-org/holding",
				protectedRepos: ["example-org/infra", "example-org/holding"]
			},
			otp: { seed: "cred:otp-seed", statePath: join(folder, "otp-state.json") }
		} as never;
		const secrets = {
			has: () => true,
			resolve: (ref: string) => (ref === "cred:scrub-seed" ? "A".repeat(44) : "")
		} as never;
		const statePath = join(folder, "scrub-state.json");
		writeScrubFile(statePath, scrubFixture([chain({ ...ready, switching: NOTE })]), OWNER);
		const github = githubMock({ setActionsPermissions: vi.fn(async () => {}) });
		const wiring = await createScrub(config, secrets, async (name) => (name.endsWith("holding") ? 2 : 1), {
			github,
			resolveLogin: async () => "scrub-login"
		});
		await wiring.settleIds();
		expect(vi.mocked(github.setActionsPermissions).mock.calls.map((c) => [c[0], c[1].enabled])).toEqual([[REPO, false]]);
		expect(readScrubFile(statePath).state.scrubs["scrub-1"]!.chains[0]!.switching ?? null).toBeNull();
		rmSync(folder, { recursive: true, force: true });
	});
});

describe("a call with nothing to settle", () => {
	it("doesn't wait on the settling, so calls side by side keep their order", async () => {
		const h = built();
		const settle = vi.spyOn(h.service, "settleSwitches");
		await status(h);
		expect(settle).not.toHaveBeenCalled();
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
		const said = String(h.manual());
		expect(said.includes("Actions could not be switched off")).toBe(true);
		expect(said.includes("was not found")).toBe(true);
		expect(said.includes("Actions was switched off")).toBe(false);
		expect(said.includes(SETTINGS)).toBe(true);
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

	it("sends nothing once the time limit has passed, though nothing else ran since", async () => {
		let answer: (rows: Array<{ id: number; fullName: string }>) => void = () => {};
		const list = vi.fn(async () => [{ id: 42, fullName: REPO }]);
		list.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				})
		);
		const h = built({ switching: NOTE }, { identity: vi.fn(async () => undefined), ownerRepoList: list });
		Object.assign(h.service, { createTimeoutMs: 5 });
		await status(h);
		answer([{ id: 42, fullName: REPO }]);
		await new Promise((resolve) => setImmediate(resolve));
		await new Promise((resolve) => setImmediate(resolve));
		expect(h.puts()).toEqual([]);
		expect(stored(h).switching).toEqual(NOTE);
	});

	it("sends nothing late after a later settling switched off", async () => {
		let answer: (rows: Array<{ id: number; fullName: string }>) => void = () => {};
		const list = vi.fn(async () => [{ id: 42, fullName: REPO }]);
		list.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				})
		);
		const h = built({ switching: NOTE }, { identity: vi.fn(async () => undefined), ownerRepoList: list });
		Object.assign(h.service, { createTimeoutMs: 5 });
		await status(h);
		Object.assign(h.service, { createTimeoutMs: 10_000 });
		await status(h);
		expect(h.puts()).toEqual([[REPO, false]]);
		answer([{ id: 42, fullName: REPO }]);
		await new Promise((resolve) => setImmediate(resolve));
		await new Promise((resolve) => setImmediate(resolve));
		expect(h.puts()).toEqual([[REPO, false]]);
	});

	it("aborts the requests it stopped waiting for", async () => {
		let under: AbortSignal | undefined;
		const identity = vi.fn(() => {
			under = givenUp.getStore();
			return new Promise<never>(() => {});
		});
		const h = built({ switching: NOTE }, { identity });
		Object.assign(h.service, { createTimeoutMs: 5 });
		await status(h);
		expect(under?.aborted).toBe(true);
	});

	it("is not switched off once the note it read is no longer there", async () => {
		const h: Harness = built(
			{ switching: NOTE },
			{
				identity: vi.fn(async () => {
					const state = h.readState();
					state.scrubs["scrub-1"]!.chains[0]!.switching = { actions: iso(T0 + 1000) };
					h.store.write(state);
					return { id: 42, fullName: REPO };
				})
			}
		);
		await status(h);
		expect(h.puts()).toEqual([]);
		expect(stored(h).switching).toEqual({ actions: iso(T0 + 1000) });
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
		await expect(scrubCommand("retire", [REPO, "--strand", "0"], rootConfig(h), rootDeps(h, out))).resolves.toBe(0);
		expect(out.join("\n")).toContain(`switch it off by hand at ${SETTINGS}`);
		expect(h.manual()).toContain(`switch it off by hand at ${SETTINGS}`);
	});
});

describe("a recreated repo that is started over", () => {
	it("carries no note of a switch on, which was about the repo that is gone", () => {
		expect(restartedRecreate(chain({ switching: NOTE })).switching ?? null).toBeNull();
	});
});
