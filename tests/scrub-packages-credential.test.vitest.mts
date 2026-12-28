/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-packages-credential.test.vitest.mts
 *	@Date: 2026-12-24T00:00:00-08:00 (1798099200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T00:00:00-08:00 (1798099200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** config.scrub.packages.credential: the token of its own for reading packages (#390). Nothing reads it yet. */

import { describe, it, expect, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { parseScrubConfig } from "../src/core/config.ts";
import { loadSecretStore } from "../src/secrets.ts";
import { layerConfig } from "../src/cli/config-merge.ts";
import { optionalCredNames, referencedCredNames } from "../src/cli/secret-store.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-packages-credential-tests");
mkdirSync(ROOT, { recursive: true });
const DIR = mkdtempSync(join(ROOT, "c-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const SCRUB = {
	agents: ["repo"],
	credential: "cred:scrub-pat",
	otpSeed: "cred:scrub-seed",
	holdingRepo: "example-org/example-holding",
	protectedRepos: ["example-org/example-holding"]
};
const PACKAGES = { credential: "cred:example-org-scrub-packages" };

const config = (packages: unknown): Record<string, unknown> => ({
	listen: "agents:/run/gh-broker/agents",
	upstream: "https://api.githubcopilot.com/mcp/",
	tools: [{ name: "get_me", mode: "read" }],
	owners: { "example-org": { read: "cred:org-read", write: "cred:org-write" } },
	app: { appId: 1, privateKey: "cred:app-key" },
	npm: { token: "cred:npm-token", scopes: ["@example"] },
	ghcr: {
		dropDir: "/srv/gh-broker/ghcr-drop",
		owners: { "example-org": { username: "example-user", credential: "cred:example-org-packages", images: ["example-image"] } }
	},
	otp: { seed: "cred:otp-seed" },
	scrub: { ...SCRUB, packages }
});

let n = 0;
const load = (packages: unknown): ReturnType<typeof loadConfig> => {
	const path = join(DIR, `config-${n++}.json`);
	writeFileSync(path, JSON.stringify(config(packages)));
	return loadConfig(path);
};

describe("config.scrub.packages: the parser", () => {
	it("keeps the credential", () => {
		expect(parseScrubConfig({ ...SCRUB, packages: PACKAGES }).packages).toEqual(PACKAGES);
		expect(load(PACKAGES).scrub?.packages).toEqual(PACKAGES);
	});

	it("is optional", () => {
		expect(parseScrubConfig(SCRUB).packages).toBeUndefined();
		expect(load(undefined).scrub?.packages).toBeUndefined();
	});

	it.each([
		["a text", "cred:example-org-scrub-packages"],
		["a list", [PACKAGES]],
		["null", null],
		["an unknown key", { ...PACKAGES, maven: true }]
	])("refuses %s", (_what, packages) => {
		expect(() => parseScrubConfig({ ...SCRUB, packages })).toThrow('config.scrub.packages: must be an object with "credential"');
	});

	it.each([
		["a missing credential", {}],
		["a plain name", { credential: "example-org-scrub-packages" }],
		["a number", { credential: 5 }]
	])("refuses %s", (_what, packages) => {
		expect(() => parseScrubConfig({ ...SCRUB, packages })).toThrow('config.scrub.packages.credential: must be a "cred:<name>" ref');
	});

	it.each([
		["the scrub PAT", "cred:scrub-pat"],
		["the scrub seed", "cred:scrub-seed"],
		["the OTP seed", "cred:otp-seed"],
		["an owner's read token", "cred:org-read"],
		["an owner's write token", "cred:org-write"],
		["the App key", "cred:app-key"],
		["the npm token", "cred:npm-token"],
		["an image push token", "cred:example-org-packages"]
	])("refuses the name of %s", (_what, credential) => {
		expect(() => load({ credential })).toThrow(
			"config.scrub.packages.credential: must be a separate credential from every other one in the config"
		);
	});

	it("has its name checked when the store is loaded, and isn't read", () => {
		const path = join(DIR, "secrets.json");
		writeFileSync(path, JSON.stringify({ "org-read": "x", "org-write": "y" }));
		const store = (credential: string): unknown =>
			loadSecretStore({
				secrets: { provider: "file", path },
				owners: { "example-org": { read: "cred:org-read", write: "cred:org-write" } },
				scrub: { ...SCRUB, packages: { credential } }
			} as never);
		expect(() => store("cred:a/b")).toThrow('unsafe credential name "a/b"');
		expect(() => store(PACKAGES.credential)).not.toThrow();
	});
});

describe("config.scrub.packages in the installer", () => {
	const names = { scrub: { ...SCRUB, packages: PACKAGES } };

	it("is listed as referenced and as optional", () => {
		expect(referencedCredNames(names)).toContain("example-org-scrub-packages");
		expect(optionalCredNames(names)).toContain("example-org-scrub-packages");
	});

	it("is joined key by key", () => {
		const over = (packages: unknown): unknown => layerConfig(names, { scrub: { packages } as never }).scrub;
		expect(over({})).toEqual(names.scrub);
		expect(over({ other: 1 })).toEqual({ ...SCRUB, packages: { ...PACKAGES, other: 1 } });
		expect(over({ credential: "cred:next" })).toEqual({ ...SCRUB, packages: { credential: "cred:next" } });
		expect(names.scrub.packages).toEqual(PACKAGES);
	});

	it("is left as written when it isn't an object, for the loader to refuse", () => {
		expect(layerConfig(names, { scrub: { packages: null } as never }).scrub).toEqual({ ...SCRUB, packages: null });
	});

	it("replaces a base value that isn't an object", () => {
		const wrong = { scrub: { ...SCRUB, packages: "cred:wrong" } } as never;
		expect(layerConfig(wrong, { scrub: { packages: PACKAGES } }).scrub).toEqual(names.scrub);
	});

	it("stays when a layer changes another key of scrub", () => {
		expect(layerConfig(names, { scrub: { maxOps: 5 } }).scrub).toEqual({ ...names.scrub, maxOps: 5 });
	});
});
