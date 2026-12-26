/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-gone-state.test.vitest.mts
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
 * A state file that is gone while an earlier one lies beside it (#396) isn't a first start. And what `reset` and
 * `import` leave behind: the old file when the write fails, the unfinished chains they drop, no live grant and no
 * reservation.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const fault = vi.hoisted(() => ({ list: false }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const listing = ((path: any, ...rest: any[]): any => {
		if (fault.list) throw Object.assign(new Error("EIO: failed"), { code: "EIO" });
		return (real.readdirSync as any)(path, ...rest);
	}) as typeof real.readdirSync;
	return { ...real, readdirSync: listing, default: { ...real, readdirSync: listing } };
});

const { createScrub } = await import("../src/scrub/setup.ts");
const { ScrubStore, readScrubFile } = await import("../src/scrub/store.ts");
const { scrubCommand, lockClearCommand, writeScrubFile } = await import("../src/cli/scrub.ts");
const { hashToken } = await import("../src/scrub/reservations.ts");
const { emptyScrubState } = await import("../src/scrub/types.ts");
const { OtpGate } = await import("../src/otp/gate.ts");
const { base32Encode } = await import("../src/otp/totp.ts");
type ScrubState = import("../src/scrub/types.ts").ScrubState;
type ScrubGithub = import("../src/scrub/github.ts").ScrubGithub;

const ROOT = join(process.cwd(), "tmp", "scrub-gone-state-tests");
mkdirSync(ROOT, { recursive: true });
const OWNER = { uid: process.getuid!(), gid: process.getgid!() };
const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const iso = (ms: number): string => new Date(ms).toISOString();
const SEEDS: Record<string, string> = {
	"cred:scrub-pat": "token",
	"cred:otp-seed": base32Encode(Buffer.from("12345678901234567890", "ascii")),
	"cred:scrub-seed": base32Encode(Buffer.from("abcdefghijklmnopqrst", "ascii"))
};
const secrets = { has: (ref: string) => ref in SEEDS, resolve: (ref: string) => SEEDS[ref]! };

beforeEach(() => {
	fault.list = false;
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

const scrubs = (chains: Array<Record<string, unknown>>, holdingLock: unknown = null): any => ({
	"scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock, chains }
});

const grant = (expiresAt: number) => ({
	grantId: "grant-1",
	step: "delete" as const,
	scrubId: "scrub-1",
	session: "sess-1",
	connectionId: "c1a2b3c4d5e6f7a8",
	tokenHash: hashToken("tok-1"),
	createdAt: iso(T0),
	expiresAt: iso(expiresAt),
	agent: "repo",
	items: []
});

const reservation = {
	id: "res-1",
	kind: "open",
	owner: "example-org",
	repo: "repo",
	repoId: 11,
	agent: "repo",
	connectionId: "c1a2b3c4d5e6f7a8",
	session: "sess-1",
	tokenHash: hashToken("tok-1"),
	createdAt: iso(T0),
	expiresAt: iso(T0 + 60_000),
	budgets: {},
	sessionLengthSeconds: 60,
	continuation: false,
	globalShare: 1,
	scrubId: "scrub-1",
	destructionSet: emptySet
};

const state = (over: Record<string, unknown> = {}): ScrubState => ({ ...emptyScrubState(T0), ...over }) as ScrubState;

/** A scratch folder with a config, CLI effects over it, and the lines the command said. */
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
			protectedRepos: ["example-org/infra", "example-org/holding"]
		}
	};
	const logs: string[] = [];
	const deps: any = {
		log: (line: string) => logs.push(line),
		error: () => {},
		now: () => T0 + 1000,
		rename: renameSync,
		readStore: (p: string) => readScrubFile(p),
		writeStore: (p: string, next: ScrubState, expected: string) => writeScrubFile(p, next, OWNER, { expected }),
		holdingIssueCount: vi.fn(async () => 0),
		holdingMarkerRead: vi.fn(async () => undefined),
		holdingMarkerDelete: vi.fn(async () => {}),
		audit: () => {}
	};
	const save = (next: ScrubState, path = statePath): string => {
		writeScrubFile(path, next, OWNER);
		return path;
	};
	const bak = (next: ScrubState, day = 1): string => save(next, `${statePath}.2026-12-0${day}T00-00-00-000Z.bak`);
	const run = (command: string, ...rest: string[]) => scrubCommand(command, rest, config, deps);
	const said = () => logs.join("\n");
	const saved = () => readScrubFile(statePath).state;
	const baks = () => readdirSync(dir).filter((n) => n.endsWith(".bak"));
	return { dir, statePath, config, deps, save, bak, run, said, saved, baks };
}

