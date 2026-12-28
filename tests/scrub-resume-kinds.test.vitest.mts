/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-resume-kinds.test.vitest.mts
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
 * Root's `resume` per halt kind: each flag takes only its own halts, and `--after-squat` starts over a recreated repo
 * that is gone, only when it is really gone and nothing that was moved back would be lost.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { realDeps } from "../src/cli/real-deps.ts";
import { restartedRecreate } from "../src/scrub/settle.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { ChainRecord, HaltRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

const owners = vi.hoisted(() => ({
	list: [] as Array<{ id: number; fullName: string }>,
	login: "",
	asked: [] as Array<[string, boolean]>
}));
vi.mock("@octokit/core", () => ({ Octokit: class {} }));
vi.mock("../src/scrub/github.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/scrub/github.ts")>()),
	scrubGithub: () => ({
		authenticatedLogin: async () => owners.login,
		ownerRepoList: async (owner: string, isOrg: boolean) => {
			owners.asked.push([owner, isOrg]);
			return owners.list;
		}
	})
}));

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	delete process.env.GH_BROKER_CONFIG;
});
afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const AT = iso(T0);

type Harness = ReturnType<typeof restoreHarness>;
type Flag = "--accept-shift" | "--after-squat" | "--after-batch";

const built = (over: Partial<ChainRecord> = {}, gh: Partial<ScrubGithub> = {}): Harness =>
	restoreHarness(scrubFixture([chain({ movedOut: {}, ...over })]), gh);
const stored = (h: Harness): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
/** The stored values of the fields `expected` names, to compare whole: an empty record must be empty. */
const fields = (h: Harness, expected: object): Record<string, unknown> => {
	const c = stored(h) as unknown as Record<string, unknown>;
	return Object.fromEntries(Object.keys(expected).map((key) => [key, c[key]]));
};
const kinds = (h: Harness): string[] => {
	const c = stored(h);
	return [c.halt, ...(c.haltMore ?? [])].flatMap((x) => (x ? [x.kind] : []));
};

/** Root's side of the harness: what GitHub says about the name and about the owner's repo list. */
function root(
	h: Harness,
	opts: {
		identity?: () => Promise<{ id: number; fullName: string } | undefined>;
		listed?: () => Promise<unknown>;
		node?: (id: string) => Promise<{ nodeId: string; number: number; repoDatabaseId: number } | undefined>;
	} = {}
) {
	const out: string[] = [];
	const identity = vi.fn(opts.identity ?? (async () => undefined));
	const ownerListHas = vi.fn(opts.listed ?? (async () => ({ present: false, complete: true })));
	const issueNodeById = vi.fn(opts.node ?? (async (nodeId: string) => ({ nodeId, number: 1, repoDatabaseId: 22 })));
	const deps = {
		holdingRepoId: async () => 22,
		issueNodeById,
		log: (line: string) => void out.push(line),
		error: (line: string) => void out.push(line),
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		identity,
		ownerListHas,
		issueAt: async () => undefined,
		audit: () => {}
	};
	const run = (command: string, ...args: string[]) =>
		scrubCommand(command, [REPO, ...args], { otp: { statePath: join(h.dir, "otp.json") } } as never, deps as never);
	return { out, identity, ownerListHas, issueNodeById, run, resume: (flag: Flag) => run("resume", flag), text: () => out.join("\n") };
}

const halt = (kind: HaltRecord["kind"], more: Partial<HaltRecord> = {}): HaltRecord => ({ at: AT, reason: `why ${kind}`, kind, ...more });
const gone = () => halt("gone", { expected: 8, intent: "transfer-back" });
const shift = (intent: HaltRecord["intent"] = "transfer-back") =>
	halt("shift", { intent, expected: 8, landed: 9, originalNumber: 8, nodeId: "node-9" });
const halted = (...list: HaltRecord[]): Partial<ChainRecord> => ({ halt: list[0]!, haltMore: list.slice(1) });
const unproven: Partial<ChainRecord> = { phase: "deleted", newId: null, create: { attempted: AT, confirmed: null } };
const onboarding = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: AT };

