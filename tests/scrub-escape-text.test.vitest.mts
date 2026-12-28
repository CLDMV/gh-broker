/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-escape-text.test.vitest.mts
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
 * Names and reasons are escaped: a line in manual.md stays one line, and root's scrub
 * commands print no control or bidirectional character.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture, T0 } from "./helpers/scrub-restore-harness.mts";
import { makeDeps } from "./helpers/cli-deps.mjs";
import * as owned from "../src/append-owned.ts";
import { runCli } from "../src/cli/cli.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ArchivedIssue, ChainRecord, ScrubState } from "../src/scrub/types.ts";

afterAll(cleanRestoreDirs);

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const REPO = "example-org/repo";
const FORGED = "ok\n- example-org/repo: done";
const ESCAPED = "ok\\u000a- example-org/repo: done";
/** Characters that must never reach root's terminal. */
const UNSAFE = /[\u007f\u009b\u202e]/;

type Harness = ReturnType<typeof restoreHarness>;

/** No message the command printed starts a line of its own. */
function expectOneLineEach(root: { out: string[]; err: string[] }): void {
	expect([...root.out, ...root.err].filter((message) => message.includes("\n"))).toEqual([]);
}

/** A harness whose state holds no holding lock, with a marker on holding for its scrub. */
function markerOnly(content: Record<string, unknown>, over: Record<string, unknown> = {}) {
	const state = scrubFixture([chain()]);
	state.scrubs["scrub-1"]!.holdingLock = null;
	const marker = { sha: "s", content: { scrubId: "scrub-1", ...content } };
	return cli(restoreHarness(state), { holdingMarkerRead: async () => marker, ...over });
}

/** The root commands through runCli, on the harness's state file. */
function cli(h: Harness, over: Record<string, unknown> = {}) {
	const { d, out, err } = makeDeps({
		readConfig: () => ({ otp: { statePath: join(h.dir, "otp-state.json") } }),
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		readArchive: (path: string) => readFileSync(path, "utf8"),
		holdingIssueCount: async () => 0,
		holdingMarkerRead: async () => undefined,
		holdingMarkerDelete: async () => {},
		audit: vi.fn(),
		identity: async () => undefined,
		...over
	});
	return { out, err, run: (...argv: string[]) => runCli(["scrub", ...argv], d) };
}

const withChain = (over: Partial<ChainRecord> = {}): Harness => restoreHarness(scrubFixture([chain(over)]));
const failedLabel = (): Harness => withChain({ restoreFailures: { labels: [{ item: "bug", status: 403 }] } });

describe("a manual.md entry is one line", () => {
	it.each([
		["reason", "infra", FORGED, `the restore of teams "infra" was waived: ${ESCAPED}`],
		["item name", FORGED, "gone", `the restore of teams "${ESCAPED}" was waived: gone`]
	])("13: a line break in a waive's %s is escaped", async (_what, item, reason, line) => {
		const h = withChain({ restoreFailures: { teams: [{ item, status: 404 }] } });
		await h.call(actionArgs({ action: "restore_waive", kind: "teams", item, reason }));
		expect(h.manual()).toBe(`- scrub-1 ${REPO}: ${line}\n`);
	});

	it("13: a line break in GitHub's error text is escaped", async () => {
		const base = chain().snapshot!;
		const h = restoreHarness(
			scrubFixture([
				chain({
					phase: "restored",
					restoreKinds: { environments: ["prod", "prod/var/REGION", "prod/policy/main"] },
					onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
					snapshot: {
						...base,
						kinds: {
							...base.kinds,
							actions: {
								permissions: { enabled: true, allowed_actions: "selected" },
								selected_actions: { github_owned_allowed: true, verified_allowed: true, patterns_allowed: ["example-org/*"] }
							}
						}
					}
				})
			]),
			{
				setSelectedActions: vi.fn(async () => {
					throw Object.assign(new Error(FORGED), { status: 422, response: { status: 422 } });
				})
			}
		);
		await h.call(actionArgs({ action: "settings_restore", kinds: ["actions"] }));
		// The refused list gets its entry, and the restore records the failure in a second one.
		expect(h.manual()).toBe(
			`- scrub-1 ${REPO}: the snapshot's selected actions could not be applied (${ESCAPED}) — Actions was put back OFF; retry settings_restore actions or waive it\n` +
				`- scrub-1 ${REPO}: the restore of actions "actions" failed with 422 — waivable with restore_waive\n`
		);
	});

	it("14: the same through root's waive", async () => {
		const h = failedLabel();
		const root = cli(h);
		expect(await root.run("waive", REPO, "labels", "bug", "--reason", FORGED)).toBe(0);
		expect(h.manual()).toBe(`- ${REPO}: the restore of labels "bug" was waived BY ROOT: ${ESCAPED}\n`);
	});

	it("14: the warning to add the line by hand has it as one line", async () => {
		const h = failedLabel();
		mkdirSync(join(h.dir, "manual.md"));
		const root = cli(h);
		// The entry is escaped as in manual.md, its tab included.
		expect(await root.run("waive", REPO, "labels", "bug", "--reason", `${FORGED}\tx`)).toBe(0);
		// The sentence, then the entry, each a message of its own.
		expect(root.err).toHaveLength(2);
		expect(root.err[1]).toBe(`- ${REPO}: the restore of labels "bug" was waived BY ROOT: ${ESCAPED}\\u0009x`);
		expectOneLineEach(root);
	});

	it("15: a line already queued is written escaped", async () => {
		const h = withChain();
		// As an older version left it in the state file.
		writeScrubFile(h.statePath, { ...h.readState(), manual: [{ id: "0011223344556677", line: "a\nb\u0085c\u202ed" }] }, OWNER);
		await h.store.flush();
		expect(h.manual()).toBe("- a\\u000ab\\u0085c\\u202ed\n");
	});

	it("17: manualEntry escapes once and keeps other text", () => {
		const manualEntry = (owned as unknown as Record<string, (line: string) => string>).manualEntry;
		expect(typeof manualEntry).toBe("function");
		expect(manualEntry!("— → ü")).toBe("- — → ü\n");
		const once = manualEntry!("a\tb\u200bc");
		expect(once).toBe("- a\\u0009b\\u200bc\n");
		expect(manualEntry!(once.slice(2, -1))).toBe(once);
	});
});

