/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-continuation-texts.test.vitest.mts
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

/** The refusals and the batch reserve name the continuation session that is needed (#462). */

import { afterAll, describe, expect, it, vi } from "vitest";
import { T0, chainFixture, cleanHarnessDirs, harness, iso } from "./scrub-batch-harness.mts";
import { actionArgs, chain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => {
	cleanHarnessDirs();
	cleanRestoreDirs();
});

type Harness = ReturnType<typeof harness>;

const at = { owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" };

const singles = [
	{ kind: "delete", action: "repo_delete", read: "allIssues", done: "nothing was spent", over: {}, extra: {} },
	{ kind: "delete", action: "repo_delete", read: "maxIssueNumber", done: "the attempted write refuses", over: {}, extra: {} },
	{
		kind: "npm_ack",
		action: "npm_ack",
		read: "npmProvenance",
		done: "nothing was spent",
		over: { npmAck: null, npmProvenance: false },
		extra: { packages: ["pkg-a"] }
	}
] as const;

/** A single call with a reservation made, whose session is closed during the next `read`. */
const consume = async (row: (typeof singles)[number]) => {
	const h = harness({ chains: [chainFixture(row.over)] });
	if (row.kind === "npm_ack")
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: true, packages: ["pkg-a"] });
	const made = (await h.call({ action: "reserve", kind: row.kind, ...row.extra, ...at })) as { detail: { reservation: { id: string } } };
	const mock = h.github[row.read] as ReturnType<typeof vi.fn>;
	const real = mock.getMockImplementation() as () => Promise<unknown>;
	mock.mockImplementationOnce(async () => {
		await h.call({ action: "session_close", scrubToken: "tok-1" });
		return real();
	});
	return h.call({
		action: row.action,
		reservationId: made.detail.reservation.id,
		otp: "123456",
		session: "sess-1",
		scrubToken: "tok-1"
	});
};

const batch = (h: Harness, step: "delete" | "npm_ack") =>
	h.call({
		action: "reserve",
		kind: "batch",
		step,
		scrubId: "scrub-1",
		session: "sess-1",
		scrubToken: "tok-1",
		items: [{ owner: "example-org", repo: "repo", ...(step === "npm_ack" ? { packages: ["pkg-a"] } : {}) }]
	}) as Promise<{ detail: { note?: string } }>;

describe("a single call whose session ends while it runs", () => {
	it.each(singles)("$action at $read: says to open a continuation session first", async (row) => {
		await expect(consume(row)).rejects.toThrow(
			new RegExp(`closed or ran out while the call ran — ${row.done}; open a continuation session first, then reserve again`)
		);
	});
});

const NOTE = /^no live session at example-org\/repo\. After batch_approve, open a continuation session/;

describe("a batch reserve", () => {
	it.each(["delete", "npm_ack"] as const)("%s: names a chain whose last session was closed", async (step) => {
		const h = harness({ chains: [chainFixture(step === "npm_ack" ? { npmAck: null, npmProvenance: false } : {})] });
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue(
			step === "npm_ack" ? { provenance: true, packages: ["pkg-a"] } : { provenance: false, packages: [] }
		);
		await h.call({ action: "session_close", scrubToken: "tok-1" });
		const out = await batch(h, step);
		expect(out.detail).toMatchObject({ note: expect.stringMatching(NOTE) });
	});

	it("names a chain whose session ran out", async () => {
		const h = harness();
		h.clock.t = T0 + 5_000_000;
		const out = await batch(h, "delete");
		expect(out.detail).toMatchObject({ note: expect.stringMatching(NOTE) });
	});

	it("names every chain without a live session in a mixed list, and no other", async () => {
		const repos = ["repo", "clean", "other"];
		const base = chainFixture() as { sessions: Array<Record<string, unknown>> };
		const session = base.sessions[0]!;
		const sessions = [{ ...session, closedAt: iso(T0) }, { ...session, expiresAt: iso(T0 - 1) }, session];
		const h = harness({
			chains: repos.map((repo, i) => chainFixture({ oldId: 11 + i, oldName: `example-org/${repo}`, sessions: [sessions[i]] }))
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (fullName: string) => ({
			id: 11 + repos.indexOf(fullName.split("/")[1]!),
			fullName
		}));
		(h.github.ownerRepoList as ReturnType<typeof vi.fn>).mockResolvedValue(
			repos.map((repo, i) => ({ id: 11 + i, fullName: `example-org/${repo}` }))
		);
		const out = (await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: repos.map((repo) => ({ owner: "example-org", repo }))
		})) as { detail: { note?: string } };
		expect(out.detail).toMatchObject({
			note: expect.stringMatching(/^no live session at example-org\/repo, example-org\/clean\. After batch_approve/)
		});
	});

	it("says nothing while the session is live", async () => {
		const h = harness();
		const out = await batch(h, "delete");
		expect(out.detail.note).toBeUndefined();
	});
});

describe("a dispatch refused right before the write", () => {
	it("says that nothing was sent", async () => {
		const h = restoreHarness(scrubFixture([chain()]), {}, [
			{ repo: "<session>", workflow: "build.yml", phase: "walked", repoInput: null, inputs: {} }
		]);
		(h.github.defaultBranch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			const state = h.readState();
			const scrub = state.scrubs["scrub-1"]!;
			h.store.write({
				...state,
				scrubs: { ...state.scrubs, "scrub-1": { ...scrub, chains: scrub.chains.map((c) => ({ ...c, phase: "restored" as const })) } }
			});
			return "main";
		});
		await expect(h.call(actionArgs({ action: "dispatch", entry: "build.yml" }))).rejects.toThrow(
			/\(the chain is restored\)\. Nothing was sent to GitHub by this call\./
		);
		expect(h.github.dispatchWorkflow).not.toHaveBeenCalled();
	});
});
