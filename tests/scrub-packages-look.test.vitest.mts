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
import { parseScrubConfig } from "../src/core/config.ts";
import { parseGhcrConfig } from "../src/core/verbs/ghcr/config.ts";
import { scrubGithub } from "../src/scrub/github.ts";
import * as destruction from "../src/core/verbs/scrub/destruction.ts";
import { chainFixture, cleanHarnessDirs, harness, iso, READ_SET, T0 } from "./scrub-batch-harness.mjs";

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
		// Unlike the others, a delete's reserve finds its scrub by the repo.
		await h.call({ action: "reserve", session: "sess-1", scrubToken: "tok-1", kind: "delete", owner: "example-org", repo: "repo" });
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
		const budgets = { transfersOut: 10 };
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

	it("an approve reads each owner's lists once for all its repos, and no file", async () => {
		const h = harness({ chains: [] });
		(h.github.identity as Mock).mockImplementation(async (fullName: string) => ({
			id: fullName === "example-org/repo" ? 11 : 12,
			fullName
		}));
		const budgets = { transfersOut: 10 };
		await h.call({
			...RESERVE,
			kind: "batch",
			step: "open",
			items: [
				{ owner: "example-org", repo: "repo", budgets },
				{ owner: "example-org", repo: "clean", budgets }
			]
		});
		const mock = h.github.destructionSet as Mock;
		const before = mock.mock.calls.length;
		await h.call({
			action: "batch_approve",
			reservationId: h.readState().reservation!.id,
			otp: "123456",
			session: "sess-1",
			scrubToken: "tok-1"
		});
		const [first, second] = mock.mock.calls.slice(before).map((call) => call[2] as { lists: unknown });
		expect(first).toMatchObject({ repos: 2, files: false, names: [] });
		expect(second?.lists).toBe(first?.lists);
	});

	it("an agent's name found at the open stays the agent's", () => {
		const found = linked([pkg(1, { type: "maven", name: "com.example.lib" })], [agents]);
		expect((destruction as any).recordedNames?.(found)).toEqual([agents]);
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
		const { destructionGrown, withoutPackages } = reservations;
		expect(destructionGrown(withoutPackages(set([pkg(1)])), withoutPackages(set([pkg(1), pkg(2)])))).toBe(false);
		expect(destructionGrown(set([pkg(1)]), READ_SET({ packages: 2 }) as never)).toBe(true);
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

const NOT_RULED_OUT =
	"Not ruled out: an image that GitHub's list leaves out and whose name wasn't looked up, or that is published after this approval; packages of another account.";
const SIX = "Looked in GitHub's lists of all six types";
const look = (type: string, name: string, over: Record<string, unknown> = {}) => ({
	type,
	name,
	from: { by: "broker", source: "repo" },
	...over
});
const summary = (value: unknown): string => reservations.destructionSummary(READ_SET({ packages: 0, linked: value }) as never);

describe("the packages in an approval (#390)", () => {
	it("says every part, in order, and gives no count beside them", () => {
		const text = summary({
			packages: [
				pkg(1, { type: "container", name: "example-image" }),
				pkg(2, { name: "example-lib", versions: 3, visibility: "public" }),
				pkg(3, { type: "maven", name: "com.example.lib", versions: 1 })
			],
			looked: [
				look("container", "example-repo"),
				look("container", "example-worker", { from: { by: "broker", source: "file", file: "deploy.yml", line: 12 }, link: "elsewhere" }),
				look("npm", "example-old", { from: { by: "agent", source: "history" } }),
				look("npm", "example-lib", { from: { by: "agent", source: "logs" } })
			],
			gaps: ["14 of 38 files weren't read"]
		});
		expect(text).toContain(
			[
				"Packages not read completely: 14 of 38 files weren't read.",
				"Packages found: container example-image (private), may be deleted with the repo, plan to push it again; npm example-lib (3 versions, public, named by the agent), stays, loses its link to the repo; maven com.example.lib (1 version, private), may be deleted with the repo, plan to publish it again.",
				NOT_RULED_OUT,
				`${SIX}, and by name for example-repo, example-worker (deploy.yml line 12; exists, not linked to this repo).`,
				"Named by the agent and not found: example-old (history)."
			].join(" ")
		);
		expect(text).not.toMatch(/\d packages/);
	});

	it("says none were found, and only where it could look when something wasn't read", () => {
		expect(summary({ packages: [], looked: [] })).toContain(`No packages found. ${NOT_RULED_OUT} ${SIX}.`);
		const gapped = summary({ packages: [], looked: [], gaps: ["a name of the broker's own that can't be looked up (npm)"] });
		expect(gapped).toContain("None found where it could look.");
		expect(gapped).not.toContain("No packages found");
	});

	it("keeps a name with a line break on its line", () => {
		expect(summary({ packages: [pkg(1, { name: "a\nb" })], looked: [] })).not.toContain("\n");
	});

	it("keeps today's text for a set without the list", () => {
		expect(reservations.destructionSummary(READ_SET({ packages: 2 }) as never)).toContain("2 packages");
	});

	it("says the six types and what isn't ruled out once below a batch's list", async () => {
		const h = harness({ chains: [] });
		(h.github.destructionSet as Mock).mockResolvedValue(READ_SET({ packages: 1, linked: linked([pkg(1)], [look("container", "repo")]) }));
		const result = JSON.stringify(
			await h.call({
				...RESERVE,
				kind: "batch",
				step: "open",
				items: [{ owner: "example-org", repo: "repo", budgets: { transfersOut: 10 } }]
			})
		);
		expect(result).toContain("Packages found: npm pkg-1 (private)");
		expect(result).toContain("Looked up by name: repo.");
		expect(result.split(SIX)).toHaveLength(2);
		expect(result.split("Not ruled out:")).toHaveLength(2);
	});

	it("refuses a batch with more packages text than can be read, and passes the limit itself", async () => {
		const set = (length: number) => READ_SET({ packages: 1, linked: linked([pkg(1, { name: "A".repeat(length) })]) });
		const textLength = (length: number): number => (reservations as any).packagesText(set(length).linked, { batch: true }).length;
		const limit = 300 + 40_000 - textLength(300);
		const reserve = async (length: number) => {
			const h = harness({ chains: [] });
			(h.github.destructionSet as Mock).mockResolvedValue(set(length));
			const call = h.call({
				...RESERVE,
				kind: "batch",
				step: "open",
				items: [{ owner: "example-org", repo: "repo", budgets: { transfersOut: 10 } }]
			});
			return { h, call };
		};
		const over = await reserve(limit + 1);
		await expect(over.call).rejects.toThrow(
			"The approval would need 40,001 characters, and 40,000 is the most that stays readable. Nothing was reserved. Split the batch."
		);
		expect(over.h.readState().reservation).toBeNull();
		const at = await reserve(limit);
		await at.call;
		expect(at.h.readState().reservation).not.toBeNull();
	});
});

describe("a further session and unknown packages (#390)", () => {
	const unread = READ_SET({ packages: null, unread: { packages: "got no answer listing" } });
	const reserveOpen = { ...RESERVE, kind: "open", continuation: true, budgets: { transfersOut: 10 }, owner: "example-org", repo: "repo" };

	it("leaves the packages out of the unknowns only when asked", () => {
		const text = (reservations as any).unknownDestructionText;
		expect(text(unread)).toContain("packages is unknown");
		expect(text(reservations.withoutPackages(unread as never))).toBeNull();
		expect(text(reservations.withoutPackages(READ_SET({ releases: null, packages: null }) as never))).toContain("releases is unknown");
	});

	it("is reserved after the confirmed delete", async () => {
		const h = harness({
			chains: [
				chainFixture({
					phase: "created",
					newId: 99,
					delete: { attempted: iso(T0), confirmed: iso(T0) },
					create: { attempted: iso(T0), confirmed: iso(T0) },
					sessions: []
				})
			]
		});
		(h.github.identity as Mock).mockResolvedValue({ id: 99, fullName: "example-org/repo" });
		(h.github.destructionSet as Mock).mockResolvedValue(unread);
		await expect(h.call(reserveOpen)).resolves.toBeDefined();
		expect(h.readState().reservation).not.toBeNull();
	});

	it("is refused before the delete", async () => {
		const h = harness({ chains: [chainFixture({ sessions: [] })] });
		(h.github.destructionSet as Mock).mockResolvedValue(unread);
		await expect(h.call(reserveOpen)).rejects.toThrow(/packages is unknown/);
	});
});

describe("unknown keys of the scrub block (#390)", () => {
	const block = {
		agents: ["repo"],
		credential: "cred:scrub-pat",
		otpSeed: "cred:scrub-seed",
		holdingRepo: "example-org/scrub-holding",
		protectedRepos: ["example-org/scrub-holding"]
	};

	it("are refused and named", () => {
		expect(() => parseScrubConfig({ ...block, package: {}, maxOp: 1 })).toThrow(
			/^config\.scrub: unknown key\(s\) package, maxOp — expected agents, /
		);
	});

	it("are none of the known ones", () => {
		const all = { ...block, packages: { credential: "cred:p" }, pacingSeconds: 2, batchMaxRepos: 2, dispatch: [] };
		expect(() => parseScrubConfig(all)).not.toThrow();
	});

	it("read as before in the ghcr block", () => {
		expect(() => parseGhcrConfig({ extra: 1 })).toThrow(/^config\.ghcr: unknown key\(s\) extra — expected /);
	});
});
