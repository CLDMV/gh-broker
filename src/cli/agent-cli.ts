/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/agent-cli.ts
 *	@Date: 2026-11-02T09:12:00-08:00 (1793639520)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:17-08:00 (1795935257)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * `gh-broker agent add | remove | list | sync` (#143, contract v2). An agent is a Linux group
 * `gh-broker-agent-<u>` (the registry), one socket per agent in the daemon's agents directory,
 * and an entry in the agent user's Claude Code MCP config: `~/.claude.json`, plus the
 * `.claude.json` in each other Claude config folder the user has (#163). Every effect is injected.
 */
import {
	agentGroup,
	agentsDir,
	assertAgentName,
	CLI_PATH,
	registeredAgents,
	NODE_PATH,
	NPM_INSTALL_COMMAND,
	socketPath,
	versionWarning,
	type Group,
	type RegisteredAgent,
	type UserInfo
} from "./agents.ts";
import {
	applyMcpConfig,
	extraFolders,
	inFolder,
	mcpEntry,
	mcpFileStatus,
	removeMcpConfig,
	SkippedFolder,
	MCP_BACKUP,
	MCP_FILE,
	type FolderIo,
	type McpEntry,
	type Place
} from "./mcp-config.ts";
import { statePathOf, type OtpDeps } from "./otp-cli.ts";
import { addClaudeConfigDirs, type ConfigLayer } from "./config-merge.ts";
import { spendRecentCodes, StateBusy, withoutUser } from "./otp.ts";
import { heldText } from "../lock.ts";
import type { SmokeResult } from "./smoke.ts";

/** The effects the `agent` commands (and the installer's agent step) use. */
export interface AgentDeps extends Pick<
	OtpDeps,
	"log" | "error" | "now" | "readState" | "writeState" | "exclusive" | "versions" | "restart"
> {
	groups: () => Group[];
	userInfo: (user: string) => UserInfo | undefined;
	ensureGroup: (user: string) => void;
	removeGroup: (user: string) => void;
	/** File access, plus how to find an agent's other Claude config folders (all optional). */
	mcpIO: FolderIo;
	writeConfig: (config: ConfigLayer) => void;
	socketExists: (path: string) => boolean;
	/** Whether an installed file (the bridge CLI, the node it runs on) is there. */
	binaryExists: (path: string) => boolean;
	smoke: (socketPath: string) => Promise<Pick<SmokeResult, "tools">>;
}

/** What configuring one folder came to (an `applyMcpConfig` status, or why nothing was written). */
type FolderResult = "created" | "written" | "unchanged" | "unreadable" | "unsafe" | "no-file" | "skipped" | "failed";

/** Run one `agent` subcommand. Returns the exit code; throws on a failure the dispatcher reports. */
export async function agentCommand(command: string, rest: string[], config: ConfigLayer, d: AgentDeps): Promise<number> {
	const { names, noMcp, claudeConfigs } = parseAgentArgs(rest);
	if (claudeConfigs.length && !["add", "sync"].includes(command)) throw new Error("--claude-config only goes with agent add or agent sync");
	if (command === "list") return list(config, d);
	if (command === "sync") {
		if (claudeConfigs.length && names.length !== 1)
			throw new Error("--claude-config needs the agent named: sudo gh-broker agent sync <user> --claude-config <dir>");
		if (claudeConfigs.length) {
			assertAgentName(names[0]);
			if (!registry(d).some((a) => a.user === names[0])) throw new Error(`"${names[0]}" is not a registered agent`);
			config = rememberFolders(config, names[0]!, claudeConfigs, d);
		}
		return sync(config, names[0], noMcp, d);
	}
	if (names.length !== 1) throw new Error(`name the agent user: sudo gh-broker agent ${command} <user>`);
	if (command === "add") {
		assertAgentName(names[0]);
		if (!d.userInfo(names[0]!))
			throw new Error(
				`user "${names[0]}" does not exist; create it first (the installer can: sudo gh-broker install --agent-user ${names[0]} --create-agent-user)`
			);
		if (claudeConfigs.length) {
			// Refuse before saving: add's MCP config needs the bridge binaries (see add), and a command
			// that dies must not leave the folders remembered for an agent it never registered.
			if (!noMcp) assertBridgeBinaries(d);
			config = rememberFolders(config, names[0]!, claudeConfigs, d);
		}
		return add(config, names[0]!, noMcp, d);
	}
	return remove(config, names[0]!, d);
}

/** Split `agent` arguments into names and flags; `--claude-config <dir>` (or `=<dir>`) is repeatable. */
function parseAgentArgs(rest: string[]): { names: string[]; noMcp: boolean; claudeConfigs: string[] } {
	const names: string[] = [];
	const claudeConfigs: string[] = [];
	let noMcp = false;
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i]!;
		if (a === "--no-mcp-config") noMcp = true;
		else if (a === "--claude-config" || a.startsWith("--claude-config=")) {
			const dir = a === "--claude-config" ? rest[++i] : a.slice("--claude-config=".length);
			if (!dir?.startsWith("/")) throw new Error("--claude-config takes an absolute folder: --claude-config /path/to/claude-config");
			claudeConfigs.push(dir.replace(/(.)\/+$/, "$1"));
		} else if (a.startsWith("-")) throw new Error(`unknown flag: ${a}`);
		else names.push(a);
	}
	return { names, noMcp, claudeConfigs };
}

