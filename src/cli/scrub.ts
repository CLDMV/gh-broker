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
import { SCRUB_DEFAULTS } from "../core/config.ts";
import { appendFileOwned, fileSignature, writeFileAtomic, type AtomicWriteIo } from "./otp.ts";
import { lstatSync } from "node:fs";
import type { ScrubFileReading } from "../scrub/store.ts";
import { scrubStatePath } from "../scrub/paths.ts";
import { dirname, join } from "node:path";
import { closeOpenSessions, walkComplete } from "../scrub/reservations.ts";
import { asRecord, type ChainPhase } from "../scrub/types.ts";
import type { HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import { errStatus } from "../scrub/narrow.ts";
import { mergeMarkerContent, restoreCompleteOf } from "../scrub/service.ts";
import { emptyScrubState, type ChainRecord, type HaltRecord, type ScrubState } from "../scrub/types.ts";

/** What each scrub command takes: how many words, which flags take a value, which are switches. */
const COMMAND_FORMS: Record<string, { words: number; values: string[]; switches: string[]; usage: string; summary: string }> = {
	reset: {
		words: 0,
		values: [],
		switches: [],
		usage: "reset",
		summary: "Move the scrub state aside and start fresh (a fresh cooldown runs)."
	},
	import: {
		words: 1,
		values: [],
		switches: [],
		usage: "import <file>",
		summary: "Restore a moved-aside scrub state file (a fresh cooldown runs)."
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
		summary: "Print the chain's settings snapshot (kinds only, no values)."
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
	if (reading.status !== "ok") throw new Error(`no readable scrub state at ${path}`);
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
		d.writeStore(path, { ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } }, seen);
		// The checklist line goes in only once the save went through: a refused save (the
		// store changed under the command) must not leave a line for something that didn't happen.
		manualLine(
			d,
			config,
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
			phase: walkComplete({ ...chain, offset, nextNumber, movedOut, rebuilt, foreign, placeholders }) ? "walked" : chain.phase
		};
		shiftLine =
			halt.kind === "shift"
				? `${chain.oldName}: issue #${halt.originalNumber} landed as #${halt.landed} (a shift, the ${halt.intent ?? "action"}'s landing); offset ${offset}, nextNumber ${nextNumber}`
				: `${chain.oldName}: number ${halt.expected} is ${halt.kind === "gone" ? "held by a deleted issue (410)" : `a foreign issue (node ${halt.nodeId})`} — accepted shift +1; offset ${offset}, nextNumber ${nextNumber}`;
	}
	const chains = scrub.chains.map((c) => (c === chain ? updated : c)); // by identity: a finished chain of the same name is left alone
	d.writeStore(path, { ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } }, seen);
	if (shiftLine !== undefined) manualLine(d, config, shiftLine); // after the save, like every other command's line
	// The resume either clears the halt outright or promotes the next accumulated one
	// (M2): the print names which, so the operator knows a halt is still standing.
	const promoted = updated.halt !== null;
	d.log(
		promoted
			? `resumed ${chainName}: the halt is cleared, but ${updated.halt!.reason} is still standing (the next accumulated halt is now primary)${acceptShift ? `, offset ${updated.offset}, nextNumber ${updated.nextNumber}` : ""}.`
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
async function resolve(rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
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
	if (reading.status !== "ok") throw new Error(`no readable scrub state at ${path}`);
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
		d.writeStore(path, { ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } }, seen);
		manualLine(d, config, `${chain.oldName}: the number claim on #${chain.claim.number} (${chain.claim.intent}) was cleared by root`);
		d.log(`cleared the claim on #${chain.claim.number} at ${chainName}.`);
		return 0;
	}
	const key = `pending:${record}`;
	const pending = chain.movedOut[key];
	if (!pending) throw new Error(`no pending transfer record "pending:${record}" at ${chainName}`);
	// Root's word is not enough: GitHub is asked first, and a read that fails or settles
	// nothing refuses with the store untouched (the CAS signature was taken before the reads).
	if (adopted) await proveAdopted(d, reading.state, chain, record, adopted, pending);
	else await proveNotTransferred(d, chain, record, pending);
	const movedOut = { ...chain.movedOut };
	delete movedOut[key];
	if (adopted) movedOut[adopted] = { originalNumber: pending.originalNumber, resolution: "in-holding", createdAt: pending.createdAt ?? "" };
	const chains = scrub.chains.map((c) => (c === chain ? { ...chain, movedOut } : c)); // by identity
	d.writeStore(path, { ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } }, seen);
	manualLine(
		d,
		config,
		`${chain.oldName}: transfer record for issue #${pending.originalNumber} resolved ${adopted ? `as adopted (node ${adopted})` : "as never transferred"}`
	);
	d.log(`resolved ${key} at ${chainName}${adopted ? ` as in-holding under ${adopted}` : " as never transferred"}.`);
	return 0;
}

