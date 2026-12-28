/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-restore-failures.test.vitest.mts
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
 * Restore and org secret failures (#386): who may waive what, what a failed list read records, the Actions read before
 * a waive of `actions` and the refusals after it.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { waive, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { scrubGithub, type ScrubGithub } from "../src/scrub/github.ts";
import type { ChainRecord, ScrubState } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const SETTINGS = `https://github.com/${REPO}/settings/actions`;
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

type Harness = ReturnType<typeof restoreHarness>;

const onboarding = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) };
const withKinds = (kinds: Record<string, unknown>): ChainRecord["snapshot"] => {
	const snapshot = chain().snapshot!;
	return { ...snapshot, kinds: { ...snapshot.kinds, ...kinds } };
};
const built = (over: Partial<ChainRecord> = {}, gh: Record<string, unknown> = {}): Harness =>
	restoreHarness(scrubFixture([chain({ onboarding, ...over })]), {
		actionsEnabled: vi.fn(async () => false),
		...gh
	} as Partial<ScrubGithub>);
const stored = (h: Harness): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
const failWith = (status: number, message = "failed") => Object.assign(new Error(message), { status, response: { status } });
const failing = (status: number, message?: string) =>
	vi.fn(async () => {
		throw failWith(status, message);
	});
const restore = (h: Harness, ...kinds: string[]) => h.call(actionArgs({ action: "settings_restore", kinds }));
const agentWaive = (h: Harness, kind: string, item: string) =>
	h.call(actionArgs({ action: "restore_waive", kind, item, reason: "checked" }));

/** Root's waive against the harness's store; `enabled` is what GitHub says about Actions. */
const rootWaive = (h: Harness, kind: string, item: string, enabled = false, out: string[] = []) =>
	waive(
		[REPO, kind, item, "--reason", "owner confirmed"],
		{ otp: { statePath: join(h.dir, "otp.json") } } as never,
		{
			log: (line: string) => void out.push(line),
			error: (line: string) => void out.push(line),
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
			rename: (from: string, to: string) => renameSync(from, to),
			actionsEnabled: async () => enabled,
			audit: () => {}
		} as never
	);

/** Actions ready to be restored: every protected environment is applied. */
const restorable: Partial<ChainRecord> = {
	phase: "restored",
	restoreKinds: { environments: ["prod", "prod/var/REGION", "prod/policy/main"] }
};

describe("who may waive what", () => {
	it.each([0, 409, 500])("an item that failed with %i: root waives it, the agent is refused with root's command", async (status) => {
		const h = built({ restoreFailures: { teams: [{ item: "infra", status }] } });
		await expect(agentWaive(h, "teams", "infra")).rejects.toThrow(`"sudo gh-broker scrub waive ${REPO} teams infra --reason <text>"`);
		await expect(rootWaive(h, "teams", "infra")).resolves.toBe(0);
		expect(stored(h).waivedItems.teams).toEqual([{ item: "infra", reason: "owner confirmed", by: "root" }]);
	});

	it("a team with a custom role: root waives it, the agent is refused", async () => {
		const h = built({ snapshot: withKinds({ teams: [{ slug: "infra", permission: "my-role" }] }) });
		await restore(h, "teams");
		await expect(agentWaive(h, "teams", "infra")).rejects.toThrow(/needs ROOT to waive/);
		await expect(rootWaive(h, "teams", "infra")).resolves.toBe(0);
	});

	it("an item that never failed is refused for both", async () => {
		const h = built();
		await expect(agentWaive(h, "teams", "infra")).rejects.toThrow(/no recorded 404\/422/);
		await expect(rootWaive(h, "teams", "infra")).rejects.toThrow(/not root-waivable/);
	});

	it("root's waive of an access item says what stays undone, on screen and in manual.md", async () => {
		const h = built({ restoreFailures: { teams: [{ item: "infra", status: 409 }] } });
		const out: string[] = [];
		await rootWaive(h, "teams", "infra", false, out).catch(() => undefined);
		const line = `waived teams "infra" on ${REPO} (last failure: 409). The team has no access until someone adds it.`;
		expect(out).toContain(line);
		expect(h.manual()).toContain(line);
	});

	it("root's waive of a label adds no such line", async () => {
		const h = built({ restoreFailures: { labels: [{ item: "bug", status: 403 }] } });
		await rootWaive(h, "labels", "bug");
		expect(h.manual()).not.toContain("waived labels");
	});

	it("a failure the agent can't waive is queued for manual.md as root's", async () => {
		const h = built({ snapshot: withKinds({ labels: [{ name: "bug" }] }) }, { createLabel: failing(500) });
		await restore(h, "labels");
		expect(h.manual()).toContain(`the restore of labels "bug" failed with 500 — only root can waive it`);
	});

	it("an item applied later loses its failures", async () => {
		const h = built({ restoreFailures: { teams: [{ item: "infra", status: 409 }] } });
		await restore(h, "teams");
		expect(stored(h).restoreFailures.teams).toEqual([]);
	});
});

