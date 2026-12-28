/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-settle-waive.test.vitest.mts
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

/**
 * Restore items and owed locks given up under the owner's code: `settle.waive` of a further session.
 */

import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { listPrint, scrubKey } from "../src/scrub/words-store.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { SNAPSHOT_FORMAT, type ChainRecord, type RestoreFailure, type ScrubState } from "../src/scrub/types.ts";
import { actionArgs, chain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
import { AT, REPO, cleanSettleDirs, settling } from "./helpers/scrub-settle-harness.mts";

const rows = vi.hoisted(() => ({ audit: [] as Array<{ detail?: string }> }));
vi.mock("@octokit/core", () => ({ Octokit: class {} }));
vi.mock("../src/audit.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/audit.ts")>()),
	audit: (row: { detail?: string }) => {
		rows.audit.push(row);
	}
}));

beforeEach(() => {
	rows.audit.length = 0;
});
afterAll(() => {
	cleanRestoreDirs();
	cleanSettleDirs();
});

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const WAY = "settle: { waive: [{ kind, item, reason }] }";

type Failure = { item: string; status: number; kind?: "read" | "mapping" | "protected-env" };
const failed = (kind: string, ...list: Failure[]): Partial<ChainRecord> => ({ restoreFailures: { [kind]: list } });
const give = (kind: string, item: string, reason = "not wanted") => ({ kind, item, reason });
const waive = (...list: Array<ReturnType<typeof give>>) => ({ waive: list });
const built = (over: Partial<ChainRecord> = {}, gh: Partial<ScrubGithub> = {}) =>
	settling(over, { actionsEnabled: vi.fn(async () => false), ...gh });
type Built = ReturnType<typeof built>;
const lines = (h: Built): string => {
	const path = join(h.dir, "manual.md");
	return existsSync(path) ? readFileSync(path, "utf8") : "";
};

const refusal = async (h: Built, settle: unknown): Promise<string> => {
	const text = await h.reserve(settle).then(
		() => "",
		(e: Error) => e.message
	);
	expect(h.state().reservation).toBeNull();
	return text;
};

const rootWaive = (h: Built, kind: string, item: string) =>
	scrubCommand(
		"waive",
		[REPO, kind, item, "--reason", "not wanted"],
		{ otp: { statePath: join(h.dir, "otp.json") } } as never,
		{
			log: () => {},
			error: () => {},
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, next: ScrubState, expected: string) => writeScrubFile(path, next, OWNER, { expected }),
			rename: renameSync,
			audit: () => {},
			identity: async () => ({ id: 42, fullName: REPO, private: true }),
			actionsEnabled: async () => false
		} as never
	);

/** A chain whose snapshot has one protected environment, of a repo that was public or private, with its failure. */
const protectedProd = (was: "public" | "private", failure: RestoreFailure): Partial<ChainRecord> => {
	const base = chain().snapshot!;
	const meta = { ...(base.kinds.meta as Record<string, unknown>), private: was === "private", visibility: was };
	const prod = {
		name: "prod",
		detail: { name: "prod", protection_rules: [{ type: "wait_timer", wait_timer: 30 }] },
		variables: { total_count: 0, variables: [] },
		branchPolicies: { total_count: 0, branch_policies: [] },
		secretCount: 0
	};
	return {
		snapshot: { ...base, format: SNAPSHOT_FORMAT, kinds: { ...base.kinds, meta, environments: [prod] } },
		...failed("environments", failure)
	};
};
const publicRepo = (): Partial<ChainRecord> => protectedProd("public", { item: "prod", status: 0, kind: "protected-env" });

const listed = (h: Built, words: string[]): void => {
	const id = "a".repeat(32);
	mkdirSync(join(h.dir, "words"), { recursive: true });
	writeFileSync(join(h.dir, "words", `${scrubKey("scrub-1")}-11-${id}.json`), JSON.stringify({ words }));
	h.change((c) => ({ words: { id, count: words.length, at: AT, approved: AT, print: listPrint(c.nonce, { words }) } }));
};

