/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-private-first.test.vitest.mts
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

/** A public original is made private, after the owner's approval, before any issue moves out of it. */

import { describe, it, expect, vi, afterAll } from "vitest";
import { chainFixture, cleanHarnessDirs, grantFixture, harness, iso, T0 } from "./scrub-batch-harness.mts";
import * as walk from "./helpers/scrub-advance-harness.mts";
import { NO_SETTINGS } from "./helpers/scrub-settings.mts";
import { scrubGithub } from "../src/scrub/github.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";

afterAll(cleanHarnessDirs);

const REPO = "example-org/repo";
const OTHER = "example-org/clean";
const RULES = "rules.branch-protection";
const TOKEN = { scrubToken: "tok-1" };
const ARGS = { session: "sess-1", ...TOKEN };
const OPEN = {
	action: "reserve",
	kind: "open",
	owner: "example-org",
	repo: "repo",
	scrubId: "scrub-1",
	budgets: { transfersOut: 10 },
	...ARGS
};
const COST = "This repo is public. When its session opens, the broker makes it private, before any issue moves.";
const LOST = "Branch protection — could not be read. If there is any, it is gone for good once the repo is private.";
const APPROVED = { approved: iso(T0) };
const ASKED = { approved: iso(T0), asked: iso(T0 - 60_000) };

const rules = (...patterns: string[]) => ({ value: patterns.map((pattern) => ({ pattern })) });
const UNREAD = { unread: { why: "forbidden" }, needs: "Administration" };
const failure = (status: number, headers: Record<string, string> = {}): Error =>
	Object.assign(new Error(`GitHub says ${status}`), { status, response: { status, headers } });
const snapshot = (protection: unknown = rules()) => ({
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
	issueState: {},
	settings: { ...NO_SETTINGS, [RULES]: protection },
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
});
const FIVE = { transfersOut: 2, snapshot: 2, abortTransfers: 2 };
const session = { openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: FIVE, remaining: FIVE, globalShare: 500 };

type Live = { private?: boolean; fork?: boolean };
const rejects = (error: Error) => async (): Promise<never> => {
	throw error;
};
const inHolding = { "node-1": { originalNumber: 1, resolution: "in-holding" as const } };
const DELETED = { delete: { attempted: iso(T0), confirmed: iso(T0) }, create: { attempted: iso(T0), confirmed: iso(T0) }, newId: 42 };

