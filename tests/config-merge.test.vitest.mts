/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/config-merge.test.vitest.mts
 *	@Date: 2026-09-06T10:05:35-07:00 (1788714335)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-18T17:07:47-08:00 (1797642467)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, it, expect } from "vitest";
import {
	mergeConfig,
	layerConfig,
	overlayFromFlags,
	readOperatorConfig,
	buildConfig,
	secretsBlock,
	addClaudeConfigDirs,
	checkClaudeConfigDirs,
	planNpm,
	DEFAULT_GHCR_DROP_DIR
} from "../src/cli/config-merge.ts";
import type { InstallArgs } from "../src/cli/install-args.ts";

const example = {
	listen: "agents:/run/gh-broker/agents",
	upstream: "https://api.githubcopilot.com/mcp/x/all",
	tools: [
		{ name: "get_me", mode: "read" },
		{ name: "list_issues", mode: "read" }
	],
	owners: { acme: { read: "cred:acme-read", write: "cred:acme-write" } },
	defaultOwner: "acme"
};

describe("mergeConfig", () => {
	it("uses the example as-is on first install (no current)", () => {
		expect(mergeConfig(example, null)).toEqual(example);
	});

	it("takes tools from the example so allowlist removals/tightenings apply", () => {
		const current = {
			...example,
			tools: [
				{ name: "get_me", mode: "read" },
				{ name: "removed_tool", mode: "write" }
			]
		};
		const merged = mergeConfig(example, current);
		expect(merged.tools).toEqual(example.tools);
		expect(merged.tools.find((t: { name: string }) => t.name === "removed_tool")).toBeUndefined();
	});

	it("keeps the operator's per-tool otp override (either way), and nothing else from the deployed tools", () => {
		const current = {
			...example,
			tools: [
				{ name: "get_me", mode: "write", otp: true },
				{ name: "list_issues", mode: "read", otp: false },
				{ name: "removed_tool", mode: "write", otp: true },
				{ name: "bad", otp: "yes" },
				null
			]
		};
		const merged = mergeConfig(example, current);
		expect(merged.tools).toEqual([
			{ name: "get_me", mode: "read", otp: true },
			{ name: "list_issues", mode: "read", otp: false }
		]);
		expect(example.tools[0]).toEqual({ name: "get_me", mode: "read" }); // the example is not mutated
		expect(mergeConfig({ ...example, tools: undefined }, { ...example, tools: "nope" }).tools).toBeUndefined();
	});

	it("keeps the operator's per-tool enabled setting too, alongside otp", () => {
		const ex = {
			...example,
			tools: [
				{ name: "assign_copilot_to_issue", mode: "write" },
				{ name: "get_me", mode: "read" }
			]
		};
		const current = {
			...ex,
			tools: [
				{ name: "assign_copilot_to_issue", mode: "write", enabled: true, otp: false },
				{ name: "get_me", mode: "read", enabled: "no" }
			]
		};
		expect(mergeConfig(ex, current).tools).toEqual([
			{ name: "assign_copilot_to_issue", mode: "write", otp: false, enabled: true },
			{ name: "get_me", mode: "read" }
		]);
	});

	it("preserves current owner data and adds example-only owners on upgrade", () => {
		const current = { ...example, owners: { acme: { read: "cred:acme-read", write: "cred:acme-write", installationId: 123 } } };
		const example2 = {
			...example,
			owners: {
				acme: { read: "cred:acme-read", write: "cred:acme-write" },
				beta: { read: "cred:beta-read", write: "cred:beta-write" }
			}
		};
		const merged = mergeConfig(example2, current);
		expect(merged.owners.acme.installationId).toBe(123); // current wins
		expect(merged.owners.beta).toBeDefined(); // new example owner appears
	});

	it("lets current win for listen/upstream/defaultOwner/app/secrets", () => {
		const current = { ...example, listen: "agents:/tmp/custom.sock", app: { appId: 1, privateKey: "cred:k" } };
		const merged = mergeConfig(example, current);
		expect(merged.listen).toBe("agents:/tmp/custom.sock");
		expect(merged.app).toEqual({ appId: 1, privateKey: "cred:k" });
	});

	it("keeps the current npm block on upgrade (the example has none)", () => {
		const npm = { token: "cred:npm-token", scopes: ["@cldmv"] };
		expect(mergeConfig(example, { ...example, npm }).npm).toEqual(npm);
		expect(mergeConfig(example, { ...example }).npm).toBeUndefined();
	});

	it("keeps npm.packages through the merge, next to scopes and alone", () => {
		const withPackages = { token: "cred:npm-token", scopes: ["@cldmv"], packages: ["polyfillme"], tokenPackagesAll: true };
		expect(mergeConfig(example, { ...example, npm: withPackages }).npm).toEqual(withPackages);
		const packagesOnly = { token: "cred:npm-token", packages: ["polyfillme"] };
		expect(mergeConfig(example, { ...example, npm: packagesOnly }).npm).toEqual(packagesOnly);
		// layerConfig (a --config file / flags) merges the npm block per field, packages included.
		expect(layerConfig({ npm: { token: "cred:t", scopes: ["@a"] } }, { npm: { packages: ["polyfillme"] } }).npm).toEqual({
			token: "cred:t",
			scopes: ["@a"],
			packages: ["polyfillme"]
		});
	});

	it("keeps the example's scalars when current omits them, and tolerates configs with no owners", () => {
		const merged = mergeConfig({ tools: [], listen: "agents:/a" }, { tools: [] });
		expect(merged.listen).toBe("agents:/a");
		expect(merged.owners).toEqual({});
	});

	it("does not mutate its inputs", () => {
		const ex = structuredClone(example);
		mergeConfig(ex, { ...example, listen: "agents:/z" });
		expect(ex).toEqual(example);
	});

	it("rejects an array as example or current (typeof reports 'object')", () => {
		expect(() => mergeConfig([], null)).toThrow(/example config must be an object/);
		expect(() => mergeConfig(example, [])).toThrow(/current config must be an object/);
	});

	describe("ghcr", () => {
		const ghcr = { dropDir: "/srv/gh-broker/ghcr-drop", owners: { cldmv: { username: "u", credential: "cred:p", images: ["hoot"] } } };

		it("keeps the deployed ghcr block (operator data); the example ships none", () => {
			expect(mergeConfig(example, { ...example, ghcr }).ghcr).toEqual(ghcr);
			expect(mergeConfig(example, { ...example }).ghcr).toBeUndefined();
		});

		it("lets the deployed ghcr win over one the example carries", () => {
			const edited = { ...ghcr, dropDir: "/srv/other/drop" };
			expect(mergeConfig({ ...example, ghcr }, { ...example, ghcr: edited }).ghcr).toEqual(edited);
			expect(mergeConfig({ ...example, ghcr }, example).ghcr).toEqual(ghcr);
		});
	});
});

