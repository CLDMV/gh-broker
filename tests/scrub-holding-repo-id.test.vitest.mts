/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-holding-repo-id.test.vitest.mts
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
 * What root's `scrub resolve` reads about the holding repo, through the real dependencies. Only the Octokit client and
 * the systemd-creds decrypt are faked.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const fake = vi.hoisted(() => ({
	request: vi.fn<(route: string, params: Record<string, unknown>) => Promise<{ data: unknown }>>()
}));

vi.mock("@octokit/core", () => ({
	Octokit: class {
		request = fake.request;
	}
}));
vi.mock("../src/cli/system.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/cli/system.ts")>();
	return { ...actual, trySystemdCredDecrypt: () => "token" };
});

import { realDeps } from "../src/cli/real-deps.ts";

const ROOT = join(process.cwd(), "tmp", `scrub-holding-repo-id-tests-${process.pid}`);
let previous: string | undefined;
beforeAll(() => {
	mkdirSync(ROOT, { recursive: true });
	const path = join(mkdtempSync(join(ROOT, "case-")), "config.json");
	writeFileSync(path, JSON.stringify({ scrub: { credential: "cred:scrub-pat", holdingRepo: "example-org/holding" } }));
	previous = process.env.GH_BROKER_CONFIG;
	process.env.GH_BROKER_CONFIG = path;
});
afterAll(() => {
	if (previous === undefined) delete process.env.GH_BROKER_CONFIG;
	else process.env.GH_BROKER_CONFIG = previous;
	rmSync(ROOT, { recursive: true, force: true });
});

/** A dependency by name; asserts it is there. */
function dependency(name: string): (...args: unknown[]) => Promise<unknown> {
	const deps = realDeps() as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
	expect(deps[name]).toBeTypeOf("function");
	return deps[name]!;
}

describe("the holding repo's id", () => {
	it("is the id of the configured holding repo", async () => {
		fake.request.mockResolvedValue({ data: { id: 22, full_name: "example-org/holding" } });
		await expect(dependency("holdingRepoId")()).resolves.toBe(22);
		expect(fake.request.mock.calls.at(-1)![1]).toMatchObject({ owner: "example-org", repo: "holding" });
	});

	it("is undefined when there is no such repo", async () => {
		fake.request.mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 }));
		await expect(dependency("holdingRepoId")()).resolves.toBeUndefined();
	});

	it("is a failure when the read fails", async () => {
		fake.request.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));
		await expect(dependency("holdingRepoId")()).rejects.toThrow(/boom/);
	});

	it("is what the listing of the holding repo is checked against", async () => {
		const issues = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
		fake.request.mockResolvedValue({ data: { data: { repository: { databaseId: 22, issues } } } });
		await expect(dependency("holdingIssuesAt")(22, "2026-11-01T10:00:00Z")).resolves.toEqual([]);
		expect(fake.request.mock.calls.at(-1)![1]).toMatchObject({ variables: { owner: "example-org", repo: "holding" } });
	});
});
