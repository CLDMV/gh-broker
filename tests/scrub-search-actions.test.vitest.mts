/**
 * `search_words` and `search_report` (#536): the approved list goes to the command `gh-broker search`, and what it
 * found is saved with the chain once it matches what GitHub has now.
 *
 * Nothing approves a list yet: the approval that prints it comes later. Until then these rows set the approved state
 * by hand, with the functions the approval will use.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Octokit } from "@octokit/core";
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { runCli } from "../src/cli/cli.ts";
import { refsOf, type Ref } from "../src/core/verbs/scrub/refs.ts";
import { repoIdentity } from "../src/core/verbs/scrub/repo-id.ts";
import { Router } from "../src/router.ts";
import { digestOf } from "../src/scrub/approval.ts";
import { refsDigest, rulesDigest, searchClone } from "../src/scrub/git-search.ts";
import { scrubGithub } from "../src/scrub/github.ts";
import type { ScrubStore } from "../src/scrub/store.ts";
import { listPrint, readList, takeWords } from "../src/scrub/words-store.ts";
import { startServer } from "../src/server.ts";
import { makeDeps } from "./helpers/cli-deps.mts";
import * as further from "./helpers/scrub-advance-open-harness.mts";
import { chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture, T0 } from "./helpers/scrub-restore-harness.mts";

/** A made-up word. */
const WORD = "qzhost-alpha";
const OTHER = "qzhost-beta";
const NAME = "example-org/repo";
const SHA = "a".repeat(40);
const REFS: Ref[] = [{ ref: "refs/heads/main", sha: SHA }];
const WIKI: Ref[] = [{ ref: "refs/heads/master", sha: "b".repeat(40) }];
const refsHash = (refs: readonly Ref[]): string => digestOf(refsOf(refs));

const folders: string[] = [];
const folder = (): string => {
	const made = mkdtempSync(join(tmpdir(), "sa-"));
	folders.push(made);
	return made;
};

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});
afterAll(() => {
	cleanRestoreDirs();
	for (const made of folders) rmSync(made, { recursive: true, force: true });
	rmSync(further.ROOT, { recursive: true, force: true });
});

/** The answer, or the words of the refusal. */
const ending = (running: Promise<unknown>): Promise<any> =>
	running.then(
		(value) => value,
		(err: unknown) => (err as Error).message
	);

const git = (cwd: string, ...args: string[]): string =>
	execFileSync("git", ["-c", "user.name=Some One", "-c", "user.email=a@example.com", ...args], {
		cwd,
		env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" }
	}).toString();

/** Marks the chain's own delete as not sent, so that another list takes the approved one's place. */
function unsend(t: { readState: () => any; record: () => any; store: ScrubStore }): void {
	const state = t.readState();
	const chains = [{ ...t.record(), delete: { attempted: null, confirmed: null } }];
	t.store.write({ ...state, scrubs: { "scrub-1": { ...state.scrubs["scrub-1"], chains } } });
}

/** Puts a list on the chain and approves it, as the approval will. */
async function approve(store: ScrubStore, record: () => any, words: string[]): Promise<void> {
	await store.run(() => {
		const read = store.read();
		if (!read.ok) throw new Error("no state");
		const reason = words.length === 0 ? { reason: "nothing to remove" } : {};
		takeWords(store, read.state, "scrub-1", record(), { words, ...reason }, { now: T0, cooldownUntilMs: T0 });
		const after = store.read();
		if (!after.ok) throw new Error("no state");
		const scrub = after.state.scrubs["scrub-1"]!;
		const held = record().words;
		const file = readList(store.path, "scrub-1", 11, held.id)!;
		const approved = { ...held, approved: iso(T0), print: listPrint("nonce-1", file) };
		store.write({ ...after.state, scrubs: { "scrub-1": { ...scrub, chains: [{ ...record(), words: approved }] } } });
	});
}

