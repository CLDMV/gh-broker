/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-stops.test.vitest.mts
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
 * What stops a scrub before the delete (#385): an archived repo, a SHA-256 repo and release tags
 * that GitHub never lets be used again. An answer that can't be read stops it too.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import { readDestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { chainFixture, cleanHarnessDirs, grantFixture, harness, READ_SET } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

type Mock = ReturnType<typeof vi.fn>;
type Harness = ReturnType<typeof harness>;
type Reserved = { summary: string[] };

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const CONSUME = { otp: "123456", ...ARGS };
const BUDGETS = { transfersOut: 1 };
const REPO = { owner: "example-org", repo: "repo" };
const OPEN = { action: "reserve", kind: "open", ...REPO, scrubId: "scrub-1", budgets: BUDGETS, ...ARGS };
const FURTHER = { ...OPEN, continuation: true };
const DELETE = { action: "reserve", kind: "delete", ...REPO, ...ARGS };
const batch = (step: "open" | "delete", item: Record<string, unknown> = {}): Record<string, unknown> => ({
	action: "reserve",
	kind: "batch",
	step,
	scrubId: "scrub-1",
	items: [{ ...REPO, ...(step === "open" ? { budgets: BUDGETS } : {}), ...item }],
	...ARGS
});
const ACCEPT = { accept: ["release.tags"] };
const DRAW = { action: "batch_draw", grantId: "grant-1", ...REPO, ...ARGS };
/** A set whose stops are missing, with what the read says was wrong. */
const unread = () => READ_SET({ stops: undefined, gap: "THE-GAP" });
/** A set as a version that didn't look at the stops saved it. */
const oldSet = (): Record<string, unknown> => {
	const { stops: _none, ...old } = READ_SET() as Record<string, unknown>;
	return old;
};

const stops = (over: Record<string, unknown> = {}) => ({ archived: false, format: "sha1", immutable: [] as string[], ...over });
const tagged = (...immutable: string[]) => READ_SET({ stops: stops({ immutable }) });
const reads = (h: Harness, set: unknown): void => {
	(h.github.destructionSet as Mock).mockResolvedValue(set);
};
const lost = (tags: string): string =>
	`Tags ${tags} can never be used again under this repo name. Whoever installs one of them can't any more.`;
const text = async (h: Harness, args: Record<string, unknown>): Promise<string> => ((await h.call(args)) as Reserved).summary.join("\n");
const refused = async (h: Harness, args: Record<string, unknown>, said: string): Promise<void> => {
	await expect(h.call(args)).rejects.toThrow(said);
	expect(h.readState().reservation).toBeNull();
};

describe("a first open refuses a repo it can't bring back", () => {
	it.each([
		["archived", { archived: true }, "example-org/repo is archived, so its issues can't be moved. Unarchive it first."],
		["SHA-256", { format: "sha256" }, "example-org/repo uses SHA-256. Scrub can only recreate a SHA-1 repo"]
	])("%s, alone and in a batch", async (_what, over, said) => {
		for (const args of [OPEN, batch("open")]) {
			const h = harness({ chains: [] });
			reads(h, READ_SET({ stops: stops(over) }));
			await refused(h, args, said);
		}
	});

	it("immutable releases, listing the tags and naming the argument, alone and in a batch", async () => {
		for (const args of [OPEN, batch("open")]) {
			const h = harness({ chains: [] });
			reads(h, tagged("v1.0.0", "v1.1.0"));
			await refused(h, args, `${lost("v1.0.0, v1.1.0")} To go on, reserve with accept: ["release.tags"]`);
		}
	});

	it("not when the call accepts the tags, and the approval text lists them", async () => {
		for (const args of [{ ...OPEN, ...ACCEPT }, batch("open", ACCEPT)]) {
			const h = harness({ chains: [] });
			reads(h, tagged("v1.0.0", "v1.1.0"));
			expect(await text(h, args)).toContain(lost("v1.0.0, v1.1.0"));
		}
	});

	it("the accepted tags stay with the chain the session opens", async () => {
		const h = harness({ chains: [] });
		reads(h, tagged("v1.0.0"));
		await h.call({ ...OPEN, ...ACCEPT });
		await h.call({ action: "session_open", reservationId: h.readState().reservation!.id, ...CONSUME });
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.destructionSet).toMatchObject({ stops: stops({ immutable: ["v1.0.0"] }) });
	});

	it("the refusal names 20 tags and the count, the approval all of them", async () => {
		const tags = Array.from({ length: 25 }, (_, i) => `v${i + 1}.0.0`);
		const h = harness({ chains: [] });
		reads(h, tagged(...tags));
		await refused(h, OPEN, lost(`${tags.slice(0, 20).join(", ")} and 5 more (25 in all)`));
		expect(await text(h, { ...OPEN, ...ACCEPT })).toContain(lost(tags.join(", ")));
	});

	it('a batch refuses "accept" outside its items', async () => {
		await refused(
			harness({ chains: [] }),
			{ ...batch("open"), ...ACCEPT },
			'"accept" belongs on each item in "items". Nothing was reserved.'
		);
	});

	it("an accept name nobody knows is refused, in a batch with the item", async () => {
		const unknown = '"accept" is a list of names, and the only one is "release.tags". Nothing was reserved.';
		await refused(harness({ chains: [] }), { ...OPEN, accept: ["release.tag"] }, unknown);
		await refused(harness({ chains: [] }), batch("open", { accept: "release.tags" }), `items[0]: ${unknown}`);
	});
});

