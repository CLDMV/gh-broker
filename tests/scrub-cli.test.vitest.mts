/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-cli.test.vitest.mts
 *	@Date: 2026-12-06T00:00:00-08:00 (1796544000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:38-08:00 (1796802578)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The root-side scrub CLI (design #291 §3c/§4c): `batch-revoke` ends one batch grant,
 * and `resume --after-batch` removes only the batch halt reasons — with halts
 * accumulating, any other reason keeps the chain halted, and `batch-identity` re-checks
 * the repo against the chain's record before lifting.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-cli-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();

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
	sessions: [],
	snapshot: null,
	destructionSet: {
		forks: 0,
		pullRequests: null,
		discussions: null,
		wiki: false,
		projects: 0,
		releases: null,
		releaseAssets: null,
		packages: null,
		pages: false,
		actionsArtifacts: null,
		securityAdvisories: null,
		secrets: { repo: null, environment: null, dependabot: null, codespaces: null },
		deployKeys: null,
		stars: null,
		watchers: null
	},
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

const grantFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	grantId: "grant-1",
	step: "delete",
	scrubId: "scrub-1",
	session: "sess-1",
	connectionId: "c1a2b3c4d5e6f7a8",
	tokenHash: hashToken("tok-1"),
	createdAt: iso(T0),
	expiresAt: iso(T0 + 86_400_000),
	agent: "repo",
	items: [
		{
			id: 11,
			name: "example-org/repo",
			status: "ready",
			destructionSet: {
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
				stars: 0,
				watchers: 0
			}
		}
	],
	...over
});

function harness(state: ScrubState) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const otpStatePath = join(dir, "otp-state.json");
	const statePath = join(dir, "scrub-state.json");
	writeScrubFile(statePath, state, OWNER);
	const logs: string[] = [];
	const deps: ScrubDeps = {
		log: (line) => logs.push(line),
		error: (line) => logs.push(`ERR: ${line}`),
		now: () => T0,
		readStore: (path) => readScrubFile(path),
		writeStore: (path, s, expected) => writeScrubFile(path, s, OWNER, { expected }),
		// A real rename: the reset's guard expects the old file gone when the fresh write runs.
		rename: (from, to) => renameSync(from, to),
		readArchive: () => {
			throw new Error("not used");
		},
		holdingIssueCount: async () => 0,
		holdingMarkerRead: async () => undefined,
		holdingMarkerWrite: async () => {},
		audit: () => {},
		identity: vi.fn(async (fullName: string) => (fullName === "example-org/repo" ? { id: 11, fullName: "example-org/repo" } : undefined))
	};
	const config = { otp: { statePath: otpStatePath } };
	return { dir, statePath, deps, config, logs };
}

beforeEach(() => {
	mkdirSync(ROOT, { recursive: true });
});
afterEach(() => {
	try {
		for (const d of readdirSafe()) rmSync(d, { recursive: true, force: true });
	} catch {
		/* the sweep is best-effort */
	}
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});
const readdirSafe = (): string[] => {
	try {
		return readdirSync(ROOT).map((d: string) => join(ROOT, d));
	} catch {
		return [];
	}
};