/** A walked chain with an approved list, and a GitHub that shows `REFS` and no wiki. */
async function setup(over: Record<string, unknown> = {}, words: string[] | null = [WORD, OTHER]) {
	const gh = {
		identity: vi.fn(async (): Promise<any> => ({ id: 42, fullName: NAME, private: true, hasWiki: true })),
		allRefs: vi.fn(async (): Promise<Ref[]> => REFS),
		wikiRefs: vi.fn(async (): Promise<any> => "absent")
	};
	const h = restoreHarness({ ...scrubFixture([chain(over)]), grants: [] }, gh as never);
	Object.assign(h.service, { repoIds: () => ({ holdingId: 2 }) });
	const record = (): any => h.readState().scrubs["scrub-1"]!.chains[0];
	if (words) await approve(h.store, record, words);
	const list = (): string => record().words.id;
	const ask = (more: Record<string, unknown> = {}): Promise<any> => ending(h.call({ action: "search_words", repo: NAME, ...more }));
	const report = (more: Record<string, unknown> = {}): Record<string, unknown> => ({
		list: list(),
		rules: rulesDigest(),
		refs: refsHash(REFS),
		counted: { commits: 1, files: 1, refs: 1 },
		unread: { binary: 0, lfs: 0, large: 0, encoding: 0, commits: 0, tags: 0 },
		found: [],
		places: 0,
		wiki: null,
		...more
	});
	const places = (count: number): Record<string, unknown> => ({
		places: count,
		found: Array.from({ length: count }, (_, i) => ({ kind: "file", path: `f${i}`, commit: SHA, words: 1 }))
	});
	const send = (sent: unknown = report()): Promise<any> => ending(h.call({ action: "search_report", repo: NAME, report: sent }));
	/** The files of saved reports the chain names, parsed. */
	const saved = (): any => {
		const held = record().words.report;
		if (!held) return undefined;
		const dir = join(h.dir, "words");
		const name = readdirSync(dir).find((file) => file.includes(held.id));
		return name === undefined ? undefined : JSON.parse(readFileSync(join(dir, name), "utf8"));
	};
	return { ...h, gh, record, list, ask, report, places, send, saved };
}