describe("what root's scrub commands print is escaped", () => {
	it("16: show-archive keeps the layout and the content", async () => {
		const h = withChain();
		const issue: ArchivedIssue = {
			nodeId: "n",
			originalNumber: 1,
			title: "t\u007f",
			body: "a\u009bb\u202ec",
			state: "open" as const,
			createdAt: null,
			closedAt: null,
			labels: [],
			comments: [],
			archivedAt: iso(T0)
		};
		h.store.appendArchive(REPO, issue, { scrubId: "scrub-1", oldId: 11 });
		const dir = join(h.dir, "archive");
		const file = readFileSync(join(dir, readdirSync(dir)[0]!), "utf8");
		const root = cli(h);
		expect(await root.run("show-archive", REPO)).toBe(0);
		const printed = root.out.join("\n");
		expect(printed).not.toMatch(UNSAFE);
		expect(printed).toContain("\n\t");
		expect(printed).toContain("a\\u009bb\\u202ec");
		expect(root.out.length).toBeGreaterThan(2);
		expectOneLineEach(root);
		expect(JSON.parse(root.out.slice(1).join("\n"))).toEqual(JSON.parse(file));
	});

	it("16: a halt reason is escaped", async () => {
		const halt = { at: iso(T0), reason: "a squat", kind: "squat" as const };
		const h = withChain({ halt, haltMore: [{ at: iso(T0), reason: "x\u009by\u202ez", kind: "foreign" }] });
		const root = cli(h);
		expect(await root.run("resume", REPO, "--after-squat")).toBe(0);
		expect(root.out.join("\n")).toContain("x\\u009by\\u202ez");
	});

	it("show-snapshot prints its layout line by line", async () => {
		const root = cli(withChain());
		expect(await root.run("show-snapshot", REPO)).toBe(0);
		expect(root.out.length).toBeGreaterThan(2);
		expectOneLineEach(root);
		expect(JSON.parse(root.out.join("\n"))).toHaveProperty("takenAt");
	});

	it("a line break in a field of the lock file gives no line of its own", async () => {
		const root = markerOnly({ user: FORGED });
		expect(await root.run("lock-clear", "scrub-1")).toBe(0);
		expectOneLineEach(root);
		expect(root.out.join("\n")).toContain(`names user ${ESCAPED}`);
	});

	it("a line break in GitHub's error in lock-clear gives no line of its own", async () => {
		const root = markerOnly(
			{},
			{
				holdingMarkerDelete: async () => {
					throw new Error(FORGED);
				}
			}
		);
		expect(await root.run("lock-clear", "scrub-1")).toBe(1);
		expectOneLineEach(root);
		expect(root.err.join("\n")).toContain(`(${ESCAPED})`);
	});

	it("a line break in a halt reason gives no line of its own", async () => {
		const halt = { at: iso(T0), reason: "a squat", kind: "squat" as const };
		const root = cli(withChain({ halt, haltMore: [{ at: iso(T0), reason: FORGED, kind: "foreign" }] }));
		expect(await root.run("resume", REPO, "--after-squat")).toBe(0);
		expectOneLineEach(root);
		expect(root.out.join("\n")).toContain(ESCAPED);
	});

	it("a line break in a waived item and its reason gives no line of its own", async () => {
		const root = cli(withChain({ restoreFailures: { labels: [{ item: FORGED, status: 403 }] } }));
		expect(await root.run("waive", REPO, "labels", FORGED, "--reason", FORGED)).toBe(0);
		expectOneLineEach(root);
		expect(root.out.join("\n")).toContain(`"${ESCAPED}"`);
	});

	it("a line break in an archive's parse error gives no line of its own", async () => {
		const h = withChain();
		writeFileSync(join(h.dir, "archive", `scrub-${"0".repeat(32)}-11.json`), FORGED);
		const root = cli(h);
		expect(await root.run("show-archive", REPO)).toBe(1);
		expectOneLineEach(root);
		expect(root.err.join("\n")).toContain("\\u000a");
	});

	it("a line break in a thrown message is escaped", async () => {
		const root = cli(withChain());
		expect(await root.run("retire", "example-org/a\nb\u202e")).toBe(1);
		expect(root.err).toHaveLength(1);
		expect(root.err[0]).toContain("example-org/a\\u000ab\\u202e");
		expect(root.err[0]!.split("\n")).toHaveLength(1);
	});
});
