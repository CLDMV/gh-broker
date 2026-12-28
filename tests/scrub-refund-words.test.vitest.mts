/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-refund-words.test.vitest.mts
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

/** Every action that refunds says so after GitHub's error, and says it when the refund can't be saved (issue #401). */

import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { type ChainRecord, type ScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";

const ROOT = join(process.cwd(), "tmp", `scrub-refund-words-tests-${process.pid}`);
let n = 0;
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();
const REPO = "example-org/repo";
const CALLER = { user: "repo", connection: "c1a2b3c4d5e6f7a8" };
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
		setIssueBody: vi.fn(async () => {}),
		issueBody: vi.fn(async () => "b"),
		listRulesets: vi.fn(async () => []),
		branchProtection: vi.fn(async () => null)
	};
	// GitHub's answer says whether a repo is private, and a transfer back reads it.
	mocks.identity.mockImplementation(async (name: string) => ({ ...(await repoIdentity(name)), private: true }));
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
	const gate = (service as unknown as { gate: { authorizeOnce: ReturnType<typeof vi.fn> } }).gate;
	const chainAt = (oldId: number): ChainRecord | undefined =>
		Object.values(readState().scrubs)
			.flatMap((sc) => sc.chains)
			.find((c) => c.oldId === oldId);
	return { call, held, githubCalls, chain, chainAt, gate, sleep, mocks, service, store, statePath, clock, write, readState, park, start };
}

type Harness = ReturnType<typeof harness>;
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

const inHolding = { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } };
const landed = (resolution: string) => ({ "node-1": { originalNumber: 1, resolution, landedNumber: 1 } });
const withSecrets = (names: string[]) => snapshot({ orgSecretAccess: { actions: names, dependabot: [], variables: [] } });
const limited = (): Error => Object.assign(new Error("rate limit"), { status: 429 });

/** Make the next state write fail, as a full disk does, from the moment GitHub refuses. */
const fillDisk = (h: Harness): void => {
	vi.spyOn(h.store, "write").mockImplementation(() => {
		throw new Error("ENOSPC: full");
	});
};

/** GitHub refuses `method` from the `after`th call on. */
const refuse = (h: Harness, method: string, full: boolean, after = 0): void => {
	const mock = (h.mocks as unknown as Record<string, ReturnType<typeof vi.fn>>)[method]!;
	const real = mock.getMockImplementation() as (...args: unknown[]) => unknown;
	let calls = 0;
	mock.mockImplementation(async (...args: unknown[]) => {
		if (calls++ < after) return real(...args);
		if (full) fillDisk(h);
		throw limited();
	});
};

const run = (h: Harness, action: string, args: Record<string, unknown>): Promise<string> =>
	h.call({ action, ...args }).then(
		() => "ran",
		(e: unknown) => (e as Error).message
	);

/** action, its chain, its arguments, the GitHub call that refuses. */
const rows: Array<[string, () => ChainRecord, Record<string, unknown>, string]> = [
	["settings_snapshot", () => chainOf(), {}, "readSnapshot"],
	["holding_labels", () => chainOf({ phase: "snapshotted" }), {}, "createHoldingLabel"],
	["issue_transfer_out", () => chainOf(), {}, "transferIssueToHolding"],
	["abort", () => chainOf({ movedOut: inHolding }), {}, "transferNode"],
	["issue_transfer_back", () => recreated({ movedOut: inHolding }), { originalNumber: 1 }, "transferNode"],
	["issue_rebuild", () => recreated({ movedOut: inHolding }), { original_number: 1, title: "t", body: "b" }, "createIssue"],
	[
		"comment_rebuild",
		() => recreated({ movedOut: landed("rebuilt"), rebuilt: { "1": "new-node" } }),
		{ issue_number: 1, comment: 5, body: "b" },
		"addComment"
	],
	["placeholder_create", () => recreated(), {}, "createIssue"],
	["placeholder_delete", () => recreated({ placeholders: ["ph-1"] }), { node: "ph-1" }, "deleteIssue"],
	["holding_delete", () => recreated({ movedOut: landed("rebuilt-pending") }), { node: "node-1" }, "issueArchive"],
	["relink", () => recreated({ movedOut: landed("transferred-back") }), { original: 1, field: "labels", value: ["bug"] }, "setLabels"],
	["secret_access", () => recreated({ phase: "walked", snapshot: withSecrets(["S"]) }), {}, "grantOrgSecretRepo"],
	["dispatch", () => recreated({ phase: "walked" }), { entry: "build.yml" }, "dispatchWorkflow"],
	["issue_edit", () => recreated({ phase: "walked", movedOut: landed("transferred-back") }), { issue: 1, body: "b" }, "setIssueBody"],
	["repo_create", () => recreated({ phase: "deleted", newId: null, create: { attempted: null, confirmed: null } }), {}, "repoCreate"]
];

