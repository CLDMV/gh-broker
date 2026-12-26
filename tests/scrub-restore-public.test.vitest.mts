/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-restore-public.test.vitest.mts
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
 * A repo that was public is recreated private, where GitHub ignores or refuses environment protection on most
 * plans (#397): a protected environment waits until the repo is public again.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { ScrubService } from "../src/scrub/service.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { repoIdentity } from "../src/core/verbs/scrub/repo-id.ts";
import { SNAPSHOT_FORMAT, type ChainRecord, type ChainSnapshot } from "../src/scrub/types.ts";
import { actionArgs, chain, cleanRestoreDirs, iso, T0, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => cleanRestoreDirs());

const REPO = "example-org/repo";
const PARTS = ["prod", "prod/var/REGION", "prod/policy/main"];
const WAITS = `environment(s) prod on ${REPO} wait until the repo is public`;

/** The fixture's snapshot, taken of a repo that was public or private, with the environment `prod`. */
const snapshot = (wasPrivate = false, rules: unknown[] = [{ type: "wait_timer", wait_timer: 30 }]): ChainSnapshot => {
	const base = chain().snapshot!;
	const meta = { ...(base.kinds.meta as Record<string, unknown>), private: wasPrivate, visibility: wasPrivate ? "private" : "public" };
	const prod = {
		name: "prod",
		detail: { name: "prod", protection_rules: rules },
		variables: { total_count: 1, variables: [{ name: "REGION", value: "eu" }] },
		branchPolicies: { total_count: 1, branch_policies: [{ name: "main" }] },
		secretCount: 0
	};
	return { ...base, format: SNAPSHOT_FORMAT, kinds: { ...base.kinds, meta, environments: [prod] } };
};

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

/** A live repo whose visibility the test can change. */
const built = (over: Partial<ChainRecord> = {}, gh: Record<string, unknown> = {}) => {
	const live: { private?: boolean } = { private: true };
	const onboarding = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) };
	const h = restoreHarness(scrubFixture([chain({ snapshot: snapshot(), onboarding, ...over })]), {
		identity: vi.fn(async () => ({ id: 42, fullName: REPO, private: live.private })),
		...gh
	} as Partial<ScrubGithub>);
	return Object.assign(h, { live });
};
type Harness = ReturnType<typeof built>;
const stored = (h: Harness): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
type Restored = { restored: Record<string, string[]>; failed: Record<string, Array<Record<string, unknown>>>; notes?: string[] };
const restore = async (h: Harness, kind: string) => (await h.call(actionArgs({ action: "settings_restore", kinds: [kind] }))) as Restored;
const waive = (h: Harness, item: string) =>
	h.call(actionArgs({ action: "restore_waive", kind: "environments", item, reason: "not wanted" }));