const shipped = {
	listen: "agents:/run/gh-broker/agents",
	upstream: "https://api.githubcopilot.com/mcp/x/all",
	tools: [{ name: "get_me", mode: "read" }]
};
const noOpts = {};
const ask = async () => {
	throw new Error("unexpected prompt");
};

describe("layerConfig", () => {
	it("replaces scalars and merges owners per owner and per field", () => {
		const base = {
			listen: "agents:/a",
			upstream: "https://a",
			owners: { acme: { read: "cred:acme-read", write: "cred:acme-write", installationId: 7 } }
		};
		const out = layerConfig(base, {
			listen: "agents:/b",
			defaultOwner: "acme",
			owners: { acme: { write: "cred:w2" }, beta: { read: "cred:r", write: "cred:w" } }
		});
		expect(out.listen).toBe("agents:/b");
		expect(out.upstream).toBe("https://a");
		expect(out.defaultOwner).toBe("acme");
		expect(out.owners.acme).toEqual({ read: "cred:acme-read", write: "cred:w2", installationId: 7 });
		expect(out.owners.beta).toEqual({ read: "cred:r", write: "cred:w" });
		expect(base.owners.acme.write).toBe("cred:acme-write"); // input untouched
	});

	it("merges app/secrets/npm per field and creates them when absent", () => {
		const out = layerConfig(
			{ npm: { token: "cred:t", scopes: ["@a"] } },
			{ npm: { registry: "https://r" }, secrets: { path: "/p" }, app: { appId: 1, privateKey: "cred:k" } }
		);
		expect(out.npm).toEqual({ token: "cred:t", scopes: ["@a"], registry: "https://r" });
		expect(out.secrets).toEqual({ path: "/p" });
		expect(out.app).toEqual({ appId: 1, privateKey: "cred:k" });
	});

	it("merges ghcr scalars and ghcr owners per owner", () => {
		const base = {
			owners: {},
			ghcr: { dropDir: "/srv/a/b", owners: { acme: { username: "u", credential: "cred:acme-packages", images: ["x"] } } }
		};
		const out = layerConfig(base, {
			ghcr: {
				protectReleaseTags: false,
				owners: { acme: { images: ["y"] }, beta: { username: "b", credential: "cred:beta-packages", images: ["z"] } }
			}
		});
		expect(out.ghcr.dropDir).toBe("/srv/a/b");
		expect(out.ghcr.protectReleaseTags).toBe(false);
		expect(out.ghcr.owners.acme).toEqual({ username: "u", credential: "cred:acme-packages", images: ["y"] });
		expect(Object.keys(out.ghcr.owners)).toEqual(["acme", "beta"]);
		expect(layerConfig({}, { ghcr: { dropDir: "/srv/a/b" } }).ghcr).toEqual({ dropDir: "/srv/a/b" });
	});

	it("leaves a base without overlay data alone", () => {
		expect(layerConfig({ listen: "agents:/a" }, {})).toEqual({ listen: "agents:/a" });
	});
});

