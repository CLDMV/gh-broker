/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-config.test.vitest.mts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:40:35-08:00 (1796193635)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * config.scrub's schema, defaults and validation (design #291 §7): the four refusals —
 * any otp on the scrub tool rule, an empty agents list, a missing credential/otpSeed, and
 * a dispatch entry without an input allowlist — plus the two seeds being separate, the
 * numeric defaults, and the availability facts (DEFAULT_DISABLED, unresolvable ids).
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { parseConfigLib, parseScrubConfig, SCRUB_DEFAULTS } from "../src/core/config.ts";
import { DEFAULT_DISABLED, isEnabled, unavailableReason } from "../src/core/availability.ts";
import { isGated } from "../src/core/otp-policy.ts";
import { cheapScrubProblem, createScrub } from "../src/scrub/setup.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState } from "../src/scrub/types.ts";
import { repoIdentity, splitFullName } from "../src/core/verbs/scrub/repo-id.ts";
import { daemonCatalog } from "../src/server.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-config-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const VALID = {
	agents: ["repo"],
	credential: "cred:scrub-pat",
	otpSeed: "cred:scrub-seed",
	holdingRepo: "example-org/scrub-holding",
	protectedRepos: ["example-org/infra", "example-org/scrub-holding"]
};

const rawWith = (scrub: unknown): unknown => ({
	listen: "agents:/run/gh-broker/agents",
	upstream: "https://api.githubcopilot.com/mcp/",
	tools: [{ name: "scrub", mode: "write", custom: true, enabled: true }],
	owners: { cldmv: { read: "cred:r", write: "cred:w" } },
	scrub
});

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

describe("parseScrubConfig", () => {
	it("fills the numeric defaults and keeps the names", () => {
		const c = parseScrubConfig(VALID);
		expect(c.agents).toEqual(["repo"]);
		expect(c.credential).toBe("cred:scrub-pat");
		expect(c.otpSeed).toBe("cred:scrub-seed");
		expect(c.holdingRepo).toBe("example-org/scrub-holding");
		expect(c.protectedRepos).toEqual(["example-org/infra", "example-org/scrub-holding"]);
		for (const [key, value] of Object.entries(SCRUB_DEFAULTS)) expect(c[key as keyof typeof c]).toBe(value);
	});

	it("refuses an empty or malformed agents list", () => {
		expect(() => parseScrubConfig({ ...VALID, agents: [] })).toThrow(/agents: must be a non-empty array/);
		expect(() => parseScrubConfig({ ...VALID, agents: "repo" })).toThrow(/agents/);
		expect(() => parseScrubConfig({ ...VALID, agents: ["not a user!"] })).toThrow(/agents\[0\]/);
	});

	it("refuses a missing or malformed credential or otpSeed, and shared refs", () => {
		const { credential, otpSeed, ...rest } = VALID;
		expect(() => parseScrubConfig(rest)).toThrow(/credential: must be a "cred:<name>" ref/);
		expect(() => parseScrubConfig({ ...VALID, credential: "raw-token" })).toThrow(/credential/);
		expect(() => parseScrubConfig({ ...VALID, otpSeed: undefined })).toThrow(/otpSeed: must be a "cred:<name>" ref/);
		expect(() => parseScrubConfig({ ...VALID, otpSeed: "cred:scrub-pat" })).toThrow(/separate credential/);
	});

	it("refuses a dispatch entry without an input allowlist", () => {
		const entry = { repo: "example-org/infra", workflow: "on.yml", phase: "walked", repoInput: "repos" };
		expect(() => parseScrubConfig({ ...VALID, dispatch: [entry] })).toThrow(/inputs: must be a non-empty object/);
		expect(() => parseScrubConfig({ ...VALID, dispatch: [{ ...entry, inputs: {} }] })).toThrow(/inputs: must be a non-empty object/);
		expect(() => parseScrubConfig({ ...VALID, dispatch: [{ ...entry, inputs: { dry_run: "true" } }] })).toThrow(/inputs\.dry_run/);
		expect(() => parseScrubConfig({ ...VALID, dispatch: [{ ...entry, phase: "open" }] })).toThrow(
			/phase: must be "walked" or "actions-on"/
		);
		expect(() => parseScrubConfig({ ...VALID, dispatch: [{ ...entry, inputs: { dry_run: ["true"] }, repoInput: 5 }] })).toThrow(
			/repoInput/
		);
		const good = parseScrubConfig({ ...VALID, dispatch: [{ ...entry, inputs: { dry_run: ["true", "false"] } }] });
		expect(good.dispatch).toEqual([{ ...entry, inputs: { dry_run: ["true", "false"] } }]);
	});

	it("refuses malformed names and numbers", () => {
		expect(() => parseScrubConfig({ ...VALID, holdingRepo: "no-slash" })).toThrow(/holdingRepo: required, "owner\/name"/);
		expect(() => parseScrubConfig({ ...VALID, holdingRepo: undefined })).toThrow(/holdingRepo: required/);
		expect(() => parseScrubConfig({ ...VALID, protectedRepos: undefined })).toThrow(/protectedRepos: required/);
		expect(() => parseScrubConfig({ ...VALID, protectedRepos: ["a/b", "c"] })).toThrow(/protectedRepos: required/);
		expect(() => parseScrubConfig({ ...VALID, maxOps: -1 })).toThrow(/maxOps: must be a positive integer/);
		expect(() => parseScrubConfig({ ...VALID, cooldownSeconds: 1.5 })).toThrow(/cooldownSeconds/);
	});
});

