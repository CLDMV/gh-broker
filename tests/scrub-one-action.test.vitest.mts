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
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { scrubCommand, type ScrubDeps } from "../src/cli/scrub.ts";
import { dirname } from "node:path";
import { SCRUB_ACTIONS } from "../src/core/verbs/scrub/actions.ts";
import { type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { NO_SETTINGS } from "./helpers/scrub-saved-settings.mts";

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
	stops: { archived: false, format: "sha1", immutable: [] },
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
	settings: NO_SETTINGS,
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

const batchReservation = () => ({
	...common,
	id: "r-1",
	kind: "batch",
	scrubId: "scrub-1",
	step: "delete",
	items: [{ id: 11, name: REPO, destructionSet: READ_SET(), issueCount: 0, npmProvenance: false }]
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
		return { id: chain?.newId ?? (name === REPO ? 11 : 12), fullName: name, ownerType: "Organization", private: true };
	};
	const mocks = {
		identity: vi.fn(repoIdentity),
		runState: vi.fn(async () => ({ status: "completed", conclusion: "success" })),
		maxIssueNumber: vi.fn(async () => 7),
		destructionSet: vi.fn(async () => READ_SET()),
		readSnapshot: vi.fn(async () => snapshot()),
		readSettings: vi.fn(async () => NO_SETTINGS),
		allIssues: vi.fn(async () => ({ count: 0, lowest: undefined as number | undefined })),
		pullCount: vi.fn(async () => 0),
		issueNode: vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: iso(T0) })),
		issueNodeById: vi.fn(async (node: string) => ({ nodeId: node, number: 1, repoDatabaseId: node.startsWith("ph-") ? 42 : 2 })),
		issueMarks: vi.fn(async () => ({ labels: [], milestone: null })),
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
		npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] })),
		setLabels: vi.fn(async () => {}),
		issueBody: vi.fn(async () => "b"),
		listRulesets: vi.fn(async () => []),
		branchProtection: vi.fn(async () => null)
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
		service
			.handle(args.action === "session_status" || args.action === "pending" ? args : { scrubToken: "tok-1", ...args }, who)
			.then((o) => o.result);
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
	const gate = (service as unknown as { gate: { authorizeOnce: ReturnType<typeof vi.fn> } }).gate;
	const chainAt = (oldId: number): ChainRecord | undefined =>
		Object.values(readState().scrubs)
			.flatMap((sc) => sc.chains)
			.find((c) => c.oldId === oldId);
	return { call, held, githubCalls, chain, chainAt, gate, sleep, mocks, service, store, statePath, clock, write, readState, park, start };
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
	/** Why the register never refuses this action. Only an action with a reason here is free. */
	free?: string;
	/** A call of this action the register never refuses, and why. */
	open?: { args: Record<string, unknown>; free: string };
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
	relink: held(on(recreated({ movedOut: landed("transferred-back") })), "identity", { original: 1, field: "labels", value: ["bug"] }),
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
		],
		open: {
			args: { kind: "open", scrubId: "scrub-1", budgets: { transfersOut: 5 }, continuation: true, ...reserveArgs },
			free: "it saves the reservation alone; its session_open is what is refused while an action runs"
		}
	},
	npm_ack: {
		hold: {
			state: on(chainOf(), { reservation: ackReservation() as never }),
			at: "destructionSet",
			args: { reservationId: "r-1", session: "sess-1", otp: "123456" }
		},
		calls: [{ reservationId: "r-1", session: "sess-1", otp: "123456" }]
	},
	restore_waive: { calls: [{ kind: "labels", item: "bug", reason: "r" }] },
	issue_search: { calls: [{}] },
	session_status: { calls: [{}], free: "reads only" },
	pending: { calls: [{}], free: "reads only" },
	cancel: { calls: [{ reservationId: "r-1" }], free: "the way out: it withdraws the reservation and changes no chain" },
	batch_cancel: { calls: [{ grantId: "grant-2", session: "sess-1" }], free: "the way out: it drops grant items and changes no chain" },
	batch_approve: {
		calls: [{ reservationId: "r-1", session: "sess-1", otp: "123456" }],
		free: "it makes a grant and changes no chain; each draw takes the entry"
	},
	lock_release: { calls: [{}], free: "it saves the lock alone, and looks for unfinished chains in its save" },
	session_close: { calls: [{}], free: "the way out: it closes the session and writes nothing upstream" }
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
		session_open: () => openReservation(true),
		cancel: deleteReservation,
		batch_approve: batchReservation
	};
	const reservation = needs[action]?.();
	if (reservation && state.reservation?.kind !== reservation.kind) h.write({ ...state, reservation: reservation as never });
	if (action === "batch_draw" || action === "batch_cancel")
		h.write({ ...state, grants: [...state.grants, grant("grant-2", "delete") as never] });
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
			// Its repeat clears the reservation, so it has its own test below.
			if (name === "session_open" && action === "session_open") continue;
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
					if (action === "cancel" || action === "batch_cancel") expect(outcome, `${action} during ${name}`).toBe("ran");
					continue;
				}
				const expected = name === "session_open" && BY_SESSION.includes(action) ? /no live session/ : IN_FLIGHT;
				expect(outcome, `${action} during ${name}`).toMatch(expected);
				expect(h.githubCalls(), `${action} during ${name} reached GitHub`).toBe(calls);
				expect(readFileSync(h.statePath, "utf8"), `${action} during ${name} changed the file`).toBe(file);
			}
		}
		open.release("error");
		await open.running.catch(() => undefined);
		expect(h.held()).toBe(0);
	});

	it("a repeated session_open answers already spent, takes the reservation off and the open goes through", async () => {
		const hold = TABLE.session_open!.hold!;
		const h = harness(hold.state());
		const open = await h.start({ action: "session_open", ...hold.args }, "readSnapshot");
		const chains = JSON.stringify(h.readState().scrubs);
		const calls = h.githubCalls();
		await expect(h.call({ action: "session_open", ...hold.args })).rejects.toThrow(/already spent/);
		expect(h.githubCalls()).toBe(calls);
		expect(JSON.stringify(h.readState().scrubs)).toBe(chains);
		expect(h.readState().reservation).toBeNull();
		open.release("end");
		await open.running;
		expect(h.chain().sessions).toHaveLength(1);
		expect(h.chain().phase).toBe("snapshotted");
		expect(h.held()).toBe(0);
	});

	it("a reserve of kind open goes through while an action runs", async () => {
		const open = TABLE.reserve!.open!;
		expect(open.free).not.toBe("");
		// Without the other repo's live session: its share is the whole hourly cap.
		const h = harness(stateOf([chainOf()]));
		const held = await h.start({ action: "settings_snapshot" }, "readSnapshot");
		await h.call({ action: "reserve", ...open.args });
		expect(h.readState().reservation?.kind).toBe("open");
		held.release("end");
		await held.running;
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
		// A rate limit ends the restore; any other failure of one item is recorded and the rest goes on.
		write.release(Object.assign(new Error("boom"), { status: 429 }));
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

/** How an action's chain must come out when its session moves while one of its calls waits. */
type Moved =
	/** Its saves all want the session: refused from every wait, nothing more saved. */
	| "never"
	/** It saves nothing of the chain after its first section. */
	| "keeps"
	/** From this call on the write is under way: the chain ends as if nothing had moved. */
	| { from: string; refusal?: RegExp }
	/** Nothing is saved at any wait, and the call says why in these words. */
	| { never: RegExp }
	/** Either as it was left or as if nothing had moved. */
	| "either"
	| "create";

const MOVED: Record<string, Moved> = {
	settings_snapshot: "never",
	holding_labels: "keeps",
	issue_transfer_out: { from: "transferIssueToHolding#1" },
	abort: { from: "issueNodeById#1" },
	repo_create: "create",
	settings_restore: { from: "labels#1" },
	issue_transfer_back: { from: "issueNodeById#2" },
	issue_rebuild: { from: "createIssue#1" },
	comment_rebuild: "keeps",
	placeholder_create: { from: "createIssue#1" },
	placeholder_delete: { from: "deleteIssue#1" },
	holding_delete: { from: "deleteIssue#1" },
	relink: "keeps",
	issue_edit: "keeps",
	settings_diff: "never",
	secret_access: { from: "grantOrgSecretRepo#1" },
	dispatch: { from: "dispatchWorkflow#1" },
	// The marker is written after the save.
	finish: { from: "holdingMarker#1", refusal: /nothing was saved here/ },
	repo_delete: { from: "repoDelete#1", refusal: /closed or ran out/ },
	npm_ack: { never: /closed or ran out/ },
	session_open: { from: "identity#1" },
	batch_draw: { from: "repoDelete#1", refusal: /nothing was saved|closed or ran out/ },
	reserve: "either"
};

type Harness = ReturnType<typeof harness>;
type Method = keyof Harness["mocks"];

const Y_REPO = "example-org/other";

/** The holder's chain X, and a second chain Y of the same agent in the same state, its session closed. */
const twoChains = (hold: Holder): ScrubState => {
	const state = hold.state();
	const scrub = state.scrubs["scrub-1"]!;
	const x = scrub.chains.find((c) => c.oldId === 11) ?? recreated();
	const y = {
		...(JSON.parse(JSON.stringify(x)) as ChainRecord),
		oldId: 12,
		oldName: Y_REPO,
		nonce: "nonce-y",
		sessions: [{ ...session(), closedAt: iso(T0) }]
	} as ChainRecord;
	return { ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains: [...scrub.chains.filter((c) => c.oldId === 11), y] } } };
};

