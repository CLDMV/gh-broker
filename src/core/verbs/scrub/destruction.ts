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
 * security advisories, the PR and discussion counts via one GraphQL query, and the linked
 * packages from their own reader. Every list goes through the strict reader (rest.ts readList): a list the API
 * answers wrongly, or one past its walk cap, is `null` with its reason in `unread`, never
 * zero or short. The growth check compares only the fields both sides read; a reserve over
 * an unknown field is refused before any code is asked for.
 */

import { tokenRefused } from "./token-refused.ts";
import type { Octokit } from "@octokit/core";
import { escapeText } from "../../escape-text.ts";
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

/** The package types of GitHub, all of which are read. */
export const PACKAGE_TYPES = ["container", "docker", "maven", "npm", "nuget", "rubygems"] as const;
export type PackageType = (typeof PACKAGE_TYPES)[number];

/** One package linked to the repo. `versions` is missing where GitHub gives no count; `url` is there only for an
 * address on github.com. */
export interface LinkedPackage {
	id: number;
	type: string;
	name: string;
	versions?: number;
	visibility: string;
	url?: string;
}

/** Where a name to look up came from. `by: "broker"` is only ever set by the broker. */
export type NameSource =
	| { by: "broker"; source: "repo" | "open" }
	| { by: "broker"; source: "file" | "run"; file: string; line: number }
	| { by: "agent"; source: "history" | "logs" | "other" };

export interface LookName {
	type: PackageType;
	name: string;
	from: NameSource;
}

/** A name that was looked up. `link`: a package of that name exists, linked to this repo or not. */
export type LookedName = LookName & { link?: "here" | "elsewhere" };

/** The packages behind the `packages` count, the names looked up, and what couldn't be looked at. */
export interface LinkedPackages {
	packages: LinkedPackage[];
	looked: LookedName[];
	gaps?: string[];
}

/** Every package of one owner, with the id of the repo each is linked to, or why that is unknown. */
export type OwnerPackages = { known: true; rows: Array<{ entry: LinkedPackage; repo: number | null }> } | { known: false; why: string };

export const isPackageType = (value: unknown): value is PackageType => PACKAGE_TYPES.some((type) => type === value);

/** A name as it goes into an address, and as two names are compared: an image's name has no case. */
export const sentName = (type: string, name: string): string => (type === "container" || type === "docker" ? name.toLowerCase() : name);

/** The names to look up again for a chain: what its open recorded. A package of the lists becomes the broker's own name;
 * a name of the agent's stays the agent's. */
export function recordedNames(linked: LinkedPackages | undefined): LookName[] {
	const agents = (linked?.looked ?? []).flatMap(({ type, name, from }): LookName[] => (from.by === "agent" ? [{ type, name, from }] : []));
	const ofAgent = (type: string, name: string): boolean =>
		agents.some((a) => a.type === type && sentName(type, a.name) === sentName(type, name));
	const listed = (linked?.packages ?? []).flatMap(({ type, name }): LookName[] =>
		isPackageType(type) && !ofAgent(type, name) ? [{ type, name, from: { by: "broker", source: "open" } }] : []
	);
	return [...listed, ...agents];
}

/** How one call of the tool reads packages; made anew for each call. */
export interface PackageLook {
	/** How many repos the call covers. */
	repos: number;
	/** Whether files and runs are read for names. */
	files: boolean;
	/** Names to look up for this repo, beside its own. */
	names: LookName[];
	/** The owner check and the lists, by owner in lower case, shared by the repos of one call. */
	lists: Map<string, Promise<OwnerPackages>>;
}

/** The packages linked to a repo, or why they are unknown (`src/scrub/packages.ts`). */
export type PackagesReader = (repo: {
	owner: string;
	ownerType: "Organization" | "User";
	repoId: number;
	names: LookName[];
	lists?: Map<string, Promise<OwnerPackages>>;
	/** The read right before a delete: the lists alone. */
	last?: boolean;
}) => Promise<({ known: true; items: LinkedPackage[] } & Pick<LinkedPackages, "looked" | "gaps">) | { known: false; why: string }>;

/** Who reads the packages of the repository just read, or why nothing can. */
function packagesOwner(
	data: { owner?: { type?: unknown; login?: unknown } | null },
	owner: string,
	packages: PackagesReader | undefined
): { packages: PackagesReader; ownerType: "Organization" | "User" } | { why: string } {
	if (packages === undefined) return { why: "got no packages reader" };
	const ownerType = data.owner?.type;
	if (ownerType !== "Organization" && ownerType !== "User") return { why: "got no owner type from the repository" };
	// A moved repository is answered under its new owner: the old owner's lists would count 0.
	const login = data.owner?.login;
	if (typeof login === "string" && login.toLowerCase() !== owner.toLowerCase())
		return { why: `found that the repository now belongs to another owner than ${owner}` };
	return { packages, ownerType };
}

