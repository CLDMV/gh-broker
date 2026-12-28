/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/config.ts
 *	@Date: 2026-07-07T00:24:51-07:00 (1783409091)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-18T16:08:09-08:00 (1797638889)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import type { Config, Mode, ScrubConfig, ToolRule } from "./types.ts";
import { parseGhcrConfig } from "./verbs/ghcr/config.ts";
import { strictKeys } from "./config-keys.ts";
import { OTP_STATUS } from "./otp-policy.ts";
import { SCRUB_TOOL } from "./verbs/scrub/actions.ts";
import { isAgentUser } from "./agents.ts";
import { deniedReason } from "./denylist.ts";
import { PACKAGE_NAME_MAX } from "./verbs/npm-registry.ts";

const MODES: readonly Mode[] = ["read", "write"];

/** npm's lowercase unscoped package name rule, shared by config.npm.packages and the
 * installer's --npm-package; {@link PACKAGE_NAME_MAX} caps the length. The regex already
 * excludes "@" and "/". */
export const NPM_PACKAGE = /^[a-z0-9][a-z0-9._~-]*$/;
export const isNpmPackageName = (name: unknown): name is string =>
	typeof name === "string" && name.length <= PACKAGE_NAME_MAX && NPM_PACKAGE.test(name);

/**
 * config.scrub's numeric defaults (design #291 §7): the reservation is held 15 minutes, a
 * lapse/void/consume/cancel keeps the slot claimed for 120 s, and the session-length
 * formula's knobs match the design's worked example. The required refs (credential,
 * otpSeed) and the agent list have no defaults — validation refuses their absence.
 */
export const SCRUB_DEFAULTS = {
	pacingSeconds: 2,
	hourlyWriteCap: 500,
	marginPercent: 25,
	minSeconds: 900,
	onboardingAllowanceSeconds: 1800,
	maxSeconds: 21600,
	maxOps: 10000,
	reservationSeconds: 900,
	cooldownSeconds: 120,
	batchMaxRepos: 25,
	batchGrantSeconds: 86400
} as const;

/** The batched reservation's caps (design #291 §3c): `batchMaxRepos` at most 50 (the
 * rendered list must stay readable), `batchGrantSeconds` at most 48 h. */
export const SCRUB_BATCH_CAPS = { batchMaxRepos: 50, batchGrantSeconds: 172_800 } as const;

/**
 * The library half of a parsed config: everything {@link parseConfigLib} validates. The
 * daemon-only fields — listen, upstream, the secrets provider, all of config.otp and the
 * merge pacing — are the host's (see {@link loadConfig}).
 */
export type ConfigLib = Omit<Config, "listen" | "upstream" | "secrets" | "otp" | "merge">;

/**
 * Validate the library half of a config: tools, owners, defaultOwner, app, npm and ghcr —
 * the pure-data fields, with every error prefixed `config.<field>:` exactly as
 * {@link loadConfig} reports it. The daemon-only fields (listen, upstream, the secrets
 * provider and all of config.otp) are the host's. `host` is how {@link loadConfig} keeps
 * today's validation order: its `afterApp` hook runs where config.secrets is validated and
 * its `afterNpm` hook where config.otp is, so a config invalid in several sections reports
 * the same error it always did. Library callers omit `host` and get the lib fields in one
 * pass, in the order tools, owners, defaultOwner, app, npm, ghcr.
 */
