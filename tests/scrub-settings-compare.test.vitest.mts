/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settings-compare.test.vitest.mts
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

/** The settings a snapshot saves, and their comparison at the delete's reserve, its code and the batch draw. */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { T0, chainFixture, cleanHarnessDirs, harness, iso } from "./scrub-batch-harness.mts";
import { scrubGithub } from "../src/scrub/github.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";

vi.mock("../src/core/verbs/scrub/snapshot.ts", async (original) => ({
	...(await original<Record<string, unknown>>()),
	readSnapshot: vi.fn(async () => ({ kinds: {}, issueState: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } }))
}));

type Settings = Record<string, never>;
const KEY = { title: "ci", key: "ssh-first-value", read_only: true };
const settings = (over: Record<string, unknown> = {}): Settings =>
	({
		"repo.topics": { value: { topics: ["one", "two"] } },
		"people.deploy-keys": { value: [KEY] },
		"people.invitations": { value: [{ login: "carol", permissions: "read", expired: false }] },
		"code.refs": { value: ["refs/heads/main"] },
		...over
	}) as Settings;

const snapshot = (saved?: unknown) => ({
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] },
	...(saved ? { settings: saved } : {})
});

/** A harness whose snapshot saved `saved` and whose repo answers `live.now`. */
function setup(saved: unknown = settings(), over: Record<string, unknown> = {}) {
	const h = harness({ chains: [chainFixture({ snapshot: snapshot(saved), ...over })] });
	const live = { now: (saved ?? settings()) as Settings };
	const read = vi.fn<(fullName: string) => Promise<Settings>>(async () => live.now);
	h.github.readSettings = read;
	return { ...h, live, read };
}
type Setup = ReturnType<typeof setup>;

const who = { session: "sess-1", scrubToken: "tok-1" };
const reserve = (h: Setup) => h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...who });
const batch = (h: Setup) =>
	h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items: [{ owner: "example-org", repo: "repo" }], ...who });
const spend = (h: Setup, action: string) => h.call({ action, reservationId: h.readState().reservation!.id, otp: "123456", ...who });
const draw = (h: Setup) =>
	h.call({ action: "batch_draw", grantId: h.readState().grants[0]!.grantId, owner: "example-org", repo: "repo", ...who });
const approvedBatch = async (h: Setup) => {
	await batch(h);
	await spend(h, "batch_approve");
};
const deletes = (h: Setup) => h.github.repoDelete as ReturnType<typeof vi.fn>;
const said = (call: Promise<unknown>): Promise<string> =>
	call.then(
		() => "no refusal",
		(err: Error) => err.message
	);

/** The saved state changed by hand, as an older version or a later action left it. */
function edit(h: Setup, change: (state: ReturnType<Setup["readState"]>) => void): void {
	const state = h.readState();
	change(state);
	writeScrubFile(h.statePath, state, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
}
const saved = (state: ReturnType<Setup["readState"]>) => state.scrubs!["scrub-1"]!.chains[0]!.snapshot!;
const forget = (h: Setup) => edit(h, (state) => delete saved(state).settings);
const retake = (h: Setup) => edit(h, (state) => (saved(state).takenAt = iso(T0 + 1000)));

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(cleanHarnessDirs);

describe("the settings are saved with the snapshot", () => {
	it("the full snapshot read carries them, the branches and tags among them", async () => {
		const request = async (route: string) => {
			if (route === "GET /repos/{owner}/{repo}")
				return { status: 200, data: { private: false, default_branch: "main", has_pages: false }, headers: {} };
			if (route === "GET /repos/{owner}/{repo}/git/matching-refs/{ref}")
				return { status: 200, data: [{ ref: "refs/heads/main", object: { sha: "a1" } }], headers: {} };
			throw Object.assign(new Error("Not Found"), { status: 404, response: { status: 404, headers: {} } });
		};
		const gh = scrubGithub(() => ({ request }) as never, "holding");
		const read = await gh.readSnapshot("example-org/repo", 11);
		expect(read).toHaveProperty(["settings", "code.refs"], { value: ["refs/heads/main"] });
	});

	it("a retake replaces them", async () => {
		const session = {
			openedAt: iso(T0),
			expiresAt: iso(T0 + 4_965_000),
			declared: { snapshot: 2 },
			remaining: { snapshot: 2 },
			globalShare: 500
		};
		const h = setup(settings(), { sessions: [session] });
		const retaken = settings({ "repo.topics": { value: { topics: ["three"] } } });
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockResolvedValue({ ...snapshot(retaken) });
		await h.call({ action: "settings_snapshot", ...who });
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.snapshot!.settings).toEqual(retaken);
	});

	it("a saved entry that is no answer makes the state unreadable", () => {
		expect(() => setup({ "repo.topics": 5 })).toThrow();
	});
});

