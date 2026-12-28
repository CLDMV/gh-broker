/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-restore-truth.test.vitest.mts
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
 * An item is on the list of restored items only when the repo has what the snapshot has (#397, #419):
 * descriptions, labels, environments with their variables and branch policies, and webhooks.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { waive, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { scrubGithub, type ScrubGithub } from "../src/scrub/github.ts";
import type { ChainRecord, ChainSnapshot, ScrubState } from "../src/scrub/types.ts";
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
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const PARTS = ["prod/var/REGION", "prod/policy/main"];
/** Every item of the fixture's snapshot outside the environments. */
const OTHERS: Record<string, string[]> = {
	meta: ["description", "homepage", "is_template", "web_commit_signoff_required"],
	features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
	default_branch: ["main"],
	merge: ["allow_squash_merge"],
	custom_properties: ["team"],
	variables: ["ENV"],
	webhooks: ["9@hooks.example.com"],
	collaborators: ["alice"],
	teams: ["infra"]
};

const failWith = (status: number) => Object.assign(new Error("failed"), { status, response: { status } });

const snapshotWith = (kinds: Record<string, unknown>): ChainSnapshot => {
	const base = chain().snapshot!;
	return { ...base, kinds: { ...base.kinds, ...kinds } };
};

/** The environment `prod` with one variable, one branch policy and the given required reviewers. */
const environment = (reviewers: unknown[]) => ({
	name: "prod",
	detail: { name: "prod", protection_rules: [{ type: "required_reviewers", reviewers }] },
	variables: { total_count: 1, variables: [{ name: "REGION", value: "eu" }] },
	branchPolicies: { total_count: 1, branch_policies: [{ name: "main" }] },
	secretCount: 0
});
const USER = { type: "User", reviewer: { id: 7 } };

const built = (over: Partial<ChainRecord> = {}, gh: Record<string, unknown> = {}) =>
	restoreHarness(
		scrubFixture([
			chain({
				onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) },
				...over
			})
		]),
		{ updateLabel: vi.fn(async () => {}), ...gh } as Partial<ScrubGithub>
	);
type Harness = ReturnType<typeof built>;
const stored = (h: Harness): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
type Restored = { restored: Record<string, string[]>; failed: Record<string, unknown[]>; notes?: string[] };
const restore = async (h: Harness, kind: string) => (await h.call(actionArgs({ action: "settings_restore", kinds: [kind] }))) as Restored;

const rootWaive = (h: Harness, kind: string, item: string) =>
	waive(
		[REPO, kind, item, "--reason", "added by hand"],
		{ otp: { statePath: join(h.dir, "otp.json") } } as never,
		{
			log: () => {},
			error: () => {},
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
			rename: (from: string, to: string) => renameSync(from, to),
			actionsEnabled: async () => false,
			audit: () => {}
		} as never
	);

/** The real client over a request that records what is sent. */
const recorded = () => {
	const sent: Array<{ route: string; params: Record<string, unknown> }> = [];
	const request = async (route: string, params: Record<string, unknown>) => {
		sent.push({ route, params });
		return { data: {}, status: 200, headers: {}, url: "" };
	};
	return { sent, client: scrubGithub((() => ({ request })) as never, "example-org/holding") };
};

describe("an empty description or homepage", () => {
	it("is sent as an empty text, not left out", async () => {
		const { sent, client } = recorded();
		await client.setRepoMeta(REPO, { description: null });
		await client.setRepoMeta(REPO, { homepage: null });
		expect(sent[0]!.params.description).toBe("");
		expect(sent[1]!.params.homepage).toBe("");
	});
});

