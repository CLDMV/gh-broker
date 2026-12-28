/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/wiki.ts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The refs of a repo's wiki (#536). GitHub's API doesn't list them, so they are asked from git's own address, with the
 * scrub credential. It goes to github.com only, and no redirect is followed.
 */

import type { Ref } from "../core/verbs/scrub/refs.ts";

export type WikiRefs = { refs: Ref[] } | "absent" | "unread";
/** `limit` is the time the request may take, `bytes` the largest answer that is read. */
export type WikiAccess = { token: () => string; limit?: number; bytes?: number };

const ADVERTISEMENT = "application/x-git-upload-pack-advertisement";

/** The daemon's access to wikis: the scrub credential, and none without a `scrub` block. */
export function wikiAccess({ scrub }: { scrub?: { credential: string } }, secrets: { resolve: (ref: string) => string }) {
	return scrub && { token: () => secrets.resolve(scrub.credential) };
}

/** The body, or undefined when it is larger than `most` bytes. */
async function bodyUpTo(body: NonNullable<Response["body"]>, most: number): Promise<Buffer | undefined> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of body) {
		size += chunk.length;
		if (size > most) return undefined;
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

/** git's advertisement: this service line and flush, one packet for each ref, and a flush that ends it. */
const SERVICE = "001e# service=git-upload-pack\n0000";

function advertised(bytes: Buffer): WikiRefs {
	if (bytes.toString("latin1", 0, SERVICE.length) !== SERVICE) return "unread";
	const refs: Ref[] = [];
	for (let at = SERVICE.length; ;) {
		const head = bytes.toString("latin1", at, at + 4);
		const size = /^[0-9a-f]{4}$/.test(head) ? Number.parseInt(head, 16) : -1;
		if (size === 0) return at + 4 === bytes.length ? { refs } : "unread";
		if (size < 4 || at + size > bytes.length) return "unread";
		const line = bytes.toString("utf8", at + 4, (at += size)).replace(/\n$/, "");
		// The first ref's line carries what the server can do, after a NUL.
		const [, sha, ref] = /^([0-9a-f]{40}|[0-9a-f]{64}) (.+)$/s.exec(line.split("\0")[0] ?? "") ?? [];
		if (sha === undefined || ref === undefined) return "unread";
		refs.push({ ref, sha });
	}
}

export async function readWikiRefs({ owner, repo }: { owner: string; repo: string }, access: WikiAccess): Promise<WikiRefs> {
	try {
		const res = await fetch(`https://github.com/${owner}/${repo}.wiki.git/info/refs?service=git-upload-pack`, {
			headers: { authorization: `Basic ${Buffer.from(`x-access-token:${access.token()}`).toString("base64")}` },
			redirect: "manual",
			signal: AbortSignal.timeout(access.limit ?? 10_000)
		});
		if (res.status === 200 && res.headers.get("content-type") === ADVERTISEMENT && res.body) {
			const bytes = await bodyUpTo(res.body, access.bytes ?? 16 * 1024 * 1024);
			return bytes ? advertised(bytes) : "unread";
		}
		await res.body?.cancel();
		return res.status === 404 ? "absent" : "unread";
	} catch {
		// The error can hold the address or the headers, so nothing of it goes on: the wiki counts as unread.
		return "unread";
	}
}