describe("overlayFromFlags", () => {
	it("is empty with no flags", () => {
		expect(overlayFromFlags(noOpts)).toEqual({});
	});

	it("maps every flag to its config field", () => {
		const o = overlayFromFlags({
			listen: "agents:/x.sock",
			upstream: "https://u",
			defaultOwner: "acme",
			owners: ["acme", "beta"],
			installationIds: { acme: 42, gamma: 9 },
			appId: 5,
			appPrivateKey: "my-key",
			secretsPath: "/s.json",
			ghcrOwner: "acme",
			ghcrUsername: "me",
			ghcrImages: ["app", "app-*"],
			ghcrDropDir: "/srv/x/drop",
			ghcrMaxArchiveBytes: 1024,
			protectReleaseTags: false
		});
		expect(o).toEqual({
			listen: "agents:/x.sock",
			upstream: "https://u",
			defaultOwner: "acme",
			owners: {
				acme: { read: "cred:acme-read", write: "cred:acme-write", installationId: 42 },
				beta: { read: "cred:beta-read", write: "cred:beta-write" },
				gamma: { installationId: 9 }
			},
			app: { appId: 5, privateKey: "cred:my-key" },
			secrets: { path: "/s.json" },
			ghcr: {
				dropDir: "/srv/x/drop",
				maxArchiveBytes: 1024,
				protectReleaseTags: false,
				owners: { acme: { username: "me", credential: "cred:acme-packages", images: ["app", "app-*"] } }
			}
		});
	});

	it("derives the App key name when only --app-id is given and handles --protect-release-tags", () => {
		expect(overlayFromFlags({ appId: 5 }).app).toEqual({ appId: 5, privateKey: "cred:gh-app-key" });
		expect(overlayFromFlags({ protectReleaseTags: true }).ghcr).toEqual({ protectReleaseTags: true });
	});
});

describe("readOperatorConfig", () => {
	const read = (text: string) => () => text;

	it("returns a valid operator config", () => {
		const cfg = { listen: "agents:/a", owners: { acme: { read: "cred:acme-read", write: "cred:acme-write" } } };
		expect(readOperatorConfig("/c.json", read(JSON.stringify(cfg)))).toEqual(cfg);
	});

	it("reports an unreadable file and bad JSON", () => {
		expect(() =>
			readOperatorConfig("/missing.json", () => {
				throw new Error("ENOENT: no such file");
			})
		).toThrow(/--config: cannot read\/parse \/missing.json: ENOENT/);
		expect(() => readOperatorConfig("/c.json", read("{ nope"))).toThrow(/--config: cannot read\/parse/);
	});

	it("refuses a non-object root, tools, and unknown keys", () => {
		expect(() => readOperatorConfig("/c.json", read("[]"))).toThrow(/must be a JSON object/);
		expect(() => readOperatorConfig("/c.json", read("null"))).toThrow(/must be a JSON object/);
		expect(() => readOperatorConfig("/c.json", read('{"tools":[]}'))).toThrow(/`tools` is the shipped allowlist/);
		expect(() => readOperatorConfig("/c.json", read('{"lisen":"x","owners":{}}'))).toThrow(/unknown key\(s\) lisen/);
	});

	it.each([
		["a classic PAT", { owners: { acme: { read: "ghp_" + "a".repeat(36), write: "cred:w" } } }, "owners.acme.read"],
		["a fine-grained PAT", { ghcr: { owners: { a: { images: ["github_pat_" + "A1".repeat(20)] } } } }, "ghcr.owners.a.images[0]"],
		["an npm token", { npm: { token: "npm_" + "b".repeat(36), scopes: [] } }, "npm.token"],
		["a token as a list entry", { npm: { scopes: ["ok", "ghs_" + "c".repeat(30)] } }, "npm.scopes[1]"]
	])("refuses %s", (_name, cfg, where) => {
		expect(() => readOperatorConfig("/c.json", read(JSON.stringify(cfg)))).toThrow(
			new RegExp(`--config: ${where.replace(/[[\]]/g, "\\$&")} looks like a token`)
		);
	});

	it("accepts cred refs, numbers and booleans alongside strings", () => {
		const cfg = { app: { appId: 1, privateKey: "cred:gh-app-key" }, ghcr: { protectReleaseTags: true } };
		expect(readOperatorConfig("/c.json", read(JSON.stringify(cfg)))).toEqual(cfg);
	});
});