describe("each flag takes only its own halts", () => {
	const flags: Record<string, Flag> = {
		shift: "--accept-shift",
		foreign: "--accept-shift",
		squat: "--after-squat",
		"batch-refused": "--after-batch"
	};
	const make = (kind: string): HaltRecord => (kind === "shift" ? shift() : halt(kind as HaltRecord["kind"], { expected: 8 }));

	it.each([
		["shift", "batch-refused"],
		["foreign", "squat"],
		["squat", "batch-refused"]
	])("%s and %s, lifted in either order", async (first, second) => {
		for (const [one, other] of [
			[first, second],
			[second, first]
		] as const) {
			for (const order of [
				[first, second],
				[second, first]
			]) {
				const h = built({ ...unproven, ...halted(...order.map(make)) });
				const r = root(h);
				await expect(r.resume(flags[one]!)).resolves.toBe(0);
				expect(kinds(h)).toEqual([other]);
				expect(r.text()).toContain(`still halted: why`);
				expect(r.text()).toContain(`sudo gh-broker scrub resume ${REPO} ${flags[other]!}`);
			}
		}
	});

	it("--accept-shift takes one halt about the numbers at a time", async () => {
		const h = built(halted(gone(), halt("foreign", { expected: 9, nodeId: "node-7" })));
		const r = root(h);
		await expect(r.resume("--accept-shift")).resolves.toBe(0);
		expect(kinds(h)).toEqual(["foreign"]);
		expect(stored(h).offset).toBe(1);
		expect(r.text()).toContain(`still halted: why foreign — sudo gh-broker scrub resume ${REPO} --accept-shift`);
	});

	it("prints the reason of every halt it lifts, and that a batch refusal wasn't checked again", async () => {
		const h = built(halted(halt("batch-refused")));
		const r = root(h);
		await expect(r.resume("--after-batch")).resolves.toBe(0);
		expect(r.out).toContain("lifted batch-refused (not checked again): why batch-refused");
	});
});

describe("--after-batch on a changed identity, between the delete and the recreate", () => {
	const between: Partial<ChainRecord> = {
		phase: "deleted",
		newId: null,
		create: { attempted: null, confirmed: null },
		...halted(halt("batch-identity"))
	};

	it("lifts the halt when nothing is at the name", async () => {
		const h = built(between);
		await expect(root(h).resume("--after-batch")).resolves.toBe(0);
		expect(kinds(h)).toEqual([]);
	});

	it("refuses while a repo is at the name", async () => {
		const h = built(between);
		const r = root(h, { identity: async () => ({ id: 11, fullName: REPO }) });
		await expect(r.resume("--after-batch")).rejects.toThrow(/expected no repo there, got id 11/);
		expect(kinds(h)).toEqual(["batch-identity"]);
	});
});

