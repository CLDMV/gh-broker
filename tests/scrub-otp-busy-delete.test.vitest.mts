/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-otp-busy-delete.test.vitest.mts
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
 * A consuming `repo_delete` whose code the OTP gate refused as busy (#418): the code was not
 * looked at, so the reservation stays pending and the same code is accepted when sent again.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubRefusal, ScrubService } from "../src/scrub/service.ts";
import { OtpRefusal } from "../src/types.ts";

import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { type ScrubState } from "../src/scrub/types.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { NO_SETTINGS } from "./helpers/scrub-saved-settings.mts";

const ROOT = join(process.cwd(), "tmp", "scrub-otp-busy-delete-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();

// No nulls: null is the walk cap (unknown total), which the draw and the consume now
// refuse — a fixture with nulls would read as a capped read.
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

const SNAPSHOT = {
	format: 1,
	takenAt: iso(T0),
	kinds: { labels: [] },
	issueState: {},
	settings: NO_SETTINGS,
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
};

/** A chain in the moved-out phase: issues transferred, the snapshot taken, no session expiry soon. */
const chainFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	oldId: 11,
	oldName: "example-org/repo",
	newId: null,
	maxNumber: 7,
	agent: "repo",
	phase: "moved-out",
	nextNumber: 1,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [
		{
			openedAt: iso(T0),
			expiresAt: iso(T0 + 4_965_000),
			declared: { transfersOut: 5 },
			remaining: { transfersOut: 2 },
			globalShare: 500
		}
	],
	snapshot: SNAPSHOT,
	destructionSet: READ_SET(),
	npmAck: null,
	delete: { attempted: null, confirmed: null },
	create: { attempted: null, confirmed: null },
	movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" }, "node-4": { originalNumber: 4, resolution: "in-holding" } },
	rebuilt: {},
	placeholders: [],
	restoreKinds: {},
	stepsAccepted: [],
	...over
});

function harness(seedChain: Record<string, unknown> | Array<Record<string, unknown>> = chainFixture()) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	const clock = { t: T0 };
	const store = new ScrubStore(statePath, () => clock.t, 0);
	const sleep = vi.fn(async (ms: number) => {
		clock.t += ms;
	});
	const gate = { authorizeOnce: vi.fn(() => ({ otp: "single-use" as const })), lastScrubStep: vi.fn(() => 4242) };
	let deleted = false; // a DELETE ran in this process: the owner list no longer shows the repo
	const github: ScrubGithub = {
		identity: vi.fn(async (fullName: string) => (fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo" } : undefined)),
		issueNodeById: vi.fn(async () => undefined),
		findTransferredIssue: vi.fn(async () => undefined),
		maxIssueNumber: vi.fn(async () => 7),
		destructionSet: vi.fn(async () => READ_SET()),
		readSnapshot: vi.fn(async () => ({
			...SNAPSHOT,
			kinds: { labels: [] },
			issueState: {},
			orgSecretAccess: { actions: [], dependabot: [], variables: [] }
		})),
		readSettings: vi.fn(async () => NO_SETTINGS),
		allIssues: vi.fn(async () => ({ count: 0, lowest: undefined })),
		pullCount: vi.fn(async () => 0),
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: "2026-11-01T10:00:00Z" })),
		transferIssueToHolding: vi.fn(async () => ({ nodeId: "n", number: 1 })),
		transferNode: vi.fn(async () => ({ number: 9, fullName: "example-org/repo" })),
		repoNodeId: vi.fn(async () => "holding-node"),
		holdingLabels: vi.fn(async () => []),
		holdingMilestones: vi.fn(async () => []),
		createHoldingLabel: vi.fn(async () => {}),
		createHoldingMilestone: vi.fn(async () => {}),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => ({ sha: "m1", content: { scrubId: "scrub-1", tokenHash: hashToken("tok-1") } })),
		// Round-DC: the owner-list coverage check's seams — the list sees the repo until a
		// DELETE ran in this process (the fake's real semantics), and the token's login is
		// not the repo's owner (the org route).
		authenticatedLogin: vi.fn(async () => "scrub-bot"),
		ownerRepoList: vi.fn(async () =>
			deleted
				? []
				: [
						{ id: 11, fullName: "example-org/repo" },
						{ id: 42, fullName: "example-org/repo" }
					]
		),
		writeHoldingMarker: vi.fn(async () => {}),
		deleteHoldingMarker: vi.fn(async () => {}),
		repoDelete: vi.fn(async () => {
			deleted = true; // the owner list no longer shows the repo (round-DC)
		}),
		npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] }))
	};
	const repoIds = { holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" };
	const service = new ScrubService(
		store,
		() => repoIds,
		() => undefined,
		{ gate, github, now: () => clock.t, sleep }
	);
	const caller = { user: "repo", connection: "c1a2b3c4d5e6f7a8" };
	const call = (args: Record<string, unknown>, who: { user: string; connection?: string } = caller): Promise<unknown> =>
		service.handle(args, who).then((o) => o.result);
	const state: ScrubState = {
		version: 1,
		clockFloorMs: T0,
		cooldownUntilMs: 0,
		reservation: null,
		scrubs: {
			"scrub-1": {
				scrubId: "scrub-1",
				tokenHash: hashToken("tok-1"),
				holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0) },
				chains: (Array.isArray(seedChain) ? seedChain : [seedChain]) as never
			}
		}
	};
	writeScrubFile(statePath, state, OWNER);
	store.read();
	const readState = (): ScrubState => readScrubFile(statePath).state;
	/** A consuming reserve, then the arguments for its consume. */
	const reserveConsuming = async (kind: "delete" | "npm_ack", over: Record<string, unknown> = {}) => {
		await call({ action: "reserve", kind, owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1", ...over });
		const { id } = readState().reservation!;
		return {
			action: kind === "delete" ? "repo_delete" : "npm_ack",
			reservationId: id,
			otp: "123456",
			session: "sess-1",
			scrubToken: "tok-1",
			...over
		};
	};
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
		readState,
		reserveConsuming,
		markDeleted: (): void => {
			deleted = true; // the fake's real semantics: a 404 on DELETE means the repo is gone from the list
		}
	};
}

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

const BUSY =
	"OTP could not be checked: another gh-broker process (4242) is writing the OTP state. The code was not used; send it again. Nothing was run.";

describe("repo_delete when the OTP gate is busy", () => {
	it("refuses with the gate's text, keeps the reservation, and the same code then deletes", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		h.gate.authorizeOnce.mockImplementationOnce((() => {
			throw new OtpRefusal(BUSY, { otp: "single-use" }, { busy: true });
		}) as never);
		const refused = await h.call(args).catch((err: ScrubRefusal) => err);
		expect(refused).toBeInstanceOf(ScrubRefusal);
		expect((refused as ScrubRefusal).message).toBe(BUSY);
		expect((refused as ScrubRefusal).otp).toEqual({ otp: "single-use" });
		expect(h.readState().reservation).not.toBeNull();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		const out = (await h.call(args)) as { deleted: string };
		expect(out.deleted).toBe("example-org/repo");
		expect(h.gate.authorizeOnce).toHaveBeenCalledTimes(2);
	});

	it("voids the reservation for a code refused for another reason", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		h.gate.authorizeOnce.mockImplementationOnce((() => {
			throw new OtpRefusal("OTP code was not accepted", { otp: "single-use" });
		}) as never);
		await expect(h.call(args)).rejects.toThrow(/The reservation is voided/);
		expect(h.readState().reservation).toBeNull();
	});
});