describe("buildConfig", () => {
	const acme = { read: "cred:acme-read", write: "cred:acme-write" };
	const build = (o: Record<string, unknown>) =>
		buildConfig({ example: shipped, current: null, file: undefined, opts: noOpts, nonInteractive: true, ask, ...o } as never);

	it("a first install takes owners from flags, defaults defaultOwner and sets ghcr.dropDir", async () => {
		const { config, notes } = await build({
			opts: { owners: ["acme"], ghcrOwner: "acme", ghcrUsername: "me", ghcrImages: ["app"] }
		});
		expect(config.tools).toEqual(shipped.tools);
		expect(config.owners).toEqual({ acme });
		expect(config.defaultOwner).toBe("acme");
		expect(config.ghcr).toEqual({
			dropDir: DEFAULT_GHCR_DROP_DIR,
			owners: { acme: { username: "me", credential: "cred:acme-packages", images: ["app"] } }
		});
		expect(notes).toHaveLength(2);
	});

	it("does not pick a defaultOwner with several owners, or when one is set", async () => {
		expect((await build({ opts: { owners: ["acme", "beta"] } })).config.defaultOwner).toBeUndefined();
		expect((await build({ opts: { owners: ["acme", "beta"], defaultOwner: "beta" } })).config.defaultOwner).toBe("beta");
	});

	it("layers example < deployed < --config < flags", async () => {
		const current = { ...shipped, listen: "agents:/deployed", upstream: "https://deployed", owners: { acme }, defaultOwner: "acme" };
		const file = { listen: "agents:/file", upstream: "https://file" };
		const flags = { listen: "agents:/flag" };
		const { config } = await build({ current, file, opts: flags });
		expect(config.listen).toBe("agents:/flag"); // flag beats file
		expect(config.upstream).toBe("https://file"); // file beats deployed
		const deployedOnly = await build({ current });
		expect(deployedOnly.config.listen).toBe("agents:/deployed"); // deployed beats example
		expect(deployedOnly.config.upstream).toBe("https://deployed");
		expect((await build({ current: { tools: [], owners: { acme } } })).config.listen).toBe(shipped.listen); // example fills gaps
	});

	it("keeps the deployed owners, ghcr and tools on an upgrade with no flags", async () => {
		const ghcr = {
			dropDir: "/srv/old/drop",
			protectReleaseTags: false,
			maxArchiveBytes: 5,
			owners: { acme: { username: "me", credential: "cred:acme-packages", images: ["x"] } }
		};
		const current = { ...shipped, tools: [{ name: "gone", mode: "write" }], owners: { acme: { ...acme, installationId: 3 } }, ghcr };
		const { config, notes } = await build({ current });
		expect(config.owners).toEqual({ acme: { ...acme, installationId: 3 } });
		expect(config.ghcr).toEqual(ghcr);
		expect(config.tools).toEqual(shipped.tools); // allowlist from the example
		expect(config.defaultOwner).toBeUndefined();
		expect(notes).toEqual([]);
	});

	it("adds an owner on top of a deployed one without losing it", async () => {
		const { config } = await build({
			current: { ...shipped, owners: { acme: { ...acme, installationId: 3 } } },
			opts: { owners: ["acme", "beta"] }
		});
		expect(config.owners.acme.installationId).toBe(3);
		expect(config.owners.beta).toEqual({ read: "cred:beta-read", write: "cred:beta-write" });
	});

	it("takes owners, ghcr and defaultOwner from a --config file", async () => {
		const file = {
			owners: { acme },
			defaultOwner: "acme",
			ghcr: { dropDir: "/srv/f/drop", owners: { acme: { username: "me", credential: "cred:acme-packages", images: ["a"] } } }
		};
		const { config } = await build({ file });
		expect(config.owners).toEqual({ acme });
		expect(config.ghcr.dropDir).toBe("/srv/f/drop");
	});

	it("fails non-interactively when no owner exists anywhere, naming --owner and --config", async () => {
		await expect(build({})).rejects.toThrow(/--owner <org>.*--config/);
		await expect(build({ current: { ...shipped } })).rejects.toThrow(/no GitHub owner configured/);
	});

	it("asks for the owner on an interactive first install", async () => {
		const asked: string[] = [];
		const { config } = await build({
			nonInteractive: false,
			ask: async (q: string) => {
				asked.push(q);
				return "  Acme-Corp \n";
			}
		});
		expect(asked).toHaveLength(1);
		expect(config.owners).toEqual({ "acme-corp": { read: "cred:acme-corp-read", write: "cred:acme-corp-write" } });
		expect(config.defaultOwner).toBe("acme-corp");
	});

	it("rejects an invalid owner typed at the prompt", async () => {
		await expect(build({ nonInteractive: false, ask: async () => "not an org!" })).rejects.toThrow(/not a valid GitHub owner name/);
		await expect(build({ nonInteractive: false, ask: async () => "" })).rejects.toThrow(/not a valid GitHub owner name/);
	});

	it("does not prompt when owners are already configured", async () => {
		const { config } = await build({ nonInteractive: false, current: { ...shipped, owners: { acme } } });
		expect(Object.keys(config.owners)).toEqual(["acme"]);
	});

	it("refuses an owner that has no credentials (e.g. --installation-id for an unknown owner)", async () => {
		await expect(build({ opts: { owners: ["acme"], installationIds: { gamma: 9 } } })).rejects.toThrow(
			/owner "gamma" has no credentials.*--owner gamma/
		);
	});

	it("keeps an explicit ghcr.dropDir instead of the default", async () => {
		const { config, notes } = await build({
			opts: { owners: ["acme"], ghcrOwner: "acme", ghcrUsername: "me", ghcrImages: ["a"], ghcrDropDir: "/srv/mine/drop" }
		});
		expect(config.ghcr.dropDir).toBe("/srv/mine/drop");
		expect(notes.some((n: string) => n.includes("dropDir"))).toBe(false);
	});
});

