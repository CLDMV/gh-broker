/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/preflight.ts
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
 * The read-only part of an install: the config of this run, the secrets path, which storage counts, the
 * checks of what the files hold and every question, and after it the checks of folders and links
 * ({@link checkPlaces}), which run once the folders are set. Nothing on the system is changed here,
 * except that the encryption test makes systemd's host key on a host that has none yet.
 * `install.ts` and the tests call this same function.
 */
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { installPlaces } from "./places.ts";
import { namedSecretsPath, planInstallSecretsPath, secretsPathInForce } from "./secrets-path.ts";
import { buildConfig, readDeployedConfig, secretsBlock, planNpm, type ConfigLayer, type DeployConfig } from "./config-merge.ts";
import {
	readSecretsFile,
	SecretsFileError,
	secretsAdvice,
	referencedCredNames,
	optionalCredNames,
	detectSecretsProvider
} from "./secret-store.ts";
import { envSecretKey, type InstallArgs } from "./install-args.ts";
import { seedCredName, seedExists } from "./otp.ts";
import { scrubSeedCredName } from "./otp-cli.ts";
import { credentialPlan } from "./credentials.ts";
import { isThere, listIfThere } from "./exists.ts";
import { configText, credsSignature, lookFailed, secretsSignature, type StoreRun } from "./store-step.ts";

export const UNCHANGED = "Nothing was changed; the installed version keeps running.";

/** Stands for a value that is made later (a new key, the npm token). */
const LATER = "made-later";

export type Backend = "systemd-creds" | "file";

export interface PreflightInput {
	argv: string[];
	opts: InstallArgs;
	/** Tokens from `--secrets-file`. */
	imported: Record<string, unknown>;
	env: Record<string, string | undefined>;
	example: ConfigLayer;
	/** The `--config` file. */
	operatorFile: ConfigLayer | undefined;
	/** The paths the daemon printed. */
	paths: { config: string; secrets: string };
	/** How this run is started again, up to `install`. */
	command: string[];
	ask: (q: string) => Promise<string>;
	confirm: (q: string) => Promise<boolean>;
	choose: (preselect: Backend) => Promise<Backend>;
	promptHidden: (q: string) => Promise<string>;
	log: (message: string) => void;
	step: (name: string) => void;
	decrypt: (name: string, file: string) => string | null | undefined;
	/** Encrypt a short text; throws when systemd-creds can't. */
	testEncrypt: () => void;
}

export interface Preflight {
	merged: DeployConfig;
	/** What the store step gets; the config's place comes from {@link checkPlaces}. */
	run: Omit<StoreRun, "configPlace">;
	/** What {@link checkPlaces} needs. */
	places: { current: ConfigLayer | null; inForce: string };
}

const PLAIN = /^[A-Za-z0-9_./:=@-]+$/;
const quoted = (arg: string): string => (PLAIN.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`);

/** This run's own line with the storage named. `--secret` pairs are left out and their names listed. */
export function commandWith(command: string[], argv: string[], provider: Backend): string {
	const kept: string[] = [];
	const left: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--secrets-provider") i++;
		else if (argv[i] === "--secret") left.push(String(argv[++i]).split("=")[0]!);
		else kept.push(argv[i]!);
	}
	const line = [...command, "install", ...kept, "--secrets-provider", provider].map(quoted).join(" ");
	return left.length ? `\`${line}\` (and give --secret again for: ${left.join(", ")})` : `\`${line}\``;
}

/** The place to name in a `sudoedit` line, which refuses a link. Only for a message. */
function editable(path: string): string {
	try {
		return quoted(realpathSync(path));
	} catch (err) {
		// not there, or out of reach: the name as given
		if (["ENOENT", "ENOTDIR", "ELOOP", "EACCES"].includes((err as NodeJS.ErrnoException).code ?? "")) return quoted(path);
		throw err;
	}
}

function notText(name: string, file: string): Error {
	return new Error(`"${name}" in ${file} isn't a text. Correct or remove it: \`sudoedit ${editable(file)}\``);
}

