/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-e2e.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:39-08:00 (1796802579)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The two-agent e2e (design #291 §9, "End-to-end"): the compiled broker over real unix
 * sockets, against the fake GitHub (127.0.0.1, in-pod only). Agent A is listed in
 * `scrub.agents`; agent B is not. A runs a full chain from `reserve` through `finish`;
 * B never sees or reaches the scrub tool; the guard refuses B's writes to the chain's
 * repo and to holding while the chain is unfinished and stops refusing after `finish`;
 * the consuming calls are connection-bound and session-bound; the full connection id
 * never appears in any output.
 */

import { describe, expect, it } from "vitest";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { FakeGitHub } from "./helpers/fake-github.mts";
import { daemonSetup, daemonEnv, spawnDaemon, awaitSockets, SocketClient } from "./helpers/daemon.mts";
import {
	awaitScrubReady,
	call,
	driveChain,
	reserveWhenFree,
	SESSION,
	SCRUB_TOKEN,
	REPO,
	theBudgets,
	scrubCode,
	type Drive
} from "./helpers/scrub-e2e.mts";

const SCRUB_SEED = "KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU";

describe("the owner repo list routes (round-DC)", () => {
	it(
		"the org route lists every page of the owner's repos, private included; the user route lists the authenticated owner's",
		{ timeout: 60_000 },
		async () => {
			const fake = new FakeGitHub();
			await fake.listen();
			try {
				fake.repo("example-org/one");
				fake.repo("example-org/two");
				fake.repo("scrub-bot/own-repo");
				// The org route: GET /orgs/example-org/repos?type=all — paginated (per_page 1
				// makes every page one row), private included, and NOT the user-owned one.
				const page1 = (await (await fetch(`${fake.url.api}/orgs/example-org/repos?type=all&per_page=1&page=1`)).json()) as Array<{
					id: number;
					full_name: string;
					private: boolean;
				}>;
				expect(page1.map((r) => r.full_name)).toEqual(["example-org/one"]);
				expect(page1.every((r) => r.private === true)).toBe(true); // private repos included
				const page2 = (await (await fetch(`${fake.url.api}/orgs/example-org/repos?type=all&per_page=1&page=2`)).json()) as Array<{
					full_name: string;
				}>;
				expect(page2.map((r) => r.full_name)).toEqual(["example-org/two"]);
				// The third page is empty: the list is complete.
				const page3 = await fetch(`${fake.url.api}/orgs/example-org/repos?type=all&per_page=1&page=3`);
				expect(await page3.json()).toEqual([]);
				// The payloads are doc-shaped: every row's keys are the openapi Repo schema's
				// properties, and the schema's required keys are all present (round-12 item 3).
				const spec = JSON.parse(readFileSync(join("node_modules", "@octokit", "openapi", "generated", "api.github.com.json"), "utf8")) as {
					paths: Record<string, { get: { responses: Record<string, { content: Record<string, { schema: { $ref: string } }> }> } }>;
					components: { schemas: Record<string, { properties: Record<string, unknown>; required?: string[] }> };
				};
				const repoRef = spec.paths["/orgs/{org}/repos"].get.responses["200"].content["application/json"].schema.items.$ref;
				const repoSchema = spec.components.schemas[repoRef.split("/").pop()!];
				for (const row of page1) for (const key of Object.keys(row)) expect(Object.keys(repoSchema.properties)).toContain(key);
				// Every required key of the org route's minimal-repository schema is present
				// (round-13 item 5c)...
				for (const key of repoSchema.required ?? []) expect(Object.keys(page1[0]!)).toContain(key);
				// Both routes and their parameters exist in the openapi description (round-12
				// item 3): the org route takes `type`, the user route takes `affiliation`.
				const orgParams = spec.paths["/orgs/{org}/repos"].get;
				const userGet = spec.paths["/user/repos"].get;
				expect(orgParams).toBeDefined();
				expect(userGet).toBeDefined();
				const paramNames = (op: { parameters?: Array<{ name?: string; $ref?: string }> | undefined }): string[] =>
					(op.parameters ?? []).map((p) => p.name ?? "").filter(Boolean);
				expect(paramNames(orgParams)).toContain("type");
				expect(paramNames(userGet)).toContain("affiliation");
				// A later page (not the first) failing reads as incomplete, never absent
				// (round-12 item 3): the fake's knob 500s the second page.
				fake.failOrgListPage = 2;
				const failed = await fetch(`${fake.url.api}/orgs/example-org/repos?type=all&per_page=100&page=2`);
				expect(failed.status).toBe(500);
				// The user route: GET /user/repos?affiliation=owner — the authenticated owner's
				// own repos only.
				const user = await fetch(`${fake.url.api}/user/repos?affiliation=owner`);
				const userRows = (await user.json()) as Array<{ id: number; full_name: string }>;
				expect(userRows.map((r) => r.full_name)).toEqual(["scrub-bot/own-repo"]);
				// ...and every required key of the user route's repository schema too.
				const repoFullRef = spec.paths["/user/repos"].get.responses["200"].content["application/json"].schema.items.$ref;
				const repoFull = spec.components.schemas[repoFullRef.split("/").pop()!];
				for (const key of repoFull.required ?? []) expect(Object.keys(userRows[0]!)).toContain(key);
				// The fake enforces the parameters the broker must send (round-12 item 3): a
				// list read without them is refused, so a broker that drops them can never
				// pass a test as a green list.
				const noType = await fetch(`${fake.url.api}/orgs/example-org/repos?per_page=100&page=1`);
				expect(noType.status).toBe(422);
				const wrongType = await fetch(`${fake.url.api}/orgs/example-org/repos?type=public`);
				expect(wrongType.status).toBe(422);
				const noAffiliation = await fetch(`${fake.url.api}/user/repos`);
				expect(noAffiliation.status).toBe(422);
				const wrongAffiliation = await fetch(`${fake.url.api}/user/repos?affiliation=collaborator`);
				expect(wrongAffiliation.status).toBe(422);
			} finally {
				await fake.close();
			}
		}
	);
});

describe("the two-agent e2e over real sockets (design #291 §9)", () => {
	it("A runs the full chain; B never sees or reaches scrub; the guard lifts at finish", { timeout: 420_000 }, async () => {
		const fake = new FakeGitHub();
		await fake.listen();
		const dir = join(process.cwd(), "tmp", "scrub-e2e");
		rmSync(dir, { recursive: true, force: true });
		daemonSetup(dir, { fakeApi: fake.url.api, fakeMcp: fake.url.mcp, scrubToken: SCRUB_TOKEN });
		fake.repo("example-org/example-infra");
		fake.repo("example-org/example-holding");
		fake.repo(REPO);
		// The chain's one issue (and its label row) BEFORE the daemon starts: the snapshot
		// reads the label rows at session_open, and a row added later never lands in it.
		fake.issue(REPO, {
			number: 1,
			title: "the one issue",
			body: "the body",
			labels: [{ name: "bug", color: "d73a4a" }],
			pinned: true,
			locked: false
		});
		// An org variable with this repo selected: the snapshot's org walk records it and
		// the secret_access re-grant re-grants it to the recreated repo.
		fake.orgSecrets.variables.push({ name: "ORG_VAR", repos: [fake.getRepo(REPO)!.id], visibility: "selected" });
		const daemon = spawnDaemon({ dir, env: daemonEnv(dir), fakeApi: fake.url.api, echo: true });
		try {
			await awaitSockets(daemon);
			// A connects on its own socket (the listed agent); B on the unlisted one.
			const a = new SocketClient();
			await a.connect(daemon.sockets.repo);
			const b = new SocketClient();
			await b.connect(daemon.sockets.other);
			// The id check settles in the background: every scrub action refuses until it lands.
			await awaitScrubReady(a);

			// tools/list: A sees scrub, B does not.
			const aTools = (await a.listTools()).map((t) => t.name);
			const bTools = (await b.listTools()).map((t) => t.name);
			expect(aTools).toContain("scrub");
			expect(bTools).not.toContain("scrub");

			// B's scrub call is refused outright.
			const bScrub = await call(b, "reserve", {
				kind: "open",
				owner: "example-org",
				repo: "example-repo",
				session: "b-session",
				scrubToken: SCRUB_TOKEN,
				scrubId: "scrub-b-1",
				budgets: theBudgets()
			});
			expect(bScrub.ok).toBe(false);
			expect(bScrub.error).toMatch(/scrub/i);

			// A's reserve carries every field §3b lists, and the first lines survive.
			const reserveStep = await call(a, "reserve", {
				kind: "open",
				owner: "example-org",
				repo: "example-repo",
				session: SESSION,
				scrubToken: SCRUB_TOKEN,
				scrubId: "scrub-e2e-1",
				budgets: theBudgets()
			});
			expect(reserveStep.ok, `reserve refused: ${reserveStep.ok ? "" : reserveStep.error}`).toBe(true);
			const reserve = reserveStep.result as { summary?: string[]; detail?: Record<string, unknown> };
			const detail = reserve.detail ?? {};
			const summary = reserve.summary ?? [];
			expect(summary).toHaveLength(3);
			expect(summary[0]).toContain("SCRUB OPEN example-org/example-repo (id");
			// The first line's segments: the reservation's full id and the connection's
			// SHORT form (4 hex), both explicit.
			expect(summary[0]).toMatch(/reservation [0-9a-f]{12} — /);
			expect(summary[0]).toMatch(/connection [0-9a-f]{4}( |$)/);
			expect(summary[0]).toContain("session sess-e2e (self-reported)");
			expect(summary[1]).toContain("point of no return");
			expect(summary[2]).toContain("Give ONE code from the gh-broker SCRUB authenticator entry");
			// The §3b fields.
			expect(detail.kind).toBe("open");
			expect(detail.repo).toBe(REPO);
			expect(typeof detail.repoId).toBe("number");
			const reservation = detail.reservation as { id: string; createdAt: string; expiresAt: string };
			expect(typeof reservation.id).toBe("string");
			expect(typeof reservation.createdAt).toBe("string");
			expect(typeof reservation.expiresAt).toBe("string");
			expect(detail.session).toBe(SESSION);
			// Every destruction-set field is present with the right type: twelve counts
			// (null = not read), two boolean flags, and the four secret counts.
			const set = detail.destructionSet as Record<string, unknown>;
			for (const key of [
				"forks",
				"pullRequests",
				"discussions",
				"projects",
				"releases",
				"releaseAssets",
				"packages",
				"actionsArtifacts",
				"securityAdvisories",
				"deployKeys",
				"stars",
				"watchers"
			])
				expect(typeof set[key] === "number" || set[key] === null, `${key}`).toBe(true);
			expect(set.wiki).toBe(false);
			expect(set.pages).toBe(false);
			for (const key of ["repo", "environment", "dependabot", "codespaces"])
				expect(
					typeof (set.secrets as Record<string, unknown>)[key] === "number" || (set.secrets as Record<string, unknown>)[key] === null,
					`secrets.${key}`
				).toBe(true);
			expect(detail.scrubId).toBe("scrub-e2e-1");
			expect(detail.budgets).toEqual(theBudgets());
			expect(typeof detail.sessionLengthSeconds).toBe("number");
			expect(typeof detail.globalShare).toBe("number");
			expect(detail.chainPhase).toBeNull();
			// The full connection id never appears: the result shows the SHORT form only
			// (4 hex chars — never a 32-char id), and no 32-hex string appears anywhere —
			// the daemon's captured lines and the socket clients' seen lines alike.
			expect(JSON.stringify(reserve)).not.toMatch(/[0-9a-f]{32}/);
			for (const line of daemon.lines) expect(line).not.toMatch(/[0-9a-f]{32}/);
			for (const line of a.seen) expect(line).not.toMatch(/[0-9a-f]{32}/);
			for (const line of b.seen) expect(line).not.toMatch(/[0-9a-f]{32}/);

			const drive: Drive = { fake, daemon, client: a, scrubSeed: SCRUB_SEED, reserve: reserveStep.result as Record<string, unknown> };

			// A consuming call from a SECOND connection is refused and VOIDS the reservation
			// (the design's H2: the caller presented the right scrub token). The refusal is
			// the connection binding, not a missing slot: this reservation is live.
			const second = new SocketClient();
			await second.connect(daemon.sockets.repo);
			const wrongConnection = await call(second, "session_open", {
				reservationId: reservation.id,
				session: SESSION,
				scrubToken: SCRUB_TOKEN,
				otp: scrubCode(SCRUB_SEED)
			});
			expect(wrongConnection.ok, `wrong connection: ${wrongConnection.ok ? "" : wrongConnection.error}`).toBe(false);
			expect(wrongConnection.error).toMatch(/bound to the connection that reserved it/i);
			await second.close();

			// The void holds the slot until the expiry the reservation showed plus the
			// cooldown; the next reserve polls until the slot frees.
			const secondReserve = await reserveWhenFree(a, {
				kind: "open",
				owner: "example-org",
				repo: "example-repo",
				session: SESSION,
				scrubToken: SCRUB_TOKEN,
				scrubId: "scrub-e2e-1",
				budgets: theBudgets()
			});
			const secondId = String(
				((secondReserve as { detail?: Record<string, unknown> }).detail?.reservation as Record<string, unknown> | undefined)?.id ?? ""
			);

			// A consuming call with a WRONG SESSION NAME is refused and voids too (the name
			// check runs before the code is spent, but a right-token caller voids on any
			// post-identification refusal).
			const wrongSession = await call(a, "session_open", {
				reservationId: secondId,
				session: "not-the-session",
				scrubToken: SCRUB_TOKEN,
				otp: scrubCode(SCRUB_SEED)
			});
			expect(wrongSession.ok, `wrong session: ${wrongSession.ok ? "" : wrongSession.error}`).toBe(false);
			expect(wrongSession.error).toMatch(/session name does not match/i);

			const thirdReserve = await reserveWhenFree(a, {
				kind: "open",
				owner: "example-org",
				repo: "example-repo",
				session: SESSION,
				scrubToken: SCRUB_TOKEN,
				scrubId: "scrub-e2e-1",
				budgets: theBudgets()
			});
			const thirdId = String(
				((thirdReserve as { detail?: Record<string, unknown> }).detail?.reservation as Record<string, unknown> | undefined)?.id ?? ""
			);

			// The user's code opens the chain on the live reservation (the snapshot + the
			// lock + the session).
			const opened = await call(a, "session_open", {
				reservationId: thirdId,
				session: SESSION,
				scrubToken: SCRUB_TOKEN,
				otp: scrubCode(SCRUB_SEED)
			});
			expect(opened.ok, `session_open refused: ${opened.ok ? "" : opened.error}`).toBe(true);

			// The guard while the chain is unfinished: B's writes to the chain's repo and to
			// holding are refused; an unrelated repo is fine.
			// The guard's refusal is an MCP error: the call rejects with the message.
			const guardWrite = async (repo: string): Promise<string> => {
				try {
					await b.call("issue_write", { owner: "example-org", repo, issue_number: 1, body: "b's write" });
					return "went through";
				} catch (err) {
					return (err as Error).message;
				}
			};
			expect(await guardWrite("example-repo")).toMatch(/scrub|unfinished|guard|refus/i);
			expect(await guardWrite("example-holding")).toMatch(/scrub|unfinished|guard|refus/i);
			expect(await guardWrite("example-unrelated")).not.toMatch(/scrub|unfinished/);

			// The rest of the chain (the session is open): transfer out through finish.
			await driveChain(drive, { skipOpen: true });

			// After finish the guard lifts: B's write to the chain's repo goes through.
			expect(await guardWrite("example-repo")).not.toMatch(/scrub|unfinished/);

			// The chain is finished in the store.
			const state = JSON.parse((await import("node:fs")).readFileSync(join(dir, "scrub-state.json"), "utf8")) as {
				scrubs: Record<string, { chains: Array<{ oldName: string; phase: string }> }>;
			};
			const chain = Object.values(state.scrubs)[0]!.chains.find((c) => c.oldName.toLowerCase() === REPO.toLowerCase())!;
			expect(chain.phase).toBe("finished");

			// The chain's own nonce never appeared in any request body the broker sent
			// (round-4 L11, round-5 M4): the walk markers carry the authenticator, the
			// create markers carry the per-ATTEMPT nonces — never the chain's secret. The
			// bodies are recorded WHOLE, so a marker at the end of a long body is scanned:
			// the rebuild's body below is deliberately long, and its marker sits after it.
			const nonce = (chain as unknown as { nonce: string }).nonce;
			expect(nonce).toMatch(/^[0-9a-f]{32}$/);
			const bodies = fake.requests.filter((r) => /POST|PATCH|PUT|DELETE/i.test(r));
			expect(bodies.length).toBeGreaterThan(0);
			expect(bodies.some((b) => b.includes("the one issue"))).toBe(true); // the long body is in the scan
			// And the END is scanned: the recorded rebuild PATCH carries both the long body's
			// tail and the walk marker that follows it.
			expect(bodies.some((b) => b.includes("END-OF-LONG-BODY") && b.includes("repo-scrub rebuild"))).toBe(true);
			for (const body of bodies) expect(body).not.toContain(nonce);

			await b.close();
			await a.close();
		} finally {
			// On a hang (the timeout), the daemon's captured lines and the fake's misses are
			// the only view into where it stuck — dump them before tearing down.
			console.error(`daemon lines (${daemon.lines.length}):\n${daemon.lines.slice(-25).join("\n")}`);
			console.error(`fake misses: ${fake.misses.slice(-10).join("; ") || "none"}`);
			console.error(`fake requests (last 20):\n${fake.requests.slice(-20).join("\n")}`);
			await daemon.kill();
			await fake.close();
		}
	});
});