describe("the root-side scrub CLI (design #291 §3c/§4c)", () => {
	it("reset moves the store aside and leaves no live grants (§9)", async () => {
		const h = harness({ ...emptyScrubState(T0), grants: [grantFixture()] });
		const code = await scrubCommand("reset", [], h.config, h.deps);
		expect(code).toBe(0);
		const state = readScrubFile(h.statePath).state;
		expect(state.grants).toHaveLength(0); // the live grants went with the old file
		expect(h.logs.some((l) => l.includes("scrub state reset"))).toBe(true);
	});

	it("batch-revoke ends one live grant, and a second run is a no-op", async () => {
		const h = harness({ ...emptyScrubState(T0), grants: [grantFixture()] });
		const code = await scrubCommand("batch-revoke", ["grant-1"], h.config, h.deps);
		expect(code).toBe(0);
		expect(h.logs.some((l) => l.includes("revoked grant grant-1"))).toBe(true);
		const grant = readScrubFile(h.statePath).state.grants[0]!;
		expect(grant.revoked).toBe("revoke");
		// A second run: already revoked, nothing to do.
		const code2 = await scrubCommand("batch-revoke", ["grant-1"], h.config, h.deps);
		expect(code2).toBe(0);
		expect(h.logs.some((l) => l.includes("already revoked"))).toBe(true);
	});

	it("batch-revoke names an unknown grant as an error", async () => {
		const h = harness(emptyScrubState(T0));
		await expect(scrubCommand("batch-revoke", ["nope"], h.config, h.deps)).rejects.toThrow(/no batch grant with id nope/);
	});

	it("resume --after-batch lifts a batch-refused halt and unhalted the chain", async () => {
		const h = harness({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: null,
					chains: [
						chainFixture({
							halt: {
								at: iso(T0),
								reason: "the repo still has issues (batch-refused)",
								kind: "batch-refused",
								grantId: "grant-1",
								item: "example-org/repo (id 11)"
							}
						})
					]
				}
			},
			grants: []
		} as unknown as ScrubState);
		const code = await scrubCommand("resume", ["example-org/repo", "--after-batch"], h.config, h.deps);
		expect(code).toBe(0);
		expect(h.logs.some((l) => l.includes("removed batch-refused") && l.includes("the chain is unhalted"))).toBe(true);
		const chain = readScrubFile(h.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toBeNull(); // the batch reason was the only one
	});

	it("resume --after-batch removes only its own reason — a remaining halt keeps the chain halted", async () => {
		const h = harness({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: null,
					chains: [
						chainFixture({
							halt: { at: iso(T0), reason: "a foreign issue", kind: "foreign" },
							haltMore: [{ at: iso(T0), reason: "the repo still has issues (batch-refused)", kind: "batch-refused", grantId: "grant-1" }]
						})
					]
				}
			},
			grants: []
		} as unknown as ScrubState);
		const code = await scrubCommand("resume", ["example-org/repo", "--after-batch"], h.config, h.deps);
		expect(code).toBe(0);
		const chain = readScrubFile(h.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		// The foreign halt is now the chain's primary halt; the batch reason is gone.
		expect(chain.halt?.kind).toBe("foreign");
		expect(chain.haltMore ?? []).toHaveLength(0);
	});

	it("resume --after-batch lifts a batch-identity halt only when the repo matches the chain's record", async () => {
		const h = harness({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: null,
					chains: [
						chainFixture({
							halt: { at: iso(T0), reason: "the repo at the name is id 99 (batch-identity)", kind: "batch-identity", grantId: "grant-1" }
						})
					]
				}
			},
			grants: []
		} as unknown as ScrubState);
		// The repo at the recorded name matches the record: the halt lifts.
		const code = await scrubCommand("resume", ["example-org/repo", "--after-batch"], h.config, h.deps);
		expect(code).toBe(0);
		const chain = readScrubFile(h.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt).toBeNull();

		// The repo does NOT match (a different id): the resume refuses, the halt stays.
		const h2 = harness({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: null,
					chains: [
						chainFixture({
							halt: { at: iso(T0), reason: "the repo at the name is id 99 (batch-identity)", kind: "batch-identity", grantId: "grant-1" }
						})
					]
				}
			},
			grants: []
		} as unknown as ScrubState);
		(h2.deps.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(scrubCommand("resume", ["example-org/repo", "--after-batch"], h2.config, h2.deps)).rejects.toThrow(
			/does not match the chain's record/
		);
		expect(readScrubFile(h2.statePath).state.scrubs!["scrub-1"]!.chains[0]!.halt?.kind).toBe("batch-identity");
	});

	it("resume --after-batch promotes the next remaining halt (M2)", async () => {
		// The §9 case: the primary halt is create-unproven (a squat-kind halt with the
		// label) and a batch-identity sits in haltMore. --after-batch removes the batch
		// reason and promotes create-unproven to the primary — the chain stays halted.
		const h = harness({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: null,
					chains: [
						chainFixture({
							halt: { at: iso(T0), reason: "the create is attempted and not proven (PC)", kind: "squat", label: "create-unproven" },
							haltMore: [
								{ at: iso(T0), reason: "the repo at the name is id 99 (batch-identity)", kind: "batch-identity", grantId: "grant-1" }
							]
						})
					]
				}
			},
			grants: []
		} as unknown as ScrubState);
		(h.deps.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		const code = await scrubCommand("resume", ["example-org/repo", "--after-batch"], h.config, h.deps);
		expect(code).toBe(0);
		const chain = readScrubFile(h.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt?.label).toBe("create-unproven"); // promoted to the primary
		expect(chain.haltMore ?? []).toHaveLength(0); // the batch reason is gone
	});

	it("resume --accept-shift refuses a batch-kind primary, then --after-batch promotes the shift (M2)", async () => {
		// The batch halt is the primary and a shift halt sits in haltMore.
		const mk = (halt: Record<string, unknown>, haltMore: Array<Record<string, unknown>>) =>
			harness({
				...emptyScrubState(T0),
				scrubs: {
					"scrub-1": {
						scrubId: "scrub-1",
						tokenHash: hashToken("tok-1"),
						holdingLock: null,
						chains: [chainFixture({ halt, haltMore })]
					}
				},
				grants: []
			} as unknown as ScrubState);
		const shiftHalt = {
			at: iso(T0),
			reason: "a foreign issue landed at the next number",
			kind: "shift",
			expected: 8,
			landed: 9,
			originalNumber: 8,
			nodeId: "node-9"
		};
		const h = mk({ at: iso(T0), reason: "the repo still has issues (batch-refused)", kind: "batch-refused", grantId: "grant-1" }, [
			shiftHalt
		]);
		// --accept-shift on a batch-kind primary is refused: --after-batch is the recovery.
		await expect(scrubCommand("resume", ["example-org/repo", "--accept-shift"], h.config, h.deps)).rejects.toThrow(
			/is a batch halt \(batch-refused\); resume --after-batch is its recovery/
		);
		// --after-batch promotes the shift halt to the primary.
		const code = await scrubCommand("resume", ["example-org/repo", "--after-batch"], h.config, h.deps);
		expect(code).toBe(0);
		const chain = readScrubFile(h.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt?.kind).toBe("shift");
		expect(chain.haltMore ?? []).toHaveLength(0);
		// The promoted shift halt's recovery then runs.
		const h2 = mk(chain.halt as unknown as Record<string, unknown>, []);
		(h2.deps.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
		const code2 = await scrubCommand("resume", ["example-org/repo", "--accept-shift"], h2.config, h2.deps);
		expect(code2).toBe(0);
		const chain2 = readScrubFile(h2.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain2.halt).toBeNull(); // the shift recovery unhalted the chain
	});

	it("resume --after-batch promotes an accumulated create-unproven halt (M2, second order)", async () => {
		// The batch-identity halt is the primary and the create-unproven halt accumulated:
		// --after-batch removes the batch reason and promotes create-unproven — the chain
		// stays halted for the PC recovery.
		const h = harness({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: null,
					chains: [
						chainFixture({
							halt: { at: iso(T0), reason: "the repo at the name is id 99 (batch-identity)", kind: "batch-identity", grantId: "grant-1" },
							haltMore: [{ at: iso(T0), reason: "the create is attempted and not proven (PC)", kind: "squat", label: "create-unproven" }]
						})
					]
				}
			},
			grants: []
		} as unknown as ScrubState);
		(h.deps.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 11, fullName: "example-org/repo" });
		const code = await scrubCommand("resume", ["example-org/repo", "--after-batch"], h.config, h.deps);
		expect(code).toBe(0);
		const chain = readScrubFile(h.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt?.label).toBe("create-unproven"); // promoted to the primary
		expect(chain.haltMore ?? []).toHaveLength(0);
	});

	it("resume --after-squat promotes an accumulated batch halt (M2)", async () => {
		// The squatter halt is the primary (the repo at the name is gone) and a
		// batch-refused halt accumulated: --after-squat clears the squat recovery and
		// promotes the batch reason — the chain stays halted for --after-batch.
		const h = harness({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: null,
					chains: [
						chainFixture({
							halt: { at: iso(T0), reason: "a squatter holds the name", kind: "squat" },
							haltMore: [{ at: iso(T0), reason: "the repo still has issues (batch-refused)", kind: "batch-refused", grantId: "grant-1" }]
						})
					]
				}
			},
			grants: []
		} as unknown as ScrubState);
		(h.deps.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the repo is gone
		const code = await scrubCommand("resume", ["example-org/repo", "--after-squat"], h.config, h.deps);
		expect(code).toBe(0);
		const chain = readScrubFile(h.statePath).state.scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.halt?.kind).toBe("batch-refused"); // promoted to the primary
		expect(chain.haltMore ?? []).toHaveLength(0);
	});

	it("resume --after-squat refuses a batch-kind primary (round-2 item 3)", async () => {
		const h = harness({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: null,
					chains: [
						chainFixture({
							halt: { at: iso(T0), reason: "the repo still has issues (batch-refused)", kind: "batch-refused", grantId: "grant-1" }
						})
					]
				}
			},
			grants: []
		} as unknown as ScrubState);
		await expect(scrubCommand("resume", ["example-org/repo", "--after-squat"], h.config, h.deps)).rejects.toThrow(
			/is a batch halt \(batch-refused\); resume --after-batch is its recovery/
		);
	});

	it("resume --after-batch refuses a chain with no batch halt", async () => {
		const h = harness({
			...emptyScrubState(T0),
			scrubs: {
				"scrub-1": {
					scrubId: "scrub-1",
					tokenHash: hashToken("tok-1"),
					holdingLock: null,
					chains: [chainFixture({ halt: { at: iso(T0), reason: "a foreign issue", kind: "foreign" } })]
				}
			},
			grants: []
		} as unknown as ScrubState);
		await expect(scrubCommand("resume", ["example-org/repo", "--after-batch"], h.config, h.deps)).rejects.toThrow(/carries no batch halt/);
	});
});
