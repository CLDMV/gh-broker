/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-token-end.test.vitest.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The end date of scrub's two tokens: what is said about it, and the command that renews them. */

import { Octokit } from "@octokit/core";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runCli, USAGE } from "../src/cli/cli.ts";
import { SeedStoredError } from "../src/cli/otp.ts";
import { mark } from "../src/lock.ts";
import { readDestructionSet } from "../src/core/verbs/scrub/destruction.ts";
import { issueHistories } from "../src/scrub/history.ts";
import { MarkerKeeper } from "../src/scrub/marker.ts";
import { packagesReader } from "../src/scrub/packages.ts";
import { pacificStamp } from "../src/scrub/reservations.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { staysUndone, waiveRefusal } from "../src/scrub/settle.ts";
import { createScrub } from "../src/scrub/setup.ts";
import { TokenEnds, tokenEnd, watchScrubClient } from "../src/scrub/token-end.ts";
import { emptyScrubState } from "../src/scrub/types.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";
import { chainFixture as openChain, harness, READ_SET, scrubFixture as openScrub } from "./helpers/scrub-advance-open-harness.mjs";
import { chainFixture } from "./scrub-batch-harness.mjs";

const ROOT = join(process.cwd(), "tmp", `scrub-token-end-tests-${process.pid}`);
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const HEADER = "github-authentication-token-expiration";
const NOW = Date.parse("2026-12-01T12:00:00Z");
const DAY = 86_400_000;
/** A moment as a person is told it: in Pacific time. */
const when = (ms: number): string => pacificStamp(new Date(ms).toISOString());
/** What is said of a refused token, wherever it is said. */
const refusedText = (token: "scrub" | "packages" = "scrub"): string =>
	`GitHub refused the ${token} token as expired or revoked (401); renew it with: "sudo gh-broker scrub renew${token === "packages" ? " packages" : ""}"`;