describe("a restore item given up under the owner's code", () => {
	const bug = failed("labels", { item: "bug", status: 403 });

	it("is named in the approval with what was seen and the agent's reason", async () => {
		const h = built(bug);
		const text = await h.approval(waive(give("labels", "bug", "not worth it")));
		expect(text).toContain('The label "bug" won\'t be there until someone creates it.');
		expect(text).toContain("The broker saw: GitHub answered 403 at the last try.");
		expect(text).toContain('The agent says, not checked: "not worth it"');
		expect(h.stored().waivedItems).toEqual({});
		expect(h.github.actionsEnabled).not.toHaveBeenCalled();
		// The open records it as the owner's, with its lines in manual.md and the audit.
		const id = h.state().reservation?.id;
		await expect(h.open()).resolves.toBeDefined();
		expect(h.stored().waivedItems.labels).toEqual([{ item: "bug", reason: "not worth it", by: "owner" }]);
		const line = `${REPO}: the restore of labels "bug" was waived; the agent says: not worth it`;
		expect(lines(h)).toContain(`scrub-1 ${line} (settled by the owner in reservation ${id})`);
		expect(rows.audit.map((r) => r.detail)).toContain(`settled by the owner in reservation ${id}: ${line}`);
	});

	it("says for each kind of thing what giving it up leaves", async () => {
		const seen = (item: string, status = 403) => [{ item, status }];
		const access = "actions-secret:DEPLOY_TOKEN";
		const restoreFailures = { teams: seen("infra"), variables: seen("ENV", 500), secret_access: seen(access), actions: seen("actions") };
		const h = built({ restoreFailures, unlocked: { "3": { reason: "resolved" } } });
		const all = [
			give("teams", "infra"),
			give("variables", "ENV"),
			give("secret_access", access),
			give("actions", "actions"),
			give("lock", "3")
		];
		const text = await h.approval(waive(...all));
		expect(text).toContain('"infra" under teams is given up. The team has no access until someone adds it.');
		expect(text).toContain("The repo can't use the organization secret DEPLOY_TOKEN until someone adds it.");
		expect(text).toContain("Actions stays off. The broker won't switch it on again.");
		expect(text).toContain("Actions is off.");
		expect(text).toContain("First it settles 5 things");
		expect(text).toContain("The issue that was #3 of example-org/repo, reason resolved, stays open for comments. Its lock isn't put back.");
		await expect(h.open()).resolves.toBeDefined();
		expect([h.stored().unlocked, h.stored().locks]).toEqual([undefined, { "3": { reason: "resolved" } }]);
		expect(lines(h)).toContain("the lock of issue #3 was waived; the agent says: not wanted. Lock it by hand:");
	});

	it("is given up where only root could before: a protected environment", async () => {
		const h = built(publicRepo());
		const text = await h.approval(waive(give("environments", "prod")));
		expect(text).toContain('Environment "prod" is given up because the repo stays private.');
		expect(text).toContain("The broker saw: The repo is private.");
		expect(text).toContain("A workflow that names it runs without protection. Actions can come on after this.");
		await expect(h.open()).resolves.toBeDefined();
		expect(h.stored().waivedItems.environments).toEqual([{ item: "prod", reason: "not wanted", by: "owner" }]);
		const status = await h.call({ action: "session_status" });
		expect(JSON.stringify(status)).toContain('"waived":{"private":["prod"]}');
	});

	it.each([
		[403, undefined, "GitHub answered 403 at the last try."],
		[0, "mapping" as const, "At least one required reviewer couldn't be matched."]
	])("says what a protected environment of a private repo is left without, after status %i", async (status, kind, saw) => {
		const h = built(protectedProd("private", { item: "prod", status, ...(kind ? { kind } : {}) }));
		const text = await h.approval(waive(give("environments", "prod")));
		expect(text).toContain('Environment "prod" is given up. It stays unprotected or missing until someone sets it up.');
		expect(text).toContain("A workflow that names it runs without protection. Actions can come on after this.");
		expect(text).toContain(`The broker saw: ${saw}`);
		expect(text).not.toContain("because the repo stays private");
	});

	it.each([
		["a/b", 'Environment "a/b" is given up.'],
		["a/b/var/REGION", 'The variable REGION of environment "a/b" is given up.'],
		["a/b/policy/release/*", 'The branch policy release/* of environment "a/b" is given up.']
	])('takes an environment\'s own "/" as part of its name: %s', async (item, says) => {
		const h = built(failed("environments", { item, status: 403 }));
		expect(await h.approval(waive(give("environments", item)))).toContain(says);
	});
});