const start = (action: string, chain: () => ChainRecord): Harness => {
	const h = harness(stateOf([chain()]));
	prime(h, action);
	if (action === "holding_labels") h.mocks.holdingLabels.mockImplementation(async () => []);
	return h;
};

describe("a refund after GitHub refused", () => {
	it.each(rows)("%s says the op is refunded", async (action, chain, args, method) => {
		const h = start(action, chain);
		refuse(h, method, false);
		expect(await run(h, action, args)).toMatch(/rate limit.*the op is refunded$/);
		expect(h.chain().sessions[0]!.remaining).toEqual(BUDGETS);
	});

	it.each(rows)("%s keeps GitHub's error when the state can't be saved", async (action, chain, args, method) => {
		const h = start(action, chain);
		refuse(h, method, true);
		expect(await run(h, action, args)).toMatch(/rate limit.*the refund could not be saved \(ENOSPC: full\), so the op stays counted/);
	});

	it.each(rows.filter(([a]) => ["issue_transfer_back", "issue_rebuild", "placeholder_create"].includes(a)))(
		"%s says that the claim was not released",
		async (action, chain, args, method) => {
			const h = start(action, chain);
			refuse(h, method, true);
			expect(await run(h, action, args)).toMatch(/the chain's claim was not released \(ENOSPC: full\)/);
			expect(h.chain().claim).not.toBeNull();
		}
	);

	it("settings_restore keeps GitHub's error when what it restored can't be saved", async () => {
		const labels = [
			{ name: "one", color: "ffffff" },
			{ name: "two", color: "ffffff" }
		];
		const h = harness(stateOf([recreated({ snapshot: snapshot({ kinds: { labels } }) })]));
		refuse(h, "createLabel", true, 1);
		expect(await run(h, "settings_restore", { kinds: ["labels"] })).toMatch(
			/the restore failed \(rate limit\).*so the op stays counted; what this call restored could not be recorded \(ENOSPC: full\)/
		);
	});

	it("secret_access keeps GitHub's error when the grants can't be saved", async () => {
		const h = harness(stateOf([recreated({ phase: "walked", snapshot: withSecrets(["S", "T"]) })]));
		refuse(h, "grantOrgSecretRepo", true, 1);
		const message = await run(h, "secret_access", {});
		expect(message).toMatch(/so the op stays counted; the re-grants so far could not be recorded \(ENOSPC: full\)/);
		expect(message).not.toMatch(/are recorded, and/);
	});

	it("repo_create on a taken name says that the refund couldn't be saved", async () => {
		const h = harness(stateOf([recreated({ phase: "deleted", newId: null, create: { attempted: null, confirmed: null } })]));
		h.mocks.identity.mockImplementation(async () => undefined as never);
		h.mocks.repoCreate.mockImplementation(async () => {
			fillDisk(h);
			throw Object.assign(new Error("name taken"), { status: 422 });
		});
		expect(await run(h, "repo_create", {})).toMatch(
			/retry repo_create; the create was refused \(the name exists\), and the refund could not be saved \(ENOSPC: full\)/
		);
	});

	it("nothing is called refunded when the session is no longer in the chain", async () => {
		const h = harness(stateOf([chainOf()]));
		h.mocks.readSnapshot.mockImplementation(async () => {
			const state = h.readState();
			const scrub = state.scrubs["scrub-1"]!;
			h.write({ ...state, scrubs: { "scrub-1": { ...scrub, chains: scrub.chains.map((c) => ({ ...c, sessions: [] })) } } });
			throw limited();
		});
		expect(await run(h, "settings_snapshot", {})).toMatch(/the op is not refunded: its session is no longer in the chain$/);
	});

	/** GitHub refuses `method` from the `after`th call on, once `first` has changed something under the call. */
	const refuseAfter = (h: Harness, method: string, after: number, first: () => void): void => {
		refuse(h, method, false, after);
		const mock = (h.mocks as unknown as Record<string, ReturnType<typeof vi.fn>>)[method]!;
		const refusing = mock.getMockImplementation() as (...args: unknown[]) => unknown;
		let calls = 0;
		mock.mockImplementation(async (...args: unknown[]) => {
			if (calls++ >= after) first();
			return refusing(...args);
		});
	};

	it("keeps GitHub's error for a claim when the state file can't be read", async () => {
		const h = harness(stateOf([recreated({ movedOut: inHolding })]));
		refuseAfter(h, "transferNode", 0, () => writeFileSync(h.statePath, "{"));
		expect(await run(h, "issue_transfer_back", { originalNumber: 1 })).toMatch(
			/rate limit.*the refund could not be saved \(the state file is unreadable\).*the chain's claim was not released \(the state file is unreadable\)/
		);
	});

	it("names the code of a read that failed just now, after GitHub's error", async () => {
		const h = harness(stateOf([recreated({ movedOut: inHolding })]));
		const busy = { ok: false as const, since: iso(T0), busy: "EIO" };
		refuseAfter(h, "transferNode", 0, () => void vi.spyOn(h.store, "read").mockReturnValue(busy));
		const why = "\\(its state file could not be read just now \\(EIO\\)\\)";
		expect(await run(h, "issue_transfer_back", { originalNumber: 1 })).toMatch(
			new RegExp(`rate limit.*the refund could not be saved ${why}.*the chain's claim was not released ${why}`)
		);
	});

	it("gives a gone state file's own words, after GitHub's error", async () => {
		const h = harness(stateOf([recreated({ movedOut: inHolding })]));
		const gone = { ok: false as const, since: iso(T0), gone: "there is no state file, but an earlier one is there" };
		refuseAfter(h, "transferNode", 0, () => void vi.spyOn(h.store, "read").mockReturnValue(gone));
		const why = "\\(there is no state file, but an earlier one is there\\)";
		expect(await run(h, "issue_transfer_back", { originalNumber: 1 })).toMatch(
			new RegExp(`rate limit.*the refund could not be saved ${why}.*the chain's claim was not released ${why}`)
		);
	});

	it("keeps GitHub's error for a partial save when the state file can't be read", async () => {
		const h = harness(stateOf([recreated({ phase: "walked", snapshot: withSecrets(["S", "T"]) })]));
		refuseAfter(h, "grantOrgSecretRepo", 1, () => writeFileSync(h.statePath, "{"));
		expect(await run(h, "secret_access", {})).toMatch(
			/rate limit.*the refund could not be saved \(the state file is unreadable\).*the re-grants so far could not be recorded \(the state file is unreadable\)/
		);
	});

	it("doesn't call a partial save unsaved when the session is gone", async () => {
		const h = harness(stateOf([recreated({ phase: "walked", snapshot: withSecrets(["S", "T"]) })]));
		refuseAfter(h, "grantOrgSecretRepo", 1, () => {
			const state = h.readState();
			const scrub = state.scrubs["scrub-1"]!;
			h.write({ ...state, scrubs: { "scrub-1": { ...scrub, chains: scrub.chains.map((c) => ({ ...c, sessions: [] })) } } });
		});
		expect(await run(h, "secret_access", {})).toMatch(
			/the re-grants so far are recorded, and the op is not refunded: its session is no longer in the chain$/
		);
		expect(h.chain().secretAccess?.done).toHaveLength(1);
	});
});
