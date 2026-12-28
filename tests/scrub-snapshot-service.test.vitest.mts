/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-snapshot-service.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What the service does with the snapshot (#382, tests 19, 21 and 24): the format
 * number an open stamps and a delete reserve checks, the manual line for a webhook without a
 * URL, and a restore that refuses a snapshot kind it cannot read.
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { requireReadableKinds, restoreCompleteOf, restoreItemsOf } from "../src/scrub/service.ts";
import { waive, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { chainFixture, cleanHarnessDirs, grantFixture, harness, iso, READ_SET, T0 } from "./scrub-batch-harness.mjs";
import { NO_SETTINGS } from "./helpers/scrub-saved-settings.mts";

afterAll(() => cleanHarnessDirs());

type Mock = ReturnType<typeof vi.fn>;

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const CONSUME = { otp: "123456", ...ARGS };

const snapshotWith = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	takenAt: iso(T0),
	kinds: { labels: [] },
	issueState: {},
	settings: NO_SETTINGS,
	orgSecretAccess: { actions: [], dependabot: [], variables: [] },
	...over
});

/** The manual.md text, empty when nothing was written to it. */
const manual = (h: ReturnType<typeof harness>): string => {
	const path = join(dirname(h.statePath), "manual.md");
	return existsSync(path) ? readFileSync(path, "utf8") : "";
};

const WEBHOOKS = [
	{ id: 12, config: {} },
	{ id: 15, config: { url: "" } },
	{ id: 20, config: { url: "https://hooks.example.com/secret-path" } }
];
const URLLESS = "webhook(s) 12, 15 have no URL in the snapshot and are not recreated — check them by hand";

const readWith = (kinds: Record<string, unknown>) => ({
	kinds: { labels: [], ...kinds },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
});

const openGrant = () =>
	grantFixture({
		step: "open",
		items: [
			{
				id: 11,
				name: "example-org/repo",
				status: "ready",
				destructionSet: READ_SET(),
				npmProvenance: false,
				budgets: { transfersOut: 1 }
			}
		]
	});

const openSingle = async (h: ReturnType<typeof harness>): Promise<void> => {
	await h.call({
		action: "reserve",
		kind: "open",
		owner: "example-org",
		repo: "repo",
		scrubId: "scrub-1",
		budgets: { transfersOut: 5 },
		...ARGS
	});
	await h.call({ action: "session_open", reservationId: h.readState().reservation!.id, ...CONSUME });
};

describe("the format number an open stamps (24)", () => {
	it("a single open stamps 1", async () => {
		const h = harness({ chains: [] });
		await openSingle(h);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.snapshot).toMatchObject({ format: 1 });
	});

	it("a batch open's draw stamps 1", async () => {
		const h = harness({ chains: [], grants: [openGrant()] });
		await h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS });
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.snapshot).toMatchObject({ format: 1 });
	});

	const retakeSessions = [
		{
			openedAt: iso(T0),
			expiresAt: iso(T0 + 4_965_000),
			declared: { transfersOut: 5, snapshot: 2 },
			remaining: { transfersOut: 5, snapshot: 2 },
			globalShare: 500
		}
	];

	it("a retake over a snapshot without a number leaves it without one", async () => {
		const h = harness({ chains: [chainFixture({ phase: "snapshotted", sessions: retakeSessions, snapshot: snapshotWith() })] });
		await h.call({ action: "settings_snapshot", scrubToken: "tok-1" });
		const snapshot = h.readState().scrubs!["scrub-1"]!.chains[0]!.snapshot!;
		expect(snapshot.format).toBeUndefined();
		expect(h.github.readSnapshot).toHaveBeenCalledTimes(1); // the retake did read a new one
	});

	it("a retake over a snapshot with a number keeps it", async () => {
		const h = harness({
			chains: [chainFixture({ phase: "snapshotted", sessions: retakeSessions, snapshot: snapshotWith({ format: 1 }) })]
		});
		await h.call({ action: "settings_snapshot", scrubToken: "tok-1" });
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.snapshot).toMatchObject({ format: 1 });
	});

	const OLD =
		/the snapshot at example-org\/repo was taken by an older version and can miss settings — run abort until the issues are back \(they get new numbers\), then open the scrub again\. settings_snapshot does not repair it\. Nothing was reserved\./;

	it.each([
		["no number", snapshotWith()],
		["a lower number", snapshotWith({ format: 0 })]
	])("the delete reserve refuses a snapshot with %s: nothing reserved, no read, no code", async (_what, snapshot) => {
		const h = harness({ chains: [chainFixture({ snapshot })] });
		await expect(h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(OLD);
		expect(h.readState().reservation).toBeNull();
		expect(h.github.destructionSet).not.toHaveBeenCalled();
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});

	it("the batch delete reserve refuses it, naming the item", async () => {
		const h = harness({ chains: [chainFixture({ snapshot: snapshotWith() })] });
		await expect(
			h.call({
				action: "reserve",
				kind: "batch",
				step: "delete",
				scrubId: "scrub-1",
				...ARGS,
				items: [{ owner: "example-org", repo: "repo" }]
			})
		).rejects.toThrow(/item 1: the snapshot at example-org\/repo was taken by an older version/);
		expect(h.readState().reservation).toBeNull();
		expect(h.github.destructionSet).not.toHaveBeenCalled();
	});

	it("a snapshot with the number reserves, the single and the batch delete", async () => {
		const h = harness({ chains: [chainFixture({ snapshot: snapshotWith({ format: 1 }) })] });
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		expect(h.readState().reservation).not.toBeNull();
		const b = harness({ chains: [chainFixture({ snapshot: snapshotWith({ format: 1 }) })] });
		await b.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			...ARGS,
			items: [{ owner: "example-org", repo: "repo" }]
		});
		expect(b.readState().reservation).not.toBeNull();
	});

	it("an npm ack reserve does not look at the number", async () => {
		const h = harness({ chains: [chainFixture({ snapshot: snapshotWith() })] });
		await expect(
			h.call({ action: "reserve", kind: "npm_ack", owner: "example-org", repo: "repo", packages: ["@example/pkg"], ...ARGS })
		).resolves.toBeDefined();
		expect(h.readState().reservation).not.toBeNull();
	});
});