describe("a label that exists", () => {
	const snapshot = snapshotWith({
		labels: [
			{ name: "bug", color: "d73a4a", description: "broken" },
			{ name: "Docs", color: "0075ca" },
			{ name: "same", color: "AABBCC", description: null },
			{ name: "text", color: "ffffff", description: "new" }
		]
	});
	const live = [
		{ name: "bug", color: "ff0000", description: "broken" },
		{ name: "docs", color: "0075ca" },
		{ name: "same", color: "aabbcc", description: "" },
		{ name: "text", color: "ffffff", description: "old" }
	];

	it("is changed when its name, colour or description differs, and left when it is equal", async () => {
		const h = built({ snapshot }, { labels: vi.fn(async () => live) });
		const out = await restore(h, "labels");
		expect(vi.mocked(h.github.updateLabel).mock.calls.map((c) => [c[1], c[2]])).toEqual([
			["bug", { new_name: "bug", color: "d73a4a", description: "broken" }],
			["docs", { new_name: "Docs", color: "0075ca", description: "" }],
			["text", { new_name: "text", color: "ffffff", description: "new" }]
		]);
		expect(h.github.createLabel).not.toHaveBeenCalled();
		expect(out.restored.labels).toEqual(["bug", "Docs", "same", "text"]);
	});

	it("is a recorded failure when the change is refused", async () => {
		const updateLabel = vi.fn(async () => {
			throw failWith(422);
		});
		const h = built({ snapshot }, { labels: vi.fn(async () => live), updateLabel });
		const out = await restore(h, "labels");
		expect(out.restored.labels).toEqual(["same"]);
		expect(out.failed.labels).toEqual([
			{ item: "bug", status: 422 },
			{ item: "Docs", status: 422 },
			{ item: "text", status: 422 }
		]);
		expect(stored(h).phase).toBe("walked");
	});

	it("whose colour only one side gives is not compared, and manual.md says so", async () => {
		const h = built(
			{ snapshot: snapshotWith({ labels: [{ name: "bug", color: "d73a4a" }] }) },
			{ labels: vi.fn(async () => [{ name: "bug" }]) }
		);
		await restore(h, "labels");
		expect(h.manual().includes("label bug: its colour was not compared")).toBe(true);
	});

	it("is changed through the label's own route", async () => {
		const { sent, client } = recorded();
		expect(client.updateLabel).toBeDefined();
		await client.updateLabel(REPO, "docs", { new_name: "Docs", color: "0075ca", description: "" });
		expect(sent[0]!.route).toBe("PATCH /repos/{owner}/{repo}/labels/{name}");
		expect(sent[0]!.params).toMatchObject({ name: "docs", new_name: "Docs", color: "0075ca", description: "" });
	});
});

describe("a milestone that exists", () => {
	it("counts as restored and nothing is written", async () => {
		const createMilestone = vi.fn(async () => {});
		const h = built(
			{ snapshot: snapshotWith({ milestones: [{ title: "v1" }] }) },
			{ milestones: vi.fn(async () => [{ title: "v1" }]), createMilestone }
		);
		expect((await restore(h, "milestones")).restored.milestones).toEqual(["v1"]);
		expect(createMilestone).not.toHaveBeenCalled();
	});
});

