/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settings-unread.test.vitest.mts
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

/** A delete over a setting GitHub won't tell the broker: named in `unread`, it is shown before the code and goes on. */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { restartedRecreate } from "../src/scrub/service.ts";
import { T0, chainFixture, cleanHarnessDirs, grantFixture, harness, iso } from "./scrub-batch-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(cleanHarnessDirs);

const UNREAD = { unread: { why: "forbidden", text: "x" }, needs: "Administration" };
const RULE = { name: "main", target: "branch" };
const settings = (over: Record<string, unknown> = {}): Record<string, never> =>
	({ "repo.topics": { value: { topics: ["one"] } }, "rules.rulesets": UNREAD, "code.refs": { value: [] }, ...over }) as Record<
		string,
		never
	>;
const snapshot = (saved: unknown) => ({
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] },
	settings: saved
});

/** A harness whose snapshot saved `saved` and whose repo answers `live.now`; `over` is more of the chain. */
function setup(saved: Record<string, never> = settings(), over: Record<string, unknown> = {}) {
	const h = harness({ chains: [chainFixture({ snapshot: snapshot(saved), ...over })] });
	const live = { now: saved };
	h.github.readSettings = vi.fn(async () => live.now);
	return { ...h, live };
}
type Setup = ReturnType<typeof setup>;

const who = { session: "sess-1", scrubToken: "tok-1" };
const REPO = { owner: "example-org", repo: "repo" };
const reserve = (h: Setup, unread?: unknown) =>
	h.call({ action: "reserve", kind: "delete", ...REPO, ...(unread === undefined ? {} : { unread }), ...who });
const batch = (h: Setup, unread: string[]) =>
	h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items: [{ ...REPO, unread }], ...who });
const spend = (h: Setup, action: string) => h.call({ action, reservationId: h.readState().reservation!.id, otp: "123456", ...who });
const draw = (h: Setup) => h.call({ action: "batch_draw", grantId: h.readState().grants[0]!.grantId, ...REPO, ...who });
const chain = (h: Setup) => h.readState().scrubs["scrub-1"]!.chains[0]!;
const deletes = (h: Setup) => h.github.repoDelete;
const manual = async (h: Setup): Promise<string> => {
	await h.store.flush();
	return readFileSync(join(dirname(h.statePath), "manual.md"), "utf8");
};
const times = (text: string, part: string): number => text.split(part).length - 1;
const answered = (status: number) => Object.assign(new Error(`answered ${status}`), { status, response: { status } });
const SENT_WITHOUT = "A delete was sent without reading these";
const BRANCHES = "rules.branch-protection";
const NAMED = ["rules.rulesets"];
const LINK = "https://github.com/example-org/repo/settings/rules";

