/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-clock.test.vitest.mts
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
 * A recorded time that is ahead of the clock (#396): root repairs it with `reset --clock` or `import --clock`, a running
 * daemon takes the repair over, and without `--clock` the time never goes back.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScrubStore, clockHint, readScrubFile } from "../src/scrub/store.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-clock-tests");
mkdirSync(ROOT, { recursive: true });
const OWNER = { uid: process.getuid!(), gid: process.getgid!() };
const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const YEAR = 365 * 86_400_000;
const iso = (ms: number): string => new Date(ms).toISOString();

beforeEach(() => {
	vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const emptySet = {
	forks: 0,
	pullRequests: null,
	discussions: null,
	wiki: false,
	projects: 0,
	releases: null,
	releaseAssets: null,
	packages: null,
	pages: false,
	actionsArtifacts: null,
	securityAdvisories: null,
	secrets: { repo: null, environment: null, dependabot: null, codespaces: null },
	deployKeys: null,
	stars: null,
	watchers: null
};

const chain = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	oldId: 11,
	oldName: "example-org/repo",
	newId: null,
	maxNumber: 7,
	agent: "repo",
	phase: "moved-out",
	nextNumber: 1,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [],
	snapshot: null,
	destructionSet: emptySet,
	npmAck: null,
	delete: { attempted: null, confirmed: null },
	create: { attempted: null, confirmed: null },
	movedOut: {},
	rebuilt: {},
	placeholders: [],
	restoreKinds: {},
	stepsAccepted: [],
	...over
});

const session = (openedAt: number) => ({
	openedAt: iso(openedAt),
	expiresAt: iso(openedAt + 3_600_000),
	declared: {},
	remaining: {},
	connectionId: "c1a2b3c4d5e6f7a8",
	session: "sess-1",
	globalShare: 1
});

const state = (over: Record<string, unknown> = {}): ScrubState => ({ ...emptyScrubState(NOW), ...over }) as ScrubState;
const ahead = (over: Record<string, unknown> = {}): ScrubState => state({ clockFloorMs: NOW + YEAR, ...over });
const withChains = (...chains: Array<Record<string, unknown>>) => ({
	"scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: null, chains }
});

function world() {
	const dir = mkdtempSync(join(ROOT, "case-"));
	const statePath = join(dir, "scrub-state.json");
	const config: any = {
		otp: { seed: "cred:otp-seed", statePath: join(dir, "otp-state.json") },
		scrub: {
			agents: ["repo"],
			credential: "cred:scrub-pat",
			otpSeed: "cred:scrub-seed",
			holdingRepo: "example-org/holding",
			cooldownSeconds: 0
		}
	};
	const logs: string[] = [];
	const otp = { status: "ok", state: { version: 1, lastAcceptedStep: 0, users: {} } };
	const deps: any = {
		log: (line: string) => logs.push(line),
		error: () => {},
		now: () => Date.now(),
		rename: renameSync,
		readStore: (p: string) => readScrubFile(p),
		writeStore: (p: string, next: ScrubState, expected: string) => writeScrubFile(p, next, OWNER, { expected }),
		readState: () => otp
	};
	const save = (next: ScrubState) => writeScrubFile(statePath, next, OWNER);
	const run = (command: string, ...rest: string[]) => scrubCommand(command, rest, config, deps);
	const said = () => logs.join("\n");
	const saved = () => readScrubFile(statePath).state;
	return { statePath, config, deps, otp, save, run, said, saved };
}

const hint = (path: string) => `root repairs it with "sudo gh-broker scrub import ${path} --clock".`;

const READ_SET = (over: Record<string, unknown> = {}) => ({
	forks: 0,
	pullRequests: 0,
	discussions: 0,
	wiki: false,
	projects: 0,
	releases: 0,
	releaseAssets: 0,
	packages: 0,
	pages: false,
	actionsArtifacts: 0,
	securityAdvisories: 0,
	secrets: { repo: 0, environment: 0, dependabot: 0, codespaces: 0 },
	deployKeys: 0,
	stars: 2,
	watchers: 2,
	stops: { archived: false, format: "sha1", immutable: [] },
	...over
});