/** Rewrites the saved state. */
const edit = (h: { readState: () => unknown; statePath: string }, change: (state: any) => void): void => {
	const state: any = structuredClone(h.readState());
	change(state);
	writeScrubFile(h.statePath, state, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
};

/** The batch harness, with what GitHub says of the repo and the three calls of the switch. */
function world(live: Live = { private: false }, chains: Array<Record<string, unknown>> = [], grants: Array<Record<string, unknown>> = []) {
	const h = harness({ chains, grants });
	const now: Record<string, Live> = { [REPO]: { ...live }, [OTHER]: { private: false } };
	const identity = vi.fn(async (name: string) =>
		now[name] ? { id: name === REPO ? 11 : 12, fullName: name, ownerType: "Organization", ...now[name] } : undefined
	);
	const makePrivate = vi.fn(async (name: string): Promise<void> => {
		now[name]!.private = true;
	});
	const readProtection = vi.fn(async (): Promise<unknown> => rules());
	const mayChangeVisibility = vi.fn(async (): Promise<boolean | undefined> => true);
	const readSnapshot = vi.fn(async () => snapshot());
	const allIssues = vi.fn(async () => ({ count: 1, lowest: 4 }));
	Object.assign(h.github, { identity, makePrivate, readProtection, mayChangeVisibility, readSnapshot, allIssues });
	const chain = (name = REPO): any => (h.readState().scrubs["scrub-1"] as any).chains.find((c: any) => c.oldName === name);
	const reserve = (over: Record<string, unknown> = {}): Promise<any> => h.call({ ...OPEN, ...over });
	const open = (): Promise<any> => h.call({ action: "session_open", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
	const act = (action: string, over: Record<string, unknown> = {}): Promise<any> => h.call({ action, ...TOKEN, ...over });
	return { h, live: now[REPO]!, now, identity, makePrivate, readProtection, mayChangeVisibility, readSnapshot, chain, reserve, open, act };
}

/** A snapshotted chain whose approval covers the switch. */
const approved = (over: Record<string, unknown> = {}): Record<string, unknown> =>
	chainFixture({ phase: "snapshotted", movedOut: {}, snapshot: snapshot(), sessions: [session], private: APPROVED, ...over });

/** The refusal's text; empty when the call didn't refuse. */
const refusal = (call: Promise<unknown>): Promise<string> =>
	call.then(
		() => "",
		(err: unknown) => (err as Error).message
	);

/** A batch of two openings, approved. */
async function batch(t: ReturnType<typeof world>): Promise<(repo: string) => Promise<any>> {
	const items = ["repo", "clean"].map((repo) => ({ owner: "example-org", repo, budgets: { transfersOut: 1 } }));
	await t.h.call({ action: "reserve", kind: "batch", step: "open", scrubId: "scrub-1", items, ...ARGS });
	const { grantId } = (await t.act("batch_approve", { reservationId: t.h.readState().reservation!.id, otp: "123456", ...ARGS })) as any;
	return (repo: string) => t.act("batch_draw", { grantId, owner: "example-org", repo, ...ARGS });
}

describe("an opening of a public repo", () => {
	it("says the cost, then makes it private after the snapshot and the note", async () => {
		const t = world();
		const seen: unknown[] = [];
		t.makePrivate.mockImplementation(async () => {
			seen.push({ note: t.chain().private.asked !== undefined, saved: t.chain().snapshot !== null });
			t.live.private = true;
		});
		expect((await t.reserve()).summary.join("\n")).toContain(COST);
		const out = await t.open();
		expect(t.makePrivate.mock.calls).toEqual([[REPO]]);
		expect(seen).toEqual([{ note: true, saved: true }]);
		expect(t.readProtection.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(t.readSnapshot.mock.invocationCallOrder[0]!);
		expect(t.chain().private).toMatchObject({ approved: expect.any(String), asked: expect.any(String), at: expect.any(String) });
		expect(out).not.toHaveProperty("visibility");
	});

	it("does the same in a batch's draw", async () => {
		const t = world();
		const draw = await batch(t);
		await draw("repo");
		expect(t.makePrivate.mock.calls).toEqual([[REPO]]);
		expect(t.chain().private?.at).toBeDefined();
	});

	it("is refused at a draw when the repo became a public fork", async () => {
		const t = world();
		const draw = await batch(t);
		t.live.fork = true;
		expect(await refusal(draw("repo"))).toContain("GitHub can't make a public fork private");
		expect(t.makePrivate).not.toHaveBeenCalled();
	});

	it("says only what happens if a private repo is made public, and sends nothing", async () => {
		const t = world({ private: true });
		expect((await t.reserve()).summary.join("\n")).toContain("If somebody makes it public during the scrub, the broker makes it private");
		await t.open();
		expect(t.makePrivate).not.toHaveBeenCalled();
		expect(t.chain().private?.asked).toBeUndefined();
	});

	it("is refused before the code when the repo turned public after the reserve", async () => {
		const t = world({ private: true });
		await t.reserve();
		t.live.private = false;
		expect(await refusal(t.open())).toContain("the approval didn't say what making it private costs. Reserve again.");
		expect(t.h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(t.makePrivate).not.toHaveBeenCalled();
	});

	it("sends nothing when the snapshot fails", async () => {
		const t = world();
		await t.reserve();
		t.readSnapshot.mockRejectedValue(new Error("read down"));
		expect(await refusal(t.open())).toContain("read down");
		expect(t.makePrivate).not.toHaveBeenCalled();
	});

	it("is switched by settings_snapshot when the opening couldn't", async () => {
		const t = world({ private: false }, [approved({ phase: "open", snapshot: null })]);
		await t.act("settings_snapshot");
		expect(t.makePrivate.mock.calls).toEqual([[REPO]]);
	});
});

describe("GitHub's answer to the switch", () => {
	const answer = async (send: (t: ReturnType<typeof world>) => Promise<void>) => {
		const t = world();
		t.makePrivate.mockImplementation(async () => send(t));
		await t.reserve();
		let out: any;
		const text = await refusal(t.open().then((o) => (out = o)));
		return { t, out, text };
	};

	it.each([422, 403])("ends the chain on %s with nothing moved, and keeps the lock", async (status) => {
		const { t, text } = await answer(rejects(failure(status)));
		expect(text).toContain(`GitHub refused to make ${REPO} private`);
		expect(text).toContain("No issue had moved, so its scrub ended.");
		expect(text).toContain("lock_release releases the holding lock.");
		expect(t.chain().phase).toBe("aborted");
		expect(t.chain().private?.asked).toBeUndefined();
		expect((t.h.readState().scrubs["scrub-1"] as any).holdingLock).toMatchObject({ scrubId: "scrub-1" });
	});

	it.each<[string, () => Promise<void>]>([
		["a rate limit", rejects(failure(403, { "x-ratelimit-remaining": "0" }))],
		["a secondary rate limit", rejects(failure(403, { "retry-after": "60" }))],
		["no answer", rejects(new Error("socket closed"))],
		["an answer that changed nothing", async () => {}]
	])("keeps the chain and the note after %s with the repo still public", async (_name, send) => {
		const { t, out } = await answer(send);
		expect(out.visibility).toContain(`${REPO} still doesn't read as private`);
		expect(out.visibility).toContain("The next issue_transfer_out tries again.");
		expect(t.chain().phase).toBe("snapshotted");
		expect(t.chain().private.asked).toBeDefined();
		expect(t.chain().private?.at).toBeUndefined();
	});

	it("counts what the repo reads as when there was no answer", async () => {
		const { t, out } = await answer(async (w) => {
			w.live.private = true;
			throw new Error("socket closed");
		});
		expect(out).not.toHaveProperty("visibility");
		expect(t.chain().private?.at).toBeDefined();
	});

	it("ends only the refused chain of a batch", async () => {
		const t = world();
		t.makePrivate.mockImplementation(async (name: string) => {
			if (name === REPO) throw failure(422);
			t.now[name]!.private = true;
		});
		const draw = await batch(t);
		expect(await refusal(draw("repo"))).toContain("its scrub ended");
		await draw("clean");
		expect(t.chain().phase).toBe("aborted");
		expect(t.chain(OTHER).private.at).toBeDefined();
	});

	it("ends nothing when an issue has moved", async () => {
		const t = world({ private: false }, [approved({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } })]);
		t.makePrivate.mockRejectedValue(failure(422));
		expect(await refusal(t.act("issue_transfer_out"))).toContain(`GitHub refused to make ${REPO} private`);
		expect(t.chain().phase).toBe("snapshotted");
		expect(t.h.github.transferIssueToHolding).not.toHaveBeenCalled();
	});
});

describe("before an issue moves out", () => {
	it("makes a public repo private first, and keeps since when", async () => {
		const t = world({ private: false }, [approved({ private: ASKED })]);
		await t.act("issue_transfer_out");
		const sent = (t.h.github.transferIssueToHolding as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!;
		expect(t.makePrivate.mock.invocationCallOrder[0]!).toBeLessThan(sent);
		expect(t.chain().private).toMatchObject({ asked: ASKED.asked, at: expect.any(String) });
	});

	it("sends no switch for a repo that reads as private, and claims none", async () => {
		const t = world({ private: true }, [approved({ private: ASKED })]);
		await t.act("issue_transfer_out");
		expect(t.makePrivate).not.toHaveBeenCalled();
		expect(t.chain().private?.at).toBeUndefined();
	});

	it.each<[string, Live, Record<string, unknown>, string]>([
		["a chain without the approval", { private: false }, { private: undefined }, "Reserve a further session"],
		["a repo GitHub says neither of", {}, {}, `Can't tell whether ${REPO} is private`],
		["a public fork", { private: false, fork: true }, {}, "is a public fork"]
	])("is refused for %s", async (_name, live, over, words) => {
		const t = world(live, [approved(over)]);
		expect(await refusal(t.act("issue_transfer_out"))).toContain(words);
		expect(t.makePrivate).not.toHaveBeenCalled();
		expect(t.h.github.transferIssueToHolding).not.toHaveBeenCalled();
	});

	it("is refused at the last look, before anything is recorded or spent", async () => {
		const t = world({ private: true }, [approved()]);
		t.identity.mockResolvedValueOnce({ id: 11, fullName: REPO, ownerType: "Organization", private: true });
		t.identity.mockResolvedValue({ id: 11, fullName: REPO, ownerType: "Organization", private: false });
		const text = await refusal(t.act("issue_transfer_out"));
		expect(text).toContain(`${REPO} doesn't read as private any more`);
		expect(text).toContain("Nothing was sent; try again.");
		expect(t.h.github.transferIssueToHolding).not.toHaveBeenCalled();
		expect(t.chain().sessions[0].remaining.transfersOut).toBe(2);
	});
});

describe("a move out that is stopped", () => {
	const locked = (t: ReturnType<typeof world>) => {
		const gh = t.h.github as any;
		gh.issueNode = vi.fn(async () => ({ nodeId: "node-4", repoId: 11, createdAt: iso(T0), lock: { reason: "resolved" } }));
		gh.unlockIssue = vi.fn(async () => {});
		gh.lockIssue = vi.fn(async () => {});
		return gh;
	};

	it("at the look after the unlock locks the issue again, gives the op back and leaves no record", async () => {
		const t = world({ private: true }, [approved()]);
		const gh = locked(t);
		const still = { id: 11, fullName: REPO, ownerType: "Organization", private: true };
		t.identity.mockResolvedValueOnce(still).mockResolvedValueOnce(still);
		t.identity.mockResolvedValue({ id: 11, fullName: REPO, ownerType: "Organization", private: false });
		expect(await refusal(t.act("issue_transfer_out"))).toContain("doesn't read as private any more");
		expect(gh.lockIssue).toHaveBeenCalledWith(REPO, 4, "resolved");
		expect(t.chain().movedOut).toEqual({});
		expect(t.chain().sessions[0].remaining.transfersOut).toBe(2);
	});

	it("by a halt during the look after the unlock gets no request", async () => {
		const t = world({ private: true }, [approved()]);
		locked(t);
		const still = { id: 11, fullName: REPO, ownerType: "Organization", private: true };
		t.identity.mockResolvedValueOnce(still).mockResolvedValueOnce(still);
		t.identity.mockImplementation(async () => {
			edit(t.h, (s) => (s.scrubs["scrub-1"].chains[0].halt = { at: iso(T0), reason: "a squatter", kind: "squat" }));
			return still;
		});
		expect(await refusal(t.act("issue_transfer_out"))).toContain("the chain is halted");
		expect(t.h.github.transferIssueToHolding).not.toHaveBeenCalled();
	});

	it("is not sent again for an older chain without the approval", async () => {
		const open = { movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding" } }, transfers: { "node-4": iso(T0) } };
		const t = world({ private: false }, [approved({ private: undefined, ...open })]);
		(t.h.github as any).issueNodeById = vi.fn(async () => ({ nodeId: "node-4", number: 4, repoDatabaseId: 11 }));
		expect(await refusal(t.act("issue_transfer_out"))).toContain("Reserve a further session");
		expect(t.h.github.transferIssueToHolding).not.toHaveBeenCalled();
	});
});

describe("abort with a move out that got no answer", () => {
	it.each<[string, number, boolean, string, number]>([
		["switches, then sends it again", 11, false, "", 1],
		["names GitHub's refusal of the switch, with the issue still there", 11, true, `GitHub refused to make ${REPO} private`, 0],
		["records an issue that had arrived, though GitHub refuses the switch", 2, true, `GitHub refused to make ${REPO} private`, 0]
	])("%s", async (_name, repo, refuses, words, sends) => {
		const open = { movedOut: { "pending:node-4": { originalNumber: 4, resolution: "in-holding" } }, transfers: { "node-4": iso(T0) } };
		const t = world({ private: false }, [approved(open)]);
		(t.h.github as any).issueNodeById = vi.fn(async () => ({ nodeId: "node-4", number: 4, repoDatabaseId: repo }));
		if (refuses) t.makePrivate.mockRejectedValue(failure(403));
		const text = await refusal(t.act("abort"));
		if (words) expect(text).toContain(words);
		else expect(text).toBe("");
		expect(t.makePrivate).toHaveBeenCalled();
		expect(t.h.github.transferIssueToHolding).toHaveBeenCalledTimes(sends);
		if (repo === 2) expect(Object.keys(t.chain().movedOut)).toEqual(["node-4"]);
	});
});

describe("before an issue moves back", () => {
	it("abort makes the original private again", async () => {
		const t = world({ private: false }, [approved({ phase: "moved-out", movedOut: inHolding })]);
		(t.h.github as any).issueNodeById = vi.fn(async (nodeId: string) => ({ nodeId, number: 31, repoDatabaseId: 2 }));
		expect(await refusal(t.act("abort"))).toBe("");
		expect(t.makePrivate.mock.calls).toEqual([[REPO]]);
		expect(t.h.github.transferNode).toHaveBeenCalled();
	});

	it("issue_transfer_back makes the recreated repo private, with no note", async () => {
		const h = walk.harness(walk.scrubFixture([walk.chainFixture({ movedOut: inHolding, private: APPROVED } as never)]));
		const live = { private: false };
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ id: 42, fullName: REPO, ...live }));
		const makePrivate = vi.fn(async () => {
			live.private = true;
		});
		Object.assign(h.github, { makePrivate });
		expect(await refusal(h.call(walk.actionArgs({ action: "issue_transfer_back", originalNumber: 1 })))).toBe("");
		expect(makePrivate.mock.calls).toEqual([[REPO]]);
		expect((h.readState().scrubs["scrub-1"]!.chains[0] as any).private).toEqual(APPROVED);
	});

	it.each<[string, Record<string, unknown>, boolean]>([
		["switches for a move that is out and still in holding, then sends it", { transfers: { "node-1": iso(T0) } }, false],
		["sends no switch for a chain ended while the slot was waited for", {}, true]
	])("issue_transfer_back %s", async (_name, over, ends) => {
		const h = walk.harness(walk.scrubFixture([walk.chainFixture({ movedOut: inHolding, private: APPROVED, ...over } as never)]));
		const live = { private: false };
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ id: 42, fullName: REPO, ...live }));
		const makePrivate = vi.fn(async () => {
			live.private = true;
		});
		Object.assign(h.github, { makePrivate });
		if (ends)
			(h.service as any).pacer = {
				acquire: async () => edit(h, (s) => Object.assign(s.scrubs["scrub-1"].chains[0], { phase: "aborted", abortedAt: iso(T0) }))
			};
		const budgets = () => (h.readState().scrubs["scrub-1"]!.chains[0] as any).sessions.at(-1).remaining;
		const before = budgets();
		const text = await refusal(h.call(walk.actionArgs({ action: "issue_transfer_back", originalNumber: 1 })));
		expect(makePrivate).toHaveBeenCalledTimes(ends ? 0 : 1);
		expect(h.github.transferNode).toHaveBeenCalledTimes(ends ? 0 : 1);
		if (ends) expect(text).toContain("is no longer open");
		else expect(text).toBe("");
		expect(budgets()).toEqual(before);
	});
});

