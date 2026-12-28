/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-delete.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:39-08:00 (1796802579)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The delete and npm_ack path (design #291 §3b/§5/§6): the consuming reserves (phase
 * moved-out, the live id = the old id, the registry check), `repo_delete` (the §5 checks in
 * order with nothing spent before the code, `attempted`, the TOCTOU re-check, the DELETE,
 * `confirmed`, and the crash path: a 404 confirms, a 200 allows one retry with a fresh
 * reservation), the npm_ack consume, and a destruction set that grows between reserve and
 * consume.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { type ScrubState } from "../src/scrub/types.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { collectList } from "../src/core/verbs/scrub/rest.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { NO_SETTINGS } from "./helpers/scrub-saved-settings.mts";

const ROOT = join(process.cwd(), "tmp", "scrub-delete-tests");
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
	takenAt: iso(T0),
	format: 1,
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
		issueMarks: vi.fn(async () => ({ labels: [], milestone: null })),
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
			scrubToken: "tok-1"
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

describe("the consuming reserves", () => {
	it("a delete reserve records the reservation and the chain's npm-provenance state", async () => {
		const h = harness();
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
		const out = (await h.call({
			action: "reserve",
			kind: "delete",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1"
		})) as {
			summary: string[];
			detail: Record<string, unknown>;
		};
		expect(out.summary[0]).toMatch(/^SCRUB DELETE example-org\/repo \(id 11\) — reservation /);
		expect(out.detail).toMatchObject({ kind: "delete", npmProvenance: true });
		const state = h.readState();
		expect(state.reservation).toMatchObject({ kind: "delete", repoId: 11, npmProvenance: true });
		expect(state.scrubs!["scrub-1"]!.chains[0]!.npmProvenance).toBe(true);
	});

	it("an npm_ack reserve checks the registry: a package with provenance must be in the list", async () => {
		const h = harness();
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
		await expect(
			h.call({
				action: "reserve",
				kind: "npm_ack",
				owner: "example-org",
				repo: "repo",
				session: "sess-1",
				scrubToken: "tok-1",
				packages: ["other"]
			})
		).rejects.toThrow(/leaves out @example\/pkg/);
		await expect(
			h.call({
				action: "reserve",
				kind: "npm_ack",
				owner: "example-org",
				repo: "repo",
				session: "sess-1",
				scrubToken: "tok-1",
				packages: ["@example/pkg"]
			})
		).resolves.toBeTruthy();
	});

	it("the npm_ack packages argument is required, and both kinds refuse outside moved-out", async () => {
		const h = harness();
		await expect(
			h.call({
				action: "reserve",
				kind: "npm_ack",
				owner: "example-org",
				repo: "repo",
				session: "sess-1",
				scrubToken: "tok-1",
				packages: []
			})
		).rejects.toThrow(/needs "packages"/);
		const h2 = harness(chainFixture({ phase: "snapshotted" }));
		await expect(
			h2.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/runs in the moved-out phase/);
		const h3 = harness(chainFixture({ phase: "snapshotted" }));
		await expect(
			h3.call({
				action: "reserve",
				kind: "npm_ack",
				owner: "example-org",
				repo: "repo",
				session: "sess-1",
				scrubToken: "tok-1",
				packages: ["p"]
			})
		).rejects.toThrow(/runs in the moved-out phase/);
	});

	it("the live id must be the chain's old id (H6: a delete naming the recreated repo is refused)", async () => {
		const h = harness();
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/is id 99, not the chain's old id 11/);
	});

	it("the reserve's crash path: a delete recorded as attempted whose repo is gone confirms it", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined); // the crash read: the repo is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]); // the old id is absent from the owner list (round-DC)
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the crash recovery confirmed it.*repo_create/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("deleted");
		expect(chain.delete.confirmed).not.toBeNull();
	});

	it("two walks of the owner list that disagree stay unconfirmed (round-12 item 4)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		// The org list is ordered by creation date: a repo deleted between two page reads
		// can slide across a page boundary, so ONE walk reading absent is not proof —
		// "absent" needs two complete walks whose id sets match. Here the second walk has
		// an extra repo, so the walks disagree: the crash read refuses unconfirmed, and a
		// one-walk mutant would confirm a repo that still exists.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		let walk = 0;
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			walk++;
			return walk === 1
				? [{ id: 42, fullName: "example-org/other" }]
				: [
						{ id: 42, fullName: "example-org/other" },
						{ id: 43, fullName: "example-org/newer" }
					];
		});
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/could not be shown complete.*check the original wasn't transferred/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("same-length walks with different ids stay unconfirmed (round-13 item 7)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		// A repo slid out of the list between the pages of the FIRST walk: the two walks
		// have the same length but different id sets — the old id can slide across a page
		// boundary, so equal lengths are not proof. A length-only compare (m07) would
		// confirm here.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		let walk = 0;
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			walk++;
			return walk === 1
				? [
						{ id: 42, fullName: "example-org/one" },
						{ id: 43, fullName: "example-org/two" }
					]
				: [
						{ id: 42, fullName: "example-org/one" },
						{ id: 44, fullName: "example-org/replacement" }
					];
		});
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/could not be shown complete.*check the original wasn't transferred/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("the consume's crash read uses the recorded owner type, not the login comparison (round-14 item 3)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null }, oldName: "other-user/repo", ownerType: "User" }));
		// Same as the reserve-site variant, but at the consume's crash read: a mutant
		// dropping the recorded type here (or at the consume alone) breaks this. The mock
		// is installed before the reserve: the reserve's one identity read sees the repo
		// (the design's one retry), the consume's §5 read does too, the crash read doesn't.
		let seq = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			seq++;
			return seq <= 2 ? { id: 11, fullName: "other-user/repo" } : undefined;
		});
		const args = await h.reserveConsuming("delete", { owner: "other-user", repo: "repo" });
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "other-user/renamed-repo" }]);
		// The reserve doesn't count the retry, only a sent delete does, so the consume's
		// crash read still offers it.
		await expect(h.call(args)).rejects.toThrow(
			/the owner's repo list still shows the old id.*reserve again under `other-user\/renamed-repo`/
		);
		expect(h.github.ownerRepoList).toHaveBeenCalledWith("other-user", false); // the user route
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("the crash read uses the recorded owner type, not the login comparison (round-13 item 6)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null }, oldName: "other-user/repo", ownerType: "User" }));
		// The repo is user-owned but its login differs from the token's user: the login
		// comparison would send the list read to the org route. The recorded type says
		// User, so the user route runs — m11 (ignoring the recorded type) and m12 (the
		// crash sites passing undefined) both break this.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "other-user/renamed-repo" }]);
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "other-user", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the owner's repo list still shows the old id.*reserve again under `other-user\/renamed-repo`/);
		expect(h.github.ownerRepoList).toHaveBeenCalledWith("other-user", false); // the user route
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("a later page failing reads as unconfirmed through the real walk (round-13 item 5a)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		// The walk goes through the REAL collectList (not a mocked ownerRepoList): the
		// first page carries 100 repos without the old id, the second page fails. The list
		// cannot be shown complete — the crash read refuses unconfirmed. A collectList
		// that swallowed the error would hand both walks the same partial rows, read
		// "absent", and confirm a repo that still exists.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		const page = Array.from({ length: 100 }, (_, i) => ({ id: 1000 + i, full_name: `example-org/repo-${i}` }));
		const stub = {
			request: async (_route: string, params: Record<string, unknown>) => {
				if (Number(params.page) === 1) return { data: page };
				throw Object.assign(new Error("rate limited"), { status: 429 });
			}
		};
		(h.github.ownerRepoList as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (owner: string) =>
			collectList(stub as never, "GET /orgs/{org}/repos", { org: owner, type: "all" } as never, undefined)
		);
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/could not be shown complete.*check the original wasn't transferred/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("a spent retry changes the crash read's advice to root (round-14 item 3)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null, retries: 1 } }));
		// With delete.retries already 1, a fresh per-step reserve refuses at the one-retry
		// gate — the advice must say so and name root, not "reserve again under <name>".
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "example-org/renamed-repo" }]);
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(
			// The advice names the repo the LIST shows — under its CURRENT name (the old name
			// already 404s) — and the retire command is runnable as-is.
			/the retry is already spent.*remove the repo at `example-org\/renamed-repo` by hand.*sudo gh-broker scrub retire example-org\/repo/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("the crash-path retry's exemption covers exactly its own attempted value (item 5)", async () => {
		// The chain carries a crash record (attempted, unconfirmed); the crash path finds
		// the repo still ours (200, same id) and retries. A DIFFERENT attempted value lands
		// between the crash path's identity read and the section (the authorizeOnce mock
		// writes it): the retry's exemption must not cover a second record — the old
		// `!crashRetry` condition let it through.
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null, retries: 0 } }));
		(h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mockImplementation(() => {
			const state = h.readState();
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...state.scrubs!["scrub-1"]!,
						chains: state.scrubs!["scrub-1"]!.chains.map((c) => ({
							...c,
							delete: { attempted: iso(T0 + 5_000), confirmed: c.delete.confirmed, retries: c.delete.retries }
						}))
					}
				}
			});
			return { otp: "single-use" as const };
		});
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		const reservationId = h.readState().reservation!.id;
		await expect(h.call({ action: "repo_delete", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/already attempted — the attempted write refuses a second record/
		);
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
	});

	it("an attempted record landing mid-spend is caught inside the spend section (round 3)", async () => {
		// The fresh (non-crash) path: the pre-read chain has no attempted record, so the
		// crash path is skipped — and a concurrent writer lands one during the consume's
		// check (2). The section's own re-check refuses before any DELETE.
		const h = harness(chainFixture());
		let identityCalls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			identityCalls++;
			if (identityCalls < 2) return { id: 11, fullName: "example-org/repo" };
			const state = h.readState();
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...state.scrubs!["scrub-1"]!,
						chains: state.scrubs!["scrub-1"]!.chains.map((c) => ({
							...c,
							delete: { attempted: iso(T0), confirmed: c.delete.confirmed, retries: c.delete.retries }
						}))
					}
				}
			});
			return { id: 11, fullName: "example-org/repo" };
		});
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		const reservationId = h.readState().reservation!.id;
		await expect(h.call({ action: "repo_delete", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/already attempted — the attempted write refuses a second record/
		);
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // nothing confirmed
	});

	it("a halt landing mid-spend is caught inside the spend section (should-fix 2)", async () => {
		// The halt check before the code reads the pre-read chain; a halt written by the
		// identity mock (what a concurrent halting action does) lands after it — the
		// section's own re-check catches it and voids with nothing spent.
		const h = harness(chainFixture());
		// The reserve's identity reads see the plain repo; the CONSUME's check (2) is the
		// second read onward — that is when the halt lands (mid-spend for the consume).
		let identityCalls = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			identityCalls++;
			if (identityCalls < 2) return { id: 11, fullName: "example-org/repo" };
			const state = h.readState();
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...state.scrubs!["scrub-1"]!,
						chains: state.scrubs!["scrub-1"]!.chains.map((c) => ({
							...c,
							halt: { at: iso(T0), reason: "a foreign issue", kind: "foreign" as const }
						}))
					}
				}
			});
			return { id: 11, fullName: "example-org/repo" };
		});
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		const reservationId = h.readState().reservation!.id;
		const gateCalls = (h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length;
		await expect(h.call({ action: "repo_delete", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/the chain is halted: a foreign issue — nothing was spent/
		);
		// The halt landed during the consume's check (2). The section reads the chain again
		// before the code is checked, so the reservation is voided and no code is used.
		expect((h.gate.authorizeOnce as ReturnType<typeof vi.fn>).mock.calls.length).toBe(gateCalls);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.attempted).toBeNull(); // the section refused before the attempted write
		expect(chain.delete.confirmed).toBeNull();
	});

	it("a fork swap fails the per-step consume, not only the approve (§9)", async () => {
		// The reserve rendered one fork; the consume re-reads one fork under a DIFFERENT
		// id — the count is unchanged, the identity is new: growth.
		const h = harness(chainFixture());
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		// The reserve reads the OLD fork set; the consume re-reads the SWAPPED one.
		(h.github.destructionSet as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce(READ_SET({ forks: 1, identities: { forks: ["100"] } }))
			.mockResolvedValue(READ_SET({ forks: 1, identities: { forks: ["999"] } }));
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		const reservationId = h.readState().reservation!.id;
		await expect(h.call({ action: "repo_delete", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/the destruction set grew since the reserve/
		);
	});

	it("a crashed delete confirms even when an attestation landed after the reserve (item 10)", async () => {
		// The record is attempted (the crash path) and the LIVE provenance read says
		// attested — the retry's live re-read runs and passes, because the ack covers
		// pkg-late; the confirm branch (the repo gone) is the only one that skips it.
		const h = harness(
			chainFixture({
				delete: { attempted: iso(T0), confirmed: null, retries: 0 },
				npmAck: { acknowledgedAt: iso(T0), packages: ["pkg-late"] }
			})
		);
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["pkg-late"] });
		// The crash left the record attempted with the ORIGINAL reservation still pending:
		// the agent spends that code. The repo is still there at check (2) (the broker died
		// between the DELETE and the confirm — the repo was re-listed), and the DELETE then
		// 404s: the confirm path runs. The retry's live provenance re-read runs and
		// passes — the ack covers pkg-late (item 10).
		// The identity reads see the repo until the DELETE fires; the follow-up read (after
		// the 404) finds it gone — the repo was deleted mid-call.
		let deleteFired = false;
		const notFound = Object.assign(new Error("404 Not Found"), { status: 404 });
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			deleteFired = true;
			throw notFound;
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () =>
			deleteFired ? undefined : { id: 11, fullName: "example-org/repo" }
		);
		// The owner list stops showing the repo once the DELETE fired (the confirm needs
		// the old id absent from a complete list).
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockImplementation(async () =>
			deleteFired ? [] : [{ id: 11, fullName: "example-org/repo" }]
		);
		h.store.write({
			...h.readState(),
			reservation: {
				id: "res-crash-1",
				kind: "delete",
				owner: "example-org",
				repo: "repo",
				repoId: 11,
				agent: "repo",
				connectionId: "c1a2b3c4d5e6f7a8",
				session: "sess-1",
				tokenHash: hashToken("tok-1"),
				createdAt: iso(T0),
				expiresAt: iso(T0 + 900_000),
				issueCount: 0,
				npmProvenance: false,
				destructionSet: READ_SET()
			}
		});
		await h.call({ action: "repo_delete", reservationId: "res-crash-1", otp: "123456", session: "sess-1", scrubToken: "tok-1" });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).not.toBeNull(); // the crash recovery confirmed
	});

	it("the one retry refuses an unacked post-ack attestation before the DELETE (round-2 item 1)", async () => {
		// The record is attempted and the repo is STILL THERE (the one retry): the retry
		// deletes, so the live provenance re-read applies to it — an attested package the
		// ack does not cover refuses before the code is spent.
		const h = harness(
			chainFixture({
				delete: { attempted: iso(T0), confirmed: null, retries: 0 },
				npmAck: { acknowledgedAt: iso(T0), packages: ["pkg-a"] }
			})
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "example-org/repo" }]);
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["pkg-a", "pkg-late"] });
		h.store.write({
			...h.readState(),
			reservation: {
				id: "res-retry-1",
				kind: "delete",
				owner: "example-org",
				repo: "repo",
				repoId: 11,
				agent: "repo",
				connectionId: "c1a2b3c4d5e6f7a8",
				session: "sess-1",
				tokenHash: hashToken("tok-1"),
				createdAt: iso(T0),
				expiresAt: iso(T0 + 900_000),
				issueCount: 0,
				npmProvenance: false,
				destructionSet: READ_SET()
			}
		});
		await expect(
			h.call({ action: "repo_delete", reservationId: "res-retry-1", otp: "123456", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/does not cover pkg-late — packages attested after the ack need a new one/);
		expect(h.github.repoDelete as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
	});

	it("an abort keeps the retry counter — the one-retry allowance is not re-armed (SF7)", async () => {
		// The chain carries a spent retry; the abort clears the attempted record (the crash
		// recovery's clearAttempted) — the counter survives the clear.
		const h = harness(
			chainFixture({
				delete: { attempted: iso(T0), confirmed: null, retries: 1 },
				sessions: [
					{
						openedAt: iso(T0),
						expiresAt: iso(T0 + 4_965_000),
						declared: { transfersOut: 5, abortTransfers: 5 },
						remaining: { transfersOut: 2, abortTransfers: 5 },
						globalShare: 500
					}
				]
			})
		);
		// The repo is STILL THERE with zero issues: the abort's crash path puts the record
		// back to moved-out and clears the attempted record (round-3 item 4) — with the
		// counter carried (SF7).
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo", private: true });
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "example-org/repo" }]);
		await h.call({ action: "abort", scrubToken: "tok-1" });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.attempted).toBeNull(); // the record cleared
		expect(chain.delete.retries).toBe(1); // the counter carried through the abort
	});

	it("a malformed recorded name fails closed at the abort's crash read — it refuses, never confirms (round-16 item 2)", async () => {
		const h = harness(
			chainFixture({
				oldName: "malformed",
				delete: { attempted: iso(T0), confirmed: null },
				phase: "moved-out"
			})
		);
		// The recorded name has no owner/repo shape: walking its "owner" would read a
		// wrong list and could confirm the delete (the list here reads absent, so a
		// broker that skips the shape check would CONFIRM). The read refuses instead.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name 404s
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]); // both walks read absent
		await expect(h.call({ action: "abort", scrubToken: "tok-1" })).rejects.toThrow(
			/the chain's recorded name is not owner\/repo \(malformed\)/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("a spent retry with an empty full_name row renders the repoRef fallback (the parent's round-17 acceptance)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null, retries: 1 } }));
		// The fallback is REACHABLE: a list row that hits by id but carries an empty
		// full_name leaves currentFullName falsy — the advice then renders the repoRef
		// (the id plus the owner) so the remove command still names its object.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "" }]);
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(
			/the retry is already spent.*remove the repo with id 11 under example-org by hand.*sudo gh-broker scrub retire example-org\/repo/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("a consume's failed delete keeps the retry counter — a third reserve is refused (BR review item 3)", async () => {
		// The crash path's one retry: sending the second delete bumps retries to 1, not the
		// reserve; the consume's delete then FAILS (the repo is still there), and the
		// record stays attempted with the counter carried. A third reserve hits the
		// one-retry gate — root's recovery, never a second self-serve retry.
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null, retries: 0 } }));
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		// Reserve 1: the one retry (the repo is still there) — nothing is counted yet.
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" });
		const r1 = h.readState();
		const chain1 = r1.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain1.delete.retries).toBe(0);
		const reservationId = r1.reservation!.id;
		// The consume's delete FAILS: the repo is still there after the DELETE.
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("500 boom"));
		await expect(h.call({ action: "repo_delete", reservationId, otp: "123456", session: "sess-1", scrubToken: "tok-1" })).rejects.toThrow(
			/the delete failed \(500 boom\) — the repo is still there/
		);
		const chain2 = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain2.delete.attempted).not.toBeNull();
		expect(chain2.delete.confirmed).toBeNull();
		expect(chain2.delete.retries).toBe(1); // the counter survived the consume's writes
		// Reserve 3: the one-retry gate refuses. The failed consume voided its reservation,
		// so the cooldown has to pass first.
		h.clock.t += 150_000;
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the delete was already retried once with the repo still there/);
	});

	it("the reserve's coverage proof refuses a malformed recorded name (round-17 must-fix 2)", async () => {
		const h = harness(chainFixture({ oldName: "malformed", delete: { attempted: null, confirmed: null } }));
		// The reserve's pre-delete coverage proof reads the chain's recorded name — a
		// name without the owner/repo shape is refused before any list walk. (At this
		// site a wrong-owner walk reads absent and the proof REFUSES, so it could not
		// confirm a delete; the check is defence in depth.)
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the chain's recorded name is not owner\/repo \(malformed\)/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("a spent retry with an incomplete list keeps the retry advice (round-15 item 2)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null, retries: 1 } }));
		// Round-15 item 2: the root wording fires only when the list is complete AND still
		// shows the old id (a fresh reserve under the current name would hit the spent-retry
		// refusal). When the list could not be shown complete, a fresh reserve under the OLD
		// name still works — the name 404s, so it goes back to the crash read's list check —
		// and the advice stays the round-13 retry advice.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("boom")); // the list failed
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/could not be shown complete.*a fresh delete reserve, whose crash read re-checks/);
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.not.toThrow(/the retry is already spent/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
	});

	it("the renamed-and-squatted recovery: the name 404s while the old id is still in the owner list — the record stays attempted (round-DC)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		// The original was renamed and a squatter took the old name; the squatter was
		// removed, so the NAME 404s — but the old id is STILL in the owner's complete
		// repo list (the original lives under its new name). The name is not proof: the
		// record stays attempted, unconfirmed.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		// The owner list still shows the old id — under the original's CURRENT name.
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "example-org/renamed-repo" }]);
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the owner's repo list still shows the old id.*reserve again under `example-org\/renamed-repo`/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
		expect(chain.phase).toBe("moved-out");
	});

	it("the consume's crash read: the name 404s while the old id is still listed — not confirmed (round-12 item 2)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		const args = await h.reserveConsuming("delete");
		// The original was renamed and the squatter removed: the NAME 404s, but the old id
		// is STILL in the owner's complete repo list (the original lives renamed). The
		// consume's crash read must not confirm — the record stays attempted.
		let seq = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			seq++;
			return seq <= 1 ? { id: 11, fullName: "example-org/repo" } : undefined; // the §5 read sees the repo; the crash read finds the name gone
		});
		// The owner list still shows the old id, under the original's current name. The
		// reserve doesn't count the retry, only a sent delete does, so the consume's
		// crash read still offers it.
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 11, fullName: "example-org/renamed-repo" }]);
		await expect(h.call(args)).rejects.toThrow(
			/the owner's repo list still shows the old id.*reserve again under `example-org\/renamed-repo`/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("a failed page of the owner list gives unconfirmed, never confirmed (round-DC)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		// Any failed page, rate limit or list that can't be shown complete is
		// "unconfirmed, retry" — never a confirmed delete.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockRejectedValue(Object.assign(new Error("rate limited"), { status: 429 }));
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/could not be shown complete.*check the original wasn't transferred/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull();
	});

	it("a squatter at the old name does NOT confirm the delete (round-4 M-E): the record stays attempted", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		// The old repo may have been renamed and someone took the name: a different id at
		// the recorded name is not a settled delete — the crash read refuses and the record
		// stays attempted for root to resolve.
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(
			/a different repo \(id 99\) sits at example-org\/repo — the delete's outcome is not settled.*Remove the repo at the name, or retire the chain/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.attempted).not.toBeNull();
		expect(chain.delete.confirmed).toBeNull();
		expect(chain.phase).toBe("moved-out");
	});

	it("the reserve's crash path allows one retry while the repo is still there", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		// The ID lookup still resolves (a 200): the retry reserve runs.
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).resolves.toBeTruthy();
	});

	it("a delete reserve is refused while a transfer record is unresolved", async () => {
		const h = harness(
			chainFixture({ movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" } } })
		);
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/transfer record\(s\) are still unresolved.*adopt them before the delete/);
		expect(h.readState().reservation).toBeNull(); // nothing was reserved
	});

	it("a delete reserve is refused while issues remain", async () => {
		const h = harness();
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 2, lowest: 4 });
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the repo still has 2 issue\(s\)/);
		expect(h.readState().reservation).toBeNull();
	});

	it("the one-retry gate: a reserve that never sent a delete doesn't use up the retry", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).resolves.toBeTruthy();
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.retries ?? 0).toBe(0); // nothing was sent
		// Cancel to free the slot (it stays held until the original expiry plus the cooldown).
		const { id } = h.readState().reservation!;
		await h.call({ action: "cancel", reservationId: id, scrubToken: "tok-1" });
		h.clock.t = T0 + 30_000 + 900_000 + 120_000 + 1;
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).resolves.toBeTruthy();
	});

	it("a finished chain does not block a consuming reserve for the second cycle's chain", async () => {
		const h = harness([
			chainFixture({
				phase: "finished",
				newId: 42,
				delete: { attempted: iso(T0), confirmed: iso(T0) },
				create: { attempted: iso(T0), confirmed: iso(T0) }
			}),
			chainFixture({ oldId: 42 }) // the second cycle's chain: same name, the recreated repo's id
		]);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: "example-org/repo" });
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).resolves.toBeTruthy();
		expect(h.readState().reservation).toMatchObject({ kind: "delete", repoId: 42 });
	});
});

