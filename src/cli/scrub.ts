/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/scrub.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:40:28-08:00 (1796193628)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * `sudo gh-broker scrub reset | import <file>` (design #291 §3a/§8): the root-side half of
 * the scrub store. Reset moves the current store aside and starts fresh; import restores a
 * moved-aside (or otherwise exported) store. Each starts a fresh cooldown, recorded in the
 * store file — the actions that consume it land with the reservation slice. Both refuse to
 * run while the broker is mid-write (a compare-and-swap on the file's signature), so a
 * CLI edit can never clobber a state the daemon just replaced.
 */

import type { ConfigLayer } from "./config-merge.ts";
import { randomBytes } from "node:crypto";
import { SCRUB_DEFAULTS } from "../core/config.ts";
import { fileSignature, StateBusy, writeFileAtomic, type AtomicWriteIo } from "./otp.ts";
import { appendManualLine, manualEntry } from "../append-owned.ts";
import { cleanHaltText, escapeText, sentence } from "../escape-text.ts";
import { readdirSync } from "node:fs";
import {
	archiveFileName,
	archiveNotice,
	asideFiles,
	asidePath,
	clockHint,
	lockedState,
	type LockRefusal,
	type ScrubFileReading
} from "../scrub/store.ts";
import { requireLock } from "../lock.ts";
import { aheadLines, type OtpDeps } from "./otp-cli.ts";

export { appendManualLine };
import { scrubStatePath } from "../scrub/paths.ts";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chainOver, closeOpenSessions, endChain, endGrants } from "../scrub/reservations.ts";
import { asRecord, phaseStep, type ArchiveIdentity, type ChainPhase } from "../scrub/types.ts";
import type { HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import { errMessage, errnoCode, errStatus, isChainArchive } from "../scrub/narrow.ts";
import { advance, requireReadableKinds } from "../scrub/service.ts";
import { emptyScrubState, type ChainRecord, type HaltRecord, type ScrubState } from "../scrub/types.ts";

/** What each scrub command takes: how many words, which flags take a value, which are switches. */
const COMMAND_FORMS: Record<string, { words: number; values: string[]; switches: string[]; usage: string; summary: string }> = {
	reset: {
		words: 0,
		values: [],
		switches: ["--clock"],
		usage: "reset [--clock]",
		summary:
			"Move the scrub state aside and start fresh (a fresh cooldown runs). --clock takes the clock's time: put the clock right first."
	},
	import: {
		words: 1,
		values: [],
		switches: ["--clock"],
		usage: "import <file> [--clock]",
		summary: "Restore a moved-aside scrub state file (a fresh cooldown runs). --clock takes the clock's time: put the clock right first."
	},
	resume: {
		words: 1,
		values: [],
		switches: ["--accept-shift", "--after-squat", "--after-batch"],
		usage: "resume <chain> --accept-shift | --after-squat | --after-batch",
		summary: "Clear a halted chain's halt (--after-batch lifts only the batch halts)."
	},
	resolve: {
		words: 2,
		values: ["--adopted"],
		switches: ["--not-transferred"],
		usage: "resolve <chain> <record> --adopted <node id> | --not-transferred   (or: resolve <chain> claim)",
		summary: "Settle a pending transfer record; `resolve <chain> claim` clears a wedging claim."
	},
	waive: {
		words: 3,
		values: ["--reason"],
		switches: [],
		usage: "waive <chain> <kind> <item> --reason <text>",
		summary: "Waive a restore item that failed with a 403, a mapping failure or a protected environment (quote the reason)."
	},
	"lock-clear": {
		words: 1,
		values: [],
		switches: [],
		usage: "lock-clear <scrubId>",
		summary: "Clear a holding lock a dead scrub left behind (refused while holding has issues)."
	},
	retire: {
		words: 1,
		values: [],
		switches: [],
		usage: "retire <chain>",
		summary: "Abandon a scrub cycle: the chain goes to aborted, the guard lifts."
	},
	"show-archive": { words: 1, values: [], switches: [], usage: "show-archive <chain>", summary: "Print the chain's issue archive." },
	"show-snapshot": {
		words: 1,
		values: [],
		switches: [],
		usage: "show-snapshot <chain>",
		summary: "Print the chain's settings snapshot, variable values and webhook URLs included."
	},
	"batch-revoke": { words: 1, values: [], switches: [], usage: "batch-revoke <grantId>", summary: "End one batch grant." }
};

/** The usage text `scrub <command> --help` prints (nothing else runs). */
export function scrubHelp(command: string): string {
	const form = COMMAND_FORMS[command];
	return form ? `Usage: sudo gh-broker scrub ${form.usage}\n\n${form.summary}` : `gh-broker: unknown scrub command "${command}"`;
}

/** What parseArgs returns: the command's words and flag values, in whatever order they were typed. */
interface ParsedArgs {
	words: string[];
	values: Record<string, string>;
	switches: Set<string>;
}

/**
 * Parse a scrub command's arguments, before it reads or writes anything. Refused: a flag it
 * doesn't know, a flag given twice, a flag that needs a value and has none (no next
 * argument, an empty one, or one that is another flag; `--adopted` takes a node id, which
 * never starts with `-`), and words beyond the command's own. The result is the only thing
 * a command reads its arguments from: a flag's value is never one of its words, and the
 * flags may come before or after them. A command's missing words keep their own messages.
 */
function parseArgs(command: string, rest: string[]): ParsedArgs {
	const form = COMMAND_FORMS[command];
	const parsed: ParsedArgs = { words: [], values: {}, switches: new Set() };
	if (!form) return parsed;
	const usage = `usage: sudo gh-broker scrub ${form.usage}`;
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i]!;
		if (!arg.startsWith("-")) {
			if (parsed.words.length >= form.words) throw new Error(`unexpected extra argument "${arg}" — ${usage}`);
			parsed.words.push(arg);
			continue;
		}
		const takesValue = form.values.includes(arg);
		if (!takesValue && !form.switches.includes(arg)) throw new Error(`unknown flag "${arg}" — ${usage}`);
		if (arg in parsed.values || parsed.switches.has(arg)) throw new Error(`${arg} was given twice — ${usage}`);
		if (!takesValue) {
			parsed.switches.add(arg);
			continue;
		}
		const value = rest[++i];
		if (value === undefined || value.trim() === "" || value.startsWith("--") || (arg === "--adopted" && value.startsWith("-")))
			throw new Error(`${arg} needs a value — ${usage}`);
		parsed.values[arg] = value;
	}
	return parsed;
}

/**
 * `sudo gh-broker scrub resume <chain> --accept-shift | --after-squat` (design #291 §4c,
 * Halt and resume): the only recovery after the delete. --accept-shift applies the halt's
 * shift — a foreign issue or a 410 moves nextNumber past it and raises offset by one; our
 * own issue that landed on another number is recorded as the pending action intended, with
 * offset = landed − original and nextNumber = landed + 1. --after-squat clears a squatter
 * halt once a human has removed the squatter. Either way the mapping goes to manual.md.
 */
