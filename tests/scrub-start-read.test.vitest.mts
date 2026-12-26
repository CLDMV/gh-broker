/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-start-read.test.vitest.mts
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
 * A failed read at start (#396): the id check is tried again by itself, and the grants of
 * before the start are ended before any call runs, however late the state can first be read.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createScrub } from "../src/scrub/setup.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { OtpGate } from "../src/otp/gate.ts";
import { base32Encode } from "../src/otp/totp.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-start-read-tests");
mkdirSync(ROOT, { recursive: true });
const OWNER = { uid: process.getuid!(), gid: process.getgid!() };
const MIN = 60_000;
const SEEDS: Record<string, string> = {
	"cred:scrub-pat": "token",
	"cred:otp-seed": base32Encode(Buffer.from("12345678901234567890", "ascii")),
	"cred:scrub-seed": base32Encode(Buffer.from("abcdefghijklmnopqrst", "ascii"))
};
const secrets = { has: (ref: string) => ref in SEEDS, resolve: (ref: string) => SEEDS[ref]! };
const IDS: Record<string, number> = { "example-org/infra": 1, "example-org/holding": 2 };

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const READ_SET = (over: Record<string, unknown> = {}) => ({
	forks: 0,
	pullRequests: 0,
	discussions: 0,
	wiki: false,
	projects: 0,
	releases: 0,
	releaseAssets: 0,
	packages: 0,
	pages: false,
	actionsArtifacts: 0,
	securityAdvisories: 0,
	secrets: { repo: 0, environment: 0, dependabot: 0, codespaces: 0 },
	deployKeys: 0,
	stars: 2,
	watchers: 2,
	...over
});

const github = () =>
	({
		identity: vi.fn(async (fullName: string) => {
			if (fullName === "example-org/repo") return { id: 11, fullName: "example-org/repo" };
			if (fullName === "example-org/holding") return { id: 2, fullName: "example-org/holding" };
			if (fullName === "example-org/infra") return { id: 1, fullName: "example-org/infra" };
			return undefined;
		}),
		pullCount: vi.fn(async () => 0),
		destructionSet: vi.fn(async () => READ_SET()),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => undefined),
		writeHoldingMarker: vi.fn(async () => {}),
		// Round-DC: the owner-list coverage check's seams — the org's list sees the repo
		// (the coverage proof passes), and the token's login is not the repo's owner (the
		// org route).
		authenticatedLogin: vi.fn(async () => "scrub-bot"),
		ownerRepoList: vi.fn(async () => [{ id: 11, fullName: "example-org/repo" }]),
		npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] })),
		allIssues: vi.fn(async () => ({ count: 0, lowest: undefined })),
		maxIssueNumber: vi.fn(async () => 7)
	}) as unknown as ScrubGithub;

function world() {
	const dir = mkdtempSync(join(ROOT, "case-"));
	const statePath = join(dir, "scrub-state.json");
	const config: any = {
		otp: { seed: "cred:otp-seed", statePath: join(dir, "otp-state.json") },
		scrub: {
			agents: ["repo"],
			credential: "cred:scrub-pat",
			otpSeed: "cred:scrub-seed",
			holdingRepo: "example-org/holding",
			protectedRepos: ["example-org/infra", "example-org/holding"]
		}
	};
	const resolveId = vi.fn(async (name: string): Promise<number | undefined> => IDS[name]);
	const grant = {
		grantId: "grant-1",
		step: "delete" as const,
		scrubId: "scrub-1",
		session: "sess-1",
		connectionId: "c1a2b3c4d5e6f7a8",
		tokenHash: hashToken("tok-1"),
		createdAt: new Date(Date.now() - MIN).toISOString(),
		expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
		agent: "repo",
		items: []
	};
	const save = (over: Partial<ScrubState> = { grants: [grant] }) =>
		writeScrubFile(statePath, { ...emptyScrubState(Date.now()), ...over }, OWNER);
	/** A folder where the file belongs: the read fails this time (EISDIR), and says nothing about the content. */
	const block = () => {
		rmSync(statePath, { recursive: true, force: true });
		mkdirSync(statePath);
	};
	const unblock = () => {
		rmSync(statePath, { recursive: true });
		save();
	};
	const revoked = () => readScrubFile(statePath).state.grants[0]?.revoked;
	const wire = () =>
		createScrub(config, secrets as any, resolveId, {
			gate: new OtpGate(config, secrets as any),
			github: github(),
			resolveLogin: async () => "repo-scrub"
		});
	return { statePath, config, resolveId, save, block, unblock, revoked, wire };
}

