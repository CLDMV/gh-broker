/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/store-step.ts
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
 * The writing part of the installer's credentials step: after the first changes, the new keys are made
 * and shown, the values are collected without writing anything, and then everything is written under
 * one lock, only if the config and both storages are still as they were read.
 */
import { credentialPlan, type CredentialPlanOptions } from "./credentials.ts";
import { fileSignature, generateSeed } from "./otp.ts";
import { configChanged, withStoreLock, StoreBusy, StoreLockLost } from "./store-lock.ts";
import { textIfThere } from "./exists.ts";
import { credFile } from "./cred-files.ts";

/** Where the config and the two storages are. */
interface StorePaths {
	config: string;
	secrets: string;
	credsDir: string;
}

/** What the run is based on: the config's text and one signature per storage. */
export interface Seen {
	config: string | undefined;
	secrets: string;
	creds: string;
}

/** Two stored values that differ only in line ends at the end are one value. */
export const sameValue = (a: string, b: string): boolean => a.replace(/[\r\n]+$/, "") === b.replace(/[\r\n]+$/, "");

export const backendName = (backend: "file" | "systemd-creds"): string => (backend === "file" ? "the secrets file" : backend);

/** A look that failed. It is never taken for "not there". */
function lookFailed(path: string, err: unknown): Error {
	return new Error(`couldn't look at ${path} (${(err as NodeJS.ErrnoException).code ?? "error"}).`, { cause: err });
}

/** The text of the config, undefined when there is none. */
export function configText(path: string): string | undefined {
	try {
		return textIfThere(path);
	} catch (err) {
		throw lookFailed(path, err);
	}
}

/** A file's signature, or the code of what keeps it from being looked at: whether that matters is said where it is read. */
export function secretsSignature(file: string): string {
	try {
		return fileSignature(file);
	} catch (err) {
		return (err as NodeJS.ErrnoException).code ?? "error";
	}
}

/**
 * The signatures of the `.cred` files of the names the config uses, as {@link secretsSignature} gives them.
 * Nothing stops here: with the secrets file as storage a `.cred` may never be needed.
 */
export function credsSignature(credsDir: string, names: string[]): string {
	return names.map((name) => `${name}=${secretsSignature(credFile(credsDir, name))}`).join("\n");
}

/** What changed since `before`, or undefined. */
function changedSince(before: Seen, paths: StorePaths, names: string[]): string | undefined {
	if (configChanged(paths.config, before.config, configText)) return `the config ${paths.config}`;
	if (secretsSignature(paths.secrets) !== before.secrets) return `the secrets file ${paths.secrets}`;
	if (credsSignature(paths.credsDir, names) !== before.creds) return `the credentials folder ${paths.credsDir}`;
	return undefined;
}

/** Everything the step needs from the checks and questions made before the first change. */
export interface StoreRun {
	provider: "systemd-creds" | "file";
	paths: StorePaths;
	/** The real place of the config: the lock lies beside it. */
	configPlace: string;
	seen: Seen;
	/** Every name the config uses: what `seen` covers. */
	used: string[];
	/** The storage the service uses now, when the run stores into the other one. */
	moving?: "file" | "systemd-creds" | undefined;
	/** The names of the keys to make. */
	seedName: string | undefined;
	scrubSeedName: string | undefined;
	/** What `credentialPlan` gets; `imported` holds what was typed. */
	plan: Pick<
		CredentialPlanOptions,
		"needed" | "optional" | "cliSecrets" | "imported" | "env" | "existingFile" | "mints" | "appKeyName" | "nonInteractive"
	>;
	/** What a run that has written the config says about its own line, on success and after a later failure. */
	again?: string;
	/** Whether a `.cred` of this name is there. */
	credExists: (name: string) => boolean;
}

export interface StoreEffects {
	log: (message: string) => void;
	showKey: (seed: string, scrub: boolean) => Promise<void>;
	newSeed?: () => string;
	mint: (name: string) => Promise<string>;
	ensureCredsDir: () => void;
	replaceCred: (name: string, value: string) => void;
	/** Returns what went wrong, to be told. */
	syncCreds: () => string | undefined;
	readCred: (name: string) => string | null | undefined;
	writeDropin: (names: string[]) => void;
	/** Returns what went wrong with the sync, to be told. */
	writeSecrets: (tokens: Record<string, string>) => string | undefined;
	readSecrets: () => Record<string, string>;
	removeDropin: () => void;
	writeConfig: () => void;
	/** How long to wait for the lock, in ms (tests). */
	wait?: number;
}