describe("the scrub tool rule", () => {
	it("refuses any otp setting and requires custom", () => {
		for (const otp of [true, false]) {
			expect(() => parseConfigLib({ ...rawWith(VALID), tools: [{ name: "scrub", mode: "write", custom: true, otp }] })).toThrow(
				/can't be gated — any "otp" setting is refused/
			);
		}
		expect(() => parseConfigLib({ ...rawWith(VALID), tools: [{ name: "scrub", mode: "write", enabled: true }] })).toThrow(
			/must be custom: true/
		);
	});

	it("is never in the generic gate's default set", () => {
		expect(isGated({ name: "scrub", mode: "write" })).toBe(false);
	});

	it("ships disabled and says so", () => {
		expect(DEFAULT_DISABLED.has("scrub")).toBe(true);
		const rule = { name: "scrub", mode: "write" as const };
		expect(isEnabled(rule)).toBe(false);
		const capability = { has: () => true };
		expect(unavailableReason(rule, {}, capability)).toMatch(/disabled by default; set "enabled": true/);
	});

	it("is unavailable without config.scrub, without config.otp, or with unresolved ids", () => {
		const enabled = { name: "scrub", mode: "write" as const, enabled: true };
		expect(unavailableReason(enabled, {}, { has: () => true })).toMatch(/the scrub integration is not configured/);
		// The hard lock is shared with the OTP gate: without it there is no lock state to share.
		expect(unavailableReason(enabled, { scrub: VALID as any }, { has: () => true })).toMatch(
			/OTP is not set up on this broker \(no config\.otp\)/
		);
		expect(
			unavailableReason(
				enabled,
				{ scrub: VALID as any, otp: { seed: "cred:otp-seed" } },
				{ has: () => true, scrubProblem: () => "holding repo missing" }
			)
		).toBe("holding repo missing");
		expect(unavailableReason(enabled, { scrub: VALID as any, otp: { seed: "cred:otp-seed" } }, { has: () => true })).toBeUndefined();
	});
});

