/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-batch-npm-ack-list.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1797984000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1797984000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * A batch npm_ack list shows each repo's packages, not a loss summary built from a set
 * nobody read (#364).
 */

import { describe, it, expect, afterAll } from "vitest";
import { harness, chainFixture, cleanHarnessDirs } from "./scrub-batch-harness.mjs";
import { reserveResult } from "../src/scrub/reservations.ts";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };

async function reserve(
	step: "npm_ack" | "delete",
	items: Array<Record<string, unknown>>
): Promise<{ summary: string[]; items?: unknown[] }> {
	const h = harness({ chains: [chainFixture({ npmAck: null })] });
	return (await h.call({ action: "reserve", kind: "batch", step, scrubId: "scrub-1", ...ARGS, items })) as {
		summary: string[];
		items?: unknown[];
	};
}

describe("a batch npm_ack list (#364)", () => {
	it("shows the repo's packages and no loss summary", async () => {
		const r = await reserve("npm_ack", [{ owner: "example-org", repo: "repo", packages: ["pkg-a", "@example/pkg-b"] }]);
		const line = r.summary.find((l) => l.startsWith("1. "))!;
		expect(line).toBe("1. example-org/repo (id 11) — packages: pkg-a, @example/pkg-b");
		expect(r.summary.join("\n")).not.toMatch(/Lost if|wiki|Pages|nothing counted/i);
	});

	it("returns no destruction set nobody read for an npm_ack item", async () => {
		const r = await reserve("npm_ack", [{ owner: "example-org", repo: "repo", packages: ["pkg-a"] }]);
		const raw = JSON.stringify(r);
		expect(raw).not.toContain("destructionSet");
	});

	it("keeps the delete list's loss summary", async () => {
		const r = await reserve("delete", [{ owner: "example-org", repo: "repo" }]);
		expect(r.summary.find((l) => l.startsWith("1. "))).toMatch(/Lost if the repo is deleted/);
	});

	it("says plainly when a repo has no packages", () => {
		const out = reserveResult({
			reservation: {
				id: "r1",
				kind: "batch",
				step: "npm_ack",
				scrubId: "s",
				owner: "example-org",
				repo: "repo",
				repoId: 11,
				agent: "a",
				connectionId: "abcdef",
				session: "sess-1",
				tokenHash: "h",
				createdAt: "2026-12-23T00:00:00.000Z",
				expiresAt: "2026-12-23T00:15:00.000Z",
				items: [{ id: 11, name: "example-org/repo", destructionSet: undefined as never }]
			} as never,
			identity: { id: 11, fullName: "example-org/repo" }
		});
		expect(out.summary.find((l) => l.startsWith("1. "))).toBe("1. example-org/repo (id 11) — packages: none");
	});

	it("escapes a package name that does not match npm's grammar", () => {
		const out = reserveResult({
			reservation: {
				id: "r1",
				kind: "batch",
				step: "npm_ack",
				scrubId: "s",
				owner: "example-org",
				repo: "repo",
				repoId: 11,
				agent: "a",
				connectionId: "abcdef",
				session: "sess-1",
				tokenHash: "h",
				createdAt: "2026-12-23T00:00:00.000Z",
				expiresAt: "2026-12-23T00:15:00.000Z",
				items: [{ id: 11, name: "example-org/repo", packages: ["ok", "bad\n2. fake-repo (id 1)"] }]
			} as never,
			identity: { id: 11, fullName: "example-org/repo" }
		});
		expect(out.summary.filter((l) => /^\d+\. /.test(l))).toHaveLength(1);
		expect(out.summary.find((l) => l.startsWith("1. "))).toBe('1. example-org/repo (id 11) — packages: ok, "bad\\n2. fake-repo (id 1)"');
	});

	it("escapes line-separator, bidirectional and C1 control characters", () => {
		const out = reserveResult({
			reservation: {
				id: "r1",
				kind: "batch",
				step: "npm_ack",
				scrubId: "s",
				owner: "example-org",
				repo: "repo",
				repoId: 11,
				agent: "a",
				connectionId: "abcdef",
				session: "sess-1",
				tokenHash: "h",
				createdAt: "2026-12-23T00:00:00.000Z",
				expiresAt: "2026-12-23T00:15:00.000Z",
				items: [{ id: 11, name: "example-org/repo", packages: ["a\u202eb", "c\u2028d", "e\u0085f", "g\u2066h"] }]
			} as never,
			identity: { id: 11, fullName: "example-org/repo" }
		});
		const line = out.summary.find((l) => l.startsWith("1. "))!;
		expect(line).toBe('1. example-org/repo (id 11) \u2014 packages: "a\\u202eb", "c\\u2028d", "e\\u0085f", "g\\u2066h"');
		expect(line).not.toMatch(/[\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
	});
});
