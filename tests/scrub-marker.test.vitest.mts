/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-marker.test.vitest.mts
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
 * One place keeps SCRUB-LOCK.json in line with the state file (#384, step 2). The marker
 * on GitHub is an in-memory file that answers like GitHub does (a sha from its version, 409
 * for a stale sha, 422 for a create over a file, 404 for a delete of nothing).
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { answerWith, noAnswer, realError } from "./scrub-real-errors.mjs";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lockClearCommand, scrubCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
import type { HoldingMarker } from "../src/core/verbs/scrub/holding-lock.ts";
import { harness as batchHarness, cleanHarnessDirs, chainFixture, T0, iso } from "./scrub-batch-harness.mjs";

const ROOT = join(process.cwd(), "tmp", `scrub-marker-tests-${process.pid}`);
mkdirSync(ROOT, { recursive: true });
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

let logged: string[] = [];
beforeEach(() => {
	logged = [];
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation((line: unknown) => {
		logged.push(String(line));
	});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
	cleanHarnessDirs();
});

const MARKER_TICK_MS = 60_000;
const MARKER_CHECK_MS = 15 * 60_000;

/** The marker keeper of a service; before it exists every call is a no-op, so the rows fail on what they assert. */
const NOOP = { status: () => undefined, tick: async () => {}, sync: async (_: { wait?: boolean } = {}) => {}, idle: async () => {} };
const keeper = (owner: { markers?: unknown } | object): typeof NOOP =>
	((owner as { markers?: typeof NOOP }).markers ?? NOOP) as typeof NOOP;

const failure = (status: number): Error => Object.assign(new Error(`HTTP ${status}`), { status });

/** What a planned call does: run `before`, then fail (`error`) or land and then fail (`landed`). */
interface Plan {
	before?: () => void | Promise<void>;
	after?: () => void | Promise<void>;
	error?: Error;
	landed?: boolean;
}

/** SCRUB-LOCK.json on the holding repo, as GitHub answers for it. */
function fakeMarker(initial?: HoldingMarker) {
	let file: { content: HoldingMarker; version: number } | undefined = initial ? { content: initial, version: 1 } : undefined;
	let version = 1;
	const puts: Array<{ content: HoldingMarker; sha: string | undefined }> = [];
	const deletes: string[] = [];
	const reads = { count: 0 };
	const plans = { read: [] as Array<Plan>, put: [] as Plan[], del: [] as Plan[] };
	const sha = (): string => `v${file!.version}`;
	const api = {
		puts,
		deletes,
		reads,
		plans,
		get content(): HoldingMarker | undefined {
			return file?.content;
		},
		get sha(): string | undefined {
			return file ? sha() : undefined;
		},
		/** Someone else's write: the file changes under whoever read it. */
		set(content: HoldingMarker | undefined): void {
			file = content ? { content, version: ++version } : undefined;
		},
		read: async () => {
			reads.count++;
			const plan = plans.read.shift();
			await plan?.before?.();
			if (plan?.error) throw plan.error;
			return file ? { sha: sha(), content: structuredClone(file.content) } : undefined;
		},
		put: async (content: HoldingMarker, given?: string) => {
			puts.push({ content: structuredClone(content), sha: given });
			const plan = plans.put.shift();
			await plan?.before?.();
			if (plan?.error && !plan.landed) throw plan.error;
			if (file && given === undefined) throw failure(422);
			if (file && given !== sha()) throw failure(409);
			if (!file && given !== undefined) throw failure(422);
			file = { content: structuredClone(content), version: ++version };
			await plan?.after?.();
			if (plan?.error) throw plan.error;
		},
		del: async (given: string) => {
			deletes.push(given);
			const plan = plans.del.shift();
			await plan?.before?.();
			if (plan?.error && !plan.landed) throw plan.error;
			if (!file) throw failure(404);
			if (given !== sha()) throw failure(409);
			file = undefined;
			if (plan?.error) throw plan.error;
		}
	};
	return api;
}
type FakeMarker = ReturnType<typeof fakeMarker>;

const chainOf = (name: string, id: number, phase: ChainRecord["phase"], over: Record<string, unknown> = {}): Record<string, unknown> =>
	chainFixture({ oldName: `example-org/${name}`, oldId: id, phase, ...over });

const SNAPSHOT_ONE_LABEL = {
	takenAt: iso(T0),
	kinds: { labels: [{ name: "bug" }] },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
};

/** A broker over the batch harness's service, its marker calls going to `gh`. */
function rig(chains: Array<Record<string, unknown>>, gh: FakeMarker, over: { secondScrub?: boolean } = {}) {
	const h = batchHarness({ chains, ...over });
	vi.mocked(h.github.holdingMarker).mockImplementation(gh.read);
	vi.mocked(h.github.writeHoldingMarker).mockImplementation(gh.put);
	vi.mocked(h.github.deleteHoldingMarker).mockImplementation(gh.del);
	return h;
}
type Rig = ReturnType<typeof rig>;

/** What the state's lock asks the marker to say for `chains`. */
const marker = (chains: Array<{ repo: string; phase: string; id?: number }>, over: Partial<HoldingMarker> = {}): HoldingMarker => ({
	scrubId: "scrub-1",
	tokenHash: hashToken("tok-1"),
	acquiredAt: iso(T0),
	chains,
	...over
});
const entry = (name: string, phase: string, id: number) => ({ repo: `example-org/${name}`, phase, id });

/** Writes as the broker would: through the store, from its current state. */
function update(h: Rig, fn: (state: ScrubState) => ScrubState): void {
	const read = h.store.read();
	if (!read.ok) throw new Error("the state is unreadable");
	h.store.write(fn(read.state));
}
const withScrub1 = (h: Rig, fn: (s: ScrubState["scrubs"][string]) => ScrubState["scrubs"][string]): void =>
	update(h, (state) => ({ ...state, scrubs: { ...state.scrubs, "scrub-1": fn(state.scrubs["scrub-1"]!) } }));

const sync = (h: Rig): Promise<void> => keeper(h.service).sync({ wait: true });

/** Root commands against the harness's state file, with the marker deps going to `gh`. */
function root(h: Rig, gh: FakeMarker) {
	const logs: string[] = [];
	const errs: string[] = [];
	const deps = {
		log: (line: string) => logs.push(line),
		error: (line: string) => errs.push(line),
		now: () => h.clock.t,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, s: ScrubState, expected: string) => writeScrubFile(path, s, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		readArchive: () => {
			throw new Error("not used");
		},
		holdingIssueCount: async () => 0,
		holdingMarkerRead: gh.read,
		holdingMarkerWrite: gh.put,
		holdingMarkerDelete: gh.del,
		audit: () => {},
		identity: async () => undefined
	};
	const config = { otp: { statePath: join(h.statePath, "..", "otp-state.json") } } as never;
	const run = (command: string, args: string[], over: Partial<typeof deps> = {}) =>
		scrubCommand(command, args, config, { ...deps, ...over } as unknown as ScrubDeps);
	return { logs, errs, run, deps, config };
}

describe("recovery: the marker says the same as the state, phase by phase (#384)", () => {
	const PHASES = [
		"open",
		"snapshotted",
		"moved-out",
		"deleted",
		"created",
		"walked",
		"restored",
		"actions-on",
		"finished",
		"aborted"
	] as const;
	const letters = "abcdefghij";
	const tenChains = () => PHASES.map((phase, i) => chainOf(letters[i]!, 101 + i, phase));

	it("7: with the state file gone, each repo's name, old id and phase are in the marker", async () => {
		const gh = fakeMarker();
		const h = rig(tenChains(), gh);
		await sync(h);
		expect(gh.puts).toHaveLength(1);
		rmSync(h.statePath);
		expect(existsSync(h.statePath)).toBe(false);
		expect(gh.content?.chains).toEqual(PHASES.map((phase, i) => entry(letters[i]!, phase, 101 + i)));
		expect(gh.content?.tokenHash).toBe(hashToken("tok-1"));
		expect(gh.content?.scrubId).toBe("scrub-1");
	});

	it("7: restored after a root waive, restored after a second root waive, aborted after a root retire", async () => {
		const gh = fakeMarker();
		const walked = (name: string, id: number, status: number) =>
			chainOf(name, id, "walked", {
				agent: name,
				snapshot: SNAPSHOT_ONE_LABEL,
				restoreFailures: { labels: [{ item: "bug", status }] }
			});
		const h = rig([walked("w", 1, 403), walked("x", 2, 404), chainOf("y", 3, "moved-out")], gh);
		await sync(h);
		expect(gh.content?.chains!.map((c) => c.phase)).toEqual(["walked", "walked", "moved-out"]);
		const r = root(h, gh);
		await expect(r.run("waive", ["example-org/w", "labels", "bug", "--reason", "a permission wall"])).resolves.toBe(0);
		await sync(h);
		expect(gh.content?.chains!.map((c) => c.phase)).toEqual(["restored", "walked", "moved-out"]);
		await expect(
			h.call(
				{ action: "restore_waive", kind: "labels", item: "bug", reason: "the label is gone", scrubToken: "tok-1" },
				{ user: "x", connection: "c1a2b3c4d5e6f7a8" }
			)
		).resolves.toBeTruthy();
		await sync(h);
		const afterWaive = h.readState().scrubs["scrub-1"]!.chains.map((c) => c.phase);
		expect(gh.content?.chains!.map((c) => c.phase)).toEqual(afterWaive);
		expect(afterWaive).toEqual(["restored", "restored", "moved-out"]);
		await expect(r.run("retire", ["example-org/y", "--strand", "1"])).resolves.toBe(0);
		await sync(h);
		expect(gh.content?.chains!.map((c) => c.phase)).toEqual(["restored", "restored", "aborted"]);
	});

	it("8: the same token opens again after the state is lost, also when the old marker's time is ahead of the clock; another token is refused", async () => {
		const ahead = iso(T0 + 3_600_000);
		const gh = fakeMarker(marker([entry("old", "moved-out", 5)], { user: "someone", acquiredAt: ahead }));
		const h = rig([], gh);
		rmSync(h.statePath);
		await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			scrubId: "scrub-1",
			budgets: { transfersOut: 10 },
			session: "sess-1",
			scrubToken: "tok-1"
		});
		const reservationId = h.readState().reservation!.id;
		await h.call({ action: "session_open", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" });
		expect(h.readState().scrubs["scrub-1"]!.holdingLock!.acquiredAt).toBe(ahead);
		await keeper(h.service).idle();
		expect(gh.content?.acquiredAt).toBe(ahead);
		expect(gh.content?.chains).toEqual([entry("repo", "snapshotted", 11)]);
		expect(keeper(h.service).status()).toBeUndefined();

		const other = fakeMarker(marker([], { scrubId: "elsewhere", tokenHash: hashToken("another") }));
		const h2 = rig([], other);
		await h2.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			scrubId: "scrub-1",
			budgets: { transfersOut: 10 },
			session: "sess-1",
			scrubToken: "tok-1"
		});
		const id2 = h2.readState().reservation!.id;
		update(h2, (s) => ({ ...s, scrubs: { "scrub-1": { ...s.scrubs["scrub-1"]!, holdingLock: null } } }));
		await expect(
			h2.call({ action: "session_open", reservationId: id2, otp: "123456", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/another scrub \(elsewhere\) holds the holding lock/);
	});
});

describe("found against wanted (#384)", () => {
	const chains = () => [chainOf("a", 11, "moved-out"), chainOf("b", 12, "snapshotted")];
	const wanted = (): HoldingMarker => marker([entry("a", "moved-out", 11), entry("b", "snapshotted", 12)]);

	it("9: absent: one create without a sha", async () => {
		const gh = fakeMarker();
		const h = rig(chains(), gh);
		await sync(h);
		expect(gh.puts).toEqual([{ content: wanted(), sha: undefined }]);
		expect(keeper(h.service).status()).toBeUndefined();
	});

	it("9: ours with the same content, in another key order or with a user only the marker has: no write", async () => {
		const swapped: HoldingMarker = {
			chains: wanted().chains,
			acquiredAt: iso(T0),
			tokenHash: hashToken("tok-1"),
			scrubId: "scrub-1",
			user: "agent-a"
		};
		const gh = fakeMarker(swapped);
		const h = rig(chains(), gh);
		await sync(h);
		expect(gh.puts).toEqual([]);
		expect(gh.deletes).toEqual([]);
		expect(keeper(h.service).status()).toBeUndefined();
	});

	it("9: ours with other content: one write with its sha, keeping the user", async () => {
		const gh = fakeMarker(marker([entry("a", "snapshotted", 11)], { user: "agent-a" }));
		const sha = gh.sha;
		const h = rig(chains(), gh);
		await sync(h);
		expect(gh.puts).toEqual([{ content: { ...wanted(), user: "agent-a" }, sha }]);
	});

	it("9: ours by its token but later than our lock, or of another of our scrubs, or someone else's, or without a token hash: left alone, said as other", async () => {
		const cases: Array<[string, HoldingMarker, boolean]> = [
			["later", marker([], { acquiredAt: iso(T0 + 60_000) }), false],
			["another of ours", marker([], { scrubId: "scrub-2", tokenHash: hashToken("tok-2") }), true],
			["someone else's", marker([], { scrubId: "elsewhere", tokenHash: hashToken("zzz") }), false],
			["no hash", { scrubId: "old", acquiredAt: iso(T0), chains: [] }, false]
		];
		for (const [label, content, second] of cases) {
			const gh = fakeMarker(content);
			const h = rig(chains(), gh, { secondScrub: second });
			await sync(h);
			expect(gh.puts, label).toEqual([]);
			expect(gh.deletes, label).toEqual([]);
			expect(gh.content, label).toEqual(content);
			expect(keeper(h.service).status(), label).toMatchObject({ state: "other" });
		}
	});

	it("9: a marker that can't be read: nothing written, behind; with no scrub holding the lock someone else's marker is left alone silently", async () => {
		const gh = fakeMarker();
		gh.plans.read.push({ error: failure(403) });
		const h = rig(chains(), gh);
		await sync(h);
		expect(gh.puts).toEqual([]);
		expect(keeper(h.service).status()).toMatchObject({ state: "behind" });

		const foreign = fakeMarker(marker([], { scrubId: "elsewhere", tokenHash: hashToken("zzz") }));
		const h2 = rig([chainOf("a", 11, "finished")], foreign);
		withScrub1(h2, (s) => ({ ...s, holdingLock: null }));
		await sync(h2);
		expect(foreign.puts).toEqual([]);
		expect(foreign.deletes).toEqual([]);
		expect(keeper(h2.service).status()).toBeUndefined();
	});

	it("9: no scrub holds the lock and no marker is there: nothing is called but the read", async () => {
		const gh = fakeMarker();
		const h = rig([chainOf("a", 11, "finished")], gh);
		withScrub1(h, (s) => ({ ...s, holdingLock: null }));
		await sync(h);
		expect(gh.puts).toEqual([]);
		expect(gh.deletes).toEqual([]);
		expect(vi.mocked(h.github.holdingIssues)).not.toHaveBeenCalled();
	});

	it("9: an imported copy with the same chain at an earlier phase is logged too", async () => {
		const gh = fakeMarker();
		const h = rig(chains(), gh);
		await sync(h);
		const newer = h.readState();
		const copy: ScrubState = {
			...newer,
			scrubs: {
				"scrub-1": {
					...newer.scrubs["scrub-1"]!,
					chains: [chainOf("a", 11, "snapshotted"), chainOf("b", 12, "snapshotted")] as unknown as ChainRecord[]
				}
			}
		};
		writeScrubFile(h.statePath, copy, OWNER);
		logged.length = 0;
		await sync(h);
		expect(gh.content?.chains).toEqual([entry("a", "snapshotted", 11), entry("b", "snapshotted", 12)]);
		expect(logged.join("\n")).toMatch(/example-org\/a#11:moved-out/);
	});

	it("9: an older state copy imported while the broker runs: the state wins, and the log has the old chains", async () => {
		const gh = fakeMarker();
		const h = rig(chains(), gh);
		await sync(h);
		const newer = h.readState();
		// The import: a copy in which one chain is behind and one is missing.
		const copy: ScrubState = {
			...newer,
			scrubs: { "scrub-1": { ...newer.scrubs["scrub-1"]!, chains: [chainOf("a", 11, "snapshotted") as unknown as ChainRecord] } }
		};
		writeScrubFile(h.statePath, copy, OWNER);
		logged.length = 0;
		await sync(h);
		expect(gh.content?.chains).toEqual([entry("a", "snapshotted", 11)]);
		expect(logged.join("\n")).toMatch(/example-org\/b#12:snapshotted/);
		expect(logged.join("\n")).toMatch(/example-org\/a#11:moved-out/);
	});
});

describe("deleting a marker of ours (#384)", () => {
	const atRest = (h: Rig, chains: Array<Record<string, unknown>>) => {
		update(h, (state) => ({
			...state,
			scrubs: { "scrub-1": { ...state.scrubs["scrub-1"]!, holdingLock: null, chains: chains as never } }
		}));
	};
	const ours = (...chains: Array<ReturnType<typeof entry>>) => marker(chains);

	it("10: only approved, an older finished cycle, issues in holding, or an unfinished chain: the marker stays and says why", async () => {
		const scenarios: Array<[string, Array<Record<string, unknown>>, HoldingMarker, number, RegExp]> = [
			["only approved", [], ours(entry("a", "moved-out", 11)), 0, /no chain in the state/],
			[
				"an older finished cycle",
				[chainOf("a", 11, "finished")],
				ours(entry("a", "finished", 11), entry("a", "moved-out", 12)),
				0,
				/names example-org\/a, which the state doesn't know/
			],
			["issues in holding", [chainOf("a", 11, "finished")], ours(entry("a", "finished", 11)), 2, /holding still has at least 2 issue/],
			["an unfinished chain", [chainOf("a", 11, "moved-out")], ours(entry("a", "moved-out", 11)), 0, /example-org\/a is in moved-out/]
		];
		for (const [label, chains, content, issues, why] of scenarios) {
			const gh = fakeMarker(content);
			const h = rig([chainOf("a", 11, "moved-out")], gh);
			atRest(h, chains);
			vi.mocked(h.github.holdingIssues).mockResolvedValue(issues);
			await sync(h);
			expect(gh.deletes, label).toEqual([]);
			expect(gh.content, label).toBeDefined();
			expect(String(keeper(h.service).status()?.why), label).toMatch(why);
		}
	});

	it("10: with every condition met there is exactly one delete, by its sha", async () => {
		const gh = fakeMarker(ours(entry("a", "finished", 11), entry("b", "aborted", 12)));
		const sha = gh.sha;
		const h = rig([chainOf("a", 11, "moved-out")], gh);
		atRest(h, [chainOf("a", 11, "finished"), chainOf("b", 12, "aborted")]);
		await sync(h);
		expect(gh.deletes).toEqual([sha]);
		expect(gh.content).toBeUndefined();
		expect(keeper(h.service).status()).toBeUndefined();
	});
});

describe("failures (#384)", () => {
	const one = () => [chainOf("a", 11, "moved-out")];

	it("11: a 409 reads again and writes with the new sha: exactly two writes", async () => {
		const gh = fakeMarker(marker([entry("a", "snapshotted", 11)]));
		const first = gh.sha;
		gh.plans.put.push({ before: () => gh.set(marker([entry("a", "snapshotted", 11)], { user: "x" })) });
		const h = rig(one(), gh);
		await sync(h);
		expect(gh.puts).toHaveLength(2);
		expect(gh.puts[0]!.sha).toBe(first);
		expect(gh.puts[1]!.sha).toBe("v2");
		expect(gh.content?.chains).toEqual([entry("a", "moved-out", 11)]);
	});

	it("11: a 422 on a create (the file appeared) reads again and replaces it; a 404 on a delete reads again and is done", async () => {
		const gh = fakeMarker();
		gh.plans.put.push({ before: () => gh.set(marker([entry("a", "snapshotted", 11)])) });
		const h = rig(one(), gh);
		await sync(h);
		expect(gh.puts.map((p) => p.sha)).toEqual([undefined, "v2"]);
		expect(gh.content?.chains).toEqual([entry("a", "moved-out", 11)]);

		const del = fakeMarker(marker([entry("a", "finished", 11)]));
		del.plans.del.push({ before: () => del.set(undefined) });
		const h2 = rig(one(), del);
		update(h2, (s) => ({
			...s,
			scrubs: { "scrub-1": { ...s.scrubs["scrub-1"]!, holdingLock: null, chains: [chainOf("a", 11, "finished")] as never } }
		}));
		await sync(h2);
		expect(del.deletes).toHaveLength(1);
		expect(del.reads.count).toBe(2);
		expect(keeper(h2.service).status()).toBeUndefined();
	});

	it("11: a timeout that landed is not written again; one that didn't is", async () => {
		const landed = fakeMarker();
		landed.plans.put.push({ error: new Error("timeout"), landed: true });
		const h = rig(one(), landed);
		await sync(h);
		expect(landed.puts).toHaveLength(1);
		expect(landed.content?.chains).toEqual([entry("a", "moved-out", 11)]);
		expect(keeper(h.service).status()).toBeUndefined();

		const lost = fakeMarker();
		lost.plans.put.push({ error: failure(503) });
		const h2 = rig(one(), lost);
		await sync(h2);
		expect(lost.puts).toHaveLength(2);
		expect(lost.content?.chains).toEqual([entry("a", "moved-out", 11)]);
	});

	it("11: a 403 gets no second attempt, actions wait for the pause, and session_status says behind with the reason", async () => {
		const gh = fakeMarker();
		gh.plans.put.push({ error: Object.assign(failure(403), { response: { status: 403 } }) });
		const h = rig(one(), gh);
		await sync(h);
		expect(gh.puts).toHaveLength(1);
		expect(keeper(h.service).status()).toMatchObject({
			state: "behind",
			why: expect.stringMatching(/GitHub answered 403; next try in 1 minute/)
		});
		const status = (await h.call({ action: "session_status", session: "sess-1", scrubToken: "tok-1" })) as {
			marker?: { state: string; why: string };
		};
		expect(status.marker).toMatchObject({ state: "behind" });
		expect(gh.puts).toHaveLength(1); // the status call changed nothing
		await sync(h); // an action inside the pause
		expect(gh.puts).toHaveLength(1);
		h.clock.t += 61_000;
		await keeper(h.service).tick();
		expect(gh.puts).toHaveLength(2);
		expect(gh.content).toBeDefined();
		expect(keeper(h.service).status()).toBeUndefined();
	});

	it("11: Octokit's own network error or timeout (status 500, no response) is no answer from GitHub", async () => {
		const gh = fakeMarker();
		const silent = await noAnswer();
		gh.plans.put.push({ error: silent }, { error: silent }); // the write and its one more try
		const h = rig(one(), gh);
		await sync(h);
		const why = String(keeper(h.service).status()?.why);
		expect(why).not.toMatch(/GitHub answered/);
		expect(why).toBe(`${silent.message}; next try in 1 minute`);
	});

	it("11: a real answer with status 500 is shown as GitHub's answer", async () => {
		const gh = fakeMarker();
		const answered = await realError(answerWith(500));
		gh.plans.put.push({ error: answered }, { error: answered });
		const h = rig(one(), gh);
		await sync(h);
		expect(String(keeper(h.service).status()?.why)).toMatch(/^GitHub answered 500; next try in 1 minute$/);
	});

	it("11: the waits grow: 1 minute, 2, 4", async () => {
		const gh = fakeMarker();
		gh.plans.read.push({ error: failure(500) }, { error: failure(500) });
		for (let i = 0; i < 4; i++) gh.plans.read.push({ error: failure(500) });
		const h = rig(one(), gh);
		await sync(h);
		expect(String(keeper(h.service).status()?.why)).toMatch(/next try in 1 minute$/);
		h.clock.t += 61_000;
		await keeper(h.service).tick();
		expect(String(keeper(h.service).status()?.why)).toMatch(/next try in 2 minutes$/);
		h.clock.t += 60_000;
		const reads = gh.reads.count;
		await keeper(h.service).tick(); // inside the second wait
		expect(gh.reads.count).toBe(reads);
		h.clock.t += 61_000;
		await keeper(h.service).tick();
		expect(String(keeper(h.service).status()?.why)).toMatch(/next try in 4 minutes$/);
	});

	it("11: a write that times out and lands after the release is deleted by the check 15 minutes later", async () => {
		const gh = fakeMarker();
		const h = rig(one(), gh);
		let landLate!: () => void;
		gh.plans.put.push({ before: () => new Promise<void>((resolve) => (landLate = resolve)), error: new Error("timeout"), landed: true });
		const run = sync(h);
		await vi.waitFor(() => expect(gh.puts).toHaveLength(1));
		// While the write hangs the scrub finishes and releases its lock.
		withScrub1(h, (s) => ({ ...s, holdingLock: null, chains: [chainOf("a", 11, "finished")] as never }));
		landLate();
		await run;
		await keeper(h.service).idle();
		const left = gh.content;
		h.clock.t += MARKER_CHECK_MS + MARKER_TICK_MS;
		await keeper(h.service).tick();
		if (left) expect(gh.content).toBeUndefined();
		expect(gh.content).toBeUndefined();
	});
});

describe("starting again after a crash (#384)", () => {
	it("12: a lock taken with no marker gets one; a lock released with the marker still there loses it", async () => {
		const gh = fakeMarker();
		const h = rig([chainOf("a", 11, "moved-out")], gh);
		const again = new ScrubService(
			h.store,
			() => undefined,
			() => undefined,
			{ github: h.github, now: () => h.clock.t, sleep: async () => {} }
		);
		await keeper(again).sync({ wait: true });
		expect(gh.content?.chains).toEqual([entry("a", "moved-out", 11)]);

		withScrub1(h, (s) => ({ ...s, holdingLock: null, chains: [chainOf("a", 11, "finished")] as never }));
		const later = new ScrubService(
			h.store,
			() => undefined,
			() => undefined,
			{ github: h.github, now: () => h.clock.t, sleep: async () => {} }
		);
		await keeper(later).sync({ wait: true });
		expect(gh.content).toBeUndefined();
		expect(gh.deletes).toHaveLength(1);
	});
});

describe("two brokers on one holding repo (#384)", () => {
	/** A second broker with its own state: scrub-b, token tok-b, one chain in the snapshotted phase. */
	function brokerB(gh: FakeMarker) {
		const session = {
			openedAt: iso(T0),
			expiresAt: iso(T0 + 4_965_000),
			declared: { transfersOut: 5, holdingMeta: 2, abortTransfers: 5 },
			remaining: { transfersOut: 5, holdingMeta: 2, abortTransfers: 5 },
			globalShare: 500
		};
		const h = rig([chainOf("b", 11, "snapshotted", { sessions: [session], snapshot: SNAPSHOT_ONE_LABEL })], gh);
		update(h, (state) => {
			const scrub = state.scrubs["scrub-1"]!;
			return {
				...state,
				scrubs: {
					"scrub-b": {
						...scrub,
						scrubId: "scrub-b",
						tokenHash: hashToken("tok-b"),
						holdingLock: { scrubId: "scrub-b", acquiredAt: iso(T0) }
					}
				}
			};
		});
		vi.mocked(h.github.allIssues).mockResolvedValue({ count: 2, lowest: 4 });
		return h;
	}

	it("13: one wins the marker, the other says other, and its transfer, holding_labels are refused with nothing spent while abort still works", async () => {
		const gh = fakeMarker();
		const a = rig([chainOf("a", 21, "moved-out")], gh);
		await sync(a);
		expect(gh.content?.scrubId).toBe("scrub-1");
		const b = brokerB(gh);
		await sync(b);
		expect(keeper(b.service).status()).toMatchObject({ state: "other" });
		expect(gh.content?.scrubId).toBe("scrub-1");
		const before = b.readState().scrubs["scrub-b"]!.chains[0]!.sessions[0]!.remaining;
		await expect(b.call({ action: "issue_transfer_out", scrubToken: "tok-b" })).rejects.toThrow(
			/another scrub \(scrub-1\) holds the lock.*lock-clear scrub-1/s
		);
		await expect(b.call({ action: "holding_labels", scrubToken: "tok-b" })).rejects.toThrow(/another scrub \(scrub-1\) holds the lock/);
		expect(vi.mocked(b.github.transferIssueToHolding)).not.toHaveBeenCalled();
		expect(b.readState().scrubs["scrub-b"]!.chains[0]!.sessions[0]!.remaining).toEqual(before);
		const aborted = await b.call({ action: "abort", scrubToken: "tok-b" }).then(
			() => "ok",
			(err: Error) => err.message
		);
		expect(aborted).not.toMatch(/holds the lock on the holding repo|lock-clear/);
	});

	it("13: a marker that can't be read stops the transfer with nothing spent", async () => {
		const gh = fakeMarker();
		const b = brokerB(gh);
		gh.plans.read.push({ error: failure(502) });
		const before = b.readState().scrubs["scrub-b"]!.chains[0]!.sessions[0]!.remaining;
		await expect(b.call({ action: "issue_transfer_out", scrubToken: "tok-b" })).rejects.toThrow(
			/marker could not be read.*nothing was spent/s
		);
		expect(b.readState().scrubs["scrub-b"]!.chains[0]!.sessions[0]!.remaining).toEqual(before);
	});

	it("13: a late marker of our own finished scrub doesn't stop the running scrub's transfers", async () => {
		const gh = fakeMarker(marker([entry("old", "finished", 1)], { scrubId: "scrub-0", tokenHash: hashToken("tok-0") }));
		const b = brokerB(gh);
		update(b, (state) => ({
			...state,
			scrubs: {
				...state.scrubs,
				"scrub-0": {
					scrubId: "scrub-0",
					tokenHash: hashToken("tok-0"),
					holdingLock: null,
					chains: [chainOf("old", 1, "finished") as never]
				}
			}
		}));
		await b.call({ action: "issue_transfer_out", scrubToken: "tok-b" });
		expect(vi.mocked(b.github.transferIssueToHolding)).toHaveBeenCalledTimes(1);
	});
});

describe("two actions at once (#384)", () => {
	const session = {
		openedAt: iso(T0),
		expiresAt: iso(T0 + 4_965_000),
		declared: { transfersOut: 5, holdingMeta: 2, abortTransfers: 5 },
		remaining: { transfersOut: 5, holdingMeta: 2, abortTransfers: 5 },
		globalShare: 500
	};
	const two = () => [
		chainOf("repo", 11, "snapshotted", { sessions: [session] }),
		chainOf("other", 12, "snapshotted", { agent: "other", sessions: [session] })
	];
	const otherCaller = { user: "other", connection: "c9a8b7c6d5e4f3a2" };

	it("14: both phases end up in the marker", async () => {
		const gh = fakeMarker();
		const h = rig(two(), gh);
		const args = { action: "issue_transfer_out", scrubToken: "tok-1" };
		await Promise.all([h.call(args), h.call(args, otherCaller)]);
		await keeper(h.service).idle();
		expect(gh.content?.chains).toEqual([entry("repo", "moved-out", 11), entry("other", "moved-out", 12)]);
	});

	it("14: again with a 409 forced in between", async () => {
		const gh = fakeMarker(marker([entry("repo", "snapshotted", 11), entry("other", "snapshotted", 12)]));
		gh.plans.put.push({
			before: () => gh.set(marker([entry("repo", "snapshotted", 11), entry("other", "snapshotted", 12)], { user: "x" }))
		});
		const h = rig(two(), gh);
		const args = { action: "issue_transfer_out", scrubToken: "tok-1" };
		await Promise.all([h.call(args), h.call(args, otherCaller)]);
		await keeper(h.service).idle();
		expect(gh.content?.chains).toEqual([entry("repo", "moved-out", 11), entry("other", "moved-out", 12)]);
		expect(gh.puts.some((p) => p.sha === "v2")).toBe(true);
	});
});

describe("what the marker does around a release (#384)", () => {
	it("15: after lock-clear a later action doesn't bring the marker back", async () => {
		const gh = fakeMarker(marker([entry("a", "finished", 11)]));
		const h = rig([chainOf("a", 11, "finished", { movedOut: {} })], gh);
		const r = root(h, gh);
		await expect(lockClearCommand(["scrub-1"], r.config, r.deps as unknown as ScrubDeps)).resolves.toBe(0);
		expect(gh.content).toBeUndefined();
		expect(h.readState().scrubs["scrub-1"]!.holdingLock).toBeNull();
		// A later change to the state, then the broker's own check.
		withScrub1(h, (s) => ({ ...s, chains: [chainOf("a", 11, "aborted") as never] }));
		await sync(h);
		await h.call({ action: "session_status", session: "sess-1", scrubToken: "tok-1" });
		expect(gh.puts).toEqual([]);
		expect(gh.content).toBeUndefined();
	});

	it("16: lock_release with a failing delete answers released with behind, and the timer removes the marker after a restart", async () => {
		const gh = fakeMarker(marker([entry("a", "finished", 11)]));
		const h = rig([chainOf("a", 11, "finished")], gh);
		for (let i = 0; i < 4; i++) gh.plans.del.push({ error: failure(500) });
		const released = (await h.call({ action: "lock_release", scrubToken: "tok-1" })) as {
			released: string;
			marker?: { state: string; why: string };
		};
		expect(released.released).toBe("scrub-1");
		expect(released.marker).toMatchObject({ state: "behind" });
		expect(gh.content).toBeDefined();
		const restarted = new ScrubService(
			h.store,
			() => undefined,
			() => undefined,
			{ github: h.github, now: () => h.clock.t, sleep: async () => {} }
		);
		await keeper(restarted).tick();
		expect(gh.content).toBeUndefined();
	});

	it("16: a released lock with a good delete answers released with nothing to say", async () => {
		const gh = fakeMarker(marker([entry("a", "finished", 11)]));
		const h = rig([chainOf("a", 11, "finished")], gh);
		const released = (await h.call({ action: "lock_release", scrubToken: "tok-1" })) as { marker?: unknown };
		expect(released.marker).toBeUndefined();
		expect(gh.content).toBeUndefined();
	});
});

describe("the timer (#384)", () => {
	it("17: no call when nothing is due, nothing with an unreadable state file, and the process can exit", async () => {
		const gh = fakeMarker();
		const h = rig([chainOf("a", 11, "moved-out")], gh);
		await sync(h);
		const reads = gh.reads.count;
		await keeper(h.service).tick();
		h.clock.t += MARKER_TICK_MS * 5;
		await keeper(h.service).tick();
		expect(gh.reads.count).toBe(reads);
		// A held lock is looked at once 15 minutes have passed.
		h.clock.t += MARKER_CHECK_MS;
		await keeper(h.service).tick();
		expect(gh.reads.count).toBe(reads + 1);
		// An unreadable state file: no call at all.
		writeFileSync(h.statePath, "{ not json");
		h.clock.t += MARKER_CHECK_MS * 3;
		const before = gh.reads.count;
		await keeper(h.service).tick();
		expect(gh.reads.count).toBe(before);

		const spy = vi.spyOn(globalThis, "setInterval");
		(h.service as { start?: () => void }).start?.();
		expect(spy).toHaveBeenCalled();
		const timer = spy.mock.results[0]!.value as { hasRef: () => boolean };
		expect(timer.hasRef()).toBe(false);
		await (h.service as { stop?: () => Promise<void> }).stop?.();
		spy.mockRestore();
	});

	it("17: after a write the marker is looked at once more 15 minutes later, not on every tick after that", async () => {
		const gh = fakeMarker();
		const h = rig([chainOf("a", 11, "moved-out")], gh);
		await sync(h); // a write: the marker is created
		h.clock.t += MARKER_CHECK_MS;
		await keeper(h.service).tick();
		const reads = gh.reads.count;
		h.clock.t += MARKER_TICK_MS;
		await keeper(h.service).tick();
		expect(gh.reads.count).toBe(reads);
		// With no lock held the marker is gone after the check, and later ticks call nothing at all.
		withScrub1(h, (s) => ({ ...s, holdingLock: null, chains: [chainOf("a", 11, "finished")] as never }));
		await keeper(h.service).tick();
		const after = gh.reads.count;
		h.clock.t += MARKER_CHECK_MS * 2;
		await keeper(h.service).tick();
		h.clock.t += MARKER_TICK_MS;
		await keeper(h.service).tick();
		expect(gh.reads.count - after).toBeLessThanOrEqual(1);
	});

	it("17: a state that moved is looked at on the next tick", async () => {
		const gh = fakeMarker();
		const h = rig([chainOf("a", 11, "moved-out")], gh);
		await sync(h);
		withScrub1(h, (s) => ({ ...s, chains: [chainOf("a", 11, "deleted") as never] }));
		await keeper(h.service).tick();
		expect(gh.content?.chains).toEqual([entry("a", "deleted", 11)]);
	});
});

describe("root saves against a changed file (#384)", () => {
	const walkedChain = () =>
		chainOf("w", 1, "walked", { snapshot: SNAPSHOT_ONE_LABEL, restoreFailures: { labels: [{ item: "bug", status: 403 }] } });

	it("18: waive and retire are refused when the broker wrote between their read and their save, and the broker's write stands", async () => {
		for (const [command, args] of [
			["waive", ["example-org/w", "labels", "bug", "--reason", "a permission wall"]],
			["retire", ["example-org/w", "--strand", "1"]]
		] as const) {
			const gh = fakeMarker();
			const h = rig([walkedChain()], gh);
			const r = root(h, gh);
			let wrote = false;
			const readStore = (path: string) => {
				const reading = readScrubFile(path);
				if (!wrote) {
					wrote = true;
					update(h, (state) => ({
						...state,
						scrubs: { "scrub-1": { ...state.scrubs["scrub-1"]!, chains: [{ ...state.scrubs["scrub-1"]!.chains[0]!, nextNumber: 9 }] } }
					}));
				}
				return reading;
			};
			await expect(r.run(command, [...args], { readStore })).rejects.toThrow(/changed while this command ran/);
			const chain = h.readState().scrubs["scrub-1"]!.chains[0]!;
			expect(chain.nextNumber, command).toBe(9);
			expect(chain.phase, command).toBe("walked");
		}
	});
});

describe("chains that look alike (#384)", () => {
	it("26: two chains at one repo name, and a retired chain beside a live one with the same old id: each keeps its own phase, in the state's order", async () => {
		const gh = fakeMarker(marker([entry("repo", "finished", 11), entry("repo", "finished", 12)]));
		const h = rig([chainOf("repo", 11, "created"), chainOf("repo", 12, "created")], gh);
		await sync(h);
		expect(gh.content?.chains).toEqual([entry("repo", "created", 11), entry("repo", "created", 12)]);

		const gh2 = fakeMarker(marker([entry("repo", "finished", 11)]));
		const h2 = rig([chainOf("repo", 11, "aborted"), chainOf("repo", 11, "open")], gh2);
		await sync(h2);
		expect(gh2.content?.chains).toEqual([entry("repo", "aborted", 11), entry("repo", "open", 11)]);
	});

	it("27: an old marker whose entries have no id is replaced by the state's chains, with ids", async () => {
		const gh = fakeMarker(marker([{ repo: "example-org/repo", phase: "finished" }]));
		const h = rig([chainOf("repo", 11, "created")], gh);
		await sync(h);
		expect(gh.content?.chains).toEqual([entry("repo", "created", 11)]);

		const gh2 = fakeMarker(
			marker([
				{ repo: "example-org/repo", phase: "finished" },
				{ repo: "example-org/repo", phase: "finished" }
			])
		);
		const h2 = rig([chainOf("repo", 11, "created")], gh2);
		await sync(h2);
		expect(gh2.content?.chains).toEqual([entry("repo", "created", 11)]);
	});

	it("28: replacing keeps the marker's user, takes acquiredAt from the lock and is sent with the marker's sha in exactly one write", async () => {
		const gh = fakeMarker(marker([entry("a", "snapshotted", 11)], { user: "agent-a", acquiredAt: iso(T0 - 60_000) }));
		const sha = gh.sha;
		const h = rig([chainOf("a", 11, "moved-out")], gh);
		await sync(h);
		expect(gh.puts).toHaveLength(1);
		expect(gh.puts[0]!.sha).toBe(sha);
		expect(gh.puts[0]!.content).toEqual(marker([entry("a", "moved-out", 11)], { user: "agent-a", acquiredAt: iso(T0) }));
	});

	it("29: root saves during a run, after its marker read and during its write: the same run ends with both changes", async () => {
		const gh = fakeMarker(marker([entry("w", "walked", 1)]));
		const walked = chainOf("w", 1, "walked", { snapshot: SNAPSHOT_ONE_LABEL, restoreFailures: { labels: [{ item: "bug", status: 403 }] } });
		const h = rig([walked], gh);
		const r = root(h, gh);
		// After the run's marker read, root completes the restore.
		gh.plans.read.push({ before: undefined });
		const read = gh.read;
		let first = true;
		vi.mocked(h.github.holdingMarker).mockImplementation(async () => {
			const found = await read();
			if (first) {
				first = false;
				await r.run("waive", ["example-org/w", "labels", "bug", "--reason", "a permission wall"]);
			}
			return found;
		});
		// During the write, the broker adds another chain.
		gh.plans.put.push({
			before: () => {
				const read2 = h.store.read();
				if (!read2.ok) throw new Error("unreadable");
				const scrub = read2.state.scrubs["scrub-1"]!;
				h.store.write({
					...read2.state,
					scrubs: { "scrub-1": { ...scrub, chains: [...scrub.chains, chainOf("extra", 2, "snapshotted") as never] } }
				});
			}
		});
		await keeper(h.service).sync({ wait: true });
		expect(gh.content?.chains).toEqual([entry("w", "restored", 1), entry("extra", "snapshotted", 2)]);
	});

	it("30: import says what happens to the marker, only when the copy holds the lock", async () => {
		const gh = fakeMarker();
		const h = rig([chainOf("a", 11, "moved-out")], gh);
		const r = root(h, gh);
		const holds = join(h.statePath, "..", "copy-holds.json");
		const free = join(h.statePath, "..", "copy-free.json");
		const state = h.readState();
		writeScrubFile(holds, state, OWNER);
		writeScrubFile(free, { ...emptyScrubState(T0), scrubs: { "scrub-1": { ...state.scrubs["scrub-1"]!, holdingLock: null } } }, OWNER);
		await expect(r.run("import", [free])).resolves.toBe(0);
		expect(r.logs.join("\n")).not.toMatch(/SCRUB-LOCK/);
		await expect(r.run("import", [holds])).resolves.toBe(0);
		expect(r.logs.join("\n")).toMatch(
			/This copy holds the holding lock, so SCRUB-LOCK\.json in the holding repo will now follow it\. Repos added since the copy was made disappear from it\. Its earlier content is in the file's history there\./
		);
	});
});
