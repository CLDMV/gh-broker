/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/real-deps.ts
 *	@Date: 2026-11-01T20:43:03-08:00 (1793594583)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:40:28-08:00 (1796193628)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The real effects behind the `gh-broker` CLI (src/cli/cli.ts), also used by the installer for the
 * MCP config and smoke test. Wiring only: the logic is in the other files of src/cli/. Kept apart from
 * cli.ts so the installer can import it without pulling in the dispatcher.
 */
import { readFileSync, existsSync, readdirSync, rmSync, renameSync, mkdtempSync, copyFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { hostname, userInfo as osUserInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect as netConnect } from "node:net";
import { CLI_PATH, parseGroups, parsePasswd } from "./agents.ts";
import type { ConnectDeps } from "./connect.ts";
import { nodeFloorMin, NODE_LINK_DIR, type NodeSourceDeps } from "./system.ts";
import { distBinMember, distTarballName, expectedSha, latestLts, sha256Hex, verifyExtracted, verifyTarball } from "./node-dist.ts";
import { SEMVER } from "./upgrade.ts";
import { stateStore, writeFileAtomic, storeSeed } from "./otp.ts";
import { fsyncPath, renameSynced, resolveWriteTarget, syncDirSync, writeFileFollowingLink } from "../write-all.ts";
import { ensureStoreDirs, readScrubFile } from "../scrub/store.ts";
import { writeScrubFile } from "./scrub.ts";
import { pinner, readOwnedFile, scanConfigFolders, sessionConfigFolders } from "./mcp-config.ts";
import { tmuxPaneText, tmuxPanes, tmuxSend, tmuxSockets } from "./tmux.ts";
import { WAIT_UNIT } from "./reconnect.ts";
import { readSecretsFile, writeSecretsFile, dropSecretsEntry, referencedCredNames } from "./secret-store.ts";
import { backendOf, namedSecretsFile } from "../secrets.ts";
import { resolveSecretsPath } from "../paths.ts";
import { credFile, credNamesIn, credsDirOf } from "./cred-files.ts";
import { guardedConfig, checkedSeedIo, configPlaceOf, withStoreLock } from "./store-lock.ts";
import { cantStartFrom } from "./stores.ts";
import type { ConfigLayer } from "./config-merge.ts";
import { smokeTest } from "./smoke.ts";
import type { CliDeps } from "./cli.ts";
import type { FileOwner } from "./mcp-config.ts";
import {
	run,
	isRoot,
	requireUid,
	requireGid,
	systemdCredsEncrypt,
	trySystemdCredDecrypt,
	writeCredsDropin,
	restartService,
	ensureAgentGroup,
	removeAgentGroup
} from "./system.ts";
import { isThere, textIfThere } from "./exists.ts";

const SVC = "gh-broker";
// The package root: this module is src/cli/*.ts, built to dist/cli/*.mjs, two folders below it either way.
const PKG_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const configDir = (): string => process.env.GH_BROKER_CONFIG_DIR || "/etc/gh-broker";
const configPath = (): string => process.env.GH_BROKER_CONFIG || join(configDir(), "config.json");
/** The version `install` recorded in /opt/gh-broker (root's own plain file; anything else there is ignored, never followed). */
const deployedVersion = (): string | undefined => {
	try {
		return readOwnedFile("/opt/gh-broker/version", 0)?.text.trim();
	} catch {
		return undefined;
	}
};

/** The real effects for the `connect` stdio bridge (src/cli/connect.ts): the process's own stdio, a real dial and a real timer. */
export function realConnectDeps(): ConnectDeps {
	return {
		stdin: process.stdin,
		stdout: process.stdout,
		log: (m) => console.error(m),
		connect: (path) =>
			new Promise((resolve, reject) => {
				const sock = netConnect(path);
				sock.once("connect", () => resolve(sock));
				sock.once("error", reject);
			}),
		// Unref'd: the bridge holds the event loop open itself (its keep-alive interval), so a
		// pending backoff or hold sleep must not keep the process alive after stdin closes.
		sleep: (ms) =>
			new Promise((resolve) => {
				const t = setTimeout(resolve, ms);
				t.unref();
			})
	};
}

/** The package's minimum node, parsed from its own engines.node range. */
const nodeFloor = (): string => nodeFloorMin(String(JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf8")).engines?.node ?? ""));

/** Fetch a URL's body as text; a network failure, a timeout or a non-200 is a clear error. */
async function fetchText(url: string): Promise<string> {
	let res: Response;
	try {
		res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
	} catch (err) {
		throw new Error(`node download: cannot reach ${url}: ${(err as Error).message}`, { cause: err });
	}
	if (!res.ok) throw new Error(`node download: ${url} answered ${res.status}`);
	return res.text();
}

/** Fetch a URL's body as bytes, with the same error handling. The tarball gets its own, long timeout (~30MB). */
async function fetchBuffer(url: string, timeoutMs: number): Promise<Buffer> {
	let res: Response;
	try {
		res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
	} catch (err) {
		throw new Error(`node download: cannot reach ${url}: ${(err as Error).message}`, { cause: err });
	}
	if (!res.ok) throw new Error(`node download: ${url} answered ${res.status}`);
	return Buffer.from(await res.arrayBuffer());
}

/**
 * Download the latest LTS node from nodejs.org/dist, verify the tarball against that release's
 * SHASUMS256.txt (fetched ONCE: the verified bytes are what goes to tar on stdin — the tarball is
 * never written to disk), and extract only `bin/node` to `dest`. The extraction happens in a fresh mkdtemp directory (0700, root-owned,
 * random name — a pre-created or attacker-owned dir can never be adopted) with the archive's own
 * ownership discarded, and the file on disk is re-hashed against the member streamed straight out
 * of the verified tarball before it is copied: a swap in between is a hard failure. An unverified
 * binary is never installed.
 */
export async function downloadLatestLts(dest: string): Promise<string> {
	const version = latestLts(JSON.parse(await fetchText("https://nodejs.org/dist/index.json")));
	const name = distTarballName(version, process.arch);
	const base = `https://nodejs.org/dist/${version}`;
	const tarball = `${base}/${name}`;
	const expected = expectedSha(await fetchText(`${base}/SHASUMS256.txt`), name);
	const buf = await fetchBuffer(tarball, 300_000); // ~30MB: a short timeout would cut real downloads off
	verifyTarball(buf, expected, name);
	// The work dir lives in the broker's own root-only, vetted directory — NEVER $TMPDIR: with
	// `sudo -E` a TMPDIR on a non-sticky, other-writable path would let another user rename the
	// mkdtemp dir out from under root and plant a binary root then runs. Any stale .dl-* litter
	// (a killed run) is swept first and can never be mistaken for the node (an exact name away).
	try {
		for (const e of readdirSync(NODE_LINK_DIR)) if (e.startsWith(".dl-")) rmSync(join(NODE_LINK_DIR, e), { recursive: true, force: true });
	} catch {
		// the dir may not exist yet on a first install; the mkdtemp below creates it
	}
	const work = mkdtempSync(join(NODE_LINK_DIR, ".dl-")); // 0700, root-owned, inside the vetted dir
	try {
		// The verified buffer goes to tar on STDIN — the tarball is never on disk at all (and there
		// is no network-bytes-to-file write anywhere in this flow). The extracted binary is then
		// re-hashed against the same member streamed from the SAME buffer, so the file copied to
		// dest is byte-identical to the bin/node member of the SHASUMS-verified bytes.
		const member = distBinMember(name);
		run("tar", ["-xJf", "-", "--no-same-owner", "-C", work, member], { input: buf });
		const extracted = join(work, member);
		verifyExtracted(sha256Hex(readFileSync(extracted)), sha256Hex(tarMember(buf, member)), member);
		copyFileSync(extracted, dest);
	} finally {
		rmSync(work, { recursive: true, force: true }); // the extract tree goes with it
	}
	return tarball; // the source for the verdict line; the installed binary reports its own version
}

/** One member of the verified tarball buffer, streamed to memory (no extraction), for the extracted-file re-hash. */
function tarMember(buf: Buffer, member: string): Buffer {
	const r = spawnSync("tar", ["-xJOf", "-", member], { input: buf, encoding: "buffer", maxBuffer: 1 << 30 });
	if (r.error) throw new Error(`node download: tar ${member}: ${r.error.message}`);
	if (r.status !== 0) throw new Error(`node download: tar ${member} exited ${r.status ?? `on signal ${r.signal}`}`);
	return r.stdout as Buffer;
}

/** The real effects for ensureBrokerNodeLink: discover and vet the nodes on this box, hash and download. */
export function nodeSourceDeps(log: (m: string) => void): NodeSourceDeps {
	return {
		floor: nodeFloor(),
		// only absolute entries: a relative PATH entry would resolve against the installer's cwd
		pathDirs: () => (process.env.PATH ?? "").split(":").filter((d) => d.startsWith("/")),
		nvmDirs: () => {
			// root's home comes from the passwd entry (getpwuid via userInfo), never $HOME: a
			// sudo -E session would otherwise point root's nvm at the invoking user's home.
			let rootHome = "/root";
			try {
				rootHome = osUserInfo().homedir;
			} catch {
				// no passwd entry for this uid: the conventional root home
			}
			return [process.env.NVM_DIR, "/usr/local/nvm", join(rootHome, ".nvm")].filter((d): d is string => Boolean(d));
		},
		listVersions: (dir) => {
			try {
				return readdirSync(dir).filter((n) => /^v\d/.test(n));
			} catch {
				return []; // no such nvm root
			}
		},
		// A candidate's version is read by running it (never from its path), at most 5s each.
		version: (bin) => {
			const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 5000 });
			if (r.error) return Promise.reject(new Error(`${bin} --version: ${r.error.message}`));
			if (r.status !== 0) return Promise.reject(new Error(`${bin} --version exited ${r.status ?? `on signal ${r.signal}`}`));
			return Promise.resolve(r.stdout);
		},
		download: (dest) => downloadLatestLts(dest),
		log
	};
}

/** One value into the storage the config names, under the lock: `otp rotate`, `otp setup --scrub` and the installer. */
export function storeCredential(o: {
	config: ConfigLayer;
	name: string;
	value: string;
	configPath: string;
	/** Names that stay out of the drop-in. */
	leaveOut?: string[];
	/** Throws when what this write is based on has changed. */
	unchanged: () => void;
}): "file" | "systemd-creds" {
	const { config: cfg } = o;
	const secrets = resolveSecretsPath(namedSecretsFile(cfg)?.path);
	const gid = requireGid(SVC);
	// One place per run: read from it and write to it, and the write only compares before its rename.
	const place = backendOf(cfg) === "file" ? resolveWriteTarget(secrets) : undefined;
	return withStoreLock(configPlaceOf(o.configPath), (check) => {
		o.unchanged();
		// A missing secrets file is not an empty one: a write would leave only the new key in it.
		if (place !== undefined && !isThere(place)) throw new Error(`the secrets file ${secrets} is missing`);
		const used = new Set(referencedCredNames(cfg));
		for (const name of o.leaveOut ?? []) used.delete(name);
		return storeSeed({
			config: cfg,
			name: o.name,
			seed: o.value,
			paths: { secrets, credsDir: credsDirOf(o.configPath) },
			io: checkedSeedIo(
				{
					readSecretsFile: (p) => readSecretsFile(place ?? p),
					writeSecretsFile: (p, v) => writeSecretsFile(p, v, { gid }, place === undefined ? {} : { place }),
					removeFile: (f) => rmSync(f, { force: true }),
					// The new .cred is on disk before it replaces the old one, and the folder is synced after.
					encrypt: (n, v, f) => {
						systemdCredsEncrypt(n, v, f);
						fsyncPath(f);
					},
					rename: (from, to) => renameSynced(from, to),
					listCreds: (dir) => credNamesIn(dir).filter((n) => used.has(n)),
					writeDropin: writeCredsDropin
				},
				check
			)
		});
	});
}

/** One name out of a storage the service doesn't use, under the same lock. */
export function dropCredential(o: {
	from: "file" | "systemd-creds";
	name: string;
	secrets: string;
	configPath: string;
	unchanged: () => void;
	/** The folder sync (tests). */
	sync?: (dir: string) => string | undefined;
}): void {
	const gid = requireGid(SVC);
	withStoreLock(configPlaceOf(o.configPath), (check) => {
		o.unchanged();
		check();
		if (o.from === "file") return dropSecretsEntry(o.secrets, o.name, { gid });
		const credsDir = credsDirOf(o.configPath);
		rmSync(credFile(credsDir, o.name), { force: true });
		// The file is gone by now, so a failed sync is told and is no stop.
		const failed = (o.sync ?? syncDirSync)(credsDir);
		if (failed) console.error(failed);
	});
}

/** The real effects for src/cli/cli.ts `runCli` (also used by the installer for the MCP config and smoke test). */
export function realDeps(): CliDeps {
	let store: ReturnType<typeof stateStore> | undefined;
	const states = (): ReturnType<typeof stateStore> => (store ??= stateStore({ uid: requireUid(SVC), gid: requireGid(SVC) }));
	/** The scrub GitHub client root's commands use (lock-clear's live count and the
	 * marker read/write), built lazily from the config's scrub credential. */
	let rootGithub: Promise<import("../scrub/github.ts").ScrubGithub> | undefined;
	/** One client per command, so the credential is decrypted once. */
	const scrubGithubForRoot = (): Promise<import("../scrub/github.ts").ScrubGithub> => (rootGithub ??= buildScrubGithubForRoot());
	async function buildScrubGithubForRoot(): Promise<import("../scrub/github.ts").ScrubGithub> {
		const { loadSecretStore, credName } = await import("../secrets.ts");
		const { Octokit } = await import("@octokit/core");
		const { scrubGithub } = await import("../scrub/github.ts");
		const cfg: ConfigLayer = JSON.parse(readFileSync(configPath(), "utf8"));
		if (!cfg.scrub?.credential || !cfg.scrub?.holdingRepo)
			throw new Error("config.scrub needs its credential and holdingRepo — the scrub credential is required");
		const scrub = cfg.scrub as { credential: string; holdingRepo: string };
		// systemd only sets $CREDENTIALS_DIRECTORY for the service, never for a sudo shell, so
		// the systemd-creds store can't be loaded here. As root, decrypt the one credential
		// straight from its .cred file, the way the installer does; the file store reads its
		// secrets file as usual. The token only ever goes to the Octokit client.
		let token: string;
		if (backendOf(cfg) === "systemd-creds") {
			const name = credName(scrub.credential);
			const file = credFile(credsDirOf(configPath()), name);
			const decrypted = trySystemdCredDecrypt(name, file);
			if (!decrypted) throw new Error(`secrets: the scrub credential "${name}" could not be decrypted from ${file}`);
			token = decrypted;
		} else {
			token = loadSecretStore(cfg as never).resolve(scrub.credential);
		}
		return scrubGithub(() => new Octokit({ auth: token }), scrub.holdingRepo, {
			timeoutMs: Number(process.env.GH_BROKER_SCRUB_TIMEOUT_MS ?? 10_000)
		});
	}

	// One read and write of the config per command: the write is under the lock and only over what was read.
	const configFile = guardedConfig({
		path: configPath,
		write: (path, text, place) => writeFileFollowingLink(path, text, { uid: 0, gid: requireGid(SVC), mode: 0o640 }, { place })
	});
	return {
		log: (m) => console.log(m),
		error: (m) => console.error(m),
		connectDeps: realConnectDeps(),
		now: () => Date.now(),
		isRoot,
		host: () => hostname(),
		readConfig: (): ConfigLayer => JSON.parse(configFile.read()),
		// Atomic: agent commands now write the live config, and a torn file would stop the daemon.
		// A link at the config path is followed when its folder is root's, as the installer does.
		writeConfig: (cfg) => configFile.write(JSON.stringify(cfg, null, "\t") + "\n"),
		groups: () => parseGroups(textIfThere("/etc/group") ?? ""),
		userInfo: (user) => {
			const r = run("getent", ["passwd", user], { allowFail: true });
			return r.status === 0 ? parsePasswd(r.stdout) : undefined;
		},
		ensureGroup: (user) => ensureAgentGroup(user, SVC),
		removeGroup: removeAgentGroup,
		mcpIO: (() => {
			const io = {
				read: readOwnedFile,
				write: (p: string, text: string, owner: FileOwner & { mode: number }) => writeFileAtomic(p, text, owner)
			};
			return { ...io, scan: (home) => scanConfigFolders(home), sessions: (uid) => sessionConfigFolders(uid), pin: pinner(io) };
		})(),
		socketExists: existsSync,
		binaryExists: existsSync,
		smoke: smokeTest,
		versions: () => ({ pkg: JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf8")).version, deployed: deployedVersion() }),
		readState: (path) => states().read(path),
		writeState: (path, state) => states().write(path, state),
		exclusive: (path, work) => states().exclusive(path, work),
		// The scrub store commands (src/cli/scrub.ts): the same service-user ownership the OTP
		// state gets, with the atomic writer at 0600 — and the 0700 store + archive folders
		// created AND CHOWNED to the service user first, so a first reset (run as root) can't
		// leave root-owned folders that brick the daemon's own ensure with EPERM.
		readStore: (path) => readScrubFile(path),
		writeStore: (path, state, expected, aside) => {
			// The 0700 archive folder (and the store file's folder, when this call creates it)
			// go to the service user; the compare-and-swap rides in the writer's beforeRename.
			ensureStoreDirs(path, { uid: requireUid(SVC), gid: requireGid(SVC) });
			writeScrubFile(path, state, { uid: requireUid(SVC), gid: requireGid(SVC) }, { expected, ...(aside ? { aside } : {}) });
		},
		rename: renameSync,
		readArchive: (path) => readFileSync(path, "utf8"),
		// lock-clear's live holding count (design #291 §8): the same read lock_release does,
		// over the scrub credential, through the same seam the daemon uses.
		holdingIssueCount: async () => (await scrubGithubForRoot()).holdingIssues(),
		holdingMarkerRead: async () => (await scrubGithubForRoot()).holdingMarker(),
		holdingMarkerDelete: async (sha) => (await scrubGithubForRoot()).deleteHoldingMarker(sha),
		identity: async (fullName) => (await scrubGithubForRoot()).identity(fullName) ?? undefined,
		storeSeed: (cfg, name, seed) =>
			storeCredential({ config: cfg, name, value: seed, configPath: configPath(), unchanged: configFile.assertUnchanged }),
		cantStart: (cfg) =>
			cantStartFrom({
				config: cfg,
				paths: { secrets: resolveSecretsPath(namedSecretsFile(cfg)?.path), credsDir: credsDirOf(configPath()) },
				decrypt: trySystemdCredDecrypt
			}),
		restart: restartService,
		// Every tmux command runs AS THE AGENT (uid/gid, its HOME, no $TMUX) — see src/cli/tmux.ts.
		tmuxSockets: (info) => tmuxSockets(info),
		tmuxPanes: (socket, info, dir) => tmuxPanes(socket, info, dir),
		tmuxPaneText: (socket, pane, info) => tmuxPaneText(socket, pane, info),
		tmuxSend: (socket, pane, text, info) => tmuxSend(socket, pane, text, info),
		// A synchronous pause: the CLI is synchronous, and --wait only polls a few panes.
		sleep: (ms) => {
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
		},
		startBackground: (args) => {
			// One background wait at a time: a new --wait re-checked every pane itself, so the
			// old run's panes are covered by the new one. --collect drops the unit when it ends,
			// failed or not; its output stays in the journal under the unit's name.
			run("systemctl", ["stop", `${WAIT_UNIT}.service`], { allowFail: true });
			run("systemctl", ["reset-failed", `${WAIT_UNIT}.service`], { allowFail: true });
			run("systemd-run", [
				`--unit=${WAIT_UNIT}`,
				"--collect",
				"--quiet",
				`--description=gh-broker agent reconnect --wait`,
				process.execPath,
				process.argv[1]!,
				"agent",
				"reconnect",
				...args
			]);
		},
		installedVersion: () => {
			try {
				const v = JSON.parse(readFileSync("/usr/local/lib/node_modules/@cldmv/gh-broker/package.json", "utf8")).version;
				return typeof v === "string" ? v : undefined;
			} catch {
				return undefined; // no global install
			}
		},
		deployedVersion: deployedVersion,
		latestVersion: () => {
			// cwd "/" so a .npmrc planted in the working directory can't add npm config, and the
			// registry pinned like the install below.
			const r = run("npm", ["view", "@cldmv/gh-broker", "version", "--registry", "https://registry.npmjs.org"], {
				allowFail: true,
				cwd: "/"
			});
			const v = r.stdout.trim();
			// the same bar --version is held to: anything that isn't semver isn't a version npm
			// should be handed
			return SEMVER.test(v) ? v : undefined;
		},
		npmInstall: (spec) => {
			// Streamed (a long install must not look hung), from cwd "/" for the same reason as
			// above, with the registry pinned so nothing a planted config adds gets installed.
			const r = spawnSync(
				"npm",
				[
					"install",
					"-g",
					"--prefix",
					"/usr/local",
					"--ignore-scripts",
					"--registry",
					"https://registry.npmjs.org",
					`@cldmv/gh-broker@${spec}`
				],
				{ stdio: "inherit", cwd: "/" }
			);
			if (r.error) throw new Error(`npm install: ${r.error.message}`);
			if (r.status !== 0) throw new Error(`npm install exited ${r.status ?? `on signal ${r.signal}`}`);
		},
		runNewBinary: (args) => {
			// The NEW binary does the installing and the reconnecting: a child process, never this
			// running CLI (which is still the old code until the process exits). stdio is
			// inherited so its prompts work and its progress streams.
			const r = spawnSync(process.execPath, [CLI_PATH, ...args], { stdio: "inherit" });
			if (r.error) throw new Error(`${CLI_PATH} ${args[0]}: ${r.error.message}`);
			if (r.status !== 0)
				throw Object.assign(new Error(`${CLI_PATH} ${args.join(" ")} exited ${r.status ?? `on signal ${r.signal}`}`), {
					status: r.status
				});
		},
		sudoUser: () => process.env.SUDO_USER,
		// Same journal identifier as the daemon (SyslogIdentifier=gh-broker), so `journalctl -t gh-broker` shows both.
		// The wide entry shape: the daemon-shaped rows (the otp unlock) AND the scrub
		// rows (the root waive) ride the same journal identifier.
		audit: (entry: { ts: string; decision: string; by?: string; user?: string; detail?: string }) =>
			run("systemd-cat", ["--identifier=gh-broker", "--priority=notice"], { input: `${JSON.stringify(entry)}\n` })
	};
}
