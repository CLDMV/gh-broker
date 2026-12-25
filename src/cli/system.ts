/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/system.ts
 *	@Date: 2026-09-06T10:05:35-07:00 (1788714335)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:18-08:00 (1795935258)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	chmodSync,
	chownSync,
	lstatSync,
	cpSync,
	rmSync,
	renameSync,
	realpathSync,
	copyFileSync,
	openSync,
	readSync,
	closeSync,
	fstatSync,
	constants
} from "node:fs";
import { join, dirname } from "node:path";
import { NODE_PATH } from "./agents.ts";
import { fsyncPath, resolveWriteTarget, writeFileFollowingLink, type FollowIo } from "../write-all.ts";
import { copyRuntimeDeps, runtimeDepDirs } from "./runtime-deps.ts";

/** The directory the broker's node (NODE_PATH) lives in: root:root 0755, never service-user-owned. */
export const NODE_LINK_DIR = dirname(NODE_PATH);

/** spawnSync wrapper: throws on non-zero unless opts.allowFail. Returns the result. */
/** Options for {@link run}: any spawnSync option, plus `allowFail`. */
export type RunOptions = Partial<SpawnSyncOptionsWithStringEncoding> & { allowFail?: boolean };

export function run(cmd: string, args: string[] = [], opts: RunOptions = {}): SpawnSyncReturns<string> {
	const r = spawnSync(cmd, args, { encoding: "utf8", ...opts });
	if (r.error) throw new Error(`${cmd}: ${r.error.message}`);
	if (r.status !== 0 && !opts.allowFail) {
		throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}: ${(r.stderr || r.stdout || "").trim()}`);
	}
	return r;
}

export function has(cmd: string): boolean {
	return spawnSync("sh", ["-c", `command -v ${cmd} >/dev/null 2>&1`]).status === 0;
}
export function isRoot(): boolean {
	return typeof process.getuid === "function" && process.getuid() === 0;
}

/**
 * The user's `getent passwd` line, where only exit code 2 (not found) means there is no such user. Any other
 * failure is thrown: a user that can't be looked up may well exist.
 */
export function passwdEntry(name: string): string | undefined {
	const r = run("getent", ["passwd", name], { allowFail: true });
	if (r.status === 0) return r.stdout;
	if (r.status === 2) return undefined;
	const how = r.status === null ? `was stopped by ${r.signal}` : `exited ${r.status}`;
	throw new Error(`could not look up the user "${name}" (getent passwd ${how})`);
}
export function userExists(name: string): boolean {
	return passwdEntry(name) !== undefined;
}
export function groupExists(name: string): boolean {
	return run("getent", ["group", name], { allowFail: true }).status === 0;
}
export function gidOf(name: string): number | undefined {
	const r = run("getent", ["group", name], { allowFail: true });
	if (r.status !== 0) return undefined;
	const gid = Number(r.stdout.split(":")[2]);
	return Number.isFinite(gid) ? gid : undefined;
}
export function uidOf(name: string): number | undefined {
	const r = run("id", ["-u", name], { allowFail: true });
	if (r.status !== 0) return undefined;
	const uid = Number(r.stdout.trim());
	return Number.isFinite(uid) ? uid : undefined;
}

/**
 * gidOf/uidOf that throw a clear error when the name can't be resolved. Used
 * wherever ownership is set, so a broken getent/id lookup fails fast instead of
 * silently leaving a path with the wrong owner/group (or running chown NaN:NaN).
 */
export function requireGid(name: string): number {
	const gid = gidOf(name);
	if (gid === undefined) throw new Error(`gh-broker install: cannot resolve gid for group "${name}"`);
	return gid;
}
export function requireUid(name: string): number {
	const uid = uidOf(name);
	if (uid === undefined) throw new Error(`gh-broker install: cannot resolve uid for user "${name}"`);
	return uid;
}

export function ensureGroup(name: string): void {
	if (!groupExists(name)) run("groupadd", ["--system", name]);
}
/** Create the dedicated service user + its group (idempotent). Agents get their own groups (ensureAgentGroup). */
export function ensureServiceUser(svcUser: string, svcGroup: string): void {
	ensureGroup(svcGroup);
	if (!userExists(svcUser)) {
		run("useradd", [
			"--system",
			"--gid",
			svcGroup,
			"--home-dir",
			"/nonexistent",
			"--shell",
			"/usr/sbin/nologin",
			"--comment",
			"CLDMV gh-broker service",
			svcUser
		]);
	}
}

/** Register an agent: its `gh-broker-agent-<user>` group with exactly the service user and the agent as members (idempotent). */
export function ensureAgentGroup(user: string, svcUser = "gh-broker"): void {
	const group = `gh-broker-agent-${user}`;
	ensureGroup(group);
	// Set the member list outright, so an extra member left in the group is removed.
	run("gpasswd", ["--members", `${svcUser},${user}`, group]);
}

/**
 * Unregister an agent: empty its group, which the broker then ignores. The group itself is kept,
 * because processes the agent already has running keep its gid; deleting the group would free
 * that gid for the next agent's group, and those processes could reach the new agent's socket.
 */
export function removeAgentGroup(user: string): void {
	const group = `gh-broker-agent-${user}`;
	if (groupExists(group)) run("gpasswd", ["--members", "", group]);
}

/** Create a plain unprivileged agent user with a home + login shell, and no sudo. */
export function createAgentUser(name: string): void {
	run("useradd", ["--create-home", "--shell", "/bin/bash", name]);
}

/**
 * Migrate a token from the legacy systemd-creds store: decrypt the host-bound
 * `<name>.cred` (as root, same host) into plaintext for the new secrets file.
 * Returns the token, or null if there's nothing to migrate (file absent, no
 * systemd-creds, wrong host/name → can't decrypt). Never logs the value.
 */
export function trySystemdCredDecrypt(name: string, credFile: string): string | null {
	if (!existsSync(credFile) || !has("systemd-creds")) return null;
	try {
		const r = run("systemd-creds", ["decrypt", `--name=${name}`, credFile, "-"], { allowFail: true });
		if (r.status !== 0) return null;
		const val = r.stdout.replace(/\r?\n$/, "");
		return val || null;
	} catch {
		return null;
	}
}

/** Encrypt a token into a host-bound `.cred` (systemd-creds), 0400 root:root. */
export function systemdCredsEncrypt(name: string, plaintext: string, credFile: string): void {
	run("systemd-creds", ["encrypt", `--name=${name}`, "-", credFile], { input: plaintext });
	chmodSync(credFile, 0o400);
	chownSync(credFile, 0, 0);
}

/**
 * Encrypt a token into `<credFile>.new` and rename it over the `.cred`, so a failed encrypt
 * leaves the old credential and the one in the drop-in whole. The folder is synced by the caller
 * once all credentials are in place.
 */
export function systemdCredsReplace(name: string, plaintext: string, credFile: string): void {
	const next = `${credFile}.new`;
	rmSync(next, { force: true });
	try {
		systemdCredsEncrypt(name, plaintext, next);
		fsyncPath(next); // on disk before it replaces the old one
	} catch (err) {
		rmSync(next, { force: true });
		throw err;
	}
	renameSync(next, credFile);
}

/** Ensure the creds dir exists (0750 root:group) for the systemd-creds provider. */
export function ensureCredsDir(configDir: string, svcGroup: string): void {
	mkdirp(join(configDir, "creds"), 0o750, 0, requireGid(svcGroup));
}

/**
 * Write a unit drop-in with LoadCredentialEncrypted lines for the given creds, and reload. It is written
 * as a whole (a temp file, then a rename), as the config is, so a failed write leaves the old drop-in.
 */
export function writeCredsDropin(names: string[], credsDir: string, unitName = "gh-broker.service"): void {
	const dir = `/etc/systemd/system/${unitName}.d`;
	mkdirp(dir, 0o755, 0, 0);
	const lines = ["[Service]", ...names.map((n) => `LoadCredentialEncrypted=${n}:${join(credsDir, `${n}.cred`)}`), ""];
	const file = join(dir, "creds.conf");
	const place = resolveWriteTarget(file);
	// A link to /dev/null masks a drop-in, and a rename would replace the device itself.
	const there = lstatSync(place, { throwIfNoEntry: false });
	if (there && !there.isFile()) throw new Error(`${file} means ${place}, which isn't a file; nothing was written there.`);
	writeFileFollowingLink(file, lines.join("\n"), { mode: 0o644 }, { place });
	run("systemctl", ["daemon-reload"]);
}

