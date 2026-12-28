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
import { cleanHaltText, escapeText, scrubWords, sentence } from "../escape-text.ts";
import { shellQuote } from "../shell-quote.ts";
import { existsSync, readdirSync } from "node:fs";
import {
	archiveFileName,
	archiveHolds,
	archiveNotice,
	asideFiles,
	asidePath,
	clockHint,
	lockedState,
	runningCalls,
	type LockRefusal,
	type ScrubFileReading,
	parseArchive
} from "../scrub/store.ts";
import { dropUnusedWords } from "../scrub/words-store.ts";
import { requireLock } from "../lock.ts";
import { aheadLines, type OtpDeps } from "./otp-cli.ts";

export { appendManualLine };
import { scrubStatePath } from "../scrub/paths.ts";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isThere } from "./exists.ts";
import {
	chainOver,
	standIn,
	owedLock,
	closeOpenSessions,
	endChain,
	endGrants,
	issuesInHolding,
	paid,
	recordSecond,
	claimStale,
	CLAIM_STALE_MS,
	nodesOf,
	recordStandIn,
	pendingAt,
	rivalChains,
	retireWay,
	recordedNodes,
	strandedChain,
	withoutDeleteApprovals,
	grantLive,
	hashToken,
	sessionIsLive,
	sessionLiveUntil,
	uncheckedNote,
	sameChain,
	inHolding
} from "../scrub/reservations.ts";
import { goneFromList } from "../scrub/reads.ts";
import { couldBeFrom, sourcePlace, theTransferred, type ListedIssue, type ScrubGithub } from "../scrub/github.ts";
import { secondOf } from "../scrub/narrow.ts";
import { effectiveNow, markerHashOf, phaseStep, type ArchiveIdentity } from "../scrub/types.ts";
import { heldBy } from "../scrub/lock-check.ts";
import { handOver, lastTime } from "../scrub/hand-over.ts";
import { sessionView } from "../scrub/status.ts";
import { registeredAgents, versionWarning, type Group } from "./agents.ts";
import type { HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import { errMessage, errnoCode, errStatus, isChainArchive } from "../scrub/narrow.ts";
import { actionsSwitch, advance, requireReadableKinds, settingsLeft, switchLeft, unsettledAccess, repoPrivacy } from "../scrub/service.ts";
import {
	actionsOnRefusal,
	restartRefusal,
	restartedRecreate,
	staysUndone,
	waived,
	shiftDetails,
	type HaltDetail,
	waivableByPerson,
	waiveRefusal,
	waiveWords,
	waiveNeedsPrivacy
} from "../scrub/settle.ts";
import { HALT_WAYS, haltsOf, resumeCommand, type ResumeWay } from "../scrub/phases.ts";
import { emptyScrubState, type ChainRecord, type HaltRecord, type ScrubRecord, type ScrubState } from "../scrub/types.ts";
import { deleteWentUnanswered, goneByEarlierDelete, lateDeleteLine, openDeletes } from "../scrub/unanswered.ts";
import {
	lookById,
	openMoves,
	recordArrival,
	settleMoves,
	unconfirmedLine,
	withTransfer,
	withoutTransfer,
	type LookContext,
	type OpenMove
} from "../scrub/moves.ts";

/** What each scrub command takes: how many words, which flags take a value, which are switches. */
const COMMAND_FORMS: Record<
	string,
	{ words: number; values: string[]; switches: string[]; usage: string; summary: string; quiet?: boolean }
> = {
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
		summary: "Clear a chain's halt; --after-squat also starts over a recreated repo that is gone."
	},
	resolve: {
		words: 2,
		values: ["--adopted", "--reason"],
		switches: ["--not-transferred", "--gone"],
		usage:
			"resolve <chain> <record> --adopted <node id> [--reason <text>] | --gone --reason <text> | --not-transferred   (or: resolve <chain> claim | resolve <chain> delete)",
		summary:
			"Settle a pending transfer record; `resolve <chain> claim` clears a wedging claim; `resolve <chain> delete` releases a delete that never got an answer, a day after the last one."
	},
	waive: {
		words: 3,
		values: ["--reason"],
		switches: [],
		usage: "waive <chain> <kind> <item> --reason <text>",
		summary: "Waive a restore item or an org secret grant the broker recorded as failed (quote the reason)."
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
		values: ["--strand"],
		switches: [],
		usage: "retire <chain> [--strand <n>]",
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
	"batch-revoke": { words: 1, values: [], switches: [], usage: "batch-revoke <grantId>", summary: "End one batch grant." },
	status: {
		words: 1,
		values: [],
		switches: [],
		usage: "status [<chain>]",
		summary: "Show where every agent's scrubs stand, as session_status shows them, and the next command of what is stuck. It only reads."
	},
	"hand-over": {
		words: 1,
		values: ["--agent", "--key"],
		switches: [],
		// What doesn't fit may be a key: a refusal doesn't repeat it.
		quiet: true,
		usage: "hand-over <scrub id or repo> --agent <user> --key <sha256>",
		summary: "Give a scrub to another agent user and another key, of which only the hash is passed."
	}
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
 * flags may come before or after them. `--` ends the flags: everything after it is a word. A command's missing words keep their own messages.
 */
function parseArgs(command: string, rest: string[]): ParsedArgs {
	const form = COMMAND_FORMS[command];
	const parsed: ParsedArgs = { words: [], values: {}, switches: new Set() };
	if (!form) return parsed;
	const usage = `usage: sudo gh-broker scrub ${form.usage}`;
	let flags = true;
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i]!;
		if (flags && arg === "--") {
			flags = false;
			continue;
		}
		if (!flags || !arg.startsWith("-")) {
			if (parsed.words.length >= form.words) throw new Error(`unexpected extra argument${form.quiet ? "" : ` "${arg}"`} — ${usage}`);
			parsed.words.push(arg);
			continue;
		}
		const takesValue = form.values.includes(arg);
		if (!takesValue && !form.switches.includes(arg))
			throw new Error(`unknown flag${form.quiet ? "" : ` "${arg}"`} (put -- before a name that starts with a dash) — ${usage}`);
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

/** A halt's details in words, for the refusal of one that lacks them. */
const DETAIL_WORDS: Readonly<Record<HaltDetail, string>> = {
	expected: "the number the walk expected",
	originalNumber: "the issue's original number",
	landed: "the number it landed on",
	nodeId: "the issue's node id"
};

/** Why a halt that lacks what its shift is worked out from isn't accepted, and the ways on that work with it. */
function incompleteHalt(chain: ChainRecord, kind: HaltRecord["kind"], missing: readonly HaltDetail[]): string {
	const lacks = missing.map((detail) => DETAIL_WORDS[detail]).join(" and ");
	return `the ${kind} halt at ${chain.oldName} doesn't say ${lacks}, so it can't be accepted: the state file was edited or damaged. Nothing was changed. Put back a saved state with "sudo gh-broker scrub import <file>", or give the chain up with "sudo gh-broker scrub retire ${shellQuote(chain.oldName)}".`;
}

/** Why the chain has no halt `way` can take. */
function noHaltFor(way: ResumeWay, chainName: string, halts: readonly HaltRecord[]): string {
	const [first] = halts;
	if (!first) return `the chain at ${chainName} is not halted`;
	if (way === "--after-batch")
		return `the chain at ${chainName} carries no batch halt (${first.kind}${halts.length > 1 ? ` + ${halts.length - 1} more` : ""}); --after-batch is not its recovery`;
	if (HALT_WAYS[first.kind] === "--after-batch")
		return `the halt at ${chainName} is a batch halt (${first.kind}); resume --after-batch is its recovery`;
	if (way === "--accept-shift") return `the halt at ${chainName} is a squatter halt; remove the squatter, then resume --after-squat`;
	return `the halt at ${chainName} is not a squatter halt (${first.kind}); --accept-shift is the recovery`;
}

/** A scrub store as one command read it, with the one unfinished chain it names. */
interface ChainRead {
	path: string;
	seen: string;
	state: ScrubState;
	scrub: ScrubState["scrubs"][string];
	chain: ChainRecord;
}

/** Reads the store and finds the one unfinished chain at `chainName`; `apart` ends the refusal of two. */
function unfinishedChain(config: ConfigLayer, d: ScrubDeps, chainName: string, apart = "name them apart or retire one first"): ChainRead {
	const path = scrubStatePath(config);
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw unreadable(path, reading);
	const live = Object.values(reading.state.scrubs)
		.flatMap((scrub) => scrub.chains.map((chain) => ({ scrub, chain })))
		.filter(
			({ chain }) => chain.oldName.toLowerCase() === chainName.toLowerCase() && chain.phase !== "finished" && chain.phase !== "aborted"
		);
	const [found, another] = live;
	if (!found) throw new Error(`no unfinished chain at ${chainName} in the scrub store (a finished or aborted chain is history)`);
	if (another) throw new Error(`${live.length} unfinished chains at ${chainName} — ${apart}`);
	return { path, seen, state: reading.state, ...found };
}

/** The read's state with its chain replaced by `after`, by identity: a finished chain of the same name is left alone. */
function withChain({ state, scrub, chain }: ChainRead, after: ChainRecord): ScrubState {
	const chains = scrub.chains.map((c) => (c === chain ? after : c));
	return { ...state, scrubs: { ...state.scrubs, [scrub.scrubId]: { ...scrub, chains } } };
}

/** Saves the chain a command changed, with its manual.md line. */
function saveChain(config: ConfigLayer, d: ScrubDeps, read: ChainRead, after: ChainRecord, line: string | string[] | undefined): void {
	saveWithLine(d, config, read.path, withChain(read, after), read.seen, line);
}

/** Why the repo isn't started over when an issue on its way into it is not found, and the ways to go on. */
function lostMoveWays(chain: ChainRecord, { nodeId, record }: OpenMove): string {
	const name = shellQuote(chain.oldName);
	const lost = `if it was deleted, run "sudo gh-broker scrub resolve ${name} ${shellQuote(nodeId)} --gone --reason <text>" and then this again`;
	const elsewhere = "if it is in another repo, move it into the holding repo on GitHub and then run this again";
	return `issue #${record.originalNumber} was being moved into the recreated repo, which is gone, and it is not found in the holding repo: ${lost}; ${elsewhere}; otherwise, retire the chain: sudo gh-broker scrub retire ${name}`;
}

/**
 * `sudo gh-broker scrub resume <chain> --accept-shift | --after-squat` (design #291 §4c,
 * Halt and resume): the only recovery after the delete. --accept-shift applies the halt's
 * shift — a foreign issue or a 410 moves nextNumber past it and raises offset by one; our
 * own issue that landed on another number is recorded as the pending action intended, with
 * offset = landed − original and nextNumber = landed + 1. --after-squat clears a squatter
 * halt once a human has removed the squatter, and starts over a recreated repo that is gone
 * (halted or not). --after-batch lifts the batch halts. Each flag takes only halts of its own
 * kind, wherever they are in the chain's list; the ones left are printed with their commands.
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
	const read = unfinishedChain(config, d, chainName);
	const { chain } = read;
	const halts = haltsOf(chain);
	const way: ResumeWay = acceptShift ? "--accept-shift" : afterSquat ? "--after-squat" : "--after-batch";
	const mine = halts.filter((h) => HALT_WAYS[h.kind] === way);
	// Read only where the answer decides something: a squatter halt, or a recreated repo that may be gone.
	let there = afterSquat && (mine.length > 0 || chain.newId !== null) ? await d.identity(chain.oldName) : undefined;
	// Why a recreated repo that is gone isn't started over; a squatter halt is still cleared then.
	let why = afterSquat ? restartRefusal(chain) : undefined;
	// Moves into a recreated repo that is gone can't arrive any more.
	let gone: OpenMove[] = [];
	let startOver = false;
	if (afterSquat && chain.newId !== null && !there && why === undefined) {
		await requireOffOwnerList(d, chain, chain.newId, "nothing is started over");
		why = await heldRefusal(d, chain);
		// An issue on its way into it has to be in the holding repo still.
		gone = openMoves(chain, Number.POSITIVE_INFINITY).filter((m) => m.to === "back");
		if (gone.length > 0) {
			const holding = await holdingForLook(d);
			const context = lookContext(
				d,
				() => read.state,
				read.scrub.scrubId,
				() => chain,
				holding
			);
			for (const move of gone) {
				const seen = await lookById(context, move);
				if (seen.is !== "there") why = lostMoveWays(chain, move);
			}
		}
		there = await d.identity(chain.oldName); // last before the save: the name is still free
		startOver = !there && why === undefined;
	}
	const stays = afterSquat && chain.newId !== null && !there ? why : undefined;
	if (mine.length === 0 && !startOver) {
		const other =
			halts.length === 0 && there ? ` — ${there.fullName} (id ${there.id}) answers at the name, so nothing is started over` : "";
		throw new Error(stays ?? noHaltFor(way, chainName, halts) + other);
	}
	const lifted = acceptShift ? mine.slice(0, 1) : mine;
	const remaining = halts.filter((h) => !lifted.includes(h));
	const unhalted = { ...chain, halt: remaining[0] ?? null, haltMore: remaining.slice(1) };
	let updated: typeof chain;
	let line: string | undefined;
	let said: string;
	if (afterBatch) {
		// For `batch-identity` the repo is read again first: the original before the delete,
		// nothing at the name between the delete and the recreate, the new repo after it.
		if (mine.some((h) => h.kind === "batch-identity")) {
			const expectedId = chain.delete.confirmed !== null ? chain.newId : chain.oldId;
			const still = await d.identity(chain.oldName);
			const matches =
				expectedId === null ? !still : still?.id === expectedId && still.fullName.toLowerCase() === chain.oldName.toLowerCase();
			if (!matches)
				throw new Error(
					`the repo at ${chain.oldName} does not match the chain's record (expected ${expectedId === null ? "no repo there" : `id ${expectedId}`}, ${still ? `got id ${still.id} at ${still.fullName}` : "none there"}) — the ground has not moved back; --after-batch refuses`
				);
		}
		updated = unhalted;
		const kinds = mine.map((h) => h.kind).join(", ");
		line = `${chain.oldName}: the batch halt(s) lifted (${kinds}); ${remaining.length} halt(s) remain`;
		said = `resumed ${chainName}: removed ${kinds}${remaining.length > 0 ? `; ${remaining.length} halt(s) remain (the chain stays halted)` : "; the chain is unhalted"}.`;
	} else if (startOver) {
		updated = gone.reduce((c, move) => withoutTransfer(c, move.nodeId), restartedRecreate(unhalted));
		line = `${chain.oldName}: the recreated repo (id ${chain.newId}) is gone; the chain is back in deleted, with what was recorded about restoring it, its secrets and its onboarding dropped`;
		said = `resumed ${chainName}: the recreated repo (id ${chain.newId}) is gone, so the chain is back in deleted and repo_create starts a new one.`;
	} else if (afterSquat) {
		// A create-quieting halt's repo is the broker's own proven one and must still be there.
		// Any other squatter halt needs the name free.
		const quieting = mine.some((h) => h.label === "create-quieting");
		if (quieting && there?.id !== chain.newId)
			throw new Error(
				stays ??
					`the repo at ${chain.oldName} is not the chain's proven repo (id ${chain.newId}) — the quieting halt's recovery no longer applies; retire the chain and scrub again`
			);
		if (!quieting && there)
			throw new Error(`the repo at ${chain.oldName} (id ${there.id}) is still there — delete it first, then resume --after-squat`);
		updated = unhalted;
		said = `resumed ${chainName}: the squatter halt is cleared.${stays === undefined ? "" : ` The recreated repo is gone and is not started over: ${stays}`}`;
	} else {
		const halt = lifted[0]!;
		const details = shiftDetails(halt);
		if (details.is === "incomplete") throw new Error(incompleteHalt(chain, halt.kind, details.missing));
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
			} else if (standIn(halt.intent)) {
				// The placeholder's or notice's node goes into the chain's record (below).
			} else {
				const existing = Object.entries(movedOut).find(([, m]) => m.originalNumber === halt.originalNumber);
				delete movedOut[`pending:${halt.nodeId}`];
				movedOut[halt.nodeId!] = {
					...(existing?.[1] ?? {}),
					originalNumber: halt.originalNumber!,
					resolution: "transferred-back",
					landedNumber: halt.landed,
					...(halt.landedNode === undefined ? {} : { landedNode: halt.landedNode })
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
		const moved = { ...unhalted, offset, nextNumber, movedOut, rebuilt, foreign };
		const stood = halt.kind === "shift" ? standIn(halt.intent) : undefined;
		updated = advance(stood ? recordStandIn(moved, stood, halt.originalNumber!, halt.nodeId!, halt.landed!) : moved);
		// An issue that landed on another number is recorded now, so no move of it is open.
		if (halt.kind === "shift" && halt.intent === "transfer-back") updated = withoutTransfer(updated, halt.nodeId!);
		line =
			halt.kind === "shift"
				? `${chain.oldName}: issue #${halt.originalNumber} landed as #${halt.landed} (a shift, the ${halt.intent ?? "action"}'s landing); offset ${offset}, nextNumber ${nextNumber}`
				: `${chain.oldName}: number ${halt.expected} is ${halt.kind === "gone" ? "held by a deleted issue (410)" : `a foreign issue (node ${halt.nodeId})`} — accepted shift +1; offset ${offset}, nextNumber ${nextNumber}`;
		said = `resumed ${chainName}: the ${halt.kind} halt is cleared, offset ${offset}, nextNumber ${nextNumber}.`;
	}
	saveChain(config, d, read, updated, line);
	d.log(said);
	// Every reason that goes is printed. A batch refusal's cause is not checked again here.
	for (const h of lifted) d.log(`lifted ${h.kind}${h.kind === "batch-refused" ? " (not checked again)" : ""}: ${cleanHaltText(h.reason)}`);
	for (const h of remaining) d.log(`still halted: ${cleanHaltText(h.reason)} — ${resumeCommand(chain.oldName, h.kind)}`);
	return 0;
}

type Scoped = { scrub: ScrubRecord; chain: ChainRecord };

/** What a look at a chain's open moves reads, for a root command. */
function lookContext(d: ScrubDeps, state: () => ScrubState, scrubId: string, chain: () => ChainRecord, holding: HoldingId): LookContext {
	return {
		reads: {
			issueNodeById: (id) => d.issueNodeById(id),
			findTransferredIssue: async (repoId, createdAt, leftOut = new Set()) => {
				const found = theTransferred(await d.holdingIssuesAt(holding(), createdAt), repoId, leftOut);
				return found && { nodeId: found.nodeId, number: found.number };
			},
			issuesAt: (fullName, repoId, createdAt) => d.issuesAt(fullName, repoId, createdAt),
			issueAt: (fullName, number) => d.issueAt(fullName, number)
		},
		scrubId,
		chain: chain(),
		state,
		holdingId: () => holding(),
		holdingIssuesAt: (createdAt) => d.holdingIssuesAt(holding(), createdAt)
	};
}

/** The holding repo's id, or why it isn't known. */
type HoldingId = () => number;

/** The holding repo's id for a look. A failed read is kept: a look that needs the id can't tell, and says why. */
const holdingForLook = (d: ScrubDeps): Promise<HoldingId> =>
	d.holdingRepoId().then(
		(id) => () => {
			if (id === undefined) throw new Error("the holding repo does not resolve");
			return id;
		},
		(err: unknown) => () => {
			throw new Error(`the holding repo could not be read (${errMessage(err)})`, { cause: err });
		}
	);

/**
 * A root command's look at the open moves: what has arrived is recorded in the chain, with its `manual.md`
 * lines. Nothing is sent and nothing is saved here. An arrival on a wrong number is left for the agent's call,
 * which halts the chain.
 */
async function lookMoves(d: ScrubDeps, state: ScrubState, { scrub, chain }: Scoped): Promise<{ chain: ChainRecord; lines: string[] }> {
	let current = chain;
	const lines: string[] = [];
	if (openMoves(current, d.now()).length === 0) return { chain, lines };
	const holding = await holdingForLook(d);
	const at = new Date(d.now()).toISOString();
	await settleMoves(
		{
			recorded: () => current,
			context: () =>
				lookContext(
					d,
					() => state,
					scrub.scrubId,
					() => current,
					holding
				),
			save: async (arrivals) => {
				for (const arrival of arrivals) {
					const recorded = recordArrival(current, arrival, { at });
					if (recorded.halt) continue;
					current = advance(recorded.chain);
					if (recorded.line) lines.push(`${current.oldName}: ${recorded.line}`);
				}
			}
		},
		() => true,
		undefined,
		d.now()
	);
	return { chain: current, lines };
}

/**
 * `sudo gh-broker scrub resolve <chain> <record>` (design #291 §4c, the adoption's named
 * recovery): settle an unresolved `pending:<node id>` transfer record once a human has
 * established where the issue is. `--adopted <node id>` records it in holding under the
 * node id the human found; `--not-transferred` drops it (the issue never left the old
 * repo). The walk continues on the next action.
 */
async function resolve(rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
	const args = parseArgs("resolve", rest);
	const [chainName, record] = args.words;
	const adopted = args.values["--adopted"];
	const notTransferred = args.switches.has("--not-transferred");
	const gone = args.switches.has("--gone");
	const outcomes = [adopted !== undefined, notTransferred, gone].filter(Boolean).length;
	if (!chainName || !record || (record !== "claim" && record !== "delete" && outcomes === 0))
		throw new Error(
			"name the chain and the record, and one outcome: sudo gh-broker scrub resolve <chain> <record> --adopted <node id> [--reason <text>] | --gone --reason <text> | --not-transferred (or `resolve <chain> claim` to clear a wedging claim)"
		);
	if (outcomes > 1) throw new Error("give one outcome: --adopted <node id>, --gone or --not-transferred");
	const reason = args.values["--reason"];
	if ((record === "claim" || record === "delete") && (outcomes > 0 || reason !== undefined))
		throw new Error(`\`resolve <chain> ${record}\` takes no outcome flag: drop --adopted / --gone / --not-transferred`);
	if (notTransferred && reason !== undefined) throw new Error("--not-transferred takes no --reason: GitHub has to show it");
	if (gone && reason === undefined) throw new Error('--gone needs --reason "<why it is lost>"');
	if (reason !== undefined && reason.length > ROOT_REASON_MAX)
		throw new Error(`a reason is at most ${ROOT_REASON_MAX} characters (this one has ${reason.length})`);
	const read = unfinishedChain(config, d, chainName);
	const { scrub, chain } = read;
	if (record === "delete") return await resolveDelete(read, config, d);
	if (record === "claim") {
		// Root's claim clear (design §4c): a claim whose holder died for good (a crash, a
		// non-refundable error with no takeover) wedges the walk; this drops it. The next
		// number-consuming call re-runs the pre-check and re-claims.
		if (!chain.claim) throw new Error(`no claim is held at ${chainName}`);
		// The claim goes; a move of that number that is open stays open by itself. What has arrived is recorded first.
		const { claim } = chain;
		const looked = await lookMoves(d, read.state, { scrub, chain });
		const claimed = openMoves(looked.chain, Number.POSITIVE_INFINITY).find(
			(m) => m.to === "back" && m.record.originalNumber + looked.chain.offset === claim.number
		);
		const kept =
			claimed && !looked.chain.transfers?.[claimed.nodeId] ? withTransfer(looked.chain, claimed.nodeId, claim.at).chain : looked.chain;
		saveChain(config, d, read, { ...kept, claim: null }, [
			...looked.lines,
			`${chain.oldName}: the number claim on #${claim.number} (${claim.intent}) was cleared by root`
		]);
		d.log(`cleared the claim on #${chain.claim.number} at ${chainName}.`);
		return 0;
	}
	if (gone && reason !== undefined) return resolveGone(config, d, read, record, reason);
	const key = `pending:${record}`;
	const pending = chain.movedOut[key];
	if (!pending) throw new Error(`no pending transfer record "pending:${record}" at ${chainName}`);
	// Root's word isn't enough: GitHub is asked first, and a read that fails or settles nothing refuses with the store
	// untouched. `seen` was taken before the reads, so a change meanwhile stops the save.
	const movedOut = { ...chain.movedOut };
	delete movedOut[key];
	const settled = withoutTransfer(chain, record);
	if (adopted === undefined) {
		await proveNotTransferred(d, chain, record, pending);
		saveChain(
			config,
			d,
			read,
			{ ...settled, movedOut },
			`${chain.oldName}: transfer record for issue #${pending.originalNumber} resolved as never transferred`
		);
		d.log(`resolved ${key} at ${chainName} as never transferred.`);
		// Root's word ends the move at once, but the request may still be on its way.
		d.log(`The move could still arrive in the holding repo. If it does, the count before a delete finds one issue more than recorded.`);
		if (chain.unlocked?.[String(pending.originalNumber)])
			d.log(
				`Issue #${pending.originalNumber} was unlocked by the broker and is still unlocked. The next move action locks it again; this command sent nothing.`
			);
		return 0;
	}
	const found = await proveAdopted(d, config, read.state, { scrub, chain }, record, adopted, pending, reason !== undefined);
	movedOut[adopted] = {
		originalNumber: pending.originalNumber,
		resolution: "in-holding",
		createdAt: reason === undefined ? (pending.createdAt ?? "") : found.createdAt
	};
	if (reason === undefined) {
		saveChain(
			config,
			d,
			read,
			{ ...settled, movedOut },
			`${chain.oldName}: transfer record for issue #${pending.originalNumber} resolved as adopted (node ${adopted})`
		);
		d.log(`resolved ${key} at ${chainName} as in-holding under ${adopted}.`);
		return 0;
	}
	const { number: holding, unchecked } = found;
	const at = new Date(effectiveNow(read.state, d.now())).toISOString();
	const word = { number: pending.originalNumber, node: record, adopted, holding, at, reason, unchecked };
	saveRootRecord(
		config,
		d,
		read,
		{ ...settled, movedOut, confirmed: [...(chain.confirmed ?? []), word] },
		`${chain.oldName}: issue #${pending.originalNumber} is recorded as matched by hand to holding issue #${holding} by root: ${reason}`
	);
	d.log(`resolved ${key} at ${chainName} as in-holding under ${adopted}, on your word.${uncheckedNote(unchecked)}`);
	return 0;
}

/** The longest reason root may record: it is shown whole in a delete's approval. */
const ROOT_REASON_MAX = 300;

/** {@link saveChain} for a record root makes on its own word, which also ends the delete approvals of the repo. */
function saveRootRecord(config: ConfigLayer, d: ScrubDeps, read: ChainRead, after: ChainRecord, line: string): void {
	const now = effectiveNow(read.state, d.now());
	const next = withoutDeleteApprovals(withChain(read, after), read.chain, now, cooldownMs(config, now));
	saveWithLine(d, config, read.path, next, read.seen, line);
}

/** `resolve --gone --reason`: the issue is found nowhere GitHub can show it, and root says it is lost. */
async function resolveGone(config: ConfigLayer, d: ScrubDeps, read: ChainRead, record: string, reason: string): Promise<number> {
	const { chain, state } = read;
	const entry = chain.movedOut[record];
	const unsettled = chain.movedOut[`pending:${record}`];
	// A move that got no answer may still arrive, so "not found" proves nothing about it.
	if (unsettled)
		refuse(
			`the transfer of issue #${unsettled.originalNumber} was sent and got no answer, so it can still arrive; settle it with --adopted <node id> or --not-transferred`,
			retireWay(chain)
		);
	if (!entry || (entry.resolution !== "in-holding" && entry.resolution !== "rebuilt-pending"))
		return refuse(`there is no record of issue node ${record} in the holding repo at ${chain.oldName}`);
	const number = entry.originalNumber;
	// abort only runs while the original is not deleted.
	if (chain.retry?.includes(record))
		refuse(
			`issue #${number} was sent back by abort and got no answer, so it can still arrive${chain.delete.confirmed === null ? "; run abort again" : ""}`,
			retireWay(chain)
		);
	const { claim } = chain;
	// A rebuild's claim is waited out; a transfer back's claim is an open move, which no time closes.
	if (claim?.intent === "rebuild" && claim.number - chain.offset === number && !claimStale(claim, d.now()))
		refuse(
			`a ${claim.intent} claimed number ${claim.number} at ${claim.at} and has no answer, so issue #${number} can still arrive; run this again after ${new Date(Date.parse(claim.at) + CLAIM_STALE_MS).toISOString()}`
		);
	// A request that is out may still arrive, unless the repo it goes into is shown gone.
	const open = openMoves(chain, Number.POSITIVE_INFINITY).some((move) => move.key === record);
	if (open && (await repoToSearch(d, chain)) !== undefined)
		refuse(`issue #${number} is being moved and GitHub hasn't confirmed it, so it can still arrive`, retireWay(chain));
	const others = await proveGone(d, config, state, read, record, entry);
	const movedOut = { ...chain.movedOut };
	const at = new Date(effectiveNow(read.state, d.now())).toISOString();
	// Fewer were found than are missing: these are there, and GitHub can't say which record each belongs to.
	const unchecked = others.length > 0 ? [`of that second, and it may be another record's issue: ${others.join("; ")}`] : [];
	const lost = [...(chain.lost ?? []), { number, node: record, at, reason, unchecked }];
	let after: ChainRecord = { ...chain, movedOut, lost };
	if (entry.resolution === "rebuilt-pending") movedOut[record] = { ...entry, resolution: "rebuilt" };
	else {
		// The number is free: the walk gives it a placeholder.
		delete movedOut[record];
		const claimed = claim?.intent === "transfer-back" && claim.number - chain.offset === number;
		after = { ...after, maxNumber: Math.max(chain.maxNumber, number), claim: claimed ? null : claim };
	}
	after = withoutTransfer(after, record);
	// A lost issue is locked nowhere; the copy of a rebuilt one still is owed its lock.
	if (entry.resolution === "in-holding") after = paid(after, number);
	saveRootRecord(config, d, read, advance(after), `${chain.oldName}: issue #${number} is recorded as lost by root: ${reason}`);
	d.log(`recorded issue #${number} at ${chain.oldName} as lost.${uncheckedNote(unchecked)}`);
	return 0;
}

/** An issue of a listing, as a link with what is known about where it came from. */
function candidate(repo: string | undefined, issue: ListedIssue): string {
	const link = repo ? `https://github.com/${repo}/issues/${issue.number}` : `#${issue.number} in the holding repo`;
	const source = issue.from.includes(null) ? "a source GitHub hides" : "moved from the other repo";
	return `#${issue.number} ${link} (node ${issue.nodeId}, ${source})`;
}

type PendingRecord = ChainRecord["movedOut"][string];

/** One GitHub read for `resolve`; a failure refuses and names the read. */
async function readFor<T>(what: string, read: () => Promise<T>): Promise<T> {
	try {
		return await read();
	} catch (err) {
		throw new Error(`could not ${what} (${errMessage(err)}) — nothing was changed`, { cause: err });
	}
}

/** A refusal of `resolve` that names what else is left to do. */
function refuse(why: string, after = ""): never {
	throw new Error(`${why} — nothing was changed${after}`);
}

/** The source issue of a record still in the old repo, under another number than the recorded one. */
function renumbered(chain: ChainRecord, record: string, found: number, recorded: number): never {
	return refuse(
		`node ${record} is issue #${found} in ${chain.oldName}, not the recorded #${recorded}`,
		`${retireWay(chain)}; or move the issue into the holding repo by hand and run the action again`
	);
}

/** `resolve --adopted <node id>`: the named issue must be in the holding repo, carry the record's creation time and a
 * transfer from the chain's old repo, be on no chain's record, and be the only one that could be it. With root's reason,
 * what GitHub can't answer (a missing or other creation time, a rival, a hidden source, the listing's page cap) is
 * reported as unchecked in place of a refusal. */
async function proveAdopted(
	d: ScrubDeps,
	config: ConfigLayer,
	state: ScrubState,
	scope: { scrub: { scrubId: string }; chain: ChainRecord },
	record: string,
	adopted: string,
	pending: PendingRecord,
	reasoned: boolean
): Promise<{ number: number; createdAt: string; unchecked: string[] }> {
	const { chain } = scope;
	const unchecked: string[] = [];
	const unsure = (why: string, after = retireWay(chain)): void => {
		if (reasoned) unchecked.push(why);
		else
			refuse(
				why,
				`${after}. If you know it is this issue: sudo gh-broker scrub resolve ${shellQuote(chain.oldName)} ${shellQuote(record)} --adopted ${shellQuote(adopted)} --reason <text>`
			);
	};
	const { createdAt } = pending;
	if (!createdAt) unsure(`the pending record for node ${record} holds no creation time, so nothing can prove where ${adopted} came from`);
	const recorded = recordedNodes(state);
	if (recorded.has(adopted)) refuse(`node ${adopted} is already recorded in the scrub store`);
	const holdingId = (await readFor("read the holding repo", () => d.holdingRepoId())) ?? refuse("the holding repo does not resolve");
	const source = await readFor(`read node ${record}`, () => d.issueNodeById(record));
	const place = await sourcePlace(source, { oldId: chain.oldId, number: pending.originalNumber }, async () => holdingId);
	if (place.at === "renumbered") renumbered(chain, record, place.node.number, pending.originalNumber);
	if (place.at === "old")
		refuse(`node ${record} is still issue #${place.node.number} in ${chain.oldName}: it did not transfer; use --not-transferred`);
	if (place.at === "elsewhere") refuse(`node ${record} is in repo id ${place.node.repoDatabaseId}, neither ${chain.oldName} nor holding`);
	if (place.at === "holding" && place.node.nodeId !== adopted)
		refuse(`node ${record} itself sits in holding (the transfer kept its id), so ${adopted} is not its issue`);
	const node =
		(await readFor(`read node ${adopted}`, () => d.issueOrigin(adopted))) ?? refuse(`node ${adopted} is not an issue GitHub can find`);
	if (node.repoDatabaseId !== holdingId) refuse(`node ${adopted} is in repo id ${node.repoDatabaseId}, not in the holding repo`);
	// A record without a time is judged by the named issue's, so its rivals are still looked for.
	const at = createdAt || node.createdAt;
	if (createdAt && secondOf(node.createdAt, "its creation time") !== secondOf(createdAt, "the recorded creation time"))
		unsure(`node ${adopted} was created at ${node.createdAt}, not at the recorded ${createdAt}`, "");
	if (!node.from.includes(chain.oldId)) {
		const why = `node ${adopted} has no transfer from ${chain.oldName} (repo id ${chain.oldId})`;
		if (!node.from.includes(null)) refuse(why);
		unsure(`${why} (GitHub hides the source of one of its transfers)`);
	}
	const found = { number: node.number, createdAt: node.createdAt, unchecked };
	// The history names the old repo here; a record of any other repo it names could be this issue's as well.
	const rivals = pendingAt(state, scope, at, [`pending:${record}`], node.from);
	if (rivals.length > 0) unsure(`another pending record (${rivals.join(", ")}) of that second fits ${adopted} as well`);
	let listed: ListedIssue[];
	try {
		listed = await d.holdingIssuesAt(holdingId, at);
	} catch (err) {
		const why = `could not list the holding issues of that second (${errMessage(err)})`;
		if (!(err instanceof Error && "pageCap" in err)) refuse(why);
		unsure(why);
		return found;
	}
	let fit: ListedIssue | undefined;
	try {
		fit = theTransferred(listed, chain.oldId, recorded);
	} catch (err) {
		const links = couldBeFrom(listed, chain.oldId, recorded).map((i) => candidate(config.scrub?.holdingRepo, i));
		unsure(`${errMessage(err)}: ${links.join("; ")}`);
		return found;
	}
	if (fit?.nodeId !== adopted) {
		const other = fit ? `; the one that fits is ${candidate(config.scrub?.holdingRepo, fit)}` : "";
		unsure(`node ${adopted} is not among the holding repo's issues of that second${other}`, "");
	}
	return found;
}

/**
 * Refuses `--gone` unless both places the issue can be are read now and show that it is missing: its node, then the
 * holding repo and the chain's repo for the issues of its second. A hidden source, or an issue somewhere else, is not
 * gone.
 */
async function proveGone(
	d: ScrubDeps,
	config: ConfigLayer,
	state: ScrubState,
	read: ChainRead,
	record: string,
	entry: PendingRecord
): Promise<string[]> {
	const { chain, scrub } = read;
	const holdingId = (await readFor("read the holding repo", () => d.holdingRepoId())) ?? refuse("the holding repo does not resolve");
	const node = await readFor(`read node ${record}`, () => d.issueNodeById(record));
	if (node) {
		const issue = `node ${record} is`;
		if (node.repoDatabaseId === holdingId) refuse(`${issue} still issue #${node.number} in the holding repo, so it is not gone`);
		if (node.repoDatabaseId === chain.oldId)
			refuse(`${issue} issue #${node.number} in ${chain.oldName}: it is back, not gone. abort finds it there and records it`);
		if (node.repoDatabaseId === chain.newId)
			refuse(`${issue} issue #${node.number} in the recreated repo, so it is not gone`, retireWay(chain));
		refuse(
			`${issue} issue #${node.number} in another repo (id ${node.repoDatabaseId}), so it is not gone: transfer it into the holding repo on GitHub, then go on. Should it get a new id there, this record points to nothing and only retire is left`,
			retireWay(chain)
		);
	}
	if (entry.resolution === "rebuilt-pending" && archivedHere(d, config, read, record))
		refuse(`this scrub's archive holds node ${record}, so its text isn't lost: issue holding_delete for it, which records that it is gone`);
	const createdAt =
		entry.createdAt || refuse(`the record holds no creation time, so the issue can't be looked for under another id`, retireWay(chain));
	const second = secondOf(createdAt, "the recorded creation time");
	// Issues this scrub has on record are accounted for. An ended scrub's record can't explain one that is here.
	const known = nodesOf(rivalChains(state, { scrub, chain }, "holding"));
	const found = await couldBeElsewhere(d, config, chain, { holdingId, createdAt, known });
	// The records known to be of that second whose issue is missing, this one included. Counting more lets more
	// through, so a record without a time, or whose node is found, doesn't count.
	let unplaced = 1;
	for (const [key, other] of Object.entries(chain.movedOut)) {
		if (key === record || recordSecond(other) !== second) continue;
		const pending = key.startsWith("pending:");
		if (!pending && other.resolution !== "in-holding" && other.resolution !== "rebuilt-pending") continue;
		const source = pending ? key.slice("pending:".length) : key;
		if (!(await readFor(`read node ${source}`, () => d.issueNodeById(source)))) unplaced++;
	}
	if (found.length >= unplaced)
		refuse(`issue #${entry.originalNumber} may not be gone: of its second, ${found.join("; ")}`, retireWay(chain));
	return found;
}

/** Whether this scrub's own archive for the chain holds the original with this node id. */
function archivedHere(d: ScrubDeps, config: ConfigLayer, { scrub, chain }: ChainRead, node: string): boolean {
	const identity = { scrubId: scrub.scrubId, oldId: chain.oldId };
	const path = archiveFilePath(config, chain.oldName, identity);
	try {
		return archiveHolds(parseArchive(d.readArchive(path), identity), node);
	} catch (err) {
		if (errnoCode(err) === "ENOENT") return false;
		return refuse(`the chain's archive at ${path} is unreadable: ${errMessage(err)}`);
	}
}

/** The issues of that second in the holding repo and in the chain's repo that no record accounts for and that the
 * recorded issue could have become, each as a link. A repo that can't be read in full refuses. */
async function couldBeElsewhere(
	d: ScrubDeps,
	config: ConfigLayer,
	chain: ChainRecord,
	{ holdingId, createdAt, known }: { holdingId: number; createdAt: string; known: ReadonlySet<string> }
): Promise<string[]> {
	const listed = await readFor("list the holding issues of that second", () => d.holdingIssuesAt(holdingId, createdAt));
	const found = couldBeFrom(listed, chain.oldId, known).map((i) => candidate(config.scrub?.holdingRepo, i));
	const repoId = await repoToSearch(d, chain);
	if (repoId === undefined) return found;
	let there: ListedIssue[] = [];
	try {
		there = await d.issuesAt(chain.oldName, repoId, createdAt);
	} catch (err) {
		const unconfirmed = chain.delete.attempted !== null && chain.delete.confirmed === null;
		refuse(
			`could not list the issues of ${chain.oldName} (${errMessage(err)})`,
			unconfirmed ? `. The original's delete isn't confirmed. Reserve the delete first, which confirms it` : ""
		);
	}
	return [...found, ...couldBeFrom(there, holdingId, known).map((i) => candidate(chain.oldName, i))];
}

/** The id of the chain's repo to search, the original or the recreated one, or undefined where neither exists. */
async function repoToSearch(d: ScrubDeps, chain: ChainRecord): Promise<number | undefined> {
	if (chain.delete.confirmed === null) return chain.oldId;
	if (chain.newId === null) return undefined;
	const there = await readFor(`read ${chain.oldName}`, () => d.identity(chain.oldName));
	if (there?.id === chain.newId) return chain.newId;
	await requireOffOwnerList(d, chain, chain.newId, "nothing was changed");
	return undefined;
}

/** GitHub answers 404 for a repo the token can't see too: the owner's list has to lack it as well. */
async function requireOffOwnerList(d: ScrubDeps, chain: ChainRecord, id: number, consequence: string): Promise<void> {
	const listed = await d.ownerListHas(chain.oldName, id, chain.ownerType);
	if (!goneFromList(listed))
		throw new Error(
			`${chain.oldName} answers 404, but the recreated repo (id ${id}) ${listed.present ? "is still in the owner's repo list" : "could not be shown gone: the owner's repo list changed between two reads"} — ${consequence}`
		);
}

/** `resolve --not-transferred`: the source node (the record's key) must still be the recorded issue of the old repo. */
async function proveNotTransferred(d: ScrubDeps, chain: ChainRecord, record: string, pending: PendingRecord): Promise<void> {
	const node = await readFor(`read node ${record}`, () => d.issueNodeById(record));
	const holding = () => readFor("read the holding repo", () => d.holdingRepoId());
	const place = await sourcePlace(node, { oldId: chain.oldId, number: pending.originalNumber }, holding);
	if (place.at === "unfound") refuse(`node ${record} is not an issue GitHub can find, so it is not shown to still be in ${chain.oldName}`);
	if (place.at === "renumbered") renumbered(chain, record, place.node.number, pending.originalNumber);
	if (place.at === "holding" || place.at === "elsewhere")
		refuse(
			`node ${record} is an issue in repo id ${place.node.repoDatabaseId}${place.at === "holding" ? " (the holding repo): it did move; resolve it with --adopted" : `, neither ${chain.oldName} (repo id ${chain.oldId}) nor holding`}`
		);
}

/** Why a recreated repo that is gone isn't started over although nothing is recorded as moved back: an issue recorded
 * in holding isn't shown to be there. A move back that got no answer may have taken it, and a halt or `resolve claim`
 * drops the only note of that. */
async function heldRefusal(d: ScrubDeps, chain: ChainRecord): Promise<string | undefined> {
	let holdingId: Promise<number | undefined> | undefined;
	const holding = () => (holdingId ??= readFor("read the holding repo", () => d.holdingRepoId()));
	const missing: number[] = [];
	for (const [nodeId, m] of issuesInHolding(chain).filter(([key]) => !key.startsWith("pending:"))) {
		const node = await readFor(`read node ${nodeId}`, () => d.issueNodeById(nodeId));
		const place = await sourcePlace(node, { oldId: chain.oldId, number: m.originalNumber }, holding);
		if (place.at !== "holding") missing.push(m.originalNumber);
	}
	if (missing.length === 0) return undefined;
	const issues = missing.map((n) => `#${n}`).join(" ");
	return `${issues} is recorded in the holding repo and is not shown to be there, so it may have gone with the recreated repo, and nothing is started over${retireWay(chain)}`;
}

/** The pages root looks at before going on after a delete that never got an answer (none of them shows a request that is still waiting). */
function releasePages(chain: ChainRecord, first: string): string[] {
	const [owner = "", name = ""] = chain.oldName.split("/");
	const audit =
		chain.ownerType === "User"
			? "https://github.com/settings/security-log?q=action:repo.destroy"
			: `https://github.com/organizations/${owner}/settings/audit-log?q=action:repo.destroy`;
	const gone = chain.delete.confirmed !== null;
	// With a DELETE an earlier scrub of the name sent, the log can list that name more than once.
	const earlier = first < (chain.sessions[0]?.openedAt ?? first);
	return [
		gone ? `https://github.com/${owner}/${name} must show "not found".` : `https://github.com/${owner}/${name} must show the repo.`,
		gone
			? `${audit} must list ${chain.oldName} ${earlier ? "" : "exactly once "}since ${first} (the first of these deletes)${earlier ? ", and every entry must be a delete you know of, this scrub's or an earlier one's" : ""}. If it isn't listed, the repo wasn't deleted but moved or hidden: don't go on, find it first.`
			: `${audit} must not list ${chain.oldName} since ${first}. If it does, the repo was deleted and moved: don't go on, find out first.`,
		"https://www.githubstatus.com must show no open incident.",
		"None of these pages shows a delete that is still waiting."
	];
}

/**
 * `sudo gh-broker scrub resolve <chain> delete` (design #383): release the DELETEs that never got an answer,
 * a day after the last one, once the repo at the name is what it should be. Moves nothing; going on takes a
 * further session.
 */
async function resolveDelete(read: ChainRead, config: ConfigLayer, d: ScrubDeps): Promise<number> {
	const { chain } = read;
	// Any phase: a delete taken over from an earlier scrub is open before this chain has deleted anything.
	const deletes = openDeletes(chain, d.now());
	if (!deletes) throw new Error(`No delete of ${chain.oldName} without an answer is open. Nothing was changed.`);
	const { first, last, release: ready } = deletes;
	const pages = releasePages(chain, first).join(" ");
	let live: { id: number; fullName: string } | undefined;
	try {
		live = await d.identity(chain.oldName);
	} catch (err) {
		throw new Error(`The repo at ${chain.oldName} could not be read (${errMessage(err)}). Nothing was changed.`, { cause: err });
	}
	// Before the day check: a repo that an earlier scrub's DELETE took has no day to wait for.
	if (!live && chain.delete.confirmed === null) {
		const earlier = goneByEarlierDelete(chain, d.now());
		if (earlier) throw new Error(`${earlier} Nothing was changed.`);
	}
	if (d.now() < ready)
		throw new Error(
			`The last delete without an answer was sent at ${last}. Run this again after ${new Date(ready).toISOString()}. Nothing was changed. Until then, look on GitHub: ${pages}`
		);
	if (chain.delete.confirmed === null) {
		if (!live) throw new Error("The repo is gone, so the delete did finish. Reserve the delete, which confirms it. Nothing was changed.");
		if (live.id !== chain.oldId)
			throw new Error(
				`There is a repo at ${chain.oldName} (id ${live.id}), but the old repo has id ${chain.oldId}. Find out who made it and remove or rename it, then run this again. Nothing was changed.`
			);
	} else if (live) {
		throw new Error(
			`There is a repo at ${chain.oldName} (id ${live.id}), but the old one was deleted and the new one isn't created yet. Find out who made it and remove or rename it, then run this again. Nothing was changed.`
		);
	}
	const at = new Date(d.now()).toISOString();
	saveChain(
		config,
		d,
		read,
		{ ...chain, deleteCleared: at },
		`${chain.oldName}: the delete sent at ${last} that never got an answer was released by root`
	);
	const hours = Math.floor((d.now() - Date.parse(last)) / 3_600_000);
	d.log(
		`Released: the repo at ${chain.oldName} is ${chain.delete.confirmed === null ? `there with its old id, as it should be` : "gone, as it should be"}, ${hours} hours after the last delete without an answer. Before you go on, look at these pages: ${pages} If they don't fit, don't open a session. If they do: open a session, then ${chain.delete.confirmed === null ? "abort" : "repo_create"}.`
	);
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
			found.push({
				label: `scrub ${parsed.scrubId}, old repo id ${parsed.oldId}${
					parsed.issues.some((i) => i.movedBack === true)
						? ' (entries with "movedBack": true were archived right before the issue went back into the repo, because a delete of it never got an answer; they are copies for a restore, not proof that holding_delete ran)'
						: ""
				}`,
				text: d.readArchive(path)
			});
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
	// With no unfinished chain, the retired ones that left something behind: their settings are restored by hand.
	const found = live.length > 0 ? live : matches.filter(strandedChain);
	if (found.length === 0)
		throw new Error(`no unfinished chain at ${chainName} in the scrub store (a finished or aborted chain is history)`);
	if (live.length > 1) throw new Error(`${live.length} unfinished chains at ${chainName} — name them apart or retire one first`);
	for (const chain of found) {
		if (!chain.snapshot) throw new Error(`the chain at ${chainName} has no snapshot yet — settings_snapshot runs first`);
		if (found.length > 1) d.log(`# retired ${chain.abortedAt}, old repo id ${chain.oldId}`);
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
	}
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
	// A first, records-shaped gate, over the unfinished chains: a record of theirs IS an issue in holding.
	// An ended chain's records are passed over, and the live count below decides for them.
	const records = (ended: boolean): string[] =>
		(scrub?.chains ?? [])
			.filter((c) => chainOver(c) === ended)
			.flatMap((c) => issuesInHolding(c).map(([nodeId, m]) => `${c.oldName} #${m.originalNumber} (${nodeId})`));
	const holding = records(false);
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
	const passed = records(true).map((r) => `passed over the record of an ended chain, as holding has no issue: ${r}`);
	let saved = false;
	if (scrub && reading.status === "ok" && (scrub.holdingLock || passed.length > 0)) {
		saved = true;
		const lock = scrub.holdingLock;
		const cleared = lock ? [`scrub ${scrubId}: the abandoned holding lock (acquired ${lock.acquiredAt}) was cleared by root`] : [];
		saveWithLine(
			d,
			config,
			path,
			{ ...reading.state, scrubs: { ...reading.state.scrubs, [scrubId]: { ...scrub, holdingLock: null } } },
			seen,
			[...cleared, ...passed.map((p) => `scrub ${scrubId}: lock-clear ${p}`)]
		);
		for (const p of passed) d.log(p);
		if (lock) d.log(`cleared the holding lock of scrub ${scrubId} in the state.`);
	}
	if (!marker) return 0;
	if (!markerIs) {
		d.log(`The SCRUB-LOCK.json marker on holding is of scrub ${marker.content.scrubId}, not this one; it was left alone.`);
		return 0;
	}
	if (stateHolds && scrub && marker.content.tokenHash !== markerHashOf(scrub)) {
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
	// With nothing to save, no save has looked for a call. With no state folder there is none, and no lock to take.
	if (!saved && existsSync(dirname(path))) lockedState(path, ROOT_WAIT, () => requireNoRunningCall(path), rootRefused(path));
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

type Standing = "unsettled" | "rebuilt" | "back" | "maybe-back" | "copied" | "maybe-copied" | "held";

/** Where a transfer back or a rebuild of `original` that landed elsewhere put it: its standing `shift` halt says. */
function landedOn(chain: ChainRecord, intent: "transfer-back" | "rebuild", original: number): number | undefined {
	return haltsOf(chain).find((h) => h.kind === "shift" && h.intent === intent && h.originalNumber === original)?.landed;
}

/** Where one of `issuesInHolding`'s issues stands, by its record, the standing `shift` halts, the open moves and the
 * claim, and the number it landed on or was rebuilt as, where known. */
function standing(chain: ChainRecord, key: string, m: ChainRecord["movedOut"][string]): { as: Standing; number?: number } {
	const claimed = (intent: string): boolean => chain.claim?.intent === intent && chain.claim.number - chain.offset === m.originalNumber;
	const landed = landedOn(chain, "transfer-back", m.originalNumber);
	const copy = landedOn(chain, "rebuild", m.originalNumber);
	if (key.startsWith("pending:")) return { as: "unsettled" };
	if (m.resolution === "rebuilt-pending") return { as: "rebuilt", number: copy ?? m.landedNumber };
	if (landed !== undefined) return { as: "back", number: landed };
	// The call of a claim is not waited for here, so every claim counts as one whose call is gone.
	if (openMoves(chain, Number.POSITIVE_INFINITY).some((move) => move.key === key)) return { as: "maybe-back" };
	if (copy !== undefined) return { as: "copied", number: copy };
	return { as: claimed("rebuild") ? "maybe-copied" : "held" };
}

/** What retiring `chain` leaves undone, one line each: the issues by where they are, then the settings and the access to
 * organization secrets and variables. */
function leftBehind(chain: ChainRecord): string[] {
	const name = chain.oldName;
	const where: Record<Standing, string> = {
		unsettled: `Sent to the holding repo with no recorded outcome, so there or still in ${name}`,
		rebuilt: `Rebuilt in ${name}, with the original still in the holding repo`,
		back: `Already back in ${name}, on another number`,
		"maybe-back": `In the holding repo or already in ${chain.delete.confirmed === null ? name : "the recreated repo"}, as a transfer back got no answer`,
		copied: `In the holding repo, with a rebuilt copy in ${name} on another number`,
		"maybe-copied": "In the holding repo, and a rebuilt copy may exist, as a rebuild got no answer",
		held: "Recorded as in the holding repo, and nothing will move them back"
	};
	const places = new Map<string, string[]>();
	for (const [key, m] of issuesInHolding(chain).sort(([, x], [, y]) => x.originalNumber - y.originalNumber)) {
		const { as, number } = standing(chain, key, m);
		const more = number === undefined ? "" : as === "back" ? ` (landed on #${number})` : ` (rebuilt as #${number})`;
		places.set(where[as], [...(places.get(where[as]) ?? []), `#${m.originalNumber}${more}`]);
	}
	const lines = [...places].map(([where, issues]) => `${where} (${issues.length}): ${issues.join(" ")}`);
	// Root's command can't switch Actions off: a switch on that was never settled is named.
	if (actionsSwitch(chain)) lines.push(switchLeft(chain));
	lines.push(...owedLocks(chain));
	if (chain.delete.attempted === null) return lines;
	try {
		lines.push(`Settings not restored or waived: ${settingsLeft(chain)}.`);
	} catch (err) {
		lines.push(`The settings can't be counted (${errMessage(err)}), so check every one.`);
	}
	const access = unsettledAccess(chain);
	if (access.length > 0) lines.push(`Access to organization secrets and variables not restored or waived: ${access.join(", ")}.`);
	return lines;
}

/** The locks the broker took off and has not put back, for root to set by hand. */
function owedLocks(chain: ChainRecord): string[] {
	const owed = Object.entries(chain.unlocked ?? {}).sort(([a], [b]) => Number(a) - Number(b));
	if (owed.length === 0) return [];
	const issues = owed.map(([original]) => owedLock(chain, Number(original)));
	return [`Unlocked by the broker and not locked again, so lock by hand (${issues.length}): ${issues.join("; ")}`];
}

/** The steps root does by hand after a stranding. */
function handSteps(chain: ChainRecord, scrubId: string, holding: string | undefined): string[] {
	const name = chain.oldName;
	const left = issuesInHolding(chain)
		.sort(([, x], [, y]) => x.originalNumber - y.originalNumber)
		.map(([key, m]) => ({ original: m.originalNumber, ...standing(chain, key, m) }));
	const of = (...states: Standing[]) => left.filter((i) => states.includes(i.as));
	// To move: not one that is back already, and never an original that has a copy, or may have one.
	const numbers = of("unsettled", "maybe-back", "held").map((i) => i.original);
	const copied = of("rebuilt", "copied").map((i) => `#${i.original}${i.number === undefined ? "" : ` (as #${i.number})`}`);
	const unsure = of("maybe-copied").map((i) => `#${i.original}`);
	const steps: Array<[string, ...string[]]> = [];
	const deleted = chain.delete.attempted !== null;
	const missing = `If https://github.com/${name} shows "not found"`;
	if (deleted && chain.newId === null) {
		const sure = chain.delete.confirmed !== null && chain.create.attempted === null;
		steps.push([
			`${sure ? "Create" : `${missing}, create`} https://github.com/${name} again, as a PRIVATE repo. GitHub doesn't transfer issues from a private repo to a public one.`
		]);
	} else if (numbers.length + copied.length + unsure.length > 0)
		steps.push([
			`GitHub doesn't transfer issues from a private repo to a public one, so https://github.com/${name} must be private while you move them. If it's a fork, which can't be made private, move them into a new private repo instead.${deleted ? ` ${missing}, create it again.` : ""}`
		]);
	if (numbers.length > 0) {
		const link = holding ? `https://github.com/${holding}/issues?q=is:issue+sort:created-asc` : "(scrub.holdingRepo in the config)";
		steps.push([
			`Open the holding repo's issues, oldest first: ${link}`,
			`Take only issues whose timeline says "transferred from ${name}". Move each with "Transfer issue" in its right-hand column.`,
			`The original numbers, in that order: ${numbers.map((n) => `#${n}`).join(" ")}`,
			"Issues get the next free number, so numbers only match where nothing is missing before them."
		]);
	}
	if (copied.length > 0)
		steps.push([
			`Already rebuilt: ${copied.join(", ")}. While the copy exists, don't move these originals: compare each with its copy, then delete it in the holding repo by hand. If the copy is gone, move the original instead.`
		]);
	if (unsure.length > 0)
		steps.push([
			`A rebuild got no answer for ${unsure.join(", ")}. Look for its copy in https://github.com/${name} first: if there is one, compare the two, then delete the original in the holding repo by hand; if there is none, move the original with "Transfer issue".`
		]);
	if (deleted) steps.push([`Restore the settings by hand. This lists them: sudo gh-broker scrub show-snapshot ${shellQuote(name)}`]);
	steps.push([
		`When the holding repo is empty and no other repo of this scrub is unfinished, clear the lock if it is still held: sudo gh-broker scrub lock-clear ${shellQuote(scrubId)}`
	]);
	return [
		...steps.flatMap(([first, ...more], i) => [`${i + 1}. ${first}`, ...more.map((m) => `   ${m}`)]),
		"A new scrub can open after that."
	];
}

/** `sudo gh-broker scrub retire <chain> [--strand <n>]`: abandon a scrub cycle — the chain goes to aborted and the guard
 * lifts. With issues in holding, or after a delete was sent, it takes `--strand` with the number of issues left behind:
 * nothing is deleted, but nothing moves them back either. */
async function retire(rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
	const args = parseArgs("retire", rest);
	const chainName = args.words[0];
	const given = args.values["--strand"];
	if (!chainName) throw new Error("name the chain: sudo gh-broker scrub retire <chain>");
	const read = unfinishedChain(config, d, chainName);
	const { scrub, chain: stored } = read;
	// A DELETE that can still be on its way: wait for it (retire moves nothing, so no day is needed).
	const deletes = openDeletes(stored, d.now());
	if (deletes?.recent !== undefined)
		throw new Error(
			`A delete of ${stored.oldName} was sent at ${deletes.last} and GitHub didn't confirm it. Run this again after ${new Date(deletes.recent).toISOString()}. Nothing was changed.`
		);
	// One look at the open moves. One that stays unconfirmed counts among the issues left behind.
	const looked = await lookMoves(d, read.state, { scrub, chain: stored });
	const { chain } = looked;
	const unconfirmed = openMoves(chain, d.now()).map((move) => unconfirmedLine(chain, move));
	const lateLine = deleteWentUnanswered(chain)
		? ` ${lateDeleteLine(chain, false)}${deletes ? ` Don't put issues into a repo of that name before ${new Date(deletes.release).toISOString()}.` : ""}`
		: "";
	const count = issuesInHolding(chain).length;
	const strands = count > 0 || chain.delete.attempted !== null;
	// With nothing stranded there may still be locks to set.
	const left = strands ? leftBehind(chain) : owedLocks(chain);
	const command = `sudo gh-broker scrub retire ${shellQuote(chain.oldName)}`;
	if (!strands && given !== undefined && given !== "0")
		throw new Error(`retiring ${chain.oldName} leaves nothing behind: run ${command} without --strand. Nothing was changed.`);
	if (strands && given !== String(count)) {
		const what =
			chain.delete.confirmed !== null
				? `The original of ${chain.oldName} is deleted. Retiring now`
				: chain.delete.attempted !== null
					? `The delete of ${chain.oldName} was sent and GitHub didn't confirm it. Retiring now`
					: `Retiring ${chain.oldName} now`;
		d.error(`${what} leaves this undone:`);
		for (const line of left) d.error(`- ${line}`);
		if (count > 0) d.error("No other scrub can start until the holding repo is empty.");
		const wrong = given === undefined ? "" : `Nothing was changed: ${given} is not the recorded number. `;
		d.error(`${wrong}To retire anyway: ${command} --strand ${count}`);
		return 1;
	}
	const ended = endChain(chain, "aborted", read.state, d.now());
	const next = { ...ended, claim: null, ...(strands ? { stranded: { at: String(ended.abortedAt), count } } : {}) };
	const retired = `${chain.oldName}: the chain was retired by root — phase aborted`;
	saveChain(
		config,
		d,
		read,
		next,
		strands
			? [
					...looked.lines,
					`${retired}, left behind for good:`,
					...left.map((line) => `${chain.oldName}: ${line}`),
					...unconfirmed,
					...(lateLine ? [`${chain.oldName}:${lateLine}`] : [])
				]
			: [...looked.lines, `${retired}${lateLine ? `.${lateLine}` : ""}`, ...left.map((line) => `${chain.oldName}: ${line}`)]
	);
	if (!strands) {
		d.log(`retired ${chainName}: phase aborted. A later cycle starts with a fresh open.`);
		const archive = archiveNotice(next);
		if (archive) d.log(archive.text);
		for (const line of left) d.log(`- ${line}`);
		return 0;
	}
	d.log(`retired ${chainName}: phase aborted. Left behind for good:`);
	for (const line of left) d.log(`- ${line}`);
	for (const line of unconfirmed) d.log(line);
	for (const line of handSteps(chain, scrub.scrubId, config.scrub?.holdingRepo)) d.log(line);
	return 0;
}

/** `sudo gh-broker scrub waive <chain> <kind> <item> --reason <text>`: ROOT waives a restore item or an org secret
 * grant (`waiveRefusal` says which). The waive is recorded on the chain and listed in manual.md, with what stays
 * undone for an access item. */
export async function waive(rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
	const args = parseArgs("waive", rest);
	const reason = args.values["--reason"];
	if (args.words.length < 3 || !reason) throw new Error("usage: sudo gh-broker scrub waive <chain> <kind> <item> --reason <text>");
	const [chainName, kind, item] = args.words as [string, string, string];
	const read = unfinishedChain(config, d, chainName, "name them apart or waive per scrub");
	const { chain } = read;
	// A lock the broker took off is no restore item, and only root may leave it off.
	if (kind === "lock") return waiveLock(config, d, read, chainName, item, reason);
	// A snapshot kind that cannot be read stops the waive before anything is saved, as the agent's calls do.
	requireReadableKinds(chain);
	const repo = waiveNeedsPrivacy(chain, kind, item) ? await repoPrivacy(chain, () => d.identity(chain.oldName)) : undefined;
	const why = waiveRefusal(chain, kind, item, "root", repo);
	if (why !== undefined) throw new Error(why);
	const on = kind === "actions" ? await actionsOnRefusal(chain.oldName, () => d.actionsEnabled(chain.oldName)) : undefined;
	if (on !== undefined) throw new Error(on);
	const next = waived(chain, kind, item, reason, "root");
	const phase = next.phase;
	const undone = staysUndone(chain, kind, item);
	saveChain(config, d, read, next, [
		`${chain.oldName}: the restore of ${kind} "${item}" was waived BY ROOT: ${reason}`,
		...(undone === undefined ? [] : [undone])
	]);
	// The audit row rides the same journal sink as the daemon's audit log.
	d.audit({
		ts: new Date(d.now()).toISOString(),
		decision: "scrub-waive",
		by: "root",
		detail: `${chain.oldName}: ${kind} "${item}" — ${reason}`
	});
	d.log(`waived ${kind} "${item}" on ${chainName} (by root): ${reason}${phase !== chain.phase ? ` — the chain is ${phase}` : ""}`);
	if (undone !== undefined) d.log(undone);
	return 0;
}

/** `waive <chain> lock <number>`: the broker stops owing that issue its lock. */
function waiveLock(config: ConfigLayer, d: ScrubDeps, read: ChainRead, chainName: string, item: string, reason: string): number {
	const { chain } = read;
	const debt = chain.unlocked?.[item];
	if (!debt) throw new Error(`no lock is owed for issue ${item} at ${chain.oldName}`);
	const where = owedLock(chain, Number(item));
	saveChain(config, d, read, paid(chain, Number(item)), [
		`${chain.oldName}: the lock of issue #${item} was waived BY ROOT: ${reason}. Lock it by hand: ${where}`
	]);
	d.audit({
		ts: new Date(d.now()).toISOString(),
		decision: "scrub-waive",
		by: "root",
		detail: `${chain.oldName}: lock "${item}" — ${reason}`
	});
	d.log(`waived the lock of issue #${item} on ${chainName} (by root): ${reason}. Lock it by hand: ${where}`);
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
function saveWithLine(
	d: ScrubDeps,
	config: ConfigLayer,
	path: string,
	state: ScrubState,
	seen: string,
	line: string | string[] | undefined
): void {
	const added = [line ?? []].flat().map((text) => ({ id: randomBytes(8).toString("hex"), line: text }));
	const queued = added.length === 0 ? state : { ...state, manual: [...(state.manual ?? []), ...added] };
	// The look and the save are under one hold of the lock: a call makes its mark under it, so none begins between them.
	const save = (): void => {
		requireNoRunningCall(path);
		d.writeStore(path, queued, seen);
	};
	lockedState(path, ROOT_WAIT, save, rootRefused(path));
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
	/** Makes the store's folder and its archive folder, for the service user. */
	makeStoreDirs: (path: string) => void;
	/** Renames a file (moving the old store aside). */
	rename: (from: string, to: string) => void;
	/** Reads a chain's archive file as text (design #291 §4c): throws when it is missing. */
	readArchive: (path: string) => string;
	/** The LIVE issue count on holding (open and closed, PRs excluded) — lock-clear's
	 * "holding has zero issues" rule is checked against the repo, not the records. */
	holdingIssueCount: () => Promise<number>;
	/** Whether a repo id is in its owner's complete repo list, read twice. Throws on a failed read. */
	ownerListHas: (fullName: string, id: number, ownerType: ChainRecord["ownerType"]) => Promise<{ present: boolean; complete: boolean }>;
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
	identity: (fullName: string) => Promise<{ id: number; fullName: string; private?: boolean } | undefined>;
	/** What `resolve` asks GitHub before it settles a record. */
	holdingRepoId: () => Promise<number | undefined>;
	issueNodeById: ScrubGithub["issueNodeById"];
	issueOrigin: ScrubGithub["issueOrigin"];
	issuesAt: ScrubGithub["issuesAt"];
	issueAt: ScrubGithub["issueAt"];
	holdingIssuesAt: (holdingId: number, createdAt: string) => Promise<ListedIssue[]>;
	/** Whether Actions is on for the repo — waive asks before it waives `actions`. */
	actionsEnabled: (fullName: string) => Promise<boolean>;
	/** What `hand-over` needs: the registered agents, the two versions, and a person to ask. */
	groups: () => Group[];
	versions: OtpDeps["versions"];
	interactive: () => boolean;
	confirm: (question: string) => Promise<boolean>;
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
	if (command === "hand-over") return await handOverCommand(rest, config, d);
	if (command === "status") return status(rest, config, d);
	throw new Error(
		`unknown scrub command "${command}" (expected "reset", "import", "resume", "resolve", "show-archive", "show-snapshot", "lock-clear", "retire", "waive", "batch-revoke", "hand-over" or "status")`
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
		requireNoRunningCall(path);
		const replaced = replaceStore(d, path, seen, now);
		writeReplaced(d, path, state, replaced);
		return replaced.aside;
	};
	// The lock can't be made in a folder that isn't there, and import has to bring a saved state back with it gone.
	if (!isThere(dirname(path))) d.makeStoreDirs(path);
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

/**
 * The notes of switches on that the new state doesn't have, finished and retired chains too (#496, #497). Without
 * them the broker doesn't check again, and root's command can't switch Actions off.
 */
function reportLostNotes(d: ScrubDeps, before: Before, next: ScrubState): void {
	if (before.unreadable) {
		d.log("the state from before can't be read, so it can't be said in which repos Actions may still be on.");
		return;
	}
	for (const s of Object.values(before.state?.scrubs ?? {}))
		for (const chain of s.chains) {
			const now = sameChain(next, s.scrubId, chain);
			if (actionsSwitch(chain) && !(now && actionsSwitch(now))) d.log(switchLeft(chain));
		}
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
			const now = sameChain(next, s.scrubId, c);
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
	reportLostNotes(d, before, next);
	// What can still arrive is forgotten with the chains: say so.
	const forgotten = Object.values(before.state?.scrubs ?? {}).flatMap((s) => s.chains);
	for (const chain of forgotten) {
		const deletes = openDeletes(chain, now);
		if (deletes)
			d.log(
				`Warning: a delete of ${chain.oldName} was sent at ${deletes.last} and GitHub didn't confirm it. It can still finish, and the broker no longer knows of it: don't create a repo of that name or move issues into it before ${new Date(deletes.release).toISOString()}. ${lateDeleteLine(chain, false)}`
			);
		for (const move of openMoves(chain, now)) d.log(`Warning: ${unconfirmedLine(chain, move)} The broker no longer knows of it.`);
	}
	return 0;
}

/** Said after the state file is replaced: the daemon reads it again when it changes. */
const PICKED_UP =
	"The running broker picks this up on the next call. If scrub was switched off when the broker started, restart it: sudo systemctl restart gh-broker.";

/** The scrub with this id, or the one that has a chain of this repo, unfinished ones first. */
function scrubAt(state: ScrubState, target: string): ScrubState["scrubs"][string] {
	const byId = Object.hasOwn(state.scrubs, target) ? state.scrubs[target] : undefined;
	if (byId) return byId;
	const named = Object.values(state.scrubs).flatMap((scrub) =>
		scrub.chains.filter((c) => c.oldName.toLowerCase() === target.toLowerCase()).map((chain) => ({ scrub, chain }))
	);
	const live = named.filter(({ chain }) => !chainOver(chain));
	const [found, another] = [...new Set((live.length > 0 ? live : named).map(({ scrub }) => scrub))];
	if (!found) throw new Error("no scrub and no chain by that name in the scrub store. Nothing was changed.");
	if (another) throw new Error("chains of that name are in more than one scrub: name the scrub id. Nothing was changed.");
	return found;
}

/** Whether a call of the broker is running: what runs, or why that can't be told. */
function callRunning(path: string): { running: string } | { unread: unknown } | undefined {
	try {
		const marks = runningCalls(path);
		if (marks.length === 0) return undefined;
		return { running: marks.map((m) => `${shellQuote(m.file)}, process ${m.holder ?? "unknown"}`).join("; ") };
	} catch (err) {
		// No folder, no call: a current broker makes it at start, and refuses a call whose mark fails. An older broker makes
		// none: hand-over refuses that one by its version, and the other commands don't see its calls, as before the marks.
		return errnoCode(err) === "ENOENT" ? undefined : { unread: err };
	}
}

/** A running call's answer would find another state than the one it started on, so there must be none, and that must
 * be known. */
function requireNoRunningCall(path: string): void {
	const call = callRunning(path);
	if (!call) return;
	if ("unread" in call)
		throw new Error(
			`the marks of running calls can't be read (${errMessage(call.unread)}). Restart the broker, then run this again; if that doesn't help, remove what is at that path. Nothing was changed.`,
			{ cause: call.unread }
		);
	throw new Error(
		`a call of the broker is running (${call.running}). Run this again when it is done; if it hangs, restart the broker. Nothing was changed.`
	);
}

function chainQuestion(state: ScrubState, chain: ChainRecord, now: number): string {
	const total = Object.keys(chain.movedOut).length;
	const back = total > 0 ? `, ${total - issuesInHolding(chain).length} of ${total} issues back` : "";
	const current = chain.sessions.at(-1);
	const session =
		current && sessionIsLive(chain, current, state, now)
			? `session LIVE until ${new Date(sessionLiveUntil(chain, current, state)).toISOString()}`
			: "no session";
	return ` ${chain.oldName}: ${chain.phase}${back}. Agent ${chain.agent}, ${session}. Last action: ${lastTime(chain) ?? "the state records none"}`;
}

/** One look at the state: what every refusal is decided on, and the state a hand-over would save. */
function lookAtHandOver(config: ConfigLayer, d: ScrubDeps, target: string, agent: string, hash: string) {
	const path = scrubStatePath(config);
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw unreadable(path, reading);
	const { state } = reading;
	if (heldBy(state.scrubs, hash)) throw new Error("--key is a hash that a scrub has or had: make a new key. Nothing was changed.");
	if (!config.scrub?.agents?.includes(agent))
		throw new Error("the user given by --agent isn't listed in config.scrub.agents. Nothing was changed.");
	if (!registeredAgents(d.groups()).some((a) => a.user === agent && a.complete))
		throw new Error("the user given by --agent isn't a registered agent (sudo gh-broker agent add). Nothing was changed.");
	const { pkg, deployed } = d.versions();
	const versions = deployed
		? versionWarning(pkg, deployed)
		: 'the version of the running broker can\'t be read; run "sudo gh-broker upgrade"';
	if (versions) throw new Error(`${versions}. Nothing was changed: the running broker may make no marks of its calls.`);
	requireNoRunningCall(path);
	const scrub = scrubAt(state, target);
	const now = effectiveNow(state, d.now());
	for (const chain of scrub.chains) {
		const recent = openDeletes(chain, now)?.recent;
		if (recent !== undefined)
			throw new Error(
				`a delete of ${chain.oldName} was sent and GitHub didn't confirm it. Run this again after ${new Date(recent).toISOString()}. Nothing was changed.`
			);
	}
	const next = handOver(state, scrub.scrubId, { agent, keyHash: hash }, now, cooldownMs(config, now));
	const users = [...new Set(scrub.chains.map((c) => c.agent))];
	return { path, seen, state, next, scrub, users, now };
}

/** The question: every chain, and what of the old key ends. */
function handOverQuestion({ state, next, scrub, users, now }: ReturnType<typeof lookAtHandOver>, agent: string): string[] {
	const waiting = next.reservation ? undefined : state.reservation;
	const grants = state.grants.filter((g, i) => grantLive(g, now) && next.grants[i]?.revoked !== undefined).length;
	const losing = users.filter((user) => user !== agent);
	const lose = losing.length > 0 ? `${losing.join(" and ")} ${losing.length > 1 ? "lose" : "loses"} access to every repo above. ` : "";
	return [
		`Hand scrub ${scrub.scrubId} over to user ${agent}, with a new key?`,
		...scrub.chains.map((chain) => chainQuestion(state, chain, now)),
		...(waiting && Date.parse(waiting.expiresAt) > now
			? [
					`A ${waiting.kind === "batch" ? waiting.step : waiting.kind} approval of ${waiting.owner}/${waiting.repo} is waiting for a code. It will be void.`
				]
			: []),
		...(grants > 0 ? [`${grants} batch approval${grants === 1 ? "" : "s"} of this scrub will end.`] : []),
		`${lose}The old key stops working.`
	];
}

/** `sudo gh-broker scrub hand-over` (#555). */
async function handOverCommand(rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
	const { words, values } = parseArgs("hand-over", rest);
	const [target] = words;
	const agent = values["--agent"];
	const hash = values["--key"];
	if (!target || !agent || !hash) throw new Error(`usage: sudo gh-broker scrub ${COMMAND_FORMS["hand-over"]?.usage}`);
	if (!/^[0-9a-f]{64}$/.test(hash))
		throw new Error(
			"--key takes the SHA-256 of the new key, 64 lowercase hex digits, never the key. Nothing was changed. If it was the key, it is now in the shell's history and sudo's log: make a new one."
		);
	if (hash === hashToken(""))
		throw new Error("This is the hash of an empty key: the file is empty. Make the key again. Nothing was changed.");
	if (!d.interactive()) throw new Error("hand-over asks before it saves, so it needs a terminal. Nothing was changed.");
	const look = () => lookAtHandOver(config, d, target, agent, hash);
	for (;;) {
		const asked = look();
		for (const line of handOverQuestion(asked, agent)) d.log(line);
		if (!(await d.confirm("Hand it over?"))) {
			d.log("Nothing was changed.");
			return 1;
		}
		const line = `scrub ${asked.scrub.scrubId}: handed over by root from ${asked.users.join(", ") || "no chain"} to ${agent}`;
		// Looked at again under the state's lock: what is saved is what was asked, and no call has begun since.
		const saved = lockedState(
			asked.path,
			ROOT_WAIT,
			() => {
				if (fileSignature(asked.path) !== asked.seen) return false;
				const current = look();
				saveWithLine(d, config, current.path, current.next, current.seen, line);
				return true;
			},
			rootRefused(asked.path)
		);
		if (!saved) {
			d.log("The state changed while the question waited.");
			continue;
		}
		d.audit({ ts: new Date(d.now()).toISOString(), decision: "scrub-hand-over", by: "root", user: agent, detail: line });
		const { scrubId, chains } = asked.scrub;
		d.log(`Handed over scrub ${scrubId} to user ${agent}. The old key stops working.`);
		d.log(`If you added ${agent} to the config just now, restart the broker first.`);
		for (const chain of chains) for (const halt of haltsOf(chain)) d.log(`${chain.oldName} is halted: ${cleanHaltText(halt.reason)}`);
		for (const chain of chains) if (actionsSwitch(chain)) d.log(switchLeft(chain));
		return 0;
	}
}

/** Root's waive, as typed, for each restore item it takes as it stands. */
function waivableNow(chain: ChainRecord): string[] {
	return waivableByPerson(chain).map(({ kind, item, onlyIfPrivate }) => {
		const when = onlyIfPrivate ? "only if the repo is to stay private: " : "";
		return `${when}${waiveWords(chain, kind, item, "--reason <text>")}`;
	});
}

/** The way on for each thing that is stuck on an unfinished chain, a command a line. */
function nextCommands(chain: ChainRecord, view: ReturnType<typeof sessionView>["chains"][number], now: number): string[] {
	const name = shellQuote(chain.oldName);
	const resolve = `sudo gh-broker scrub resolve ${name}`;
	const records = [
		...view.unresolved.items.flatMap((item) => [
			`${resolve} ${shellQuote(item.node)} --not-transferred`,
			`${resolve} ${shellQuote(item.node)} --adopted <node id>`
		]),
		...(chain.claim && claimStale(chain.claim, now) ? [`${resolve} claim`] : [])
	];
	const deletes = openDeletes(chain, now);
	const commands = [
		...view.halts.map((halt) => resumeCommand(name, halt.kind)),
		...records,
		...(deletes ? [`after ${new Date(deletes.release).toISOString()}: ${resolve} delete`] : []),
		// A snapshot that can't be read stops every waive.
		...(view.restoreComplete === "unreadable" ? [`sudo gh-broker scrub retire ${name}`] : waivableNow(chain)),
		// Waiving a lock that is owed while its issue is away would make the broker forget it.
		...Object.keys(chain.unlocked ?? {})
			.filter((number) => !inHolding(chain, Number(number)))
			.map((number) => waiveWords(chain, "lock", number, "--reason <text>"))
	];
	const lines = [...new Set(commands)].map((command) => `Next for ${chain.oldName}: ${command}`);
	return lines.length > 0 ? ["If the agent can't go on by itself:", ...lines] : [];
}

/** `sudo gh-broker scrub status [<chain>]` (#555). It takes no lock and writes nothing, so it works beside a running
 * broker and without one. */
function status(rest: string[], config: ConfigLayer, d: ScrubDeps): number {
	const [named] = parseArgs("status", rest).words;
	const wanted = (name: string): boolean => !named || name.toLowerCase() === named.toLowerCase();
	const path = scrubStatePath(config);
	const reading = d.readStore(path);
	if (reading.status === "corrupt" || reading.status === "gone") {
		if (reading.why === "malformed at version") {
			d.log(`The scrub state at ${path} was written by another version of the broker; install that one.`);
			return 1;
		}
		d.log(unreadable(path, reading).message);
		if (reading.status === "corrupt")
			d.log('Restore an earlier state with "sudo gh-broker scrub import <file>", or start empty with "sudo gh-broker scrub reset".');
		return 1;
	}
	// A running call writes what every command acts on: with one, this line is all root is told to do.
	let wait: string | undefined;
	const again = "Look again when it is done; if it hangs, restart the broker.";
	const call = callRunning(path);
	if (call && "running" in call) wait = `A call is running. ${again}`;
	else if (call) wait = `A call may be running. ${again} Whether one is can't be told (${errMessage(call.unread)}).`;
	const { state } = reading;
	const now = effectiveNow(state, d.now());
	const chains = Object.values(state.scrubs).flatMap((scrub) => scrub.chains);
	const agents = [...new Set([...chains.map((c) => c.agent), ...state.grants.map((g) => g.agent)])];
	let shown = 0;
	for (const agent of agents) {
		// The view lists an agent's chains in the state's order.
		const view = sessionView(state, agent, now);
		const records = chains.filter((c) => c.agent === agent);
		const own = view.chains.flatMap((entry, i) => (wanted(entry.repo) ? [{ entry, chain: records[i] }] : []));
		const grants = view.grants.filter((g) => !named || g.items.some((i) => wanted(i.name)));
		if (own.length === 0 && grants.length === 0) continue;
		shown++;
		d.log(`Agent ${agent}:`);
		for (const line of JSON.stringify({ chains: own.map((o) => o.entry), grants }, null, 2).split("\n")) d.log(line);
		for (const { entry, chain } of wait ? [] : own) {
			if (!chain) continue;
			if (!chainOver(chain)) for (const line of nextCommands(chain, entry, now)) d.log(line);
			if (actionsSwitch(chain)) d.log(switchLeft(chain));
		}
	}
	const handOverLine = shown > 0 && chains.some((c) => wanted(c.oldName));
	// A lock stands on its scrub, and outlives the chains the sweep removes.
	for (const scrub of Object.values(state.scrubs)) {
		if (!scrub.holdingLock || !scrub.chains.every(chainOver)) continue;
		if (named && !scrub.chains.some((c) => wanted(c.oldName))) continue;
		shown++;
		if (wait) continue;
		const words = scrubWords([scrub.scrubId]).map(shellQuote).join(" ");
		d.log(`Scrub ${scrub.scrubId} holds the lock on the holding repo with no unfinished chain: sudo gh-broker scrub lock-clear ${words}`);
	}
	if (shown === 0) {
		if (named) throw new Error(`no chain and no batch item at ${named} in the scrub store`);
		d.log("No scrub chains and no batch approvals.");
	}
	if (wait) d.log(wait);
	else if (handOverLine)
		d.log("If an agent or its key is gone: sudo gh-broker scrub hand-over <scrub id or repo> --agent <user> --key <sha256>");
	return 0;
}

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
	reportLostNotes(d, before, next);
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
			// A retire, reset or import ends chains: their word lists go.
			dropUnusedWords(path, state);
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