/** What one action's GitHub calls need for it to do its own work. */
const prime = (h: Harness, action: string): void => {
	const m = h.mocks;
	if (action === "issue_transfer_out") {
		let looks = 0;
		m.allIssues.mockImplementation(async () => (looks++ === 0 ? { count: 1, lowest: 4 } : { count: 0, lowest: undefined }));
	}
	if (action === "settings_restore" || action === "holding_labels") {
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		const chains = scrub.chains.map((c) =>
			c.oldId === 11 ? { ...c, snapshot: snapshot({ kinds: { labels: [{ name: "bug", color: "ffffff" }] } }) as never } : c
		);
		h.write({ ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains } } });
	}
	if (action === "relink") m.labels.mockImplementation(async () => [{ name: "bug" }] as never);
	if (action === "repo_create") {
		let description = "";
		let looks = 0;
		m.identity.mockImplementation(async () =>
			looks++ === 0 ? (undefined as never) : { id: 42, fullName: REPO, ownerType: "Organization" }
		);
		m.repoCreate.mockImplementation(async (...args: unknown[]) => {
			description = (args[1] as { description: string }).description;
			return { id: 42, fullName: REPO };
		});
		m.repoFacts.mockImplementation(async () => ({ id: 42, fullName: REPO, private: true, createdAt: iso(T0), description }));
	}
};

/** The GitHub calls a run made, in order, as "method#n". */
const callsOf = (h: Harness): string[] =>
	Object.entries(h.mocks)
		.flatMap(([method, mock]) => mock.mock.invocationCallOrder.map((order, i) => ({ order, call: `${method}#${i + 1}` })))
		.sort((a, b) => a.order - b.order)
		.map((c) => c.call);

/** Park the named call ("method#n"); the release lets it answer as it would have. */
const parkAt = (h: Harness, at: string) => {
	const [method, nth] = at.split("#") as [Method, string];
	const mock = h.mocks[method] as unknown as ReturnType<typeof vi.fn>;
	const real = mock.getMockImplementation() as (...args: unknown[]) => unknown;
	let count = 0;
	let reached: () => void = () => {};
	let release: () => void = () => {};
	const entered = new Promise<void>((resolve) => {
		reached = resolve;
	});
	mock.mockImplementation((...args: unknown[]) => {
		if (++count !== Number(nth)) return real(...args);
		return new Promise((resolve) => {
			release = () => resolve(real(...args));
			reached();
		});
	});
	return { entered, release: () => release() };
};

/** A chain without what differs between two runs of the same call. */
const comparable = (chain: ChainRecord | undefined): unknown => {
	if (!chain) return chain;
	const { sessions: _sessions, nonce: _nonce, stepsAccepted: _steps, ...rest } = chain as ChainRecord & { stepsAccepted?: unknown };
	return rest;
};

type Budgets = { declared: Record<string, number>; remaining: Record<string, number> };

/** The budgets of the session every holder here starts in. */
const budgetsOf = (chain: ChainRecord | undefined): Budgets | undefined => {
	const own = chain?.sessions.find((s) => s.openedAt === iso(T0));
	return own ? ({ declared: own.declared, remaining: own.remaining } as Budgets) : undefined;
};

/** Nothing was spent after `left`; an op that was not sent may have come back. */
const unspent = (now: Budgets | undefined, left: Budgets | undefined, label: string): void => {
	expect(now?.declared, label).toEqual(left?.declared);
	for (const [name, n] of Object.entries(left?.remaining ?? {})) expect([n, n + 1], `${label} (${name})`).toContain(now?.remaining[name]);
};

/** A run of `name` parked at `at`, ready for the state to be changed under it. */
const parked = async (name: string, hold: Holder, at: string) => {
	const h = harness(twoChains(hold));
	prime(h, name);
	const gate = parkAt(h, at);
	const running = h.call({ action: name, ...hold.args }).then(
		() => "ran",
		(e: unknown) => (e as Error).message
	);
	const first = await Promise.race([gate.entered.then(() => "parked"), running]);
	expect(first, `${name} did not reach ${at}`).toBe("parked");
	return { h, running, release: gate.release };
};

/** The calls of one undisturbed run, and the chain it leaves. */
const undisturbed = async (name: string, hold: Holder) => {
	const h = harness(twoChains(hold));
	prime(h, name);
	// Some holders end in a refusal of their own past the wait; what they saved is compared all the same.
	await h.call({ action: name, ...hold.args }).catch(() => undefined);
	return { calls: callsOf(h), x: h.chainAt(11), budgets: budgetsOf(h.chainAt(11)) };
};

const setY = (h: Harness, live: boolean): void => {
	const state = h.readState();
	const scrub = state.scrubs["scrub-1"]!;
	const chains = scrub.chains.map((c) => (c.oldId === 12 && live ? { ...c, sessions: [session()] as never } : c));
	h.write({ ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains } } });
};

