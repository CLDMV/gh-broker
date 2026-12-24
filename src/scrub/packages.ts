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
 * The packages linked to a repo, read over REST with the packages token (#390). The token's
 * client is built here and never handed out, and it makes three calls only: `GET /user` and
 * the organization's or the user's package list. The answer is the linked packages, or why
 * they are unknown — never an empty list that wasn't read. A reason is a verb phrase built
 * from fixed text, the owner, a package's name and a status number: never GitHub's message,
 * a header or the token.
 */

import { Octokit } from "@octokit/core";
import { authenticatedLogin } from "../core/verbs/scrub/repo-id.ts";
import { NO_PACKAGES_CREDENTIAL, type LinkedPackage, type PackagesReader } from "../core/verbs/scrub/destruction.ts";
import { errStatus, isRecord, readList, recordOf, req, withSignal } from "../core/verbs/scrub/rest.ts";
import { packageList } from "./reservations.ts";

/** The package types read. `maven` isn't asked for: its answer couldn't be trusted (#390). */
const PACKAGE_TYPES = ["container", "docker", "npm", "nuget", "rubygems"] as const;

/** GitHub lists up to 10,000 packages. */
const LIMIT = 10_000;
const LIST = { id: (row: Record<string, unknown>) => row.id, pages: LIMIT / 100 };

export interface PackagesReaderDeps {
	/** The packages token, or undefined when none is configured or stored. */
	token: () => string | undefined;
	/** A client over the scrub credential, for the organization membership only. */
	scrubOctokit: () => Octokit;
	/** Each request's own time limit. */
	timeoutMs: number;
	baseUrl?: string;
	fetch?: typeof globalThis.fetch;
}

/** A reason the packages can't be read, thrown inside one read. */
class Unknown extends Error {}

/** What GitHub's answer headers say against using the packages token's answer. */
function refuseHeaders(headers: unknown, scopesExpected: boolean): void {
	const h = recordOf(headers) ?? {};
	if (h["x-github-sso"] !== undefined) throw new Unknown("found that the packages credential isn't authorized for the organization's SSO");
	if (!scopesExpected) return;
	const header = h["x-oauth-scopes"];
	if (typeof header !== "string") throw new Unknown("got no scope list for the packages credential");
	const scopes = header
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	if (!scopes.includes("read:packages")) throw new Unknown("found that the packages credential has no read:packages");
	if (scopes.length > 1) throw new Unknown("found that the packages credential has more than read:packages");
}

/** The packages token's client: every answer is checked, every request has its own time limit. */
function packagesClient(token: string, deps: PackagesReaderDeps): Octokit {
	const quiet = (): void => {};
	const octokit = new Octokit({
		auth: token,
		...(deps.baseUrl ? { baseUrl: deps.baseUrl } : {}),
		...(deps.fetch ? { request: { fetch: deps.fetch } } : {}),
		log: { debug: quiet, info: quiet, warn: quiet, error: quiet }
	});
	octokit.hook.wrap("request", async (request, options) => {
		let res;
		try {
			res = await request({ ...options, request: { ...options.request, signal: AbortSignal.timeout(deps.timeoutMs) } });
		} catch (err) {
			// A refusal that carries the SSO header says more than its status.
			refuseHeaders(recordOf(recordOf(err)?.response)?.headers, false);
			throw err;
		}
		refuseHeaders(res.headers, true);
		return res;
	});
	return octokit;
}

/** A failed request as a reason: its status, never its message. */
function failed(err: unknown, what: string): Unknown {
	if (err instanceof Unknown) return err;
	// A request that got no answer (a timeout, no network) carries a made-up status.
	const status = recordOf(err)?.response === undefined ? undefined : errStatus(err);
	if (status === 401) return new Unknown("found that the packages credential is expired or revoked (401)");
	return new Unknown(status === undefined ? `got no answer ${what}` : `got status ${status} ${what}`);
}

/** The token's account has to see every package of the owner: an active owner of the
 * organization (asked with the scrub credential), or the personal account itself. */
async function requireOwner(login: string, owner: string, ownerType: "Organization" | "User", deps: PackagesReaderDeps): Promise<void> {
	if (ownerType === "User") {
		if (login.toLowerCase() !== owner.toLowerCase())
			throw new Unknown(`found that the packages credential belongs to another account than ${owner}`);
		return;
	}
	const notOwner = `found that the packages credential belongs to an account that isn't an active owner of ${owner}`;
	try {
		const res = await req(deps.scrubOctokit(), "GET /orgs/{org}/memberships/{username}", {
			org: owner,
			username: login,
			...withSignal({ signal: AbortSignal.timeout(deps.timeoutMs) })
		});
		if (res.data.role !== "admin" || res.data.state !== "active") throw new Unknown(notOwner);
	} catch (err) {
		if (errStatus(err) === 404) throw new Unknown(notOwner);
		throw failed(err, `asking with the scrub credential who owns ${owner}`);
	}
}

/**
 * Whether a list entry is linked to the repo. THE ONE PLACE try T2 decides (#390): until it
 * has shown that GitHub leaves `repository` out only for a package with no link, a row
 * without it is "unknown", not "elsewhere".
 */
function linkOf(row: Record<string, unknown>, repoId: number): "here" | "elsewhere" | "unknown" {
	const id = recordOf(row.repository)?.id;
	if (typeof id !== "number" || !Number.isSafeInteger(id)) return "unknown";
	return id === repoId ? "here" : "elsewhere";
}

/** One list entry as scrub keeps it, or undefined when a field is missing or wrong. */
function entryOf(row: Record<string, unknown>, type: string): LinkedPackage | undefined {
	const { id, name, visibility, version_count: versions, html_url: url } = row;
	if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0) return undefined;
	if (typeof name !== "string" || name === "" || row.package_type !== type) return undefined;
	if (typeof visibility !== "string" || visibility === "") return undefined;
	if (typeof versions !== "number" || !Number.isSafeInteger(versions) || versions < 0) return undefined;
	// The address comes from the answer and is shown to the user: only GitHub's own.
	const shown = typeof url === "string" && url.startsWith("https://github.com/") ? url : undefined;
	return { id, type, name, versions, visibility, ...(shown !== undefined ? { url: shown } : {}) };
}

