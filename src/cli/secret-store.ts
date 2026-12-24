/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/secret-store.ts
 *	@Date: 2026-09-06T10:05:35-07:00 (1788714335)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:21:30-08:00 (1796192490)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import type { ConfigLayer } from "./config-merge.ts";
import { readFileSync, existsSync, writeFileSync, statSync, rmSync } from "node:fs";
import { removeLeftoverTemps, resolveWriteTarget, writeFileFollowingLink, type FollowIo } from "../write-all.ts";

/**
 * Write the secrets map ({ "<name>": "<token>" }) to `path` as JSON, mode 0640,
 * owned by uid:gid (root:<service-group>) so the service user reads it and the
 * agent user (not in that group, dir 0750) cannot. The file provider counterpart
 * to src/secrets.ts. Never logs a value. The file is replaced as a whole (a temp file,
 * then a rename), so a failed write leaves the old one, and a symlink at `path` is followed
 * when its folder is root's. Leftover temp files of an earlier interrupted write are removed.
 * `io.fchown` (it needs root) is injectable for tests.
 */
export function writeSecretsFile(
	path: string,
	secrets: Record<string, string>,
	{ uid = 0, gid, mode = 0o640 }: { uid?: number; gid?: number; mode?: number } = {},
	io: FollowIo = {}
): void {
	const json = JSON.stringify(secrets, null, "\t") + "\n";
	removeLeftoverTemps(path, io.trustedUid, io.place);
	writeFileFollowingLink(path, json, { mode, ...(gid !== undefined ? { uid, gid } : {}) }, io);
}

/** {@link writeSecretsFile}, giving back a folder sync that failed instead of printing it. */
export function writeSecretsNoting(
	path: string,
	tokens: Record<string, string>,
	owner: Parameters<typeof writeSecretsFile>[2],
	io: FollowIo
): string | undefined {
	let failed: string | undefined;
	writeSecretsFile(path, tokens, owner, { ...io, warn: (m) => void (failed = m) });
	return failed;
}

/** What is at a secrets file's place. A file that can't be used counts as holding something. */
export function secretsAt(path: string): "nothing" | "empty" | "something" {
	try {
		const entries = secretsEntries(path);
		if (entries === undefined) return "nothing";
		return Object.keys(entries).length ? "something" : "empty";
	} catch (err) {
		if (err instanceof SecretsFileError) return "something";
		throw err;
	}
}

/** One name out of the secrets file: read from and written to one place. The last one leaves `{}`. */
export function dropSecretsEntry(path: string, name: string, { gid }: { gid: number }, io: FollowIo = {}): void {
	const place = resolveWriteTarget(path, io.trustedUid);
	// every entry is read, so that none goes with the write
	const entries = secretsEntries(place);
	if (entries === undefined) return;
	delete entries[name];
	if (Object.values(entries).some((value) => typeof value !== "string"))
		throw new Error(`an entry of ${path} isn't a text; the file is left as it is.`);
	writeSecretsFile(path, entries as Record<string, string>, { gid }, { ...io, place });
}

/**
 * A secrets file that is there but can't be used. `reason` is an error code, "not valid JSON",
 * "not an object of names and tokens" or "only zeros"; the file's content is never repeated.
 */
export class SecretsFileError extends Error {
	readonly path: string;
	readonly reason: string;
	/** The message without the advice. */
	readonly base: string;
	constructor(path: string, reason: string, advice: string) {
		const base = `the secrets file ${path} exists but can't be used (${reason}). Nothing was changed.`;
		super(`${base} ${advice}`);
		this.name = "SecretsFileError";
		this.path = path;
		this.reason = reason;
		this.base = base;
	}
}

/** The advice for a command that doesn't know which credentials are stored where. */
export const DEFAULT_SECRETS_ADVICE = "Restore it from a copy, or run the installer, which says what is missing.";

/**
 * Every entry of the secrets file as it is written; undefined only if there is no file. A file that is
 * there but can't be read, or doesn't make sense, throws a {@link SecretsFileError}.
 */
