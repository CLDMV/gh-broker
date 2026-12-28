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
import { renameSync } from "node:fs";
import { join } from "node:path";
import { waive, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { ScrubService } from "../src/scrub/service.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { repoIdentity } from "../src/core/verbs/scrub/repo-id.ts";
import { SNAPSHOT_FORMAT, type ChainRecord, type ChainSnapshot, type ScrubState } from "../src/scrub/types.ts";
import { actionArgs, chain, cleanRestoreDirs, iso, T0, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
import { NO_SETTINGS } from "./helpers/scrub-settings.mts";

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
/** The fixture's org secrets, re-granted. */
const SECRETS = {
	at: "2026-12-01T10:00:00.000Z",
	done: [
		{ kind: "actions-secret", name: "DEPLOY_TOKEN", gone: false },
		{ kind: "org-variable", name: "ORG_VAR", gone: false }
	]
};
/** What the refusal of `actions` says. */
const refusal = (h: Harness): Promise<string> =>
	restore(h, "actions").then(
		() => "",
		(e: Error) => e.message
	);
/** Runs every waive command `text` prints, as printed, and checks which items they name. */
const runPrinted = async (h: Harness, text: string, items: string[]) => {
	const commands = [...text.matchAll(/"sudo gh-broker scrub waive ([^"]+)"/g)].map((m) => m[1]!.split(" "));
	expect(commands.map((words) => words[2])).toEqual(items);
	for (const words of commands) await rootWaive(h, words);
};

/** Root's waive with the words of a printed command after `waive`, the reason filled in. */
const rootWaive = (h: Harness, words: string[], identity?: () => Promise<unknown>) =>
	waive(
		words.map((w) => (w === "<text>" ? "kept private" : w)),
		{ otp: { statePath: join(h.dir, "otp.json") } } as never,
		{
			log: () => {},
			error: () => {},
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
			rename: (from: string, to: string) => renameSync(from, to),
			identity: identity ?? (async () => ({ id: 42, fullName: REPO, private: h.live.private })),
			actionsEnabled: async () => false,
			audit: () => {}
		} as never
	);
const stored = (h: Harness): ChainRecord => h.readState().scrubs["scrub-1"]!.chains[0]!;
type Restored = { restored: Record<string, string[]>; failed: Record<string, Array<Record<string, unknown>>>; notes?: string[] };
const restore = async (h: Harness, kind: string) => (await h.call(actionArgs({ action: "settings_restore", kinds: [kind] }))) as Restored;
const agentWaive = (h: Harness, item: string) =>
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
		await expect(agentWaive(h, "prod/var/REGION")).rejects.toThrow(/needs ROOT to waive/);
	});

	it("can't have a part waived by the agent after an earlier try failed on it", async () => {
		const h = built({ restoreFailures: { environments: [{ item: "prod/var/REGION", status: 422 }] } });
		await restore(h, "environments");
		await expect(agentWaive(h, "prod/var/REGION")).rejects.toThrow(/needs ROOT to waive/);
	});

	it("keeps Actions off while they wait, and names both ways out", async () => {
		const h = built();
		await restore(h, "environments");
		await expect(restore(h, "actions")).rejects.toThrow(
			/runs once the chain is restored.*environment\(s\) prod on .* wait until the repo is public.*restore for environments again.*first remove prod from the workflows.*waive example-org\/repo environments prod/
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
			expect(text).toContain("first remove prod from the workflows");
			expect(text).toContain("A workflow that names a missing environment creates it without protection.");
		}
	});

	it("names no command before they were tried, and says what has to run first", async () => {
		const refused = await restore(built(), "actions").catch((e: Error) => e.message);
		expect(refused).not.toContain("sudo gh-broker");
		expect(refused).toContain(
			"Root can't waive these yet: environment prod, variable REGION of prod, branch policy main of prod. Have the agent run settings_restore for environments once"
		);
	});

	it("prints commands that root's waive takes as they are, up to a restored chain with Actions on", async () => {
		const h = built({ restoreKinds: OTHERS });
		const out = await restore(h, "environments");
		await runPrinted(h, String(out.notes), PARTS);
		expect(stored(h).phase).toBe("restored");
		await restore(h, "actions");
		expect(h.github.setActionsPermissions).toHaveBeenCalled();
	});

	it("takes a repo that stays private to finish when something waits under a restored environment", async () => {
		const failVariable = vi
			.fn()
			.mockRejectedValueOnce(Object.assign(new Error("failed"), { status: 422 }))
			.mockResolvedValue(undefined);
		const h = built({ restoreKinds: OTHERS, secretAccess: SECRETS }, { createEnvironmentVariable: failVariable });
		h.live.private = false;
		await restore(h, "environments");
		h.live.private = true;
		await restore(h, "environments");
		await runPrinted(h, await refusal(h), ["prod", "prod/var/REGION"]);
		expect(stored(h).phase).toBe("restored");
		await restore(h, "actions");
		await expect(h.call(actionArgs({ action: "finish" }))).resolves.toMatchObject({ phase: "finished" });
		expect(h.manual()).toContain(
			'waived environments "prod" on example-org/repo: given up because the repo stays private. GitHub ignores its protection there; if the repo becomes public later, its protection counts again.'
		);
		expect(h.manual()).toContain(
			'waived environments "prod/var/REGION" on example-org/repo: given up because the repo stays private. If the repo becomes public later, set it up by hand once the scrub is finished: https://github.com/example-org/repo/settings/environments.'
		);
		const status = JSON.stringify(await h.call({ action: "session_status" }));
		expect(status).toContain('"waived":{"private":["prod","prod/var/REGION"]}');
	});

	it("says to set up by hand what was never created and is given up", async () => {
		const h = built({ restoreKinds: OTHERS });
		await runPrinted(h, String((await restore(h, "environments")).notes), PARTS);
		expect(h.manual()).toContain(
			'waived environments "prod" on example-org/repo: given up because the repo stays private. GitHub ignores or refuses the protection there, and a workflow that names a missing environment creates it without protection. If the repo becomes public later, set it up by hand: https://github.com/example-org/repo/settings/environments. settings_restore leaves it alone.'
		);
	});

	it.each([
		["public again", false, /example-org\/repo is public again, so it can be restored/],
		["not known to be private", undefined, /could not be read \(GitHub's answer doesn't say\)\. Read again/]
	])("refuses to give one up while the repo is %s", async (_what, now, why) => {
		const h = built({ restoreKinds: OTHERS });
		await restore(h, "environments");
		h.live.private = now;
		await expect(rootWaive(h, [REPO, "environments", "prod", "--reason", "kept private"])).rejects.toThrow(why);
		expect(stored(h).waivedItems.environments ?? []).toEqual([]);
	});

	it.each([
		["the read throws", async () => Promise.reject(new Error("Bad credentials")), /could not be read \(Bad credentials\)\. Read again/],
		["another repo is at the name", async () => ({ id: 43, fullName: REPO, private: true }), /not the chain's recorded new id 42/],
		["no repo is at the name", async () => undefined, /there is no repo at example-org\/repo/]
	])("refuses to give one up when %s", async (_what, identity, why) => {
		const h = built({ restoreKinds: OTHERS });
		await restore(h, "environments");
		await expect(rootWaive(h, [REPO, "environments", "prod", "--reason", "kept private"], identity)).rejects.toThrow(why);
		expect(stored(h).waivedItems.environments ?? []).toEqual([]);
	});

	it("says nothing is left to do for a restored one of a repo that is public", async () => {
		const h = built({ restoreKinds: OTHERS });
		h.live.private = false;
		await restore(h, "environments");
		await expect(rootWaive(h, [REPO, "environments", "prod", "--reason", "kept private"])).rejects.toThrow(
			/public again, and it is already restored, so nothing is left to do/
		);
	});

	it("names the waive of a restored environment when the repo is private again", async () => {
		const h = built({ restoreKinds: OTHERS });
		h.live.private = false;
		await restore(h, "environments");
		h.live.private = true;
		await runPrinted(h, await refusal(h), ["prod"]);
		await restore(h, "actions");
		expect(h.github.setActionsPermissions).toHaveBeenCalled();
	});

	it("names none that is restored or that root waived", async () => {
		const restored = built({ restoreKinds: { environments: PARTS } });
		await expect(restore(restored, "actions")).rejects.toThrow(/every other kind first$/);
		const waived = built({ waivedItems: { environments: PARTS.map((item) => ({ item, reason: "kept private", by: "root" })) } });
		await expect(restore(waived, "actions")).rejects.toThrow(/every other kind first$/);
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
		(built().service as unknown as { manualItemsLines(s: ChainSnapshot, npm: boolean, c: ChainRecord): string[] })
			.manualItemsLines(snap, false, chain({ snapshot: null }))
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
	watchers: 0,
	stops: { archived: false, format: "sha1", immutable: [] }
};

/** A chain that is ready for its delete. */
const reserved = async (args: Record<string, unknown>, snap = snapshot()) => {
	const h = built(
		{
			snapshot: { ...snap, settings: NO_SETTINGS },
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
			npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] })),
			readSettings: vi.fn(async () => NO_SETTINGS)
		}
	);
	// A reserve asks whether an open batch holds the repo.
	h.store.write({ ...h.readState(), grants: [] });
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