async function resume(rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
	const args = parseArgs("resume", rest);
	const chainName = args.words[0];
	const acceptShift = args.switches.has("--accept-shift");
	const afterSquat = args.switches.has("--after-squat");
	const afterBatch = args.switches.has("--after-batch");
	const modes = [acceptShift, afterSquat, afterBatch].filter(Boolean).length;
	if (!chainName || modes !== 1)
		throw new Error("name the chain and one mode: sudo gh-broker scrub resume <chain> --accept-shift | --after-squat | --after-batch");
	const path = scrubStatePath(config);
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw unreadable(path, reading);
	const matches = Object.values(reading.state.scrubs).flatMap((s) =>
		s.chains.filter((c) => c.oldName.toLowerCase() === chainName.toLowerCase()).map((c) => ({ scrub: s, chain: c }))
	);
	const live = matches.filter((m) => m.chain.phase !== "finished" && m.chain.phase !== "aborted");
	if (live.length === 0) throw new Error(`no unfinished chain at ${chainName} in the scrub store (a finished or aborted chain is history)`);
	if (live.length > 1) throw new Error(`${live.length} unfinished chains at ${chainName} — name them apart or retire one first`);
	const { scrub, chain } = live[0]!;
	if (!chain.halt) throw new Error(`the chain at ${chainName} is not halted`);
	const halt = chain.halt;
	let updated: typeof chain;
	let shiftLine: string | undefined;
	if (afterBatch) {
		// --after-batch (design #291 §3c): removes the chain's `batch-refused` and
		// `batch-identity` halt reasons only — halts accumulate, so any other reason keeps
		// the chain halted. For `batch-identity` it first re-reads the repo at the chain's
		// recorded name and refuses unless the id and canonical name match the chain's
		// record (the old id before the delete, the proven new id after it). It lists
		// every reason it removes.
		const all = [chain.halt, ...(chain.haltMore ?? [])].filter((h): h is HaltRecord => h !== null && h !== undefined);
		const batchHalts = all.filter((h) => h.kind === "batch-refused" || h.kind === "batch-identity");
		if (batchHalts.length === 0)
			throw new Error(
				`the chain at ${chainName} carries no batch halt (${chain.halt?.kind ?? "none"}${(chain.haltMore ?? []).length > 0 ? ` + ${(chain.haltMore ?? []).length} more` : ""}); --after-batch is not its recovery`
			);
		if (batchHalts.some((h) => h.kind === "batch-identity")) {
			const expectedId = chain.delete.confirmed !== null ? chain.newId : chain.oldId;
			const still = await d.identity(chain.oldName);
			if (!still || still.id !== expectedId || still.fullName.toLowerCase() !== chain.oldName.toLowerCase())
				throw new Error(
					`the repo at ${chain.oldName} does not match the chain's record (expected id ${expectedId}${still ? `, got id ${still.id} at ${still.fullName}` : ", none there"}) — the ground has not moved back; --after-batch refuses`
				);
		}
		const remaining = all.filter((h) => !(h.kind === "batch-refused" || h.kind === "batch-identity"));
		updated = { ...chain, halt: remaining[0] ?? null, haltMore: remaining.slice(1) };
		const chains = scrub.chains.map((c) => (c === chain ? updated : c)); // by identity
		saveWithLine(
			d,
			config,
			path,
			{ ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } },
			seen,
			`${chain.oldName}: the batch halt(s) lifted (${batchHalts.map((h) => h.kind).join(", ")}); ${remaining.length} halt(s) remain`
		);
		d.log(
			`resumed ${chainName}: removed ${batchHalts.map((h) => h.kind).join(", ")}${remaining.length > 0 ? `; ${remaining.length} halt(s) remain (the chain stays halted)` : "; the chain is unhalted"}.`
		);
		return 0;
	}
	if (afterSquat) {
		// M2: a batch-kind primary is --after-batch's recovery, never this one.
		if (halt.kind === "batch-refused" || halt.kind === "batch-identity")
			throw new Error(`the halt at ${chainName} is a batch halt (${halt.kind}); resume --after-batch is its recovery`);
		if (halt.kind !== "squat")
			throw new Error(`the halt at ${chainName} is not a squatter halt (${halt.kind}); --accept-shift is the recovery`);
		// PC (design #291 §4c): the recovery checks the name is actually free — a human
		// deleted the repo at the name. While it still resolves there is nothing to resume
		// past, and the next attempt would halt again. A create-quieting halt is the
		// exception (round-5 M1, carried as the halt's own label): the repo at the name IS
		// the broker's own proven repo — the resume checks it is still the recorded new id,
		// clears the halt, and the next repo_create adopts it and re-runs the quieting.
		const quieting = halt.label === "create-quieting";
		const still = await d.identity(chain.oldName);
		if (quieting && (!still || still.id !== chain.newId))
			throw new Error(
				`the repo at ${chain.oldName} is not the chain's proven repo (id ${chain.newId}) — the quieting halt's recovery no longer applies; retire the chain and scrub again`
			);
		if (!quieting && still)
			throw new Error(`the repo at ${chain.oldName} (id ${still.id}) is still there — delete it first, then resume --after-squat`);
		// M2: halts accumulate — the next remaining halt becomes the primary, like
		// --after-batch promotes its remainder.
		const remaining = chain.haltMore ?? [];
		updated = { ...chain, halt: remaining[0] ?? null, haltMore: remaining.slice(1) };
	} else {
		if (halt.kind === "batch-refused" || halt.kind === "batch-identity")
			throw new Error(`the halt at ${chainName} is a batch halt (${halt.kind}); resume --after-batch is its recovery`);
		if (halt.kind === "squat")
			throw new Error(`the halt at ${chainName} is a squatter halt; remove the squatter, then resume --after-squat`);
		// The shift accumulates (design #291 §4c, Halt and resume): a foreign issue or a
		// 410 adds one to the chain's offset; our own issue landing elsewhere sets it to
		// landed − original, which is the accumulated total after a clean sequence.
		const offset = halt.kind === "shift" ? halt.landed! - halt.originalNumber! : chain.offset + 1;
		const nextNumber = halt.kind === "shift" ? halt.landed! + 1 : halt.expected! + 1;
		const movedOut = { ...chain.movedOut };
		const rebuilt = { ...chain.rebuilt };
		let foreign: ChainRecord["foreign"] = [...(chain.foreign ?? [])];
		if (halt.kind === "shift") {
			// The landed issue is recorded as the pending action intended (design #291 §4c).
			// A transfer back keeps the issue's node: the map's entry (keyed by the holding
			// node id) records the landing, with the record's own creation time preserved.
			// A rebuild's landing is a NEW node: it goes in the rebuilt map and the original
			// node in holding is marked rebuilt-pending. A placeholder is just its node id.
			if (halt.intent === "rebuild") {
				rebuilt[String(halt.originalNumber)] = halt.nodeId!;
				const originalEntry = Object.entries(movedOut).find(([, m]) => m.originalNumber === halt.originalNumber);
				if (originalEntry) movedOut[originalEntry[0]] = { ...originalEntry[1], resolution: "rebuilt-pending", landedNumber: halt.landed };
			} else if (halt.intent === "placeholder") {
				// The placeholder's node goes to the chain's placeholders (below).
			} else {
				const existing = Object.entries(movedOut).find(([, m]) => m.originalNumber === halt.originalNumber);
				delete movedOut[`pending:${halt.nodeId}`];
				movedOut[halt.nodeId!] = {
					...(existing?.[1] ?? {}),
					originalNumber: halt.originalNumber!,
					resolution: "transferred-back",
					landedNumber: halt.landed
				};
			}
		} else {
			// The foreign node is recorded durably (design #291 §4c: "the foreign node is
			// recorded"), so the record survives the halt's clearing. A `gone` number has
			// no node to name — the record stands without one.
			foreign = [
				...(chain.foreign ?? []),
				...(halt.nodeId !== undefined
					? [{ nodeId: halt.nodeId, number: halt.expected!, at: halt.at }]
					: [{ number: halt.expected!, at: halt.at }])
			];
		}
		const placeholders =
			halt.intent === "placeholder" && halt.kind === "shift" ? [...chain.placeholders, halt.nodeId!] : chain.placeholders;
		// M2: the next remaining halt becomes the primary, like --after-batch.
		const remaining = chain.haltMore ?? [];
		updated = {
			...chain,
			halt: remaining[0] ?? null,
			haltMore: remaining.slice(1),
			offset,
			nextNumber,
			movedOut,
			rebuilt,
			foreign,
			placeholders,
			phase: advance({ ...chain, offset, nextNumber, movedOut, rebuilt, foreign, placeholders }).phase
		};
		shiftLine =
			halt.kind === "shift"
				? `${chain.oldName}: issue #${halt.originalNumber} landed as #${halt.landed} (a shift, the ${halt.intent ?? "action"}'s landing); offset ${offset}, nextNumber ${nextNumber}`
				: `${chain.oldName}: number ${halt.expected} is ${halt.kind === "gone" ? "held by a deleted issue (410)" : `a foreign issue (node ${halt.nodeId})`} — accepted shift +1; offset ${offset}, nextNumber ${nextNumber}`;
	}
	const chains = scrub.chains.map((c) => (c === chain ? updated : c)); // by identity: a finished chain of the same name is left alone
	saveWithLine(
		d,
		config,
		path,
		{ ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } },
		seen,
		shiftLine
	);
	// The resume either clears the halt outright or promotes the next accumulated one
	// (M2): the print names which, so the operator knows a halt is still standing.
	const promoted = updated.halt !== null;
	d.log(
		promoted
			? `resumed ${chainName}: the halt is cleared, but ${cleanHaltText(updated.halt!.reason)} is still standing (the next accumulated halt is now primary)${acceptShift ? `, offset ${updated.offset}, nextNumber ${updated.nextNumber}` : ""}.`
			: `resumed ${chainName}: the halt is cleared${acceptShift ? `, offset ${updated.offset}, nextNumber ${updated.nextNumber}` : ""}.`
	);
	return 0;
}

