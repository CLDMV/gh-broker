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
 * The read-only part of an install: the places of the two files, the config of this run, the secrets
 * path, the credential stores, every check and every question. Nothing on the system is changed here.
 * `install.ts` and the tests call this same function.
 */
import { dirname, join } from "node:path";
import { installPlaces, type InstallPlaces } from "./places.ts";
import { planInstallSecretsPath, secretsPathInForce } from "./secrets-path.ts";
import { buildConfig, readDeployedConfig, planNpm, type ConfigLayer, type DeployConfig } from "./config-merge.ts";
import type { InstallArgs } from "./install-args.ts";
import type { Checked, Found } from "./stores.ts";
import { checkBeforeChanges, type FlowInput } from "./stores-flow.ts";
import { realStoresIo } from "./stores-real.ts";

/** The flags that the printed commands carry themselves, or that don't have to be repeated. */
const OWN_FLAGS = new Set(["--use-copy", "--delete-copy", "--replace-lost", "--secrets-provider", "--non-interactive"]);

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
	appDir: string;
	svcGroup: string;
	/** The service user's ids, when it exists already. */
	service: { uid?: number; gid?: number };
	fromGlobal: boolean;
	ask: (q: string) => Promise<string>;
	confirm: (q: string) => Promise<boolean>;
	choose: FlowInput["choose"];
	promptHidden: (q: string) => Promise<string>;
	log: (message: string) => void;
	step: (name: string) => void;
	writeConfig: (merged: DeployConfig, place: string) => void;
	/** Delete the plaintext secrets file. */
	removeFile: () => void;
	/** Only for tests: what needs root, or a folder outside /home. */
	override?: {
		trustedUid?: number;
		hidden?: string[];
		stores?: Parameters<typeof realStoresIo>[0]["override"];
	};
}

export interface Preflight {
	/** The path of the secrets file for this run. */
	secrets: string;
	places: InstallPlaces;
	merged: DeployConfig;
	flow: FlowInput;
	found: Found;
	checked: Checked;
	npmMint: boolean;
	npmTokenName: string | undefined;
	/** What to say about an old secrets file, asked after the install. */
	oldFileNotes: () => string[];
}

export async function preflight(o: PreflightInput): Promise<Preflight> {
	const { opts, log } = o;
	const paths = { ...o.paths };
	const trustedUid = o.override?.trustedUid;
	const configDir = dirname(paths.config);
	// The path in force is the deployed config's own, read directly: --print-paths falls back to the
	// default when the config doesn't pass the loader.
	paths.secrets = secretsPathInForce(readDeployedConfig(paths.config), paths.secrets, paths.config);
	log(`  secrets: ${paths.secrets}`);

	// --- config: merge(example, current) ---
	o.step("config (example + deployed + --config + flags)");
	// Both files the install replaces are checked first, before a seed is made or a token is asked for:
	// a link that points nowhere, or sits in a folder others can write to, and a file that can't be used.
	// The places are worked out here, once. Every later write, and the look for leftover temp files, uses them; the reads open the
	// configured path, and the write compares that with its place before it renames.
	const places = installPlaces(paths, trustedUid);
	const { config: configPlace } = places;
	let { secrets: secretsPlace, secretsFolderMissing } = places;
	const current = readDeployedConfig(paths.config); // null on first install
	const credsDir = join(configDir, "creds"); // systemd-creds location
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
	// --secrets-path (or secrets.path in a --config file): the file is written where the new config
	// says, whole, and a file already there is read first.
	const svcUid = o.service.uid;
	const svcGid = o.service.gid;
	// What a test passes in place of what needs root.
	const own = o.override ?? {};
	// The stores step reads the file and says what is wrong with it, so nothing is read here.
	const planned = planInstallSecretsPath({
		current,
		merged,
		printed: paths.secrets,
		configPath: paths.config,
		readExisting: () => ({}),
		// Only asked for a path that isn't new: the path in force, whose place was worked out above.
		placeOf: () => secretsPlace,
		toBeMade: places.toBeMade,
		service: { ...(svcUid !== undefined ? { uid: svcUid } : {}), ...(svcGid !== undefined ? { gid: svcGid } : {}) },
		...(own.trustedUid !== undefined ? { trustedUid: own.trustedUid } : {}),
		...(own.hidden ? { hidden: own.hidden } : {})
	});
	const oldFileNotes = planned.after;
	if (planned.path !== paths.secrets) {
		log(`  secrets: ${planned.path}`);
		secretsFolderMissing = undefined; // it was about the old path; the new one's folder is checked above
	}
	paths.secrets = planned.path;
	secretsPlace = planned.place;

	// --- the credential stores: which one is in force, and every check (read-only) ---
	const flagNames = [...new Set(o.argv.filter((a) => a.startsWith("--")).map((a) => a.split("=")[0]!))].filter((a) => !OWN_FLAGS.has(a));
	// An agent user given without a flag has to be named in a printed command too.
	if (opts.positional.length > 0 && !opts.agentUser) flagNames.push("--agent-user");
	const stores = realStoresIo({
		filePath: paths.secrets,
		configDir,
		credsDir,
		svcGroup: o.svcGroup,
		appDir: o.appDir,
		filePlace: secretsPlace,
		writeConfig: () => o.writeConfig(merged, configPlace),
		removeFile: o.removeFile,
		log,
		...(own.stores ? { override: own.stores } : {})
	});
	const flow: FlowInput = {
		io: stores,
		filePath: paths.secrets,
		defaultPath: join(configDir, "secrets.json"),
		credsDir,
		current,
		merged,
		opts,
		imported: o.imported,
		env: o.env,
		flagNames,
		fromGlobal: o.fromGlobal,
		choose: o.choose,
		log
	};
	let npmMint = false;
	const npmName = (): string | undefined => (merged.npm?.token?.startsWith("cred:") ? merged.npm.token.slice("cred:".length) : undefined);
	const { found, checked } = await checkBeforeChanges(flow, {
		folderMissing: secretsFolderMissing,
		promptHidden: o.promptHidden,
		// --- npm integration (npm_scaffold): opt-in ---
		// Offered on a first interactive install; afterwards `--npm` enables it or, when it is
		// already enabled, rotates the token. Either way a new token is created by driving the
		// npm web login + token creation from here (see npm-setup.ts), unless the operator
		// supplied one through --secrets-file/env.
		npm: async () => {
			o.step("npm integration");
			const plan = await planNpm({ opts, current, merged, ask: o.ask, confirmEnable: o.confirm });
			if (plan.npm) merged.npm = plan.npm;
			for (const line of plan.logs) log(line);
			npmMint = plan.mint;
			return npmMint ? npmName() : undefined;
		}
	});
	return { secrets: paths.secrets, places, merged, flow, found, checked, npmMint, npmTokenName: npmName(), oldFileNotes };
}