/** Remove the creds drop-in (used when switching to the file provider), and reload. */
export function removeCredsDropin(unitName = "gh-broker.service"): void {
	const f = `/etc/systemd/system/${unitName}.d/creds.conf`;
	// existsSync says false for every error, so a "no" is checked: only a drop-in that doesn't exist is left.
	let there: unknown = existsSync(f);
	if (!there) {
		try {
			there = lstatSync(f);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
	}
	if (there) {
		rmSync(f, { force: true });
		run("systemctl", ["daemon-reload"]);
	}
}

/** The effects for {@link ensureBrokerNodeLink}: where to look for nodes and how to run, hash and download one. Every network/process effect is injected so tests never touch either. */
export interface NodeSourceDeps {
	/** The minimum node version the package needs, parsed from engines.node by the caller. */
	floor: string;
	/** PATH directories, in order — ALL of them, not just the first hit. */
	pathDirs: () => string[];
	/** nvm roots to look under for `versions/node` version directories (`vX/bin/node`; $NVM_DIR, /usr/local/nvm, root's ~/.nvm — never other users' homes). */
	nvmDirs: () => string[];
	/** List a directory's entries (the nvm `v*` version directories); [] when it can't be read. */
	listVersions: (dir: string) => string[];
	/** Run a node binary's `--version` (short timeout); rejects when the binary fails to run. */
	version: (bin: string) => Promise<string>;
	/** Download the latest LTS node into `dest` (verified against the release's SHASUMS256.txt) and report the version and source. */
	download: (dest: string) => Promise<string>; // the source description for the one-line verdict; the binary itself reports its version
	log: (m: string) => void;
}

/** One semver literal out of an engines range (">=22.0.0", "^22.0.0" → "22.0.0"; the first literal is the minimum). */
export function nodeFloorMin(range: string): string {
	const m = /\d+\.\d+\.\d+/.exec(range);
	if (!m) throw new Error(`cannot parse a node version out of "${range}"`);
	return m[0]!;
}

/** `v22.12.0` (or with surrounding whitespace) → `22.12.0`; anything else a node could print is rejected. */
const normalizeVersion = (v: string): string => {
	const m = /^v?(\d+\.\d+\.\d+)/.exec(v.trim());
	if (!m) throw new Error(`not a node version: "${v}"`);
	return m[1]!;
};

const versionParts = (v: string): [number, number, number] => {
	const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v);
	if (!m) throw new Error(`not a node version: "${v}"`);
	return [Number(m[1]!), Number(m[2]!), Number(m[3]!)];
};
const compareVersions = (a: string, b: string): number => {
	const [a1, a2, a3] = versionParts(a);
	const [b1, b2, b3] = versionParts(b);
	return a1 - b1 || a2 - b2 || a3 - b3;
};
/** Only even (LTS) majors count; an odd major is ignored even when it is the highest. */
const isEvenMajor = (v: string): boolean => versionParts(v)[0]! % 2 === 0;