describe("repo_delete", () => {
	it("consumes the code, records attempted, re-checks, deletes, and confirms", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		const out = (await h.call(args)) as { deleted: string; phase: string };
		expect(out).toEqual({ deleted: "example-org/repo", repoId: 11, phase: "deleted" });
		// The code: spent through the gate with notBefore = the reservation's createdAt.
		const createdAt = h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.confirmed;
		expect(createdAt).not.toBeNull();
		expect(h.gate.authorizeOnce).toHaveBeenCalledWith("repo_delete", "123456", "repo", expect.any(Number));
		// The TOCTOU reads ran (the id, the issue count, maxNumber).
		expect(h.github.allIssues).toHaveBeenCalledTimes(3); // the reserve's count, the check and the TOCTOU
		expect(h.github.maxIssueNumber).toHaveBeenCalled();
		expect(h.github.repoDelete).toHaveBeenCalledWith("example-org/repo");
		const state = h.readState();
		expect(state.reservation).toBeNull(); // consumed
		expect(state.cooldownUntilMs).toBeGreaterThan(T0);
		const chain = state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("deleted");
		expect(chain.delete.attempted).not.toBeNull();
		expect(chain.delete.confirmed).not.toBeNull();
		// The marker: written for the phase change, with the sha read at the write.
		const [content] = (h.github.writeHoldingMarker as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
		expect(content).toMatchObject({ chains: [{ repo: "example-org/repo", phase: "deleted" }] });
	});

	it("the §5 checks run in order and nothing is spent before the code", async () => {
		// Check 2: the live id is not the reserved id.
		const h0 = harness();
		const a0 = await h0.reserveConsuming("delete");
		(h0.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(h0.call(a0)).rejects.toThrow(/the live repo is id 99, not the reserved id 11/);
		expect(h0.gate.authorizeOnce).not.toHaveBeenCalled();
		// Check 3: the issue count (closed issues count too).
		const h = harness(chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } }));
		const args = await h.reserveConsuming("delete");
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ count: 3, lowest: 4 }); // the consume's first count read
		await expect(h.call(args)).rejects.toThrow(/still has at least 3 issue/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		// Check 4: the destruction set grew.
		const h2 = harness();
		const args2 = await h2.reserveConsuming("delete");
		(h2.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ forks: 3 }));
		await expect(h2.call(args2)).rejects.toThrow(/destruction set grew since the reserve/);
		expect(h2.gate.authorizeOnce).not.toHaveBeenCalled();
		// Check 5: a provenance repo without a recorded ack.
		const h3 = harness();
		(h3.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
		const args3 = await h3.reserveConsuming("delete");
		await expect(h3.call(args3)).rejects.toThrow(/npm provenance and no recorded npm_ack/);
		expect(h3.gate.authorizeOnce).not.toHaveBeenCalled();
	});

	it("a right-token refusal voids the reservation", async () => {
		const h = harness(chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } }));
		const args = await h.reserveConsuming("delete");
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ count: 3, lowest: 4 }); // the consume's count check
		await expect(h.call(args)).rejects.toThrow(/still has at least 3 issue/);
		expect(h.readState().reservation).toBeNull();
		expect(h.readState().cooldownUntilMs).toBeGreaterThan(T0);
	});

	it("a grown destruction set refuses and voids", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ forks: 3 }));
		await expect(h.call(args)).rejects.toThrow(/destruction set grew since the reserve/);
		expect(h.readState().reservation).toBeNull();
	});

	it("a provenance repo without a recorded ack refuses", async () => {
		const h = harness();
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
		const args = await h.reserveConsuming("delete");
		await expect(h.call(args)).rejects.toThrow(/npm provenance and no recorded npm_ack/);
	});

	it("the post-DELETE follow-up confirms only after the old id leaves the owner list (round-DC)", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		(h.github.identity as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" });
		// The listing can lag just after a delete: the FIRST owner-list read after the
		// DELETE still shows the old id — the follow-up refuses with the record attempted
		// — and the recovery (a fresh delete reserve, whose crash read re-checks) confirms
		// once the lag passes.
		// The walks always run in pairs (round-15 item 1): both of the follow-up's walks
		// must see the lag list, so the walks agree and the list reads complete — the
		// pinned wording below is the "still shows the old id" one.
		let lag = 2;
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockImplementation(async () =>
			lag-- > 0
				? [
						{ id: 11, fullName: "example-org/repo" },
						{ id: 42, fullName: "example-org/repo" }
					]
				: []
		);
		await expect(h.call(args)).rejects.toThrow(
			// Round-14 item 2: the id hit here is the JUST-DELETED repo, so the follow-up
			// keeps round 12's wording — never "reserve again under <name> — the design's
			// one retry", which would suggest the original still exists.
			/the delete landed, but the delete's outcome is not settled: the owner's repo list still shows the old id — the record stays attempted, unconfirmed; the recovery is a fresh delete reserve, whose crash read re-checks/
		);
		let chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
		// The recovery: a fresh delete reserve. Its coverage check is skipped (the chain
		// has an attempted delete — the crash path) and its crash read confirms: the list
		// no longer shows the old id.
		h.clock.t += 120_000 + 1; // the void's cooldown passes
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is gone
		await expect(
			h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the crash recovery confirmed it.*check the original wasn't transferred/);
		chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).not.toBeNull();
		expect(chain.phase).toBe("deleted");
	});

	it("a failed GET /user in the follow-up is incomplete and voids the spent reservation (round-12 item 6)", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
		(h.github.identity as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" });
		// GET /user sits INSIDE the owner-list check now (item 6): its failure is
		// "incomplete" — the follow-up refuses with the record attempted and voids the
		// spent reservation, instead of throwing a raw error past the void.
		(h.github.authenticatedLogin as ReturnType<typeof vi.fn>).mockRejectedValue(Object.assign(new Error("rate limited"), { status: 429 }));
		await expect(h.call(args)).rejects.toThrow(/could not be shown complete/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.confirmed).toBeNull(); // the record stays attempted
		expect(h.readState().reservation).toBeNull(); // the spent reservation voided
	});

	it("the follow-up's short wait happens before its second list read (round-12 item 10)", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
		(h.github.identity as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" });
		// The sleep the follow-up takes must be observable before the second list read —
		// removing it (confirming immediately after the DELETE) must fail this test.
		let sleepsAtList = -1;
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			sleepsAtList = (h.sleep as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
			return [{ id: 42, fullName: "example-org/other" }]; // absent for the old id
		});
		await expect(h.call(args)).resolves.toBeTruthy();
		expect(sleepsAtList).toBeGreaterThanOrEqual(1); // a wait ran BEFORE the list read
		expect((h.sleep as unknown as ReturnType<typeof vi.fn>).mock.calls).toContainEqual([2_000]); // and it was the 2s one
	});

	it("a 404 on the DELETE is not confirmation on its own: the record confirms by the id", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("Not Found"), { status: 404 }));
		h.markDeleted(); // a 404 on DELETE means the repo is gone: the owner list no longer shows it (round-DC)
		// The pre-DELETE resolve sees the repo; the follow-up read finds it gone → confirmed.
		// The consume's reads (the reserve ran under the default mock): the §5 check sees
		// the repo, the TOCTOU re-check sees it, the DELETE's destination resolve sees it
		// again, and the follow-up read finds it gone → confirmed.
		(h.github.identity as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce(undefined);
		await expect(h.call(args)).resolves.toBeTruthy();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("deleted");
		expect(chain.delete.confirmed).not.toBeNull();
		// The DELETE was addressed by the id-resolved name, resolved from the old id.
		expect(h.github.repoDelete).toHaveBeenCalledWith("example-org/repo");
	});

	it("the consume's crash check refuses a different id at the name too (round-5 X1)", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		const args = await h.reserveConsuming("delete"); // the reserve's crash check sees the repo (the retry runs)
		// The consume's reads (the reserve ran under the default mock): the §5 check sees
		// the repo, and the crash check finds a DIFFERENT id at the recorded name — the
		// delete's outcome is not settled, the record stays attempted.
		(h.github.identity as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 99, fullName: "example-org/repo" });
		await expect(h.call(args)).rejects.toThrow(
			/a different repo \(id 99\) sits at example-org\/repo — the delete's outcome is not settled.*Remove the repo at the name, or retire the chain/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.attempted).not.toBeNull();
		expect(chain.delete.confirmed).toBeNull();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("a different id at the name after a failed DELETE never confirms it (round-4 M-E)", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 502 }));
		// The consume's reads (the reserve ran under the default mock): the §5 check, the
		// TOCTOU and the destination all see the repo; the follow-up read — the old repo
		// renamed, the name taken — sees a DIFFERENT id: the outcome is not settled.
		(h.github.identity as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 99, fullName: "example-org/repo" });
		await expect(h.call(args)).rejects.toThrow(
			/a different repo \(id 99\) sits at example-org\/repo — the delete's outcome is not settled.*Remove the repo at the name, or retire the chain/
		);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.delete.attempted).not.toBeNull(); // the record stays attempted
		expect(chain.delete.confirmed).toBeNull();
	});

	it("a failed delete with the repo still there refuses and voids — whatever the error was", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
		// The follow-up read: the repo is still there → nothing was written.
		await expect(h.call(args)).rejects.toThrow(/the delete failed \(boom\).*still there/);
		expect(h.readState().reservation).toBeNull();
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("moved-out");
		expect(chain.delete.attempted).not.toBeNull();
		expect(chain.delete.confirmed).toBeNull();
	});

	it("the delete's final write re-checks the phase under the mutex — a chain no longer in moved-out does not confirm", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			// While the DELETE ran, a race moved the chain out of moved-out (e.g. a recovery
			// put it back to open). An unfinished chain is still found — the phase check trips.
			h.markDeleted(); // the DELETE ran: the owner list no longer shows the repo (round-DC)
			const state = h.readState();
			state.scrubs!["scrub-1"]!.chains[0]!.phase = "open";
			writeScrubFile(h.statePath, state, OWNER);
			h.store.read();
		});
		await expect(h.call(args)).rejects.toThrow(/not in the moved-out phase anymore.*does not confirm/);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("open"); // the record did not confirm
	});

	it("repo_delete refuses an unresolved transfer record before the code is spent", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		// The record goes pending after the reserve (a late-issue transfer lost its response).
		const state = h.readState();
		state.scrubs!["scrub-1"]!.chains[0]!.movedOut = {
			"pending:node-9": { originalNumber: 9, resolution: "in-holding", createdAt: "2026-11-01T10:00:00Z" }
		};
		writeScrubFile(h.statePath, state, OWNER);
		h.store.read();
		await expect(h.call(args)).rejects.toThrow(/transfer record\(s\) are still unresolved.*adopt them before the delete/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled(); // the code is unspent
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("the TOCTOU re-check refuses a grown issue count, a grown maxNumber or a changed id", async () => {
		const h = harness();
		const args = await h.reserveConsuming("delete");
		// The reserve already consumed the default mock; the §5 check and the TOCTOU follow.
		(h.github.allIssues as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ count: 0, lowest: undefined }) // the §5 check
			.mockResolvedValueOnce({ count: 2, lowest: 4 }); // the TOCTOU re-check
		await expect(h.call(args)).rejects.toThrow(/TOCTOU re-check refuses the delete/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();

		const h2 = harness();
		const args2 = await h2.reserveConsuming("delete");
		(h2.github.maxIssueNumber as ReturnType<typeof vi.fn>).mockResolvedValue(50);
		await expect(h2.call(args2)).rejects.toThrow(/highest number grew to 50/);

		const h3 = harness();
		const args3 = await h3.reserveConsuming("delete");
		// The consume's identity reads: the §5 check sees the repo, the TOCTOU id differs.
		(h3.github.identity as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" })
			.mockResolvedValueOnce({ id: 99, fullName: "example-org/repo" });
		await expect(h3.call(args3)).rejects.toThrow(/not the reserved id 11 anymore/);
	});

	it("the consume's crash path: an attempted delete whose GET now 404s confirms without deleting", async () => {
		const h = harness(chainFixture({ delete: { attempted: iso(T0), confirmed: null } }));
		const args = await h.reserveConsuming("delete"); // a 200: the retry reserve runs
		// The consume's reads (the reserve ran under the default mock): the §5 check sees
		// the repo, and the crash check finds it gone → the crash recovery confirms, no
		// delete. The reads go by the recorded name with the id compared.
		let seq = 0;
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			seq++;
			return seq <= 1 ? { id: 11, fullName: "example-org/repo" } : undefined;
		});
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue([]); // the old id is absent from the owner list (round-DC)
		await expect(h.call(args)).rejects.toThrow(/the crash recovery confirmed it/);

		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("deleted");
		expect(chain.delete.confirmed).not.toBeNull();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled(); // the crash path refuses BEFORE the code
	});
});