export function parseConfigLib(raw: unknown, host: { afterApp?: () => void; afterNpm?: () => void } = {}): ConfigLib {
	if (typeof raw !== "object" || raw === null) throw new Error("config: root must be an object");
	const c = raw as Record<string, unknown>;

	if (!Array.isArray(c.tools) || c.tools.length === 0) {
		throw new Error("config.tools: must be a non-empty array");
	}

	const seen = new Set<string>();
	const tools: ToolRule[] = c.tools.map((t, i) => {
		const o = t as Record<string, unknown>;
		if (typeof o.name !== "string" || !o.name) throw new Error(`config.tools[${i}].name: required`);
		if (!MODES.includes(o.mode as Mode)) throw new Error(`config.tools[${i}].mode: must be read|write`);
		if (seen.has(o.name)) throw new Error(`config.tools: duplicate tool "${o.name}"`);
		const denied = deniedReason(o.name);
		if (denied) throw new Error(`config.tools[${i}] ("${o.name}"): never allowed in gh-broker (${denied}); remove it from config.tools`);
		seen.add(o.name);
		const custom = o.custom === true;
		const augment = o.augment === true;
		if (custom && augment) throw new Error(`config.tools[${i}] ("${o.name}"): custom and augment are mutually exclusive`);
		if (o.otp !== undefined && typeof o.otp !== "boolean") throw new Error(`config.tools[${i}].otp: must be true or false`);
		if (o.enabled !== undefined && typeof o.enabled !== "boolean") throw new Error(`config.tools[${i}].enabled: must be true or false`);
		if (o.name === OTP_STATUS) {
			// otp_status has to keep working while everything else is locked, so it can't be gated.
			if (o.otp === true) throw new Error(`config.tools[${i}] ("${OTP_STATUS}"): can't be gated (otp: true)`);
			if (o.enabled === false) throw new Error(`config.tools[${i}] ("${OTP_STATUS}"): can't be disabled (enabled: false)`);
			if (!custom) throw new Error(`config.tools[${i}] ("${OTP_STATUS}"): must be custom: true`);
		}
		if (o.name === SCRUB_TOOL) {
			// scrub runs its own single-use OTP gate (design #291 §1): a generic gate here would
			// turn a scrub code into a general 5-minute window, so no otp setting is accepted.
			if (o.otp !== undefined)
				throw new Error(
					`config.tools[${i}] ("${SCRUB_TOOL}"): can't be gated — any "otp" setting is refused (scrub runs its own single-use OTP)`
				);
			if (!custom) throw new Error(`config.tools[${i}] ("${SCRUB_TOOL}"): must be custom: true`);
		}
		return {
			name: o.name,
			mode: o.mode as Mode,
			custom,
			augment,
			...(typeof o.otp === "boolean" ? { otp: o.otp } : {}),
			...(typeof o.enabled === "boolean" ? { enabled: o.enabled } : {})
		};
	});

	if (typeof c.owners !== "object" || c.owners === null) throw new Error("config.owners: must be an object");
	const owners: Config["owners"] = {};
	for (const [owner, v] of Object.entries(c.owners as Record<string, unknown>)) {
		const o = v as Record<string, unknown>;
		if (typeof o.read !== "string" || typeof o.write !== "string") {
			throw new Error(`config.owners.${owner}: needs "read" and "write" credential refs`);
		}
		if (o.installationId !== undefined && typeof o.installationId !== "number") {
			throw new Error(`config.owners.${owner}.installationId: must be a number`);
		}
		owners[owner.toLowerCase()] = {
			read: o.read,
			write: o.write,
			...(typeof o.installationId === "number" ? { installationId: o.installationId } : {})
		};
	}
	if (Object.keys(owners).length === 0) throw new Error("config.owners: at least one owner required");

	let defaultOwner: string | undefined;
	if (c.defaultOwner !== undefined) {
		if (typeof c.defaultOwner !== "string" || !c.defaultOwner) {
			throw new Error("config.defaultOwner: must be a non-empty string naming a configured owner");
		}
		defaultOwner = c.defaultOwner.toLowerCase();
		if (!owners[defaultOwner]) {
			throw new Error(`config.defaultOwner "${c.defaultOwner}" is not a key of config.owners`);
		}
	}

	let app: Config["app"];
	if (c.app !== undefined) {
		const a = c.app as Record<string, unknown>;
		if (typeof a.appId !== "number") throw new Error("config.app.appId: must be a number");
		if (typeof a.privateKey !== "string") throw new Error('config.app.privateKey: must be a "cred:<name>" ref');
		app = { appId: a.appId, privateKey: a.privateKey };
	}

	host.afterApp?.();

	let npm: Config["npm"];
	if (c.npm !== undefined) {
		if (typeof c.npm !== "object" || c.npm === null || Array.isArray(c.npm)) throw new Error("config.npm: must be an object");
		const n = c.npm as Record<string, unknown>;
		if (typeof n.token !== "string" || !n.token.startsWith("cred:")) throw new Error('config.npm.token: must be a "cred:<name>" ref');
		let scopes: string[] = [];
		if (n.scopes !== undefined) {
			if (!Array.isArray(n.scopes)) throw new Error('config.npm.scopes: must be an array of scopes, e.g. ["@cldmv"]');
			scopes = n.scopes.map((s, i) => {
				if (typeof s !== "string" || !/^@[a-z0-9][a-z0-9._~-]*$/.test(s))
					throw new Error(`config.npm.scopes[${i}]: must be a lowercase npm scope like "@cldmv"`);
				return s;
			});
		}
		let packages: string[] = [];
		if (n.packages !== undefined) {
			if (!Array.isArray(n.packages))
				throw new Error('config.npm.packages: must be an array of unscoped package names, e.g. ["polyfillme"]');
			packages = n.packages.map((p, i) => {
				if (!isNpmPackageName(p))
					throw new Error(`config.npm.packages[${i}]: must be a lowercase unscoped npm package name like "polyfillme"`);
				return p;
			});
		}
		// Either list may be empty or left out, but not both: without one the verb has nothing it may create.
		if (scopes.length === 0 && packages.length === 0) throw new Error("config.npm: needs at least one entry in scopes or packages");
		if (n.registry !== undefined && (typeof n.registry !== "string" || !/^https:\/\//.test(n.registry))) {
			throw new Error("config.npm.registry: must be an https URL");
		}
		if (
			n.tokenOrgs !== undefined &&
			(!Array.isArray(n.tokenOrgs) || !n.tokenOrgs.every((o) => typeof o === "string" && /^[a-z0-9][a-z0-9._~-]*$/.test(o)))
		) {
			throw new Error('config.npm.tokenOrgs: must be an array of lowercase npm org names, e.g. ["cldmv"]');
		}
		if (n.tokenPackagesAll !== undefined && typeof n.tokenPackagesAll !== "boolean")
			throw new Error("config.npm.tokenPackagesAll: must be true or false");
		npm = {
			token: n.token,
			scopes,
			...(packages.length ? { packages } : {}),
			...(typeof n.registry === "string" ? { registry: n.registry } : {}),
			...(Array.isArray(n.tokenOrgs) ? { tokenOrgs: n.tokenOrgs as string[] } : {}),
			...(typeof n.tokenPackagesAll === "boolean" ? { tokenPackagesAll: n.tokenPackagesAll } : {})
		};
	}

	host.afterNpm?.();

	return {
		tools,
		owners,
		...(app ? { app } : {}),
		...(defaultOwner ? { defaultOwner } : {}),
		...(npm ? { npm } : {}),
		...(c.ghcr !== undefined ? { ghcr: parseGhcrConfig(c.ghcr) } : {}),
		...(c.scrub !== undefined ? { scrub: parseScrubConfig(c.scrub) } : {})
	};
}

const isPositiveInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/**
 * Validate config.scrub (design #291 §7). Refused: any empty `agents`, a missing or
 * non-"cred:" `credential` or `otpSeed`, a `dispatch` entry without an input allowlist,
 * and a missing `holdingRepo` or `protectedRepos` — both are required, since an
 * unprotected repo would fail open exactly where protection matters. Names that can't be
 * resolved to repo ids make scrub unavailable instead (availability.ts). Omitted numeric
 * fields take {@link SCRUB_DEFAULTS}.
 */
/** Every key of the `scrub` block. */
const SCRUB_KEYS: ReadonlySet<string> = new Set([
	"agents",
	"credential",
	"otpSeed",
	"packages",
	"holdingRepo",
	"protectedRepos",
	...Object.keys(SCRUB_DEFAULTS),
	"dispatch"
]);

export function parseScrubConfig(raw: unknown): ScrubConfig {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("config.scrub: must be an object");
	const s = raw as Record<string, unknown>;
	strictKeys(s, SCRUB_KEYS, "config.scrub");

	if (!Array.isArray(s.agents) || s.agents.length === 0) throw new Error("config.scrub.agents: must be a non-empty array of agent users");
	const agents = s.agents.map((a, i) => {
		if (typeof a !== "string" || !isAgentUser(a))
			throw new Error(`config.scrub.agents[${i}]: must be an agent user name (see "sudo gh-broker agent add")`);
		return a;
	});

	if (typeof s.credential !== "string" || !s.credential.startsWith("cred:"))
		throw new Error('config.scrub.credential: must be a "cred:<name>" ref');
	if (typeof s.otpSeed !== "string" || !s.otpSeed.startsWith("cred:")) throw new Error('config.scrub.otpSeed: must be a "cred:<name>" ref');
	if (s.otpSeed === s.credential)
		throw new Error("config.scrub.otpSeed: must be a separate credential from scrub.credential (the scrub seed is its own seed)");

	let packages: ScrubConfig["packages"];
	if (s.packages !== undefined) {
		const p = s.packages;
		if (typeof p !== "object" || p === null || Array.isArray(p) || Object.keys(p).some((key) => key !== "credential"))
			throw new Error('config.scrub.packages: must be an object with "credential"');
		const ref = (p as Record<string, unknown>).credential;
		if (typeof ref !== "string" || !ref.startsWith("cred:"))
			throw new Error('config.scrub.packages.credential: must be a "cred:<name>" ref');
		packages = { credential: ref };
	}

	// Both are required: the holding repo is where the issues move through, and an
	// unlisted-but-unprotected repo would fail open exactly where protection matters.
	if (typeof s.holdingRepo !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(s.holdingRepo)) {
		throw new Error('config.scrub.holdingRepo: required, "owner/name"');
	}
	if (!Array.isArray(s.protectedRepos) || !s.protectedRepos.every((r) => typeof r === "string" && /^[^/\s]+\/[^/\s]+$/.test(r))) {
		throw new Error('config.scrub.protectedRepos: required, an array of "owner/name" strings');
	}

	const numbers = { ...SCRUB_DEFAULTS } as Record<string, number>;
	for (const key of Object.keys(SCRUB_DEFAULTS) as Array<keyof typeof SCRUB_DEFAULTS>) {
		if (s[key] === undefined) continue;
		if (!isPositiveInt(s[key])) throw new Error(`config.scrub.${key}: must be a positive integer`);
		const cap = SCRUB_BATCH_CAPS[key as keyof typeof SCRUB_BATCH_CAPS];
		if (cap !== undefined && (s[key] as number) > cap)
			throw new Error(`config.scrub.${key}: must be at most ${cap} (design §3c: the batch list stays readable)`);
		numbers[key] = s[key] as number;
	}

	let dispatch: ScrubConfig["dispatch"];
	if (s.dispatch !== undefined) {
		if (!Array.isArray(s.dispatch)) throw new Error("config.scrub.dispatch: must be an array of entries");
		dispatch = s.dispatch.map((e, i) => {
			if (typeof e !== "object" || e === null) throw new Error(`config.scrub.dispatch[${i}]: must be an object`);
			const d = e as Record<string, unknown>;
			if (typeof d.repo !== "string" || !d.repo)
				throw new Error(`config.scrub.dispatch[${i}].repo: required ("owner/name" or "<session>")`);
			if (typeof d.workflow !== "string" || !d.workflow)
				throw new Error(`config.scrub.dispatch[${i}].workflow: required (the workflow file name)`);
			if (d.phase !== "walked" && d.phase !== "actions-on") {
				throw new Error(`config.scrub.dispatch[${i}].phase: must be "walked" or "actions-on"`);
			}
			if (d.repoInput !== null && typeof d.repoInput !== "string") {
				throw new Error(`config.scrub.dispatch[${i}].repoInput: must be the input name that takes the session repo, or null`);
			}
			// The allowlist is the point of the entry: an input the config doesn't allowlist can
			// never be dispatched, so an entry without one is refused outright.
			if (typeof d.inputs !== "object" || d.inputs === null || Array.isArray(d.inputs) || Object.keys(d.inputs).length === 0) {
				throw new Error(`config.scrub.dispatch[${i}].inputs: must be a non-empty object allowlisting each input's values`);
			}
			const inputs: Record<string, string[]> = {};
			for (const [name, values] of Object.entries(d.inputs)) {
				if (!Array.isArray(values) || values.length === 0 || !values.every((v) => typeof v === "string")) {
					throw new Error(`config.scrub.dispatch[${i}].inputs.${name}: must be a non-empty array of allowed strings`);
				}
				inputs[name] = [...values];
			}
			return {
				repo: d.repo,
				workflow: d.workflow,
				phase: d.phase,
				repoInput: d.repoInput as string | null,
				inputs
			};
		});
		// One entry per workflow: a duplicate would make the guard's repo check ambiguous and
		// the dispatch's entry lookup order-dependent.
		const seenWorkflows = new Set<string>();
		for (const e of dispatch) {
			if (seenWorkflows.has(e.workflow))
				throw new Error(`config.scrub.dispatch: workflow "${e.workflow}" is listed more than once — one entry per workflow`);
			seenWorkflows.add(e.workflow);
		}
	}

	return {
		agents,
		credential: s.credential,
		otpSeed: s.otpSeed,
		...(packages ? { packages } : {}),
		holdingRepo: s.holdingRepo as string,
		protectedRepos: s.protectedRepos as string[],
		...numbers,
		...(dispatch ? { dispatch } : {})
	};
}

/** Build a name→rule index for O(1) allowlist checks. Lives in the router core (the invoke
 * surface needs it); re-exported so this module's consumers keep one import path. */
export { indexTools } from "./router-core.ts";
