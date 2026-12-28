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
import { switchLeft } from "../src/scrub/service.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ChainRecord } from "../src/scrub/types.ts";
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
const halt = { kind: "squat", label: "create-quieting", reason: "stopped here", at: iso(T0) };
const pendingMove = { "pending:I_node1": { originalNumber: 3, resolution: "in-holding", createdAt: iso(T0) } };

describe("status", () => {
	it("shows each agent what session_status shows that agent, and needs no key", async () => {
		const h = harness({ chains: [chainFixture({ halt }), OTHER], grants: [grantFixture()] });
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

	it("names the next command of a halt and of an unsettled transfer, one a line, with the names quoted", async () => {
		const chain = chainFixture({ oldName: "example-org/it's", halt, movedOut: pendingMove });
		const r = root(harness({ chains: [chain] }));
		await r.run();
		const name = `'example-org/it'\\''s'`;
		const resolve = `Next for example-org/it's: sudo gh-broker scrub resolve ${name} I_node1`;
		expect(r.lines).toContain("If the agent can't go on by itself:");
		expect(r.text()).toContain(`sudo gh-broker scrub resume ${name} --`);
		expect(r.lines).toContain(`${resolve} --not-transferred`);
		expect(r.lines).toContain(`${resolve} --adopted <node id>`);
		expect(r.text()).toContain("sudo gh-broker scrub hand-over <scrub id or repo> --agent <user> --key <sha256>");
	});

	it("names retire for a chain whose snapshot can't be read", async () => {
		const chain = chainFixture({ snapshot: { ...(chainFixture().snapshot as object), kinds: { labels: 7 } } });
		const r = root(harness({ chains: [chain] }));
		await r.run();
		expect(r.text()).toContain("sudo gh-broker scrub retire example-org/repo");
	});

	const prod = {
		name: "prod",
		detail: { name: "prod", protection_rules: [{ type: "wait_timer", wait_timer: 30 }] },
		variables: { total_count: 0, variables: [] },
		branchPolicies: { total_count: 0, branch_policies: [] },
		secretCount: 0
	};
	const snapshot = chainFixture().snapshot as { kinds: Record<string, unknown> };
	const withKinds = (kinds: Record<string, unknown>) => ({ ...snapshot, kinds: { ...snapshot.kinds, ...kinds } });
	const NEXT = "Next for example-org/repo: sudo gh-broker scrub";
	const switched = chainFixture({ switching: { actions: iso(T0) } });

	it.each([
		[
			"a delete without an answer",
			{ deleteSent: [iso(T0 - 3_600_000)] },
			`Next for example-org/repo: after ${iso(T0 + 82_800_000)}: sudo gh-broker scrub resolve example-org/repo delete`
		],
		["a claim left over", { claim: { number: 5, intent: "rebuild", at: iso(T0 - 3_600_000) } }, `${NEXT} resolve example-org/repo claim`],
		[
			"a restore item that failed",
			{ snapshot: withKinds({ labels: [{ name: "bug" }] }), restoreFailures: { labels: [{ item: "bug", status: 422 }] } },
			`${NEXT} waive example-org/repo labels bug --reason <text>`
		],
		[
			"a restored environment that waits",
			{ snapshot: withKinds({ meta: { private: false }, environments: [prod] }), restoreKinds: { environments: ["prod"] } },
			`Next for example-org/repo: only if the repo is to stay private: sudo gh-broker scrub waive example-org/repo environments prod --reason <text>`
		],
		["a lock still owed", { unlocked: { "7": { reason: null } } }, `${NEXT} waive example-org/repo lock 7 --reason <text>`],
		["Actions maybe on", { switching: { actions: iso(T0) } }, switchLeft(switched as unknown as ChainRecord)]
	])("names the way on for %s", async (_what, over, line) => {
		const r = root(harness({ chains: [chainFixture(over)] }));
		await r.run();
		expect(r.lines).toContain(line);
	});

	it("names nothing for a claim a call may still hold", async () => {
		const r = root(harness({ chains: [chainFixture({ claim: { number: 5, intent: "rebuild", at: iso(T0) } })] }));
		await r.run();
		expect(r.text()).not.toContain("Next for");
	});

	const LOCK = "Scrub scrub-1 holds the lock on the holding repo with no unfinished chain: sudo gh-broker scrub lock-clear scrub-1";
	const ended = chainFixture({ phase: "finished", sessions: [], finishedAt: iso(T0) });

	it.each([
		["a scrub without a chain", [], []],
		["an ended chain", [ended], []],
		["an ended chain that is named", [ended], ["example-org/repo"]]
	])("names lock-clear for the lock of %s", async (_what, chains, args) => {
		const r = root(harness({ chains }));
		await r.run(...args);
		expect(r.lines).toContain(LOCK);
		expect(r.lines).not.toContain("No scrub chains and no batch approvals.");
	});

	it("names no lock-clear while the scrub has an unfinished chain", async () => {
		const r = root(harness());
		await r.run();
		expect(r.text()).not.toContain("lock-clear");
	});

	const WAIT = "A call is running. Look again when it is done; if it hangs, restart the broker.";
	const MAYBE = "A call may be running. Look again when it is done; if it hangs, restart the broker.";
	const stuck = () => chainFixture({ movedOut: pendingMove, claim: { number: 5, intent: "rebuild", at: iso(T0 - 3_600_000) } });

	it("names no command for records and claims while a call runs", async () => {
		const h = harness({ chains: [stuck()] });
		const done = mark(runningOf(h), "one");
		const during = root(h);
		await during.run();
		expect(during.text()).not.toContain("scrub resolve");
		expect(during.lines).toContain(WAIT);
		done();
		const after = root(h);
		await after.run();
		expect(after.text()).toContain("scrub resolve");
		expect(after.lines).not.toContain(WAIT);
	});

	it("names no command for records and claims when it can't tell whether a call runs", async () => {
		const h = harness({ chains: [stuck()] });
		rmSync(runningOf(h), { recursive: true });
		writeFileSync(runningOf(h), "not a folder");
		const r = root(h);
		await r.run();
		expect(r.text()).not.toContain("Next for");
		expect(r.text()).toContain(MAYBE);
	});

	it("names no lock to waive for an issue that is in holding, and names it for one that is back", async () => {
		const at = async (resolution: string): Promise<string> => {
			const record = { originalNumber: 7, resolution, createdAt: iso(T0), landedNumber: 9 };
			const r = root(harness({ chains: [chainFixture({ unlocked: { "7": { reason: null } }, movedOut: { "node-1": record } })] }));
			await r.run();
			return r.text();
		};
		expect(await at("in-holding")).not.toContain("lock 7");
		expect(await at("transferred-back")).toContain("sudo gh-broker scrub waive example-org/repo lock 7 --reason <text>");
	});

	it("gives the view and one line while a call runs, and every command once it is done", async () => {
		const chain = chainFixture({ halt, unlocked: { "7": { reason: null } }, switching: { actions: iso(T0) } });
		const h = harness({ chains: [chain] });
		const state = JSON.parse(bytes(h)) as { scrubs: Record<string, Record<string, unknown>> };
		const lock = { scrubId: "scrub-2", acquiredAt: iso(T0) };
		state.scrubs["scrub-2"] = { scrubId: "scrub-2", tokenHash: hashToken("tok-2"), holdingLock: lock, chains: [] };
		Object.assign(state.scrubs["scrub-1"] as object, { holdingLock: null });
		writeFileSync(h.statePath, JSON.stringify(state));
		const done = mark(runningOf(h), "one");
		const during = root(h);
		expect(await during.run()).toBe(0);
		expect(during.lines[0]).toBe("Agent repo:");
		expect(during.lines.slice(during.lines.indexOf("}") + 1)).toEqual([WAIT]);
		done();
		const after = root(h);
		await after.run();
		for (const command of ["scrub resume", "scrub waive", "scrub lock-clear scrub-2", "scrub hand-over"])
			expect(after.text()).toContain(command);
		expect(after.lines).toContain(switchLeft(chain as unknown as ChainRecord));
		expect(after.lines).not.toContain(WAIT);
	});

	it("says for a file of a newer version which broker to install, and names no reset", async () => {
		const h = harness();
		writeFileSync(h.statePath, JSON.stringify({ ...JSON.parse(bytes(h)), version: 2 }));
		const r = root(h);
		expect(await r.run()).toBe(1);
		expect(r.text()).toContain("written by another version of the broker; install that one");
		expect(r.text()).not.toContain("scrub reset");
		expect(r.text()).not.toContain("scrub import");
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
		expect(r.lines).toContain(WAIT);
		expect(r.lines).toContain("Agent repo:");
		done();
	});

	it("takes a folder of marks that was never made for no call, and names the commands", async () => {
		const h = harness({ chains: [stuck()] });
		rmSync(runningOf(h), { recursive: true });
		const r = root(h);
		expect(await r.run()).toBe(0);
		expect(r.text()).toContain("scrub resolve");
		expect(r.text()).not.toContain("A call");
	});

	it("says when it can't tell whether a call is running", async () => {
		const h = harness();
		rmSync(runningOf(h), { recursive: true });
		writeFileSync(runningOf(h), "not a folder");
		const r = root(h);
		expect(await r.run()).toBe(0);
		expect(r.text()).toMatch(/A call may be running.*restart the broker.*can't be told/s);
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
