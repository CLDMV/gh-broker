/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/server.ts
 *	@Date: 2026-07-07T00:24:51-07:00 (1783409091)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:21:33-08:00 (1796192493)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { createServer, type Socket } from "node:net";
import { chmodSync, chownSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import pkg from "../package.json" with { type: "json" };
import type { Config, SecretStore } from "./types.ts";
import type { Router } from "./router.ts";
import { agentsDir, parseAgentGroups, type Agent } from "./agents.ts";
import { SCRUB_TOOL, otpSetupProblem } from "./otp/policy.ts";
import { unavailableReason } from "./availability.ts";
import { buildCatalog, type CatalogUpstream } from "./catalog.ts";
import { hostTokenResolver } from "./router.ts";

const SERVER_INFO = { name: "gh-broker", version: pkg.version };

export interface ServerOptions {
	/** The group database to read agents from. Defaults to /etc/group. */
	groupFile?: string;
	/**
	 * Run when an agent socket closes, with that connection's id (design #291 §3c): the
	 * scrub grants bound to the connection are revoked at once. Never throws into the
	 * close handling; the callee logs its own failures.
	 */
	onConnectionClose?: (connectionId: string) => void;
	/**
	 * Per-agent extra tools (design #291 §1's per-agent catalog): tools served only on the
	 * sockets of the users the callback lists them for. The daemon appends the scrub tool
	 * for the users in config.scrub.agents; everyone else's tools/list never shows it. The
	 * callback runs once per agent, at listen time.
	 */
	extraToolsFor?: (user: string) => Tool[];
}

/**
 * A broker connection's own random id (design #291 §1): assigned when the socket
 * connection is accepted, carried in the router's Caller beside the user, and never
 * returned to the agent — scrub's consuming calls are bound to it (§3b), and nothing
 * echoes it back.
 */
function connectionId(): string {
	return randomBytes(16).toString("hex");
}

/**
 * The per-agent catalog wiring (design #291 §1), as index.ts serves it: the scrub tool
 * comes out of the shared catalog and is appended only on the sockets of the users
 * `agents` lists. With no agent list (no config.scrub) nothing is ever appended.
 */
export function splitPerAgentTools(
	catalog: Tool[],
	agents: string[] | undefined
): { shared: Tool[]; extraToolsFor: (user: string) => Tool[] } {
	const scrubTools = catalog.filter((t) => t.name === SCRUB_TOOL);
	const shared = catalog.filter((t) => t.name !== SCRUB_TOOL);
	return { shared, extraToolsFor: (user) => (agents?.includes(user) ? scrubTools : []) };
}

/**
 * The daemon's catalog wiring (the startup path's capability + catalog + per-agent split,
 * extracted from main() so it can be built and tested on its own): the availability facts
 * over the secret store (ref presence, the OTP setup check, and — for scrub — the LISTING
 * closure, which is the static facts only, never the id state, since the catalog is built
 * once before the background id check lands), the catalog itself over the real per-call
 * resolver, and the per-agent split that serves the scrub tool only on the sockets of the
 * users config.scrub.agents lists.
 */
export async function daemonCatalog(
	config: Config,
	secrets: SecretStore,
	upstream: CatalogUpstream,
	scrubListingProblem?: () => string | undefined
): Promise<{ catalog: Tool[]; shared: Tool[]; extraToolsFor: (user: string) => Tool[] }> {
	const capability = {
		has: (ref: string) => secrets.has(ref),
		otpProblem: () => otpSetupProblem(config, secrets),
		...(scrubListingProblem ? { scrubProblem: scrubListingProblem } : {})
	};
	const catalog = await buildCatalog(config, hostTokenResolver(config, secrets), upstream, {
		upstreamTimeoutMs: Number(process.env.GH_BROKER_CATALOG_TIMEOUT_MS ?? 10000),
		log: (message) => console.error(message),
		unavailable: (rule) => unavailableReason(rule, config, capability)
	});
	return { catalog, ...splitPerAgentTools(catalog, config.scrub?.agents) };
}

/**
 * Each agent connection (the gh-broker connect stdio bridge to that agent's own socket) gets its own MCP
 * Server over a StdioServerTransport bound to that socket. `tools/list` returns the pre-built
 * catalog; `tools/call` delegates to the router with the socket's agent user and this
 * connection's id as the caller (allowlist + OTP + owner/mode → PAT + forward/dispatch). The
 * token never crosses to this side.
 */
function handleConnection(
	socket: Socket,
	router: Router,
	catalog: Tool[],
	user: string,
	connection: string,
	onConnectionClose?: (connectionId: string) => void
): void {
	const server = new Server(SERVER_INFO, { capabilities: { tools: { listChanged: true } } });

	server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: catalog }));
	server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
		const args = (req.params.arguments ?? {}) as Record<string, unknown>;
		// extra.signal is the SDK's per-request AbortSignal: it fires on notifications/cancelled
		// (and when the transport closes), so a cancelled call stops waiting (issue #329).
		return router.call(req.params.name, args, { user, connection, signal: extra.signal });
	});

	const transport = new StdioServerTransport(socket, socket);
	server.connect(transport).catch((err: unknown) => {
		console.error(`gh-broker: connection error: ${(err as Error).message}`);
		socket.destroy();
	});
	socket.on("close", () => {
		void server.close().catch(() => {});
		// The connection is gone: the scrub grants bound to it die with it (§3c).
		try {
			onConnectionClose?.(connection);
		} catch (err) {
			console.error(`gh-broker: the connection-close hook failed: ${(err as Error).message}`);
		}
	});
	socket.on("error", () => {
		/* client hangup — ignore */
	});
}