describe("a webhook without a URL is kept and named in manual.md by its id only (19)", () => {
	it("after a single open", async () => {
		const h = harness({ chains: [] });
		(h.github.readSnapshot as Mock).mockResolvedValue(readWith({ webhooks: WEBHOOKS }));
		await openSingle(h);
		const text = manual(h);
		expect(text).toContain(URLLESS);
		expect(text).not.toContain("hooks.example.com");
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.snapshot!.kinds.webhooks).toHaveLength(3);
	});

	it("after a batch open's draw", async () => {
		const h = harness({ chains: [], grants: [openGrant()] });
		(h.github.readSnapshot as Mock).mockResolvedValue(readWith({ webhooks: WEBHOOKS }));
		await h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS });
		const text = manual(h);
		expect(text).toContain(`example-org/repo: ${URLLESS}`);
		expect(text).not.toContain("hooks.example.com");
	});

	it("a snapshot whose webhooks all have a URL writes no such line", async () => {
		const h = harness({ chains: [] });
		(h.github.readSnapshot as Mock).mockResolvedValue(readWith({ webhooks: [WEBHOOKS[2]] }));
		await openSingle(h);
		expect(manual(h)).not.toContain("have no URL in the snapshot");
	});
});

describe("a restore over a snapshot kind it cannot read (21)", () => {
	const UNREADABLE = /the snapshot's labels cannot be read — nothing is counted as restored/;
	const chainWith = (labels: unknown) =>
		chainFixture({ snapshot: snapshotWith({ kinds: { labels } }), waivedItems: {}, restoreFailures: {} }) as never;

	it.each([
		["a labels kind that is an object", {}],
		["a labels kind that is a string", "bug"],
		["a nameless label", [{ color: "ff0000" }]],
		["a label with an empty name", [{ name: "" }]],
		["a label that is not an object", ["bug"]]
	])("restoreItemsOf and restoreCompleteOf throw for %s", (_what, labels) => {
		expect(() => restoreItemsOf("labels", labels)).toThrow(UNREADABLE);
		expect(() => restoreCompleteOf(chainWith(labels))).toThrow(UNREADABLE);
	});

	it("a kind or an inner list that is absent is empty, as today", () => {
		expect(restoreItemsOf("labels", undefined)).toEqual([]);
		expect(restoreItemsOf("variables", {})).toEqual([]);
		expect(restoreItemsOf("variables", { total_count: 1, variables: [{ name: "V", value: "x" }] })).toEqual(["V"]);
		expect(restoreItemsOf("environments", [{ name: "prod" }])).toEqual(["prod"]);
	});

	it.each([
		["an inner variables list that is not a list", [{ name: "prod", variables: { variables: {} } }]],
		["an environment variable without a name", [{ name: "prod", variables: { variables: [{ value: "x" }] } }]],
		["a branch policies block that is not an object", [{ name: "prod", branchPolicies: [] }]],
		["an environment without a name", [{ detail: {} }]]
	])("environments: %s throws", (_what, environments) => {
		expect(() => restoreItemsOf("environments", environments)).toThrow(
			/the snapshot's environments( variables| branch policies)? cannot be read/
		);
	});

	it("every named kind refuses a malformed value", () => {
		for (const kind of ["custom_properties", "collaborators", "teams", "milestones", "webhooks"]) {
			expect(() => restoreItemsOf(kind, {})).toThrow(new RegExp(`the snapshot's ${kind} cannot be read`));
		}
		expect(() => restoreItemsOf("variables", [])).toThrow(/the snapshot's variables cannot be read/);
	});

	const walked = (labels: unknown) =>
		chainFixture({
			phase: "walked",
			newId: 42,
			create: { attempted: iso(T0), confirmed: iso(T0) },
			sessions: [
				{
					openedAt: iso(T0),
					expiresAt: iso(T0 + 4_965_000),
					declared: { settings: 2 },
					remaining: { settings: 2 },
					globalShare: 500
				}
			],
			snapshot: snapshotWith({ kinds: { labels } })
		});

	it.each([
		["labels: {}", {}],
		["a nameless label", [{ color: "ff0000" }]]
	])("settings_restore refuses %s before it spends anything", async (_what, labels) => {
		const h = harness({ chains: [walked(labels)] });
		await expect(h.call({ action: "settings_restore", kinds: ["labels"], scrubToken: "tok-1" })).rejects.toThrow(UNREADABLE);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.settings).toBe(2);
	});

	it.each([
		["labels: {}", {}],
		["a nameless label", [{ color: "ff0000" }]]
	])("finish does not pass over %s, and says what to do", async (_what, labels) => {
		const h = harness({ chains: [chainFixture({ phase: "actions-on", movedOut: {}, snapshot: snapshotWith({ kinds: { labels } }) })] });
		await expect(h.call({ action: "finish", scrubToken: "tok-1" })).rejects.toThrow(
			/the snapshot's labels cannot be read — nothing is counted as restored\. Nothing was run\..*sudo gh-broker scrub retire example-org\/repo/
		);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("actions-on");
	});

	it("restore_waive refuses it too", async () => {
		const h = harness({ chains: [chainFixture({ phase: "walked", snapshot: snapshotWith({ kinds: { labels: {} } }) })] });
		await expect(h.call({ action: "restore_waive", scrubToken: "tok-1", kind: "labels", item: "bug", reason: "gone" })).rejects.toThrow(
			UNREADABLE
		);
	});

	it("session_status shows that chain as unreadable and the others as usual", async () => {
		const bad = chainFixture({ snapshot: snapshotWith({ kinds: { labels: {} } }) });
		const good = chainFixture({
			oldId: 12,
			oldName: "example-org/other",
			snapshot: snapshotWith({ kinds: { labels: [{ name: "bug" }] } })
		});
		const h = harness({ chains: [bad, good] });
		const status = (await h.call({ action: "session_status" })) as { chains: Array<{ repo: string; restoreComplete: unknown }> };
		const byRepo = Object.fromEntries(status.chains.map((c) => [c.repo, c.restoreComplete]));
		expect(byRepo["example-org/repo"]).toBe("unreadable");
		expect(byRepo["example-org/other"]).toBe(false);
	});
});