/**
 * `sudo gh-broker scrub resolve <chain> <record>` (design #291 §4c, the adoption's named
 * recovery): settle an unresolved `pending:<node id>` transfer record once a human has
 * established where the issue is. `--adopted <node id>` records it in holding under the
 * node id the human found; `--not-transferred` drops it (the issue never left the old
 * repo). The walk continues on the next action.
 */
function resolve(rest: string[], config: ConfigLayer, d: ScrubDeps): number {
	const args = parseArgs("resolve", rest);
	const [chainName, record] = args.words;
	const adopted = args.values["--adopted"];
	const notTransferred = args.switches.has("--not-transferred");
	if (!chainName || !record || (record !== "claim" && !adopted && !notTransferred))
		throw new Error(
			"name the chain and the record, and one outcome: sudo gh-broker scrub resolve <chain> <record> --adopted <node id> | --not-transferred (or `resolve <chain> claim` to clear a wedging claim)"
		);
	if (adopted && notTransferred) throw new Error("give one outcome: --adopted <node id> or --not-transferred");
	if (record === "claim" && (adopted || notTransferred))
		throw new Error("`resolve <chain> claim` clears a claim and takes no outcome flag: drop --adopted / --not-transferred");
	const path = scrubStatePath(config);
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw unreadable(path, reading);
	const matches = Object.values(reading.state.scrubs).flatMap((s) =>
		s.chains.filter((c) => c.oldName.toLowerCase() === chainName.toLowerCase()).map((c) => ({ scrub: s, chain: c }))
	);
	const live = matches.filter((m) => m.chain.phase !== "finished" && m.chain.phase !== "aborted");
	if (live.length === 0) throw new Error(`no unfinished chain at ${chainName} in the scrub store (a finished or aborted chain is history)`);
	if (live.length > 1) throw new Error(`${live.length} unfinished chains at ${chainName} — name them apart or retire one first`);
	const { scrub, chain } = live[0]!;
	if (record === "claim") {
		// Root's claim clear (design §4c): a claim whose holder died for good (a crash, a
		// non-refundable error with no takeover) wedges the walk; this drops it. The next
		// number-consuming call re-runs the pre-check and re-claims.
		if (!chain.claim) throw new Error(`no claim is held at ${chainName}`);
		const chains = scrub.chains.map((c) => (c === chain ? { ...chain, claim: null } : c)); // by identity
		saveWithLine(
			d,
			config,
			path,
			{ ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } },
			seen,
			`${chain.oldName}: the number claim on #${chain.claim.number} (${chain.claim.intent}) was cleared by root`
		);
		d.log(`cleared the claim on #${chain.claim.number} at ${chainName}.`);
		return 0;
	}
	const key = `pending:${record}`;
	const pending = chain.movedOut[key];
	if (!pending) throw new Error(`no pending transfer record "pending:${record}" at ${chainName}`);
	const movedOut = { ...chain.movedOut };
	delete movedOut[key];
	if (adopted) movedOut[adopted] = { originalNumber: pending.originalNumber, resolution: "in-holding", createdAt: pending.createdAt ?? "" };
	const chains = scrub.chains.map((c) => (c === chain ? { ...chain, movedOut } : c)); // by identity
	saveWithLine(
		d,
		config,
		path,
		{ ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } },
		seen,
		`${chain.oldName}: transfer record for issue #${pending.originalNumber} resolved ${adopted ? `as adopted (node ${adopted})` : "as never transferred"}`
	);
	d.log(`resolved ${key} at ${chainName}${adopted ? ` as in-holding under ${adopted}` : " as never transferred"}.`);
	return 0;
}

