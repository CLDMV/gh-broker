/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-texts.test.vitest.mts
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
 * What scrub's texts say (#399, #378), and three small cases: the newest discussion counts
 * toward the highest number, and an adopted placeholder keeps its id.
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../src/cli/cli.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import * as escapeTexts from "../src/escape-text.ts";
import { scrubGithub } from "../src/scrub/github.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { type ScrubState } from "../src/scrub/types.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";
import { actionArgs, chain, cleanRestoreDirs, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";
import { harness, cleanHarnessDirs, chainFixture, grantFixture, READ_SET, iso, T0 } from "./scrub-batch-harness.mjs";
import { NO_SETTINGS } from "./helpers/scrub-saved-settings.mts";

const ROOT = join(process.cwd(), "tmp", "scrub-texts-tests");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const REPO = "example-org/repo";
const ROOT_ONLY = "Only the package in the root package.json was checked. Every other package this repo publishes has to be in npm_ack.";
const SNAPSHOT = {
	takenAt: iso(T0),
	format: 1,
	kinds: { labels: [] },
	issueState: {},
	settings: NO_SETTINGS,
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
};

afterAll(() => {
	cleanRestoreDirs();
	cleanHarnessDirs();
	rmSync(ROOT, { recursive: true, force: true });
});

const messageOf = async (run: () => unknown): Promise<string> => {
	try {
		await run();
	} catch (err) {
		return (err as Error).message;
	}
	return "";
};

describe("the delete reserve says that only the root package was checked (#378)", () => {
	const reserve = async (args: Record<string, unknown>): Promise<string[]> => {
		const h = harness({ chains: [chainFixture({ snapshot: SNAPSHOT })] });
		const out = (await h.call({ action: "reserve", session: "sess-1", scrubToken: "tok-1", ...args })) as { summary: string[] };
		return out.summary;
	};

	it("single", async () => {
		const summary = await reserve({ kind: "delete", owner: "example-org", repo: "repo" });
		expect(summary.slice(3, 5)).toEqual(["root package's npm provenance: none", ROOT_ONLY]);
	});

	it("batch: on each line, and the rule once before the end of the list", async () => {
		const summary = await reserve({ kind: "batch", step: "delete", scrubId: "scrub-1", items: [{ owner: "example-org", repo: "repo" }] });
		expect(summary.join("\n")).toContain("— root package's npm provenance: none");
		expect(summary.slice(-2)).toEqual([ROOT_ONLY, "END OF LIST (1 repos)"]);
		expect(summary.filter((line) => line === ROOT_ONLY)).toHaveLength(1);
	});
});

describe("a refused write names no other chain (#399)", () => {
	const two = () => scrubFixture([chain(), chain({ oldId: 12, oldName: "example-org/second", nonce: "nonce-2" })]);
	const SUFFIX = "(a scrub is running on this broker)";

	it("a write to one chain's repo", async () => {
		const h = restoreHarness(two());
		const why = String(await h.service.guardWrite("issue_write", { owner: "example-org", repo: "repo", issue_number: 1 }));
		expect(why).toContain("may not write to example-org/repo");
		expect(why).not.toContain("example-org/second");
		expect(why.endsWith(SUFFIX)).toBe(true);
	});

	it("a failed sub-issue lookup names no repo at all", async () => {
		const h = restoreHarness(two(), {
			listIssueDatabaseIds: vi.fn(async () => {
				throw Object.assign(new Error("boom"), { status: 500 });
			})
		});
		const why = String(
			await h.service.guardWrite("sub_issue_write", { owner: "other-org", repo: "other", issue_number: 1, sub_issue_id: 7 })
		);
		expect(why).toContain("the sub-issue id lookup failed");
		expect(why).not.toContain("example-org/");
		expect(why.endsWith(SUFFIX)).toBe(true);
	});
});

describe("sentences don't run together (#399)", () => {
	it("sentence() adds a full stop only where one is missing", () => {
		const sentence = (escapeTexts as unknown as { sentence?: (text: string) => string }).sentence ?? ((text: string) => text);
		expect(sentence("it failed")).toBe("it failed.");
		expect(sentence("held by a deleted issue (410)")).toBe("held by a deleted issue (410).");
		for (const done of ["it failed.", "it failed!", "failed?", "it failed (read down.)", "cut short…"]) expect(sentence(done)).toBe(done);
	});

	it("a halt", async () => {
		const h = restoreHarness(scrubFixture([chain({ phase: "created", movedOut: {}, nextNumber: 1 })]), {
			issueAt: vi.fn(async () => ({ gone: true }) as never)
		});
		const message = await messageOf(() => h.call(actionArgs({ action: "placeholder_create" })));
		expect(message).toContain("(410). The chain is halted");
	});

	it("a dropped batch item", async () => {
		const h = harness({
			chains: [chainFixture()],
			grants: [
				grantFixture({
					items: [{ id: 11, name: REPO, status: "ready", destructionSet: READ_SET(), issueCount: 0, npmProvenance: false }]
				})
			]
		});
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 3, lowest: undefined });
		const message = await messageOf(() =>
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		);
		expect(message).toContain("issue(s). The item is dropped");
	});

	it("a voided reservation", async () => {
		const h = restoreHarness();
		const service = h.service as unknown as {
			voidReservation: (id: string) => Promise<boolean>;
			voidAndRefuse: (id: string, message: string, context: unknown) => Promise<never>;
			voidHere: (state: ScrubState, message: string, context: unknown) => never;
		};
		vi.spyOn(service, "voidReservation").mockResolvedValue(true);
		expect(await messageOf(() => service.voidAndRefuse("r1", "it failed", {}))).toBe("it failed. The reservation is voided.");
		expect(await messageOf(() => service.voidHere(h.readState(), "it failed", {}))).toBe("it failed. The reservation is voided.");
	});
});

