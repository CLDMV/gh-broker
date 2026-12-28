/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-identity.test.vitest.mts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The right repo, and nothing left out in silence (#397 6): a new snapshot names what it
 * doesn't take over, and a further session is reserved only for the chain's own repo.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chainFixture, cleanHarnessDirs, grantFixture, harness, iso, T0 } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

type Mock = ReturnType<typeof vi.fn>;
type Harness = ReturnType<typeof harness>;

const REPO = "example-org/repo";
const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const FURTHER = {
	action: "reserve",
	kind: "open",
	owner: "example-org",
	repo: "repo",
	scrubId: "scrub-1",
	continuation: true,
	budgets: { transfersOut: 1 },
	...ARGS
};

const identifies = (h: Harness, id: number | undefined): void => {
	(h.github.identity as Mock).mockResolvedValue(id === undefined ? undefined : { id, fullName: REPO });
};

const DELETED = { phase: "deleted", delete: { attempted: iso(T0), confirmed: iso(T0) } };

describe("a further session is for the chain's own repo", () => {
	it.each([
		["the old repo", {}, 11],
		["the new repo", { phase: "created", newId: 42 }, 42],
		["nothing yet, before the new repo exists", DELETED, undefined],
		["any repo while the create isn't proven", { ...DELETED, create: { attempted: iso(T0), confirmed: null } }, 99]
	])("opens with %s at the name", async (_what, over, id) => {
		const h = harness({ chains: [chainFixture(over)] });
		identifies(h, id);
		await h.call(FURTHER);
		const reservationId = h.readState().reservation!.id;
		await h.call({ action: "session_open", reservationId, otp: "123456", ...ARGS });
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.sessions).toHaveLength(2);
	});

	it.each([
		["a chain under way", {}],
		["a deleted chain with no create under way", DELETED]
	])("is refused for another repo at the name of %s, with nothing held", async (_what, over) => {
		const h = harness({ chains: [chainFixture(over)] });
		identifies(h, 99);
		await expect(h.call(FURTHER)).rejects.toThrow(
			`the repo at ${REPO} (id 99) is neither the chain's old id (11) nor its new id. Nothing was reserved.`
		);
		expect(h.readState().reservation).toBeNull();
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	});

	it("a batch of deletes still reserves for the old repo", async () => {
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			items: [{ owner: "example-org", repo: "repo" }],
			...ARGS
		});
		expect(h.readState().reservation).not.toBeNull();
	});

	it("a batch draw of a chain under way still refuses another repo", async () => {
		const h = harness({ grants: [grantFixture()] });
		identifies(h, 99);
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			"is id 99, not the recorded 11"
		);
	});
});

const hook = (id: number, url: string): Record<string, unknown> => ({
	id,
	url: `https://api.github.com/repos/${REPO}/hooks/${id}`,
	events: ["push"],
	active: true,
	config: { url, content_type: "json", insecure_ssl: "0" }
});

const AT_OPEN = {
	takenAt: iso(T0),
	format: 1,
	kinds: {
		collaborators: [
			{ login: "alice", role_name: "read" },
			{ login: "bob", role_name: "write" },
			{ login: "carol", role_name: "auditor" }
		],
		teams: [{ slug: "ops", permission: "admin" }],
		webhooks: [hook(12, "https://hooks.example.com/a")]
	},
	issueState: {},
	orgSecretAccess: { actions: ["KEPT"], dependabot: [], variables: [] }
};

const SNAPSHOTTED = chainFixture({
	phase: "snapshotted",
	snapshot: AT_OPEN,
	sessions: [{ openedAt: iso(T0), expiresAt: iso(T0 + 4_965_000), declared: { snapshot: 2 }, remaining: { snapshot: 2 }, globalShare: 500 }]
});

const retake = async (read: unknown): Promise<{ h: Harness; result: Record<string, unknown>; manual: string }> => {
	const h = harness({ chains: [SNAPSHOTTED] });
	(h.github.readSnapshot as Mock).mockResolvedValue(read);
	const result = (await h.call({ action: "settings_snapshot", scrubToken: "tok-1" })) as Record<string, unknown>;
	await h.store.flush();
	const path = join(dirname(h.statePath), "manual.md");
	return { h, result, manual: existsSync(path) ? readFileSync(path, "utf8") : "" };
};

describe("a new snapshot names what it leaves out", () => {
	const NOW = {
		kinds: {
			collaborators: [
				{ login: "alice", role_name: "admin" },
				{ login: "bob", role_name: "write" },
				{ login: "carol", role_name: "deployer" },
				{ login: "mallory", role_name: "read" }
			],
			teams: [
				{ slug: "ops", permission: "admin" },
				{ slug: "new\nteam", permission: "pull" }
			],
			webhooks: [hook(12, "https://hooks.example.com/b"), hook(13, "https://hooks.example.com/c")]
		},
		issueState: {},
		orgSecretAccess: { actions: ["KEPT", "ADDED"], dependabot: ["BOT"], variables: ["REGION"] }
	};

	it("in the result and in one line of manual.md, without a URL", async () => {
		const { result, manual } = await retake(structuredClone(NOW));
		expect(result.skipped).toEqual({
			collaborators: ["alice (raised)", "carol (changed)", "mallory (new)"],
			teams: ["new\nteam (new)"],
			webhooks: ["12 (changed)", "13 (new)"],
			secrets: ["ADDED (new, actions)", "BOT (new, dependabot)"],
			variables: ["REGION (new)"]
		});
		expect(result.accessGranting).toEqual({ collaborators: 3, teams: 1, webhooks: 1 });
		const lines = manual.split("\n").filter((line) => line.includes("leaves out"));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(
			"the new snapshot leaves out access that the snapshot before it didn't have: collaborators alice (raised), carol (changed), mallory (new); teams new\\u000ateam (new); webhooks 12 (changed), 13 (new); org secrets ADDED (new, actions), BOT (new, dependabot); org variables REGION (new). Set it by hand after the restore."
		);
		expect(lines[0]).not.toContain("://");
	});

	it("says nothing when nothing is left out", async () => {
		const { result, manual } = await retake(structuredClone({ ...AT_OPEN }));
		expect(Object.keys(result)).not.toContain("skipped");
		expect(manual).not.toContain("leaves out");
	});
});