describe("the failure that counts", () => {
	it.each([
		["404 then 403", [404, 403], false],
		["403 then 404", [403, 404], true],
		["404, 403, then 404 again", [404, 403, 404], true]
	])("is the last try: after %s, whether the agent may waive", async (_name, statuses, may) => {
		const createLabel = vi.fn();
		for (const status of statuses) createLabel.mockRejectedValueOnce(failWith(status));
		const h = built({ snapshot: withKinds({ labels: [{ name: "bug" }] }) }, { createLabel });
		for (let i = 0; i < statuses.length; i++) await restore(h, "labels");
		const waive = agentWaive(h, "labels", "bug");
		if (may) await expect(waive).resolves.toBeTruthy();
		else await expect(waive).rejects.toThrow(/needs ROOT to waive/);
	});
});

describe("a failed list read", () => {
	const hooks = [9, 10].map((id) => ({ id, config: { url: "https://hooks.example.com/x" }, events: ["push"], active: false }));
	const items = ["9@hooks.example.com", "10@hooks.example.com"];
	const readFailures = items.map((item) => ({ item, status: 404, kind: "read" }));

	it("records every item as a read failure, which only root waives, also after a restart", async () => {
		const h = built({ snapshot: withKinds({ webhooks: hooks }) }, { listWebhooks: failing(404) });
		await expect(restore(h, "webhooks")).resolves.toMatchObject({ failed: { webhooks: readFailures } });
		expect(stored(h).restoreFailures.webhooks).toEqual(readFailures);
		const restarted = restoreHarness(h.readState());
		for (const item of items) await expect(agentWaive(restarted, "webhooks", item)).rejects.toThrow(/its list could not be read/);
	});

	it("is cleared by a rerun that works", async () => {
		const listWebhooks = vi.fn().mockRejectedValueOnce(failWith(404)).mockResolvedValue([]);
		const h = built({ snapshot: withKinds({ webhooks: hooks }) }, { listWebhooks });
		await restore(h, "webhooks").catch(() => undefined);
		await restore(h, "webhooks");
		expect(stored(h).restoreKinds.webhooks).toEqual(items);
		expect(stored(h).restoreFailures.webhooks).toEqual([]);
	});

	it.each([
		["labels", "labels", "bug", { labels: [{ name: "bug" }] }],
		["milestones", "milestones", "v1", { milestones: [{ title: "v1" }] }],
		["variables", "listVariables", "ENV", {}]
	])("of %s leaves the other kinds to be applied", async (kind, read, item, kinds) => {
		const h = built({ snapshot: withKinds(kinds) }, { [read]: failing(502) });
		await expect(restore(h, kind, "teams")).resolves.toMatchObject({
			restored: { teams: ["infra"] },
			failed: { [kind]: [{ item, status: 502, kind: "read" }] }
		});
	});

	it("that is a rate limit still stops the call and refunds", async () => {
		const h = built({}, { listVariables: failing(429) });
		await expect(restore(h, "variables")).rejects.toThrow(/refunded/);
		expect(stored(h).restoreFailures.variables ?? []).toEqual([]);
	});

	it("never replaces a real failure", async () => {
		const labels = vi.fn().mockResolvedValueOnce([]).mockRejectedValue(failWith(500));
		const h = built({ snapshot: withKinds({ labels: [{ name: "bug" }] }) }, { labels, createLabel: failing(403) });
		await restore(h, "labels");
		await expect(restore(h, "labels")).resolves.toBeTruthy();
		expect(stored(h).restoreFailures.labels).toEqual([{ item: "bug", status: 403 }]);
	});

	it("is replaced by a real 404, which the agent can waive", async () => {
		const labels = vi.fn().mockRejectedValueOnce(failWith(404)).mockResolvedValue([]);
		const h = built({ snapshot: withKinds({ labels: [{ name: "bug" }] }) }, { labels, createLabel: failing(404) });
		await expect(restore(h, "labels")).resolves.toBeTruthy();
		await restore(h, "labels");
		expect(stored(h).restoreFailures.labels).toEqual([{ item: "bug", status: 404 }]);
		expect(h.manual()).toContain(`labels "bug" failed with 404 — waivable with restore_waive`);
		await expect(agentWaive(h, "labels", "bug")).resolves.toBeTruthy();
	});
});

