/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-batch-approve-audit.test.vitest.mts
 *	@Date: 2026-12-22T00:00:00-08:00 (1797926400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T00:00:00-08:00 (1797926400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Using an approval (#365, #403): the four actions that spend a code (session_open, repo_delete,
 * npm_ack and batch_approve) check everything on the saved state first, save the approval as
 * used, and only then check the code. A reservation that has expired costs no code, and a
 * refusal after the code carries the code's result.
 */

import { describe, it, expect, afterAll, vi } from "vitest";
import { harness, cleanHarnessDirs, chainFixture, iso, T0, READ_SET } from "./scrub-batch-harness.mjs";
import { ScrubRefusal } from "../src/scrub/service.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubState } from "../src/scrub/types.ts";

afterAll(() => cleanHarnessDirs());

type Kind = "open" | "delete" | "ack" | "batch";
const KINDS: Kind[] = ["open", "delete", "ack", "batch"];
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const COOLDOWN = 120_000;

const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;

/** The harness for one action, with its reservation made; `consume` is the call that spends the code. */
async function setup(kind: Kind) {
	const h = harness({ chains: kind === "open" ? [] : [chainFixture()] });
	if (kind === "open") {
		// A first open: no chain yet, no lock held, the snapshot the open reads.
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		writeScrubFile(h.statePath, { ...state, scrubs: { ...state.scrubs, "scrub-1": { ...scrub, holdingLock: null } } } as ScrubState, OWNER);
		h.store.read();
		Object.assign(h.github, {
			holdingMarker: vi.fn(async () => undefined),
			readSnapshot: vi.fn(async () => ({
				kinds: {
					meta: {},
					features: {},
					default_branch: "main",
					merge: {},
					labels: [],
					milestones: [],
					custom_properties: [],
					variables: {},
					environments: [],
					webhooks: [],
					collaborators: [],
					teams: [],
					actions: {}
				},
				issueState: {},
				orgSecretAccess: { actions: [], dependabot: [], variables: [] }
			}))
		});
	}
	if (kind === "ack") fn(h.github.npmProvenance).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
	const reserve: Record<string, Record<string, unknown>> = {
		open: { kind: "open", owner: "example-org", repo: "repo", scrubId: "scrub-1", budgets: { transfersOut: 10 } },
		delete: { kind: "delete", owner: "example-org", repo: "repo" },
		ack: { kind: "npm_ack", owner: "example-org", repo: "repo", packages: ["@example/pkg"] },
		batch: { kind: "batch", step: "delete", scrubId: "scrub-1", items: [{ owner: "example-org", repo: "repo" }] }
	};
	await h.call({ action: "reserve", ...ARGS, ...reserve[kind] });
	const reservation = h.readState().reservation!;
	const action = { open: "session_open", delete: "repo_delete", ack: "npm_ack", batch: "batch_approve" }[kind];
	const args = { action, reservationId: reservation.id, otp: "123456", ...ARGS };
	const consume = (over: Record<string, unknown> = {}) => h.call({ ...args, ...over });
	return { h, kind, args, consume, expiry: Date.parse(reservation.expiresAt) };
}

const EXPIRED = /The reservation expired at .* The code was not checked\. Reserve again\./;

describe.each(KINDS)("%s: an approval is used in one order", (kind) => {
	it("1: the clock passes the expiry before the call: refused, no code checked, the slot frees with the cooldown from the expiry", async () => {
		const { h, consume, expiry } = await setup(kind);
		h.clock.t = expiry + 1;
		await expect(consume()).rejects.toThrow(EXPIRED);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		const state = h.readState();
		expect(state.reservation).toBeNull();
		expect(state.cooldownUntilMs).toBe(expiry + COOLDOWN);
	});

	it("2: the clock passes the expiry during a read: the same", async () => {
		const { h, consume, expiry } = await setup(kind);
		fn(h.github.destructionSet).mockImplementation(async () => {
			h.clock.t = expiry + 1;
			return READ_SET();
		});
		await expect(consume()).rejects.toThrow(EXPIRED);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		const state = h.readState();
		expect(state.reservation).toBeNull();
		expect(state.cooldownUntilMs).toBe(expiry + COOLDOWN);
	});

	it("3: when the code is checked, the state on disk already has spentAt", async () => {
		const { h, consume } = await setup(kind);
		let seen: string | undefined;
		fn(h.gate.authorizeOnce).mockImplementation(() => {
			seen = h.readState().reservation?.spentAt;
			return { otp: "single-use" as const };
		});
		await consume();
		expect(h.gate.authorizeOnce).toHaveBeenCalledTimes(1);
		expect(seen).toBeTypeOf("string");
	});

	it("4: the save before the code fails: no code is checked, and the reservation is voided", async () => {
		const { h, consume } = await setup(kind);
		const realWrite = h.store.write.bind(h.store);
		let failed = false;
		h.store.write = ((state: ScrubState) => {
			if (!failed) {
				failed = true;
				throw new Error("disk full");
			}
			return realWrite(state);
		}) as typeof h.store.write;
		await expect(consume()).rejects.toThrow(/The approval could not be marked as used \(disk full\), so the code was not checked/);
		h.store.write = realWrite;
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().reservation).toBeNull();
	});

	it("7: a state left with spentAt and nothing else: a new code is refused, and after the expiry a new reserve works", async () => {
		const { h, consume, expiry } = await setup(kind);
		const state = h.readState();
		writeScrubFile(h.statePath, { ...state, reservation: { ...state.reservation!, spentAt: iso(T0) } } as ScrubState, OWNER);
		h.store.read();
		await expect(consume({ otp: "654321" })).rejects.toThrow(/already spent/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().reservation).toBeNull();
		// Past the cooldown the slot is free again.
		h.clock.t = Math.max(h.clock.t, expiry) + COOLDOWN + 1;
		await expect(h.call({ action: "reserve", ...ARGS, ...(await reserveArgs(kind)) })).resolves.toBeTruthy();
	});
});

/** The reserve arguments again, for a second reserve in the same harness. */
async function reserveArgs(kind: Kind): Promise<Record<string, unknown>> {
	return {
		open: { kind: "open", owner: "example-org", repo: "repo", scrubId: "scrub-1", budgets: { transfersOut: 10 } },
		delete: { kind: "delete", owner: "example-org", repo: "repo" },
		ack: { kind: "npm_ack", owner: "example-org", repo: "repo", packages: ["@example/pkg"] },
		batch: { kind: "batch", step: "delete", scrubId: "scrub-1", items: [{ owner: "example-org", repo: "repo" }] }
	}[kind];
}

describe("5: session_open refuses on the saved state without checking the code", () => {
	it("the repo at the name is another repo by the time of the open", async () => {
		const { h, consume } = await setup("open");
		fn(h.github.identity).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		await expect(consume()).rejects.toThrow();
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});

	it("a wrong scrub token", async () => {
		const { h, consume } = await setup("open");
		await expect(consume({ scrubToken: "wrong" })).rejects.toThrow(/scrub token does not match/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});

	it("an unfinished chain for the repo that appears between the reserve and the open", async () => {
		const { h, consume } = await setup("open");
		const state = h.readState();
		const scrub = state.scrubs["scrub-1"]!;
		writeScrubFile(
			h.statePath,
			{
				...state,
				scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains: [chainFixture({ phase: "open" })] } }
			} as unknown as ScrubState,
			OWNER
		);
		h.store.read();
		await expect(consume()).rejects.toThrow();
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});
});

