/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-advance.test.vitest.mts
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
 * The phase moves (#386, step 2): a call that finishes the walk answers the phase it wrote, a repo with
 * nothing to walk is walked as soon as it is created, a waived Actions item moves a restored chain on, the
 * holding delete and the onboarding dispatch run in the later phases, and the root's waive moves the phase
 * the way the agent's does.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { ROOT, T0, actionArgs, chainFixture, harness, iso, scrubFixture } from "./helpers/scrub-advance-harness.mts";
import { rmSync } from "node:fs";
import {
	actionArgs as restoreArgs,
	chain as restoreChain,
	cleanRestoreDirs,
	restoreHarness,
	scrubFixture as restoreScrub
} from "./helpers/scrub-restore-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
	cleanRestoreDirs();
});

const phaseOf = (h: ReturnType<typeof harness>): string => h.readState().scrubs!["scrub-1"]!.chains[0]!.phase;

describe("the call that finishes the walk answers the phase it wrote", () => {
	it("issue_transfer_back", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({ maxNumber: 1, movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } } })
			])
		);
		const out = (await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))) as { phase: string };
		expect(phaseOf(h)).toBe("walked");
		expect(out.phase).toBe("walked");
	});

	it("issue_rebuild", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({ maxNumber: 1, movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } } })
			])
		);
		const out = (await h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "t", body: "b" }))) as { phase: string };
		expect(phaseOf(h)).toBe("walked");
		expect(out.phase).toBe("walked");
	});

	it("placeholder_delete", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					maxNumber: 3,
					placeholders: ["ph-1"],
					nextNumber: 4,
					movedOut: {
						"node-2": { originalNumber: 2, resolution: "transferred-back", landedNumber: 2 },
						"node-3": { originalNumber: 3, resolution: "rebuilt" }
					}
				})
			])
		);
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "ph-1", number: 1, repoDatabaseId: 42 });
		const out = (await h.call(actionArgs({ action: "placeholder_delete", node: "ph-1" }))) as { phase: string };
		expect(phaseOf(h)).toBe("walked");
		expect(out.phase).toBe("walked");
	});

	it("a call that leaves the walk unfinished answers created", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({ maxNumber: 2, movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding", createdAt: iso(T0) } } })
			])
		);
		const out = (await h.call(actionArgs({ action: "issue_transfer_back", originalNumber: 1 }))) as { phase: string };
		expect(out.phase).toBe("created");
	});
});

describe("a repo with nothing to walk", () => {
	it("repo_create answers walked when the repo had no issues", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					maxNumber: 0,
					phase: "deleted",
					nextNumber: 1,
					create: { attempted: null, confirmed: null },
					newId: null,
					sessions: [
						{
							openedAt: iso(T0),
							expiresAt: iso(T0 + 4_965_000),
							declared: { create: 2, settings: 5 },
							remaining: { create: 2, settings: 5 },
							globalShare: 500
						}
					]
				})
			])
		);
		(h.github.identity as ReturnType<typeof vi.fn>).mockResolvedValue(undefined); // the name is free
		(h.github.repoFacts as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
			const nonce = chain.create.attempts?.at(-1)?.nonce ?? "";
			return {
				id: 42,
				fullName: "example-org/repo",
				private: true,
				createdAt: iso(T0 + 5_000),
				hasDiscussions: false,
				description: nonce ? `repo-scrub create example-org/repo ${nonce}` : null
			};
		});
		const out = (await h.call(actionArgs({ action: "repo_create" }))) as { phase: string };
		expect(out.phase).toBe("walked");
		expect(phaseOf(h)).toBe("walked");
	});
});

describe("holding_delete in the later phases", () => {
	for (const phase of ["restored", "actions-on"] as const) {
		it(`settles the issue in ${phase} and the phase does not go back`, async () => {
			const h = harness(
				scrubFixture([chainFixture({ phase, nextNumber: 8, movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } } })])
			);
			(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-3", number: 3, repoDatabaseId: 2 });
			await expect(h.call(actionArgs({ action: "holding_delete", node: "node-3" }))).resolves.toMatchObject({ deleted: "node-3", phase });
			const stored = h.readState().scrubs!["scrub-1"]!.chains[0]!;
			expect(stored.movedOut["node-3"]).toMatchObject({ resolution: "rebuilt" });
			expect(stored.phase).toBe(phase);
		});
	}
});

