/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-one-action.test.vitest.mts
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
 * One action at a time per repo (#440), and the result of a write already sent saved
 * without a live session (#441). The table below has one row per action in the code's
 * own list, so an action added without a row fails.
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { SCRUB_ACTIONS } from "../src/core/verbs/scrub/actions.ts";
import { type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";

const ROOT = join(process.cwd(), "tmp", `scrub-one-action-tests-${process.pid}`);
let n = 0;
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();
const REPO = "example-org/repo";
const CALLER = { user: "repo", connection: "c1a2b3c4d5e6f7a8" };
const OTHER = { user: "other", connection: "c9a8b7c6d5e4f3a2" };
const IN_FLIGHT = /is already in flight for example-org\/repo in this daemon/;

const READ_SET = () => ({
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
	watchers: 2
});

const BUDGETS = {
	transfersOut: 5,
	holdingMeta: 2,
	snapshot: 4,
	abortTransfers: 5,
	create: 2,
	settings: 5,
	transfersBack: 5,
	rebuilds: 5,
	rebuildComments: 5,
	placeholders: 5,
	placeholderDeletes: 5,
	holdingDeletes: 5,
	relinks: 5,
	edits: 5,
	secretAccess: 5,
	dispatches: 5
};

const snapshot = (over: Record<string, unknown> = {}) => ({
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] },
	...over
});

const session = () => ({
	openedAt: iso(T0),
	expiresAt: iso(T0 + 4_965_000),
	declared: { ...BUDGETS },
	remaining: { ...BUDGETS },
	globalShare: 500
});

const chainOf = (over: Record<string, unknown> = {}): ChainRecord =>
	({
		oldId: 11,
		oldName: REPO,
		newId: null,
		maxNumber: 7,
		agent: "repo",
		ownerType: "Organization",
		phase: "moved-out",
		nextNumber: 1,
		offset: 0,
		halt: null,
		nonce: "nonce-1",
		sessions: [session()],
		snapshot: snapshot(),
		destructionSet: READ_SET(),
		npmProvenance: false,
		npmAck: null,
		delete: { attempted: null, confirmed: null },
		create: { attempted: null, confirmed: null },
		movedOut: {},
		rebuilt: {},
		placeholders: [],
		foreign: [],
		claim: null,
		restoreKinds: {},
		waivedItems: {},
		restoreFailures: {},
		secretAccess: null,
		onboarding: null,
		dispatches: [],
		settingsDiffAt: null,
		finishedAt: null,
		abortedAt: null,
		stepsAccepted: [],
		...over
	}) as unknown as ChainRecord;

/** A chain past the recreate: the delete and the create are both settled. */
const recreated = (over: Record<string, unknown> = {}): ChainRecord =>
	chainOf({
		phase: "created",
		newId: 42,
		delete: { attempted: iso(T0), confirmed: iso(T0) },
		create: { attempted: iso(T0), confirmed: iso(T0), proofId: "p1", attempts: [{ at: iso(T0), nonce: "n1" }] },
		...over
	});

/** The second repo, another agent's, that no holder here may block. */
const otherChain = (): ChainRecord => chainOf({ oldId: 12, oldName: "example-org/other", agent: "other" });

const stateOf = (chains: ChainRecord[], over: Partial<ScrubState> = {}): ScrubState =>
	({
		version: 1,
		clockFloorMs: T0,
		cooldownUntilMs: 0,
		reservation: null,
		scrubs: {
			"scrub-1": {
				scrubId: "scrub-1",
				tokenHash: hashToken("tok-1"),
				holdingLock: { scrubId: "scrub-1", acquiredAt: iso(T0), user: "repo" },
				chains
			}
		},
		grants: [],
		...over
	}) as unknown as ScrubState;

const common = {
	owner: "example-org",
	repo: "repo",
	repoId: 11,
	agent: "repo",
	connectionId: CALLER.connection,
	session: "sess-1",
	tokenHash: hashToken("tok-1"),
	createdAt: iso(T0),
	expiresAt: iso(T0 + 900_000)
};
const deleteReservation = () => ({
	...common,
	id: "r-1",
	kind: "delete",
	issueCount: 0,
	npmProvenance: false,
	destructionSet: READ_SET()
});
const ackReservation = () => ({ ...common, id: "r-1", kind: "npm_ack", packages: ["@example-org/pkg"], destructionSet: READ_SET() });
const openReservation = (continuation: boolean) => ({
	...common,
	id: "r-1",
	kind: "open",
	scrubId: "scrub-1",
	budgets: { ...BUDGETS },
	sessionLengthSeconds: 3600,
	continuation,
	globalShare: 500,
	destructionSet: READ_SET()
});

const grant = (grantId: string, step: "open" | "delete") => ({
	grantId,
	step,
	scrubId: "scrub-1",
	session: "sess-1",
	connectionId: CALLER.connection,
	tokenHash: hashToken("tok-1"),
	createdAt: iso(T0),
	expiresAt: iso(T0 + 86_400_000),
	agent: "repo",
	items: [{ id: 11, name: REPO, status: "ready", destructionSet: READ_SET(), issueCount: 0, npmProvenance: false, budgets: { ...BUDGETS } }]
});

function harness(seed: ScrubState) {
	mkdirSync(ROOT, { recursive: true });
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	const clock = { t: T0 };
	const store = new ScrubStore(statePath, () => clock.t, 0);
	const sleep = vi.fn(async (ms: number) => {
		clock.t += ms;
	});
	const readState = (): ScrubState => readScrubFile(statePath).state;
	const write = (state: ScrubState): void => {
		writeScrubFile(statePath, state, OWNER);
		store.read();
	};
	write(seed);
	let deleted = false;
	const repoIdentity = async (name: string) => {
		const chain = readState().scrubs["scrub-1"]?.chains.find((c) => c.oldName === name);
		return { id: chain?.newId ?? (name === REPO ? 11 : 12), fullName: name, ownerType: "Organization" };
	};
	const mocks = {
		identity: vi.fn(repoIdentity),
		runState: vi.fn(async () => ({ status: "completed", conclusion: "success" })),
		maxIssueNumber: vi.fn(async () => 7),
		destructionSet: vi.fn(async () => READ_SET()),
		readSnapshot: vi.fn(async () => snapshot()),
		allIssues: vi.fn(async () => ({ count: 0, lowest: undefined as number | undefined })),
		pullCount: vi.fn(async () => 0),
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: iso(T0) })),
		issueNodeById: vi.fn(async (node: string) => ({ nodeId: node, number: 1, repoDatabaseId: node.startsWith("ph-") ? 42 : 2 })),
		transferIssueToHolding: vi.fn(async () => ({ nodeId: "n", number: 1 })),
		transferNode: vi.fn(async () => ({ number: 1, fullName: REPO })),
		findTransferredIssue: vi.fn(async () => ({ nodeId: "node-3", number: 1 })),
		repoNodeId: vi.fn(async () => "holding-node"),
		holdingLabels: vi.fn(async () => []),
		holdingMilestones: vi.fn(async () => []),
		createHoldingLabel: vi.fn(async () => {}),
		createHoldingMilestone: vi.fn(async () => {}),
		labels: vi.fn(async () => []),
		milestones: vi.fn(async () => []),
		createLabel: vi.fn(async () => {}),
		createMilestone: vi.fn(async () => {}),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => ({ sha: "m1", content: { scrubId: "scrub-1", tokenHash: hashToken("tok-1") } })),
		writeHoldingMarker: vi.fn(async () => {}),
		deleteHoldingMarker: vi.fn(async () => {}),
		authenticatedLogin: vi.fn(async () => "scrub-bot"),
		ownerRepoList: vi.fn(async () => (deleted ? [] : [{ id: 11, fullName: REPO }])),
		repoDelete: vi.fn(async () => {
			deleted = true;
		}),
		repoFacts: vi.fn(async () => ({ id: 42, fullName: REPO, private: true, createdAt: iso(T0), description: null as string | null })),
		repoCreate: vi.fn(async (..._: unknown[]) => ({ id: 42, fullName: REPO })),
		setRepoMeta: vi.fn(async () => {}),
		setActionsPermissions: vi.fn(async () => {}),
		setRepoFeatures: vi.fn(async () => {}),
		setSecurityUpdates: vi.fn(async () => {}),
		setVulnerabilityAlerts: vi.fn(async () => {}),
		commitCount: vi.fn(async () => 0),
		issueAt: vi.fn(async () => undefined),
		createIssue: vi.fn(async () => ({ nodeId: "new-node", number: 1 })),
		deleteIssue: vi.fn(async () => {}),
		issueMeta: vi.fn(async () => ({ id: "I_1", comments: 0, userContentEdits: 0, createdAt: iso(T0 + 60_000) })),
		issueArchive: vi.fn(async () => ({
			nodeId: "node-1",
			number: 1,
			title: "the original",
			body: "the body",
			state: "open",
			createdAt: iso(T0),
			closedAt: null,
			labels: [],
			comments: []
		})),
		issueComments: vi.fn(async () => []),
		addComment: vi.fn(async () => ({ id: 555 })),
		grantOrgSecretRepo: vi.fn(async () => {}),
		defaultBranch: vi.fn(async () => "main"),
		dispatchWorkflow: vi.fn(async () => ({ runId: 9 })),
		npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] }))
	};
	const service = new ScrubService(
		store,
		() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
		() => undefined,
		{
			gate: { authorizeOnce: vi.fn(() => ({ otp: "single-use" as const })), lastScrubStep: vi.fn(() => 4242) },
			github: mocks as unknown as ScrubGithub,
			now: () => clock.t,
			sleep,
			holdingRepo: "example-org/holding",
			dispatch: [{ repo: "<session>", workflow: "build.yml", phase: "walked", repoInput: null, inputs: {} }]
		}
	);
	const call = (args: Record<string, unknown>, who: { user: string; connection?: string } = CALLER): Promise<unknown> =>
		service.handle({ scrubToken: "tok-1", ...args }, who).then((o) => o.result);
	const held = (): number => (service as unknown as { createInFlight: Map<number, unknown> }).createInFlight.size;
	const githubCalls = (): number => Object.values(mocks).reduce((total, m) => total + m.mock.calls.length, 0);
	const chain = (): ChainRecord => readState().scrubs["scrub-1"]!.chains[0]!;
	/** Park the next call of one GitHub method until it is released, as a success or an error. */
	const park = (method: keyof typeof mocks) => {
		const mock = mocks[method] as unknown as ReturnType<typeof vi.fn>;
		const real = mock.getMockImplementation() as (...args: unknown[]) => unknown;
		let reached: (args: unknown[]) => void = () => {};
		const entered = new Promise<unknown[]>((resolve) => {
			reached = resolve;
		});
		let finish: (mode: "end" | "error" | Error) => void = () => {};
		mock.mockImplementationOnce(
			(...args: unknown[]) =>
				new Promise((resolve, reject) => {
					finish = (mode) => {
						if (mode === "end") resolve(real(...args));
						else reject(mode === "error" ? new Error("boom") : mode);
					};
					reached(args);
				})
		);
		return { entered, release: (mode: "end" | "error" | Error) => finish(mode) };
	};
	/** Start a call and wait until it is parked; a call that ends first is a broken setup. */
	const start = async (args: Record<string, unknown>, method: keyof typeof mocks) => {
		const gate = park(method);
		const running = call(args);
		const parkedWith = await Promise.race([
			gate.entered,
			running.then((value) => {
				throw new Error(`ended without reaching ${method}: ${JSON.stringify(value)}`);
			})
		]);
		return { running, release: gate.release, parkedWith };
	};
	return { call, held, githubCalls, chain, mocks, service, store, statePath, clock, write, readState, park, start };
}