describe("a protected environment of a repo that was public", () => {
	it("is not sent while the new repo is private, and is listed as waiting", async () => {
		const h = built();
		const out = await restore(h, "environments");
		expect(h.github.createEnvironment).not.toHaveBeenCalled();
		expect(h.github.createEnvironmentVariable).not.toHaveBeenCalled();
		expect(h.github.createDeploymentBranchPolicy).not.toHaveBeenCalled();
		expect(out.restored.environments ?? []).toEqual([]);
		expect(stored(h).restoreFailures.environments?.map((f) => [f.item, f.status, f.kind])).toEqual(
			PARTS.map((item) => [item, 0, "protected-env"])
		);
		expect(String(out.notes)).toContain(WAITS);
		expect(h.manual()).toContain(WAITS);
		expect(h.manual()).not.toContain("only root can waive it");
		expect(stored(h).phase).toBe("walked");
	});

	it("can't have a part waived by the agent", async () => {
		const h = built();
		await restore(h, "environments");
		await expect(waive(h, "prod/var/REGION")).rejects.toThrow(/needs ROOT to waive/);
	});

	it("can't have a part waived by the agent after an earlier try failed on it", async () => {
		const h = built({ restoreFailures: { environments: [{ item: "prod/var/REGION", status: 422 }] } });
		await restore(h, "environments");
		await expect(waive(h, "prod/var/REGION")).rejects.toThrow(/needs ROOT to waive/);
	});

	it("keeps Actions off while they wait, and names both ways out", async () => {
		const h = built();
		await restore(h, "environments");
		await expect(restore(h, "actions")).rejects.toThrow(
			/runs once the chain is restored.*environment\(s\) prod on .* wait until the repo is public.*restore for environments again.*remove these environments from the workflows.*waive example-org\/repo environments prod/
		);
		expect(h.github.setActionsPermissions).not.toHaveBeenCalled();
	});

	it("names them also before they were tried", async () => {
		await expect(restore(built(), "actions")).rejects.toThrow(/wait until the repo is public/);
	});

	it("says in manual.md and in the answer what to do if the repo stays private", async () => {
		const h = built();
		const out = await restore(h, "environments");
		for (const text of [String(out.notes), h.manual()]) {
			expect(text).toContain("first remove these environments from the workflows");
			expect(text).toContain("A workflow that names a missing environment creates it without protection.");
		}
	});

	it("names none that is restored or that root waived", async () => {
		const restored = built({ restoreKinds: { environments: PARTS } });
		await expect(restore(restored, "actions")).rejects.toThrow(/every other kind first$/);
		const waived = built({ waivedItems: { environments: PARTS.map((item) => ({ item, reason: "kept private", by: "root" })) } });
		await expect(restore(waived, "actions")).rejects.toThrow(/every other kind first$/);
	});

	it("still names a restored one that has a part waiting", async () => {
		const h = built({
			restoreKinds: { environments: ["prod"] },
			restoreFailures: { environments: [{ item: "prod/var/REGION", status: 0, kind: "protected-env" }] }
		});
		await expect(restore(h, "actions")).rejects.toThrow(/wait until the repo is public/);
	});

	it("lets Actions on once root has waived them all", async () => {
		const waivedItems = { environments: PARTS.map((item) => ({ item, reason: "kept private", by: "root" as const })) };
		const h = built({ phase: "restored", restoreKinds: OTHERS, waivedItems });
		await restore(h, "actions");
		expect(h.github.setActionsPermissions).toHaveBeenCalled();
	});

	it("waits also when GitHub does not say whether the repo is private", async () => {
		const h = built();
		h.live.private = undefined;
		await restore(h, "environments");
		expect(h.github.createEnvironment).not.toHaveBeenCalled();
		await expect(restore(h, "actions")).rejects.toThrow(/wait until the repo is public/);
	});

	it("is restored once the repo is public, and Actions follow", async () => {
		const h = built({ restoreKinds: OTHERS });
		await restore(h, "environments");
		h.live.private = false;
		const out = await restore(h, "environments");
		expect(h.github.createEnvironment).toHaveBeenCalledTimes(1);
		expect(out.restored.environments).toEqual(PARTS);
		expect(out.notes).toBeUndefined();
		await restore(h, "actions");
		expect(h.github.setActionsPermissions).toHaveBeenCalled();
	});

	it("keeps Actions off when the repo is made private again, without waiting a second time", async () => {
		const h = built({ restoreKinds: OTHERS });
		h.live.private = false;
		await restore(h, "environments");
		h.live.private = true;
		await expect(restore(h, "actions")).rejects.toThrow(/refused while the repo is private/);
		const out = await restore(h, "environments");
		expect(h.github.createEnvironment).toHaveBeenCalledTimes(1);
		expect(stored(h).restoreKinds.environments).toEqual(PARTS);
		expect(out.failed.environments).toEqual([]);
		expect(out.notes).toBeUndefined();
		expect(h.manual()).not.toContain(WAITS);
	});
});