describe("the up-front check goes through every kind, not up to the first one not yet restored (S1)", () => {
	// `features` is always four unrestored items and comes first, so a check that stops at the
	// first unrestored item never reaches the malformed `teams` behind it.
	const KINDS = { features: {}, labels: [{ name: "bug" }], teams: {} };
	const BAD = /the snapshot's teams cannot be read — nothing is counted as restored/;
	const sessions = [
		{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: { settings: 2 }, remaining: { settings: 2 }, globalShare: 500 }
	];
	const walkedWith = (kinds: Record<string, unknown>, over: Record<string, unknown> = {}) =>
		chainFixture({
			phase: "walked",
			newId: 42,
			create: { attempted: iso(T0), confirmed: iso(T0) },
			waivedItems: {},
			sessions,
			snapshot: snapshotWith({ kinds }),
			...over
		});

	it("requireReadableKinds throws for it while restoreCompleteOf alone returns false", () => {
		const chain = walkedWith(KINDS) as never;
		expect(restoreCompleteOf(chain)).toBe(false);
		expect(() => requireReadableKinds(chain)).toThrow(BAD);
	});

	it("a readable snapshot passes the check, whatever is restored", () => {
		expect(() =>
			requireReadableKinds(walkedWith({ features: {}, labels: [{ name: "bug" }], teams: [{ slug: "core" }] }) as never)
		).not.toThrow();
	});

	it("settings_restore refuses it before the op is spent or anything is written", async () => {
		const h = harness({ chains: [walkedWith(KINDS)] });
		const before = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		await expect(h.call({ action: "settings_restore", kinds: ["features"], scrubToken: "tok-1" })).rejects.toThrow(BAD);
		const after = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(after.sessions[0]!.remaining.settings).toBe(2);
		expect(after.restoreKinds).toEqual(before.restoreKinds);
		expect(after.restoreFailures).toEqual(before.restoreFailures);
	});

	it("finish and restore_waive refuse it too, with the way out", async () => {
		const h = harness({ chains: [walkedWith(KINDS, { phase: "actions-on", movedOut: {} })] });
		await expect(h.call({ action: "finish", scrubToken: "tok-1" })).rejects.toThrow(
			/teams cannot be read.*sudo gh-broker scrub retire example-org\/repo/
		);
		const w = harness({ chains: [walkedWith(KINDS)] });
		await expect(w.call({ action: "restore_waive", scrubToken: "tok-1", kind: "labels", item: "bug", reason: "gone" })).rejects.toThrow(
			BAD
		);
	});

	it("session_status shows it as unreadable, not false", async () => {
		const h = harness({ chains: [walkedWith(KINDS)] });
		const status = (await h.call({ action: "session_status" })) as { chains: Array<{ restoreComplete: unknown }> };
		expect(status.chains[0]!.restoreComplete).toBe("unreadable");
	});
});

