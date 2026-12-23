/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/credentials.ts
 *	@Date: 2026-10-31T12:53:32-07:00 (1793476412)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:17-08:00 (1795935257)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Where each credential's value comes from, and what gets stored, for the installer's
 * secrets step. Kept out of install.ts (which needs root and a systemd host) so the
 * decisions are testable; the filesystem and systemd operations are passed in.
 *
 * Precedence for a value: explicit (--secret, then --secrets-file, then env
 * GH_BROKER_SECRET_<NAME>) → a newly created npm token (when this run creates one) → the
 * plaintext secrets file → decrypting an existing .cred → an interactive prompt. An explicit
 * value, or a newly created token, replaces a stored one (rotation); otherwise a stored value
 * is kept. Optional credentials (their tools are hidden without them) can be skipped and never
 * fail the install. Every problem throws; install.ts reports it and exits.
 */

import { envSecretKey } from "./install-args.ts";

/** Inputs to {@link credentialPlan}. */
export interface CredentialPlanOptions {
	/** every cred name the config references */
	needed: string[];
	/** the ones that may be missing */
	optional: Set<string>;
	/** --secret values */
	cliSecrets: Record<string, string>;
	/** --secrets-file contents ({} when none) */
	imported: Record<string, unknown>;
	env: Record<string, string | undefined>;
	/** current plaintext secrets file ({} when none) */
	existingFile: Record<string, string>;
	/** an existing .cred's value, if any */
	decrypt: (name: string) => string | null | undefined;
	/**
	 * The deployed config already uses systemd-creds: a `.cred` that exists wins over the same name in a
	 * plaintext file left behind, which may be older (an `otp rotate` after the switch, say).
	 */
	credWins?: boolean;
	/** whether this run creates `name` (the npm token) */
	mints: (name: string) => boolean;
	mint: (name: string) => Promise<string>;
	/** the App private key (multi-line; can't be prompted) */
	appKeyName: string | undefined;
	nonInteractive: boolean;
	promptHidden: (q: string) => Promise<string>;
	log: (m: string) => void;
}

/**
 * Whether the deployed config puts the credentials in systemd-creds. A config that names no
 * provider means systemd-creds to the daemon; no config (a first install) means nothing is stored.
 */
export function deployedUsesSystemdCreds(config: { secrets?: { provider?: string } } | null): boolean {
	if (!config) return false;
	return (config.secrets?.provider ?? "systemd-creds") === "systemd-creds";
}

export function credentialPlan(o: CredentialPlanOptions) {
	const unknown = Object.keys(o.cliSecrets).filter((n) => !o.needed.includes(n));
	if (unknown.length)
		throw new Error(`--secret names no credential this config uses: ${unknown.join(", ")} (it uses: ${o.needed.join(", ")})`);

	const explicit = (name: string): string | undefined => {
		for (const v of [o.cliSecrets[name], o.imported?.[name], o.env[envSecretKey(name)]]) {
			if (typeof v === "string" && v) return v;
		}
		return undefined;
	};
	const minting = (name: string): boolean => o.mints(name) && explicit(name) === undefined;
	/** A new value is supplied for this run, so a stored one is replaced. */
	const replaces = (name: string): boolean => explicit(name) !== undefined || minting(name);

	/** The value for `name`, or undefined for a skipped optional credential. */
	const resolve = async (name: string): Promise<string | undefined> => {
		const given = explicit(name);
		if (given) return given;
		if (minting(name)) {
			if (o.nonInteractive)
				throw new Error(
					`creating the npm token needs a browser login and prompts — run interactively, or supply an existing token via --secret, --secrets-file or env ${envSecretKey(name)}`
				);
			return o.mint(name);
		}
		// A deployed config that uses systemd-creds makes the `.cred` the newer copy.
		if (o.credWins) {
			const dec = o.decrypt(name);
			if (dec) {
				o.log(`  ${name}: migrated from systemd-creds`);
				return dec;
			}
		}
		const fromFile = o.existingFile[name];
		if (typeof fromFile === "string" && fromFile) return fromFile;
		const dec = o.decrypt(name);
		if (dec) {
			o.log(`  ${name}: migrated from systemd-creds`);
			return dec;
		}
		if (o.optional.has(name)) {
			if (o.nonInteractive) return undefined;
			return (await o.promptHidden(`  ${name} (input hidden; Enter to skip — its tools stay hidden): `)) || undefined;
		}
		if (o.nonInteractive)
			throw new Error(`missing credential "${name}" — provide via --secret, --secrets-file or env ${envSecretKey(name)}`);
		if (name === o.appKeyName) {
			throw new Error(
				`credential "${name}" is a GitHub App private key (multi-line PEM); the single-line prompt can't accept it — supply it via --secrets-file or env ${envSecretKey(name)}`
			);
		}
		const entered = await o.promptHidden(`  ${name} (input hidden): `);
		if (!entered) throw new Error(`empty value for "${name}"`);
		return entered;
	};

	const skipped = (name: string): void =>
		o.log(`  ${name}: not stored — its tools stay hidden until it is (re-run the installer to add it)`);
	const replacedNote = (name: string): void => {
		if (minting(name))
			o.log(`  note: the previous ${name} is still valid until it expires — revoke it in your npm account's Access Tokens settings`);
	};

	/**
	 * systemd-creds backend. Returns the names that end up stored: only those go into the
	 * LoadCredentialEncrypted= drop-in, since a line for a missing file stops the unit.
	 */
	const storeSystemd = async (io: {
		exists: (name: string) => boolean;
		encrypt: (name: string, value: string) => void;
	}): Promise<string[]> => {
		const stored: string[] = [];
		for (const name of o.needed) {
			const existed = io.exists(name);
			// A plaintext entry (file → creds migration) or a new value re-encrypts; otherwise keep.
			// With systemd-creds in force a `.cred` that decrypts is the newer copy; one that doesn't is
			// replaced from the plaintext value, which may be the last copy.
			const keep = !o.existingFile[name] || (o.credWins === true && Boolean(o.decrypt(name)));
			if (existed && keep && !replaces(name)) {
				o.log(`  ${name}: existing systemd-creds kept`);
				stored.push(name);
				continue;
			}
			// Only a missing optional cred can resolve to nothing here: a re-encrypt always has a
			// value (the explicit one, the new npm token, or the plaintext entry).
			const value = await resolve(name);
			if (value === undefined) {
				skipped(name);
				continue;
			}
			io.encrypt(name, value);
			stored.push(name);
			o.log(`  ${name}: ${existed ? "rotated" : "encrypted"} (systemd-creds)`);
			if (existed) replacedNote(name);
		}
		return stored;
	};

	/** file backend: the token map to write. */
	const storeFile = async (): Promise<Record<string, string>> => {
		const tokens: Record<string, string> = { ...o.existingFile };
		if (o.credWins) {
			// systemd-creds is in force: its values are newer than a plaintext file left behind.
			for (const name of o.needed) {
				const dec = replaces(name) ? undefined : o.decrypt(name);
				if (dec) tokens[name] = dec;
			}
		}
		for (const name of o.needed) {
			if (tokens[name] && !replaces(name)) continue;
			const had = Boolean(tokens[name]);
			// As above, only a missing optional cred can resolve to nothing.
			const value = await resolve(name);
			if (value === undefined) {
				skipped(name);
				continue;
			}
			tokens[name] = value;
			if (had) replacedNote(name);
		}
		return tokens;
	};

	return { explicit, replaces, resolve, storeSystemd, storeFile };
}
