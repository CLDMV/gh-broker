/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-running-marks.test.vitest.mts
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
 * The marks of running calls (#555): every running scrub call leaves a mark in `running/` beside the state file, made
 * under the state's lock, so that another process sees which calls are running.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as lock from "../src/lock.ts";
import { ScrubStore } from "../src/scrub/store.ts";
import { createScrub } from "../src/scrub/setup.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { chainFixture, cleanHarnessDirs, grantFixture, harness } from "./scrub-batch-harness.mts";

const ROOT = join(process.cwd(), "tmp", `scrub-running-marks-tests-${process.pid}`);
mkdirSync(ROOT, { recursive: true });
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const isRoot = process.getuid?.() === 0;
/** A process id no process can have just now: above the kernel's largest. */
const DEAD = 2147483646;

const children: ChildProcess[] = [];
beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	for (const child of children.splice(0)) child.kill("SIGKILL");
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
	cleanHarnessDirs();
});

/** `mark` and `marks`, or a failed assertion when the lock has none. */
function api() {
	expect(typeof lock.mark, "lock.ts has mark").toBe("function");
	expect(typeof lock.marks, "lock.ts has marks").toBe("function");
	return { mark: lock.mark, marks: lock.marks };
}

const folder = (): string => mkdtempSync(join(ROOT, "case-"));

/** When a process started, as /proc says it (field 22). */
function started(pid: number): number {
	const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
	return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
}

/** A live process that isn't this one. */
function other(): number {
	const child = spawn("sleep", ["60"], { stdio: "ignore" });
	children.push(child);
	if (child.pid === undefined) throw new Error("no child");
	return child.pid;
}

/** Marks that count for nothing: a dead process's, a reused number's, and one with this number that wasn't made here. */
function deadMarks(dir: string, live: number): void {
	symlinkSync(`${DEAD}:5:aa`, join(dir, "dead"));
	symlinkSync(`${live}:${started(live) + 1}:aa`, join(dir, "reused"));
	symlinkSync(`${process.pid}:${started(process.pid)}:aa`, join(dir, "left"));
}

/** Runs `look` with the folder's mode changed. */
function withMode(dir: string, mode: number, look: () => void): void {
	chmodSync(dir, mode);
	try {
		look();
	} finally {
		chmodSync(dir, 0o700);
	}
}

describe("the marks of a folder", () => {
	it("a mark is a link that names this process and its start, listed until it is removed", () => {
		const dir = folder();
		const remove = api().mark(dir, "one");
		expect(readlinkSync(join(dir, "one"))).toMatch(new RegExp(`^${process.pid}:${started(process.pid)}:[0-9a-f]{16}$`));
		expect(api().marks(dir)).toEqual([{ file: join(dir, "one"), holder: process.pid }]);
		remove();
		expect(readdirSync(dir)).toEqual([]);
	});

	it("counts another live process's mark, also one without a start time, and no dead one", () => {
		const dir = folder();
		const pid = other();
		deadMarks(dir, pid);
		symlinkSync(`${pid}:${started(pid)}:bb`, join(dir, "with"));
		symlinkSync(`${pid}::cc`, join(dir, "without"));
		const live = api().marks(dir);
		expect(live.sort((a, b) => a.file.localeCompare(b.file))).toEqual([
			{ file: join(dir, "with"), holder: pid },
			{ file: join(dir, "without"), holder: pid }
		]);
	});

	it.skipIf(isRoot)("refuses a folder that isn't there or can't be listed, and an entry that can't be looked at", () => {
		const { marks } = api();
		const dir = folder();
		symlinkSync(`${DEAD}:5:aa`, join(dir, "one"));
		expect(() => marks(join(dir, "none"))).toThrow(/ENOENT/);
		withMode(dir, 0o300, () => expect(() => marks(dir)).toThrow(/EACCES/));
		withMode(dir, 0o600, () => expect(() => marks(dir)).toThrow(`${join(dir, "one")} can't be looked at`));
	});

	it.skipIf(isRoot)("a mark that can't be removed is removed with the next one", () => {
		const dir = folder();
		const remove = api().mark(dir, "stuck");
		withMode(dir, 0o500, remove);
		expect(readdirSync(dir)).toEqual(["stuck"]);
		api().mark(folder(), "next")();
		expect(readdirSync(dir)).toEqual([]);
	});
});