describe("the scrub availability facts", () => {
	const config = (over: Record<string, unknown> = {}): any => ({
		scrub: { ...VALID, ...over },
		otp: { seed: "cred:otp-seed" }
	});
	const secrets = (stored: Record<string, boolean>, values: Record<string, string> = {}): any => ({
		has: (ref: string) => stored[ref] ?? false,
		resolve: (ref: string) => values[ref] ?? ""
	});
	// The wiring constructs the store, so its config carries a state path the test can write.
	const wiredConfig = (): any => {
		const cfg = config();
		cfg.otp.statePath = join(mkdtempSync(join(ROOT, "wired-")), "otp-state.json");
		return cfg;
	};
	const resolver = (result: Record<string, number | undefined>, fail: string[] = []): any =>
		vi.fn(async (name: string) => {
			if (fail.includes(name)) throw new Error("network down");
			return result[name];
		});

	it("is undefined with no config.scrub (availability reports not-configured itself)", () => {
		expect(cheapScrubProblem({} as any, secrets({}))).toBeUndefined();
	});

	it("requires config.otp: the hard lock is shared with the OTP gate", () => {
		const { otp, ...withoutOtp } = config();
		expect(cheapScrubProblem(withoutOtp, secrets({}))).toMatch(/OTP is not set up on this broker \(no config\.otp\)/);
	});

	it("names the unstored credential with the installer command, and the unstored seed with the setup command", () => {
		expect(cheapScrubProblem(config(), secrets({}))).toMatch(
			/credential "scrub-pat" is not stored \(store it with the installer's --secret flag: sudo gh-broker install --secret scrub-pat=<PAT>\)/
		);
		expect(cheapScrubProblem(config(), secrets({ "cred:scrub-pat": true }))).toMatch(
			/OTP seed credential "scrub-seed" is not stored \(run: sudo gh-broker otp setup --scrub\)/
		);
	});

	it("names the undecodable seed", () => {
		expect(
			cheapScrubProblem(config(), secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "not base32!" }))
		).toMatch(/is not valid base32/);
	});

	it("refuses a scrub seed whose decoded key equals the main OTP seed's, under different refs", () => {
		const same = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
		const shared = {
			has: () => true,
			resolve: (ref: string) => (ref === "cred:scrub-seed" || ref === "cred:otp-seed" ? same : "")
		};
		expect(cheapScrubProblem(config(), shared)).toMatch(/holds the same key as config\.otp\.seed/);
		// A different key under the other ref passes.
		const different = {
			has: () => true,
			resolve: (ref: string) => (ref === "cred:scrub-seed" ? "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" : same)
		};
		expect(cheapScrubProblem(config(), different)).toBeUndefined();
	});

	it("a store write that throws at startup leaves scrub unavailable, and the rest of the broker starts (should-fix 3)", async () => {
		// The state file pre-holds a live grant; the store FOLDER is made read-only, so the
		// awaited revocation's write throws — the failure is caught and scrub comes up
		// UNAVAILABLE with the reason, while createScrub still resolves (the broker starts).
		const cfg = wiredConfig();
		const stateDir = dirname(cfg.otp.statePath);
		const statePath = join(stateDir, "scrub-state.json");
		writeScrubFile(
			statePath,
			{
				...emptyScrubState(Date.now()),
				grants: [
					{
						grantId: "grant-1",
						step: "delete",
						scrubId: "scrub-1",
						session: "sess-1",
						connectionId: "c1a2b3c4d5e6f7a8",
						tokenHash: hashToken("tok-1"),
						createdAt: new Date(Date.now() - 60_000).toISOString(),
						expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
						agent: "repo",
						items: []
					}
				]
			},
			{ uid: process.getuid!(), gid: process.getgid!() }
		);
		// The store's own folders must pre-exist (the constructor creates the archive and
		// chmods it): only the STATE WRITE is what fails — the temp file cannot be created
		// in a 0500 folder.
		mkdirSync(join(stateDir, "archive"), { recursive: true });
		chmodSync(stateDir, 0o500); // read + execute only: the write's temp file cannot be created
		try {
			const wiring = await createScrub(
				cfg,
				secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
				resolver({ "example-org/infra": 1, "example-org/scrub-holding": 2 }),
				{ resolveLogin: async () => "repo-scrub" }
			);
			expect(wiring.service).toBeUndefined(); // scrub is down
			expect(wiring.problem()).toMatch(/refused the startup grant revocation/);
		} finally {
			chmodSync(stateDir, 0o700); // the sweep must be able to remove the folder
		}
	});

	it("the awaited startup revocation ends every live grant with the design's value (SF8)", async () => {
		// The state file pre-holds a live grant; createScrub's awaited revocation marks it
		// `connection` before anything reads.
		const cfg = wiredConfig();
		const statePath = join(dirname(cfg.otp.statePath), "scrub-state.json");
		writeScrubFile(
			statePath,
			{
				...emptyScrubState(Date.parse("2026-12-01T12:00:00.000Z")),
				grants: [
					{
						grantId: "grant-1",
						step: "delete",
						scrubId: "scrub-1",
						session: "sess-1",
						connectionId: "c1a2b3c4d5e6f7a8",
						tokenHash: hashToken("tok-1"),
						createdAt: new Date(Date.now() - 60_000).toISOString(),
						expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
						agent: "repo",
						items: []
					}
				]
			},
			{ uid: process.getuid!(), gid: process.getgid!() }
		);
		const wiring = await createScrub(
			cfg,
			secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
			resolver({ "example-org/infra": 1, "example-org/scrub-holding": 2 }),
			{ resolveLogin: async () => "repo-scrub" }
		);
		const state = readScrubFile(statePath).state;
		expect(state.grants[0]!.revoked).toBe("connection");
		void wiring;
	});

	it("the wiring serves a service whose availability says resolving until the ids settle", async () => {
		const wiring = await createScrub(
			wiredConfig(),
			secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
			resolver({ "example-org/infra": 1, "example-org/scrub-holding": 2 }),
			{ resolveLogin: async () => "repo-scrub" }
		);
		expect(wiring.service).toBeDefined();
		expect(wiring.problem()).toBe("resolving repo ids");
		await wiring.settleIds();
		expect(wiring.problem()).toBeUndefined();
		// The resolved ids reached the service: the holding id, and the protected set without it.
		const ids = wiring.service!.repoIds()!;
		expect(ids.holdingId).toBe(2); // example-org/scrub-holding
		expect([...ids.protectedIds].sort()).toEqual([1, 2]); // infra and the holding repo, by id
	});

	it("the wiring resolves the repos in parallel and names every unresolved one", async () => {
		const resolve = resolver({ "example-org/infra": 12, "example-org/scrub-holding": undefined });
		const wiring = await createScrub(
			wiredConfig(),
			secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
			resolve,
			{ resolveLogin: async () => "repo-scrub" }
		);
		await wiring.settleIds();
		expect(wiring.problem()).toMatch(/could not be resolved to repo ids: example-org\/scrub-holding, example-org\/scrub-holding/);
		expect(resolve).toHaveBeenCalledTimes(3); // both protectedRepos entries and the holding repo
		const failing = resolver({}, ["example-org/infra"]);
		const failingWiring = await createScrub(
			wiredConfig(),
			secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
			failing,
			{ resolveLogin: async () => "repo-scrub" }
		);
		await failingWiring.settleIds();
		expect(failingWiring.problem()).toMatch(/example-org\/infra, example-org\/scrub-holding/);
	});

	it("a scrub credential whose login cannot be resolved leaves scrub unavailable — the adoption needs it", async () => {
		const wiring = await createScrub(
			wiredConfig(),
			secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
			resolver({ "example-org/infra": 1, "example-org/scrub-holding": 2 }),
			{ resolveLogin: async () => undefined }
		);
		await wiring.settleIds();
		expect(wiring.problem()).toMatch(/the scrub credential's GitHub login could not be resolved/);
		await expect(wiring.service!.handle({ action: "help" }, { user: "repo" })).resolves.toBeTruthy();
		await expect(wiring.service!.handle({ action: "session_status" }, { user: "repo" })).rejects.toThrow(
			/unavailable right now: the scrub credential's GitHub login could not be resolved/
		);
	});

	it("the startup path lists scrub while the ids resolve, refuses calls, and accepts them after the settle", async () => {
		const wiring = await createScrub(
			wiredConfig(),
			secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
			resolver({ "example-org/infra": 1, "example-org/scrub-holding": 2 }),
			{ resolveLogin: async () => "repo-scrub" }
		);
		// The catalog's listing decision is the STATIC check only: while the ids are still
		// resolving, scrub is listed (buildCatalog would keep it).
		const rule = { name: "scrub", mode: "write" as const, enabled: true };
		const capability = { has: () => true, otpProblem: () => undefined, scrubProblem: wiring.listingProblem };
		expect(unavailableReason(rule, { scrub: VALID as any, otp: { seed: "cred:otp-seed" } }, capability)).toBeUndefined();
		// A listed agent's calls are refused while resolving — with the reason — and help works.
		const call = (action: string) => wiring.service!.handle({ action }, { user: "repo" });
		await expect(call("session_status")).rejects.toThrow(/unavailable right now: resolving repo ids/);
		await expect(call("pending")).rejects.toThrow(/resolving repo ids/);
		await expect(call("help")).resolves.toBeTruthy();
		// The ids settle in the background: the same call is accepted, and the ids are in.
		await wiring.settleIds();
		await expect(call("session_status")).resolves.toMatchObject({ result: { chains: [] } });
		expect(wiring.service!.repoIds()!.holdingId).toBe(2);
	});

	it("after a failed resolution scrub stays listed but every call but help refuses, naming the reason", async () => {
		const wiring = await createScrub(
			wiredConfig(),
			secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
			resolver({}, ["example-org/infra"]),
			{ resolveLogin: async () => "repo-scrub" }
		);
		const rule = { name: "scrub", mode: "write" as const, enabled: true };
		const capability = { has: () => true, otpProblem: () => undefined, scrubProblem: wiring.listingProblem };
		expect(unavailableReason(rule, { scrub: VALID as any, otp: { seed: "cred:otp-seed" } }, capability)).toBeUndefined();
		await wiring.settleIds();
		// The failure does not change the listing decision (the catalog was built already);
		// the calls carry the reason instead.
		expect(wiring.problem()).toMatch(/could not be resolved to repo ids: example-org\/infra/);
		await expect(wiring.service!.handle({ action: "session_status" }, { user: "repo" })).rejects.toThrow(
			/unavailable right now: these protected\/holding repos could not be resolved/
		);
		await expect(wiring.service!.handle({ action: "help" }, { user: "repo" })).resolves.toBeTruthy();
	});

	it("the wiring passes the config's cooldown to the store, and an unusable folder leaves scrub unavailable", async () => {
		const dir = mkdtempSync(join(ROOT, `wiring-`));
		const cfg = config({ cooldownSeconds: 300 });
		cfg.otp.statePath = join(dir, "otp-state.json");
		const wiring = await createScrub(
			cfg,
			secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
			resolver({ "example-org/infra": 1, "example-org/scrub-holding": 2 }),
			{ resolveLogin: async () => "repo-scrub" }
		);
		await wiring.settleIds();
		expect(wiring.problem()).toBeUndefined();
		// The store the wiring built runs the config's cooldown on creation.
		expect(wiring.service!.store.read().state.cooldownUntilMs).toBeGreaterThan(0);
		const now = Date.now();
		expect(wiring.service!.store.read().state.cooldownUntilMs).toBeLessThanOrEqual(now + 300_000 + 5_000);
		// A state folder that cannot be created (a FILE sits where the folder must go) leaves
		// scrub unavailable with the reason, and never takes the daemon down.
		const blocked = join(dir, "blocked");
		writeFileSync(blocked, "not a folder");
		const blockedCfg = config();
		blockedCfg.otp.statePath = join(blocked, "otp-state.json");
		const blockedWiring = await createScrub(
			blockedCfg,
			secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
			resolver({ "example-org/infra": 1, "example-org/scrub-holding": 2 }),
			{ resolveLogin: async () => "repo-scrub" }
		);
		await blockedWiring.settleIds();
		expect(blockedWiring.problem()).toMatch(/state folder could not be created/);
		expect(blockedWiring.service).toBeUndefined();
	});
});

