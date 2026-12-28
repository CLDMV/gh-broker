/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-abort-public.test.vitest.mts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * GitHub transfers no issue from a private repo to a public one: `abort` and `issue_transfer_back` refuse a public
 * repo before anything is spent, and the approval of an open says when the original is public (#424, #427).
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
import * as walk from "./helpers/scrub-advance-harness.mts";
import { harness as batchHarness, cleanHarnessDirs } from "./scrub-batch-harness.mts";

afterAll(() => {
	cleanRestoreDirs();
	cleanHarnessDirs();
});

const REPO = "example-org/repo";
const OTHER = "example-org/other";
const PUBLIC =
	" This repo is public. When its session opens, the broker makes it private, before any issue moves. Its stars and watchers are gone for good then, its public forks are cut off from it and stay public, and its website goes offline. If the website has a domain of its own, remove the domain's DNS entry first, or somebody else can claim it. If somebody makes it public during the scrub, the broker makes it private again. It becomes public again only with an approval of its own.";
const PRIVATE = " If somebody makes it public during the scrub, the broker makes it private again.";
const REFUSED = "GitHub doesn't transfer issues from a private repo to a public one. Nothing was moved back and nothing was spent.";

const NOTHING = {
	forks: 0,
	pullRequests: 0,
	discussions: 0,
	wiki: false,
	projects: 0,
	releases: 0,
	releaseAssets: 0,
	packages: 0,
	pages: false,
	actionsArtifacts: 0,
	securityAdvisories: 0,
	secrets: { repo: 0, environment: 0, dependabot: 0, codespaces: 0 },
	deployKeys: 0,
	stars: 0,
	watchers: 0
};

type Live = { id: number; fullName: string; private?: boolean; fork?: boolean };

/** What an opening's reserve reads of a public repo. */
const openingReads = () => ({
	readProtection: vi.fn(async () => ({ value: [] })),
	mayChangeVisibility: vi.fn(async () => true)
});

const movedOut = (count: number): ChainRecord["movedOut"] =>
	Object.fromEntries(
		Array.from({ length: count }, (_, i) => [`node-${i + 1}`, { originalNumber: i + 1, resolution: "in-holding" as const }])
	);

const unsent = { attempted: null, confirmed: null };

/** The shared fixture, with no batch approval yet. */
const fixture = (of: ChainRecord): ScrubState => ({ ...scrubFixture([of]), grants: [] });

/** A chain before its delete, and what GitHub says the repo is. */
function setup(over: Partial<ChainRecord>, live: Partial<Live> = { private: false }) {
	const identity = vi.fn(async (): Promise<Live> => ({ id: 11, fullName: REPO, ...live }));
	const transferNode = vi.fn(async (_nodeId: string, fullName: string) => ({ number: 9, fullName }));
	const issueNodeById = vi.fn(async (nodeId: string) => ({ nodeId, number: 31, repoDatabaseId: 11 }));
	const h = restoreHarness(fixture(chain({ phase: "moved-out", newId: null, create: unsent, delete: unsent, ...over })), {
		identity,
		transferNode,
		issueNodeById,
		...openingReads(),
		destructionSet: vi.fn(async () => NOTHING)
	} as never);
	Object.assign(h.service, { repoIds: () => ({ holdingId: 22, protectedIds: new Set<number>() }) });
	const abort = () => h.call(actionArgs({ action: "abort" }));
	const stored = () => h.readState().scrubs["scrub-1"]!.chains[0]!;
	return { h, abort, stored, identity, transferNode };
}

/** The refusal's text; empty when the call didn't refuse. */
const refusal = (call: Promise<unknown>): Promise<string> =>
	call.then(
		() => "",
		(err: unknown) => (err as Error).message
	);

describe("abort on a public original", () => {
	it("refuses with the steps before anything is spent, and goes on once the repo is private", async () => {
		const live: Partial<Live> = { private: false };
		const t = setup({ movedOut: movedOut(2) }, live);
		t.identity.mockImplementation(async () => ({ id: 11, fullName: REPO, ...live }));
		const before = t.stored();
		const text = await refusal(t.abort());
		expect(text).toContain(
			`${REPO} is public, and ${REFUSED} The 2 issues are safe in the holding repo.\nTo bring them back:\n1. Make the repo private`
		);
		expect(text).toContain("2. Run abort again until no issue is left.");
		expect(t.transferNode).not.toHaveBeenCalled();
		expect(t.stored()).toEqual(before);
		live.private = true;
		await expect(t.abort()).resolves.toMatchObject({ returned: 1 });
		await expect(t.abort()).resolves.toMatchObject({ returned: 2, phase: "aborted" });
	});

	it("names root's retire for a fork, with the count", async () => {
		const t = setup({ movedOut: movedOut(1) }, { private: false, fork: true });
		const text = await refusal(t.abort());
		expect(text).toContain("The issue is safe in the holding repo.\nIt is a fork, and GitHub doesn't let a fork be made private.");
		expect(text).toMatch(/sudo gh-broker scrub retire \S*example-org\/repo\S* --strand 1\. /);
		expect(t.transferNode).not.toHaveBeenCalled();
	});

	it("says to read again when GitHub's answer doesn't say whether it is private", async () => {
		const t = setup({ movedOut: movedOut(1) }, {});
		const text = await refusal(t.abort());
		expect(text).toContain(
			`Can't tell whether ${REPO} is private (GitHub's answer doesn't say). Nothing was moved back and nothing was spent. Read it again: run abort again.`
		);
		expect(t.transferNode).not.toHaveBeenCalled();
	});

	it("names the error when the read fails", async () => {
		const t = setup({ movedOut: movedOut(1) });
		t.identity.mockRejectedValue(new Error("read down"));
		const text = await refusal(t.abort());
		expect(text).toContain(`Can't tell whether ${REPO} is private (read down).`);
		expect(t.transferNode).not.toHaveBeenCalled();
	});

	it("ends the chain when nothing is in the holding repo", async () => {
		const t = setup({ phase: "snapshotted", movedOut: {} });
		await expect(t.abort()).resolves.toMatchObject({ phase: "aborted" });
	});

	it("records an issue that is back already", async () => {
		const t = setup({ movedOut: movedOut(1), retry: ["node-1"] } as Partial<ChainRecord>);
		await expect(t.abort()).resolves.toMatchObject({ returned: 1, phase: "aborted" });
		expect(t.transferNode).not.toHaveBeenCalled();
	});
});

describe("issue_transfer_back to a public recreated repo", () => {
	const recreated = () =>
		walk.harness(
			walk.scrubFixture([walk.chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" as const } } })])
		);

	it.each<[string, Partial<Live>, string]>([
		["public", { private: false }, `${REPO} is public, and ${REFUSED} Make the repo private again`],
		["not said to be either", {}, `Can't tell whether ${REPO} is private (GitHub's answer doesn't say).`]
	])("is refused before the claim when the repo is %s", async (_name, live, message) => {
		const h = recreated();
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42, fullName: REPO, ...live });
		const before = h.readState().scrubs["scrub-1"]!.chains[0]!;
		const text = await refusal(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 })));
		expect(text).toContain(message);
		expect(text).toContain("run issue_transfer_back again");
		expect(h.github.transferNode).not.toHaveBeenCalled();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]).toEqual(before);
	});
});