describe("a further session", () => {
	it.each([undefined, APPROVED])("leaves a recreated public repo public, its record %o", async (record) => {
		const t = world({ private: false }, [approved({ phase: "created", sessions: [], private: record, ...DELETED })]);
		t.identity.mockResolvedValue({ id: 42, fullName: REPO, ownerType: "Organization", private: false });
		await t.reserve({ continuation: true, budgets: { rebuilds: 3 } });
		await t.open();
		expect(t.chain().sessions).toHaveLength(1);
		expect(t.makePrivate).not.toHaveBeenCalled();
		expect(t.chain().private).toEqual(record);
	});

	it("opens where only owners may change it, with issues in holding, and says so", async () => {
		const t = world({ private: false }, [approved({ phase: "moved-out", movedOut: inHolding, sessions: [] })]);
		t.mayChangeVisibility.mockResolvedValue(false);
		t.makePrivate.mockRejectedValue(failure(403));
		expect((await t.reserve({ continuation: true })).summary.join("\n")).toContain("the scrub token may not do that");
		expect((await t.open()).visibility).toContain(`GitHub refused to make ${REPO} private`);
		expect(t.chain().phase).toBe("moved-out");
	});

	it("takes no approval from a reservation an older version saved", async () => {
		const t = world({ private: true });
		await t.reserve();
		edit(t.h, (s) => delete s.reservation.private);
		await t.open();
		expect(t.chain().private).toBeUndefined();
	});
});

