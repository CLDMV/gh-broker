/** How the scrub reads GitHub where a failure or an absence has a meaning of its own. Nothing here saves or voids. */

import { whyUnread, type Unread } from "../core/verbs/scrub/rest.ts";
import type { RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import type { ScrubGithub } from "./github.ts";
import { errMessage } from "./narrow.ts";
import type { ChainRecord } from "./types.ts";

export type Read<T> = { read: T } | { unread: Unread; text: string; cause: unknown };

/** One read, never thrown and never made into an empty answer. With `limit`, a slower read counts as no answer. */
export async function readNow<T>(read: (signal: AbortSignal) => Promise<T>, limit?: number): Promise<Read<T>> {
	const slow = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const running = read(slow.signal);
		if (limit === undefined) return { read: await running };
		const late = new Promise<never>((___resolve, reject) => {
			timer = setTimeout(() => {
				slow.abort();
				reject(new Error(`no answer within ${limit} ms`));
			}, limit);
		});
		// The race keeps a handler on both, so the one that loses never goes unhandled.
		return { read: await Promise.race([running, late]) };
	} catch (cause) {
		return { unread: whyUnread(cause), text: errMessage(cause), cause };
	} finally {
		clearTimeout(timer);
	}
}

export type Stage = "reserve" | "code" | "draw" | "sent" | "drawn";

const STAGES: Readonly<Record<Stage, { stays: boolean; tail: string }>> = {
	reserve: { stays: false, tail: "Nothing was reserved." },
	code: { stays: true, tail: "The reservation is still pending and nothing was spent; give the code again." },
	draw: { stays: true, tail: "Nothing was drawn; the item stays ready, so draw it again." },
	sent: {
		stays: false,
		tail: "Nothing was deleted and nothing is recorded as sent. The code was used; reserve the delete again."
	},
	drawn: {
		stays: false,
		tail: "Nothing was deleted and nothing is recorded as sent. The batch item is used up; reserve the delete on its own."
	}
};

/** What a read that failed at this stage leaves standing, and how the refusal ends. */
export const whenUnread = (stage: Stage): { stays: boolean; tail: string } => STAGES[stage];

type OwnerReads = Pick<ScrubGithub, "ownerRepoList" | "authenticatedLogin">;

/** The owner's complete repo list, walked twice: whether `id` is in it, and whether the two walks agree. */
export async function walkTwice(
	gh: OwnerReads,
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

export interface Listed {
	present: boolean;
	complete: boolean;
	capHit?: boolean;
	currentFullName?: string;
	/** A page that failed. */
	text?: string;
	unread?: Unread;
}

export type RepoAt = { owner: string; id: number; name: string; ownerType?: ChainRecord["ownerType"] };

/** {@link walkTwice}, with a failed walk as an answer that proves nothing. */
export async function ownerList(gh: OwnerReads, repo: Omit<RepoAt, "name">): Promise<Listed> {
	try {
		return await walkTwice(gh, repo.owner, repo.id, repo.ownerType);
	} catch (err) {
		if (err instanceof Error && /more than 1000/.test(err.message)) return { present: false, complete: false, capHit: true };
		return { present: false, complete: false, text: errMessage(err), unread: whyUnread(err) };
	}
}

/** Whether a list shows the repo gone: it lacks the id, and it is complete. */
export const goneFromList = (listed: { present: boolean; complete: boolean }): boolean => listed.complete && !listed.present;

/** Whether a list shows the repo there: it has the id, and it is complete. */
export const shownByList = (listed: { present: boolean; complete: boolean }): boolean => listed.complete && listed.present;

/** The caller's own read of the name: `free` when GitHub answered 404, `notread` when nobody asked. */
export type Named = { name: "read"; identity: RepoIdentity } | { name: "free" } | { name: "notread" };

export type Where = { list?: Listed } & (
	| { is: "here" }
	| { is: "renamed"; name?: string }
	| { is: "gone" }
	| { is: "unread"; why: "failed" | "changed" | "toomany"; unread?: Unread; text?: string }
);

/** Where the repo with this id is. The list is asked only when the name isn't known to have the id, so it always is
 * when the caller read no identity. */
export function whereIs(gh: OwnerReads, repo: RepoAt, named: Exclude<Named, { name: "read" }>): Promise<Where & { list: Listed }>;
export function whereIs(gh: OwnerReads, repo: RepoAt, named: Named): Promise<Where>;
export async function whereIs(gh: OwnerReads, repo: RepoAt, named: Named): Promise<Where> {
	const at = (name: string | undefined): Where =>
		name?.toLowerCase() === repo.name.toLowerCase() ? { is: "here" } : { is: "renamed", ...(name === undefined ? {} : { name }) };
	if (named.name === "read" && named.identity.id === repo.id) return at(named.identity.fullName);
	const list = await ownerList(gh, repo);
	if (list.capHit) return { is: "unread", why: "toomany", list };
	if (list.unread) return { is: "unread", why: "failed", unread: list.unread, ...(list.text ? { text: list.text } : {}), list };
	if (!list.complete) return { is: "unread", why: "changed", list };
	return goneFromList(list) ? { is: "gone", list } : { ...at(list.currentFullName), list };
}