const unauthorized = (): Error => Object.assign(new Error("Bad credentials"), { status: 401, response: { status: 401 } });
/** The header's value for a moment, as GitHub writes it. */
const at = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19).replace("T", " ")} UTC`;
const ending = (ms: number, token: "scrub" | "packages" = "scrub"): TokenEnds => {
	const ends = new TokenEnds();
	ends.note(token, { [HEADER]: at(ms) }, true);
	return ends;
};

interface Answer {
	status?: number;
	body?: unknown;
	headers?: Record<string, string>;
}

/** A stand-in for GitHub's answers, by path, and the values it was asked with. */
function fake(answer: (path: string, value: string) => Answer | undefined = () => undefined) {
	const asked: Array<{ path: string; value: string }> = [];
	const fetch = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
		const url = new URL(String(input));
		const value = String(init?.headers?.authorization ?? "").replace(/^\S+\s+/, "");
		asked.push({ path: url.pathname, value });
		const usual: Answer =
			url.pathname === "/user"
				? { body: { login: "example-owner" } }
				: url.pathname.startsWith("/repos/")
					? { body: { id: 2, full_name: "example-org/scrub-holding", owner: { type: "Organization" } } }
					: url.pathname.includes("/memberships/")
						? { body: { role: "admin", state: "active" } }
						: { body: [] };
		const { status = 200, body = {}, headers = {} } = answer(url.pathname, value) ?? usual;
		return new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json", "x-oauth-scopes": "write:packages", ...headers }
		});
	}) as typeof globalThis.fetch;
	return { fetch, asked };
}

describe("the end date GitHub names", () => {
	it.each([
		["2027-03-28 12:00:00 UTC", "2027-03-28T12:00:00Z"],
		["2027-03-28 12:00:00 -0800", "2027-03-28T20:00:00Z"],
		["2027-03-28 12:00:00 +0530", "2027-03-28T06:30:00Z"]
	])("is read from %s", (value, expected) => {
		expect(tokenEnd({ [HEADER]: value })).toBe(Date.parse(expected));
	});

	it.each(["soon", "2027-13-28 12:00:00 UTC", "2027-03-28", ""])("is no date as %j", (value) => {
		expect(tokenEnd({ [HEADER]: value })).toBeUndefined();
	});

	it("is absent where no header says one", () => {
		expect(tokenEnd({})).toBeUndefined();
		expect(tokenEnd(undefined)).toBeUndefined();
	});
});

describe("what is said about it", () => {
	it("is nothing at 15 days", () => {
		const ends = ending(NOW + 15 * DAY);
		expect(ends.report(NOW)).toStrictEqual([]);
		expect(ends.lines(NOW, 900)).toStrictEqual([]);
	});

	it("names the end and the command from 14 days on", () => {
		const ends = ending(NOW + 14 * DAY);
		expect(ends.report(NOW)).toStrictEqual([{ token: "scrub", ends: new Date(NOW + 14 * DAY).toISOString() }]);
		expect(ends.lines(NOW, 900)).toStrictEqual([
			`The scrub token ends ${when(NOW + 14 * DAY)}. Renew it with: "sudo gh-broker scrub renew"`
		]);
		expect(ends.lines(NOW, 900)[0]).toMatch(/ends Dec 15, 2026, 4:00:00\sAM PST\./);
	});

	it("says that the token ends before the session asked for does", () => {
		expect(ending(NOW + 600_000, "packages").lines(NOW, 900)).toStrictEqual([
			`The packages token ends ${when(NOW + 600_000)}, before this session does. Renew it first: "sudo gh-broker scrub renew packages"`
		]);
	});

	it("says that a token has ended", () => {
		expect(ending(NOW - DAY).lines(NOW, 900)).toStrictEqual([
			`The scrub token ended ${when(NOW - DAY)}. Renew it with: "sudo gh-broker scrub renew"`
		]);
	});

	it("is taken back by an answer that names no end, not by a refusal", () => {
		const ends = ending(NOW + DAY);
		ends.note("scrub", {}, false);
		expect(ends.report(NOW)).toHaveLength(1);
		ends.note("scrub", {}, true);
		expect(ends.report(NOW)).toStrictEqual([]);
	});
});

describe("the clients of the two tokens", () => {
	const client = (gh: ReturnType<typeof fake>, ends: TokenEnds): Octokit =>
		watchScrubClient(new Octokit({ auth: "old-stand-in", request: { fetch: gh.fetch }, log: { ...console, warn: () => {} } }), ends);

	it("notes the end an answer of the scrub token names", async () => {
		const ends = new TokenEnds();
		await client(
			fake(() => ({ body: {}, headers: { [HEADER]: at(NOW + DAY) } })),
			ends
		).request("GET /user");
		expect(ends.report(NOW)).toStrictEqual([{ token: "scrub", ends: new Date(NOW + DAY).toISOString() }]);
	});

	it("says how to renew a refused scrub token, and leaves other refusals as they are", async () => {
		const refused = (status: number) =>
			client(
				fake(() => ({ status, body: { message: "No" } })),
				new TokenEnds()
			).request("GET /user");
		await expect(refused(401)).rejects.toThrow(refusedText());
		await expect(refused(403)).rejects.toThrow(/^(?!.*renew).*$/s);
	});

	const reader = (gh: ReturnType<typeof fake>, seen?: (headers: unknown, answered: boolean) => void) =>
		packagesReader({
			credential: () => ({ token: "packages-stand-in" }),
			scrubOctokit: () => new Octokit({ auth: "old-stand-in", request: { fetch: gh.fetch }, log: { ...console, warn: () => {} } }),
			timeoutMs: 1000,
			fetch: gh.fetch,
			...(seen ? { seen } : {})
		})({ owner: "example-org", ownerType: "Organization", repoId: 2, names: [] });

	it("notes the end the answers of the packages token name", async () => {
		const ends = new TokenEnds();
		const headers = { [HEADER]: at(NOW + DAY) };
		const gh = fake((path) => ({
			body: path === "/user" ? { login: "example-owner" } : path.includes("/memberships/") ? { role: "admin", state: "active" } : [],
			// The membership is asked with the scrub token, whose end is not this one.
			headers: path.includes("/memberships/") ? {} : headers
		}));
		await reader(gh, (seen, answered) => ends.note("packages", seen, answered));
		expect(ends.report(NOW)).toStrictEqual([{ token: "packages", ends: new Date(NOW + DAY).toISOString() }]);
	});

	it.each([
		["/user", "packages"],
		["/memberships/", "scrub"]
	] as const)("names the command for the token refused at %s", async (part, token) => {
		const gh = fake((path) => (path.includes(part) ? { status: 401 } : undefined));
		expect(await reader(gh)).toStrictEqual({
			known: false,
			why: `found that ${refusedText(token)}`
		});
	});
});

describe("the start with a token GitHub refuses", () => {
	const wired = async (status: number) => {
		const config: any = {
			otp: { seed: "cred:otp-seed", statePath: join(mkdtempSync(join(ROOT, "start-")), "otp-state.json") },
			scrub: {
				agents: ["repo"],
				credential: "cred:scrub-pat",
				otpSeed: "cred:scrub-seed",
				holdingRepo: "example-org/scrub-holding",
				protectedRepos: []
			}
		};
		const secrets = { has: (ref: string) => ref !== "cred:otp-seed", resolve: () => "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" };
		const tokenEnds = new TokenEnds();
		const gh = fake(() => ({ status, body: { message: "No" } }));
		const client = watchScrubClient(
			new Octokit({ auth: "old-stand-in", request: { fetch: gh.fetch }, log: { ...console, warn: () => {} } }),
			tokenEnds
		);
		const wiring = await createScrub(
			config,
			secrets,
			async () => {
				await client.request("GET /user");
				return 1;
			},
			{ resolveLogin: async () => "example-owner", tokenEnds }
		);
		await wiring.settleIds();
		return wiring.problem();
	};

	it("starts, with scrub unavailable, and says how to renew", async () => {
		const problem = await wired(401);
		expect(problem).toContain("could not be resolved to repo ids");
		expect(problem?.endsWith(` ${refusedText()}`)).toBe(true);
	});

	it("says nothing about a token for another failure", async () => {
		expect(await wired(500)).not.toMatch(/renew/);
	});
});

/** A service harness with one unfinished chain, at example-org/repo. */
const chained = (): ReturnType<typeof harness> => {
	const h = harness();
	const chain = openChain({ restoreFailures: {}, waivedItems: {} });
	h.seed({ ...emptyScrubState(), scrubs: { "scrub-1": openScrub({ chains: [chain] }) } } as never);
	return h;
};

describe("the service", () => {
	const serviceWith = (ends: TokenEnds) => {
		const h = harness();
		const service = new ScrubService(
			h.store,
			() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
			() => undefined,
			{
				gate: h.gate,
				github: h.github,
				now: () => h.clock.t,
				sleep: h.sleep,
				tokenEnds: ends
			}
		);
		// A first opening is refused unless the read says what would stop its delete.
		h.github.destructionSet = vi.fn(async () => READ_SET({ stops: { archived: false, format: "sha1", immutable: [] } })) as never;
		const call = async (args: Record<string, unknown>): Promise<any> => (await service.handle(args, h.caller)).result;
		return { ...h, call };
	};
	const T0 = Date.parse("2026-12-01T12:00:00Z");

	it("names a token that ends soon in session_status", async () => {
		const h = serviceWith(ending(T0 + DAY));
		expect((await h.call({ action: "session_status" })).tokens).toStrictEqual([{ token: "scrub", ends: new Date(T0 + DAY).toISOString() }]);
	});

	it("has no such field otherwise", async () => {
		const h = serviceWith(ending(T0 + 15 * DAY));
		expect(await h.call({ action: "session_status" })).not.toHaveProperty("tokens");
	});

	it("says it under the approval of an opening", async () => {
		const h = serviceWith(ending(T0 + 6 * DAY + 3_600_000));
		const { summary } = await h.call(h.reserveArgs());
		expect(summary.at(-1)).toBe(`The scrub token ends ${when(T0 + 6 * DAY + 3_600_000)}. Renew it with: "sudo gh-broker scrub renew"`);
	});

	it("says it under the approval of a batch opening", async () => {
		const h = serviceWith(ending(T0 + 600_000));
		const { summary } = await h.call({
			action: "reserve",
			kind: "batch",
			step: "open",
			scrubId: "scrub-1",
			session: "sess-1",
			scrubToken: "tok-1",
			items: [{ owner: "example-org", repo: "repo", budgets: { transfersOut: 10 } }]
		});
		expect(summary.at(-1)).toMatch(/before these sessions do\./);
	});

	it.each([
		[
			"the sub-issue id lookup",
			"sub_issue_write",
			{ owner: "other-org", repo: "other", sub_issue_id: 7 },
			"listIssueDatabaseIds",
			"the sub-issue id lookup failed"
		],
		["the node id lookup", "minimize_comment", { commentId: "node-1" }, "repoNameOfNode", "the node id lookup failed"]
	] as const)("says of a 401 at %s which token and command", async (_what, tool, args, method, said) => {
		const h = chained();
		(h.github as any)[method] = vi.fn(async () => {
			throw unauthorized();
		});
		const service = new ScrubService(
			h.store,
			() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
			() => undefined,
			{ gate: h.gate, github: h.github, now: () => h.clock.t, sleep: h.sleep, holdingRepo: "example-org/scrub-holding" }
		);
		const refusal = await service.guardWrite(tool, args);
		expect(refusal).toContain(said);
		expect(refusal).toContain(refusedText());
	});
});

describe("a refusal worded from a status", () => {
	it("is in what stops a read of the issues' histories", async () => {
		const request = async (): Promise<never> => {
			throw unauthorized();
		};
		const { issues } = await issueHistories({ request } as never, ["I1"], () => undefined);
		expect(issues.get("I1")).toStrictEqual({ is: "try again", why: refusedText(), smallest: false });
	});

	it("is in why the lock marker is behind", async () => {
		const gh = {
			holdingMarker: async () => {
				throw unauthorized();
			}
		};
		const keeper = new MarkerKeeper({
			store: { read: () => ({ ok: true, state: emptyScrubState() }) } as never,
			github: () => gh as never,
			pacer: { acquire: async () => {} },
			now: () => NOW,
			holding: () => "example-org/scrub-holding"
		});
		await keeper.sync({ wait: true });
		expect(keeper.status()).toMatchObject({ state: "behind", why: expect.stringContaining(`${refusedText()}; next try in`) });
	});

	it("is in why the object format could not be read", async () => {
		const octokit = {
			request: async (route: string) => {
				if (route.endsWith("/hash-algorithm")) throw unauthorized();
				const data =
					route === "GET /repos/{owner}/{repo}"
						? { archived: false, private: true, owner: { type: "Organization" } }
						: route === "POST /graphql"
							? {
									data: {
										repository: { pullRequests: { totalCount: 0 }, discussions: { totalCount: 0 }, packages: { totalCount: 0, nodes: [] } }
									}
								}
							: route.includes("secrets") || route.includes("environments") || route.includes("artifacts")
								? { total_count: 0, secrets: [], environments: [] }
								: [];
				return { data, status: 200, headers: {}, url: "" };
			}
		};
		const set = await readDestructionSet(octokit as never, "example-org", "repo", 1);
		expect(JSON.stringify(set)).toContain(JSON.stringify(`could not be read (${refusedText()})`).slice(1, -1));
	});

	const chainWith = (kind: string, item: string, status: number) =>
		chainFixture({ restoreKinds: {}, restoreFailures: { [kind]: [{ item, status }] }, waivedItems: {} }) as never;

	it("says, under a waive that is root's, that the token was refused when it failed", () => {
		const why = waiveRefusal(chainWith("labels", "bug", 401), "labels", "bug", "agent");
		expect(why).toContain("needs ROOT to waive");
		expect(why?.endsWith(`. When it failed, ${refusedText()}`)).toBe(true);
		expect(waiveRefusal(chainWith("labels", "bug", 403), "labels", "bug", "agent")).not.toMatch(/renew/);
	});

	it("names no command under what a waive leaves undone: the item is waived", () => {
		expect(staysUndone(chainWith("actions", "actions", 401), "actions", "actions")).not.toMatch(/renew/);
	});

	it("is in the line of a restore that has just failed", () => {
		const h = chained();
		const service = new ScrubService(
			h.store,
			() => undefined,
			() => undefined,
			{ gate: h.gate, github: h.github, now: () => h.clock.t, sleep: h.sleep }
		);
		const read = h.store.read();
		if (!read.ok) throw new Error("the seeded state can't be read");
		const scrub = read.state.scrubs["scrub-1"]!;
		const lines: string[] = [];
		(service as any).recordRestoreResult(
			read.state,
			{ scrub, chain: scrub.chains[0] },
			{},
			{ labels: [{ item: "bug", status: 401 }] },
			(line: string) => lines.push(line)
		);
		expect(lines).toStrictEqual([
			`the restore of labels "bug" failed with 401 — renew the token and run settings_restore again. When it failed, ${refusedText()}`
		]);
	});
});

describe("sudo gh-broker scrub renew", () => {
	const VALUE = "new-stand-in";
	/** A 401 of the value just pasted, which no command puts right. */
	const REFUSED_NEW = "GitHub doesn't accept this token (401); it may be cut off, or the old one";

	function renewing(
		over: {
			answer?: Parameters<typeof fake>[0];
			pasted?: Array<string | Error>;
			deps?: Record<string, unknown>;
			scrub?: Record<string, unknown> | null;
			/** The login config.ghcr names for the shared credential. */
			username?: string;
			/** The answers at the question before storing, in order; after the last one it is stopped. */
			confirm?: Array<string | Error>;
		} = {}
	) {
		const dir = mkdtempSync(join(ROOT, "renew-"));
		const running = join(dir, "running");
		mkdirSync(running);
		const config = {
			listen: "agents:/run/gh-broker/agents",
			otp: { seed: "cred:otp-seed", statePath: join(dir, "otp-state.json") },
			...(over.scrub === null ? {} : { scrub: over.scrub ?? { credential: "cred:scrub-pat", holdingRepo: "example-org/scrub-holding" } }),
			ghcr: { owners: { "example-org": { username: over.username ?? "Example-Owner", credential: "cred:ghcr-token" } } }
		};
		const gh = fake(over.answer);
		const pasted = [...(over.pasted ?? [VALUE])];
		const questions: string[] = [];
		/** What had been shown when the question before storing was asked. */
		let asked: string[] = [];
		const confirms = [...(over.confirm ?? ["yes"])];
		const { d, out, err } = makeDeps({
			readConfig: () => config,
			interactive: () => true,
			promptHidden: vi.fn(async (question: string) => {
				questions.push(question);
				if (question.startsWith("Type yes")) {
					asked = [...out];
					const answer = confirms.shift() ?? new Error("aborted");
					if (answer instanceof Error) throw answer;
					return answer;
				}
				if (question.startsWith("Press Enter")) return "";
				const next = pasted.shift() ?? "";
				if (next instanceof Error) throw next;
				return next;
			}),
			githubFetch: gh.fetch,
			scrubClients: async () => () =>
				new Octokit({ auth: "old-stand-in", request: { fetch: gh.fetch }, log: { ...console, warn: () => {} } }),
			...over.deps
		});
		const run = (...args: string[]) => runCli(["scrub", "renew", ...args], d);
		/** Everything the command showed. */
		const shown = () => [...out, ...err, ...questions].join("\n");
		return { d, out, err, gh, run, shown, running, config, seenBeforeStore: () => asked };
	}

	it("is in the usage", () => {
		expect(USAGE).toMatch(/^\s+scrub renew \[packages\]/m);
	});

	it("says what will happen first, then stores a good token and restarts", async () => {
		// GitHub names the end on every answer to the token, and the last one read counts.
		const headers = { [HEADER]: "2027-03-28 12:00:00 UTC" };
		const h = renewing({
			answer: (path) =>
				path === "/user"
					? { body: { login: "example-owner" }, headers }
					: { body: { id: 2, full_name: "example-org/scrub-holding" }, headers }
		});
		expect(await h.run()).toBe(0);
		const text = h.shown();
		expect(h.out.indexOf("  - The service is restarted afterwards, which ends open approvals and grants.")).toBeLessThan(
			h.out.findIndex((l) => l.startsWith("Open https://github.com/settings/personal-access-tokens "))
		);
		expect(text).toMatch(/GitHub ends the old token the moment the new one is made/);
		expect(h.out).toContain(`It ends ${when(Date.parse("2027-03-28T12:00:00Z"))}.`);
		expect(h.d.storeSeed).toHaveBeenCalledWith(h.config, "scrub-pat", VALUE);
		expect(h.d.restart).toHaveBeenCalledOnce();
		expect(h.gh.asked.map((a) => a.path)).toStrictEqual(["/user", "/repos/example-org/scrub-holding"]);
		expect(text).not.toContain(VALUE);
		expect(text).not.toContain("ghcr_push");
	});

	it("renews the packages token under the name the broker reads it by", async () => {
		const h = renewing();
		expect(await h.run("packages")).toBe(0);
		expect(h.d.storeSeed).toHaveBeenCalledWith(h.config, "ghcr-token", VALUE);
		expect(h.out).toContain("  - Image uploads (ghcr_push) use this same token.");
		expect(h.out.join("\n")).toContain("https://github.com/settings/tokens ");
		expect(h.out).toContain("GitHub gave no end date the broker can read.");
		expect(h.gh.asked.map((a) => a.path)).toStrictEqual([
			"/repos/example-org/scrub-holding",
			"/orgs/example-org/memberships/Example-Owner",
			"/user",
			"/orgs/example-org/memberships/example-owner"
		]);
	});

	it("renews scrub's own packages token where one is configured", async () => {
		const scrub = { credential: "cred:scrub-pat", holdingRepo: "example-org/scrub-holding", packages: { credential: "cred:pkg" } };
		const h = renewing({ scrub });
		expect(await h.run("packages")).toBe(0);
		expect(h.d.storeSeed).toHaveBeenCalledWith(h.config, "pkg", VALUE);
		expect(h.shown()).not.toContain("ghcr_push");
	});

	it("stores a token whose end it can't read, and says so", async () => {
		const h = renewing({
			answer: (path) => (path === "/user" ? { body: { login: "example-owner" }, headers: { [HEADER]: "soon" } } : undefined)
		});
		expect(await h.run()).toBe(0);
		expect(h.out).toContain("GitHub gave no end date the broker can read.");
	});

	const nothingStored = (h: ReturnType<typeof renewing>) => {
		expect(h.d.storeSeed).not.toHaveBeenCalled();
		expect(h.d.restart).not.toHaveBeenCalled();
		expect(h.shown()).not.toContain(VALUE);
	};

	it.each([
		["a 401", (path: string) => (path === "/user" ? { status: 401, body: { message: VALUE } } : undefined), REFUSED_NEW],
		[
			"no holding repo",
			(path: string) => (path.startsWith("/repos/") ? { status: 404 } : undefined),
			"it can't see the holding repo example-org/scrub-holding"
		],
		["no login", (path: string) => (path === "/user" ? { body: {} } : undefined), "GitHub named no account for it"],
		[
			"no answer",
			(path: string) => {
				if (path === "/user") throw new Error(VALUE);
				return undefined;
			},
			"GitHub didn't answer"
		]
	])("asks again after %s, three times, then ends", async (_what, answer, why) => {
		const h = renewing({ answer, pasted: [VALUE, VALUE, VALUE, VALUE] });
		expect(await h.run()).toBe(1);
		expect(h.out.filter((l) => l === `That value didn't work: ${why}. Nothing was stored.`)).toHaveLength(2);
		expect(h.err.join("\n")).toContain(`that value didn't work: ${why}. Nothing was stored.`);
		expect(h.err.join("\n")).toContain('run "sudo gh-broker scrub renew" again and paste the value once more');
		expect(h.d.promptHidden).toHaveBeenCalledTimes(4);
		nothingStored(h);
	});

	it.each([
		["no packages scope", { headers: { "x-oauth-scopes": "repo" }, body: { login: "example-owner" } }, "no read:packages"],
		["a 401", { status: 401 }, REFUSED_NEW]
	])("stores no packages token after %s", async (_what, answer, why) => {
		const h = renewing({ answer: (path) => (path === "/user" ? answer : undefined), pasted: [VALUE, VALUE, VALUE] });
		expect(await h.run("packages")).toBe(1);
		expect(h.shown()).toContain(why);
		expect(h.err.join("\n")).toContain('run "sudo gh-broker scrub renew packages" again');
		nothingStored(h);
	});

	it("sends no fine-grained token for packages", async () => {
		const h = renewing({ pasted: ["github_pat_stand-in", VALUE] });
		expect(await h.run("packages")).toBe(0);
		expect(h.shown()).toMatch(/fine-grained token/);
		expect(h.gh.asked.filter((a) => a.path === "/user").map((a) => a.value)).toStrictEqual([VALUE]);
	});

	it.each([
		["scrub", [], "It can see the holding repo example-org/scrub-holding."],
		["packages", ["packages"], "It has a packages scope and is an owner of example-org."]
	])("shows whose the %s token is and what was seen, and waits before it stores", async (_token, args, seen) => {
		const h = renewing();
		expect(await h.run(...args)).toBe(0);
		expect(h.seenBeforeStore()).toContain("It belongs to example-owner.");
		expect(h.seenBeforeStore()).toContain(seen);
		expect(h.seenBeforeStore()).toContain("GitHub gave no end date the broker can read.");
		expect(h.seenBeforeStore()).toContain("Write permissions weren't tested.");
		expect(h.seenBeforeStore()).toContain("Checking it with GitHub.");
		expect(h.d.storeSeed).toHaveBeenCalledOnce();
	});

	it.each<[string, Array<string | Error>]>([
		["the token again", [VALUE]],
		["another word", ["y"]],
		["Ctrl+C", [new Error("aborted")]],
		// A paste that ends in a newline answers the next question before anything was read.
		["a paste's newline and one more Enter", ["", "", new Error("aborted")]]
	])("stores nothing after %s at the question before storing", async (_what, confirm) => {
		const h = renewing({ confirm });
		expect(await h.run()).toBe(1);
		expect(h.err.join("\n")).toMatch(/stopped.*Nothing was stored\. If you regenerated/);
		nothingStored(h);
	});

	it("asks again after an empty answer, and stores after yes", async () => {
		const h = renewing({ confirm: ["", "yes"] });
		expect(await h.run()).toBe(0);
		expect(h.d.promptHidden).toHaveBeenCalledTimes(4);
		expect(h.d.storeSeed).toHaveBeenCalledOnce();
	});

	it("stores no packages token of another login than config.ghcr names for it", async () => {
		const h = renewing({
			answer: (path) => (path === "/user" ? { body: { login: "someone-else" } } : undefined),
			pasted: [VALUE, VALUE, VALUE]
		});
		expect(await h.run("packages")).toBe(1);
		expect(h.shown()).toContain("it belongs to someone-else, and config.ghcr names Example-Owner for this credential");
		nothingStored(h);
	});

	const OWN = { credential: "cred:scrub-pat", holdingRepo: "example-org/scrub-holding", packages: { credential: "cred:pkg" } };
	const NOT_YET = "Nothing was changed; don't regenerate the packages token yet.";

	it("stores no packages token of its own of an account that isn't an owner", async () => {
		const h = renewing({
			scrub: OWN,
			answer: (path) => (path.includes("/memberships/") ? { body: { role: "member", state: "active" } } : undefined),
			pasted: [VALUE, VALUE, VALUE]
		});
		expect(await h.run("packages")).toBe(1);
		expect(h.shown()).toContain("belongs to an account that isn't an active owner of example-org");
		nothingStored(h);
	});

	/** Refused before the person is told anything: no new paste could put it right. */
	const refusedFirst = async (h: ReturnType<typeof renewing>, why: string) => {
		expect(await h.run("packages")).toBe(1);
		expect(h.err.join("\n")).toContain(why);
		expect(h.err.join("\n")).toContain(NOT_YET);
		expect(h.d.promptHidden).not.toHaveBeenCalled();
		nothingStored(h);
	};

	const member = (path: string) => (path.includes("/memberships/") ? { body: { role: "member", state: "active" } } : undefined);
	const forbidden = (path: string) => (path.includes("/memberships/") ? { status: 403 } : undefined);

	it.each<[string, Parameters<typeof renewing>[0], string]>([
		["config.ghcr names an account that isn't an owner", { answer: member }, "names Example-Owner for the packages credential"],
		["scrub's token can't ask who owns it, shared", { answer: forbidden }, "got status 403 asking with the scrub credential"],
		["scrub's token can't ask who owns it, its own", { scrub: OWN, answer: forbidden }, "can't ask who owns example-org"],
		[
			"the scrub token can't see the holding repo",
			{ answer: (path) => (path.startsWith("/repos/") ? { status: 404 } : undefined) },
			"the scrub token can't see the holding repo example-org/scrub-holding"
		],
		[
			"the stored scrub credential can't be read",
			{
				deps: {
					scrubClients: async () => {
						throw new Error("could not be decrypted");
					}
				}
			},
			"could not be decrypted"
		]
	])("refuses a packages renew before it asks anything when %s", async (_what, over, why) => {
		await refusedFirst(renewing(over), why);
	});

	it("refuses a packages renew when config.ghcr names two logins for the one credential", async () => {
		const h = renewing();
		(h.config.ghcr.owners as Record<string, unknown>)["other-org"] = { username: "someone-else", credential: "cred:ghcr-token" };
		await refusedFirst(h, "config.ghcr names two logins, Example-Owner and someone-else");
	});

	it("says to run the packages renew again when scrub's token is dead too", async () => {
		const h = renewing({ answer: () => ({ status: 401 }) });
		await refusedFirst(h, refusedText());
		expect(h.err.join("\n")).toContain(`${NOT_YET} Then run "sudo gh-broker scrub renew packages" again.`);
	});

	/** The holding repo under a personal account, and the login GitHub names for the new token. */
	const personal = (login: string) => (path: string) =>
		path.startsWith("/repos/")
			? { body: { id: 2, full_name: "example-org/scrub-holding", owner: { type: "User" } } }
			: path === "/user"
				? { body: { login } }
				: undefined;

	it("renews a personal account's shared packages token when its login is the account", async () => {
		const h = renewing({ username: "Example-Org", answer: personal("example-org") });
		expect(await h.run("packages")).toBe(0);
		expect(h.d.storeSeed).toHaveBeenCalledWith(h.config, "ghcr-token", VALUE);
		expect(h.gh.asked.map((a) => a.path)).toStrictEqual(["/repos/example-org/scrub-holding", "/user"]);
	});

	it("refuses a personal account's shared packages token of another login before it asks anything", async () => {
		const h = renewing({ username: "someone-else", answer: personal("someone-else") });
		await refusedFirst(h, "belongs to another account than example-org");
	});

	it("renews a personal account's own packages token without asking who owns it", async () => {
		const h = renewing({ scrub: OWN, answer: personal("example-org") });
		expect(await h.run("packages")).toBe(0);
		expect(h.d.storeSeed).toHaveBeenCalledWith(h.config, "pkg", VALUE);
		expect(h.gh.asked.map((a) => a.path)).toStrictEqual(["/repos/example-org/scrub-holding", "/user"]);
	});

	it("names scrub's command for scrub's 401 in the owner check of the new token", async () => {
		let asked = 0;
		const h = renewing({
			answer: (path) => (path.includes("/memberships/") && ++asked > 1 ? { status: 401 } : undefined),
			pasted: [VALUE, VALUE, VALUE]
		});
		expect(await h.run("packages")).toBe(1);
		expect(h.shown()).toContain(`the check found that ${refusedText()}`);
		expect(h.shown()).not.toContain("cut off");
		nothingStored(h);
	});

	it("reads its time limit before it asks anything", async () => {
		vi.stubEnv("GH_BROKER_SCRUB_TIMEOUT_MS", "soon");
		const h = renewing();
		expect(await h.run()).toBe(1);
		expect(h.err.join("\n")).toContain('GH_BROKER_SCRUB_TIMEOUT_MS is "soon"');
		expect(h.d.promptHidden).not.toHaveBeenCalled();
		nothingStored(h);
	});

	it("takes the right value after a wrong paste", async () => {
		const h = renewing({ pasted: ["", VALUE] });
		expect(await h.run()).toBe(0);
		expect(h.out).toContain("That value didn't work: nothing was pasted. Nothing was stored.");
		expect(h.d.storeSeed).toHaveBeenCalledOnce();
	});

	it("says the stored token is dead when the paste is stopped", async () => {
		const h = renewing({ pasted: [new Error("aborted")] });
		expect(await h.run()).toBe(1);
		expect(h.err.join("\n")).toMatch(/stopped \(aborted\)\. Nothing was stored\. If you regenerated, GitHub has ended the stored token/);
		nothingStored(h);
	});

	it("changes nothing when stopped at the first question", async () => {
		const h = renewing({ deps: { promptHidden: async () => Promise.reject(new Error("aborted")) } });
		expect(await h.run()).toBe(1);
		expect(h.out.join("\n")).not.toContain("Open https://");
		nothingStored(h);
	});

	it.each([
		["an extra argument", [VALUE], {}, /usage: sudo gh-broker scrub renew \[packages\]/],
		["two arguments", ["packages", VALUE], {}, /usage: sudo gh-broker scrub renew \[packages\]/],
		["no terminal", [], { deps: { interactive: () => false } }, /needs a terminal/],
		["no scrub in the config", [], { scrub: null }, /scrub isn't configured/]
	])("is refused before it asks anything: %s", async (_what, args, over, text) => {
		const h = renewing(over);
		expect(await h.run(...args)).toBe(1);
		expect(h.err.join("\n")).toMatch(text);
		expect(h.d.promptHidden).not.toHaveBeenCalled();
		nothingStored(h);
	});

	it("is refused when there is no packages token", async () => {
		const h = renewing({ scrub: { credential: "cred:scrub-pat", holdingRepo: "other-org/scrub-holding" } });
		expect(await h.run("packages")).toBe(1);
		expect(h.err.join("\n")).toMatch(/there is no packages token to renew/);
		expect(h.d.promptHidden).not.toHaveBeenCalled();
	});

	it("is refused during a call, before the person is told anything to do", async () => {
		const h = renewing();
		const release = mark(h.running, "one");
		expect(await h.run()).toBe(1);
		release();
		expect(h.err.join("\n")).toMatch(/a call of the broker is running.*Nothing was changed/);
		expect(h.d.promptHidden).not.toHaveBeenCalled();
		nothingStored(h);
	});

	it("stores, and leaves the restart, when a call began meanwhile", async () => {
		let release = (): void => {};
		const h = renewing({
			deps: {
				storeSeed: vi.fn(() => {
					release = mark(h.running, "one");
				})
			}
		});
		expect(await h.run()).toBe(1);
		release();
		expect(h.d.restart).not.toHaveBeenCalled();
		expect(h.out.at(-1)).toMatch(/wasn't restarted: a call of the broker is running.*run: "sudo systemctl restart gh-broker"$/);
	});

	it.each([
		["the store", /storing the new token failed \(disk full\); nothing was restarted/],
		["the drop-in", /the new token is stored, but a later step failed \(disk full\)/]
	])("says what a failure of %s leaves", async (what, text) => {
		const failure = new Error("disk full");
		const h = renewing({
			deps: {
				storeSeed: () => {
					throw what === "the drop-in" ? new SeedStoredError(failure) : failure;
				}
			}
		});
		expect(await h.run()).toBe(1);
		expect(h.err.join("\n")).toMatch(text);
		expect(h.d.restart).not.toHaveBeenCalled();
		expect(h.shown()).not.toContain(VALUE);
	});

	it("says that the token is stored when the restart fails", async () => {
		const h = renewing({
			deps: {
				restart: () => {
					throw new Error("unit failed");
				}
			}
		});
		expect(await h.run()).toBe(1);
		expect(h.err.join("\n")).toMatch(
			/the new token is stored, but the restart failed \(unit failed\)\. Run: "sudo systemctl restart gh-broker"/
		);
	});
});