/** Add `dirs` to `user`'s saved Claude config folders and write the broker config. Returns the new config. */
function rememberFolders(config: ConfigLayer, user: string, dirs: string[], d: AgentDeps): ConfigLayer {
	const next = { ...config, claudeConfigDirs: addClaudeConfigDirs(config.claudeConfigDirs, { [user]: dirs }) };
	d.writeConfig(next);
	d.log(`${user}: Claude config folders kept in the broker config: ${next.claudeConfigDirs[user]!.join(", ")}`);
	return next;
}

const registry = (d: Pick<AgentDeps, "groups">): RegisteredAgent[] => registeredAgents(d.groups());

/** The MCP entries run the global CLI on the maintained node; throw naming the missing one when either is missing. */
export function assertBridgeBinaries(d: Pick<AgentDeps, "binaryExists">): void {
	const missing = [CLI_PATH, NODE_PATH].find((p) => !d.binaryExists(p));
	if (missing !== undefined)
		throw new Error(
			`the MCP entry would run ${NODE_PATH} ${CLI_PATH} connect, but ${missing} is not there. Get one with: ${NPM_INSTALL_COMMAND}`
		);
}

const BAD = ["failed", "unsafe", "unreadable"];

/**
 * Write (or, with `noMcp`, just print) one agent's MCP config and explain the restart. Shared with
 * the installer. Returns the lines it logged through `d.log`.
 */
export function configureMcp(user: string, config: ConfigLayer, d: AgentDeps, { noMcp = false }: { noMcp?: boolean } = {}): FolderResult {
	const dir = agentsDir(config.listen);
	const entry = mcpEntry(user, dir);
	let info: UserInfo | undefined;
	let why = " (no such user)";
	try {
		info = d.userInfo(user);
		if (info) why = " (--no-mcp-config)";
	} catch (err) {
		// The lookup is only needed for the MCP entry, so the caller goes on (add still restarts, sync does the rest).
		if (!noMcp) {
			d.error(
				`${user}: ${(err as Error).message}, so the MCP config was not written; run "sudo gh-broker agent sync ${user}" once the lookup works.`
			);
			return "failed";
		}
		d.error(`${user}: ${(err as Error).message}`);
		why = " (--no-mcp-config)";
	}
	if (noMcp || !info) {
		d.log(`${user}: not writing the MCP config${why}. Add this under "mcpServers" in the user's ~/.claude.json:`);
		d.log(JSON.stringify({ github: entry }, null, "\t"));
		return "skipped";
	}
	// The entries run the global CLI on the maintained node; writing them without either binary
	// would leave the agent a config that can't start its bridge.
	assertBridgeBinaries(d);
	const home = configureFolder(user, { folder: info.home, saved: false }, info, dir, entry, d);
	let worst = home;
	for (const place of extraFolders(info, d, config, user)) {
		const r = configureFolder(user, place, info, dir, entry, d);
		if (BAD.includes(r) && !BAD.includes(worst)) worst = r;
	}
	d.log(
		`${user}: restart the user's running Claude sessions to pick it up. If a running session overwrites the file, "sudo gh-broker agent sync ${user}" puts it back.`
	);
	return worst;
}

/**
 * Write the entry in one folder's `.claude.json` and log the outcome. The home directory's file is
 * created when missing; another folder is only updated when it already has one, since Claude
 * Code writes that file itself in any folder it uses.
 */