describe("an action's saves go to the chain it started on, never to another (#440)", () => {
	it("every action with a hold has its expected outcome", () => {
		expect(Object.keys(MOVED).sort()).toEqual(HOLDERS.map(([name]) => name).sort());
		for (const row of Object.values(TABLE).filter((r) => r.free !== undefined)) expect(row.free).not.toBe("");
	});

	it.each(HOLDERS)("%s: X's session is closed and Y's made live at every wait", async (name, hold) => {
		const clean = await undisturbed(name, hold);
		expect(clean.calls.length).toBeGreaterThan(0);
		const moved = MOVED[name]!;
		for (const [index, at] of clean.calls.entries()) {
			const { h, running, release } = await parked(name, hold, at);
			const live = h.chainAt(11)?.sessions.at(-1);
			if (live && live.closedAt === undefined) await h.call({ action: "session_close" });
			setY(h, true);
			const y = JSON.stringify(h.chainAt(12));
			const left = comparable(h.chainAt(11));
			const leftBudgets = budgetsOf(h.chainAt(11));
			release();
			const outcome = await running;
			const label = `${name} at ${at}: ${outcome}`;
			expect(JSON.stringify(h.chainAt(12)), label).toBe(y);
			for (const [method, mock] of Object.entries(h.mocks))
				if (method !== "writeHoldingMarker") expect(JSON.stringify(mock.mock.calls), `${label} (${method})`).not.toContain(Y_REPO);
			// The marker lists every chain of the scrub: Y's entry stays as Y is, and Y is named nowhere else in it.
			const yEntry = { repo: Y_REPO, phase: h.chainAt(12)!.phase, id: 12 };
			for (const [content, ...rest] of h.mocks.writeHoldingMarker.mock.calls as unknown as Array<[{ chains: Array<{ repo: string }> }]>) {
				expect(
					content.chains.filter((c) => c.repo === Y_REPO),
					label
				).toEqual([yEntry]);
				const others = { ...content, chains: content.chains.filter((c) => c.repo !== Y_REPO) };
				expect(JSON.stringify([others, ...rest]), label).not.toContain(Y_REPO);
			}
			const x = comparable(h.chainAt(11));
			const spent = budgetsOf(h.chainAt(11));
			if (moved === "keeps") {
				expect(x, label).toEqual(left);
				unspent(spent, leftBudgets, label);
			} else if (moved === "never") {
				expect(outcome, label).toMatch(/nothing was saved here/);
				expect(x, label).toEqual(left);
				unspent(spent, leftBudgets, label);
			} else if (moved === "either") {
				expect([left, comparable(clean.x)], label).toContainEqual(x);
				expect(spent, label).toEqual(leftBudgets);
			} else if (moved === "create") {
				const chain = h.chainAt(11)!;
				if (at === "identity#1") expect(x, label).toEqual(left);
				else {
					expect(chain.newId, label).toBe(42);
					expect(chain.phase, label).toBe(index >= clean.calls.indexOf("setRepoMeta#1") ? "created" : "deleted");
				}
			} else if ("never" in moved) {
				expect(outcome, label).toMatch(moved.never);
				expect(x, label).toEqual(left);
				unspent(spent, leftBudgets, label);
			} else if (index >= clean.calls.indexOf(moved.from)) {
				expect(x, label).toEqual(comparable(clean.x));
				expect(spent, label).toEqual(clean.budgets);
			} else {
				expect(outcome, label).toMatch(moved.refusal ?? /nothing was saved/);
				expect(x, label).toEqual(left);
				unspent(spent, leftBudgets, label);
			}
		}
	});

	const replace = (h: Harness, how: "replaced" | "moved to another scrub"): void => {
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		const x = scrub.chains.find((c) => c.oldId === 11)!;
		const rest = scrub.chains.filter((c) => c.oldId !== 11);
		const scrubs =
			how === "replaced"
				? { ...state.scrubs, "scrub-1": { ...scrub, chains: [{ ...x, nonce: "nonce-new" }, ...rest] } }
				: {
						...state.scrubs,
						"scrub-1": { ...scrub, chains: rest },
						"scrub-2": { ...scrub, scrubId: "scrub-2", tokenHash: hashToken("tok-2"), holdingLock: null, chains: [x] }
					};
		h.write({ ...state, scrubs });
	};

	it.each(HOLDERS)("%s: X is replaced under its name, or gone to another scrub, at every wait", async (name, hold) => {
		const clean = await undisturbed(name, hold);
		for (const how of ["replaced", "moved to another scrub"] as const) {
			for (const at of clean.calls) {
				// A reserve takes its chain from the read after its first answer (M3).
				if (name === "reserve" && at === "identity#1") continue;
				const { h, running, release } = await parked(name, hold, at);
				// A first open has no chain until its own save.
				if (!h.chainAt(11)) {
					release();
					await running;
					continue;
				}
				replace(h, how);
				const x = JSON.stringify(h.chainAt(11));
				const y = JSON.stringify(h.chainAt(12));
				release();
				const outcome = await running;
				const label = `${name}, ${how} at ${at}: ${outcome}`;
				expect(JSON.stringify(h.chainAt(11)), label).toBe(x);
				expect(JSON.stringify(h.chainAt(12)), label).toBe(y);
			}
		}
	});

	it("a session on X other than the one the call started in is not used", async () => {
		const { h, running, release } = await parked("settings_snapshot", TABLE.settings_snapshot!.hold!, "readSnapshot#1");
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		const chains = scrub.chains.map((c) => (c.oldId === 11 ? { ...c, sessions: [{ ...session(), openedAt: iso(T0 + 1) }] as never } : c));
		h.write({ ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains } } });
		release();
		expect(await running).toMatch(/no live session in the chain this call started on \(example-org\/repo\).*nothing was saved here/);
	});

	it("sequence 1: X's settings are never saved as Y's", async () => {
		const { h, running, release } = await parked("settings_snapshot", TABLE.settings_snapshot!.hold!, "readSnapshot#1");
		await h.call({ action: "session_close" });
		setY(h, true);
		const y = h.chainAt(12)!.snapshot;
		release();
		expect(await running).toMatch(/The snapshot was read; nothing was changed on GitHub/);
		expect(h.chainAt(12)!.snapshot).toEqual(y);
	});

	it("sequence 2: X's issue gets no record in Y and is not transferred", async () => {
		const { h, running, release } = await parked("issue_transfer_out", TABLE.issue_transfer_out!.hold!, "issueNode#1");
		await h.call({ action: "session_close" });
		setY(h, true);
		const y = JSON.stringify(h.chainAt(12));
		release();
		expect(await running).toMatch(/Nothing was sent to GitHub by this call/);
		expect(h.mocks.transferIssueToHolding).not.toHaveBeenCalled();
		expect(JSON.stringify(h.chainAt(12))).toBe(y);
	});

	it("sequence 3: abort returns none of Y's issues into X", async () => {
		const movedOut = { "pending:node-3": { originalNumber: 3, resolution: "in-holding", createdAt: iso(T0) } };
		const hold: Holder = { state: on(chainOf({ movedOut })), at: "findTransferredIssue", args: {} };
		const h = harness(twoChains(hold));
		h.mocks.issueNodeById.mockImplementation(async () => undefined as never);
		const gate = parkAt(h, "findTransferredIssue#1");
		const running = h.call({ action: "abort" }).catch((e: unknown) => (e as Error).message);
		await gate.entered;
		await h.call({ action: "session_close" });
		setY(h, true);
		const y = JSON.stringify(h.chainAt(12));
		gate.release();
		expect(await running).toMatch(/nothing was saved here/);
		expect(h.mocks.transferNode).not.toHaveBeenCalled();
		expect(JSON.stringify(h.chainAt(12))).toBe(y);
	});
});

