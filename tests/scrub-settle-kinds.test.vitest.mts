/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settle-kinds.test.vitest.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Each kind of halt settled under a code: what the approval says of it, that it leaves what root's command leaves, what
 * refuses it, and what a halted chain's refusals name.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { repoPrivacy } from "../src/scrub/service.ts";
import { pacificStamp } from "../src/scrub/reservations.ts";
import { shellQuote } from "../src/shell-quote.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { ChainRecord } from "../src/scrub/types.ts";
import { chain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
import { AT, REPO, cleanSettleDirs, foreign, halt, halted, settling } from "./helpers/scrub-settle-harness.mts";

vi.mock("@octokit/core", () => ({ Octokit: class {} }));

afterAll(() => {
	cleanRestoreDirs();
	cleanSettleDirs();
});

const WAY = "The code for it is the approval.";
const LOST = `If it was deleted, reserve a further session with settle: { lost: true }. ${WAY}`;
const toRoot = (flag: string) => `Only root can settle this: sudo gh-broker scrub resume ${shellQuote(REPO)} ${flag}`;
const gone = vi.fn(async () => undefined);
const there = (id: number) => vi.fn(async () => ({ id, fullName: REPO, private: true }));

const shift = halt("shift", { intent: "transfer-back", expected: 8, landed: 9, originalNumber: 8, nodeId: "node-9" });
const shifted: Partial<ChainRecord> = {
	...halted(shift),
	movedOut: { "pending:node-9": { originalNumber: 8, resolution: "in-holding", createdAt: AT } }
};
const unproven: Partial<ChainRecord> = {
	...halted(halt("squat", { label: "create-unproven" })),
	phase: "deleted",
	newId: null,
	create: { attempted: AT, confirmed: null }
};
const quieting: Partial<ChainRecord> = { ...halted(halt("squat", { label: "create-quieting" })), phase: "created" };

/** name, the chain, what GitHub answers, what is asked, root's flag, and lines of the approval. */
type Kind = [string, Partial<ChainRecord>, Partial<ScrubGithub>, Record<string, unknown>, string, string[]];
const KINDS: Kind[] = [
	[
		"a foreign issue",
		halted(foreign()),
		{},
		{ halts: ["foreign"] },
		"--accept-shift",
		[
			" - Number 8 is taken by an issue that isn't part of this scrub. The walk goes on after it: issue #8 comes back as #9.",
			`    The broker saw: issue #8 in ${REPO}, opened ${pacificStamp(AT)}. Links to the old numbers will point to the wrong issue.`,
			" - In all, later issues come back 1 higher than before."
		]
	],
	[
		"a deleted issue's number",
		halted(halt("gone", { expected: 8 })),
		{},
		{ halts: ["gone"] },
		"--accept-shift",
		[" - Number 8 was used and its issue is deleted. The walk goes on after it: issue #8 comes back as #9."]
	],
	["a shift", shifted, {}, { halts: ["shift"] }, "--accept-shift", [" - Issue #8 came back as #9. It stays there."]],
	[
		"a create that couldn't be proven",
		unproven,
		{ identity: gone },
		{ halts: ["squat"] },
		"--after-squat",
		[` - The scrub stopped because the repo at ${REPO} couldn't be shown to be its own. It may have been. The name is free now`]
	],
	[
		"a create that wasn't quieted",
		quieting,
		{ identity: there(42) },
		{ halts: ["squat"] },
		"--after-squat",
		[" - The recreated repo (id 42) stopped before the broker had switched off what could run or notify in it."]
	],
	[
		"a refused batch step",
		halted(halt("batch-refused")),
		{},
		{ halts: ["batch-refused"] },
		"--after-batch",
		[" - A step of the list you approved was refused: why batch-refused. The stop is lifted."]
	],
	[
		"a batch halt over the repo's identity",
		halted(halt("batch-identity")),
		{ identity: there(42) },
		{ halts: ["batch-identity"] },
		"--after-batch",
		[`    The broker saw: ${REPO} is the recreated repo (id 42).`]
	],
	[
		"a recreated repo that is gone",
		{ movedOut: {} },
		{ identity: gone },
		{ lost: true },
		"--after-squat",
		[
			" - The recreated repo (id 42) is gone. The scrub starts over with a new one. No issue had been moved into it.",
			'    The broker saw: the name answers "not found"; at '
		]
	]
];

const lifted = (c: ChainRecord) => ({ ...c, sessions: undefined });

describe("each kind of halt under the owner's code", () => {
	it.each(KINDS)(
		"%s: the approval says it, and the code leaves what root's command leaves",
		async (_name, over, gh, settle, flag, lines) => {
			const byCode = settling(over, gh);
			const text = await byCode.approval(settle);
			expect(text).toContain("YOU APPROVE, before the session starts:");
			for (const line of lines) expect(text).toContain(line);
			expect(text.match(/END OF LIST/g)).toHaveLength(1);
			expect(text.endsWith("END OF LIST")).toBe(true);
			await expect(byCode.open()).resolves.toBeDefined();

			const byRoot = settling(over, gh);
			await expect(byRoot.root(flag, gh.identity ? await gh.identity(REPO) : { id: 42, fullName: REPO })).resolves.toBe(0);
			expect(lifted(byCode.stored())).toEqual(lifted(byRoot.stored()));
			expect(byCode.stored().sessions).toHaveLength(2);
		}
	);

	it("two number halts are said one by one, and the total once", async () => {
		const h = settling(halted(foreign(8), halt("gone", { expected: 9 })));
		const text = await h.approval({ halts: ["foreign", "gone"] });
		expect(text).toContain("First it settles 2 things, listed below. ");
		expect(text).toContain("issue #8 comes back as #9.");
		expect(text).toContain("Number 9 was used and its issue is deleted. The walk goes on after it: issue #8 comes back as #10.");
		expect(text).toContain(" - In all, later issues come back 2 higher than before.");
		expect(text.match(/In all, later issues/g)).toHaveLength(1);
	});

	it("a delete recorded as done on a look alone is flagged", async () => {
		const h = settling({ ...halted(foreign()), delete: { attempted: AT, confirmed: AT }, deleteCleared: AT });
		expect(await h.approval({ halts: ["foreign"] })).toContain(
			` - The delete of ${REPO} got no answer. The broker saw the old repo gone and recorded it as done; before treating this as final, check the original wasn't transferred.`
		);
	});
});

describe("a squatter halt", () => {
	it("gets its line in manual.md, which root's command doesn't write", async () => {
		const h = settling(unproven, { identity: gone });
		await h.approval({ halts: ["squat"] });
		const id = h.state().reservation?.id;
		await h.open();
		expect((h.state().manual ?? []).map((e) => e.line)).toEqual([
			`scrub-1 ${REPO}: the squatter halt lifted (settled by the owner in reservation ${id})`
		]);
	});

	it("says why a recreated repo that is gone isn't started over", async () => {
		const h = settling(
			{ ...halted(halt("squat")), movedOut: { "node-3": { originalNumber: 3, resolution: "transferred-back", landedNumber: 3 } } },
			{ identity: gone }
		);
		expect(await h.approval({ halts: ["squat"] })).toContain(
			"The recreated repo is gone and is not started over: the recreated repo at example-org/repo had issues moved back"
		);
	});
});

describe("what keeps the halt", () => {
	const kept = async (h: ReturnType<typeof settling>) => {
		expect(h.stored()).toMatchObject({ offset: 0, halt: { kind: "foreign" } });
		expect(h.stored().sessions).toHaveLength(1);
		expect(h.state().manual ?? []).toEqual([]);
	};

	it("a cancel", async () => {
		const h = settling(halted(foreign()));
		await h.approval({ halts: ["foreign"] });
		await h.call({ action: "cancel", reservationId: h.state().reservation?.id });
		await kept(h);
	});

	it("a code that is refused", async () => {
		const h = settling(halted(foreign()));
		await h.approval({ halts: ["foreign"] });
		h.gate.authorizeOnce.mockImplementationOnce(() => {
			throw new Error("wrong code");
		});
		await expect(h.open()).rejects.toThrow(/wrong code/);
		await kept(h);
	});

	it("a read that fails at the reserve, and nothing is reserved", async () => {
		const h = settling(halted(foreign()));
		vi.mocked(h.github.issueAt).mockRejectedValueOnce(new Error("boom"));
		await expect(h.reserve({ halts: ["foreign"] })).rejects.toThrow(/scrub reserve: what the halts stand on could not be read \(boom\)/);
		expect(h.state().reservation).toBeNull();
		await kept(h);
	});

	it("a read that fails at the open, and the approval stands", async () => {
		const h = settling(halted(foreign()));
		await h.approval({ halts: ["foreign"] });
		vi.mocked(h.github.issueAt).mockRejectedValueOnce(new Error("boom"));
		await expect(h.open()).rejects.toThrow(/what the halts stand on could not be read \(boom\)/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		await expect(h.open()).resolves.toBeDefined();
		expect(h.stored().halt).toBeNull();
	});

	it("an approval that names nothing to settle", async () => {
		const h = settling(halted(foreign()));
		await h.approval({ halts: ["foreign"] });
		const state = h.state();
		const reservation = state.reservation!;
		const { settle: _, ...rest } = reservation.said!;
		h.store.write({ ...state, reservation: { ...reservation, said: rest } });
		await expect(h.open()).rejects.toThrow("This reservation's approval names nothing to settle, so nothing is settled. Reserve again.");
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		await kept(h);
	});
});

describe("what refuses a settling", () => {
	const refused = async (over: Partial<ChainRecord>, settle: unknown, text: string, gh: Partial<ScrubGithub> = {}) => {
		const h = settling(over, gh);
		await expect(h.reserve(settle)).rejects.toThrow(text);
		expect(h.state().reservation).toBeNull();
	};

	it("a halt that isn't named", () =>
		refused(
			halted(foreign(), halt("batch-refused")),
			{ halts: ["foreign"] },
			"The chain also has a batch-refused halt. Name every halt, or have it cleared first. Nothing was reserved."
		));

	it("a halt the chain hasn't", () =>
		refused(halted(foreign()), { halts: ["foreign", "gone"] }, "The chain has no gone halt. Nothing was reserved."));

	it("a halt that lacks what accepting its number needs names root's command", () =>
		refused(
			halted(halt("gone")),
			{ halts: ["gone"] },
			`The gone halt lacks details that accepting its number needs. Nothing was reserved. ${toRoot("--accept-shift")}`
		));

	it("another repo at the name", () =>
		refused(
			unproven,
			{ halts: ["squat"] },
			`${REPO} is taken by a repo that isn't this scrub's (id 99). Someone has to remove or rename it. Nothing was reserved.`,
			{ identity: there(99) }
		));

	it("a start over while the recreated repo is there", () =>
		refused(
			{ movedOut: {} },
			{ lost: true },
			"The recreated repo is there, or none is recorded, so nothing is lost. Nothing was reserved.",
			{ identity: there(42) }
		));

	it("a move GitHub hasn't answered, with the way to ask again", () =>
		refused(
			{
				...halted(foreign()),
				movedOut: { "node-5": { originalNumber: 5, resolution: "in-holding", createdAt: AT } },
				transfers: { "node-5": AT }
			},
			{ halts: ["foreign"] },
			`The move of issue #5 of ${REPO} got no answer from GitHub. Nothing was reserved. Repeat this call: GitHub's reads can lag`
		));

	it("a delete GitHub hasn't answered", () =>
		refused(
			{
				...halted(halt("batch-refused")),
				phase: "moved-out",
				newId: null,
				delete: { attempted: AT, confirmed: null },
				create: { attempted: null, confirmed: null }
			},
			{ halts: ["batch-refused"] },
			`The delete of ${REPO} got no answer from GitHub. Nothing was reserved.`,
			{ identity: there(11) }
		));

	it("an issue recorded as moved back between the look and the section, so no start over", async () => {
		const h = settling({ ...halted(halt("batch-refused")), movedOut: {} }, { identity: gone });
		const run = h.store.run.bind(h.store);
		let done = false;
		vi.spyOn(h.store, "run").mockImplementation((fn) =>
			run(() => {
				if (!done && vi.mocked(h.github.ownerRepoList).mock.calls.length > 0) {
					done = true;
					h.change(() => ({ movedOut: { "node-3": { originalNumber: 3, resolution: "transferred-back", landedNumber: 3 } } }));
				}
				return fn();
			})
		);
		await expect(h.reserve({ halts: ["batch-refused"], lost: true })).rejects.toThrow(/had issues moved back or rebuilt in it/);
		expect(h.state().reservation).toBeNull();
	});

	it("another call while one is still reading", async () => {
		const h = settling(halted(foreign()));
		let answer: (v: undefined) => void = () => {};
		vi.mocked(h.github.issueAt).mockImplementationOnce(
			() =>
				new Promise<undefined>((resolve) => {
					answer = resolve;
				})
		);
		const first = h.reserve({ halts: ["foreign"] });
		await vi.waitFor(() => expect(h.github.issueAt).toHaveBeenCalled());
		await expect(h.reserve({ halts: ["foreign"] })).rejects.toThrow(`a reserve is already in flight for ${REPO}`);
		answer(undefined);
		await first;
	});

	it("something that is no object in the argument", async () => {
		const h = settling(halted(foreign()));
		await expect(h.reserve("all")).rejects.toThrow('an object with any of "halts", "lost"');
	});

	it.each([
		["a first open", { halts: ["foreign"] }, { continuation: false, scrubId: undefined }, "comes only with a continuation"],
		["nothing named", { halts: [] }, {}, 'is empty: name the halts, or give "lost"'],
		["a halt named twice", { halts: ["foreign", "foreign"] }, {}, "names a halt twice"],
		["lost with a squat halt", { halts: ["squat"], lost: true }, {}, 'takes no "lost" with a squat halt, which starts over by itself']
	])("%s in the argument", async (_name, settle, more, why) => {
		const h = settling(halted(foreign()));
		await expect(h.reserve(settle, more)).rejects.toThrow(`scrub reserve: "settle" ${why}. Nothing was reserved.`);
	});
});

describe("what a halted chain's refusals name", () => {
	it("a reserve without settle names every halt to settle", async () => {
		const h = settling(halted(foreign(), halt("batch-refused")));
		await expect(h.reserve(undefined)).rejects.toThrow(
			`the chain is halted: why foreign — nothing was reserved. Or reserve a further session with settle: { halts: ["foreign", "batch-refused"] }. ${WAY}`
		);
	});

	it("the call that halts a chain names both ways out", async () => {
		const walking = chain({ phase: "created", movedOut: {}, nextNumber: 1 });
		const sessions = walking.sessions.map((s) => ({ ...s, remaining: { ...s.remaining, placeholders: 2 } }));
		const h = restoreHarness(scrubFixture([{ ...walking, sessions }]), {
			createIssue: vi.fn(async () => ({ nodeId: "new-node", number: 9 }))
		});
		await expect(h.call({ action: "placeholder_create" })).rejects.toThrow(
			`Or reserve a further session with settle: { halts: ["shift"] }. ${WAY}`
		);
	});

	it("a privacy read that finds no recreated repo names the way on, and one for the original doesn't", async () => {
		const read = async () => undefined;
		await expect(repoPrivacy(chain(), read)).resolves.toEqual({ unread: `there is no repo at ${REPO}. ${LOST}` });
		await expect(repoPrivacy(chain(), read, "original")).resolves.toEqual({ unread: `there is no repo at ${REPO}` });
	});
});