const github = () =>
	({
		identity: vi.fn(async (fullName: string) => ({ id: fullName === "example-org/repo" ? 11 : 2, fullName })),
		pullCount: vi.fn(async () => 0),
		destructionSet: vi.fn(async () => READ_SET()),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => undefined),
		writeHoldingMarker: vi.fn(async () => {}),
		authenticatedLogin: vi.fn(async () => "scrub-bot"),
		ownerRepoList: vi.fn(async () => [{ id: 11, fullName: "example-org/repo" }]),
		npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] })),
		allIssues: vi.fn(async () => ({ count: 0, lowest: undefined })),
		maxIssueNumber: vi.fn(async () => 7)
	}) as unknown as ScrubGithub;

const reserve = (store: ScrubStore) =>
	new ScrubService(
		store,
		() => ({ holdingId: 2, protectedIds: new Set([2]), scrubLogin: "repo-scrub" }),
		() => undefined,
		{ github: github(), sleep: async () => {} }
	).handle(
		{
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-2",
			scrubId: "scrub-2",
			budgets: { transfersOut: 10 }
		},
		{ user: "repo", connection: "c1a2b3c4d5e6f7a8" }
	);

describe("a recorded time ahead of the clock", () => {
	it("makes reserve say how root repairs it, and works again once it is repaired", async () => {
		const w = world();
		w.save(ahead());
		const store = new ScrubStore(w.statePath, Date.now, 0);
		await expect(reserve(store)).rejects.toThrow(hint(w.statePath));
		await w.run("import", w.statePath, "--clock");
		vi.setSystemTime(NOW + 1000);
		await expect(reserve(store)).resolves.toBeDefined();
	});

	it("is repaired in place by import --clock, which loses no chain", async () => {
		const w = world();
		w.save(ahead({ scrubs: withChains(chain()) }));
		await w.run("import", w.statePath, "--clock");
		expect(w.saved()).toMatchObject({ clockFloorMs: NOW, clockSet: NOW });
		expect(w.saved().scrubs["scrub-1"]!.chains).toHaveLength(1);
		expect(w.said()).toContain(`the recorded time was ${iso(NOW + YEAR)}; it is now the clock's, ${iso(NOW)}.`);
		expect(w.said()).not.toMatch(/not in the new state|To undo/);
	});

	it("closes what was opened later than the clock, and sets later claim and end times to it", async () => {
		const w = world();
		const claim = { number: 3, intent: "rebuild", at: iso(NOW + YEAR) };
		w.save(
			ahead({
				scrubs: withChains(
					chain({ sessions: [session(NOW - 1000), session(NOW + YEAR)], claim }),
					chain({ oldId: 12, nonce: "n-2", phase: "finished", finishedAt: iso(NOW + YEAR) }),
					chain({ oldId: 13, nonce: "n-3", phase: "aborted", abortedAt: iso(NOW - 1000) }),
					chain({ oldId: 14, nonce: "n-4", phase: "aborted", abortedAt: iso(NOW + YEAR) })
				)
			})
		);
		await w.run("import", w.statePath, "--clock");
		const [open, finished, aborted, later] = w.saved().scrubs["scrub-1"]!.chains;
		expect(open!.sessions[0]!.closedAt).toBeUndefined();
		expect(open!.sessions[1]!.closedAt).toBe(iso(NOW));
		expect(open!.claim!.at).toBe(iso(NOW));
		expect(finished!.finishedAt).toBe(iso(NOW));
		expect(aborted!.abortedAt).toBe(iso(NOW - 1000));
		expect(later!.abortedAt).toBe(iso(NOW));
	});

	it("is taken from the clock by reset --clock", async () => {
		const w = world();
		w.save(ahead());
		await w.run("reset", "--clock");
		expect(w.saved()).toMatchObject({ clockFloorMs: NOW, clockSet: NOW });
	});

	it("is kept without --clock, and both commands say how to repair it", async () => {
		const w = world();
		for (const [command, rest] of [
			["import", [w.statePath]],
			["reset", []]
		] as Array<[string, string[]]>) {
			w.save(ahead());
			await w.run(command, ...rest);
			expect(w.saved().clockFloorMs).toBe(NOW + YEAR);
			expect(w.saved().clockSet).toBeUndefined();
			expect(w.said()).toContain(hint(w.statePath));
		}
	});

	it("isn't changed by an imported file's own earlier repair", async () => {
		const w = world();
		w.save(state({ clockSet: 5 }));
		const from = `${w.statePath}.copy`;
		writeScrubFile(from, state({ clockSet: 4 }), OWNER);
		await w.run("import", from);
		expect(w.saved().clockSet).toBe(5);
		w.save(state());
		await w.run("import", from);
		expect(w.saved().clockSet).toBeUndefined();
	});

	it("is refused as a file when the mark of a repair is no time", () => {
		const w = world();
		w.save(state({ clockSet: "x" }));
		expect(readScrubFile(w.statePath)).toMatchObject({ status: "corrupt", why: "malformed at clockSet" });
	});
});

