/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/secrets.ts
 *	@Date: 2026-07-07T00:24:51-07:00 (1783409091)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:21-08:00 (1795935261)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config, SecretStore } from "./types.ts";
import { resolveSecretsPath } from "./paths.ts";
import { ghcrCredRefs } from "./verbs/ghcr/config.ts";

const CRED_PREFIX = "cred:";

/** The storage a config names: nothing named means systemd-creds. */
export function backendOf(config: { secrets?: Config["secrets"] | undefined } | null | undefined): "systemd-creds" | "file" {
	return config?.secrets?.provider ?? "systemd-creds";
}

/**
 * The secrets file a config itself names, and by which entry: `secrets.path`, else `secrets.leftover` while the
 * config names systemd-creds. With the secrets file as the storage a leftover entry doesn't count.
 */
export function namedSecretsFile(
	config: { secrets?: Config["secrets"] | undefined } | null | undefined
): { key: "secrets.path" | "secrets.leftover"; path: string } | undefined {
	const given = (path: unknown): path is string => typeof path === "string" && path !== "";
	const { path, leftover } = config?.secrets ?? {};
	if (given(path)) return { key: "secrets.path", path };
	return backendOf(config) === "systemd-creds" && given(leftover) ? { key: "secrets.leftover", path: leftover } : undefined;
}

/** A stored value as it is used: one line end doesn't count, and what is empty then is no value. */
export function tokenFrom(stored: string): string | undefined {
	return stored.replace(/\r?\n$/, "") || undefined;
}

/**
 * Loads PATs from the configured secret store and returns a resolver mapping
 * "cred:<name>" refs to token values. Never writes or logs a token.
 *
 * Provider seam (chosen at install time, recorded in config.secrets.provider):
 *   - "systemd-creds" (default) — tokens are systemd-encrypted, host/TPM-bound
 *     `.cred` files delivered via LoadCredentialEncrypted into $CREDENTIALS_DIRECTORY
 *     (memory-only, service-user-readable). Encrypted at rest; not portable.
 *   - "file" — a JSON `{ "<name>": "<token>" }` map at an agent-unreadable path.
 *     Plaintext at rest (perms only); portable and platform-neutral.
 *
 * Both keep tokens off any agent-readable path — the agent boundary is filesystem
 * perms either way. See docs/deploy-architecture.md.
 */
export function loadSecretStore(config: Config): SecretStore {
	const provider = config.secrets?.provider ?? "systemd-creds";
	switch (provider) {
		case "systemd-creds":
			return systemdCredsStore(config);
		case "file":
			return fileStore(config);
		default:
			throw new Error(`secrets: unknown provider "${provider}" (expected "systemd-creds" or "file")`);
	}
}

const SAFE_CRED_NAME = /^[A-Za-z0-9._-]+$/;

/** A store over a reader that throws for a missing/empty credential. */
function storeFrom(read: (name: string) => string): SecretStore {
	return {
		resolve: (ref) => read(credName(ref)),
		has: (ref) => {
			const name = credName(ref);
			try {
				read(name);
				return true;
			} catch {
				return false;
			}
		}
	};
}

/**
 * Credential names become filesystem path components (`join(dir, name)`) and are
 * interpolated into systemd drop-in lines, so constrain them to a safe charset —
 * no path separators, "..", colons, or control characters — to prevent reads
 * outside $CREDENTIALS_DIRECTORY and malformed drop-ins.
 */
function assertSafeName(name: string): string {
	if (name === "." || name === ".." || !SAFE_CRED_NAME.test(name)) {
		throw new Error(`secrets: unsafe credential name "${name}" (allowed: letters, digits, ".", "_", "-")`);
	}
	return name;
}

export function credName(ref: string): string {
	if (!ref.startsWith(CRED_PREFIX)) throw new Error(`secrets: bad credential ref "${ref}"`);
	return assertSafeName(ref.slice(CRED_PREFIX.length));
}

/**
 * Eagerly read every REQUIRED credential (the owners' PATs, the App key) so a missing token
 * fails at startup, not on first request. Optional credentials (the npm token, the GHCR
 * credentials, the OTP seed) are only
 * format-checked here: when one isn't stored, the tools that need it are hidden instead
 * (see availability.ts), and the rest of the broker runs normally.
 */