describe("waiving actions", () => {
	const failed = (status: number, ...more: string[]): Partial<ChainRecord> => ({
		...restorable,
		restoreFailures: { actions: [{ item: "actions", status }, ...more.map((item) => ({ item, status: 500 }))] }
	});

	it("is refused to the agent while GitHub says Actions is on", async () => {
		const h = built(failed(422), { actionsEnabled: vi.fn(async () => true) });
		await expect(agentWaive(h, "actions", "actions")).rejects.toThrow(`Actions is still on in ${REPO}. Switch it off first: ${SETTINGS}`);
		expect(stored(h).phase).toBe("restored");
	});

	it("is refused to the agent while the setting can't be read", async () => {
		const h = built(failed(422), { actionsEnabled: failing(500) });
		await expect(agentWaive(h, "actions", "actions")).rejects.toThrow(/could not be read/);
		expect(stored(h).phase).toBe("restored");
	});

	it("is refused to root while GitHub says Actions is on", async () => {
		const h = built(failed(403, "actions:off"));
		await expect(rootWaive(h, "actions", "actions", true)).rejects.toThrow(/Actions is still on/);
		expect(stored(h).phase).toBe("restored");
	});

	it("by root, after a failed switch back off that GitHub now shows as done, reaches actions-on", async () => {
		const h = built(failed(403, "actions:off"));
		await rootWaive(h, "actions", "actions");
		expect(stored(h).phase).toBe("actions-on");
		expect(stored(h).restoreFailures.actions).toEqual([{ item: "actions", status: 403 }]);
	});

	it("is refused to the agent while a failed switch back off is recorded, and actions:off to everyone", async () => {
		const h = built(failed(422, "actions:off"));
		await expect(agentWaive(h, "actions", "actions")).rejects.toThrow(/switching Actions back off failed/);
		await expect(rootWaive(h, "actions", "actions:off")).rejects.toThrow(/can't be waived/);
	});

	it("that a state file already holds with a failed switch off does not move a restored chain on", async () => {
		const h = built({
			...restorable,
			waivedItems: { actions: [{ item: "actions", reason: "old", by: "root" }] },
			restoreFailures: { actions: [{ item: "actions:off", status: 500 }], teams: [{ item: "infra", status: 404 }] }
		});
		await agentWaive(h, "teams", "infra");
		expect(stored(h).phase).toBe("restored");
	});

	it.each([[["actions"]], [["teams", "actions"]]])(
		"refuses settings_restore %j afterwards, with nothing spent and no call to GitHub",
		async (kinds) => {
			const waivedItems = { actions: [{ item: "actions", reason: "old", by: "agent" as const }] };
			const h = built({ ...restorable, phase: "actions-on", waivedItems });
			await expect(restore(h, ...kinds)).rejects.toThrow(`Leave it out, or switch it on by hand: ${SETTINGS}`);
			expect(stored(h).sessions[0]!.remaining.settings).toBe(5);
			expect(h.github.identity).not.toHaveBeenCalled();
			expect(h.github.setActionsPermissions).not.toHaveBeenCalled();
		}
	);

	it("by root before the call is spent refuses the call, with nothing spent", async () => {
		const identity = vi.fn(async () => {
			await rootWaive(h, "actions", "actions");
			return { id: 42, fullName: REPO };
		});
		const h: Harness = built(failed(403), { identity });
		await expect(restore(h, "actions")).rejects.toThrow(/actions was waived/);
		expect(stored(h).sessions[0]!.remaining.settings).toBe(5);
		expect(h.github.setActionsPermissions).not.toHaveBeenCalled();
	});

	/** A harness whose first switch of Actions on has root's waive land under it; `off` answers the switch off. */
	const racing = (
		off: () => Promise<void>,
		gh: Record<string, unknown> = {},
		on: () => Promise<void> = async () => {},
		over: Partial<ChainRecord> = {}
	) => {
		const setActionsPermissions = vi.fn(async (_name: string, patch: { enabled: boolean }) => {
			if (!patch.enabled) return off();
			await rootWaive(h, "actions", "actions");
			await on();
		});
		const h: Harness = built({ ...failed(403), ...over }, { setActionsPermissions, ...gh });
		return { h, setActionsPermissions };
	};

	it("by root during the call: the call's last save switches Actions off again", async () => {
		const { h, setActionsPermissions } = racing(async () => {});
		await expect(restore(h, "actions")).resolves.toMatchObject({ restored: { actions: [] }, phase: "actions-on" });
		expect(setActionsPermissions.mock.calls.map((c) => c[1].enabled)).toEqual([true, false]);
		expect(stored(h).waivedItems.actions).toHaveLength(1);
		expect(stored(h).restoreKinds.actions).toBeUndefined();
	});

	it("by root during the call, when the switch off fails: actions:off is recorded and the waiver dropped", async () => {
		const { h } = racing(async () => {
			throw failWith(500);
		});
		await restore(h, "actions");
		expect(stored(h).restoreFailures.actions).toContainEqual({ item: "actions:off", status: 500 });
		expect(stored(h).waivedItems.actions).toEqual([]);
		expect(stored(h).phase).toBe("restored");
		await expect(h.call(actionArgs({ action: "finish" }))).rejects.toThrow(/runs in the actions-on phase/);
	});

	it("by root during a rerun, when the switch off fails: an earlier applied actions no longer counts", async () => {
		const off = async () => {
			throw failWith(500);
		};
		const restoreKinds = { ...restorable.restoreKinds, actions: ["actions"] };
		const { h } = racing(off, {}, undefined, { phase: "actions-on", restoreKinds });
		await restore(h, "actions");
		expect(stored(h).phase).toBe("restored");
		await expect(h.call(actionArgs({ action: "finish" }))).rejects.toThrow(/runs in the actions-on phase/);
	});

	it("by root during a call whose switch on fails: Actions is switched off again", async () => {
		const lost = async () => {
			throw failWith(500);
		};
		const { h, setActionsPermissions } = racing(async () => {}, {}, lost);
		await expect(restore(h, "actions")).resolves.toMatchObject({ phase: "actions-on" });
		expect(setActionsPermissions.mock.calls.map((c) => c[1].enabled)).toEqual([true, false]);
		expect(stored(h).waivedItems.actions).toHaveLength(1);
	});

	it("by root during a call whose own switch off failed: a second one that works keeps the waiver", async () => {
		const off = vi.fn().mockRejectedValueOnce(failWith(500)).mockResolvedValue(undefined);
		const snapshot = withKinds({
			actions: { permissions: { enabled: true, allowed_actions: "selected" }, selected_actions: { patterns_allowed: [] } }
		});
		const { h } = racing(off, { setSelectedActions: failing(422) }, undefined, { snapshot });
		await restore(h, "actions");
		expect(off).toHaveBeenCalledTimes(2);
		expect(stored(h).waivedItems.actions).toHaveLength(1);
		expect(stored(h).phase).toBe("actions-on");
	});

	it("by root during a call that then fails: Actions is switched off again", async () => {
		const { h, setActionsPermissions } = racing(async () => {}, { defaultBranch: failing(429) });
		await expect(restore(h, "actions", "default_branch")).rejects.toThrow(/failed/);
		expect(setActionsPermissions.mock.calls.map((c) => c[1].enabled)).toEqual([true, false]);
	});

	it("reads the setting on the repo's permissions route and throws when the answer doesn't say", async () => {
		const request = vi.fn(async () => ({ status: 200, data: { enabled: false }, headers: {}, url: "" }));
		const gh = scrubGithub(() => ({ request }) as never, "example-org/holding");
		expect(gh.actionsEnabled).toBeTypeOf("function");
		await expect(gh.actionsEnabled(REPO)).resolves.toBe(false);
		expect((request.mock.calls[0] as unknown[])[0]).toBe("GET /repos/{owner}/{repo}/actions/permissions");
		request.mockResolvedValueOnce({ status: 200, data: {} as never, headers: {}, url: "" });
		await expect(gh.actionsEnabled(REPO)).rejects.toThrow(/did not say/);
	});
});

describe("org secret failures", () => {
	const DEPLOY = "actions-secret:DEPLOY_TOKEN";
	const grant = (status: number, message?: string) =>
		vi.fn(async (_org: string, _kind: string, name: string) => {
			if (name === "DEPLOY_TOKEN") throw failWith(status, message);
		});
	const access = (h: Harness) => h.call(actionArgs({ action: "secret_access" }));

	it("records a refused grant, tries the rest, and a rerun tries only the refused one", async () => {
		const grantOrgSecretRepo = grant(403);
		const h = built({}, { grantOrgSecretRepo });
		await expect(access(h)).resolves.toMatchObject({ granted: 1 });
		expect(stored(h).restoreFailures.secret_access).toEqual([{ item: DEPLOY, status: 403 }]);
		grantOrgSecretRepo.mockClear();
		await access(h);
		expect(grantOrgSecretRepo.mock.calls.map((c) => c[2])).toEqual(["DEPLOY_TOKEN"]);
	});

	it("records a 500 and stops", async () => {
		const grantOrgSecretRepo = grant(500);
		const h = built({}, { grantOrgSecretRepo });
		await expect(access(h)).rejects.toThrow(/failed/);
		expect(stored(h).restoreFailures.secret_access).toEqual([{ item: DEPLOY, status: 500 }]);
		expect(grantOrgSecretRepo).toHaveBeenCalledTimes(1);
	});

	it("records nothing for a rate limit, and refunds", async () => {
		const h = built({}, { grantOrgSecretRepo: grant(429) });
		await expect(access(h)).rejects.toThrow(/refunded/);
		expect(stored(h).restoreFailures.secret_access ?? []).toEqual([]);
	});

	it("drops the failure once the grant lands", async () => {
		const h = built({ restoreFailures: { secret_access: [{ item: DEPLOY, status: 403 }] } });
		await access(h);
		expect(stored(h).restoreFailures.secret_access).toEqual([]);
	});

	it("only root waives a grant, and finish accepts the waived one", async () => {
		const h = built({
			phase: "actions-on",
			snapshot: { ...chain().snapshot!, kinds: {} },
			secretAccess: { at: iso(T0), done: [{ kind: "org-variable", name: "ORG_VAR", gone: false }] },
			restoreFailures: { secret_access: [{ item: DEPLOY, status: 404 }] }
		});
		await expect(agentWaive(h, "secret_access", DEPLOY)).rejects.toThrow(/needs ROOT to waive/);
		await expect(rootWaive(h, "secret_access", DEPLOY)).resolves.toBe(0);
		await expect(h.call(actionArgs({ action: "finish" }))).resolves.toMatchObject({ phase: "finished" });
	});
});