function configureFolder(user: string, place: Place, info: UserInfo, dir: string, entry: McpEntry, d: AgentDeps): FolderResult {
	const { folder } = place;
	const isHome = folder === info.home;
	const file = isHome ? "the user's ~/.claude.json" : `${folder}/${MCP_FILE}`;
	const where = isHome ? "" : ` in ${folder}/${MCP_FILE}`;
	let r: ReturnType<typeof applyMcpConfig> | { status: "no-file"; path?: undefined; reason?: undefined; key?: undefined };
	try {
		r = inFolder(place, info, d, (io) =>
			applyMcpConfig({ folder, user, dir, owner: { uid: info.uid, gid: info.gid }, create: isHome }, io)
		) ?? { status: "no-file" };
	} catch (err) {
		if (err instanceof SkippedFolder) {
			d.error(`${user}: skipped ${err.message}`);
			return "skipped";
		}
		// Root is working in a folder the agent owns, so a write can fail on anything the agent puts
		// in the way (a directory where the backup goes). Report it; it must not stop the caller.
		d.error(`${user}: could not write the MCP config${where}: ${(err as Error).message}. Add this under "mcpServers" in ${file} by hand:`);
		d.log(JSON.stringify({ github: entry }, null, "\t"));
		return "failed";
	}
	if (r.status === "no-file") return "no-file";
	if (r.status === "unsafe") {
		d.error(
			`${user}: ${r.reason}, so it was left alone (root won't read or replace it). Make it a plain file the user owns and run "sudo gh-broker agent sync ${user}", or add this under "mcpServers" by hand:`
		);
		d.log(JSON.stringify({ github: entry }, null, "\t"));
		return "unsafe";
	}
	if (r.status === "unreadable") {
		d.log(`${user}: ${r.path} is not valid JSON, so it was left alone. Add this under "mcpServers" by hand:`);
		d.log(JSON.stringify({ github: entry }, null, "\t"));
		return "unreadable";
	}
	d.log(
		`${user}: MCP config ${r.status === "unchanged" ? "already up to date" : r.status} in ${r.path} (entry "${r.key}")${r.status === "written" ? `; previous file saved as ${MCP_BACKUP}` : ""}`
	);
	return r.status;
}

/** Smoke-test one agent's socket; logs the result and returns whether it answered. */
export async function smokeAgent(user: string, config: ConfigLayer, d: Pick<AgentDeps, "smoke" | "log" | "error">): Promise<boolean> {
	const sock = socketPath(agentsDir(config.listen), user);
	try {
		const r = await d.smoke(sock);
		d.log(`${user}: broker answered on ${sock} (${r.tools.length} tools)`);
		return true;
	} catch (err) {
		d.error(`${user}: smoke test failed on ${sock}: ${(err as Error).message}\n  check: journalctl -u gh-broker -n 30 --no-pager`);
		return false;
	}
}

/** `user` is a valid name and an existing user (agentCommand checks both before it saves anything). */
async function add(config: ConfigLayer, user: string, noMcp: boolean, d: AgentDeps): Promise<number> {
	// Before the group exists: a refusal must leave nothing half-registered (an agent with no MCP
	// entry and no restart).
	if (!noMcp) assertBridgeBinaries(d);
	d.ensureGroup(user);
	d.log(`${user}: registered (group ${agentGroup(user)})`);
	configureMcp(user, config, d, { noMcp });
	d.restart();
	return (await smokeAgent(user, config, d)) ? 0 : 1;
}