describe("a state file that is gone while an earlier one is there", () => {
	it("isn't read as empty, and the refusal names the newest earlier file", () => {
		const w = world();
		w.bak(state(), 1);
		const newest = w.bak(state(), 2);
		const read = new ScrubStore(w.statePath).read();
		expect(read.ok).toBe(false);
		expect((read as { gone?: string }).gone).toContain(`sudo gh-broker scrub import ${newest}`);
	});

	it("is seen although an empty state was read and remembered before", () => {
		const w = world();
		const store = new ScrubStore(w.statePath);
		expect(store.read().ok).toBe(true);
		w.bak(state());
		expect(store.read().ok).toBe(false);
	});

	it("names the newest dated file, not a copy made by hand", async () => {
		const w = world();
		const dated = w.bak(state({ clockFloorMs: T0 + 5_000_000 }));
		w.save(state(), `${w.statePath}.old.bak`);
		expect((new ScrubStore(w.statePath).read() as { gone?: string }).gone).toContain(`an earlier one is here: ${dated}.`);
		await w.run("reset");
		expect(w.saved().clockFloorMs).toBe(T0 + 5_000_000);
	});

	it("names a copy made by hand when there is no dated file", () => {
		const w = world();
		const copy = w.save(state(), `${w.statePath}.bak`);
		expect((new ScrubStore(w.statePath).read() as { gone?: string }).gone).toContain(`an earlier one is here: ${copy}.`);
	});

	it("says that the newest name is ahead of the clock, and names the one before it", () => {
		const w = world();
		const older = w.bak(state());
		const later = w.save(state(), `${w.statePath}.2126-01-01T00-00-00-000Z.bak`);
		expect((new ScrubStore(w.statePath).read() as { gone?: string }).gone).toContain(
			`${later} (its name is ahead of the clock; the one before it is ${older})`
		);
	});

	it("refuses a write after an empty state was remembered, and makes no file", () => {
		const w = world();
		const store = new ScrubStore(w.statePath);
		const empty = store.read();
		if (!empty.ok) throw new Error("unreadable");
		w.bak(state());
		expect(store.read().ok).toBe(false);
		expect(() => store.write(empty.state)).toThrow();
		expect(existsSync(w.statePath)).toBe(false);
	});

	it("is logged once", () => {
		const w = world();
		w.bak(state());
		const store = new ScrubStore(w.statePath);
		store.read();
		store.read();
		expect(vi.mocked(console.error).mock.calls.filter(([line]) => String(line).includes("state file is gone"))).toHaveLength(1);
	});

	it("is reset although an earlier file can't be read, which is named", async () => {
		const w = world();
		w.bak(state({ clockFloorMs: T0 + 5_000_000 }), 1);
		const folder = `${w.statePath}.2026-12-02T00-00-00-000Z.bak`;
		mkdirSync(folder);
		await w.run("reset");
		expect(w.saved().clockFloorMs).toBe(T0 + 5_000_000);
		expect(w.said()).toContain(`skipped ${folder}, which can't be read (EISDIR).`);
	});

	it("is the reason another root command gives", async () => {
		const w = world();
		w.bak(state());
		await expect(w.run("batch-revoke", "grant-1")).rejects.toThrow(/no readable scrub state at .*: its state file is gone/);
	});

	it("refuses calls with what root has to run", async () => {
		const w = world();
		const kept = w.bak(state());
		const wiring = await createScrub(w.config, secrets as any, async (name) => (name.endsWith("holding") ? 2 : 1), {
			gate: new OtpGate(w.config, secrets as any),
			github: {} as ScrubGithub,
			resolveLogin: async () => "repo-scrub"
		});
		await wiring.settleIds();
		await expect(wiring.service!.handle({ action: "session_status" }, { user: "repo", connection: "c1" })).rejects.toThrow(
			`its state file is gone, but an earlier one is here: ${kept}`
		);
	});

	it("is worked on by import, which keeps the recorded time", async () => {
		const w = world();
		const older = w.bak(state(), 1);
		const kept = w.bak(state({ clockFloorMs: T0 + 5_000_000 }), 2);
		await w.run("import", older);
		expect(w.saved().clockFloorMs).toBe(T0 + 5_000_000);
		expect(existsSync(kept)).toBe(true);
	});

	it("is worked on by reset, which takes the time and the unfinished chains from the newest readable one", async () => {
		const w = world();
		const kept = w.bak(state({ clockFloorMs: T0 + 5_000_000, scrubs: scrubs([chain()]) }), 1);
		writeFileSync(`${w.statePath}.2026-12-02T00-00-00-000Z.bak`, "{");
		await w.run("reset");
		expect(w.saved().clockFloorMs).toBe(T0 + 5_000_000);
		expect(w.said()).toContain("not in the new state: example-org/repo, scrub scrub-1, phase moved-out");
		expect(w.said()).toContain(`To undo: sudo gh-broker scrub import ${kept}`);
	});

	it("is not cleared of its holding lock: lock-clear refuses", async () => {
		const w = world();
		w.bak(state({ scrubs: scrubs([chain()], { scrubId: "scrub-1", acquiredAt: iso(T0) }) }));
		await expect(lockClearCommand(["scrub-1"], w.config, w.deps)).rejects.toThrow(/no readable scrub state .*state file is gone/);
		expect(w.deps.holdingMarkerDelete).not.toHaveBeenCalled();
	});
});