describe("the delete's reserve", () => {
	it("refuses a snapshot without saved settings and asks for a new one", async () => {
		const h = setup();
		forget(h);
		await expect(reserve(h)).rejects.toThrow(
			/has no saved settings — take settings_snapshot again yourself, then reserve again: the owner has nothing to do\. Nothing was reserved\./
		);
	});

	it("names the state and retire where a delete was sent and the repo is still there", async () => {
		const h = setup(settings(), { delete: { attempted: iso(T0), confirmed: null } });
		forget(h);
		await expect(reserve(h)).rejects.toThrow(
			/has no saved settings\. A delete was already sent and the repo is still there, so no new snapshot can be taken\. To go on, retire the chain/
		);
	});

	it("says the same of a changed setting after a sent delete", async () => {
		const h = setup(settings(), { delete: { attempted: iso(T0), confirmed: null } });
		h.live.now = settings({ "repo.topics": { value: { topics: ["one"] } } });
		await expect(reserve(h)).rejects.toThrow(/Topics.*A delete was already sent.*retire the chain/);
	});

	it("keeps an unchanged repo, in any order of lists and keys, and remembers which snapshot was shown", async () => {
		const h = setup();
		h.live.now = settings({ "repo.topics": { value: { topics: ["two", "one"] } } });
		await reserve(h);
		expect(h.read).toHaveBeenLastCalledWith("example-org/repo");
		expect(h.readState().reservation).toMatchObject({ takenAt: iso(T0) });
		expect(JSON.stringify(h.readState().reservation)).not.toContain("ssh-first-value");
	});

	it("counts the order of the claim keys of a cloud sign-in token", async () => {
		const claims = (keys: string[]) => ({ value: { use_default: false, include_claim_keys: keys } });
		const h = setup(settings({ "actions.oidc": claims(["repo", "context"]) }));
		h.live.now = settings({ "actions.oidc": claims(["context", "repo"]) });
		await expect(reserve(h)).rejects.toThrow(/changed since the snapshot: Name format in cloud sign-in tokens\./);
	});

	it("doesn't count an invitation that expired", async () => {
		const h = setup();
		h.live.now = settings({ "people.invitations": { value: [{ login: "carol", permissions: "read", expired: true }] } });
		await reserve(h);
		expect(h.read).toHaveBeenCalledWith("example-org/repo");
		expect(h.readState().reservation).not.toBeNull();
	});

	it.each([
		["a changed value of the same item", "people.deploy-keys", "Deploy key", { value: [{ ...KEY, read_only: false }] }],
		["a second equal item", "people.deploy-keys", "Deploy key", { value: [KEY, KEY] }],
		["a new branch", "code.refs", "Branches, tags and commits", { value: ["refs/heads/main", "refs/heads/next"] }]
	])("refuses %s, naming the setting and how many items", async (_what, id, label, now) => {
		const h = setup();
		h.live.now = settings({ [id]: now });
		await expect(reserve(h)).rejects.toMatchObject({
			message: expect.stringContaining(
				`these settings changed since the snapshot: ${label} (1 item came or changed). Run settings_snapshot again yourself`
			)
		});
		expect(h.readState().reservation).toBeNull();
	});

	it("never says a value", async () => {
		const h = setup();
		h.live.now = settings({ "people.deploy-keys": { value: [{ title: "ci", key: "ssh-second-value" }] } });
		const message = await said(reserve(h));
		expect(message).toContain("Deploy key");
		expect(message).not.toMatch(/ssh-(first|second)-value/);
	});

	it("refuses an item that is gone", async () => {
		const h = setup();
		h.live.now = settings({ "people.deploy-keys": { value: [] } });
		await expect(reserve(h)).rejects.toThrow(/Deploy key \(1 item gone\)/);
	});

	it.each([
		["none and a value", "repo.sponsor", "Sponsor button", { value: { on: null } }, { value: { on: false } }],
		["a value and a plan that hasn't it", "repo.sponsor", "Sponsor button", { value: { on: false } }, { unavailable: "plan" }],
		[
			"a policy GitHub doesn't say and one it does",
			"repo.pulls-policy",
			"Who may open pull requests and issues",
			{ value: { issues: null } },
			{ value: { issues: "ALL" } }
		]
	])("tells %s apart", async (_what, id, label, before, after) => {
		const h = setup(settings({ [id]: before }));
		h.live.now = settings({ [id]: after });
		await expect(reserve(h)).rejects.toThrow(`changed since the snapshot: ${label}.`);
	});

	it("goes on over a field GitHub may leave without a value", async () => {
		const h = setup(settings({ "repo.pulls-policy": { value: { issues: null } } }));
		await reserve(h);
		expect(h.read).toHaveBeenCalledWith("example-org/repo");
		expect(h.readState().reservation).not.toBeNull();
	});

	it.each([
		["an answer of nothing", "repo.sponsor", "Sponsor button", {}],
		["no topics in the repo's answer", "repo.topics", "Topics", { more: 1 }],
		["no word on forking in the repo's answer", "repo.forking", "Whether forking is allowed", { more: 1 }]
	])("doesn't take %s for read", async (_what, id, label, value) => {
		const h = setup(settings({ [id]: { value } }));
		await expect(reserve(h)).rejects.toMatchObject({
			message: expect.stringContaining(
				`${label}: GitHub didn't say — call again; this version can't delete while that holds, so the delete is refused. Nothing was reserved.`
			)
		});
	});

	it.each([
		["forbidden", "Administration", "could not be read — grant the scrub token Administration, then call again"],
		["unsure", "Administration", "GitHub's answer doesn't settle it — grant the scrub token Administration, then call again"],
		["unsure", undefined, "GitHub's answer doesn't settle it — no permission helps, and this version can't delete while that holds"],
		["refused", "Administration", "GitHub refused the request — call again; this version can't delete while that holds"]
	])("refuses a setting that can't be read (%s, %s)", async (why, needs, reason) => {
		const h = setup();
		h.live.now = settings({ "people.deploy-keys": { unread: { why, text: "x" }, needs } });
		await expect(reserve(h)).rejects.toMatchObject({
			message: expect.stringContaining(`Deploy key: ${reason}, so the delete is refused. Nothing was reserved.`)
		});
	});

	it("of a batch reads the item's repo and refuses a changed setting with its item", async () => {
		const h = setup();
		h.live.now = settings({ "repo.topics": { value: { topics: [] } } });
		await expect(batch(h)).rejects.toThrow(/item 1: .*these settings changed since the snapshot: Topics/);
		expect(h.read.mock.calls).toEqual([["example-org/repo"]]);
	});

	it("of a batch remembers which snapshot was shown", async () => {
		const h = setup();
		await approvedBatch(h);
		expect(h.readState().grants[0]!.items[0]).toMatchObject({ takenAt: iso(T0) });
	});

	it("of a batch refuses before the code over a snapshot taken again", async () => {
		const h = setup();
		await batch(h);
		retake(h);
		await expect(spend(h, "batch_approve")).rejects.toThrow(/the settings snapshot was taken again since the approval — reserve again/);
		expect(h.readState().grants).toEqual([]);
	});
});

