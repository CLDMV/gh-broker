/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/daemon.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796208000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The compiled broker as a child process (design #291 §9's crash test and e2e): the
 * daemon runs against the harness's fake GitHub (127.0.0.1, in-pod only), its state
 * lives in a per-test temp dir, and the sockets speak line-delimited JSON-RPC exactly
 * like the connect bridge. The crash points are injected through
 * GH_BROKER_SCRUB_CRASH_AT; a restart is the same spawn without the env.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { connect, type Socket } from "node:net";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { emptyScrubState } from "../../src/scrub/types.ts";
import { writeScrubFile } from "../../src/cli/scrub.ts";

export interface DaemonHandle {
	readonly dir: string;
	readonly sockets: { repo: string; other: string };
	/** The child's exit info, set once it exits (a crash or a kill). */
	exited: Promise<{ code: number | null; signal: string | null }>;
	/** The daemon's stdout/stderr lines (the audit and the listening marker). */
	lines: string[];
	kill: (signal?: "SIGKILL") => Promise<void>;
}

/** Write the daemon's config, secrets and agent-group file into `dir`; return the env. */
export function daemonSetup(dir: string, opts: { fakeApi: string; fakeMcp: string; scrubToken: string }): void {
	mkdirSync(join(dir, "agents"), { recursive: true });
	// The group file: two agent groups — repo (listed) and other (NOT listed in scrub's
	// agents, so it never sees or reaches the scrub tool).
	writeFileSync(
		join(dir, "group"),
		["gh-broker-agent-repo:x:9001:gh-broker,repo", "gh-broker-agent-other:x:9002:gh-broker,other"].join("\n") + "\n"
	);
	// The secrets: the scrub PAT, the OTP seeds, and a packages credential.
	writeFileSync(
		join(dir, "secrets.json"),
		JSON.stringify({
			"example-org-scrub-pat": "scrub-pat-token",
			"example-org-otp-seed": "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",
			"example-org-scrub-otp-seed": "KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU",
			"example-org-packages": "packages-token"
		})
	);
	const config = {
		listen: `agents:${join(dir, "agents")}`,
		upstream: opts.fakeMcp,
		secrets: { provider: "file" },
		// The tool allowlist: the read/write MCP verbs the guard's refusal tests need, plus
		// the scrub tool (the per-agent catalog appends it for the listed agents only).
		tools: [
			// The scrub tool is a rule like any other (the per-agent catalog decides which
			// sockets SEE it); the router's allowlist must carry it for the listed agents.
			// Both are custom tools (the docs' example carries them the same way).
			{ name: "scrub", mode: "write", custom: true, enabled: true },
			{ name: "otp_status", mode: "read", custom: true, enabled: true },
			{ name: "issue_read", mode: "read" },
			{ name: "list_issues", mode: "read" },
			{ name: "issue_write", mode: "write" },
			{ name: "add_issue_comment", mode: "write" },
			{ name: "create_repository", mode: "write" },
			{ name: "fork_repository", mode: "write" },
			{ name: "actions_run_trigger", mode: "write" },
			{ name: "sub_issue_write", mode: "write" },
			{ name: "minimize_comment", mode: "write" }
		],
		owners: {
			"example-org": {
				username: "example-login",
				read: "cred:example-org-packages",
				write: "cred:example-org-packages",
				images: ["example-image"]
			}
		},
		defaultOwner: "example-org",
		otp: { seed: "cred:example-org-otp-seed", statePath: join(dir, "otp-state.json") },
		scrub: {
			agents: ["repo"], // the OTHER agent is deliberately not listed
			credential: "cred:example-org-scrub-pat",
			otpSeed: "cred:example-org-scrub-otp-seed",
			holdingRepo: "example-org/example-holding",
			protectedRepos: ["example-org/example-infra", "example-org/example-holding"],
			pacingSeconds: 1,
			hourlyWriteCap: 500,
			marginPercent: 1,
			minSeconds: 60,
			onboardingAllowanceSeconds: 600,
			maxSeconds: 3600,
			maxOps: 1000,
			// Short: a crashed attempt's spent reservation must lapse quickly for the test's
			// recovery flows (the slot cools until the expiry it showed, then frees).
			reservationSeconds: 5,
			cooldownSeconds: 1,
			dispatch: [
				{
					repo: "example-org/example-infra",
					workflow: "org-onboarding.yml",
					phase: "walked",
					repoInput: "repos",
					inputs: { dry_run: ["true", "false"] }
				}
			]
		}
	};
	writeFileSync(join(dir, "config.json"), JSON.stringify(config, null, "\t"));
	// The store file exists from the start (a fresh MISSING store re-arms its cooldown on
	// every read, so the first reserve could never pass): an empty state, no cooldown.
	writeScrubFile(join(dir, "scrub-state.json"), emptyScrubState(0), { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });
}

/** The child process env for `dir` (plus the run's own crash points). */
export function daemonEnv(dir: string, extra: Record<string, string> = {}): Record<string, string> {
	return {
		...process.env,
		// The test hooks are armed for every spawned daemon (round-2 review item 6): the
		// crash points, the fake API base and the group-file override only exist here.
		GH_BROKER_SCRUB_TEST_HOOKS: "1",
		// The create attempt's window (design #291 §4, PC) runs to the attempt's time plus
		// this timeout plus 30 s of skew: a wide timeout keeps a crash retry's continuation
		// (a step-boundary wait of up to 30 s) comfortably inside it.
		GH_BROKER_SCRUB_TIMEOUT_MS: "120000",
		GH_BROKER_CONFIG: join(dir, "config.json"),
		GH_BROKER_SECRETS: join(dir, "secrets.json"),
		GH_BROKER_CONFIG_DIR: dir,
		GH_BROKER_GROUP_FILE: join(dir, "group"),
		...extra
	};
}

export interface SpawnOptions {
	dir: string;
	env: Record<string, string>;
	/** The env vars the fake GitHub publishes (the api/mcp urls). */
	fakeApi: string;
	/** How long to wait for the listening marker (ms). */
	deadlineMs?: number;
}

/** Spawn the compiled broker; resolve when it reports listening (or its sockets exist). */
export function spawnDaemon(opts: SpawnOptions): DaemonHandle {
	const child: ChildProcess = spawn(process.execPath, ["dist/index.mjs"], {
		env: {
			...opts.env,
			GH_BROKER_SCRUB_API_BASE_URL: opts.fakeApi,
			GH_BROKER_CATALOG_TIMEOUT_MS: "5000",
			// Generous: a busy pod must not fail the id resolution (the crash tests' settleIds).
			GH_BROKER_SCRUB_ID_TIMEOUT_MS: "20000"
		},
		stdio: ["ignore", "pipe", "pipe"]
	});
	const lines: string[] = [];
	const echo = opts.echo === true;
	child.stdout?.setEncoding("utf8");
	child.stderr?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		lines.push(...chunk.split("\n"));
		if (echo) for (const line of chunk.split("\n")) if (line.trim()) console.error(`daemon: ${line}`);
	});
	child.stderr?.on("data", (chunk: string) => {
		lines.push(...chunk.split("\n"));
		if (echo) for (const line of chunk.split("\n")) if (line.trim()) console.error(`daemon: ${line}`);
	});
	const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
		child.on("exit", (code, signal) => resolve({ code, signal }));
	});
	const sockets = { repo: join(opts.dir, "agents", "repo.sock"), other: join(opts.dir, "agents", "other.sock") };
	const handle: DaemonHandle = {
		dir: opts.dir,
		sockets,
		exited,
		lines,
		kill: async () => {
			if (!child.killed && child.exitCode === null) child.kill("SIGKILL");
			await exited;
		}
	};
	// Wait for the listening marker (or the sockets) before the caller drives it.
	const deadline = Date.now() + (opts.deadlineMs ?? 20_000);
	void (async () => {
		while (Date.now() < deadline) {
			if (existsSync(sockets.repo) && existsSync(sockets.other)) {
				// Wait one poll more: the socket file can exist before listen() finishes the chmod dance.
				await new Promise((r) => setTimeout(r, 100));
				return;
			}
			if (await Promise.race([exited.then(() => true), Promise.resolve(false)])) return;
			await new Promise((r) => setTimeout(r, 50));
		}
	})();
	return handle;
}