describe("a missing state file at a first start", () => {
	it("is a fresh state in an empty folder, and in one that doesn't exist yet", () => {
		const w = world();
		expect(readScrubFile(w.statePath).status).toBe("missing");
		expect(readScrubFile(join(w.dir, "later", "scrub-state.json")).status).toBe("missing");
		expect(new ScrubStore(w.statePath).read().ok).toBe(true);
	});

	it("is refused while the folder can't be listed, naming the folder and what is needed", () => {
		const w = world();
		const store = new ScrubStore(w.statePath);
		chmodSync(w.dir, 0o300);
		try {
			const read = store.read() as { ok: boolean; gone?: string };
			expect(read.ok).toBe(false);
			expect(read.gone).toContain(`the folder ${w.dir} can't be listed (EACCES)`);
			expect(read.gone).toContain("The service user needs read and search permission");
		} finally {
			chmodSync(w.dir, 0o700);
		}
		expect(store.read().ok).toBe(true);
	});

	it("is refused when the listing fails once, and read again on the next call", () => {
		const w = world();
		const store = new ScrubStore(w.statePath);
		fault.list = true;
		expect(store.read()).toMatchObject({ ok: false, busy: "EIO" });
		fault.list = false;
		expect(store.read().ok).toBe(true);
	});
});