/**
 * A candidate must be a root-owned, non-group/world-writable REGULAR file, and every directory
 * from it up to / must be root-owned and not group/world writable: the installer runs the
 * candidate as root (its --version) and installs it as the broker's node, so a user-writable
 * binary or ancestor would hand the broker's node to whoever owns the directory. The realpath is
 * checked, so a symlink resolving into a user's home is caught by its ancestor. Throws with the
 * reason; the caller skips the candidate with one logged line.
 */
const vetNodePath = (bin: string): string => {
	const real = realpathSync(bin);
	// Open before checking, O_NOFOLLOW: the descriptor pins the inode, so the file cannot be
	// swapped between the checks and the ELF read, and a last-moment symlink swap is refused.
	const fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		const st = fstatSync(fd);
		if (!st.isFile()) throw new Error("not a regular file");
		if (st.uid !== 0) throw new Error(`owned by uid ${st.uid}, not root`);
		if ((st.mode & 0o022) !== 0) throw new Error("is group/world writable");
		// and it must actually be an ELF binary: a root-owned shell wrapper could exec an unvetted
		// node from anywhere — read straight from the pinned descriptor
		const magic = Buffer.alloc(4);
		readSync(fd, magic, 0, 4, 0);
		if (!magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) throw new Error("is not an ELF binary");
	} finally {
		closeSync(fd);
	}
	for (let dir = dirname(real); ; dir = dirname(dir)) {
		const d = lstatSync(dir);
		if (d.uid !== 0) throw new Error(`sits under ${dir}, owned by uid ${d.uid}`);
		if ((d.mode & 0o022) !== 0) throw new Error(`sits under ${dir}, which is group/world writable`);
		if (dir === "/") break;
	}
	return real;
};