describe("search_words", () => {
	it("gives the approved list, and the audit says which list", async () => {
		const t = await setup();
		const got = await t.service
			.handle({ action: "search_words", scrubToken: "tok-1", repo: "Example-Org/REPO" }, { user: "repo", connection: "c9" })
			.catch((err: unknown) => ({ result: (err as Error).message, audit: undefined }));
		expect(got.result).toEqual({ list: t.list(), words: [WORD, OTHER], private: true, wiki: true });
		expect(got.audit).toEqual({ action: "search_words", scrubId: "scrub-1", chain: NAME, target: NAME, list: t.list() });
	});

	it("gives an empty approved list", async () => {
		const t = await setup({}, []);
		expect(await t.ask()).toMatchObject({ words: [] });
	});

	it.each([
		[
			"another repo",
			{ repo: "example-org/other" },
			/the repo given is not the one this chain is about \(example-org\/repo\)\. Nothing was run\./
		],
		["another owner", { repo: "other-org/repo" }, /is not the one this chain is about/],
		["another token", { scrubToken: "tok-2" }, /the scrub token does not match/]
	])("refuses %s before GitHub is asked and the list is read", async (_name, args, message) => {
		const t = await setup();
		rmSync(join(t.dir, "words"), { recursive: true, force: true });
		expect(await t.ask(args)).toMatch(message);
		expect(t.gh.identity).not.toHaveBeenCalled();
	});

	it.each([
		["no list", null, {}, /no word list was sent yet: call issue_search with "words"/],
		["a list whose file is gone", [WORD], { lose: true }, /gone or damaged: send it again/],
		["no live session", [WORD], { late: true }, /no live session/]
	])("refuses with %s", async (_name, words, how: { lose?: boolean; late?: boolean }, message) => {
		const t = await setup({}, words);
		if (how.lose) rmSync(join(t.dir, "words"), { recursive: true, force: true });
		if (how.late) t.clock.t = T0 + 5_000_000;
		expect(await t.ask()).toMatch(message);
	});

	it.each([
		["words", [WORD], false],
		["an empty list", [] as string[], false],
		["words, before the chain's own delete", [WORD], true]
	])("refuses a list that isn't approved: %s", async (_name, words, unsent) => {
		const t = await setup({}, words);
		if (unsent) unsend(t);
		const state = t.readState();
		const held = { ...t.record().words, approved: null, print: null };
		t.store.write({ ...state, scrubs: { "scrub-1": { ...state.scrubs["scrub-1"]!, chains: [{ ...t.record(), words: held }] } } });
		const got = await t.ask();
		expect(got).toMatch(/the list isn't approved yet.*then run gh-broker search again/);
		expect(got).not.toContain(WORD);
	});

	it("refuses a phase before the walk is done", async () => {
		const t = await setup({ phase: "created" });
		expect(await t.ask()).toBe("search_words runs in the walked, restored or actions-on phase (the chain is created)");
	});

	it("refuses a halted chain", async () => {
		const t = await setup({ halt: { at: iso(T0), reason: "something foreign", kind: "squat" } });
		expect(await t.ask()).toMatch(/the chain is halted/);
	});

	it("refuses a repo that isn't the recreated one", async () => {
		const t = await setup();
		t.gh.identity.mockResolvedValue({ id: 77, fullName: NAME, private: true, hasWiki: true });
		expect(await t.ask()).toMatch(/is not the chain's recorded new id 42/);
	});

	it.each([
		["private", { hasWiki: true }],
		["has_wiki", { private: true }]
	])("refuses when GitHub doesn't say %s", async (_name, said) => {
		const t = await setup();
		t.gh.identity.mockResolvedValue({ id: 42, fullName: NAME, ...said });
		expect(await t.ask()).toBe(`GitHub didn't say whether ${NAME} is private and has its wiki on. Nothing was run.`);
	});
});

describe("search_report", () => {
	it("saves what matches GitHub, and says so", async () => {
		const t = await setup();
		const sent = t.report(t.places(2));
		expect(await t.send(sent)).toBe("The report is saved. Places in the repo: 2. The refs are those GitHub has now.");
		expect(t.record().words.report).toMatchObject({ at: iso(T0), places: 2 });
		expect(t.saved()).toMatchObject({ list: t.list(), refs: REFS, wiki: null, hasWiki: true, report: { places: 2 } });
	});

	it("masks a path that holds a listed word", async () => {
		const t = await setup();
		await t.send(t.report({ places: 1, found: [{ kind: "path", path: `notes/${WORD}.md`, commit: SHA, words: 1 }] }));
		expect(t.saved()?.report.found).toEqual([{ kind: "path", path: "(a name with a listed word)", commit: SHA, words: 1 }]);
	});

	const found = { kind: "file", path: "a", commit: SHA, words: 1 };
	it.each([
		["report", { extra: 1 }],
		["list", { list: 1 }],
		["rules", { rules: "no" }],
		["refs", { refs: "A".repeat(64) }],
		["counted", { counted: [] }],
		["counted", { counted: { commits: 1, files: 1, refs: 1, extra: 1 } }],
		["counted.files", { counted: { commits: 1, files: -1, refs: 1 } }],
		["unread", { unread: null }],
		["unread.tags", { unread: { binary: 0, lfs: 0, large: 0, encoding: 0, commits: 0, tags: 0.5 } }],
		["places", { places: 1.5 }],
		["places", { places: 0, found: [found] }],
		["found", { found: {} }],
		["found", { places: 41, found: Array.from({ length: 41 }, () => found) }],
		["found[0]", { places: 1, found: [{ ...found, extra: 1 }] }],
		["found[0].kind", { places: 1, found: [{ ...found, kind: "branch" }] }],
		["found[0].path", { places: 1, found: [{ ...found, path: "a".repeat(501) }] }],
		["found[0].commit", { places: 1, found: [{ ...found, commit: "main" }] }],
		["found[0].words", { places: 1, found: [{ ...found, words: 0 }] }],
		["found[0].words", { places: 1, found: [{ ...found, words: 3 }] }],
		["wiki", { wiki: "none" }],
		["wiki.counted", { wiki: { counted: 1 } }],
		[
			"wiki.refs",
			{
				wiki: {
					counted: { commits: 0, files: 0, refs: 0 },
					unread: { binary: 0, lfs: 0, large: 0, encoding: 0, commits: 0, tags: 0 },
					found: [],
					places: 0,
					refs: "x"
				}
			}
		]
	])("refuses a report by its field %s", async (field, over) => {
		const t = await setup();
		const got = await t.send(t.report(over));
		expect(got).toBe(`the report's "${field}" isn't in the form this broker takes. Nothing was saved.`);
		expect(t.record().words.report).toBeUndefined();
		expect(t.gh.allRefs).not.toHaveBeenCalled();
	});

	it("refuses a report for an empty approved list", async () => {
		const t = await setup({}, []);
		expect(await t.send()).toBe("the approved word list is empty, so there is nothing to report. Nothing was saved.");
	});

	it.each([
		[
			"another list",
			{ list: "c".repeat(32) },
			"the report was made with another word list: run gh-broker search again. Nothing was saved."
		],
		[
			"other rules",
			{ rules: "c".repeat(64) },
			"the report was made by another version of the search than this broker has. Run the command of the broker's own version. Nothing was saved."
		],
		[
			"other refs",
			{ refs: "c".repeat(64) },
			"the repo's branches, tags or pull requests are not as the report has them: run gh-broker search again. Nothing was saved."
		]
	])("refuses %s", async (_name, over, message) => {
		const t = await setup();
		expect(await t.send(t.report(over))).toBe(message);
		expect(t.record().words.report).toBeUndefined();
	});

	const unlisted = (why: string): string =>
		`GitHub's list of refs couldn't be read (${why}), so nobody can say that nothing changed. Nothing was saved.`;

	it("refuses when the refs can't be read", async () => {
		const t = await setup();
		t.gh.allRefs.mockRejectedValue(new Error("the list was cut"));
		expect(await t.send()).toBe(unlisted("the list was cut"));
	});

	it("refuses when the refs don't come in ten seconds", async () => {
		const t = await setup();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		t.gh.allRefs.mockImplementation(() => new Promise<Ref[]>(() => {}));
		const running = t.send();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(await running).toBe(unlisted("no answer within 10000 ms"));
	});

	const wikiPart = (refs: readonly Ref[]) => ({
		counted: { commits: 1, files: 1, refs: 1 },
		unread: { binary: 0, lfs: 0, large: 0, encoding: 0, commits: 0, tags: 0 },
		found: [],
		places: 0,
		refs: refsHash(refs)
	});
	const OTHER_WIKI = [{ ref: "refs/heads/master", sha: "c".repeat(40) }];
	const SEEN = { same: { refs: WIKI }, other: { refs: OTHER_WIKI }, absent: "absent", unread: "unread" };
	const REFUSED = "the wiki is not as the report has it: run gh-broker search again. Nothing was saved.";
	const ON = { private: true, hasWiki: true };
	const OFF = { private: true, hasWiki: false };
	const PUBLIC = { private: false, hasWiki: false };
	it.each([
		["searched", "same", ON, "same", ", in the wiki: 0"],
		["searched", "other", ON, REFUSED, ""],
		["searched", "absent", ON, REFUSED, ""],
		["searched", "unread", ON, "unread", ", in the wiki: 0"],
		["null", "absent", ON, null, ""],
		["null", "absent", OFF, "unsure", ""],
		["null", "absent", PUBLIC, null, ""],
		["null", "same", ON, REFUSED, ""],
		["null", "unread", ON, "unread", ""],
		["unsure", "absent", OFF, "unsure", ""],
		["unsure", "absent", PUBLIC, null, ""],
		["unsure", "same", OFF, "unread", ""],
		["unsure", "unread", OFF, "unread", ""],
		["unread", "same", ON, "unread", ""],
		["unread", "absent", ON, "unread", ""]
	] as const)("a wiki reported %s, shown %s (%o)", async (said, seen, repo, verdict, half) => {
		const t = await setup();
		t.gh.identity.mockResolvedValue({ id: 42, fullName: NAME, ...repo });
		t.gh.wikiRefs.mockResolvedValue(SEEN[seen]);
		const wiki = said === "searched" ? wikiPart(WIKI) : said === "null" ? null : said;
		const got = await t.send(t.report({ wiki }));
		if (verdict === REFUSED) {
			expect(got).toBe(REFUSED);
			expect(t.record().words.report).toBeUndefined();
			return;
		}
		const note = verdict === "unread" ? " The wiki counts as unread." : "";
		expect(got).toBe(`The report is saved. Places in the repo: 0${half}. The refs are those GitHub has now.${note}`);
		expect(t.saved()).toMatchObject({ wiki: verdict, hasWiki: repo.hasWiki });
		expect(t.gh.wikiRefs).toHaveBeenCalledTimes(1);
	});

	it("keeps the earlier report of the same state when it named more places", async () => {
		const t = await setup();
		await t.send(t.report(t.places(3)));
		const first = t.record().words.report?.id;
		expect(await t.send(t.report(t.places(1)))).toBe(
			"This report wasn't saved: an earlier one that names more places counts. Places it named: 3."
		);
		expect(t.record().words.report).toMatchObject({ id: first, places: 3, later: 1 });
		expect(t.saved().report.places).toBe(3);
	});

	it.each([
		["more places", 1, 3],
		["as many places", 2, 2]
	])("takes a later report with %s", async (_name, before, after) => {
		const t = await setup();
		await t.send(t.report(t.places(before)));
		const first = t.record().words.report?.id;
		await t.send(t.report(t.places(after)));
		expect(t.record().words.report).toMatchObject({ places: after, earlier: before });
		expect(t.record().words.report.id).not.toBe(first);
		expect(t.saved().report.places).toBe(after);
	});

	it.each(["the report", "the broker"])("keeps the report when %s has not read the wiki", async (who) => {
		const t = await setup();
		t.gh.wikiRefs.mockResolvedValue({ refs: WIKI });
		await t.send(t.report({ ...t.places(3), wiki: { ...wikiPart(WIKI), places: 2 } }));
		const first = t.record().words.report?.id;
		if (who === "the broker") t.gh.wikiRefs.mockResolvedValue("unread");
		const got = await t.send(t.report({ wiki: who === "the report" ? "unread" : wikiPart(WIKI) }));
		expect(got).toMatch(/^This report wasn't saved/);
		expect(t.record().words.report).toMatchObject({ id: first, places: 5, later: 0 });
	});

	it("keeps a report with the wiki unread over a smaller one that read it", async () => {
		const t = await setup();
		t.gh.wikiRefs.mockResolvedValue({ refs: WIKI });
		await t.send(t.report({ ...t.places(3), wiki: "unread" }));
		await t.send(t.report({ ...t.places(1), wiki: wikiPart(WIKI) }));
		expect(t.record().words.report).toMatchObject({ places: 3, later: 1 });
		expect(t.record().words.report.wiki).toBeUndefined();
	});

	it("takes a new report once a wiki the broker couldn't read has changed", async () => {
		const t = await setup();
		t.gh.wikiRefs.mockResolvedValue("unread");
		await t.send(t.report({ ...t.places(3), wiki: { ...wikiPart(WIKI), places: 2 } }));
		t.gh.wikiRefs.mockResolvedValue({ refs: OTHER_WIKI });
		expect(await t.send(t.report({ ...t.places(3), wiki: wikiPart(OTHER_WIKI) }))).toMatch(/^The report is saved/);
		expect(t.record().words.report).toMatchObject({ places: 3 });
	});

	it("refuses when the list is replaced while the refs are read", async () => {
		const t = await setup();
		t.gh.allRefs.mockImplementation(async () => {
			unsend(t);
			await approve(t.store, t.record, [WORD]);
			return REFS;
		});
		expect(await t.send()).toMatch(/another word list/);
		expect(t.record().words.report).toBeUndefined();
		const dir = join(t.dir, "words");
		for (const file of readdirSync(dir)) expect(JSON.parse(readFileSync(join(dir, file), "utf8"))).toHaveProperty("words");
	});

	it("refuses a second report while one runs", async () => {
		const t = await setup();
		let release!: (refs: Ref[]) => void;
		t.gh.allRefs.mockImplementationOnce(() => new Promise<Ref[]>((resolve) => (release = resolve)));
		const first = t.send();
		await vi.waitFor(() => expect(t.gh.allRefs).toHaveBeenCalled());
		expect(await t.send()).toMatch(/already in flight/);
		release(REFS);
		expect(await first).toMatch(/^The report is saved/);
	});

	it("takes a report for the approved list while a proposal waits, and keeps the proposal", async () => {
		const t = await setup();
		const words = [WORD, OTHER, "qzhost-gamma"];
		const read = (): any => t.store.read();
		await t.store.run(() => void takeWords(t.store, read().state, "scrub-1", t.record(), { words }, { now: T0, cooldownUntilMs: T0 }));
		expect(await t.send()).toMatch(/^The report is saved/);
		expect(t.record().words).toMatchObject({ proposed: { count: 3 }, report: { places: 0 } });
	});

	it.each(["refs", "wiki"])("replaces the report when the %s changed", async (changed) => {
		const t = await setup();
		await t.send(t.report(t.places(3)));
		const moved = [{ ref: "refs/heads/main", sha: "d".repeat(40) }];
		if (changed === "refs") t.gh.allRefs.mockResolvedValue(moved);
		else t.gh.wikiRefs.mockResolvedValue({ refs: WIKI });
		const over = changed === "refs" ? { refs: refsHash(moved) } : { wiki: wikiPart(WIKI) };
		await t.send(t.report({ ...t.places(1), ...over }));
		expect(t.record().words.report).toMatchObject({ places: 1 });
		expect(t.record().words.report.earlier).toBeUndefined();
	});

	it("takes a report over one whose file is gone, as after an older broker", async () => {
		const t = await setup();
		await t.send(t.report(t.places(3)));
		const held = t.record().words.report?.id;
		expect(held).toBeDefined();
		const dir = join(t.dir, "words");
		unlinkSync(
			join(
				dir,
				readdirSync(dir).find((file) => file.includes(held))!
			)
		);
		await t.send(t.report(t.places(1)));
		expect(t.saved().report.places).toBe(1);
	});

	it("leaves the earlier report when the save is cut off", async () => {
		const t = await setup();
		await t.send(t.report(t.places(1)));
		const before = t.record().words.report;
		vi.spyOn(t.store, "write").mockImplementationOnce((_state, _manual, first?: () => void) => {
			first?.();
			throw new Error("cut off");
		});
		expect(await t.send(t.report(t.places(3)))).toMatch(/cut off/);
		expect(t.record().words.report).toEqual(before);
		expect(t.saved().report.places).toBe(1);
	});

	it("drops the report with the list, and its file", async () => {
		const t = await setup();
		await t.send();
		const held = t.record().words.report?.id;
		expect(held).toBeDefined();
		expect(held).toMatch(/^[0-9a-f]{32}$/);
		unsend(t);
		await approve(t.store, t.record, [WORD, OTHER, "qzhost-gamma"]);
		expect(t.record().words.report).toBeUndefined();
		expect(readdirSync(join(t.dir, "words")).filter((file) => file.includes(held))).toEqual([]);
	});

	it("loads a state without a report and refuses a malformed one", async () => {
		const t = await setup();
		expect(t.record().words.report).toBeUndefined();
		await t.send();
		expect(t.record().words.report).toBeDefined();
		const file = JSON.parse(readFileSync(t.statePath, "utf8"));
		file.scrubs["scrub-1"].chains[0].words.report.id = "../x";
		writeFileSync(t.statePath, JSON.stringify(file));
		expect(await t.ask()).toMatch(/scrub is unavailable/);
	});
});

describe("what the words stay out of", () => {
	it("no log line, audit row, state, manual or status holds one", async () => {
		const t = await setup();
		const written: string[] = [];
		for (const level of ["log", "error", "warn", "info", "debug", "trace"] as const)
			vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void written.push(args.map(String).join(" ")));
		const words = await t.ask();
		expect(words).toMatchObject({ words: [WORD, OTHER] });
		await t.send(t.report({ places: 1, found: [{ kind: "path", path: WORD, commit: SHA, words: 1 }] }));
		const refused = await t.send(t.report({ [WORD]: WORD }));
		const status = await t.call({ action: "session_status" });
		const all = [...written, refused, JSON.stringify(status), readFileSync(t.statePath, "utf8"), t.manual(), JSON.stringify(t.saved())];
		expect(all.join("\n")).not.toContain("qzhost");
	});
});

/** A `fetch` that answers the wiki's request, and records what it was asked. */
function wikiFetch(answer: (init: RequestInit) => Response | Promise<Response>) {
	const asked = vi.fn(async (_url: string, init: RequestInit) => answer(init));
	vi.stubGlobal("fetch", asked);
	return asked;
}
const TYPE = "application/x-git-upload-pack-advertisement";
const packet = (text: string): string => (Buffer.byteLength(text) + 4).toString(16).padStart(4, "0") + text;
const advertisement = (...refs: string[]): string =>
	`${packet("# service=git-upload-pack\n")}0000${refs.map((ref) => packet(`${ref}\n`)).join("")}0000`;
const answered = (body: string, status = 200, type = TYPE): Response => new Response(body, { status, headers: { "content-type": type } });

async function wikiRefs(limits: { limit?: number; bytes?: number } = {}): Promise<unknown> {
	const gh: any = scrubGithub(() => new Octokit(), "example-org/holding", {
		wiki: { token: () => "made-up-token", ...limits }
	} as never);
	expect(typeof gh.wikiRefs).toBe("function");
	return gh.wikiRefs(NAME);
}

describe("the wiki's refs", () => {
	const GOOD = advertisement(`${SHA} HEAD\0multi_ack agent=git/2`, `${SHA} refs/heads/master`, `${SHA} refs/heads/a\u00a0b`);

	it("asks github.com over HTTPS, follows no redirect and reads every ref", async () => {
		const asked = wikiFetch(() => answered(GOOD));
		expect(await wikiRefs()).toEqual({
			refs: [
				{ ref: "HEAD", sha: SHA },
				{ ref: "refs/heads/master", sha: SHA },
				{ ref: "refs/heads/a\u00a0b", sha: SHA }
			]
		});
		const [url, init] = asked.mock.calls[0]!;
		expect(url).toBe("https://github.com/example-org/repo.wiki.git/info/refs?service=git-upload-pack");
		expect(init.redirect).toBe("manual");
		expect(new Headers(init.headers).get("authorization")).toBe(`Basic ${Buffer.from("x-access-token:made-up-token").toString("base64")}`);
	});

	it.each([
		["a 404", () => answered("", 404), "absent"],
		["a redirect", () => new Response(null, { status: 302, headers: { location: "https://example.com/" } }), "unread"],
		["a refusal", () => answered("", 403), "unread"],
		["a server error", () => answered("", 500), "unread"],
		["another content type", () => answered(GOOD, 200, "text/html"), "unread"],
		["a cut body", () => answered(GOOD.slice(0, -6)), "unread"],
		["a body without its end", () => answered(GOOD.slice(0, -4)), "unread"],
		["a line that is no ref", () => answered(advertisement("nothing here")), "unread"],
		[
			"a failed request",
			() => {
				throw new Error("made-up-token at https://github.com");
			},
			"unread"
		]
	])("reads %s as such", async (_name, answer, read) => {
		wikiFetch(answer);
		expect(await wikiRefs()).toBe(read);
	});

	it("reads a body over the limit as unread", async () => {
		wikiFetch(() => answered(GOOD));
		expect(await wikiRefs({ bytes: Buffer.byteLength(GOOD) - 1 })).toBe("unread");
		expect(await wikiRefs({ bytes: Buffer.byteLength(GOOD) })).toMatchObject({ refs: expect.any(Array) });
	});

	it("gives up at its time limit", async () => {
		wikiFetch(
			(init) =>
				new Promise<Response>((_resolve, reject) => {
					init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
				})
		);
		expect(await wikiRefs({ limit: 5 })).toBe("unread");
	});
});

describe("a wiki's answer that doesn't end", () => {
	it.each([
		["comes a byte a second", { limit: 500 }, "0", 1000],
		["has no end", { bytes: 65_536, limit: 60_000 }, "0".repeat(8192), 5]
	])("is given up when it %s, and the connection is closed", async (_name, limits, chunk, every) => {
		let closed!: () => void;
		const gone = new Promise<void>((resolve) => (closed = resolve));
		const server = createServer((_request, response) => {
			response.writeHead(200, { "content-type": TYPE }).flushHeaders();
			const timer = setInterval(() => response.write(chunk), every);
			response.on("close", () => (clearInterval(timer), closed()));
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		// Not a `finally`: that never runs where the row times out.
		onTestFinished(() => (server.closeAllConnections(), void server.close()));
		const real = globalThis.fetch;
		const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
		vi.stubGlobal("fetch", (_url: string, init: RequestInit) => real(url, init));
		expect(await wikiRefs(limits)).toBe("unread");
		await Promise.race([gone, new Promise((_, reject) => setTimeout(reject, 1000, new Error("still open")))]);
	});
});

/** The repo's refs as the daemon reads them, GitHub answering with these rows. */
async function allRefs(rows: unknown[]): Promise<Ref[]> {
	const fetch = async (): Promise<Response> => new Response(JSON.stringify(rows), { headers: { "content-type": "application/json" } });
	const gh: any = scrubGithub(() => new Octokit({ request: { fetch } }), "example-org/holding");
	expect(typeof gh.allRefs).toBe("function");
	return gh.allRefs(NAME);
}

describe("what the daemon hands the reads", () => {
	it("asks a wiki with the scrub credential, and has none without a scrub block", async () => {
		// Loaded here, so that the file loads where there is no such module.
		const made: any = await import("../src/scrub/wiki.ts").catch(() => ({}));
		expect(typeof made.wikiAccess).toBe("function");
		const secrets = { resolve: (ref: string) => `token of ${ref}` };
		const owners = { "example-org": { read: "cred:r", write: "cred:w" } };
		expect(made.wikiAccess({ owners, scrub: { credential: "cred:scrub-pat" } }, secrets).token()).toBe("token of cred:scrub-pat");
		expect(made.wikiAccess({ owners }, secrets)).toBeUndefined();
	});

	it("reads has_wiki with a repo's identity", async () => {
		const octokit: any = { request: async () => ({ data: { id: 1, full_name: NAME, has_wiki: false } }) };
		expect(await repoIdentity(octokit, NAME)).toMatchObject({ hasWiki: false });
	});
});

describe("one digest for a clone, the API's rows and git's advertisement", () => {
	/** `bare` cloned as the command clones, and read both ways the broker reads. */
	async function readThrice(bare: string) {
		const dir = join(folder(), "clone");
		git(tmpdir(), "clone", "--mirror", "--quiet", "--template=", "--", bare, dir);
		const clone = await searchClone({ dir, list: { id: "x", words: [WORD] } });
		const listed = git(bare, "for-each-ref", "--format=%(objectname) %(refname)").split("\n").filter(Boolean);
		const rows = listed.map((line) => ({ ref: line.split(" ")[1], object: { sha: line.split(" ")[0] } }));
		const said = git(bare, "upload-pack", "--advertise-refs", bare);
		wikiFetch(() => answered(`${packet("# service=git-upload-pack\n")}0000${said}`));
		const wiki: any = await wikiRefs();
		return { clone: clone.refs, api: refsDigest(await allRefs(rows)), wiki: refsDigest(wiki.refs), said };
	}

	it("with an annotated tag, pull request refs and HEAD", async () => {
		const work = folder();
		git(work, "init", "-q", "-b", "main");
		git(work, "commit", "-q", "--allow-empty", "-m", "start");
		git(work, "tag", "-a", "v1", "-m", "one");
		for (const ref of ["refs/pull/1/head", "refs/pull/1/merge"]) git(work, "update-ref", ref, "HEAD");
		const bare = join(folder(), "bare.git");
		git(work, "clone", "-q", "--mirror", work, bare);
		const got = await readThrice(bare);
		expect(got.said).toMatch(/ HEAD[\s\S]*refs\/tags\/v1\^\{\}/);
		expect([got.api, got.wiki]).toEqual([got.clone, got.clone]);
	});

	it("with an empty wiki", async () => {
		const bare = folder();
		git(bare, "init", "-q", "--bare", "-b", "main");
		const got = await readThrice(bare);
		expect(got.said).toContain("capabilities^{}");
		expect([got.api, got.wiki]).toEqual([got.clone, got.clone]);
		expect(got.clone).toBe(refsHash([]));
	});
});

describe("the command against the service, over the daemon's socket", () => {
	it("searches and reports on a connection of its own", async () => {
		const root = folder();
		const remote = (name: string, file: string): Ref[] => {
			const work = join(root, "work", name);
			mkdirSync(work, { recursive: true });
			git(work, "init", "-q", "-b", "main");
			writeFileSync(join(work, file), `ask ${WORD}\n`);
			git(work, "add", "-A");
			git(work, "commit", "-q", "-m", "start");
			git(work, "clone", "-q", "--bare", work, join(root, "remote", name));
			return [{ ref: "refs/heads/main", sha: git(work, "rev-parse", "HEAD").trim() }];
		};
		const refs = remote("repo.git", "notes.md");
		const wiki = remote("repo.wiki.git", "Home.md");
		writeFileSync(join(root, "config"), `[url "file://${root}/remote/"]\n\tinsteadOf = https://github.com/example-org/\n`);
		vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "config"));
		vi.stubEnv("GIT_CONFIG_SYSTEM", "/dev/null");
		vi.stubEnv("DEBUG", "*");

		// A further session on the recreated repo, reserved and opened on the harness's own connection.
		const h = further.harness();
		const before = T0 - 600_000;
		h.seed({
			version: 1,
			clockFloorMs: before,
			cooldownUntilMs: 0,
			reservation: null,
			scrubs: {
				"scrub-1": further.scrubFixture({
					holdingLock: { scrubId: "scrub-1", acquiredAt: further.iso(before) },
					chains: [
						further.chainFixture({
							phase: "restored",
							newId: 42,
							maxNumber: 0,
							snapshot: {
								takenAt: further.iso(before),
								format: 99,
								kinds: {},
								issueState: {},
								orgSecretAccess: { actions: [], dependabot: [], variables: [] }
							},
							delete: { attempted: further.iso(before), confirmed: further.iso(before) },
							create: { attempted: further.iso(before), confirmed: further.iso(before) }
						})
					]
				})
			}
		} as never);
		Object.assign(h.github, {
			identity: vi.fn(async () => ({ id: 42, fullName: NAME, private: true, hasWiki: true })),
			allRefs: vi.fn(async () => refs),
			wikiRefs: vi.fn(async () => ({ refs: wiki }))
		});
		const record = (): any => h.readState().scrubs["scrub-1"]!.chains[0];
		await h.call(await h.reserveThenOpen({ continuation: true }));
		await approve(h.store, record, [WORD]);

		const group = join(root, "group");
		writeFileSync(group, `gh-broker-agent-repo:x:${process.getgid?.() ?? 0}:gh-broker,repo\n`);
		const config: any = {
			listen: `agents:${join(root, "a")}`,
			upstream: "https://api.githubcopilot.com/mcp/",
			tools: [{ name: "scrub", mode: "write", custom: true, enabled: true }],
			owners: { "example-org": { read: "cred:r", write: "cred:w" } },
			otp: { seed: "cred:otp-seed" },
			scrub: { agents: ["repo"], credential: "cred:scrub-pat", otpSeed: "cred:scrub-seed" }
		};
		const secrets = { has: () => true, resolve: () => "token" };
		const gate = { enabled: true, hardLockRefusal: () => undefined, authorize: vi.fn(), status: () => ({}) };
		const router = new Router(config, secrets as never, {} as never, undefined, gate as never, undefined, undefined, h.service);
		const written: string[] = [];
		const keep = (...args: unknown[]): boolean => (written.push(args.map(String).join(" ")), true);
		for (const level of ["log", "error", "warn", "info", "debug", "trace"] as const) vi.spyOn(console, level).mockImplementation(keep);
		vi.spyOn(process.stdout, "write").mockImplementation(keep);
		vi.spyOn(process.stderr, "write").mockImplementation(keep);
		await startServer(config, router, [], { groupFile: group });

		writeFileSync(join(root, "lock.json"), JSON.stringify({ token: "tok-1" }));
		const { d, out, err } = makeDeps();
		const code = await runCli(["search", NAME, "--lock", join(root, "lock.json"), "--socket", join(root, "a", "repo.sock")], d);
		const text = [...out, ...err].join("\n");
		vi.restoreAllMocks();
		expect(code, text).toBe(0);
		expect(out.at(-1)).toBe("The report is saved. Places in the repo: 1, in the wiki: 1. The refs are those GitHub has now.");
		expect(record().words.report).toMatchObject({ places: 2 });
		const rows = written.filter((line) => line.includes('"search_words"'));
		expect(rows).toHaveLength(1);
		expect(JSON.parse(rows[0]!)).toMatchObject({ user: "repo", ok: true, scrub: { chain: NAME, list: record().words.id } });
		expect([text, ...written, readFileSync(h.statePath, "utf8")].join("\n")).not.toContain(WORD);
		expect(existsSync(join(h.dir, "manual.md")) ? readFileSync(join(h.dir, "manual.md"), "utf8") : "").not.toContain(WORD);
	});
});