describe("the approval of an open", () => {
	const answer = (h: ReturnType<typeof batchHarness>, repos: Record<string, Partial<Live> & { id: number }>): void => {
		Object.assign(h.github, openingReads());
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async (name: string) =>
			repos[name] ? { fullName: name, ...repos[name] } : undefined
		);
	};
	const common = { action: "reserve", scrubId: "scrub-1", session: "sess-1", scrubToken: "tok-1" };

	it.each<[string, Partial<Live>, string]>([
		["a public repo", { private: false }, PUBLIC],
		["a private repo", { private: true }, PRIVATE]
	])("says what abort can do for %s", async (_name, live, note) => {
		const h = batchHarness({ chains: [] });
		answer(h, { [REPO]: { id: 11, ...live } });
		const out = (await h.call({ ...common, kind: "open", owner: "example-org", repo: "repo", budgets: { transfersOut: 10 } })) as {
			summary: string[];
		};
		expect(out.summary[1]!.endsWith(`Abort renumbers returned issues.${note}`)).toBe(true);
	});

	it("says it on each public repo's line of a batch", async () => {
		const h = batchHarness({ chains: [] });
		answer(h, { [REPO]: { id: 11, private: false }, [OTHER]: { id: 12, private: true } });
		const out = (await h.call({
			...common,
			kind: "batch",
			step: "open",
			items: [
				{ owner: "example-org", repo: "repo" },
				{ owner: "example-org", repo: "other" }
			]
		})) as { summary: string[] };
		const line = (name: string): string => out.summary.find((l) => l.includes(`${name} (id `))!;
		expect(line(REPO).endsWith(PUBLIC)).toBe(true);
		expect(line(OTHER)).not.toContain("This repo is public");
	});

	it.each<[string, Partial<ChainRecord>, string]>([
		["nothing moved", { phase: "snapshotted", movedOut: {} }, "abort brings issues back under new numbers."],
		["partly moved", { phase: "snapshotted", movedOut: movedOut(2) }, "Abort would bring them back under new numbers."],
		["moved out", { phase: "moved-out", movedOut: movedOut(2) }, "Abort would bring them back under new numbers."]
	])("of a further session says it too: %s", async (_name, over, after) => {
		const t = setup(over);
		const out = (await t.h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			scrubId: "scrub-1",
			session: "sess-1",
			budgets: { transfersOut: 10, abortTransfers: 10 },
			continuation: true
		})) as { summary: string[] };
		expect(out.summary[1]).toContain(`${after}${PUBLIC}`);
	});
});