type PendingRecord = ChainRecord["movedOut"][string];

/** Runs one GitHub read for `resolve`; a failure is a refusal that names the read. */
async function readFor<T>(what: string, read: () => Promise<T>): Promise<T> {
	try {
		return await read();
	} catch (err) {
		throw new Error(`could not ${what} (${err instanceof Error ? err.message : String(err)}) — nothing was changed`, { cause: err });
	}
}

/**
 * `resolve --adopted <node id>`: the named node must be an issue on the holding repo whose
 * own TransferredEvent names this chain's old repo and whose creation time is the record's.
 * GitHub's API shows the source REPOSITORY of a transfer, not the source issue, so two
 * issues from one repo created in the same second cannot be told apart by GitHub alone: the
 * check leaves out every node any chain already records, refuses when another unrecorded
 * holding issue or another pending record (any chain, same old repo, same second) fits too,
 * and refuses when the source issue is still in the old repo. The way out of a real tie is #386.
 */
async function proveAdopted(d: ScrubDeps, state: ScrubState, chain: ChainRecord, record: string, adopted: string, pending: PendingRecord) {
	if (!pending.createdAt)
		throw new Error(
			`the pending record for node ${record} holds no creation time, so nothing can prove where ${adopted} came from — nothing was changed`
		);
	const createdAt = pending.createdAt;
	const chains = Object.values(state.scrubs).flatMap((sc) => sc.chains);
	const recorded = new Set(chains.flatMap((c) => Object.keys(c.movedOut)));
	if (recorded.has(adopted)) throw new Error(`node ${adopted} is already recorded in the scrub store — nothing was changed`);
	const rivals = chains.flatMap((c) =>
		Object.entries(c.movedOut)
			.filter(([k, m]) => k.startsWith("pending:") && k !== `pending:${record}` && c.oldId === chain.oldId && m.createdAt === createdAt)
			.map(([k]) => k)
	);
	if (rivals.length > 0)
		throw new Error(
			`another pending record (${rivals.join(", ")}) from ${chain.oldName} has the same creation time, so GitHub cannot tell which issue ${adopted} is — nothing was changed`
		);
	const holdingId = await readFor("read the holding repo", () => d.holdingRepoId());
	if (holdingId === undefined) throw new Error("the holding repo does not resolve — nothing was changed");
	const source = await readFor(`read node ${record}`, () => d.issueNodeById(record));
	if (source) {
		if (source.repoDatabaseId === chain.oldId)
			throw new Error(
				`node ${record} is still issue #${source.number} in ${chain.oldName}: it did not transfer; use --not-transferred — nothing was changed`
			);
		if (source.repoDatabaseId !== holdingId)
			throw new Error(`node ${record} is in repo id ${source.repoDatabaseId}, neither ${chain.oldName} nor holding — nothing was changed`);
		if (source.nodeId !== adopted)
			throw new Error(
				`node ${record} itself sits in holding (the transfer kept its id), so ${adopted} is not its issue — nothing was changed`
			);
	}
	const fits = (n: { repoDatabaseId: number; createdAt: string; from: Array<number | null> }) =>
		n.repoDatabaseId === holdingId && n.createdAt === createdAt && n.from.includes(chain.oldId);
	const node = await readFor(`read node ${adopted}`, () => d.issueOrigin(adopted));
	if (!node || node.nodeId !== adopted) throw new Error(`node ${adopted} is not an issue GitHub can find — nothing was changed`);
	if (node.repoDatabaseId !== holdingId)
		throw new Error(`node ${adopted} is an issue in repo id ${node.repoDatabaseId}, not in the holding repo — nothing was changed`);
	if (node.createdAt !== createdAt)
		throw new Error(`node ${adopted} was created at ${node.createdAt}, not at the recorded ${createdAt} — nothing was changed`);
	if (!node.from.includes(chain.oldId))
		throw new Error(
			`node ${adopted} has no transfer from ${chain.oldName} (repo id ${chain.oldId}) on its timeline${node.from.includes(null) ? " (GitHub hides the source of one of its transfers)" : ""} — nothing was changed`
		);
	const others = await readFor("search the holding issues created at that time", () => d.holdingIssuesAt(createdAt));
	for (const id of others.filter((o) => o !== adopted && !recorded.has(o))) {
		const other = await readFor(`read node ${id}`, () => d.issueOrigin(id));
		if (other && fits(other))
			throw new Error(
				`holding issue ${id} is unrecorded and fits as well as ${adopted}: the two cannot be told apart — nothing was changed`
			);
	}
}

