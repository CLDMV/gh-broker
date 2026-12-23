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
 * counts. A field the API cannot answer stays `null`: the reserve result marks it "not
 * yet read" instead of claiming a count, and the growth check compares only the fields
 * both sides read. Array endpoints paginate until a short page, up to a cap past which
 * the field reads as a lower bound... a lower bound understates a destruction set, so
 * past the cap the field is `null` (marked) instead.
 */

import type { Octokit } from "@octokit/core";
import { errStatus, gql, gqlOptional, recordOf, req, withSignal, type Endpoints, type SignalOption } from "./rest.ts";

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
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

const PAGE = 100;
/** How many pages an array endpoint walks before the field reads as null (marked). */
const PAGES = 10;

/** Collect an array endpoint until a short page; past the cap the total is unknown (null). */
/** The page-item extraction for an array route. The environments route wraps its items in
 * `environments` and the secrets routes in `secrets` (both beside a `total_count`); the
 * checked narrowing (typeof) sits right here, in one place. */
function destructItems(data: unknown): unknown[] {
	if (Array.isArray(data)) return data;
	const record = recordOf(data);
	if (!record) return []; // the checked narrowing (a non-object reads as empty)
	const wrapped = record.environments ?? record.secrets;
	return Array.isArray(wrapped) ? wrapped : [];
}

async function collectAll<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"] & SignalOption
): Promise<unknown[] | null> {
	const items: unknown[] = [];
	for (let page = 1; page <= PAGES; page++) {
		// The same spread-narrowing as collectList (rest.ts): TS cannot prove the spread of
		// a generic params still satisfies the generic type.
		const pageParams = { ...params, per_page: PAGE, page } as Endpoints[R]["parameters"] & SignalOption;
		const res = await req(octokit, route, pageParams);
		const pageItems = destructItems(res.data);
		items.push(...pageItems);
		if (pageItems.length < PAGE) return items;
	}
	return null; // past the cap: unknown, marked
}

/** A paginated count; past the cap, unknown (null). */
async function countAll<R extends keyof Endpoints>(
	octokit: Octokit,
	route: R,
	params: Endpoints[R]["parameters"] & SignalOption
): Promise<number | null> {
	const items = await collectAll(octokit, route, params);
	return items === null ? null : items.length;
}

/** One GraphQL query's data, or undefined when the response carries errors or no data
 * (the envelope's parse lives in the bridge's gql). */