describe("an environment with nothing to wait for", () => {
	it("is sent when it has no protection rules", async () => {
		const h = built({ snapshot: snapshot(false, []) });
		const out = await restore(h, "environments");
		expect(h.github.createEnvironment).toHaveBeenCalledTimes(1);
		expect(out.restored.environments).toEqual(PARTS);
	});

	it("is sent when the repo was private before", async () => {
		const h = built({ snapshot: snapshot(true) });
		const out = await restore(h, "environments");
		expect(h.github.createEnvironment).toHaveBeenCalledTimes(1);
		expect(out.restored.environments).toEqual(PARTS);
	});
});

describe("the list of things to do by hand", () => {
	const lines = (snap: ChainSnapshot) =>
		(built().service as unknown as { manualItemsLines(s: ChainSnapshot, npm: boolean, name: string): string[] })
			.manualItemsLines(snap, false, REPO)
			.join("\n");

	it("names the environments that will wait", () => {
		expect(lines(snapshot())).toContain(WAITS);
	});

	it("names none for a repo that was private or has no protection rules", () => {
		expect(lines(snapshot(true))).not.toContain("wait until");
		expect(lines(snapshot(false, []))).not.toContain("wait until");
	});
});

const READ_SET = {
	forks: 0,
	pullRequests: 0,
	discussions: 0,
	wiki: false,
	projects: 0,
	releases: 0,
	releaseAssets: 0,
	packages: 0,
	pages: false,
	actionsArtifacts: 0,
	securityAdvisories: 0,
	secrets: { repo: 0, environment: 0, dependabot: 0, codespaces: 0 },
	deployKeys: 0,
	stars: 0,
	watchers: 0
};

/** A chain that is ready for its delete. */
const reserved = async (args: Record<string, unknown>, snap = snapshot()) => {
	const h = built(
		{
			snapshot: snap,
			phase: "moved-out",
			newId: null,
			delete: { attempted: null, confirmed: null },
			create: { attempted: null, confirmed: null }
		},
		{
			identity: vi.fn(async () => ({ id: 11, fullName: REPO, private: false })),
			destructionSet: vi.fn(async () => READ_SET),
			// A delete's reserve first finds the repo in its owner's list.
			authenticatedLogin: vi.fn(async () => "scrub-bot"),
			ownerRepoList: vi.fn(async () => [{ id: 11, fullName: REPO }]),
			npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] }))
		}
	);
	const service = new ScrubService(
		h.store,
		() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
		() => undefined,
		{ github: h.github, now: () => h.clock.t, sleep: async () => {} }
	);
	const caller = { user: "repo", connection: "c1a2b3c4d5e6f7a8" };
	return JSON.stringify((await service.handle(actionArgs({ action: "reserve", session: "sess-1", ...args }), caller)).result);
};
const SINGLE = { kind: "delete", owner: "example-org", repo: "repo" };
const BATCH = { kind: "batch", step: "delete", scrubId: "scrub-1", items: [{ owner: "example-org", repo: "repo" }] };
const SENTENCE =
	"The new repo starts private. Environment(s) prod get their protection back only once you make it public, and Actions stay off until then.";

describe("the delete's approval", () => {
	it("says which environments will wait", async () => {
		expect(await reserved(SINGLE)).toContain(SENTENCE);
		expect(await reserved(BATCH)).toContain(SENTENCE);
	});

	it("says nothing of it when none will", async () => {
		expect(await reserved(SINGLE, snapshot(true))).not.toContain("starts private");
		expect(await reserved(BATCH, snapshot(false, []))).not.toContain("starts private");
	});
});

describe("the repo identity read", () => {
	it("says whether the repo is private", async () => {
		const octokit = { request: async () => ({ data: { id: 42, full_name: REPO, private: false } }) };
		await expect(repoIdentity(octokit as never, REPO)).resolves.toEqual({ id: 42, fullName: REPO, private: false });
	});
});
