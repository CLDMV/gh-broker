/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-hand-over.test.vitest.mts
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
 * `scrub hand-over` (#555): root gives a scrub to another agent user and another key, of which only the hash is passed.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { lockClearCommand, scrubCommand, scrubHelp, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { mark } from "../src/lock.ts";
import { markerSignature, wantedMarker } from "../src/scrub/marker.ts";
import { markerRefusal } from "../src/scrub/lock-check.ts";
import { hashToken, pacificStamp } from "../src/scrub/reservations.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import type { ScrubState } from "../src/scrub/types.ts";
import { T0, chainFixture, cleanHarnessDirs, grantFixture, harness, iso } from "./scrub-batch-harness.mts";

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const isRoot = process.getuid?.() === 0;

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(cleanHarnessDirs);

type Harness = ReturnType<typeof harness>;
const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const CONNECTION = "c1a2b3c4d5e6f7a8";
const B = { user: "agent-b", connection: CONNECTION };
const KEY = hashToken("tok-new");
const REPO = { owner: "example-org", repo: "repo" };
const runningOf = (h: Harness): string => join(dirname(h.statePath), "running");

const group = (user: string) => ({ name: `gh-broker-agent-${user}`, gid: 1000, members: ["gh-broker", user] });

/** The root command's side of a harness. */
function root(h: Harness) {
	const lines: string[] = [];
	const audit: Array<Record<string, unknown>> = [];
	const questions: string[] = [];
	const deps = {
		log: (line: string) => void lines.push(line),
		error: (line: string) => void lines.push(`ERR: ${line}`),
		now: () => h.clock.t,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
		holdingIssueCount: async () => 0,
		holdingMarkerRead: async () => ({ sha: "m1", content: { scrubId: "scrub-1", tokenHash: hashToken("tok-1") } }),
		holdingMarkerDelete: vi.fn(async () => {}),
		audit: (entry: Record<string, unknown>) => void audit.push(entry),
		groups: () => [group("repo"), group("agent-b"), group("unlisted")],
		versions: (): { pkg: string; deployed: string } => ({ pkg: "1.0.0", deployed: "1.0.0" }),
		interactive: () => true,
		confirm: async (question: string): Promise<boolean> => {
			questions.push(question);
			return true;
		}
	};
	const config = {
		otp: { statePath: join(dirname(h.statePath), "otp-state.json") },
		scrub: { agents: ["repo", "agent-b", "unregistered"], cooldownSeconds: 30 }
	};
	const run = (args: string[]): Promise<number> => scrubCommand("hand-over", args, config, deps as unknown as ScrubDeps);
	const over = (target = "scrub-1", agent = "agent-b", key = KEY): Promise<number> => run([target, "--agent", agent, "--key", key]);
	return { deps, config, lines, audit, questions, run, over };
}

const bytes = (h: Harness): string => readFileSync(h.statePath, "utf8");
const scrubOf = (h: Harness) => h.readState().scrubs["scrub-1"]!;
const write = (h: Harness, change: (state: ScrubState) => ScrubState): void => writeScrubFile(h.statePath, change(h.readState()), OWNER);

const reservation = (over: Record<string, unknown> = {}) =>
	({
		id: "abc123",
		kind: "delete",
		owner: "example-org",
		repo: "repo",
		repoId: 11,
		agent: "repo",
		connectionId: CONNECTION,
		session: "sess-1",
		tokenHash: hashToken("tok-1"),
		createdAt: iso(T0),
		expiresAt: iso(T0 + 600_000),
		destructionSet: null,
		issueCount: 0,
		npmProvenance: false,
		...over
	}) as never;

/** A grant's state with a pending batch reservation of the same key: a kind that parses without a destruction set. */
const pendingBatch = (over: Record<string, unknown> = {}) =>
	reservation({
		kind: "batch",
		step: "delete",
		scrubId: "scrub-1",
		items: grantFixture().items,
		...over
	});

const OTHER = chainFixture({
	oldId: 12,
	oldName: "example-org/other",
	agent: "agent-c",
	phase: "finished",
	sessions: [],
	movedOut: {},
	finishedAt: iso(T0 - 1000),
	nonce: "nonce-2"
});

describe("hand-over", () => {
	it("gives every chain, the key and the lock to the new user in one save, and ends sessions and approvals", async () => {
		const halt = { kind: "squat", label: "create-quieting", reason: "stopped", at: iso(T0) };
		const h = harness({ chains: [chainFixture({ halt }), OTHER], grants: [grantFixture()] });
		write(h, (s) => ({
			...s,
			reservation: pendingBatch(),
			scrubs: { "scrub-1": { ...s.scrubs["scrub-1"]!, holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0), user: "repo" } } }
		}));
		const r = root(h);
		const writes = vi.spyOn(r.deps, "writeStore");
		expect(await r.over()).toBe(0);
		const state = h.readState();
		const scrub = scrubOf(h);
		expect(scrub.tokenHash).toBe(KEY);
		expect(scrub.markerHash).toBe(hashToken("tok-1"));
		expect(scrub.holdingLock?.user).toBe("agent-b");
		expect(scrub.chains.map((c) => c.agent)).toEqual(["agent-b", "agent-b"]);
		expect(scrub.chains.map((c) => c.handedOver)).toEqual([
			{ at: iso(T0), from: "repo", to: "agent-b" },
			{ at: iso(T0), from: "agent-c", to: "agent-b" }
		]);
		expect(scrub.chains[0]!.sessions[0]!.closedAt).toBe(iso(T0));
		expect(scrub.chains[0]!.halt).toEqual(halt);
		expect(state.reservation).toBeNull();
		expect(state.cooldownUntilMs).toBe(T0 + 30_000);
		expect(state.grants[0]!.revoked).toBe("revoke");
		expect(state.grants[0]!.items[0]!.status).toBe("dropped");
		// The one save that changes the key is the one that ends the approval.
		const first = writes.mock.calls[0]![1];
		expect([first.scrubs["scrub-1"]!.tokenHash, first.reservation, first.grants[0]!.revoked]).toEqual([KEY, null, "revoke"]);
	});

	it("leaves a drawn item drawn, and another scrub's approvals as they were", async () => {
		const drawn = { ...(grantFixture().items as Array<Record<string, unknown>>)[0], status: "drawn" };
		const foreign = grantFixture({ grantId: "grant-f", scrubId: "scrub-2", tokenHash: hashToken("tok-2") });
		const h = harness({ grants: [grantFixture({ items: [drawn] }), foreign], secondScrub: true });
		write(h, (s) => ({ ...s, reservation: pendingBatch({ scrubId: "scrub-2", tokenHash: hashToken("tok-2") }) }));
		await root(h).over();
		const state = h.readState();
		expect(state.grants[0]!.items[0]!.status).toBe("drawn");
		expect(state.grants[1]).toMatchObject({ items: [{ status: "ready" }] });
		expect(state.grants[1]!.revoked).toBeUndefined();
		expect(state.reservation?.id).toBe("abc123");
		expect(state.scrubs["scrub-2"]!.tokenHash).toBe(hashToken("tok-2"));
	});

	it.each([
		{ by: "another user", caller: B, agent: "agent-b" },
		{ by: "the same user with a new key", caller: { user: "repo", connection: CONNECTION }, agent: "repo" }
	])("the walk goes on under $by, and the old key finds nothing", async ({ caller, agent }) => {
		const h = harness({ chains: [chainFixture({ phase: "open", snapshot: null })] });
		await root(h).over("scrub-1", agent);
		await expect(h.call({ action: "lock_release", scrubToken: "tok-1" })).rejects.toThrow(/no scrub with this scrub token/);
		await h.call(
			{
				action: "reserve",
				kind: "open",
				...REPO,
				session: "sess-2",
				scrubId: "scrub-1",
				scrubToken: "tok-new",
				continuation: true,
				budgets: { transfersOut: 5 }
			},
			caller
		);
		expect(h.readState().reservation?.tokenHash).toBe(KEY);
	});

	it("asks first, naming every chain and what ends, and saves and logs both users without a hash", async () => {
		const h = harness({ chains: [chainFixture(), OTHER], grants: [grantFixture()] });
		write(h, (s) => ({ ...s, reservation: pendingBatch() }));
		const r = root(h);
		await r.over("example-org/repo");
		expect(r.lines.slice(0, 5)).toEqual([
			"Hand scrub scrub-1 over to user agent-b, with a new key?",
			` example-org/repo: moved-out, 0 of 1 issues back. Agent repo, session LIVE until ${iso(T0 + 4_965_000)}. Last action: ${iso(T0)}`,
			` example-org/other: finished. Agent agent-c, no session. Last action: ${iso(T0 - 1000)}`,
			"A delete approval of example-org/repo is waiting for a code. It will be void.",
			"1 batch approval of this scrub will end."
		]);
		expect(r.lines[5]).toBe("repo and agent-c lose access to every repo above. The old key stops working.");
		expect(r.questions).toHaveLength(1);
		const journal = JSON.stringify([r.audit, h.readState().manual ?? [], readFileSync(join(dirname(h.statePath), "manual.md"), "utf8")]);
		expect(journal).toContain("scrub-1");
		expect(journal).toContain("from repo, agent-c to agent-b");
		for (const secret of [KEY, hashToken("tok-1")]) expect(journal + r.lines.join("\n")).not.toContain(secret);
		expect(r.lines).toContain("If you added agent-b to the config just now, restart the broker first.");
	});

	it("says afterwards which halts the new agent will meet, and which switches are still open", async () => {
		const halt = { kind: "squat", label: "create-quieting", reason: "stopped here", at: iso(T0) };
		const h = harness({ chains: [chainFixture({ halt, switching: { actions: iso(T0) } })] });
		const r = root(h);
		await r.over();
		const after = r.lines.slice(r.lines.findIndex((l) => l.startsWith("Handed over")));
		expect(after.join("\n")).toContain("stopped here");
		expect(after.join("\n")).toMatch(/Actions/);
	});

	it.each([
		["no key hash", ["scrub-1", "--agent", "agent-b"], /usage|--key/],
		["a key that is no hash", ["scrub-1", "--agent", "agent-b", "--key", "tok-new"], /64 lowercase hex/],
		["a hash in capitals", ["scrub-1", "--agent", "agent-b", "--key", KEY.toUpperCase()], /64 lowercase hex/],
		["a key a scrub has", ["scrub-1", "--agent", "agent-b", "--key", hashToken("tok-1")], /a scrub has or had/],
		["a user the config doesn't list", ["scrub-1", "--agent", "unlisted", "--key", KEY], /config\.scrub\.agents/],
		["a user that isn't registered", ["scrub-1", "--agent", "unregistered", "--key", KEY], /registered agent/],
		["a name nothing has", ["example-org/nothing", "--agent", "agent-b", "--key", KEY], /no scrub/],
		["a key as an extra word", ["scrub-1", "tok-new", "--agent", "agent-b", "--key", KEY], /unexpected extra argument/],
		["a key in a flag", ["scrub-1", "--agent", "agent-b", "--key=tok-new"], /unknown flag/]
	])("refuses %s, changes nothing and repeats no key", async (_what, args, text) => {
		const h = harness();
		const before = bytes(h);
		const r = root(h);
		const err: Error = await r.run(args).then(
			() => new Error("went through"),
			(e: Error) => e
		);
		expect(err.message).toMatch(text);
		expect(err.message + r.lines.join("\n")).not.toContain("tok-new");
		expect(bytes(h)).toBe(before);
	});

	it("takes a repo's name for the scrub with an unfinished chain, and asks for the id when two have one", async () => {
		const h = harness({ secondScrub: true });
		const r = root(h);
		await expect(r.over("EXAMPLE-ORG/Repo")).rejects.toThrow(/more than one scrub: name the scrub id/);
		write(h, (s) => {
			const scrub = s.scrubs["scrub-2"]!;
			const chains = [{ ...scrub.chains[0]!, phase: "finished" as const, sessions: [], movedOut: {}, finishedAt: iso(T0 - 1000) }];
			return { ...s, scrubs: { ...s.scrubs, "scrub-2": { ...scrub, chains } } };
		});
		expect(await r.over("EXAMPLE-ORG/Repo")).toBe(0);
		expect(scrubOf(h).tokenHash).toBe(KEY);
	});

	it.each([
		[
			"a used approval that hasn't expired",
			(h: Harness) => write(h, (s) => ({ ...s, reservation: pendingBatch({ spentAt: iso(T0) }) })),
			/code .*was used.*run this again after/s
		],
		[
			"a delete sent less than ten minutes ago",
			(h: Harness) =>
				write(h, (s) => {
					const scrub = s.scrubs["scrub-1"]!;
					const chains = [{ ...scrub.chains[0]!, deleteSent: [iso(T0)] }];
					return { ...s, scrubs: { "scrub-1": { ...scrub, chains } } };
				}),
			/delete of example-org\/repo.*[Rr]un this again after/s
		],
		["a running call", (h: Harness) => void mark(runningOf(h), "one"), /call of the broker is running/]
	])("is refused during %s", async (_what, arrange, text) => {
		const h = harness();
		arrange(h);
		const before = bytes(h);
		const r = root(h);
		await expect(r.over()).rejects.toThrow(text);
		expect(r.questions).toHaveLength(0);
		expect(bytes(h)).toBe(before);
		rmSync(runningOf(h), { recursive: true, force: true });
	});

	it("goes through where the folder of marks was never made, with a broker of this version", async () => {
		const h = harness();
		rmSync(runningOf(h), { recursive: true });
		expect(await root(h).over()).toBe(0);
	});

	it.skipIf(isRoot)("is refused when the marks can't be listed", async () => {
		const h = harness();
		const { chmodSync } = await import("node:fs");
		chmodSync(runningOf(h), 0o300);
		try {
			await expect(root(h).over()).rejects.toThrow(/Restart the broker, then run this again/);
		} finally {
			chmodSync(runningOf(h), 0o700);
		}
	});

	it("goes through with the mark of a daemon that is gone", async () => {
		const h = harness();
		symlinkSync("2147483646:5:aa", join(runningOf(h), "dead"));
		expect(await root(h).over()).toBe(0);
	});

	it("is refused while another version of the package is installed than the one deployed", async () => {
		const h = harness();
		const before = bytes(h);
		const r = root(h);
		r.deps.versions = () => ({ pkg: "1.0.1", deployed: "1.0.0" });
		await expect(r.over()).rejects.toThrow(/installed package is 1\.0\.1 but the deployed service is 1\.0\.0/);
		expect(bytes(h)).toBe(before);
	});

	it("is refused without a terminal, and changes nothing on no", async () => {
		const h = harness();
		const before = bytes(h);
		const r = root(h);
		r.deps.interactive = () => false;
		await expect(r.over()).rejects.toThrow(/needs a terminal/);
		r.deps.interactive = () => true;
		r.deps.confirm = async () => false;
		expect(await r.over()).toBe(1);
		expect(r.lines.at(-1)).toBe("Nothing was changed.");
		expect(bytes(h)).toBe(before);
	});

	it("looks again after the answer: a call that began while the question waited refuses it", async () => {
		const h = harness();
		const before = bytes(h);
		const r = root(h);
		let done: () => void = () => {};
		r.deps.confirm = async () => {
			done = mark(runningOf(h), "began");
			return true;
		};
		await expect(r.over()).rejects.toThrow(/call of the broker is running/);
		expect(bytes(h)).toBe(before);
		done();
	});

	it("asks anew when the state changed while the question waited", async () => {
		const h = harness();
		const r = root(h);
		let asked = 0;
		r.deps.confirm = async () => {
			if (asked++ === 0) write(h, (s) => ({ ...s, reservation: pendingBatch() }));
			return true;
		};
		expect(await r.over()).toBe(0);
		expect(asked).toBe(2);
		expect(r.lines).toContain("A delete approval of example-org/repo is waiting for a code. It will be void.");
		expect(h.readState().reservation).toBeNull();
	});

	it("looks at the marks and saves under one hold of the state's lock", async () => {
		const h = harness();
		const r = root(h);
		const held: boolean[] = [];
		const lockName = `${basename(h.statePath)}.lock`;
		const write0 = r.deps.writeStore;
		r.deps.writeStore = (path, state, expected) => {
			held.push(readdirSync(dirname(h.statePath)).includes(lockName));
			write0(path, state, expected);
		};
		await r.over();
		expect(held[0]).toBe(true);
	});

	it("leaves the state as it was when the save fails", async () => {
		const h = harness();
		const before = bytes(h);
		const r = root(h);
		r.deps.writeStore = () => {
			throw new Error("disk full");
		};
		await expect(r.over()).rejects.toThrow("disk full");
		expect(bytes(h)).toBe(before);
	});

	it("keeps the marker's hash over two hand-overs, refuses the key before, and clears the old marker", async () => {
		const h = harness({ chains: [chainFixture({ phase: "snapshotted", sessions: [], movedOut: {} })] });
		const before = h.readState();
		const r = root(h);
		await r.over("scrub-1", "agent-b", hashToken("tok-mistyped"));
		await r.over();
		expect(scrubOf(h).markerHash).toBe(hashToken("tok-1"));
		expect(wantedMarker(h.readState())).toEqual({ ...wantedMarker(before)!, user: "agent-b" });
		await expect(r.over("scrub-1", "agent-b", hashToken("tok-1"))).rejects.toThrow(/a scrub has or had/);
		// The marker on holding still carries the first key's hash: a move goes through all the same.
		const made = (await h.call(
			{
				action: "reserve",
				kind: "open",
				...REPO,
				session: "sess-2",
				scrubId: "scrub-1",
				scrubToken: "tok-new",
				continuation: true,
				budgets: { transfersOut: 5 }
			},
			B
		)) as { detail: { reservation: { id: string } } };
		const reservationId = made.detail.reservation.id;
		await h.call({ action: "session_open", reservationId, otp: "123456", session: "sess-2", scrubToken: "tok-new" }, B);
		fn(h.github.allIssues).mockResolvedValueOnce({ count: 1, lowest: 4 });
		fn(h.github.transferIssueToHolding).mockResolvedValue({ nodeId: "node-4", number: 1 });
		await h.call({ action: "issue_transfer_out", scrubToken: "tok-new" }, B);
		expect(fn(h.github.transferIssueToHolding)).toHaveBeenCalledTimes(1);
		// The broker goes on writing the marker as its own, with the first key's hash.
		await vi.waitFor(() => expect(fn(h.github.writeHoldingMarker)).toHaveBeenCalled());
		const written = JSON.stringify(fn(h.github.writeHoldingMarker).mock.calls);
		expect(written).toContain(hashToken("tok-1"));
		expect(written).not.toContain(KEY);
	});

	it("keeps the signature of a state without a lock, and takes the old marker for the scrub's own", async () => {
		const h = harness();
		write(h, (s) => ({ ...s, scrubs: { "scrub-1": { ...s.scrubs["scrub-1"]!, holdingLock: null } } }));
		const signature = markerSignature(h.readState());
		await root(h).over();
		expect(markerSignature(h.readState())).toBe(signature);
		const marker = { scrubId: "scrub-1", tokenHash: hashToken("tok-1") };
		expect(markerRefusal(marker, KEY, h.readState().scrubs)).toBeUndefined();
	});

	it("lock-clear removes the marker of a handed-over scrub", async () => {
		const h = harness({ chains: [chainFixture({ movedOut: {} })] });
		const r = root(h);
		await r.over();
		await lockClearCommand(["scrub-1"], r.config, r.deps as unknown as ScrubDeps);
		expect(r.deps.holdingMarkerDelete).toHaveBeenCalledWith("m1");
	});

	it("makes a key by the agent's recipe that is refused where its hash belongs, and whose hash goes through", async () => {
		const { SCRUB_ACTIONS } = await import("../src/core/verbs/scrub/actions.ts");
		const status = SCRUB_ACTIONS.find((a) => a.action === "session_status")!;
		const recipe = /\(umask 077; .*?~\/\.scrub-key\)/.exec(status.description)?.[0] ?? "";
		expect(recipe, "the help holds no recipe").not.toBe("");
		const h = harness({ chains: [chainFixture({ phase: "open", snapshot: null })] });
		const home = dirname(h.statePath);
		execFileSync("bash", ["-c", recipe], { env: { ...process.env, HOME: home } });
		const key = readFileSync(join(home, ".scrub-key"), "utf8");
		// A second run fails and leaves the key there is.
		expect(() => execFileSync("bash", ["-c", recipe], { env: { ...process.env, HOME: home }, stdio: "pipe" })).toThrow();
		expect(readFileSync(join(home, ".scrub-key"), "utf8")).toBe(key);
		const before = bytes(h);
		const r = root(h);
		const err: Error = await r.over("scrub-1", "agent-b", key).then(
			() => new Error("went through"),
			(e: Error) => e
		);
		expect(err.message).toMatch(/64 lowercase hex.*make a new one/s);
		expect(err.message + r.lines.join("\n")).not.toContain(key);
		expect(bytes(h)).toBe(before);
		expect(await r.over("scrub-1", "agent-b", hashToken(key))).toBe(0);
		const open = { kind: "open", scrubId: "scrub-1", continuation: true, budgets: { transfersOut: 5 } };
		await h.call({ action: "reserve", ...REPO, session: "sess-2", scrubToken: key, ...open }, B);
		expect(h.readState().reservation?.tokenHash).toBe(hashToken(key));
	});

	it("keeps who had a chain first when it is handed to the same user again", async () => {
		const h = harness({ chains: [chainFixture(), OTHER] });
		const r = root(h);
		await r.over("scrub-1", "agent-b", hashToken("tok-mistyped"));
		h.clock.t += 60_000;
		await r.over();
		expect(scrubOf(h).chains.map((c) => c.handedOver)).toEqual([
			{ at: iso(T0 + 60_000), from: "repo", to: "agent-b" },
			{ at: iso(T0 + 60_000), from: "agent-c", to: "agent-b" }
		]);
	});

	it("is refused for the hash of an empty key", async () => {
		const h = harness();
		const before = bytes(h);
		await expect(root(h).over("scrub-1", "agent-b", hashToken(""))).rejects.toThrow(
			"This is the hash of an empty key: the file is empty. Make the key again. Nothing was changed."
		);
		expect(bytes(h)).toBe(before);
	});

	it("is refused when the version of the running broker can't be read", async () => {
		const h = harness();
		const before = bytes(h);
		const r = root(h);
		r.deps.versions = () => ({ pkg: "1.0.0", deployed: undefined as unknown as string });
		await expect(r.over()).rejects.toThrow(/version of the running broker can't be read/);
		expect(bytes(h)).toBe(before);
	});

	it("has a help text, and the agent is told how to ask for it", async () => {
		expect(scrubHelp("hand-over")).toContain("hand-over <scrub id or repo> --agent <user> --key <sha256>");
		const { SCRUB_ACTIONS } = await import("../src/core/verbs/scrub/actions.ts");
		const status = SCRUB_ACTIONS.find((a) => a.action === "session_status")!;
		expect(status.description).toContain("sudo gh-broker scrub hand-over OWNER/REPO --agent YOUR-USER --key HASH");
	});
});