/** Registered agents from the group file; an unreadable file means none (logged). */
function readAgents(groupFile: string): Agent[] {
	let text: string;
	try {
		text = readFileSync(groupFile, "utf8");
	} catch (err) {
		console.error(`gh-broker: cannot read ${groupFile} (${(err as Error).message}); serving no agents`);
		return [];
	}
	const { agents, skipped } = parseAgentGroups(text);
	for (const why of skipped) console.error(`gh-broker: ignoring agent group ${why}`);
	return agents;
}

/** Listen on one agent's socket, owned by that agent's group with mode 0660. */
function listenFor(
	path: string,
	agent: Agent,
	router: Router,
	catalog: Tool[],
	extraToolsFor: ServerOptions["extraToolsFor"],
	onConnectionClose?: ServerOptions["onConnectionClose"]
): Promise<void> {
	// This agent's catalog: the shared one, plus the per-agent extras (the scrub tool for
	// the users config.scrub.agents lists).
	const tools = [...catalog, ...(extraToolsFor?.(agent.user) ?? [])];
	if (existsSync(path)) unlinkSync(path); // clear a stale socket from a prior run
	return new Promise((resolve, reject) => {
		const server = createServer((sock: Socket) => handleConnection(sock, router, tools, agent.user, connectionId(), onConnectionClose));
		server.on("error", reject);
		server.listen(path, () => {
			try {
				chownSync(path, process.getuid?.() ?? -1, agent.gid);
			} catch (err) {
				// The socket stays owned by the service's own group, so the agent can't connect: fail closed, and say why.
				console.error(`gh-broker: cannot give ${path} to group ${agent.group} (${(err as Error).message}); ${agent.user} can't connect`);
			}
			try {
				chmodSync(path, 0o660);
			} catch (err) {
				// Some Node versions (22.12) report an over-long socket path as listening on a truncated
				// name, so the path itself isn't there. Don't serve a socket we couldn't set up.
				server.close();
				reject(err);
				return;
			}
			resolve();
		});
	});
}

/**
 * Listen on `<dir>/<user>.sock` for every registered agent (see src/agents.ts). The directory is
 * created (0755) if missing, sockets of agents that are no longer registered are removed, and
 * zero agents is not fatal: it is logged and nothing is served. Resolves with the agent users served.
 */
export async function startServer(config: Config, router: Router, catalog: Tool[], options: ServerOptions = {}): Promise<string[]> {
	const dir = agentsDir(config.listen);
	if (!dir) throw new Error(`server: unsupported listen "${config.listen}" (expected "agents:<absolute dir>")`);
	const agents = readAgents(options.groupFile ?? "/etc/group");
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
		chmodSync(dir, 0o755);
	}
	const wanted = new Set(agents.map((a) => `${a.user}.sock`));
	for (const name of readdirSync(dir)) {
		if (name.endsWith(".sock") && !wanted.has(name)) rmSync(join(dir, name), { force: true });
	}
	if (agents.length === 0) {
		console.error(
			"gh-broker: no agents registered (no gh-broker-agent-<user> group with members gh-broker and <user>); serving nothing. Add one with: sudo gh-broker agent add <user>"
		);
		return [];
	}
	for (const agent of agents)
		await listenFor(join(dir, `${agent.user}.sock`), agent, router, catalog, options.extraToolsFor, options.onConnectionClose);
	return agents.map((a) => a.user);
}