describe.each(["delete", "ack", "batch"] as const)("%s: a halt during the reads", (kind) => {
	it("6: refused, and no code is used", async () => {
		const { h, consume } = await setup(kind);
		fn(h.github.destructionSet).mockImplementation(async () => {
			const state = h.readState();
			const scrub = state.scrubs["scrub-1"]!;
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...scrub,
						chains: scrub.chains.map((c) => ({ ...c, halt: { at: iso(T0), reason: "a mid-read halt", kind: "foreign" as const } }))
					}
				}
			});
			return READ_SET();
		});
		await expect(consume()).rejects.toThrow(/is halted: a mid-read halt/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});
});

describe("7a: a refusal after the code carries the code's result", () => {
	const refusal = async (promise: Promise<unknown>): Promise<ScrubRefusal> => {
		const err = await promise.then(
			() => undefined,
			(e: unknown) => e
		);
		expect(err).toBeInstanceOf(ScrubRefusal);
		return err as ScrubRefusal;
	};

	it.each(["ack", "batch"] as const)("%s: the write after the code fails", async (kind) => {
		const { h, consume } = await setup(kind);
		const realWrite = h.store.write.bind(h.store);
		let writes = 0;
		h.store.write = ((state: ScrubState) => {
			if (++writes === 2) throw new Error("disk full"); // the first write is the used mark
			return realWrite(state);
		}) as typeof h.store.write;
		const err = await refusal(consume());
		h.store.write = realWrite;
		expect(err.otp).toEqual({ otp: "single-use" });
		expect(err.message).toMatch(/disk full/);
		expect(err.message).not.toMatch(/nothing was spent/i);
	});

	it("delete: a halt that lands while the code is checked", async () => {
		const { h, consume } = await setup("delete");
		fn(h.gate.authorizeOnce).mockImplementation(() => {
			const state = h.readState();
			const scrub = state.scrubs["scrub-1"]!;
			h.store.write({
				...state,
				scrubs: {
					...state.scrubs,
					"scrub-1": {
						...scrub,
						chains: scrub.chains.map((c) => ({ ...c, halt: { at: iso(T0), reason: "a halt during the check", kind: "foreign" as const } }))
					}
				}
			});
			return { otp: "single-use" as const };
		});
		const err = await refusal(consume());
		expect(err.otp).toEqual({ otp: "single-use" });
		expect(err.message).toMatch(/halted/);
		expect(err.message).not.toMatch(/nothing was spent/i);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});

describe("7b: a repeated session_open while the first one reads the snapshot", () => {
	it("the repeat is refused and the first one opens", async () => {
		const { h, consume } = await setup("open");
		let second: unknown;
		fn(h.github.readSnapshot).mockImplementationOnce(async () => {
			second = await consume().catch((e: unknown) => e);
			return { kinds: {}, issueState: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } } as never;
		});
		const first = await consume().catch((e: unknown) => e);
		expect((second as Error).message).toMatch(/already spent/);
		expect(first).not.toBeInstanceOf(Error);
		expect(h.readState().scrubs["scrub-1"]!.chains).toHaveLength(1);
		expect(h.gate.authorizeOnce).toHaveBeenCalledTimes(1);
	});

	it("a cancel instead: the first one is refused", async () => {
		const { h, consume, args } = await setup("open");
		fn(h.github.readSnapshot).mockImplementationOnce(async () => {
			await h.call({ action: "cancel", reservationId: args.reservationId, scrubToken: "tok-1" });
			return { kinds: {}, issueState: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } } as never;
		});
		await expect(consume()).rejects.toThrow();
		expect(h.readState().reservation).toBeNull();
	});

	it("someone else's reservation in the slot: the first one is refused and theirs stays", async () => {
		const { h, consume } = await setup("open");
		fn(h.github.readSnapshot).mockImplementationOnce(async () => {
			const state = h.readState();
			h.store.write({ ...state, reservation: { ...state.reservation!, id: "their-reservation", agent: "other" } } as ScrubState);
			return { kinds: {}, issueState: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } } as never;
		});
		await expect(consume()).rejects.toThrow();
		expect(h.readState().reservation?.id).toBe("their-reservation");
	});
});

describe("7c: the reservation expires during the last reads of a delete", () => {
	it("another call comes in and the delete goes on", async () => {
		const { h, consume, expiry } = await setup("delete");
		let armed = false;
		let other: unknown;
		fn(h.gate.authorizeOnce).mockImplementation(() => {
			armed = true;
			return { otp: "single-use" as const };
		});
		const realIdentity = fn(h.github.identity).getMockImplementation()!;
		fn(h.github.identity).mockImplementation(async (name: string) => {
			if (armed) {
				armed = false;
				h.clock.t = expiry + 1;
				other = await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS }).catch((e: unknown) => e);
			}
			return realIdentity(name);
		});
		await consume();
		expect(other).toBeInstanceOf(Error);
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.phase).toBe("deleted");
	});
});