describe("the old key", () => {
	const belonged = "This key belonged to scrub scrub-1 before it was handed over. Make a new one.";
	const base = { action: "reserve", session: "sess-9", scrubId: "scrub-9", scrubToken: "tok-1" };

	it.each([
		["a single open", { ...base, ...REPO, kind: "open", budgets: { transfersOut: 1 } }],
		["a batch open", { ...base, kind: "batch", step: "open", items: [{ ...REPO, budgets: { transfersOut: 1 } }] }]
	])("opens nothing under a new scrub id: %s", async (_what, args) => {
		const h = harness({ chains: [] });
		await root(h).over("scrub-1");
		await expect(h.call(args)).rejects.toThrow(belonged);
		expect(h.readState().reservation).toBeNull();
	});

	it("is refused at batch_approve when the key was handed to a scrub while the reservation waited", async () => {
		const h = harness({ chains: [] });
		await h.call({ ...base, kind: "batch", step: "open", scrubToken: "tok-new", items: [{ ...REPO, budgets: { transfersOut: 1 } }] });
		await root(h).over("scrub-1");
		const reservationId = h.readState().reservation!.id;
		await expect(
			h.call({ action: "batch_approve", reservationId, otp: "123456", session: "sess-9", scrubToken: "tok-new" })
		).rejects.toThrow(/one scrub per token/);
	});

	it("is refused at session_open when the key was handed to a scrub while the reservation waited", async () => {
		const h = harness({ chains: [] });
		await h.call({ ...base, ...REPO, kind: "open", scrubToken: "tok-new", budgets: { transfersOut: 1 } });
		await root(h).over("scrub-1");
		const reservationId = h.readState().reservation!.id;
		await expect(
			h.call({ action: "session_open", reservationId, otp: "123456", session: "sess-9", scrubToken: "tok-new" })
		).rejects.toThrow(/one scrub per token/);
		expect(Object.keys(h.readState().scrubs)).toEqual(["scrub-1"]);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});

	it.each([
		["another repo under the name", (h: Harness) => fn(h.github.identity), { id: 99, fullName: "example-org/repo" }],
		["issues still in the repo", (h: Harness) => fn(h.github.allIssues), { count: 3, lowest: undefined }]
	])("draws nothing and halts nothing from a draw still reading: %s", async (_what, read, answer) => {
		const h = harness({ grants: [grantFixture()] });
		read(h).mockImplementationOnce(async () => {
			await root(h).over("scrub-1");
			return answer;
		});
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", ...REPO, session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/changed while this call ran/
		);
		expect(h.readState().grants[0]!.items[0]!.status).toBe("dropped");
		expect(scrubOf(h).chains[0]!.halt).toBeNull();
		expect(scrubOf(h).tokenHash).toBe(KEY);
	});

	const handOver = (h: Harness): void => write(h, (s) => ({ ...s, scrubs: { "scrub-1": { ...s.scrubs["scrub-1"]!, tokenHash: KEY } } }));
	const reserveDelete = { action: "reserve", kind: "delete", ...REPO, session: "sess-1", scrubToken: "tok-1" };

	it.each([
		[
			"between the look and the mark",
			(h: Harness) => {
				const real = h.store.markRunning.bind(h.store);
				vi.spyOn(h.store, "markRunning").mockImplementationOnce(() => {
					handOver(h);
					return real();
				});
			}
		],
		[
			"during the read of a renamed repo",
			(h: Harness) => {
				write(h, (s) => {
					const scrub = s.scrubs["scrub-1"]!;
					return { ...s, scrubs: { "scrub-1": { ...scrub, chains: [{ ...scrub.chains[0]!, oldName: "example-org/before" }] } } };
				});
				fn(h.github.identity).mockImplementationOnce(async () => {
					handOver(h);
					return { id: 11, fullName: "example-org/repo" };
				});
			}
		]
	])("reserve compares the key again after its mark: handed over %s", async (_what, arrange) => {
		const h = harness();
		arrange(h);
		const err: Error = await h.call(reserveDelete).then(
			() => new Error("went through"),
			(e: Error) => e
		);
		expect(err.message).toBe("the scrub was handed over to another key while this call ran. Nothing was reserved.");
		expect(h.readState().reservation).toBeNull();
		expect(readdirSync(runningOf(h))).toEqual([]);
	});
});

