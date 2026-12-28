/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-cli-dispatch.test.vitest.mts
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
 * Every `gh-broker scrub <command>` that scrub.ts implements is reachable through `runCli`
 * (the allowlist in cli.ts), is listed in the usage text, and an async command's failure
 * comes back as an exit code instead of a rejected promise.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runCli, USAGE } from "../src/cli/cli.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";

const ROOT = join(process.cwd(), "tmp", "scrub-cli-dispatch-tests");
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
	items: [
		{
			id: 11,
			name: REPO,
			status: "ready",
			destructionSet: { ...emptySet, pullRequests: 0, discussions: 0, secrets: { repo: 0, environment: 0, dependabot: 0, codespaces: 0 } }
		}
	]
};

const stateOf = (chains: Array<Record<string, unknown>>, over: Record<string, unknown> = {}, holdingLock: unknown = null): ScrubState =>
	({
		...emptyScrubState(T0),
		scrubs: { "scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock, chains } },
		grants: [],
		...over
	}) as unknown as ScrubState;

/** CLI deps with a real scrub store in a scratch folder; `statePath` is what the commands read. */
function harness(state: ScrubState) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	writeScrubFile(statePath, state, OWNER);
	const { d, out, err } = makeDeps({
		readConfig: () => ({ otp: { statePath: join(dir, "otp-state.json") } }),
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, s: ScrubState, expected: string) => writeScrubFile(path, s, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		readArchive: () => "ARCHIVE-TEXT",
		holdingIssueCount: async () => 0,
		holdingMarkerRead: async () => undefined,
		holdingMarkerWrite: async () => {},
		audit: vi.fn(),
		identity: async (name: string) => (name === REPO ? { id: 11, fullName: REPO } : undefined)
	});
	return { d, out, err, dir, statePath, read: () => readScrubFile(statePath).state };
}

const batchHalt = {
	at: iso(T0),
	reason: "the repo still has issues (batch-refused)",
	kind: "batch-refused",
	grantId: "grant-1",
	item: `${REPO} (id 11)`
};
const lock = { scrubId: "scrub-1", acquiredAt: iso(T0) };

describe("every scrub command runs through runCli", () => {
	it("reset", async () => {
		const h = harness(stateOf([chain()], { grants: [grant] }));
		expect(await runCli(["scrub", "reset"], h.d)).toBe(0);
		expect(h.read().grants).toHaveLength(0);
	});

	it("import", async () => {
		const h = harness(emptyScrubState(T0));
		const file = join(h.dir, "aside.json");
		writeScrubFile(file, stateOf([chain()]), OWNER);
		expect(await runCli(["scrub", "import", file], h.d)).toBe(0);
		expect(Object.keys(h.read().scrubs)).toEqual(["scrub-1"]);
	});

	it("resume (async)", async () => {
		const h = harness(stateOf([chain({ halt: batchHalt })]));
		expect(await runCli(["scrub", "resume", REPO, "--after-batch"], h.d)).toBe(0);
		expect(h.read().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
	});

	it("resolve", async () => {
		const claim = { number: 3, intent: "rebuild", at: iso(T0) };
		const h = harness(stateOf([chain({ claim })]));
		expect(await runCli(["scrub", "resolve", REPO, "claim"], h.d)).toBe(0);
		expect(h.read().scrubs["scrub-1"]!.chains[0]!.claim).toBeNull();
	});

	it("waive (async)", async () => {
		const h = harness(stateOf([chain({ restoreFailures: { variables: [{ item: "TOKEN_A", status: 403 }] } })]));
		expect(await runCli(["scrub", "waive", REPO, "variables", "TOKEN_A", "--reason", "owner confirmed"], h.d)).toBe(0);
		expect(h.read().scrubs["scrub-1"]!.chains[0]!.waivedItems.variables).toHaveLength(1);
	});

	it("lock-clear (async)", async () => {
		const h = harness(stateOf([chain()], {}, lock));
		expect(await runCli(["scrub", "lock-clear", "scrub-1"], h.d)).toBe(0);
		expect(h.read().scrubs["scrub-1"]!.holdingLock).toBeNull();
	});

	it("retire", async () => {
		const h = harness(stateOf([chain()]));
		expect(await runCli(["scrub", "retire", REPO], h.d)).toBe(0);
		expect(h.read().scrubs["scrub-1"]!.chains[0]!.phase).toBe("aborted");
	});

	it("show-archive", async () => {
		const h = harness(stateOf([chain()]));
		expect(await runCli(["scrub", "show-archive", REPO], h.d)).toBe(0);
		expect(h.out).toContain("ARCHIVE-TEXT");
	});

	it("show-snapshot", async () => {
		const snapshot = { takenAt: iso(T0), kinds: {}, issueState: {} };
		const h = harness(stateOf([chain({ snapshot })]));
		expect(await runCli(["scrub", "show-snapshot", REPO], h.d)).toBe(0);
		expect(h.out.join("\n")).toContain('"takenAt"');
	});

	it("batch-revoke", async () => {
		const h = harness(stateOf([chain()], { grants: [grant] }));
		expect(await runCli(["scrub", "batch-revoke", "grant-1"], h.d)).toBe(0);
		expect(h.read().grants[0]!.revoked).toBe("revoke");
	});
});

describe("scrub command failures come back as exit codes", () => {
	it.each([
		["resume", ["scrub", "resume", REPO], /name the chain and one mode/],
		["waive", ["scrub", "waive", REPO], /usage: sudo gh-broker scrub waive/],
		["lock-clear", ["scrub", "lock-clear"], /name the scrub/]
	])("%s with bad arguments exits 1 with its message", async (_name, argv, message) => {
		const h = harness(stateOf([chain()]));
		expect(await runCli(argv, h.d)).toBe(1);
		expect(h.err.join("\n")).toMatch(message);
	});
});

describe("the allowlist and usage track the scrub dispatcher", () => {
	// The command names scrubCommand() dispatches on, plus the ones cli.ts routes to before it.
	const names = (text: string): string[] => [...text.matchAll(/command === "([a-z-]+)"/g)].map((m) => m[1]!);
	const scrubSource = readFileSync(join(process.cwd(), "src", "cli", "scrub.ts"), "utf8");
	const cliSource = readFileSync(join(process.cwd(), "src", "cli", "cli.ts"), "utf8");
	const dispatched = [
		...new Set([
			...names(scrubSource.slice(scrubSource.indexOf("export async function scrubCommand"))),
			...names(cliSource.slice(cliSource.indexOf('if (group === "scrub")')))
		])
	];

	it("finds the dispatcher's commands (the scan itself works)", () => {
		expect(dispatched).toEqual(expect.arrayContaining(["reset", "import", "resume", "waive", "lock-clear", "batch-revoke"]));
		expect(dispatched.length).toBeGreaterThanOrEqual(9);
	});

	it.each(dispatched)("%s is allowed by runCli and listed in the usage", async (name) => {
		const h = harness(emptyScrubState(T0));
		await runCli(["scrub", name], h.d);
		expect(h.err.join("\n")).not.toContain("gh-broker: unknown command");
		expect(USAGE).toMatch(new RegExp(`^\\s+scrub ${name}\\b`, "m"));
	});
});
