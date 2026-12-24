/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/install-world.mts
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
 * A scratch install for the tests of the installer's checks and of its store step: real files in a scratch
 * folder, the real `parseArgs`, `preflight` and `storeStep`, and fakes for systemd-creds and the prompts.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, lstatSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../../src/cli/install-args.ts";
import { preflight, checkPlaces, type Preflight, type PreflightInput } from "../../src/cli/preflight.ts";
import type { StoreEffects, StoreRun } from "../../src/cli/store-step.ts";
import type { ConfigLayer } from "../../src/cli/config-merge.ts";

export const ME = process.getuid?.() ?? 0;
export const GID = process.getgid?.() ?? 0;
export const example: ConfigLayer = {
	listen: "agents:/run/gh-broker/agents",
	upstream: "https://api.githubcopilot.com/mcp/x/all",
	tools: [{ name: "get_me", mode: "read" }],
	owners: { acme: { read: "cred:acme-read", write: "cred:acme-write" } },
	defaultOwner: "acme"
};

export interface World {
	root: string;
	dir: string;
	etc: string;
	config: string;
	secrets: string;
	creds: string;
}

/** A new scratch install; `made` false leaves the config folder to be made. */
export function world(name: string, made = true): World {
	const root = join(process.cwd(), "tmp", name);
	mkdirSync(root, { recursive: true });
	const dir = realpathSync(mkdtempSync(join(root, "case-")));
	const etc = join(dir, "etc");
	if (made) mkdirSync(etc);
	return { root, dir, etc, config: join(etc, "config.json"), secrets: join(etc, "secrets.json"), creds: join(etc, "creds") };
}

export const drop = (name: string): void => rmSync(join(process.cwd(), "tmp", name), { recursive: true, force: true });

export function deploy(w: World, extra: ConfigLayer = {}): void {
	writeFileSync(w.config, JSON.stringify({ ...example, ...extra }));
}
export const putSecrets = (w: World, tokens: unknown): void => writeFileSync(w.secrets, JSON.stringify(tokens));
export function putCred(w: World, name: string, value: string): void {
	mkdirSync(w.creds, { recursive: true });
	writeFileSync(join(w.creds, `${name}.cred`), value);
}
/** The fake decrypt: a `.cred` holds its value, and "BAD" can't be decrypted. */
export const decrypt = (_name: string, file: string): string | null => {
	try {
		const value = readFileSync(file, "utf8");
		return value === "BAD" ? null : value;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw err;
	}
};

/** Every entry under a folder with its content, to see that nothing changed. */
export function snapshot(dir: string, prefix = ""): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of readdirSync(dir).sort()) {
		const path = join(dir, name);
		const st = lstatSync(path);
		if (st.isSymbolicLink()) out[prefix + name] = `-> ${readlinkSync(path)}`;
		else if (st.isDirectory()) {
			out[`${prefix}${name}/`] = "";
			Object.assign(out, snapshot(path, `${prefix}${name}/`));
		} else out[prefix + name] = readFileSync(path, "utf8");
	}
	return out;
}

export interface Extra extends Partial<PreflightInput> {
	/** What is typed at a prompt, by credential name. */
	typed?: Record<string, string>;
	events?: string[];
}

export function check(w: World, argv: string[], extra: Extra = {}): Promise<Preflight> {
	const { typed = {}, events = [], ...input } = extra;
	return preflight({
		argv,
		opts: parseArgs(argv),
		imported: {},
		env: {},
		example,
		operatorFile: undefined,
		paths: { config: w.config, secrets: w.secrets },
		command: ["sudo", "gh-broker"],
		ask: async (q) => (events.push(`ask ${q}`), ""),
		confirm: async (q) => (events.push(`confirm ${q}`), false),
		choose: async (preselect) => (events.push("choose"), preselect),
		promptHidden: async (q) => {
			const name = q.trim().split(" ")[0]!;
			events.push(`typed ${name}`);
			return typed[name] ?? "";
		},
		log: () => {},
		step: () => {},
		decrypt,
		testEncrypt: () => void events.push("test-encrypt"),
		showKey: async (_seed, scrub) => void events.push(scrub ? "show scrub key" : "show key"),
		forget: () => {
			events.push("forget");
			const config = JSON.parse(readFileSync(w.config, "utf8"));
			delete config.secrets.leftover;
			writeFileSync(w.config, JSON.stringify(config));
		},
		// as the real ones: nothing is written when what the answer was about has changed
		put: (deployed, name, value, unchanged) => {
			unchanged();
			events.push(`put ${name}`);
			if (deployed.secrets?.provider === "file")
				writeFileSync(w.secrets, JSON.stringify({ ...JSON.parse(readFileSync(w.secrets, "utf8")), [name]: value }));
			else putCred(w, name, value);
		},
		drop: (from, name, secrets, unchanged) => {
			unchanged();
			events.push(`drop ${from} ${name}`);
			if (from === "systemd-creds") return rmSync(join(w.creds, `${name}.cred`));
			const { [name]: _gone, ...rest } = JSON.parse(readFileSync(secrets, "utf8"));
			writeFileSync(secrets, JSON.stringify(rest));
		},
		...input
	});
}

/** The checks of folders and links, which install.ts runs once the folders are set. */
export function placed(ready: Preflight, extra: Partial<Parameters<typeof checkPlaces>[1]> = {}): ReturnType<typeof checkPlaces> {
	// the scratch folder is in the checkout, which is under /home on GitHub's runners
	return checkPlaces(ready, { service: { uid: ME, gid: GID }, trustedUid: ME, hidden: [], ...extra });
}

/** What the store step gets, after those checks. */
export const runOf = (ready: Preflight): StoreRun => ({ ...ready.run, configPlace: placed(ready).configPlace });

/** The store step's effects on the scratch install; every one is recorded. */
export function effects(w: World, ready: Preflight, events: string[] = [], over: Partial<StoreEffects> = {}): StoreEffects {
	const secrets = ready.run.paths.secrets;
	const note = (event: string): void => void events.push(event);
	return {
		log: (m) => note(`log ${m.trim()}`),
		showKey: async (_seed, scrub) => note(scrub ? "show scrub key" : "show key"),
		newSeed: () => "NEW-SEED",
		mint: async (name) => (note(`mint ${name}`), "NEW-NPM"),
		ensureCredsDir: () => void mkdirSync(w.creds, { recursive: true }),
		replaceCred: (name, value) => {
			note(`cred ${name}`);
			putCred(w, name, value);
		},
		syncCreds: () => (note("sync"), undefined),
		readCred: (name) => decrypt(name, join(w.creds, `${name}.cred`)),
		writeDropin: (names) => note(`dropin ${[...names].sort().join(",")}`),
		writeSecrets: (tokens) => {
			note("write secrets");
			writeFileSync(secrets, JSON.stringify(tokens));
			return undefined;
		},
		readSecrets: () => JSON.parse(readFileSync(secrets, "utf8")),
		removeDropin: () => note("remove dropin"),
		writeConfig: () => {
			note("write config");
			writeFileSync(w.config, JSON.stringify(ready.merged));
		},
		...over
	};
}
