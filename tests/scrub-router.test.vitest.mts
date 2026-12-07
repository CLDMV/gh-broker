/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-router.test.vitest.mts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:00:05-08:00 (1796191205)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub tool's exposure (design #291 §1): the Router's scrub branch bypasses the
 * generic gate, refuses an unlisted user before any OTP handling, exempts the two
 * state-reporting actions from the hard lock, and hands the tool — `otp` intact — to the
 * injected service. The service serves help/session_status/pending and refuses everything
 * else; scrub is unreachable from the library's invoke and dispatch.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Router } from "../src/router.ts";
import { OtpRefusal, type OtpAudit } from "../src/types.ts";
import { createBroker } from "../src/core/invoke.ts";
import { dispatchCall } from "../src/core/router-core.ts";
import { permissivePolicy } from "../src/core/manifest.ts";
import { SCRUB_ACTIONS } from "../src/core/verbs/scrub/actions.ts";
import { ScrubRefusal, ScrubService } from "../src/scrub/service.ts";
import { ScrubStore } from "../src/scrub/store.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-router-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;

const refusal = (message: string): OtpRefusal => new OtpRefusal(message, { otp: "hard-locked" });

function makeConfig(overrides: Record<string, unknown> = {}): any {
	return {
		listen: "agents:/run/gh-broker/agents",
		upstream: "https://api.githubcopilot.com/mcp/",
		tools: [
			{ name: "scrub", mode: "write", custom: true, enabled: true },
			{ name: "merge_pull_request", mode: "write", otp: true },
			{ name: "issue_write", mode: "write" },
			{ name: "otp_status", mode: "read", custom: true }
		],
		owners: { cldmv: { read: "cred:r", write: "cred:w" } },
		otp: { seed: "cred:otp-seed" },
		scrub: { agents: ["repo"], credential: "cred:scrub-pat", otpSeed: "cred:scrub-seed" },
		...overrides
	};
}

function harness({
	config = makeConfig(),
	scrubProblem,
	hardLock,
	scrub,
	noService
}: { config?: any; scrubProblem?: () => string | undefined; hardLock?: OtpRefusal; scrub?: unknown; noService?: boolean } = {}) {
	const secrets = { has: vi.fn(() => true), resolve: vi.fn((ref: string) => `token:${ref}`) };
	const upstream = { forward: vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }] }) };
	const gate = {
		enabled: true,
		hardLockRefusal: vi.fn(() => hardLock),
		authorize: vi.fn((___: string, ____: unknown, _____: string): OtpAudit => ({
			otp: "opened",
			window: "w",
			until: "2026-12-01T12:05:00.000Z"
		})),
		status: vi.fn(() => ({ host: "test-host", gatedTools: [] }))
	};
	const store = new ScrubStore(join(mkdtempSync(join(ROOT, `case-${n++}-`)), "scrub-state.json"), () => 1000);
	const service = new ScrubService(store);
	const chosen = noService ? undefined : (scrub ?? service);
	const router = new Router(
		config,
		secrets as any,
		upstream as any,
		undefined,
		gate as any,
		undefined,
		undefined,
		chosen as any,
		scrubProblem
	);
	return { router, gate, service, store, secrets, upstream };
}

/** The audit lines (console.log JSON) written so far. */
const auditLines = (): Array<Record<string, unknown>> => vi.mocked(console.log).mock.calls.map(([line]) => JSON.parse(String(line)));

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

/** A router with a recording fake service, for the router-branch behavior. */
function fakeHarness(opts: { config?: any; scrubProblem?: () => string | undefined; hardLock?: OtpRefusal } = {}) {
	const handle = vi.fn(async (args: Record<string, unknown>) => ({ result: { echoed: args } }));
	const guardWrite = vi.fn(async () => null);
	const scrubSessionCounts = vi.fn(() => ({ liveSessions: 0, chains: [] }));
	const h = harness({ ...opts, scrub: { handle, guardWrite, scrubSessionCounts } });
	return { ...h, handle, guardWrite };
}

