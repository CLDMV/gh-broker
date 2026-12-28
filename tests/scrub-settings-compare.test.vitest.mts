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
const settings = (over: Record<string, unknown> = {}): Settings =>
	({
		"repo.topics": { value: { topics: ["one", "two"] } },
		"people.deploy-keys": { value: [{ title: "ci", key: "ssh-first-value", read_only: true }] },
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
const saidLines = (h: Setup): string[] | undefined => {
	const r = h.readState().reservation;
	return r?.kind === "delete" ? r.said?.settings : undefined;
};
const deletes = (h: Setup) => h.github.repoDelete as ReturnType<typeof vi.fn>;

/** The snapshot's settings taken out of the saved state, as an older version left it. */
function forget(h: Setup): void {
	const state = h.readState();
	delete state.scrubs!["scrub-1"]!.chains[0]!.snapshot!.settings;
	writeScrubFile(h.statePath, state, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
}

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
			/A delete was already sent and the repo is still there, so no new snapshot can be taken\. To go on, retire the chain/
		);
	});

	it("says the same of a changed setting after a sent delete", async () => {
		const h = setup(settings(), { delete: { attempted: iso(T0), confirmed: null } });
		h.live.now = settings({ "repo.topics": { value: { topics: ["one"] } } });
		await expect(reserve(h)).rejects.toThrow(/repo\.topics.*A delete was already sent.*retire the chain/);
	});

	it("keeps an unchanged repo, in any order of lists and keys, and saves a line per item without values", async () => {
		const claims = (keys: string[]) => ({ value: { use_default: false, include_claim_keys: keys } });
		const h = setup(settings({ "actions.oidc": claims(["repo", "context"]) }));
		h.live.now = settings({
			"repo.topics": { value: { topics: ["two", "one"] } },
			"actions.oidc": { value: { include_claim_keys: ["context", "repo"], use_default: false } }
		});
		await reserve(h);
		expect(h.read).toHaveBeenLastCalledWith("example-org/repo");
		const lines = saidLines(h)!;
		expect(lines).toHaveLength(6);
		expect(lines.filter((line) => /^people\.deploy-keys\*[0-9a-f]{32}#1$/.test(line))).toHaveLength(1);
		expect(lines.join()).not.toContain("ssh-first-value");
	});

	it("doesn't count an invitation that expired", async () => {
		const h = setup();
		h.live.now = settings({ "people.invitations": { value: [{ login: "carol", permissions: "read", expired: true }] } });
		await reserve(h);
		expect(saidLines(h)).toHaveLength(5);
	});

	it.each([
		["a changed value of the same item", "people.deploy-keys", { value: [{ title: "ci", key: "ssh-first-value", read_only: false }] }],
		["a second equal item", "people.deploy-keys", { value: Array(2).fill({ title: "ci", key: "ssh-first-value", read_only: true }) }],
		[
			"a new branch",
			"code.refs",
			{
				value: ["refs/heads/main", "refs/heads/next"]
			}
		]
	])("refuses %s, naming the setting and how many items", async (_what, id, now) => {
		const h = setup();
		h.live.now = settings({ [id]: now });
		await expect(reserve(h)).rejects.toMatchObject({
			message: expect.stringContaining(
				`these settings changed since the snapshot: ${id} (1 item came or changed). Run settings_snapshot again yourself`
			)
		});
		expect(h.readState().reservation).toBeNull();
	});

	it("never says a value", async () => {
		const h = setup();
		h.live.now = settings({ "people.deploy-keys": { value: [{ title: "ci", key: "ssh-second-value" }] } });
		const said = await reserve(h).then(
			() => "reserved",
			(err: Error) => err.message
		);
		expect(said).toContain("people.deploy-keys");
		expect(said).not.toMatch(/ssh-(first|second)-value/);
	});

	it("refuses an item that is gone", async () => {
		const h = setup();
		h.live.now = settings({ "people.deploy-keys": { value: [] } });
		await expect(reserve(h)).rejects.toThrow(/people\.deploy-keys \(1 item gone\)/);
	});

	it.each([
		["none and not said", { value: null }, { value: {} }],
		["not said and a field without a value", { value: {} }, { value: { on: null } }],
		["a value and a plan that hasn't it", { value: {} }, { unavailable: "plan" }]
	])("tells %s apart", async (_what, before, after) => {
		const h = setup(settings({ "repo.sponsor": before }));
		h.live.now = settings({ "repo.sponsor": after });
		await expect(reserve(h)).rejects.toThrow(/changed since the snapshot: repo\.sponsor\./);
	});

	it.each([
		["forbidden", "needs Administration"],
		["unsure", "GitHub's answer doesn't settle it"],
		["refused", "GitHub refused the request"]
	])("refuses a setting that can't be read (%s)", async (why, reason) => {
		const h = setup();
		h.live.now = settings({ "people.deploy-keys": { unread: { why, text: "x" }, needs: "Administration" } });
		await expect(reserve(h)).rejects.toMatchObject({
			message: expect.stringContaining(`people.deploy-keys could not be read (${reason}), so the delete is refused. Nothing was reserved.`)
		});
	});

	const many = (count: number) => ({
		"people.deploy-keys": { value: Array.from({ length: count }, (_, i) => ({ title: `key-${i}` })) }
	});

	it("keeps 10000 setting entries", async () => {
		const h = setup(many(10_000));
		await reserve(h);
		expect(saidLines(h)).toHaveLength(10_000);
	});

	it("refuses 10001, with the count, the limit, and that the owner can't help", async () => {
		const h = setup(many(10_001));
		await expect(reserve(h)).rejects.toThrow(
			/the repo has 10001 setting entries \(.*\), and 10000 is the most an approval keeps — the owner can't do anything about it in this version\. Nothing was reserved\./
		);
	});

	it("of a batch refuses a changed setting with its item", async () => {
		const h = setup();
		h.live.now = settings({ "repo.topics": { value: { topics: [] } } });
		await expect(batch(h)).rejects.toThrow(/item 1: .*these settings changed since the snapshot: repo\.topics/);
	});
});