describe("the onboarding dispatch in the later phases", () => {
	const onboarding = {
		repo: "org/tools",
		workflow: "org-onboarding.yml",
		phase: "walked",
		repoInput: "repos",
		inputs: { dry_run: ["true", "false"] }
	};
	const other = { repo: "<session>", workflow: "sync.yml", phase: "walked", repoInput: null, inputs: {} };
	const run = { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) };
	const dispatchArgs = restoreArgs({ action: "dispatch", entry: "org-onboarding.yml", inputs: { dry_run: "false" } });

	it("runs again in restored after a failed run", async () => {
		const h = restoreHarness(
			restoreScrub([restoreChain({ phase: "restored", onboarding: run })]),
			{ dispatchWorkflow: vi.fn(async () => ({ runId: 6 })) },
			[onboarding]
		);
		(h.github.runState as ReturnType<typeof vi.fn>).mockResolvedValue({ status: "completed", conclusion: "failure" });
		await expect(h.call(dispatchArgs)).resolves.toMatchObject({ entry: "org-onboarding.yml", runId: 6 });
	});

	it("runs in actions-on while no run was made", async () => {
		const h = restoreHarness(
			restoreScrub([restoreChain({ phase: "actions-on" })]),
			{ dispatchWorkflow: vi.fn(async () => ({ runId: 6 })) },
			[onboarding]
		);
		await expect(h.call(dispatchArgs)).resolves.toMatchObject({ entry: "org-onboarding.yml" });
	});

	it("is refused in restored once a run succeeded", async () => {
		const h = restoreHarness(restoreScrub([restoreChain({ phase: "restored", onboarding: run })]), {}, [onboarding]);
		(h.github.runState as ReturnType<typeof vi.fn>).mockResolvedValue({ status: "completed", conclusion: "success" });
		await expect(h.call(dispatchArgs)).rejects.toThrow(
			'the "org-onboarding.yml" run already concluded success, so it is not dispatched again (the chain is restored)'
		);
	});

	it("is refused when the onboarding run cannot be read", async () => {
		const dispatchWorkflow = vi.fn(async () => ({ runId: 6 }));
		const h = restoreHarness(restoreScrub([restoreChain({ phase: "restored", onboarding: run })]), { dispatchWorkflow }, [onboarding]);
		(h.github.runState as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("the run is unreadable"));
		await expect(h.call(dispatchArgs)).rejects.toThrow("the onboarding run could not be read");
		expect(dispatchWorkflow).not.toHaveBeenCalled();
	});

	it("another entry is still refused outside its phase", async () => {
		const h = restoreHarness(restoreScrub([restoreChain({ phase: "restored" })]), {}, [other]);
		await expect(h.call(restoreArgs({ action: "dispatch", entry: "sync.yml" }))).rejects.toThrow(
			'the "sync.yml" dispatch runs in the walked phase (the chain is restored)'
		);
	});
});

describe("waiving Actions moves a restored chain on", () => {
	it("the agent's restore_waive", async () => {
		const h = restoreHarness(
			restoreScrub([restoreChain({ phase: "restored", restoreFailures: { actions: [{ item: "actions", status: 422 }] } })])
		);
		const out = (await h.call(
			restoreArgs({ action: "restore_waive", kind: "actions", item: "actions", reason: "the org policy refuses it" })
		)) as {
			phase: string;
		};
		expect(out.phase).toBe("actions-on");
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("actions-on");
	});
});

describe("settings_snapshot in the open phase", () => {
	it("takes the snapshot of a chain that has none and moves it to snapshotted (C13)", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "open",
					snapshot: null,
					newId: null,
					delete: { attempted: null, confirmed: null },
					create: { attempted: null, confirmed: null }
				})
			])
		);
		await h.call(actionArgs({ action: "settings_snapshot" }));
		const stored = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(stored.snapshot).not.toBeNull();
		expect(stored.phase).toBe("snapshotted");
	});
});

describe("a snapshot that cannot be read", () => {
	it("an unreadable snapshot leaves a walked chain where it is and does not fail the call", async () => {
		const h = harness(
			scrubFixture([
				chainFixture({
					phase: "walked",
					nextNumber: 8,
					movedOut: { "node-3": { originalNumber: 3, resolution: "rebuilt-pending" } },
					snapshot: {
						takenAt: iso(T0),
						kinds: { labels: "bug" },
						issueState: {},
						orgSecretAccess: { actions: [], dependabot: [], variables: [] }
					}
				})
			])
		);
		(h.github.issueNodeById as ReturnType<typeof vi.fn>).mockResolvedValue({ nodeId: "node-3", number: 3, repoDatabaseId: 2 });
		await expect(h.call(actionArgs({ action: "holding_delete", node: "node-3" }))).resolves.toMatchObject({
			deleted: "node-3",
			phase: "walked"
		});
	});
});
