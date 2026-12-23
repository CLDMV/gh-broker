/**
 * `session_status` reports what has happened to each chain (issue #361): its halts, whether
 * the npm ack is recorded and for which packages, and the recreated repo's id once the
 * create is proven. The locked-out `otp_status` view carries the same three fields.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-session-status-outcomes-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const READ_SET = {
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
};

function harness() {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	const store = new ScrubStore(statePath, () => T0, 0);
	const service = new ScrubService(
		store,
		() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
		() => undefined,
		{
			gate: { authorizeOnce: vi.fn(() => ({ otp: "single-use" as const })), lastScrubStep: vi.fn(() => 1) },
			github: {} as ScrubGithub,
			now: () => T0,
			sleep: vi.fn(async () => {})
		}
	);
	const seed = (chains: Array<Record<string, unknown>>): void => {
		const state = {
			...emptyScrubState(T0),
			scrubs: { "scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: null, chains } }
		} as unknown as ScrubState;
		writeScrubFile(statePath, state, OWNER);
		store.read();
	};
	const status = async (user = "repo"): Promise<Array<Record<string, any>>> => {
		const out = await service.handle({ action: "session_status" }, { user, connection: "c1a2b3c4d5e6f7a8" });
		return (out.result as { chains: Array<Record<string, any>> }).chains;
	};
	return { service, seed, status };
}

const chainFixture = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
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
	destructionSet: READ_SET,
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

const at = "2026-12-01T11:00:00.000Z";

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

describe("session_status halts", () => {
	it("an unhalted chain reports no halts", async () => {
		const h = harness();
		h.seed([chainFixture()]);
		expect((await h.status())[0]!.halts).toEqual([]);
	});

	it.each(["foreign", "gone", "shift", "squat", "batch-refused", "batch-identity"] as const)(
		"reports a %s halt with its reason",
		async (kind) => {
			const h = harness();
			h.seed([chainFixture({ halt: { at, kind, reason: `reason for ${kind}` } })]);
			expect((await h.status())[0]!.halts).toEqual([{ kind, reason: `reason for ${kind}` }]);
		}
	);

	it("lists the primary halt and every accumulated one, and nothing beyond kind and reason", async () => {
		const h = harness();
		h.seed([
			chainFixture({
				halt: { at, kind: "shift", reason: "first", landed: 9, nodeId: "I_node" },
				haltMore: [
					{ at, kind: "squat", reason: "second", label: "create-unproven" },
					{ at, kind: "batch-identity", reason: "third", grantId: "g-1" }
				]
			})
		]);
		const halts = (await h.status())[0]!.halts;
		expect(halts).toEqual([
			{ kind: "shift", reason: "first" },
			{ kind: "squat", reason: "second" },
			{ kind: "batch-identity", reason: "third" }
		]);
	});

	it("a halt held only in haltMore still shows", async () => {
		const h = harness();
		h.seed([chainFixture({ halt: null, haltMore: [{ at, kind: "foreign", reason: "only accumulated" }] })]);
		expect((await h.status())[0]!.halts).toEqual([{ kind: "foreign", reason: "only accumulated" }]);
	});

	it("masks a token-shaped string in a halt reason", async () => {
		const h = harness();
		const secret = `ghp_${"A1b2C3d4E5".repeat(4)}`;
		h.seed([chainFixture({ halt: { at, kind: "squat", reason: `its quieting failed (bad credentials ${secret}) (create-quieting)` } })]);
		const out = JSON.stringify(await h.status());
		expect(out).not.toContain(secret);
		expect(out).toContain("[masked]");
	});
});

describe("session_status npm ack", () => {
	it("reports a recorded ack and its packages", async () => {
		const h = harness();
		h.seed([chainFixture({ npmAck: { acknowledgedAt: at, packages: ["@example/one", "two"] } })]);
		expect((await h.status())[0]!.npm).toEqual({ recorded: true, packages: ["@example/one", "two"] });
	});

	it("reports no ack when none is recorded", async () => {
		const h = harness();
		h.seed([chainFixture()]);
		expect((await h.status())[0]!.npm).toEqual({ recorded: false, packages: [] });
	});
});

describe("session_status recreated", () => {
	it("is null before the create starts", async () => {
		const h = harness();
		h.seed([chainFixture({ phase: "deleted" })]);
		expect((await h.status())[0]!.recreated).toBeNull();
	});

	it("is null while the create is attempted and not proven", async () => {
		const h = harness();
		h.seed([chainFixture({ phase: "deleted", create: { attempted: at, confirmed: null, attempts: [{ at, nonce: "n1" }] } })]);
		expect((await h.status())[0]!.recreated).toBeNull();
	});

	it("is null when an id is recorded without the proof", async () => {
		const h = harness();
		h.seed([chainFixture({ phase: "deleted", newId: 22, create: { attempted: at, confirmed: null } })]);
		expect((await h.status())[0]!.recreated).toBeNull();
	});

	it("shows the new id once the create is proven", async () => {
		const h = harness();
		h.seed([chainFixture({ phase: "created", newId: 22, create: { attempted: at, confirmed: at, proofId: "p1" } })]);
		expect((await h.status())[0]!.recreated).toEqual({ id: 22 });
	});
});

describe("session_status visibility", () => {
	it("keeps another user's chain hidden, with its halts, ack and new id", async () => {
		const h = harness();
		h.seed([
			chainFixture({
				agent: "other",
				oldName: "example-org/theirs",
				newId: 33,
				create: { attempted: at, confirmed: at },
				halt: { at, kind: "foreign", reason: "theirs only" },
				npmAck: { acknowledgedAt: at, packages: ["theirs"] }
			}),
			chainFixture()
		]);
		const chains = await h.status();
		expect(chains).toHaveLength(1);
		const out = JSON.stringify(chains);
		expect(out).not.toContain("theirs");
		expect(out).not.toContain("33");
	});

	it("no connection id or token hash appears in the report", async () => {
		const h = harness();
		h.seed([chainFixture({ halt: { at, kind: "gone", reason: "x" }, npmAck: { acknowledgedAt: at, packages: ["p"] } })]);
		const out = JSON.stringify(await h.status());
		expect(out).not.toContain("c1a2b3c4d5e6f7a8");
		expect(out).not.toContain(hashToken("tok-1"));
		expect(out).not.toContain("nonce-1");
	});
});

describe("the locked-out view (otp_status) carries the same fields", () => {
	it("scrubSessionCounts reports halts, npm and recreated for the caller's chains only", () => {
		const h = harness();
		h.seed([
			chainFixture({
				phase: "created",
				newId: 22,
				create: { attempted: at, confirmed: at },
				halt: { at, kind: "squat", reason: "quieting" },
				npmAck: { acknowledgedAt: at, packages: ["p"] }
			}),
			chainFixture({ agent: "other", oldName: "example-org/theirs" })
		]);
		const view = h.service.scrubSessionCounts("repo") as { chains: Array<Record<string, unknown>> };
		expect(view.chains).toHaveLength(1);
		expect(view.chains[0]).toMatchObject({
			halts: [{ kind: "squat", reason: "quieting" }],
			npm: { recorded: true, packages: ["p"] },
			recreated: { id: 22 }
		});
	});
});

describe("session_status unresolved transfer records", () => {
	it("reports a pending record the next action cannot settle, without a halt", async () => {
		const h = harness();
		h.seed([
			chainFixture({
				movedOut: {
					"pending:node-4": { originalNumber: 4, resolution: "in-holding" },
					"node-5": { originalNumber: 5, resolution: "in-holding" }
				}
			})
		]);
		const chain = (await h.status())[0]!;
		expect(chain.halts).toEqual([]);
		expect(chain.unresolved).toEqual({ count: 1, items: [{ issue: 4, node: "node-4" }] });
	});

	it("reports none when every record is settled", async () => {
		const h = harness();
		h.seed([chainFixture()]);
		expect((await h.status())[0]!.unresolved).toEqual({ count: 0, items: [] });
	});
});

describe("session_status masks every token shape in a halt reason", () => {
	const shapes = ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "npm_"];
	it.each(shapes)("masks %s", async (prefix) => {
		const h = harness();
		const secret = `${prefix}${"A1b2C3d4E5".repeat(4)}`;
		h.seed([chainFixture({ halt: { at, kind: "squat", reason: `failed with ${secret} here` } })]);
		const out = JSON.stringify(await h.status());
		expect(out).not.toContain(secret);
		expect(out).toContain("[masked]");
	});
});