const graphql = (octokit: Octokit, query: string, variables: Record<string, unknown>): Promise<Record<string, unknown> | undefined> =>
	gql(octokit, query, variables).then((envelope) => (envelope?.errors === undefined ? envelope?.data : undefined));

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
	firstPage: Record<string, unknown> | undefined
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
			{ owner, repo, after: cursor }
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
	const forkItems = await collectAll(octokit, "GET /repos/{owner}/{repo}/forks", { owner, repo, ...withSignal(opts) });
	const set: DestructionSet = {
		forks: forkItems === null ? count(d.forks_count) : forkItems.length,
		pullRequests: null,
		discussions: null,
		wiki: d.has_wiki === true,
		projects: null,
		releases: null,
		releaseAssets: null,
		packages: null,
		pages: d.has_pages === true,
		actionsArtifacts: null,
		securityAdvisories: null,
		secrets: { repo: null, environment: null, dependabot: null, codespaces: null },
		deployKeys: null,
		stars: count(d.stargazers_count),
		watchers: count(d.subscribers_count)
	};
	// The entries' identities (§3c), collected into one local object and attached to the
	// set once at the end of the read — a field the read could not answer stays absent.
	const identities: DestructionIdentities = {};
	// The identities are the entries' NUMERIC ids (should-fix 2): a full_name, a release
	// name or a deploy-key title can be renamed without the entry changing — the id is
	// the identity, and a swapped entry must read as growth. The secrets routes expose no
	// id, so their names stay.
	if (forkItems !== null) identities.forks = forkItems.map((f) => String(recordOf(f)?.id ?? "")).filter((t) => t !== "");

	// The counts with their own totals.
	const artifacts = await req(octokit, "GET /repos/{owner}/{repo}/actions/artifacts", { owner, repo, per_page: 1, ...withSignal(opts) });
	set.actionsArtifacts = count(artifacts.data.total_count);
	const repoSecrets = await req(octokit, "GET /repos/{owner}/{repo}/actions/secrets", { owner, repo, per_page: 1, ...withSignal(opts) });
	set.secrets.repo = count(repoSecrets.data.total_count);
	const repoSecretNames = await collectAll(octokit, "GET /repos/{owner}/{repo}/actions/secrets", { owner, repo, ...withSignal(opts) });
	if (repoSecretNames !== null)
		identities.secrets = {
			...identities.secrets,
			repo: repoSecretNames.map((s) => String(recordOf(s)?.name ?? "")).filter((t) => t !== "")
		};
	const dependabotSecrets = await req(octokit, "GET /repos/{owner}/{repo}/dependabot/secrets", {
		owner,
		repo,
		per_page: 1,
		...withSignal(opts)
	});
	set.secrets.dependabot = count(dependabotSecrets.data.total_count);
	const dependabotSecretNames = await collectAll(octokit, "GET /repos/{owner}/{repo}/dependabot/secrets", {
		owner,
		repo,
		...withSignal(opts)
	});
	if (dependabotSecretNames !== null)
		identities.secrets = {
			...identities.secrets,
			dependabot: dependabotSecretNames.map((s) => String(recordOf(s)?.name ?? "")).filter((t) => t !== "")
		};
	const codespacesSecrets = await req(octokit, "GET /repos/{owner}/{repo}/codespaces/secrets", {
		owner,
		repo,
		per_page: 1,
		...withSignal(opts)
	});
	set.secrets.codespaces = count(codespacesSecrets.data.total_count);
	const codespacesSecretNames = await collectAll(octokit, "GET /repos/{owner}/{repo}/codespaces/secrets", {
		owner,
		repo,
		...withSignal(opts)
	});
	if (codespacesSecretNames !== null)
		identities.secrets = {
			...identities.secrets,
			codespaces: codespacesSecretNames.map((s) => String(recordOf(s)?.name ?? "")).filter((t) => t !== "")
		};
	const keyItems = await collectAll(octokit, "GET /repos/{owner}/{repo}/keys", { owner, repo, ...withSignal(opts) });
	set.deployKeys = keyItems === null ? null : keyItems.length;
	if (keyItems !== null) identities.deployKeys = keyItems.map((k) => String(recordOf(k)?.id ?? "")).filter((t) => t !== "");
	// Repository advisories only exist on public repos: GitHub answers 404 for a private
	// one. That 404 (and only that, read against the repo's own `private` flag above) is a
	// known zero with no identities, so a repo that turns public between the reserve and
	// the approve reads its new advisories as growth. Any other failure still fails the read.
	let advisoryItems: unknown[] | null;
	try {
		advisoryItems = await collectAll(octokit, "GET /repos/{owner}/{repo}/security-advisories", {
			owner,
			repo,
			...withSignal(opts)
		});
	} catch (err) {
		if (d.private === true && errStatus(err) === 404) advisoryItems = [];
		else throw err;
	}
	set.securityAdvisories = advisoryItems === null ? null : advisoryItems.length;
	if (advisoryItems !== null)
		identities.securityAdvisories = advisoryItems.map((a) => String(recordOf(a)?.ghsa_id ?? "")).filter((t) => t !== "");

	// Releases and their assets, from one walk.
	const releaseItems = await collectAll(octokit, "GET /repos/{owner}/{repo}/releases", { owner, repo, ...withSignal(opts) });
	if (releaseItems !== null) {
		set.releases = releaseItems.length;
		set.releaseAssets = releaseItems.reduce((sum: number, item) => {
			const assets = recordOf(item)?.assets;
			return sum + (Array.isArray(assets) ? assets.length : 0);
		}, 0);
		identities.releases = releaseItems.map((r) => String(recordOf(r)?.id ?? "")).filter((t) => t !== "");
	}

	// Projects (only when they are on; off means zero). The classic projects API is
	// RETIRED upstream (the route is gone from @octokit/openapi): GitHub answers 410 Gone
	// or 404 — a repo whose flag survived reads as zero projects, not a failed read.
	if (d.has_projects === true) {
		try {
			set.projects = await countAll(octokit, "GET /repos/{owner}/{repo}/projects", { owner, repo, ...withSignal(opts) });
		} catch (err) {
			if (errStatus(err) === 404 || errStatus(err) === 410) set.projects = 0;
			else throw err;
		}
	} else {
		set.projects = 0;
	}

	// Environment secrets: the sum of the per-environment counts (values are never read).
	if (d.owner?.type === "Organization") {
		const environments = await collectAll(octokit, "GET /repos/{owner}/{repo}/environments", { owner, repo, ...withSignal(opts) });
		let envSecrets = 0;
		// An environment list that could not be read in full means some environment is
		// unseen: the total and the identities are unknown, never a partial answer.
		let complete = environments !== null;
		// Identities are `<environment>/<name>`: a secret name never holds a "/", so the
		// LAST slash is always the separator, even when the environment name has one.
		const envIdentities: string[] = [];
		for (const item of environments ?? []) {
			const env = recordOf(item);
			if (typeof env?.name !== "string") continue;
			const envRes = await req(octokit, "GET /repos/{owner}/{repo}/environments/{environment_name}/secrets", {
				owner,
				repo,
				environment_name: env.name,
				per_page: 1,
				...withSignal(opts)
			});
			const total = count(envRes.data.total_count);
			if (total === null) {
				complete = false;
				break;
			}
			envSecrets += total;
			const envSecretNames = await collectAll(octokit, "GET /repos/{owner}/{repo}/environments/{environment_name}/secrets", {
				owner,
				repo,
				environment_name: env.name,
				...withSignal(opts)
			});
			if (envSecretNames === null) {
				complete = false;
				continue;
			}
			for (const entry of envSecretNames) {
				const name = String(recordOf(entry)?.name ?? "");
				if (name !== "") envIdentities.push(`${env.name}/${name}`);
			}
		}
		if (complete) identities.secrets = { ...identities.secrets, environment: envIdentities };
		set.secrets.environment = complete ? envSecrets : null;
	} else {
		// A USER-owned repo has no environments at all: zero environment secrets is a
		// known total, not an unknown one (the same reasoning as projects being off).
		set.secrets.environment = 0;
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
		{ owner, repo }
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
			const names = await readPackageNames(octokit, owner, repo, packagesNode);
			// The names must agree with the total: when they don't (or can't be read) the
			// packages are unknown, never "unchanged".
			set.packages = total !== null && names !== null ? total : null;
			if (names !== null && Array.isArray(gqlOptional(packagesNode, "nodes"))) identities.packages = names;
		}
	}
	set.identities = identities;
	return set;
}
