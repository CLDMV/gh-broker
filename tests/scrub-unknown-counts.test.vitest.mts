/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-unknown-counts.test.vitest.mts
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
 * @fileoverview The single reads behind the zero-issue gate (#382, step 3): an answer that
 * isn't the list, the count or the marker it should be is thrown, never read as zero, none
 * or "no marker".
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { holdingIssueCount, readHoldingMarker } from "../src/core/verbs/scrub/holding-lock.ts";
import { maxIssueNumber } from "../src/core/verbs/scrub/max-number.ts";
import { scrubGithub } from "../src/scrub/github.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { waive, writeScrubFile } from "../src/cli/scrub.ts";
import { chainFixture, cleanHarnessDirs, grantFixture, harness, iso, T0 } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

type Params = Record<string, unknown>;

/** A fake Octokit that answers by route; an Error answer is thrown, a function answer gets the params. */
const octokit = (routes: Record<string, unknown>): any => ({
	request: vi.fn(async (route: string, params: Params) => {
		const answer = routes[route];
		if (answer === undefined) throw Object.assign(new Error(`unexpected route ${route}`), { status: 500 });
		if (answer instanceof Error) throw answer;
		return { data: typeof answer === "function" ? (answer as (p: Params) => unknown)(params) : answer };
	})
});

const ISSUES = "GET /repos/{owner}/{repo}/issues";
const allIssues = (routes: Record<string, unknown>) =>
	scrubGithub(() => octokit(routes), "example-org/holding").allIssues("example-org/repo");
const counts = (totalCount: unknown) => ({ data: { repository: { issues: { totalCount } } } });

describe("the zero-issue gate reads twice (16)", () => {
	it("a body that is not a list throws", async () => {
		await expect(allIssues({ [ISSUES]: {} })).rejects.toThrow(/page 1 did not return an array/);
	});

	it("a row without a number throws", async () => {
		await expect(allIssues({ [ISSUES]: [{ number: 1 }, { title: "x" }] })).rejects.toThrow(/entry without its name, id or value/);
	});

	it("an empty REST list with GraphQL counting 3 throws", async () => {
		await expect(allIssues({ [ISSUES]: [], "POST /graphql": counts(3) })).rejects.toThrow(
			/the issue list is empty but GitHub counts 3 issues/
		);
	});

	it("an empty REST list with a GraphQL error throws", async () => {
		await expect(allIssues({ [ISSUES]: [], "POST /graphql": { errors: [{ message: "boom" }] } })).rejects.toThrow(
			/second count could not be read/
		);
	});

	it.each([
		["no totalCount", { data: { repository: { issues: {} } } }],
		["a mistyped totalCount", counts("0")],
		["a negative totalCount", counts(-1)],
		["no repository", { data: {} }]
	])("an empty REST list with %s throws", async (_what, graphql) => {
		await expect(allIssues({ [ISSUES]: [], "POST /graphql": graphql })).rejects.toThrow(
			/the issue list is empty but GitHub's second count/
		);
	});

	it("both zero answer an empty count, and the second count asks for issues(first:100", async () => {
		const ok = octokit({ [ISSUES]: [], "POST /graphql": counts(0) });
		await expect(scrubGithub(() => ok, "example-org/holding").allIssues("example-org/repo")).resolves.toEqual({
			count: 0,
			lowest: undefined
		});
		const query = String((ok.request.mock.calls.find(([route]: [string]) => route === "POST /graphql")![1] as Params).query);
		expect(query).toContain("issues(first:100");
		expect(query).toContain("totalCount");
	});

	it("an issue found by REST needs no second count, and a pull_request that is not an object is no PR", async () => {
		await expect(
			allIssues({
				[ISSUES]: [
					{ number: 4, pull_request: "x" },
					{ number: 9, pull_request: { url: "x" } }
				]
			})
		).resolves.toEqual({
			count: 1,
			lowest: 4
		});
	});
});

describe("a delete draw stops on an unread issue list (17)", () => {
	it("an issue count that throws never reaches the delete", async () => {
		const h = harness({ grants: [grantFixture()] });
		(h.github.allIssues as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("the issue list is empty but GitHub counts 3 issues"));
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/GitHub counts 3 issues/);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});

describe("the single counts throw on a wrong answer (18)", () => {
	const gh = (routes: Record<string, unknown>) => scrubGithub(() => octokit(routes), "example-org/holding");

	it("maxIssueNumber", async () => {
		await expect(maxIssueNumber(octokit({ [ISSUES]: {} }), "example-org", "repo")).rejects.toThrow(/did not return an array/);
		await expect(maxIssueNumber(octokit({ [ISSUES]: [{ number: "7" }] }), "example-org", "repo")).rejects.toThrow(/no valid number/);
		await expect(maxIssueNumber(octokit({ [ISSUES]: [{ title: "x" }] }), "example-org", "repo")).rejects.toThrow(/no valid number/);
	});

	it("pullCount", async () => {
		const pulls = "GET /repos/{owner}/{repo}/pulls";
		await expect(gh({ [pulls]: {} }).pullCount("example-org/repo")).rejects.toThrow(/did not return an array/);
		await expect(gh({ [pulls]: [{ title: "x" }] }).pullCount("example-org/repo")).rejects.toThrow(/entry without its name, id or value/);
		await expect(gh({ [pulls]: [] }).pullCount("example-org/repo")).resolves.toBe(0);
		await expect(gh({ [pulls]: [{ number: 1 }] }).pullCount("example-org/repo")).resolves.toBe(1);
	});

	it("commitCount", async () => {
		const commits = "GET /repos/{owner}/{repo}/commits";
		await expect(gh({ [commits]: {} }).commitCount("example-org/repo")).rejects.toThrow(/did not return an array/);
		await expect(gh({ [commits]: Object.assign(new Error("empty"), { status: 409 }) }).commitCount("example-org/repo")).resolves.toBe(0);
		await expect(gh({ [commits]: [{ sha: "a" }] }).commitCount("example-org/repo")).resolves.toBe(1);
	});

	it("holdingIssueCount: a body that is not a list, and 1,000 PRs with no issue", async () => {
		await expect(holdingIssueCount(octokit({ [ISSUES]: {} }), "example-org", "repo")).rejects.toThrow(/did not return an array/);
		const prs = (params: Params) =>
			Array.from({ length: 100 }, (_, i) => ({ number: Number(params.page) * 1000 + i, pull_request: { url: "x" } }));
		await expect(holdingIssueCount(octokit({ [ISSUES]: prs }), "example-org", "repo")).rejects.toThrow(/all pull requests/);
	});

	it("identity: only a 404 is no repo", async () => {
		await expect(gh({ "GET /repos/{owner}/{repo}": { full_name: "example-org/repo" } }).identity("example-org/repo")).rejects.toThrow(
			/numeric id/
		);
		const gone = Object.assign(new Error("Not Found"), { status: 404 });
		await expect(gh({ "GET /repos/{owner}/{repo}": gone }).identity("example-org/repo")).resolves.toBeUndefined();
	});

	it("the marker: a file that isn't a marker throws, only a 404 is none", async () => {
		const contents = "GET /repos/{owner}/{repo}/contents/{path}";
		const file = (text: string) => ({ type: "file", sha: "s1", content: Buffer.from(text, "utf8").toString("base64") });
		await expect(readHoldingMarker(octokit({ [contents]: [] }), "example-org", "repo")).rejects.toThrow(/not a file with content/);
		await expect(readHoldingMarker(octokit({ [contents]: { type: "file", sha: "s1" } }), "example-org", "repo")).rejects.toThrow(
			/not a file with content/
		);
		await expect(readHoldingMarker(octokit({ [contents]: file("not json") }), "example-org", "repo")).rejects.toThrow(/not JSON/);
		await expect(readHoldingMarker(octokit({ [contents]: file('{"a":1}') }), "example-org", "repo")).rejects.toThrow(/not a scrub marker/);
		const gone = Object.assign(new Error("Not Found"), { status: 404 });
		await expect(readHoldingMarker(octokit({ [contents]: gone }), "example-org", "repo")).resolves.toBeUndefined();
	});

	it("the adoption search: a page without hasNextPage, and a node without an id, throw", async () => {
		const page = (pageInfo: unknown, nodes: unknown[]) => ({ data: { repository: { issues: { pageInfo, nodes } } } });
		await expect(gh({ "POST /graphql": page({ endCursor: null }, []) }).findTransferredIssue(11, "2026-11-01T10:00:00Z")).rejects.toThrow(
			/hasNextPage is missing or mistyped/
		);
		const node = { number: 3, createdAt: "2026-11-01T10:00:00Z", timelineItems: { nodes: [] } };
		await expect(
			gh({ "POST /graphql": page({ hasNextPage: false, endCursor: null }, [node]) }).findTransferredIssue(11, "2026-11-01T10:00:00Z")
		).rejects.toThrow(/missing or mistyped/);
	});
});

describe("the delete draw's follow-up read (23)", () => {
	it("a delete that fails followed by a read that fails is refused and the record stays attempted", async () => {
		const h = harness({ grants: [grantFixture()] });
		let deleteTried = false;
		(h.github.repoDelete as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			deleteTried = true;
			throw new Error("boom");
		});
		(h.github.identity as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			if (deleteTried) throw new Error("read down");
			return { id: 11, fullName: "example-org/repo" };
		});
		await expect(
			h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", session: "sess-1", scrubToken: "tok-1" })
		).rejects.toThrow(/the delete's follow-up read failed \(read down\) — the record stays attempted/);
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
	});
});

describe("root's waive with a marker that cannot be read (#363)", () => {
	const walkedChain = () =>
		chainFixture({
			phase: "walked",
			newId: 42,
			nextNumber: 8,
			snapshot: {
				takenAt: iso(T0),
				kinds: { labels: [{ name: "bug" }] },
				issueState: {},
				orgSecretAccess: { actions: [], dependabot: [], variables: [] }
			},
			delete: { attempted: iso(T0), confirmed: iso(T0) },
			create: { attempted: iso(T0), confirmed: iso(T0) },
			movedOut: { "node-1": { originalNumber: 1, resolution: "transferred-back", landedNumber: 1 } },
			restoreFailures: { labels: [{ item: "bug", status: 403 }] }
		});

	/** The command's deps: output goes to `out`/`err`, the marker calls to the given functions. */
	const deps = (h: ReturnType<typeof harness>, marker: { read: () => Promise<unknown>; write: () => Promise<void> }) => {
		const out: string[] = [];
		const err: string[] = [];
		const audits: unknown[] = [];
		const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
		const io = {
			log: (line: string) => out.push(line),
			error: (line: string) => err.push(line),
			now: () => h.clock.t,
			readStore: (path: string) => readScrubFile(path),
			writeStore: (path: string, state: never, expected: string) => writeScrubFile(path, state, owner, { expected }),
			rename: () => {},
			readArchive: (path: string) => readFileSync(path, "utf8"),
			holdingMarkerRead: marker.read,
			holdingMarkerWrite: marker.write,
			identity: async () => undefined,
			audit: (entry: unknown) => audits.push(entry)
		};
		return { io: io as never, out, err, audits };
	};
	const args = ["example-org/repo", "labels", "bug", "--reason", "permission wall"];
	const config = (h: ReturnType<typeof harness>) => ({ otp: { statePath: join(dirname(h.statePath), "otp.json") } }) as never;

	it.each([
		["a marker that isn't a marker", new Error("SCRUB-LOCK.json on the holding repo is not a scrub marker"), /not a scrub marker/],
		["a missing credential", new Error("no scrub credential is configured"), /no scrub credential/],
		["a 401", Object.assign(new Error("Bad credentials"), { status: 401 }), /HTTP 401: Bad credentials/],
		["a 500", Object.assign(new Error("Server Error"), { status: 500 }), /HTTP 500: Server Error/]
	])("%s: the change is saved, the warning goes to stderr with the reason, and the command exits 0", async (_what, failure, reason) => {
		const h = harness({ chains: [walkedChain()] });
		const write = vi.fn(async () => {});
		const d = deps(h, {
			read: async () => {
				throw failure;
			},
			write
		});
		await expect(waive(args, config(h), d.io)).resolves.toBe(0);
		const chain = h.readState().scrubs!["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("restored"); // the change is saved
		expect(chain.waivedItems.labels).toEqual([{ item: "bug", reason: "permission wall", by: "root" }]);
		expect(d.audits).toHaveLength(1);
		expect(write).not.toHaveBeenCalled();
		expect(d.err.join("\n")).toMatch(/warning: the waive is saved, but the SCRUB-LOCK\.json marker could not be read/);
		expect(d.err.join("\n")).toMatch(reason);
		expect(d.err.join("\n")).toMatch(/the marker was not updated/);
		expect(d.out.join("\n")).not.toMatch(/could not be read/); // stdout stays clean
	});

	it("a marker write that fails still exits non-zero", async () => {
		const h = harness({ chains: [walkedChain()] });
		const d = deps(h, {
			read: async () => undefined,
			write: async () => {
				throw Object.assign(new Error("Server Error"), { status: 500 });
			}
		});
		await expect(waive(args, config(h), d.io)).rejects.toThrow(/Server Error/);
	});
});