/** `resolve --not-transferred`: the source node (the record's key) must still be the recorded issue in the old repo, by repo id. */
async function proveNotTransferred(d: ScrubDeps, chain: ChainRecord, record: string, pending: PendingRecord) {
	const node = await readFor(`read node ${record}`, () => d.issueNodeById(record));
	if (!node)
		throw new Error(
			`node ${record} is not an issue GitHub can find, so it is not shown to still be in ${chain.oldName} — nothing was changed`
		);
	if (node.repoDatabaseId !== chain.oldId) {
		const holdingId = await readFor("read the holding repo", () => d.holdingRepoId());
		throw new Error(
			`node ${record} is an issue in repo id ${node.repoDatabaseId}${node.repoDatabaseId === holdingId ? " (the holding repo): it did move; resolve it with --adopted" : `, neither ${chain.oldName} (repo id ${chain.oldId}) nor holding`} — nothing was changed`
		);
	}
	if (node.number !== pending.originalNumber)
		throw new Error(
			`node ${record} is issue #${node.number} in ${chain.oldName}, not the recorded #${pending.originalNumber} — nothing was changed`
		);
}

/** `sudo gh-broker scrub show-archive <chain>`: print the chain's issue archive (root reads it). */
function showArchive(rest: string[], config: ConfigLayer, d: ScrubDeps): number {
	const chainName = parseArgs("show-archive", rest).words[0];
	if (!chainName) throw new Error("name the chain: sudo gh-broker scrub show-archive <chain>");
	d.log(d.readArchive(archiveFilePath(config, chainName)));
	return 0;
}

/** `sudo gh-broker scrub show-snapshot <chain>`: print the chain's snapshot kinds (root
 * reads the 0600 store, so values are root's to see; the audit never sees them). */
function showSnapshot(rest: string[], config: ConfigLayer, d: ScrubDeps): number {
	const chainName = parseArgs("show-snapshot", rest).words[0];
	if (!chainName) throw new Error("name the chain: sudo gh-broker scrub show-snapshot <chain>");
	const path = scrubStatePath(config);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw new Error(`no readable scrub state at ${path}`);
	const matches = Object.values(reading.state.scrubs)
		.flatMap((s) => s.chains)
		.filter((c) => c.oldName.toLowerCase() === chainName.toLowerCase());
	const live = matches.filter((c) => c.phase !== "finished" && c.phase !== "aborted");
	if (live.length === 0) throw new Error(`no unfinished chain at ${chainName} in the scrub store (a finished or aborted chain is history)`);
	if (live.length > 1) throw new Error(`${live.length} unfinished chains at ${chainName} — name them apart or retire one first`);
	const chain = live[0]!;
	if (!chain.snapshot) throw new Error(`the chain at ${chainName} has no snapshot yet — settings_snapshot runs first`);
	d.log(
		JSON.stringify(
			{
				takenAt: chain.snapshot.takenAt,
				kinds: chain.snapshot.kinds,
				issueState: chain.snapshot.issueState,
				orgSecretAccess: chain.snapshot.orgSecretAccess
			},
			null,
			2
		)
	);
	return 0;
}

