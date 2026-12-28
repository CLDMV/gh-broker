/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-approval-facts.test.vitest.mts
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

/** Whether what an approval was given for is still so, the chain its code leaves, and the blocks of its text. */

import { describe, expect, it } from "vitest";
import { approvedChange, approvedItem, approvedOf, stillApproved } from "../src/scrub/approval.ts";
import { blockLines, destructionGrown } from "../src/scrub/reservations.ts";
import type { BatchItemPayload, ChainRecord, DestructionSet, ScrubReservation } from "../src/scrub/types.ts";
import { chainFixture, iso, READ_SET, T0 } from "./scrub-batch-harness.mjs";

const set = (over: Record<string, unknown> = {}) => READ_SET(over) as unknown as DestructionSet;
const item = { id: 11, name: "o/r", destructionSet: set(), packages: ["a"] } as unknown as BatchItemPayload;
const reservation = (over: Record<string, unknown>) =>
	({ repoId: 11, owner: "o", repo: "r", destructionSet: set(), ...over }) as unknown as ScrubReservation;
const open = approvedOf(reservation({ kind: "open", continuation: false }));
const further = approvedOf(reservation({ kind: "open", continuation: true }));
const tagged = set({ stops: { archived: false, format: "sha1", immutable: ["v1"] } });
const { stops: ___stops, ...noStops } = set();

describe("stillApproved", () => {
	it("compares the set: less is the same, growth and an unknown field are told apart", () => {
		expect(stillApproved(open, { set: set({ stars: 9 }) })).toEqual({ is: "same" });
		expect(stillApproved(open, { set: set({ forks: 1 }) })).toMatchObject({ is: "changed", changes: [{ names: ["forks"] }] });
		expect(stillApproved(open, { set: set({ forks: null }) })).toMatchObject({ is: "unread", unread: [{ names: ["forks"] }] });
		expect(stillApproved(open, { set: set({ forks: null, releases: 2 }) })).toMatchObject({
			is: "changed",
			changes: [{ names: ["releases"] }],
			unread: [{ names: ["forks"] }]
		});
	});

	it("tags and missing stops count for a first open and a delete, not for a further session", () => {
		const del = approvedOf(reservation({ kind: "delete" }));
		for (const approved of [open, del]) {
			expect(stillApproved(approved, { set: tagged })).toMatchObject({ is: "changed", changes: [{ names: ["stops"] }] });
			expect(stillApproved(approved, { set: noStops })).toMatchObject({ is: "unread", unread: [{ names: ["stops"] }] });
		}
		expect(stillApproved(further, { set: tagged })).toEqual({ is: "same" });
		expect(stillApproved(further, { set: noStops })).toEqual({ is: "same" });
		// Saved by an older version, without stops.
		expect(stillApproved(approvedOf(reservation({ kind: "delete", destructionSet: noStops })), { set: tagged })).toEqual({ is: "same" });
	});

	it("an ack compares the tags it read, and needs none", () => {
		const ack = approvedOf(reservation({ kind: "npm_ack", packages: ["a"] }));
		expect(stillApproved(ack, { set: noStops })).toEqual({ is: "same" });
		expect(stillApproved(ack, { set: tagged })).toMatchObject({ is: "changed", changes: [{ names: ["stops"] }] });
	});

	it("a set that names fields it couldn't read is still compared", () => {
		const live = set({ forks: null, releases: 2, unread: { forks: "hit the walk cap" } });
		expect(stillApproved(open, { set: live })).toMatchObject({
			is: "changed",
			changes: [{ names: ["releases"] }],
			unread: [{ names: ["forks"] }]
		});
	});

	it("an unread fact is never the same", () => {
		expect(stillApproved(open, { set: { unread: { why: "limit" } } })).toEqual({
			is: "unread",
			unread: [{ fact: "set", names: ["set"], why: { why: "limit" } }]
		});
		const absent = undefined as unknown as DestructionSet;
		expect(stillApproved(open, { set: absent })).toMatchObject({ is: "unread" });
	});

	it("compares the repo by id, and by name where one is passed", () => {
		expect(stillApproved(open, { repo: { id: 11, name: "O/R" } })).toEqual({ is: "same" });
		expect(stillApproved(open, { repo: { id: 11 } })).toEqual({ is: "same" });
		expect(stillApproved(open, { repo: { id: 12, name: "o/s" } })).toMatchObject({ changes: [{ names: ["name", "id"] }] });
		expect(stillApproved(open, { repo: undefined })).toMatchObject({ changes: [{ names: ["gone"] }] });
		expect(stillApproved(further, { repo: { id: 12 } })).toEqual({ is: "same" });
	});

	it("an ack compares its packages; an ack in a batch has no set to compare", () => {
		const grown = { provenance: true, packages: ["a", "b"] };
		const batch = approvedItem("npm_ack", item);
		for (const approved of [batch, approvedOf(reservation({ kind: "npm_ack", packages: ["a"] }))])
			expect(stillApproved(approved, { provenance: grown })).toMatchObject({ changes: [{ fact: "provenance", names: ["b"] }] });
		expect(stillApproved(batch, { set: set({ forks: 3 }) })).toEqual({ is: "same" });
		expect(stillApproved(approvedItem("delete", item), { provenance: grown })).toEqual({ is: "same" });
	});

	it("destructionGrown still counts a field known before and unknown now", () => {
		expect(destructionGrown(set(), set({ forks: null }))).toBe(true);
		expect(destructionGrown(set({ forks: null }), set({ forks: null }))).toBe(false);
		const secrets = { repo: null, environment: 0, dependabot: 0, codespaces: 0 };
		expect(destructionGrown(set(), set({ secrets }))).toBe(true);
		expect(destructionGrown(set({ secrets }), set({ secrets }))).toBe(false);
	});
});

describe("approvedChange", () => {
	it("keeps what it doesn't know, closes the live sessions, and leaves the phase without a snapshot", () => {
		const chain = { ...chainFixture(), later: 1, sessions: [{ n: 1 }, { n: 2 }] } as unknown as ChainRecord;
		const r = reservation({ kind: "open", sessionLengthSeconds: 60, budgets: {}, globalShare: 5 });
		const after = approvedChange(r as ScrubReservation & { kind: "open" }, chain, { now: T0, live: () => true });
		expect(after).toMatchObject({ later: 1, phase: chain.phase });
		expect(after.sessions.map((s) => s.closedAt)).toEqual([iso(T0), iso(T0), undefined]);
		expect(after.sessions[2]).toMatchObject({ openedAt: iso(T0), expiresAt: iso(T0 + 60_000), globalShare: 5 });
	});
});

describe("blockLines", () => {
	it("keeps one order, one line each, and refuses past 40,000 characters for all blocks together", () => {
		expect(blockLines([{ unknown: ["u"], byHand: ["h"], lost: ["l"], words: ["w"], settled: ["s"] }])).toEqual([["s", "w", "l", "h", "u"]]);
		const [[line] = []] = blockLines([{ words: ["a\nb\u202ec"] }]);
		expect(line).not.toMatch(/[\n\u202e]/);
		expect(() => blockLines([{ words: ["x".repeat(20_000)] }, { lost: ["x".repeat(20_000)] }])).not.toThrow();
		expect(() => blockLines([{ words: ["x".repeat(20_000)] }, { lost: ["x".repeat(20_001)] }])).toThrow(/40,000/);
	});
});