describe("a draw, a session_open and a reserve that waited (M1, M2, M3)", () => {
	const draw = { action: "batch_draw", ...drawArgs("grant-1") };
	const drawing = (chain: ChainRecord) => harness(on(chain, { grants: [grant("grant-1", "delete")] as never })());
	const item = (h: Harness) => h.readState().grants[0]!.items[0]!;
	const patchX = (h: Harness, patch: Record<string, unknown>): void => {
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		const chains = scrub.chains.map((c) => (c.oldId === 11 ? ({ ...c, ...patch } as ChainRecord) : c));
		h.write({ ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains } } });
	};

	const cases: Array<[string, ChainRecord, Method, Record<string, unknown>, (h: Harness) => void]> = [
		[
			"a 404 after the chain moved on",
			chainOf(),
			"identity",
			{ npmProvenance: true },
			(h) => h.mocks.identity.mockImplementation(async () => undefined as never)
		],
		["a chain that was not ready and has moved on", chainOf({ phase: "snapshotted" }), "identity", { phase: "moved-out" }, () => {}],
		["a chain changed during the last read", chainOf(), "destructionSet", { npmProvenance: true }, () => {}]
	];

	it.each(cases)("%s: nothing is drawn, halted or revoked", async (_name, chain, at, patch, then) => {
		const h = drawing(chain);
		then(h);
		const gate = parkAt(h, `${at}#1`);
		const running = h.call(draw).catch((e: unknown) => (e as Error).message);
		await gate.entered;
		patchX(h, patch);
		gate.release();
		expect(await running).toMatch(/changed while this call ran/);
		expect(item(h).status).toBe("ready");
		expect(h.readState().grants[0]!.revoked).toBeUndefined();
		expect(h.chain().halt).toBeNull();
	});

	const looks: Array<[string, ChainRecord, Method, (h: Harness) => void]> = [
		["before the grant's halt", chainOf(), "identity", (h) => h.mocks.identity.mockImplementation(async () => undefined as never)],
		["before the item's halt", chainOf({ phase: "snapshotted" }), "identity", () => {}],
		["before the item is marked", chainOf(), "destructionSet", () => {}]
	];

	it.each(looks)("an action that is running is seen %s", async (_name, chain, at, then) => {
		const h = drawing(chain);
		then(h);
		const gate = parkAt(h, `${at}#1`);
		const running = h.call(draw).catch((e: unknown) => (e as Error).message);
		await gate.entered;
		const other = await h.start({ action: "settings_snapshot" }, "readSnapshot");
		gate.release();
		expect(await running).toMatch(IN_FLIGHT);
		expect(item(h).status).toBe("ready");
		expect(h.chain().halt).toBeNull();
		other.release("end");
		await other.running;
	});

	it("an npm_ack draw holds the repo while the registry is read again", async () => {
		const h = harness(on(chainOf(), { grants: [grant("grant-1", "npm_ack" as never)] as never })());
		const gate = parkAt(h, "npmProvenance#2");
		const running = h.call(draw);
		await gate.entered;
		await expect(h.call({ action: "abort" })).rejects.toThrow(IN_FLIGHT);
		gate.release();
		await running;
		expect(h.held()).toBe(0);
	});

	it("an open draw holds the repo through its snapshot", async () => {
		const h = harness(stateOf([], { grants: [grant("grant-1", "open")] as never }));
		const held = await h.start(draw, "readSnapshot");
		expect(h.held()).toBe(1);
		held.release("end");
		await held.running;
		expect(h.held()).toBe(0);
	});

	const opening = { action: "session_open", reservationId: "r-1", session: "sess-1", otp: "123456" };

	it("a session_open that waited sees an action started meanwhile, and keeps its code", async () => {
		const h = harness(on(chainOf(), { reservation: openReservation(true) as never })());
		const open = await h.start(opening, "destructionSet");
		const other = await h.start({ action: "settings_snapshot" }, "readSnapshot");
		open.release("end");
		await expect(open.running).rejects.toThrow(IN_FLIGHT);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().reservation?.id).toBe("r-1");
		other.release("end");
		await other.running;
	});

	it("a continuation whose chain was replaced during its reads opens nothing and keeps its code", async () => {
		const h = harness(on(chainOf(), { reservation: openReservation(true) as never })());
		const gate = parkAt(h, "identity#1");
		const running = h.call(opening).catch((e: unknown) => (e as Error).message);
		await gate.entered;
		patchX(h, { nonce: "nonce-new" });
		const x = JSON.stringify(h.chain());
		gate.release();
		expect(await running).toMatch(/was replaced while the repo was read/);
		expect(JSON.stringify(h.chain())).toBe(x);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});

	it("a session_open of another reservation is refused while one is running, with its code unused (M2)", async () => {
		const h = harness(stateOf([], { reservation: openReservation(false) as never }));
		const open = await h.start(opening, "readSnapshot");
		const state = h.readState();
		h.write({ ...state, reservation: { ...openReservation(true), id: "r-2" } as never });
		await expect(h.call({ ...opening, reservationId: "r-2" })).rejects.toThrow(IN_FLIGHT);
		expect(h.gate.authorizeOnce).toHaveBeenCalledTimes(1);
		expect(h.readState().reservation?.id).toBe("r-2");
		open.release("error");
		await open.running.catch(() => undefined);
	});

	const reserving = (kind: "delete" | "npm_ack", repo: string) => ({
		action: "reserve",
		kind,
		owner: "example-org",
		repo,
		session: "sess-1",
		...(kind === "npm_ack" ? { packages: ["@example-org/pkg"] } : {})
	});

	it.each(["delete", "npm_ack"] as const)("a %s reserve under a new name holds the chain it finds by id", async (kind) => {
		const h = harness(on(chainOf())());
		h.mocks.identity.mockImplementation(async () => ({ id: 11, fullName: "example-org/renamed", ownerType: "Organization" }));
		const held = await h.start(reserving(kind, "renamed"), "destructionSet");
		await expect(h.call({ action: "abort" })).rejects.toThrow(IN_FLIGHT);
		held.release("error");
		await held.running.catch(() => undefined);
		expect(h.held()).toBe(0);
	});

	it("a reserve takes the chain from the state after its first answer (M3)", async () => {
		const h = harness(on(chainOf())());
		const gate = parkAt(h, "identity#1");
		const running = h.call(reserving("delete", "repo")).catch((e: unknown) => (e as Error).message);
		await gate.entered;
		patchX(h, { movedOut: { "pending:node-3": { originalNumber: 3, resolution: "in-holding", createdAt: iso(T0) } } });
		h.mocks.issueNodeById.mockResolvedValue({ nodeId: "node-3", number: 3, repoDatabaseId: 99 } as never);
		gate.release();
		expect(await running).toMatch(/transfer record\(s\) are still unresolved/);
		expect(h.readState().reservation).toBeNull();
	});
});