describe("when a further session's text says the repo is public", () => {
	const summary = async (t: ReturnType<typeof setup>): Promise<string[]> =>
		(
			(await t.h.call({
				action: "reserve",
				kind: "open",
				owner: "example-org",
				repo: "repo",
				scrubId: "scrub-1",
				session: "sess-1",
				budgets: { abortTransfers: 10 },
				continuation: true
			})) as { summary: string[] }
		).summary;

	it("says it beside a batch approval that covers the delete", async () => {
		const t = setup({ movedOut: movedOut(2) });
		const state = t.h.readState();
		state.grants = [
			{
				grantId: "g1",
				step: "delete",
				scrubId: "scrub-1",
				session: "sess-1",
				connectionId: "c9",
				tokenHash: state.scrubs["scrub-1"]!.tokenHash,
				createdAt: iso(T0),
				expiresAt: iso(T0 + 3_600_000),
				agent: "repo",
				items: [{ id: 11, name: REPO, status: "ready", destructionSet: NOTHING }]
			} as never
		];
		t.h.store.write(state);
		const line = (await summary(t))[1]!;
		expect(line).toContain("with no further code");
		expect(line.endsWith(PUBLIC)).toBe(true);
	});

	it("says it after a delete that got no answer", async () => {
		const t = setup({ movedOut: movedOut(2), delete: { attempted: iso(T0), confirmed: null } });
		const line = (await summary(t))[1]!;
		expect(line).toContain("delete was sent and is not confirmed");
		expect(line.endsWith(PUBLIC)).toBe(true);
	});
});

describe("a repo made public after the check, at the last read before the transfer", () => {
	const LAST = `doesn't read as private, and GitHub doesn't transfer issues from a private repo to a public one) — nothing was written`;
	const wayOut = (action: string, then: Partial<Live>): string =>
		then.private === false
			? `and the op is refunded. Make the repo private again, at the bottom of https://github.com/${REPO}/settings, then run ${action} again. You can make it public once every issue is back.`
			: `and the op is refunded. Read it again: run ${action} again.`;

	it.each<[string, Partial<Live>, Partial<ChainRecord>]>([
		["public, the issue read in holding", { private: false }, { retry: ["node-1"] }],
		["public, on a first try", { private: false }, {}],
		["not said to be either", {}, {}]
	])("abort refuses before the request and gives the budget back when it is %s", async (_name, then, over) => {
		const t = setup({ movedOut: movedOut(1), ...over });
		t.h.github.issueNodeById = vi.fn(async (nodeId: string) => ({ nodeId, number: 31, repoDatabaseId: 22 }));
		t.identity.mockResolvedValueOnce({ id: 11, fullName: REPO, private: true }).mockResolvedValueOnce({ id: 11, fullName: REPO, ...then });
		const before = t.stored();
		const text = await refusal(t.abort());
		expect(text).toContain(`the transfer back of #1 failed (${REPO} ${LAST}`);
		expect(text).toContain(wayOut("abort", then));
		expect(t.transferNode).not.toHaveBeenCalled();
		expect(t.stored()).toEqual(before);
	});

	it.each<[string, Partial<Live>]>([
		["public", { private: false }],
		["not said to be either", {}]
	])("issue_transfer_back does the same when it is %s", async (_name, then) => {
		const h = walk.harness(
			walk.scrubFixture([walk.chainFixture({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" as const } } })])
		);
		(h.github.identity as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce({ id: 42, fullName: REPO, private: true })
			.mockResolvedValueOnce({ id: 42, fullName: REPO, ...then });
		const before = h.readState().scrubs["scrub-1"]!.chains[0]!;
		const text = await refusal(h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 })));
		expect(text).toContain(`the transfer back of #1 failed (${REPO} ${LAST}`);
		expect(text).toContain(wayOut("issue_transfer_back", then));
		expect(h.github.transferNode).not.toHaveBeenCalled();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]).toEqual(before);
	});
});
