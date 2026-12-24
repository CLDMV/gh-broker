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
 * The part of an install before its first change: the config of this run, the secrets path, which storage
 * counts, the checks of what the files hold and every question, and after it the checks of folders and links
 * ({@link checkPlaces}), which run once the folders are set. Here only an answer in the question round
 * writes, and the encryption test makes systemd's host key on a host that has none yet.
 * `install.ts` and the tests call this same function.
 */
import { realpathSync } from "node:fs";
import { namedSecretsFile } from "../secrets.ts";
import { installPlaces } from "./places.ts";
import { namedSecretsPath, planInstallSecretsPath, secretsPathInForce } from "./secrets-path.ts";
import { buildConfig, readDeployedConfig, planNpm, type ConfigLayer, type DeployConfig } from "./config-merge.ts";
import { referencedCredNames, optionalCredNames, secretsAt } from "./secret-store.ts";
import { type InstallArgs } from "./install-args.ts";
import { seedCredName } from "./otp.ts";
import { scrubSeedCredName } from "./otp-cli.ts";
import { assertKnownSecrets, explicitValue } from "./credentials.ts";
import { credsDirOf } from "./cred-files.ts";
import { configText, type StoreRun } from "./store-step.ts";
import { dropEqualCopies, settle, storeNotes, keyNotes, SettledStop, type SettleInput } from "./stores-flow.ts";
import type { Backend } from "./stores.ts";

export const UNCHANGED = "Nothing was changed; the installed version keeps running.";

export type { Backend };

type Shared = "ask" | "choose" | "promptHidden" | "log" | "decrypt" | "testEncrypt" | "showKey" | "put" | "drop";

export interface PreflightInput extends Pick<SettleInput, Shared> {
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
	confirm: (q: string) => Promise<boolean>;
	step: (name: string) => void;
	/** Takes `secrets.leftover` out of the config. */
	forget: () => void;
	/** Whether there is a terminal to answer on. */
	tty?: boolean;
	/** Parts of an earlier install are there. */
	earlier?: boolean;
}

export interface Preflight {
	merged: DeployConfig;
	/** What the store step gets; the config's place comes from {@link checkPlaces}. */
	run: Omit<StoreRun, "configPlace">;
	/** What {@link checkPlaces} needs. */
	places: { current: ConfigLayer | null; inForce: string };
	/** The lines that follow a later stop, when the question round carried something out. */
	settledNote: string;
	/** The notes about keys, which a failed smoke test prints too. */
	keyNotes: () => string[];
	/** The lines about the storages once the install is done. */
	notes: () => string[];
	/** Deletes the equal copies, once the service has been seen to work. */
	dropCopies: () => void;
}