describe("a write that fails after the old file was moved aside", () => {
	const full = () => {
		throw new Error("disk full");
	};

	it("moves the old file back", async () => {
		const w = world();
		w.save(state({ scrubs: scrubs([chain()]) }));
		const before = readFileSync(w.statePath, "utf8");
		w.deps.writeStore = full;
		await expect(w.run("reset")).rejects.toThrow("disk full. The previous state file is back in place.");
		expect(readFileSync(w.statePath, "utf8")).toBe(before);
		expect(w.baks()).toEqual([]);
	});

	it("names the moved file when it can't be moved back", async () => {
		const w = world();
		w.save(state());
		w.deps.writeStore = full;
		w.deps.rename = (from: string, to: string) => {
			if (from.endsWith(".bak")) throw new Error("no");
			renameSync(from, to);
		};
		await expect(w.run("reset")).rejects.toThrow(/disk full\. The previous state is at (\S+): sudo gh-broker scrub import \1/);
		expect(w.baks()).toHaveLength(1);
	});
});

describe("what reset and import leave behind", () => {
	it("lists only the unfinished chains the new state doesn't have", async () => {
		const w = world();
		w.save(
			state({
				scrubs: scrubs([
					chain(),
					chain({ oldId: 12, oldName: "example-org/other", nonce: "nonce-2" }),
					chain({ oldId: 13, oldName: "example-org/done", nonce: "nonce-3", phase: "finished" })
				])
			})
		);
		const from = w.save(state({ scrubs: scrubs([chain()]) }), join(w.dir, "from.json"));
		await w.run("import", from);
		expect(w.said()).toContain("not in the new state: example-org/other, scrub scrub-1, phase moved-out");
		expect(w.said()).not.toMatch(/state: example-org\/(repo|done),/);
		expect(w.said()).toMatch(/To undo: sudo gh-broker scrub import \S+\.bak/);
	});

	it("says when it can't tell, because the state from before can't be read", async () => {
		const w = world();
		writeFileSync(w.statePath, "{");
		await w.run("reset");
		expect(w.said()).toMatch(/can't be said which unfinished scrubs are gone\. It is at \S+\.bak\./);
	});

	it("drops the imported reservation and says so", async () => {
		const w = world();
		const from = w.save(state({ reservation }), join(w.dir, "from.json"));
		await w.run("import", from);
		expect(w.saved().reservation).toBeNull();
		expect(w.said()).toContain("the reservation in that file was dropped.");
	});

	it("ends an imported grant that only looks expired", async () => {
		const w = world();
		const from = w.save(state({ grants: [grant(T0 - 1000)] }), join(w.dir, "from.json"));
		await w.run("import", from);
		expect(w.saved().grants[0]!.revoked).toBe("import");
	});
});

describe("a start", () => {
	const wire = (w: ReturnType<typeof world>, resolve: () => Promise<number | undefined>) =>
		createScrub(w.config, secrets as any, resolve, {
			gate: new OtpGate(w.config, secrets as any),
			github: {} as ScrubGithub,
			resolveLogin: async () => "repo-scrub"
		});

	it("ends a grant that only looks expired, so it can't come back with the clock put right", async () => {
		const w = world();
		w.save(state({ grants: [grant(T0 + 1000)] }));
		let next = 0;
		const wiring = await wire(w, async () => ++next);
		await wiring.service!.handle({ action: "session_status" }, { user: "repo", connection: "c1" }).catch(() => {});
		expect(w.saved().grants[0]!.revoked).toBe("connection");
	});

	it("logs that a later id check worked, and nothing when the first one did", async () => {
		vi.useFakeTimers();
		const lines = () => vi.mocked(console.error).mock.calls.filter(([line]) => String(line).includes("resolved on a new try"));
		let up = true;
		let next = 0;
		const resolve = async () => (up ? ++next : undefined);
		const first = await wire(world(), resolve);
		vi.spyOn(first.service!, "start").mockImplementation(() => {});
		first.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(lines()).toEqual([]);
		up = false;
		const later = await wire(world(), resolve);
		vi.spyOn(later.service!, "start").mockImplementation(() => {});
		later.start();
		await vi.advanceTimersByTimeAsync(0);
		up = true;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(lines()).toHaveLength(1);
	});
});
