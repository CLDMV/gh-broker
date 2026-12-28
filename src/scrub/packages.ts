/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/packages.ts
 *	@Date: 2026-12-24T00:00:00-08:00 (1798099200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T00:00:00-08:00 (1798099200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The packages linked to a repo, read over REST with a classic token (#390): the owner's image
 * upload token, or scrub's own. The token's client is built here, and it sends reads of the
 * account and of packages only. The answer is the linked packages, or why they are unknown —
 * never an empty list that wasn't read. A reason is a verb phrase built from fixed text, the
 * owner, a package's name and a status number: never GitHub's message, a header or the token.
 */

import { Octokit } from "@octokit/core";
import { isNpmPackageName } from "../core/config.ts";
import { IMAGE_NAME, ghcrOwner, type GhcrConfig } from "../core/verbs/ghcr/config.ts";
import {
	PACKAGE_TYPES,
	sentName,
	type LinkedPackage,
	type LookName,
	type LookedName,
	type OwnerPackages,
	type PackageType,
	type PackagesReader
} from "../core/verbs/scrub/destruction.ts";
import { authenticatedLogin } from "../core/verbs/scrub/repo-id.ts";
import { errStatus, isRecord, readList, recordOf, req } from "../core/verbs/scrub/rest.ts";
import { packageList } from "./reservations.ts";
import { limitedClient } from "./request-limit.ts";
import { tokenRefused, type ScrubToken } from "../core/verbs/scrub/token-refused.ts";

/** GitHub lists up to 10,000 packages. */
const LIMIT = 10_000;
const LIST = { id: (row: Record<string, unknown>) => row.id, pages: LIMIT / 100 };

/** Every request the packages token is ever sent with, all of them GET. */
const ROUTES: ReadonlySet<string> = new Set([
	"/user",
	"/orgs/{org}/packages",
	"/orgs/{org}/packages/{package_type}/{package_name}",
	"/users/{username}/packages",
	"/users/{username}/packages/{package_type}/{package_name}"
]);

/** The longest name of each kind, and what it may hold. */
const PLAIN_NAME = /^(?!.*\.\.)[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const NAME_RULES: Record<PackageType, { longest: number; fits: (name: string) => boolean }> = {
	container: { longest: 255, fits: (name) => IMAGE_NAME.test(name) },
	docker: { longest: 255, fits: (name) => IMAGE_NAME.test(name) },
	maven: { longest: 255, fits: (name) => PLAIN_NAME.test(name) },
	npm: { longest: 214, fits: (name) => isNpmPackageName(name) },
	nuget: { longest: 255, fits: (name) => PLAIN_NAME.test(name) },
	rubygems: { longest: 255, fits: (name) => PLAIN_NAME.test(name) }
};

/** Whether a name may go into an address. */
export const validPackageName = (type: PackageType, name: string): boolean => {
	const sent = sentName(type, name);
	return sent.length <= NAME_RULES[type].longest && NAME_RULES[type].fits(sent);
};

/** The credential that reads an owner's packages, or why there is none. */
export function packagesCredential(
	config: { scrub?: { packages?: { credential: string } | undefined } | undefined; ghcr?: Partial<GhcrConfig> | undefined },
	owner: string,
	has: (ref: string) => boolean
): { ref: string } | { why: string } {
	// Scrub's own token stands alone: without it there is no falling back.
	const ref = config.scrub?.packages?.credential ?? ghcrOwner(config.ghcr, owner)?.credential;
	if (ref === undefined) return { why: `got no packages credential: config.ghcr has no entry for ${owner}` };
	if (!has(ref))
		return { why: `got no packages credential: "${ref.slice("cred:".length)}" is not stored (re-run the installer to add it)` };
	return { ref };
}

export interface PackagesClientDeps {
	/** Each request's own time limit. */
	timeoutMs: number;
	baseUrl?: string;
	fetch?: typeof globalThis.fetch;
	/** Told every answer's headers; `answered` is false for a refusal. */
	seen?: (headers: unknown, answered: boolean) => void;
}

export interface PackagesReaderDeps extends PackagesClientDeps {
	/** The token for an owner's packages, or why there is none. */
	credential: (owner: string) => { token: string } | { why: string };
	/** A client over the scrub credential, for the organization membership only. */
	scrubOctokit: () => Octokit;
}

/** A reason the packages can't be read, thrown inside one read. */
export class Unknown extends Error {}

/** What GitHub's answer headers say against using the packages token's answer. */
function refuseHeaders(headers: unknown, scopesExpected: boolean): void {
	const h = recordOf(headers) ?? {};
	if (h["x-github-sso"] !== undefined) throw new Unknown("found that the packages credential isn't authorized for the organization's SSO");
	if (!scopesExpected) return;
	const header = h["x-oauth-scopes"];
	if (typeof header !== "string") throw new Unknown("got no scope list for the packages credential");
	const scopes = header.split(",").map((s) => s.trim());
	if (!scopes.includes("read:packages") && !scopes.includes("write:packages"))
		throw new Unknown("found that the packages credential has no read:packages or write:packages");
}

/** GitHub's packages calls take no fine-grained token. */
export function refuseFineGrained(token: string): void {
	if (token.startsWith("github_pat_"))
		throw new Unknown("found that the packages credential is a fine-grained token, which GitHub doesn't support for packages");
}

/** The packages token's client. It refuses every other request before sending, checks every answer, follows no
 * redirect and limits every request's time. */
export function packagesClient(token: string, deps: PackagesClientDeps): Octokit {
	const quiet = (): void => {};
	const inner = (): Octokit => {
		const octokit = new Octokit({
			auth: token,
			...(deps.baseUrl ? { baseUrl: deps.baseUrl } : {}),
			request: { redirect: "error", ...(deps.fetch ? { fetch: deps.fetch } : {}) },
			log: { debug: quiet, info: quiet, warn: quiet, error: quiet }
		});
		octokit.hook.wrap("request", async (request, options) => {
			if (options.method !== "GET" || !ROUTES.has(options.url)) throw new Error("the packages token is not sent with this request");
			let res;
			try {
				res = await request(options);
			} catch (err) {
				deps.seen?.(recordOf(recordOf(err)?.response)?.headers, false);
				// A refusal that carries the SSO header says more than its status, and a 404 means nothing without the scopes.
				refuseHeaders(recordOf(recordOf(err)?.response)?.headers, errStatus(err) === 404);
				throw err;
			}
			deps.seen?.(res.headers, true);
			refuseHeaders(res.headers, true);
			return res;
		});
		return octokit;
	};
	return limitedClient(inner, deps.timeoutMs)();
}

/** A failed request as a reason: its status, never its message. */
function failed(err: unknown, what: string, token: ScrubToken = "packages"): Unknown {
	if (err instanceof Unknown) return err;
	// A request that got no answer (a timeout, no network) carries a made-up status.
	const status = recordOf(err)?.response === undefined ? undefined : errStatus(err);
	const refused = tokenRefused({ status }, token);
	if (refused !== undefined) return new Unknown(`found that ${refused}`);
	return new Unknown(status === undefined ? `got no answer ${what}` : `got status ${status} ${what}`);
}

type OwnerType = "Organization" | "User";

/** The account's membership of the organization, asked with the scrub credential. */
export async function readMembership(owner: string, username: string, deps: Pick<PackagesReaderDeps, "scrubOctokit" | "timeoutMs">) {
	const scrub = limitedClient(deps.scrubOctokit, deps.timeoutMs)();
	return (await req(scrub, "GET /orgs/{org}/memberships/{username}", { org: owner, username })).data;
}

/** The account has to see every package of the owner: an active owner of the organization, or the personal account
 * itself. */
export async function requireOwnership(
	login: string,
	owner: string,
	ownerType: OwnerType,
	deps: Pick<PackagesReaderDeps, "scrubOctokit" | "timeoutMs">
): Promise<void> {
	if (ownerType === "User") {
		if (login.toLowerCase() !== owner.toLowerCase())
			throw new Unknown(`found that the packages credential belongs to another account than ${owner}`);
		return;
	}
	const notOwner = `found that the packages credential belongs to an account that isn't an active owner of ${owner}`;
	try {
		const { role, state } = await readMembership(owner, login, deps);
		if (role !== "admin" || state !== "active") throw new Unknown(notOwner);
	} catch (err) {
		if (errStatus(err) === 404) throw new Unknown(notOwner);
		throw failed(err, `asking with the scrub credential who owns ${owner}`, "scrub");
	}
}

/** {@link requireOwnership} for the account of the token, whose login is returned. */
export async function requireOwner(
	octokit: Octokit,
	owner: string,
	ownerType: OwnerType,
	deps: Pick<PackagesReaderDeps, "scrubOctokit" | "timeoutMs">
): Promise<string> {
	const login = await authenticatedLogin(octokit).catch((err: unknown) => {
		throw failed(err, "reading the packages credential's login");
	});
	if (login === undefined) throw new Unknown("got no login for the packages credential");
	await requireOwnership(login, owner, ownerType, deps);
	return login;
}

/** One entry, from a list or read by name, as scrub keeps it, with the id of the repo it is linked to (null: none).
 * Anything missing or wrong makes the packages unknown. */
function entryOf(value: unknown, type: PackageType, owner: string): { entry: LinkedPackage; repo: number | null } {
	const row = isRecord(value) ? value : {};
	const { id, name, visibility, version_count: versions, html_url: url, repository } = row;
	const wrong = new Unknown(`got a ${type} package of ${owner} without its id, name, type or visibility, or with a wrong version count`);
	if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0) throw wrong;
	if (typeof name !== "string" || name === "" || row.package_type !== type) throw wrong;
	if (typeof visibility !== "string" || visibility === "") throw wrong;
	// GitHub leaves the count out of container packages.
	if (versions !== undefined && (typeof versions !== "number" || !Number.isSafeInteger(versions) || versions < 0)) throw wrong;
	let repo: number | null = null;
	if (repository !== undefined && repository !== null) {
		const linked = recordOf(repository)?.id;
		if (typeof linked !== "number" || !Number.isSafeInteger(linked))
			throw new Unknown(
				`found the ${type} package ${packageList([name])} of ${owner} without the repository's id, so whether it is linked here is unknown`
			);
		repo = linked;
	}
	// The address comes from the answer and is shown to the user: only GitHub's own.
	const shown = typeof url === "string" && url.startsWith("https://github.com/") ? url : undefined;
	return {
		entry: { id, type, name, visibility, ...(versions !== undefined ? { versions } : {}), ...(shown !== undefined ? { url: shown } : {}) },
		repo
	};
}

/** Every package of the owner, from the six lists. */
async function ownerLists(octokit: Octokit, owner: string, ownerType: OwnerType): Promise<Array<ReturnType<typeof entryOf>>> {
	const rows: Array<ReturnType<typeof entryOf>> = [];
	for (const type of PACKAGE_TYPES) {
		const what = `listing the ${type} packages of ${owner}`;
		const list = await (
			ownerType === "Organization"
				? readList(octokit, "GET /orgs/{org}/packages", { org: owner, package_type: type }, LIST)
				: readList(octokit, "GET /users/{username}/packages", { username: owner, package_type: type }, LIST)
		).catch((err: unknown) => {
			throw failed(err, what);
		});
		if (!list.known) throw new Unknown(`got a wrong list ${what}: it ${list.why}`);
		// These lists carry no total, so one that fills GitHub's limit can't be shown complete.
		if (list.total === null && list.items.length >= LIMIT)
			throw new Unknown(`got a list ${what} that stops at GitHub's limit of ${LIMIT} items, so it can't be shown complete`);
		for (const item of list.items) rows.push(entryOf(item, type, owner));
	}
	return rows;
}

/** One package asked for by its name, or null where GitHub has none under it that the token can see. A name that
 * can't go into an address is not sent. */
async function byName(
	octokit: Octokit,
	owner: string,
	ownerType: OwnerType,
	{ type, name }: LookName
): Promise<ReturnType<typeof entryOf> | null | "unsendable"> {
	if (!validPackageName(type, name)) return "unsendable";
	const named = { package_type: type, package_name: sentName(type, name) };
	try {
		const res =
			ownerType === "Organization"
				? await req(octokit, "GET /orgs/{org}/packages/{package_type}/{package_name}", { org: owner, ...named })
				: await req(octokit, "GET /users/{username}/packages/{package_type}/{package_name}", { username: owner, ...named });
		return entryOf(res.data, type, owner);
	} catch (err) {
		if (!(err instanceof Unknown) && errStatus(err) === 404) return null;
		throw failed(err, `asking for the ${type} package ${packageList([name])} of ${owner}`);
	}
}

/** The reader the destruction read asks for a repo's packages. `last`: the lists alone, read anew. */
export function packagesReader(deps: PackagesReaderDeps): PackagesReader {
	return async ({ owner, ownerType, repoId, names, lists, last }) => {
		try {
			let found: ReturnType<PackagesReaderDeps["credential"]>;
			try {
				found = deps.credential(owner);
			} catch {
				return { known: false, why: "got no readable packages credential" };
			}
			if ("why" in found) return { known: false, why: found.why };
			refuseFineGrained(found.token);
			const octokit = packagesClient(found.token, deps);
			const read = async (): Promise<OwnerPackages> => {
				try {
					if (!last) await requireOwner(octokit, owner, ownerType, deps);
					return { known: true, rows: await ownerLists(octokit, owner, ownerType) };
				} catch (err) {
					return { known: false, why: failed(err, "reading the packages").message };
				}
			};
			// The owner check and the lists are read once for each owner of one call.
			const key = owner.toLowerCase();
			const listed = lists?.get(key) ?? read();
			lists?.set(key, listed);
			const all = await listed;
			if (!all.known) return all;

			const linked = new Map<number, LinkedPackage>();
			// One image can be listed as `docker` and as `container`, under one id.
			const add = (row: ReturnType<typeof entryOf>): void => {
				if (row.repo === repoId && !linked.has(row.entry.id)) linked.set(row.entry.id, row.entry);
			};
			all.rows.forEach(add);
			const looked: LookedName[] = [];
			const gaps = new Set<string>();
			const done = new Set<string>();
			for (const name of names) {
				const sent = sentName(name.type, name.name);
				const once = `${name.type} ${sent}`;
				if (done.has(once)) continue;
				done.add(once);
				const row =
					all.rows.find((r) => r.entry.type === name.type && sentName(name.type, r.entry.name) === sent) ??
					(await byName(octokit, owner, ownerType, name));
				if (row === "unsendable") {
					// The repo's own name is asked for as an image: where no image can have it, nothing was missed. A name
					// recorded at the open came from GitHub's list, so it is shown.
					const { from, type } = name;
					if (from.source !== "repo")
						gaps.add(
							`a name of the ${from.by}'s own that can't be looked up (${type}${from.source === "open" ? ` ${packageList([name.name])}` : ""})`
						);
					continue;
				}
				if (row) add(row);
				const link = !row ? undefined : row.repo === repoId ? "here" : "elsewhere";
				looked.push({ ...name, ...(link ? { link } : {}) });
			}
			return { known: true, items: [...linked.values()], looked, ...(gaps.size > 0 ? { gaps: [...gaps] } : {}) };
		} catch (err) {
			return { known: false, why: failed(err, "reading the packages").message };
		}
	};
}