/** `sudo gh-broker scrub lock-clear <scrubId>`: the live holding count decides (the store's
 * in-holding records are a first gate). The command is async because the check is a live
 * GitHub read. */
export async function lockClearCommand(rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
	const scrubId = parseArgs("lock-clear", rest).words[0];
	if (!scrubId) throw new Error("name the scrub: sudo gh-broker scrub lock-clear <scrubId>");
	const path = scrubStatePath(config);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw new Error(`no readable scrub state at ${path}`);
	const scrub = reading.state.scrubs[scrubId];
	if (!scrub) throw new Error(`no scrub "${scrubId}" in the scrub store`);
	if (!scrub.holdingLock) throw new Error(`scrub ${scrubId} holds no lock on holding`);
	// A first, records-shaped gate: an in-holding record IS an issue sitting in holding
	// (`returned` ones went back to the old repo — they are not here any more).
	const holding = scrub.chains.flatMap((c) =>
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
	const seen = fileSignature(path);
	const current = d.readStore(path);
	if (current.status !== "ok") throw new Error(`no readable scrub state at ${path}`);
	const live = current.state.scrubs[scrubId];
	if (!live?.holdingLock) throw new Error(`scrub ${scrubId} holds no lock on holding`);
	d.writeStore(path, { ...current.state, scrubs: { ...current.state.scrubs, [scrubId]: { ...live, holdingLock: null } } }, seen);
	manualLine(d, config, `scrub ${scrubId}: the abandoned holding lock (acquired ${live.holdingLock.acquiredAt}) was cleared by root`);
	d.log(
		`cleared the holding lock of scrub ${scrubId}. The stale SCRUB-LOCK.json marker on holding needs a hand delete before the next scrub acquires.`
	);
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
	if (reading.status !== "ok") throw new Error(`no readable scrub state at ${path}`);
	const matches = Object.values(reading.state.scrubs).flatMap((s) =>
		s.chains.filter((c) => c.oldName.toLowerCase() === chainName.toLowerCase()).map((c) => ({ scrub: s, chain: c }))
	);
	const live = matches.filter((m) => m.chain.phase !== "finished" && m.chain.phase !== "aborted");
	if (live.length === 0) throw new Error(`no unfinished chain at ${chainName} in the scrub store (a finished or aborted chain is history)`);
	if (live.length > 1) throw new Error(`${live.length} unfinished chains at ${chainName} — name them apart or retire one first`);
	const { scrub, chain } = live[0]!;
	const chains = scrub.chains.map((c) =>
		c === chain
			? {
					...chain,
					// The chain's open sessions close with it (round-3 item 3): a retired chain
					// frees its share of the cap, like abort and finish do.
					sessions: closeOpenSessions(chain, new Date(d.now()).toISOString()),
					phase: "aborted" as const,
					abortedAt: new Date(d.now()).toISOString(),
					claim: null
				}
			: c
	); // by identity
	d.writeStore(path, { ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } }, seen);
	manualLine(d, config, `${chain.oldName}: the chain was retired by root — phase aborted, the holding issues stay for a later cycle`);
	d.log(`retired ${chainName}: phase aborted. The holding issues stay; a later cycle starts with a fresh open.`);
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
	if (reading.status !== "ok") throw new Error(`no readable scrub state at ${path}`);
	const matches = Object.values(reading.state.scrubs).flatMap((s) =>
		s.chains.filter((c) => c.oldName.toLowerCase() === chainName.toLowerCase()).map((c) => ({ scrub: s, chain: c }))
	);
	const live = matches.filter((m) => m.chain.phase !== "finished" && m.chain.phase !== "aborted");
	if (live.length === 0) throw new Error(`no unfinished chain at ${chainName} in the scrub store (a finished or aborted chain is history)`);
	if (live.length > 1) throw new Error(`${live.length} unfinished chains at ${chainName} — name them apart or waive per scrub`);
	const { scrub, chain } = live[0]!;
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
	// Completeness, exactly like the service's waive: once every snapshot kind's items are
	// applied or waived, walked moves to restored.
	const phase: ChainPhase = chain.phase === "walked" && restoreCompleteOf({ ...chain, waivedItems }) ? "restored" : chain.phase;
	const chains = scrub.chains.map((c) => (c === chain ? { ...chain, waivedItems, phase } : c)); // by identity
	d.writeStore(path, { ...reading.state, scrubs: { ...reading.state.scrubs, [scrub.scrubId]: { ...scrub, chains } } }, seen);
	manualLine(d, config, `${chain.oldName}: the restore of ${kind} "${item}" was waived BY ROOT: ${reason}`);
	// The audit row rides the same journal sink as the daemon's audit log — written BEFORE
	// the marker step, so a marker failure can never lose it (round-3 item 2).
	d.audit({
		ts: new Date(d.now()).toISOString(),
		decision: "scrub-waive",
		by: "root",
		detail: `${chain.oldName}: ${kind} "${item}" — ${reason}`
	});
	d.log(`waived ${kind} "${item}" on ${chainName} (by root): ${reason}${phase !== chain.phase ? ` — the chain is ${phase}` : ""}`);
	if (phase !== chain.phase) {
		// The walked→restored transition updates the SCRUB-LOCK.json marker (design #291
		// §4a): the marker's own phase entry moves with the store's, built from a FRESH
		// store read — the daemon may have written the store since the command's first
		// read, and the marker must never roll it back — merged with the branch marker's
		// newer phases, exactly like the daemon's own marker writes. A 409 (a concurrent
		// write landed between the sha read and the PUT) re-reads and rebuilds once. A
		// marker that is absent (a hand delete after a failed write) is recreated; another
		// scrub's marker is never replaced: the store is authoritative, and root's
		// lock-clear owns that marker.
		for (let attempt = 0; attempt < 2; attempt++) {
			const [reread, marker] = await Promise.all([d.readStore(path), d.holdingMarkerRead()]);
			if (reread.status !== "ok") throw new Error(`the scrub state at ${path} became unreadable (${reread.status})`);
			const scrub2 = reread.state.scrubs[scrub.scrubId];
			// Round-5 H1: the marker is built from the LIVE chain with this old id — a retired
			// chain sharing it is history and its entry carries its own phase.
			const chain2 = scrub2?.chains.find((c) => c.phase !== "finished" && c.phase !== "aborted" && c.oldId === chain.oldId);
			if (!scrub2 || !chain2) throw new Error(`the chain at ${chain.oldName} vanished while its marker was written`);
			const fresh: HoldingMarker = {
				scrubId: scrub2.scrubId,
				tokenHash: scrub2.tokenHash,
				...(scrub2.holdingLock?.user !== undefined ? { user: scrub2.holdingLock.user } : {}),
				...(scrub2.holdingLock ? { acquiredAt: scrub2.holdingLock.acquiredAt } : {}),
				chains: scrub2.chains.map((c) => ({ repo: c.oldName, phase: c.phase, id: c.oldId }))
			};
			const ours = marker && marker.content.tokenHash === scrub2.tokenHash ? marker : undefined;
			if (marker && !ours) {
				// Another scrub's marker: the store is authoritative, and root's lock-clear owns
				// that marker — root's waive leaves it alone.
				d.log("the SCRUB-LOCK.json marker belongs to another scrub — left alone");
				break;
			}
			const content = ours ? mergeMarkerContent(ours.content, fresh) : fresh;
			try {
				await d.holdingMarkerWrite(content, ours?.sha);
				d.log(
					ours
						? `the SCRUB-LOCK.json marker's phase entry for ${chain.oldName} is now ${chain2.phase}`
						: `the SCRUB-LOCK.json marker was absent — recreated with ${chain.oldName} at ${chain2.phase}`
				);
				break;
			} catch (err) {
				if (errStatus(err) === 409 && attempt === 0) continue;
				throw err;
			}
		}
	}
	return 0;
}