/** `sudo gh-broker scrub show-archive <chain>`: print the chain's issue archives (root reads them). */
function showArchive(rest: string[], config: ConfigLayer, d: ScrubDeps): number {
	const chainName = parseArgs("show-archive", rest).words[0];
	if (!chainName) throw new Error("name the chain: sudo gh-broker scrub show-archive <chain>");
	// Two kinds of file: a scrub's own archive (version 2, found by scanning the archive folder, so
	// it is shown after a reset or with an unreadable state too), and the old name-keyed file an
	// older version wrote, which is history only and never proof for a scrub.
	const found: Array<{ label: string; text: string }> = [];
	const problems: string[] = [];
	let missing: unknown;
	try {
		found.push({
			label: "archive written by an older version (history only, not proof for any scrub)",
			text: d.readArchive(archiveFilePath(config, chainName))
		});
	} catch (err) {
		if (errnoCode(err) === "ENOENT") missing = err;
		else problems.push(`the older archive for ${chainName} could not be read: ${err instanceof Error ? err.message : String(err)}`);
	}
	const dir = dirname(archiveFilePath(config, chainName));
	let names: string[] = [];
	try {
		names = readdirSync(dir).filter((f) => SCRUB_ARCHIVE_FILE.test(f));
	} catch (err) {
		if (errnoCode(err) !== "ENOENT")
			problems.push(`the archive folder ${dir} could not be listed: ${err instanceof Error ? err.message : String(err)}`);
	}
	for (const name of names.sort()) {
		const path = join(dir, name);
		try {
			const parsed: unknown = JSON.parse(d.readArchive(path));
			if (!isChainArchive(parsed)) throw new Error("not an archive file");
			if (parsed.version !== 2 || parsed.chain.toLowerCase() !== chainName.toLowerCase()) continue;
			found.push({ label: `scrub ${parsed.scrubId}, old repo id ${parsed.oldId}`, text: d.readArchive(path) });
		} catch (err) {
			problems.push(`the archive ${path} could not be read: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
	for (const f of found) {
		d.log(`# ${f.label}`);
		for (const line of f.text.split("\n")) d.log(line);
	}
	for (const p of problems) d.error(p);
	if (found.length === 0 && problems.length === 0) throw missing;
	return problems.length > 0 ? 1 : 0;
}

/** `sudo gh-broker scrub show-snapshot <chain>`: print the chain's snapshot kinds (root
 * reads the 0600 store, so values are root's to see; the audit never sees them). */
function showSnapshot(rest: string[], config: ConfigLayer, d: ScrubDeps): number {
	const chainName = parseArgs("show-snapshot", rest).words[0];
	if (!chainName) throw new Error("name the chain: sudo gh-broker scrub show-snapshot <chain>");
	const path = scrubStatePath(config);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw unreadable(path, reading);
	const matches = Object.values(reading.state.scrubs)
		.flatMap((s) => s.chains)
		.filter((c) => c.oldName.toLowerCase() === chainName.toLowerCase());
	const live = matches.filter((c) => c.phase !== "finished" && c.phase !== "aborted");
	if (live.length === 0) throw new Error(`no unfinished chain at ${chainName} in the scrub store (a finished or aborted chain is history)`);
	if (live.length > 1) throw new Error(`${live.length} unfinished chains at ${chainName} — name them apart or retire one first`);
	const chain = live[0]!;
	if (!chain.snapshot) throw new Error(`the chain at ${chainName} has no snapshot yet — settings_snapshot runs first`);
	const text = JSON.stringify(
		{
			takenAt: chain.snapshot.takenAt,
			kinds: chain.snapshot.kinds,
			issueState: chain.snapshot.issueState,
			orgSecretAccess: chain.snapshot.orgSecretAccess
		},
		null,
		2
	);
	for (const line of text.split("\n")) d.log(line);
	return 0;
}

/**
 * `sudo gh-broker scrub lock-clear <scrubId>`: clears the lock of a scrub and the
 * SCRUB-LOCK.json marker that carries its id, once holding has no issue. The live count
 * decides (the store's in-holding records are a first gate). The state is saved before the
 * marker is deleted: a transfer records itself in the state before it moves anything, so
 * one that starts after the count makes the save refuse and the marker stays. A missing
 * state file is fine: the marker alone is cleared, and no state file is created.
 */
export async function lockClearCommand(rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
	const scrubId = parseArgs("lock-clear", rest).words[0];
	if (!scrubId) throw new Error("name the scrub: sudo gh-broker scrub lock-clear <scrubId>");
	const path = scrubStatePath(config);
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	if (reading.status === "corrupt" || reading.status === "gone") throw unreadable(path, reading);
	const scrub = reading.status === "ok" ? reading.state.scrubs[scrubId] : undefined;
	// A first, records-shaped gate: an in-holding record IS an issue sitting in holding
	// (`returned` ones went back to the old repo — they are not here any more).
	const holding = (scrub?.chains ?? []).flatMap((c) =>
		Object.entries(c.movedOut)
			.filter(([, m]) => m.resolution === "in-holding")
			.map(([nodeId, m]) => `${c.oldName} #${m.originalNumber} (${nodeId})`)
	);
	if (holding.length > 0)
		throw new Error(
			`the store still records in-holding issue(s) of this scrub's (${holding.join(", ")}) — lock-clear is refused while holding has issues`
		);
	// Then the live truth, exactly like lock_release's check.
	const issues = await d.holdingIssueCount();
	if (issues > 0) throw new Error(`the holding repo has at least ${issues} issue(s) — the lock clears only from a zero-issue holding`);
	let marker: Awaited<ReturnType<ScrubDeps["holdingMarkerRead"]>>;
	try {
		marker = await d.holdingMarkerRead();
	} catch (err) {
		throw new Error(
			`the SCRUB-LOCK.json marker on the holding repo could not be read (${errMessage(err)}) — nothing was changed. Fix or delete that file by hand, then run this again`,
			{ cause: err }
		);
	}
	const stateHolds = Boolean(scrub?.holdingLock);
	const markerIs = marker?.content.scrubId === scrubId;
	if (!stateHolds && !markerIs) {
		const on = marker ? ` (the marker on holding is of scrub ${marker.content.scrubId})` : "";
		throw new Error((scrub ? `scrub ${scrubId} holds no lock on holding` : `no scrub "${scrubId}" in the scrub store`) + on);
	}
	if (scrub?.holdingLock && reading.status === "ok") {
		const lock = scrub.holdingLock;
		saveWithLine(
			d,
			config,
			path,
			{ ...reading.state, scrubs: { ...reading.state.scrubs, [scrubId]: { ...scrub, holdingLock: null } } },
			seen,
			`scrub ${scrubId}: the abandoned holding lock (acquired ${lock.acquiredAt}) was cleared by root`
		);
		d.log(`cleared the holding lock of scrub ${scrubId} in the state.`);
	}
	if (!marker) return 0;
	if (!markerIs) {
		d.log(`The SCRUB-LOCK.json marker on holding is of scrub ${marker.content.scrubId}, not this one; it was left alone.`);
		return 0;
	}
	if (stateHolds && scrub && marker.content.tokenHash !== scrub.tokenHash) {
		d.log(
			`The SCRUB-LOCK.json marker on holding carries another token than scrub ${scrubId} in the state, so it was left alone. Another broker may hold the lock; clear it there.`
		);
		return 0;
	}
	if (!stateHolds) {
		const repos = (marker.content.chains ?? []).map((c) => `${c.repo} (${c.phase})`).join(", ") || "none";
		d.log(
			`The state does not hold this lock. The marker names user ${marker.content.user ?? "unknown"}, acquired ${marker.content.acquiredAt ?? "at an unknown time"}, repos: ${repos}. Deleting it is right only if no other broker runs this scrub; this command can't check that.`
		);
	}
	try {
		await d.holdingMarkerDelete(marker.sha);
	} catch (err) {
		// A 404: the broker deleted the marker itself between the save and this call.
		if (errStatus(err) === 404) {
			d.log(`the SCRUB-LOCK.json marker of scrub ${scrubId} on holding was already gone.`);
			return 0;
		}
		d.error(
			`${stateHolds ? "The lock is cleared in the state, but the" : "The"} SCRUB-LOCK.json marker on holding is still there (${errMessage(err)}). Run the same command again to delete it.`
		);
		return 1;
	}
	d.log(`deleted the SCRUB-LOCK.json marker of scrub ${scrubId} on holding.`);
	return 0;
}

/** `sudo gh-broker scrub retire <chain>`: abandon a scrub cycle — the chain goes to
 * aborted, the guard lifts, and the holding issues stay for a later cycle. */
function retire(rest: string[], config: ConfigLayer, d: ScrubDeps): number {
	const chainName = parseArgs("retire", rest).words[0];
	if (!chainName) throw new Error("name the chain: sudo gh-broker scrub retire <chain>");
	const path = scrubStatePath(config);
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw unreadable(path, reading);
	const matches = Object.values(reading.state.scrubs).flatMap((s) =>
		s.chains.filter((c) => c.oldName.toLowerCase() === chainName.toLowerCase()).map((c) => ({ scrub: s, chain: c }))
	);
	const live = matches.filter((m) => m.chain.phase !== "finished" && m.chain.phase !== "aborted");
	if (live.length === 0) throw new Error(`no unfinished chain at ${chainName} in the scrub store (a finished or aborted chain is history)`);
	if (live.length > 1) throw new Error(`${live.length} unfinished chains at ${chainName} — name them apart or retire one first`);
	const { scrub, chain } = live[0]!;
	const retired = {
		...endChain(chain, "aborted", reading.state, d.now()),
		claim: null
	};
	const chains = scrub.chains.map((c) => (c === chain ? retired : c)); // by identity
	saveWithLine(
		d,
		config,
		path,
		{ ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } },
		seen,
		`${chain.oldName}: the chain was retired by root — phase aborted, the holding issues stay for a later cycle`
	);
	d.log(`retired ${chainName}: phase aborted. The holding issues stay; a later cycle starts with a fresh open.`);
	const archive = archiveNotice(retired);
	if (archive) d.log(archive.text);
	return 0;
}

/** `sudo gh-broker scrub waive <chain> <kind> <item> --reason <text>`: ROOT waives a
 * restore item the agent is not allowed to waive — a recorded non-rate-limit 403, a
 * mapping failure, or a snapshot environment with protection rules that is neither
 * applied nor waived (the agent's waive covers only a broker-recorded 404/422, so a
 * misconfigured PAT cannot waive away access). The waive is recorded on the chain,
 * listed in manual.md, and `finish` treats it like any other waived item. */
export async function waive(rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
	const args = parseArgs("waive", rest);
	const reason = args.values["--reason"];
	if (args.words.length < 3 || !reason) throw new Error("usage: sudo gh-broker scrub waive <chain> <kind> <item> --reason <text>");
	const [chainName, kind, item] = args.words as [string, string, string];
	const path = scrubStatePath(config);
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw unreadable(path, reading);
	const matches = Object.values(reading.state.scrubs).flatMap((s) =>
		s.chains.filter((c) => c.oldName.toLowerCase() === chainName.toLowerCase()).map((c) => ({ scrub: s, chain: c }))
	);
	const live = matches.filter((m) => m.chain.phase !== "finished" && m.chain.phase !== "aborted");
	if (live.length === 0) throw new Error(`no unfinished chain at ${chainName} in the scrub store (a finished or aborted chain is history)`);
	if (live.length > 1) throw new Error(`${live.length} unfinished chains at ${chainName} — name them apart or waive per scrub`);
	const { scrub, chain } = live[0]!;
	// A snapshot kind that cannot be read stops the waive before anything is saved, as the agent's calls do.
	requireReadableKinds(chain);
	// What root may waive: a recorded non-rate-limit 403, a mapping failure, or a
	// snapshot environment with protection rules that is neither applied nor waived.
	const recorded = (chain.restoreFailures[kind] ?? []).find((f) => f.item === item);
	// What root may waive: a recorded non-rate-limit 403, a mapping failure, or a
	// protected environment — and the environment branch applies ONLY when the item has a
	// recorded failure (a 404/422 on the env PUT), so root's waive tracks what the broker
	// actually saw fail (round-5 item 4).
	const protectedEnvWithFailure =
		recorded !== undefined &&
		kind === "environments" &&
		((chain.snapshot?.kinds.environments ?? []) as Array<Record<string, unknown>>).some((e) => {
			const detail = asRecord(e.detail);
			return String(e.name ?? "") === item && Array.isArray(detail?.protection_rules) && detail.protection_rules.length > 0;
		});
	const rootWaivable = (recorded !== undefined && (recorded.status === 403 || recorded.kind === "mapping")) || protectedEnvWithFailure;
	if (!rootWaivable)
		throw new Error(
			`"${item}" under ${kind} is not root-waivable (root waives a recorded 403, a mapping failure, or a protected environment with a recorded failure; the agent's waive covers a recorded 404/422)`
		);
	const waivedItems = { ...chain.waivedItems };
	waivedItems[kind] = [...(waivedItems[kind] ?? []).filter((w) => w.item !== item), { item, reason, by: "root" as const }];
	// The phase moves the way the service's waive moves it: walked to restored once every item is applied or
	// waived, restored to actions-on once actions is.
	const phase: ChainPhase = advance({ ...chain, waivedItems }).phase;
	const chains = scrub.chains.map((c) => (c === chain ? { ...chain, waivedItems, phase } : c)); // by identity
	saveWithLine(
		d,
		config,
		path,
		{ ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } },
		seen,
		`${chain.oldName}: the restore of ${kind} "${item}" was waived BY ROOT: ${reason}`
	);
	// The audit row rides the same journal sink as the daemon's audit log.
	d.audit({
		ts: new Date(d.now()).toISOString(),
		decision: "scrub-waive",
		by: "root",
		detail: `${chain.oldName}: ${kind} "${item}" — ${reason}`
	});
	d.log(`waived ${kind} "${item}" on ${chainName} (by root): ${reason}${phase !== chain.phase ? ` — the chain is ${phase}` : ""}`);
	return 0;
}

