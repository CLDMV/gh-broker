/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-switches.test.vitest.mts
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

/** The settings GitHub shows to no program: asked in the chat, said in an opening's approval, kept with its code. */

import { afterAll, describe, expect, it, vi } from "vitest";
import { SCRUB_ACTIONS } from "../src/core/verbs/scrub/actions.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import type { ScrubState } from "../src/scrub/types.ts";
import { cleanHarnessDirs, harness, READ_SET } from "./scrub-batch-harness.mts";

afterAll(cleanHarnessDirs);

const HEADING = "SETTINGS GITHUB SHOWS TO NO PROGRAM. What you said; the broker can't check it.";
const CLOSING = "If something here is wrong, don't give the code. Tell the agent.";
const UNASKED = "You weren't asked about these. If one was changed, the change is lost:";
const WAITED =
	"The reservation stands. To add the answers, cancel it, ask, and reserve again; the slot is free when this reservation would have expired, and a short wait after that.";

const LINES: Record<string, string> = {
	closing:
		'Is "Auto-close issues with merged linked pull requests" switched off? A new repo has it on. https://github.com/example-org/repo/settings (General, Issues)',
	wiki: 'Can everybody edit the wiki ("Restrict editing to collaborators only" is off)? In a new repo only collaborators can (no wiki: no). https://github.com/example-org/repo/settings (Features)',
	lfs: 'Is "Include Git LFS objects in archives" on? A new repo has it off. https://github.com/example-org/repo/settings (Archives)',
	pushes:
		'Under "Pushes", is there a limit on how many branches and tags one push may change? A new repo has none. https://github.com/example-org/repo/settings (General, Pushes)',
	archive:
		'Is "Preserve this repository" switched off? A new public repo has it on. https://github.com/example-org/repo/settings (Features)',
	prebuilds:
		'Under "Codespaces", is a prebuild set up? A new repo has none. https://github.com/example-org/repo/settings (menu: Codespaces)',
	reviews:
		'Is "Limit to users explicitly granted read or higher access" on (under "Code review limits")? A new repo has it off (not there: no). https://github.com/example-org/repo/settings (menu: Moderation options, Code review limits)',
	reports:
		'Is "Reported content" set to anything other than "Prior contributors and collaborators"? A new repo has that one. https://github.com/example-org/repo/settings (menu: Moderation options, Reported content)',
	dependabot:
		'Under "Dependabot rules", does the repo have a rule of its own? A new repo has none. https://github.com/example-org/repo/settings (menu: Advanced Security, Dependabot rules)',
	submission:
		'Is "Automatic dependency submission" on? A new repo has it off. https://github.com/example-org/repo/settings (menu: Advanced Security, Dependency graph)',
	marketplace:
		'Is an action of this repo on the Marketplace (a release with "Publish this action to the GitHub Marketplace" ticked)? A new repo has nothing there. https://github.com/example-org/repo/releases (the pencil beside the release)'
};
const NAMES = Object.keys(LINES);

const question = (names: readonly string[] = NAMES, repo = "example-org/repo"): string =>
	[
		`Are any of these in use in ${repo}, or in another repo of ${repo.split("/")[0]}? GitHub shows them to no program, and the new repo won't have them. Nothing is changed by answering. "In use" means anything other than what a new repo has. For each, say no (in no repo of ${repo.split("/")[0]}), not here (not in this repo; you don't know about the others), not sure, or yes with the value in your words.`,
		...names.map((name) => `- ${name}: ${LINES[name]!.replaceAll("example-org/repo", repo)}`)
	].join("\n");

const LABELS: Record<string, string> = {
	closing: "Closing issues when a pull request merges",
	wiki: "Wiki editing for collaborators only",
	lfs: "LFS files in downloads",
	pushes: "Limit on refs per push",
	archive: "Archive Program",
	prebuilds: "Codespaces prebuilds",
	reviews: "Who may approve pull requests",
	reports: "Reported content",
	dependabot: "The repo's own Dependabot rules",
	submission: "Automatic dependency submission",
	marketplace: "Listing on the Marketplace"
};
const PLACES: Record<string, string> = Object.fromEntries(
	NAMES.map((name) => [name, LINES[name]!.slice(LINES[name]!.indexOf("https://"))])
);
const place = (name: string, repo = "example-org/repo"): string => `  ${LABELS[name]}: ${PLACES[name]!.replace("example-org/repo", repo)}`;
const labels = (names: readonly string[]): string => names.map((name) => LABELS[name]).join(", ");
/** The one line of a repo's settings nobody asked about. */
const unaskedLine = (names: readonly string[], repo = "example-org/repo"): string => {
	const pages = [...new Set(names.map((name) => (name === "marketplace" ? "releases" : "settings")))];
	return `${UNASKED} ${labels(names)} — ${pages.map((page) => `https://github.com/${repo}/${page}`).join(" ")}`;
};
const EVERY = "As in a new repo, in every repo of example-org, as you said on Dec 1, 2026:";
const NOTHING = { used: {}, here: [], unsure: [], unused: {} };