describe("the sections no holder above waits before (#440)", () => {
	const landedIssue = (nodeId: string, kind?: "rebuild" | "placeholder") => ({
		nodeId,
		gone: false,
		body: kind
			? `<!-- repo-scrub ${kind} ${REPO} 1 ${createHmac("sha256", "nonce-1").update(`${kind}|${REPO}|1`).digest("hex").slice(0, 32)} -->`
			: "",
		createdAt: iso(T0 + 1000),
		author: "repo-scrub"
	});
	const answers = (h: Harness, method: Method, value: unknown): void => {
		(h.mocks[method] as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => value);
	};
	const paths: Array<[string, Holder, (h: Harness) => void]> = [
		[
			"no issue left to transfer",
			{ state: on(chainOf({ phase: "snapshotted" })), at: "allIssues#1", args: { action: "issue_transfer_out" } },
			() => {}
		],
		[
			"a transfer back that had landed",
			{ state: on(recreated({ movedOut: inHolding })), at: "issueAt#1", args: { action: "issue_transfer_back", originalNumber: 1 } },
			(h) => answers(h, "issueAt", landedIssue("node-1"))
		],
		[
			"a rebuild that had landed",
			{
				state: on(recreated({ movedOut: inHolding })),
				at: "issueAt#1",
				args: { action: "issue_rebuild", original_number: 1, title: "t", body: "b" }
			},
			(h) => answers(h, "issueAt", landedIssue("new-node", "rebuild"))
		],
		[
			"a placeholder that had landed",
			{ state: on(recreated()), at: "issueAt#1", args: { action: "placeholder_create" } },
			(h) => answers(h, "issueAt", landedIssue("new-node", "placeholder"))
		],
		[
			"a placeholder already gone",
			{ state: on(recreated({ placeholders: ["ph-1"] })), at: "issueNodeById#1", args: { action: "placeholder_delete", node: "ph-1" } },
			(h) => answers(h, "issueNodeById", undefined)
		],
		[
			"an original already gone",
			{
				state: on(recreated({ movedOut: landed("rebuilt-pending") })),
				at: "issueNodeById#1",
				args: { action: "holding_delete", node: "node-1" }
			},
			(h) => {
				answers(h, "issueNodeById", undefined);
				h.store.appendArchive(
					REPO,
					{
						originalNumber: 1,
						nodeId: "node-1",
						title: "t",
						body: "b",
						state: "open",
						createdAt: iso(T0),
						closedAt: null,
						labels: [],
						comments: [],
						archivedAt: iso(T0)
					},
					{ scrubId: "scrub-1", oldId: 11 }
				);
			}
		]
	];

	it.each(paths)("%s: nothing is saved in either chain once the session moved", async (_name, hold, setup) => {
		const h = harness(twoChains(hold));
		setup(h);
		const gate = parkAt(h, hold.at);
		const running = h.call(hold.args).catch((e: unknown) => (e as Error).message);
		await gate.entered;
		await h.call({ action: "session_close" });
		setY(h, true);
		const x = JSON.stringify(h.chainAt(11));
		const y = JSON.stringify(h.chainAt(12));
		gate.release();
		expect(await running).toMatch(/nothing was saved here/);
		expect(JSON.stringify(h.chainAt(12))).toBe(y);
		expect(JSON.stringify(h.chainAt(11))).toBe(x);
	});

	const patch = (h: Harness, over: Record<string, unknown>): void => {
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		const chains = scrub.chains.map((c) => (c.oldId === 11 ? ({ ...c, ...over } as ChainRecord) : c));
		h.write({ ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains } } });
	};

	it("a chain halted during the call takes nothing more", async () => {
		const h = harness(on(chainOf())());
		const held = await h.start({ action: "settings_snapshot" }, "readSnapshot");
		patch(h, { halt: { at: iso(T0), reason: "stopped by the test", kind: "squat" } });
		const x = JSON.stringify(h.chain());
		held.release("end");
		await expect(held.running).rejects.toThrow(/the chain is halted: .*nothing was saved here/);
		expect(JSON.stringify(h.chain())).toBe(x);
	});

	it("a refund never goes to a chain that replaced the one the call started on", async () => {
		const h = harness(on(chainOf())());
		const held = await h.start({ action: "settings_snapshot" }, "readSnapshot");
		patch(h, { nonce: "nonce-new" });
		const x = JSON.stringify(h.chain());
		held.release("error");
		await expect(held.running).rejects.toThrow(/the op is not refunded and nothing was saved/);
		expect(JSON.stringify(h.chain())).toBe(x);
	});

	it("a reserve gives its chain back before it waits for the code's time step", async () => {
		const h = harness(on(chainOf())());
		const seen: number[] = [];
		h.sleep.mockImplementation(async (ms: number) => {
			seen.push(h.held());
			h.clock.t += ms;
		});
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1" });
		expect(seen.at(-1)).toBe(0);
	});
});

describe("a chain replaced while a lookup waits takes nothing (#440)", () => {
	const attempted = () => chainOf({ delete: { attempted: iso(T0), confirmed: null } });
	const gone = (h: Harness): void => {
		h.mocks.identity.mockImplementation(async () => undefined as never);
		h.mocks.ownerRepoList.mockImplementation(async () => []);
	};
	const pending = { "pending:node-3": { originalNumber: 3, resolution: "in-holding", createdAt: iso(T0) } };
	const rows: Array<[string, ScrubState, string, Record<string, unknown>, (h: Harness) => void, RegExp]> = [
		["abort's crash check", on(attempted())(), "ownerRepoList#1", { action: "abort" }, gone, /not recorded in it/],
		[
			"a reserve's crash check",
			on(attempted())(),
			"ownerRepoList#1",
			{ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1" },
			gone,
			/vanished while the reserve ran/
		],
		[
			"repo_delete's crash check",
			on(attempted(), { reservation: deleteReservation() as never })(),
			"ownerRepoList#1",
			{ action: "repo_delete", reservationId: "r-1", session: "sess-1", otp: "123456" },
			(h) => {
				gone(h);
				h.mocks.identity.mockImplementationOnce(async () => ({ id: 11, fullName: REPO, ownerType: "Organization" }));
			},
			/vanished while the delete was looked up/
		],
		[
			"the adoption of a lost transfer",
			on(chainOf({ movedOut: pending }))(),
			"findTransferredIssue#1",
			{ action: "abort" },
			(h) => h.mocks.issueNodeById.mockImplementation(async () => undefined as never),
			/not recorded in it/
		],
		[
			"an open draw's snapshot",
			stateOf([], { grants: [grant("grant-1", "open")] as never }),
			"readSnapshot#1",
			{ action: "batch_draw", ...drawArgs("grant-1") },
			() => {},
			/vanished while the snapshot ran/
		]
	];

	it.each(rows)("%s", async (_name, seed, at, args, setup, refusal) => {
		const h = harness(seed);
		setup(h);
		const gate = parkAt(h, at);
		const running = h.call(args).catch((e: unknown) => (e as Error).message);
		await gate.entered;
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		const chains = scrub.chains.map((c) => (c.oldId === 11 ? ({ ...c, nonce: "nonce-new" } as ChainRecord) : c));
		h.write({ ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains } } });
		const x = JSON.stringify(h.chainAt(11));
		gate.release();
		expect(await running).toMatch(refusal);
		expect(JSON.stringify(h.chainAt(11))).toBe(x);
	});
});

/** A live session of another opening on X. */
const reopened = (h: Harness): void => {
	const state = h.readState();
	const scrub = state.scrubs["scrub-1"]!;
	const chains = scrub.chains.map((c) => (c.oldId === 11 ? { ...c, sessions: [{ ...session(), openedAt: iso(T0 + 1) }] as never } : c));
	h.write({ ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains } } });
};

const ackArgs = { action: "npm_ack", reservationId: "r-1", session: "sess-1", otp: "123456" };
const deleteArgs = { action: "repo_delete", reservationId: "r-1", session: "sess-1", otp: "123456" };

describe("a DELETE and an npm ack need the session the call started in (#440)", () => {
	const needing: Array<[string, () => ScrubState, Record<string, unknown>]> = [
		["repo_delete", on(chainOf(), { reservation: deleteReservation() as never }), deleteArgs],
		["a delete draw", on(chainOf(), { grants: [grant("grant-1", "delete")] as never }), { action: "batch_draw", ...drawArgs("grant-1") }],
		["npm_ack", on(chainOf(), { reservation: ackReservation() as never }), ackArgs],
		[
			"an npm_ack draw",
			on(chainOf(), { grants: [grant("grant-1", "npm_ack" as never)] as never }),
			{ action: "batch_draw", ...drawArgs("grant-1") }
		]
	];
	const endings: Array<[string, (h: Harness) => unknown]> = [
		["closed", (h) => h.call({ action: "session_close" })],
		["run out", (h) => (h.clock.t = T0 + 4_965_001)],
		["replaced by another", reopened]
	];
	const cases = needing.flatMap(([name, state, args]) => endings.map(([how, end]) => [name, how, state, args, end] as const));

	it.each(cases)("%s: the session is %s at a wait, and nothing is sent or recorded", async (name, how, state, args, end) => {
		const clean = harness(state());
		await clean.call(args);
		const calls = callsOf(clean);
		const before = calls.includes("repoDelete#1") ? calls.slice(0, calls.indexOf("repoDelete#1")) : calls;
		expect(before.length).toBeGreaterThan(0);
		for (const at of before) {
			const h = harness(state());
			const gate = parkAt(h, at);
			const running = h.call(args).then(
				() => "ran",
				(e: unknown) => (e as Error).message
			);
			await gate.entered;
			await end(h);
			const checked = h.gate.authorizeOnce.mock.calls.length;
			gate.release();
			const label = `${name}, ${how} at ${at}`;
			expect(await running, label).toMatch(/closed or ran out|expired|no live session|changed while this call ran/);
			expect(h.mocks.repoDelete, label).not.toHaveBeenCalled();
			expect(h.chain().delete.attempted, label).toBeNull();
			expect(h.chain().npmAck, label).toBeNull();
			// A call refused before its code was checked leaves the code unused.
			if (checked === 0) expect(h.gate.authorizeOnce, label).not.toHaveBeenCalled();
		}
	});
});

