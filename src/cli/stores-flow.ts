/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/stores-flow.ts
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
 * The part of the installer that turns the merged config, the flags, `--secrets-file` and the
 * environment into the inputs of the store steps in stores.ts. `install.ts` and the tests call these
 * same functions, so what the tests check is what the installer does.
 */
import { referencedCredNames, optionalCredNames } from "./secret-store.ts";
import { seedCredName } from "./otp.ts";
import { scrubSeedCredName } from "./otp-cli.ts";
import { secretsBlock, type ConfigLayer, type DeployConfig } from "./config-merge.ts";
import { envSecretKey } from "./install-args.ts";
import {
	findStores,
	checkStores,
	needsSeed,
	StoresStop,
	type Backend,
	type Checked,
	type Found,
	type GivenValues,
	type StoresIo
} from "./stores.ts";

/** Printed after a refusal: `gh-broker upgrade` prints an install line of its own. */
export const UPGRADE_LINE = "If gh-broker upgrade started this, use one of these commands in place of the install line it prints next.";

export interface FlowInput {
	io: StoresIo;
	filePath: string;
	credsDir: string;
	/** The deployed config, or null on a first install. */
	current: ConfigLayer | null;
	/** The config this run will write. `secrets` is set by {@link chooseStores}. */
	merged: DeployConfig;
	opts: {
		provider?: Backend;
		nonInteractive: boolean;
		secretsPath?: string;
		cliSecrets: Record<string, string>;
		useCopy?: string[];
		deleteCopy?: string[];
		replaceLost?: boolean;
	};
	/** Tokens from `--secrets-file`. */
	imported: Record<string, unknown>;
	env: Record<string, string | undefined>;
	/** The names of the other flags of this run, without values. */
	flagNames: string[];
	fromGlobal: boolean;
	/** Where the secrets file is when the config names no `secrets.path`. */
	defaultPath?: string;
	/** The question about the backend; the answer the config names is preselected. */
	choose: (preselect: Backend) => Promise<Backend>;
	log: (message: string) => void;
}

/** Step 1, and the `secrets` block of the config this run writes. Throws {@link StoresStop}. */
export async function chooseStores(i: FlowInput): Promise<Found> {
	const named = i.merged.secrets?.provider;
	const preselect: Backend = named === "file" ? "file" : "systemd-creds";
	const found = await findStores({
		io: i.io,
		filePath: i.filePath,
		credsDir: i.credsDir,
		hasConfig: i.current !== null,
		deployedProvider: i.current?.secrets?.provider,
		deployedNames: i.current ? referencedCredNames(i.current) : [],
		deployedOptional: i.current ? optionalCredNames(i.current) : [],
		deployedSeeds: i.current ? [seedCredName(i.current), scrubSeedCredName(i.current)].filter((n): n is string => Boolean(n)) : [],
		...(i.opts.provider ? { provider: i.opts.provider } : {}),
		interactive: !i.opts.nonInteractive,
		chooseBackend: async () => (i.opts.nonInteractive ? preselect : await i.choose(preselect)),
		log: i.log
	});
	// A `secrets.path` only belongs to the file provider. One that comes from the deployed config is dropped on a
	// switch; one given in this run is refused, since the operator asked for both.
	// The paths are compared as text only to see whether this one comes from the installed config.
	const path = i.merged.secrets?.path;
	if (found.provider !== "file" && path) {
		if (i.opts.secretsPath || path !== i.current?.secrets?.path)
			throw new StoresStop(
				`secrets.path (${path}) is only used by the "file" provider — use --secrets-provider file, or drop the path. Nothing was changed.`
			);
		const { path: _dropped, ...rest } = i.merged.secrets!;
		i.merged.secrets = secretsBlock(found.provider, rest);
	} else i.merged.secrets = secretsBlock(found.provider, i.merged.secrets);
	return found;
}