type World = ReturnType<typeof harness>;
interface Answer {
	summary: string[];
	detail: { ask?: string; items?: Array<Record<string, unknown>> };
}

/** A harness with no chain yet, two repos of one owner and one of another. */
function world(over: Record<string, unknown> = {}): World {
	const h = harness({ chains: [] });
	const repos: Record<string, Record<string, unknown>> = {
		"example-org/repo": { id: 11, ownerId: 5 },
		"example-org/clean": { id: 12, ownerId: 5 },
		"example-org/third": { id: 14, ownerId: 5 },
		"other-org/repo": { id: 13, ownerId: 6 }
	};
	vi.mocked(h.github.identity).mockImplementation(async (name: string) =>
		repos[name] ? ({ fullName: name, ...repos[name], ...over } as never) : undefined
	);
	vi.mocked(h.github.destructionSet).mockResolvedValue(READ_SET({ releases: 2 }) as never);
	return h;
}

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const reserve = async (h: World, switches?: unknown, more: Record<string, unknown> = {}): Promise<Answer> =>
	(await h.call({
		action: "reserve",
		kind: "open",
		owner: "example-org",
		repo: "repo",
		scrubId: "scrub-1",
		budgets: {},
		...ARGS,
		...(switches ? { switches } : {}),
		...more
	})) as Answer;