export function secretsEntries(path: string, advice: string = DEFAULT_SECRETS_ADVICE): Record<string, unknown> | undefined {
	let text: string;
	try {
		text = String(readFileSync(path, "utf8"));
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		// Only "no such file" means absent. Any other error (a path through a file, EIO, EACCES) is not "not there".
		if (code === "ENOENT") return undefined;
		throw new SecretsFileError(path, code ?? "unreadable", advice);
	}
	if (text.length > 0 && /^\0+$/.test(text)) throw new SecretsFileError(path, "only zeros", advice);
	let v: unknown;
	try {
		v = JSON.parse(text);
	} catch {
		throw new SecretsFileError(path, "not valid JSON", advice);
	}
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new SecretsFileError(path, "not an object of names and tokens", advice);
	return v as Record<string, unknown>;
}

/**
 * Read an existing secrets file so an upgrade preserves tokens the operator isn't
 * re-entering. Returns {} only if the file is absent. A file that is there but can't be read, or
 * doesn't make sense, throws a {@link SecretsFileError}: reading it as empty would let the next
 * write replace it with a file holding only the new token.
 */
export function readSecretsFile(path: string, advice: string = DEFAULT_SECRETS_ADVICE): Record<string, string> {
	const v = secretsEntries(path, advice);
	if (v === undefined) return {};
	// Keep only non-empty string values — a non-string (number/object) must never
	// be treated as a token (it would crash encryption or be written back invalid).
	const out: Record<string, string> = {};
	for (const [name, val] of Object.entries(v)) if (typeof val === "string" && val.length > 0) out[name] = val;
	return out;
}

/**
 * Remove a plaintext secrets file — used when the operator switches to the
 * systemd-creds provider, so the tokens don't linger on disk and defeat
 * "encrypted at rest". Best-effort zero-overwrite before unlink. No-op if absent.
 */
export function removeSecretsFile(path: string): void {
	if (!existsSync(path)) return;
	try {
		writeFileSync(path, Buffer.alloc(statSync(path).size, 0));
	} catch {
		// overwrite is best-effort; unlink still happens below
	}
	rmSync(path, { force: true });
}

const SAFE_CRED_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * Constrain a credential name to a safe charset — it becomes a `.cred` filename
 * and is interpolated into a systemd drop-in line written as root, so a name with
 * path separators, "..", colons, or control characters must be rejected.
 */
export function assertSafeCredName(name: string): string {
	if (name === "." || name === ".." || !SAFE_CRED_NAME.test(name)) {
		throw new Error(`gh-broker: unsafe credential name "${name}" (allowed: letters, digits, ".", "_", "-")`);
	}
	return name;
}

/**
 * The distinct cred names a config's owners, app and ghcr owners reference (strips the "cred:"
 * prefix). Validates each name — this is the single source feeding the encrypted
 * `.cred` filenames and the systemd drop-in, so hardening here covers both.
 */
export function referencedCredNames(config: ConfigLayer): string[] {
	const names = new Set<string>();
	const add = (ref: unknown): void => {
		if (typeof ref === "string" && ref.startsWith("cred:")) names.add(assertSafeCredName(ref.slice("cred:".length)));
	};
	for (const owner of Object.values(config.owners ?? {})) {
		add(owner.read);
		add(owner.write);
	}
	if (config.app) add(config.app.privateKey);
	if (config.npm) add(config.npm.token);
	if (config.otp) add(config.otp.seed);
	// The scrub integration (design #291 §7): the scrub-only PAT and the separate scrub
	// seed, so the installer offers to set them up like every other credential.
	if (config.scrub) {
		add(config.scrub.credential);
		add(config.scrub.otpSeed);
	}
	for (const owner of Object.values(config.ghcr?.owners ?? {})) add(owner.credential);
	return [...names];
}

/**
 * The referenced cred names that are OPTIONAL: the broker hides the tools that need them
 * when they aren't stored (src/availability.ts) instead of refusing to start, so the
 * installer may skip them: the npm token, the GHCR credentials and the scrub PAT. The
 * owners' PATs and the App key stay required.
 */
export function optionalCredNames(config: ConfigLayer): string[] {
	const names: string[] = [];
	const add = (ref: unknown): void => {
		if (typeof ref === "string" && ref.startsWith("cred:")) names.push(assertSafeCredName(ref.slice("cred:".length)));
	};
	add(config.npm?.token);
	for (const owner of Object.values(config.ghcr?.owners ?? {})) add(owner.credential);
	if (config.scrub) add(config.scrub.credential);
	return names;
}
