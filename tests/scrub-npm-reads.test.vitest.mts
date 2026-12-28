/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-npm-reads.test.vitest.mts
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
 * @fileoverview The npm-provenance read (#382, test 22): only an answer that clearly says "no
 * package" reads as none; a manifest or registry answer it does not understand throws, and a
 * package the public registry doesn't know says so next to the "none".
 */

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { scrubGithub } from "../src/scrub/github.ts";
import { chainFixture, cleanHarnessDirs, harness, iso, T0 } from "./scrub-batch-harness.mjs";
import { NO_SETTINGS } from "./helpers/scrub-saved-settings.mts";

afterAll(() => cleanHarnessDirs());
afterEach(() => {
	vi.unstubAllGlobals();
});

const CONTENTS = "GET /repos/{owner}/{repo}/contents/{path}";
const NOTE = "@example/pkg is not on the public registry; a private package answers the same";

const file = (text: string | undefined) => ({
	type: "file",
	content: text === undefined ? "" : Buffer.from(text, "utf8").toString("base64"),
	encoding: text === undefined ? "none" : "base64"
});
const manifest = (over: Record<string, unknown> = {}) => file(JSON.stringify({ name: "@example/pkg", version: "1.0.0", ...over }));

const reply = (status: number, body: unknown) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

/** Reads the provenance with the contents route answering `answer` (or throwing it) and the registry answering `registry`. */
const read = (answer: unknown, registry?: ReturnType<typeof reply>) => {
	const fetchMock = vi.fn(async () => registry ?? reply(500, {}));
	vi.stubGlobal("fetch", fetchMock);
	const octokit = {
		request: vi.fn(async (route: string) => {
			if (route !== CONTENTS) throw new Error(`unexpected route ${route}`);
			if (answer instanceof Error) throw answer;
			return { data: answer };
		})
	};
	return { fetchMock, run: () => scrubGithub(() => octokit as never, "example-org/holding").npmProvenance("example-org/repo") };
};

const NONE = { provenance: false, packages: [] };
const notFound = Object.assign(new Error("Not Found"), { status: 404 });

describe("what the manifest read says is no package", () => {
	it.each([
		["no package.json (404)", notFound],
		["a folder where package.json should be", [{ type: "file", name: "x" }]],
		["a submodule", { type: "submodule" }],
		["a manifest with no name", manifest({ name: undefined })],
		["a manifest whose name is empty", manifest({ name: "" })]
	])("%s is none, and the registry is never asked", async (_what, answer) => {
		const { run, fetchMock } = read(answer);
		await expect(run()).resolves.toEqual(NONE);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("what the manifest read cannot understand throws", () => {
	it.each([
		["a file with no readable content (over 1 MB)", file(undefined), /no readable content/],
		["a file that is not JSON", file("{ not json"), /is not valid JSON/],
		["a file that is a JSON list", file("[1, 2]"), /is not a JSON object/],
		["a file that is a JSON string", file('"pkg"'), /is not a JSON object/],
		["a symlink", { type: "symlink" }, /is a symlink, not a file/],
		["a server error", Object.assign(new Error("boom"), { status: 500 }), /boom/]
	])("%s throws, never none", async (_what, answer, pattern) => {
		const { run, fetchMock } = read(answer);
		await expect(run()).rejects.toThrow(pattern);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("what the registry says", () => {
	it("404 is none, and says the package is not on the public registry", async () => {
		const { run } = read(manifest(), reply(404, {}));
		await expect(run()).resolves.toEqual({ ...NONE, note: NOTE });
	});

	it("a record with a version carrying provenance is attested", async () => {
		const versions = { "1.0.0": { dist: { attestations: { provenance: { predicateType: "x" } } } } };
		const { run } = read(manifest(), reply(200, { name: "@example/pkg", versions }));
		await expect(run()).resolves.toEqual({ provenance: true, packages: ["@example/pkg"] });
	});

	it("a record whose versions carry none is none, with no note", async () => {
		const { run } = read(manifest(), reply(200, { name: "@example/pkg", versions: { "1.0.0": { dist: {} } } }));
		const out = await run();
		expect(out).toEqual(NONE);
		expect(out).not.toHaveProperty("note");
	});

	it("an unpublished package (no versions, time.unpublished) is none", async () => {
		const { run } = read(manifest(), reply(200, { name: "@example/pkg", time: { unpublished: { time: "2026-01-01T00:00:00Z" } } }));
		await expect(run()).resolves.toEqual(NONE);
	});

	it.each([
		["a 200 with no versions and no unpublished time", reply(200, { name: "@example/pkg" }), /has no versions/],
		["a 200 for another package's name", reply(200, { name: "@example/other", versions: {} }), /is not that package's record/],
		["a 200 with no name", reply(200, { versions: {} }), /is not that package's record/],
		["a 200 whose versions is a list", reply(200, { name: "@example/pkg", versions: [] }), /has no versions/],
		["a 200 that is not an object", reply(200, "ok"), /is not that package's record/],
		["a 200 that is not JSON", { status: 200, ok: true, json: async () => Promise.reject(new SyntaxError("x")) }, /is not JSON/],
		["a 429", reply(429, { name: "@example/pkg", versions: {} }), /returned 429/],
		["a 500", reply(500, { name: "@example/pkg", versions: {} }), /returned 500/]
	])("%s throws", async (_what, registry, pattern) => {
		const { run } = read(manifest(), registry);
		await expect(run()).rejects.toThrow(pattern);
	});
});

describe("the note is shown next to the none", () => {
	const SNAPSHOT = {
		takenAt: iso(T0),
		format: 1,
		kinds: { labels: [] },
		issueState: {},
		settings: NO_SETTINGS,
		orgSecretAccess: { actions: [], dependabot: [], variables: [] }
	};

	it("a single delete reserve carries it as detail.npm.note", async () => {
		const h = harness({ chains: [chainFixture({ snapshot: SNAPSHOT })] });
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: false, packages: [], note: NOTE });
		const out = (await h.call({
			action: "reserve",
			kind: "delete",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1"
		})) as {
			detail: Record<string, unknown>;
		};
		expect(out.detail).toMatchObject({ npmProvenance: false, npm: { note: NOTE } });
	});

	it("a single delete reserve with no note has no detail.npm", async () => {
		const h = harness({ chains: [chainFixture({ snapshot: SNAPSHOT })] });
		const out = (await h.call({
			action: "reserve",
			kind: "delete",
			owner: "example-org",
			repo: "repo",
			session: "sess-1",
			scrubToken: "tok-1"
		})) as {
			detail: Record<string, unknown>;
		};
		expect(out.detail).not.toHaveProperty("npm");
	});

	it("a batch delete line shows it in brackets after `npm provenance: none`", async () => {
		const h = harness({ chains: [chainFixture({ snapshot: SNAPSHOT })] });
		(h.github.npmProvenance as ReturnType<typeof vi.fn>).mockResolvedValue({ provenance: false, packages: [], note: NOTE });
		const out = (await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		})) as { summary: string[] };
		expect(out.summary.join("\n")).toContain(`npm provenance: none [${NOTE}]`);
		// The note is stored nested, `npm: { note }`, on the items the result returns too: no other new key.
		const items = (out as unknown as { detail: { items: Array<Record<string, unknown>> } }).detail.items;
		expect(items[0]).toMatchObject({ npm: { note: NOTE } });
		expect(items[0]).not.toHaveProperty("npmNote");
	});

	it("a batch delete line with no note is unchanged", async () => {
		const h = harness({ chains: [chainFixture({ snapshot: SNAPSHOT })] });
		const out = (await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo" }]
		})) as { summary: string[] };
		const text = out.summary.join("\n");
		expect(text).toContain("npm provenance: none");
		expect(text).not.toContain("npm provenance: none [");
	});
});
