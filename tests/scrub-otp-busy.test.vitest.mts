/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-otp-busy.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A scrub code the OTP gate refused as busy (another process was writing the OTP state, #418)
 * was not looked at, so the reservation stays and the same code can be sent again. Every other
 * refused code voids the reservation.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubRefusal, ScrubService } from "../src/scrub/service.ts";
import { OtpRefusal } from "../src/types.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { type ScrubState } from "../src/scrub/types.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-otp-busy-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const T0 = Date.parse("2026-12-01T12:00:00.000Z"); // an exact 30 s step boundary
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

// No nulls: null is the walk cap (unknown total), which the consume now refuses — a
// fixture with nulls would read as a capped read.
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
	stops: { archived: false, format: "sha1", immutable: [] },
	watchers: 2,
	...over
});

function harness() {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	const clock = { t: T0 };
	// Zero CREATION cooldown (the fresh-store one slice 1 tests); the service keeps the
	// configured 120 s for lapses, voids, consumes and cancels.
	const store = new ScrubStore(statePath, () => clock.t, 0);
	const sleep = vi.fn(async (ms: number) => {
		clock.t += ms;
	});
	const gate = { authorizeOnce: vi.fn(() => ({ otp: "single-use" as const })), lastScrubStep: vi.fn(() => 4242) };
	const github: ScrubGithub = {
		identity: vi.fn(async (fullName: string) => (fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo" } : undefined)),
		maxIssueNumber: vi.fn(async () => 7),
		pullCount: vi.fn(async () => 0),
		destructionSet: vi.fn(async () => READ_SET()),
		readSnapshot: vi.fn(async () => ({
			kinds: {
				meta: {},
				features: {},
				default_branch: "main",
				merge: {},
				labels: [],
				milestones: [],
				custom_properties: [],
				variables: {},
				environments: [],
				webhooks: [],
				collaborators: [],
				teams: [],
				actions: {}
			},
			issueState: {},
			orgSecretAccess: { actions: [], dependabot: [], variables: [] }
		})),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => undefined),
		writeHoldingMarker: vi.fn(async () => {})
	};
	const repoIds = { holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" };
	const service = new ScrubService(
		store,
		() => repoIds,
		() => undefined,
		{
			gate,
			github,
			now: () => clock.t,
			sleep
		}
	);
	const caller = { user: "repo", connection: "c1a2b3c4d5e6f7a8" };
	/** Handle a call and unwrap the outcome's result (the audit context rides beside it). */
	const call = (args: Record<string, unknown>, who: { user: string; connection?: string } = caller): Promise<unknown> =>
		service.handle(args, who).then((o) => o.result);
	const reserveArgs = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
		action: "reserve",
		kind: "open",
		owner: "example-org",
		repo: "repo",
		session: "sess-1",
		scrubToken: "tok-1",
		scrubId: "scrub-1",
		budgets: { transfersOut: 10 },
		...over
	});
	const openArgs = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
		action: "session_open",
		reservationId: "will-be-set",
		otp: "123456",
		session: "sess-1", // the exact name the reserve was made with
		scrubToken: "tok-1",
		...over
	});
	/** Reserve, then return the arguments for its consuming open. */
	const reserveThenOpen = async (over: Record<string, unknown> = {}) => {
		await service.handle(reserveArgs(over), caller);
		const { id } = readScrubFile(statePath).state.reservation!;
		return openArgs({ reservationId: id, ...over });
	};
	/** Seed the store file directly (as the CLI would write it), then make the store re-read it. */
	const seed = (state: ScrubState): void => {
		writeScrubFile(statePath, state, OWNER);
		store.read();
	};
	const readState = (): ScrubState => readScrubFile(statePath).state;
	return {
		dir,
		statePath,
		clock,
		store,
		sleep,
		gate,
		github,
		service,
		caller,
		call,
		reserveArgs,
		openArgs,
		reserveThenOpen,
		seed,
		readState
	};
}

afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

const BUSY =
	"OTP could not be checked: another gh-broker process (4242) is writing the OTP state. The code was not used; send it again. Nothing was run.";

describe("session_open when the OTP gate is busy", () => {
	it("refuses with the gate's text and leaves the reservation pending, and the same code is then accepted", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		const cooldown = h.readState().cooldownUntilMs;
		h.gate.authorizeOnce.mockImplementationOnce((() => {
			throw new OtpRefusal(BUSY, { otp: "single-use" }, { busy: true });
		}) as never);
		const refused = await h.call(args, h.caller).catch((err: ScrubRefusal) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).message).toBe(BUSY);
		expect((refused as ScrubRefusal).otp).toEqual({ otp: "single-use" });
		const state: ScrubState = h.readState();
		expect(state.reservation).not.toBeNull();
		expect(state.reservation!.spentAt).toBeUndefined();
		expect(state.cooldownUntilMs).toBe(cooldown);
		// The same code, sent again, is accepted.
		await expect(h.call(args, h.caller)).resolves.toBeDefined();
		expect(h.gate.authorizeOnce).toHaveBeenCalledTimes(2);
	});

	it("still voids the reservation for a code that was refused for another reason", async () => {
		const h = harness();
		const args = await h.reserveThenOpen();
		h.gate.authorizeOnce.mockImplementationOnce((() => {
			throw new OtpRefusal("OTP code was not accepted", { otp: "single-use" });
		}) as never);
		await expect(h.call(args, h.caller)).rejects.toThrow(/The reservation is voided/);
		expect(h.readState().reservation).toBeNull();
	});
});
