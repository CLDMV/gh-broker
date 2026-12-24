/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-npm-ack-names.test.vitest.mts
 *	@Date: 2026-12-24T00:00:00-08:00 (1798099200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T00:00:00-08:00 (1798099200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** A single npm_ack names its packages in the summary, and a package name has npm's length limit (#377). */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, chainFixture, cleanHarnessDirs } from "./scrub-batch-harness.mjs";
import { destructionSummary, packageList } from "../src/scrub/reservations.ts";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const AT_LIMIT = `@example/${"a".repeat(205)}`; // 214 characters
const OVER = `${AT_LIMIT}a`;

const setup = (): ReturnType<typeof harness> => {
	const h = harness({ chains: [chainFixture({ npmAck: null, npmProvenance: false })] });
	(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: false, packages: [] });
	return h;
};
const single = (h: ReturnType<typeof harness>, packages: string[]): Promise<unknown> =>
	h.call({ action: "reserve", kind: "npm_ack", owner: "example-org", repo: "repo", packages, ...ARGS });
const batch = (h: ReturnType<typeof harness>, packages: string[]): Promise<unknown> =>
	h.call({
		action: "reserve",
		kind: "batch",
		step: "npm_ack",
		scrubId: "scrub-1",
		items: [{ owner: "example-org", repo: "repo", packages }],
		...ARGS
	});

describe("a single npm_ack (#377)", () => {
	it("names every package in the second summary line, before the counts", async () => {
		const packages = ["@example/one", "two", ...Array.from({ length: 12 }, (_, i) => `pkg-${i}`)];
		const r = (await single(setup(), packages)) as { summary: string[]; destructionSet: never };
		expect(r.summary).toHaveLength(3);
		expect(r.summary[1]).toBe(`npm packages acknowledged: ${packages.join(", ")}. ${destructionSummary(r.destructionSet)}`);
	});
});

describe.each([
	["single", single],
	["batch", batch]
])("a package name in a %s npm_ack reserve", (_kind, reserve) => {
	it("of 214 characters is accepted", async () => {
		const h = setup();
		await reserve(h, [AT_LIMIT]);
		expect(h.readState().reservation).not.toBeNull();
	});

	it("of 215 characters is refused, and nothing is reserved", async () => {
		const h = setup();
		await expect(reserve(h, [OVER])).rejects.toThrow(/package-name grammar and be at most 214 characters/);
		expect(h.readState().reservation).toBeNull();
	});
});

describe("a name over the limit in a stored record", () => {
	it("is shown quoted, as any name reserve doesn't accept", () => {
		expect(packageList([AT_LIMIT, OVER])).toBe(`${AT_LIMIT}, "${OVER}"`);
	});
});