interface Holder {
	state: () => ScrubState;
	args: Record<string, unknown>;
	at: string;
}

interface Row {
	/** How this action is held open in a GitHub call. Absent: it makes none, or it never holds the repo. */
	hold?: Holder;
	/** The calls of this action tried against a holder. */
	calls: Array<Record<string, unknown>>;
	/** Free: never refused by the register (the way out, or nothing of a chain changes). */
	free?: true;
}

const on = (chain: ChainRecord, over: Partial<ScrubState> = {}): (() => ScrubState) => {
	const copy = JSON.stringify(chain);
	return () => stateOf([JSON.parse(copy) as ChainRecord, otherChain()], over);
};

const inHolding = { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } };
const landed = (resolution: string) => ({ "node-1": { originalNumber: 1, resolution, landedNumber: 1 } });
const reserveArgs = { owner: "example-org", repo: "repo", session: "sess-1" };
const drawArgs = (grantId: string) => ({ grantId, owner: "example-org", repo: "repo", session: "sess-1" });

const held = (state: () => ScrubState, at: string, args: Record<string, unknown> = {}): Row => ({
	hold: { state, at, args },
	calls: [args]
});

const TABLE: Record<string, Row> = {
	settings_snapshot: held(on(chainOf()), "readSnapshot"),
	holding_labels: held(on(chainOf({ phase: "snapshotted" })), "holdingMarker"),
	issue_transfer_out: held(on(chainOf()), "allIssues"),
	abort: held(on(chainOf({ movedOut: inHolding })), "identity"),
	repo_create: held(on(recreated({ phase: "deleted", newId: null, create: { attempted: null, confirmed: null } })), "identity"),
	settings_restore: held(on(recreated()), "identity", { kinds: ["labels"] }),
	issue_transfer_back: held(on(recreated({ movedOut: inHolding })), "identity", { originalNumber: 1 }),
	issue_rebuild: held(on(recreated({ movedOut: inHolding })), "identity", { original_number: 1, title: "t", body: "b" }),
	comment_rebuild: held(on(recreated({ movedOut: landed("rebuilt"), rebuilt: { "1": "new-node" } })), "identity", {
		issue_number: 1,
		comment: 5,
		body: "b"
	}),
	placeholder_create: held(on(recreated()), "identity"),
	placeholder_delete: held(on(recreated({ placeholders: ["ph-1"] })), "identity", { node: "ph-1" }),
	holding_delete: held(on(recreated({ movedOut: landed("rebuilt-pending") })), "identity", { node: "node-1" }),
	relink: held(on(recreated({ movedOut: landed("transferred-back") })), "identity", { original: 1, field: "labels", value: "bug" }),
	issue_edit: held(on(recreated({ phase: "walked", movedOut: landed("transferred-back") })), "identity", { issue: 1, body: "b" }),
	settings_diff: held(on(recreated({ phase: "restored" })), "readSnapshot"),
	secret_access: held(
		on(recreated({ phase: "walked", snapshot: snapshot({ orgSecretAccess: { actions: ["S"], dependabot: [], variables: [] } }) })),
		"grantOrgSecretRepo"
	),
	dispatch: held(on(recreated({ phase: "walked" })), "defaultBranch", { entry: "build.yml" }),
	finish: held(
		on(
			recreated({
				phase: "actions-on",
				secretAccess: { at: iso(T0), done: [] },
				onboarding: { workflow: "org-onboarding.yml", repo: "example-org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) }
			})
		),
		"runState"
	),
	repo_delete: {
		hold: {
			state: on(chainOf(), { reservation: deleteReservation() as never }),
			at: "identity",
			args: { reservationId: "r-1", session: "sess-1", otp: "123456" }
		},
		calls: [{ reservationId: "r-1", session: "sess-1", otp: "123456" }]
	},
	// A first open: the chain has no session until the call ends, so the actions that work in a session have none to work in.
	session_open: {
		hold: {
			state: () => stateOf([], { reservation: openReservation(false) as never }),
			at: "readSnapshot",
			args: { reservationId: "r-1", session: "sess-1", otp: "123456" }
		},
		calls: [{ reservationId: "r-1", session: "sess-1", otp: "123456" }]
	},
	batch_draw: {
		hold: { state: on(chainOf(), { grants: [grant("grant-1", "delete")] as never }), at: "repoDelete", args: drawArgs("grant-1") },
		calls: [drawArgs("grant-2")]
	},
	reserve: {
		hold: { state: on(chainOf()), at: "identity", args: { kind: "delete", ...reserveArgs } },
		calls: [
			{ kind: "delete", ...reserveArgs },
			{ kind: "npm_ack", packages: ["@example-org/pkg"], ...reserveArgs },
			{ kind: "batch", step: "delete", scrubId: "scrub-1", session: "sess-1", items: [{ owner: "example-org", repo: "repo" }] }
		]
	},
	npm_ack: { calls: [{ reservationId: "r-1", session: "sess-1", otp: "123456" }] },
	restore_waive: { calls: [{ kind: "labels", item: "bug", reason: "r" }] },
	help: { calls: [{}], free: true },
	session_status: { calls: [{}], free: true },
	pending: { calls: [{}], free: true },
	cancel: { calls: [{ reservationId: "none" }], free: true },
	batch_cancel: { calls: [{ grantId: "none" }], free: true },
	batch_approve: { calls: [{ reservationId: "none", session: "sess-1", otp: "123456" }], free: true },
	lock_release: { calls: [{}], free: true },
	session_close: { calls: [{}], free: true }
};

/** Actions that find their chain by the caller's live session. */
const BY_SESSION = Object.keys(TABLE).filter(
	(a) => !TABLE[a]!.free && !["repo_delete", "npm_ack", "session_open", "batch_draw", "reserve"].includes(a)
);

/** What a consuming call needs on disk to be the one tried: a reservation of its kind, or a grant beside the holder's. */
const prepare = (h: ReturnType<typeof harness>, action: string): void => {
	const state = h.readState();
	const needs: Record<string, () => { kind: string }> = {
		repo_delete: deleteReservation,
		npm_ack: ackReservation,
		session_open: () => openReservation(true)
	};
	const reservation = needs[action]?.();
	if (reservation && state.reservation?.kind !== reservation.kind) h.write({ ...state, reservation: reservation as never });
	if (action === "batch_draw") h.write({ ...state, grants: [...state.grants, grant("grant-2", "delete") as never] });
};

const HOLDERS = Object.entries(TABLE).flatMap(([name, row]) => (row.hold ? [[name, row.hold] as const] : []));

describe("one action at a time per repo (#440)", () => {
	it("the table covers every action in the code's list", () => {
		expect(Object.keys(TABLE).sort()).toEqual(SCRUB_ACTIONS.map((a) => a.action).sort());
	});

	it.each(HOLDERS)("%s held in its GitHub call: every other action on the repo is refused", async (name, hold) => {
		const h = harness(hold.state());
		const open = await h.start({ action: name, ...hold.args }, hold.at as never);
		// The holder's own row goes first, while its reservation is as it left it; the free
		// actions go last, as session_close ends the session the others resolve by.
		const rank = (action: string, row: Row): number => (action === name ? 0 : row.free ? 2 : 1);
		const rows = Object.entries(TABLE).sort((a, b) => rank(...a) - rank(...b));
		for (const [action, row] of rows) {
			for (const args of row.calls) {
				prepare(h, action);
				const file = readFileSync(h.statePath, "utf8");
				const calls = h.githubCalls();
				const outcome = await h.call({ action, ...args }).then(
					() => "ran",
					(e: unknown) => (e as Error).message
				);
				if (row.free) {
					expect(outcome, `${action} during ${name}`).not.toMatch(IN_FLIGHT);
					continue;
				}
				const expected =
					name === "session_open" && action === "session_open"
						? /already spent/
						: name === "session_open" && BY_SESSION.includes(action)
							? /no live session/
							: IN_FLIGHT;
				expect(outcome, `${action} during ${name}`).toMatch(expected);
				expect(h.githubCalls(), `${action} during ${name} reached GitHub`).toBe(calls);
				expect(readFileSync(h.statePath, "utf8"), `${action} during ${name} changed the file`).toBe(file);
			}
		}
		open.release("error");
		await open.running.catch(() => undefined);
		expect(h.held()).toBe(0);
	});

	it.each(HOLDERS)("%s: another repo goes through, and the repo is free after an error and after the end", async (name, hold) => {
		for (const mode of ["error", "end"] as const) {
			const h = harness(hold.state());
			const open = await h.start({ action: name, ...hold.args }, hold.at as never);
			if (name !== "session_open") await expect(h.call({ action: "settings_snapshot" }, OTHER)).resolves.toMatchObject({ retaken: true });
			expect(h.held()).toBe(1);
			open.release(mode);
			await open.running.catch(() => undefined);
			expect(h.held(), `${name} after ${mode}`).toBe(0);
		}
	});

	it("the refusal says which action, since when, and that nothing ran", async () => {
		const h = harness(on(chainOf())());
		const open = await h.start({ action: "settings_snapshot" }, "readSnapshot");
		await expect(h.call({ action: "abort" })).rejects.toThrow(
			`a settings_snapshot is already in flight for ${REPO} in this daemon — its earlier call is still running; retry when it finishes. Nothing was run. It has been running since ${iso(T0)}.`
		);
		open.release("end");
		await open.running;
	});

	it("F1: a repeated walk step can't turn the counter back or halt the chain", async () => {
		const steps: Array<Record<string, unknown>> = [
			{ action: "issue_transfer_back", originalNumber: 1 },
			{ action: "issue_rebuild", original_number: 1, title: "t", body: "b" },
			{ action: "placeholder_create" }
		];
		for (const step of steps) {
			const h = harness(on(recreated({ movedOut: step.action === "placeholder_create" ? {} : inHolding }))());
			const slow = await h.start(step, "issueAt");
			await expect(h.call(step)).rejects.toThrow(IN_FLIGHT);
			slow.release("end");
			await slow.running;
			expect(h.chain().nextNumber).toBe(2);
			expect(h.chain().halt).toBeNull();
		}
	});

	it("F2: a lost transfer being looked up can't be put back to in-holding after abort returned it", async () => {
		const pending = { "pending:node-3": { originalNumber: 3, resolution: "in-holding", createdAt: iso(T0) } };
		const h = harness(on(chainOf({ movedOut: pending }))());
		h.mocks.issueNodeById.mockResolvedValue(undefined as never);
		const slow = await h.start({ action: "issue_transfer_out" }, "findTransferredIssue");
		await expect(h.call({ action: "abort" })).rejects.toThrow(IN_FLIGHT);
		slow.release("end");
		await slow.running;
		await h.call({ action: "abort" });
		expect(h.chain().movedOut["node-3"]?.resolution).toBe("returned");
	});

	it("F8: a second retake can't finish first and be replaced by the older one", async () => {
		const h = harness(on(chainOf())());
		const slow = await h.start({ action: "settings_snapshot" }, "readSnapshot");
		await expect(h.call({ action: "settings_snapshot" })).rejects.toThrow(IN_FLIGHT);
		slow.release("end");
		await slow.running;
		await expect(h.call({ action: "settings_snapshot" })).resolves.toMatchObject({ retaken: true });
	});

	it("lock_release looks for unfinished chains again before it clears the lock", async () => {
		const h = harness(stateOf([chainOf({ phase: "finished", sessions: [] })]));
		const release = await h.start({ action: "lock_release" }, "holdingIssues");
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		h.write({
			...state,
			scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains: [...scrub.chains, chainOf({ oldId: 13, oldName: "example-org/new" })] } }
		});
		release.release("end");
		await expect(release.running).rejects.toThrow(/the scrub still has unfinished chains \(example-org\/new in moved-out\)/);
		expect(h.readState().scrubs["scrub-1"]!.holdingLock).not.toBeNull();
	});
});