describe("the router's scrub branch", () => {
	it("bypasses the generic gate and hands the tool over with otp intact", async () => {
		const h = fakeHarness();
		const out = await h.router.call("scrub", { action: "help", otp: "123456" }, { user: "repo", connection: "c1" });
		expect(h.gate.authorize).not.toHaveBeenCalled();
		expect(h.handle).toHaveBeenCalledWith({ action: "help", otp: "123456" }, { user: "repo", connection: "c1" });
		const text = (out.content as Array<{ text: string }>)[0]!.text;
		expect(JSON.parse(text)).toEqual({ echoed: { action: "help", otp: "123456" } });
	});

	it("refuses an unlisted user before any OTP handling", async () => {
		const h = fakeHarness();
		await expect(h.router.call("scrub", { action: "help", otp: "123456" }, { user: "other" })).rejects.toThrow(
			/not enabled for user "other"/
		);
		expect(h.gate.authorize).not.toHaveBeenCalled();
		expect(h.handle).not.toHaveBeenCalled();
		expect(auditLines().at(-1)).toMatchObject({ tool: "scrub", user: "other", decision: "deny", detail: "user not in scrub.agents" });
	});

	it("gives unlisted users the generic refusal, and keeps availability detail for listed users", async () => {
		// No config.scrub: every user is unlisted, and the refusal names no config facts.
		const noConfig = fakeHarness({ config: makeConfig({ scrub: undefined }) });
		await expect(noConfig.router.call("scrub", { action: "help" }, { user: "repo" })).rejects.toThrow(/not enabled for user "repo"/);
		// A listed user with an id problem gets the real reason.
		const problem = fakeHarness({ scrubProblem: () => "protected ids unresolvable" });
		await expect(problem.router.call("scrub", { action: "help" }, { user: "repo" })).rejects.toThrow(/protected ids unresolvable/);
		// The unavailability is also what hides the tool.
		expect(problem.router.advertisedTools().map((t) => t.name)).not.toContain("scrub");
		expect(
			fakeHarness()
				.router.advertisedTools()
				.map((t) => t.name)
		).toContain("scrub");
	});

	it("refuses a hard-locked user for every action but the two state-reporting ones", async () => {
		const locked = refusal("gh-broker is locked for repo. Nothing was run.");
		const h = fakeHarness({ hardLock: locked });
		await expect(h.router.call("scrub", { action: "help" }, { user: "repo" })).rejects.toBe(locked);
		expect(h.handle).not.toHaveBeenCalled();
		await expect(h.router.call("scrub", { action: "session_status" }, { user: "repo" })).resolves.toBeTruthy();
		await expect(h.router.call("scrub", { action: "pending" }, { user: "repo" })).resolves.toBeTruthy();
		expect(h.handle).toHaveBeenCalledTimes(2);
		expect(
			auditLines()
				.filter((l) => l.tool === "scrub" && l.decision === "deny")
				.at(-1)
		).toMatchObject({ detail: "otp hard lock", otp: "hard-locked" });
	});

	it("a batch_draw for a repo that is not in the grant audits the refusal row (should-fix 5)", async () => {
		// The scrub handle throws the dispatcher refusal the real service produces for an
		// unlisted repo; the router's row carries the scrub context with the action.
		const { ScrubRefusal } = await import("../src/scrub/service.ts");
		const handle = vi.fn(async () => {
			throw new ScrubRefusal("example-org/unlisted is not listed in grant g1 — nothing was drawn", {
				scrub: { action: "batch_draw", scrubId: "scrub-1", session: "s", target: "grant g1" }
			});
		});
		const h = harness({ scrub: { handle } });
		await expect(
			h.router.call("scrub", { action: "batch_draw", grantId: "g1", owner: "example-org", repo: "unlisted" }, { user: "repo" })
		).rejects.toThrow(/is not listed in grant g1/);
		const row = auditLines().at(-1)!;
		expect(row).toMatchObject({
			tool: "scrub",
			user: "repo",
			decision: "deny",
			scrub: { action: "batch_draw", scrubId: "scrub-1", target: "grant g1" }
		});
		expect(String(row.detail)).toContain("is not listed in grant g1");
	});

	it("the single-use gate's audit fields ride on the success and refusal rows", async () => {
		const success = fakeHarness();
		success.handle.mockResolvedValueOnce({ result: { opened: true }, audit: { action: "session_open" }, otp: { otp: "single-use" } });
		await success.router.call("scrub", { action: "session_open" }, { user: "repo", connection: "c1" });
		expect(auditLines().at(-1)).toMatchObject({ tool: "scrub", decision: "custom", ok: true, otp: "single-use" });
		const refused = fakeHarness();
		refused.handle.mockRejectedValueOnce(
			new ScrubRefusal("the code was refused: bad code", { scrub: { action: "session_open" }, otp: { otp: "single-use" } })
		);
		await expect(refused.router.call("scrub", { action: "session_open" }, { user: "repo", connection: "c1" })).rejects.toBeInstanceOf(
			ScrubRefusal
		);
		expect(auditLines().at(-1)).toMatchObject({
			tool: "scrub",
			decision: "deny",
			ok: false,
			otp: "single-use",
			scrub: { action: "session_open" }
		});
	});

	it("a coalesced refusal writes no audit row; a plain refusal writes deny with its scrub context", async () => {
		const coalesced = fakeHarness();
		coalesced.handle.mockRejectedValueOnce(
			new ScrubRefusal("a reservation is already pending", { coalesced: true, scrub: { action: "reserve" } })
		);
		const before = auditLines().length;
		await expect(coalesced.router.call("scrub", { action: "reserve" }, { user: "repo", connection: "c1" })).rejects.toBeInstanceOf(
			ScrubRefusal
		);
		// One row per minute: the repeat refusal is suppressed, so deleting the skip in
		// router.ts fails this test.
		expect(auditLines().length).toBe(before);
		// A plain dispatcher refusal: the row is a deny, carrying the refusal's context.
		const refusing = fakeHarness();
		refusing.handle.mockRejectedValueOnce(
			new ScrubRefusal("no reservation is pending", { scrub: { action: "reserve", target: "example-org/repo" } })
		);
		await expect(refusing.router.call("scrub", { action: "reserve" }, { user: "repo", connection: "c1" })).rejects.toBeInstanceOf(
			ScrubRefusal
		);
		expect(auditLines().at(-1)).toMatchObject({
			tool: "scrub",
			user: "repo",
			decision: "deny",
			ok: false,
			detail: "no reservation is pending",
			scrub: { action: "reserve", target: "example-org/repo" }
		});
	});

	it("fails closed when no scrub service was injected", async () => {
		const h = harness({ noService: true });
		await expect(h.router.call("scrub", { action: "help" }, { user: "repo" })).rejects.toThrow(/no ScrubVerbs implementation was injected/);
	});

	it("the connection id reaches the service, differs per connection, and never reaches the response", async () => {
		const h = harness(); // the real service: the response is the help table
		const spy = vi.spyOn(h.service, "handle");
		const first = await h.router.call("scrub", { action: "help" }, { user: "repo", connection: "aaaa1111aaaa1111aaaa1111aaaa1111" });
		const second = await h.router.call("scrub", { action: "help" }, { user: "repo", connection: "bbbb2222bbbb2222bbbb2222bbbb2222" });
		const ids = spy.mock.calls.map(([, caller]) => (caller as { connection?: string }).connection);
		expect(ids).toEqual(["aaaa1111aaaa1111aaaa1111aaaa1111", "bbbb2222bbbb2222bbbb2222bbbb2222"]);
		// Neither id, nor any prefix of one, appears in either response.
		for (const out of [first, second]) {
			const text = JSON.stringify(out);
			for (const id of ids) {
				expect(text).not.toContain(id);
				expect(text).not.toContain(id.slice(0, 8));
			}
		}
	});
});

