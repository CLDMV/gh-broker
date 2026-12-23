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
import { restoreCompleteOf, restoreItemsOf } from "../src/scrub/service.ts";
import { chainFixture, cleanHarnessDirs, grantFixture, harness, iso, READ_SET, T0 } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

type Mock = ReturnType<typeof vi.fn>;

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const CONSUME = { otp: "123456", ...ARGS };

const snapshotWith = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	takenAt: iso(T0),
	kinds: { labels: [] },
	issueState: {},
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
		expect(snapshot.takenAt).not.toBe(iso(T0)); // the retake did take a new one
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
		await h.call({ action: "reserve", kind: "npm_ack", owner: "example-org", repo: "repo", packages: ["@example/pkg"], ...ARGS });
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
