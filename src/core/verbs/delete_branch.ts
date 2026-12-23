/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/delete_branch.ts
 *	@Date: 2026-11-02T19:55:53-08:00 (1793678153)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:19-08:00 (1795935259)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import type { Octokit } from "@octokit/core";
import { isPlain } from "../plain.ts";

/**
 * Custom verb: delete_branch — delete one branch on GitHub. Gated by default (#146).
 *
 * Upstream can create a branch but not delete one, so this is `DELETE /git/refs/heads/{branch}`
 * on the write PAT (Contents: write). It refuses before deleting anything when the branch is:
 *
 *  - the repo's default branch, or one of the staging-flow branches (next, hotfixes, dev) or the
 *    bot branches (badges, gh-pages), which the release machinery depends on;
 *  - the head or the base of an open PR in the same repo, or, for a fork, the head of an open PR
 *    into its parent or the root of its fork network, since deleting it closes that PR.
 *
 * Rulesets still apply on top: GitHub refuses a protected branch whatever this verb allows.
 * The result carries the deleted tip's sha, so the branch can be recreated from it.
 */

/** Branches the release flow depends on. Never deleted here, whatever the repo's default is. */
export const KEPT_BRANCHES: ReadonlySet<string> = new Set(["master", "main", "next", "hotfixes", "dev", "badges", "gh-pages"]);

export interface DeleteBranchInput {
	owner: string;
	repo: string;
	branch: string;
}

export interface DeleteBranchResult {
	deleted: string;
	sha: string;
	restore: string;
}

export async function deleteBranch(octokit: Octokit, input: DeleteBranchInput): Promise<DeleteBranchResult> {
	const { owner, repo } = input;
	if (typeof repo !== "string" || !repo) throw new Error("delete_branch: repo is required");
	const branch = typeof input.branch === "string" ? input.branch.replace(/^refs\/heads\//, "") : "";
	if (!branch) throw new Error("delete_branch: branch is required");
	if (KEPT_BRANCHES.has(branch)) throw new Error(`delete_branch: refusing to delete "${branch}": the release flow depends on it`);

	const meta = await octokit.request("GET /repos/{owner}/{repo}", { owner, repo });
	type RepoRef = { name?: string; owner?: { login?: string } };
	const repoData = meta.data as { default_branch?: string; fork?: boolean; parent?: RepoRef; source?: RepoRef };
	const defaultBranch = repoData.default_branch;
	if (branch === defaultBranch) throw new Error(`delete_branch: refusing to delete "${branch}": it is ${owner}/${repo}'s default branch`);

	const lookups: Array<{ side: "head" | "base"; where: { owner: string; repo: string }; filter: Record<string, string> }> = [
		{ side: "head", where: { owner, repo }, filter: { head: `${owner}:${branch}` } },
		{ side: "base", where: { owner, repo }, filter: { base: branch } }
	];
	// A PR from this fork lives in the repo it targets: the parent, or the root of the fork network.
	const upstreams = repoData.fork ? [repoData.parent, repoData.source] : [];
	const seen = new Set<string>();
	for (const up of upstreams) {
		if (!up?.owner?.login || !up.name || seen.has(`${up.owner.login}/${up.name}`)) continue;
		seen.add(`${up.owner.login}/${up.name}`);
		lookups.push({ side: "head", where: { owner: up.owner.login, repo: up.name }, filter: { head: `${owner}:${branch}` } });
	}
	for (const { side, where, filter } of lookups) {
		const open = await octokit.request("GET /repos/{owner}/{repo}/pulls", { ...where, state: "open", ...filter, per_page: 10 });
		const prs = open.data as Array<{ number: number }>;
		if (prs.length > 0) {
			const ref = where.owner === owner && where.repo === repo ? "" : `${where.owner}/${where.repo}`;
			throw new Error(
				`delete_branch: refusing to delete "${branch}": it is the ${side} of open PR ${prs.map((p) => `${ref}#${p.number}`).join(", ")}, which deleting it would close`
			);
		}
	}

	const missing = new Error(`delete_branch: no branch "${branch}" in ${owner}/${repo}`);
	let ref: { data: unknown };
	try {
		ref = await octokit.request("GET /repos/{owner}/{repo}/git/ref/{ref}", { owner, repo, ref: `heads/${branch}` });
	} catch (err) {
		throw (err as { status?: number }).status === 404 ? missing : err;
	}
	const sha = (ref.data as { object?: { sha?: string } }).object?.sha;
	// A tag or other object would carry no commit sha to restore from; don't delete what can't be put back.
	if (typeof sha !== "string") throw missing;

	await octokit.request("DELETE /repos/{owner}/{repo}/git/refs/{ref}", { owner, repo, ref: `heads/${branch}` });
	const restore = isPlain(branch)
		? `git push origin ${sha}:refs/heads/${branch}`
		: "recreate the branch from the sha above; its name has characters a shell would act on, so no command is given";
	return { deleted: branch, sha, restore };
}

export const DELETE_BRANCH_DESCRIPTION =
	"Delete one branch on GitHub. Refuses the repo's default branch, the release-flow branches (master, main, next, hotfixes, dev, badges, gh-pages), and any branch that is the head or base of an open PR, including a PR from a fork into its parent or the root of its fork network (deleting it would close the PR). Rulesets still apply. Returns the deleted tip's sha and the git command that restores it (for a branch name with characters a shell would act on, a note to recreate it from the sha instead). Runs on the write PAT (Contents: write).";

export const DELETE_BRANCH_SCHEMA = {
	type: "object" as const,
	required: ["owner", "repo", "branch"],
	additionalProperties: false,
	properties: {
		owner: { type: "string", description: "repository owner (org/user login); selects the write credential" },
		repo: { type: "string", description: "repository name" },
		branch: { type: "string", description: 'branch name, e.g. "feat/otp-gate" (a leading refs/heads/ is accepted)' }
	}
};