describe("secretsBlock", () => {
	it("returns just the provider, keeping a path only for the file provider", () => {
		expect(secretsBlock("systemd-creds", undefined)).toEqual({ provider: "systemd-creds" });
		expect(secretsBlock("file", { path: "/s.json" })).toEqual({ provider: "file", path: "/s.json" });
		expect(secretsBlock("file", {})).toEqual({ provider: "file" });
	});

	it("refuses a path with the systemd-creds provider", () => {
		expect(() => secretsBlock("systemd-creds", { path: "/s.json" })).toThrow(/only used by the "file" provider/);
	});
});

describe("otp block (#143)", () => {
	const exampleOtp = { ...example, otp: { seed: "cred:otp-seed" } };

	it("carries the example's otp block into an existing install that has none", () => {
		expect(mergeConfig(exampleOtp, { ...example }).otp).toEqual({ seed: "cred:otp-seed" });
		expect(mergeConfig(exampleOtp, null).otp).toEqual({ seed: "cred:otp-seed" });
	});

	it("lets the deployed otp block win per field and keeps new example defaults", () => {
		const current = { ...example, otp: { seed: "cred:mine", maxFailures: 9 } };
		expect(mergeConfig(exampleOtp, current).otp).toEqual({ seed: "cred:mine", maxFailures: 9 });
		expect(mergeConfig(exampleOtp, { ...example, otp: { statePath: "/x.json" } }).otp).toEqual({
			seed: "cred:otp-seed",
			statePath: "/x.json"
		});
		expect(mergeConfig(example, { ...example, otp: { seed: "cred:mine" } }).otp).toEqual({ seed: "cred:mine" });
	});

	it("does not mutate the deployed block", () => {
		const current = { ...example, otp: { seed: "cred:mine" } };
		const merged = mergeConfig(exampleOtp, current);
		merged.otp.maxFailures = 1;
		expect(current.otp).toEqual({ seed: "cred:mine" });
	});

	it("layers a --config otp block per field and accepts the key", () => {
		expect(layerConfig(exampleOtp, { otp: { maxLockouts: 2 } }).otp).toEqual({ seed: "cred:otp-seed", maxLockouts: 2 });
		expect(layerConfig(example, { otp: { seed: "cred:s" } }).otp).toEqual({ seed: "cred:s" });
		expect(readOperatorConfig("c.json", () => JSON.stringify({ otp: { seed: "cred:s" } }))).toEqual({ otp: { seed: "cred:s" } });
	});

	it("buildConfig keeps the example's otp on a first install and a user's override on upgrade", async () => {
		const flags = { owners: [], installationIds: {}, ghcrImages: [] };
		const first = await buildConfig({
			example: exampleOtp,
			current: null,
			file: undefined,
			opts: flags,
			nonInteractive: true,
			ask: async () => ""
		});
		expect(first.config.otp).toEqual({ seed: "cred:otp-seed" });
		const up = await buildConfig({
			example: exampleOtp,
			current: { ...example, otp: { seed: "cred:otp-seed", maxFailures: 3 } },
			file: undefined,
			opts: flags,
			nonInteractive: true,
			ask: async () => ""
		});
		expect(up.config.otp).toEqual({ seed: "cred:otp-seed", maxFailures: 3 });
	});
});