describe("the scrub service", () => {
	it("help lists every action with its schema and budget, and needs no OTP", async () => {
		const h = harness();
		const out = (await h.router.call("scrub", { action: "help" }, { user: "repo" })) as { content: Array<{ text: string }> };
		const help = JSON.parse(out.content[0]!.text) as { actions: Array<{ action: string; budget: string | null; schema: object }> };
		expect(help.actions.map((a) => a.action)).toEqual(SCRUB_ACTIONS.map((a) => a.action));
		expect(help.actions.every((a) => typeof a.schema === "object" && a.schema !== null)).toBe(true);
		expect(help.actions.find((a) => a.action === "session_open")?.budget).toBe("reservation");
		expect(help.actions.find((a) => a.action === "repo_delete")?.budget).toBe("reservation");
		expect(help.actions.find((a) => a.action === "issue_transfer_out")?.budget).toBe("transfersOut");
		expect(help.actions.find((a) => a.action === "abort")?.budget).toBe("abortTransfers");
		expect(help.actions.find((a) => a.action === "finish")?.budget).toBeNull();
		expect(help.actions.find((a) => a.action === "reserve")?.budget).toBeNull();
	});

	it("session_status and pending run empty, with no owner and no token", async () => {
		const h = harness();
		const status = (await h.router.call("scrub", { action: "session_status" }, { user: "repo" })) as { content: Array<{ text: string }> };
		// Both views carry the caller's grants (§3c) — none in an empty store.
		expect(JSON.parse(status.content[0]!.text)).toEqual({ chains: [], grants: [] });
		const pending = (await h.router.call("scrub", { action: "pending" }, { user: "repo" })) as { content: Array<{ text: string }> };
		expect(JSON.parse(pending.content[0]!.text)).toEqual({ reservation: null, grants: [] });
	});

	it("the guard runs for writes and never for reads", async () => {
		const h = fakeHarness();
		// A write reaches guardWrite (the stub returns null: allowed), and the write resolves.
		await h.router.call("issue_write", { owner: "cldmv", repo: "repo", issue_number: 1, title: "t" }, { user: "repo", connection: "c1" });
		expect(h.guardWrite).toHaveBeenCalledWith("issue_write", expect.anything());
		// A read never reaches guardWrite (design #291 §4c: reads are unaffected).
		await h.router.call("otp_status", {}, { user: "repo", connection: "c1" });
		expect(h.guardWrite).toHaveBeenCalledTimes(1);
	});

	it("a guard refusal sits before the gate: no code is asked for a refused write", async () => {
		const h = fakeHarness();
		h.guardWrite.mockResolvedValueOnce("scrub guard: refused");
		await expect(
			h.router.call("issue_write", { owner: "cldmv", repo: "repo", issue_number: 1 }, { user: "repo", connection: "c1" })
		).rejects.toThrow(/scrub guard/);
		expect(h.gate.authorize).not.toHaveBeenCalled(); // the refusal never spends a code
	});

	it("otp_status carries the caller's scrubSessions alongside the gate's report", async () => {
		const h = harness();
		const out = await h.router.call("otp_status", {}, { user: "repo", connection: "c1" });
		const status = JSON.parse((out.content[0] as { text: string }).text);
		expect(status.scrubSessions).toEqual({ liveSessions: 0, chains: [] }); // the stub's counts
		// The gate's own report is still there and names its fields for real.
		expect(Object.keys(status)).toEqual(expect.arrayContaining(["host", "gatedTools"]));
	});

	it("refuses every other action name as not implemented yet", async () => {
		const h = harness();
		const call = (action: unknown) => h.router.call("scrub", { action }, { user: "repo" });
		// reserve, session_open, repo_delete and npm_ack are implemented now: they refuse on
		// their arguments, not on their name.
		await expect(call("session_open")).rejects.toThrow(/scrub session_open needs "reservationId", "session"/);
		await expect(call("repo_delete")).rejects.toThrow(/scrub repo_delete needs "reservationId", "session"/);
		await expect(call("npm_ack")).rejects.toThrow(/scrub npm_ack needs "reservationId", "session"/);
		await expect(call("reserve")).rejects.toThrow(/scrub reserve needs a "kind"/);
		await expect(call("demolish")).rejects.toThrow(/not one of this broker's scrub actions/);
		await expect(h.router.call("scrub", {}, { user: "repo" })).rejects.toThrow(/requires "action"/);
	});
});

describe("scrub is unreachable from the library", () => {
	it("invoke refuses it once and only once it is otherwise servable", async () => {
		const { invoke } = createBroker(makeConfig(), { policy: permissivePolicy });
		await expect(invoke("scrub", { action: "help" }, ctx())).rejects.toMatchObject({ code: "not-supported" });
		const off = createBroker(makeConfig({ tools: [{ name: "scrub", mode: "write", custom: true }] }), { policy: permissivePolicy });
		await expect(off.invoke("scrub", { action: "help" }, ctx())).rejects.toMatchObject({ code: "disabled" });
	});

	it("dispatchCustom refuses it", async () => {
		await expect(
			dispatchCall(
				{ resolveToken: async () => "t", upstream: { forward: async () => ({ content: [] }) } },
				{ name: "scrub", mode: "write", custom: true },
				"scrub",
				{ action: "help" },
				"cldmv",
				"token",
				"repo"
			)
		).rejects.toThrow(/runs on the daemon's scrub service; it is not dispatched here/);
	});
});

/** An invoke ctx with the required seams; nothing scrub-shaped should reach them. */
function ctx() {
	return {
		person: "repo",
		resolveToken: async () => "token",
		signal: new AbortController().signal,
		now: 0,
		approve: vi.fn(async () => "ok" as const)
	};
}
