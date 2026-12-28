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
import { READ_SET, T0, chainFixture, cleanHarnessDirs, harness, iso } from "./scrub-batch-harness.mts";
import { scrubGithub } from "../src/scrub/github.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { Pacer } from "../src/scrub/pacer.ts";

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

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(cleanHarnessDirs);

/** A session with a snapshot to spend. */
const SESSION = {
	openedAt: iso(T0),
	expiresAt: iso(T0 + 4_965_000),
	declared: { snapshot: 2 },
	remaining: { snapshot: 2 },
	globalShare: 500
};

describe("the settings are saved with the snapshot", () => {
	it("the full snapshot read carries them, the branches and tags among them", async () => {
		const request = async (route: string) => {
			if (route === "GET /repos/{owner}/{repo}")
				return { status: 200, data: { private: false, default_branch: "main", has_pages: false }, headers: {} };
			if (route === "GET /repos/{owner}/{repo}/git/matching-refs/{ref}")
				return { status: 200, data: [{ ref: "refs/heads/main", object: { sha: "a1" } }], headers: {} };
			throw Object.assign(new Error("Not Found"), { status: 404, response: { status: 404, headers: {} } });
		};
		const gh = scrubGithub(() => ({ request }) as never, "example-org/holding");
		const read = await gh.readSnapshot("example-org/repo", 11);
		expect(read).toHaveProperty(["settings", "code.refs"], { value: ["refs/heads/main"] });
	});

	it("a retake replaces them", async () => {
		const h = setup(settings(), { sessions: [SESSION] });
		const retaken = settings({ "repo.topics": { value: { topics: ["three"] } } });
		(h.github.readSnapshot as ReturnType<typeof vi.fn>).mockResolvedValue({ ...snapshot(retaken) });
		expect(await h.call({ action: "settings_snapshot", scrubToken: who.scrubToken })).not.toHaveProperty("approval");
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.snapshot!.settings).toEqual(retaken);
	});

	it("a saved entry that is no answer makes the state unreadable", () => {
		expect(setup({ "repo.topics": 5 }).store.read()).toMatchObject({ ok: false });
	});
});