/** A scrub's own archive file name (see archiveFileName). */
const SCRUB_ARCHIVE_FILE = /^scrub-[0-9a-f]{32}-\d+\.json$/;

/** The archive file's path for a chain (the store's own encoding, without needing a store). */
function archiveFilePath(config: ConfigLayer, chainName: string, identity?: ArchiveIdentity): string {
	return join(dirname(scrubStatePath(config)), "archive", archiveFileName(chainName, identity));
}

/**
 * Saves the command's change with its manual.md line in the same state write, then appends
 * the queued lines to manual.md. A refused save leaves neither the change nor the line.
 */
function saveWithLine(d: ScrubDeps, config: ConfigLayer, path: string, state: ScrubState, seen: string, line: string | undefined): void {
	const queued = line === undefined ? state : { ...state, manual: [...(state.manual ?? []), { id: randomBytes(8).toString("hex"), line }] };
	d.writeStore(path, queued, seen);
	if (line !== undefined) flushManual(d, path);
}

/**
 * Appends the state's queued lines to manual.md (0600, owned like the state file, so the
 * daemon's own appends work), then removes them from the state. When that fails the change
 * stays saved, the command still succeeds, the line is printed for adding by hand, and the
 * broker writes it later from the queue.
 */
function flushManual(d: ScrubDeps, path: string): void {
	const file = join(dirname(path), "manual.md");
	// The signature first, so a broker write that lands during the appends is never replaced.
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	if (reading.status !== "ok") return;
	const queued = reading.state.manual ?? [];
	if (queued.length === 0) return;
	try {
		appendManualLine(
			path,
			queued.map((e) => e.line)
		);
	} catch (err) {
		d.error(
			`warning: the change was saved but its line could not be added to ${file} (${err instanceof Error ? err.message : String(err)}). The broker adds it later, or add it by hand:`
		);
		for (const e of queued) d.error(manualEntry(e.line).trimEnd());
		return;
	}
	const ids = new Set(queued.map((e) => e.id));
	const rest = (reading.state.manual ?? []).filter((e) => !ids.has(e.id));
	const next: ScrubState = { ...reading.state };
	if (rest.length > 0) next.manual = rest;
	else delete next.manual;
	try {
		d.writeStore(path, next, seen);
	} catch {
		// Refused because the broker wrote meanwhile: the lines are in the file, and the broker removes them from the queue
		// later (it can't tell they were appended, so a line may appear twice).
	}
}

