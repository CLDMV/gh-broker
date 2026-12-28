/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-private-kept.test.vitest.mts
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

/** After the switch to private, the broker tells its own change from somebody else's and keeps what a private repo no longer shows. */

import { describe, it, expect, vi, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { chainFixture, cleanHarnessDirs, harness, iso, READ_SET, T0 } from "./scrub-batch-harness.mts";
import { NO_SETTINGS } from "./helpers/scrub-settings.mts";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { archiveNotice, readScrubFile } from "../src/scrub/store.ts";
import { settingsStop } from "../src/scrub/stops.ts";
import { INVENTORY } from "../src/scrub/inventory.ts";
import { READ_SETTINGS, settingReads } from "../src/core/verbs/scrub/settings.ts";
import { answers, AT, failure } from "./helpers/scrub-settings.mts";

afterAll(cleanHarnessDirs);

const REPO = "example-org/repo";
const PAGES = "pages.site";
const SETS = "rules.rulesets";
const RULES = "rules.branch-protection";
const FORKING = "repo.forking";
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const ASKED = { approved: iso(T0), asked: iso(T0 - 60_000), at: iso(T0 - 59_000) };
const UNASKED = { approved: iso(T0) };
const CHANGED = "Different since the repo became private (read ";
const UNREAD_YET = "what the switch to private changed in the settings hasn't been read yet";
const MADE = "The scrub made this repo private on ";
const UNCONFIRMED = "GitHub never confirmed it.";

const site = (cname: string) => ({ value: { cname, public: true } });
const NO_SITE = { value: null };
const sets = (...names: string[]) => ({ value: names.map((name) => ({ name })) });
const UNREAD = { unread: { why: "forbidden", text: "GitHub refused" }, needs: "Administration" };
const rules = (...patterns: string[]) => ({ value: patterns.map((pattern) => ({ pattern })) });

/** What the public repo held, and what the same repo answers once it is private. */
const PUBLIC = { ...NO_SETTINGS, [PAGES]: site("docs.example.com"), [SETS]: sets("a", "b"), [RULES]: rules("main") };
const PRIVATE = { ...NO_SETTINGS, [PAGES]: NO_SITE, [SETS]: UNREAD, [RULES]: rules() };
const SWITCHED = { at: iso(T0), settings: { [PAGES]: NO_SITE, [SETS]: UNREAD, [RULES]: rules() } };

const snapshot = (settings: unknown = PUBLIC, over: Record<string, unknown> = {}) => ({
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
	issueState: {},
	settings,
	orgSecretAccess: { actions: [], dependabot: [], variables: [] },
	...over
});
const BUDGETS = { transfersOut: 5, snapshot: 3 };
const session = { openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: BUDGETS, remaining: BUDGETS, globalShare: 500 };
/** A chain whose issues are out, or one that has none, with its delete still to come. */
const moved = (over: Record<string, unknown> = {}) =>
	chainFixture({ movedOut: {}, sessions: [session], private: ASKED, snapshot: snapshot(PUBLIC, { switched: SWITCHED }), ...over });
const early = (over: Record<string, unknown> = {}) => moved({ phase: "snapshotted", snapshot: snapshot(), ...over });

type Live = { private?: boolean };
function world(chains: Array<Record<string, unknown>> = [], live: Live = { private: true }, grants: Array<Record<string, unknown>> = []) {
	const h = harness({ chains, grants });
	const now: Live = { ...live };
	const identity = vi.fn(async (name: string) =>
		name === REPO ? { id: 11, fullName: name, ownerType: "Organization", ...now } : undefined
	);
	const makePrivate = vi.fn(async (): Promise<void> => {
		now.private = true;
	});
	const readSettings = vi.fn(async (): Promise<any> => PRIVATE);
	const readSnapshot = vi.fn(async (): Promise<any> => snapshot());
	const allIssues = vi.fn(async () => ({ count: 0, lowest: undefined as number | undefined }));
	const destructionSet = vi.fn(async (): Promise<any> => READ_SET());
	Object.assign(h.github, {
		identity,
		makePrivate,
		readSettings,
		readSnapshot,
		allIssues,
		destructionSet,
		readProtection: vi.fn(async () => rules("main")),
		mayChangeVisibility: vi.fn(async () => true)
	});
	const chains_ = (): any[] => (h.readState().scrubs["scrub-1"] as any).chains;
	const chain = (): any => chains_().at(-1);
	const act = (action: string, over: Record<string, unknown> = {}): Promise<any> => h.call({ action, ...ARGS, ...over });
	const reserve = (over: Record<string, unknown> = {}): Promise<any> =>
		act("reserve", { kind: "delete", owner: "example-org", repo: "repo", ...over });
	const open = async (over: Record<string, unknown> = {}): Promise<any> => {
		await act("reserve", { kind: "open", owner: "example-org", repo: "repo", scrubId: "scrub-1", budgets: BUDGETS, ...over });
		return act("session_open", { reservationId: h.readState().reservation!.id, otp: "123456" });
	};
	return {
		h,
		live: now,
		identity,
		makePrivate,
		readSettings,
		readSnapshot,
		allIssues,
		destructionSet,
		chain,
		chains: chains_,
		act,
		reserve,
		open
	};
}

/** The refusal's text; empty when the call didn't refuse. */
const refusal = (call: Promise<unknown>): Promise<string> =>
	call.then(
		() => "",
		(err: unknown) => (err as Error).message
	);
const shown = (call: Promise<unknown>): Promise<string> =>
	call.then(
		(out) => JSON.stringify(out),
		(err: unknown) => `refused: ${(err as Error).message}`
	);

/** Rewrites the saved state. */
const edit = (h: { readState: () => unknown; statePath: string }, change: (state: any) => void): void => {
	const state: any = structuredClone(h.readState());
	change(state);
	writeScrubFile(h.statePath, state, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
};

describe("the delete after a switch", () => {
	it("goes on over what the switch changed, and prints it", async () => {
		const t = world([moved()]);
		const text = await shown(t.reserve());
		expect(text).toContain(CHANGED);
		expect(text).toContain("Pages (was docs.example.com, now none)");
		expect(text).toContain("Ruleset (2 saved, can't be read now)");
	});

	it("does the same in a batch", async () => {
		const t = world([moved()]);
		const items = [{ owner: "example-org", repo: "repo" }];
		const text = await shown(t.act("reserve", { kind: "batch", step: "delete", scrubId: "scrub-1", items }));
		expect(text).toContain(CHANGED);
	});

	it("stops at a person's later change, and takes a change back to the snapshot", async () => {
		const t = world([moved()]);
		t.readSettings.mockResolvedValue({ ...PRIVATE, [PAGES]: site("other.example.com") });
		expect(await refusal(t.reserve())).toContain("these settings changed since the snapshot: Pages.");
		t.readSettings.mockResolvedValue({ ...PRIVATE, [PAGES]: site("docs.example.com") });
		expect(await shown(t.reserve())).toContain(CHANGED);
	});

	it("marks a listed name in the printed value", async () => {
		const t = world([moved()]);
		await refusal(t.act("issue_search", { words: ["docs.example.com"] }));
		expect(await shown(t.reserve())).toContain("was docs.example.com (holds a listed name)");
	});

	it("refuses a repo that was public and is private without a reading, and takes none", async () => {
		const t = world([moved({ private: UNASKED, snapshot: snapshot(PUBLIC, { kinds: { meta: { private: false } } }) })]);
		expect(await refusal(t.reserve())).toContain(UNREAD_YET);
		expect(t.chain().snapshot.switched).toBeUndefined();
	});

	it("refuses at the use when the reading is gone", async () => {
		const t = world([moved()]);
		await refusal(t.reserve());
		expect(t.h.readState().reservation).toBeTruthy();
		edit(t.h, (state) => delete state.scrubs["scrub-1"].chains[0].snapshot.switched);
		const id = t.h.readState().reservation!.id;
		expect(await refusal(t.act("repo_delete", { reservationId: id, otp: "123456" }))).toContain(UNREAD_YET);
	});

	it("says what fell to zero through the switch", async () => {
		const t = world([moved({ destructionSet: READ_SET({ forks: 3, securityAdvisories: 2 }) })]);
		const text = await shown(t.reserve());
		expect(text).toContain("3 public forks were cut off when the repo became private. They stay public and keep the old content.");
		expect(text).toContain(
			"The repo had 2 security advisories when the scrub opened. A private repo doesn't show them, and they are gone after the delete."
		);
	});
});

describe("the reading after the switch", () => {
	it("is saved by the opening, with only the rows a private repo changes", async () => {
		const t = world([], { private: false });
		t.readSettings.mockResolvedValue({ ...PRIVATE, [FORKING]: { value: { allow_forking: true } } });
		await t.open();
		expect(Object.keys(t.chain().snapshot.switched?.settings ?? {}).sort()).toEqual([PAGES, RULES, SETS]);
	});

	it("never saves a row that was unread before the switch, which still has to be named", async () => {
		const t = world([], { private: false });
		t.readSnapshot.mockResolvedValue(
			snapshot({ ...PUBLIC, [SETS]: { unread: { why: "missing", text: "gone" }, needs: "Administration" } })
		);
		await t.open();
		expect(Object.keys(t.chain().snapshot.switched?.settings ?? {}).sort()).toEqual([PAGES, RULES]);
		edit(t.h, (state) => Object.assign(state.scrubs["scrub-1"].chains[0], { phase: "moved-out" }));
		t.h.clock.t += 120_000;
		expect(await refusal(t.reserve())).toContain("Ruleset");
		expect(t.h.readState().reservation).toBeNull();
	});

	it("saves nothing at a limit, and the next move reads", async () => {
		const t = world([early()]);
		t.allIssues.mockResolvedValue({ count: 2, lowest: 4 });
		t.readSettings.mockRejectedValueOnce(new Error("rate limit"));
		await t.act("issue_transfer_out");
		expect(t.chain().snapshot.switched).toBeUndefined();
		await t.act("issue_transfer_out");
		expect(t.chain().snapshot.switched?.settings?.[PAGES]).toEqual(NO_SITE);
	});

	it("is taken after a retake of a repo switched by hand, which keeps the first answers", async () => {
		const open = { environments: [{ name: "prod" }], meta: { private: false } };
		const t = world([early({ private: UNASKED, snapshot: snapshot(PUBLIC, { kinds: open }) })]);
		t.readSnapshot.mockResolvedValue(snapshot(PRIVATE, { kinds: { environments: [], meta: { private: true } } }));
		await t.act("settings_snapshot");
		const after = t.chain().snapshot;
		expect(after.settings[PAGES]).toEqual(PUBLIC[PAGES]);
		expect(after.settings[RULES]).toEqual(PUBLIC[RULES]);
		expect(after.kinds).toMatchObject({ environments: [{ name: "prod" }], meta: { private: false } });
		expect(after.switched?.settings?.[PAGES]).toEqual(NO_SITE);
	});

	it("is dropped by a second switch, and the delete's approval ends", async () => {
		const t = world([moved()]);
		await refusal(t.reserve());
		expect(t.h.readState().reservation).toBeTruthy();
		t.live.private = false;
		t.allIssues.mockResolvedValue({ count: 2, lowest: 4 });
		t.readSettings.mockRejectedValue(new Error("rate limit"));
		t.h.clock.t += 120_000;
		await refusal(t.act("issue_transfer_out"));
		expect(t.makePrivate).toHaveBeenCalledTimes(1);
		expect(t.chain().snapshot.switched).toBeUndefined();
		expect(t.h.readState().reservation).toBeNull();
	});
});

/** An aborted scrub that left the repo private. */
const left = (over: Record<string, unknown> = {}) => moved({ phase: "aborted", abortedAt: iso(T0), sessions: [], ...over });

describe("a new scrub of a repo still private from an earlier one", () => {
	const again = async (chains: Array<Record<string, unknown>>) => {
		const t = world(chains);
		t.readSnapshot.mockResolvedValue(snapshot(PRIVATE));
		const out = await t.open();
		return { t, out };
	};

	it("takes over the note and what a private repo no longer shows", async () => {
		const { t } = await again([left()]);
		expect(t.chains()[0].private.passed).toBeDefined();
		expect(t.chain().private).toMatchObject({ asked: ASKED.asked, at: ASKED.at });
		expect(t.chain().snapshot.settings[PAGES]).toEqual(PUBLIC[PAGES]);
		expect(t.chain().snapshot.switched?.settings?.[PAGES]).toEqual(NO_SITE);
	});

	const opened = (at: number, pages: string, over: Record<string, unknown> = {}) =>
		left({
			nonce: `nonce-${at}`,
			sessions: [{ ...session, openedAt: iso(at), closedAt: iso(at) }],
			snapshot: snapshot({ ...PUBLIC, [PAGES]: site(pages) }),
			...over
		});

	it("takes the newest of two by its opening, and passes both notes on", async () => {
		const { t } = await again([opened(T0 - 1000, "new.example.com"), opened(T0 - 2000, "old.example.com")]);
		expect(t.chain().snapshot.settings[PAGES]).toEqual(site("new.example.com"));
		expect(t.chains()[0].private.passed).toBeDefined();
		expect(t.chains()[1].private.passed).toBeDefined();
	});

	it("takes none when the newest has no readable settings, and counts what is hidden as not read", async () => {
		const { t, out } = await again([opened(T0 - 1000, "new.example.com", { snapshot: null }), opened(T0 - 2000, "old.example.com")]);
		expect(out.takeover).toContain("has no readable saved settings");
		expect(t.chain().snapshot.settings[PAGES]).toMatchObject({ unread: { why: "unsure" } });
		expect(t.chain().snapshot.settings[RULES]).toMatchObject({ unread: { why: "unsure" } });
		expect(t.chains()[0].private.passed).toBeDefined();
		expect(t.chains()[1].private.passed).toBeDefined();
	});

	it("keeps an aborted chain with the note until it was taken over", async () => {
		const t = world([left(), left({ private: { ...ASKED, passed: iso(T0) } })]);
		const [kept, passed] = readScrubFile(t.h.statePath).state.scrubs["scrub-1"]!.chains;
		expect(archiveNotice(kept!)).toBeUndefined();
		expect(archiveNotice(passed!)).toBeDefined();
		expect(passed!.private?.passed).toBe(iso(T0));
	});
});

describe("what a session that moved nothing is told", () => {
	it.each([
		["a confirmed switch", ASKED, MADE, "It was public before."],
		["an unconfirmed one", { approved: iso(T0), asked: iso(T0) }, "The scrub asked GitHub on ", UNCONFIRMED]
	])("says %s in session_status and session_close", async (_name, note, first, second) => {
		const t = world([early({ private: note })]);
		const status = await shown(t.act("session_status"));
		const closed = await shown(t.act("session_close"));
		for (const text of [status, closed]) {
			expect(text).toContain(first);
			expect(text).toContain(second);
		}
	});

	/** What root's retire prints of an unconfirmed switch, with the repo as `live` says. */
	const retired = async (live: Live): Promise<string> => {
		const t = world([early({ private: { approved: iso(T0), asked: iso(T0) } })]);
		const out: string[] = [];
		const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
		const deps = {
			log: (line: string) => void out.push(line),
			error: (line: string) => void out.push(line),
			now: () => T0,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: any, expected: string) => writeScrubFile(path, state, owner, { expected }),
			rename: (from: string, to: string) => renameSync(from, to),
			audit: () => {},
			holdingRepoId: async () => 22,
			identity: async () => ({ id: 11, fullName: REPO, ...live }),
			issueNodeById: async () => undefined,
			issuesAt: async () => []
		};
		const config = { otp: { statePath: join(t.h.statePath, "..", "otp.json") } } as never;
		await scrubCommand("retire", [REPO], config, deps as never);
		return out.join("\n");
	};

	it("has root's retire print the settings link", async () => {
		const text = await retired({ private: true });
		expect(text).toContain(UNCONFIRMED);
		expect(text).toContain("It reads as private now.");
		expect(text).toContain(`Make it public again at https://github.com/${REPO}/settings`);
	});

	it("has root's retire print no link for a repo that reads as public", async () => {
		const text = await retired({ private: false });
		expect(text).toContain("It reads as public now.");
		expect(text).not.toContain("Make it public again");
	});
});

describe("a state saved before these fields", () => {
	it("loads and keeps them when it has them", async () => {
		const t = world([moved({ private: { ...ASKED, kept: { kinds: {}, settings: PUBLIC, why: "w" } } })]);
		expect(t.chain().private.kept).toMatchObject({ why: "w" });
		expect(t.chain().snapshot.switched).toEqual(SWITCHED);
	});
});

describe("where nothing could be taken over", () => {
	const NEVER = "Never read, and gone after the delete if there was any: ";
	const none = { ...ASKED, kept: { kinds: {}, why: "nothing was taken" } };
	const unsure = { unread: { why: "unsure", text: "a private repo doesn't show it" } };
	const chain = (environments: unknown[]) =>
		moved({
			private: none,
			phase: "moved-out",
			snapshot: snapshot({ ...PRIVATE, [PAGES]: unsure }, { kinds: { environments }, switched: { at: iso(T0), settings: {} } })
		});

	it("names the environments in the delete's approval and in settings_diff when none is listed", async () => {
		const t = world([chain([])]);
		const reserved = await shown(t.reserve());
		const restored = world([{ ...chain([]), phase: "restored", newId: 11 }]);
		Object.assign(restored.h.github, {
			listRulesets: async () => [],
			defaultBranch: async () => "main",
			branchProtection: async () => null
		});
		const diffed = await shown(restored.act("settings_diff"));
		for (const text of [reserved, diffed]) {
			expect(text).toContain(NEVER);
			expect(text).toContain("Environment");
		}
	});

	it("leaves out an environment that is listed", async () => {
		const t = world([chain([{ name: "prod" }])]);
		const text = await shown(t.reserve());
		expect(text).toContain("Pages");
		expect(text).not.toContain("Environment");
	});
});

describe("what a later reading saves and says", () => {
	const PUB = { kinds: { meta: { private: false } } };
	const PRIV = { kinds: { meta: { private: true } } };
	const unread = { ...PUBLIC, [PAGES]: { unread: { why: "forbidden", text: "no" }, needs: "Pages" } };
	const { [PAGES]: _pages, ...others } = SWITCHED.settings;
	const hiddenPages = () => moved({ snapshot: snapshot(unread, { switched: { at: iso(T0), settings: others } }) });
	const other = { ...PRIVATE, [PAGES]: site("other.example.com") };

	it("goes on over a row unread before and empty now, and lists it", async () => {
		const t = world([hiddenPages()]);
		expect(await shown(t.reserve())).toContain("Never read, and gone after the delete if there was any: Pages");
		const id = t.h.readState().reservation!.id;
		expect(await refusal(t.act("repo_delete", { reservationId: id, otp: "123456" }))).not.toContain("changed since");
	});

	it.each([
		["a row unread before that holds something now", hiddenPages, ""],
		["a change after the switch", () => moved(), "now other.example.com"]
	])("goes on after one retake over %s", async (_name, chain, printed) => {
		const t = world([chain()]);
		t.readSettings.mockResolvedValue(other);
		expect(await refusal(t.reserve())).toContain("changed since");
		t.readSnapshot.mockResolvedValue(snapshot(other, PRIV));
		await t.act("settings_snapshot");
		const text = await shown(t.reserve());
		expect(text).not.toContain("refused:");
		expect(text).toContain(printed);
	});

	it("compares as usual while the repo is public", async () => {
		const t = world([moved({ snapshot: snapshot() })], { private: false });
		t.readSettings.mockResolvedValue(PUBLIC);
		expect(await shown(t.reserve())).not.toContain("refused:");
	});

	it("names a further session after a sent delete, and its opening reads", async () => {
		const sent = moved({
			private: { asked: ASKED.asked, at: ASKED.at },
			snapshot: snapshot(),
			delete: { attempted: iso(T0), confirmed: null },
			sessions: [{ ...session, closedAt: iso(T0) }]
		});
		expect(settingsStop(sent as never, PRIVATE as never, [], "reserve", true)?.text).toContain("Reserve a further session");
		const t = world([sent]);
		await t.open({ continuation: true });
		expect(t.chain().snapshot.switched).toBeDefined();
	});

	const WHY = "what the switch to private changed was read after this approval";

	/** A delete approved while the repo is public, which somebody then makes private: the next move saves the reading. */
	const readAfterApproval = async (reserved: (t: ReturnType<typeof world>) => Promise<unknown>) => {
		const t = world([moved({ private: UNASKED, snapshot: snapshot(PUBLIC, PUB) })], { private: false });
		t.readSettings.mockResolvedValue(PUBLIC);
		await reserved(t);
		const switchByHand = async () => {
			t.live.private = true;
			t.readSettings.mockResolvedValue(PRIVATE);
			t.allIssues.mockResolvedValue({ count: 2, lowest: 4 });
			await refusal(t.act("issue_transfer_out"));
			expect(t.chain().snapshot.switched).toBeDefined();
		};
		return { t, switchByHand };
	};

	it("ends a single approval given in public when the reading is saved, and refuses its use", async () => {
		const { t, switchByHand } = await readAfterApproval((world_) => world_.reserve());
		const id = t.h.readState().reservation!.id;
		await switchByHand();
		expect(t.h.readState().reservation).toBeNull();
		expect(await refusal(t.act("repo_delete", { reservationId: id, otp: "123456" }))).toContain("no reservation is pending");
	});

	it("ends a batch approval given in public when the reading is saved, and refuses its use", async () => {
		const items = [{ owner: "example-org", repo: "repo" }];
		let grantId = "";
		const { t, switchByHand } = await readAfterApproval(async (world_) => {
			await world_.act("reserve", { kind: "batch", step: "delete", scrubId: "scrub-1", items });
			const reservationId = world_.h.readState().reservation!.id;
			({ grantId } = await world_.act("batch_approve", { reservationId, otp: "123456" }));
		});
		await switchByHand();
		expect(t.h.readState().grants![0]!.items[0]).toMatchObject({ status: "dropped" });
		expect(await refusal(t.act("batch_draw", { grantId, owner: "example-org", repo: "repo" }))).toContain(WHY);
	});

	it("reads at the next move after a crash between the switch and the save of its reading", async () => {
		const before = world([early({ private: { approved: iso(T0) } })], { private: false });
		before.allIssues.mockResolvedValue({ count: 2, lowest: 4 });
		let disk: Record<string, unknown> = {};
		before.makePrivate.mockImplementation(async () => {
			disk = structuredClone(before.chain());
			before.live.private = true;
		});
		await refusal(before.act("issue_transfer_out"));
		// The broker starts again from what was saved when the request left.
		const t = world([{ ...disk, phase: "moved-out" }]);
		expect(t.chain().private.at).toBeUndefined();
		expect(await refusal(t.reserve())).toContain(UNREAD_YET);
		await t.act("issue_transfer_out");
		expect(await shown(t.reserve())).toContain(CHANGED);
	});

	it.each([
		["as the settings are", PUBLIC],
		["after a change made in public", { ...PUBLIC, [FORKING]: { value: { allow_forking: true } } }]
	])("lets the delete go on when GitHub refuses a second switch, %s", async (_name, live) => {
		const holding = { "node-1": { originalNumber: 1, resolution: "in-holding" } };
		const t = world([moved({ movedOut: holding })], { private: false });
		t.makePrivate.mockRejectedValue(failure(422, "Visibility change refused"));
		expect(await refusal(t.act("issue_transfer_out"))).toContain(`GitHub refused to make ${REPO} private`);
		expect(t.chain().snapshot.switched).toBeUndefined();
		t.readSettings.mockResolvedValue(live);
		const first = await refusal(t.reserve());
		if (live !== PUBLIC) {
			expect(first).toContain("settings_snapshot");
			t.readSnapshot.mockResolvedValue(snapshot(live, PUB));
			await t.act("settings_snapshot");
			await t.reserve();
		} else expect(first).toBe("");
		const id = t.h.readState().reservation!.id;
		const used = await refusal(t.act("repo_delete", { reservationId: id, otp: "123456" }));
		expect(used).not.toContain(UNREAD_YET);
		expect(used).not.toContain("changed since");
	});

	it("still names who GitHub doesn't name, where the snapshot didn't have the name either", async () => {
		const excepted = (pattern: string) => ({ value: [{ pattern, bypassForcePushAllowances: [{}] }] });
		const switched = { at: iso(T0), settings: { ...SWITCHED.settings, [RULES]: excepted("release") } };
		const t = world([moved({ snapshot: snapshot({ ...PUBLIC, [RULES]: excepted("main") }, { switched }) })]);
		t.readSettings.mockResolvedValue({ ...PRIVATE, [RULES]: excepted("release") });
		expect(await refusal(t.reserve())).toContain("somebody GitHub doesn't name");
	});

	it("tells protection that is there now from none listed after the switch", async () => {
		const unsure = (found?: true) => ({ unread: { why: "unsure", text: "not settled", ...(found ? { found } : {}) } });
		const switched = { at: iso(T0), settings: { ...SWITCHED.settings, [RULES]: unsure() } };
		const t = world([moved({ snapshot: snapshot(PUBLIC, { switched }) })]);
		t.readSettings.mockResolvedValue({ ...PRIVATE, [RULES]: unsure(true) });
		expect(await refusal(t.reserve())).toContain("Branch protection");
		t.readSettings.mockResolvedValue({ ...PRIVATE, [RULES]: unsure() });
		expect(await refusal(t.reserve())).toBe("");
	});

	it("counts a scanning that isn't configured as not read, where nothing was taken over", async () => {
		const id = "security.code-scanning";
		const t = world([left({ snapshot: null })]);
		t.readSnapshot.mockResolvedValue(snapshot({ ...PRIVATE, [id]: { value: { state: "not-configured" } } }, PRIV));
		await t.open();
		expect(t.chain().snapshot.settings[id]).toMatchObject({ unread: { why: "unsure" } });
	});

	it("names an environment variable whose value changed after the switch, and never the value", async () => {
		const env = (value: string) => [{ name: "prod", variables: { variables: [{ name: "REGION", value }] } }];
		const kinds = { meta: { private: false }, environments: env("north-first") };
		const t = world([moved({ snapshot: snapshot(PUBLIC, { switched: SWITCHED, kinds }) })]);
		t.readSnapshot.mockResolvedValue(snapshot(PRIVATE, { kinds: { meta: { private: true }, environments: env("south-later") } }));
		const text = await shown(t.act("settings_snapshot"));
		expect(text).toContain("prod/var/REGION (changed)");
		expect(text).not.toContain("north-first");
		expect(text).not.toContain("south-later");
		expect(t.chain().snapshot.kinds.environments).toEqual(env("north-first"));
	});

	it("names an environment added after the switch, and keeps the saved ones", async () => {
		const kinds = { meta: { private: false }, environments: [{ name: "prod" }] };
		const t = world([moved({ snapshot: snapshot(PUBLIC, { switched: SWITCHED, kinds }) })]);
		t.readSnapshot.mockResolvedValue(snapshot(PRIVATE, { kinds: { meta: { private: true }, environments: [{ name: "staging" }] } }));
		expect(await shown(t.act("settings_snapshot"))).toContain("staging (not in the saved ones)");
		expect(t.chain().snapshot.kinds.environments).toEqual([{ name: "prod" }]);
	});

	it("keeps the first public answers through a retake, a switch, a retake and a second switch", async () => {
		const t = world([early({ private: { approved: iso(T0) } })], { private: false });
		t.allIssues.mockResolvedValue({ count: 2, lowest: 4 });
		const first = () => expect(t.chain().snapshot.settings[PAGES]).toEqual(PUBLIC[PAGES]);
		t.readSnapshot.mockResolvedValue(snapshot(PUBLIC, PUB));
		await t.act("settings_snapshot");
		await refusal(t.act("issue_transfer_out"));
		first();
		t.readSnapshot.mockResolvedValue(snapshot(PRIVATE, PRIV));
		await t.act("settings_snapshot");
		first();
		t.live.private = false;
		t.h.clock.t += 120_000;
		await refusal(t.act("issue_transfer_out"));
		first();
		expect(t.makePrivate).toHaveBeenCalledTimes(2);
	});

	it("carries the number of advisories to a second scrub", async () => {
		const t = world([left({ destructionSet: READ_SET({ securityAdvisories: 2 }) })]);
		t.readSnapshot.mockResolvedValue(snapshot(PRIVATE, PRIV));
		await t.open();
		edit(t.h, (state) => Object.assign(state.scrubs["scrub-1"].chains.at(-1), { phase: "moved-out" }));
		expect(await shown(t.reserve())).toContain("The repo had 2 security advisories");
	});

	it("marks every row whose read lists environments as the environments are marked", async () => {
		const listing: string[] = [];
		for (const [id, entry] of Object.entries(READ_SETTINGS)) {
			const table = answers();
			const request = async (route: string, params: Record<string, unknown>) => {
				if (route.includes("/environments") || String(params.query).includes("pinnedEnvironments")) listing.push(id);
				const key = String(params.query).includes("pinnedEnvironments") ? "pins" : route;
				return { status: 200, headers: {}, ...(table[key] as { data: unknown }) };
			};
			await Promise.resolve(entry.read(AT, settingReads({ request } as never, AT))).catch(() => undefined);
		}
		expect(listing).toEqual(expect.arrayContaining(["rules.environment-apps", "rules.environment-pins"]));
		const mark = (id: string) => INVENTORY.find((row) => row.id === id)?.repo;
		for (const id of listing) expect([id, mark(id)]).toEqual([id, mark("rules.environments")]);
	});
});
