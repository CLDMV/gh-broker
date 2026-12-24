/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/cli.ts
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
 * The `gh-broker` command's dispatcher: `otp ...`, `agent ...` (including `agent reconnect`),
 * `upgrade`, `connect` — and `install`, which src/bin/gh-broker.ts hands to the installer before
 * it gets here. Root check, config read and error reporting live here; the commands are in
 * otp-cli.ts, agent-cli.ts, reconnect.ts, upgrade.ts and connect.ts.
 */
import { otpCommand, type OtpDeps } from "./otp-cli.ts";
import { agentCommand, type AgentDeps } from "./agent-cli.ts";
import { lockClearCommand, scrubCommand, scrubHelp, waive, type ScrubDeps } from "./scrub.ts";
import { RECONNECT_HELP, reconnect, type ReconnectDeps } from "./reconnect.ts";
import { UPGRADE_HELP, upgradeCommand, type UpgradeDeps } from "./upgrade.ts";
import { CONNECT_HELP, runBridge, type ConnectDeps } from "./connect.ts";
import type { ConfigLayer } from "./config-merge.ts";

/** Every effect the `gh-broker` CLI uses: every command set's effects, plus the root check and the config read. */
export interface CliDeps extends OtpDeps, AgentDeps, ScrubDeps, ReconnectDeps, UpgradeDeps {
	isRoot: () => boolean;
	/** The real place the config path means right now (see resolveWriteTarget). */
	configPlace?: () => string;
	/** `place` is what {@link CliDeps.configPlace} gave earlier in this run; without one the config path is used. */
	readConfig: (place?: string) => ConfigLayer;
	writeConfig: (config: ConfigLayer, place?: string) => void;
	/** The `connect` bridge's own effects (see ConnectDeps): it runs as the agent user, before the root gate. */
	connectDeps: ConnectDeps;
}

export const USAGE = `Usage: sudo gh-broker <command>

Commands:
  install [flags]            install or upgrade the broker (see: gh-broker install --help)
  upgrade [flags]            npm install, then the new binary's install with these flags, then agent reconnect
                             (--version <v> (semver), --force, --no-reconnect; other flags pass through to install)
  agent add <user>           register an agent user: group, MCP config, restart, smoke test (--no-mcp-config to skip the config)
                             --claude-config <dir>: another Claude config folder it uses outside its home (repeatable, also on sync)
  agent remove <user>        unregister an agent: empty its group, restart, MCP entry, lock state
  agent list                 each agent, its socket, and whether its MCP config points at it
  agent sync [<user>]        re-apply the MCP config for one agent or all
  agent reconnect [<user>]   send "/mcp reconnect <key>" to the agent's running Claude Code sessions that need it (--dry-run lists them)
  otp status [<user>] [--json]
                             lock state per agent
  otp list [--json]          who is locked out now, and the command that clears each
  otp unlock <user>|--all    clear an agent's lockout and hard lock (--all: everyone)
  otp rotate                 make a new OTP seed, store it, show it once, restart the service
  otp setup --scrub          make the scrub seed (its own "gh-broker SCRUB" authenticator
                             entry), store it, show it once, restart the service
  scrub reset                move the scrub state aside and start fresh (a fresh cooldown runs)
  scrub import <file>        restore a moved-aside scrub state file (a fresh cooldown runs)
  scrub resume <chain> --accept-shift | --after-squat | --after-batch
                             clear a halted chain's halt (--after-batch lifts only the batch halts)
  scrub resolve <chain> <record> --adopted <node id> | --not-transferred
                             settle a pending transfer record (\`resolve <chain> claim\` clears a wedging claim)
  scrub waive <chain> <kind> <item> --reason <text>
                             waive a restore item that failed with a 403, a mapping failure or a protected environment
  scrub lock-clear <scrubId> clear a holding lock a dead scrub left behind (refused while holding has issues)
  scrub retire <chain>       abandon a scrub cycle: the chain goes to aborted, the guard lifts
  scrub show-archive <chain> print the chain's issue archive
  scrub show-snapshot <chain>
                             print the chain's settings snapshot (kinds only, no values)
  scrub batch-revoke <grantId>
                             end one batch grant
  connect <socket>           stdio bridge to an agent socket (runs as the agent user; the MCP entry uses it)`;