function remove(config: ConfigLayer, user: string, d: AgentDeps): number {
	assertAgentName(user);
	if (!registry(d).some((a) => a.user === user)) throw new Error(`"${user}" is not a registered agent`);
	// The group and the restart go first: they are what close the agent's socket, so nothing the
	// agent can do to its own home directory (which the MCP cleanup below edits) can stop that.
	d.removeGroup(user);
	d.log(`${user}: unregistered (group ${agentGroup(user)} emptied; it is kept so its id is never given to another agent)`);
	d.restart();
	d.log("service restarted");
	let info: UserInfo | undefined;
	try {
		info = d.userInfo(user);
	} catch (err) {
		// Only the MCP entries need it; the rest of the removal goes on.
		d.error(
			`${user}: ${(err as Error).message}, so the MCP entries were not removed. The agent is unregistered anyway; remove them by hand.`
		);
	}
	if (info) {
		const dir = agentsDir(config.listen);
		for (const place of [{ folder: info.home, saved: false }, ...extraFolders(info, d, config, user)]) {
			const { folder } = place;
			const isHome = folder === info.home;
			try {
				const r = inFolder(place, info, d, (io) => removeMcpConfig({ folder, dir, uid: info.uid }, io));
				if (!r || (!isHome && r.status === "no-file")) continue;
				const what = {
					removed: `removed the broker entry from ${r.path} (backup: ${MCP_BACKUP})`,
					absent: `no broker entry in ${r.path}`,
					"no-file": `no ${MCP_FILE} to edit`,
					unreadable: `${r.path} is not valid JSON, so it was left alone`,
					unsafe: `${r.reason}, so it was left alone`
				};
				d.log(`${user}: ${what[r.status]}`);
			} catch (err) {
				if (err instanceof SkippedFolder) {
					d.error(`${user}: skipped ${err.message}`);
					continue;
				}
				d.error(
					`${user}: could not remove the broker entry from ${folder}/${MCP_FILE}: ${(err as Error).message}. The agent is unregistered anyway; remove the entry by hand.`
				);
			}
		}
	}
	if (config.claudeConfigDirs?.[user]) {
		try {
			const { [user]: _gone, ...rest } = config.claudeConfigDirs;
			d.writeConfig({ ...config, claudeConfigDirs: rest });
			d.log(`${user}: saved Claude config folders removed from the broker config`);
		} catch (err) {
			d.error(`${user}: could not update the broker config: ${(err as Error).message}. Remove claudeConfigDirs.${user} from it by hand.`);
		}
	}
	try {
		const statePath = statePathOf(config);
		// What it prints comes after the lock is released.
		const say: Array<() => void> = [];
		const clear = (): void => {
			const read = d.readState(statePath);
			if (read.status === "ok" && Object.hasOwn(read.state.users, user)) {
				d.writeState(statePath, spendRecentCodes(withoutUser(read.state, user), d.now()));
				say.push(() => d.log(`${user}: cleared from ${statePath}`));
			} else if (read.status === "corrupt") {
				say.push(() => d.error(`${statePath} is corrupt, so ${user}'s entry was not cleared; run "sudo gh-broker otp unlock --all"`));
			}
		};
		if (d.exclusive) d.exclusive(statePath, clear);
		else clear();
		for (const f of say) f();
	} catch (err) {
		// The agent is already unregistered and its socket closed; a leftover entry is harmless.
		if (err instanceof StateBusy) {
			d.error(`${user}: lock state not cleared: ${heldText(err.path, err.holder)} "sudo gh-broker otp unlock ${user}" clears it later.`);
			return 0;
		}
		d.error(`${user}: lock state not cleared: ${(err as Error).message}. "sudo gh-broker otp unlock ${user}" clears it later.`);
	}
	return 0;
}

function list(config: ConfigLayer, d: AgentDeps): number {
	const dir = agentsDir(config.listen);
	const agents = registry(d);
	if (agents.length === 0) d.log("no agents registered (add one with: sudo gh-broker agent add <user>)");
	for (const a of agents) {
		const sock = socketPath(dir, a.user);
		let info: UserInfo | undefined;
		let mcp = "no such user";
		try {
			info = d.userInfo(a.user);
		} catch (err) {
			mcp = `can't read (${(err as Error).message})`; // one agent's lookup must not hide the others
		}
		if (info) {
			try {
				mcp = mcpFileStatus({ folder: info.home, user: a.user, dir, uid: info.uid }, d.mcpIO);
			} catch (err) {
				mcp = `can't read (${(err as Error).message})`; // one agent's file must not hide the others
			}
			const others: string[] = [];
			for (const place of extraFolders(info, d, config, a.user)) {
				const { folder } = place;
				let status: string | null | undefined;
				try {
					status = inFolder(place, info, d, (io) => mcpFileStatus({ folder, user: a.user, dir, uid: info.uid, ifAbsent: null }, io));
				} catch (err) {
					status = err instanceof SkippedFolder ? `skipped (${err.message})` : `can't read (${(err as Error).message})`;
				}
				if (status) others.push(`${folder}: ${status}`);
			}
			if (others.length) mcp += ` (${others.join(", ")})`;
		}
		d.log(
			`${a.user}  ${sock}  socket: ${d.socketExists(sock) ? "yes" : "no"}  mcp: ${mcp}${a.complete ? "" : "  (group members incomplete; run agent add)"}`
		);
	}
	const warn = versionWarning(d.versions().pkg, d.versions().deployed);
	if (warn) d.error(warn);
	return 0;
}

function sync(config: ConfigLayer, only: string | undefined, noMcp: boolean, d: AgentDeps): number {
	const agents = registry(d).map((a) => a.user);
	if (only) {
		assertAgentName(only);
		if (!agents.includes(only)) throw new Error(`"${only}" is not a registered agent`);
	}
	let ok = true;
	for (const user of only ? [only] : agents) if (BAD.includes(configureMcp(user, config, d, { noMcp }))) ok = false;
	return ok ? 0 : 1;
}