describe("the end of a refused chain", () => {
	it.each<[string, Record<string, unknown>, string, string]>([
		["drops its ready batch item", {}, "aborted", "dropped"],
		["is not made while a delete can still finish", { deleteSent: [iso(T0)] }, "snapshotted", "ready"]
	])("%s", async (_name, over, phase, status) => {
		const t = world({ private: false }, [approved(over)], [grantFixture()]);
		t.makePrivate.mockRejectedValue(failure(422));
		await refusal(t.act("issue_transfer_out"));
		expect(t.makePrivate).toHaveBeenCalled();
		expect(t.chain().phase).toBe(phase);
		expect((t.h.readState() as any).grants[0].items[0].status).toBe(status);
	});

	it("is not made after a 422 when the repo can't be read, and the note stays", async () => {
		const t = world({ private: false }, [approved()]);
		t.makePrivate.mockImplementation(async () => {
			t.live.private = undefined as never;
			throw failure(422);
		});
		expect(await refusal(t.act("issue_transfer_out"))).toContain("still doesn't read as private");
		expect(t.chain()).toMatchObject({ phase: "snapshotted", private: { asked: expect.any(String) } });
	});
});

describe("the note of the switch", () => {
	it("stays after a refusal when another call switched meanwhile", async () => {
		const t = world({ private: false }, [approved({ movedOut: inHolding })]);
		t.makePrivate.mockImplementation(async () => {
			edit(t.h, (s) => (s.scrubs["scrub-1"].chains[0].private.at = iso(T0)));
			throw failure(422);
		});
		await refusal(t.act("issue_transfer_out"));
		expect(t.chain().private).toMatchObject({ asked: expect.any(String), at: iso(T0) });
	});

	it.each(["aborted", "halted"])("is not followed by a request for a chain %s while the slot was waited for", async (how) => {
		const t = world({ private: false }, [approved()]);
		const change = (chain: any) =>
			how === "aborted"
				? Object.assign(chain, { phase: how, abortedAt: iso(T0) })
				: (chain.halt = { at: iso(T0), reason: "a squatter", kind: "squat" });
		(t.h.service as any).pacer = { acquire: async () => edit(t.h, (s) => change(s.scrubs["scrub-1"].chains[0])) };
		const text = await refusal(t.act("issue_transfer_out"));
		expect(text).toContain(how === "aborted" ? "is no longer open" : "the chain is halted");
		expect(t.makePrivate).not.toHaveBeenCalled();
	});

	it("that couldn't be saved afterwards leaves the session open, and nothing is sent again", async () => {
		const t = world();
		await t.reserve();
		const write = t.h.store.write.bind(t.h.store);
		const failing = vi.spyOn(t.h.store, "write").mockImplementation((state: any) => {
			if (state.scrubs["scrub-1"].chains.some((c: any) => c.private?.at)) throw new Error("disk full");
			write(state);
		});
		expect((await t.open()).visibility).toContain("disk full");
		failing.mockRestore();
		await t.act("issue_transfer_out");
		expect(t.makePrivate).toHaveBeenCalledTimes(1);
	});

	it("writes one audit row for the request, also when it fails", async () => {
		const printed: string[] = [];
		const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => void printed.push(String(line)));
		const t = world({ private: false }, [approved()]);
		t.makePrivate.mockRejectedValue(failure(422));
		await refusal(t.act("issue_transfer_out"));
		log.mockRestore();
		expect(printed.filter((line) => line.includes("made the repo private"))).toHaveLength(1);
	});
});

