/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-config.test.vitest.mts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:00:05-08:00 (1796191205)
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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { parseConfigLib, parseScrubConfig, SCRUB_DEFAULTS } from "../src/core/config.ts";
import { DEFAULT_DISABLED, isEnabled, unavailableReason } from "../src/core/availability.ts";
import { isGated } from "../src/core/otp-policy.ts";
import { scrubSetupProblem } from "../src/scrub/setup.ts";
import { repoIdentity, splitFullName } from "../src/core/verbs/scrub/repo-id.ts";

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
		expect(() => parseScrubConfig({ ...VALID, holdingRepo: "no-slash" })).toThrow(/holdingRepo: must be "owner\/name"/);
		expect(() => parseScrubConfig({ ...VALID, protectedRepos: ["a/b", "c"] })).toThrow(/protectedRepos/);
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

	it("is unavailable without config.scrub, or with unresolved ids", () => {
		const enabled = { name: "scrub", mode: "write" as const, enabled: true };
		expect(unavailableReason(enabled, {}, { has: () => true })).toMatch(/the scrub integration is not configured/);
		expect(unavailableReason(enabled, { scrub: VALID as any }, { has: () => true, scrubProblem: () => "holding repo missing" })).toBe(
			"holding repo missing"
		);
		expect(unavailableReason(enabled, { scrub: VALID as any }, { has: () => true })).toBeUndefined();
	});
});

describe("the scrub availability facts", () => {
	const config = (over: Record<string, unknown> = {}): any => ({ scrub: { ...VALID, ...over } });
	const secrets = (stored: Record<string, boolean>, values: Record<string, string> = {}): any => ({
		has: (ref: string) => stored[ref] ?? false,
		resolve: (ref: string) => values[ref] ?? ""
	});
	const resolver = (result: Record<string, number | undefined>, fail: string[] = []): any =>
		vi.fn(async (name: string) => {
			if (fail.includes(name)) throw new Error("network down");
			return result[name];
		});

	it("is undefined with no config.scrub (availability reports not-configured itself)", async () => {
		await expect(scrubSetupProblem({} as any, secrets({}), resolver({}))).resolves.toBeUndefined();
	});

	it("names the unstored credential, the unstored seed and the undecodable seed", async () => {
		await expect(scrubSetupProblem(config(), secrets({})), "no credential").resolves.toMatch(/credential "scrub-pat" is not stored/);
		await expect(scrubSetupProblem(config(), secrets({ "cred:scrub-pat": true })), "no seed").resolves.toMatch(
			/OTP seed credential "scrub-seed" is not stored/
		);
		await expect(
			scrubSetupProblem(config(), secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "not base32!" })),
			"bad seed"
		).resolves.toMatch(/is not valid base32/);
	});

	it("names every protected or holding repo that cannot be resolved to an id", async () => {
		const resolve = resolver({ "example-org/infra": 12, "example-org/scrub-holding": undefined });
		await expect(
			scrubSetupProblem(
				config(),
				secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
				resolve
			)
		).resolves.toMatch(/could not be resolved to repo ids: example-org\/scrub-holding, example-org\/scrub-holding/);
		expect(resolve).toHaveBeenCalledTimes(3); // both protectedRepos entries and the holding repo
		const failing = resolver({}, ["example-org/infra"]);
		await expect(
			scrubSetupProblem(
				config(),
				secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
				failing
			)
		).resolves.toMatch(/example-org\/infra, example-org\/scrub-holding/);
	});

	it("refuses a scrub seed whose decoded key equals the main OTP seed's, under different refs", async () => {
		const same = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
		const secrets = {
			has: () => true,
			resolve: (ref: string) => (ref === "cred:scrub-seed" || ref === "cred:otp-seed" ? same : "")
		};
		await expect(
			scrubSetupProblem(
				{ scrub: VALID, otp: { seed: "cred:otp-seed" } } as any,
				secrets,
				resolver({ "example-org/infra": 1, "example-org/scrub-holding": 2 })
			)
		).resolves.toMatch(/holds the same key as config\.otp\.seed/);
		// A different key under the other ref passes (the earlier tests cover the rest).
		const different = {
			...secrets,
			resolve: (ref: string) => (ref === "cred:scrub-seed" ? "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" : same)
		};
		await expect(
			scrubSetupProblem(
				{ scrub: VALID, otp: { seed: "cred:otp-seed" } } as any,
				different,
				resolver({ "example-org/infra": 1, "example-org/scrub-holding": 2 })
			)
		).resolves.toBeUndefined();
	});

	it("passes when every name resolves", async () => {
		const resolve = resolver({ "example-org/infra": 12, "example-org/scrub-holding": 34 });
		await expect(
			scrubSetupProblem(
				config(),
				secrets({ "cred:scrub-pat": true, "cred:scrub-seed": true }, { "cred:scrub-seed": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }),
				resolve
			)
		).resolves.toBeUndefined();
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
		expect(ok.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}", { owner: "example-org", repo: "repo", signal });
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