/** The archive file's path for a chain (the store's own encoding, without needing a store). */
function archiveFilePath(config: ConfigLayer, chainName: string): string {
	return join(dirname(scrubStatePath(config)), "archive", `${encodeURIComponent(chainName)}.json`);
}

/**
 * Append one line to the store's manual.md (the same file the service writes), created 0600
 * and owned like the state file, so the daemon's own appends work. The owner is read from
 * the state file with an lstat: every caller has just saved it through writeStore, which
 * leaves it owned by the service user. A state file that can't be lstat'd or isn't a regular
 * file is an error (manualLine turns it into the warning). `fchown` is injectable for tests.
 */
export function appendManualLine(statePath: string, line: string, io: Pick<AtomicWriteIo, "fchown"> = {}): void {
	const st = lstatSync(statePath);
	if (!st.isFile()) throw new Error(`${statePath} is not a regular file, so manual.md has no owner to follow`);
	appendFileOwned(join(dirname(statePath), "manual.md"), `- ${line}\n`, { uid: st.uid, gid: st.gid, mode: 0o600 }, io);
}

/** The line goes in after a save; when it can't be written the command still succeeds and says so. */
function manualLine(d: ScrubDeps, config: ConfigLayer, line: string): void {
	const statePath = scrubStatePath(config);
	try {
		appendManualLine(statePath, line);
	} catch (err) {
		// The command's change is saved; only the checklist line is missing. Say so, with the
		// line, so it can be added by hand.
		d.error(
			`warning: the change was saved but its line could not be added to ${join(dirname(statePath), "manual.md")} (${err instanceof Error ? err.message : String(err)}). Add it by hand:\n- ${line}`
		);
	}
}

