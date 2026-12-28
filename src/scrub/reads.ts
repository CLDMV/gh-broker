/** How the scrub reads GitHub where a failure or an absence has a meaning of its own. Nothing here saves or voids. */

import type { ScrubGithub } from "./github.ts";
import type { ChainRecord } from "./types.ts";

/** The owner's complete repo list, walked twice: whether `id` is in it, and whether the two walks agree. */
export async function walkTwice(
	gh: Pick<ScrubGithub, "ownerRepoList" | "authenticatedLogin">,
	owner: string,
	id: number,
	ownerType: ChainRecord["ownerType"]
): Promise<{ present: boolean; complete: boolean; currentFullName?: string }> {
	const isOrg = ownerType ? ownerType === "Organization" : (await gh.authenticatedLogin()).toLowerCase() !== owner.toLowerCase();
	// BOTH walks always run (round-15 item 1): the confirm needs the old id absent
	// from a complete list that is also STABLE — a target in either walk, or walks
	// that disagree while their lengths agree, is not that. The presence verdict is
	// either walk's hit; the completeness verdict is the two walks' agreement.
	const first = await gh.ownerRepoList(owner, isOrg);
	const second = await gh.ownerRepoList(owner, isOrg);
	const same = first.length === second.length && first.every((r, i) => r.id === second[i]?.id);
	const hit = first.find((r) => r.id === id) ?? second.find((r) => r.id === id);
	if (hit) return { present: true, complete: same, currentFullName: hit.fullName };
	return { present: false, complete: same };
}