const OWED = "isn't something this scrub still owes";
const label = (status: number, item = "secret-name") => failed("labels", { item, status });
const gone = { ...label(403), waivedItems: { labels: [{ item: "secret-name", reason: "r", by: "root" as const }] } };
const off = failed("actions", { item: "actions:off", status: 500 });
const away = { unlocked: { "3": { reason: null } }, movedOut: { n: { originalNumber: 3, resolution: "in-holding" as const } } };

describe("what the owner's code doesn't give up", () => {
	it.each([
		["nothing of the kind failed", {}, "labels", "secret-name", "has no failure on record: run settings_restore"],
		["a lock whose issue is away", away, "lock", "3", "is for an issue that is still away: the broker locks it again once it is back"],
		["the agent's own to give up", label(404), "labels", "secret-name", "is yours to give up: call restore_waive"],
		["Actions that couldn't be switched off", off, "actions", "actions:off", "can't be given up by anyone"],
		["no lock owed", {}, "lock", "constructor", OWED],
		["given up already", gone, "labels", "secret-name", OWED]
	])("%s", async (_what, over, kind, item, says) => {
		const text = await refusal(built(over), waive(give(kind, item, "private words")));
		expect(text).toContain(`waive number 1 ${says}`);
		expect(text).toContain("Nothing was reserved.");
		expect(text).not.toContain("secret-name");
		expect(text).not.toContain("private words");
	});

	it("says every fault in one answer, each by its position", async () => {
		const h = built(failed("labels", { item: "bug", status: 403 }, { item: "own", status: 422 }));
		const text = await refusal(h, waive(give("labels", "gone"), give("labels", "bug"), give("labels", "own")));
		expect(text).toMatch(/waive number 1 has no failure on record[^;]*; waive number 3 is yours to give up/);
		expect(text).not.toContain("waive number 2");
	});

	it("says every fault of the entries themselves in one answer", async () => {
		const long = "x".repeat(301);
		const text = await refusal(built(), waive(give("labels", long), give("labels", "a"), give("labels", "a"), give("labels", "b", long)));
		expect(text).toContain('number 1 has a "item" of more than 300 characters');
		expect(text).toContain("number 3 names the same item as number 2");
		expect(text).toContain('number 4 has a "reason" of more than 300 characters');
		expect(text).not.toContain(long);
		const many = Array.from({ length: 21 }, (_, i) => give("labels", `l${i}`));
		expect(await refusal(built(), waive(...many))).toContain('takes at most 20 entries in "waive": run settings_restore again first');
	});

	it("says where a start over has taken the failure with it", async () => {
		const h = built(label(403, "bug"), { identity: vi.fn(async () => undefined) });
		const text = await refusal(h, { lost: true, ...waive(give("labels", "bug")) });
		expect(text).toContain("waive number 1 went with the repo that is gone");
	});

	it("leaves out at the open what was restored since, and takes the rest", async () => {
		const h = built(failed("teams", { item: "a", status: 403 }, { item: "b", status: 403 }));
		await h.approval(waive(give("teams", "a"), give("teams", "b")));
		h.change(() => ({ restoreKinds: { teams: ["a"] }, phase: "restored" }));
		await expect(h.open()).resolves.toBeDefined();
		expect(h.stored().waivedItems.teams?.map((w) => w.item)).toEqual(["b"]);
	});

	it("leaves out at the open what secret_access granted since, and takes the rest", async () => {
		const [a, b] = ["actions-secret:DEPLOY_TOKEN", "actions-secret:NPM_TOKEN"];
		const h = built(failed("secret_access", { item: a, status: 403 }, { item: b, status: 403 }));
		await h.approval(waive(give("secret_access", a), give("secret_access", b)));
		const done = [{ kind: "actions-secret", name: "DEPLOY_TOKEN", gone: false }];
		h.change(() => ({ ...failed("secret_access", { item: b, status: 403 }), secretAccess: { at: AT, done } }));
		await expect(h.open()).resolves.toBeDefined();
		expect(h.stored().waivedItems.secret_access?.map((w) => w.item)).toEqual([b]);
	});

	it.each([
		["read" as const, 500, "At the last try its list could not be read (status 500)."],
		["mapping" as const, 0, "The broker couldn't match it to anything on GitHub, so it wasn't fully set."],
		[undefined, 0, "GitHub gave no answer at the last try."]
	])("says what was seen of a %s failure with status %i", async (kind, status, says) => {
		const h = built(failed("teams", { item: "infra", status, ...(kind ? { kind } : {}) }));
		expect(await h.approval(waive(give("teams", "infra")))).toContain(says);
	});

	it.each([
		["is public", { private: false }, "waive number 1 can't be given up: the repo is public again, so settings_restore can restore it"],
		["can't be read as private or public", {}, "what is to be settled could not be read"]
	])("leaves the environment where the repo %s", async (_what, privacy, says) => {
		const h = built(publicRepo(), { identity: vi.fn(async () => ({ id: 42, fullName: REPO, ...privacy })) });
		expect(await refusal(h, waive(give("environments", "prod")))).toContain(says);
	});

	const actions = failed("actions", { item: "actions", status: 403 });

	it("needs Actions off, and keeps the approval when that can't be read at the open", async () => {
		const on = built(actions, { actionsEnabled: vi.fn(async () => true) });
		expect(await refusal(on, waive(give("actions", "actions")))).toContain("waive number 1 needs Actions off, and it is on.");
		const h = built(actions);
		await h.approval(waive(give("actions", "actions")));
		vi.mocked(h.github.actionsEnabled).mockRejectedValueOnce(new Error("GitHub is away"));
		await expect(h.open()).rejects.toThrow(/could not be read/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		await expect(h.open()).resolves.toBeDefined();
		expect(h.stored().waivedItems.actions).toHaveLength(1);
	});

	it("voids the approval when what was seen has changed", async () => {
		const h = built(failed("labels", { item: "bug", status: 403 }));
		await h.approval(waive(give("labels", "bug")));
		h.change(() => failed("labels", { item: "bug", status: 500 }));
		await expect(h.open()).rejects.toThrow(/What was approved has changed:\n- waive number 1\n/);
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.stored().waivedItems).toEqual({});
	});
});

