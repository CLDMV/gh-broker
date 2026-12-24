/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/config-merge.ts
 *	@Date: 2026-09-06T10:05:35-07:00 (1788714335)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-18T17:07:42-08:00 (1797642462)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Build the deployed config from four layers, lowest to highest precedence:
 *
 *   1. example defaults  — config.example.json: `listen`, `upstream` and the `tools` allowlist.
 *   2. deployed config   — what is already on the host (the previous install's result).
 *   3. --config file     — an operator config file, same shape as the deployed config.
 *   4. CLI flags         — one flag per setting (--owner, --listen, --ghcr-owner, ...).
 *
 * Field-level rules, because the layers have different owners:
 *   - `tools` (the allowlist) is a SECURITY control and is always taken from the example, so a
 *     removal or tightening in an update applies and neither the deployed copy, a --config
 *     file nor a flag can widen it. A --config file that contains `tools` is refused. The one
 *     exception is each deployed tool's boolean `otp` and `enabled`, which carry onto the same
 *     tool in the new list (they never add a tool).
 *   - Everything else is operator data and the deployed copy wins over the example: `listen`,
 *     `upstream`, `defaultOwner`, `owners`, `ghcr`, `app`, `secrets`, `npm`, `otp`, `scrub`,
 *     `merge` (#322), `claudeConfigDirs` (each agent's extra Claude config folders, #163; layers add to it). The example ships
 *     none of the owner-specific ones, so a fresh install has no owners until the operator
 *     supplies one (--owner, --config, or the interactive prompt).
 *   - Layers 3 and 4 are merged on top of what is deployed rather than replacing it: scalars are
 *     replaced, `owners` and `ghcr.owners` are merged per owner (and per field within an owner),
 *     and the other blocks (`app`, `secrets`, `npm`, the `ghcr` scalars) are merged per field.
 *     An upgrade run without flags therefore keeps the deployed owners and `ghcr` untouched.
 *
 * The result is validated by the real loader (`--check`) before anything is deployed, and a
 * --config file may hold only `cred:` references, never token values.
 */
import { readFileSync } from "node:fs";
import { isThere } from "./exists.ts";
import { namedSecretsFile } from "../secrets.ts";
import type { AppConfig, MergeConfig, NpmConfig, OtpConfig, OwnerCreds, ScrubConfig, SecretsConfig, ToolRule } from "../types.ts";
import type { GhcrConfig } from "../verbs/ghcr/config.ts";
import type { InstallArgs } from "./install-args.ts";
import { NPM_SCOPE } from "./install-args.ts";
import { assertAgentName, DEFAULT_LISTEN } from "./agents.ts";
import { isNpmPackageName } from "../core/config.ts";

/** Each agent user's extra Claude config folders (absolute paths). */
export type ClaudeConfigDirs = Record<string, string[]>;

/**
 * A config as the installer handles it: the deployed config, the example, an operator --config
 * file and the flags' fragment all have this shape, with every field optional because layers are
 * partial. The merged result is checked by the daemon's own loader (`--check`) before deploying.
 */
export interface ConfigLayer {
	listen?: string;
	upstream?: string;
	tools?: ToolRule[];
	owners?: Record<string, Partial<OwnerCreds>>;
	defaultOwner?: string;
	app?: Partial<AppConfig>;
	secrets?: SecretsConfig;
	npm?: Partial<NpmConfig>;
	ghcr?: Partial<GhcrConfig>;
	otp?: Partial<OtpConfig>;
	scrub?: Partial<ScrubConfig>;
	/** Per-owner merge pacing (#322) — operator data like the other optional blocks. */
	merge?: Partial<MergeConfig>;
	claudeConfigDirs?: ClaudeConfigDirs;
}

/** A built config: the layers merged, with `owners` present. */
export type DeployConfig = ConfigLayer & { owners: Record<string, Partial<OwnerCreds>> };

/** A config object indexed by a dynamic top-level key. */
type Keyed = Record<string, unknown>;

export const DEFAULT_GHCR_DROP_DIR = "/srv/gh-broker/ghcr-drop";

/** The credential the npm token is stored under when the installer creates it. */
export const NPM_TOKEN_REF = "cred:npm-token";

const OPERATOR_KEYS = [
	"listen",
	"upstream",
	"defaultOwner",
	"owners",
	"app",
	"secrets",
	"npm",
	"ghcr",
	"otp",
	"scrub",
	"merge",
	"claudeConfigDirs"
];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Shapes of live GitHub / npm tokens (classic, fine-grained, app, npm granular). */
const TOKEN_SHAPE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|npm_[A-Za-z0-9]{30,})\b/;

export function mergeConfig(example: ConfigLayer, current: ConfigLayer | null | undefined): ConfigLayer {
	if (!example || typeof example !== "object" || Array.isArray(example)) throw new Error("mergeConfig: example config must be an object");
	if (!current) return structuredClone(example);
	if (typeof current !== "object" || Array.isArray(current)) throw new Error("mergeConfig: current config must be an object");

	const out = structuredClone(example);
	const outKeyed = out as Keyed;
	const cur = current as Keyed;

	// tools: the allowlist is authoritative from the example (already copied into out). The per-tool
	// settings the operator owns are `otp` (gate a tool or ungate it, #143) and `enabled` (turn a
	// shipped tool on or off, #146), so a boolean one on a deployed tool is carried onto the same
	// tool in the new list. It never adds a tool.
	const deployed = (Array.isArray(current.tools) ? current.tools : []).filter((t): t is ToolRule => isObject(t));
	for (const key of ["otp", "enabled"] as const) {
		const kept = new Map(deployed.filter((t) => typeof t[key] === "boolean").map((t): [string, boolean | undefined] => [t.name, t[key]]));
		for (const t of out.tools ?? []) if (kept.has(t.name)) t[key] = kept.get(t.name);
	}

	// scalars: current wins when defined. An old `unix:` listen is the shared-socket form the
	// per-agent sockets replaced, so it is not carried over (buildConfig sets the new default).
	for (const k of ["listen", "upstream", "defaultOwner"]) {
		if (cur[k] !== undefined && !(k === "listen" && String(cur[k]).startsWith("unix:"))) outKeyed[k] = cur[k];
	}

	// owners: operator data. Current entries win per owner; any the example ships are kept.
	out.owners = { ...(example.owners ?? {}), ...(current.owners ?? {}) };

	// optional blocks: current wins if present.
	for (const k of ["app", "secrets", "npm", "ghcr", "claudeConfigDirs"]) {
		if (cur[k] !== undefined) outKeyed[k] = structuredClone(cur[k]);
	}

	// otp: the example ships the default seed ref; the deployed block wins per field, so a
	// user's own limits or state path survive an upgrade and new default fields still arrive.
	if (current.otp !== undefined) out.otp = { ...(example.otp ?? {}), ...structuredClone(current.otp) };

	// scrub: operator data the same way (design #291 §7) — the example ships none, so a
	// deployed scrub section survives an upgrade untouched and the daemon validates it.
	if (current.scrub !== undefined) out.scrub = { ...(example.scrub ?? {}), ...structuredClone(current.scrub) };

	// merge: operator data the same way (#322) — the example ships none, so a deployed
	// merge section survives an upgrade untouched and the daemon validates it.
	if (current.merge !== undefined) out.merge = { ...(example.merge ?? {}), ...structuredClone(current.merge) };

	return out;
}

/**
 * Lay `overlay` (a --config file or the flags' config fragment) on top of `base`. `tools` in the
 * overlay is ignored here (readOperatorConfig refuses it earlier). Returns a new object.
 */
export function layerConfig(base: ConfigLayer, overlay: ConfigLayer): ConfigLayer {
	const out = structuredClone(base);
	const outKeyed = out as Keyed;
	const over = overlay as Keyed;
	for (const k of ["listen", "upstream", "defaultOwner"]) {
		if (over[k] !== undefined) outKeyed[k] = over[k];
	}
	for (const k of ["app", "secrets", "npm", "otp", "scrub", "merge"]) {
		if (over[k] !== undefined) outKeyed[k] = { ...((outKeyed[k] as object | undefined) ?? {}), ...structuredClone(over[k] as object) };
	}
	if (overlay.owners !== undefined) {
		const owners: Record<string, Partial<OwnerCreds>> = { ...(out.owners ?? {}) };
		out.owners = owners;
		for (const [name, creds] of Object.entries(overlay.owners)) owners[name] = { ...(owners[name] ?? {}), ...creds };
	}
	if (overlay.claudeConfigDirs !== undefined) out.claudeConfigDirs = addClaudeConfigDirs(out.claudeConfigDirs, overlay.claudeConfigDirs);
	if (overlay.ghcr !== undefined) {
		const { owners: ghcrOwners, ...scalars } = overlay.ghcr;
		const merged: Partial<GhcrConfig> = { ...(out.ghcr ?? {}), ...structuredClone(scalars) };
		if (ghcrOwners !== undefined) {
			const owners: GhcrConfig["owners"] = { ...(merged.owners ?? {}) };
			merged.owners = owners;
			for (const [name, o] of Object.entries(ghcrOwners)) owners[name] = { ...(owners[name] ?? {}), ...structuredClone(o) };
		}
		out.ghcr = merged;
	}
	return out;
}

/**
 * `claudeConfigDirs` with `more` added: per agent, the folders of both, each once. The result is
 * a new object; neither argument is changed.
 */
export function addClaudeConfigDirs(base: ClaudeConfigDirs | undefined, more: ClaudeConfigDirs): ClaudeConfigDirs {
	const out: ClaudeConfigDirs = structuredClone(isObject(base) ? base : {}) as ClaudeConfigDirs;
	for (const [user, dirs] of Object.entries(more)) out[user] = [...new Set([...absoluteFolders(out[user]), ...absoluteFolders(dirs)])];
	return out;
}

/**
 * The absolute folder paths in one agent's saved list. The deployed config can be hand-edited, so
 * a string instead of a list, or a relative entry, yields nothing rather than odd folders.
 */
export function absoluteFolders(dirs: unknown): string[] {
	return Array.isArray(dirs) ? dirs.filter((d): d is string => typeof d === "string" && d.startsWith("/")) : [];
}

/** Throw unless `v` is { "<agent user>": ["/absolute/dir", ...] }. `where` names it in the message. */
export function checkClaudeConfigDirs(v: unknown, where: string): ClaudeConfigDirs {
	if (!isObject(v)) throw new Error(`${where} must be an object of agent user -> list of folders`);
	for (const [user, dirs] of Object.entries(v)) {
		assertAgentName(user);
		if (!Array.isArray(dirs) || !dirs.every((d) => typeof d === "string" && d.startsWith("/")))
			throw new Error(`${where}.${user} must be a list of absolute paths`);
	}
	return v as ClaudeConfigDirs;
}

/** The config fragment the CLI flags describe (same shape as a config file), or {} when none were given. */
export function overlayFromFlags(opts: InstallArgs): ConfigLayer {
	const o: ConfigLayer = {};
	if (opts.listen !== undefined) o.listen = opts.listen;
	if (opts.upstream !== undefined) o.upstream = opts.upstream;
	if (opts.defaultOwner !== undefined) o.defaultOwner = opts.defaultOwner;
	for (const org of opts.owners ?? []) (o.owners ??= {})[org] = { read: `cred:${org}-read`, write: `cred:${org}-write` };
	for (const [org, id] of Object.entries(opts.installationIds ?? {})) ((o.owners ??= {})[org] ??= {}).installationId = id;
	if (opts.appId !== undefined) o.app = { appId: opts.appId, privateKey: `cred:${opts.appPrivateKey ?? "gh-app-key"}` };
	if (opts.secretsPath !== undefined) o.secrets = { path: opts.secretsPath };
	const g: Partial<GhcrConfig> = {};
	if (opts.ghcrDropDir !== undefined) g.dropDir = opts.ghcrDropDir;
	if (opts.ghcrMaxArchiveBytes !== undefined) g.maxArchiveBytes = opts.ghcrMaxArchiveBytes;
	if (opts.protectReleaseTags !== undefined) g.protectReleaseTags = opts.protectReleaseTags;
	if (opts.ghcrOwner !== undefined) {
		g.owners = {
			[opts.ghcrOwner]: { username: opts.ghcrUsername!, credential: `cred:${opts.ghcrOwner}-packages`, images: [...opts.ghcrImages!] }
		};
	}
	if (Object.keys(g).length) o.ghcr = g;
	for (const { user, dir } of opts.claudeConfigs ?? []) ((o.claudeConfigDirs ??= {})[user] ??= []).push(dir);
	return o;
}

/**
 * Parse an operator --config file. It must be a JSON object in the deployed config's shape, with
 * no `tools` (the allowlist ships with the code), no unknown top-level keys and no token values.
 * `read` is the file reader (injected so the check is testable). Throws on any problem.
 */
export function readOperatorConfig(path: string, read: (path: string) => string): ConfigLayer {
	let raw: unknown;
	try {
		raw = JSON.parse(read(path));
	} catch (err) {
		throw new Error(`--config: cannot read/parse ${path}: ${(err as Error).message}`, { cause: err });
	}
	if (!isObject(raw)) throw new Error(`--config: ${path} must be a JSON object`);
	if (raw["tools"] !== undefined) throw new Error("--config: `tools` is the shipped allowlist and cannot be set from a config file");
	const unknown = Object.keys(raw).filter((k) => !OPERATOR_KEYS.includes(k));
	if (unknown.length) throw new Error(`--config: unknown key(s) ${unknown.join(", ")} (allowed: ${OPERATOR_KEYS.join(", ")})`);
	if (raw["claudeConfigDirs"] !== undefined) checkClaudeConfigDirs(raw["claudeConfigDirs"], "--config: claudeConfigDirs");
	const hit = findTokenShape(raw, "");
	if (hit)
		throw new Error(
			`--config: ${hit} looks like a token. The config holds only "cred:<name>" references; pass the token with --secret, --secrets-file or env`
		);
	return raw as ConfigLayer;
}

/** Path of the first string in `v` shaped like a token, or undefined. */
function findTokenShape(v: unknown, where: string): string | undefined {
	if (typeof v === "string") return TOKEN_SHAPE.test(v) ? where : undefined;
	if (Array.isArray(v)) {
		for (let i = 0; i < v.length; i++) {
			const hit = findTokenShape(v[i], `${where}[${i}]`);
			if (hit) return hit;
		}
	} else if (isObject(v)) {
		for (const [k, x] of Object.entries(v)) {
			const hit = findTokenShape(x, where ? `${where}.${k}` : k);
			if (hit) return hit;
		}
	}
	return undefined;
}

/**
 * The full pipeline: example -> deployed -> --config file -> flags, then the first-install
 * fix-ups. Returns { config, notes }.
 *
 * @param o.example   parsed config.example.json
 * @param o.current   the deployed config, or null on a first install
 * @param o.file      a parsed operator --config file (see readOperatorConfig)
 * @param o.opts      parsed installer flags
 * @param o.ask       visible prompt, used only when no owner exists
 */
export async function buildConfig({
	example,
	current,
	file,
	opts,
	nonInteractive,
	ask
}: {
	example: ConfigLayer;
	current: ConfigLayer | null;
	file: ConfigLayer | undefined;
	opts: InstallArgs;
	nonInteractive: boolean;
	ask: (q: string) => Promise<string>;
}): Promise<{ config: DeployConfig; notes: string[] }> {
	const notes: string[] = [];
	let config = mergeConfig(example, current);
	if (file) config = layerConfig(config, file);
	config = layerConfig(config, overlayFromFlags(opts));
	const owners: Record<string, Partial<OwnerCreds>> = (config.owners ??= {});
	if (typeof config.listen !== "string" || config.listen.startsWith("unix:")) {
		config.listen = DEFAULT_LISTEN;
		notes.push(`listen set to ${DEFAULT_LISTEN} (one socket per agent; the shared unix: socket is gone)`);
	}

	if (Object.keys(owners).length === 0) {
		if (nonInteractive) {
			throw new Error("no GitHub owner configured — pass --owner <org> (repeatable) or --config <file> with an owners block");
		}
		const name = (await ask("GitHub owner (user or org) the broker serves, e.g. your-org: ")).trim().toLowerCase();
		if (!/^[a-z0-9](?:[a-z0-9-]{0,38})$/.test(name)) throw new Error(`"${name}" is not a valid GitHub owner name — or pass --owner <org>`);
		owners[name] = { read: `cred:${name}-read`, write: `cred:${name}-write` };
	}
	for (const [name, creds] of Object.entries(owners)) {
		if (typeof creds.read !== "string" || typeof creds.write !== "string") {
			throw new Error(`owner "${name}" has no credentials — add it with --owner ${name}, or give "read" and "write" cred refs in --config`);
		}
	}

	const names = Object.keys(owners);
	if (current === null && config.defaultOwner === undefined && names.length === 1) {
		config.defaultOwner = names[0];
		notes.push(`defaultOwner set to "${names[0]}" (the only owner); change it with --default-owner`);
	}

	if (config.ghcr && config.ghcr.dropDir === undefined) {
		config.ghcr.dropDir = DEFAULT_GHCR_DROP_DIR;
		notes.push(`ghcr.dropDir defaulted to ${DEFAULT_GHCR_DROP_DIR} (change it with --ghcr-drop-dir)`);
	}
	return { config: config as DeployConfig, notes };
}

/**
 * The `secrets` block for the chosen provider. A `path` only belongs to the "file" provider, and
 * the loader refuses the combination, so refuse it here before any credential is written. The path the
 * deployed config has ({@link namedSecretsFile}) is kept as `leftover` with systemd-creds, and is the path
 * again with the file.
 */
export function secretsBlock(
	provider: "systemd-creds" | "file",
	existing: SecretsConfig | undefined,
	deployed?: SecretsConfig
): SecretsConfig {
	const path = existing?.path || namedSecretsFile({ secrets: deployed })?.path;
	if (provider === "file") return { provider, ...(path ? { path } : {}) };
	if (existing?.path && existing.path !== deployed?.path) {
		throw new Error(`secrets.path (${existing.path}) is only used by the "file" provider — use --secrets-provider file, or drop the path`);
	}
	return { provider, ...(path ? { leftover: path } : {}) };
}

/** The decision the installer's npm step makes: the flags plus the saved config produce the
 * new npm block, the step's log lines, and whether a new token must be created. Pure apart
 * from the two injected prompts, so the decision is testable (see planNpm's tests). */
export interface NpmPlan {
	/** The npm block to deploy; undefined when the run leaves the integration as it is. */
	npm?: Partial<NpmConfig>;
	/** Whether a new npm token must be created (an --npm run, or a first-install opt-in). */
	mint: boolean;
	/** The installer's npm log lines, in order. */
	logs: string[];
}

/** "scope a, b, c, name1, name2" — the approved names a config's npm block allows. */
const npmNameList = (n: Partial<NpmConfig> | undefined): string => [...(n?.scopes ?? []), ...(n?.packages ?? [])].join(", ");

/** Whether two optional name lists hold the same entries in the same order. */
const sameList = (a?: string[], b?: string[]): boolean => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/**
 * Decide the npm step from the flags and the saved config. Throws on a bad scope or package
 * name (the caller turns that into its usual fatal message). The prompts are injected:
 * `ask` reads the scopes to allow, `confirmEnable` offers the integration on a first
 * interactive install.
 */
export async function planNpm({
	opts,
	current,
	merged,
	ask,
	confirmEnable
}: {
	opts: InstallArgs;
	current: ConfigLayer | null;
	merged: ConfigLayer;
	/** Prompts for the scopes to allow; undefined behaves like --non-interactive. */
	ask?: (q: string) => Promise<string>;
	/** Offers the integration on a first interactive install (defaults to no). */
	confirmEnable?: (q: string) => Promise<boolean>;
}): Promise<NpmPlan> {
	const saved = current?.npm;
	const enable =
		opts.npm ||
		(!merged.npm &&
			current === null &&
			!opts.nonInteractive &&
			confirmEnable !== undefined &&
			(await confirmEnable("Enable npm_scaffold (create new npm packages and their trusted publishers)?")));
	if (!enable) {
		const logs = [
			merged.npm ? `  enabled for ${npmNameList(merged.npm)} (rotate the token with --npm)` : "  not enabled (enable with --npm)"
		];
		// A run that changes the approved names without --npm leaves the stored token covering
		// the old ones, so say that a rotation is needed.
		if (saved && merged.npm && (!sameList(saved.scopes, merged.npm.scopes) || !sameList(saved.packages, merged.npm.packages)))
			logs.push("  note: the approved scopes or packages changed; rotate the npm token with --npm so it covers the new names");
		return { mint: false, logs };
	}

	// Approved unscoped names: the flags' list, else what is already configured.
	const packages = opts.npmPackages.length ? opts.npmPackages : (merged.npm?.packages ?? []);
	for (const p of packages)
		if (!isNpmPackageName(p)) throw new Error(`npm package name must be a lowercase unscoped npm name like "example-pkg", got "${p}"`);
	let scopes = opts.npmScopes.length ? opts.npmScopes : merged.npm?.scopes;
	if (!scopes?.length && !packages.length) {
		// The @<first owner> default only applies when neither scopes nor packages are set.
		const fallback = `@${Object.keys(merged.owners ?? {})[0] ?? ""}`.toLowerCase();
		const answer =
			opts.nonInteractive || !ask ? fallback : (await ask(`  npm scope(s) to allow, comma-separated [${fallback}]: `)) || fallback;
		scopes = answer
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
	}
	for (const s of scopes ?? []) if (!NPM_SCOPE.test(s)) throw new Error(`npm scope must be a lowercase npm scope like "@acme", got "${s}"`);
	// The all-packages grant: the flag wins; with neither flag the saved setting stays.
	const packagesAll = opts.npmPackagesAll === true || (opts.npmPackagesAll === undefined && merged.npm?.tokenPackagesAll === true);
	const npm: Partial<NpmConfig> = {
		...(merged.npm ?? {}),
		token: merged.npm?.token ?? NPM_TOKEN_REF,
		// An empty scopes list is left out of the saved config (parseConfigLib materializes it);
		// packages only appear when the list is non-empty.
		...(scopes?.length ? { scopes } : {}),
		...(packages.length ? { packages } : {}),
		...(opts.npmRegistry ? { registry: opts.npmRegistry } : {})
	};
	const tokenOrgs = opts.npmOrgs.length ? opts.npmOrgs : (merged.npm?.tokenOrgs ?? []);
	if (tokenOrgs.length) npm.tokenOrgs = tokenOrgs;
	else delete npm.tokenOrgs;
	if (packagesAll) npm.tokenPackagesAll = true;
	else delete npm.tokenPackagesAll;
	const allowed = [...(scopes ?? []), ...packages].join(", ");
	const logs = [
		`  ${saved ? "rotating the npm token" : "enabling"} for ${allowed}${packagesAll ? " (all packages)" : ""}${tokenOrgs.length ? ` (plus org read-write on ${tokenOrgs.join(", ")})` : ""}`
	];
	return { npm, mint: true, logs };
}

/**
 * The deployed config. Absent is a first install (null); one that is there but can't be read, or
 * isn't a JSON object, throws: taking it for a first install would replace the owners and tools in
 * it by the example's. The error never repeats the file's content.
 */
export function readDeployedConfig(path: string): ConfigLayer | null {
	if (!isThere(path)) return null;
	let reason: string;
	try {
		const v = JSON.parse(readFileSync(path, "utf8"));
		if (v && typeof v === "object" && !Array.isArray(v)) return v as ConfigLayer;
		reason = "not a JSON object";
	} catch (err) {
		reason = err instanceof SyntaxError ? "not valid JSON" : ((err as NodeJS.ErrnoException).code ?? "unreadable");
	}
	throw new Error(
		`the config file ${path} exists but can't be used (${reason}). Nothing was changed. Restore it from a copy, or move it away to start a first install.`
	);
}
