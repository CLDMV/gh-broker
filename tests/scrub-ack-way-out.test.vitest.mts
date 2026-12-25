/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-ack-way-out.test.vitest.mts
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

/**
 * A refusal over packages the npm ack doesn't name says how to go on, the way it names works, and a failed
 * registry read never counts as covered (#379).
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { READ_SET, T0, chainFixture, cleanHarnessDirs, grantFixture, harness, iso } from "./scrub-batch-harness.mts";

afterAll(cleanHarnessDirs);

type Harness = ReturnType<typeof harness>;

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const AT = { owner: "example-org", repo: "repo", ...ARGS };
const OLD = { acknowledgedAt: iso(T0 - 3_600_000), packages: ["pkg-a"] };
const AGAIN = /Reserve a new npm_ack naming every package with provenance/;
const HALTED =
	/chain is halted now: root first runs sudo gh-broker scrub resume example-org\/repo --after-batch, then reserve a new npm_ack/;

const live = (h: Harness, ...packages: string[]) =>
	(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: packages.length > 0, packages });

const reserve = async (h: Harness, kind: "delete" | "npm_ack", extra: Record<string, unknown> = {}) => {
	await h.call({ action: "reserve", kind, ...extra, ...AT });
	return h.readState().reservation!.id;
};

const consume = (h: Harness, action: "repo_delete" | "npm_ack", reservationId: string) =>
	h.call({ action, reservationId, otp: "123456", ...ARGS });

const ackedPackages = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains[0]!.npmAck?.packages;

/** A delete reserved while the ack covered the registry, which then shows one more package. */
const outgrown = async (npmAck: typeof OLD | null) => {
	const h = harness({ chains: [chainFixture({ npmAck })] });
	live(h, ...(npmAck?.packages ?? []));
	const id = await reserve(h, "delete");
	live(h, "pkg-a", "pkg-b");
	return { h, id };
};

describe("a delete refused over packages the ack doesn't name", () => {
	it.each([
		["an ack that leaves one out", OLD, AGAIN],
		["no ack at all", null, /no recorded npm_ack\. Reserve an npm_ack naming every package with provenance/]
	])("%s: says to reserve an npm_ack", async (_name, npmAck, way) => {
		const { h, id } = await outgrown(npmAck);
		await expect(consume(h, "repo_delete", id)).rejects.toThrow(way);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("goes through after the new ack and a new delete reservation", async () => {
		const { h, id } = await outgrown(OLD);
		await expect(consume(h, "repo_delete", id)).rejects.toThrow(/does not cover pkg-b/);
		h.clock.t += 120_000;
		const ack = await reserve(h, "npm_ack", { packages: ["pkg-a", "pkg-b"] });
		await consume(h, "npm_ack", ack);
		h.clock.t += 120_000;
		const again = await reserve(h, "delete");
		await expect(consume(h, "repo_delete", again)).resolves.toBeTruthy();
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
	});

	it("a batch delete draw also says that root clears the halt first", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: OLD })], grants: [grantFixture()] });
		live(h, "pkg-a", "pkg-b");
		const draw = h.call({ action: "batch_draw", grantId: "grant-1", ...AT });
		await expect(draw).rejects.toThrow(HALTED);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});

describe("an npm_ack list that leaves a package out", () => {
	it("says to reserve again, at the code", async () => {
		const h = harness({ chains: [chainFixture()] });
		live(h, "pkg-a");
		const id = await reserve(h, "npm_ack", { packages: ["pkg-a"] });
		live(h, "pkg-a", "pkg-b");
		await expect(consume(h, "npm_ack", id)).rejects.toThrow(AGAIN);
	});

	it("says that root clears the halt first, at a batch draw", async () => {
		const item = { id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), packages: ["pkg-a"] };
		const h = harness({ chains: [chainFixture()], grants: [grantFixture({ step: "npm_ack", items: [item] })] });
		live(h, "pkg-a", "pkg-b");
		const draw = h.call({ action: "batch_draw", grantId: "grant-1", ...AT });
		await expect(draw).rejects.toThrow(HALTED);
	});
});

describe("a package published after the batch draw marked the item", () => {
	it("says to reserve a new npm_ack, on a chain that isn't halted", async () => {
		const item = { id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), packages: ["pkg-a"] };
		const h = harness({ chains: [chainFixture()], grants: [grantFixture({ step: "npm_ack", items: [item] })] });
		live(h, "pkg-a", "pkg-b");
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ provenance: true, packages: ["pkg-a"] });
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", ...AT })).rejects.toThrow(AGAIN);
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
		expect(ackedPackages(h)).toBeUndefined();
	});
});

describe("the old ack", () => {
	it("stays when the renewal is cancelled", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: OLD })] });
		live(h, "pkg-a", "pkg-b");
		const id = await reserve(h, "npm_ack", { packages: ["pkg-a", "pkg-b"] });
		await h.call({ action: "cancel", reservationId: id, scrubToken: "tok-1" });
		expect(ackedPackages(h)).toEqual(["pkg-a"]);
	});

	it("stays when the registry can't be read at the code", async () => {
		const h = harness({ chains: [chainFixture({ npmAck: OLD })] });
		live(h, "pkg-a", "pkg-b");
		const id = await reserve(h, "npm_ack", { packages: ["pkg-a", "pkg-b"] });
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("registry down"));
		await expect(consume(h, "npm_ack", id)).rejects.toThrow(/registry down/);
		expect(ackedPackages(h)).toEqual(["pkg-a"]);
	});
});

describe("a continuation's length", () => {
	/** The session length a continuation reserve states, with the registry read as `read` answers it. */
	const length = async (read: (h: Harness) => void) => {
		const h = harness({ chains: [chainFixture({ npmAck: OLD })] });
		await h.call({ action: "session_close", scrubToken: "tok-1" });
		read(h);
		const out = (await h.call({
			action: "reserve",
			kind: "open",
			scrubId: "scrub-1",
			budgets: { transfersOut: 5 },
			continuation: true,
			...AT,
			session: "sess-2"
		})) as { detail: { sessionLengthSeconds: number } };
		return out.detail.sessionLengthSeconds;
	};

	it("counts the ack as still needed when the registry read fails", async () => {
		const covered = await length((h) => live(h, "pkg-a"));
		const failed = await length((h) => (h.github.npmProvenance as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("registry down")));
		expect(failed).toBeGreaterThan(covered);
	});
});