describe("a running daemon", () => {
	const floorAfterWrite = (w: ReturnType<typeof world>, store: ScrubStore) => {
		const read = store.read();
		if (!read.ok) throw new Error("unreadable");
		store.write(read.state);
		return w.saved().clockFloorMs;
	};

	it("doesn't write the wrong time back after a repair", async () => {
		const w = world();
		w.save(ahead());
		const store = new ScrubStore(w.statePath);
		store.read();
		await w.run("import", w.statePath, "--clock");
		expect(floorAfterWrite(w, store)).toBe(NOW);
	});

	it("takes one repair over once: the same file's mark doesn't lower the time again", async () => {
		const w = world();
		w.save(state({ clockSet: 7 }));
		const store = new ScrubStore(w.statePath);
		store.read();
		vi.setSystemTime(NOW + 10_000);
		expect(floorAfterWrite(w, store)).toBe(NOW + 10_000);
		vi.setSystemTime(NOW);
		w.save(state({ clockSet: 7 }));
		expect(floorAfterWrite(w, store)).toBe(NOW + 10_000);
	});

	it("keeps its time after a plain reset over a corrupt file", async () => {
		const w = world();
		w.save(ahead());
		const store = new ScrubStore(w.statePath);
		store.read();
		writeFileSync(w.statePath, "{");
		await w.run("reset");
		expect(floorAfterWrite(w, store)).toBe(NOW + YEAR);
	});
});

describe("an undo and a missing file", () => {
	it("says --clock on the undo line after a repair, and not otherwise", async () => {
		const w = world();
		w.save(ahead({ scrubs: withChains(chain()) }));
		await w.run("reset", "--clock");
		expect(w.said()).toMatch(/To undo: sudo gh-broker scrub import \S+\.bak --clock/);
		const plain = world();
		plain.save(state({ scrubs: withChains(chain()) }));
		await plain.run("reset");
		expect(plain.said()).toMatch(/To undo: sudo gh-broker scrub import \S+\.bak$/m);
	});

	it("names reset --clock when there is no state file to import", () => {
		const w = world();
		expect(clockHint(w.statePath)).toContain('"sudo gh-broker scrub reset --clock"');
		w.save(state());
		expect(clockHint(w.statePath)).toContain(`"sudo gh-broker scrub import ${w.statePath} --clock"`);
	});
});

describe("codes marked as spent ahead of the clock", () => {
	it("don't stop the repair when the OTP state can't be read at all", async () => {
		const w = world();
		w.deps.readState = () => {
			throw new Error("EIO: failed");
		};
		w.save(ahead({ scrubs: withChains(chain()) }));
		await w.run("reset", "--clock");
		expect(w.saved().clockFloorMs).toBe(NOW);
		expect(w.said()).toContain(`${w.config.otp.statePath} can't be read (EIO: failed)`);
		expect(w.said()).toContain("To undo");
	});

	it("are named by --clock, and only by it", async () => {
		const w = world();
		w.otp.state.lastAcceptedStep = Math.floor((NOW + 3_600_000) / 30_000);
		w.save(state());
		await w.run("reset");
		expect(w.said()).not.toContain("marked as spent");
		await w.run("reset", "--clock");
		expect(w.said()).toContain("Codes of the normal key are marked as spent until");
		expect(w.said()).toContain("sudo gh-broker otp rotate");
	});

	it("are said to be unchecked when the OTP state can't be read", async () => {
		const w = world();
		w.otp.status = "corrupt";
		w.save(state());
		await w.run("reset", "--clock");
		expect(w.said()).toContain("Marks ahead of the clock weren't checked");
	});
});