/** Step 2: every stop. `npmToken` is the name of the npm token if this run creates a new one. */
export function checkRun(found: Found, i: FlowInput, npmToken?: string): Checked {
	const needed = referencedCredNames(i.merged);
	const appRef = i.merged.app?.privateKey;
	const appKey = typeof appRef === "string" && appRef.startsWith("cred:") ? appRef.slice("cred:".length) : undefined;
	const given = needed.filter((n) => Boolean(i.opts.cliSecrets[n]) || Boolean(i.imported[n]) || Boolean(i.env[envSecretKey(n)]));
	if (npmToken && !given.includes(npmToken) && !i.opts.useCopy?.includes(npmToken)) {
		if (i.opts.nonInteractive)
			throw new StoresStop(
				`creating the npm token needs a browser login and prompts. Run interactively, or supply an existing token via --secret, --secrets-file or env ${envSecretKey(npmToken)}. Nothing was changed.`
			);
		given.push(npmToken);
	}
	return checkStores(found, {
		needed,
		optional: optionalCredNames(i.merged),
		seeds: [seedCredName(i.merged), scrubSeedCredName(i.merged)].filter((n): n is string => Boolean(n)),
		given,
		cliNames: Object.keys(i.opts.cliSecrets),
		...(appKey ? { appKey } : {}),
		useCopy: i.opts.useCopy ?? [],
		deleteCopy: i.opts.deleteCopy ?? [],
		replaceLost: i.opts.replaceLost === true,
		command: { nonInteractive: i.opts.nonInteractive, otherFlags: i.flagNames, fromGlobal: i.fromGlobal },
		ownPath: i.defaultPath !== undefined && i.filePath !== i.defaultPath
	});
}

/** Ask for every value that has to be typed. An empty answer for a required one stops the run. */
async function askValues(c: Checked, i: FlowInput, promptHidden: (q: string) => Promise<string>): Promise<Record<string, string>> {
	const typed: Record<string, string> = {};
	if (i.opts.nonInteractive) return typed;
	const { needed, optional, seeds, given, useCopy, appKey } = c.need;
	for (const n of needed) {
		if (seeds.includes(n) || given.includes(n) || useCopy.includes(n) || c.existingFile[n] || c.hasCred(n)) continue;
		if (optional.includes(n)) {
			const value = await promptHidden(`  ${n} (input hidden; Enter to skip — its tools stay hidden): `);
			if (value) typed[n] = value;
			continue;
		}
		if (n === appKey)
			throw new StoresStop(
				`${n} is the App private key and can't be typed. Give it with --secrets-file or ${envSecretKey(n)}. Nothing was changed.`
			);
		const value = await promptHidden(`  ${n} (input hidden): `);
		if (!value) throw new StoresStop(`empty value for "${n}". Nothing was changed.`);
		typed[n] = value;
	}
	return typed;
}

/**
 * Every check and every question about the credential stores, before anything on the system changes.
 * `install.ts` (through preflight.ts) and the tests call this.
 */
export async function checkBeforeChanges(
	i: FlowInput,
	o: {
		/** set when the folder of the secrets file doesn't exist and isn't made by this run */
		folderMissing?: Error | undefined;
		/** the npm step; gives the name of the npm token if this run creates a new one */
		npm?: () => Promise<string | undefined>;
		promptHidden: (q: string) => Promise<string>;
	}
): Promise<{ found: Found; checked: Checked; npmToken: string | undefined }> {
	const found = await chooseStores(i);
	i.log(`  backend: ${found.provider}`);
	if (found.provider === "file" && o.folderMissing) throw o.folderMissing;
	const npmToken = await o.npm?.();
	const checked = checkRun(found, i, npmToken);
	checked.typed = await askValues(checked, i, o.promptHidden);
	return { found, checked, npmToken };
}

/** The values the run was given, for the seed decision and the credential plan. */
export const givenValues = (i: FlowInput): GivenValues => ({ cliSecrets: i.opts.cliSecrets, imported: i.imported, env: i.env });

/** The seeds this run has to make: the main one and the scrub one, each only when none is given or stored. */
export function seedsToMake(c: Checked, i: FlowInput): { seed?: string; scrub?: string } {
	const seed = seedCredName(i.merged);
	const scrub = scrubSeedCredName(i.merged);
	const g = givenValues(i);
	return { ...(needsSeed(c, seed, g) ? { seed: seed! } : {}), ...(needsSeed(c, scrub, g) ? { scrub: scrub! } : {}) };
}