type Wiring = Awaited<ReturnType<typeof createScrub>>;
const call = (wiring: Wiring, args: Record<string, unknown> = { action: "session_status" }) =>
	wiring.service!.handle(args, { user: "repo", connection: "c1a2b3c4d5e6f7a8" }).then((o) => o.result);

describe("an id check that failed at start", () => {
	/** A started wiring whose id check fails until `ids.up`. */
	async function failing() {
		vi.useFakeTimers();
		const w = world();
		const ids = { up: false };
		w.resolveId.mockImplementation(async (name) => (ids.up ? IDS[name] : undefined));
		const wiring = await w.wire();
		const started = vi.spyOn(wiring.service!, "start").mockImplementation(() => {});
		/** Id checks so far: each one looks up `infra` once. */
		const checks = () => w.resolveId.mock.calls.filter(([name]) => name === "example-org/infra").length;
		expect(wiring.start).toBeTypeOf("function");
		wiring.start();
		await vi.advanceTimersByTimeAsync(0);
		return { ...w, ids, wiring, started, checks };
	}

	it("is tried again after 1, 2, 4 minutes and so on, up to an hour apart", async () => {
		const w = await failing();
		expect(w.checks()).toBe(1);
		let done = 1;
		for (const minutes of [1, 2, 4, 8, 16, 32, 60, 60]) {
			await vi.advanceTimersByTimeAsync(minutes * MIN - 1);
			expect(w.checks()).toBe(done);
			await vi.advanceTimersByTimeAsync(1);
			expect(w.checks()).toBe(++done);
		}
		expect(w.started).not.toHaveBeenCalled();
	});

	it("makes scrub available without a restart, and starts the service once", async () => {
		const w = await failing();
		w.ids.up = true;
		await vi.advanceTimersByTimeAsync(MIN);
		await expect(call(w.wiring)).resolves.toMatchObject({ chains: [] });
		await vi.advanceTimersByTimeAsync(120 * MIN);
		expect(w.checks()).toBe(2);
		expect(w.started).toHaveBeenCalledTimes(1);
	});

	it("starts one new check for ten refused calls once the last is over a minute old", async () => {
		const w = await failing();
		await vi.advanceTimersByTimeAsync(7 * MIN);
		const before = w.checks();
		await expect(call(w.wiring)).rejects.toThrow(/call again in a minute/);
		expect(w.checks()).toBe(before);
		await vi.advanceTimersByTimeAsync(MIN);
		w.ids.up = true;
		await Promise.all(Array.from({ length: 10 }, () => expect(call(w.wiring)).rejects.toThrow(/unavailable right now/)));
		await vi.advanceTimersByTimeAsync(0);
		expect(w.checks()).toBe(before + 1);
		expect(w.started).toHaveBeenCalledTimes(1);
		await expect(call(w.wiring)).resolves.toMatchObject({ chains: [] });
		await vi.advanceTimersByTimeAsync(120 * MIN);
		expect(w.checks()).toBe(before + 1);
		expect(w.started).toHaveBeenCalledTimes(1);
	});

	it("says that a changed config or credential still needs a restart", async () => {
		const w = await failing();
		expect(w.wiring.problem()).toContain(
			"it is tried again by itself, so call again in a minute. A changed config or credential needs a restart."
		);
	});
});