describe("the recreated repo is gone", () => {
	const recorded: Partial<ChainRecord> = {
		offset: 1,
		foreign: [{ number: 3, at: AT }],
		placeholders: ["ph-1"],
		restoreKinds: { labels: ["bug"] },
		waivedItems: { actions: [{ item: "actions", reason: "off", by: "root" }] },
		restoreFailures: { teams: [{ item: "infra", status: 409 }] },
		secretAccess: { at: AT, done: [] },
		onboarding,
		settingsDiffAt: AT,
		claim: { number: 8, intent: "placeholder", at: AT },
		create: { attempted: AT, confirmed: AT, proofId: "proof-1", attempts: [{ at: AT, nonce: "nonce-a" }] }
	};
	const cleared = {
		phase: "deleted",
		newId: null,
		create: { attempted: null, confirmed: null, attempts: [{ at: AT, nonce: "nonce-a" }] },
		claim: null,
		nextNumber: 1,
		offset: 0,
		foreign: [],
		placeholders: [],
		restoreKinds: {},
		waivedItems: {},
		restoreFailures: {},
		secretAccess: null,
		onboarding: null,
		settingsDiffAt: null
	};

	it.each(["deleted", "created", "walked", "restored", "actions-on"] as const)("starts over from %s, with no halt", async (phase) => {
		const h = built({ ...recorded, phase });
		const r = root(h);
		await expect(r.resume("--after-squat")).resolves.toBe(0);
		expect(fields(h, cleared)).toEqual(cleared);
		expect(stored(h).create.proofId).toBeUndefined();
		expect(r.ownerListHas.mock.calls).toEqual([[REPO, 42, undefined]]);
		expect(h.manual()).toContain("the recreated repo (id 42) is gone; the chain is back in deleted");
	});

	it("starts over under a quieting halt", async () => {
		const h = built({ phase: "deleted", ...halted(halt("squat", { label: "create-quieting" })) });
		await expect(root(h).resume("--after-squat")).resolves.toBe(0);
		expect(kinds(h)).toEqual([]);
		expect(stored(h).newId).toBeNull();
	});

	it("starts over and leaves a batch halt standing, with its command", async () => {
		const h = built(halted(halt("batch-refused")));
		const r = root(h);
		await expect(r.resume("--after-squat")).resolves.toBe(0);
		expect(kinds(h)).toEqual(["batch-refused"]);
		expect(stored(h).newId).toBeNull();
		expect(r.text()).toContain(`sudo gh-broker scrub resume ${REPO} --after-batch`);
	});

	it("then takes repo_create again", async () => {
		// The repo that was just created, as GitHub shows it: the description is the one the create sent.
		let description: string | null = null;
		const repoFacts = vi.fn(async () => ({ id: 43, fullName: REPO, private: true, createdAt: AT, hasDiscussions: false, description }));
		const repoCreate = vi.fn(async (_name: string, meta: { description?: string | null }) => {
			description = meta.description ?? null;
			return { id: 43, fullName: REPO };
		});
		const sessions = chain().sessions.map((s) => ({
			...s,
			declared: { ...s.declared, create: 2 },
			remaining: { ...s.remaining, create: 2 }
		}));
		const h = built({ sessions }, { identity: vi.fn(async () => undefined), repoCreate, repoFacts });
		await expect(root(h).resume("--after-squat")).resolves.toBe(0);
		await expect(h.call(actionArgs({ action: "repo_create" }))).resolves.toMatchObject({ repoId: 43, phase: "created" });
		expect(stored(h).newId).toBe(43);
	});

	/** A refusal that leaves the chain as it was. */
	const refused = async (h: Harness, r: ReturnType<typeof root>, message: RegExp) => {
		const before = stored(h);
		await expect(r.resume("--after-squat")).rejects.toThrow(message);
		expect(stored(h)).toEqual(before);
	};

	it("isn't gone while the owner's repo list has its id", async () => {
		const h = built();
		await refused(h, root(h, { listed: async () => ({ present: true, complete: true }) }), /is still in the owner's repo list/);
	});

	it("isn't gone when the two reads of the owner's list differ", async () => {
		const h = built();
		await refused(h, root(h, { listed: async () => ({ present: false, complete: false }) }), /changed between two reads/);
	});

	it("isn't gone when the owner's list can't be read", async () => {
		const h = built();
		const listed = async () => {
			throw new Error("rate limit");
		};
		await refused(h, root(h, { listed }), /rate limit/);
	});

	it("isn't gone when the name can't be read", async () => {
		const h = built();
		const identity = async () => {
			throw Object.assign(new Error("HTTP 403"), { status: 403 });
		};
		await refused(h, root(h, { identity }), /403/);
	});

	it("isn't gone when it was renamed or transferred, which the old name redirects to", async () => {
		const h = built();
		const r = root(h, { identity: async () => ({ id: 42, fullName: "example-org/renamed" }) });
		await refused(h, r, /example-org\/renamed \(id 42\) answers at the name, so nothing is started over/);
		expect(r.ownerListHas).not.toHaveBeenCalled();
	});

	it("isn't started over when the name is taken by the time of the save", async () => {
		const h = built();
		let reads = 0;
		const identity = async () => (reads++ === 0 ? undefined : { id: 99, fullName: REPO });
		await refused(h, root(h, { identity }), /\(id 99\) answers at the name/);
	});

	it("says which repo answers when another one is at the name", async () => {
		const h = built();
		await refused(h, root(h, { identity: async () => ({ id: 99, fullName: REPO }) }), /\(id 99\) answers at the name/);
	});

	it("is not looked for on a chain that was never recreated", async () => {
		const h = built(unproven);
		const r = root(h);
		await refused(h, r, /is not halted/);
		expect(r.ownerListHas).not.toHaveBeenCalled();
	});

	it.each<[string, Partial<ChainRecord>]>([
		["an issue was transferred back", { movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back" } } }],
		["an issue is rebuilt and its original waits", { movedOut: { "node-1": { originalNumber: 1, resolution: "rebuilt-pending" } } }],
		["a rebuild is recorded", { rebuilt: { "1": "new-1" } }],
		["a transferred issue landed on another number", halted(shift())]
	])("is refused when %s, naming retire", async (_name, over) => {
		const h = built(over);
		const r = root(h);
		await refused(h, r, /scrub retire example-org\/repo/);
		expect(r.ownerListHas).not.toHaveBeenCalled();
	});

	it.each([
		["foreign", halt("foreign", { expected: 8, nodeId: "node-7" })],
		["gone", gone()],
		["shift", shift("placeholder")]
	])("is refused while a %s halt stands, and works after --accept-shift", async (_kind, held) => {
		const h = built(halted(held));
		const r = root(h);
		await refused(h, r, /clear it first: sudo gh-broker scrub resume example-org\/repo --accept-shift/);
		await expect(r.resume("--accept-shift")).resolves.toBe(0);
		await expect(r.resume("--after-squat")).resolves.toBe(0);
		expect(stored(h)).toMatchObject({ newId: null, offset: 0, nextNumber: 1, foreign: [], placeholders: [] });
	});

	const sentBack = () =>
		built({
			movedOut: { "node-1": { originalNumber: 8, resolution: "in-holding" } },
			transfers: { "node-1": AT },
			claim: { number: 8, intent: "transfer-back", at: AT }
		});

	it.each<[string, number, RegExp | undefined]>([
		["is still in holding: its entry and the claim go", 22, undefined],
		["is not found in holding: refused, naming retire", 42, /not found in the holding repo.*scrub retire example-org\/repo/]
	])("an issue that was being moved into the gone repo %s", async (_name, repoDatabaseId, refusal) => {
		const h = sentBack();
		const r = root(h, { node: async () => ({ nodeId: "node-1", number: 3, repoDatabaseId }) });
		if (refusal) return await refused(h, r, refusal);
		await expect(r.resume("--after-squat")).resolves.toBe(0);
		expect(stored(h)).toMatchObject({ newId: null, claim: null });
		expect(stored(h).transfers).toBeUndefined();
	});

	it("is not held up by a rebuild that got no answer: the original is still in holding", async () => {
		const movedOut: ChainRecord["movedOut"] = { "node-1": { originalNumber: 8, resolution: "in-holding" } };
		const h = built({ movedOut, claim: { number: 8, intent: "rebuild", at: AT } });
		await expect(root(h).resume("--after-squat")).resolves.toBe(0);
		expect(stored(h)).toMatchObject({ claim: null, movedOut });
	});

	it("that can't be started over still has its squatter halt cleared, and says why", async () => {
		const movedOut: ChainRecord["movedOut"] = { "node-1": { originalNumber: 1, resolution: "transferred-back" } };
		const h = built({ movedOut, ...halted(halt("squat")) });
		const r = root(h);
		await expect(r.resume("--after-squat")).resolves.toBe(0);
		expect(kinds(h)).toEqual([]);
		expect(stored(h).newId).toBe(42);
		expect(r.text()).toMatch(/The recreated repo is gone and is not started over: .*scrub retire/);
	});
});

describe("a chain that starts over while a call runs", () => {
	it("is not root's doing: the command is refused while the call runs, and the call records nothing of the repo that is gone", async () => {
		let refused = "";
		const createVariable = vi.fn(async () => {
			refused = await root(h)
				.resume("--after-squat")
				.then(
					() => "ran",
					(err: Error) => err.message
				);
			// Past that refusal, a state with the chain started over must still not take what this call did.
			const state = h.store.read();
			state.scrubs["scrub-1"]!.chains[0] = restartedRecreate(state.scrubs["scrub-1"]!.chains[0]!);
			h.store.write(state);
		});
		const h: Harness = built({ onboarding }, { createVariable });
		const outcome = await h.call(actionArgs({ action: "settings_restore", kinds: ["variables"] })).then(
			() => "recorded",
			(err: Error) => err.message
		);
		expect(refused).toMatch(/a call of the broker is running/);
		expect(outcome).toMatch(/no longer open/);
		const untouched = { phase: "deleted", restoreKinds: {}, restoreFailures: {} };
		expect(fields(h, untouched)).toEqual(untouched);
	});
});

describe("root's read of the owner's repo list", () => {
	it.each([
		["Organization", "someone", true],
		["User", "someone", false],
		[undefined, "someone", true],
		[undefined, "Example-Org", false]
	] as const)("with the owner type %s and the login %s, asks as an organization: %s", async (ownerType, login, isOrg) => {
		const dir = mkdtempSync(join(tmpdir(), "gh-broker-resume-kinds-"));
		const secretsPath = join(dir, "secrets.json");
		writeFileSync(secretsPath, JSON.stringify({ "scrub-pat": "t" }), { mode: 0o600 });
		process.env.GH_BROKER_CONFIG = join(dir, "config.json");
		writeFileSync(
			process.env.GH_BROKER_CONFIG,
			JSON.stringify({
				scrub: { credential: "cred:scrub-pat", otpSeed: "cred:scrub-otp", holdingRepo: "example-org/holding" },
				secrets: { provider: "file", path: secretsPath },
				owners: {}
			})
		);
		owners.login = login;
		owners.list = [{ id: 42, fullName: REPO }];
		owners.asked.length = 0;
		try {
			const deps = realDeps();
			expect(deps.ownerListHas).toBeTypeOf("function");
			await expect(deps.ownerListHas(REPO, 42, ownerType)).resolves.toMatchObject({ present: true, complete: true });
			expect(owners.asked).toEqual([
				["example-org", isOrg],
				["example-org", isOrg]
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
