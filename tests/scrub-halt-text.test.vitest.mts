/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-halt-text.test.vitest.mts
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
 * A halt's reason is cleaned when it is recorded and when it is shown: control characters
 * escaped, token-like text masked, an HTML page dropped, the length limited. The broker's own
 * words around an upstream error, its commands and names included, stay.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture, T0 } from "./helpers/scrub-restore-harness.mts";
import { makeDeps } from "./helpers/cli-deps.mjs";
import * as texts from "../src/escape-text.ts";
import { runCli } from "../src/cli/cli.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ScrubState } from "../src/scrub/types.ts";

afterAll(cleanRestoreDirs);

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const REPO = "example-org/repo";
// Put together at run time, so that no scanner reads a token in this file.
const TOKEN = ["ghp", "x".repeat(24)].join("_");
const PAGE = "<!DOCTYPE html>\n<html><body><h1>Bad gateway</h1></body></html>";
const UPSTREAM = `bad ${TOKEN}\n\u202e ${PAGE} ${"long ".repeat(400)}`;
const WAY_OUT = "clear it with: sudo gh-broker scrub lock-clear scrub-9";
/** A reason as an older version saved it. */
const OLD = `the call failed: ${UPSTREAM} ${WAY_OUT}`;

type Harness = ReturnType<typeof restoreHarness>;

/** What a cleaned text made from UPSTREAM must and must not hold. */
function expectClean(text: string): void {
	expect(text).not.toContain(TOKEN);
	expect(text).not.toContain("<body>");
	expect(text).not.toContain("\n");
	expect(text).toContain("bad [masked]\\u000a\\u202e [HTML page]");
	expect(text).toContain("[cut]");
}

const halted = (): Harness => restoreHarness(scrubFixture([chain({ halt: { at: iso(T0), reason: OLD, kind: "foreign" } })]));
const storedReason = (h: Harness): string => h.readState().scrubs["scrub-1"]!.chains[0]!.halt?.reason ?? "";

describe("cleanHaltText", () => {
	const clean = (text: string): string => {
		const fn = (texts as unknown as Record<string, (text: string) => string>).cleanHaltText;
		expect(typeof fn).toBe("function");
		return fn!(text);
	};

	it("keeps the broker's words, names, numbers, commits and ids", () => {
		const text = `issue #12 in ${REPO} is not this chain's transfer (node I_kwDOAbCdEf4AAAAA), commit ${"0123456789".repeat(4)} — run "sudo gh-broker scrub resume ${REPO} --after-squat"`;
		expect(clean(text)).toBe(text);
	});

	it.each([
		["gho", "y".repeat(36)],
		["github_pat", "y".repeat(40)],
		["npm", "y".repeat(36)]
	])("masks a %s token", (prefix, body) => {
		expect(clean(`a ${prefix}_${body} b`)).toBe("a [masked] b");
	});

	it("drops an HTML page, also one that was cut off", () => {
		expect(clean(`failed (${PAGE}) (create-quieting)`)).toBe("failed ([HTML page]) (create-quieting)");
		expect(clean("failed (<html><head><title>x")).toBe("failed ([HTML page]");
	});

	it("limits the length, keeps both ends, and changes nothing when applied again", () => {
		const once = clean(OLD);
		expectClean(once);
		expect(once.length).toBeLessThanOrEqual(2000);
		expect(once.startsWith("the call failed: ")).toBe(true);
		expect(once.endsWith(WAY_OUT)).toBe(true);
		expect(clean(once)).toBe(once);
	});
});

describe("a halt is cleaned where it is recorded", () => {
	it("an upstream error in the reason and in the refusal", async () => {
		const h = restoreHarness(scrubFixture([chain({ phase: "deleted" })]), {
			setActionsPermissions: vi.fn(async () => {
				throw new Error(UPSTREAM);
			})
		});
		const refusal = await h.call(actionArgs({ action: "repo_create" })).then(
			() => "",
			(err: Error) => err.message
		);
		const reason = storedReason(h);
		expect(reason).toContain(`the repo at ${REPO} (id 42) is created and proven`);
		expectClean(reason);
		expect(reason.endsWith(") (create-quieting)")).toBe(true);
		expect(reason.length).toBeLessThan(600);
		expectClean(refusal);
		expect(refusal).toContain(`sudo gh-broker scrub resume ${REPO} --after-squat`);
	});
});

describe("a halt is cleaned as a whole where it is recorded", () => {
	it("a value from outside in the broker's own sentence", async () => {
		const attempts = [{ at: iso(T0), nonce: "nonce-2" }];
		const h = restoreHarness(
			scrubFixture([chain({ phase: "deleted", newId: null, create: { attempted: iso(T0), confirmed: null, attempts } })]),
			{
				identity: vi.fn(async () => ({ id: 99, fullName: REPO })),
				repoFacts: vi.fn(async () => ({
					id: 99,
					fullName: REPO,
					private: true,
					createdAt: `bad\n${TOKEN}`,
					hasDiscussions: false,
					description: `repo-scrub create ${REPO} nonce-2`
				}))
			}
		);
		await h.call(actionArgs({ action: "repo_create" })).catch(() => undefined);
		expect(storedReason(h)).toBe(
			`the repo at ${REPO} (id 99) cannot be adopted: it was created at bad\\u000a[masked], outside the attempt's window (create-unproven)`
		);
	});
});

describe("a halt saved before is cleaned where it is shown", () => {
	it("in session_status, and the file keeps it", async () => {
		const h = halted();
		const out = (await h.call({ action: "session_status" })) as { chains: Array<{ halts: Array<{ reason: string }> }> };
		const reason = out.chains[0]!.halts[0]!.reason;
		expectClean(reason);
		expect(reason.endsWith(WAY_OUT)).toBe(true);
		expect(storedReason(h)).toBe(OLD);
	});

	it("in a refusal", async () => {
		const h = halted();
		const refusal = await h.call(actionArgs({ action: "settings_restore", kinds: ["labels"] })).then(
			() => "",
			(err: Error) => err.message
		);
		expect(refusal).toContain("the chain is halted: the call failed: ");
		expectClean(refusal);
		expect(refusal).toContain(WAY_OUT);
	});

	it("in root's resume", async () => {
		const at = iso(T0);
		const h = restoreHarness(
			scrubFixture([chain({ halt: { at, reason: "a squat", kind: "squat" }, haltMore: [{ at, reason: OLD, kind: "foreign" }] })])
		);
		const { d, out } = makeDeps({
			readConfig: () => ({ otp: { statePath: join(h.dir, "otp-state.json") } }),
			now: () => T0,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
			rename: (from: string, to: string) => renameSync(from, to),
			identity: async () => undefined,
			audit: vi.fn()
		});
		expect(await runCli(["scrub", "resume", REPO, "--after-squat"], d)).toBe(0);
		const printed = out.join("\n");
		expect(printed).toContain("is still standing");
		expectClean(printed);
		expect(printed).toContain(WAY_OUT);
	});

	it.each(["src/scrub/service.ts", "src/cli/scrub.ts"])("%s puts no halt's reason into a text as it is", (file) => {
		expect(readFileSync(join(process.cwd(), file), "utf8")).not.toMatch(/\$\{[^}]*[Hh]alt!?\??\.reason\}/);
	});
});