function validateRefs(config: Config, read: (name: string) => string): void {
	for (const [owner, creds] of Object.entries(config.owners)) {
		for (const ref of [creds.read, creds.write]) {
			if (!ref.startsWith(CRED_PREFIX)) throw new Error(`secrets: owner "${owner}" ref must be "cred:<name>", got "${ref}"`);
			read(assertSafeName(ref.slice(CRED_PREFIX.length)));
		}
	}
	if (config.app) {
		// The App key is a secret too — it must be a cred: ref, never inlined in the
		// token-free config. Reject a non-cred ref rather than silently accepting it.
		if (!config.app.privateKey.startsWith(CRED_PREFIX)) {
			throw new Error(`secrets: config.app.privateKey must be a "cred:<name>" ref, got "${config.app.privateKey}"`);
		}
		read(assertSafeName(config.app.privateKey.slice(CRED_PREFIX.length)));
	}
	if (config.npm) {
		if (!config.npm.token.startsWith(CRED_PREFIX))
			throw new Error(`secrets: config.npm.token must be a "cred:<name>" ref, got "${config.npm.token}"`);
		assertSafeName(config.npm.token.slice(CRED_PREFIX.length));
	}
	// GHCR credentials are optional too: format-checked here, and the ghcr_* tools are hidden
	// while none is stored (availability.ts).
	for (const ref of ghcrCredRefs(config.ghcr)) credName(ref);
	// The OTP seed is optional as well: without it the gated tools are hidden (availability.ts).
	if (config.otp) credName(config.otp.seed);
	// The scrub credential and seed (design #291 §7) are optional the same way: format-checked
	// here, and the scrub tool is hidden while either isn't stored (availability.ts).
	if (config.scrub) {
		credName(config.scrub.credential);
		credName(config.scrub.otpSeed);
	}
}

/** The names the service reads when it starts: without one of them it doesn't come up. */
export function startCredNames(config: Config): string[] {
	const names: string[] = [];
	validateRefs(config, (name) => (names.push(name), ""));
	return names;
}

/** systemd-creds provider: read decrypted creds from $CREDENTIALS_DIRECTORY. */
function systemdCredsStore(config: Config): SecretStore {
	const dir = process.env.CREDENTIALS_DIRECTORY;
	if (!dir) {
		throw new Error(
			"secrets: $CREDENTIALS_DIRECTORY unset — the systemd-creds provider needs LoadCredentialEncrypted= (run under systemd)"
		);
	}
	const cache = new Map<string, string>();
	const read = (name: string): string => {
		const cached = cache.get(name);
		if (cached !== undefined) return cached;
		let val: string | undefined;
		try {
			val = tokenFrom(readFileSync(join(dir, name), "utf8"));
		} catch (err) {
			throw new Error(`secrets: credential "${name}" not available: ${(err as Error).message}`, { cause: err });
		}
		if (!val) throw new Error(`secrets: credential "${name}" is empty`);
		cache.set(name, val);
		return val;
	};
	validateRefs(config, read);
	return storeFrom(read);
}

/** file provider: read tokens from a JSON `{ "<name>": "<token>" }` map. */
function fileStore(config: Config): SecretStore {
	const path = resolveSecretsPath(config.secrets?.path);
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch (err) {
		throw new Error(`secrets: cannot read/parse secrets file ${path}: ${(err as Error).message}`, { cause: err });
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error(`secrets: ${path} must be a JSON object of { "<name>": "<token>" }`);
	}
	const map = raw as Record<string, unknown>; // read once into memory; never re-read or write

	const read = (name: string): string => {
		const val = map[name];
		if (typeof val !== "string") throw new Error(`secrets: credential "${name}" missing or empty in ${path}`);
		// Normalize like the systemd-creds provider: strip a single trailing newline
		// (common when a token is copy/pasted into the JSON) so it isn't silently
		// mismatched at auth time. A value that is only a newline then reads as empty.
		const token = tokenFrom(val);
		if (!token) throw new Error(`secrets: credential "${name}" missing or empty in ${path}`);
		return token;
	};
	validateRefs(config, read);
	return storeFrom(read);
}