const COMMANDS: Record<string, string[]> = {
	otp: ["unlock", "status", "list", "rotate", "setup"],
	agent: ["add", "remove", "list", "sync", "reconnect"],
	scrub: ["reset", "import", "resume", "resolve", "waive", "lock-clear", "retire", "show-archive", "show-snapshot", "batch-revoke"],
	upgrade: [],
	connect: []
};

/**
 * @param argv  arguments after the program name, e.g. ["otp", "unlock", "repo"]
 * @param d     injected effects (see src/cli/real-deps.ts realDeps)
 * @returns the process exit code
 */
export async function runCli(argv: string[], d: CliDeps): Promise<number> {
	const [group, command, ...rest] = argv;
	if (group === undefined || group === "-h" || group === "--help" || group === "help") {
		d.log(USAGE);
		return 0;
	}
	// `connect` is the MCP entry's bridge: it runs as the agent user (never root) and reads no
	// config, so it short-circuits here like the help requests do.
	if (group === "connect") {
		if (command !== undefined && [command, ...rest].some((a) => a === "-h" || a === "--help")) {
			d.log(CONNECT_HELP);
			return 0;
		}
		return runBridge(command === undefined ? [] : [command, ...rest], d.connectDeps);
	}
	// `upgrade` takes its flags as [command, ...rest]; the rest take a subcommand name.
	if (group !== "upgrade" && !COMMANDS[group]?.includes(command as string)) {
		d.error(`gh-broker: unknown command "${argv.join(" ")}"\n${USAGE}`);
		return 2;
	}
	// --help works without root and without a readable config: it only prints (anywhere among
	// the flags — "upgrade --force --help" is a help request too).
	if (group === "upgrade" && [command, ...rest].some((a) => a === "-h" || a === "--help")) {
		d.log(UPGRADE_HELP);
		return 0;
	}
	// A scrub command's help is printed before anything runs: scrub commands act on the live
	// store, so a `--help` must never reach one.
	if (group === "scrub" && rest.some((a) => a === "-h" || a === "--help")) {
		d.log(scrubHelp(command!));
		return 0;
	}
	if (group === "agent" && command === "reconnect" && rest.some((a) => a === "-h" || a === "--help")) {
		d.log(RECONNECT_HELP);
		return 0;
	}
	const name = command === undefined ? group : `${group} ${command}`;
	if (!d.isRoot()) {
		d.error(`gh-broker ${name}: must run as root: sudo gh-broker ${name}`);
		return 1;
	}
	// A command that changes the config works out its real place once, before the read, and uses it for the read and
	// the write, so a link changed in between can't put one file's content over another (#442). A place that can't
	// be worked out only stops the write: the rest of the command (closing an agent's socket) still runs.
	const changes = group === "agent" && ["add", "remove", "sync"].includes(command!);
	let place: string | undefined;
	let noPlace: Error | undefined;
	if (changes) {
		try {
			place = d.configPlace?.();
		} catch (err) {
			noPlace = err as Error;
		}
	}
	let config: ConfigLayer;
	try {
		config = d.readConfig(place);
	} catch (err) {
		d.error(`gh-broker ${name}: cannot read the broker config: ${(err as Error).message}`);
		return 1;
	}
	try {
		if (group === "upgrade") return upgradeCommand(command === undefined ? rest : [command, ...rest], config, d);
		if (group === "agent" && command === "reconnect") return reconnect(rest, config, d);
		if (group === "scrub") {
			// lock-clear checks the LIVE holding count and waive's walked→restored updates
			// the SCRUB-LOCK.json marker (a GitHub read/write), so both run async.
			if (command === "lock-clear") return await lockClearCommand(rest, config, d);
			if (command === "waive") return await waive(rest, config, d);
			return await scrubCommand(command!, rest, config, d);
		}
		if (group === "otp") return await otpCommand(command!, rest, config, d);
		const writeConfig = (next: ConfigLayer): void => {
			if (noPlace) throw noPlace;
			d.writeConfig(next, place);
		};
		return await agentCommand(command!, rest, config, changes ? { ...d, writeConfig } : d);
	} catch (err) {
		d.error(`gh-broker ${name}: ${(err as Error).message}`);
		return 1;
	}
}
