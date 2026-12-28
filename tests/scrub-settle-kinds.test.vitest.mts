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
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { advance, repoPrivacy } from "../src/scrub/service.ts";
import { manualEntry } from "../src/append-owned.ts";
import { hashToken, pacificStamp } from "../src/scrub/reservations.ts";
import { shellQuote } from "../src/shell-quote.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import type { ChainRecord } from "../src/scrub/types.ts";
import { T0, caller, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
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
			" - Number 8 is taken by an issue that isn't part of this scrub.",
			`    The broker saw: issue #8 in ${REPO}, opened ${pacificStamp(AT)}. Links to the old numbers will point to the wrong issue.`,
			" - In all, later issues come back 1 higher than their old numbers."
		]
	],
	[
		"a deleted issue's number",
		halted(halt("gone", { expected: 8 })),
		{},
		{ halts: ["gone"] },
		"--accept-shift",
		[" - Number 8 was used and its issue is deleted.", " - In all, later issues come back 1 higher than their old numbers."]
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

// The code's call adds the session and the step the gate accepted for it (`stepsAccepted`); root's command has neither.
const lifted = (c: ChainRecord) => ({ ...c, sessions: undefined, stepsAccepted: undefined });

describe("each kind of halt under the owner's code", () => {
	it.each(KINDS)(
		"%s: the approval says it, and the code leaves what root's command leaves",
		async (name, over, gh, settle, flag, lines) => {
			const byCode = settling(over, gh);
			const text = await byCode.approval(settle);
			expect(text).toContain("YOU APPROVE, before the session starts:");
			for (const line of lines) expect(text).toContain(line);
			expect(text.match(/END OF LIST/g)).toHaveLength(1);
			expect(text.endsWith("END OF LIST")).toBe(true);
			await expect(byCode.open()).resolves.toBeDefined();

			const byRoot = settling(over, gh);
			await expect(byRoot.root(flag, gh.identity ? await gh.identity(REPO) : { id: 42, fullName: REPO })).resolves.toBe(0);
			// The code's call also advances the phase, which root's command leaves to the next action.
			const rooted = name === "a create that wasn't quieted" ? advance(byRoot.stored()) : byRoot.stored();
			expect(lifted(byCode.stored())).toEqual(lifted(rooted));
			expect(byCode.stored().sessions).toHaveLength(2);
		}
	);

	it("two number halts are said one by one, and the total once", async () => {
		const h = settling(halted(foreign(8), halt("gone", { expected: 9 })));
		const text = await h.approval({ halts: ["foreign", "gone"] });
		expect(text).toContain("First it settles 2 things, listed below. ");
		expect(text).toContain(
			[
				"YOU APPROVE, before the session starts:",
				" - Number 8 is taken by an issue that isn't part of this scrub.",
				`    The broker saw: issue #8 in ${REPO}, opened ${pacificStamp(AT)}. Links to the old numbers will point to the wrong issue.`,
				" - Number 9 was used and its issue is deleted.",
				" - In all, later issues come back 2 higher than their old numbers."
			].join("\n")
		);
		expect(text).not.toContain("The walk goes on");
	});

	it("a start over beside a number halt gives no total", async () => {
		const h = settling(halted(foreign()), { identity: gone });
		const text = await h.approval({ halts: ["foreign"], lost: true });
		expect(text).toContain("First it settles 2 things, listed below. ");
		expect(text).toContain(
			[
				"YOU APPROVE, before the session starts:",
				" - Number 8 is taken by an issue that isn't part of this scrub.",
				" - The recreated repo (id 42) is gone. The scrub starts over with a new one. No issue had been moved into it. The settings, secrets and onboarding done in it are done again, and what was given up there is asked again.",
				`    The broker saw: the name answers "not found"; at ${pacificStamp(AT)} the id wasn't in the owner's list, read twice, and every issue recorded in the holding repo was there.`
			].join("\n")
		);
		expect(text).not.toContain("In all, later issues");
		// With the start over certain, the issue that took the number goes with the repo and is not read.
		expect(h.github.issueAt).not.toHaveBeenCalled();
	});

	it("a delete recorded as done on a look alone is flagged", async () => {
		const h = settling(
			{
				...halted(halt("batch-refused")),
				phase: "deleted",
				newId: null,
				delete: { attempted: AT, confirmed: AT },
				deleteCleared: AT,
				create: { attempted: null, confirmed: null }
			},
			{ identity: gone }
		);
		expect(await h.approval({ halts: ["batch-refused"] })).toContain(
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
		expect(readFileSync(join(h.dir, "manual.md"), "utf8")).toBe(
			manualEntry(`scrub-1 ${REPO}: the squatter halt lifted (settled by the owner in reservation ${id})`)
		);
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
		// Looked at while the code is checked: a refusal's own save could put an early one back.
		let then: unknown;
		h.gate.authorizeOnce.mockImplementationOnce(() => {
			then = h.stored();
			throw new Error("wrong code");
		});
		await expect(h.open()).rejects.toThrow(/wrong code/);
		expect(then).toMatchObject({ offset: 0, halt: { kind: "foreign" } });
		await kept(h);
	});

	it("a read that fails at the reserve, and nothing is reserved", async () => {
		const h = settling(halted(foreign()));
		vi.mocked(h.github.issueAt).mockRejectedValueOnce(new Error("boom"));
		await expect(h.reserve({ halts: ["foreign"] })).rejects.toThrow(/scrub reserve: what is to be settled could not be read \(boom\)/);
		expect(h.state().reservation).toBeNull();
		await kept(h);
	});

	it("a read that fails at the open, and the approval stands", async () => {
		const h = settling(halted(foreign()));
		await h.approval({ halts: ["foreign"] });
		vi.mocked(h.github.issueAt).mockRejectedValueOnce(new Error("boom"));
		await expect(h.open()).rejects.toThrow(/what is to be settled could not be read \(boom\)/);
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

	/** A reservation is made, the chain changes, and the open's refusal is returned. */
	const atOpen = async (over: Partial<ChainRecord>, settle: unknown, then: Partial<ChainRecord>, gh: Partial<ScrubGithub> = {}) => {
		const h = settling(over, gh);
		await h.approval(settle);
		h.change(() => then);
		const text = await h.open().then(
			() => "",
			(err: unknown) => String(err)
		);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		return text;
	};

	it("a move left unanswered after the reserve: at the open, reserve again", async () => {
		const text = await atOpen(
			halted(foreign()),
			{ halts: ["foreign"] },
			{ movedOut: { "node-5": { originalNumber: 5, resolution: "in-holding", createdAt: AT } }, transfers: { "node-5": AT } }
		);
		expect(text).toContain(`The move of issue #5 of ${REPO} got no answer from GitHub.`);
		expect(text).toContain("Reserve again");
		expect(text).not.toContain("Repeat this call");
	});

	it("a delete left unanswered after the reserve: at the open, reserve again", async () => {
		const text = await atOpen(
			{ ...halted(halt("batch-refused")), phase: "moved-out", newId: null, create: { attempted: null, confirmed: null } },
			{ halts: ["batch-refused"] },
			{ delete: { attempted: AT, confirmed: null } },
			{ identity: there(11) }
		);
		expect(text).toContain(`The delete of ${REPO} got no answer from GitHub.`);
		expect(text).toContain("Reserve again");
		expect(text).not.toContain("Repeat this call");
	});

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

	it("a start over with another repo at the name", () =>
		refused(
			{ movedOut: {} },
			{ lost: true },
			`${REPO} is taken by a repo that isn't this scrub's (id 99). Someone has to remove or rename it. Nothing was reserved.`,
			{ identity: there(99) }
		));

	it("a repo the owner's list still shows is there, not unread", async () => {
		const h = settling({ movedOut: {} }, { identity: gone, ownerRepoList: vi.fn(async () => [{ id: 42, fullName: REPO }]) });
		const text = await h.reserve({ lost: true }).then(
			() => "",
			(err: unknown) => String(err)
		);
		expect(text).toMatch(/the recreated repo \(id 42\) is still in the owner's repo list[\s\S]*Nothing was reserved\./);
		expect(text).not.toContain("could not be read");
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
		["a first open", { halts: ["foreign"] }, { continuation: false }, "comes only with a continuation"],
		["nothing named", { halts: [] }, {}, 'is empty: name the halts, or give "lost" or "waive"'],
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

	it("a repo_create that halts names root's command and the settling", async () => {
		// The create and its description restore take two of the budget.
		const two = chain().sessions.map((s) => ({ ...s, declared: { ...s.declared, create: 2 }, remaining: { ...s.remaining, create: 2 } }));
		const h = restoreHarness(
			{
				...scrubFixture([
					chain({
						sessions: two,
						phase: "deleted",
						newId: null,
						movedOut: {},
						delete: { attempted: AT, confirmed: AT },
						create: { attempted: null, confirmed: null }
					})
				]),
				grants: []
			},
			{
				identity: gone,
				repoCreate: vi.fn(async () => ({ id: 42, fullName: REPO })),
				repoFacts: vi.fn(async () => ({
					id: 42,
					fullName: REPO,
					private: true,
					createdAt: AT,
					hasDiscussions: false,
					description: null
				}))
			}
		);
		const text = await h.call({ action: "repo_create" }).then(
			() => "",
			(err: unknown) => String(err)
		);
		expect(text).toContain("(create-unproven). Remove or rename the repo at the name first.");
		expect(text).toContain(`Or reserve a further session with settle: { halts: ["squat"] }. ${WAY}`);
	});

	it("a draw that halts a chain names the settling", async () => {
		const h = settling(
			{ phase: "moved-out", newId: null, delete: { attempted: null, confirmed: null }, create: { attempted: null, confirmed: null } },
			{ identity: there(11), allIssues: vi.fn(async () => ({ count: 3, lowest: undefined })) }
		);
		h.store.write({
			...h.state(),
			grants: [
				{
					grantId: "grant-1",
					step: "delete",
					scrubId: "scrub-1",
					session: "sess-1",
					connectionId: caller.connection ?? "",
					tokenHash: hashToken("tok-1"),
					createdAt: AT,
					expiresAt: iso(T0 + 86_400_000),
					agent: caller.user,
					items: [
						{
							id: 11,
							name: REPO,
							status: "ready",
							destructionSet: await h.github.destructionSet(REPO, 11),
							issueCount: 0,
							npmProvenance: false
						}
					]
				}
			]
		});
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1" })
		).rejects.toThrow(
			`halted batch-refused; the rest of the batch carries on. Or reserve a further session with settle: { halts: ["batch-refused"] }. ${WAY}`
		);
	});

	it("a privacy read that finds no recreated repo names the way on, and one for the original doesn't", async () => {
		const read = async () => undefined;
		await expect(repoPrivacy(chain(), read)).resolves.toEqual({ unread: `there is no repo at ${REPO}`, way: LOST });
		await expect(repoPrivacy(chain(), read, "original")).resolves.toEqual({ unread: `there is no repo at ${REPO}` });
	});
});