/** A raw socket probe: does something LISTEN at the path right now? */
function listening(path: string, timeoutMs = 250): Promise<boolean> {
	return new Promise((resolve) => {
		const sock = connect(path);
		const done = (ok: boolean): void => {
			sock.destroy();
			resolve(ok);
		};
		sock.once("connect", () => done(true));
		sock.once("error", () => done(false));
		setTimeout(() => done(false), timeoutMs);
	});
}

/** Await the daemon's LISTENING sockets (a stale socket file from a killed run is not listening). */
export async function awaitSockets(handle: DaemonHandle, deadlineMs = 20_000): Promise<void> {
	const deadline = Date.now() + deadlineMs;
	while (Date.now() < deadline) {
		if ((await listening(handle.sockets.repo)) && (await listening(handle.sockets.other))) return;
		const gone = await Promise.race([handle.exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 50))]);
		if (gone) throw new Error(`the daemon exited before listening:\n${handle.lines.join("\n")}`);
	}
	throw new Error(`the daemon never opened its sockets:\n${handle.lines.join("\n")}`);
}

// ---- The socket MCP client ---------------------------------------------------------------

/** A line-delimited JSON-RPC client over the daemon's unix socket. */
export class SocketClient {
	private sock!: Socket;
	private idc = 0;
	private readonly pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
	private buffer = "";
	readonly seen: string[] = [];