describe("the startup catalog wiring", () => {
	// A full daemon config for buildCatalog; the seeds decode so the OTP setup check passes.
	const catalogConfig = (): any => ({
		listen: "agents:/run/gh-broker/agents",
		upstream: "https://api.githubcopilot.com/mcp/",
		tools: [
			{ name: "scrub", mode: "write", custom: true, enabled: true },
			{ name: "otp_status", mode: "read", custom: true }
		],
		owners: { "example-org": { read: "cred:r", write: "cred:w" } },
		otp: { seed: "cred:otp-seed" },
		scrub: { ...VALID }
	});
	const validSeed = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
	// The main seed must differ from the scrub seed (cheapScrubProblem refuses equal keys).
	const catalogSecrets = (): any => ({
		has: () => true,
		resolve: (ref: string) =>
			ref === "cred:otp-seed" ? "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" : ref === "cred:scrub-seed" ? validSeed : "token"
	});
	const idResolver = (result: Record<string, number | undefined>): any => vi.fn(async (name: string) => result[name]);

	it("lists scrub on the static facts while the ids resolve, and serves it per agent", async () => {
		const dir = mkdtempSync(join(ROOT, "startup-catalog-"));
		const wiring = await createScrub(
			{ scrub: { ...VALID }, otp: { seed: "cred:otp-seed", statePath: join(dir, "otp-state.json") } } as any,
			catalogSecrets(),
			idResolver({ "example-org/infra": 1, "example-org/scrub-holding": 2 })
		);
		expect(wiring.problem()).toBe("resolving repo ids");
		const upstream = { listToolsFor: vi.fn(async () => []) };
		// The startup path passes the LISTING closure: the catalog is built once, before the
		// background id check lands, so scrub is listed while the ids resolve.
		const { shared, extraToolsFor } = await daemonCatalog(catalogConfig(), catalogSecrets(), upstream as any, wiring.listingProblem);
		expect(shared.map((t) => t.name)).not.toContain("scrub");
		expect(extraToolsFor("repo").map((t) => t.name)).toEqual(["scrub"]);
		expect(extraToolsFor("other")).toEqual([]);
		// The negative proves the closure is what decided it: had the startup path passed the
		// call-time problem instead, the same catalog build would have dropped scrub.
		const callTime = await daemonCatalog(catalogConfig(), catalogSecrets(), upstream as any, wiring.problem);
		expect(callTime.extraToolsFor("repo")).toEqual([]);
		// After the ids settle the listing decision is unchanged — it was made at build time.
		await wiring.settleIds();
		const settled = await daemonCatalog(catalogConfig(), catalogSecrets(), upstream as any, wiring.listingProblem);
		expect(settled.extraToolsFor("repo").map((t) => t.name)).toEqual(["scrub"]);
	});
});