describe("a name or reason with a listed word", () => {
	it("is in the approval in full, marked, and nowhere else", async () => {
		const h = built(failed("labels", { item: "acme-bug", status: 403 }));
		listed(h, ["acme"]);
		const text = await h.approval(waive(give("labels", "acme-bug", "acme asked")));
		expect(text).toContain('The label "acme-bug" won\'t be there until someone creates it. (holds a listed name)');
		expect(text).toContain('"acme asked" (holds a listed name)');
		await expect(h.open()).resolves.toBeDefined();
		expect(h.stored().waivedItems.labels?.[0]).toMatchObject({ item: "acme-bug" });
		const out = [lines(h), ...rows.audit.map((r) => r.detail ?? "")].join("\n");
		expect(out).toContain('the restore of labels "(a name that holds a listed word)"');
		expect(out).toContain("(a reason that holds a listed word)");
		expect(out).not.toContain("acme");
	});

	it("is left out of session_status", async () => {
		const h = built(publicRepo());
		listed(h, ["prod"]);
		await h.approval(waive(give("environments", "prod")));
		await expect(h.open()).resolves.toBeDefined();
		expect(JSON.stringify(await h.call({ action: "session_status" }))).toContain('"private":["(a name that holds a listed word)"]');
	});

	it("is searched for in the words that wait for a code too, and counts as listed where a list can't be read", async () => {
		const h = built(failed("labels", { item: "zeta", status: 403 }));
		listed(h, ["acme"]);
		const id = "b".repeat(32);
		writeFileSync(join(h.dir, "words", `${scrubKey("scrub-1")}-11-${id}.json`), JSON.stringify({ words: ["acme", "zeta"] }));
		h.change((c) => ({ words: { ...c.words!, proposed: { id, count: 2, at: AT } } }));
		expect(await h.approval(waive(give("labels", "zeta")))).toContain("(holds a listed name)");
		const lost = built(failed("labels", { item: "bug", status: 403 }));
		listed(lost, ["acme"]);
		lost.change((c) => ({ words: { ...c.words!, print: "0".repeat(64) } }));
		expect(await lost.approval(waive(give("labels", "bug")))).toContain("(the word list can't be read, so this wasn't searched)");
		await expect(lost.open()).resolves.toBeDefined();
		expect(lines(lost)).toContain('the restore of labels "(a name that holds a listed word)"');
	});
});

