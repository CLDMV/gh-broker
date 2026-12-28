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
import { packagesReader } from "../src/scrub/packages.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { createScrub } from "../src/scrub/setup.ts";
import { TokenEnds, tokenEnd, watchScrubClient } from "../src/scrub/token-end.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";
import { harness } from "./helpers/scrub-advance-open-harness.mjs";

const ROOT = join(process.cwd(), "tmp", `scrub-token-end-tests-${process.pid}`);
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const HEADER = "github-authentication-token-expiration";
const NOW = Date.parse("2026-12-01T12:00:00Z");
const DAY = 86_400_000;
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
					? { body: { id: 2, full_name: "example-org/scrub-holding" } }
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

	it.each(["soon", "2027-13-28 12:00:00 UTC", "2027-03-28", ""])("is unreadable, not absent, as %j", (value) => {
		expect(tokenEnd({ [HEADER]: value })).toBe("unreadable");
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

	it.each([
		[14 * DAY, "in 14 days"],
		[DAY + 60_000, "in 1 day"],
		[3_600_000, "in less than a day"]
	])("names the end, the time left and the command (%i ms)", (left, words) => {
		const ends = ending(NOW + left);
		expect(ends.report(NOW)).toStrictEqual([{ token: "scrub", ends: new Date(NOW + left).toISOString() }]);
		expect(ends.lines(NOW, 900)).toStrictEqual([
			`The scrub token ends ${new Date(NOW + left).toISOString().slice(0, 16).replace("T", " ")} UTC, ${words}. Renew it with: sudo gh-broker scrub renew`
		]);
	});

	it("says that the token ends before the session asked for does", () => {
		expect(ending(NOW + 600_000, "packages").lines(NOW, 900)).toStrictEqual([
			"The packages token ends 2026-12-01 12:10 UTC, before this session does. Renew it first: sudo gh-broker scrub renew packages"
		]);
	});

	it("says that a token has ended", () => {
		expect(ending(NOW - DAY).lines(NOW, 900)).toStrictEqual([
			"The scrub token ended 2026-11-30 12:00 UTC. Renew it with: sudo gh-broker scrub renew"
		]);
	});

	it("says a date it can't read", () => {
		const ends = new TokenEnds();
		ends.note("scrub", { [HEADER]: "soon" }, true);
		expect(ends.report(NOW)).toStrictEqual([{ token: "scrub", unreadable: true }]);
		expect(ends.lines(NOW, 900)).toStrictEqual(["GitHub named an end date for the scrub token that the broker can't read."]);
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
		await expect(refused(401)).rejects.toThrow("GitHub refused the scrub token (401); renew it with: sudo gh-broker scrub renew");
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
		["/user", "packages", "sudo gh-broker scrub renew packages"],
		["/memberships/", "scrub", "sudo gh-broker scrub renew"]
	])("names the command for the token refused at %s", async (part, token, command) => {
		const gh = fake((path) => (path.includes(part) ? { status: 401 } : undefined));
		expect(await reader(gh)).toStrictEqual({
			known: false,
			why: `found that the ${token} credential is expired or revoked (401); renew it with: ${command}`
		});
	});
});

describe("the start with a token GitHub refuses", () => {
	const wired = async (failure: unknown) => {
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
		const wiring = await createScrub(
			config,
			secrets,
			async () => {
				throw failure;
			},
			{ resolveLogin: async () => "example-owner" }
		);
		await wiring.settleIds();
		return wiring.problem();
	};

	it("starts, with scrub unavailable, and says how to renew", async () => {
		expect(await wired(Object.assign(new Error("Bad credentials"), { status: 401 }))).toMatch(
			/could not be resolved to repo ids.*GitHub refused the scrub token \(401\); renew it with: sudo gh-broker scrub renew$/
		);
	});

	it("says nothing about a token for another failure", async () => {
		expect(await wired(new Error("network down"))).not.toMatch(/renew/);
	});
});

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
		expect(summary.at(-1)).toBe("The scrub token ends 2026-12-07 13:00 UTC, in 6 days. Renew it with: sudo gh-broker scrub renew");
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
		expect(summary.at(-1)).toMatch(/before this session does/);
	});
});