/** The refusal of a command that needs the state, with the reason. */
const unreadable = (path: string, reading: ScrubFileReading): Error =>
	new Error(`no readable scrub state at ${path}${reading.why ? `: ${reading.why}` : ""}`);

/** The effects the `scrub` commands use. */
export interface ScrubDeps {
	log: (line: string) => void;
	error: (line: string) => void;
	now: () => number;
	/** Reads a store file: ok/missing/corrupt, with the same acceptance as the daemon. */
	readStore: (path: string) => ScrubFileReading;
	/** The OTP state, for `--clock`'s lines about codes marked as spent. */
	readState?: OtpDeps["readState"];
	/**
	 * Writes a store file atomically as 0600, chowned to the service user: temp → fsync →
	 * rename → fsync the folder, with the compare-and-swap immediately before the rename —
	 * `expected` is the file signature this write may replace ("missing" once the old store
	 * moved aside), so a broker write that landed since the command's read is never clobbered.
	 * `aside`, when the old store was moved aside, is named in the refusal so the operator
	 * can restore it.
	 */
	writeStore: (path: string, state: ScrubState, expected: string, aside?: string) => void;
	/** Renames a file (moving the old store aside). */
	rename: (from: string, to: string) => void;
	/** Reads a chain's archive file as text (design #291 §4c): throws when it is missing. */
	readArchive: (path: string) => string;
	/** The LIVE issue count on holding (open and closed, PRs excluded) — lock-clear's
	 * "holding has zero issues" rule is checked against the repo, not the records. */
	holdingIssueCount: () => Promise<number>;
	/** The SCRUB-LOCK.json marker on holding (design #291 §4a): its sha and content, or
	 * undefined when there is none. lock-clear reads it. */
	holdingMarkerRead: () => Promise<{ sha: string; content: HoldingMarker } | undefined>;
	/** Deletes the marker by its sha (lock-clear). */
	holdingMarkerDelete: (sha: string) => Promise<void>;
	/** The journal audit (the same systemd-cat sink the daemon's audit log uses). The
	 * shape matches OtpDeps.audit's so CliDeps carries one implementation for both. */
	audit: (entry: { ts: string; decision: string; by?: string; user?: string; detail?: string }) => void;
	/** The repo at a full name, or undefined when there is none (404) — resume
	 * --after-squat's check that a human really removed the squatter (design #291 §4, PC). */
	identity: (fullName: string) => Promise<{ id: number; fullName: string } | undefined>;
}

/**
 * Runs one root `scrub` command with its output escaped: names, reasons and GitHub's texts are
 * in it. One `log` or `error` call is one line, so everything but a tab is escaped; a command
 * with several lines of its own makes a call for each. A thrown message is escaped whole.
 */
export async function escapedOutput<D extends ScrubDeps>(d: D, run: (safe: D) => Promise<number>): Promise<number> {
	const line = (text: string): string => text.split("\t").map(escapeText).join("\t");
	try {
		return await run({ ...d, log: (text: string) => d.log(line(text)), error: (text: string) => d.error(line(text)) });
	} catch (err) {
		throw new Error(escapeText(errMessage(err)), { cause: err });
	}
}

/** Run one `scrub` subcommand. Returns the exit code; throws on a failure the dispatcher reports. */
export async function scrubCommand(command: string, rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
	if (command === "reset") return reset(config, parseArgs("reset", rest).switches.has("--clock"), d);
	if (command === "import") return importStore(config, rest, d);
	if (command === "resume") return resume(rest, config, d);
	if (command === "batch-revoke") return batchRevoke(rest, config, d);
	if (command === "resolve") return resolve(rest, config, d);
	if (command === "show-archive") return showArchive(rest, config, d);
	if (command === "show-snapshot") return showSnapshot(rest, config, d);
	if (command === "retire") return retire(rest, config, d);
	if (command === "waive") return await waive(rest, config, d);
	throw new Error(
		`unknown scrub command "${command}" (expected "reset", "import", "resume", "resolve", "show-archive", "show-snapshot", "lock-clear", "retire", "waive" or "batch-revoke")`
	);
}

/** The cooldown the fresh store records (design #291 §3b). */
function cooldownMs(config: ConfigLayer, now: number): number {
	const seconds = config.scrub?.cooldownSeconds ?? SCRUB_DEFAULTS.cooldownSeconds;
	return now + seconds * 1000;
}

/** The move-aside result: the path the old store took, and the signature the write may replace. */
interface Replaced {
	aside?: string;
	expected: string;
}

/** Move the store's file aside: the signature the command saw is the only thing it may replace. */
function replaceStore(d: ScrubDeps, path: string, seen: string, now: number): Replaced {
	// The check sits immediately before the rename (the destructive step): a daemon write
	// since the command's read — or a file that appeared where there was none — aborts the
	// command, so a CLI edit can never clobber a state the daemon just replaced. The write
	// re-checks against `expected` right before its own rename.
	const current = fileSignature(path);
	if (current !== seen)
		throw new Error(`${path} changed while this command ran (the broker wrote to it); nothing was changed, run the command again`);
	if (current === "missing") return { expected: "missing" };
	const aside = asidePath(path, now);
	d.rename(path, aside);
	return { aside, expected: "missing" };
}

/** Write the new state. When that fails and there is no state file, the old one is moved back. */
function writeReplaced(d: ScrubDeps, path: string, state: ScrubState, { aside, expected }: Replaced): void {
	try {
		d.writeStore(path, state, expected, aside);
	} catch (err) {
		if (!aside || fileSignature(path) !== "missing") throw err;
		try {
			d.rename(aside, path);
		} catch (back) {
			throw new Error(
				`${sentence(errMessage(err))} The previous state is at ${aside}: sudo gh-broker scrub import ${aside} (moving it back failed: ${errMessage(back)})`,
				{ cause: back }
			);
		}
		throw new Error(`${sentence(errMessage(err))} The previous state file is back in place.`, { cause: err });
	}
}

