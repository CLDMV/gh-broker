/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-cli-flags.test.vitest.mts
 *	@Date: 2026-12-22T00:00:00-08:00 (1797926400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T00:00:00-08:00 (1797926400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Every `gh-broker scrub <command>` through runCli (#352): `-h` / `--help` prints the
 * command's usage and runs nothing, and an unknown flag, an extra word or a flag with no
 * value is refused before the store is read or written. Every documented form still runs.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../src/cli/cli.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";

const ROOT = join(process.cwd(), "tmp", "scrub-cli-flags-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();
const REPO = "example-org/repo";
let n = 0;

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
	oldName: REPO,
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

const grant = {
	grantId: "grant-1",
	step: "delete",
	scrubId: "scrub-1",
	session: "sess-1",
	connectionId: "c1a2b3c4d5e6f7a8",
	tokenHash: hashToken("tok-1"),
	createdAt: iso(T0),
	expiresAt: iso(T0 + 86_400_000),
	agent: "repo",
	items: [{ id: 11, name: REPO, status: "ready", destructionSet: { ...emptySet, pullRequests: 0 } }]
};

const claim = { number: 3, intent: "rebuild", at: iso(T0) };
const pending = { "pending:node-9": { originalNumber: 4, resolution: "in-holding", createdAt: iso(T0) } };

const stateOf = (chains: Array<Record<string, unknown>>): ScrubState =>
	({
		...emptyScrubState(T0),
		scrubs: {
			"scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) }, chains }
		},
		grants: [grant]
	}) as unknown as ScrubState;

/** CLI deps over a real scrub store in a scratch folder, with the store effects spied. */
function harness(state: ScrubState, over: Record<string, unknown> = {}) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	writeScrubFile(statePath, state, OWNER);
	const readStore = vi.fn((path: string) => readScrubFile(path));
	const writeStore = vi.fn((path: string, s: ScrubState, expected: string) => writeScrubFile(path, s, OWNER, { expected }));
	const rename = vi.fn((from: string, to: string) => renameSync(from, to));
	const holdingIssueCount = vi.fn(async () => 0);
	const identity = vi.fn(async () => undefined);
	const { d, out, err } = makeDeps({
		readConfig: () => ({ otp: { statePath: join(dir, "otp-state.json") } }),
		now: () => T0,
		readStore,
		writeStore,
		rename,
		readArchive: () => "ARCHIVE-TEXT",
		holdingIssueCount,
		holdingMarkerRead: async () => undefined,
		holdingMarkerWrite: async () => {},
		audit: vi.fn(),
		identity,
		holdingRepoId: async () => 22,
		issueNodeById: async (id: string) => ({ nodeId: id, number: 4, repoDatabaseId: 11 }),
		issueOrigin: async (id: string) => ({ nodeId: id, number: 1, repoDatabaseId: 22, createdAt: iso(T0), from: [11] }),
		holdingIssuesAt: async () => [{ nodeId: "node-77", number: 4, from: [11] }],
		...over
	});
	const bytes = (): string => readFileSync(statePath, "utf8");
	return { d, out, err, readStore, writeStore, rename, holdingIssueCount, identity, bytes, before: bytes() };
}

const full = (): ScrubState => stateOf([chain({ claim, movedOut: pending })]);

const COMMANDS: Array<[string, string[]]> = [
	["reset", []],
	["import", ["some-file"]],
	["resume", [REPO, "--after-batch"]],
	["resolve", [REPO, "node-9", "--not-transferred"]],
	["waive", [REPO, "variables", "TOKEN_A", "--reason", "owner confirmed"]],
	["lock-clear", ["scrub-1"]],
	["retire", [REPO]],
	["show-archive", [REPO]],
	["show-snapshot", [REPO]],
	["batch-revoke", ["grant-1"]]
];

describe("-h and --help print usage and run nothing", () => {
	for (const flag of ["--help", "-h"]) {
		it.each(COMMANDS)(`scrub %s ... ${flag}`, async (command, args) => {
			const h = harness(full(), { isRoot: () => false, readConfig: () => Promise.reject(new Error("the config must not be read")) });
			expect(await runCli(["scrub", command, ...args, flag], h.d)).toBe(0);
			expect(h.out.join("\n")).toContain(`Usage: sudo gh-broker scrub ${command}`);
			expect(h.err).toEqual([]);
			expect(h.readStore).not.toHaveBeenCalled();
			expect(h.writeStore).not.toHaveBeenCalled();
			expect(h.rename).not.toHaveBeenCalled();
			expect(h.holdingIssueCount).not.toHaveBeenCalled();
			expect(h.bytes()).toBe(h.before);
		});
	}

	it("with the flag alone, after the command", async () => {
		const h = harness(full());
		expect(await runCli(["scrub", "reset", "--help"], h.d)).toBe(0);
		expect(h.bytes()).toBe(h.before);
		expect(h.rename).not.toHaveBeenCalled();
	});
});

describe("flags and words a command doesn't take are refused before any state is touched", () => {
	const REFUSED: Array<[string, string[], RegExp]> = [
		["reset with a word", ["reset", "now"], /unexpected extra argument "now"/],
		["reset with a flag", ["reset", "--force"], /unknown flag "--force"/],
		["import with an unknown flag", ["import", "some-file", "--force"], /unknown flag "--force"/],
		["import with two files", ["import", "a", "b"], /unexpected extra argument "b"/],
		["resume with an unknown flag", ["resume", REPO, "--after-batch", "--typo"], /unknown flag "--typo"/],
		["resume with an extra word", ["resume", REPO, "--after-batch", "extra"], /unexpected extra argument "extra"/],
		["resume with a flag twice", ["resume", REPO, "--after-batch", "--after-batch"], /--after-batch was given twice/],
		["resolve with a missing value", ["resolve", REPO, "node-9", "--adopted"], /--adopted needs a value/],
		["resolve taking a flag as the value", ["resolve", REPO, "node-9", "--adopted", "--typo"], /--adopted needs a value/],
		["resolve with an extra word", ["resolve", REPO, "node-9", "--not-transferred", "extra"], /unexpected extra argument "extra"/],
		[
			"waive with an unquoted reason",
			["waive", REPO, "variables", "TOKEN_A", "--reason", "owner", "confirmed"],
			/unexpected extra argument "confirmed"/
		],
		["waive with no reason value", ["waive", REPO, "variables", "TOKEN_A", "--reason"], /--reason needs a value/],
		["waive taking a flag as the reason", ["waive", REPO, "variables", "TOKEN_A", "--reason", "--typo"], /--reason needs a value/],
		["waive with a reason twice", ["waive", REPO, "variables", "TOKEN_A", "--reason", "a", "--reason", "b"], /--reason was given twice/],
		["waive with an unknown flag", ["waive", REPO, "variables", "TOKEN_A", "--reason", "a", "--typo"], /unknown flag "--typo"/],
		["lock-clear with an extra word", ["lock-clear", "scrub-1", "extra"], /unexpected extra argument "extra"/],
		["lock-clear with an unknown flag", ["lock-clear", "scrub-1", "--force"], /unknown flag "--force"/],
		["retire with an unknown flag", ["retire", REPO, "--typo"], /unknown flag "--typo"/],
		["retire with an extra word", ["retire", REPO, "other"], /unexpected extra argument "other"/],
		["show-archive with an extra word", ["show-archive", REPO, "other"], /unexpected extra argument "other"/],
		["show-snapshot with an unknown flag", ["show-snapshot", REPO, "--raw"], /unknown flag "--raw"/],
		["batch-revoke with an extra word", ["batch-revoke", "grant-1", "extra"], /unexpected extra argument "extra"/],
		// a flag's value is never one of the command's words
		["resolve with a value but no record", ["resolve", REPO, "--adopted", "node-9"], /name the chain and the record/],
		["resolve with a value standing in for claim", ["resolve", REPO, "--adopted", "claim"], /name the chain and the record/],
		["resolve with a switch but no record", ["resolve", REPO, "--not-transferred"], /name the chain and the record/],
		[
			"waive with the reason standing in for the item",
			["waive", REPO, "variables", "--reason", "TOKEN_A"],
			/usage: sudo gh-broker scrub waive/
		],
		// values that aren't values
		["resolve with an empty node id", ["resolve", REPO, "node-9", "--adopted", ""], /--adopted needs a value/],
		["resolve with a node id that starts with -", ["resolve", REPO, "node-9", "--adopted", "-node"], /--adopted needs a value/],
		["waive with an empty reason", ["waive", REPO, "variables", "TOKEN_A", "--reason", ""], /--reason needs a value/],
		["waive with a blank reason", ["waive", REPO, "variables", "TOKEN_A", "--reason", "  "], /--reason needs a value/],
		// contradictory or ignored combinations
		["resolve with both outcomes", ["resolve", REPO, "node-9", "--adopted", "node-77", "--not-transferred"], /give one outcome/],
		["resolve claim with --not-transferred", ["resolve", REPO, "claim", "--not-transferred"], /takes no outcome flag/],
		["resolve claim with --adopted", ["resolve", REPO, "claim", "--adopted", "node-7"], /takes no outcome flag/],
		["resume with two modes", ["resume", REPO, "--after-batch", "--after-squat"], /name the chain and one mode/]
	];

	it.each(REFUSED)("%s", async (_name, argv, message) => {
		const h = harness(full());
		expect(await runCli(["scrub", ...argv], h.d)).toBe(1);
		expect(h.err.join("\n")).toMatch(message);
		expect(h.readStore).not.toHaveBeenCalled();
		expect(h.writeStore).not.toHaveBeenCalled();
		expect(h.rename).not.toHaveBeenCalled();
		expect(h.holdingIssueCount).not.toHaveBeenCalled();
		expect(h.identity).not.toHaveBeenCalled();
		expect(h.bytes()).toBe(h.before);
	});
});

describe("the documented forms still run", () => {
	const read = (h: ReturnType<typeof harness>): ScrubState =>
		readScrubFile(join(h.d.readConfig().otp.statePath, "..", "scrub-state.json")).state;

	it("resume <chain> --after-squat", async () => {
		const halt = { at: iso(T0), reason: "a squatter", kind: "squat" };
		const h = harness(stateOf([chain({ halt })]));
		expect(await runCli(["scrub", "resume", REPO, "--after-squat"], h.d)).toBe(0);
		expect(read(h).scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
	});

	it("resolve <chain> <record> --adopted <node id>", async () => {
		const h = harness(full(), { issueNodeById: async () => undefined });
		expect(await runCli(["scrub", "resolve", REPO, "node-9", "--adopted", "node-77"], h.d)).toBe(0);
		expect(Object.keys(read(h).scrubs["scrub-1"]!.chains[0]!.movedOut)).toEqual(["node-77"]);
	});

	it("resolve <chain> <record> --not-transferred", async () => {
		const h = harness(full());
		expect(await runCli(["scrub", "resolve", REPO, "node-9", "--not-transferred"], h.d)).toBe(0);
		expect(read(h).scrubs["scrub-1"]!.chains[0]!.movedOut).toEqual({});
	});

	it("resolve <chain> claim", async () => {
		const h = harness(full());
		expect(await runCli(["scrub", "resolve", REPO, "claim"], h.d)).toBe(0);
		expect(read(h).scrubs["scrub-1"]!.chains[0]!.claim).toBeNull();
	});

	it("waive <chain> <kind> <item> --reason <text> with a quoted reason", async () => {
		const failed = { restoreFailures: { variables: [{ item: "TOKEN_A", status: 403 }] } };
		const h = harness(stateOf([chain(failed)]));
		expect(await runCli(["scrub", "waive", REPO, "variables", "TOKEN_A", "--reason", "owner confirmed"], h.d)).toBe(0);
		expect(read(h).scrubs["scrub-1"]!.chains[0]!.waivedItems.variables).toEqual([
			{ item: "TOKEN_A", reason: "owner confirmed", by: "root" }
		]);
	});

	it("flags before the words: waive, resolve and resume", async () => {
		const failed = { restoreFailures: { variables: [{ item: "TOKEN_A", status: 403 }] } };
		const w = harness(stateOf([chain(failed)]));
		expect(await runCli(["scrub", "waive", "--reason", "owner confirmed", REPO, "variables", "TOKEN_A"], w.d)).toBe(0);
		expect(read(w).scrubs["scrub-1"]!.chains[0]!.waivedItems.variables).toEqual([
			{ item: "TOKEN_A", reason: "owner confirmed", by: "root" }
		]);

		const a = harness(full(), { issueNodeById: async () => undefined });
		expect(await runCli(["scrub", "resolve", "--adopted", "node-77", REPO, "node-9"], a.d)).toBe(0);
		expect(Object.keys(read(a).scrubs["scrub-1"]!.chains[0]!.movedOut)).toEqual(["node-77"]);

		const n = harness(full());
		expect(await runCli(["scrub", "resolve", "--not-transferred", REPO, "node-9"], n.d)).toBe(0);
		expect(read(n).scrubs["scrub-1"]!.chains[0]!.movedOut).toEqual({});

		const halt = { at: iso(T0), reason: "a squatter", kind: "squat" };
		const r = harness(stateOf([chain({ halt })]));
		expect(await runCli(["scrub", "resume", "--after-squat", REPO], r.d)).toBe(0);
		expect(read(r).scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
	});

	it("lock-clear, retire, batch-revoke, show-archive", async () => {
		const h = harness(stateOf([chain()]));
		expect(await runCli(["scrub", "show-archive", REPO], h.d)).toBe(0);
		expect(await runCli(["scrub", "batch-revoke", "grant-1"], h.d)).toBe(0);
		expect(await runCli(["scrub", "lock-clear", "scrub-1"], h.d)).toBe(0);
		expect(await runCli(["scrub", "retire", REPO], h.d)).toBe(0);
		expect(read(h).scrubs["scrub-1"]!.chains[0]!.phase).toBe("aborted");
	});

	it("import <file> and reset", async () => {
		const h = harness(full());
		const file = join(ROOT, `import-${n++}.json`);
		writeScrubFile(file, stateOf([chain()]), OWNER);
		expect(await runCli(["scrub", "import", file], h.d)).toBe(0);
		expect(await runCli(["scrub", "reset"], h.d)).toBe(0);
		expect(read(h).scrubs).toEqual({});
	});
});