describe("an older snapshot's malformed environment protection is refused, never read as no rules (S4)", () => {
	const PROTECTION = /the snapshot's environment "prod" protection cannot be read — nothing is counted as restored/;
	const env = (detail: unknown) => ({ name: "prod", detail, variables: { total_count: 0, variables: [] }, secretCount: 0 });
	const chainWith = (detail: unknown, phase = "walked") =>
		chainFixture({
			phase,
			newId: 42,
			create: { attempted: iso(T0), confirmed: iso(T0) },
			sessions: [
				{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: { settings: 2 }, remaining: { settings: 2 }, globalShare: 500 }
			],
			snapshot: snapshotWith({ kinds: { features: {}, environments: [env(detail)] } })
		});

	it.each([
		["protection_rules that are not a list", { name: "prod", protection_rules: {} }],
		["a protection rule that is not an object", { name: "prod", protection_rules: ["x"] }],
		["a deployment_branch_policy of {}", { name: "prod", deployment_branch_policy: {} }],
		[
			"a deployment_branch_policy without a boolean",
			{ name: "prod", deployment_branch_policy: { protected_branches: "no", custom_branch_policies: false } }
		],
		["a detail that is not an object", "prod"],
		["a detail that is null", null],
		["a required_reviewers rule with no reviewers", { name: "prod", protection_rules: [{ id: 1, type: "required_reviewers" }] }],
		[
			"a required_reviewers rule with an empty reviewers list",
			{ name: "prod", protection_rules: [{ type: "required_reviewers", reviewers: [] }] }
		],
		[
			"a required_reviewers rule whose reviewers is not a list",
			{ name: "prod", protection_rules: [{ type: "required_reviewers", reviewers: {} }] }
		],
		[
			"a required_reviewers rule whose prevent_self_review is not a boolean",
			{ name: "prod", protection_rules: [{ type: "required_reviewers", prevent_self_review: "yes", reviewers: [{ type: "User" }] }] }
		],
		["a wait_timer rule whose timer is not a whole number", { name: "prod", protection_rules: [{ type: "wait_timer", wait_timer: "5" }] }],
		["a wait_timer rule with no timer", { name: "prod", protection_rules: [{ type: "wait_timer" }] }],
		["a rule without a type", { name: "prod", protection_rules: [{ id: 3 }] }],
		["a branch_policy rule with no deployment_branch_policy", { name: "prod", protection_rules: [{ type: "branch_policy" }] }],
		["a detail with none of its fields", { id: 9 }]
	])("requireReadableKinds refuses %s", (_what, detail) => {
		expect(() => requireReadableKinds(chainWith(detail) as never)).toThrow(PROTECTION);
	});

	it("a reviewer without an id is not this check's to refuse: the restore reports it", () => {
		const detail = { name: "prod", protection_rules: [{ type: "required_reviewers", reviewers: [{ type: "User", reviewer: {} }] }] };
		expect(() => requireReadableKinds(chainWith(detail) as never)).not.toThrow();
	});

	it("rules that are a list, a null policy and a missing detail are readable", () => {
		for (const detail of [{ name: "prod", protection_rules: [], deployment_branch_policy: null }, { name: "prod" }, undefined])
			expect(() => requireReadableKinds(chainWith(detail) as never)).not.toThrow();
	});

	it("settings_restore refuses it before anything is spent, and so does the gate before Actions goes back on", async () => {
		const bad = { name: "prod", protection_rules: {} };
		const h = harness({ chains: [chainWith(bad)] });
		await expect(h.call({ action: "settings_restore", kinds: ["environments"], scrubToken: "tok-1" })).rejects.toThrow(PROTECTION);
		const a = harness({ chains: [chainWith(bad, "restored")] });
		await expect(a.call({ action: "settings_restore", kinds: ["actions"], scrubToken: "tok-1" })).rejects.toThrow(PROTECTION);
		expect(a.readState().scrubs!["scrub-1"]!.chains[0]!.sessions[0]!.remaining.settings).toBe(2);
	});
});