/** How long a root command waits for the state file's lock, in ms. */
const ROOT_WAIT = 5000;
/** What a root command adds to a lost lock: it has written nothing yet, or has moved the old file back. */
const UNCHANGED = "; nothing was changed";
/** A root command without the lock has changed nothing, and says so the way the OTP commands do. */
const rootRefused =
	(path: string) =>
	({ holder, lockFile, error }: LockRefusal): Error =>
		new StateBusy(path, holder, lockFile, error);

/** Moves the old file aside and writes the new state under one lock. Returns where the old one went. */
const swapState = (d: ScrubDeps, path: string, state: ScrubState, seen: string, now: number): string | undefined => {
	const swap = (): string | undefined => {
		const replaced = replaceStore(d, path, seen, now);
		writeReplaced(d, path, state, replaced);
		return replaced.aside;
	};
	return lockedState(path, ROOT_WAIT, swap, rootRefused(path));
};

/** The state a reset or import replaces: the file or, when that is gone, the newest readable earlier one (`bak`). */
interface Before {
	state?: ScrubState;
	bak?: string;
	unreadable: boolean;
}

function stateBefore(d: ScrubDeps, path: string): Before {
	const current = d.readStore(path);
	if (current.status === "ok") return { state: current.state, unreadable: false };
	if (current.status === "corrupt") return { unreadable: true };
	const asides = current.status === "gone" ? asideFiles(path).reverse() : [];
	for (const bak of asides) {
		// One that can't be read is skipped, so reset stays the way out.
		try {
			const reading = d.readStore(bak);
			if (reading.status === "ok") return { state: reading.state, bak, unreadable: false };
			d.log(`skipped ${bak}, which can't be read.`);
		} catch (err) {
			d.log(`skipped ${bak}, which can't be read (${errnoCode(err) ?? errMessage(err)}).`);
		}
	}
	return { unreadable: asides.length > 0 };
}

/** The recorded time of the new state. Without `--clock` it never goes back. */
function recordedTime(before: Before, from: ScrubState | undefined, now: number, repair: boolean) {
	if (repair) return { clockFloorMs: now, clockSet: now };
	// An earlier file's repair isn't carried: the daemon would take it for a new one.
	const clockSet = before.bak === undefined ? before.state?.clockSet : undefined;
	return {
		clockFloorMs: Math.max(before.state?.clockFloorMs ?? 0, from?.clockFloorMs ?? 0, now),
		...(clockSet !== undefined ? { clockSet } : {})
	};
}

/**
 * The imported records after a repair: what they date later than the clock is closed, or set to its time. `moved` takes
 * the chains whose end was set to it: their 30 days start again from there.
 */
function atTheClock(scrubs: ScrubState["scrubs"], now: number, moved: ChainRecord[]): ScrubState["scrubs"] {
	const stamp = new Date(now).toISOString();
	const late = (at: string | null): boolean => at !== null && Date.parse(at) > now;
	const repaired = (chain: ChainRecord): ChainRecord => {
		const closed = closeOpenSessions(chain, stamp);
		const next: ChainRecord = {
			...chain,
			sessions: chain.sessions.map((s, i) => (late(s.openedAt) ? closed[i]! : s)),
			claim: chain.claim && late(chain.claim.at) ? { ...chain.claim, at: stamp } : chain.claim,
			finishedAt: late(chain.finishedAt) ? stamp : chain.finishedAt,
			abortedAt: late(chain.abortedAt) ? stamp : chain.abortedAt
		};
		if (late(chain.finishedAt) || late(chain.abortedAt)) moved.push(next);
		return next;
	};
	return Object.fromEntries(Object.entries(scrubs).map(([id, s]) => [id, { ...s, chains: s.chains.map(repaired) }]));
}

/** Said after the write: what became of the recorded time. `floor` is the new state's. */
function reportTime(
	d: ScrubDeps,
	{ path, now, before, next, ahead }: { path: string; now: number; before: Before; next: ScrubState; ahead: string[] | undefined }
): void {
	if (!ahead) {
		if (next.clockFloorMs > now) d.log(clockHint(path));
		return;
	}
	const was = before.state ? new Date(before.state.clockFloorMs).toISOString() : "unknown";
	d.log(`the recorded time was ${was}; it is now the clock's, ${new Date(now).toISOString()}.`);
	for (const line of ahead) d.log(line);
}

/** For `--clock`: the OTP marks to name, read before anything is written. Without the flag there are none to say. */
const marksFor = (config: ConfigLayer, d: ScrubDeps, repair: boolean): string[] | undefined => {
	if (!repair) return undefined;
	return d.readState ? aheadLines(config, { readState: d.readState, now: d.now }) : [];
};

/** A chain's record as the file holds it. Sessions and the claim apart: a claim lives for one call only. */
const saved = (chain: ChainRecord): unknown => JSON.parse(JSON.stringify({ ...chain, sessions: [], claim: null }));

/** How the new state's record of a chain differs from the one before, in the report's words. */
function chainChange(was: ChainRecord, now: ChainRecord | undefined): string | undefined {
	if (!now) return chainOver(was) ? undefined : "not in the new state";
	if (chainOver(now) || isDeepStrictEqual(saved(was), saved(now))) return undefined;
	if (phaseStep(now.phase) < phaseStep(was.phase)) return "set back";
	// By number: an issue's record is under `pending:<id>` while its transfer runs, and under its id after.
	const kept = new Set(Object.values(now.movedOut).map((issue) => issue.originalNumber));
	const gone = Object.values(was.movedOut).some((issue) => !kept.has(issue.originalNumber));
	return gone ? "records of moved issues missing" : "differs";
}

/** The chains the new state doesn't have or records differently, and how to get the earlier records back. */
function reportLost(d: ScrubDeps, before: Before, next: ScrubState, aside: string | undefined, repair: boolean): void {
	const moved = aside ?? before.bak;
	if (before.unreadable) {
		d.log(
			`the state from before can't be read, so it can't be said which unfinished scrubs are gone.${moved ? ` It is at ${moved}.` : ""}`
		);
		return;
	}
	const lost: string[] = [];
	const changed: string[] = [];
	for (const s of Object.values(before.state?.scrubs ?? {}))
		for (const c of s.chains) {
			const now = next.scrubs[s.scrubId]?.chains.find((n) => n.oldId === c.oldId && n.nonce === c.nonce);
			const how = chainChange(c, now);
			if (how === undefined) continue;
			const name = `${how}: ${c.oldName}, scrub ${s.scrubId}`;
			if (now) changed.push(`${name}, was at phase ${c.phase}, now at phase ${now.phase}`);
			else lost.push(`${name}, phase ${c.phase}`);
		}
	if (changed.length > 0) changed.push("The records differ from the ones before: compare with GitHub before going on.");
	for (const line of [...lost, ...changed]) d.log(line);
	// After a repair the moved file still holds the wrong time.
	if (lost.length + changed.length > 0) d.log(`To undo: sudo gh-broker scrub import ${moved}${repair ? " --clock" : ""}`);
}