const left = (c: ChainRecord) => ({
	waived: Object.fromEntries(
		Object.entries(c.waivedItems).map(([kind, list]) => [kind, list.map(({ item, reason }) => ({ item, reason }))])
	),
	failures: c.restoreFailures,
	phase: c.phase,
	unlocked: c.unlocked,
	locks: c.locks
});

describe("root's waive and the owner's code are one rule", () => {
	it.each([
		["labels", "bug", failed("labels", { item: "bug", status: 403 })],
		["labels", "bug", failed("labels", { item: "bug", status: 500, kind: "read" })],
		["labels", "bug", failed("labels", { item: "bug", status: 0, kind: "mapping" })],
		["teams", "infra", failed("teams", { item: "infra", status: 500 })],
		["actions", "actions", failed("actions", { item: "actions", status: 403 })],
		["secret_access", "actions-secret:DEPLOY_TOKEN", failed("secret_access", { item: "actions-secret:DEPLOY_TOKEN", status: 403 })],
		["environments", "prod", publicRepo()],
		["lock", "3", { unlocked: { "3": { reason: "resolved" as const } } }]
	])("%s %s: the same chain", async (kind, item, over) => {
		const root = built(over);
		await expect(rootWaive(root, kind, item)).resolves.toBe(0);
		const owner = built(over);
		await owner.approval(waive(give(kind, item)));
		await expect(owner.open()).resolves.toBeDefined();
		expect(left(owner.stored())).toEqual(left(root.stored()));
	});
});

describe("the refusals that name root's command name the owner's way too", () => {
	const onboarding = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: AT };
	const harness = (over: Partial<ChainRecord>, github: Parameters<typeof restoreHarness>[1] = {}) =>
		restoreHarness(scrubFixture([chain({ onboarding, ...over })]), github);

	const call = (args: Record<string, unknown>, github?: Parameters<typeof restoreHarness>[1]) => (over: Partial<ChainRecord>) =>
		harness(over, github).call(actionArgs(args));
	const noLock = {
		lockIssue: vi.fn(async () => {
			throw new Error("no lock");
		})
	};
	/** A chain `finish` has nothing left to check on but the lock it owes. */
	const lockOwed: Partial<ChainRecord> = {
		phase: "actions-on",
		snapshot: { ...chain().snapshot!, kinds: {}, orgSecretAccess: { actions: [], dependabot: [], variables: [] } },
		secretAccess: { at: AT, done: [] },
		unlocked: { "1": { reason: "resolved" } }
	};
	const actionsOn = call({ action: "settings_restore", kinds: ["actions"] });

	it.each([
		["finish with items left", call({ action: "finish" }), { phase: "actions-on" as const }, "not every restore item"],
		["finish with a lock still owed", call({ action: "finish" }, noLock), lockOwed, "is not locked again"],
		[
			"actions over environments that wait",
			actionsOn,
			{ ...publicRepo(), phase: "restored" as const, restoreKinds: { environments: ["prod"] } },
			"settings_restore actions is refused while the repo is private"
		],
		["actions over environments not applied", actionsOn, { phase: "restored" as const }, "settings_restore actions is refused"]
	])("%s", async (_what, send, over, refusedFor) => {
		const answer = send(over);
		await expect(answer).rejects.toThrow(refusedFor);
		await expect(answer).rejects.toThrow(WAY);
	});

	it("manual.md for a failure only root could waive, and restore_waive on it", async () => {
		const base = chain().snapshot!;
		const snapshot = { ...base, kinds: { ...base.kinds, labels: [{ name: "bug", color: "d73a4a", description: "" }] } };
		const no = Object.assign(new Error("no"), { status: 500, response: { status: 500 } });
		const h = restoreHarness(scrubFixture([chain({ onboarding, snapshot })]), { createLabel: vi.fn(async () => Promise.reject(no)) });
		await h.call(actionArgs({ action: "settings_restore", kinds: ["labels"] }));
		expect(h.manual()).toContain(WAY);
		const mine = { action: "restore_waive", kind: "labels", item: "bug", reason: "r" };
		await expect(h.call(actionArgs(mine))).rejects.toThrow(WAY);
	});
});
