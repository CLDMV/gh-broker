/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/repo-id.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:00:00-08:00 (1796191200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub identity read (design #291 §3): repos are identified by their numeric id,
 * never by name, so the config's protected and holding repos are resolved to ids when the
 * config loads. Pure: the Octokit client is injected, nothing here touches a store.
 */

import type { Octokit } from "@octokit/core";
import { req, withSignal } from "./rest.ts";
import { errStatus } from "./rest.ts";
import type { DestructionSet } from "./destruction.ts";
import { namedUpTo } from "../../escape-text.ts";

/** Split "owner/name" (or return undefined when the shape is wrong). */
export function splitFullName(fullName: string): { owner: string; repo: string } | undefined {
	const m = /^([^/\s]+)\/([^/\s]+)$/.exec(fullName.trim());
	const owner = m?.[1];
	const repo = m?.[2];
	return owner && repo ? { owner, repo } : undefined;
}

/** One repo's identity as GitHub reports it: the numeric id, the canonical full_name and
 * the owner's type (round-12 item 7: the delete coverage proof records it for the later
 * owner-list reads). */
export interface RepoIdentity {
	id: number;
	fullName: string;
	ownerType?: "User" | "Organization";
	hasIssues?: boolean;
	/** Only when GitHub says so. */
	private?: boolean;
	/** Only when GitHub says so. */
	fork?: boolean;
}

/** What a reserve read beyond the identity, and what the call and the chain's open already cover. */
export interface StopsRead {
	/** The destruction read just made. */
	set: DestructionSet;
	/** A first open or a delete. A further session deletes nothing and isn't judged. */
	step: "open" | "delete";
	/** The chain under way, with what its open recorded. */
	chain?: { destructionSet: DestructionSet | null } | undefined;
	/** The call named `release.tags` in `accept`. */
	accepted: boolean;
}

/** The one sentence about immutable tags, for the refusal (which names `most` of them) and the approval texts (all). */
export const immutableTagsText = (tags: readonly string[], most = tags.length): string => {
	const all = tags.length > most ? ` (${tags.length} in all)` : "";
	return `Tags ${namedUpTo(tags, most)}${all} can never be used again under this repo name. Whoever installs one of them can't any more.`;
};

function refuseStops(fullName: string, { set, step, chain, accepted }: StopsRead): string | undefined {
	const { stops } = set;
	if (!stops) return `${set.gap ?? `The stops of ${fullName} could not be read`}.`;
	if (step === "open" && stops.archived) return `${fullName} is archived, so its issues can't be moved. Unarchive it first.`;
	// A delete judges the format only for a chain whose open didn't look at it: a format never changes.
	if (stops.format === "sha256" && (step === "open" || (chain && !chain.destructionSet?.stops)))
		return `${fullName} uses SHA-256. Scrub can only recreate a SHA-1 repo, so its code could not be pushed back.${step === "delete" ? " Abort this chain." : ""}`;
	const approved = chain?.destructionSet?.stops?.immutable ?? [];
	const fresh = stops.immutable.filter((tag) => !approved.includes(tag));
	if (fresh.length > 0 && !accepted)
		return `${fullName} has immutable releases. ${immutableTagsText(fresh, 20)} To go on, reserve with accept: ["release.tags"] (in a batch, on this repo's item).`;
	return undefined;
}

/**
 * Why a reserve refuses this repo, or undefined when it may go on. Without `read` it judges the
 * identity alone, for a first open: `repo_create` can only recreate a repo in an organization, and
 * with Issues off the issue list says nothing. With `read` it judges what the destruction read found.
 */
export function refuseRepoKind(identity: RepoIdentity, read?: StopsRead): string | undefined {
	const { fullName, ownerType, hasIssues } = identity;
	if (read) return refuseStops(fullName, read);
	// A scrub keeps the original private, and only a fork that reads as private already can be that.
	if (identity.fork && identity.private !== true)
		return identity.private === false
			? `${fullName}: GitHub can't make a public fork private, and a scrub keeps the repo private from its start until you make it public again. Take it out of its fork network first (bottom of https://github.com/${fullName}/settings), then reserve again.`
			: `GitHub doesn't say whether ${fullName}, a fork, is public or private.`;
	if (ownerType === "User") return `${fullName} belongs to a personal account. Scrub can only recreate a repo in an organization.`;
	if (hasIssues === false)
		return `Issues is turned off in ${fullName}. Old issues may still exist, and the delete would destroy them unseen. Turn Issues on, look at what shows up, and reserve again: https://github.com/${fullName}/settings.`;
	return undefined;
}

/**
 * GET the repo by name and return its identity, or undefined when there is no such repo
 * (404 — the name is free). A redirect (the name was renamed) still returns the repo: the
 * id is the identity that matters here; the canonical-name check against the request is
 * the chain's own concern (design #291 §3). Any other failure propagates. `signal` bounds
 * the request — a black-holed network must not hang the startup that runs this.
 */
export async function repoIdentity(
	octokit: Octokit,
	fullName: string,
	opts: { signal?: AbortSignal } = {}
): Promise<RepoIdentity | undefined> {
	const parsed = splitFullName(fullName);
	if (!parsed) return undefined;
	try {
		const res = await req(octokit, "GET /repos/{owner}/{repo}", {
			owner: parsed.owner,
			repo: parsed.repo,
			...withSignal({ signal: opts.signal })
		});
		// Only a 404 means "no such repo": a 200 without a numeric id is a wrong read.
		if (typeof res.data.id !== "number") throw new Error(`GET /repos/${parsed.owner}/${parsed.repo} answered without a numeric id`);
		const ownerType = res.data.owner?.type;
		const hasIssues = res.data.has_issues;
		return {
			id: res.data.id,
			fullName: typeof res.data.full_name === "string" ? res.data.full_name : fullName,
			...(ownerType === "User" || ownerType === "Organization" ? { ownerType } : {}),
			...(typeof hasIssues === "boolean" ? { hasIssues } : {}),
			...(typeof res.data.private === "boolean" ? { private: res.data.private } : {}),
			...(typeof res.data.fork === "boolean" ? { fork: res.data.fork } : {})
		};
	} catch (err) {
		if (errStatus(err) === 404) return undefined;
		throw err;
	}
}

/**
 * The scrub credential's own GitHub login (design #291 §4c, B3): the adoption of a
 * rebuild/placeholder marker requires the issue to have been CREATED BY THE SCRUB PAT —
 * the marker authenticates the content, not the issuer, so a repo-writer squatter can
 * paste a copied marker into their own issue and the login is what refuses it. Undefined
 * when the read fails or the shape is off (the wiring treats that as unresolvable and
 * fails closed). `signal` bounds the request like repoIdentity's.
 */
export async function authenticatedLogin(octokit: Octokit, opts: { signal?: AbortSignal } = {}): Promise<string | undefined> {
	try {
		const res = await req(octokit, "GET /user", { ...withSignal({ signal: opts.signal }) });
		return typeof res.data.login === "string" && res.data.login ? res.data.login : undefined;
	} catch (err) {
		if (errStatus(err) === 404) return undefined;
		throw err;
	}
}
