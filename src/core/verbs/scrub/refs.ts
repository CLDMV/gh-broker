/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/refs.ts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The names of a repo's refs and the commits they point at. */

import { errMessage, errStatus, isRecord, UnknownForm } from "./rest.ts";
import type { Reads } from "./settings.ts";

export interface Ref {
	ref: string;
	sha: string;
}

/**
 * The refs that count, in one order: all but `HEAD`, a pull request's test merge, which GitHub renews by itself, and
 * the `^{}` lines of git's own listing.
 */
export const refsOf = (list: readonly Ref[]): Ref[] =>
	list
		.filter(({ ref }) => ref !== "HEAD" && !/^refs\/pull\/\d+\/merge$/.test(ref) && !ref.endsWith("^{}"))
		.map(({ ref, sha }) => ({ ref, sha }))
		.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));

export const branchesAndTags = (list: readonly Ref[]): Ref[] => refsOf(list).filter(({ ref }) => /^refs\/(heads|tags)\//.test(ref));

/** Every ref GitHub lists, or a throw. An annotated tag gives the tag object's id. */
export async function readRefs(at: { owner: string; repo: string }, reads: Reads): Promise<Ref[]> {
	let rows: Array<Record<string, unknown>>;
	try {
		// GitHub sends them all at once, without a Link header.
		const spec = { id: (row: Record<string, unknown>) => row.ref, linkOnly: true };
		// GitHub answers every ref only with the slash at the end (404 without it), and octokit drops a slash an address
		// ends with. The empty `ref` as a query keeps it.
		const every = { ...at, ref: "", url: "/repos/{owner}/{repo}/git/matching-refs/{?ref}" };
		rows = (await reads.list("GET /repos/{owner}/{repo}/git/matching-refs/{ref}", every, spec)).rows;
	} catch (err) {
		if (errStatus(err) === 409 && errMessage(err).startsWith("Git Repository is empty")) return [];
		throw err;
	}
	return rows.map((row) => {
		const sha = isRecord(row.object) ? row.object.sha : undefined;
		if (typeof sha !== "string") throw new UnknownForm("GitHub's answer has no usable sha");
		return { ref: String(row.ref), sha };
	});
}
