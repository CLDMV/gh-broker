/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-npm-ack-renewal.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * An npm acknowledgement that no longer covers the registry (#386, step 3): a package attested after the ack
 * leaves it short, and a new ack that names every package is allowed, single or batch. The old list stays on
 * the chain until the new ack's code is accepted. An ack that still covers every package is refused as before.
 */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, chainFixture, cleanHarnessDirs, iso, T0 } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const OLD = { acknowledgedAt: iso(T0 - 3_600_000), packages: ["pkg-a"] };
const live = (h: ReturnType<typeof harness>, packages: string[]): void => {
	(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages });
};
const ackedPackages = (h: ReturnType<typeof harness>): string[] | undefined =>
	h.readState().scrubs!["scrub-1"]!.chains[0]!.npmAck?.packages;

describe("a single npm_ack after the registry grew", () => {
	const reserve = (h: ReturnType<typeof harness>, packages: string[]) =>
		h.call({ action: "reserve", kind: "npm_ack", owner: "example-org", repo: "repo", packages, ...ARGS });

	it("is reserved and replaces the old list once its code is accepted", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: OLD })] });
		live(h, ["pkg-a", "pkg-b"]);
		await expect(reserve(h, ["pkg-a", "pkg-b"])).resolves.toBeDefined();
		expect(ackedPackages(h)).toEqual(["pkg-a"]); // the old list stands until the code is accepted
		const reservationId = h.readState().reservation!.id;
		await expect(h.call({ action: "npm_ack", reservationId, otp: "123456", ...ARGS })).resolves.toBeDefined();
		expect(ackedPackages(h)).toEqual(["pkg-a", "pkg-b"]);
	});

	it("is refused when the new list leaves a package out", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: OLD })] });
		live(h, ["pkg-a", "pkg-b"]);
		await expect(reserve(h, ["pkg-b"])).rejects.toThrow(/leaves out pkg-a/);
		expect(h.readState().reservation).toBeNull();
	});

	it("is refused when the old ack still covers every package", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: { ...OLD, packages: ["pkg-a", "pkg-b"] } })] });
		live(h, ["pkg-a", "pkg-b"]);
		await expect(reserve(h, ["pkg-a", "pkg-b"])).rejects.toThrow(/already recorded — nothing to ack/);
	});
});

describe("an npm_ack and what the registry shows", () => {
	const reserve = (h: ReturnType<typeof harness>, packages: string[]) =>
		h.call({ action: "reserve", kind: "npm_ack", owner: "example-org", repo: "repo", packages, ...ARGS });

	it("costs no code when a package appears between the reserve and the code", async () => {
		const h = harness({ chains: [chainFixture()] });
		live(h, ["pkg-a"]);
		await expect(reserve(h, ["pkg-a"])).resolves.toBeDefined();
		live(h, ["pkg-a", "pkg-b"]);
		const reservationId = h.readState().reservation!.id;
		await expect(h.call({ action: "npm_ack", reservationId, otp: "123456", ...ARGS })).rejects.toThrow(
			"ack list leaves out pkg-b — provenance appeared"
		);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().reservation).toBeNull();
		expect(ackedPackages(h)).toBeUndefined();
	});

	it("is refused when the registry shows no provenance any more", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: OLD })] });
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: false, packages: [] });
		await expect(reserve(h, ["pkg-a"])).rejects.toThrow(/already recorded — nothing to ack/);
	});
});

describe("a batch npm_ack after the registry grew", () => {
	const reserve = (h: ReturnType<typeof harness>, packages: string[]) =>
		h.call({
			action: "reserve",
			kind: "batch",
			step: "npm_ack",
			scrubId: "scrub-1",
			...ARGS,
			items: [{ owner: "example-org", repo: "repo", packages }]
		});

	it("is approved and drawn, and replaces the old list", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: OLD })] });
		live(h, ["pkg-a", "pkg-b"]);
		await expect(reserve(h, ["pkg-a", "pkg-b"])).resolves.toBeDefined();
		const reservationId = h.readState().reservation!.id;
		const approved = (await h.call({ action: "batch_approve", reservationId, otp: "123456", ...ARGS })) as { grantId: string };
		expect(ackedPackages(h)).toEqual(["pkg-a"]);
		const draw = { action: "batch_draw", grantId: approved.grantId, owner: "example-org", repo: "repo", ...ARGS };
		await expect(h.call(draw)).resolves.toBeDefined();
		expect(ackedPackages(h)).toEqual(["pkg-a", "pkg-b"]);
	});

	it("is refused when the old ack still covers every package", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: { ...OLD, packages: ["pkg-a", "pkg-b"] } })] });
		live(h, ["pkg-a", "pkg-b"]);
		await expect(reserve(h, ["pkg-a", "pkg-b"])).rejects.toThrow(/already recorded — nothing to ack/);
	});

	it("is refused when the new list leaves a package out", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: OLD })] });
		live(h, ["pkg-a", "pkg-b"]);
		await expect(reserve(h, ["pkg-b"])).rejects.toThrow(/leaves out pkg-a/);
	});
});
