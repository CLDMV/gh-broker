/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-manual-file.test.vitest.mts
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
 * manual.md written by the root scrub commands (#353): the file is created 0600 and owned
 * by the service user, like the state file, so the daemon's own appends keep working; and
 * a command's line is written only after its save succeeds. The commands run through
 * runCli; the state file the commands save is this process's own, standing in for the
 * service user's.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { linkSync, symlinkSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { runCli } from "../src/cli/cli.ts";
import { appendFileOwned } from "../src/cli/otp.ts";
import { appendManualLine, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";

const ROOT = join(process.cwd(), "tmp", "scrub-manual-file-tests");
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

const stateOf = (chains: Array<Record<string, unknown>>): ScrubState =>
	({
		...emptyScrubState(T0),
		scrubs: { "scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: null, chains } },
		grants: []
	}) as unknown as ScrubState;

const batchHalt = {
	at: iso(T0),
	reason: "the repo still has issues (batch-refused)",
	kind: "batch-refused",
	grantId: "grant-1",
	item: `${REPO} (id 11)`
};
const foreignHalt = { at: iso(T0), reason: "a foreign issue took the number", kind: "foreign", expected: 1, nodeId: "I_foreign" };

/** CLI deps with a real scrub store in a scratch folder and the REAL manual.md writer. */
function harness(state: ScrubState, over: Record<string, unknown> = {}) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	writeScrubFile(statePath, state, OWNER);
	const { d, err } = makeDeps({
		readConfig: () => ({ otp: { statePath: join(dir, "otp-state.json") } }),
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, s: ScrubState, expected: string) => writeScrubFile(path, s, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		audit: vi.fn(),
		holdingIssueCount: async () => 0,
		holdingMarkerRead: async () => undefined,
		holdingMarkerWrite: async () => {},
		identity: async () => ({ id: 11, fullName: REPO }),
		...over
	});
	const manual = join(dir, "manual.md");
	return { d, err, dir, manual, state: () => readScrubFile(statePath).state };
}

const modeOf = (path: string): number => statSync(path).mode & 0o777;

describe("appendFileOwned", () => {
	it("creates the file 0600 for the given owner and appends", () => {
		const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
		const file = join(dir, "manual.md");
		const fchown = vi.fn();
		appendFileOwned(file, "- one\n", { uid: 4242, gid: 4343 }, { fchown });
		appendFileOwned(file, "- two\n", { uid: 4242, gid: 4343 }, { fchown });
		expect(readFileSync(file, "utf8")).toBe("- one\n- two\n");
		expect(modeOf(file)).toBe(0o600);
		expect(fchown).toHaveBeenCalledTimes(2);
		expect(fchown).toHaveBeenCalledWith(expect.any(Number), 4242, 4343);
	});

	it("brings an existing wrong-mode file to 0600 and keeps its text", () => {
		const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
		const file = join(dir, "manual.md");
		writeFileSync(file, "- before\n");
		chmodSync(file, 0o644);
		appendFileOwned(file, "- after\n", OWNER);
		expect(readFileSync(file, "utf8")).toBe("- before\n- after\n");
		expect(modeOf(file)).toBe(0o600);
	});
});

describe("a root command's manual.md (#353)", () => {
	it("is created 0600, owned by the service user", async () => {
		const h = harness(stateOf([chain()]));
		expect(await runCli(["scrub", "retire", REPO], h.d)).toBe(0);
		expect(readFileSync(h.manual, "utf8")).toContain(`- ${REPO}: the chain was retired by root`);
		expect(modeOf(h.manual)).toBe(0o600);
		expect(statSync(h.manual).uid).toBe(OWNER.uid);
		expect(statSync(h.manual).gid).toBe(OWNER.gid);
	});

	it("an existing manual.md at 0644 is brought to 0600", async () => {
		const h = harness(stateOf([chain()]));
		writeFileSync(h.manual, "- earlier line\n");
		chmodSync(h.manual, 0o644);
		expect(await runCli(["scrub", "retire", REPO], h.d)).toBe(0);
		expect(readFileSync(h.manual, "utf8")).toMatch(/^- earlier line\n- .*retired by root/);
		expect(modeOf(h.manual)).toBe(0o600);
	});
});

describe("the line is written after the save, never before a refused one", () => {
	const refuseSave = (): never => {
		throw new Error("the scrub state changed while this command ran; nothing was changed, run the command again");
	};

	it("resume --after-batch: a refused save leaves no line", async () => {
		const h = harness(stateOf([chain({ halt: batchHalt })]), { writeStore: refuseSave });
		expect(await runCli(["scrub", "resume", REPO, "--after-batch"], h.d)).toBe(1);
		expect(h.err.join("\n")).toMatch(/nothing was changed/);
		expect(existsSync(h.manual)).toBe(false);
	});

	it("resume --accept-shift: a refused save leaves no line", async () => {
		const h = harness(stateOf([chain({ halt: foreignHalt })]), { writeStore: refuseSave });
		expect(await runCli(["scrub", "resume", REPO, "--accept-shift"], h.d)).toBe(1);
		expect(existsSync(h.manual)).toBe(false);
	});

	it("resume --after-batch: a saved change leaves its line", async () => {
		const h = harness(stateOf([chain({ halt: batchHalt })]));
		expect(await runCli(["scrub", "resume", REPO, "--after-batch"], h.d)).toBe(0);
		expect(h.state().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
		expect(readFileSync(h.manual, "utf8")).toContain("the batch halt(s) lifted (batch-refused); 0 halt(s) remain");
		expect(modeOf(h.manual)).toBe(0o600);
	});

	it("resume --accept-shift: a saved change leaves its line", async () => {
		const h = harness(stateOf([chain({ halt: foreignHalt })]));
		expect(await runCli(["scrub", "resume", REPO, "--accept-shift"], h.d)).toBe(0);
		expect(readFileSync(h.manual, "utf8")).toContain("number 1 is a foreign issue (node I_foreign) — accepted shift +1");
	});
});

/** appendFileOwned in its own process, so a blocked open fails on a timeout instead of hanging the run. */
function appendInChild(file: string, text: string): ReturnType<typeof spawnSync> {
	const otp = pathToFileURL(join(process.cwd(), "src", "cli", "otp.ts")).href;
	const code = `import { appendFileOwned } from ${JSON.stringify(otp)}; try { appendFileOwned(${JSON.stringify(file)}, ${JSON.stringify(text)}, { uid: ${OWNER.uid}, gid: ${OWNER.gid} }); } catch (e) { console.error(e.code ?? e.message); process.exit(3); }`;
	return spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 15000, killSignal: "SIGKILL" });
}

describe("appendFileOwned refuses what isn't the plain manual.md", () => {
	const scratch = (): string => mkdtempSync(join(ROOT, `case-${n++}-`));

	it("a FIFO: refused without blocking, nothing written", () => {
		const file = join(scratch(), "manual.md");
		execFileSync("mkfifo", [file]);
		const res = appendInChild(file, "- x\n");
		expect(res.error).toBeUndefined();
		expect(res.signal).toBeNull();
		expect(res.status).toBe(3);
	});

	it("a hard link: the other file's content, mode and owner stay as they were", () => {
		const dir = scratch();
		const other = join(dir, "other.txt");
		writeFileSync(other, "keep me\n");
		chmodSync(other, 0o644);
		const before = statSync(other);
		const file = join(dir, "manual.md");
		linkSync(other, file);
		const fchown = vi.fn();
		expect(() => appendFileOwned(file, "- x\n", OWNER, { fchown })).toThrow(/hard links/);
		const after = statSync(other);
		expect(readFileSync(other, "utf8")).toBe("keep me\n");
		expect(after.mode & 0o777).toBe(0o644);
		expect([after.uid, after.gid]).toEqual([before.uid, before.gid]);
		expect(fchown).not.toHaveBeenCalled();
	});

	it("a directory at the path", () => {
		const file = join(scratch(), "manual.md");
		mkdirSync(file);
		expect(() => appendFileOwned(file, "- x\n", OWNER)).toThrow();
		expect(statSync(file).isDirectory()).toBe(true);
	});

	it("a symlink: its target is left alone", () => {
		const dir = scratch();
		const target = join(dir, "target.txt");
		writeFileSync(target, "target\n");
		chmodSync(target, 0o644);
		const file = join(dir, "manual.md");
		symlinkSync(target, file);
		expect(() => appendFileOwned(file, "- x\n", OWNER)).toThrow();
		expect(readFileSync(target, "utf8")).toBe("target\n");
		expect(modeOf(target)).toBe(0o644);
	});
});

describe("a line that can't be written after a good save", () => {
	it("retire: exit 0, the state is saved, and a warning carries the line", async () => {
		const h = harness(stateOf([chain()]));
		mkdirSync(h.manual);
		expect(await runCli(["scrub", "retire", REPO], h.d)).toBe(0);
		expect(h.state().scrubs["scrub-1"]!.chains[0]!.phase).toBe("aborted");
		const warning = h.err.join("\n");
		expect(warning).toContain(h.manual);
		expect(warning).toContain(`- ${REPO}: the chain was retired by root`);
	});

	it("waive: the warning carries the line and the audit row is still written", async () => {
		const failed = { restoreFailures: { variables: [{ item: "TOKEN_A", status: 403 }] } };
		const audit = vi.fn();
		const h = harness(stateOf([chain(failed)]), { audit });
		mkdirSync(h.manual);
		expect(await runCli(["scrub", "waive", REPO, "variables", "TOKEN_A", "--reason", "owner confirmed"], h.d)).toBe(0);
		expect(h.err.join("\n")).toContain(`- ${REPO}: the restore of variables "TOKEN_A" was waived BY ROOT: owner confirmed`);
		expect(audit).toHaveBeenCalledWith(expect.objectContaining({ decision: "scrub-waive", by: "root" }));
	});
});

describe("manual.md follows the state file's owner (#353)", () => {
	it("appendManualLine gives fchown the ids lstat reads from the state file", () => {
		const h = harness(stateOf([chain()]));
		const statePath = join(h.dir, "scrub-state.json");
		const st = statSync(statePath);
		const fchown = vi.fn();
		appendManualLine(statePath, "a line", { fchown });
		expect(fchown).toHaveBeenCalledWith(expect.any(Number), st.uid, st.gid);
		expect(readFileSync(h.manual, "utf8")).toBe("- a line\n");
		expect(modeOf(h.manual)).toBe(0o600);
	});

	it("a state file that isn't a regular file is a failed line: warning, exit 0 for the command", () => {
		const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
		const target = join(dir, "real.json");
		writeFileSync(target, "{}");
		const statePath = join(dir, "scrub-state.json");
		symlinkSync(target, statePath);
		expect(() => appendManualLine(statePath, "x")).toThrow(/not a regular file/);
		expect(existsSync(join(dir, "manual.md"))).toBe(false);
		expect(() => appendManualLine(join(dir, "missing.json"), "x")).toThrow(/ENOENT/);
	});
});