/** The reader the destruction read asks for a repo's packages. */
export function packagesReader(deps: PackagesReaderDeps): PackagesReader {
	return async ({ owner, ownerType, repoId }) => {
		try {
			let token: string | undefined;
			try {
				token = deps.token();
			} catch {
				throw new Unknown("got no readable packages credential (scrub.packages.credential)");
			}
			if (!token) return { known: false, why: NO_PACKAGES_CREDENTIAL };
			if (token.startsWith("github_pat_"))
				throw new Unknown("found that the packages credential is a fine-grained token, which GitHub doesn't support for packages");
			const octokit = packagesClient(token, deps);
			// The first answer carries the scope check, before any list is asked for.
			const login = await authenticatedLogin(octokit).catch((err: unknown) => {
				throw failed(err, "reading the packages credential's login");
			});
			if (login === undefined) throw new Unknown("got no login for the packages credential");
			await requireOwner(login, owner, ownerType, deps);
			const linked = new Map<number, LinkedPackage>();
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
				for (const item of list.items) {
					const row = isRecord(item) ? item : {};
					const entry = entryOf(row, type);
					if (!entry) throw new Unknown(`got a ${type} package of ${owner} without its id, name, type, visibility or version count`);
					const link = linkOf(row, repoId);
					if (link === "unknown")
						throw new Unknown(
							`found the ${type} package ${packageList([entry.name])} of ${owner} without a repository, so whether it is linked here is unknown`
						);
					// One image can be listed as `docker` and as `container`, under one id.
					if (link === "here" && !linked.has(entry.id)) linked.set(entry.id, entry);
				}
			}
			return { known: true, items: [...linked.values()] };
		} catch (err) {
			return { known: false, why: failed(err, "reading the packages").message };
		}
	};
}