/**
 * The broker's own node (NODE_PATH, the one binary every agent's bridge runs): ensure its
 * directory is root:root 0755 — creating it when missing, refusing one root didn't create (its
 * contents may be someone else's, and the service user must never be able to swap the binary the
 * bridges run) — then put a root-owned COPY of a qualifying node there, replacing it atomically
 * (write to a temp file, run its --version, rename over the final name) so a running bridge keeps
 * the old inode while the new one lands. A copy, not a symlink: a link into nvm is only as safe
 * as whoever owns the target and dangles when that version is removed. Candidates, in order: every
 * `node` on PATH (all PATH entries), the system nvm roots, the node running the installer;
 * download is the fallback. Only even (LTS) majors at or above the floor count, and a candidate's
 * version is read by RUNNING it, never from its path — and never before the candidate has been
 * vetted: every candidate is a root-owned, non-group/world-writable regular file under root-owned,
 * non-group/world-writable directories all the way to /, or it is skipped with a logged reason
 * (root must not execute a user's binary to learn its version). An existing working copy is
 * replaced only by a strictly newer version — the same version is kept whatever its sha256 — and
 * the copy itself is re-checked before the rename: exactly the expected version, an even major,
 * at or above the floor, never below a running copy. Nothing under /usr/local/bin is touched:
 * binaries there are left for whatever may rely on them.
 */
