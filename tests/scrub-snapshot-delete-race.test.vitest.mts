/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-snapshot-delete-race.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A delete that lands while settings_snapshot reads (#386, M2): the read ends with the organization secrets the
 * deleted repo no longer reaches, and saving it would drop their names from the only copy of the settings.
 * The call is refused and the snapshot from before stays, for a single delete and for a batch draw.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { harness, chainFixture, grantFixture, cleanHarnessDirs, READ_SET } from "./scrub-batch-harness.mjs";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	cleanHarnessDirs();
});

const T = { session: "sess-1", scrubToken: "tok-1" };
const ACCESS = { actions: ["TOKEN_A"], dependabot: ["TOKEN_B"], variables: ["VAR_A"] };
const before = {
	takenAt: "2026-12-01T12:00:00.000Z",
	format: 1,
	kinds: { labels: [{ name: "from-the-original" }], teams: [] },
	issueState: {},
	orgSecretAccess: ACCESS
};
const session = {
	openedAt: "2026-12-01T12:00:00.000Z",
	expiresAt: "2026-12-01T13:20:00.000Z",
	declared: { snapshot: 2, transfersOut: 5, create: 4 },
	remaining: { snapshot: 2, transfersOut: 2, create: 4 },
	globalShare: 500
};
/** The read a delete leaves behind: the org lists no longer name the repo, so the names are gone. */
const afterTheDelete = () => ({
	kinds: { labels: [{ name: "from-the-github-default" }], teams: [] },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
});
const waitFor = async (check: () => boolean): Promise<void> => {
	for (let i = 0; i < 500 && !check(); i++) await new Promise((done) => setTimeout(done, 5));
	if (!check()) throw new Error("the awaited state was not reached");
};

async function retakeAcrossDelete(delet: (h: ReturnType<typeof harness>) => Promise<void>, grants: Array<Record<string, unknown>> = []) {
	const h = harness({ chains: [chainFixture({ snapshot: before, sessions: [session] })], grants });
	let release: () => void = () => {};
	const gate = new Promise<void>((done) => {
		release = done;
	});
	let reads = 0;
	(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockImplementation(async () => {
		reads++;
		await gate;
		return afterTheDelete();
	});
	const retake = h.call({ action: "settings_snapshot", ...T }).then(
		(value) => ({ value, error: undefined as unknown }),
		(error: unknown) => ({ value: undefined, error })
	);
	await waitFor(() => reads === 1);
	await delet(h);
	const stored = () => h.readState().scrubs!["scrub-1"]!.chains[0]!;
	expect(stored().phase).toBe("deleted");
	release();
	return { outcome: await retake, stored };
}

describe("settings_snapshot whose read outlasts a delete", () => {
	it("keeps the snapshot from before when the delete was one reserved repo_delete", async () => {
		const { outcome, stored } = await retakeAcrossDelete(async (h) => {
			await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...T });
			await h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...T });
		});
		expect(String((outcome.error as Error)?.message)).toMatch(/the snapshot from before is kept/);
		expect(stored().snapshot).toEqual(before);
		expect(stored().snapshot!.orgSecretAccess).toEqual(ACCESS);
	});

	it("keeps the snapshot from before when the delete was a batch draw", async () => {
		const { outcome, stored } = await retakeAcrossDelete(
			async (h) => {
				await h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...T });
			},
			[grantFixture()]
		);
		expect(String((outcome.error as Error)?.message)).toMatch(/the snapshot from before is kept/);
		expect(stored().snapshot).toEqual(before);
		expect(stored().snapshot!.orgSecretAccess).toEqual(ACCESS);
	});
});

describe("a write of the state that changes a chain no check passed", () => {
	it("is refused and writes nothing", async () => {
		const h = harness({ chains: [chainFixture({ snapshot: before, sessions: [session] })] });
		const state = h.readState();
		const scrub = state.scrubs!["scrub-1"]!;
		const chains = [{ ...scrub.chains[0]!, phase: "deleted" as const }];
		const service = h.service as unknown as { save: (next: unknown) => void };
		await expect(
			h.store.run(() => service.save({ ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains } } }))
		).rejects.toThrow(/skipped its checks/);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("moved-out");
	});
});

describe("a command root runs while a code is checked", () => {
	type State = {
		reservation: unknown;
		scrubs: Record<string, { holdingLock: unknown; chains: unknown[] }>;
		grants: Array<{ revoked?: string }>;
	};
	const commands: Array<[string, (state: State) => void]> = [
		[
			"reset",
			(state) => {
				state.reservation = null;
				state.scrubs = {};
				state.grants = [];
			}
		],
		[
			"lock-clear",
			(state) => {
				state.scrubs["scrub-1"]!.holdingLock = null;
			}
		],
		[
			"batch-revoke",
			(state) => {
				state.grants[0]!.revoked = "revoke";
			}
		]
	];

	it.each(commands)("leaves the file as %s left it", async (_name, change) => {
		// The grant is for another repo, so the single delete of this one is not held by it.
		const other = { id: 12, name: "example-org/clean", status: "ready", destructionSet: READ_SET(), issueCount: 0, npmProvenance: false };
		const h = harness({ chains: [chainFixture({ sessions: [session] })], grants: [grantFixture({ items: [other] })] });
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...T });
		const reservationId = h.readState().reservation!.id;
		let left = "";
		h.gate.authorizeOnce.mockImplementation(() => {
			const state = JSON.parse(readFileSync(h.statePath, "utf8")) as State;
			change(state);
			left = JSON.stringify(state);
			writeFileSync(`${h.statePath}.root`, left, { mode: 0o600 });
			renameSync(`${h.statePath}.root`, h.statePath);
			throw new Error("wrong code");
		});
		await expect(h.call({ action: "repo_delete", reservationId, otp: "123456", ...T })).rejects.toThrow(/could not be voided/);
		expect(readFileSync(h.statePath, "utf8")).toBe(left);
	});
});

describe("a spend whose stage moved on while the call read GitHub", () => {
	it("is refused before anything is written, and costs nothing", async () => {
		const h = harness({ chains: [chainFixture({ phase: "restored", sessions: [{ ...session, remaining: { edits: 2 } }] })] });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		const scope = { scrub: h.readState().scrubs!["scrub-1"]!, chain, session: chain.sessions[0]! };
		const service = h.service as unknown as {
			spendInAction: (...args: unknown[]) => Promise<unknown>;
		};
		const caller = { user: "repo", connection: "c1a2b3c4d5e6f7a8" };
		const tokenHash = h.readState().scrubs!["scrub-1"]!.tokenHash;
		await expect(service.spendInAction(scope, caller, "issue_edit", { action: "issue_edit" }, tokenHash, "edits")).rejects.toThrow(
			/issue_edit runs once the walk is done/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.edits).toBe(2);
	});
});
