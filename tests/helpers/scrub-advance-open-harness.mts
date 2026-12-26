/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/scrub-advance-open-harness.mts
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
 * A service harness for the tests of a session open against a seeded chain: reserve and consume through the
 * gate mock, with the snapshot read answered.
 */

import { vi } from "vitest";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../../src/scrub/store.ts";
import { hashToken } from "../../src/scrub/reservations.ts";
import { type ScrubState } from "../../src/scrub/types.ts";
import { writeScrubFile } from "../../src/cli/scrub.ts";
import type { ScrubGithub } from "../../src/scrub/github.ts";

export const ROOT = join(process.cwd(), "tmp", `scrub-advance-open-tests-${process.pid}`);
mkdirSync(ROOT, { recursive: true });
let n = 0;

export const T0 = Date.parse("2026-12-01T12:00:00.000Z"); // an exact 30 s step boundary
export const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

// No nulls: null is the walk cap (unknown total), which the consume now refuses — a
// fixture with nulls would read as a capped read.
export const READ_SET = (over: Record<string, unknown> = {}) => ({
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

export function harness() {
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

export const iso = (ms: number): string => new Date(ms).toISOString();

/** A chain record for seeding: repo 11 at example-org/repo. */
export const chainFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	oldId: 11,
	oldName: "example-org/repo",
	newId: null,
	maxNumber: 7,
	agent: "repo",
	phase: "open",
	nextNumber: 1,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [],
	snapshot: null,
	destructionSet: READ_SET(),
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

export const scrubFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	scrubId: "scrub-1",
	tokenHash: hashToken("tok-1"),
	holdingLock: null,
	chains: [],
	...over
});
