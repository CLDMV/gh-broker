/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/stores-real.ts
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

/** The installer's real reads and writes for the credential stores (see stores.ts). Needs root and a systemd host. */
import { copyFileSync, chmodSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { StoresIo, CredsRead } from "./stores.ts";
import {
	run,
	has,
	requireGid,
	trySystemdCredDecrypt,
	systemdCredsReplace,
	ensureCredsDir,
	writeCredsDropin,
	removeCredsDropin
} from "./system.ts";
import { readSecretsFile, writeSecretsFile, SecretsFileError, assertSafeCredName } from "./secret-store.ts";
import { isThere } from "./exists.ts";
import { fsyncPath, removeLeftoverTemps, syncDirSync } from "../write-all.ts";

const DROPIN = "/etc/systemd/system/gh-broker.service.d/creds.conf";

export function realStoresIo(o: {
	filePath: string;
	/** The real place of the secrets file, worked out once for the run; undefined when its folder doesn't exist. */
	filePlace?: string | undefined;
	configDir: string;
	credsDir: string;
	svcGroup: string;
	appDir: string;
	writeConfig: () => void;
	/** Delete the plaintext secrets file. */
	removeFile: () => void;
	log: (message: string) => void;
	/** Only for tests: the places and effects that need root. */
	override?: {
		dropinPath?: string;
		decrypt?: (name: string, file: string) => string | null;
		gid?: number;
		trustedUid?: number;
		fchown?: () => void;
	};
}): StoresIo {
	const ov = o.override ?? {};
	const fileIo = ov.trustedUid !== undefined ? { trustedUid: ov.trustedUid, fchown: ov.fchown ?? ((): void => {}) } : {};
	const credFile = (name: string): string => join(o.credsDir, `${name}.cred`);
	return {
		readCreds(): CredsRead {
			let names: string[];
			try {
				names = readdirSync(o.credsDir);
			} catch (err) {
				const code = (err as NodeJS.ErrnoException).code ?? "error";
				return code === "ENOENT" ? { state: "missing" } : { state: "unreadable", code };
			}
			const values: Record<string, string | null> = {};
			for (const file of names) {
				if (!file.endsWith(".cred")) continue;
				const name = file.slice(0, -".cred".length);
				try {
					assertSafeCredName(name);
				} catch {
					continue; // a name nothing can use
				}
				// A listed `.cred` that can't be looked at (a link to a missing file, say) is not an absent one.
				try {
					statSync(credFile(name));
				} catch (err) {
					const code = (err as NodeJS.ErrnoException).code ?? "error";
					return { state: "unreadable", code: `${file}: ${code === "ENOENT" ? "a link to a file that doesn't exist" : code}` };
				}
				values[name] = (ov.decrypt ?? trySystemdCredDecrypt)(name, credFile(name));
			}
			return { state: "ok", values };
		},
		readFile() {
			try {
				statSync(o.filePath);
			} catch (err) {
				const code = (err as NodeJS.ErrnoException).code ?? "error";
				return code === "ENOENT" ? { state: "missing" } : { state: "unreadable", code };
			}
			try {
				return { state: "ok", values: readSecretsFile(o.filePath) };
			} catch (err) {
				if (!(err instanceof SecretsFileError)) throw err;
				return /^E[A-Z0-9]+$/.test(err.reason) || err.reason === "unreadable"
					? { state: "unreadable", code: err.reason }
					: { state: "broken", reason: err.reason };
			}
		},
		dropinNames() {
			const path = ov.dropinPath ?? DROPIN;
			let text: string;
			try {
				text = readFileSync(path, "utf8");
			} catch (err) {
				const code = (err as NodeJS.ErrnoException).code;
				if (code === "ENOENT") return null;
				throw new Error(`Couldn't read ${path} (${code ?? "error"}). Look at it, then run this again. Nothing was changed.`, {
					cause: err
				});
			}
			const names: string[] = [];
			for (const line of text.split("\n")) {
				const m = /^LoadCredentialEncrypted=([^:]+):/.exec(line.trim());
				if (m) names.push(m[1]!);
			}
			return names;
		},
		distExists: () => isThere(join(o.appDir, "dist", "index.mjs")),
		cryptWorks() {
			if (!has("systemd-creds")) return false;
			try {
				const enc = run("systemd-creds", ["encrypt", "--name=gh-broker-test", "-", "-"], { input: "test-value", allowFail: true });
				if (enc.status !== 0 || !enc.stdout) return false;
				const dec = run("systemd-creds", ["decrypt", "--name=gh-broker-test", "-", "-"], { input: enc.stdout, allowFail: true });
				return dec.status === 0 && dec.stdout === "test-value";
			} catch {
				return false;
			}
		},
		ensureCredsDir: () => ensureCredsDir(o.configDir, o.svcGroup),
		writeCred: (name, value) => systemdCredsReplace(name, value, credFile(name)),
		keepLostCred(name) {
			const stamp = new Date().toISOString().replace(/[-:.]/g, "");
			const copy = `${credFile(name)}.lost-${stamp}`;
			copyFileSync(credFile(name), copy);
			chmodSync(copy, 0o400);
			fsyncPath(copy);
			const e = syncDirSync(o.credsDir);
			if (e) o.log(`  ${e}`);
		},
		removeCred: (name) => rmSync(credFile(name), { force: true }),
		syncCreds: () => syncDirSync(o.credsDir),
		writeFile: (values) =>
			writeSecretsFile(
				o.filePath,
				values,
				{ gid: ov.gid ?? requireGid(o.svcGroup) },
				{ ...fileIo, ...(o.filePlace ? { place: o.filePlace } : {}) }
			),
		removeFile: o.removeFile,
		removeTemps: () => removeLeftoverTemps(o.filePath, ov.trustedUid, o.filePlace),
		writeDropin: (names) => writeCredsDropin(names, o.credsDir),
		removeDropin: () => removeCredsDropin(),
		writeConfig: o.writeConfig,
		log: o.log
	};
}
