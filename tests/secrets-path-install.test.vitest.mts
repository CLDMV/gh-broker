/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/secrets-path-install.test.vitest.mts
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
 * `--secrets-path` through the installer's own functions (#429): the real `parseArgs`, `buildConfig`,
 * `planInstallSecretsPath` (the function `install.ts` calls), `credentialPlan().storeFile()` and
 * `writeSecretsFile`, and the daemon's own `loadSecretStore` for the read. One claim: what the
 * service reads at the config's path is what this run stored. Real files in a scratch folder.
 */
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../src/cli/install-args.ts";
import { buildConfig, readDeployedConfig, secretsBlock, type ConfigLayer } from "../src/cli/config-merge.ts";
import { credentialPlan } from "../src/cli/credentials.ts";
import { planInstallSecretsPath, realSecretsPathIo, secretsPathInForce } from "../src/cli/secrets-path.ts";
import { loadConfig } from "../src/config.ts";
import { readSecretsFile, referencedCredNames, optionalCredNames, writeSecretsFile } from "../src/cli/secret-store.ts";
import { resolveWriteTarget } from "../src/write-all.ts";
import { loadSecretStore } from "../src/secrets.ts";

const ROOT = join(process.cwd(), "tmp", "secrets-path-install-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const ME = process.getuid?.() ?? 0;
const GID = process.getgid?.() ?? 0;
const CONFIG_PATH = "/etc/example/config.json";
const example: ConfigLayer = {
	listen: "agents:/run/gh-broker/agents",
	upstream: "https://api.githubcopilot.com/mcp/x/all",
	tools: [{ name: "get_me", mode: "read" }],
	owners: { acme: { read: "cred:acme-read", write: "cred:acme-write" } },
	defaultOwner: "acme"
};

let dir = "";
let oldPath = "";
let newPath = "";
beforeEach(() => {
	dir = mkdtempSync(join(ROOT, "case-"));
	mkdirSync(join(dir, "old"));
	mkdirSync(join(dir, "new"));
	oldPath = join(dir, "old", "secrets.json");
	newPath = join(dir, "new", "secrets.json");
});

type Run = {
	argv: string[];
	deployed?: ConfigLayer | null;
	/** secrets.path from a --config file instead of the flag */
	file?: ConfigLayer;
	/** this process's own uid is the one that may own a link's folder (root's role) */
	linkOwner?: number;
	/** the path the daemon prints (the default) */
	printed?: string;
};

/** One install run's secrets-path and storing steps, as install.ts wires them. */
async function install({ argv, deployed = null, file, linkOwner = ME, printed = oldPath }: Run) {
	const opts = parseArgs(["-y", ...argv]);
	const { config: merged } = await buildConfig({ example, current: deployed, file, opts, nonInteractive: true, ask: async () => "" });
	const provider = "file" as const;
	merged.secrets = secretsBlock(provider, merged.secrets);
	const planned = planInstallSecretsPath({
		current: deployed,
		merged,
		printed,
		configPath: CONFIG_PATH,
		readExisting: (f) => readSecretsFile(f),
		placeOf: () => resolveWriteTarget(deployed?.secrets?.path ?? printed, linkOwner),
		service: { uid: ME, gid: GID },
		trustedUid: linkOwner,
		// the scratch folder is in the checkout, which is under /home on GitHub's runners
		hidden: []
	});
	const plan = credentialPlan({
		needed: referencedCredNames(merged),
		optional: new Set(optionalCredNames(merged)),
		cliSecrets: opts.cliSecrets,
		imported: {},
		env: {},
		existingFile: planned.existingFile,
		decrypt: () => undefined,
		mints: () => false,
		mint: async () => "",
		appKeyName: undefined,
		nonInteractive: true,
		promptHidden: async () => "",
		log: () => {}
	});
	// As install.ts does: the place from the plan is handed to the write.
	writeSecretsFile(planned.path, await plan.storeFile(), { gid: GID }, { trustedUid: ME, fchown: () => {}, place: planned.place! });
	return { merged, planned };
}

/** What the daemon reads at the path the config names. */
const serviceReads = (merged: ConfigLayer, name: string): string =>
	loadSecretStore({ ...merged, secrets: { provider: "file", path: merged.secrets!.path } } as never).resolve(`cred:${name}`);

const given = ["--secret", "acme-read=NEW-R", "--secret", "acme-write=NEW-W"];

describe("what the service reads at the config's path is what this run stored", () => {
	it("a first install", async () => {
		const { merged } = await install({ argv: ["--secrets-provider", "file", "--secrets-path", newPath, ...given] });
		expect(merged.secrets!.path).toBe(newPath);
		expect(serviceReads(merged, "acme-read")).toBe("NEW-R");
		expect(serviceReads(merged, "acme-write")).toBe("NEW-W");
	});

	it("a file already at the new path: its other tokens stay and the one not given is kept", async () => {
		writeFileSync(newPath, JSON.stringify({ "acme-read": "OLD-R", "zzz-other": "KEEP" }));
		const { merged } = await install({ argv: ["--secrets-provider", "file", "--secrets-path", newPath, "--secret", "acme-write=NEW-W"] });
		expect(serviceReads(merged, "acme-read")).toBe("OLD-R");
		expect(serviceReads(merged, "acme-write")).toBe("NEW-W");
		expect(JSON.parse(readFileSync(newPath, "utf8"))["zzz-other"]).toBe("KEEP");
	});

	it("a switch from systemd-creds: the leftover at the old path is unchanged and named", async () => {
		writeFileSync(oldPath, '{"acme-read": "LEFT"}');
		const deployed: ConfigLayer = { ...example, secrets: { provider: "systemd-creds" } };
		const { merged, planned } = await install({ argv: ["--secrets-provider", "file", "--secrets-path", newPath, ...given], deployed });
		expect(readFileSync(oldPath, "utf8")).toBe('{"acme-read": "LEFT"}');
		expect(planned.after()).toEqual([
			`note: The service now reads ${newPath}. ${oldPath} is still there and may hold tokens. Before you remove it, make sure it isn't the same file under another name.`
		]);
		expect(serviceReads(merged, "acme-read")).toBe("NEW-R");
	});

	it("the old name is a link to the new file, with a new value given", async () => {
		writeFileSync(newPath, '{"acme-read": "OLD-R", "acme-write": "OLD-W"}');
		symlinkSync(newPath, oldPath);
		const deployed: ConfigLayer = { ...example, secrets: { provider: "file", path: oldPath } };
		const { merged, planned } = await install({ argv: ["--secrets-path", newPath, "--secret", "acme-read=NEW-R"], deployed });
		expect(serviceReads(merged, "acme-read")).toBe("NEW-R");
		expect(readSecretsFile(oldPath)["acme-read"]).toBe("NEW-R");
		expect(lstatSync(oldPath).isSymbolicLink()).toBe(true);
		expect(planned.after()).toEqual([]);
	});

	it("a linked folder on the path: the old name reads the new value, and there is no note", async () => {
		mkdirSync(join(dir, "real"));
		writeFileSync(join(dir, "real", "secrets.json"), '{"acme-read": "OLD-R", "acme-write": "OLD-W"}');
		symlinkSync(join(dir, "real"), join(dir, "via"));
		const inForce = join(dir, "real", "secrets.json");
		const deployed: ConfigLayer = { ...example, secrets: { provider: "file", path: inForce } };
		const { merged, planned } = await install({
			argv: ["--secrets-path", join(dir, "via", "secrets.json"), "--secret", "acme-read=NEW-R"],
			deployed,
			printed: inForce
		});
		expect(serviceReads(merged, "acme-read")).toBe("NEW-R");
		expect(readSecretsFile(inForce)["acme-read"]).toBe("NEW-R");
		expect(planned.after()).toEqual([]);
	});

	it("an old file that is gone after the write: no note", async () => {
		const { planned } = await install({ argv: ["--secrets-provider", "file", "--secrets-path", newPath, ...given] });
		expect(planned.after()).toEqual([]);
	});

	it("an old file that can't be read stops the run, in every mode, and prints nothing from it", async () => {
		writeFileSync(oldPath, "not json SECRET-TEXT");
		for (const deployed of [
			{ ...example, secrets: { provider: "systemd-creds" } },
			{ ...example, secrets: { provider: "file", path: oldPath } }
		] as ConfigLayer[]) {
			const err = await install({ argv: ["--secrets-provider", "file", "--secrets-path", newPath, ...given], deployed }).then(
				() => null,
				(e: Error) => e
			);
			expect(err?.message).toContain(`${oldPath} exists but can't be used`);
			expect(err?.message).not.toContain("SECRET-TEXT");
		}
		expect(realSecretsPathIo.entries(oldPath)).toBe("unreadable");
	});

	it("the old name is a hard link of the new file: the new path has the new value, the old name is named after the write", async () => {
		writeFileSync(newPath, '{"acme-read": "OLD-R", "acme-write": "OLD-W"}');
		linkSync(newPath, oldPath);
		const deployed: ConfigLayer = { ...example, secrets: { provider: "file", path: oldPath } };
		const { merged, planned } = await install({ argv: ["--secrets-path", newPath, "--secret", "acme-read=NEW-R"], deployed });
		expect(serviceReads(merged, "acme-read")).toBe("NEW-R");
		expect(readSecretsFile(oldPath)["acme-read"]).toBe("OLD-R");
		expect(planned.after().join("\n")).toMatch(/is still there and may hold tokens|looks like the same file/);
	});

	it("secrets.path from --config instead of the flag", async () => {
		const { merged } = await install({ argv: ["--secrets-provider", "file", ...given], file: { secrets: { path: newPath } } });
		expect(merged.secrets!.path).toBe(newPath);
		expect(serviceReads(merged, "acme-read")).toBe("NEW-R");
	});

	it("a relative secrets.path from --config is refused", async () => {
		await expect(
			install({ argv: ["--secrets-provider", "file", ...given], file: { secrets: { path: "rel/secrets.json" } } })
		).rejects.toThrow(
			/secrets\.path must be an absolute path, got "rel\/secrets\.json"\. The service reads it as \/rel\/secrets\.json\. Write the full path in the --config file, or give --secrets-path, then run this again\./
		);
	});

	it("a relative secrets.path in the deployed config names the deployed config as the place to correct", async () => {
		const deployed: ConfigLayer = { ...example, secrets: { provider: "file", path: "rel/secrets.json" } };
		await expect(install({ argv: [...given], deployed })).rejects.toThrow(/Write the full path in \/etc\/example\/config\.json, then/);
	});

	it("an installed config whose path has a .. part is used as it stands: the same real file is written and read, no note", async () => {
		mkdirSync(join(dir, "old"), { recursive: true });
		const odd = `${dir}/old/../old/secrets.json`;
		writeFileSync(join(dir, "old", "secrets.json"), '{"acme-read": "OLD-R", "acme-write": "OLD-W"}');
		const deployed: ConfigLayer = { ...example, secrets: { provider: "file", path: odd } };
		const { merged, planned } = await install({ argv: ["--secret", "acme-read=NEW-R"], deployed, printed: odd });
		expect(planned.path).toBe(odd);
		expect(planned.place).toBe(join(dir, "old", "secrets.json"));
		expect(serviceReads(merged, "acme-read")).toBe("NEW-R");
		expect(readSecretsFile(join(dir, "old", "secrets.json"))["acme-write"]).toBe("OLD-W");
		expect(planned.after()).toEqual([]);
	});

	it("a new path with a .. part is refused before anything is changed", async () => {
		await expect(
			install({ argv: ["--secrets-provider", "file", "--secrets-path", `${dir}/new/../new/secrets.json`, ...given] })
		).rejects.toThrow(/has a \.\. part; give the path without \.\. \./);
	});

	it.each([
		["file", "--secrets-path"],
		["file", "--config"],
		["systemd-creds", "--secrets-path"],
		["systemd-creds", "--config"]
	] as const)("a relative path installed with %s, and another one from %s: stops, nothing is written", async (provider, by) => {
		const deployed: ConfigLayer = { ...example, secrets: { provider, path: "rel/secrets.json" } };
		const run = { argv: ["--secrets-provider", "file", ...given], deployed };
		await expect(
			install(
				by === "--config" ? { ...run, file: { secrets: { path: newPath } } } : { ...run, argv: [...run.argv, "--secrets-path", newPath] }
			)
		).rejects.toThrow(
			/got "rel\/secrets\.json"\. The service reads it as \/rel\/secrets\.json\. Write the full path in \/etc\/example\/config\.json, then/
		);
		expect(existsSync(newPath)).toBe(false);
	});

	it("a .. part from --config is refused like one from --secrets-path", async () => {
		await expect(
			install({ argv: ["--secrets-provider", "file", ...given], file: { secrets: { path: `${dir}/new/../new/secrets.json` } } })
		).rejects.toThrow(/has a \.\. part; give the path without \.\. \./);
	});

	it("an installed .. path and the plain name of the same file: goes on, writes at the plain name, no note", async () => {
		const odd = `${dir}/old/../old/secrets.json`;
		writeFileSync(oldPath, '{"acme-read": "OLD-R", "acme-write": "OLD-W"}');
		const deployed: ConfigLayer = { ...example, secrets: { provider: "file", path: odd } };
		const { merged, planned } = await install({ argv: ["--secrets-path", oldPath, "--secret", "acme-read=NEW-R"], deployed, printed: odd });
		expect(planned.path).toBe(oldPath);
		expect(serviceReads(merged, "acme-read")).toBe("NEW-R");
		expect(planned.after()).toEqual([]);
	});

	it("an empty secrets.path is no path: the run goes on with the path in force", async () => {
		const { planned } = await install({ argv: ["--secrets-provider", "file", ...given], file: { secrets: { path: "" } } });
		expect(planned.path).toBe(oldPath);
		expect(planned.place).toBe(oldPath);
	});

	it("a link at the new path in a folder that isn't root's is refused", async () => {
		writeFileSync(join(dir, "real.json"), "{}");
		symlinkSync(join(dir, "real.json"), newPath);
		await expect(install({ argv: ["--secrets-provider", "file", "--secrets-path", newPath, ...given], linkOwner: ME + 1 })).rejects.toThrow(
			/is a link in a folder that others can write to/
		);
		expect(readFileSync(join(dir, "real.json"), "utf8")).toBe("{}");
	});

	it("file in force and another path: it stops, and both files are as they were", async () => {
		writeFileSync(oldPath, '{"acme-read": "OLD-R"}');
		writeFileSync(newPath, '{"acme-read": "OTHER"}');
		const deployed: ConfigLayer = { ...example, secrets: { provider: "file", path: oldPath } };
		await expect(install({ argv: ["--secrets-path", newPath, ...given], deployed })).rejects.toThrow(/The installer doesn't touch /);
		expect(readFileSync(oldPath, "utf8")).toBe('{"acme-read": "OLD-R"}');
		expect(readFileSync(newPath, "utf8")).toBe('{"acme-read": "OTHER"}');
	});

	it("a folder others can write to is refused before anything is written", async () => {
		chmodSync(join(dir, "new"), 0o777);
		await expect(install({ argv: ["--secrets-provider", "file", "--secrets-path", newPath, ...given] })).rejects.toThrow(
			/can be changed by other users/
		);
	});
});

describe("a deployed config the loader refuses", () => {
	it("still names the secrets path, where the daemon would print the default", () => {
		const file = join(dir, "config.json");
		writeFileSync(file, JSON.stringify({ ...example, tools: [], secrets: { provider: "file", path: oldPath } }));
		expect(() => loadConfig(file)).toThrow("config.tools: must be a non-empty array");
		expect(secretsPathInForce(readDeployedConfig(file), newPath, file)).toBe(oldPath);
	});

	it("stops the run when it isn't JSON at all", () => {
		const file = join(dir, "config.json");
		writeFileSync(file, "nope");
		expect(() => readDeployedConfig(file)).toThrow("exists but can't be used (not valid JSON)");
	});

	it("is read for the path before the users and folders step", () => {
		const read = (file: string): string => readFileSync(join(process.cwd(), "src", "cli", file), "utf8");
		expect(read("preflight.ts")).toContain(
			"paths.secrets = secretsPathInForce(readDeployedConfig(paths.config), paths.secrets, paths.config);"
		);
		const src = read("install.ts");
		expect(src.indexOf("await preflight(")).toBeGreaterThan(-1);
		expect(src.indexOf("await preflight(")).toBeLessThan(src.indexOf("ensureServiceUser("));
	});
});

describe("install.ts uses the result", () => {
	const squash = (t: string): string => t.replace(/\s+/g, " ").trim();
	const src = readFileSync(join(process.cwd(), "src", "cli", "install.ts"), "utf8");
	const pre = readFileSync(join(process.cwd(), "src", "cli", "preflight.ts"), "utf8");

	it("passes exactly these arguments to planInstallSecretsPath", () => {
		const start = pre.indexOf("planInstallSecretsPath({");
		const end = pre.indexOf("\n\t});", start);
		expect(start).toBeGreaterThan(-1);
		expect(squash(pre.slice(start, end + "\n\t});".length))).toBe(
			squash(`planInstallSecretsPath({
				current,
				merged,
				printed: paths.secrets,
				configPath: paths.config,
				readExisting: (file) => {
					seenSecrets = secretsSignature(file);
					return readExistingSecrets(file, merged, credsDir, current?.secrets?.provider);
				},
				// Only asked for a path that isn't new: the path in force, whose place was worked out above.
				placeOf: () => secretsPlace,
				toBeMade: places.toBeMade,
				service: { ...(svcUid !== undefined ? { uid: svcUid } : {}), ...(svcGid !== undefined ? { gid: svcGid } : {}) },
				...(o.trustedUid !== undefined ? { trustedUid: o.trustedUid } : {}),
				...(o.hidden ? { hidden: o.hidden } : {})
			});`)
		);
	});

	it("takes the path and the file read from it, after the config is merged and before the plan", () => {
		expect(pre).toContain("paths.secrets = planned.path;");
		expect(pre).toContain("secretsPlace = planned.place;");
		expect(pre).toContain("secretsFolderMissing = undefined;");
		expect(pre).toContain("existingFile = planned.existingFile;");
		expect(pre).toContain("const oldFileNotes = planned.after;");
		expect(pre.indexOf("planInstallSecretsPath({")).toBeGreaterThan(pre.indexOf("await buildConfig("));
		expect(pre.indexOf("planInstallSecretsPath({")).toBeLessThan(pre.indexOf("credentialPlan({"));
		expect(src).toContain("paths.secrets = ready.secrets;");
	});

	it("prints the notes about the old file last, after the restart and the smoke tests, and never after a failed run", () => {
		const loop = src.indexOf("for (const note of oldFileNotes()) log(`  ${note}`);");
		expect(loop).toBeGreaterThan(-1);
		expect(src.indexOf("for (const note of oldFileNotes())", loop + 1)).toBe(-1);
		expect(src.match(/oldFileNotes\(\)/g)?.length).toBe(1);
		expect(loop).toBeGreaterThan(src.indexOf("restartService();"));
		expect(loop).toBeGreaterThan(src.indexOf("smokeAgent(name, merged, dep)"));
		expect(loop).toBeGreaterThan(src.indexOf('die("smoke test failed (see above)")'));
		expect(loop).toBeGreaterThan(src.indexOf("gh-broker installed."));
		expect(src.slice(loop)).not.toContain("die(");
	});
});