describe("merge block (#322)", () => {
	const exampleMerge = { ...example, merge: { pacing: 8000 } };
	const flags = { owners: [], installationIds: {}, ghcrImages: [] };
	const build = (current: unknown, file?: unknown) =>
		buildConfig({
			example,
			current: current as any,
			file: file as any,
			opts: flags as any,
			nonInteractive: true,
			ask: async () => ""
		});

	it("carries the example's merge block into an existing install that has none", () => {
		expect(mergeConfig(exampleMerge, { ...example }).merge).toEqual({ pacing: 8000 });
		expect(mergeConfig(exampleMerge, null).merge).toEqual({ pacing: 8000 });
	});

	it("lets the deployed merge block win, so an operator's pacing (and pacing 0) survives an upgrade", () => {
		expect(mergeConfig(exampleMerge, { ...example, merge: { pacing: 15000 } }).merge).toEqual({ pacing: 15000 });
		expect(mergeConfig(example, { ...example, merge: { pacing: 0 } }).merge).toEqual({ pacing: 0 });
	});

	it("accepts `merge` as an operator --config key and layers it per field", () => {
		expect(readOperatorConfig("c.json", () => JSON.stringify({ merge: { pacing: 3000 } }))).toEqual({ merge: { pacing: 3000 } });
		expect(layerConfig({ ...example, merge: { pacing: 8000 } }, { merge: { pacing: 3000 } }).merge).toEqual({ pacing: 3000 });
		expect(layerConfig({ ...example }, { merge: { pacing: 3000 } }).merge).toEqual({ pacing: 3000 });
		expect(layerConfig({ ...example, merge: { pacing: 8000 } }, {})).toEqual({ ...example, merge: { pacing: 8000 } });
	});

	it("buildConfig keeps a deployed merge block on upgrade and takes one from a --config file", async () => {
		expect((await build({ ...example, merge: { pacing: 12000 } })).config.merge).toEqual({ pacing: 12000 });
		expect((await build(null, { merge: { pacing: 4000 } })).config.merge).toEqual({ pacing: 4000 });
		expect((await build({ ...example })).config.merge).toBeUndefined();
	});
});

describe("per-agent listen (#143)", () => {
	const flags = { owners: [], installationIds: {}, ghcrImages: [] };
	const build = (current: unknown, ex: unknown = example, file?: unknown) =>
		buildConfig({
			example: ex as any,
			current: current as any,
			file: file as any,
			opts: flags as any,
			nonInteractive: true,
			ask: async () => ""
		});

	it("does not carry a deployed unix: listen over; the new default replaces it", async () => {
		expect(mergeConfig(example, { ...example, listen: "unix:/run/gh-broker/gh-broker.sock" }).listen).toBe(example.listen);
		const r = await build(
			{ ...example, listen: "unix:/run/gh-broker/gh-broker.sock" },
			{ ...example, listen: "unix:/run/gh-broker/gh-broker.sock" }
		);
		expect(r.config.listen).toBe("agents:/run/gh-broker/agents");
		expect(r.notes.join("\n")).toContain("one socket per agent");
	});

	it("replaces a unix: listen from the example on a first install, and a missing one", async () => {
		expect((await build(null, { ...example, listen: "unix:/run/x.sock" })).config.listen).toBe("agents:/run/gh-broker/agents");
		const { listen: _l, ...noListen } = example;
		expect((await build(null, noListen)).config.listen).toBe("agents:/run/gh-broker/agents");
	});

	it("keeps a deployed agents: listen and lets a --config file change it", async () => {
		expect((await build({ ...example, listen: "agents:/run/custom" })).config.listen).toBe("agents:/run/custom");
		expect((await build({ ...example }, example, { listen: "agents:/run/filed" })).config.listen).toBe("agents:/run/filed");
	});
});