describe("the approval's line", () => {
	const at = iso(T0 - 3_600_000);
	const line = `Handed over from agent-a to repo by root on ${pacificStamp(at)}.`;
	const handed = (over: Record<string, unknown> = {}) => chainFixture({ handedOver: { at, from: "agent-a", to: "repo" }, ...over });
	const single = { action: "reserve", ...REPO, session: "sess-1", scrubToken: "tok-1" };
	const batch = { action: "reserve", kind: "batch", scrubId: "scrub-1", session: "sess-1", scrubToken: "tok-1" };
	const open = { ...single, kind: "open", scrubId: "scrub-1", continuation: true, budgets: { transfersOut: 5 } };
	const ack = { npmProvenance: false, npmAck: null };

	it.each([
		["a single open", { phase: "open", snapshot: null, sessions: [] }, open],
		["a single delete", {}, { ...single, kind: "delete" }],
		["a single npm_ack", ack, { ...single, kind: "npm_ack", packages: ["pkg-a"] }],
		["a batch delete", {}, { ...batch, step: "delete", items: [REPO] }],
		["a batch npm_ack", ack, { ...batch, step: "npm_ack", items: [{ ...REPO, packages: ["pkg-a"] }] }]
	])("is in the text of %s", async (_what, chain, args) => {
		const h = harness({ chains: [handed(chain)] });
		const provenance = args.kind === "npm_ack" || ("step" in args && args.step === "npm_ack");
		fn(h.github.npmProvenance).mockResolvedValue({ provenance, packages: provenance ? ["pkg-a"] : [] });
		const result = (await h.call(args)) as { summary: string[] };
		expect(result.summary.join("\n")).toContain(line);
	});

	it("says a new key where the user stayed the same", async () => {
		const h = harness({ chains: [chainFixture({ handedOver: { at, from: "repo", to: "repo" } })] });
		const result = (await h.call({ ...single, kind: "delete" })) as { summary: string[] };
		expect(result.summary.join("\n")).toContain(`Given a new key by root on ${pacificStamp(at)}.`);
		expect(result.summary.join("\n")).not.toContain("Handed over");
	});

	it("is not in a batch open's text: its items have no chain yet", async () => {
		const h = harness({ chains: [handed({ phase: "finished", sessions: [], finishedAt: at })] });
		const result = (await h.call({ ...batch, step: "open", items: [{ ...REPO, budgets: { transfersOut: 1 } }] })) as {
			summary: string[];
		};
		expect(result.summary.join("\n")).not.toContain("Handed over");
	});

	it("is kept by the state, and a damaged one refuses the file", () => {
		const h = harness({ chains: [handed()] });
		expect(scrubOf(h).chains[0]!.handedOver).toEqual({ at, from: "agent-a", to: "repo" });
		write(h, (s) => {
			const scrub = s.scrubs["scrub-1"]!;
			const chains = [{ ...scrub.chains[0]!, handedOver: { at: "then", from: "agent-a", to: "repo" } }];
			return { ...s, scrubs: { "scrub-1": { ...scrub, chains } } };
		});
		expect(readScrubFile(h.statePath).status).toBe("corrupt");
	});
});