describe("the repo identity read", () => {
	const octokit = (status: number, data: unknown): any => ({
		request: vi.fn(async () => {
			if (status === 404) throw Object.assign(new Error("Not Found"), { status: 404 });
			if (status >= 400) throw Object.assign(new Error("boom"), { status });
			return { data };
		})
	});

	it("reads the id and canonical name", async () => {
		const ok = octokit(200, { id: 4242, full_name: "example-org/renamed" });
		await expect(repoIdentity(ok, "example-org/original")).resolves.toEqual({ id: 4242, fullName: "example-org/renamed" });
		expect(ok.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}", { owner: "example-org", repo: "original" });
	});

	it("treats 404 as no such repo and lets any other error propagate", async () => {
		await expect(repoIdentity(octokit(404, {}), "example-org/gone")).resolves.toBeUndefined();
		await expect(repoIdentity(octokit(500, {}), "example-org/x")).rejects.toMatchObject({ status: 500 });
	});

	it("bounds the request with the given signal", async () => {
		const signal = AbortSignal.timeout(5_000);
		const ok = octokit(200, { id: 1, full_name: "example-org/repo" });
		await repoIdentity(ok, "example-org/repo", { signal });
		// The signal rides in Octokit's own `request` option (`request: { signal }`).
		expect(ok.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}", {
			owner: "example-org",
			repo: "repo",
			request: { signal }
		});
	});

	it("splits the full name, and reads nothing for a malformed one", async () => {
		expect(splitFullName("example-org/repo")).toEqual({ owner: "example-org", repo: "repo" });
		expect(splitFullName("no-slash")).toBeUndefined();
		await expect(repoIdentity(octokit(200, { id: 1 }), "no-slash")).resolves.toBeUndefined();
		expect(octokit(200, { id: 1 }).request).not.toHaveBeenCalled();
	});
});

describe("the daemon config", () => {
	it("refuses the scrub seed being the main OTP seed", () => {
		const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
		const path = join(dir, "config.json");
		writeFileSync(
			path,
			JSON.stringify({
				...rawWith({ ...VALID, otpSeed: "cred:otp-seed" }),
				otp: { seed: "cred:otp-seed" }
			})
		);
		expect(() => loadConfig(path)).toThrow(/separate seed from config\.otp\.seed/);
	});

	it("loads a valid scrub section", () => {
		const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
		const path = join(dir, "config.json");
		writeFileSync(path, JSON.stringify({ ...rawWith(VALID), otp: { seed: "cred:otp-seed" } }));
		expect(loadConfig(path).scrub?.agents).toEqual(["repo"]);
	});
});
