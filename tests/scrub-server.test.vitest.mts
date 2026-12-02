/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-server.test.vitest.mts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:21:38-08:00 (1796192498)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub tool over real sockets (design #291 §1): it is listed in tools/list only on the
 * sockets of the users config.scrub.agents lists, an unlisted user's call is refused before
 * any OTP handling, and each accepted connection carries its own random id in the Caller —
 * which differs per connection and never appears in any response.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { connect, type Socket } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServer, splitPerAgentTools } from "../src/server.ts";
import { Router } from "../src/router.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore } from "../src/scrub/store.ts";
import { SCRUB_DESCRIPTION, SCRUB_SCHEMA } from "../src/core/verbs/scrub/actions.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-server-tests");
let n = 0;
const sockets: Socket[] = [];
const GID = process.getgid!();

const scrubTool = { name: "scrub", description: SCRUB_DESCRIPTION, inputSchema: SCRUB_SCHEMA };
const baseCatalog = [{ name: "otp_status", description: "otp status", inputSchema: { type: "object" } }];

function setup() {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const groupFile = join(dir, "group");
	// Two agents: "repo" is in scrub.agents, "other" is registered but not listed.
	writeFileSync(
		groupFile,
		[`gh-broker-agent-repo:x:${GID}:gh-broker,repo`, `gh-broker-agent-other:x:${GID}:gh-broker,other`].join("\n") + "\n"
	);
	const agentsDir = join(dir, "agents");
	const config: any = {
		listen: `agents:${agentsDir}`,
		upstream: "https://api.githubcopilot.com/mcp/",
		tools: [
			{ name: "scrub", mode: "write", custom: true, enabled: true },
			{ name: "otp_status", mode: "read", custom: true }
		],
		owners: { cldmv: { read: "cred:r", write: "cred:w" } },
		otp: { seed: "cred:otp-seed" },
		scrub: { agents: ["repo"], credential: "cred:scrub-pat", otpSeed: "cred:scrub-seed" }
	};
	const secrets = { has: vi.fn(() => true), resolve: vi.fn(() => "token") };
	const upstream = { forward: vi.fn() };
	const gate = { enabled: true, hardLockRefusal: vi.fn(() => undefined), authorize: vi.fn(), status: vi.fn(() => ({})) };
	const store = new ScrubStore(join(dir, "scrub-state.json"), () => 1000);
	const service = new ScrubService(store);
	const router = new Router(config, secrets as any, upstream as any, undefined, gate as any, undefined, undefined, service);
	return { dir, groupFile, config, router, service };
}

/** Open a client connection and return a request/response helper over newline-delimited JSON-RPC. */
async function client(path: string) {
	const sock: Socket = await new Promise((resolve, reject) => {
		const s = connect(path, () => resolve(s));
		s.once("error", reject);
	});
	sockets.push(sock);
	let buf = "";
	const waiting = new Map<number, (m: any) => void>();
	sock.on("data", (d) => {
		buf += d.toString("utf8");
		let nl;
		while ((nl = buf.indexOf("\n")) >= 0) {
			const msg = JSON.parse(buf.slice(0, nl));
			buf = buf.slice(nl + 1);
			waiting.get(msg.id)?.(msg);
		}
	});
	let id = 0;
	return {
		sock,
		request: (method: string, params: unknown) =>
			new Promise<any>((resolve) => {
				const i = ++id;
				waiting.set(i, resolve);
				sock.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n");
			})
	};
}

const init = (c: Awaited<ReturnType<typeof client>>) =>
	c.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } });

beforeEach(() => {
	mkdirSync(ROOT, { recursive: true });
});
afterEach(() => {
	vi.restoreAllMocks();
	for (const s of sockets.splice(0)) s.destroy();
});
afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