describe("the reserve of an opening", () => {
	const items = [{ owner: "example-org", repo: "repo", budgets: { transfersOut: 1 } }];
	it.each<[string, Record<string, unknown>]>([
		["single", OPEN],
		["batch", { action: "reserve", kind: "batch", step: "open", scrubId: "scrub-1", items, ...ARGS }]
	])("refuses a public fork: %s", async (_name, args) => {
		const t = world({ private: false, fork: true });
		expect(await refusal(t.h.call(args))).toContain("GitHub can't make a public fork private");
		expect(t.h.readState().reservation).toBeNull();
	});

	it("refuses a fork GitHub says neither of", async () => {
		const t = world({ fork: true });
		expect(await refusal(t.reserve())).toContain("a fork, is public or private");
	});

	it("takes a private fork", async () => {
		const t = world({ private: true, fork: true });
		await expect(t.reserve()).resolves.toHaveProperty("summary");
	});

	it("is refused when the token may not change what is public", async () => {
		const t = world();
		t.mayChangeVisibility.mockResolvedValue(false);
		expect(await refusal(t.reserve())).toContain("lets only its owners change whether a repo is public");
		expect(t.h.readState().reservation).toBeNull();
	});

	it.each<[string, () => Promise<undefined>]>([
		["GitHub doesn't say", async () => undefined],
		["the read fails", rejects(failure(403))]
	])("says so when whether it may couldn't be read: %s", async (_name, read) => {
		const t = world();
		t.mayChangeVisibility.mockImplementation(read);
		expect((await t.reserve()).summary.join("\n")).toContain("Whether the scrub token may do that couldn't be read.");
	});

	it("refuses unread branch protection that isn't named", async () => {
		const t = world();
		t.readProtection.mockResolvedValue(UNREAD);
		expect(await refusal(t.reserve())).toContain(`reserve with unread: ["${RULES}"]`);
		expect(t.h.readState().reservation).toBeNull();
	});

	it("takes it named, says what is lost, and switches", async () => {
		const t = world();
		t.readProtection.mockResolvedValue(UNREAD);
		t.readSnapshot.mockResolvedValue(snapshot(UNREAD) as never);
		await expect(t.reserve({ unread: [RULES] })).resolves.toMatchObject({
			summary: expect.arrayContaining([expect.stringContaining(LOST)])
		});
		await t.open();
		expect(t.chain().private.unread).toEqual([RULES]);
		expect(t.makePrivate.mock.calls).toEqual([[REPO]]);
	});

	it.each<[string, Live, string[], string]>([
		["named but readable", { private: false }, [RULES], "was read; leave it out"],
		["another setting", { private: false }, ["repo.topics"], 'takes "rules.branch-protection" only'],
		["a repo that isn't public", { private: true }, [RULES], "only for a public repo's branch protection"]
	])("refuses unread for %s", async (_name, live, unread, words) => {
		const t = world(live);
		expect(await refusal(t.reserve({ unread }))).toContain(words);
		expect(t.h.readState().reservation).toBeNull();
	});
});

