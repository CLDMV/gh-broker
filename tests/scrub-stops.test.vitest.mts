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
import { chainFixture, cleanHarnessDirs, harness, READ_SET } from "./scrub-batch-harness.mjs";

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

	it("an accept name nobody knows is refused, in a batch with the item", async () => {
		const unknown = '"accept" is a list of names, and the only one is "release.tags". Nothing was reserved.';
		await refused(harness({ chains: [] }), { ...OPEN, accept: ["release.tag"] }, unknown);
		await refused(harness({ chains: [] }), batch("open", { accept: "release.tags" }), `items[0]: ${unknown}`);
	});
});

describe("a chain under way stops only for tags its open didn't have", () => {
	const opened = (...tags: string[]): Harness => harness({ chains: [chainFixture({ destructionSet: tagged(...tags) })] });

	it.each([
		["a further session", FURTHER, { ...FURTHER, ...ACCEPT }],
		["a delete", DELETE, { ...DELETE, ...ACCEPT }],
		["a batch delete", batch("delete"), batch("delete", ACCEPT)]
	])("%s: a new tag needs its own accept, and the approval lists every tag", async (_what, without, with_) => {
		const h = opened("v1.0.0");
		reads(h, tagged("v1.0.0", "v1.1.0"));
		await refused(h, without, `${lost("v1.1.0")} To go on`);
		expect(await text(h, with_)).toContain(lost("v1.0.0, v1.1.0"));
	});

	it.each([
		["a further session", FURTHER],
		["a delete", DELETE],
		["a batch delete", batch("delete")]
	])("%s needs no accept for the open's tags, whatever else the repo is now", async (_what, args) => {
		const h = opened("v1.0.0");
		reads(h, READ_SET({ stops: stops({ archived: true, format: "sha256", immutable: ["v1.0.0"] }) }));
		expect(await text(h, args)).toContain(lost("v1.0.0"));
	});

	it("a chain opened by an older version has approved no tag", async () => {
		const { stops: _none, ...old } = READ_SET() as Record<string, unknown>;
		const h = harness({ chains: [chainFixture({ destructionSet: old })] });
		reads(h, tagged("v1.0.0"));
		await refused(h, DELETE, lost("v1.0.0"));
	});

	it.each([
		["a release turns immutable", tagged("v1.0.0", "v1.1.0")],
		["the stops can't be read", READ_SET({ stops: undefined })]
	])("repo_delete is refused when %s after the reserve", async (_what, later) => {
		const h = opened("v1.0.0");
		reads(h, tagged("v1.0.0"));
		await h.call(DELETE);
		const reservationId = h.readState().reservation!.id;
		reads(h, later);
		await expect(h.call({ action: "repo_delete", reservationId, ...CONSUME })).rejects.toThrow("destruction set grew since the reserve");
		expect(h.github.repoDelete).not.toHaveBeenCalled();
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

/** Make the harness's destruction read the real one. */
const realRead = (h: Harness, over: Parameters<typeof octokit>[0]): void => {
	(h.github.destructionSet as Mock).mockImplementation((_name: string, id: number) =>
		readDestructionSet(octokit(over), "example-org", "repo", id)
	);
};

describe("what the destruction read says about the stops", () => {
	it("an immutable release is listed under its tag", async () => {
		const h = harness({ chains: [] });
		realRead(h, { release: { immutable: true } });
		await refused(h, OPEN, lost("v1.0.0"));
	});

	it.each([
		["no archived mark", { repo: { archived: undefined } }],
		["a release without the immutable mark", { release: { immutable: undefined } }],
		["an immutable release without a tag", { release: { immutable: true, tag_name: null } }],
		["an unknown object format", { hash: () => ({ hash_algorithm: "sha3" }) }],
		[
			"a failed format read",
			{
				hash: () => {
					throw Object.assign(new Error("bad gateway"), { status: 502 });
				}
			}
		]
	])("%s refuses", async (_what, over) => {
		const h = harness({ chains: [] });
		realRead(h, over);
		await refused(h, OPEN, "could not all be read. Reserve again. Nothing was reserved.");
	});
});