	async connect(path: string): Promise<void> {
		this.sock = connect(path);
		await new Promise<void>((resolve, reject) => {
			this.sock.once("connect", () => resolve());
			this.sock.once("error", (e: Error) => reject(e));
		});
		this.sock.setEncoding("utf8");
		this.sock.on("data", (chunk: string) => {
			this.buffer += chunk;
			let index: number;
			while ((index = this.buffer.indexOf("\n")) >= 0) {
				const line = this.buffer.slice(0, index).trim();
				this.buffer = this.buffer.slice(index + 1);
				if (!line) continue;
				this.seen.push(line);
				try {
					const msg = JSON.parse(line) as { id?: number | string; result?: unknown; error?: unknown };
					if (typeof msg.id === "number" && this.pending.has(msg.id)) {
						const entry = this.pending.get(msg.id)!;
						this.pending.delete(msg.id);
						if (msg.error !== undefined) entry.rej(new Error(JSON.stringify(msg.error)));
						else entry.res(msg.result);
					}
				} catch {
					/* an unparseable line is ignored */
				}
			}
		});
		await this.send("initialize", {
			protocolVersion: "2025-03-26",
			capabilities: {},
			clientInfo: { name: "gh-broker-test", version: "0.0.0" }
		});
		this.notify("notifications/initialized");
	}

	/** Send a tools/call and resolve with the result's text payload. */
	async call(name: string, args: Record<string, unknown>): Promise<unknown> {
		const result = (await this.send("tools/call", { name, arguments: args })) as { content?: Array<{ text?: string }>; isError?: boolean };
		if (result.isError) throw new Error(`the call errored: ${JSON.stringify(result)}`);
		const text = result.content?.find((c) => c.type === "text")?.text ?? "";
		try {
			return JSON.parse(text);
		} catch {
			return text;
		}
	}

	async listTools(): Promise<Array<{ name: string }>> {
		const listed = (await this.send("tools/list", {})) as { tools?: Array<{ name: string }> };
		return listed.tools ?? [];
	}

	private send(method: string, params: unknown): Promise<unknown> {
		return new Promise<unknown>((res, rej) => {
			const id = ++this.idc;
			this.pending.set(id, { res, rej });
			this.sock.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
		});
	}

	private notify(method: string): void {
		this.sock.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
	}

	async close(): Promise<void> {
		await new Promise<void>((resolve) => this.sock.end(() => resolve()));
	}
}