describe("a setting that isn't named", () => {
	it("is refused with the grant, the page and the word to send", async () => {
		await expect(reserve(setup())).rejects.toThrow(
			`Ruleset: could not be read. Grant the scrub PAT Administration and call again; or ask the owner in the chat to look at ${LINK}, note down what is there, and reserve with unread: ["rules.rulesets"]. Nothing was reserved.`
		);
	});

	it("unreadable after an approval that named nothing keeps it", async () => {
		const h = setup(settings({ "rules.rulesets": { value: [] } }));
		await reserve(h);
		h.live.now = settings();
		await expect(spend(h, "repo_delete")).rejects.toThrow('Call again, or reserve again with unread: ["rules.rulesets"].');
		expect(h.readState().reservation).not.toBeNull();
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it("unreadable after an approval that named another ends it", async () => {
		const h = setup();
		await reserve(h, NAMED);
		h.live.now = settings({ "repo.topics": UNREAD });
		await expect(spend(h, "repo_delete")).rejects.toThrow("Topics can't be read any more, so the approval is void.");
		expect(h.readState().reservation).toBeNull();
		expect(deletes(h)).not.toHaveBeenCalled();
	});
});

describe("unread that can't be taken", () => {
	it.each([
		["a setting that doesn't exist", ["ssh-some-value"], "reserve: unread number 1 is not a setting this version reads."],
		["a setting that was read", ["rules.rulesets", "repo.topics"], "reserve: unread number 2 names a setting that was read; leave it out."],
		["a setting twice", ["rules.rulesets", "rules.rulesets"], "reserve: unread number 2 repeats number 1."]
	])("refuses %s by its position", async (_what, unread, text) => {
		const h = setup();
		await expect(reserve(h, unread)).rejects.toMatchObject({ message: expect.stringContaining(text) });
		await expect(reserve(h, unread)).rejects.not.toThrow("ssh-some-value");
		expect(h.readState().reservation).toBeNull();
	});
});

describe("a named setting", () => {
	it("stands first under what GitHub doesn't say", async () => {
		const out = JSON.stringify(await reserve(setup(), NAMED));
		expect(out).toContain(
			`Ruleset couldn't be read (403, needs Administration). It is lost if there is any. Look at the page before you give the code: ${LINK}`
		);
	});

	it("says that the snapshot has what it held then", async () => {
		const h = setup(settings({ "rules.rulesets": { value: [RULE] } }));
		h.live.now = settings();
		expect(JSON.stringify(await reserve(h, NAMED))).toContain("The snapshot has what it held then; a later change is lost.");
	});

	it("is deleted over, and kept on the chain", async () => {
		const h = setup();
		await reserve(h, NAMED);
		await spend(h, "repo_delete");
		expect(deletes(h)).toHaveBeenCalled();
		expect(chain(h)).toHaveProperty("unreadAtDelete", NAMED);
	});

	it("is drawn from a batch", async () => {
		const h = setup();
		await batch(h, NAMED);
		await spend(h, "batch_approve");
		await draw(h);
		expect(deletes(h)).toHaveBeenCalled();
		expect(chain(h)).toHaveProperty("unreadAtDelete", NAMED);
	});

	it("readable again with nothing in it keeps the approval", async () => {
		const h = setup();
		await reserve(h, NAMED);
		h.live.now = settings({ "rules.rulesets": { value: [] } });
		await spend(h, "repo_delete");
		expect(deletes(h)).toHaveBeenCalled();
	});

	it("readable again with something in it ends the approval", async () => {
		const h = setup();
		await reserve(h, NAMED);
		h.live.now = settings({ "rules.rulesets": { value: [RULE] } });
		await expect(spend(h, "repo_delete")).rejects.toThrow("these settings changed since the snapshot: Ruleset.");
		expect(deletes(h)).not.toHaveBeenCalled();
	});
});

describe("an actor GitHub doesn't name", () => {
	const protection = (actors: Record<string, unknown>) => ({
		"rules.branch-protection": { value: [{ pattern: "main", bypassPullRequestAllowances: [], pushAllowances: [], ...actors }] }
	});
	const unnamed = settings({ ...protection({ pushAllowances: [{}] }), "rules.rulesets": { value: [] } });

	it("has to be named, by the kind of place", async () => {
		await expect(reserve(setup(unnamed))).rejects.toThrow(
			`Branch protection: names somebody GitHub doesn't name (push access). Ask the owner in the chat to look at https://github.com/example-org/repo/settings/branches`
		);
	});

	it("is shown before the code", async () => {
		const out = JSON.stringify(await reserve(setup(unnamed), ["rules.branch-protection"]));
		expect(out).toContain("Branch protection names somebody GitHub doesn't name (push access). Who it is will be lost.");
	});

	it("is deleted over while GitHub still doesn't name them", async () => {
		const h = setup(unnamed);
		await reserve(h, [BRANCHES]);
		await spend(h, "repo_delete");
		expect(deletes(h)).toHaveBeenCalled();
		expect(chain(h)).toHaveProperty("unreadAtDelete", [BRANCHES]);
	});

	it("doesn't cover losing the whole setting", async () => {
		const h = setup(unnamed);
		await reserve(h, [BRANCHES]);
		h.live.now = settings({ [BRANCHES]: UNREAD, "rules.rulesets": { value: [] } });
		await expect(spend(h, "repo_delete")).rejects.toThrow("Branch protection can't be read any more, so the approval is void.");
		expect(h.readState().reservation).toBeNull();
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it("doesn't cover losing the whole setting at a draw", async () => {
		const h = setup(unnamed);
		await batch(h, [BRANCHES]);
		await spend(h, "batch_approve");
		h.live.now = settings({ [BRANCHES]: UNREAD, "rules.rulesets": { value: [] } });
		expect(await draw(h).then(JSON.stringify, String)).toContain("Branch protection can't be read any more");
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it("is a change when there is one more of them", async () => {
		const h = setup(unnamed);
		h.live.now = settings({ ...protection({ pushAllowances: [{}, {}] }), "rules.rulesets": { value: [] } });
		await expect(reserve(h, [BRANCHES])).rejects.toThrow("these settings changed since the snapshot: Branch protection.");
	});
});

describe("what a name doesn't cover", () => {
	const INVITED = "people.invitations";
	const saved = settings({ [INVITED]: UNREAD });
	const names = [...NAMED, INVITED];

	it("an open e-mail invitation is something", async () => {
		const h = setup(saved);
		await reserve(h, names);
		h.live.now = settings({ [INVITED]: { value: [{ login: null, email: "a@example.com" }] } });
		await expect(spend(h, "repo_delete")).rejects.toThrow("these settings changed since the snapshot:");
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it("no open invitation is nothing", async () => {
		const h = setup(saved);
		await reserve(h, names);
		h.live.now = settings({ [INVITED]: { value: [] } });
		await spend(h, "repo_delete");
		expect(deletes(h)).toHaveBeenCalled();
	});

	it.each([
		["a named setting with something in it", { "rules.rulesets": { value: [RULE] } }],
		["another setting that can't be read", { "repo.topics": UNREAD }]
	])("at a draw, %s stops it", async (_what, now) => {
		const h = setup();
		await batch(h, NAMED);
		await spend(h, "batch_approve");
		h.live.now = settings(now);
		await draw(h).catch(() => {});
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it.each([
		["a server error", 502],
		["a rate limit", 429]
	])("keeps the approval over %s", async (_what, status) => {
		const h = setup();
		await reserve(h, NAMED);
		h.github.readSettings = vi.fn(async () => {
			throw answered(status);
		});
		await expect(spend(h, "repo_delete")).rejects.toThrow();
		expect(h.readState().reservation).not.toBeNull();
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it("a setting that was read and differs can't be named", async () => {
		const h = setup(settings({ "rules.rulesets": { value: [] } }));
		h.live.now = settings({ "rules.rulesets": { value: [RULE] } });
		await expect(reserve(h, NAMED)).rejects.toThrow("unread number 1 names a setting that was read; leave it out.");
	});
});

describe("what the approval and the refusal say", () => {
	it("says that there is one where GitHub showed it", async () => {
		const h = setup();
		h.live.now = settings({ "rules.rulesets": { unread: { why: "unsure", text: "x", found: true } } });
		expect(JSON.stringify(await reserve(h, NAMED))).toContain("There is one, and it is lost.");
	});

	it("asks for the wider grant once", async () => {
		const write = { ...UNREAD, needs: "Administration: read and write" };
		await expect(reserve(setup(settings({ "rules.rulesets": write, "repo.topics": UNREAD })))).rejects.toThrow(
			"Grant the scrub PAT Administration: read and write and call again"
		);
	});

	it("links the Actions page for an Actions setting", async () => {
		await expect(reserve(setup(settings({ "actions.token": UNREAD })))).rejects.toThrow(
			"https://github.com/example-org/repo/settings/actions"
		);
	});

	it("says a named setting once, also when the snapshot lacks it", async () => {
		expect(JSON.stringify(await reserve(setup(), NAMED))).not.toContain("(couldn't be read)");
	});

	it("takes accept beside unread", async () => {
		const h = setup();
		await h.call({ action: "reserve", kind: "delete", ...REPO, unread: NAMED, accept: ["release.tags"], ...who });
		await spend(h, "repo_delete");
		expect(deletes(h)).toHaveBeenCalled();
	});
});

describe("what was sent without", () => {
	const earlier = {
		delete: { attempted: iso(T0 - 60_000), confirmed: null, retries: 0 },
		deleteSent: [iso(T0 - 60_000)],
		unreadAtDelete: ["repo.topics"]
	};

	it("stands in manual.md once, from the delete", async () => {
		const h = setup();
		await reserve(h, NAMED);
		await spend(h, "repo_delete");
		expect(times(await manual(h), `${SENT_WITHOUT}, so put back by hand what was noted: Ruleset (${LINK}).`)).toBe(1);
	});

	it("a later delete with one more name says all of them", async () => {
		const h = setup(settings(), earlier);
		await reserve(h, NAMED);
		await spend(h, "repo_delete");
		expect(chain(h)).toHaveProperty("unreadAtDelete", ["repo.topics", "rules.rulesets"]);
		const written = await manual(h);
		expect(times(written, SENT_WITHOUT)).toBe(1);
		expect(written).toMatch(/noted: Topics \(\S+\), Ruleset \(\S+\)\./);
	});

	it.each([
		["nothing", {}, undefined],
		["what an earlier one left", earlier, ["repo.topics"]]
	])("a delete GitHub plainly refused takes its names back and leaves %s", async (_what, over, left) => {
		const h = setup(settings(), over);
		h.github.repoDelete = vi.fn(async () => {
			throw answered(422);
		});
		await reserve(h, NAMED);
		await expect(spend(h, "repo_delete")).rejects.toThrow("the delete failed");
		expect(chain(h).unreadAtDelete).toEqual(left);
	});

	it("stays through a start over", async () => {
		const h = setup();
		await reserve(h, NAMED);
		await spend(h, "repo_delete");
		expect(restartedRecreate(chain(h))).toHaveProperty("unreadAtDelete", NAMED);
	});

	it("goes to the chain that takes the delete over", async () => {
		const ended = chainFixture({
			phase: "aborted",
			abortedAt: iso(T0),
			sessions: [],
			deleteSent: [iso(T0 - 60_000)],
			unreadAtDelete: NAMED
		});
		const item = { id: 11, name: "example-org/repo", status: "ready", destructionSet: chainFixture().destructionSet, budgets: {} };
		const h = harness({ holdingRepo: "example-org/holding", chains: [ended], grants: [grantFixture({ step: "open", items: [item] })] });
		await h.call({ action: "batch_draw", grantId: "grant-1", ...REPO, ...who });
		expect(h.readState().scrubs["scrub-1"]!.chains.at(-1)).toHaveProperty("unreadAtDelete", NAMED);
	});
});