describe("branch protection right before the switch", () => {
	const open = async (t: ReturnType<typeof world>) => {
		await t.reserve();
		return t.open();
	};

	it("that can't be read stops it", async () => {
		const t = world();
		t.readProtection.mockResolvedValueOnce(rules()).mockResolvedValue(UNREAD);
		expect((await open(t)).visibility).toContain("its branch protection could not be read");
		expect(t.makePrivate).not.toHaveBeenCalled();
		expect(t.chain().private?.asked).toBeUndefined();
	});

	it("that changed is saved and named, and the next call switches", async () => {
		const t = world();
		t.readProtection.mockResolvedValue(rules("main"));
		expect((await open(t)).visibility).toContain("branch protection changed since it was read (main)");
		expect(t.makePrivate).not.toHaveBeenCalled();
		expect(t.chain().snapshot.settings[RULES]).toEqual(rules("main"));
		await t.act("issue_transfer_out");
		expect(t.makePrivate.mock.calls).toEqual([[REPO]]);
	});

	it("is not believed when the repo was made private while it was read", async () => {
		const t = world({ private: false }, [approved({ snapshot: snapshot(rules("main")) })]);
		t.readProtection.mockImplementation(async () => {
			t.live.private = true;
			return rules();
		});
		await t.act("issue_transfer_out");
		expect(t.makePrivate).not.toHaveBeenCalled();
		expect(t.chain().snapshot.settings[RULES]).toEqual(rules("main"));
	});

	it("that was named as unread stays unread after a retake's empty list", async () => {
		const t = world({ private: true }, [approved({ private: ASKED, snapshot: snapshot(UNREAD) })]);
		t.readSnapshot.mockResolvedValue(snapshot() as never);
		await t.act("settings_snapshot");
		expect(t.chain().snapshot.settings[RULES]).toEqual(UNREAD);
	});

	it("keeps the first rules when the repo is switched a second time", async () => {
		const t = world({ private: false }, [approved({ private: ASKED, snapshot: snapshot(rules("main")) })]);
		await t.act("issue_transfer_out");
		expect(t.makePrivate.mock.calls).toEqual([[REPO]]);
		expect(t.chain().snapshot.settings[RULES]).toEqual(rules("main"));
	});

	it.each<[string, Live, string[], string[]]>([
		["a private repo's empty list", { private: true }, [], ["main"]],
		["a private repo's other list", { private: true }, ["other"], ["main"]],
		["a public repo's empty list", { private: false }, [], ["main"]],
		["a public repo's rules, beside the saved ones", { private: false }, ["release"], ["release", "main"]]
	])("after the switch was asked for, a retake saves over them only from %s", async (_name, live, read, kept) => {
		const t = world(live, [approved({ private: ASKED, snapshot: snapshot(rules("main")) })]);
		t.readSnapshot.mockResolvedValue(snapshot(rules(...read)) as never);
		t.readProtection.mockResolvedValue(rules(...read));
		await t.act("settings_snapshot");
		expect(t.chain().snapshot.settings[RULES]).toEqual(rules(...kept));
	});
});