/** The effects the `scrub` commands use. */
export interface ScrubDeps {
	log: (line: string) => void;
	error: (line: string) => void;
	now: () => number;
	/** Reads a store file: ok/missing/corrupt, with the same acceptance as the daemon. */
	readStore: (path: string) => ScrubFileReading;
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
	 * undefined when there is none. The walked→restored transition reads it. */
	holdingMarkerRead: () => Promise<{ sha: string; content: HoldingMarker } | undefined>;
	/** Writes the marker (design #291 §4a), replacing the given sha when present. */
	holdingMarkerWrite: (content: HoldingMarker, sha: string | undefined) => Promise<void>;
	/** The journal audit (the same systemd-cat sink the daemon's audit log uses). The
	 * shape matches OtpDeps.audit's so CliDeps carries one implementation for both. */
	audit: (entry: { ts: string; decision: string; by?: string; user?: string; detail?: string }) => void;
	/** The repo at a full name, or undefined when there is none (404) — resume
	 * --after-squat's check that a human really removed the squatter (design #291 §4, PC). */
	identity: (fullName: string) => Promise<{ id: number; fullName: string } | undefined>;
	/** The configured holding repo's numeric id, or undefined when it does not resolve. */
	holdingRepoId: () => Promise<number | undefined>;
	/** Where an issue node lives now (its number and its repository's database id), or
	 * undefined when it does not resolve — `resolve` checks the issue it is told about. */
	issueNodeById: (nodeId: string) => Promise<{ nodeId: string; number: number; repoDatabaseId: number } | undefined>;
	/** An issue node with its creation time and the source repo id of each transfer on its
	 * timeline — `resolve --adopted`'s proof of origin. */
	issueOrigin: (
		nodeId: string
	) => Promise<{ nodeId: string; number: number; repoDatabaseId: number; createdAt: string; from: Array<number | null> } | undefined>;
	/** Node ids of the holding issues created at one exact second. */
	holdingIssuesAt: (createdAt: string) => Promise<string[]>;
}