const opened = (...tags: string[]): Harness => harness({ chains: [chainFixture({ destructionSet: tagged(...tags) })] });

describe("a delete stops only for tags the chain's open didn't have", () => {
	it.each([
		["a delete", DELETE, { ...DELETE, ...ACCEPT }],
		["a batch delete", batch("delete"), batch("delete", ACCEPT)]
	])("%s: a new tag needs its own accept, and the approval lists every tag", async (_what, without, with_) => {
		const h = opened("v1.0.0");
		reads(h, tagged("v1.0.0", "v1.1.0"));
		await refused(h, without, `${lost("v1.1.0")} To go on`);
		expect(await text(h, with_)).toContain(lost("v1.0.0, v1.1.0"));
	});

	it.each([
		["a delete", DELETE],
		["a batch delete", batch("delete")]
	])("%s needs no accept for the open's tags, whatever else the repo is now", async (_what, args) => {
		const h = opened("v1.0.0");
		reads(h, READ_SET({ stops: stops({ archived: true, format: "sha256", immutable: ["v1.0.0"] }) }));
		expect(await text(h, args)).toContain(lost("v1.0.0"));
	});

	it("a chain opened by an older version has approved no tag", async () => {
		const h = harness({ chains: [chainFixture({ destructionSet: oldSet() })] });
		reads(h, tagged("v1.0.0"));
		await refused(h, DELETE, lost("v1.0.0"));
	});

	it("repo_delete is refused when a release turns immutable after the reserve", async () => {
		const h = opened("v1.0.0");
		reads(h, tagged("v1.0.0"));
		await h.call(DELETE);
		const reservationId = h.readState().reservation!.id;
		reads(h, tagged("v1.0.0", "v1.1.0"));
		await expect(h.call({ action: "repo_delete", reservationId, ...CONSUME })).rejects.toThrow("destruction set grew since the reserve");
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});

describe("a further session is never refused for stops", () => {
	it.each([
		["a new tag, archived and SHA-256", READ_SET({ stops: stops({ archived: true, format: "sha256", immutable: ["v1.1.0"] }) })],
		["stops that can't be read", unread()]
	])("%s", async (_what, now) => {
		const h = opened();
		reads(h, now);
		await h.call(FURTHER);
		await h.call({ action: "session_open", reservationId: h.readState().reservation!.id, ...CONSUME });
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.sessions).toHaveLength(2);
	});

	it("its text lists the tags, and the delete still wants them accepted", async () => {
		const h = opened();
		reads(h, tagged("v1.1.0"));
		expect(await text(h, FURTHER)).toContain(lost("v1.1.0"));
		await h.call({ action: "session_open", reservationId: h.readState().reservation!.id, ...CONSUME });
		h.store.write({ ...h.readState(), cooldownUntilMs: 0 }); // the pause after a code is over
		await refused(h, DELETE, lost("v1.1.0"));
	});

	it("its text says when the stops couldn't be read", async () => {
		const h = opened();
		reads(h, unread());
		expect(await text(h, FURTHER)).toContain("couldn't be read now; the delete checks again");
	});

	it("a release that turns immutable after its reserve doesn't end it", async () => {
		const h = opened();
		await h.call(FURTHER);
		reads(h, tagged("v1.1.0"));
		await h.call({ action: "session_open", reservationId: h.readState().reservation!.id, ...CONSUME });
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.sessions).toHaveLength(2);
	});
});

describe("a SHA-256 chain opened by an older version", () => {
	const old = (): Harness => harness({ chains: [chainFixture({ destructionSet: oldSet() })] });
	const sha256 = READ_SET({ stops: stops({ format: "sha256" }) });

	it.each([
		["alone", DELETE],
		["in a batch", batch("delete")]
	])("is not deleted, %s", async (_what, args) => {
		const h = old();
		reads(h, sha256);
		await refused(
			h,
			args,
			"example-org/repo uses SHA-256. Scrub can only recreate a SHA-1 repo, so its code could not be pushed back. Abort this chain."
		);
	});

	it("still gets the further session its abort needs", async () => {
		const h = old();
		reads(h, sha256);
		await h.call(FURTHER);
		expect(h.readState().reservation).not.toBeNull();
	});
});