describe("claudeConfigDirs (#163)", () => {
	const ex = { listen: "agents:/run/gh-broker/agents", owners: {}, tools: [] };
	it("is carried from the deployed config, and the flags and a --config file add to it", () => {
		const deployed = { ...ex, claudeConfigDirs: { glmtest: ["/a"] } };
		expect(mergeConfig(ex, deployed).claudeConfigDirs).toEqual({ glmtest: ["/a"] });
		expect(mergeConfig(ex, { ...ex }).claudeConfigDirs).toBeUndefined();
		const flags = overlayFromFlags({
			claudeConfigs: [
				{ user: "glmtest", dir: "/b" },
				{ user: "glmtest", dir: "/a" },
				{ user: "repo", dir: "/c" }
			]
		});
		expect(flags).toEqual({ claudeConfigDirs: { glmtest: ["/b", "/a"], repo: ["/c"] } });
		expect(layerConfig(mergeConfig(ex, deployed), flags).claudeConfigDirs).toEqual({ glmtest: ["/a", "/b"], repo: ["/c"] });
		expect(layerConfig({ ...ex }, { claudeConfigDirs: { repo: ["/c"] } }).claudeConfigDirs).toEqual({ repo: ["/c"] });
	});

	it("addClaudeConfigDirs leaves its arguments alone", () => {
		const base = { repo: ["/a"] };
		expect(addClaudeConfigDirs(base, { repo: ["/a", "/b"] })).toEqual({ repo: ["/a", "/b"] });
		expect(base).toEqual({ repo: ["/a"] });
		expect(addClaudeConfigDirs(undefined, { repo: ["/a"] })).toEqual({ repo: ["/a"] });
		expect(addClaudeConfigDirs({ repo: "/x" }, { repo: ["/a"] })).toEqual({ repo: ["/a"] }); // a hand-edited string isn't split up
		expect(addClaudeConfigDirs("junk", { repo: ["rel", "/a"] })).toEqual({ repo: ["/a"] });
	});

	it("a --config file may set it, in the right shape only", () => {
		const read = (t: string) => () => t;
		expect(readOperatorConfig("/c.json", read(JSON.stringify({ claudeConfigDirs: { repo: ["/srv/x"] } })))).toEqual({
			claudeConfigDirs: { repo: ["/srv/x"] }
		});
		expect(() => readOperatorConfig("/c.json", read('{"claudeConfigDirs":[]}'))).toThrow(
			"--config: claudeConfigDirs must be an object of agent user -> list of folders"
		);
		expect(() => readOperatorConfig("/c.json", read('{"claudeConfigDirs":{"repo":["rel"]}}'))).toThrow(
			"--config: claudeConfigDirs.repo must be a list of absolute paths"
		);
		expect(() => readOperatorConfig("/c.json", read('{"claudeConfigDirs":{"repo":"/x"}}'))).toThrow(/must be a list of absolute paths/);
		expect(() => checkClaudeConfigDirs({ "Bad Name": ["/x"] }, "x")).toThrow(/not a valid agent user name/);
	});
});