/** Run one `scrub` subcommand. Returns the exit code; throws on a failure the dispatcher reports. */
export async function scrubCommand(command: string, rest: string[], config: ConfigLayer, d: ScrubDeps): Promise<number> {
	if (command === "reset") {
		parseArgs("reset", rest);
		return reset(config, d);
	}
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

/** A filesystem-safe name for the moved-aside store. */
function asidePath(path: string, now: number): string {
	return `${path}.${new Date(now).toISOString().replace(/[:.]/g, "-")}.bak`;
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

/** `sudo gh-broker scrub reset`: move the current store aside, start fresh, start a cooldown. */
function reset(config: ConfigLayer, d: ScrubDeps): number {
	const path = scrubStatePath(config);
	const now = d.now();
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	const { aside, expected } = replaceStore(d, path, seen, now);
	if (aside) d.log(`moved the previous scrub state to ${aside}${reading.status === "corrupt" ? " (it was corrupt)" : ""}`);
	else if (reading.status === "missing") d.log(`no scrub state file at ${path}; starting fresh`);
	// The fresh floor never goes back: the highest wall time the old readable store carried
	// survives a reset, so a clock that jumped back before it can't un-expire what it saw.
	const floor = Math.max(reading.status === "ok" ? reading.state.clockFloorMs : 0, now);
	d.writeStore(path, { ...emptyScrubState(now), clockFloorMs: floor, cooldownUntilMs: cooldownMs(config, now) }, expected, aside);
	d.log(`scrub state reset at ${path}; a fresh cooldown is running. Every scrub reservation, chain and budget from before is gone.`);
	return 0;
}

/** `sudo gh-broker scrub batch-revoke <grantId>` (design #291 §3c): end one batch grant. */
function batchRevoke(rest: string[], config: ConfigLayer, d: ScrubDeps): number {
	const grantId = parseArgs("batch-revoke", rest).words[0];
	if (!grantId) throw new Error("name the grant: sudo gh-broker scrub batch-revoke <grantId>");
	const path = scrubStatePath(config);
	const seen = fileSignature(path);
	const reading = d.readStore(path);
	if (reading.status !== "ok") throw new Error(`no readable scrub state at ${path}`);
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
	const from = parseArgs("import", rest).words[0];
	if (!from) throw new Error("name the store file to import: sudo gh-broker scrub import <file>");
	const now = d.now();
	const path = scrubStatePath(config);
	// The store as it stood when the command started is the only thing it may replace.
	const seen = fileSignature(path);
	// The old readable store's floor survives the import too: neither command may lower it.
	const current = d.readStore(path);
	const reading = d.readStore(from);
	if (reading.status === "missing") throw new Error(`${from} does not exist`);
	if (reading.status === "corrupt")
		throw new Error(`${from} is not a valid scrub state file; import refuses it (reset starts fresh instead)`);
	const { aside, expected } = replaceStore(d, path, seen, now);
	// The imported grants were bound to connections that no longer exist (design #291
	// §3c): every live grant is revoked on import, the same way a restart ends them.
	const importedGrants = reading.state.grants.map((g) =>
		g.revoked === undefined && Date.parse(g.expiresAt) > now ? { ...g, revoked: "import" as const } : g
	);
	d.writeStore(
		path,
		{
			...reading.state,
			grants: importedGrants,
			clockFloorMs: Math.max(current.status === "ok" ? current.state.clockFloorMs : 0, reading.state.clockFloorMs, now),
			cooldownUntilMs: cooldownMs(config, now)
		},
		expected,
		aside
	);
	d.log(
		`imported ${from} into ${path}${aside ? ` (the previous state moved to ${aside})` : ""}; a fresh cooldown is running, so no new reservation can start until it ends.`
	);
	return 0;
}

/**
 * The store writer the CLI uses: the shared atomic writer at 0600, chowned to the service
 * user, with the store's own discipline — temp → fsync → rename → fsync the folder — and
 * the compare-and-swap immediately before the rename when `expected` is given.
 */
export function writeScrubFile(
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
			beforeRename: () => {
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
				io.beforeRename?.();
			}
		}
	);
}