describe("a use of a code with unreadable stops is a failed read, not growth", () => {
	it("repo_delete keeps the reservation", async () => {
		const h = opened();
		await h.call(DELETE);
		const reservationId = h.readState().reservation!.id;
		reads(h, unread());
		await expect(h.call({ action: "repo_delete", reservationId, ...CONSUME })).rejects.toThrow(
			"the destruction set could not be read (THE-GAP). The reservation is still pending"
		);
		expect(h.readState().reservation).toMatchObject({ id: reservationId });
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	const item = { id: 11, name: "example-org/repo", status: "ready", destructionSet: READ_SET(), budgets: BUDGETS };

	it.each([
		["a delete draw", () => harness({ chains: [chainFixture()], grants: [grantFixture()] })],
		["an open draw", () => harness({ chains: [], grants: [grantFixture({ step: "open", items: [item] })] })]
	])("%s leaves the item ready and halts no chain", async (_what, make) => {
		const h = make();
		reads(h, unread());
		await expect(h.call(DRAW)).rejects.toThrow("the destruction set could not be read (THE-GAP). Nothing was drawn; the item stays ready");
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
		expect(h.readState().scrubs["scrub-1"]?.chains[0]?.halt ?? null).toBeNull();
	});
});

/** GitHub for the destruction read: nothing to lose, one release, with each answer replaceable. */
const octokit = (over: { repo?: Record<string, unknown>; release?: Record<string, unknown>; hash?: () => unknown }): any => {
	const routes: Record<string, () => unknown> = {
		"GET /repos/{owner}/{repo}": () => ({
			has_wiki: false,
			has_pages: false,
			has_projects: false,
			archived: false,
			private: true,
			owner: { type: "Organization" },
			...over.repo
		}),
		"GET /repos/{owner}/{repo}/forks": () => [],
		"GET /repos/{owner}/{repo}/actions/artifacts": () => ({ total_count: 0 }),
		"GET /repos/{owner}/{repo}/actions/secrets": () => ({ total_count: 0, secrets: [] }),
		"GET /repos/{owner}/{repo}/dependabot/secrets": () => ({ total_count: 0, secrets: [] }),
		"GET /repos/{owner}/{repo}/codespaces/secrets": () => ({ total_count: 0, secrets: [] }),
		"GET /repos/{owner}/{repo}/keys": () => [],
		"GET /repos/{owner}/{repo}/security-advisories": () => [],
		"GET /repos/{owner}/{repo}/releases": () => [{ id: 1, assets: [], tag_name: "v1.0.0", immutable: false, ...over.release }],
		"GET /repos/{owner}/{repo}/environments": () => ({ total_count: 0, environments: [] }),
		"GET /repos/{owner}/{repo}/hash-algorithm": over.hash ?? (() => ({ hash_algorithm: "sha1" })),
		"POST /graphql": () => ({
			data: { repository: { pullRequests: { totalCount: 0 }, discussions: { totalCount: 0 }, packages: { totalCount: 0, nodes: [] } } }
		})
	};
	return {
		request: vi.fn(async (route: string) => ({ data: routes[route]!(), status: 200, headers: {}, url: "" }))
	};
};

/** Lists that hold no package. */
const noPackages = async () => ({ known: true as const, items: [], looked: [] });

/** Make the harness's destruction read the real one. */
const realRead = (h: Harness, over: Parameters<typeof octokit>[0]): void => {
	(h.github.destructionSet as Mock).mockImplementation((_name: string, id: number) =>
		readDestructionSet(octokit(over), "example-org", "repo", id, { packages: noPackages })
	);
};

describe("what the destruction read says about the stops", () => {
	it("an immutable release is listed under its tag", async () => {
		const h = harness({ chains: [] });
		realRead(h, { release: { immutable: true } });
		await refused(h, OPEN, lost("v1.0.0"));
	});

	it.each([
		["no archived mark", { repo: { archived: undefined } }, "example-org/repo has no archived mark."],
		[
			"a release without the immutable mark",
			{ release: { immutable: undefined } },
			"Release v1.0.0 of example-org/repo has no immutable mark."
		],
		[
			"an immutable release without a tag",
			{ release: { immutable: true, tag_name: null } },
			"An immutable release of example-org/repo has no tag."
		],
		[
			"an unknown object format",
			{ hash: () => ({ hash_algorithm: "sha3" }) },
			"The object format of example-org/repo is not one scrub knows."
		],
		[
			"a failed format read",
			{
				hash: () => {
					throw Object.assign(new Error("bad gateway"), { status: 502, response: { status: 502 } });
				}
			},
			"The object format of example-org/repo could not be read (502)."
		],
		[
			"a format read that got no answer",
			{
				hash: () => {
					// The client reports a request it cut off as status 500, without a response.
					throw Object.assign(new Error("the format read got no answer within 20 ms — try again"), { status: 500 });
				}
			},
			"The object format of example-org/repo could not be read (the format read got no answer within 20 ms — try again)."
		]
	])("%s refuses and says so", async (_what, over, said) => {
		const h = harness({ chains: [] });
		realRead(h, over);
		await refused(h, OPEN, `${said} Nothing was reserved.`);
	});
});