describe("the highest number counts discussions (#399)", () => {
	const highest = (issues: number | undefined, discussions: unknown): Promise<number> => {
		const request = vi.fn(async (route: string) =>
			route === "POST /graphql" ? { data: discussions } : { data: issues === undefined ? [] : [{ number: issues }] }
		);
		return scrubGithub(() => ({ request }) as never, "example-org/holding").maxIssueNumber(REPO);
	};
	const newest = (...numbers: number[]) => ({ data: { repository: { discussions: { nodes: numbers.map((number) => ({ number })) } } } });

	it("takes the newest discussion's number when it is higher", async () => {
		await expect(highest(5, newest(9))).resolves.toBe(9);
		await expect(highest(undefined, newest(3))).resolves.toBe(3);
		await expect(highest(9, newest(5))).resolves.toBe(9);
	});

	it("an empty list is none", async () => {
		await expect(highest(5, newest())).resolves.toBe(5);
	});

	it.each([
		["errors", { errors: [{ message: "forbidden" }] }],
		["no repository", { data: { repository: null } }],
		["no list", { data: { repository: { discussions: null } } }],
		["no number", { data: { repository: { discussions: { nodes: [{}] } } } }]
	])("no answer is an error, never none: %s", async (_name, answer) => {
		await expect(highest(5, answer)).rejects.toThrow(/discussion/);
	});
});

describe("an adopted placeholder keeps its id (#399)", () => {
	it("is recorded from the issue the check read, though a second read would find nothing", async () => {
		const auth = createHmac("sha256", "nonce-1").update(`placeholder|${REPO}|1`).digest("hex").slice(0, 32);
		const issueAt = vi
			.fn()
			.mockResolvedValue(undefined)
			.mockResolvedValueOnce({
				gone: false,
				nodeId: "ph-1",
				body: `<!-- repo-scrub placeholder ${REPO} 1 ${auth} -->`,
				createdAt: iso(Date.parse("2026-12-01T10:00:00Z")),
				author: "repo-scrub"
			});
		const h = restoreHarness(scrubFixture([chain({ phase: "created", movedOut: {}, nextNumber: 1 })]), { issueAt });
		Object.assign(h.service, { repoIds: () => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }) });
		await h.call(actionArgs({ action: "placeholder_create" }));
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.placeholders).toEqual(["ph-1"]);
	});
});