const open = (h: World) => h.callFull({ action: "session_open", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
const later = (h: World): void => {
	h.clock.t += 86_400_000;
};
const block = ({ summary }: Answer): string[] => summary.slice(summary.indexOf(HEADING), summary.indexOf(CLOSING) + 1);
const chainOf = (h: World, id = 11) => h.readState().scrubs["scrub-1"]!.chains.find((c) => c.oldId === id);
const owners = (h: World) => h.readState().switches;
/** The saved state changed by hand, as an older or a later broker would have left it. */
const rewrite = (h: World, change: (state: ScrubState) => void): void => {
	const state = h.readState();
	change(state);
	writeScrubFile(h.statePath, state, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
};

const ANSWERS = { used: { lfs: "release archives need them" }, unused: ["closing", "pushes"], unsure: ["reviews"] };
const REST = ["wiki", "archive", "prebuilds", "reports", "dependabot", "submission", "marketplace"];

describe("the question", () => {
	it("is what the answer of an unanswered reserve carries", async () => {
		const answer = await reserve(world());
		expect(answer.detail.ask).toBe(`The owner wasn't asked about 11 settings. ${WAITED}\n\n${question()}`);
	});

	it("stands in the help of the argument, with what to do before reserving first", () => {
		const decl = SCRUB_ACTIONS.find((a) => a.action === "reserve")!;
		const { switches } = (decl.schema as { properties: Record<string, { description: string }> }).properties;
		expect(switches!.description).toContain("Before you reserve an opening, send the owner the question below in the chat");
		expect(switches!.description).toContain("Don't answer for the owner and don't guess.");
		expect(switches!.description.endsWith(question(NAMES, "OWNER/REPO"))).toBe(true);
	});

	it("leaves out what a private repo doesn't have", async () => {
		const answer = await reserve(world({ private: true }));
		const names = NAMES.filter((name) => name !== "archive" && name !== "reports");
		expect(answer.detail.ask).toBe(`The owner wasn't asked about 9 settings. ${WAITED}\n\n${question(names)}`);
	});

	it("leaves out the Marketplace for a repo without a release", async () => {
		const h = world();
		vi.mocked(h.github.destructionSet).mockResolvedValue(READ_SET() as never);
		const answer = await reserve(h);
		const names = NAMES.filter((name) => name !== "marketplace");
		expect(answer.detail.ask).toBe(`The owner wasn't asked about 10 settings. ${WAITED}\n\n${question(names)}`);
	});

	it("leaves out reported content for a repo of a user account", async () => {
		const answer = await reserve(world({ ownerType: "User" }));
		const names = NAMES.filter((name) => name !== "reports");
		expect(answer.detail.ask).toBe(`The owner wasn't asked about 10 settings. ${WAITED}\n\n${question(names)}`);
	});
});

describe("the approval", () => {
	it("says all three lists and what nobody asked, and the code saves exactly that", async () => {
		const h = world();
		const answer = await reserve(h, ANSWERS);
		expect(block(answer)).toEqual([
			HEADING,
			`${EVERY} ${labels(["closing", "pushes"])}`,
			"Different from a new repo here, to be put back by hand at the end:",
			'  LFS files in downloads: "release archives need them"',
			`  ${PLACES.lfs}`,
			"Not sure. Look now, or this may be lost:",
			place("reviews"),
			unaskedLine(REST),
			CLOSING
		]);
		expect(answer.detail.ask).toBe(`The owner wasn't asked about 7 settings. ${WAITED}\n\n${question(REST)}`);
		expect(owners(h)).toBeUndefined();
		const opened = await open(h);
		const at = expect.any(String);
		expect(chainOf(h)!.switches).toEqual({
			used: { lfs: { value: "release archives need them" } },
			here: [],
			unsure: ["reviews"],
			unused: { closing: at, pushes: at }
		});
		expect(owners(h)).toEqual({ "5": { closing: { at, version: 1 }, pushes: { at, version: 1 } } });
		expect(JSON.stringify(opened.audit)).not.toContain("release archives");
	});

	it('says "not here" for this repo, and keeps nothing for the owner', async () => {
		const h = world();
		const answer = await reserve(h, { here: ["lfs", "wiki"] });
		expect(block(answer)).toContain(`As in a new repo, here: ${labels(["wiki", "lfs"])}`);
		await open(h);
		expect(chainOf(h)!.switches).toEqual({ ...NOTHING, here: ["lfs", "wiki"] });
		expect(owners(h)).toEqual({ "5": {} });
		later(h);
		expect((await reserve(h, undefined, { repo: "clean" })).detail.ask).toContain("- lfs: ");
	});

	it("shows an answer about a setting the repo wasn't asked about", async () => {
		const answer = await reserve(world({ private: true }), { used: { archive: "off" } });
		expect(block(answer)).toContain('  Archive Program: "off"');
		const outside = answer.summary.filter((line) => !block(answer).includes(line)).join("\n");
		expect(outside).not.toContain("Archive Program");
	});

	it("prints and saves an answer about what a private repo isn't asked", async () => {
		const h = world({ private: true });
		const answer = await reserve(h, { unused: ["archive"], unsure: ["reports"] });
		expect(block(answer)).toEqual([
			HEADING,
			`${EVERY} ${labels(["archive"])}`,
			"Not sure. Look now, or this may be lost:",
			place("reports"),
			unaskedLine(NAMES.filter((name) => name !== "archive" && name !== "reports")),
			CLOSING
		]);
		await open(h);
		const at = expect.any(String);
		expect(chainOf(h)!.switches).toEqual({ used: {}, here: [], unsure: ["reports"], unused: { archive: at } });
		expect(owners(h)).toEqual({ "5": { archive: { at, version: 1 } } });
	});

	it("leaves what is as in a new repo out of manual.md", async () => {
		const h = world();
		await reserve(h, { unused: ["closing"], here: ["lfs"] });
		await open(h);
		const manual = JSON.stringify(h.readState().manual);
		expect(manual).toContain(LABELS.wiki);
		expect(manual).not.toContain(LABELS.closing);
		expect(manual).not.toContain(LABELS.lfs);
	});

	it("names no asked setting a second time", async () => {
		const answer = await reserve(world(), { unused: NAMES });
		const outside = answer.summary.filter((line) => !block(answer).includes(line)).join("\n");
		for (const label of Object.values(LABELS)) expect(outside).not.toContain(label);
		expect(answer.detail.ask).toBeUndefined();
	});

	it("lists every setting as not asked where nothing was answered", async () => {
		const h = world();
		const answer = await reserve(h);
		expect(block(answer)).toEqual([HEADING, unaskedLine(NAMES), CLOSING]);
		await open(h);
		expect(chainOf(h)!.switches).toEqual(NOTHING);
	});

	it("an approval saved without the answers counts as not asked", async () => {
		const h = world();
		await reserve(h, { unused: NAMES });
		rewrite(h, (state) => {
			delete (state.reservation as { switches?: unknown }).switches;
		});
		await open(h);
		expect(chainOf(h)!.switches).toEqual(NOTHING);
		expect(owners(h)).toBeUndefined();
	});

	it("keeps the answers with the chain when the open fails after its code", async () => {
		const h = world();
		vi.mocked(h.github.readSnapshot).mockRejectedValue(new Error("no answer"));
		await reserve(h, ANSWERS);
		await expect(open(h)).rejects.toMatchObject({ message: expect.stringContaining("the snapshot read failed") });
		expect(chainOf(h)!.switches).toMatchObject({ used: { lfs: { value: "release archives need them" } }, unsure: ["reviews"] });
		expect(Object.keys(owners(h)!["5"]!)).toEqual(["closing", "pushes"]);
	});
});

describe("what the owner said before", () => {
	/** The first repo opened with "not in use" for lfs, and the slot free again. */
	async function once(): Promise<World> {
		const h = world();
		await reserve(h, { unused: ["lfs"] });
		await open(h);
		later(h);
		return h;
	}
	const before = `${EVERY} LFS files in downloads`;

	it("is not asked for the owner's next repo, and is printed with its day", async () => {
		const answer = await reserve(await once(), undefined, { repo: "clean" });
		expect(block(answer)).toContain(before);
		expect(answer.detail.ask).toBe(
			`The owner wasn't asked about 10 settings. ${WAITED}\n\n${question(
				NAMES.filter((name) => name !== "lfs"),
				"example-org/clean"
			)}`
		);
	});

	it("is ended by one repo that uses it", async () => {
		const h = await once();
		await reserve(h, { used: { lfs: "on there" } }, { repo: "clean" });
		await open(h);
		expect(owners(h)).toEqual({ "5": {} });
	});

	it("is ended by one repo that isn't sure", async () => {
		const h = await once();
		await reserve(h, { unsure: ["lfs"] }, { repo: "clean" });
		await open(h);
		expect(owners(h)).toEqual({ "5": {} });
	});

	it("does not stand for another owner", async () => {
		const answer = await reserve(await once(), undefined, { owner: "other-org" });
		expect(answer.detail.ask).toContain("- lfs: ");
		expect(block(answer).join("\n")).not.toContain("as you said on");
	});

	it("does not stand once the question's version differs", async () => {
		const h = await once();
		rewrite(h, (state) => {
			state.switches!["5"]!.lfs!.version = 2;
		});
		const answer = await reserve(h, undefined, { repo: "clean" });
		expect(block(answer)).toContain(unaskedLine(NAMES, "example-org/clean"));
		expect(block(answer)).not.toContain(before);
	});
});

describe("nothing is saved without the code", () => {
	it.each([
		["canceled", async (h: World) => h.call({ action: "cancel", reservationId: h.readState().reservation!.id, scrubToken: "tok-1" })],
		["expired", async (h: World) => (later(h), open(h).catch(() => undefined))],
		[
			"refused its code",
			async (h: World) => {
				h.gate.authorizeOnce.mockImplementation(() => {
					throw new Error("wrong code");
				});
				return open(h).catch(() => undefined);
			}
		]
	])("a reservation that is %s", async (_how, end) => {
		const h = world();
		await reserve(h, ANSWERS);
		await end(h);
		expect(owners(h)).toBeUndefined();
		expect(chainOf(h)).toBeUndefined();
	});
});

describe("what is refused", () => {
	const names = NAMES.join(", ");
	it.each([
		["an unknown name", { unused: ["nothing"] }, `"switches" takes these names only: ${names}.`],
		["a name in two lists", { unused: ["lfs"], unsure: ["lfs"] }, '"switches" names lfs twice.'],
		["an empty value", { used: { lfs: " " } }, "The value for lfs is empty."],
		["a long value", { used: { lfs: `private-words${"x".repeat(200)}` } }, "The value for lfs is longer than 200 characters."],
		[
			"a line break",
			{ used: { lfs: "private-words\nmore" } },
			"The value for lfs has a line break, a control character or an invisible character."
		],
		[
			"an invisible character",
			{ used: { lfs: "private-words\u200b" } },
			"The value for lfs has a line break, a control character or an invisible character."
		]
	])("%s", async (_what, switches, words) => {
		const h = world();
		const refused = await reserve(h, switches).then(
			() => undefined,
			(err: Error) => err
		);
		expect(refused?.message).toBe(`${words} Nothing was reserved.`);
		expect(JSON.stringify(refused)).not.toContain("private-words");
		expect(h.readState().reservation).toBeNull();
	});

	it("switches on a continuation", async () => {
		await expect(reserve(world(), ANSWERS, { continuation: true })).rejects.toMatchObject({
			message: 'a continuation doesn\'t take "switches": the chain keeps what the opening was told. Nothing was reserved.'
		});
	});
});

describe("a batch opening", () => {
	const item = (repo: string, switches?: unknown) => ({ owner: "example-org", repo, ...(switches ? { switches } : {}) });
	const batch = async (h: World, items: unknown[]): Promise<Answer> =>
		(await h.call({ action: "reserve", kind: "batch", step: "open", scrubId: "scrub-1", items, ...ARGS })) as Answer;

	it("has each repo's own answers, and saves them with its one code", async () => {
		const h = world();
		const answer = await batch(h, [item("repo", { used: { lfs: "archives" }, unused: ["closing"] }), item("clean")]);
		const summary = answer.summary;
		expect(summary.filter((line) => line === HEADING)).toHaveLength(1);
		expect(summary.indexOf(HEADING)).toBeLessThan(summary.findIndex((line) => line.startsWith("1. ")));
		expect(summary.filter((line) => line === CLOSING)).toHaveLength(1);
		expect(summary.filter((line) => line.startsWith("As in a new repo, in every repo"))).toEqual([`${EVERY} ${LABELS.closing}`]);
		expect(summary).toContain('  LFS files in downloads: "archives"');
		expect(summary).toContain(
			unaskedLine(
				NAMES.filter((name) => name !== "closing"),
				"example-org/clean"
			)
		);
		expect(answer.detail.ask).toContain(
			"Are any of these in use in example-org/repo and example-org/clean, or in another repo of example-org?"
		);
		expect(answer.detail.ask!.split("Are any of these")).toHaveLength(2);
		for (const each of answer.detail.items!) expect(each).not.toHaveProperty("switches");
		await h.call({ action: "batch_approve", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		expect(Object.keys(owners(h)!["5"]!)).toEqual(["closing"]);
		const { grantId } = h.readState().grants[0]!;
		await h.call({ action: "batch_draw", grantId, owner: "example-org", repo: "repo", ...ARGS });
		expect(chainOf(h)!.switches).toEqual({ ...NOTHING, used: { lfs: { value: "archives" } }, unused: { closing: expect.any(String) } });
		expect(chainOf(h, 12)).toBeUndefined();
	});

	it("draws what its approval said, whatever another opening says meanwhile", async () => {
		const h = world();
		await reserve(h, { unused: ["lfs"] });
		await open(h);
		later(h);
		await batch(h, [item("clean")]);
		await h.call({ action: "batch_approve", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		const { grantId } = h.readState().grants[0]!;
		h.clock.t += 3_600_000;
		await reserve(h, { used: { lfs: "on there" } }, { repo: "third" });
		await open(h);
		expect(owners(h)).toEqual({ "5": {} });
		await h.call({ action: "batch_draw", grantId, owner: "example-org", repo: "clean", ...ARGS });
		expect(chainOf(h, 12)!.switches!.unused).toEqual({ lfs: expect.any(String) });
	});

	it("fits 25 repos nobody was asked about, one line each", async () => {
		const h = world();
		const repos = Array.from({ length: 25 }, (_, i) => `r${i + 1}`);
		vi.mocked(h.github.identity).mockImplementation(
			async (name: string) => ({ id: 100 + Number(name.split("/r")[1]), fullName: name, ownerId: 5 }) as never
		);
		const answer = await batch(
			h,
			repos.map((repo) => item(repo))
		);
		for (const repo of repos) expect(answer.summary).toContain(unaskedLine(NAMES, `example-org/${repo}`));
	});

	it("is refused where one repo uses what another says the owner doesn't use", async () => {
		const h = world();
		await expect(batch(h, [item("repo", { unused: ["lfs"] }), item("clean", { used: { lfs: "on" } })])).rejects.toMatchObject({
			message:
				'"switches" says lfs is in use in example-org/clean, and "unused" at example-org/repo says no repo of example-org uses it. Nothing was reserved.'
		});
		expect(h.readState().reservation).toBeNull();
	});

	it("is refused where one repo isn't sure of what another says the owner doesn't use", async () => {
		await expect(batch(world(), [item("repo", { unused: ["lfs"] }), item("clean", { unsure: ["lfs"] })])).rejects.toMatchObject({
			message: expect.stringContaining('"switches" says lfs is not sure in example-org/clean')
		});
	});
});