export async function ensureBrokerNodeLink(nodeBin: string, deps: NodeSourceDeps): Promise<void> {
	// The directories ABOVE the node dir matter as much as the dir itself: a user-owned or
	// group/world-writable /usr/local/lib would let its owner replace whatever we create inside.
	for (let parent = dirname(NODE_LINK_DIR); ; parent = dirname(parent)) {
		let d: { uid: number; mode: number };
		try {
			d = lstatSync(parent);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			continue; // missing: the recursive mkdir below creates it root-owned
		}
		if (d.uid !== 0 || (d.mode & 0o022) !== 0)
			throw new Error(
				`${NODE_LINK_DIR} sits under ${parent}, owned by uid ${d.uid} with mode ${(d.mode & 0o777).toString(8)}; its parents must be root-owned and not group/world writable. Fix it by hand: sudo chown root:root ${parent} && sudo chmod 755 ${parent}`
			);
		if (parent === "/") break;
	}
	let dir: { uid: number; gid: number; mode: number; isDirectory: () => boolean } | undefined;
	try {
		dir = lstatSync(NODE_LINK_DIR);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
	if (dir === undefined) {
		mkdirSync(NODE_LINK_DIR, { recursive: true, mode: 0o755 });
		chmodSync(NODE_LINK_DIR, 0o755); // mkdirSync's mode is umask-masked; this one is not
		chownSync(NODE_LINK_DIR, 0, 0);
	} else {
		const mode = dir.mode & 0o777;
		if (!dir.isDirectory())
			throw new Error(
				`${NODE_LINK_DIR} exists but is not a directory (mode ${mode.toString(8)}); it must be a root:root 0755 directory: sudo rm -rf ${NODE_LINK_DIR} && sudo mkdir -p ${NODE_LINK_DIR} && sudo chown root:root ${NODE_LINK_DIR} && sudo chmod 755 ${NODE_LINK_DIR}`
			);
		// Exactly 0755: anything narrower (a 0750 or 0700 dir) would pass here and then stop the
		// service user and every agent's sg bridge from traversing it.
		if (dir.uid !== 0 || dir.gid !== 0 || mode !== 0o755)
			throw new Error(
				`${NODE_LINK_DIR} is owned by uid ${dir.uid}/gid ${dir.gid} with mode ${mode.toString(8)}; the broker's node must live in a root:root 0755 directory (its contents may be someone else's). Fix it by hand: sudo chown root:root ${NODE_LINK_DIR} && sudo chmod 755 ${NODE_LINK_DIR}`
			);
	}

	/**
	 * Put a working node binary at NODE_PATH: write/copy to a temp file, prove it runs, rename it
	 * over. `from` returns the one-line verdict's tail (the source). The copy must report exactly
	 * `expected.version` when given (a swap between vetting and copying is refused) and must be an
	 * even (LTS) major at or above the floor.
	 */
	const install = async (from: (dest: string) => Promise<string>, expected: { version?: string } = {}): Promise<void> => {
		const temp = `${NODE_LINK_DIR}/node.tmp-${process.pid}`;
		try {
			const why = await from(temp);
			chmodSync(temp, 0o755); // root:root 0755, like the directory
			const v = normalizeVersion(await deps.version(temp)); // the copy must actually run
			if (expected.version !== undefined && v !== expected.version)
				throw new Error(`broker node: the copied node reports v${v}, expected v${expected.version}; not replacing it`);
			if (!isEvenMajor(v)) throw new Error(`broker node: the copied node is v${v}, an odd (non-LTS) major; not replacing it`);
			if (compareVersions(v, deps.floor) < 0)
				throw new Error(`broker node: the copied node is v${v}, below the ${deps.floor} floor; not replacing it`);
			renameSync(temp, NODE_PATH); // running bridges keep the old inode until this instant
			deps.log(`broker node: v${v} ${why}`);
		} catch (err) {
			rmSync(temp, { force: true });
			throw err;
		}
	};

	// What runs today: missing or broken means a first install; a working at-or-above-floor copy
	// means a later run that only ever moves forward.
	let existing: string | undefined;
	try {
		// the same ownership rules as a candidate, before this binary is run too — descriptor-based
		// like the candidate vet, while the swap window before the by-name version() run is closed
		// by the root:root 0755 directory guard enforced earlier in this function
		const fd = openSync(NODE_PATH, constants.O_RDONLY | constants.O_NOFOLLOW);
		try {
			const st = fstatSync(fd);
			if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022) !== 0) throw new Error("not a root-owned regular binary");
		} finally {
			closeSync(fd);
		}
		existing = normalizeVersion(await deps.version(NODE_PATH));
	} catch {
		existing = undefined; // missing, broken, unrunnable, or not root's: replace it
	}

	// Candidates, in order: every node on PATH (all entries), the system nvm roots, the node
	// running this installer. Deduped; each one's version is read by running it.
	const candidates: string[] = [];
	const push = (bin: string): void => {
		if (!candidates.includes(bin) && existsSync(bin)) candidates.push(bin);
	};
	for (const d of deps.pathDirs()) push(`${d}/node`);
	for (const n of deps.nvmDirs()) for (const v of deps.listVersions(`${n}/versions/node`)) push(`${n}/versions/node/${v}/bin/node`);
	push(realpathSync(nodeBin));
	const qualifying: Array<{ bin: string; real: string; version: string }> = [];
	for (const bin of candidates) {
		let real: string;
		try {
			// BEFORE running it: root must not execute a user's binary to learn its version. The
			// vetted real path is what gets run and copied, so re-pointing an intermediate symlink
			// between the vet and the run can only ever reach the path that was vetted.
			real = vetNodePath(bin);
		} catch (err) {
			deps.log(`broker node: skipping ${bin}: ${(err as Error).message}`);
			continue;
		}
		let v: string;
		try {
			v = normalizeVersion(await deps.version(real));
			if (!isEvenMajor(v) || compareVersions(v, deps.floor) < 0) continue; // odd major or below the floor
		} catch {
			// fails to run, or prints something that is not a version (a stray wrapper on PATH):
			// ignored, never fatal
			continue;
		}
		qualifying.push({ bin, real, version: v });
	}
	qualifying.sort((a, b) => compareVersions(b.version, a.version)); // highest first (stable: PATH before nvm on ties)
	const best = qualifying[0];

	// A working, even, at-or-above-floor copy is only ever replaced by a strictly newer one: the
	// same version is kept as is, whatever its sha256. A missing, broken, below-floor or odd copy
	// is unusable and falls through to the first-install choice.
	const existingUsable = existing !== undefined && isEvenMajor(existing) && compareVersions(existing, deps.floor) >= 0;
	if (existingUsable) {
		if (!best || compareVersions(best.version, existing!) <= 0) {
			deps.log(`broker node: kept v${existing} (nothing newer on this box)`);
			return;
		}
		await install(
			async (dest) => {
				copyFileSync(best!.real, dest);
				return `from ${best!.bin}`;
			},
			{ version: best!.version }
		);
		return;
	}
	// First install (no copy, or a broken, below-floor or odd one): the highest qualifying node, else
	// download. The running copy here is provably unusable, so whatever the download brings — even,
	// at or above the floor — replaces it.
	if (!best) {
		await install(async (dest) => `downloaded (${await deps.download(dest)})`);
		return;
	}
	await install(
		async (dest) => {
			copyFileSync(best.real, dest);
			return `from ${best.bin}`;
		},
		{ version: best.version } // the copy must still be the binary that was vetted
	);
}