describe("an environment with a reviewer that can't be mapped", () => {
	const some = snapshotWith({ environments: [environment([USER, { type: "Team" }])] });
	const none = snapshotWith({ environments: [environment([{ type: "Team" }])] });

	it("is not restored, its variables and policies are, and only root can waive it", async () => {
		const h = built({ snapshot: some });
		const out = await restore(h, "environments");
		expect(out.restored.environments).toEqual(PARTS);
		expect(out.failed.environments).toEqual([{ item: "prod", status: 0, kind: "mapping" }]);
		await expect(h.call(actionArgs({ action: "restore_waive", kind: "environments", item: "prod", reason: "x" }))).rejects.toThrow(/ROOT/);
	});

	it("is said with the page and root's command, in the answer and in manual.md", async () => {
		const h = built({ snapshot: some });
		const said = String((await restore(h, "environments")).notes?.[0]);
		expect(said.includes("environment prod on example-org/repo: 1 required reviewer(s) could not be mapped (Team)")).toBe(true);
		expect(said.includes("https://github.com/example-org/repo/settings/environments")).toBe(true);
		expect(said.includes('sudo gh-broker scrub waive example-org/repo environments prod --reason "reviewer added by hand"')).toBe(true);
		expect(h.manual().includes(said)).toBe(true);
	});

	it("sends its variables and policies once, also when no reviewer can be mapped", async () => {
		const h = built({ snapshot: none });
		expect((await restore(h, "environments")).restored.environments).toEqual(PARTS);
		await restore(h, "environments");
		expect(h.github.createEnvironment).toHaveBeenCalledTimes(2);
		expect(h.github.createEnvironmentVariable).toHaveBeenCalledTimes(1);
		expect(h.github.createDeploymentBranchPolicy).toHaveBeenCalledTimes(1);
	});

	it("is left alone once it is waived, and the rest is still sent", async () => {
		const h = built({ snapshot: some, waivedItems: { environments: [{ item: "prod", reason: "added by hand", by: "root" }] } });
		const out = await restore(h, "environments");
		expect(h.github.createEnvironment).not.toHaveBeenCalled();
		expect(out.restored.environments).toEqual(PARTS);
		expect(out.failed.environments).toEqual([]);
	});
});

describe("an environment GitHub refuses", () => {
	const snapshot = snapshotWith({ environments: [environment([USER])] });
	const refused = () => ({
		createEnvironment: vi.fn(async () => {
			throw failWith(422);
		})
	});
	const failure = (item: string) => ({ item, status: 422 });

	it("records its variables and policies too, and the chain moves on after the waivers", async () => {
		const h = built({ snapshot, restoreKinds: OTHERS }, refused());
		const out = await restore(h, "environments");
		expect(out.failed.environments).toEqual(["prod", ...PARTS].map(failure));
		expect(h.github.createEnvironmentVariable).not.toHaveBeenCalled();
		expect(h.github.createDeploymentBranchPolicy).not.toHaveBeenCalled();
		for (const item of PARTS) await h.call(actionArgs({ action: "restore_waive", kind: "environments", item, reason: "no environment" }));
		await expect(rootWaive(h, "environments", "prod")).resolves.toBe(0);
		expect(stored(h).phase).toBe("restored");
	});

	it("leaves out what was restored before", async () => {
		const h = built({ snapshot, restoreKinds: { environments: ["prod/var/REGION"] } }, refused());
		const out = await restore(h, "environments");
		expect(out.failed.environments).toEqual(["prod", "prod/policy/main"].map(failure));
	});
});

describe("a webhook", () => {
	const hook = (config: Record<string, unknown>) => ({
		id: 9,
		config: { url: "https://hooks.example.com/x", ...config },
		events: ["push"],
		active: true
	});
	const lines = (h: Harness, snapshot: ChainSnapshot) =>
		(h.service as unknown as { manualItemsLines(s: ChainSnapshot, npm: boolean): string[] }).manualItemsLines(snapshot, false);

	it("without a secret leaves nothing to do by hand", async () => {
		const snapshot = snapshotWith({ webhooks: [hook({})] });
		const h = built({ snapshot });
		expect((await restore(h, "webhooks")).restored.webhooks).toEqual(["9@hooks.example.com"]);
		expect(h.manual().includes("secret")).toBe(false);
		expect(lines(h, snapshot).some((line) => line.startsWith("the snapshot holds"))).toBe(false);
	});

	it("with a secret is named, and counted", async () => {
		const snapshot = snapshotWith({ webhooks: [hook({ secret: "********" }), { ...hook({}), id: 10 }] });
		const h = built({ snapshot });
		await restore(h, "webhooks");
		expect(h.manual().includes("webhook 9@hooks.example.com: its secret is NOT restored")).toBe(true);
		expect(h.manual().includes("webhook 10@")).toBe(false);
		expect(lines(h, snapshot).some((line) => line.startsWith("the snapshot holds 1 webhook(s)"))).toBe(true);
	});
});