describe("planNpm (#313)", () => {
	const base = { tools: [], owners: { acme: { read: "cred:r", write: "cred:w" } } };
	const savedNpm = { token: "cred:npm-token", scopes: ["@cldmv"] };
	const saved = { ...base, npm: savedNpm };
	const opts = (extra: Partial<InstallArgs> = {}): InstallArgs => ({
		positional: [],
		nonInteractive: true,
		createAgentUser: false,
		noMcpConfig: false,
		npm: true,
		npmScopes: [],
		npmPackages: [],
		npmOrgs: [],
		cliSecrets: {},
		...extra
	});

	it("builds the block from the flags, logs the names, and rotates when a token exists", async () => {
		const plan = await planNpm({
			opts: opts({ npmScopes: ["@cldmv"], npmPackages: ["example-pkg"], npmOrgs: ["cldmv"] }),
			current: saved,
			merged: saved
		});
		expect(plan.mint).toBe(true);
		expect(plan.npm).toEqual({
			token: "cred:npm-token",
			scopes: ["@cldmv"],
			packages: ["example-pkg"],
			tokenOrgs: ["cldmv"]
		});
		expect(plan.logs[0]).toContain("rotating the npm token for @cldmv, example-pkg (plus org read-write on cldmv)");
	});

	it("logs the all-packages grant from the SAVED config when no flag is given", async () => {
		const withSaved = { ...saved, npm: { ...savedNpm, tokenPackagesAll: true } };
		const plan = await planNpm({ opts: opts(), current: withSaved, merged: withSaved });
		expect(plan.npm?.tokenPackagesAll).toBe(true);
		expect(plan.logs[0]).toContain("(all packages)");
	});

	it("--no-npm-packages-all drops the saved all-packages grant, and neither flag keeps it", async () => {
		const withSaved = { ...saved, npm: { ...savedNpm, tokenPackagesAll: true } };
		const off = await planNpm({ opts: opts({ npmPackagesAll: false }), current: withSaved, merged: withSaved });
		expect(off.npm).not.toHaveProperty("tokenPackagesAll");
		expect(off.logs[0]).not.toContain("(all packages)");
		const kept = await planNpm({ opts: opts(), current: withSaved, merged: withSaved });
		expect(kept.npm?.tokenPackagesAll).toBe(true);
	});

	it("the flag turns the grant on over a saved off/false value", async () => {
		const withFalse = { ...saved, npm: { ...savedNpm, tokenPackagesAll: false } };
		const on = await planNpm({ opts: opts({ npmPackagesAll: true }), current: withFalse, merged: withFalse });
		expect(on.npm?.tokenPackagesAll).toBe(true);
	});

	it("leaves empty scopes out of the saved block, and the @<first owner> default only applies when both lists are empty", async () => {
		const asked: string[] = [];
		const withPackages = await planNpm({
			opts: opts({ npmPackages: ["example-pkg"] }),
			current: null,
			merged: { ...base, npm: { token: "cred:npm-token" } },
			ask: async (q) => (asked.push(q), "@never")
		});
		expect(asked).toEqual([]); // no scope prompt when packages are set
		expect(withPackages.npm).toEqual({ token: "cred:npm-token", packages: ["example-pkg"] });
		const fallback = await planNpm({ opts: opts(), current: null, merged: { ...base, npm: { token: "cred:npm-token" } } });
		expect(fallback.npm?.scopes).toEqual(["@acme"]);
		expect(fallback.logs[0]).toContain("enabling for @acme");
	});

	it("prompts for scopes when nothing else sets them, and validates the answers", async () => {
		const plan = await planNpm({
			opts: opts({ nonInteractive: false }),
			current: null,
			merged: { ...base, npm: { token: "cred:npm-token" } },
			ask: async () => "@other, @two"
		});
		expect(plan.npm?.scopes).toEqual(["@other", "@two"]);
		await expect(
			planNpm({
				opts: opts({ nonInteractive: false }),
				current: null,
				merged: { ...base, npm: { token: "cred:npm-token" } },
				ask: async () => "Bad"
			})
		).rejects.toThrow(/npm scope must be a lowercase npm scope like "@acme"/);
		await expect(planNpm({ opts: opts({ npmPackages: ["Example"] }), current: null, merged: base })).rejects.toThrow(
			/npm package name must be a lowercase unscoped npm name like "example-pkg"/
		);
	});

	it("notes a rotation is needed when a --config changes the approved names without --npm", async () => {
		const plan = await planNpm({
			opts: opts({ npm: false }),
			current: saved,
			merged: { ...base, npm: { ...savedNpm, packages: ["example-pkg"] } }
		});
		expect(plan.mint).toBe(false);
		expect(plan.logs.join("\n")).toMatch(/the approved scopes or packages changed; rotate the npm token with --npm/);
	});

	it("says nothing about a rotation when the approved names are unchanged", async () => {
		const plan = await planNpm({ opts: opts({ npm: false }), current: saved, merged: saved });
		expect(plan.logs).toEqual(["  enabled for @cldmv (rotate the token with --npm)"]);
	});
});
