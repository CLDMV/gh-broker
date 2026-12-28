/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-packages-look.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * What each reserve asks the packages reader for, which packages an approval doesn't cover,
 * and the read of the lists alone (#390).
 */

import { Octokit } from "@octokit/core";
import { afterAll, describe, expect, it, type Mock } from "vitest";
import * as reservations from "../src/scrub/reservations.ts";
import { scrubGithub } from "../src/scrub/github.ts";
import { chainFixture, cleanHarnessDirs, harness, READ_SET } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

const linked = (packages: Array<Record<string, unknown>>, looked: Array<Record<string, unknown>> = []) => ({ packages, looked });
const pkg = (id: number, over: Record<string, unknown> = {}) => ({ id, type: "npm", name: `pkg-${id}`, visibility: "private", ...over });
const set = (packages: Array<Record<string, unknown>>) => READ_SET({ packages: packages.length, linked: linked(packages) }) as never;

const agents = { type: "maven", name: "com.example.lib", from: { by: "agent", source: "history" } };
/** A chain whose open recorded one package from the lists and one name of the agent's. */
const openedChain = () =>
	chainFixture({
		destructionSet: READ_SET({
			packages: 1,
			linked: linked([pkg(1)], [{ type: "container", name: "repo", from: { by: "broker", source: "repo" } }, agents])
		})
	});
const RECORDED = [{ type: "npm", name: "pkg-1", from: { by: "broker", source: "open" } }, agents];
const RESERVE = { action: "reserve", scrubId: "scrub-1", session: "sess-1", scrubToken: "tok-1" };

const lookOf = (h: ReturnType<typeof harness>, call = 0): unknown => (h.github.destructionSet as Mock).mock.calls[call]?.[2];

describe("what a reserve asks the packages reader for (#390)", () => {
	it("a delete reserve looks up the names recorded at the open", async () => {
		const h = harness({ chains: [openedChain()] });
		await h.call({ ...RESERVE, kind: "delete", owner: "example-org", repo: "repo" });
		expect(lookOf(h)).toMatchObject({ repos: 1, files: true, names: RECORDED });
	});

	it("a batch delete reserve looks them up too", async () => {
		const h = harness({ chains: [openedChain()] });
		await h.call({ ...RESERVE, kind: "batch", step: "delete", items: [{ owner: "example-org", repo: "repo" }] });
		expect(lookOf(h)).toMatchObject({ repos: 1, files: true, names: RECORDED });
	});

	it("the repos of one batch share the lists, each with a look of its own", async () => {
		const h = harness({ chains: [] });
		(h.github.identity as Mock).mockImplementation(async (fullName: string) => ({
			id: fullName === "example-org/repo" ? 11 : 12,
			fullName
		}));
		const budgets = { "issue.write": 1 };
		await h.call({
			...RESERVE,
			kind: "batch",
			step: "open",
			items: [
				{ owner: "example-org", repo: "repo", budgets },
				{ owner: "example-org", repo: "clean", budgets }
			]
		});
		const first = lookOf(h) as { lists: unknown };
		const second = lookOf(h, 1) as { lists: unknown };
		expect(first).toMatchObject({ repos: 2, files: true, names: [] });
		expect(second.lists).toBeInstanceOf(Map);
		expect(second.lists).toBe(first.lists);
		expect(second).not.toBe(first);
	});
});

describe("the packages an approval doesn't cover (#390)", () => {
	const newPackages = (approved: unknown, now: unknown): unknown => (reservations as any).newPackages(approved, now);

	it("a new id is one, also under an old name and with the same count", () => {
		expect(newPackages(linked([pkg(1)]), linked([pkg(2, { name: "pkg-1" })]))).toEqual([pkg(2, { name: "pkg-1" })]);
		expect(reservations.destructionGrown(set([pkg(1)]), set([pkg(2)]))).toBe(true);
	});

	it("more versions are, with the count that was approved", () => {
		expect(newPackages(linked([pkg(1, { versions: 3 })]), linked([pkg(1, { versions: 4 })]))).toEqual([
			pkg(1, { versions: 4, approved: 3 })
		]);
	});

	it("a renamed package and one without a count on both sides are not", () => {
		expect(newPackages(linked([pkg(1, { versions: 3 })]), linked([pkg(1, { name: "other", versions: 3 })]))).toEqual([]);
		expect(newPackages(linked([pkg(1)]), linked([pkg(1, { versions: 4 })]))).toEqual([]);
	});

	it("an approval without the list covers none, and a read without it has none", () => {
		expect(newPackages(undefined, linked([pkg(1)]))).toEqual([pkg(1)]);
		expect(newPackages(linked([pkg(1)]), undefined)).toEqual([]);
	});

	it("the count and the list's own changes are judged by package alone", () => {
		const otherGrown = (before: unknown, after: unknown): unknown => (reservations as any).otherGrown(before, after);
		expect(otherGrown(set([pkg(1)]), set([pkg(1), pkg(2)]))).toBe(false);
		expect(otherGrown(set([pkg(1)]), READ_SET({ packages: 2 }))).toBe(true);
	});

	it("a refusal names each of them", () => {
		expect(
			(reservations as any).newPackagesText([
				pkg(1, { type: "container", name: "example-old" }),
				pkg(2, { name: "example-lib", versions: 4, approved: 3 })
			])
		).toBe("container package example-old isn't in the approval; npm package example-lib has 4 versions, the approval says 3");
	});
});

describe("the read of the lists alone (#390)", () => {
	const fetch = async (): Promise<Response> =>
		new Response(JSON.stringify({ id: 11, owner: { type: "Organization" } }), { headers: { "content-type": "application/json" } });
	const github = (read: (repo: unknown) => Promise<unknown>) =>
		scrubGithub(() => new Octokit({ request: { fetch } }), "example-org/holding", { packages: read as never }) as any;

	it("asks the reader for the lists and nothing else, and gives the linked packages", async () => {
		const asked: unknown[] = [];
		const gh = github(async (repo) => {
			asked.push(repo);
			return { known: true, items: [pkg(1)], looked: [] };
		});
		expect(await gh.linkedNow("example-org/repo", 11)).toEqual({ known: true, linked: linked([pkg(1)]) });
		expect(asked).toEqual([{ owner: "example-org", ownerType: "Organization", repoId: 11, names: [], last: true }]);
	});

	it("gives the reason when they can't be read", async () => {
		const gh = github(async () => ({ known: false, why: "got no answer" }));
		expect(await gh.linkedNow("example-org/repo", 11)).toEqual({ known: false, why: "got no answer" });
	});
});
