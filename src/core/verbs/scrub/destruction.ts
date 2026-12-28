/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/destruction.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:29-08:00 (1796802569)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The destruction-set read (design #291 §3b, R4/M12): the broker reads what deleting the
 * repo destroys, itself — the agent can't set or hide any of it, and the user's code is
 * the acknowledgement. Pure: the Octokit client is injected, every request bounded by the
 * caller's signal.
 *
 * This read covers every field of §3b: the repo GET's counts and flags, the projects
 * list, releases and their assets, deploy keys, Actions artifacts, the repo/secret counts
 * (repo, environment, Dependabot, Codespaces — counts only, never values), repository
 * security advisories, and — via one GraphQL query — the PR, discussion and Packages
 * counts. Every list goes through the strict reader (rest.ts readList): a list the API
 * answers wrongly, or one past its walk cap, is `null` with its reason in `unread`, never
 * zero or short. The growth check compares only the fields both sides read; a reserve over
 * an unknown field is refused before any code is asked for.
 */

import type { Octokit } from "@octokit/core";
import { escapeText } from "../../../escape-text.ts";
import {
	answerStatus,
	errMessage,
	errStatus,
	gql,
	gqlOptional,
	readList,
	recordOf,
	req,
	withSignal,
	type Endpoints,
	type ListSpec,
	type RowOf
} from "./rest.ts";

/** Each entry's identity for the entries whose growth is judged by identity as well as
 * count (design §3c, "How grown is judged"): the id or name, never a value. A field the
 * read could not answer is absent — the growth check then compares counts only. */
export interface DestructionIdentities {
	forks?: string[];
	releases?: string[];
	deployKeys?: string[];
	packages?: string[];
	securityAdvisories?: string[];
	secrets?: { repo?: string[]; environment?: string[]; dependabot?: string[]; codespaces?: string[] };
}

/** What can stop a scrub, read whole or not at all. */
export interface RepoStops {
	archived: boolean;
	format: "sha1" | "sha256";
	/** The tags of the releases marked immutable: GitHub never lets one be used again under the repo's name. */
	immutable: string[];
}

export interface DestructionSet {
	forks: number | null;
	pullRequests: number | null;
	discussions: number | null;
	wiki: boolean;
	projects: number | null;
	releases: number | null;
	releaseAssets: number | null;
	packages: number | null;
	pages: boolean;
	actionsArtifacts: number | null;
	securityAdvisories: number | null;
	/** Whose values are lost for good — only the counts are ever recorded. */
	secrets: { repo: number | null; environment: number | null; dependabot: number | null; codespaces: number | null };
	deployKeys: number | null;
	/** Shown only: their growth never counts as the set having grown (user ruling). */
	stars: number | null;
	watchers: number | null;
	/** The entries' identities (§3c): a deleted fork replaced by a new one is growth. */
	identities?: DestructionIdentities;
	/** What the credential cannot see: `forks` is how many more forks GitHub counts than the list shows; `discussions`, that the
	 * count can't vouch for old ones (`"off"` when the flag said so, `"unknown"` when it wasn't answered). Shown, never compared. */
	hidden?: { forks?: number; discussions?: "off" | "unknown" };
	/** Absent means not known, which refuses a reserve: it never stands for "nothing stops". */
	stops?: RepoStops;
	/** Why `stops` is missing. Never read back from the store. */
	gap?: string;
	/** Why a field is unknown, keyed like `unknownDestructionKey` (`releases`, `secrets.repo`). Never stored: a set with a reason is never reserved. */
	unread?: Record<string, string>;
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

/** A row's name when it is a string (the secrets, environments and similar routes name their rows). */
const named = (row: Record<string, unknown>): unknown => (typeof row.name === "string" ? row.name : undefined);

/** The lists the destruction read walks. Where GitHub documents a limit, the cap covers it (secrets: 100 a repo or environment). */
const LISTS = {
	secrets: { key: "secrets", id: named },
	environments: { key: "environments", id: named },
	id: { id: (row: Record<string, unknown>) => row.id },
	forks: { id: (row: Record<string, unknown>) => row.id, pages: 50 },
	releases: { id: (row: Record<string, unknown>) => row.id, pages: 50 },
	advisories: { id: (row: Record<string, unknown>) => row.ghsa_id, pages: 1 }
} satisfies Record<string, ListSpec>;

/** The stops from the repository, its release list and its object format, or why one of them is missing. */
async function readStops(
	octokit: Octokit,
	base: { owner: string; repo: string },
	archived: unknown,
	releases: ReadonlyArray<{ immutable?: unknown; tag_name?: unknown }> | null,
	opts: { signal?: AbortSignal }
): Promise<{ stops: RepoStops } | { gap: string }> {
	const name = `${base.owner}/${base.repo}`;
	if (typeof archived !== "boolean") return { gap: `${name} has no archived mark` };
	if (releases === null) return { gap: `The release list of ${name} could not be read` };
	const immutable: string[] = [];
	for (const release of releases) {
		const tag = typeof release.tag_name === "string" ? release.tag_name : "";
		if (typeof release.immutable !== "boolean") return { gap: `Release ${escapeText(tag)} of ${name} has no immutable mark` };
		if (!release.immutable) continue;
		if (!tag) return { gap: `An immutable release of ${name} has no tag` };
		immutable.push(tag);
	}
	try {
		const res = await req(octokit, "GET /repos/{owner}/{repo}/hash-algorithm", { ...base, ...withSignal(opts) });
		const format: unknown = res.data.hash_algorithm;
		if (format === "sha1" || format === "sha256") return { stops: { archived, format, immutable } };
		return { gap: `The object format of ${name} is not one scrub knows` };
	} catch (err) {
		return { gap: `The object format of ${name} could not be read (${answerStatus(err) ?? escapeText(errMessage(err))})` };
	}
}

/** One list through the reader. A list the reader cannot vouch for is `null`, with its reason in `unread[key]`. */
async function walk<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"],
	list: ListSpec,
	key: string,
	unread: Record<string, string>,
	signal: { signal?: AbortSignal }
): Promise<RowOf<R>[] | null> {
	const read = await readList(octokit, route, params, list, signal);
	if (read.known) return read.items;
	unread[key] = read.why;
	return null;
}

/** One GraphQL query's data, or undefined when the response carries errors or no data
 * (the envelope's parse lives in the bridge's gql). */
const graphql = (
	octokit: Octokit,
	query: string,
	variables: Record<string, unknown>,
	signal: { signal?: AbortSignal }
): Promise<Record<string, unknown> | undefined> =>
	gql(octokit, query, variables, signal).then((envelope) => (envelope?.errors === undefined ? envelope?.data : undefined));

const totalCount = (node: unknown): number | null => count(gqlOptional(recordOf(node), "totalCount"));

/** The most pages the package walk reads (100 a page); past it the names are unknown. */
const PACKAGES_PAGES = 10;

/**
 * Every package on the repository: the first page came with the count query, the rest
 * follow `pageInfo`. Returns the names (several packages of different types may share
 * one) once the read is proven complete, else null, so the caller reports the packages as
 * unknown. Complete means: every page repeats the same total, every entry has a name and
 * an id, the ids are unique, and the number of unique ids is the total.
 */
async function readPackageNames(
	octokit: Octokit,
	owner: string,
	repo: string,
	firstPage: Record<string, unknown> | undefined,
	signal: { signal?: AbortSignal }
): Promise<string[] | null> {
	const total = totalCount(firstPage);
	if (total === null) return null;
	const names: string[] = [];
	const ids = new Set<string>();
	let page = firstPage;
	for (let pages = 0; pages < PACKAGES_PAGES; pages++) {
		if (totalCount(page) !== total) return null; // a total that moves between pages or is missing
		const nodes = gqlOptional(page, "nodes");
		if (nodes !== undefined) {
			if (!Array.isArray(nodes)) return null;
			for (const node of nodes) {
				const entry = recordOf(node);
				const name = entry?.name;
				const id = entry?.id;
				if (typeof name !== "string" || name === "" || typeof id !== "string" || id === "") return null;
				if (ids.has(id)) return null; // the same package twice can't stand in for a missing one
				ids.add(id);
				names.push(name);
			}
		}
		const info = recordOf(gqlOptional(page, "pageInfo"));
		if (gqlOptional(info, "hasNextPage") !== true) return ids.size === total ? names : null;
		const cursor = gqlOptional(info, "endCursor");
		if (typeof cursor !== "string" || cursor === "") return null;
		const next = await graphql(
			octokit,
			`
				query ($owner: String!, $repo: String!, $after: String!) {
					repository(owner: $owner, name: $repo) {
						packages(first: 100, after: $after) {
							totalCount
							pageInfo {
								hasNextPage
								endCursor
							}
							nodes {
								id
								name
							}
						}
					}
				}
			`,
			{ owner, repo, after: cursor },
			signal
		);
		page = recordOf(gqlOptional(recordOf(gqlOptional(next, "repository")), "packages"));
		if (!page) return null;
	}
	return null;
}

/**
 * Read the destruction set for `owner/repo`. `repoId` selects the org secrets whose
 * selected-repos list held the repo. Throws on any failed request — the caller refuses
 * (a set it cannot read is a set it cannot show or compare).
 */
export async function readDestructionSet(
	octokit: Octokit,
	owner: string,
	repo: string,
	repoId: number,
	opts: { signal?: AbortSignal } = {}
): Promise<DestructionSet> {
	const res = await req(octokit, "GET /repos/{owner}/{repo}", { owner, repo, ...withSignal(opts) });
	const d = res.data; // the map's typed repo shape
	// What could not be read, and why (keyed like unknownDestructionKey).
	const unread: Record<string, string> = {};
	const base = { owner, repo };
	const set: DestructionSet = {
		forks: null,
		pullRequests: null,
		discussions: null,
		wiki: false,
		projects: null,
		releases: null,
		releaseAssets: null,
		packages: null,
		pages: false,
		actionsArtifacts: null,
		securityAdvisories: null,
		secrets: { repo: null, environment: null, dependabot: null, codespaces: null },
		deployKeys: null,
		stars: count(d.stargazers_count),
		watchers: count(d.subscribers_count)
	};
	// GitHub's schema requires both flags. One that is missing still reads false, with a
	// reason, so the reserve refuses instead of treating "unknown" as "none".
	for (const [flag, field] of [
		["wiki", "has_wiki"],
		["pages", "has_pages"]
	] as const) {
		const value = d[field];
		if (typeof value === "boolean") set[flag] = value;
		else unread[flag] = `got no ${field} flag from the repository`;
	}
	// GitHub doesn't say what the discussion count answers while the feature is off.
	if (d.has_discussions !== true) set.hidden = { discussions: d.has_discussions === false ? "off" : "unknown" };
	// The entries' identities (§3c), collected into one local object and attached to the
	// set once at the end of the read — a field the read could not answer stays absent.
	const identities: DestructionIdentities = {};
	// The identities are the entries' NUMERIC ids (should-fix 2): a full_name, a release
	// name or a deploy-key title can be renamed without the entry changing — the id is
	// the identity, and a swapped entry must read as growth. The secrets routes expose no
	// id, so their names stay.
	const forkItems = await walk(octokit, "GET /repos/{owner}/{repo}/forks", base, LISTS.forks, "forks", unread, opts);
	if (forkItems !== null) {
		set.forks = forkItems.length;
		identities.forks = forkItems.map((f) => String(f.id));
		// The credential sees only some forks (a private fork of a private repo, say), and
		// deleting a private repo deletes its private forks: the gap is shown, never compared.
		const counted = count(d.forks_count);
		if (counted !== null && counted > forkItems.length) set.hidden = { ...set.hidden, forks: counted - forkItems.length };
	}

	// One row, the count only: the Actions artifacts move with every CI run.
	const artifacts = await req(octokit, "GET /repos/{owner}/{repo}/actions/artifacts", { owner, repo, per_page: 1, ...withSignal(opts) });
	set.actionsArtifacts = count(artifacts.data.total_count);
	if (set.actionsArtifacts === null) unread.actionsArtifacts = "gave a total that is not a number";

	// The secrets: one walk each, which carries the total (matched against the names).
	for (const [field, route] of [
		["repo", "GET /repos/{owner}/{repo}/actions/secrets"],
		["dependabot", "GET /repos/{owner}/{repo}/dependabot/secrets"],
		["codespaces", "GET /repos/{owner}/{repo}/codespaces/secrets"]
	] as const) {
		const items = await walk(octokit, route, base, LISTS.secrets, `secrets.${field}`, unread, opts);
		if (items === null) continue;
		set.secrets[field] = items.length;
		identities.secrets = { ...identities.secrets, [field]: items.map((item) => String(item.name)) };
	}

	const keyItems = await walk(octokit, "GET /repos/{owner}/{repo}/keys", base, LISTS.id, "deployKeys", unread, opts);
	if (keyItems !== null) {
		set.deployKeys = keyItems.length;
		identities.deployKeys = keyItems.map((k) => String(k.id));
	}
	// Repository advisories only exist on public repos: GitHub answers 404 for a private
	// one. That 404 (and only that, read against the repo's own `private` flag above) is a
	// known zero with no identities, so a repo that turns public between the reserve and
	// the approve reads its new advisories as growth. Any other failure still fails the read.
	// One page is read: 100 or more advisories cannot be shown complete, so they are unknown.
	let advisoryItems: Array<Record<string, unknown>> | null;
	try {
		advisoryItems = await walk(
			octokit,
			"GET /repos/{owner}/{repo}/security-advisories",
			base,
			LISTS.advisories,
			"securityAdvisories",
			unread,
			opts
		);
	} catch (err) {
		if (d.private === true && errStatus(err) === 404) advisoryItems = [];
		else throw err;
	}
	if (advisoryItems !== null) {
		set.securityAdvisories = advisoryItems.length;
		identities.securityAdvisories = advisoryItems.map((a) => String(a.ghsa_id));
	}

	// Releases and their assets, from one walk. A release without an assets list leaves
	// the asset total unknown, never short.
	const releaseItems = await walk(octokit, "GET /repos/{owner}/{repo}/releases", base, LISTS.releases, "releases", unread, opts);
	if (releaseItems !== null) {
		set.releases = releaseItems.length;
		identities.releases = releaseItems.map((r) => String(r.id));
		let assets = 0;
		for (const item of releaseItems) {
			if (!Array.isArray(item.assets)) {
				unread.releaseAssets = "has a release without an assets list";
				break;
			}
			assets += item.assets.length;
		}
		if (unread.releaseAssets === undefined) set.releaseAssets = assets;
	} else unread.releaseAssets = String(unread.releases); // the walk above recorded why
	Object.assign(set, await readStops(octokit, base, d.archived, releaseItems, opts));

	// Projects (only when they are on; off means zero). The classic projects API is
	// RETIRED upstream (the route is gone from @octokit/openapi): GitHub answers 410 Gone
	// or 404 — a repo whose flag survived reads as zero projects, not a failed read.
	if (d.has_projects === true) {
		try {
			const projects = await walk(octokit, "GET /repos/{owner}/{repo}/projects", base, LISTS.id, "projects", unread, opts);
			set.projects = projects === null ? null : projects.length;
		} catch (err) {
			if (errStatus(err) === 404 || errStatus(err) === 410) set.projects = 0;
			else throw err;
		}
	} else if (d.has_projects === false) {
		set.projects = 0;
	} else {
		unread.projects = "got no has_projects flag from the repository";
	}

	// Environment secrets: the sum of the per-environment counts (values are never read).
	// Only an organization's repos are read; for any other owner type the answer is unknown.
	if (d.owner?.type === "Organization") {
		const environments = await walk(
			octokit,
			"GET /repos/{owner}/{repo}/environments",
			base,
			LISTS.environments,
			"secrets.environment",
			unread,
			opts
		);
		let envSecrets = 0;
		// Identities are `<environment>/<name>`: a secret name never holds a "/", so the
		// LAST slash is always the separator, even when the environment name has one.
		const envIdentities: string[] = [];
		let complete = environments !== null;
		for (const env of environments ?? []) {
			const names = await walk(
				octokit,
				"GET /repos/{owner}/{repo}/environments/{environment_name}/secrets",
				{ ...base, environment_name: String(env.name) },
				LISTS.secrets,
				"secrets.environment",
				unread,
				opts
			);
			if (names === null) {
				complete = false;
				break;
			}
			envSecrets += names.length;
			for (const entry of names) envIdentities.push(`${String(env.name)}/${String(entry.name)}`);
		}
		if (complete) {
			identities.secrets = { ...identities.secrets, environment: envIdentities };
			set.secrets.environment = envSecrets;
		}
	} else {
		unread["secrets.environment"] = "did not cover environments: the owner is not an organization";
	}

	// The GraphQL counts: PRs, discussions and Packages share the repository object. The
	// packages connection names its nodes, and GitHub's rule is that a connection read
	// for nodes carries `first` or `last`, so it asks for a page of 100 and walks the rest.
	const graph = await graphql(
		octokit,
		`
			query ($owner: String!, $repo: String!) {
				repository(owner: $owner, name: $repo) {
					pullRequests {
						totalCount
					}
					discussions {
						totalCount
					}
					packages(first: 100) {
						totalCount
						pageInfo {
							hasNextPage
							endCursor
						}
						nodes {
							id
							name
						}
					}
				}
			}
		`,
		{ owner, repo },
		opts
	);
	if (graph) {
		// The document's repository node: checked (a non-object is a mistyped read).
		const repositoryRaw = gqlOptional(graph, "repository");
		const repository = recordOf(repositoryRaw);
		if (repository) {
			set.pullRequests = totalCount(gqlOptional(repository, "pullRequests"));
			set.discussions = totalCount(gqlOptional(repository, "discussions"));
			const packagesNode = recordOf(gqlOptional(repository, "packages"));
			const total = totalCount(packagesNode);
			const names = await readPackageNames(octokit, owner, repo, packagesNode, opts);
			// The names must agree with the total: when they don't (or can't be read) the
			// packages are unknown, never "unchanged".
			set.packages = total !== null && names !== null ? total : null;
			if (names !== null && Array.isArray(gqlOptional(packagesNode, "nodes"))) identities.packages = names;
		}
	}
	// Whatever is still unknown has its reason (stars and watchers are shown, never compared).
	for (const key of ["pullRequests", "discussions", "packages"] as const)
		if (set[key] === null) unread[key] = "got no count from the GraphQL read";
	if (Object.keys(unread).length > 0) set.unread = unread;
	set.identities = identities;
	return set;
}