describe("a save goes to the chain found, whatever id the approval carries (#440)", () => {
	const elsewhere = (h: Harness): void => {
		h.mocks.identity.mockImplementation(async () => ({ id: 99, fullName: REPO, ownerType: "Organization" }));
	};

	it("npm_ack", async () => {
		const h = harness(on(chainOf(), { reservation: { ...ackReservation(), repoId: 99 } as never })());
		elsewhere(h);
		await h.call(ackArgs);
		expect(h.chain().npmAck).not.toBeNull();
	});

	it("an npm_ack draw", async () => {
		const given = grant("grant-1", "npm_ack" as never);
		const h = harness(on(chainOf(), { grants: [{ ...given, items: [{ ...given.items[0]!, id: 99 }] }] as never })());
		elsewhere(h);
		await h.call({ action: "batch_draw", ...drawArgs("grant-1") });
		expect(h.chain().npmAck).not.toBeNull();
	});

	it("repo_delete", async () => {
		const h = harness(on(chainOf(), { reservation: { ...deleteReservation(), repoId: 99 } as never })());
		elsewhere(h);
		await h.call(deleteArgs);
		expect(h.chain().delete.attempted).not.toBeNull();
		expect(h.chain().delete.confirmed).not.toBeNull();
		expect(h.chain().phase).toBe("deleted");
	});
});

describe("the looks that decide who holds the repo (#440)", () => {
	it("an action whose first look was refused does not run", async () => {
		const h = harness(on(chainOf())());
		const service = h.service as unknown as { resolveActionScope: (...args: unknown[]) => unknown };
		const look = vi.spyOn(service, "resolveActionScope").mockImplementationOnce(() => {
			throw new Error("the first look refuses");
		});
		await expect(h.call({ action: "settings_snapshot" })).rejects.toThrow("the first look refuses");
		expect(h.githubCalls()).toBe(0);
		expect(h.held()).toBe(0);
		await expect(h.call({ action: "settings_snapshot" })).resolves.toMatchObject({ retaken: true });
		look.mockRestore();
	});

	it("a continuation with no chain is refused before anything is read", async () => {
		const h = harness(stateOf([], { reservation: openReservation(true) as never }));
		await expect(h.call({ action: "session_open", reservationId: "r-1", session: "sess-1", otp: "123456" })).rejects.toThrow(
			/a continuation names an existing chain/
		);
		expect(h.mocks.identity).not.toHaveBeenCalled();
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().reservation).toBeNull();
	});

	it("a draw whose mark could not be saved holds nothing", async () => {
		const h = harness(on(chainOf(), { grants: [grant("grant-1", "delete")] as never })());
		const write = h.store.write.bind(h.store);
		const failing = vi.spyOn(h.store, "write").mockImplementation((state) => {
			if (state.grants.some((g) => g.items.some((i) => i.status === "drawn"))) throw new Error("disk full");
			return write(state);
		});
		await expect(h.call({ action: "batch_draw", ...drawArgs("grant-1") })).rejects.toThrow(/disk full/);
		expect(h.held()).toBe(0);
		expect(h.mocks.repoDelete).not.toHaveBeenCalled();
		failing.mockRestore();
	});
});

describe("each save after a wait asks for the chain it started on (#440)", () => {
	const replaceX = (h: Harness, over: Record<string, unknown> = { nonce: "nonce-new" }): string => {
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		const chains = scrub.chains.map((c) => (c.oldId === 11 ? ({ ...c, ...over } as ChainRecord) : c));
		h.write({ ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains } } });
		return JSON.stringify(h.chain());
	};
	const refundable = (status: number) => Object.assign(new Error("refused upstream"), { status });
	const back = { action: "issue_transfer_back", originalNumber: 1 };

	it("an npm_ack draw", async () => {
		const h = harness(on(chainOf(), { grants: [grant("grant-1", "npm_ack" as never)] as never })());
		const gate = parkAt(h, "npmProvenance#2");
		const running = h.call({ action: "batch_draw", ...drawArgs("grant-1") }).catch((e: unknown) => (e as Error).message);
		await gate.entered;
		const x = replaceX(h);
		gate.release();
		expect(await running).toMatch(/not in the moved-out phase anymore/);
		expect(JSON.stringify(h.chain())).toBe(x);
	});

	it("the undo of a transfer that was refused upstream", async () => {
		const h = harness(on(chainOf())());
		prime(h, "issue_transfer_out");
		const held = await h.start({ action: "issue_transfer_out" }, "transferIssueToHolding");
		const x = replaceX(h);
		held.release(refundable(422));
		await expect(held.running).rejects.toThrow(/the op is not refunded and nothing was saved/);
		expect(JSON.stringify(h.chain())).toBe(x);
	});

	it("the release of a claim", async () => {
		const h = harness(on(recreated({ movedOut: inHolding }))());
		const held = await h.start(back, "transferNode");
		const x = replaceX(h);
		held.release(refundable(404));
		await expect(held.running).rejects.toThrow(/not recorded in it/);
		expect(JSON.stringify(h.chain())).toBe(x);
	});

	it("the entry of a refused delete", async () => {
		const hold = TABLE.repo_delete!.hold!;
		const h = harness(hold.state());
		const held = await h.start({ action: "repo_delete", ...hold.args }, "repoDelete");
		const x = replaceX(h);
		held.release(refundable(404));
		await held.running.catch(() => undefined);
		expect(JSON.stringify(h.chain())).toBe(x);
	});

	it("the halt of a chain", async () => {
		const h = harness(on(recreated({ movedOut: inHolding }))());
		h.mocks.transferNode.mockImplementation(async () => ({ number: 9, fullName: REPO }));
		const held = await h.start(back, "transferNode");
		const x = replaceX(h);
		held.release("end");
		await expect(held.running).rejects.toThrow(/not recorded in it/);
		expect(JSON.stringify(h.chain())).toBe(x);
	});

	it("the halt of a create", async () => {
		const h = harness(TABLE.repo_create!.hold!.state());
		prime(h, "repo_create");
		const held = await h.start({ action: "repo_create" }, "setActionsPermissions");
		const x = replaceX(h);
		held.release("error");
		await expect(held.running).rejects.toThrow(/not recorded in it/);
		expect(JSON.stringify(h.chain())).toBe(x);
	});

	it("session_close", async () => {
		const h = harness(on(chainOf())());
		const service = h.service as unknown as { pcGate: (...args: unknown[]) => void };
		let x = "";
		const gate = vi.spyOn(service, "pcGate").mockImplementationOnce(() => {
			x = replaceX(h);
		});
		await expect(h.call({ action: "session_close" })).rejects.toThrow(/the chain vanished while the close ran/);
		expect(JSON.stringify(h.chain())).toBe(x);
		gate.mockRestore();
	});

	it("a result sent to a chain that is halted by now", async () => {
		const h = harness(on(chainOf())());
		prime(h, "issue_transfer_out");
		const held = await h.start({ action: "issue_transfer_out" }, "transferIssueToHolding");
		const x = replaceX(h, { halt: { at: iso(T0), reason: "stopped by the test", kind: "squat" } });
		held.release("end");
		await expect(held.running).rejects.toThrow(/the chain is halted: .*not recorded in it/);
		expect(JSON.stringify(h.chain())).toBe(x);
	});
});

/**
 * #383, the owner's rule: while a move or a delete has no answer from GitHub, nothing that depends on it runs,
 * and the text names the way out. Every action, and six of root's commands (the two ways to resolve a record,
 * resolve delete, retire, waive and resume), against every kind of open request. A call that is not listed as
 * refused must end as CONTROL says it does without the open request, and the same way with it.
 */