describe("the delete's code", () => {
	const added = settings({ "people.deploy-keys": { value: [KEY, { title: "new" }] } });
	const less = settings({ "people.deploy-keys": { value: [] } });
	const unread = settings({ "people.deploy-keys": { unread: { why: "forbidden", text: "x" }, needs: "Administration" } });

	it("deletes an unchanged repo, after reading it again", async () => {
		const h = setup();
		await reserve(h);
		await spend(h, "repo_delete");
		expect(h.read.mock.calls).toEqual([["example-org/repo"], ["example-org/repo"]]);
		expect(deletes(h)).toHaveBeenCalled();
	});

	it.each([
		["something new", added, "Deploy key (1 item came or changed)"],
		["something gone", less, "Deploy key (1 item gone)"]
	])("ends the approval over %s, before anything is deleted", async (_what, now, named) => {
		const h = setup();
		await reserve(h);
		h.live.now = now;
		await expect(spend(h, "repo_delete")).rejects.toThrow(`these settings changed since the snapshot: ${named}. Run settings_snapshot`);
		expect(h.readState().reservation).toBeNull();
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it("keeps the approval but refuses while a setting can't be read", async () => {
		const h = setup();
		await reserve(h);
		h.live.now = unread;
		await expect(spend(h, "repo_delete")).rejects.toThrow(/Deploy key: could not be read/);
		expect(h.readState().reservation).not.toBeNull();
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it.each([
		["a snapshot without saved settings", forget, /has no saved settings/],
		["a snapshot taken again since the approval", retake, /the settings snapshot was taken again since the approval — reserve again/],
		[
			"an approval that doesn't say which snapshot it saw",
			(h: Setup) => edit(h, (state) => delete state.reservation!.takenAt),
			/the approval doesn't say which settings snapshot it was made with — reserve again/
		]
	])("refuses %s", async (_what, change, message) => {
		const h = setup();
		await reserve(h);
		change(h);
		await expect(spend(h, "repo_delete")).rejects.toThrow(message);
		expect(deletes(h)).not.toHaveBeenCalled();
	});
});

describe("the batch draw", () => {
	it.each([
		["something new", { "code.refs": { value: ["refs/heads/main", "refs/heads/next"] } }, "came or changed"],
		["something gone", { "code.refs": { value: [] } }, "gone"]
	])("drops the item over %s, without a halt", async (_what, now, happened) => {
		const h = setup();
		await approvedBatch(h);
		h.live.now = settings(now);
		await expect(draw(h)).rejects.toThrow(`Branches, tags and commits (1 item ${happened})`);
		expect(h.readState().grants[0]!.items[0]!.status).toBe("dropped");
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.halt).toBeNull();
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it("deletes an unchanged repo, after reading it", async () => {
		const h = setup();
		await approvedBatch(h);
		await draw(h);
		expect(h.read).toHaveBeenLastCalledWith("example-org/repo");
		expect(h.read).toHaveBeenCalledTimes(2);
		expect(deletes(h)).toHaveBeenCalled();
	});

	it("leaves the item ready while a setting can't be read", async () => {
		const h = setup();
		await approvedBatch(h);
		h.live.now = settings({ "repo.topics": { unread: { why: "refused", text: "x" }, needs: "Metadata" } });
		await expect(draw(h)).rejects.toThrow(/Topics: GitHub refused the request/);
		expect(h.readState().grants[0]!.items[0]!.status).toBe("ready");
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it.each([
		["a snapshot without saved settings", forget, /has no saved settings/],
		["a snapshot taken again since the approval", retake, /the settings snapshot was taken again since the approval — reserve again/],
		[
			"an item that doesn't say which snapshot it saw",
			(h: Setup) => edit(h, (state) => delete state.grants[0]!.items[0]!.takenAt),
			/the approval doesn't say which settings snapshot it was made with — reserve again/
		]
	])("drops the item of %s", async (_what, change, message) => {
		const h = setup();
		await approvedBatch(h);
		change(h);
		await expect(draw(h)).rejects.toThrow(message);
		expect(h.readState().grants[0]!.items[0]!.status).toBe("dropped");
		expect(deletes(h)).not.toHaveBeenCalled();
	});
});