describe("after abort and a new open, the delete reserve passes (24)", () => {
	it("the unnumbered chain is aborted, the new open stamps 1, and its delete reserve is not refused", async () => {
		const OLD = chainFixture({ phase: "moved-out", movedOut: {}, snapshot: snapshotWith() });
		const h = harness({ chains: [OLD] });
		await expect(h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/older version/
		);
		const aborted = (await h.call({ action: "abort", scrubToken: "tok-1" })) as { phase: string };
		expect(aborted.phase).toBe("aborted");
		await openSingle(h);
		h.clock.t += 300_000; // past the reservation slot's cooldown
		const state = h.readState();
		const chains = state.scrubs!["scrub-1"]!.chains;
		expect(chains).toHaveLength(2);
		expect(chains[1]!.snapshot).toMatchObject({ format: 1 });
		// The new chain stands at moved-out (the repo has no issues to move), so the reserve reaches the snapshot check.
		chains[1] = { ...chains[1]!, phase: "moved-out" };
		writeScrubFile(h.statePath, state, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
		h.store.read();
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		expect(h.readState().reservation).toMatchObject({ kind: "delete" });
	});
});

describe("root's scrub waive reads the snapshot the same way (S1)", () => {
	it("a malformed kind behind an unrestored one exits non-zero, saves nothing and leaves the marker alone", async () => {
		const chain = chainFixture({
			phase: "walked",
			newId: 42,
			create: { attempted: iso(T0), confirmed: iso(T0) },
			snapshot: snapshotWith({ kinds: { features: {}, teams: {} } }),
			restoreFailures: { features: [{ item: "has_issues", status: 403 }] }
		});
		const h = harness({ chains: [chain] });
		const before = readFileSync(h.statePath, "utf8");
		const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
		const writes: string[] = [];
		const io = {
			log: () => {},
			error: (line: string) => {
				throw new Error(line);
			},
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: never, expected: string) => {
				writes.push("store");
				writeScrubFile(path, state, owner, { expected });
			},
			rename: () => writes.push("rename"),
			readArchive: (path: string) => readFileSync(path, "utf8"),
			holdingMarkerRead: async () => {
				writes.push("marker read");
				return undefined;
			},
			holdingMarkerWrite: async () => {
				writes.push("marker write");
			},
			identity: async () => undefined,
			audit: () => writes.push("audit")
		};
		await expect(
			waive(
				["example-org/repo", "features", "has_issues", "--reason", "permission wall"],
				{ otp: { statePath: join(dirname(h.statePath), "otp.json") } } as never,
				io as never
			)
		).rejects.toThrow(/the snapshot's teams cannot be read/);
		expect(writes).toEqual([]);
		expect(readFileSync(h.statePath, "utf8")).toBe(before);
	});
});