describe("sudo gh-broker scrub renew", () => {
	const VALUE = "new-stand-in";

	function renewing(
		over: {
			answer?: Parameters<typeof fake>[0];
			pasted?: Array<string | Error>;
			deps?: Record<string, unknown>;
			scrub?: Record<string, unknown> | null;
		} = {}
	) {
		const dir = mkdtempSync(join(ROOT, "renew-"));
		const running = join(dir, "running");
		mkdirSync(running);
		const config = {
			listen: "agents:/run/gh-broker/agents",
			otp: { seed: "cred:otp-seed", statePath: join(dir, "otp-state.json") },
			...(over.scrub === null ? {} : { scrub: over.scrub ?? { credential: "cred:scrub-pat", holdingRepo: "example-org/scrub-holding" } }),
			ghcr: { owners: { "example-org": { credential: "cred:ghcr-token" } } }
		};
		const gh = fake(over.answer);
		const pasted = [...(over.pasted ?? [VALUE])];
		const questions: string[] = [];
		const { d, out, err } = makeDeps({
			readConfig: () => config,
			interactive: () => true,
			promptHidden: vi.fn(async (question: string) => {
				questions.push(question);
				if (question.startsWith("Press Enter")) return "";
				const next = pasted.shift() ?? "";
				if (next instanceof Error) throw next;
				return next;
			}),
			githubFetch: gh.fetch,
			...over.deps
		});
		const run = (...args: string[]) => runCli(["scrub", "renew", ...args], d);
		/** Everything the command showed. */
		const shown = () => [...out, ...err, ...questions].join("\n");
		return { d, out, err, gh, run, shown, running, config };
	}

	it("is in the usage", () => {
		expect(USAGE).toMatch(/^\s+scrub renew \[packages\]/m);
	});

	it("says what will happen first, then stores a good token and restarts", async () => {
		const h = renewing({
			answer: (path) =>
				path === "/user" ? { body: { login: "example-owner" }, headers: { [HEADER]: "2027-03-28 12:00:00 UTC" } } : undefined
		});
		expect(await h.run()).toBe(0);
		const text = h.shown();
		expect(h.out.indexOf("  - The service is restarted afterwards, which ends open approvals and grants.")).toBeLessThan(
			h.out.findIndex((l) => l.startsWith("Open https://github.com/settings/personal-access-tokens "))
		);
		expect(text).toMatch(/GitHub ends the old token the moment the new one is made/);
		expect(h.out).toContain("It ends 2027-03-28 12:00 UTC.");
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
		expect(h.out).toContain("GitHub didn't say when it ends.");
		expect(h.gh.asked.map((a) => a.path)).toStrictEqual(["/user"]);
	});

	it("renews scrub's own packages token where one is configured", async () => {
		const scrub = { credential: "cred:scrub-pat", holdingRepo: "example-org/scrub-holding", packages: { credential: "cred:pkg" } };
		const h = renewing({ scrub });
		expect(await h.run("packages")).toBe(0);
		expect(h.d.storeSeed).toHaveBeenCalledWith(h.config, "pkg", VALUE);
		expect(h.shown()).not.toContain("ghcr_push");
	});

	it("stores a token whose end it can't read, and says GitHub didn't say", async () => {
		const h = renewing({
			answer: (path) => (path === "/user" ? { body: { login: "example-owner" }, headers: { [HEADER]: "soon" } } : undefined)
		});
		expect(await h.run()).toBe(0);
		expect(h.out).toContain("GitHub didn't say when it ends.");
	});

	const nothingStored = (h: ReturnType<typeof renewing>) => {
		expect(h.d.storeSeed).not.toHaveBeenCalled();
		expect(h.d.restart).not.toHaveBeenCalled();
		expect(h.shown()).not.toContain(VALUE);
	};

	it.each([
		["a 401", () => ({ status: 401, body: { message: VALUE } }), "GitHub answered 401"],
		[
			"no holding repo",
			(path: string) => (path.startsWith("/repos/") ? { status: 404 } : undefined),
			"it can't see the holding repo example-org/scrub-holding"
		],
		["no login", () => ({ body: {} }), "GitHub named no account for it"],
		[
			"no answer",
			() => {
				throw new Error(VALUE);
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
		["a 401", { status: 401 }, "GitHub answered 401"]
	])("stores no packages token after %s", async (_what, answer, why) => {
		const h = renewing({ answer: () => answer, pasted: [VALUE, VALUE, VALUE] });
		expect(await h.run("packages")).toBe(1);
		expect(h.shown()).toContain(why);
		expect(h.err.join("\n")).toContain('run "sudo gh-broker scrub renew packages" again');
		nothingStored(h);
	});

	it("sends no fine-grained token for packages", async () => {
		const h = renewing({ pasted: ["github_pat_stand-in", VALUE] });
		expect(await h.run("packages")).toBe(0);
		expect(h.shown()).toMatch(/fine-grained token/);
		expect(h.gh.asked.map((a) => a.value)).toStrictEqual([VALUE]);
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
		expect(h.out.at(-1)).toMatch(/wasn't restarted: a call of the broker is running.*run: sudo systemctl restart gh-broker$/);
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
			/the new token is stored, but the restart failed \(unit failed\)\. Run: sudo systemctl restart gh-broker/
		);
	});
});