describe("the per-agent catalog wiring (the split index.ts serves)", () => {
	it("moves the scrub tool out of the shared catalog and serves it only to the listed agents", () => {
		const catalog = [
			{ name: "otp_status", description: "x", inputSchema: { type: "object" } },
			{ name: "scrub", description: SCRUB_DESCRIPTION, inputSchema: SCRUB_SCHEMA }
		];
		const { shared, extraToolsFor } = splitPerAgentTools(catalog, ["repo"]);
		expect(shared.map((t) => t.name)).toEqual(["otp_status"]);
		expect(extraToolsFor("repo").map((t) => t.name)).toEqual(["scrub"]);
		expect(extraToolsFor("other")).toEqual([]);
		// No scrub section: nobody gets it — scrub leaves the shared catalog and is never
		// appended, which is the fail-closed default when nothing lists it.
		const none = splitPerAgentTools(catalog, undefined);
		expect(none.shared.map((t) => t.name)).toEqual(["otp_status"]);
		expect(none.extraToolsFor("repo")).toEqual([]);
	});
});

describe("the scrub tool over the socket", () => {
	it("is listed only for a listed user, and refused for everyone else before any OTP handling", async () => {
		const h = setup();
		await startServer(h.config, h.router, baseCatalog, {
			groupFile: h.groupFile,
			extraToolsFor: (user) => (h.config.scrub.agents.includes(user) ? [scrubTool] : [])
		});
		const repo = await client(join(h.dir, "agents", "repo.sock"));
		await init(repo);
		const repoTools = (await repo.request("tools/list", {})).result.tools as Array<{ name: string }>;
		expect(repoTools.map((t) => t.name)).toEqual(["otp_status", "scrub"]);

		const other = await client(join(h.dir, "agents", "other.sock"));
		await init(other);
		const otherTools = (await other.request("tools/list", {})).result.tools as Array<{ name: string }>;
		expect(otherTools.map((t) => t.name)).toEqual(["otp_status"]);

		// The unlisted user is refused with the membership message, and the tool call carries
		// an otp argument that never reaches any gate.
		const refused = await other.request("tools/call", { name: "scrub", arguments: { action: "help", otp: "123456" } });
		expect(JSON.stringify(refused)).toMatch(/not enabled for user/);

		// The listed user gets through, with otp left in place for the service.
		const ok = await repo.request("tools/call", { name: "scrub", arguments: { action: "help", otp: "123456" } });
		const help = JSON.parse(ok.result.content[0].text) as { actions: unknown[] };
		expect(help.actions.length).toBeGreaterThan(10);
	});

	it("assigns each connection its own id, which never appears in any response", async () => {
		const h = setup();
		await startServer(h.config, h.router, baseCatalog, {
			groupFile: h.groupFile,
			extraToolsFor: (user) => (h.config.scrub.agents.includes(user) ? [scrubTool] : [])
		});
		const seen: Array<string | undefined> = [];
		const spy = vi.spyOn(h.service, "handle");
		const first = await client(join(h.dir, "agents", "repo.sock"));
		await init(first);
		const firstList = JSON.stringify(await first.request("tools/list", {}));
		const firstHelp = JSON.stringify(await first.request("tools/call", { name: "scrub", arguments: { action: "help" } }));
		const firstStatus = JSON.stringify(await first.request("tools/call", { name: "scrub", arguments: { action: "session_status" } }));
		const firstPending = JSON.stringify(await first.request("tools/call", { name: "scrub", arguments: { action: "pending" } }));
		// An error response too: an unimplemented action refuses over the same connection.
		const firstError = JSON.stringify(await first.request("tools/call", { name: "scrub", arguments: { action: "session_open" } }));
		const second = await client(join(h.dir, "agents", "repo.sock"));
		await init(second);
		const secondHelp = JSON.stringify(await second.request("tools/call", { name: "scrub", arguments: { action: "help" } }));
		const third = await client(join(h.dir, "agents", "other.sock"));
		await init(third);
		const refused = JSON.stringify(await third.request("tools/call", { name: "scrub", arguments: { action: "help" } }));
		for (const call of spy.mock.calls) seen.push((call[1] as { connection?: string }).connection);
		// Only the listed user's connections reach the service (the unlisted one is refused
		// before it); five calls over two connections, each connection its own id.
		expect(seen).toHaveLength(5);
		const connections = [...new Set(seen)];
		expect(connections).toHaveLength(2);
		for (const id of connections) {
			for (const text of [firstList, firstHelp, firstStatus, firstPending, firstError, secondHelp, refused]) {
				expect(text, id!).not.toContain(id!);
				expect(text, id!.slice(0, 8)).not.toContain(id!.slice(0, 8));
			}
		}
	});
});