describe("the daemon's start", () => {
	it("makes the folder for its own user, and removes the marks that count no more: nothing else", () => {
		const dir = folder();
		const running = join(dir, "running");
		new ScrubStore(join(dir, "scrub-state.json"));
		expect(existsSync(running)).toBe(true);
		expect(statSync(running).mode & 0o777).toBe(0o700);
		const pid = other();
		const mine = api().mark(running, "mine");
		deadMarks(running, pid);
		symlinkSync(`${pid}:${started(pid)}:bb`, join(running, "theirs"));
		symlinkSync("nobody", join(running, "no-process"));
		lutimesSync(join(running, "no-process"), 1, 1);
		new ScrubStore(join(dir, "scrub-state.json"));
		expect(readdirSync(running).sort()).toEqual(["mine", "no-process", "theirs"]);
		mine();
	});

	it("keeps scrub off when the folder can't be made", async () => {
		const dir = folder();
		writeFileSync(join(dir, "running"), "");
		const config = {
			otp: { seed: "cred:otp", statePath: join(dir, "otp-state.json") },
			scrub: { credential: "cred:pat", otpSeed: "cred:seed" }
		};
		const secrets = { has: (ref: string) => ref !== "cred:otp", resolve: () => "A".repeat(32) };
		const wiring = await createScrub(config as never, secrets as never, async () => 1);
		expect(wiring.problem()).toMatch(/^its state folder could not be created \(EEXIST/);
		expect(wiring.service).toBeUndefined();
	});
});

type Harness = ReturnType<typeof harness>;
const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const runningOf = (h: Harness): string => join(dirname(h.statePath), "running");
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const draw = { action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS };
const reserveDelete = { action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS };
const transfer = { action: "issue_transfer_out", scrubToken: "tok-1" };
const AT = "2026-12-01T12:00:00.000Z";
const session = { openedAt: AT, expiresAt: "2026-12-01T13:00:00.000Z", declared: { transfersOut: 5 }, remaining: { transfersOut: 2 } };
const moving = () =>
	harness({ chains: [chainFixture({ phase: "snapshotted", sessions: [{ ...session, globalShare: 500 }], movedOut: {} })] });

/** A harness with a continuation reserved, and the session_open that goes with it. */
async function reservedOpen(): Promise<{ h: Harness; args: Record<string, unknown>; again: () => Promise<unknown> }> {
	const h = harness({ chains: [chainFixture({ phase: "open", snapshot: null, sessions: [] })] });
	const reserve = { ...reserveDelete, kind: "open", session: "sess-2", scrubId: "scrub-1", continuation: true };
	const again = (): Promise<unknown> => h.call({ ...reserve, budgets: { transfersOut: 5 } });
	const made = (await again()) as { detail: { reservation: { id: string } } };
	const reservationId = made.detail.reservation.id;
	return { h, args: { action: "session_open", reservationId, otp: "123456", session: "sess-2", scrubToken: "tok-1" }, again };
}

interface Way {
	name: string;
	/** The GitHub method during which the call is looked at. */
	during: string;
	begin: () => Promise<{ h: Harness; run: () => Promise<unknown> }>;
}

/** `args` as the call of `h`. */
const on = (h: Harness, args: Record<string, unknown>) => ({ h, run: (): Promise<unknown> => h.call(args) });

const locked: Way[] = [
	{ name: "an action in a live session", during: "allIssues", begin: async () => on(moving(), transfer) },
	{
		name: "a delete with its reservation",
		during: "repoDelete",
		begin: async () => {
			const h = harness();
			await h.call(reserveDelete);
			return on(h, { action: "repo_delete", reservationId: h.readState().reservation?.id, otp: "123456", ...ARGS });
		}
	},
	{ name: "a reserve", during: "identity", begin: async () => on(harness(), reserveDelete) },
	{ name: "a batch draw", during: "repoDelete", begin: async () => on(harness({ grants: [grantFixture()] }), draw) }
];

// session_open takes its mark after its code is used, so it is not among those refused with nothing used.
const marked: Way[] = [
	...locked,
	{
		name: "a session_open",
		during: "readSnapshot",
		begin: async () => {
			const { h, args } = await reservedOpen();
			return on(h, args);
		}
	}
];

describe("a running call", () => {
	it.each(marked)("$name has a mark while it runs, and none after", async ({ during, begin }) => {
		const { h, run } = await begin();
		const mock = fn((h.github as unknown as Record<string, unknown>)[during]);
		const real = mock.getMockImplementation() as (...args: unknown[]) => unknown;
		let seen: unknown[] | undefined;
		mock.mockImplementationOnce(async (...args: unknown[]) => {
			seen = [];
			seen = api().marks(runningOf(h));
			return real(...args);
		});
		// How the call ends is not this row's question, once it got as far as the method.
		await run().catch((err: unknown) => {
			if (seen === undefined) throw err;
		});
		expect(seen).toMatchObject([{ holder: process.pid }]);
		expect(readdirSync(runningOf(h))).toEqual([]);
	});
});

describe("no mark, no call", () => {
	it.each(locked)("$name is refused without the state's lock: nothing sent, counted or used", async ({ during, begin }) => {
		const { h, run } = await begin();
		const before = readFileSync(h.statePath, "utf8");
		const github = fn((h.github as unknown as Record<string, unknown>)[during]);
		github.mockClear();
		h.gate.authorizeOnce.mockClear();
		const file = `${h.statePath}.lock`;
		symlinkSync(`${process.ppid}:other`, file);
		await expect(run()).rejects.toMatchObject({ message: `Nothing was run: ${lock.heldText(h.statePath, process.ppid, file)}` });
		expect(readFileSync(h.statePath, "utf8")).toBe(before);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(github).not.toHaveBeenCalled();
		expect(readdirSync(runningOf(h))).toEqual([]);
	});

	it("is refused when the folder of the marks is gone, and leaves no entry: the call runs once it is back", async () => {
		const h = moving();
		rmSync(runningOf(h), { recursive: true, force: true });
		await expect(h.call(transfer)).rejects.toThrow(
			/^Nothing was run: the mark of this call could not be made \(ENOENT.*\)\. Restart the broker\.$/
		);
		expect(h.github.allIssues).not.toHaveBeenCalled();
		mkdirSync(runningOf(h));
		await expect(h.call(transfer)).resolves.toBeTruthy();
	});

	it("says in a session_open that the code was used all the same", async () => {
		const { h, args } = await reservedOpen();
		rmSync(runningOf(h), { recursive: true, force: true });
		await expect(h.call(args)).rejects.toThrow(
			/^the open's write failed \(Nothing was run: .*\) — the code's spend IS recorded all the same, so this reservation can never/
		);
		expect(h.readState().reservation?.spentAt).toBeDefined();
	});
});

const failedSaves = [
	{
		name: "a draw",
		begin: async () => {
			const h = harness({ grants: [grantFixture()] });
			return { h, args: draw, said: /disk full/, goesOn: async (): Promise<unknown> => h.call(draw) };
		}
	},
	{
		name: "a session_open",
		begin: async () => {
			const { h, args, again } = await reservedOpen();
			const said = /the open's write failed \(disk full\) — the code's spend IS recorded, so/;
			// The used reservation holds the slot until it lapses; the cooldown follows.
			const goesOn = async (): Promise<unknown> => {
				h.clock.t = Date.parse(h.readState().reservation!.expiresAt) + 120_001;
				return again();
			};
			return { h, args, said, goesOn };
		}
	}
];

describe("a save that fails after the mark", () => {
	it.each(failedSaves)("$name: gives back entry and mark", async ({ begin }) => {
		const { h, args, said, goesOn } = await begin();
		const chains = h.readState().scrubs;
		const write = h.store.write.bind(h.store);
		let failed = false;
		// The first write made while a mark is there.
		vi.spyOn(h.store, "write").mockImplementation((state, lines) => {
			if (!failed && existsSync(runningOf(h)) && readdirSync(runningOf(h)).length > 0) {
				failed = true;
				throw new Error("disk full");
			}
			write(state, lines);
		});
		await expect(h.call(args)).rejects.toThrow(said);
		expect(failed).toBe(true);
		expect(readdirSync(runningOf(h))).toEqual([]);
		expect(h.readState().scrubs).toEqual(chains);
		await expect(goesOn()).resolves.toBeTruthy();
	});
});

describe("lock_release, which has no mark", () => {
	it("is refused when the scrub got another key while it was reading", async () => {
		const h = harness({ chains: [chainFixture({ phase: "finished", finishedAt: AT, sessions: [] })] });
		fn(h.github.holdingMarker).mockImplementationOnce(async () => {
			const state = h.readState();
			const scrub = { ...state.scrubs["scrub-1"]!, tokenHash: hashToken("tok-new") };
			writeScrubFile(h.statePath, { ...state, scrubs: { "scrub-1": scrub } }, OWNER);
			return undefined;
		});
		await expect(h.call({ action: "lock_release", scrubToken: "tok-1" })).rejects.toThrow(
			"no scrub with this scrub token — nothing to release"
		);
		// The key was right when the call began: it got as far as the reads.
		expect(h.github.holdingIssues).toHaveBeenCalled();
		expect(h.readState().scrubs["scrub-1"]?.holdingLock).not.toBeNull();
	});
});