/** The deployed config, or a stop that says how to go on. */
function deployedConfig(path: string): ConfigLayer | null {
	const stop = (reason: string, cause?: unknown): Error =>
		new Error(`the config ${path} can't be used (${reason}). Restore it, or correct it: \`sudoedit ${editable(path)}\``, { cause });
	let current: ConfigLayer | null;
	try {
		current = readDeployedConfig(path);
	} catch (err) {
		const message = (err as Error).message;
		throw stop(/can't be used \(([^)]*)\)/.exec(message)?.[1] ?? message, err);
	}
	const provider: unknown = current?.secrets?.provider;
	if (provider !== undefined && provider !== "file" && provider !== "systemd-creds")
		throw stop(`secrets.provider is ${JSON.stringify(provider)}`);
	return current;
}

/**
 * The plaintext secrets file ({} if none). One that is there but can't be used stops the install,
 * with advice that depends on the backend in the deployed config and on which needed credentials
 * already have a `.cred` file.
 */
function readExistingSecrets(path: string, config: ConfigLayer, credsDir: string, backend: string | undefined): Record<string, string> {
	try {
		return readSecretsFile(path);
	} catch (err) {
		if (!(err instanceof SecretsFileError)) throw err;
		const optional = new Set(optionalCredNames(config));
		const missing = referencedCredNames(config).filter((n) => {
			const file = join(credsDir, `${n}.cred`);
			try {
				return !optional.has(n) && !isThere(file);
			} catch (e) {
				throw lookFailed(file, e);
			}
		});
		const advice = secretsAdvice({ backend: backend === "file" ? "file" : "systemd-creds", reason: err.reason, missing });
		throw new Error(`${err.base} ${advice}`, { cause: err });
	}
}

/** With the file as storage, an entry that isn't a text would be lost by the next write. */
function assertTexts(path: string): void {
	const text = configText(path);
	if (text === undefined) return;
	for (const [name, value] of Object.entries(JSON.parse(text) as Record<string, unknown>))
		if (typeof value !== "string") throw notText(name, path);
}

/** Every check and question of an install. Every stop throws and says that nothing was changed. */
export async function preflight(o: PreflightInput): Promise<Preflight> {
	try {
		return await checks(o);
	} catch (err) {
		throw new Error(`${(err as Error).message}\n${UNCHANGED}`, { cause: err });
	}
}

async function checks(o: PreflightInput): Promise<Preflight> {
	const { opts, log } = o;
	const paths = { ...o.paths };
	const configDir = dirname(paths.config);
	const credsDir = join(configDir, "creds"); // systemd-creds location
	// The text is kept before it is parsed: a change in between stops the run later.
	const seenConfig = configText(paths.config);
	const current = deployedConfig(paths.config); // null on first install
	// The path in force is the deployed config's own, read directly: --print-paths falls back to the
	// default when the config doesn't pass the loader.
	paths.secrets = secretsPathInForce(current, paths.secrets, paths.config);
	log(`  secrets: ${paths.secrets}`);

	// --- config: merge(example, current) ---
	o.step("config (example + deployed + --config + flags)");
	let seenSecrets = secretsSignature(paths.secrets); // before reading, like every signature
	let existingFile = readExistingSecrets(paths.secrets, current ?? o.example, credsDir, current?.secrets?.provider);
	const built = await buildConfig({
		example: o.example,
		current,
		file: o.operatorFile,
		opts,
		nonInteractive: opts.nonInteractive,
		ask: o.ask
	});
	const merged = built.config;
	for (const n of built.notes) log(`  ${n}`);
	// --secrets-path (or secrets.path in a --config file): a file already there is read, as before. What is
	// wrong with its place is said by checkPlaces.
	const inForce = paths.secrets;
	const { next } = namedSecretsPath({ current, merged, printed: inForce, configPath: paths.config });
	if (next !== inForce) {
		log(`  secrets: ${next}`);
		seenSecrets = secretsSignature(next);
		existingFile = readExistingSecrets(next, merged, credsDir, current?.secrets?.provider);
	}
	paths.secrets = next;

	// --- npm integration (npm_scaffold): opt-in ---
	// Offered on a first interactive install; afterwards `--npm` enables it or, when it is
	// already enabled, rotates the token. Either way a new token is created by driving the
	// npm web login + token creation from here (see npm-setup.ts), unless the operator
	// supplied one through --secrets-file/env.
	o.step("npm integration");
	const npm = await planNpm({ opts, current, merged, ask: o.ask, confirmEnable: o.confirm });
	if (npm.npm) merged.npm = npm.npm;
	for (const line of npm.logs) log(line);
	const npmMint = npm.mint;
	const npmTokenName = merged.npm?.token?.startsWith("cred:") ? merged.npm.token.slice("cred:".length) : undefined;

	// --- secrets: operator chooses the backend ---
	o.step("secrets");
	const needed = referencedCredNames(merged);
	const optional = new Set(optionalCredNames(merged));
	for (const name of needed)
		if (Object.hasOwn(o.imported, name) && typeof o.imported[name] !== "string") throw notText(name, opts.secretsFile!);
	const seenCreds = credsSignature(credsDir, needed);
	const priorProvider = merged.secrets?.provider ?? "systemd-creds";
	let provider: Backend | undefined = opts.provider;
	if (!provider) {
		// An existing install already has a backend — keep it rather than asking again. Only a
		// first install (or an ambiguous one) falls through to the prompt.
		let credNames: string[];
		try {
			// No creds folder yet means nothing is encrypted on disk.
			credNames = listIfThere(credsDir)
				.filter((f) => f.endsWith(".cred"))
				.map((f) => f.slice(0, -".cred".length));
		} catch (err) {
			throw lookFailed(credsDir, err);
		}
		const detected = detectSecretsProvider({
			configured: current?.secrets?.provider,
			credNames,
			fileTokenNames: Object.keys(existingFile)
		});
		if (detected) {
			provider = detected;
			log(`  keeping existing backend: ${provider} (change it with --secrets-provider)`);
		}
	}
	if (!provider) provider = opts.nonInteractive ? priorProvider : await o.choose(priorProvider === "file" ? "file" : "systemd-creds");
	log(`  backend: ${provider}`);
	merged.secrets = secretsBlock(provider, merged.secrets);
	if (provider === "file") assertTexts(paths.secrets);

	// The App private key (if config.app is ever set) is a multi-line PEM the
	// single-line prompt can't accept — it must be supplied out-of-band.
	const appKeyName = merged.app?.privateKey?.startsWith("cred:") ? merged.app.privateKey.slice("cred:".length) : undefined;
	const credExists = (name: string): boolean => {
		const file = join(credsDir, `${name}.cred`);
		try {
			return isThere(file);
		} catch (err) {
			throw lookFailed(file, err);
		}
	};
	// OTP seed (#143) and scrub seed (design #291 §2): made on a first install and whenever none is stored,
	// never over an existing one (that is `gh-broker otp rotate` / `otp setup --scrub`). An operator-supplied
	// seed is used as is and not shown again.
	const toMake = (name: string | undefined): string | undefined => {
		if (name === undefined) return undefined;
		const supplied = opts.cliSecrets[name] || o.imported[name] || o.env[envSecretKey(name)];
		return supplied || seedExists({ name, existingFile, credFileExists: credExists }) ? undefined : name;
	};
	const seedName = toMake(seedCredName(merged));
	const scrubSeedName = toMake(scrubSeedCredName(merged));

	// What is missing is worked out by the plan itself, with nothing written, and asked for now.
	const decrypted = new Set<string>();
	const decrypt = (name: string): string | null | undefined => o.decrypt(name, join(credsDir, `${name}.cred`));
	const mints = (name: string): boolean => name === npmTokenName && npmMint;
	const later = Object.fromEntries([seedName, scrubSeedName].filter((n) => n !== undefined).map((n) => [n, LATER]));
	const shared = {
		needed,
		optional,
		cliSecrets: opts.cliSecrets,
		env: o.env,
		existingFile,
		decrypt,
		mints,
		appKeyName,
		nonInteractive: opts.nonInteractive
	};
	const dry = credentialPlan({
		...shared,
		imported: { ...o.imported, ...later },
		decrypt: (name) => {
			const value = decrypt(name);
			if (value) decrypted.add(name);
			return value;
		},
		mint: async () => LATER,
		promptHidden: o.promptHidden,
		log: () => {}
	});
	const values = new Map<string, string>();
	if (provider === "systemd-creds") await dry.storeSystemd({ exists: credExists, encrypt: (n, v) => void values.set(n, v) });
	else for (const [n, v] of Object.entries(await dry.storeFile())) values.set(n, v);
	const typed: Record<string, string> = {};
	for (const [name, value] of values)
		if (needed.includes(name) && value !== LATER && !dry.explicit(name) && !existingFile[name] && !decrypted.has(name)) typed[name] = value;

	if (provider === "systemd-creds" && values.size > 0) {
		try {
			o.testEncrypt();
		} catch (err) {
			throw new Error(
				`systemd-creds can't encrypt here (${(err as Error).message}). To keep the credentials in the secrets file instead: ${commandWith(o.command, o.argv, "file")}`,
				{ cause: err }
			);
		}
	}

	return {
		merged,
		places: { current, inForce },
		run: {
			provider,
			paths: { config: paths.config, secrets: paths.secrets, credsDir },
			seen: { config: seenConfig, secrets: seenSecrets, creds: seenCreds },
			seedName,
			scrubSeedName,
			plan: { ...shared, imported: { ...o.imported, ...typed } },
			credExists
		}
	};
}

/**
 * The checks that look at folders and links. They run where they always have: after the folders are set, and
 * before a key is made, a token is created or anything is stored.
 */
export function checkPlaces(
	ready: Preflight,
	o: {
		/** The service user's and group's ids; they exist by now. */
		service: { uid: number | undefined; gid: number | undefined };
		/** Only for tests: the user whose folders count as root's, and the places the service doesn't see. */
		trustedUid?: number;
		hidden?: string[];
	}
): { configPlace: string; secretsPlace: string | undefined; oldFileNotes: () => string[] } {
	const { current } = ready.places;
	const { merged } = ready;
	const { provider } = ready.run;
	const { credsDir } = ready.run.paths;
	const paths = { ...ready.run.paths, secrets: ready.places.inForce };
	const { uid: svcUid, gid: svcGid } = o.service;
	// Both files the install replaces are checked first, before a seed is made or a token is asked for:
	// a link that points nowhere, or sits in a folder others can write to, and a file that can't be used.
	// The places are worked out here, once. Every later write, and the look for leftover temp files, uses them; the reads open the
	// configured path, and the write compares that with its place before it renames.
	const places = installPlaces(paths, o.trustedUid);
	const { config: configPlace } = places;
	let { secrets: secretsPlace, secretsFolderMissing } = places;
	const planned = planInstallSecretsPath({
		current,
		merged,
		printed: paths.secrets,
		configPath: paths.config,
		readExisting: (file) => readExistingSecrets(file, merged, credsDir, current?.secrets?.provider),
		// Only asked for a path that isn't new: the path in force, whose place was worked out above.
		placeOf: () => secretsPlace,
		service: { ...(svcUid !== undefined ? { uid: svcUid } : {}), ...(svcGid !== undefined ? { gid: svcGid } : {}) },
		...(o.trustedUid !== undefined ? { trustedUid: o.trustedUid } : {}),
		...(o.hidden ? { hidden: o.hidden } : {})
	});
	const oldFileNotes = planned.after;
	if (planned.path !== paths.secrets) secretsFolderMissing = undefined; // it was about the old path; the new one's folder is checked above
	paths.secrets = planned.path;
	secretsPlace = planned.place;
	if (provider === "file" && secretsFolderMissing) throw secretsFolderMissing;
	return { configPlace, secretsPlace, oldFileNotes };
}
