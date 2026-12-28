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

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { T0, chainFixture, cleanHarnessDirs, harness, iso } from "./scrub-batch-harness.mts";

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

/** A harness whose snapshot saved `saved` and whose repo answers `live.now`. */
function setup(saved: Record<string, never> = settings()) {
	const h = harness({ chains: [chainFixture({ snapshot: snapshot(saved) })] });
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
		["a setting that doesn't exist", ["ssh-some-value"], "reserve: unread[1] is not a setting this version reads."],
		["a setting that was read", ["rules.rulesets", "repo.topics"], "reserve: unread[2] names a setting that was read; leave it out."],
		["a setting twice", ["rules.rulesets", "rules.rulesets"], "reserve: unread[2] repeats unread[1]."]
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
});