describe("the delete's reserve", () => {
	it.each([
		["no chain", [], "Open it first"],
		["a chain opened without its snapshot", [chainFixture({ phase: "open", snapshot: null, movedOut: {} })], "Take settings_snapshot"]
	])("of a batch refuses a repo that hasn't been read, with %s", async (_what, chains, first) => {
		const h = harness({ chains });
		const items = [{ owner: "example-org", repo: "repo" }];
		await expect(h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items, ...who })).rejects.toThrow(
			`item 1: example-org/repo hasn't been read yet, so there is no list to approve. ${first}, then reserve its delete. Nothing was reserved.`
		);
		expect(h.readState().reservation).toBeNull();
	});

	it("says the repo hasn't been read before it looks at its pull requests", async () => {
		const h = harness({ chains: [] });
		vi.mocked(h.github.destructionSet).mockResolvedValue(READ_SET({ pullRequests: 1 }) as never);
		await expect(batch(h)).rejects.toThrow("item 1: example-org/repo hasn't been read yet");
	});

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

	it("keeps an unchanged repo, in any order of lists and keys", async () => {
		const h = setup();
		h.live.now = settings({ "repo.topics": { value: { topics: ["two", "one"] } } });
		await reserve(h);
		expect(h.read).toHaveBeenLastCalledWith("example-org/repo");
		expect(h.readState().reservation).not.toBeNull();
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
	])("refuses %s, naming the setting", async (_what, id, label, now) => {
		const h = setup();
		h.live.now = settings({ [id]: now });
		await expect(reserve(h)).rejects.toMatchObject({
			message: expect.stringContaining(`these settings changed since the snapshot: ${label}. Run settings_snapshot again yourself`)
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
		await expect(reserve(h)).rejects.toThrow(/changed since the snapshot: Deploy key\./);
	});

	it.each([
		["none and a value", "repo.sponsor", "Sponsor button", { value: { on: null } }, { value: { on: false } }],
		["a value and a plan that hasn't it", "repo.sponsor", "Sponsor button", { value: { on: false } }, { unavailable: "plan" }],
		[
			"a policy GitHub doesn't say and one it does",
			"repo.pulls-policy",
			"Who may open pull requests and issues",
			{ value: { pulls: "all" } },
			{ value: { pulls: "all", issues: "ALL" } }
		]
	])("tells %s apart", async (_what, id, label, before, after) => {
		const h = setup(settings({ [id]: before }));
		h.live.now = settings({ [id]: after });
		await expect(reserve(h)).rejects.toThrow(`changed since the snapshot: ${label}.`);
	});

	it("goes on over a field GitHub may leave without a value", async () => {
		const h = setup(settings({ "repo.pulls-policy": { value: { pulls: "all" } } }));
		await reserve(h);
		expect(h.read).toHaveBeenCalledWith("example-org/repo");
		expect(h.readState().reservation).not.toBeNull();
	});

	it.each([
		["an answer of nothing", "repo.sponsor", "Sponsor button", {}],
		["no pull request policy in the repo's answer", "repo.pulls-policy", "Who may open pull requests and issues", { issues: "ALL" }],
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
		["something new", added, "Deploy key"],
		["something gone", less, "Deploy key"]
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

	it("refuses a snapshot without saved settings", async () => {
		const h = setup();
		await reserve(h);
		forget(h);
		await expect(spend(h, "repo_delete")).rejects.toThrow(/has no saved settings/);
		expect(deletes(h)).not.toHaveBeenCalled();
	});
});

describe("the batch draw", () => {
	it.each([
		["something new", { "code.refs": { value: ["refs/heads/main", "refs/heads/next"] } }],
		["something gone", { "code.refs": { value: [] } }]
	])("drops the item over %s, without a halt", async (_what, now) => {
		const h = setup();
		await approvedBatch(h);
		h.live.now = settings(now);
		await expect(draw(h)).rejects.toThrow("changed since the snapshot: Branches, tags and commits.");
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

	it("drops the item of a snapshot without saved settings", async () => {
		const h = setup();
		await approvedBatch(h);
		forget(h);
		await expect(draw(h)).rejects.toThrow(/has no saved settings/);
		expect(h.readState().grants[0]!.items[0]!.status).toBe("dropped");
		expect(deletes(h)).not.toHaveBeenCalled();
	});
});

describe("a new snapshot ends the approvals made with the old one", () => {
	const why = "the settings were read again after this approval; reserve the delete again";
	const open = () => setup(settings(), { sessions: [SESSION] });
	const retake = (h: Setup) => {
		vi.mocked(h.github.readSnapshot).mockResolvedValue(snapshot(h.live.now) as never);
		return h.call({ action: "settings_snapshot", scrubToken: who.scrubToken });
	};
	const statuses = (h: Setup) => h.readState().grants[0]!.items.map((item) => [item.status, item.reason]);

	it("a single delete's reservation, and says so", async () => {
		const h = open();
		await reserve(h);
		expect(await retake(h)).toMatchObject({ approval: why });
		expect(h.readState().reservation).toBeNull();
	});

	it("a batch reservation that waits for its code", async () => {
		const h = open();
		await batch(h);
		await retake(h);
		expect(h.readState().reservation).toBeNull();
	});

	it("a grant's item, and leaves another repo's alone", async () => {
		const clean = { oldId: 12, oldName: "example-org/clean", nonce: "nonce-2", snapshot: snapshot(settings()), sessions: [] };
		const h = harness({ chains: [chainFixture({ snapshot: snapshot(settings()), sessions: [SESSION] }), chainFixture(clean)] });
		h.github.readSettings = vi.fn(async () => settings());
		vi.mocked(h.github.identity).mockImplementation(async (name: string) => ({ id: name.endsWith("/clean") ? 12 : 11, fullName: name }));
		const items = ["repo", "clean"].map((repo) => ({ owner: "example-org", repo }));
		await h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items, ...who });
		await h.call({ action: "batch_approve", reservationId: h.readState().reservation!.id, otp: "123456", ...who });
		await h.call({ action: "settings_snapshot", scrubToken: who.scrubToken });
		expect(h.readState().grants[0]!.items.map((item) => item.status)).toEqual(["dropped", "ready"]);
	});

	it("but not a delete that was sent and whose code is spent: the retake is refused and nothing changes", async () => {
		const h = open();
		await reserve(h);
		edit(h, (state) => (state.reservation!.spentAt = iso(T0)));
		const before = h.readState();
		vi.mocked(h.github.readSnapshot).mockResolvedValue(snapshot(h.live.now + 1000) as never);
		await expect(h.call({ action: "settings_snapshot", scrubToken: who.scrubToken })).rejects.toThrow(
			"a delete of example-org/repo is in flight (its code was used) — nothing was changed; run this again after"
		);
		expect(saved(h.readState()).takenAt).toBe(iso(T0));
		expect(h.readState().reservation).toEqual(before.reservation);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining).toEqual({ snapshot: 2 });
	});

	it("an item whose draw waits for the write slot", async () => {
		const h = open();
		await approvedBatch(h);
		vi.spyOn(Pacer.prototype, "acquire").mockImplementationOnce(async () => void (await retake(h)));
		await expect(draw(h)).rejects.toThrow(`is not ready anymore — it was dropped: ${why}`);
		expect(statuses(h)).toEqual([["dropped", why]]);
		expect(deletes(h)).not.toHaveBeenCalled();
	});
});