describe("an adopted rebuild keeps its id (#399)", () => {
	it("is recorded from the issue the check read, though a second read would find nothing", async () => {
		const auth = createHmac("sha256", "nonce-1").update(`rebuild|${REPO}|1`).digest("hex").slice(0, 32);
		const issueAt = vi
			.fn()
			.mockResolvedValue(undefined)
			.mockResolvedValueOnce({
				gone: false,
				nodeId: "rb-1",
				body: `the text\n\n<!-- repo-scrub rebuild ${REPO} 1 ${auth} -->`,
				createdAt: iso(Date.parse("2026-12-01T10:00:00Z")),
				author: "repo-scrub"
			});
		const movedOut = { "node-1": { originalNumber: 1, resolution: "in-holding" as const } };
		const h = restoreHarness(scrubFixture([chain({ phase: "created", movedOut, nextNumber: 1 })]), { issueAt });
		Object.assign(h.service, { repoIds: () => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }) });
		await h.call(actionArgs({ action: "issue_rebuild", original_number: 1, title: "a title", body: "the text" }));
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.rebuilt).toEqual({ "1": "rb-1" });
	});
});

describe("the day the archive is deleted is named (#399)", () => {
	const NOTICE = (day: string) =>
		`The archive, if there is one, is deleted on ${day} (UTC). Copy it first if you need it: sudo gh-broker scrub show-archive ${REPO}.`;
	const finishing = () =>
		chain({
			phase: "actions-on",
			restoreKinds: {
				teams: ["infra"],
				variables: ["ENV"],
				collaborators: ["alice"],
				webhooks: ["9@hooks.example.com"],
				custom_properties: ["team"],
				environments: ["prod"],
				merge: ["allow_squash_merge"],
				meta: ["description", "homepage", "is_template", "web_commit_signoff_required"],
				features: ["has_issues", "has_wiki", "has_projects", "has_discussions"],
				default_branch: ["main"],
				labels: [],
				milestones: []
			},
			secretAccess: {
				at: iso(T0),
				done: [
					{ kind: "actions-secret", name: "DEPLOY_TOKEN", gone: false },
					{ kind: "org-variable", name: "ORG_VAR", gone: false }
				]
			},
			onboarding: { workflow: "org-onboarding.yml", repo: "org/tools", runId: 5, bound: true, dispatchedAt: iso(T0) }
		});

	it("finish: in the answer and on manual.md", async () => {
		const h = restoreHarness(scrubFixture([finishing()]));
		const out = (await h.call(actionArgs({ action: "finish" }))) as { archive?: unknown };
		// The harness's clock stands at 2026-12-01: 30 days on.
		expect(out.archive).toEqual({ until: "2026-12-31" });
		await h.store.flush();
		expect(h.manual()).toContain(NOTICE("2026-12-31"));
	});

	const retire = async (over: Record<string, unknown>, ...more: string[]): Promise<string> => {
		mkdirSync(ROOT, { recursive: true });
		const dir = mkdtempSync(join(ROOT, "case-"));
		const statePath = join(dir, "scrub-state.json");
		writeScrubFile(statePath, scrubFixture([chain(over)]), OWNER);
		const { d, out } = makeDeps({
			readConfig: () => ({ otp: { statePath: join(dir, "otp-state.json") } }),
			now: () => Date.parse("2026-12-23T12:00:00Z"),
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: ScrubState, expected: string) => writeScrubFile(path, state, OWNER, { expected }),
			rename: (from: string, to: string) => renameSync(from, to),
			audit: vi.fn()
		});
		expect(await runCli(["scrub", "retire", REPO, ...more], d)).toBe(0);
		expect(readFileSync(join(dir, "manual.md"), "utf8")).toContain("the chain was retired by root");
		return out.join("\n");
	};

	it("retire names it", async () => {
		const neverSent = {
			phase: "moved-out",
			newId: null,
			movedOut: {},
			delete: { attempted: null, confirmed: null },
			create: { attempted: null, confirmed: null }
		};
		expect(await retire(neverSent)).toContain(NOTICE("2027-01-22"));
	});

	it("retire names none for a chain that is kept, its issues still in holding", async () => {
		const text = await retire({ movedOut: { "node-1": { originalNumber: 1, resolution: "in-holding" } } }, "--strand", "1");
		expect(text).toContain("retired");
		expect(text).not.toContain("is deleted on");
	});

	it("show-snapshot's help says that values are printed", async () => {
		const { d, out } = makeDeps({});
		expect(await runCli(["scrub", "show-snapshot", "--help"], d)).toBe(0);
		expect(out.join("\n")).toContain("variable values and webhook URLs included");
		expect(out.join("\n")).not.toContain("no values");
	});
});
