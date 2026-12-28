/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-reads.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The shared reads: why one failed, what a failed one leaves standing, and where a repo is. */

import { describe, expect, it, vi } from "vitest";
import { whyUnread } from "../src/core/verbs/scrub/rest.ts";
import { goneFromList, ownerList, readNow, shownByList, whereIs, type Named } from "../src/scrub/reads.ts";
import { ScrubService } from "../src/scrub/service.ts";

const http = (status: number, headers: Record<string, string> = {}, message = "no") =>
	Object.assign(new Error(message), { status, response: { status, headers } });
const gql = (...types: string[]) => Object.assign(new Error("gql"), { graphqlErrors: types.map((type) => ({ type })) });

describe("what an owner's list proves", () => {
	it.each([
		["lacks the repo", { present: false, complete: true }, { gone: true, shown: false }],
		["has the repo", { present: true, complete: true }, { gone: false, shown: true }],
		["lacks the repo, but isn't complete", { present: false, complete: false }, { gone: false, shown: false }],
		["has the repo, but isn't complete", { present: true, complete: false }, { gone: false, shown: false }]
	])("a list that %s", (_name, listed, proves) => {
		expect({ gone: goneFromList(listed), shown: shownByList(listed) }).toEqual(proves);
	});
});

describe("why a read failed", () => {
	it.each<[string, unknown, string]>([
		["429", http(429), "limit"],
		["403 with retry-after", http(403, { "Retry-After": "5" }), "limit"],
		["403 with nothing remaining", http(403, { "x-ratelimit-remaining": "0" }), "limit"],
		["403 that says rate limit", http(403, {}, "secondary rate limit"), "limit"],
		["another 403", http(403), "forbidden"],
		["401", http(401), "token"],
		["404", http(404), "missing"],
		["a 500 without a response", { status: 500 }, "noanswer"],
		["a timeout", new Error("timed out"), "noanswer"],
		["GraphQL RATE_LIMITED", gql("RATE_LIMITED"), "limit"],
		["GraphQL FORBIDDEN", gql("FORBIDDEN"), "forbidden"],
		["both", gql("RATE_LIMITED", "FORBIDDEN"), "forbidden"],
		["both, marked as a limit", Object.assign(gql("RATE_LIMITED", "FORBIDDEN"), { rateLimited: true }), "limit"],
		["GraphQL NOT_FOUND", gql("NOT_FOUND"), "missing"]
	])("%s", (_name, err, why) => {
		expect(whyUnread(err).why).toBe(why);
	});

	it("says when a limit ends, if GitHub said", () => {
		vi.useFakeTimers({ now: 1000 });
		expect(whyUnread(http(429, { "retry-after": "5" }))).toEqual({ why: "limit", until: 6000 });
		expect(whyUnread(http(429, { "X-RateLimit-Reset": "9" }))).toEqual({ why: "limit", until: 9000 });
		expect(whyUnread(http(429))).toEqual({ why: "limit" });
		vi.useRealTimers();
	});

	it("a mutation that did a part is still no refundable rate limit", () => {
		const partial = Object.assign(gql("RATE_LIMITED", "INTERNAL"), { status: 200 });
		const service = ScrubService.prototype as unknown as { isRateLimit(err: unknown): boolean };
		expect(service.isRateLimit(partial)).toBe(false);
	});
});

describe("readNow", () => {
	it("gives the value, undefined included, and never throws", async () => {
		expect(await readNow(async () => 1)).toEqual({ read: 1 });
		expect(await readNow(async () => undefined)).toEqual({ read: undefined });
		const thrown = new Error("down");
		expect(await readNow(async () => Promise.reject(thrown))).toEqual({ unread: { why: "noanswer" }, text: "down", cause: thrown });
		expect(await readNow(async () => Promise.reject("plain"))).toMatchObject({ text: "plain" });
	});

	it("a read past the limit is no answer, is told to stop, and its late failure is caught", async () => {
		let fail: ((err: Error) => void) | undefined;
		let signal: AbortSignal | undefined;
		const got = await readNow((s) => {
			signal = s;
			return new Promise<number>((___resolve, reject) => (fail = reject));
		}, 1);
		expect(got).toMatchObject({ unread: { why: "noanswer" } });
		expect(signal?.aborted).toBe(true);
		fail?.(new Error("late"));
		await new Promise((resolve) => setImmediate(resolve));
	});
});

const REPO = { owner: "o", id: 1, name: "o/r" };
const gh = (...walks: Array<Array<[number, string]> | Error>) => {
	let call = 0;
	return {
		authenticatedLogin: vi.fn(async () => "me"),
		ownerRepoList: vi.fn(async () => {
			const walk = walks[Math.min(call++, walks.length - 1)]!;
			if (walk instanceof Error) throw walk;
			return walk.map(([id, fullName]) => ({ id, fullName }));
		})
	};
};
const free: Named = { name: "free" };
const named = (fullName: string): Named => ({ name: "read", identity: { id: 1, fullName } });

describe("where a repo is", () => {
	it("the name having the id answers without a list", async () => {
		const reads = gh([]);
		expect(await whereIs(reads, REPO, named("O/R"))).toEqual({ is: "here" });
		expect(await whereIs(reads, REPO, named("o/other"))).toEqual({ is: "renamed", name: "o/other" });
		expect(reads.ownerRepoList).not.toHaveBeenCalled();
	});

	it("else two lists decide", async () => {
		expect(await whereIs(gh([]), REPO, free)).toMatchObject({ is: "gone" });
		expect(await whereIs(gh([[1, "o/new"]]), REPO, free)).toMatchObject({ is: "renamed", name: "o/new" });
		expect(await whereIs(gh([[1, "O/r"]]), REPO, { name: "notread" })).toMatchObject({ is: "here" });
		expect(await whereIs(gh(new Error("502")), REPO, free)).toMatchObject({ is: "unread", why: "failed", text: "502" });
		expect(await whereIs(gh([], [[2, "o/x"]]), REPO, free)).toMatchObject({ is: "unread", why: "changed" });
		expect(await whereIs(gh([[1, "o/r"]], []), REPO, free)).toMatchObject({ is: "unread", why: "changed" });
		const tooMany = gh(new Error("GET /x has more than 1000 items"));
		expect(await whereIs(tooMany, REPO, free)).toMatchObject({ is: "unread", why: "toomany" });
		expect(await ownerList(tooMany, REPO)).toEqual({ present: false, complete: false, capHit: true });
	});
});
