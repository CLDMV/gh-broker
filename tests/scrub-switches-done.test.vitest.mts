/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-switches-done.test.vitest.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The settings GitHub shows to no program, after the opening: at the delete, put back by hand and ticked off. */

import { afterAll, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { scrubCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { mark } from "../src/lock.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { keptOwners, resolveSwitches, switchClash, switchLines } from "../src/scrub/switches.ts";
import type { ScrubState } from "../src/scrub/types.ts";
import { takeWords } from "../src/scrub/words-store.ts";
import { chain as restoreChain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
import { T0, chainFixture, cleanHarnessDirs, harness, iso } from "./scrub-batch-harness.mts";

afterAll(() => {
	cleanHarnessDirs();
	cleanRestoreDirs();
});

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const REPO = "example-org/repo";
const PAGE = "https://github.com/example-org/repo/settings";
const HIDDEN = "the value holds a listed name, so it isn't shown here; it stands in the approval it was given in";
const UNREAD = "the word list can't be read, so the value isn't shown here; it stands in the approval it was given in";
const ARGS = { session: "sess-1", scrubToken: "tok-1" };

const SWITCHED = {
	used: { lfs: { value: "release archives need them" }, pushes: { value: "5 at most" } },
	here: [],
	unsure: ["reviews"],
	unused: { closing: iso(T0) }
};
/** The chain once its new repo is there. */
const remade = (over: Record<string, unknown> = {}): Record<string, unknown> =>
	chainFixture({
		phase: "created",
		newId: 42,
		delete: { attempted: iso(T0), confirmed: iso(T0) },
		create: { attempted: iso(T0), confirmed: iso(T0) },
		movedOut: {},
		switches: SWITCHED,
		...over
	});

const LFS = '  [ ] LFS files in downloads (lfs): "release archives need them"';
const PUSHES = '  [ ] Limit on refs per push (pushes): "5 at most"';
const LIST = [
	"PUT BACK BY HAND in example-org/repo: 2 of 2 still open. The broker can't check this; a tick only records that somebody said so.",
	"Different from a new repo here, to be put back by hand at the end:",
	LFS,
	`      ${PAGE} (Archives)`,
	PUSHES,
	`      ${PAGE} (General, Pushes)`,
	"Not sure, so look at these:",
	`  Who may approve pull requests: ${PAGE} (menu: Moderation options, Code review limits)`,
	`You weren't asked about these. If one was changed, the change is lost: Wiki editing for collaborators only, Archive Program, Codespaces prebuilds, Reported content, The repo's own Dependabot rules, Automatic dependency submission — ${PAGE}`
];

type World = ReturnType<typeof harness>;
const chainOf = (h: { readState: () => ScrubState }, at = 0) => h.readState().scrubs["scrub-1"]!.chains[at]!;
const listOf = async (h: World): Promise<string[] | undefined> =>
	((await h.call({ action: "session_status" })) as { chains: Array<{ putBack?: string[] }> }).chains[0]!.putBack;
const tick = (h: World, name: string, more: Record<string, unknown> = {}) =>
	h.call({ action: "switch_done", repo: REPO, name, scrubToken: "tok-1", ...more });
const manual = async (h: World): Promise<string> => {
	await h.store.flush();
	const file = join(dirname(h.statePath), "manual.md");
	return existsSync(file) ? readFileSync(file, "utf8") : "";
};

/** A root command on a harness's store. */
function root(h: World, args: string[], command = "switch-done"): { done: Promise<number>; lines: string[] } {
	const lines: string[] = [];
	const deps = {
		log: (line: string) => void lines.push(line),
		error: (line: string) => void lines.push(line),
		now: () => h.clock.t,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		audit: () => {}
	};
	const config = { otp: { statePath: join(dirname(h.statePath), "otp-state.json") } };
	return { done: scrubCommand(command, args, config, deps as unknown as ScrubDeps), lines };
}

/** The chain given a saved word list. */
function listed(h: World, word: string): void {
	takeWords(h.store, h.readState(), "scrub-1", chainOf(h), { words: [word] }, { now: T0, cooldownUntilMs: 0 });
}

/** A chain whose delete is confirmed, on a GitHub that takes the create. */
function toCreate(): World {
	const sessions = [
		{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: { create: 3, settings: 9 }, remaining: { create: 3, settings: 9 } }
	];
	const h = harness({
		chains: [
			chainFixture({
				phase: "deleted",
				delete: { attempted: iso(T0), confirmed: iso(T0) },
				movedOut: {},
				sessions,
				switches: SWITCHED
			})
		]
	});
	vi.mocked(h.github.identity).mockResolvedValue(undefined);
	Object.assign(h.github, {
		repoCreate: vi.fn(async () => ({ id: 42, fullName: REPO })),
		repoFacts: vi.fn(async () => ({
			id: 42,
			fullName: REPO,
			private: true,
			createdAt: iso(T0 + 5_000),
			hasDiscussions: false,
			description: `repo-scrub create ${REPO} ${chainOf(h).create.attempts?.at(-1)?.nonce}`
		})),
		setRepoMeta: vi.fn(async () => {}),
		setActionsPermissions: vi.fn(async () => undefined),
		setRepoFeatures: vi.fn(async () => undefined)
	});
	return h;
}
const create = (h: World) => h.call({ action: "repo_create", scrubToken: "tok-1" });

/** A chain that has nothing left to do but finish. */
function toFinish() {
	const at = iso(T0);
	const h = restoreHarness(
		scrubFixture([
			restoreChain({
				phase: "actions-on",
				snapshot: { ...restoreChain().snapshot!, kinds: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } },
				secretAccess: { at, done: [] },
				onboarding: { workflow: "org-onboarding.yml", repo: "example-org/tools", runId: 5, bound: true, dispatchedAt: at },
				switches: SWITCHED
			})
		])
	);
	return h;
}
type Finished = ReturnType<typeof toFinish>;
const finishedList = async (h: Finished): Promise<string[] | undefined> => {
	await h.call({ action: "finish" });
	return ((await h.call({ action: "session_status" })) as { chains: Array<{ putBack?: string[] }> }).chains[0]!.putBack;
};
const listWord = (h: Finished, word: string): void => {
	takeWords(
		h.store,
		h.readState(),
		"scrub-1",
		h.readState().scrubs["scrub-1"]!.chains[0]!,
		{ words: [word] },
		{ now: T0, cooldownUntilMs: 0 }
	);
};

describe("the put-back list", () => {
	it("stands in session_status once the new repo is there", async () => {
		const h = harness({ chains: [remade()] });
		expect(await listOf(h)).toEqual(LIST);
	});

	it("is not there before the new repo is, while finished chains keep it", async () => {
		const before = harness({ chains: [chainFixture({ switches: SWITCHED })] });
		expect(await listOf(before)).toBeUndefined();
		const over = harness({ chains: [remade({ phase: "finished", finishedAt: iso(T0) })] });
		expect(await listOf(over)).toEqual(LIST);
	});

	it("says for a chain from before the question that nothing was asked", async () => {
		const h = harness({ chains: [remade({ switches: undefined })] });
		const lines = await listOf(h);
		expect(lines?.[0]).toBe("SETTINGS GITHUB SHOWS TO NO PROGRAM, in example-org/repo:");
		expect(lines?.[1]).toContain("You weren't asked about these.");
		expect(lines).toHaveLength(2);
	});

	it("leaves out a value that holds a listed name", async () => {
		const h = harness({ chains: [remade()] });
		listed(h, "archives");
		const lines = await listOf(h);
		expect(lines).toContain(`  [ ] LFS files in downloads (lfs): ${HIDDEN}`);
		expect(lines).toContain(PUSHES);
		expect(JSON.stringify(lines)).not.toContain("release archives");
	});

	it("goes into manual.md when the repo is created", async () => {
		const h = toCreate();
		await create(h);
		const text = await manual(h);
		expect(text).toContain(`scrub-1 ${REPO}: ${LFS}\n`);
		expect(text).toContain(`${PAGE} (General, Pushes)`);
	});

	it("goes into manual.md without a listed value", async () => {
		const h = toCreate();
		listed(h, "archives");
		await create(h);
		const text = await manual(h);
		expect(text).toContain(`scrub-1 ${REPO}:   [ ] LFS files in downloads (lfs): ${HIDDEN}\n`);
		expect(text).not.toContain("release archives");
	});

	it("goes into manual.md once when the create is called again", async () => {
		const h = toCreate();
		vi.mocked(h.github.setRepoMeta).mockRejectedValueOnce(new Error("no answer"));
		await expect(create(h)).rejects.toThrow("no answer");
		vi.mocked(h.github.identity).mockResolvedValue({ id: 42, fullName: REPO, private: true } as never);
		await create(h);
		expect((await manual(h)).split(LFS)).toHaveLength(2);
	});

	it("keeps a value out of the journal when its line can't be saved", async () => {
		const h = toCreate();
		const store = h.store as unknown as { writeState: (...args: unknown[]) => void };
		const real = store.writeState.bind(h.store);
		const spy = vi.spyOn(store, "writeState").mockImplementation((...args) => {
			if ((args[1] as Array<{ value?: string }>).some((entry) => entry.value)) throw new Error("disk full");
			real(...args);
		});
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(create(h)).rejects.toThrow("disk full");
		const journal = log.mock.calls.map((call) => String(call[0])).join("\n");
		spy.mockRestore();
		log.mockRestore();
		expect(journal).toContain("LFS files in downloads (lfs): (value not logged)");
		expect(journal).not.toContain("release archives");
	});

	it("stands in finish's result, and can be ticked afterwards", async () => {
		const h = toFinish();
		const out = (await h.call({ action: "finish" })) as { putBack?: string[] };
		expect(out.putBack).toContain(LFS);
		expect(Object.keys(out).slice(0, 2)).toEqual(["putBack", "settings"]);
		await expect(h.call({ action: "switch_done", repo: REPO, name: "lfs" })).resolves.toEqual({
			text: "Ticked lfs in example-org/repo (scrub scrub-1). Still open: pushes."
		});
	});

	it("still leaves out only the listed value once finish removed the list", async () => {
		const h = toFinish();
		listWord(h, "archives");
		const lines = await finishedList(h);
		expect(readdirSync(join(h.dir, "words"))).toEqual([]);
		expect(lines).toContain(`  [ ] LFS files in downloads (lfs): ${HIDDEN}`);
		expect(lines).toContain(PUSHES);
	});

	it("hides every value when the list was gone before finish", async () => {
		const h = toFinish();
		listWord(h, "archives");
		rmSync(join(h.dir, "words"), { recursive: true });
		const lines = await finishedList(h);
		expect(lines).toContain(`  [ ] LFS files in downloads (lfs): ${UNREAD}`);
		expect(lines).toContain(`  [ ] Limit on refs per push (pushes): ${UNREAD}`);
	});

	it("still leaves out only the listed value after root retired the chain", async () => {
		const h = harness({ chains: [remade()] });
		listed(h, "archives");
		await expect(root(h, [REPO, "--strand", "0"], "retire").done).resolves.toBe(0);
		rmSync(join(dirname(h.statePath), "words"), { recursive: true, force: true });
		const lines = await listOf(h);
		expect(lines).toContain(`  [ ] LFS files in downloads (lfs): ${HIDDEN}`);
		expect(lines).toContain(PUSHES);
	});
});

describe("ticking one off", () => {
	it("by the agent is saved, listed in manual.md and shown", async () => {
		const h = harness({ chains: [remade()] });
		await expect(tick(h, "lfs")).resolves.toEqual({ text: "Ticked lfs in example-org/repo (scrub scrub-1). Still open: pushes." });
		expect(chainOf(h).switches!.used.lfs).toEqual({
			value: "release archives need them",
			done: { at: iso(T0), by: "agent" }
		});
		expect(await listOf(h)).toContain(
			'  [x] LFS files in downloads (lfs): "release archives need them", ticked on Dec 1, 2026 by the agent'
		);
		expect(await manual(h)).toContain('the setting "lfs" was ticked off by the agent');
		await expect(tick(h, "pushes")).resolves.toEqual({ text: "Ticked pushes in example-org/repo (scrub scrub-1). Nothing is left open." });
	});

	it("by root differs only in who", async () => {
		const h = harness({ chains: [remade()] });
		const { done, lines } = root(h, [REPO, "lfs"]);
		await expect(done).resolves.toBe(0);
		expect(lines).toEqual(["Ticked lfs in example-org/repo (scrub scrub-1). Still open: pushes."]);
		expect(chainOf(h).switches!.used.lfs!).toEqual({ value: "release archives need them", done: { at: iso(T0), by: "root" } });
		expect(await listOf(h)).toContain('  [x] LFS files in downloads (lfs): "release archives need them", ticked on Dec 1, 2026 by root');
	});

	it.each([
		["a name that isn't open", "wiki", {}, '"wiki" isn\'t open in example-org/repo. Open there: lfs, pushes.'],
		["a name there is none of", "nothing", {}, "That name isn't open in example-org/repo. Open there: lfs, pushes."],
		["another key", "lfs", { scrubToken: "tok-2" }, "No scrub of yours has a chain for example-org/repo."]
	])("is refused for %s", async (_what, name, more, message) => {
		const h = harness({ chains: [remade()] });
		await expect(tick(h, name, more)).rejects.toMatchObject({ message });
		expect(chainOf(h).switches).toEqual(SWITCHED);
	});

	it("is refused before the new repo is there", async () => {
		const h = harness({ chains: [chainFixture({ switches: SWITCHED })] });
		await expect(tick(h, "lfs")).rejects.toMatchObject({
			message: "example-org/repo isn't created yet, so there is nothing to tick off."
		});
		await expect(root(h, ["example-org/other", "lfs"]).done).rejects.toThrow("No chain for example-org/other.");
	});

	it("takes the newest chain that has a new repo", async () => {
		const over = (openedAt: number) => ({
			phase: "finished",
			finishedAt: iso(openedAt),
			sessions: [{ openedAt: iso(openedAt), expiresAt: iso(openedAt), declared: {}, remaining: {} }]
		});
		const h = harness({ chains: [remade({ ...over(T0), nonce: "nonce-0" }), remade(over(T0 + 1000)), chainFixture()] });
		await expect(tick(h, "lfs")).resolves.toMatchObject({ text: expect.stringContaining("Ticked lfs") });
		expect(chainOf(h, 0).switches!.used.lfs!.done).toBeUndefined();
		expect(chainOf(h, 1).switches!.used.lfs!.done).toBeDefined();
	});

	it("is refused from root while a call runs", async () => {
		const h = harness({ chains: [remade()] });
		const done = mark(join(dirname(h.statePath), "running"), "one");
		await expect(root(h, [REPO, "lfs"]).done).rejects.toThrow(/call of the broker is running/);
		done();
		expect(chainOf(h).switches).toEqual(SWITCHED);
	});

	it("goes to the agent's own chain, and from root to the newest", async () => {
		const h = harness({ chains: [remade()], secondScrub: true });
		const state = h.readState();
		const other = state.scrubs["scrub-2"]!;
		const newer = { ...other.chains[0]!, sessions: [{ ...other.chains[0]!.sessions[0]!, openedAt: iso(T0 + 1000) }] };
		h.store.write({ ...state, scrubs: { ...state.scrubs, "scrub-2": { ...other, chains: [newer] } } });
		await expect(tick(h, "lfs")).resolves.toEqual({ text: "Ticked lfs in example-org/repo (scrub scrub-1). Still open: pushes." });
		await expect(root(h, [REPO, "pushes"]).done).resolves.toBe(0);
		const theirs = h.readState().scrubs["scrub-2"]!.chains[0]!.switches!.used;
		expect([theirs.lfs!.done, theirs.pushes!.done?.by]).toEqual([undefined, "root"]);
		expect(chainOf(h).switches!.used.pushes!.done).toBeUndefined();
	});
});

/** A chain ready for its delete, whose owner GitHub names. */
function doomed(): World {
	const h = harness({ chains: [chainFixture({ switches: SWITCHED })] });
	vi.mocked(h.github.identity).mockImplementation(async (name: string) =>
		name === REPO ? ({ id: 11, fullName: name, ownerId: 5 } as never) : undefined
	);
	return h;
}
const reserveDelete = async (h: World, switches?: unknown): Promise<{ summary: string[] }> =>
	(await h.call({
		action: "reserve",
		kind: "delete",
		owner: "example-org",
		repo: "repo",
		...ARGS,
		...(switches ? { switches } : {})
	})) as { summary: string[] };

describe("the delete", () => {
	it("says again what is different here and what nobody asked", async () => {
		const { summary } = await reserveDelete(doomed());
		expect(summary).toContain('  LFS files in downloads: "release archives need them"');
		expect(summary.filter((line) => line.startsWith("You weren't asked about these."))).toHaveLength(1);
	});

	it("takes new answers, says what they change, and saves them with the send", async () => {
		const h = doomed();
		const { summary } = await reserveDelete(h, { unused: ["lfs"], here: ["pushes"], used: { wiki: "everybody edits" } });
		expect(summary).toContain('LFS files in downloads: changed from "release archives need them" to no, in no repo of example-org');
		expect(summary).toContain('Limit on refs per push: changed from "5 at most" to not here');
		expect(summary).toContain('  Wiki editing for collaborators only: "everybody edits"');
		expect(chainOf(h).switches).toEqual(SWITCHED);
		await h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		expect(chainOf(h).switches).toMatchObject({ used: { wiki: { value: "everybody edits" } }, here: ["pushes"], unsure: ["reviews"] });
		expect(Object.keys(chainOf(h).switches!.unused).sort()).toEqual(["closing", "lfs"]);
		expect(Object.keys(h.readState().switches!["5"]!)).toEqual(["lfs"]);
	});

	it("keeps new answers when the last read refuses after the code", async () => {
		const h = doomed();
		vi.mocked(h.github.allIssues).mockImplementation(async () => ({
			count: h.readState().reservation?.spentAt ? 1 : 0,
			lowest: undefined
		}));
		await reserveDelete(h, { unused: ["lfs"], used: { wiki: "everybody edits" } });
		const reservationId = h.readState().reservation!.id;
		await expect(h.call({ action: "repo_delete", reservationId, otp: "123456", ...ARGS })).rejects.toThrow("gained issue");
		expect(Object.keys(chainOf(h).switches!.used).sort()).toEqual(["pushes", "wiki"]);
		expect(Object.keys(h.readState().switches!["5"]!)).toEqual(["lfs"]);
		h.clock.t += 600_000;
		const { summary } = await reserveDelete(h);
		expect(summary).toContain('  Wiki editing for collaborators only: "everybody edits"');
		expect(summary.join("\n")).not.toContain("release archives");
	});

	it("keeps a batch item's new answers when its draw drops it", async () => {
		const h = doomed();
		const items = [{ owner: "example-org", repo: "repo", switches: { unused: ["lfs"], used: { wiki: "everybody edits" } } }];
		await h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items, ...ARGS });
		await h.call({ action: "batch_approve", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		// The draw's own look finds none; the last read before the send does.
		vi.mocked(h.github.allIssues).mockResolvedValue({ count: 1, lowest: undefined }).mockResolvedValueOnce({ count: 0, lowest: undefined });
		const { grantId } = h.readState().grants[0]!;
		h.clock.t += 600_000;
		await expect(h.call({ action: "batch_draw", grantId, owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow("gained issue");
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(Object.keys(chainOf(h).switches!.used).sort()).toEqual(["pushes", "wiki"]);
		expect(Object.keys(h.readState().switches!["5"]!)).toEqual(["lfs"]);
	});

	it("sends no delete when the answers can't be saved after the code", async () => {
		const h = doomed();
		await reserveDelete(h, { unused: ["lfs"] });
		const store = h.store as unknown as { writeState: (...args: unknown[]) => void };
		const real = store.writeState.bind(h.store);
		const spy = vi.spyOn(store, "writeState").mockImplementation((...args) => {
			if (h.gate.authorizeOnce.mock.calls.length > 0) throw new Error("disk full");
			real(...args);
		});
		const reservationId = h.readState().reservation!.id;
		await expect(h.call({ action: "repo_delete", reservationId, otp: "123456", ...ARGS })).rejects.toThrow(
			"The code was used; nothing was deleted."
		);
		spy.mockRestore();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("marks a value that holds a listed name, and shows it", async () => {
		const h = doomed();
		listed(h, "archives");
		const { summary } = await reserveDelete(h);
		expect(summary).toContain('  LFS files in downloads: "release archives need them" (holds a listed name)');
	});

	it("takes them per item in a batch, and the draw saves them", async () => {
		const h = doomed();
		const items = [{ owner: "example-org", repo: "repo", switches: { used: { wiki: "everybody edits" } } }];
		const { summary } = (await h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items, ...ARGS })) as {
			summary: string[];
		};
		expect(summary).toContain('  Wiki editing for collaborators only: "everybody edits"');
		await h.call({ action: "batch_approve", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		const { grantId } = h.readState().grants[0]!;
		h.clock.t += 60_000;
		await h.call({ action: "batch_draw", grantId, owner: "example-org", repo: "repo", ...ARGS });
		expect(Object.keys(chainOf(h).switches!.used).sort()).toEqual(["lfs", "pushes", "wiki"]);
	});
});

describe("a batch of a private and a public repo", () => {
	it("doesn't list what only a public repo has as unsaid for the private one", async () => {
		const h = harness({ chains: [] });
		vi.mocked(h.github.identity).mockImplementation(
			async (name: string) => ({ id: name === REPO ? 11 : 12, fullName: name, ownerId: 5, private: name === REPO }) as never
		);
		const items = [
			{ owner: "example-org", repo: "repo" },
			{ owner: "example-org", repo: "clean" }
		];
		const { summary } = (await h.call({ action: "reserve", kind: "batch", step: "open", scrubId: "scrub-1", items, ...ARGS })) as {
			summary: string[];
		};
		expect(summary.filter((line) => line.startsWith("- Only on the website") && line.includes("Archive Program"))).toEqual([]);
	});
});

describe("an answer the chain held", () => {
	const identity = { ownerId: 5 };
	const said = { "5": { lfs: { at: iso(T0), version: 1 } } };
	const had = { used: {}, here: [], unsure: ["lfs"], unused: {} };

	it("doesn't end a newer one of the owner", () => {
		const [about] = resolveSwitches(said, [{ repo: REPO, given: {}, identity, had }], T0);
		expect(about!.answers.given).toEqual([]);
		expect(keptOwners(said, [about!.answers], iso(T0))).toEqual(said);
	});

	it("clashes with an answer that says no repo uses it", () => {
		const about = resolveSwitches(
			{},
			[
				{ repo: "example-org/clean", given: { unused: ["lfs"] }, identity },
				{ repo: REPO, given: {}, identity, had }
			],
			T0
		);
		expect(switchClash(about)).toBe(
			'lfs is not sure in example-org/repo, and "unused" at example-org/clean says no repo of example-org uses it. Change one of the two answers.'
		);
	});

	it("says only of this repo what the owner no longer says of them all", () => {
		const before = { used: {}, here: [], unsure: [], unused: { lfs: iso(T0) } };
		const said = switchLines(resolveSwitches({}, [{ repo: REPO, given: {}, identity, had: before }], T0));
		expect(said.every).toEqual([]);
		expect(said.under[0]).toContain("As in a new repo, here: LFS files in downloads");
	});
});