describe("the calls to GitHub", () => {
	const seam = (data: Record<string, unknown>) => {
		const request = vi.fn(async (route: string) => ({ status: 200, data: data[route] ?? {} }));
		return { request, github: scrubGithub(() => ({ request }) as never, "example-org/holding") as any };
	};

	it("sends only private: true", async () => {
		const t = seam({});
		expect(t.github).toHaveProperty("makePrivate");
		await t.github.makePrivate(REPO);
		expect(t.request.mock.calls).toEqual([["PATCH /repos/{owner}/{repo}", { owner: "example-org", repo: "repo", private: true }]]);
	});

	it.each<[string, string, unknown, boolean | undefined]>([
		["an owner", "admin", false, true],
		["a member where members may", "member", true, true],
		["a member where only owners may", "member", false, false],
		["no word from GitHub", "member", undefined, undefined]
	])("says whether the token's user may: %s", async (_name, role, field, may) => {
		const t = seam({
			"GET /orgs/{org}/memberships/{username}": { role, state: "active" },
			"GET /orgs/{org}": { members_can_change_repo_visibility: field }
		});
		expect(t.github).toHaveProperty("mayChangeVisibility");
		await expect(t.github.mayChangeVisibility("example-org", "repo-scrub")).resolves.toBe(may);
	});
});