const PLAIN = /^[A-Za-z0-9_./:=@-]+$/;
const quoted = (arg: string): string => (PLAIN.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`);

/** This run's own line with the storage named. `--secret` pairs are left out and their names listed. */
export function commandWith(command: string[], argv: string[], provider: Backend | undefined, secretsFile?: string): string {
	const kept: string[] = [];
	const left: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--secrets-provider" || (secretsFile !== undefined && argv[i] === "--secrets-file")) i++;
		else if (argv[i] === "--secret") left.push(String(argv[++i]).split("=")[0]!);
		else kept.push(argv[i]!);
	}
	if (provider) kept.push("--secrets-provider", provider);
	if (secretsFile !== undefined) kept.push("--secrets-file", secretsFile);
	const line = [...command, "install", ...kept].map(quoted).join(" ");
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

/** Every check and question of an install. Every stop throws and says what was changed, if anything. */
export async function preflight(o: PreflightInput): Promise<Preflight> {
	try {
		return await checks(o);
	} catch (err) {
		if (err instanceof SettledStop) throw err;
		throw new Error(`${(err as Error).message}\n${UNCHANGED}`, { cause: err });
	}
}

async function checks(o: PreflightInput): Promise<Preflight> {
	const { opts, log } = o;
	const paths = { ...o.paths };
	const credsDir = credsDirOf(paths.config); // systemd-creds location
	// The text is kept before it is parsed: a change in between stops the run later.
	const seenConfig = configText(paths.config);
	const current = deployedConfig(paths.config); // null on first install
	// The path in force is the deployed config's own, read directly: --print-paths falls back to the
	// default when the config doesn't pass the loader.
	paths.secrets = secretsPathInForce(current, paths.secrets, paths.config);
	log(`  secrets: ${paths.secrets}`);

	// --- config: merge(example, current) ---
	o.step("config (example + deployed + --config + flags)");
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
	// the config still names that place and it holds something: another path would leave it unnamed
	if (next !== inForce && namedSecretsFile(current)?.key === "secrets.leftover" && secretsAt(inForce) === "something")
		throw new Error(
			`secrets.leftover names ${inForce}, which holds something, and this run names ${next}. Leave out the new path (--secrets-path, or secrets.path in the --config file), or take secrets.leftover out of the config.`
		);
	if (next !== inForce) log(`  secrets: ${next}`);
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

	// --- secrets: where every credential lives, what is open, the questions ---
	o.step("secrets");
	const needed = referencedCredNames(merged);
	for (const name of needed)
		if (Object.hasOwn(o.imported, name) && typeof o.imported[name] !== "string") throw notText(name, opts.secretsFile!);
	assertKnownSecrets(opts.cliSecrets, needed);
	const given: Record<string, string> = {};
	for (const name of needed) {
		const value = explicitValue(name, { cliSecrets: opts.cliSecrets, imported: o.imported, env: o.env });
		if (value !== undefined) given[name] = value;
	}
	const fromFile = o.operatorFile?.secrets?.provider as Backend | undefined;
	// The App private key (if config.app is ever set) is a multi-line PEM the
	// single-line prompt can't accept — it must be supplied out-of-band.
	const appKeyName = merged.app?.privateKey?.startsWith("cred:") ? merged.app.privateKey.slice("cred:".length) : undefined;
	const { states, seen, settledNote } = await settle({
		...o,
		config: merged,
		deployed: current,
		earlier: o.earlier ?? false,
		named: opts.provider ?? fromFile,
		fromFile: opts.provider ? undefined : fromFile,
		given,
		creates: npmMint ? npmTokenName : undefined,
		moved: paths.secrets !== inForce,
		paths: { config: paths.config, secrets: paths.secrets, credsDir },
		terminal: !opts.nonInteractive && (o.tty ?? true),
		appKeyName,
		line: (provider, file) => commandWith(o.command, o.argv, provider, file),
		seenConfig,
		notText: (name) => notText(name, paths.secrets).message
	});
	const provider = states.store;
	log(`  backend: ${provider}`);

	// What the store step gets: only the names the storage has after the run.
	const stays = states.credentials.filter((e) => e.has);
	const toMake = (name: string | undefined): string | undefined => stays.find((e) => e.name === name && e.source === "to be made")?.name;
	const existingFile: Record<string, string> = {};
	if (provider === "file") for (const e of states.credentials) if (e.kept !== undefined) existingFile[e.name] = e.kept;
	const values: Record<string, string> = {};
	for (const e of states.credentials) if (e.source === "answer") values[e.name] = e.value!;
	const inStorage = new Set(states.credentials.filter((e) => e.kept !== undefined || e.broken).map((e) => e.name));

	const moving = states.inUse !== undefined && states.inUse !== provider ? states.inUse : undefined;
	// after a move its values would replace what is stored, also a key made later
	const again =
		moving && opts.secretsFile ? "From now on run the install without --secrets-file: its values would replace the stored ones." : "";

	return {
		merged,
		places: { current, inForce },
		settledNote,
		dropCopies: () =>
			dropEqualCopies({
				paths: { config: paths.config, secrets: paths.secrets, credsDir },
				decrypt: o.decrypt,
				drop: o.drop,
				forget: o.forget,
				log
			}),
		keyNotes: () => keyNotes(states, { secrets: paths.secrets, credsDir }),
		notes: () => storeNotes({ config: merged, paths: { secrets: paths.secrets, credsDir }, decrypt: o.decrypt, before: states }),
		run: {
			provider,
			paths: { config: paths.config, secrets: paths.secrets, credsDir },
			seen: { config: seenConfig, ...seen },
			used: needed,
			moving,
			...(again ? { again } : {}),
			seedName: toMake(seedCredName(merged)),
			scrubSeedName: toMake(scrubSeedCredName(merged)),
			plan: {
				needed: stays.map((e) => e.name),
				optional: new Set(optionalCredNames(merged)),
				cliSecrets: opts.cliSecrets,
				imported: { ...o.imported, ...values },
				env: o.env,
				existingFile,
				mints: (name) => name === npmTokenName && npmMint,
				appKeyName,
				nonInteractive: opts.nonInteractive
			},
			credExists: (name) => inStorage.has(name)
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
	const paths = { ...ready.run.paths, secrets: ready.places.inForce };
	const { uid: svcUid, gid: svcGid } = o.service;
	// Both files the install replaces are checked here, before a key is made, a token is created or anything
	// is stored: a link that points nowhere, or sits in a folder others can write to, and a folder that can't
	// be used. The places are worked out here, once. Every later write, and the look for leftover temp files,
	// uses them; the reads open the configured path, and the write compares that with its place before it renames.
	const places = installPlaces(paths, o.trustedUid);
	const { config: configPlace } = places;
	let { secrets: secretsPlace, secretsFolderMissing } = places;
	const planned = planInstallSecretsPath({
		current,
		merged,
		printed: paths.secrets,
		configPath: paths.config,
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
