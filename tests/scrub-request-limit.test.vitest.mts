/**
 * Every request of the scrub's GitHub seam has its own limit (issue #395).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as seam from "../src/scrub/github.ts";

type Params = Record<string, unknown> & { request?: { signal?: AbortSignal } };
type Handler = (route: string, params: Params) => Promise<unknown>;

const gh = (request: Handler, timeoutMs = 20) => seam.scrubGithub(() => ({ request }) as never, "example-org/holding", { timeoutMs });

/** A request that ends only when its signal cuts it off, the way Octokit reports that. */
const unanswered: Handler = (_route, params) =>
	new Promise((_resolve, reject) => {
		const signal = params.request?.signal;
		if (!signal) return reject(new Error("sent without a limit"));
		signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { status: 500 })));
	});

/** A request that records what it was sent and fails at once. */
const recording = (sent: Params[]): Handler => {
	return async (_route, params) => {
		sent.push(params);
		throw new Error("stop here");
	};
};

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("a request that gets no answer", () => {
	it("says which read it was and to try again", async () => {
		await expect(gh(unanswered).identity("example-org/repo")).rejects.toThrow(
			/GET \/repos\/example-org\/repo got no answer within 20 ms — try again/
		);
	});

	it("says a write may have taken effect, and stays an error without an answer", async () => {
		await expect(gh(unanswered).repoDelete("example-org/repo")).rejects.toMatchObject({
			status: 500,
			message: expect.stringMatching(/DELETE \/repos\/example-org\/repo got no answer within 20 ms — it may still have taken effect/)
		});
	});

	it("names a GraphQL mutation", async () => {
		await expect(gh(unanswered).deleteIssue("I_1")).rejects.toThrow(/the GraphQL mutation got no answer within 20 ms — it may/);
	});

	it("names the npm registry", async () => {
		const manifest = { type: "file", content: Buffer.from('{"name":"pkg-a"}').toString("base64") };
		vi.stubGlobal(
			"fetch",
			vi.fn((_url: string, init: { signal?: AbortSignal }) => unanswered("", { request: init }))
		);
		await expect(gh(async () => ({ data: manifest, headers: {} })).npmProvenance("example-org/repo")).rejects.toThrow(
			/GET https:\/\/registry\.npmjs\.org\/pkg-a got no answer within 20 ms/
		);
	});
});

describe("each request's own limit", () => {
	it("is new for every page", async () => {
		const signals: unknown[] = [];
		await gh(async (_route, params) => {
			signals.push(params.request?.signal);
			return {
				data: [{ number: signals.length, pull_request: {} }, { number: 100 + signals.length }],
				headers: signals.length === 1 ? { link: '<https://api.github.com/x?page=2>; rel="next"' } : {}
			};
		}).holdingIssues();
		expect(signals).toHaveLength(2);
		expect(signals[1]).not.toBe(signals[0]);
	});

	it("is on the snapshot's requests", async () => {
		const sent: Params[] = [];
		await expect(gh(recording(sent)).readSnapshot("example-org/repo", 11)).rejects.toThrow("stop here");
		expect(sent[0]!.request?.signal).toBeInstanceOf(AbortSignal);
	});

	it.each([
		["repoDelete", (g: seam.ScrubGithub) => g.repoDelete("example-org/repo")],
		["createLabel", (g: seam.ScrubGithub) => g.createLabel("example-org/repo", { name: "a", color: "000000" })],
		["createMilestone", (g: seam.ScrubGithub) => g.createMilestone("example-org/repo", { title: "a" })],
		["createHoldingLabel", (g: seam.ScrubGithub) => g.createHoldingLabel({ name: "a", color: "000000" })],
		["createHoldingMilestone", (g: seam.ScrubGithub) => g.createHoldingMilestone({ title: "a" })],
		["authenticatedLogin", (g: seam.ScrubGithub) => g.authenticatedLogin()]
	])("is on %s, and not among its parameters", async (_name, call) => {
		const sent: Params[] = [];
		await expect(call(gh(recording(sent)))).rejects.toThrow("stop here");
		expect(sent[0]).not.toHaveProperty("signal");
		expect(sent[0]!.request?.signal).toBeInstanceOf(AbortSignal);
	});
});

describe("an operation as a whole", () => {
	it("is cut off too", async () => {
		const whole = new AbortController();
		vi.spyOn(AbortSignal, "timeout").mockReturnValue(whole.signal);
		const read = gh(unanswered, 60_000).identity("example-org/repo");
		whole.abort();
		await expect(read).rejects.toThrow(/was cut off after 60 minutes of this operation — try again/);
	});
});

describe("GH_BROKER_SCRUB_TIMEOUT_MS", () => {
	const parse = (value: string | undefined): unknown => {
		const read = (seam as Record<string, unknown>).parseScrubTimeout;
		expect(read).toBeTypeOf("function");
		return (read as (v: string | undefined) => number)(value);
	};

	it("is 10000 when unset and takes the largest timer", () => {
		expect(parse(undefined)).toBe(10_000);
		expect(parse("2147483647")).toBe(2_147_483_647);
	});

	it.each(["0", "-1", "", "ten", "1.5", "2147483648"])("refuses %j", (value) => {
		expect(() => parse(value)).toThrow(/GH_BROKER_SCRUB_TIMEOUT_MS is .* from 1 to 2147483647/);
	});
});