describe("the delete's code", () => {
	const added = settings({ "people.deploy-keys": { value: [{ title: "ci", key: "ssh-first-value", read_only: true }, { title: "new" }] } });
	const less = settings({ "people.deploy-keys": { value: [] } });
	const unread = settings({ "people.deploy-keys": { unread: { why: "forbidden", text: "x" }, needs: "Administration" } });

	it("ends the approval over something new, before anything is deleted", async () => {
		const h = setup();
		await reserve(h);
		h.live.now = added;
		await expect(spend(h, "repo_delete")).rejects.toThrow(/these settings: people\.deploy-keys \(1 item came or changed\)/);
		expect(h.readState().reservation).toBeNull();
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it("keeps the approval when something is gone, after reading the repo again", async () => {
		const h = setup();
		await reserve(h);
		h.live.now = less;
		await spend(h, "repo_delete");
		expect(h.read.mock.calls).toEqual([["example-org/repo"], ["example-org/repo"]]);
		expect(deletes(h)).toHaveBeenCalled();
	});

	it("keeps the approval but refuses while a setting can't be read", async () => {
		const h = setup();
		await reserve(h);
		h.live.now = unread;
		await expect(spend(h, "repo_delete")).rejects.toThrow(/people\.deploy-keys could not be read \(needs Administration\)/);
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
	it("finds a change made between the approval and the draw", async () => {
		const h = setup();
		await approvedBatch(h);
		h.live.now = settings({ "code.refs": { value: ["refs/heads/next"] } });
		await expect(draw(h)).rejects.toThrow(/these settings: code\.refs \(1 item came or changed\)/);
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it("deletes when something is gone, after reading the repo", async () => {
		const h = setup();
		await approvedBatch(h);
		h.live.now = settings({ "people.deploy-keys": { value: [] } });
		await draw(h);
		expect(h.read).toHaveBeenLastCalledWith("example-org/repo");
		expect(h.read).toHaveBeenCalledTimes(2);
		expect(deletes(h)).toHaveBeenCalled();
	});

	it("leaves the item ready while a setting can't be read", async () => {
		const h = setup();
		await approvedBatch(h);
		h.live.now = settings({ "repo.topics": { unread: { why: "refused", text: "x" }, needs: "Metadata" } });
		await expect(draw(h)).rejects.toThrow(/repo\.topics could not be read \(GitHub refused the request\)/);
		expect(h.readState().grants[0]!.items[0]!.status).toBe("ready");
		expect(deletes(h)).not.toHaveBeenCalled();
	});

	it("drops the item of a snapshot without saved settings", async () => {
		const h = setup();
		await approvedBatch(h);
		forget(h);
		await expect(draw(h)).rejects.toThrow(/has no saved settings/);
		expect(deletes(h)).not.toHaveBeenCalled();
	});
});