type Open = "move out" | "move back" | "own delete" | "taken-over delete, repo there" | "taken-over delete, repo gone";
const OPEN: Open[] = ["move out", "move back", "own delete", "taken-over delete, repo there", "taken-over delete, repo gone"];
type Why = "move" | "create" | "repo" | "strand" | "delete" | "earlier" | "day" | "recent";
const WHY: Record<Why, RegExp> = {
	move: /being moved and GitHub hasn't confirmed it\. Run issue_transfer_out first|transfer record\(s\) are still unresolved/,
	create: /being moved back to .* and GitHub hasn't confirmed it\. Run issue_transfer_back for it\./,
	repo: /is being moved and GitHub hasn't confirmed it, so no repo was created\. Only root can end the scrub/,
	strand: /To retire anyway: sudo gh-broker scrub retire .* --strand \d/,
	delete: /GitHub didn't confirm it|without GitHub confirming/,
	earlier: /a delete that an earlier scrub of it sent at .* has finished/,
	day: /^The last delete without an answer was sent at .*Run this again after /,
	recent: /^A delete of .* GitHub didn't confirm it\. Run this again after /
};
const BOTH_MOVES = { "move out": "move", "move back": "move" } as const;
const REFUSED: Record<string, Partial<Record<Open, Why>>> = {
	abort: {
		"own delete": "delete",
		"taken-over delete, repo there": "delete",
		"taken-over delete, repo gone": "earlier"
	},
	"reserve delete": { ...BOTH_MOVES, "taken-over delete, repo gone": "earlier" },
	"reserve npm_ack": { "taken-over delete, repo gone": "earlier" },
	repo_delete: BOTH_MOVES,
	batch_draw: BOTH_MOVES,
	issue_rebuild: { "move back": "create" },
	placeholder_create: { "move back": "create" },
	repo_create: {
		"move out": "repo",
		"move back": "repo",
		"own delete": "delete",
		"taken-over delete, repo there": "delete",
		"taken-over delete, repo gone": "delete"
	},
	"resolve delete": { "own delete": "day", "taken-over delete, repo there": "day", "taken-over delete, repo gone": "earlier" },
	retire: {
		"move out": "strand",
		"own delete": "recent",
		"taken-over delete, repo there": "recent",
		"taken-over delete, repo gone": "recent"
	}
};

interface Caller383 {
	name: string;
	action: string;
	state: () => ScrubState;
	args?: Record<string, unknown>;
	root?: [string, string[]];
}