describe("npm_ack", () => {
	it("records the ack on the chain, echoing the reservation's packages", async () => {
		const h = harness();
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
		const args = await h.reserveConsuming("npm_ack", { packages: ["@example/pkg"] });
		const out = (await h.call(args)) as { acknowledged: string; packages: string[]; phase: string };
		expect(out).toEqual({ acknowledged: "example-org/repo", packages: ["@example/pkg"], phase: "moved-out" });
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.npmAck).toEqual({ acknowledgedAt: expect.any(String), packages: ["@example/pkg"] });
		expect(h.readState().reservation).toBeNull();
		// With the ack recorded, the delete reserve is no longer refused for it — past the
		// consume's cooldown first.
		h.clock.t = T0 + 30_000 + 120_000 + 1;
		const deleteArgs = await h.reserveConsuming("delete");
		await expect(h.call(deleteArgs)).resolves.toBeTruthy();
	});

	it("an npm_ack consume refuses a walk-capped destruction read before the code, and leaves the reservation", async () => {
		const h = harness();
		const args = await h.reserveConsuming("npm_ack", { packages: ["p"] });
		// The live re-read capped: pullRequests is unknown — "not grown" cannot be proven,
		// so the code is not spent. The reservation stays: nothing is known to have changed.
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ pullRequests: null }));
		await expect(h.call(args)).rejects.toThrow(/the destruction read hit the walk cap — pullRequests is unknown/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled(); // the cap check runs before the code
		expect(h.readState().reservation).toMatchObject({ id: args.reservationId });
	});

	it("an npm_ack consume refuses a grown destruction set before the code, and voids", async () => {
		const h = harness();
		const args = await h.reserveConsuming("npm_ack", { packages: ["p"] });
		(h.github.destructionSet as ReturnType<typeof vi.fn>).mockResolvedValue(READ_SET({ forks: 3 }));
		await expect(h.call(args)).rejects.toThrow(/destruction set grew since the reserve/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled(); // the growth check runs before the code
		expect(h.readState().reservation).toBeNull();
	});

	it("refuses an ack outside the moved-out phase, a second ack, and a wrong kind", async () => {
		const h = harness(chainFixture({ phase: "snapshotted" }));
		await expect(
			h.call({
				action: "reserve",
				kind: "npm_ack",
				owner: "example-org",
				repo: "repo",
				session: "sess-1",
				scrubToken: "tok-1",
				packages: ["p"]
			})
		).rejects.toThrow(/runs in the moved-out phase/);
		const h2 = harness();
		const args2 = await h2.reserveConsuming("npm_ack", { packages: ["p"] });
		await h2.call(args2);
		h2.clock.t = T0 + 30_000 + 120_000 + 1; // past the consume's cooldown
		await expect(
			h2.call({
				action: "reserve",
				kind: "npm_ack",
				owner: "example-org",
				repo: "repo",
				session: "sess-1",
				scrubToken: "tok-1",
				packages: ["p"]
			})
		).rejects.toThrow(/already recorded/);
		const h3 = harness();
		const openArgs = await h3.reserveConsuming("npm_ack", { packages: ["p"] });
		await expect(h3.call({ ...openArgs, reservationId: "nope" })).rejects.toThrow(/no pending reservation with this id/);
	});
});