/** The packages linked to a repo from the lists alone, read anew; for the look right before a delete. */
export async function readLinkedNow(
	octokit: Octokit,
	owner: string,
	repo: string,
	repoId: number,
	opts: { signal?: AbortSignal; packages?: PackagesReader } = {}
): Promise<{ known: true; linked: LinkedPackages } | { known: false; why: string }> {
	const res = await req(octokit, "GET /repos/{owner}/{repo}", { owner, repo, ...withSignal(opts) });
	const reader = packagesOwner(res.data, owner, opts.packages);
	if ("why" in reader) return { known: false, why: reader.why };
	const read = await reader.packages({ owner, ownerType: reader.ownerType, repoId, names: [], last: true });
	return read.known ? { known: true, linked: { packages: read.items, looked: [] } } : read;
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
	/** The linked packages, set whenever `packages` was read. Packages are compared by id here. */
	linked?: LinkedPackages;
	/** The entries' identities (§3c): a deleted fork replaced by a new one is growth. */
	identities?: DestructionIdentities;
	/** What the credential cannot see: `forks` is how many more forks GitHub counts than the list shows; `discussions`, that the
	 * count can't vouch for old ones (`"off"` when the flag said so, `"unknown"` when it wasn't answered). Shown, never compared. */
	hidden?: { forks?: number; discussions?: "off" | "unknown" };
	/** Absent means not known, which refuses a reserve: it never stands for "nothing stops". */
	stops?: RepoStops;
	/** For the approval's list: the forks of a private repo by name, and keys of GitHub's answer that `REPO_FIELDS` lacks.
	 * Never read back from the store, never compared. */
	seen?: { forks?: string[]; fields?: string[] };
	/** Why `stops` is missing. Never read back from the store. */
	gap?: string;
	/** Why a field is unknown, keyed like `unknownDestructionKey` (`releases`, `secrets.repo`). Never stored: a set with a reason is never reserved. */
	unread?: Record<string, string>;
}

/** The keys of the repo's answer this version knows, without those that are addresses. */
export const REPO_FIELDS: readonly string[] = (
	"id node_id name full_name owner private description fork homepage language forks_count stargazers_count watchers_count " +
	"size default_branch open_issues_count is_template topics has_issues has_projects has_wiki has_pages has_downloads " +
	"has_discussions has_pull_requests pull_request_creation_policy archived disabled visibility pushed_at created_at " +
	"updated_at permissions allow_rebase_merge template_repository temp_clone_token allow_squash_merge allow_auto_merge " +
	"delete_branch_on_merge allow_merge_commit allow_update_branch use_squash_pr_title_as_default squash_merge_commit_title " +
	"squash_merge_commit_message merge_commit_title merge_commit_message allow_forking web_commit_signoff_required " +
	"subscribers_count network_count license organization parent source forks master_branch open_issues watchers " +
	"anonymous_access_enabled code_of_conduct security_and_analysis custom_properties"
).split(" ");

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
		return {
			gap: `The object format of ${name} could not be read (${tokenRefused(err, "scrub") ?? answerStatus(err) ?? escapeText(errMessage(err))})`
		};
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
	opts: { signal?: AbortSignal; packages?: PackagesReader; look?: PackageLook } = {}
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
		// The delete takes a private repo's private forks: the approval names them.
		if (d.private === true && forkItems.length > 0) set.seen = { forks: forkItems.map((f) => String(f.full_name ?? f.id)) };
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

	// The GraphQL counts: PRs and discussions share the repository object.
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
				}
			}
		`,
		{ owner, repo },
		opts
	);
	// The document's repository node: checked (a non-object is a mistyped read).
	const repository = recordOf(gqlOptional(graph, "repository"));
	if (repository) {
		set.pullRequests = totalCount(gqlOptional(repository, "pullRequests"));
		set.discussions = totalCount(gqlOptional(repository, "discussions"));
	}
	// Whatever is still unknown has its reason (stars and watchers are shown, never compared).
	for (const key of ["pullRequests", "discussions"] as const) if (set[key] === null) unread[key] = "got no count from the GraphQL read";

	// Packages have their own reader, with its own token and its own time limits. Without
	// one they are unknown: no path from here gives a count of 0 that wasn't read.
	const reader = packagesOwner(d, owner, opts.packages);
	if ("why" in reader) unread.packages = reader.why;
	else {
		const own: LookName = { type: "container", name: sentName("container", repo), from: { by: "broker", source: "repo" } };
		const read = await reader.packages({
			owner,
			ownerType: reader.ownerType,
			repoId,
			names: [own, ...(opts.look?.names ?? [])],
			...(opts.look ? { lists: opts.look.lists } : {})
		});
		if (read.known) {
			set.packages = read.items.length;
			set.linked = { packages: read.items, looked: read.looked, ...(read.gaps ? { gaps: read.gaps } : {}) };
		} else unread.packages = read.why;
	}
	const fields = Object.keys(d).filter((key) => !REPO_FIELDS.includes(key) && key !== "url" && !key.endsWith("_url"));
	if (fields.length > 0) set.seen = { ...set.seen, fields };
	if (Object.keys(unread).length > 0) set.unread = unread;
	set.identities = identities;
	return set;
}
