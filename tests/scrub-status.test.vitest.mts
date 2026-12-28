/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-status.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * `scrub status [<chain>]` (#555): root sees what `session_status` shows, for every agent and without a key, and the
 * next command of whatever is stuck. It only reads.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { escapedOutput, scrubCommand, scrubHelp, type ScrubDeps } from "../src/cli/scrub.ts";
import { mark } from "../src/lock.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { T0, chainFixture, cleanHarnessDirs, grantFixture, harness, iso } from "./scrub-batch-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(cleanHarnessDirs);

type Harness = ReturnType<typeof harness>;
const runningOf = (h: Harness): string => join(dirname(h.statePath), "running");
const bytes = (h: Harness): string => readFileSync(h.statePath, "utf8");

/** The root command on a harness. Every effect that writes throws: status only reads. */
function root(h: Harness) {
	const lines: string[] = [];
	const never = (): never => {
		throw new Error("status wrote something");
	};
	const deps = {
		log: (line: string) => void lines.push(line),
		error: (line: string) => void lines.push(line),
		now: () => h.clock.t,
		readStore: (path: string) => readScrubFile(path),
		writeStore: never,
		rename: never,
		audit: never
	} as unknown as ScrubDeps;
	const config = { otp: { statePath: join(dirname(h.statePath), "otp-state.json") } };
	const run = (...args: string[]): Promise<number> => escapedOutput(deps, (safe) => scrubCommand("status", args, config, safe));
	return { lines, run, text: () => lines.join("\n") };
}

/** The view printed under an agent's name. */
function viewOf(lines: string[], user: string): unknown {
	const start = lines.indexOf(`Agent ${user}:`) + 1;
	expect(start).toBeGreaterThan(0);
	return JSON.parse(lines.slice(start, lines.indexOf("}", start) + 1).join("\n"));
}

const OTHER = chainFixture({ oldId: 12, oldName: "example-org/other", agent: "agent-c", nonce: "nonce-other" });
const halt = (kind: string) => ({ kind, reason: "stopped here", at: iso(T0) });
const pendingMove = { "pending:I_node1": { originalNumber: 3, resolution: "in-holding", createdAt: iso(T0) } };

describe("status", () => {
	it("shows each agent what session_status shows that agent, and needs no key", async () => {
		const h = harness({ chains: [chainFixture({ halt: halt("quieting") }), OTHER], grants: [grantFixture()] });
		const r = root(h);
		expect(await r.run()).toBe(0);
		for (const user of ["repo", "agent-c"]) {
			const { marker: _marker, ...own } = (await h.call({ action: "session_status" }, { user })) as Record<string, unknown>;
			expect(viewOf(r.lines, user)).toEqual(JSON.parse(JSON.stringify(own)));
		}
	});

	it("shows no key hash and no nonce", async () => {
		const h = harness({ chains: [chainFixture({ nonce: "nonce-secret" })], grants: [grantFixture()] });
		const r = root(h);
		await r.run();
		expect(r.text()).toContain("example-org/repo");
		expect(r.text()).not.toContain(hashToken("tok-1"));
		expect(r.text()).not.toContain("nonce-secret");
		expect(r.text()).not.toContain("c1a2b3c4d5e6f7a8");
	});

	it("names the next command of a halt and of an unsettled transfer, with the names quoted", async () => {
		const chain = chainFixture({ oldName: "example-org/it's", halt: halt("quieting"), movedOut: pendingMove });
		const r = root(harness({ chains: [chain] }));
		await r.run();
		const name = `'example-org/it'\\''s'`;
		expect(r.text()).toContain(`sudo gh-broker scrub resume ${name} --`);
		expect(r.text()).toContain(`sudo gh-broker scrub resolve ${name} 'I_node1' --not-transferred`);
		expect(r.text()).toContain("sudo gh-broker scrub hand-over <scrub id or repo> --agent <user> --key <sha256>");
	});

	it("names retire for a chain whose snapshot can't be read", async () => {
		const chain = chainFixture({ snapshot: { takenAt: iso(T0), kinds: { labels: 7 }, issueState: {}, orgSecretAccess: [] } });
		const r = root(harness({ chains: [chain] }));
		await r.run();
		expect(r.text()).toContain("sudo gh-broker scrub retire 'example-org/repo'");
	});

	it("shows one chain where one is named, in any case, and refuses a name nothing has", async () => {
		const h = harness({ chains: [chainFixture(), OTHER], grants: [grantFixture()] });
		const r = root(h);
		await r.run("Example-Org/OTHER");
		expect(r.text()).toContain("example-org/other");
		expect(r.text()).not.toContain("example-org/repo");
		expect(r.lines).not.toContain("Agent repo:");
		await expect(root(h).run("example-org/nothing")).rejects.toThrow(/no chain and no batch item at example-org\/nothing/);
	});

	it("says that a call is running, and shows the state all the same", async () => {
		const h = harness();
		const done = mark(runningOf(h), "one");
		const r = root(h);
		expect(await r.run()).toBe(0);
		expect(r.text()).toMatch(/a call of the broker is running.*may change/s);
		expect(r.lines).toContain("Agent repo:");
		done();
	});

	it("says when it can't tell whether a call is running", async () => {
		const h = harness();
		rmSync(runningOf(h), { recursive: true });
		const r = root(h);
		expect(await r.run()).toBe(0);
		expect(r.text()).toMatch(/can't be told.*Restart the broker/s);
		expect(r.lines).toContain("Agent repo:");
	});

	it("reads while the state's lock is held, and leaves the file as it was", async () => {
		const h = harness();
		symlinkSync(`${process.pid}:1:aa`, `${h.statePath}.lock`);
		const before = bytes(h);
		expect(await root(h).run()).toBe(0);
		expect(bytes(h)).toBe(before);
	});

	it("says what is wrong with a state that can't be read, and which command helps", async () => {
		const h = harness();
		writeFileSync(h.statePath, "{");
		const r = root(h);
		expect(await r.run()).toBe(1);
		expect(r.text()).toContain("not JSON");
		expect(r.text()).toContain("sudo gh-broker scrub import <file>");
		expect(r.text()).toContain("sudo gh-broker scrub reset");
		expect(bytes(h)).toBe("{");
	});

	it("says that there is nothing where no scrub was ever started", async () => {
		const h = harness();
		rmSync(h.statePath);
		rmSync(`${h.statePath}.bak`, { force: true });
		const r = root(h);
		expect(await r.run()).toBe(0);
		expect(r.lines).toContain("No scrub chains and no batch approvals.");
	});

	it("escapes text from the state", async () => {
		const h = harness({ chains: [], grants: [grantFixture({ session: "s\u001b[2J\u202e" })] });
		const r = root(h);
		await r.run();
		expect(r.text()).not.toContain("\u001b");
		expect(r.text()).not.toContain("\u202e");
	});

	it("has a help text", () => {
		expect(scrubHelp("status")).toContain("status [<chain>]");
	});
});