/** `sudo gh-broker scrub reset`: move the current store aside, start fresh, start a cooldown. */
function reset(config: ConfigLayer, repair: boolean, d: ScrubDeps): number {
	const path = scrubStatePath(config);
	const now = d.now();
	const seen = fileSignature(path);
	const ahead = marksFor(config, d, repair);
	const before = stateBefore(d, path);
	// The lines still queued for manual.md are not lost with the rest of the old state.
	const queued = before.state?.manual ?? [];
	const next: ScrubState = {
		...emptyScrubState(now),
		...recordedTime(before, undefined, now, repair),
		cooldownUntilMs: cooldownMs(config, now),
		...(queued.length > 0 ? { manual: queued } : {})
	};
	const aside = swapState(d, path, next, seen, now);
	if (aside) d.log(`moved the previous scrub state to ${aside}${before.unreadable ? " (it was corrupt)" : ""}`);
	else d.log(`no scrub state file at ${path}; starting fresh`);
	d.log(`scrub state reset at ${path}; a fresh cooldown is running. Every scrub reservation, chain and budget from before is gone.`);
	d.log(PICKED_UP);
	reportTime(d, { path, now, before, next, ahead });
	reportLost(d, before, next, aside, repair);
	return 0;
}

/** Said after the state file is replaced: the daemon reads it again when it changes. */
const PICKED_UP =
	"The running broker picks this up on the next call. If scrub was switched off when the broker started, restart it: sudo systemctl restart gh-broker.";

/** `sudo gh-broker scrub batch-revoke <grantId>` (design #291 §3c): end one batch grant. */
function batchRevoke(rest: string[], config: ConfigLayer, d: ScrubDeps): number {
	const grantId = parseArgs("batch-revoke", rest).words[0];
	if (!grantId) throw new Error("name the grant: sudo gh-broker scrub batch-revoke <grantId>");
	const path = scrubStatePath(config);
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw unreadable(path, reading);
	const grant = reading.state.grants.find((g) => g.grantId === grantId);
	if (!grant) throw new Error(`no batch grant with id ${grantId} in the scrub store`);
	if (grant.revoked !== undefined) {
		d.log(`grant ${grantId} is already revoked (${grant.revoked}); nothing to do.`);
		return 0;
	}
	const grants = reading.state.grants.map((g) => (g.grantId === grantId ? { ...g, revoked: "revoke" as const } : g));
	d.writeStore(path, { ...reading.state, grants }, seen);
	d.log(
		`revoked grant ${grantId} (${grant.step}, scrub ${grant.scrubId}, ${grant.items.filter((i) => i.status === "ready").length} ready item(s) left).`
	);
	return 0;
}

/** `sudo gh-broker scrub import <file>`: restore a store file, start a cooldown. */
function importStore(config: ConfigLayer, rest: string[], d: ScrubDeps): number {
	const args = parseArgs("import", rest);
	const from = args.words[0];
	const repair = args.switches.has("--clock");
	if (!from) throw new Error("name the store file to import: sudo gh-broker scrub import <file>");
	const now = d.now();
	const path = scrubStatePath(config);
	// The store as it stood when the command started is the only thing it may replace.
	const seen = fileSignature(path);
	const ahead = marksFor(config, d, repair);
	const before = stateBefore(d, path);
	const reading = d.readStore(from);
	if (reading.status === "missing" || reading.status === "gone") throw new Error(`${from} does not exist`);
	if (reading.status === "corrupt")
		throw new Error(`${from} is not a valid scrub state file; import refuses it (reset starts fresh instead). It is ${reading.why}.`);
	// The lines queued for manual.md in either file are kept, each once.
	const queued = [...(before.state?.manual ?? []), ...(reading.state.manual ?? [])].filter(
		(e, i, all) => all.findIndex((o) => o.id === e.id) === i
	);
	const moved: ChainRecord[] = [];
	const imported: ScrubState = { ...reading.state };
	delete imported.manual;
	delete imported.clockSet;
	const scrubs = repair ? atTheClock(imported.scrubs, now, moved) : imported.scrubs;
	// A day named before no longer holds for a chain whose end moved: manual.md, which people work from, gets the new one.
	const days = moved.flatMap((chain) => {
		const archive = archiveNotice(chain);
		return archive ? [{ chain: chain.oldName, text: archive.text }] : [];
	});
	const lines = [
		...queued,
		...days.map((day) => ({ id: randomBytes(8).toString("hex"), line: `${day.chain}: import --clock moved the day. ${day.text}` }))
	];
	// Grants were bound to connections that are gone, and the reservation's code to the moment the file was saved.
	const next: ScrubState = {
		...imported,
		...(lines.length > 0 ? { manual: lines } : {}),
		...recordedTime(before, reading.state, now, repair),
		scrubs,
		reservation: null,
		grants: endGrants(imported.grants, "import"),
		cooldownUntilMs: cooldownMs(config, now)
	};
	const aside = swapState(d, path, next, seen, now);
	d.log(
		`imported ${from} into ${path}${aside ? ` (the previous state moved to ${aside})` : ""}; a fresh cooldown is running, so no new reservation can start until it ends.`
	);
	if (reading.state.reservation) d.log("the reservation in that file was dropped.");
	d.log(PICKED_UP);
	reportTime(d, { path, now, before, next, ahead });
	for (const day of days) d.log(day.text);
	if (days.length > 0) flushManual(d, path);
	reportLost(d, before, next, aside, repair);
	if (Object.values(reading.state.scrubs).some((s) => s.holdingLock !== null))
		d.log(
			"This copy holds the holding lock, so SCRUB-LOCK.json in the holding repo will now follow it. Repos added since the copy was made disappear from it. Its earlier content is in the file's history there."
		);
	return 0;
}

/** The one writer of a store file for root's commands: under the state file's lock (#396). */
export function writeScrubFile(...[path, state, owner, options = {}]: Parameters<typeof replaceScrubFile>): void {
	lockedState(
		path,
		ROOT_WAIT,
		(lock) => {
			const beforeRename = (tmp: string): void => {
				options.beforeRename?.(tmp);
				requireLock(lock, path, UNCHANGED);
			};
			replaceScrubFile(path, state, owner, { ...options, beforeRename });
		},
		rootRefused(path)
	);
}

/**
 * The store writer the CLI uses: the shared atomic writer at 0600, chowned to the service
 * user, with the store's own discipline — temp → fsync → rename → fsync the folder — and
 * the compare-and-swap immediately before the rename when `expected` is given.
 */
function replaceScrubFile(
	path: string,
	state: ScrubState,
	owner: { uid: number; gid: number },
	{ expected, aside, ...io }: AtomicWriteIo & { expected?: string; aside?: string } = {}
): void {
	writeFileAtomic(
		path,
		`${JSON.stringify(state, null, "\t")}\n`,
		{ ...owner, mode: 0o600 },
		{
			...io,
			syncDir: true,
			beforeRename: (tmp) => {
				if (expected !== undefined && fileSignature(path) !== expected) {
					// The old store was already moved aside and the broker has since written its
					// own file: the command did not clobber it, and the moved-aside copy is the
					// operator's to restore (import starts a fresh cooldown, the safe path).
					const restore = aside
						? ` The previous state was moved to ${aside} and can be restored with: sudo gh-broker scrub import ${aside}`
						: "";
					throw new Error(
						`${path} changed while this command ran (the broker wrote to it); nothing was changed, run the command again.${restore}`
					);
				}
				io.beforeRename?.(tmp);
			}
		}
	);
}