describe("a state file that couldn't be used at start", () => {
	/** A wired broker whose ids are settled. */
	async function started(w: ReturnType<typeof world>) {
		const wiring = await w.wire();
		await wiring.settleIds();
		return wiring;
	}

	it("unreadable, then readable: the next call works and no grant from before is live", async () => {
		const w = world();
		w.block();
		const wiring = await started(w);
		expect(wiring.service).toBeDefined();
		await expect(call(wiring)).rejects.toThrow(/could not be read just now \(EISDIR\)\. Nothing was run/);
		w.unblock();
		await expect(call(wiring)).resolves.toMatchObject({ chains: [] });
		expect(w.revoked()).toBe("connection");
	});

	it("malformed, then repaired: the next call works and ends the grants of before", async () => {
		const w = world();
		writeFileSync(w.statePath, "{");
		const wiring = await started(w);
		await expect(call(wiring)).rejects.toThrow(/sudo gh-broker scrub reset/);
		w.save();
		await expect(call(wiring)).resolves.toMatchObject({ chains: [] });
		expect(w.revoked()).toBe("connection");
	});

	it("ends them once: a grant written after that is left alone", async () => {
		const w = world();
		w.block();
		const wiring = await started(w);
		w.unblock();
		await call(wiring);
		w.save();
		await call(wiring);
		expect(w.revoked()).toBeUndefined();
	});

	it("refuses the call when the end of the grants can't be saved, and the next one works", async () => {
		const w = world();
		w.block();
		const wiring = await started(w);
		w.unblock();
		const write = vi.spyOn(ScrubStore.prototype, "write").mockImplementationOnce(() => {
			throw new Error("disk full");
		});
		await expect(call(wiring)).rejects.toThrow(/grants from before the restart could not be ended \(disk full\)\. Nothing was run/);
		expect(w.revoked()).toBeUndefined();
		write.mockRestore();
		await expect(call(wiring)).resolves.toMatchObject({ chains: [] });
		expect(w.revoked()).toBe("connection");
	});

	it("refuses the call when the file can't be read again while the grants are being ended", async () => {
		const w = world();
		w.block();
		const wiring = await started(w);
		w.unblock();
		const store = wiring.service!.store;
		const read = store.read.bind(store);
		let looks = 0;
		vi.spyOn(store, "read").mockImplementation(() => (++looks === 2 ? { ok: false, since: "x", busy: "EMFILE" } : read()));
		await expect(call(wiring)).rejects.toThrow(/\(EMFILE\)\. Nothing was run/);
		expect(w.revoked()).toBeUndefined();
		await call(wiring);
		expect(w.revoked()).toBe("connection");
	});
});

describe("root's reset and import", () => {
	it("say that the running broker picks the file up", async () => {
		const w = world();
		const from = join(mkdtempSync(join(ROOT, "from-")), "scrub-state.json");
		writeScrubFile(from, emptyScrubState(Date.now()), OWNER);
		const logs: string[] = [];
		const deps = {
			log: (line: string) => logs.push(line),
			error: () => {},
			now: () => Date.now(),
			rename: renameSync,
			readStore: (p: string) => readScrubFile(p),
			writeStore: (p: string, state: ScrubState) => writeScrubFile(p, state, OWNER)
		};
		for (const [command, rest] of [
			["import", [from]],
			["reset", []]
		] as Array<[string, string[]]>) {
			logs.length = 0;
			await scrubCommand(command, rest, w.config, deps as never);
			expect(logs.join("\n")).toContain(
				"The running broker picks this up on the next call. If scrub was switched off when the broker started, restart it: sudo systemctl restart gh-broker."
			);
		}
	});
});

/** A reservation made by the broker of before, ready for a session_open. */
async function reserved(w: ReturnType<typeof world>) {
	const store = new ScrubStore(w.statePath, Date.now, 0);
	const before = new ScrubService(
		store,
		() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
		() => undefined,
		{ github: github(), sleep: async () => {} }
	);
	const made = (await before
		.handle(
			{
				action: "reserve",
				kind: "open",
				owner: "example-org",
				repo: "repo",
				session: "sess-1",
				scrubToken: "tok-1",
				scrubId: "scrub-1",
				budgets: { transfersOut: 10 }
			},
			{ user: "repo", connection: "c1a2b3c4d5e6f7a8" }
		)
		.then((o) => o.result)) as { detail: { reservation: { id: string } } };
	return { action: "session_open", reservationId: made.detail.reservation.id, session: "sess-1", scrubToken: "tok-1" };
}

describe("a pending reservation across a restart", () => {
	it("survives, and doesn't run without a code", async () => {
		const w = world();
		const open = await reserved(w);
		const wiring = await w.wire();
		await wiring.settleIds();
		await call(wiring);
		expect(readScrubFile(w.statePath).state.reservation?.id).toBe(open.reservationId);
		await expect(call(wiring, open)).rejects.toThrow(/one-time code/);
		expect(Object.values(readScrubFile(w.statePath).state.scrubs).flatMap((s) => s.chains)).toEqual([]);
	});

	it("stays, and says to send the code again, while another process holds the state's lock", async () => {
		const w = world();
		const open = await reserved(w);
		const wiring = await w.wire();
		await wiring.settleIds();
		symlinkSync(`${process.ppid}:other`, `${w.statePath}.lock`);
		await expect(call(wiring, open)).rejects.toThrow(
			/could not be marked as used \(the scrub state could not be saved: another gh-broker process .*\), so the code was not checked\. The reservation stays: send the code again\./
		);
		expect(readScrubFile(w.statePath).state.reservation?.id).toBe(open.reservationId);
		rmSync(`${w.statePath}.lock`);
		await expect(call(wiring, open)).rejects.toThrow(/one-time code/);
	});
});