const CALLERS: Caller383[] = [
	...Object.entries(TABLE).flatMap(([action, row]): Caller383[] => {
		if (action === "reserve")
			return [...row.calls, row.open!.args].map((args) => ({
				name: `reserve ${String(args.kind)}`,
				action,
				// The other chain's session holds the whole write share, which refuses a reserve of kind open.
				state: args.kind === "open" ? () => stateOf([chainOf()]) : on(chainOf()),
				args: { action, ...args }
			}));
		const own: Record<string, () => ScrubState> = {
			session_open: on(chainOf(), { reservation: openReservation(true) as never }),
			// A moved-out issue whose number is not the next one: over its own number nothing is looked up.
			placeholder_create: on(recreated({ movedOut: { "node-1": { originalNumber: 5, resolution: "in-holding", createdAt: iso(T0) } } })),
			restore_waive: on(recreated({ phase: "walked", restoreFailures: { labels: [{ item: "bug", status: 404 }] } }))
		};
		const state = own[action] ?? row.hold?.state ?? on(chainOf());
		// relink takes the label names as a list; the rows of the table above only ever reach the in-flight refusal.
		const names = action === "relink" ? { value: ["bug"] } : {};
		return [{ name: action, action, state, args: { action, ...(row.hold?.args ?? row.calls[0]), ...names } }];
	}),
	{
		name: "resolve claim",
		action: "resolve",
		state: on(recreated({ claim: { number: 1, intent: "transfer-back", at: iso(T0) }, movedOut: inHolding })),
		root: ["resolve", [REPO, "claim"]]
	},
	{
		name: "resolve not-transferred",
		action: "resolve",
		state: on(chainOf({ movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding", createdAt: iso(T0) } } })),
		root: ["resolve", [REPO, "node-4", "--not-transferred"]]
	},
	{ name: "resolve delete", action: "resolve", state: on(chainOf()), root: ["resolve", [REPO, "delete"]] },
	{ name: "retire", action: "retire", state: on(chainOf()), root: ["retire", [REPO]] },
	{
		name: "waive",
		action: "waive",
		state: on(recreated({ phase: "walked", restoreFailures: { labels: [{ item: "bug", status: 403 }] } })),
		root: ["waive", [REPO, "labels", "bug", "--reason", "r"]]
	},
	{
		name: "resume",
		action: "resume",
		state: on(recreated({ halt: { at: iso(T0), reason: "x", kind: "foreign", expected: 1, nodeId: "n-x", intent: "rebuild" } })),
		root: ["resume", [REPO, "--accept-shift"]]
	}
];

const SENT = iso(T0 - 60_000);
const DAY = 86_400_000;
const TEN_MINUTES = 600_000;

/** The caller's chain with the open request, or with everything but what makes it open: the entry of a move back
 * or of a DELETE, and with `noRecord` the record of a move out, which is open with or without an entry. */
function rigged(caller: Caller383, open: Open, unanswered: boolean, noRecord = false): ReturnType<typeof harness> {
	const state = caller.state();
	const chain = state.scrubs["scrub-1"]!.chains.find((c) => c.oldName === REPO) as ChainRecord | undefined;
	if (chain) {
		if (open === "move out") {
			if (unanswered || !noRecord) chain.movedOut["pending:node-4"] = { originalNumber: 4, resolution: "in-holding", createdAt: iso(T0) };
			if (unanswered) chain.transfers = { "node-4": SENT };
		} else if (open === "move back") {
			chain.movedOut["node-1"] ??= { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) };
			if (unanswered) chain.transfers = { "node-1": SENT };
		} else {
			if (open === "own delete" && chain.delete.confirmed === null) chain.delete = { attempted: SENT, confirmed: null };
			if (unanswered) chain.deleteSent = [SENT];
		}
	}
	const h = harness(state);
	if (open === "move out" || caller.name === "resolve not-transferred") {
		const real = h.mocks.issueNodeById.getMockImplementation()!;
		h.mocks.issueNodeById.mockImplementation(async (node: string) =>
			node === "node-4" ? { nodeId: node, number: 4, repoDatabaseId: 11 } : real(node)
		);
	}
	if (open === "taken-over delete, repo gone" || caller.name === "repo_create") {
		const real = h.mocks.identity.getMockImplementation()!;
		h.mocks.identity.mockImplementation((async (name: string) => (name === REPO ? undefined : real(name))) as never);
		h.mocks.ownerRepoList.mockImplementation(async () => []);
	}
	if (!caller.root && caller.action !== "reserve") prepare(h, caller.action);
	// What the call needs of GitHub to run to its end.
	const extra = h.mocks as unknown as Record<string, unknown>;
	if (caller.action === "relink") h.mocks.labels.mockImplementation((async () => [{ name: "bug" }]) as never);
	if (caller.action === "issue_edit") extra.setIssueBody = vi.fn(async () => {});
	if (caller.action === "repo_create") {
		let marker = "";
		h.mocks.repoCreate.mockImplementation(async (...args: unknown[]) => {
			marker = (args[1] as { description: string }).description;
			return { id: 42, fullName: REPO };
		});
		h.mocks.repoFacts.mockImplementation(async () => ({
			id: 42,
			fullName: REPO,
			private: true,
			createdAt: iso(T0),
			description: marker
		}));
	}
	return h;
}

async function root(h: ReturnType<typeof harness>, command: string, words: string[]): Promise<void> {
	const logs: string[] = [];
	const deps: ScrubDeps = {
		log: (line) => logs.push(line),
		error: (line) => logs.push(line),
		now: () => h.clock.t,
		readStore: (path) => readScrubFile(path),
		writeStore: (path, s, expected) => writeScrubFile(path, s, OWNER, { expected }),
		rename: () => {},
		readArchive: () => {
			throw new Error("not used");
		},
		holdingIssueCount: async () => 0,
		holdingMarkerRead: async () => undefined,
		holdingMarkerWrite: async () => {},
		audit: () => {},
		identity: h.mocks.identity as unknown as ScrubDeps["identity"],
		holdingRepoId: async () => 2,
		issueNodeById: h.mocks.issueNodeById as unknown as ScrubDeps["issueNodeById"],
		issueAt: h.mocks.issueAt as unknown as ScrubDeps["issueAt"],
		issuesAt: async () => [],
		holdingIssuesAt: async () => []
	} as ScrubDeps;
	const code = await scrubCommand(command, words, { otp: { statePath: join(dirname(h.statePath), "otp-state.json") } }, deps);
	if (code !== 0) throw new Error(logs.join("\n"));
}

/** Root ends the chain, naming the number of issues it leaves behind where it has to. */
async function retireAll(h: ReturnType<typeof harness>): Promise<void> {
	const chain = h.chain();
	const left = Object.values(chain.movedOut).filter((m) => m.resolution === "in-holding" || m.resolution === "rebuilt-pending").length;
	await root(h, "retire", [REPO, ...(left > 0 || chain.delete.attempted !== null ? ["--strand", String(left)] : [])]);
	expect(h.chain().phase).toBe("aborted");
}

/** From now on GitHub shows the moved issue where it was sent. */
function arrive(h: ReturnType<typeof harness>): void {
	const chain = h.chain();
	const real = h.mocks.issueNodeById.getMockImplementation()!;
	h.mocks.issueNodeById.mockImplementation(async (node: string) => {
		if (node === "node-4") return { nodeId: node, number: 1, repoDatabaseId: 2 };
		if (node !== "node-1") return real(node);
		return chain.delete.confirmed === null
			? { nodeId: node, number: 9, repoDatabaseId: chain.oldId }
			: { nodeId: node, number: 1, repoDatabaseId: chain.newId! };
	});
}

/** How the call ends: "ok", or its refusal with the ids taken out. */
const ending = (h: ReturnType<typeof harness>, caller: Caller383): Promise<string> =>
	(caller.root ? root(h, ...caller.root) : h.call(caller.args!)).then(
		() => "ok",
		(err: unknown) => (err as Error).message.replaceAll(dirname(h.statePath), "<dir>").replace(/[0-9a-f]{8}-?[0-9a-f-]{8,}/g, "<id>")
	);

/** A further session on the chain, the way "open a session again" means it. */
async function openAgain(h: ReturnType<typeof harness>): Promise<void> {
	await h.call({ action: "reserve", kind: "open", scrubId: "scrub-1", budgets: { ...BUDGETS }, continuation: true, ...reserveArgs });
	await h.call({ action: "session_open", reservationId: h.readState().reservation!.id, session: "sess-1", otp: "123456" });
}

/** Do what the refusal says, and see that the call then runs. */
async function wayOut(h: ReturnType<typeof harness>, caller: Caller383, open: Open, why: Why): Promise<void> {
	if (why === "repo" || why === "strand") {
		await retireAll(h);
	} else if (why === "move" || why === "create") {
		arrive(h);
		// A refused consuming call voided its reservation: it is reserved again, as the agent would.
		if (!caller.root && caller.action !== "reserve") prepare(h, caller.action);
		expect(await ending(h, caller)).not.toMatch(WHY[why]);
		expect(h.chain().transfers).toBeUndefined();
	} else if (why === "recent") {
		h.clock.t += TEN_MINUTES;
		if (caller.name === "retire") await retireAll(h);
		else expect(await ending(h, caller)).toBe("ok");
	} else if (why === "day") {
		h.clock.t += DAY;
		expect(await ending(h, caller)).toBe("ok");
	} else if (why === "earlier") {
		h.clock.t += TEN_MINUTES;
		await retireAll(h);
	} else {
		h.clock.t += DAY;
		await root(h, "resolve", [REPO, "delete"]);
		await openAgain(h);
		const after = await ending(h, caller);
		for (const pattern of Object.values(WHY)) expect(after).not.toMatch(pattern);
		expect(caller.name === "abort" ? h.mocks.transferNode : h.mocks.repoCreate).toHaveBeenCalled();
	}
}

/** How an allowed call ends without the open request, where that is not "ok". */
const NEW_REPO_GONE = /the repo at example-org\/repo is not the chain's recorded new id 42/;
const NOTHING_TO_RELEASE = /No delete of example-org\/repo without an answer is open/;
const UNSETTLED = /moved-out node\(s\) are not settled/;
const NEW_REPO_ACTIONS = [
	"settings_restore",
	"issue_transfer_back",
	"issue_rebuild",
	"comment_rebuild",
	"placeholder_create",
	"placeholder_delete",
	"holding_delete",
	"relink",
	"issue_edit"
];
const CONTROL: Record<string, Partial<Record<Open, RegExp>>> = {
	...Object.fromEntries(NEW_REPO_ACTIONS.map((name) => [name, { "taken-over delete, repo gone": NEW_REPO_GONE }])),
	settings_snapshot: { "own delete": /a delete is already recorded/ },
	finish: { "move out": UNSETTLED, "move back": UNSETTLED },
	retire: { "move back": /To retire anyway/ },
	npm_ack: { "taken-over delete, repo gone": /the repo at example-org\/repo is gone \(404\) since the reserve/ },
	repo_delete: { "taken-over delete, repo gone": /the repo could not be read as example-org\/repo for the delete/ },
	batch_draw: {
		"own delete": /has an attempted delete/,
		"taken-over delete, repo gone": /The grant is revoked; nothing was written upstream/
	},
	batch_approve: { "taken-over delete, repo gone": /no repo at that name for the batch approve/ },
	"reserve batch": { "own delete": /has an attempted delete/, "taken-over delete, repo gone": /no repo at example-org\/repo/ },
	issue_search: Object.fromEntries(OPEN.map((open) => [open, /^no word list was sent yet/])),
	lock_release: Object.fromEntries(OPEN.map((open) => [open, /the scrub still has unfinished chains/])),
	"resolve delete": { "move out": NOTHING_TO_RELEASE, "move back": NOTHING_TO_RELEASE }
};

describe("nothing that depends on an unanswered move or delete runs (#383)", () => {
	it("the table covers every action in the code's list", () => {
		const actions = CALLERS.filter((c) => !c.root).map((c) => c.action);
		expect([...new Set(actions)].sort()).toEqual(SCRUB_ACTIONS.map((a) => a.action).sort());
		for (const names of [Object.keys(REFUSED), Object.keys(CONTROL)])
			expect(names.filter((name) => !CALLERS.some((c) => c.name === name))).toEqual([]);
	});

	it.each(CALLERS.flatMap((caller) => OPEN.map((open) => [caller.name, open, caller] as const)))(
		"%s with an open %s",
		async (name, open, caller) => {
			const why = REFUSED[name]?.[open];
			const h = rigged(caller, open, true);
			const got = await ending(h, caller);
			const control = await ending(rigged(caller, open, false, why !== undefined), caller);
			if (!why) {
				expect(control).toMatch(CONTROL[name]?.[open] ?? /^ok$/);
				// retire words its list by what is open, so only that line differs.
				expect(got).toBe(
					name === "retire" && open === "move back"
						? control.replace(
								"Recorded as in the holding repo, and nothing will move them back",
								"In the holding repo or already in example-org/repo, as a transfer back got no answer"
							)
						: control
				);
				return;
			}
			expect(got).toMatch(WHY[why]);
			if (name === "repo_delete") expect(got).toMatch(/Nothing was deleted\. The reservation is voided\.$/);
			expect(control).not.toMatch(WHY[why]);
			await wayOut(h, caller, open, why);
		}
	);
});