/** The real path of the node running this installer — the node the service will use. */
export function currentNodeBin(): string {
	return realpathSync(process.execPath);
}

function mkdirp(path: string, mode: number, uid: number | undefined, gid: number | undefined): void {
	if (!existsSync(path)) mkdirSync(path, { recursive: true, mode });
	chmodSync(path, mode);
	// Every caller passes a resolved uid and gid (requireUid/requireGid throw otherwise), so the skipped-chown branch is unreachable.
	/* v8 ignore else */
	if (uid !== undefined && gid !== undefined) chownSync(path, uid, gid);
}

/**
 * Create the GHCR drop directory: `2750 <agentUser>:<svcGroup>`. The agent (owner) writes
 * archives there; the setgid bit gives every new file the service group, so the broker can
 * read a group-readable archive while other users can't see in. A missing parent is created
 * `0755 root:root`; an existing parent is never chmod-ed. Refuses a symlink at the path. An
 * existing directory keeps its owner: `agentUser` only owns a directory created now.
 */
export function ensureDropDir(path: string, agentUser: string, svcGroup: string): { created: boolean } {
	const parent = dirname(path);
	if (!existsSync(parent)) mkdirSync(parent, { recursive: true, mode: 0o755 });
	let st: ReturnType<typeof lstatSync> | undefined;
	try {
		st = lstatSync(path); // lstat: a symlink (even a dangling one) is seen as itself
	} catch {
		st = undefined;
	}
	if (!st) mkdirSync(path, { mode: 0o750 });
	else if (st.isSymbolicLink()) throw new Error(`gh-broker install: ${path} is a symlink — refusing to use it as the GHCR drop dir`);
	else if (!st.isDirectory()) throw new Error(`gh-broker install: ${path} exists and is not a directory`);
	chownSync(path, st ? st.uid : requireUid(agentUser), requireGid(svcGroup));
	chmodSync(path, 0o2750); // after chown: chown clears the setgid bit
	return { created: !st };
}

