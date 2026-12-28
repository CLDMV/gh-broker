/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-late-delete-chain.test.vitest.mts
 *	@Date: 2026-12-22T00:00:00-08:00 (1797926400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T00:00:00-08:00 (1797926400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** What a DELETE nobody settled does to the rest of the chain (#383, design tests 33 to 36, 38, 39, 41, 42, 44). */

import { describe, it, expect, afterAll, vi } from "vitest";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { harness, cleanHarnessDirs, chainFixture, grantFixture, iso, T0 } from "./scrub-batch-harness.mjs";
import { holdingHarness } from "./scrub-holding-harness.mjs";
import { answerWith, noAnswer, realError } from "./scrub-real-errors.mjs";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { archiveNotice } from "../src/scrub/store.ts";
import type { ChainRecord } from "../src/scrub/types.ts";

afterAll(() => cleanHarnessDirs());

const fn = (x: unknown): ReturnType<typeof vi.fn> => x as ReturnType<typeof vi.fn>;
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const TOKEN = { scrubToken: "tok-1" };
const HOLDING = "example-org/holding";
const NAME = "example-org/repo";
const MINUTE = 60_000;
const DAY = 86_400_000;
const IDENTITY = { scrubId: "scrub-1", oldId: 11 };
type Harness = ReturnType<typeof harness>;
const chainOf = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains[0]!;
const rig = (chains: Array<Record<string, unknown>>) => holdingHarness({ chains }, HOLDING);

const longSession = {
	openedAt: iso(T0),
	expiresAt: iso(T0 + 200 * DAY),
	declared: { abortTransfers: 5 },
	remaining: { abortTransfers: 3 },
	globalShare: 500
};
const two = { "node-1": { originalNumber: 1, resolution: "in-holding" }, "node-2": { originalNumber: 2, resolution: "in-holding" } };

const reserve = (h: Harness) => h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
const deleteCall = (h: Harness) => h.call({ action: "repo_delete", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
const manual = (h: Harness): string => {
	const path = join(dirname(h.statePath), "manual.md");
	return existsSync(path) ? readFileSync(path, "utf8") : "";
};
const LATE_LINE = "was never confirmed by its answer";
const count = (text: string, part: string): number => text.split(part).length - 1;

function repoStays(h: Harness): void {
	fn(h.github.identity).mockImplementation(async (fullName: string) =>
		fullName === NAME ? { id: 11, fullName, private: true } : undefined
	);
	fn(h.github.ownerRepoList).mockImplementation(async () => [{ id: 11, fullName: NAME }]);
}
function repoGone(h: Harness): void {
	fn(h.github.identity).mockImplementation(async () => undefined);
	fn(h.github.ownerRepoList).mockImplementation(async () => []);
}
/** The repo is there until the DELETE goes out; then the DELETE fails with `err` and the repo is gone. */
function goneAfterSend(h: Harness, err: () => Promise<Error>): void {
	let gone = false;
	fn(h.github.repoDelete).mockImplementation(async () => {
		gone = true;
		throw await err();
	});
	fn(h.github.identity).mockImplementation(async (fullName: string) =>
		fullName === NAME && !gone ? { id: 11, fullName, private: true } : undefined
	);
	fn(h.github.ownerRepoList).mockImplementation(async () => (gone ? [] : [{ id: 11, fullName: NAME }]));
}
/** The reads the archive before a move back makes, answered from the holding repo. */
function archiveReads(h: Harness): void {
	fn(h.github.identity).mockImplementation(async (fullName: string) =>
		fullName === NAME ? { id: 11, fullName: NAME, private: true } : undefined
	);
	fn(h.github.issueNodeById).mockImplementation(async (nodeId: string) => ({
		nodeId,
		number: Number(nodeId.slice(-1)) + 100,
		repoDatabaseId: 2
	}));
	Object.assign(h.github, {
		issueArchive: vi.fn(async (_name: string, number: number) => ({
			nodeId: `node-${number - 100}`,
			number,
			title: "t",
			body: "b",
			state: "open",
			createdAt: iso(T0),
			closedAt: null,
			labels: [],
			comments: [],
			author: "example-user"
		}))
	});
}
const issues = (h: Harness) => h.store.readArchive(NAME, IDENTITY)?.issues ?? [];
/** repo_create got past the stop for open DELETEs: it reached the create budget, which this session doesn't have. */
const REACHED_BUDGET = /create budget cannot cover/;
const OPEN_REFUSAL = /deletes? of example-org\/repo (was|were) sent/;

describe("33: one DELETE without an answer, the repo gone", () => {
	it("seen in the same call: `confirmed` saved, the entry stays and is not open, repo_create runs at once", async () => {
		const h = rig([chainFixture()]);
		goneAfterSend(h, noAnswer);
		await reserve(h);
		await deleteCall(h);
		const chain = chainOf(h);
		expect(chain.delete.confirmed).not.toBeNull();
		expect(chain.deleteSent).toEqual([chain.delete.attempted]);
		expect(chain.deleteCleared).toBe(chain.delete.attempted);
		await expect(h.call({ action: "repo_create", ...TOKEN })).rejects.toThrow(REACHED_BUDGET);
	});

	it("seen by a later reserve, also after a restart", async () => {
		const h = rig([chainFixture({ sessions: [longSession] })]);
		repoStays(h);
		fn(h.github.repoDelete).mockRejectedValue(await noAnswer());
		await reserve(h);
		await expect(deleteCall(h)).rejects.toThrow(/the delete failed/);
		const memory = h.service as unknown as { createInFlight: Map<number, string>; running: Map<string, unknown> };
		memory.createInFlight.clear();
		memory.running.clear();
		h.clock.t += DAY; // past the cooldown of the voided reservation
		repoGone(h);
		await expect(reserve(h)).rejects.toThrow(/the delete landed while its record was still attempted/);
		const chain = chainOf(h);
		expect(chain.delete.confirmed).not.toBeNull();
		expect(chain.deleteCleared).toBe(chain.delete.attempted);
		await expect(h.call({ action: "repo_create", ...TOKEN })).rejects.toThrow(REACHED_BUDGET);
	});
});

describe("33a, 33f, 34: more than one DELETE", () => {
	const first = iso(T0 - 2 * DAY);
	const second = iso(T0 - 2 * DAY + MINUTE);

	it.each([
		["both unanswered", [first, second]],
		["only the first", [first]],
		["only the second", [second]]
	])("33a: %s, the repo gone: repo_create is refused after two days too, nothing is created", async (_name, sent) => {
		const h = rig([
			chainFixture({
				phase: "deleted",
				sessions: [longSession],
				delete: { attempted: second, confirmed: second, retries: 1 },
				deleteSent: sent
			})
		]);
		h.clock.t += 2 * DAY;
		await expect(h.call({ action: "repo_create", ...TOKEN })).rejects.toThrow(OPEN_REFUSAL);
		expect(fn(h.github.repoCreate)).not.toHaveBeenCalled();
	});

	it("33a: a retry that GitHub answers with 404 takes its own entry out, and the first one still stops repo_create", async () => {
		const h = rig([chainFixture({ delete: { attempted: first, confirmed: null, retries: 0 }, deleteSent: [first] })]);
		goneAfterSend(h, async () => realError(answerWith(404)));
		await reserve(h);
		await deleteCall(h);
		expect(chainOf(h).deleteSent).toEqual([first]);
		expect(chainOf(h).deleteCleared).toBeUndefined();
		await expect(h.call({ action: "repo_create", ...TOKEN })).rejects.toThrow(OPEN_REFUSAL);
	});

	it.each([
		["gets no answer", noAnswer],
		["succeeds", async () => new Error("unused")]
	])("33f: a chain that took over an open entry sends its own DELETE that %s: repo_create is still refused", async (name, err) => {
		const taken = iso(T0 - MINUTE);
		const h = rig([chainFixture({ deleteSent: [taken] })]);
		if (name !== "succeeds") goneAfterSend(h, err);
		await reserve(h);
		await deleteCall(h);
		expect(chainOf(h).delete.confirmed).not.toBeNull();
		expect(chainOf(h).deleteSent).toContain(taken);
		await expect(h.call({ action: "repo_create", ...TOKEN })).rejects.toThrow(OPEN_REFUSAL);
	});

	it("34: a crash before the DELETE went out, then a retry that is answered: repo_create needs the release, a day after the first", async () => {
		const crashed = iso(T0 - 60 * MINUTE);
		const h = rig([chainFixture({ delete: { attempted: crashed, confirmed: null, retries: 0 }, deleteSent: [crashed] })]);
		await reserve(h);
		await deleteCall(h);
		expect(chainOf(h).delete.confirmed).not.toBeNull();
		expect(chainOf(h).deleteSent).toEqual([crashed]);
		await expect(h.call({ action: "repo_create", ...TOKEN })).rejects.toThrow(
			new RegExp(`Ask root to check it after ${iso(Date.parse(crashed) + DAY).replace(/[.]/g, "\\.")}`)
		);
	});
});

describe("35, 36, 38, 39: abort and the archive", () => {
	const at = iso(T0 - 2 * DAY);
	const released = (over: Record<string, unknown> = {}) =>
		chainFixture({
			sessions: [longSession],
			movedOut: two,
			delete: { attempted: at, confirmed: null, retries: 0 },
			deleteSent: [at],
			deleteCleared: at,
			...over
		});

	it("35: a DELETE that GitHub refused leaves no entry, and abort moves back with no archive and no late line", async () => {
		const h = rig([chainFixture({ sessions: [longSession], movedOut: two })]);
		repoStays(h);
		fn(h.github.repoDelete).mockRejectedValue(await realError(answerWith(422)));
		await reserve(h);
		await expect(deleteCall(h)).rejects.toThrow(/the delete failed/);
		expect(chainOf(h).deleteSent ?? []).toEqual([]);
		h.clock.t += DAY;
		await h.call({ action: "abort", ...TOKEN });
		expect(fn(h.github.transferNode)).toHaveBeenCalledTimes(1);
		expect(issues(h)).toEqual([]);
		expect(manual(h)).not.toContain(LATE_LINE);
	});

	it("36: after the release, each issue is in this scrub's archive when its transfer is sent, the second one after `attempted` was cleared", async () => {
		const h = rig([released()]);
		archiveReads(h);
		fn(h.github.transferNode).mockImplementation(async () => {
			// The archive entry exists at the moment the request goes out.
			expect(issues(h).length).toBeGreaterThan(0);
			return { number: 9, fullName: NAME };
		});
		await h.call({ action: "abort", ...TOKEN });
		expect(issues(h).map((i) => i.originalNumber)).toEqual([1]);
		expect(chainOf(h).delete.attempted).toBeNull();
		await h.call({ action: "abort", ...TOKEN });
		expect(issues(h).map((i) => i.originalNumber)).toEqual([1, 2]);
		expect(issues(h).every((i) => i.movedBack === true && i.author === "example-user")).toBe(true);
		expect(chainOf(h).phase).toBe("aborted");
	});

	it("42: manual.md gets the line once in abort, however many issues go back", async () => {
		const h = rig([released()]);
		archiveReads(h);
		await h.call({ action: "abort", ...TOKEN });
		await h.call({ action: "abort", ...TOKEN });
		expect(count(manual(h), LATE_LINE)).toBe(1);
	});

	const reasons: Array<[string, (h: Harness) => void, RegExp]> = [
		[
			"the node doesn't resolve",
			(h) => fn(h.github.issueNodeById).mockResolvedValue(undefined),
			/could not be archived \(its node was not found\)/
		],
		[
			"the issue read fails",
			(h) => fn((h.github as unknown as { issueArchive: unknown }).issueArchive).mockRejectedValue(new Error("read failed")),
			/could not be archived \(read failed\)/
		],
		[
			"the issue read back is another one",
			(h) =>
				fn((h.github as unknown as { issueArchive: unknown }).issueArchive).mockImplementation(async (_n: string, number: number) => ({
					nodeId: "node-other",
					number,
					title: null,
					body: null,
					state: "open",
					createdAt: null,
					closedAt: null,
					labels: [],
					comments: []
				})),
			/could not be archived \(the issue read back is not the recorded one\)/
		],
		[
			"the archive write fails",
			(h) =>
				void vi.spyOn(h.store, "appendArchive").mockImplementation(() => {
					throw new Error("disk full");
				}),
			/could not be archived \(disk full\)/
		]
	];
	it.each(reasons)("38: %s: no transfer, no budget used, the issue still in holding", async (_name, breakIt, text) => {
		const h = rig([released()]);
		archiveReads(h);
		breakIt(h);
		await expect(h.call({ action: "abort", ...TOKEN })).rejects.toThrow(text);
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
		expect(chainOf(h).sessions[0]!.remaining.abortTransfers).toBe(3);
		expect(chainOf(h).movedOut["node-1"]!.resolution).toBe("in-holding");
	});

	it("38a: a broken archive file: refused naming the file and root, the file unchanged, and after it is moved aside the next call works", async () => {
		const h = rig([released()]);
		archiveReads(h);
		const file = h.store.archivePath(NAME, IDENTITY);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, "{ not json");
		await expect(h.call({ action: "abort", ...TOKEN })).rejects.toThrow(
			new RegExp(
				`^The archive ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} can't be read .* Ask root to look at that file and to move it aside`
			)
		);
		expect(readFileSync(file, "utf8")).toBe("{ not json");
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
		renameSync(file, `${file}.aside`);
		await h.call({ action: "abort", ...TOKEN });
		expect(fn(h.github.transferNode)).toHaveBeenCalledTimes(1);
	});

	it("39: the repo disappears between the archive and the transfer: refused, the issue stays in holding, and the text names the late delete", async () => {
		const h = rig([released()]);
		archiveReads(h);
		await h.call({ action: "abort", ...TOKEN });
		repoGone(h);
		await expect(h.call({ action: "abort", ...TOKEN })).rejects.toThrow(
			`the transfer back of #2 failed (the chain's old repo (id 11) is gone — the transfer back has nowhere to land. A delete of ${NAME} was sent at ${at} and GitHub didn't confirm it. It may have finished late. manual.md says how to restore the repo) — nothing was written, and the op is refunded`
		);
		expect(chainOf(h).movedOut["node-2"]!.resolution).toBe("in-holding");
	});

	it("39: without a `deleteSent` the text is today's", async () => {
		const h = rig([chainFixture({ sessions: [longSession], movedOut: two })]);
		repoGone(h);
		await expect(h.call({ action: "abort", ...TOKEN })).rejects.toThrow(
			"the transfer back of #1 failed (the chain's old repo (id 11) is gone — the transfer back has nowhere to land) — nothing was written, and the op is refunded"
		);
	});
});

describe("42: the late-delete line in repo_create, and never without a `deleteSent`", () => {
	const createSession = { ...longSession, declared: { create: 5 }, remaining: { create: 5 } };
	const run = async (over: Record<string, unknown>): Promise<string> => {
		const at = iso(T0 - 2 * DAY);
		const h = rig([
			chainFixture({ phase: "deleted", sessions: [createSession], delete: { attempted: at, confirmed: at, retries: 0 }, ...over })
		]);
		repoGone(h);
		await expect(h.call({ action: "repo_create", ...TOKEN })).rejects.toThrow();
		expect(fn(h.github.repoCreate)).toHaveBeenCalledTimes(1);
		return manual(h);
	};

	it("repo_create writes it, naming the one deleted last", async () => {
		const at = iso(T0 - 2 * DAY);
		const text = await run({ deleteSent: [at], deleteCleared: at });
		expect(count(text, LATE_LINE)).toBe(1);
		expect(text).toContain("Restore the one that was deleted last.");
	});

	it("repo_create without a `deleteSent` writes nothing of the kind", async () => {
		expect(await run({})).not.toContain(LATE_LINE);
	});

	it("a repo_create refused for its budget writes nothing", async () => {
		const at = iso(T0 - 2 * DAY);
		const h = rig([
			chainFixture({
				phase: "deleted",
				sessions: [longSession],
				delete: { attempted: at, confirmed: at },
				deleteSent: [at],
				deleteCleared: at
			})
		]);
		repoGone(h);
		await expect(h.call({ action: "repo_create", ...TOKEN })).rejects.toThrow(REACHED_BUDGET);
		expect(manual(h)).not.toContain(LATE_LINE);
	});
});

describe("41: a new chain for the same repo takes over the open entries", () => {
	const takenOver = (h: Harness, oldId: number, oldName: string) =>
		(h.service as unknown as { takenOverDeletes: (s: unknown, id: number, name: string) => Record<string, unknown> }).takenOverDeletes(
			h.readState(),
			oldId,
			oldName
		);
	const ended = (over: Record<string, unknown>) => chainFixture({ phase: "aborted", abortedAt: iso(T0), sessions: [], ...over });
	const a = iso(T0 - 3 * DAY);
	const b = iso(T0 - 2 * DAY);

	it("open entries are taken, for the same id and for the same name with a new id", () => {
		const h = rig([ended({ deleteSent: [a, b] })]);
		expect(takenOver(h, 11, NAME)).toEqual({ deleteSent: [a, b] });
		expect(takenOver(h, 99, NAME)).toEqual({ deleteSent: [a, b] });
		expect(takenOver(h, 99, "example-org/other")).toEqual({});
	});

	it("a released chain hands over its entries with the release", () => {
		const h = rig([ended({ deleteSent: [a], deleteCleared: b })]);
		expect(takenOver(h, 11, NAME)).toEqual({ deleteSent: [a], deleteCleared: b });
	});

	it("only the open ones count when some are released and some are not", () => {
		const h = rig([ended({ deleteSent: [a, b], deleteCleared: a })]);
		expect(takenOver(h, 11, NAME)).toEqual({ deleteSent: [b] });
	});

	it("the chain a batch draw opens takes them over", async () => {
		const h = harness({
			holdingRepo: HOLDING,
			chains: [ended({ deleteSent: [a] })],
			grants: [
				grantFixture({
					step: "open",
					items: [{ id: 11, name: NAME, status: "ready", destructionSet: chainFixture().destructionSet, budgets: { transfersOut: 1 } }]
				})
			]
		});
		await h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS });
		expect(h.readState().scrubs["scrub-1"]!.chains.at(-1)!.deleteSent).toEqual([a]);
	});

	it("the chain session_open opens takes them over", async () => {
		const h = rig([ended({ deleteSent: [a] })]);
		await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			scrubId: "scrub-1",
			budgets: { transfersOut: 1 },
			...ARGS
		});
		await h.call({ action: "session_open", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		expect(h.readState().scrubs["scrub-1"]!.chains.at(-1)!.deleteSent).toEqual([a]);
	});

	it("a chain that never sent a delete hands over nothing", () => {
		const h = rig([ended({})]);
		expect(takenOver(h, 11, NAME)).toEqual({});
	});
});

describe("44: clean-up of a finished or aborted chain", () => {
	const fixture = (): Array<Record<string, unknown>> => [
		chainFixture({ phase: "finished", finishedAt: iso(T0), sessions: [], deleteSent: [iso(T0 - DAY)] }),
		chainFixture({ oldId: 12, oldName: "example-org/plain", phase: "aborted", abortedAt: iso(T0), sessions: [], movedOut: {} })
	];
	const issue = (n: number) => ({
		originalNumber: n,
		nodeId: `node-${n}`,
		title: "t",
		body: "b",
		state: "open",
		createdAt: iso(T0),
		closedAt: null,
		labels: [],
		comments: [],
		archivedAt: iso(T0)
	});
	const names = (h: Harness) => h.readState().scrubs["scrub-1"]!.chains.map((c) => c.oldName);

	it.each([
		[31, [NAME]],
		[90, [NAME]],
		[91, []]
	] as Array<[number, string[]]>)(
		"day %i: a chain with a `deleteSent` leaves as expected, one without is gone from day 31 on",
		async (day, kept) => {
			const h = rig(fixture());
			h.store.appendArchive(NAME, issue(1), IDENTITY);
			h.clock.t = T0 + day * DAY;
			await h.store.prune();
			expect(names(h)).toEqual(kept.length > 0 ? [NAME] : []);
			expect(existsSync(h.store.archivePath(NAME, IDENTITY))).toBe(kept.length > 0);
		}
	);

	it("day 30: both stay", async () => {
		const h = rig(fixture());
		h.clock.t = T0 + 30 * DAY;
		await h.store.prune();
		expect(names(h)).toEqual([NAME, "example-org/plain"]);
	});
});

describe("the day said for a chain's archive", () => {
	it.each([
		["with a `deleteSent`", { deleteSent: [iso(T0 - DAY)] }, 90],
		["without one", {}, 30]
	])("is the day the clean-up takes it, %s", (_what, extra, days) => {
		const chain = chainFixture({ phase: "aborted", abortedAt: iso(T0), movedOut: {}, ...extra }) as unknown as ChainRecord;
		expect(archiveNotice(chain)?.until).toBe(iso(T0 + days * DAY).slice(0, 10));
	});
});

describe("the holding repo's count before the DELETE", () => {
	/** A reserved delete; `during` runs while the last count of the holding repo is read, which then answers `count`. */
	async function reserved(chains: Array<Record<string, unknown>>, count: number, during: (movedOut: Record<string, unknown>) => void) {
		const h = rig(chains);
		await reserve(h);
		fn(h.github.holdingIssues).mockImplementation(async () => {
			await h.store.run(() => {
				const read = h.store.read();
				if (!read.ok) throw new Error("state unreadable");
				const state = structuredClone(read.state);
				during(state.scrubs["scrub-1"]!.chains[0]!.movedOut as Record<string, unknown>);
				h.store.write(state);
			});
			return count;
		});
		return h;
	}

	it("a record saved while GitHub counts is counted", async () => {
		const h = await reserved([chainFixture()], 2, (movedOut) => {
			movedOut["node-2"] = { originalNumber: 2, resolution: "in-holding" };
		});
		await expect(deleteCall(h)).resolves.toBeDefined();
		expect(fn(h.github.repoDelete)).toHaveBeenCalledTimes(1);
	});

	it("the holding repo is counted after the repo's issues and before its highest number", async () => {
		const h = rig([chainFixture()]);
		await reserve(h);
		await deleteCall(h);
		const last = (mock: unknown): number => fn(mock).mock.invocationCallOrder.at(-1)!;
		expect(fn(h.github.holdingIssues)).toHaveBeenCalled();
		expect(last(h.github.allIssues)).toBeLessThan(last(h.github.holdingIssues));
		expect(last(h.github.holdingIssues)).toBeLessThan(last(h.github.maxIssueNumber));
	});
});

describe("the retention audit line", () => {
	it("says 90 days for a chain with an unanswered DELETE and 30 for one without", async () => {
		const ended = (days: number) => ({ phase: "aborted", abortedAt: iso(T0 - days * DAY), sessions: [], movedOut: {} });
		const h = rig([
			chainFixture({ ...ended(91), deleteSent: [iso(T0 - 92 * DAY)] }),
			chainFixture({ ...ended(31), oldId: 12, oldName: "example-org/other", nonce: "nonce-2" })
		]);
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		await h.call({ action: "pending" });
		const lines = log.mock.calls.map((c) => String(c[0]));
		log.mockRestore();
		expect(lines.filter((l) => l.includes(`scrub chain ${NAME} passed its 90-day retention`))).toHaveLength(1);
		expect(lines.filter((l) => l.includes("scrub chain example-org/other passed its 30-day retention"))).toHaveLength(1);
	});
});

describe("an entry taken over onto a chain that has only its snapshot", () => {
	it("abort with the repo gone says an earlier scrub's delete finished, and names retire", async () => {
		const h = rig([chainFixture({ phase: "snapshotted", movedOut: {}, deleteSent: [iso(T0 - 2 * DAY)] })]);
		repoGone(h);
		await expect(h.call({ action: "abort", ...TOKEN })).rejects.toThrow(
			/a delete that an earlier scrub of it sent at .* has finished\..*sudo gh-broker scrub retire example-org\/repo\. Nothing was moved\.$/
		);
	});
});

describe("an open DELETE on another chain of the scrub", () => {
	it("is named by the holding repo's refusal, so no issue is moved back into a repo that may go", async () => {
		const at = iso(T0 - MINUTE);
		const h = rig([
			chainFixture(),
			chainFixture({
				oldId: 12,
				oldName: "example-org/other",
				nonce: "nonce-2",
				phase: "aborted",
				movedOut: {},
				sessions: [],
				deleteSent: [at]
			})
		]);
		fn(h.github.holdingIssues).mockResolvedValue(3);
		await expect(reserve(h)).rejects.toThrow(
			`A delete of example-org/other was sent at ${at} and GitHub didn't confirm it. Don't transfer anything back to it before ${iso(Date.parse(at) + DAY)}.`
		);
	});
});

describe("abort after an earlier transfer back arrived", () => {
	it("says where the issue is instead of calling it safe in the holding repo", async () => {
		const at = iso(T0 - 2 * DAY);
		const h = rig([
			chainFixture({
				sessions: [longSession],
				movedOut: two,
				delete: { attempted: at, confirmed: null, retries: 0 },
				deleteSent: [at],
				deleteCleared: at
			})
		]);
		repoStays(h);
		fn(h.github.issueNodeById).mockImplementation(async (nodeId: string) => ({ nodeId, number: 1, repoDatabaseId: 11 }));
		await expect(h.call({ action: "abort", ...TOKEN })).rejects.toThrow(
			/^Issue #1 is not in the holding repo: it is back in example-org\/repo \(an earlier transfer arrived\)\. Nothing was moved\. .*sudo gh-broker scrub retire example-org\/repo\.$/
		);
		expect(fn(h.github.transferNode)).not.toHaveBeenCalled();
	});
});

describe("abort's line about a late DELETE", () => {
	const released = (abortTransfers: number) => {
		const at = iso(T0 - 2 * DAY);
		return chainFixture({
			sessions: [{ ...longSession, remaining: { abortTransfers } }],
			movedOut: two,
			delete: { attempted: at, confirmed: null, retries: 0 },
			deleteSent: [at],
			deleteCleared: at
		});
	};

	it("is not written when the budget lets nothing move", async () => {
		const h = rig([released(0)]);
		repoStays(h);
		archiveReads(h);
		await expect(h.call({ action: "abort", ...TOKEN })).rejects.toThrow(/abortTransfers/);
		expect(manual(h)).not.toContain(LATE_LINE);
	});

	it("is not written again by a retry after a transfer with no answer", async () => {
		const h = rig([released(3)]);
		repoStays(h);
		archiveReads(h);
		fn(h.github.transferNode).mockRejectedValue(await noAnswer());
		await expect(h.call({ action: "abort", ...TOKEN })).rejects.toThrow();
		h.clock.t += 10 * MINUTE;
		await expect(h.call({ action: "abort", ...TOKEN })).rejects.toThrow();
		expect(count(manual(h), LATE_LINE)).toBe(1);
	});
});

describe("a refused DELETE whose entry cannot be taken off", () => {
	it("still reports GitHub's answer", async () => {
		const h = rig([chainFixture()]);
		repoStays(h);
		const refused = await realError(answerWith(422));
		fn(h.github.repoDelete).mockImplementation(async () => {
			vi.spyOn(h.store, "write").mockImplementationOnce(() => {
				throw new Error("disk full");
			});
			throw refused;
		});
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		await reserve(h);
		await expect(deleteCall(h)).rejects.toThrow(/the delete failed \(.*status 422/);
		errors.mockRestore();
		expect(chainOf(h).deleteSent).toHaveLength(1);
	});

	const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

	/** A DELETE GitHub refuses, with another writer in before the next `times` saves. Returns what the call said. */
	async function refusedWhileWritten(times: number) {
		const h = rig([chainFixture()]);
		repoStays(h);
		const refused = await realError(answerWith(422));
		fn(h.github.repoDelete).mockImplementation(async () => {
			const write = h.store.write.bind(h.store);
			let left = times;
			vi.spyOn(h.store, "write").mockImplementation((state, lines) => {
				if (left > 0) {
					left--;
					writeScrubFile(h.statePath, h.readState(), owner);
				}
				write(state, lines);
			});
			throw refused;
		});
		await reserve(h);
		const said = await deleteCall(h).then(
			() => "",
			(err: Error) => err.message
		);
		return { said, h };
	}

	it("takes the entry off on the second try", async () => {
		const { said, h } = await refusedWhileWritten(1);
		expect(said).toContain("the delete failed");
		expect(said).not.toContain("could not be taken off");
		expect(chainOf(h).deleteSent).toEqual([]);
	});

	it("names the entry and root's way out when it can't be taken off", async () => {
		const { said, h } = await refusedWhileWritten(2);
		const [sent] = chainOf(h).deleteSent ?? [];
		expect(said).toContain(`The entry of this DELETE, sent ${sent}, could not be taken off the chain`);
		expect(said).toContain(`sudo gh-broker scrub resolve ${NAME} delete.`);
	});
});