describe("a write already sent is recorded without a live session (#441)", () => {
	const restoring = recreated({ snapshot: snapshot({ kinds: { labels: [{ name: "bug", color: "ffffff" }] } }) });
	const dispatching = recreated({ phase: "walked" });
	const granting = recreated({
		phase: "walked",
		snapshot: snapshot({ orgSecretAccess: { actions: ["S"], dependabot: [], variables: [] } })
	});
	const cases: Array<[string, ChainRecord, Record<string, unknown>, string, (chain: ChainRecord) => void]> = [
		[
			"abort",
			chainOf({ movedOut: inHolding }),
			{ action: "abort" },
			"transferNode",
			(c) => {
				expect(c.movedOut["node-1"]?.resolution).toBe("returned");
				expect(c.phase).toBe("aborted");
			}
		],
		[
			"issue_transfer_back",
			recreated({ movedOut: inHolding }),
			{ action: "issue_transfer_back", originalNumber: 1 },
			"transferNode",
			(c) => expect(c.movedOut["node-1"]?.resolution).toBe("transferred-back")
		],
		[
			"issue_rebuild",
			recreated({ movedOut: inHolding }),
			{ action: "issue_rebuild", original_number: 1, title: "t", body: "b" },
			"createIssue",
			(c) => expect(c.nextNumber).toBe(2)
		],
		[
			"placeholder_create",
			recreated(),
			{ action: "placeholder_create" },
			"createIssue",
			(c) => expect(c.placeholders).toEqual(["new-node"])
		],
		[
			"placeholder_delete",
			recreated({ placeholders: ["ph-1"] }),
			{ action: "placeholder_delete", node: "ph-1" },
			"deleteIssue",
			(c) => expect(c.placeholders).toEqual([])
		],
		[
			"holding_delete",
			recreated({ movedOut: landed("rebuilt-pending") }),
			{ action: "holding_delete", node: "node-1" },
			"deleteIssue",
			(c) => expect(c.movedOut["node-1"]?.resolution).toBe("rebuilt")
		],
		["secret_access", granting, { action: "secret_access" }, "grantOrgSecretRepo", (c) => expect(c.secretAccess?.done).toHaveLength(1)],
		["dispatch", dispatching, { action: "dispatch", entry: "build.yml" }, "dispatchWorkflow", (c) => expect(c.dispatches).toHaveLength(1)],
		[
			"settings_restore",
			restoring,
			{ action: "settings_restore", kinds: ["labels"] },
			"createLabel",
			(c) => expect(c.restoreKinds.labels).toEqual(["bug"])
		]
	];

	it.each(cases)("%s: the session is closed while the write runs", async (_name, chain, args, at, check) => {
		const h = harness(on(chain)());
		const write = await h.start(args, at as never);
		await h.call({ action: "session_close" });
		write.release("end");
		await expect(write.running).resolves.toBeDefined();
		check(h.chain());
		// A new write still needs a session.
		await expect(h.call(args)).rejects.toThrow(/no live session/);
	});

	it("abort: the session runs out while the transfer runs", async () => {
		const h = harness(on(chainOf({ movedOut: inHolding }))());
		const write = await h.start({ action: "abort" }, "transferNode");
		h.clock.t = T0 + 10_000_000;
		write.release("end");
		await expect(write.running).resolves.toBeDefined();
		expect(h.chain().movedOut["node-1"]?.resolution).toBe("returned");
	});

	it("issue_transfer_out: the record and the phase are saved", async () => {
		const h = harness(on(chainOf({ phase: "snapshotted" }))());
		h.mocks.allIssues.mockResolvedValueOnce({ count: 1, lowest: 4 });
		const write = await h.start({ action: "issue_transfer_out" }, "transferIssueToHolding");
		await h.call({ action: "session_close" });
		write.release("end");
		await expect(write.running).resolves.toBeDefined();
		expect(Object.keys(h.chain().movedOut)).toEqual(["n"]);
		expect(h.chain().phase).toBe("moved-out");
	});

	it("a refused write releases its claim", async () => {
		const h = harness(on(recreated({ movedOut: inHolding }))());
		const write = await h.start({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }, "createIssue");
		await h.call({ action: "session_close" });
		write.release(Object.assign(new Error("Validation Failed"), { status: 422 }));
		await expect(write.running).rejects.toThrow(/nothing was written, and the op is refunded/);
		expect(h.chain().claim).toBeNull();
	});

	it("a write that landed on the wrong number still halts the chain", async () => {
		const h = harness(on(recreated())());
		h.mocks.createIssue.mockImplementation(async () => ({ nodeId: "new-node", number: 9 }));
		const write = await h.start({ action: "placeholder_create" }, "createIssue");
		await h.call({ action: "session_close" });
		write.release("end");
		await expect(write.running).rejects.toThrow(/The chain is halted/);
		expect(h.chain().halt?.kind).toBe("shift");
	});

	it("repo_create: the new repo is recorded, and the quieting is not started", async () => {
		const h = harness(on(recreated({ phase: "deleted", newId: null, create: { attempted: null, confirmed: null } }))());
		h.mocks.identity.mockResolvedValueOnce(undefined as never);
		let description = "";
		h.mocks.repoFacts.mockImplementation(async () => ({ id: 42, fullName: REPO, private: true, createdAt: iso(T0), description }));
		const write = await h.start({ action: "repo_create" }, "repoCreate");
		description = (write.parkedWith[1] as { description: string }).description;
		await h.call({ action: "session_close" });
		write.release("end");
		await expect(write.running).rejects.toThrow(/no live session/);
		expect(h.chain().newId).toBe(42);
		expect(h.chain().create.confirmed).not.toBeNull();
		expect(h.mocks.setActionsPermissions).not.toHaveBeenCalled();
	});

	/** A recreate whose POST carries its marker through to the verification read. */
	const creating = () => {
		const h = harness(on(recreated({ phase: "deleted", newId: null, create: { attempted: null, confirmed: null } }))());
		let description = "";
		h.mocks.identity.mockResolvedValueOnce(undefined as never);
		h.mocks.repoCreate.mockImplementation(async (...args: unknown[]) => {
			description = (args[1] as { description: string }).description;
			return { id: 42, fullName: REPO };
		});
		h.mocks.repoFacts.mockImplementation(async () => ({ id: 42, fullName: REPO, private: true, createdAt: iso(T0), description }));
		return h;
	};

	it("repo_create: the session ends during the last write, and the chain still reaches created", async () => {
		const h = creating();
		const write = await h.start({ action: "repo_create" }, "setRepoMeta");
		await h.call({ action: "session_close" });
		write.release("end");
		await expect(write.running).resolves.toBeDefined();
		expect(h.chain().phase).toBe("created");
	});

	it("repo_create: a quieting failure after the session ended still halts the chain", async () => {
		const h = creating();
		const write = await h.start({ action: "repo_create" }, "setVulnerabilityAlerts");
		await h.call({ action: "session_close" });
		write.release("error");
		await expect(write.running).rejects.toThrow(/create-quieting/);
		expect(h.chain().halt?.label).toBe("create-quieting");
	});

	it("settings_restore: what landed before a failure is recorded", async () => {
		const labels = [
			{ name: "bug", color: "ffffff" },
			{ name: "docs", color: "ffffff" }
		];
		const h = harness(on(recreated({ snapshot: snapshot({ kinds: { labels } }) }))());
		h.mocks.createLabel.mockResolvedValueOnce(undefined);
		const write = await h.start({ action: "settings_restore", kinds: ["labels"] }, "createLabel");
		await h.call({ action: "session_close" });
		write.release("error");
		await expect(write.running).rejects.toThrow(/boom/);
		expect(h.chain().restoreKinds.labels).toEqual(["bug"]);
	});

	it("secret_access: the grants that landed before a failure are recorded", async () => {
		const orgSecretAccess = { actions: ["S", "T"], dependabot: [], variables: [] };
		const h = harness(on(recreated({ phase: "walked", snapshot: snapshot({ orgSecretAccess }) }))());
		h.mocks.grantOrgSecretRepo.mockResolvedValueOnce(undefined);
		const write = await h.start({ action: "secret_access" }, "grantOrgSecretRepo");
		await h.call({ action: "session_close" });
		write.release("error");
		await expect(write.running).rejects.toThrow(/boom/);
		expect(h.chain().secretAccess?.done).toHaveLength(1);
	});
});