/** Create /etc/gh-broker (0750 root:group) and /opt/gh-broker (0755 svcUser:group). */
export function ensureDirs(configDir: string, appDir: string, svcUser: string, svcGroup: string): void {
	const gid = requireGid(svcGroup);
	const uid = requireUid(svcUser);
	mkdirp(configDir, 0o750, 0, gid);
	mkdirp(appDir, 0o755, uid, gid);
}

/** Install the systemd unit and reload. */
export function installUnit(srcPath: string, unitPath = "/etc/systemd/system/gh-broker.service"): void {
	cpSync(srcPath, unitPath);
	chmodSync(unitPath, 0o644);
	run("systemctl", ["daemon-reload"]);
}
export function enableService(): void {
	run("systemctl", ["enable", "gh-broker.service"], { allowFail: true });
}
export function restartService(): void {
	run("systemctl", ["restart", "gh-broker.service"]);
}
export function serviceActive(): string {
	return run("systemctl", ["is-active", "gh-broker.service"], { allowFail: true }).stdout.trim();
}

/**
 * Sync the built dist/ into the app dir, with the package.json and the runtime dependencies it
 * imports next to it, and chown it to the service user. dist/ is one file per module and resolves
 * its dependencies from node_modules, so /opt/gh-broker carries node_modules/ with exactly the
 * runtime packages of the install `srcDir` belongs to (see runtime-deps.ts), and package.json,
 * which the daemon reads its version from. `srcDir` is that package's dist/.
 */
export function deployDist(srcDir: string, destDir: string, svcUser: string, svcGroup: string): void {
	const gid = requireGid(svcGroup);
	const uid = requireUid(svcUser);
	const pkgRoot = dirname(srcDir);
	// Resolved before anything in destDir changes, so a missing dependency stops the deploy
	// with the running service's tree untouched.
	const deps = runtimeDepDirs(pkgRoot);
	mkdirp(destDir, 0o755, uid, gid);
	const dist = join(destDir, "dist");
	if (has("rsync")) {
		run("rsync", ["-a", "--delete", `${srcDir}/`, `${dist}/`]);
	} else {
		rmSync(dist, { recursive: true, force: true });
		cpSync(srcDir, dist, { recursive: true });
	}
	const modules = join(destDir, "node_modules");
	rmSync(modules, { recursive: true, force: true });
	copyRuntimeDeps(pkgRoot, destDir, deps);
	copyFileSync(join(pkgRoot, "package.json"), join(destDir, "package.json"));
	run("chown", ["-R", `${uid}:${gid}`, destDir]);
}

/**
 * Write the token-free config, 0640 root:group, as a whole: a temp file, then a rename, so a
 * failed write leaves the old config. A symlink at `path` is followed when its folder is root's.
 * `io` (the `fchown`, which needs root) is injectable for tests.
 */
export function writeConfigFile(path: string, obj: unknown, svcGroup: string, io: FollowIo = {}): void {
	const gid = requireGid(svcGroup);
	writeFileFollowingLink(path, JSON.stringify(obj, null, "\t") + "\n", { uid: 0, gid, mode: 0o640 }, io);
}