/** Steps 7 and 8 of the install. Every problem throws. False: stored, but the sync of the folder failed. */
export async function storeStep(run: StoreRun, io: StoreEffects): Promise<boolean> {
	const { provider, paths, seen } = run;
	const keys: string[] = [];
	const minted: string[] = [];
	const written: string[] = [];
	let synced = true;
	let configured = false;
	const meanwhile = (): void => {
		const what = changedSince(seen, paths, run.used);
		if (what) throw new Changed(what);
	};
	try {
		meanwhile();
		const imported: Record<string, unknown> = { ...run.plan.imported };
		for (const [name, scrub] of [
			[run.seedName, false],
			[run.scrubSeedName, true]
		] as const) {
			if (name === undefined) continue;
			const seed = (io.newSeed ?? generateSeed)();
			await io.showKey(seed, scrub);
			imported[name] = seed;
			keys.push(name);
		}
		// The plan writes nothing and its lines are kept: nothing is stored yet.
		const lines: string[] = [];
		const collected = new Map<string, string>();
		const plan = credentialPlan({
			...run.plan,
			imported,
			mint: async (name) => {
				const token = await io.mint(name);
				minted.push(name);
				return token;
			},
			// Whatever had to be typed was asked before the first change.
			promptHidden: async () => "",
			log: (m) => lines.push(m)
		});
		let stored: string[] = [];
		let tokens: Record<string, string> = {};
		if (provider === "systemd-creds") {
			stored = await plan.storeSystemd({ exists: run.credExists, encrypt: (name, value) => void collected.set(name, value) });
			io.ensureCredsDir();
		} else tokens = await plan.storeFile();

		withStoreLock(
			run.configPlace,
			(check) => {
				meanwhile();
				if (provider === "systemd-creds") {
					for (const [name, value] of collected) {
						check();
						io.replaceCred(name, value);
						written.push(name);
					}
					// The renamed .cred files must survive a power cut before an equal copy is deleted.
					const failed = io.syncCreds();
					synced = !failed;
					if (failed) io.log(`  ${failed}`); // told at once: a later stop keeps the other lines back
					for (const [name, value] of collected)
						if (!sameValue(io.readCred(name) ?? "", value)) throw new Error(`${name} couldn't be read back after it was stored.`);
					check();
					io.writeDropin(stored);
					check();
					io.writeConfig();
					configured = true;
				} else {
					check();
					const failed = io.writeSecrets(tokens);
					synced = !failed;
					if (failed) io.log(`  ${failed}`);
					written.push(...Object.keys(tokens));
					const back = io.readSecrets();
					for (const [name, value] of Object.entries(tokens))
						if (back[name] !== value) throw new Error(`${name} couldn't be read back after it was stored.`);
					// the config first: without the drop-in, a config still on systemd-creds doesn't start
					check();
					io.writeConfig();
					configured = true;
					check();
					io.removeDropin();
				}
			},
			io.wait
		);
		for (const line of lines) io.log(line);
		return synced;
	} catch (err) {
		const named = err instanceof Changed || err instanceof StoreBusy || err instanceof StoreLockLost;
		if (!named && !configured && keys.length + written.length + minted.length === 0) throw err;
		const soFar = written.join(", ") || "nothing";
		const text =
			err instanceof StoreLockLost
				? [`the lock was taken over while writing; stored so far: ${soFar}. Run the command again.`]
				: named
					? [`${err.message} No credential and no config was written. Users and folders may already have been set up.`]
					: [`${(err as Error).message} Stored so far: ${soFar}.`];
		for (const name of keys)
			text.push(written.includes(name) ? `The key shown above (${name}) is stored.` : `The key shown above (${name}) is not in use.`);
		if (run.moving && !configured && keys.some((name) => written.includes(name)))
			text.push(
				`It is stored in ${backendName(provider)}, but the service still uses ${backendName(run.moving)}. Keep both entries, run the same command again and choose the one in ${backendName(provider)}.`
			);
		if (minted.some((name) => !written.includes(name)))
			text.push("The npm token created in this run isn't stored; revoke it in your npm account's Access Tokens settings.");
		if (configured && run.again) text.push(run.again);
		throw new Error(text.join(" "), { cause: err });
	}
}

export class Changed extends Error {
	constructor(what: string) {
		super(`${what} was changed meanwhile; run the command again.`);
		this.name = "Changed";
	}
}
