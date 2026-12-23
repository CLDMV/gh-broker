/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/store-secrets.ts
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
 * The installer's storing step, in an order where nothing old goes before the new is in place:
 * the credentials are written to the new backend and checked, then the config that names the
 * backend is written, and only then is the old backend's copy removed. A crash at any point
 * leaves the credentials in at least one place the config in force can use. Every effect is
 * passed in, so a test can stop it after each step.
 */

/** The credential plan's storing functions (src/cli/credentials.ts). */
export interface StorePlan {
	storeSystemd(io: { exists: (name: string) => boolean; encrypt: (name: string, value: string) => void }): Promise<string[]>;
	storeFile(): Promise<Record<string, string>>;
}

export interface StoreSecretsIo {
	ensureCredsDir(): void;
	credExists(name: string): boolean;
	/** Encrypt into a side file and rename it over the `.cred`. */
	encrypt(name: string, value: string): void;
	/** The decrypted value of a `.cred`, or null if it can't be read. */
	decrypt(name: string): string | null;
	/** Sync the credentials folder, so the renamed `.cred` files survive a power cut. */
	syncCreds(): void;
	writeDropin(names: string[]): void;
	writeSecrets(tokens: Record<string, string>): void;
	/** Writes the config that names the backend. */
	writeConfig(): void;
	/** Whether the plaintext secrets file is there. */
	plaintextExists(): boolean;
	/** Overwrite and delete the plaintext secrets file. */
	removePlaintext(): void;
	/** Remove leftover temp files of the secrets file. */
	removeLeftovers(): void;
	removeDropin(): void;
	log(message: string): void;
}

const strip = (v: string): string => v.replace(/\r?\n$/, "");

export async function storeSecrets({
	provider,
	plan,
	io
}: {
	provider: "systemd-creds" | "file";
	plan: StorePlan;
	io: StoreSecretsIo;
}): Promise<void> {
	if (provider === "systemd-creds") {
		io.ensureCredsDir();
		const written = new Map<string, string>();
		const stored = await plan.storeSystemd({
			exists: (name) => io.credExists(name),
			encrypt: (name, value) => {
				io.encrypt(name, value);
				written.set(name, value);
			}
		});
		// Each credential just encrypted is decrypted again and compared before the old copy is
		// given up: a difference stops the install with the plaintext file untouched.
		for (const [name, value] of written) {
			const back = io.decrypt(name);
			if (back === null || strip(back) !== strip(value))
				throw new Error(
					`the encrypted credential "${name}" doesn't decrypt to the value that was stored; nothing was removed. Run the installer again.`
				);
		}
		io.syncCreds(); // the credentials are on disk before the config or the plaintext file changes
		io.writeDropin(stored);
		io.writeConfig();
		// Only now that the config names systemd-creds: leftovers, then the plaintext file, which would
		// defeat "encrypted at rest". Leftovers go outside the existence check, since a first write that
		// died leaves only the temp file.
		io.removeLeftovers();
		if (io.plaintextExists()) {
			io.removePlaintext();
			io.log("  removed plaintext secrets file (now using systemd-creds)");
		}
		return;
	}
	io.writeSecrets(await plan.storeFile());
	io.writeConfig();
	io.removeDropin(); // no systemd-creds delivery under the file provider
}
