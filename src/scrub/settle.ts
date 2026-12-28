/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/settle.ts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The rules that decide what may be settled, waived or resumed on a chain. Root's commands and the agent's calls ask
 * the same ones. Nothing here saves.
 */

import { cleanHaltText, scrubWords, sentence } from "../escape-text.ts";
import { shellQuote } from "../shell-quote.ts";
import { errMessage } from "./narrow.ts";
import { LOOK_AFTER_MS, openMoves, rootResolve, withoutTransfer, type OpenMove } from "./moves.ts";
import { HALT_WAYS, haltsOf, resumeCommand, type ResumeWay } from "./phases.ts";
import { inHolding, issuesInHolding, owedLock, pacificStamp, paid, recordStandIn, retireWay, standIn } from "./reservations.ts";
import { askRootForDelete, awaitsConfirm, openDeletes } from "./unanswered.ts";
import { goneFromList } from "./reads.ts";
import { sourcePlace, type ScrubGithub } from "./github.ts";
// The service imports this file too: each of these is read inside a function only, never while the files load.
import {
	ACCESS_KINDS,
	actionsSettings,
	advance,
	protectedEnvironments,
	repoPrivacy,
	requireReadableKinds,
	settledSecrets,
	waitingEnvironments
} from "./service.ts";
import type { Settle, ChainRecord, HaltRecord, RestoreFailure } from "./types.ts";

/** The one failure of an item that counts: the last from trying it, else its read failure. */
function lastFailure(chain: ChainRecord, kind: string, item: string): RestoreFailure | undefined {
	const all = (chain.restoreFailures[kind] ?? []).filter((f) => f.item === item);
	return all.filter((f) => f.kind !== "read").at(-1) ?? all.at(-1);
}

/** manual.md's line for a lock that is given up; `how` says by whom. */
export const lockWaivedLine = (chain: ChainRecord, item: string, how: string, reason: string): string =>
	`${chain.oldName}: the lock of issue #${item} ${how}: ${reason}. Lock it by hand: ${owedLock(chain, Number(item))}`;

/** What a restore kind's failed read says. */
export const unreadWhy = (kind: string): string => `its ${kind === "default_branch" ? "branch" : "list"} could not be read`;

/** Root's waive of one item as it is typed, with its reason's flag. A dash is looked for before the quoting; the flag
 * goes before a `--`. */
export const waiveWords = (chain: ChainRecord, kind: string, item: string, reason: string): string => {
	const words = scrubWords([chain.oldName, kind, item]).map(shellQuote);
	const args = words[0] === "--" ? [reason, ...words] : [...words, reason];
	return `sudo gh-broker scrub waive ${args.join(" ")}`;
};

/** Why an item can't be waived by this caller: the cause, and the words root's command and `restore_waive` print. */
export type WaiveFault = { cause: "actions-off" | "public" | "public-restored" | "unread" | "no-failure" | "root"; text: string };

/** The one decision who may waive what: why this caller may not waive the item, or undefined. */
export function waiveFault(
	chain: ChainRecord,
	kind: string,
	item: string,
	by: "agent" | "root",
	/** What GitHub says of the repo now. A caller that words the way for a repo that stays private leaves it out. */
	repo: RepoPrivacy = "private"
): WaiveFault | undefined {
	const what = `"${item}" under ${kind}`;
	const run = `"${waiveWords(chain, kind, item, "--reason <text>")}"`;
	const fault = (cause: WaiveFault["cause"], text: string): WaiveFault => ({ cause, text });
	if (item === "actions:off")
		return fault("actions-off", `${what} can't be waived: it records that Actions could not be switched back off`);
	if (by === "agent" && kind === "environments" && protectedEnvironments(chain).includes(item))
		return fault(
			"root",
			`"${item}" is a protected environment (the snapshot's protection rules are access control) — waiving it needs ROOT: ${run}`
		);
	// A restored environment of a repo that was public has no protection while the repo is private: root may give it up.
	if (by === "root" && waiveNeedsPrivacy(chain, kind, item)) {
		// Giving up is for a repo that stays private: a public one can simply have it restored.
		if (repo === "public") {
			const done = restoredAndWaiting(chain, item);
			return fault(
				done ? "public-restored" : "public",
				`${what} is not root-waivable: ${chain.oldName} is public again, ${
					done
						? "and it is already restored, so nothing is left to do"
						: "so it can be restored: have the agent run settings_restore for environments"
				}`
			);
		}
		if (repo !== "private")
			return fault(
				"unread",
				`${what} is not root-waivable yet: whether ${chain.oldName} is private could not be read (${repo.unread}). Read again: once that is put right, run the command once more${repo.way ? `. ${repo.way}` : ""}`
			);
		if (restoredAndWaiting(chain, item)) return undefined;
	}
	const seen = lastFailure(chain, kind, item);
	if (!seen)
		return fault(
			"no-failure",
			by === "root"
				? `${what} is not root-waivable: the broker has recorded no failure for it`
				: `the "item" given has no recorded 404/422 restore failure of this broker's under ${kind} — only what the broker saw fail can be waived`
		);
	if (by === "root") return undefined;
	if (kind === "actions" && (chain.restoreFailures.actions ?? []).some((f) => f.item === "actions:off"))
		return fault(
			"root",
			`${what} needs ROOT to waive: switching Actions back off failed. Switch it off at ${actionsSettings(chain.oldName)}, then ${run}`
		);
	if (kind !== "secret_access" && seen.kind === undefined && (seen.status === 404 || seen.status === 422)) return undefined;
	const why = seen.kind === "read" ? unreadWhy(kind) : seen.kind === "mapping" ? "a mapping failure" : "recorded failure";
	return fault("root", `${what} needs ROOT to waive (${why}: status ${seen.status}) — ${run}`);
}

export const waiveRefusal = (...args: Parameters<typeof waiveFault>): string | undefined => waiveFault(...args)?.text;

/** Whether the item is given up already. */
const isWaived = (chain: ChainRecord, kind: string, item: string): boolean => (chain.waivedItems[kind] ?? []).some((w) => w.item === item);

/** What a refusal adds where the owner can give the item up with a code. */
export const WAIVE_ASK = "reserve a further session with settle: { waive: [{ kind, item, reason }] }";
export const WAIVE_WAY = `Or ${WAIVE_ASK}. The code for it is the approval.`;

/** An environment's part, `var/<name>` or `policy/<pattern>`, in words. */
export const partWords = (part: string): string => part.replace(/^var\//, "variable ").replace(/^policy\//, "branch policy ");

/** Why `actions` may not be waived now, or undefined. Both waives ask GitHub first: a call that timed out may have
 * switched Actions on. */
export async function actionsOnRefusal(fullName: string, enabled: () => Promise<boolean>): Promise<string | undefined> {
	const link = actionsSettings(fullName);
	try {
		if (!(await enabled())) return undefined;
	} catch (err) {
		return `the Actions setting of ${fullName} could not be read (${errMessage(err)}), so Actions may be on. Check it: ${link}`;
	}
	return `Actions is still on in ${fullName}. Switch it off first: ${link}`;
}

/** The chain with one waive recorded and its phase moved: both waives write this. */
export function waived(chain: ChainRecord, kind: string, item: string, reason: string, by: "agent" | "root" | "owner"): ChainRecord {
	const items = [...(chain.waivedItems[kind] ?? []).filter((w) => w.item !== item), { item, reason, by }];
	// A waive of `actions` has just read Actions as off, so a recorded failure to switch it off is over.
	const restoreFailures =
		kind === "actions"
			? { ...chain.restoreFailures, actions: (chain.restoreFailures.actions ?? []).filter((f) => f.item !== "actions:off") }
			: chain.restoreFailures;
	return advance({ ...chain, waivedItems: { ...chain.waivedItems, [kind]: items }, restoreFailures });
}

const UNDONE: Record<string, string> = {
	collaborators: "The collaborator has no access until someone adds them.",
	teams: "The team has no access until someone adds it.",
	environments: "It stays unprotected or missing until someone sets it up.",
	webhooks: "Nothing is sent to the hook until someone creates it.",
	variables: "Workflows don't have the variable until someone sets it.",
	actions: "Actions stays off until someone switches it on.",
	secret_access: "The repo can't use it until someone adds the repo to it."
};

/** What a repo is now; `unread` says why that isn't known. */
/** `way` is how to go on from what was found, a sentence of its own. */
export type RepoPrivacy = "private" | "public" | { unread: string; way?: string | undefined };

/** Whether {@link waiveRefusal} has to be told what the repo is now. */
export function waiveNeedsPrivacy(chain: ChainRecord, kind: string, item: string): boolean {
	return kind === "environments" && givenUpForPrivate(chain, item);
}

/** What happens to a given up item if the repo becomes public after all. */
function ifPublicLater(chain: ChainRecord, item: string): string {
	if (restoredAndWaiting(chain, item))
		return "GitHub ignores its protection there; if the repo becomes public later, its protection counts again.";
	const byHand = `If the repo becomes public later, set it up by hand: https://github.com/${chain.oldName}/settings/environments.`;
	// A part's name has a "/" behind the environment's; until `finish` the restore still sends those.
	if (!waitingEnvironments(chain).includes(item))
		return `If the repo becomes public later, set it up by hand once the scrub is finished: https://github.com/${chain.oldName}/settings/environments.`;
	return `GitHub ignores or refuses the protection there, and a workflow that names a missing environment creates it without protection. ${byHand} settings_restore leaves it alone.`;
}

/** Whether `item` is a restored environment whose protection waits for the repo to be public. */
function restoredAndWaiting(chain: ChainRecord, item: string): boolean {
	return (chain.restoreKinds.environments ?? []).includes(item) && waitingEnvironments(chain).includes(item);
}

/** Whether a waive of this environment item gives it up because the repo stays private: it was waiting, or it is a
 * restored environment whose protection GitHub ignores there. */
export function givenUpForPrivate(chain: ChainRecord, item: string): boolean {
	if (!waitingEnvironments(chain).some((n) => item === n || item.startsWith(`${n}/`))) return false;
	return restoredAndWaiting(chain, item) || lastFailure(chain, "environments", item)?.kind === "protected-env";
}

/** What a waive by root or the owner of an access item or `actions` leaves undone, or undefined for any other kind. */
export function staysUndone(chain: ChainRecord, kind: string, item: string): string | undefined {
	if (!ACCESS_KINDS.includes(kind) && kind !== "actions" && kind !== "secret_access") return undefined;
	if (kind === "environments" && givenUpForPrivate(chain, item))
		return `waived ${kind} "${item}" on ${chain.oldName}: given up because the repo stays private. ${ifPublicLater(chain, item)}`;
	const left = UNDONE[kind] ?? "It stays unset until someone sets it.";
	return `waived ${kind} "${item}" on ${chain.oldName} (last failure: ${lastFailure(chain, kind, item)?.status}). ${left}`;
}

/** Why a recreated repo that is gone can't be started over, or undefined. An issue moved back or rebuilt in it went
 * with it, and a halt about its numbers is cleared first. */
export function restartRefusal(chain: ChainRecord): string | undefined {
	const halts = haltsOf(chain);
	const back =
		Object.values(chain.movedOut).some((m) => ["transferred-back", "rebuilt-pending", "rebuilt"].includes(m.resolution)) ||
		Object.keys(chain.rebuilt).length > 0 ||
		halts.some((h) => h.kind === "shift" && !standIn(h.intent));
	if (back)
		return `the recreated repo at ${chain.oldName} had issues moved back or rebuilt in it, and they went with it — restore the repo on GitHub, or retire the chain: sudo gh-broker scrub retire ${shellQuote(chain.oldName)}`;
	const numbers = halts.find((h) => HALT_WAYS[h.kind] === "--accept-shift");
	if (numbers)
		return `the chain at ${chain.oldName} still holds a ${numbers.kind} halt — clear it first: ${resumeCommand(chain.oldName, numbers.kind)}`;
	return undefined;
}

/** The chain back in `deleted` for another `repo_create`: everything recorded about the recreated repo is dropped. The
 * create attempts stay. */
export function restartedRecreate(chain: ChainRecord): ChainRecord {
	// The notices went with the repo that is gone.
	const { pulls: ___notices, ...kept } = chain;
	return {
		...kept,
		phase: "deleted",
		newId: null,
		create: { attempted: null, confirmed: null, attempts: chain.create.attempts },
		claim: null,
		nextNumber: 1,
		offset: 0,
		foreign: [],
		placeholders: [],
		restoreKinds: {},
		waivedItems: {},
		restoreFailures: {},
		secretAccess: null,
		onboarding: null,
		// A note of a switch on is about the recreated repo that is gone.
		switching: null,
		settingsDiffAt: null,
		settingsDiff: null
	};
}

/** The restore items a waive by `by` takes as they stand: what failed, and for root a restored environment that waits.
 * One at a time, so that a caller who needs only one reads no further item. */
export function* waivableByPerson(
	chain: ChainRecord,
	by: "agent" | "root"
): Generator<{ kind: string; item: string; onlyIfPrivate: boolean }> {
	const tried = [
		...Object.entries(chain.restoreFailures).flatMap(([kind, list]) => list.map((f) => ({ kind, item: f.item }))),
		...(by === "root" ? (chain.restoreKinds.environments ?? []).map((item) => ({ kind: "environments", item })) : [])
	];
	for (const { kind, item } of tried) {
		if (isWaived(chain, kind, item)) continue;
		if (waiveRefusal(chain, kind, item, by) !== undefined) continue;
		// Until the repo is public such an item is only waiting: giving it up is for a repo that stays private.
		yield { kind, item, onlyIfPrivate: by === "root" && waiveNeedsPrivacy(chain, kind, item) };
	}
}

/** Whether a waive was the word of a person, which alone gives up access control. */
export const byPerson = (w: { by?: string | undefined }): boolean => w.by === "root" || w.by === "owner";

/** Waive's checks in their order: why `by` may not waive the item now, or undefined. Throws for a snapshot kind that
 * can't be read, so that nothing is saved over it. */
export async function waiveChecks(
	chain: ChainRecord,
	kind: string,
	item: string,
	by: "agent" | "root",
	reads: {
		identity: (fullName: string) => Promise<{ id: number; private?: boolean } | undefined>;
		actionsEnabled: (fullName: string) => Promise<boolean>;
	}
): Promise<string | undefined> {
	requireReadableKinds(chain);
	const repo = waiveNeedsPrivacy(chain, kind, item) ? await repoPrivacy(chain, () => reads.identity(chain.oldName)) : undefined;
	const why = waiveRefusal(chain, kind, item, by, repo);
	if (why !== undefined) return why;
	return kind === "actions" ? actionsOnRefusal(chain.oldName, () => reads.actionsEnabled(chain.oldName)) : undefined;
}

/** The owner's list shows the repo: that was read, and it is there. */
export class StillListed extends Error {}

/** Throws unless the owner's list shows the recreated repo gone: GitHub answers 404 for a repo the token can't see
 * too. */
export async function requireOffOwnerList(
	chain: ChainRecord,
	id: number,
	consequence: string,
	reads: {
		ownerListHas: (fullName: string, id: number, ownerType: ChainRecord["ownerType"]) => Promise<{ present: boolean; complete: boolean }>;
	}
): Promise<void> {
	const listed = await reads.ownerListHas(chain.oldName, id, chain.ownerType);
	if (goneFromList(listed)) return;
	const found = listed.present
		? "is still in the owner's repo list"
		: "could not be shown gone: the owner's repo list changed between two reads";
	const why = `${chain.oldName} answers 404, but the recreated repo (id ${id}) ${found} — ${consequence}`;
	throw listed.present ? new StillListed(why) : new Error(why);
}

/** Why a recreated repo that is gone isn't started over although nothing is recorded as moved back: an issue recorded
 * in holding isn't shown to be there. A move back that got no answer may have taken it, and a halt or `resolve claim`
 * drops the only note of that. */
export async function heldRefusal(
	chain: ChainRecord,
	reads: {
		holdingRepoId: () => Promise<number | undefined>;
		/** Where each of up to 100 issues is, in their order. */
		issueNodesById: ScrubGithub["issueNodesById"];
	}
): Promise<string | undefined> {
	let holdingId: Promise<number | undefined> | undefined;
	const holding = () => (holdingId ??= reads.holdingRepoId());
	const missing: number[] = [];
	const held = issuesInHolding(chain).filter(([key]) => !key.startsWith("pending:"));
	for (let from = 0; from < held.length; from += 100) {
		const some = held.slice(from, from + 100);
		const nodes = await reads.issueNodesById(some.map(([nodeId]) => nodeId));
		for (const [i, [, m]] of some.entries()) {
			const place = await sourcePlace(nodes[i], { oldId: chain.oldId, number: m.originalNumber }, holding);
			if (place.at !== "holding") missing.push(m.originalNumber);
		}
	}
	if (missing.length === 0) return undefined;
	const issues = missing.map((n) => `#${n}`).join(" ");
	return `${issues} is recorded in the holding repo and is not shown to be there, so it may have gone with the recreated repo, and nothing is started over${retireWay(chain)}`;
}

/** A detail of a halt that accepting its shift works with. */
export type HaltDetail = "expected" | "originalNumber" | "landed" | "nodeId";

/** What accepting the shift of a halt about the numbers works with, by its kind, or what the halt lacks of it. The
 * state's reader takes a halt without them. */
export type ShiftDetails =
	| { is: "landed"; originalNumber: number; landed: number; nodeId: string }
	| { is: "taken"; expected: number }
	| { is: "incomplete"; missing: HaltDetail[] };

export function shiftDetails({ kind, expected, originalNumber, landed, nodeId }: HaltRecord): ShiftDetails {
	// A `gone` or `foreign` number is taken; only a `shift` is an issue of ours that landed on another one.
	if (kind !== "shift") return expected === undefined ? { is: "incomplete", missing: ["expected"] } : { is: "taken", expected };
	if (originalNumber !== undefined && landed !== undefined && nodeId !== undefined) return { is: "landed", originalNumber, landed, nodeId };
	const lacks: Array<[HaltDetail, unknown]> = [
		["originalNumber", originalNumber],
		["landed", landed],
		["nodeId", nodeId]
	];
	return { is: "incomplete", missing: lacks.filter(([, value]) => value === undefined).map(([detail]) => detail) };
}

/** The halts of a chain that `way` takes. */
export const haltsTaken = (chain: ChainRecord, way: ResumeWay): HaltRecord[] => haltsOf(chain).filter((h) => HALT_WAYS[h.kind] === way);

/** What was read of GitHub for {@link liftHalts}. */
export interface LiftSeen {
	/** The repo that answers at the chain's name, where `--after-squat` read it. */
	there?: { id: number; fullName?: string };
	/** The recreated repo is gone and nothing stops starting over. */
	startOver: boolean;
	/** The moves into the gone repo. */
	gone: readonly OpenMove[];
	/** The repo as read again for a `batch-identity` halt. */
	still?: { id: number; fullName: string };
}

/** Why nothing is lifted. */
export type LiftRefusal =
	| { refused: "nothing" }
	| { refused: "moved"; expectedId: number | null }
	| { refused: "quieting" }
	| { refused: "squatter" }
	| { refused: "incomplete"; kind: HaltRecord["kind"]; missing: HaltDetail[] };

/** The chain as it is to be saved, the halts that went and stay, and what was done. */
export type Lift = { chain: ChainRecord; lifted: HaltRecord[]; remaining: HaltRecord[] } & (
	{ took: "batch" } | { took: "restart" } | { took: "squat" } | { took: "shift"; halt: HaltRecord }
);

/** The chain without the halts `lifted`, and those that stay. */
function without(chain: ChainRecord, lifted: HaltRecord[]): { chain: ChainRecord; lifted: HaltRecord[]; remaining: HaltRecord[] } {
	const remaining = haltsOf(chain).filter((h) => !lifted.includes(h));
	return { chain: { ...chain, halt: remaining[0] ?? null, haltMore: remaining.slice(1) }, lifted, remaining };
}

/** The chain with the shift of `halt` accepted; `unhalted` is the chain without it. */
function acceptedShift(
	chain: ChainRecord,
	unhalted: ChainRecord,
	halt: HaltRecord,
	details: Exclude<ShiftDetails, { is: "incomplete" }>
): ChainRecord {
	// The shift accumulates (design #291 §4c, Halt and resume): a foreign issue or a
	// 410 adds one to the chain's offset; our own issue landing elsewhere sets it to
	// landed − original, which is the accumulated total after a clean sequence.
	const offset = details.is === "landed" ? details.landed - details.originalNumber : chain.offset + 1;
	const nextNumber = details.is === "landed" ? details.landed + 1 : details.expected + 1;
	const movedOut = { ...chain.movedOut };
	const rebuilt = { ...chain.rebuilt };
	let foreign: ChainRecord["foreign"] = [...(chain.foreign ?? [])];
	if (details.is === "landed") {
		// The landed issue is recorded as the pending action intended (design #291 §4c).
		// A transfer back keeps the issue's node: the map's entry (keyed by the holding
		// node id) records the landing, with the record's own creation time preserved.
		// A rebuild's landing is a NEW node: it goes in the rebuilt map and the original
		// node in holding is marked rebuilt-pending. A placeholder is just its node id.
		if (halt.intent === "rebuild") {
			rebuilt[String(details.originalNumber)] = details.nodeId;
			const originalEntry = Object.entries(movedOut).find(([, m]) => m.originalNumber === details.originalNumber);
			if (originalEntry) movedOut[originalEntry[0]] = { ...originalEntry[1], resolution: "rebuilt-pending", landedNumber: details.landed };
		} else if (standIn(halt.intent)) {
			// The placeholder's or notice's node goes into the chain's record (below).
		} else {
			const existing = Object.entries(movedOut).find(([, m]) => m.originalNumber === details.originalNumber);
			delete movedOut[`pending:${details.nodeId}`];
			movedOut[details.nodeId] = {
				...(existing?.[1] ?? {}),
				originalNumber: details.originalNumber,
				resolution: "transferred-back",
				landedNumber: details.landed,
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
				? [{ nodeId: halt.nodeId, number: details.expected, at: halt.at }]
				: [{ number: details.expected, at: halt.at }])
		];
	}
	const moved = { ...unhalted, offset, nextNumber, movedOut, rebuilt, foreign };
	const stood = details.is === "landed" ? standIn(halt.intent) : undefined;
	const updated = advance(
		stood && details.is === "landed" ? recordStandIn(moved, stood, details.originalNumber, details.nodeId, details.landed) : moved
	);
	// An issue that landed on another number is recorded now, so no move of it is open.
	return details.is === "landed" && halt.intent === "transfer-back" ? withoutTransfer(updated, details.nodeId) : updated;
}

/** What `way` lifts of the chain's halts, or starts over. `--accept-shift` takes one halt at a time. */
export function liftHalts(chain: ChainRecord, way: ResumeWay, seen: LiftSeen): Lift | LiftRefusal {
	const mine = haltsTaken(chain, way);
	if (way === "--accept-shift") {
		const [halt] = mine;
		if (!halt) return { refused: "nothing" };
		const details = shiftDetails(halt);
		if (details.is === "incomplete") return { refused: "incomplete", kind: halt.kind, missing: details.missing };
		const left = without(chain, [halt]);
		return { ...left, took: "shift", halt, chain: acceptedShift(chain, left.chain, halt, details) };
	}
	if (mine.length === 0 && !seen.startOver) return { refused: "nothing" };
	const left = without(chain, mine);
	if (way === "--after-batch") {
		// For `batch-identity` the repo is read again first: the original before the delete,
		// nothing at the name between the delete and the recreate, the new repo after it.
		if (mine.some((h) => h.kind === "batch-identity")) {
			const expectedId = chain.delete.confirmed !== null ? chain.newId : chain.oldId;
			const { still } = seen;
			const matches =
				expectedId === null ? !still : still?.id === expectedId && still.fullName.toLowerCase() === chain.oldName.toLowerCase();
			if (!matches) return { refused: "moved", expectedId };
		}
		return { ...left, took: "batch" };
	}
	if (seen.startOver)
		return {
			...left,
			took: "restart",
			chain: seen.gone.reduce((c, move) => withoutTransfer(c, move.nodeId), restartedRecreate(left.chain))
		};
	// A create-quieting halt's repo is the broker's own proven one and must still be there.
	// Any other squatter halt needs the name free.
	const quieting = mine.some((h) => h.label === "create-quieting");
	if (quieting && seen.there?.id !== chain.newId) return { refused: "quieting" };
	if (!quieting && seen.there) return { refused: "squatter" };
	return { ...left, took: "squat" };
}

/** The manual.md line for a lift, or undefined where the lift writes none. `before` is the chain it was made from. */
export function liftLine(before: ChainRecord, lift: Lift): string | undefined {
	const name = before.oldName;
	if (lift.took === "batch")
		return `${name}: the batch halt(s) lifted (${lift.lifted.map((h) => h.kind).join(", ")}); ${lift.remaining.length} halt(s) remain`;
	if (lift.took === "restart")
		return `${name}: the recreated repo (id ${before.newId}) is gone; the chain is back in deleted, with what was recorded about restoring it, its secrets and its onboarding dropped`;
	if (lift.took === "squat") return undefined;
	const { halt, chain } = lift;
	const numbers = `offset ${chain.offset}, nextNumber ${chain.nextNumber}`;
	return halt.kind === "shift"
		? `${name}: issue #${halt.originalNumber} landed as #${halt.landed} (a shift, the ${halt.intent ?? "action"}'s landing); ${numbers}`
		: `${name}: number ${halt.expected} is ${halt.kind === "gone" ? "held by a deleted issue (410)" : `a foreign issue (node ${halt.nodeId})`} — accepted shift +1; ${numbers}`;
}

/** What {@link lookAt} reads of GitHub. A failed read throws: it is never "nothing there". */
export interface LookReads {
	identity: (fullName: string) => Promise<{ id: number; fullName: string } | undefined>;
	ownerListHas: (fullName: string, id: number, ownerType: ChainRecord["ownerType"]) => Promise<{ present: boolean; complete: boolean }>;
	holdingRepoId: () => Promise<number | undefined>;
	issueNodesById: ScrubGithub["issueNodesById"];
	/** Where an issue on its way into the recreated repo is. */
	lookById: (move: OpenMove) => Promise<{ is: string }>;
}

/** What {@link liftHalts} is told of GitHub for `way`, and why a recreated repo that is gone isn't started over. */
export async function lookAt(
	chain: ChainRecord,
	way: ResumeWay,
	reads: LookReads
): Promise<LiftSeen & { there?: { id: number; fullName: string } | undefined; why?: string }> {
	const afterSquat = way === "--after-squat";
	const mine = haltsTaken(chain, way);
	// Read only where the answer decides something: a squatter halt, or a recreated repo that may be gone.
	let there = afterSquat && (mine.length > 0 || chain.newId !== null) ? await reads.identity(chain.oldName) : undefined;
	// Why a recreated repo that is gone isn't started over; a squatter halt is still cleared then.
	let why = afterSquat ? restartRefusal(chain) : undefined;
	// Moves into a recreated repo that is gone can't arrive any more.
	let gone: OpenMove[] = [];
	let startOver = false;
	if (afterSquat && chain.newId !== null && !there && why === undefined) {
		await requireOffOwnerList(chain, chain.newId, "nothing is started over", reads);
		why = await heldRefusal(chain, reads);
		// An issue on its way into it has to be in the holding repo still.
		gone = openMoves(chain, Number.POSITIVE_INFINITY).filter((m) => m.to === "back");
		for (const move of gone) if ((await reads.lookById(move)).is !== "there") why = lostMoveWays(chain, move);
		there = await reads.identity(chain.oldName); // last before the save: the name is still free
		startOver = !there && why === undefined;
	}
	// For `batch-identity` the repo is read again, and only then.
	const still = way === "--after-batch" && mine.some((h) => h.kind === "batch-identity") ? await reads.identity(chain.oldName) : undefined;
	// Why a recreated repo that is gone isn't started over is said only where it is gone.
	return { there, startOver, gone, still, ...(chain.newId !== null && !there && why !== undefined ? { why } : {}) };
}

/** Why the repo isn't started over when an issue on its way into it is not found, and the ways to go on. */
function lostMoveWays(chain: ChainRecord, { nodeId, record }: OpenMove): string {
	const name = shellQuote(chain.oldName);
	const lost = `if it was deleted, run "sudo gh-broker scrub resolve ${name} ${shellQuote(nodeId)} --gone --reason <text>" and then this again`;
	const elsewhere = "if it is in another repo, move it into the holding repo on GitHub and then run this again";
	return `issue #${record.originalNumber} was being moved into the recreated repo, which is gone, and it is not found in the holding repo: ${lost}; ${elsewhere}; otherwise, retire the chain: sudo gh-broker scrub retire ${name}`;
}

/** What was read of GitHub for {@link settled}. */
export interface SettleSeen {
	squat?: LiftSeen & { why?: string };
	batch?: LiftSeen;
	/** When the issue that took a number was opened, by number; null where none answers there. */
	opened: Map<number, string | null>;
	/** Why nothing is started over although the name is free: the owner's list still shows the repo. */
	listed?: string;
	/** For the waives, each only where one needs it. `holds` is absent when a word list can't be read. */
	privacy?: RepoPrivacy;
	actionsOn?: boolean;
	holds?: ((text: string) => boolean) | undefined;
}

const NOTHING: LiftSeen = { startOver: false, gone: [] };

/** How long after a look another can see something new: GitHub's reads lag a little behind. */
const LOOK_LAG_MS = LOOK_AFTER_MS[1];

/** The chain with every halt about the numbers accepted, one at a time in the order they stand. */
function accepted(chain: ChainRecord): { chain: ChainRecord; lifts: Array<Lift & { took: "shift" }> } | { incomplete: HaltRecord["kind"] } {
	const lifts: Array<Lift & { took: "shift" }> = [];
	for (let at = chain; ;) {
		const lift = liftHalts(at, "--accept-shift", NOTHING);
		if ("refused" in lift) {
			if (lift.refused === "incomplete") return { incomplete: lift.kind };
			return { chain: at, lifts };
		}
		if (lift.took === "shift") lifts.push(lift);
		at = lift.chain;
	}
}

/** What an approved settling still asks for: a halt cleared since then takes nothing from the approval. */
export const stillAsked = (settle: Settle, chain: ChainRecord): Settle => ({
	...settle,
	halts: settle.halts.filter((kind) => haltsOf(chain).some((h) => h.kind === kind))
});

/** All reads that {@link settled} needs. */
export async function lookForSettle(
	chain: ChainRecord,
	settle: Settle,
	reads: LookReads & {
		issueAt: (fullName: string, number: number) => Promise<{ gone: boolean; createdAt?: string } | undefined>;
		actionsEnabled: (fullName: string) => Promise<boolean>;
	}
): Promise<SettleSeen> {
	const seen: SettleSeen = { opened: new Map() };
	if (settle.waive) requireReadableKinds(chain);
	const numbers = accepted(chain);
	if ("incomplete" in numbers) return seen;
	if (settle.halts.includes("squat") || settle.lost)
		try {
			seen.squat = await lookAt(numbers.chain, "--after-squat", reads);
		} catch (err) {
			if (!(err instanceof StillListed)) throw err;
			return { ...seen, listed: err.message };
		}
	if (haltsTaken(numbers.chain, "--after-batch").length > 0) seen.batch = await lookAt(numbers.chain, "--after-batch", reads);
	for (const { halt } of numbers.lifts) {
		if (halt.kind !== "foreign" || halt.expected === undefined || seen.squat?.startOver) continue;
		const issue = await reads.issueAt(chain.oldName, halt.expected);
		seen.opened.set(halt.expected, issue && !issue.gone ? (issue.createdAt ?? null) : null);
	}
	// A start over drops what failed in the repo that is gone, so there is nothing left to read for a waive.
	const waive = seen.squat?.startOver ? [] : (settle.waive ?? []);
	if (waive.some((w) => waiveNeedsPrivacy(numbers.chain, w.kind, w.item))) {
		seen.privacy = await repoPrivacy(numbers.chain, () => reads.identity(chain.oldName));
		// A read that failed is no answer about the repo: it keeps the approval.
		if (typeof seen.privacy === "object") throw new Error(sentence(`${seen.privacy.unread}. ${seen.privacy.way ?? ""}`));
	}
	if (waive.some((w) => w.kind === "actions")) seen.actionsOn = await reads.actionsEnabled(chain.oldName);
	return seen;
}

/** What one lift does, as the approval says it, and what the broker saw. `now` is only printed, never compared. */
function sentences(
	before: ChainRecord,
	lift: Lift,
	halt: HaltRecord | undefined,
	seen: SettleSeen,
	why: string | undefined,
	now: number
): { does: string; saw?: string; fact?: unknown } {
	const name = before.oldName;
	const after = lift.chain;
	if (lift.took === "restart")
		return {
			does: `The recreated repo (id ${before.newId}) is gone. The scrub starts over with a new one. No issue had been moved into it. The settings, secrets and onboarding done in it are done again, and what was given up there is asked again.`,
			saw: `the name answers "not found"; at ${pacificStamp(new Date(now).toISOString())} the id wasn't in the owner's list, read twice, and every issue recorded in the holding repo was there.`,
			fact: before.newId
		};
	if (lift.took === "shift" && halt) {
		const number = after.nextNumber - 1;
		if (halt.kind === "shift") {
			const how =
				halt.intent === "rebuild"
					? `Issue #${halt.originalNumber} was written again as #${halt.landed}`
					: standIn(halt.intent)
						? `The placeholder for #${halt.originalNumber} landed on #${halt.landed}`
						: `Issue #${halt.originalNumber} came back as #${halt.landed}. It stays there`;
			return { does: `${how}.` };
		}
		if (halt.kind === "gone") return { does: `Number ${number} was used and its issue is deleted.` };
		const opened = seen.opened.get(number);
		const saw =
			opened === null
				? `no issue answers at #${number} in ${name} now.`
				: opened && `issue #${number} in ${name}, opened ${pacificStamp(opened)}. Links to the old numbers will point to the wrong issue.`;
		return { does: `Number ${number} is taken by an issue that isn't part of this scrub.`, ...(saw ? { saw } : {}), fact: opened };
	}
	if (lift.took === "squat") {
		const does =
			halt?.label === "create-quieting"
				? `The recreated repo (id ${before.newId}) stopped before the broker had switched off what could run or notify in it. The scrub goes on with that repo and quiets it again.`
				: halt?.label === "create-unproven"
					? `The scrub stopped because the repo at ${name} couldn't be shown to be its own. It may have been. The name is free now, and the scrub creates the repo again.`
					: `Another repo had taken the name ${name}. It is gone, and the scrub creates the repo again.`;
		return {
			does: why === undefined ? does : sentence(`${does} The recreated repo is gone and is not started over: ${why}`),
			fact: [seen.squat?.there?.id, why]
		};
	}
	const does = `${sentence(`A step of the list you approved was refused: ${cleanHaltText(halt?.reason ?? "")}`)} The stop is lifted. The broker didn't check again whether the reason still holds. The step doesn't run; it needs a new approval.`;
	if (halt?.kind !== "batch-identity") return { does };
	const still = seen.batch?.still;
	const which = before.delete.confirmed === null ? "the repo the scrub began with" : "the recreated repo";
	return { does, saw: still ? `${name} is ${which} (id ${still.id}).` : `nothing is at ${name}.`, fact: still?.id };
}

const OF_ORG: Record<string, string> = { "actions-secret": "secret", "dependabot-secret": "Dependabot secret", "org-variable": "variable" };
/** The other restore kinds a new repo has a value of its own for. */
const AS_NEW = ["default_branch", "meta", "features", "merge"];

/** Why the owner's code can't give the item up, by its cause and never by its name, or undefined. */
function ownerFault(chain: ChainRecord, kind: string, item: string, seen: SettleSeen, restarted: boolean): string | undefined {
	const GIVEN = "isn't something this scrub still owes";
	if (kind === "lock") {
		if (!Object.hasOwn(chain.unlocked ?? {}, item)) return GIVEN;
		return inHolding(chain, Number(item)) ? "is for an issue that is still away: the broker locks it again once it is back" : undefined;
	}
	if (isWaived(chain, kind, item)) return GIVEN;
	const own = waiveFault(chain, kind, item, "agent");
	if (own === undefined) return "is yours to give up: call restore_waive";
	const fault = waiveFault(chain, kind, item, "root", seen.privacy ?? { unread: "it wasn't read" });
	if (fault?.cause === "actions-off") return "can't be given up by anyone";
	if (fault?.cause === "public") return "can't be given up: the repo is public again, so settings_restore can restore it";
	if (fault?.cause === "public-restored") return "can't be given up: the repo is public again and it is already restored";
	if (fault?.cause === "unread") return "can't be given up yet: whether the repo is private wasn't read";
	if (fault)
		return restarted
			? "went with the repo that is gone"
			: "has no failure on record: run settings_restore (or secret_access) for it first, or check the name";
	if (kind === "actions" && seen.actionsOn !== false)
		return `needs Actions off, and it is on. Run settings_restore for actions, which switches it off again when it fails, or switch it off at ${actionsSettings(chain.oldName)}`;
	return undefined;
}

/** Whether there is nothing left to give up: waived or restored by now, or the lock no longer owed. */
function settledAlready(chain: ChainRecord, kind: string, item: string): boolean {
	if (kind === "lock") return !Object.hasOwn(chain.unlocked ?? {}, item);
	if (kind === "secret_access" && settledSecrets(chain).has(item)) return true;
	return isWaived(chain, kind, item) || ((chain.restoreKinds[kind] ?? []).includes(item) && !restoredAndWaiting(chain, item));
}

function failureSeen(kind: string, { status, kind: how }: RestoreFailure): string {
	if (how === "read") return `At the last try ${unreadWhy(kind)} (status ${status}).`;
	if (how === "mapping")
		return kind === "environments"
			? "At least one required reviewer couldn't be matched."
			: "The broker couldn't match it to anything on GitHub, so it wasn't fully set.";
	return status === 0 ? "GitHub gave no answer at the last try." : `GitHub answered ${status} at the last try.`;
}

/** What giving up one item does, as the approval says it, what the broker saw, and the facts it is compared by. */
function waiveSentences(
	chain: ChainRecord,
	{ kind, item, reason }: { kind: string; item: string; reason: string },
	seen: SettleSeen
): { lines: string[]; fact: unknown } {
	const marked = (text: string): string =>
		!seen.holds ? " (the word list can't be read, so this wasn't searched)" : seen.holds(text) ? " (holds a listed name)" : "";
	const failure = lastFailure(chain, kind, item);
	const forPrivate = kind !== "lock" && waiveNeedsPrivacy(chain, kind, item);
	const [env = "", ...part] = item.split(/\/(?=var\/|policy\/)/);
	let what = `"${item}" under ${kind}`;
	if (kind === "environments") what = part.length > 0 ? `The ${partWords(part.join("/"))} of environment "${env}"` : `Environment "${env}"`;
	const [family = "", ...name] = item.split(":");
	const owed = kind === "lock" ? owedLock(chain, Number(item)) : undefined;
	let does: string;
	if (owed !== undefined)
		does = `${owed.charAt(0).toUpperCase()}${owed.slice(1)}${owed.includes(", reason ") ? "," : ""} stays open for comments. Its lock isn't put back.`;
	else if (kind === "actions") does = "Actions stays off. The broker won't switch it on again.";
	else if (kind === "secret_access")
		does = `The repo can't use the organization ${OF_ORG[family]} ${name.join(":")} until someone adds it.`;
	else if (forPrivate) does = `${what} is given up because the repo stays private. ${ifPublicLater(chain, item)}`;
	else if (kind === "labels" || kind === "milestones") does = `The ${kind.slice(0, -1)} "${item}" won't be there until someone creates it.`;
	else if (AS_NEW.includes(kind)) does = `${what} is given up. It stays as in a new repo until someone sets it.`;
	else does = `${what} is given up. ${UNDONE[kind] ?? "It stays unset until someone sets it."}`;
	if (kind === "environments" && protectedEnvironments(chain).includes(item))
		does += " A workflow that names it runs without protection. Actions can come on after this.";
	const saw = [
		...(failure && !forPrivate ? [failureSeen(kind, failure)] : []),
		...(forPrivate ? ["The repo is private."] : []),
		...(kind === "actions" ? ["Actions is off."] : [])
	].join(" ");
	return {
		lines: [
			` - ${does}${marked(item)}`,
			...(saw ? [`    The broker saw: ${saw}`] : []),
			`    The agent says, not checked: "${reason}"${marked(reason)}`
		],
		fact: [kind, item, reason, failure?.status, failure?.kind, forPrivate, owed, chain.unlocked?.[item]?.reason]
	};
}

/** What settling leaves: the chain, the block of the approval, the facts it is compared by, and the manual.md lines. */
export interface Settled {
	chain: ChainRecord;
	things: Record<string, string>;
	lines: string[];
	manual: string[];
	/** How many things are settled. */
	count: number;
}

export type Settlement = Settled | { refused: string };

/**
 * The one decision whether the agent may have the chain's halts settled, and what that sets. `tail` says what did not
 * happen at a reserve, and is empty at an open, where the answer is to reserve again; where root has to act, the command
 * comes after it.
 */
export function settled(chain: ChainRecord, settle: Settle, seen: SettleSeen, now: number, tail: string): Settlement {
	const name = chain.oldName;
	const said = (...parts: string[]): string => parts.filter(Boolean).join(" ");
	const refuse = (why: string): { refused: string } => ({ refused: said(why, tail) });
	const root = (why: string, kind: HaltRecord["kind"]): { refused: string } => ({
		refused: said(why, tail, `Only root can settle this: ${resumeCommand(shellQuote(name), kind)}`)
	});
	if (seen.listed) return refuse(sentence(seen.listed));
	const standing = haltsOf(chain);
	const unnamed = standing.find((h) => !settle.halts.includes(h.kind));
	if (unnamed) return refuse(`The chain also has a ${unnamed.kind} halt. Name every halt, or have it cleared first.`);
	const absent = settle.halts.find((kind) => !standing.some((h) => h.kind === kind));
	if (absent) return refuse(`The chain has no ${absent} halt.`);

	// With a waive the phase may move meanwhile: root's waive or a restore of what was named moves it.
	const numbering = [chain.offset, chain.nextNumber, settle.waive ? null : chain.phase, chain.newId, chain.claim];
	const things: Record<string, string> = { "the numbers the scrub goes on from": JSON.stringify(numbering) };
	const lines = ["YOU APPROVE, before the session starts:"];
	let count = 0;
	const manual: string[] = [];
	const add = (before: ChainRecord, lift: Lift, halts: HaltRecord[], why?: string): void => {
		// Root's command writes no line for a lifted squatter halt; what the owner settled is always written.
		manual.push(liftLine(before, lift) ?? `${name}: the squatter halt lifted`);
		const restart = lift.took === "restart";
		const say = (halt: HaltRecord | undefined): unknown => {
			const { does, saw, fact } = sentences(before, lift, halt, seen, why, now);
			lines.push(` - ${does}`, ...(saw ? [`    The broker saw: ${saw}`] : []));
			return fact;
		};
		for (const halt of halts) {
			count++;
			const number = halt.expected ?? halt.originalNumber;
			const key = `the ${halt.kind} halt of ${pacificStamp(halt.at)}${number === undefined ? "" : ` about #${number}`}`;
			const { expected, originalNumber, landed, nodeId, intent, label, reason } = halt;
			things[Object.hasOwn(things, key) ? `${key} (${Object.keys(things).length})` : key] = JSON.stringify([
				[expected, originalNumber, landed, nodeId, intent, label, reason],
				lift.took,
				restart ? undefined : say(halt)
			]);
		}
		// A start over is a thing of its own: it may have no halt.
		if (!restart) return;
		count++;
		things[`the recreated repo (id ${before.newId})`] = JSON.stringify(say(undefined));
	};

	const numbers = accepted(chain);
	if ("incomplete" in numbers)
		return root(`The ${numbers.incomplete} halt lacks details that accepting its number needs.`, numbers.incomplete);
	let at = chain;
	for (const lift of numbers.lifts) {
		add(at, lift, [lift.halt]);
		at = lift.chain;
	}
	let restarted = false;
	if (seen.squat) {
		// Asked again of the chain as it is now: an issue may have been recorded as moved back since the look.
		const since = seen.squat.startOver ? restartRefusal(at) : undefined;
		const squat = since === undefined ? seen.squat : { ...seen.squat, startOver: false, why: since };
		const lift = liftHalts(at, "--after-squat", squat);
		const nothingLost = squat.why ?? "The recreated repo is there, or none is recorded, so nothing is lost.";
		const other = squat.there !== undefined && squat.there.id !== at.newId;
		const taken = `${name} is taken by a repo that isn't this scrub's (id ${squat.there?.id}). Someone has to remove or rename it.`;
		if ("refused" in lift) {
			if (lift.refused === "squatter") return refuse(taken);
			if (lift.refused === "quieting")
				return refuse(`The repo at ${name} is not the chain's proven repo (id ${at.newId}). Someone has to remove or rename it.`);
			// A squatter halt cleared since the look leaves nothing to lift; a start over that was asked for still needs one.
			if (settle.lost) return refuse(other ? taken : sentence(nothingLost));
		} else {
			if (settle.lost && lift.took !== "restart") return refuse(other ? taken : sentence(nothingLost));
			restarted = lift.took === "restart";
			add(at, lift, lift.lifted, squat.why);
			at = lift.chain;
		}
	}
	if (seen.batch) {
		const lift = liftHalts(at, "--after-batch", seen.batch);
		// A batch halt cleared since the look leaves nothing to lift.
		if ("refused" in lift && lift.refused !== "nothing") {
			const expected = lift.refused === "moved" ? (lift.expectedId ?? "none") : "none";
			return root(
				`The repo at ${name} doesn't match the chain's record (expected id ${expected}). Move it back on GitHub and repeat this call.`,
				"batch-identity"
			);
		}
		if (!("refused" in lift)) {
			add(at, lift, lift.lifted);
			at = lift.chain;
		}
	}

	const left = haltsOf(at)[0];
	if (left) return refuse(`A ${left.kind} halt is left that this look doesn't cover.`);
	const from = pacificStamp(new Date(now + LOOK_LAG_MS).toISOString());
	const again = said(
		"got no answer from GitHub.",
		tail,
		`Repeat this call: GitHub's reads can lag, and a look from ${from} can bring something new.`
	);
	const [open] = openMoves(at, now);
	if (open && !tail) return { refused: `The move of issue #${open.record.originalNumber} of ${name} got no answer from GitHub.` };
	if (open)
		return {
			refused: `The move of issue #${open.record.originalNumber} of ${name} ${again} If it stays open, root can settle it: ${rootResolve(at, open.nodeId)}`
		};
	const deletes = openDeletes(at, now);
	if ((deletes || awaitsConfirm(at)) && !tail) return { refused: `The delete of ${name} got no answer from GitHub.` };
	if (deletes || awaitsConfirm(at))
		return {
			refused: `The delete of ${name} ${again} If it stays open, ${deletes ? askRootForDelete(at, deletes) : `root can settle it: sudo gh-broker scrub resolve ${shellQuote(name)} delete`}`
		};
	if (numbers.lifts.length > 0 && !restarted) lines.push(` - In all, later issues come back ${at.offset} higher than their old numbers.`);
	// A delete confirmed by a look alone, with no answer of GitHub's, is the one entry that look released.
	const byLook = chain.delete.confirmed !== null && chain.deleteCleared !== undefined && chain.deleteCleared === chain.delete.attempted;
	if (byLook && chain.newId === null)
		lines.push(
			` - The delete of ${name} got no answer. The broker saw the old repo gone and recorded it as done; before treating this as final, check the original wasn't transferred.`
		);
	const faults: string[] = [];
	for (const [i, w] of (settle.waive ?? []).entries()) {
		// At an open, what was restored or given up since the reserve is left out; the numbers of the others stay.
		if (!tail && settledAlready(at, w.kind, w.item)) continue;
		const fault = ownerFault(at, w.kind, w.item, seen, restarted);
		if (fault) {
			faults.push(`waive number ${i + 1} ${fault}`);
			continue;
		}
		count++;
		const said = waiveSentences(at, w, seen);
		lines.push(...said.lines);
		things[`waive number ${i + 1}`] = JSON.stringify(said.fact);
		const hidden = seen.holds?.(w.item) !== false;
		const name = hidden ? "(a name that holds a listed word)" : w.item;
		const why = seen.holds?.(w.reason) !== false ? "(a reason that holds a listed word)" : w.reason;
		if (w.kind === "lock") {
			manual.push(lockWaivedLine(at, w.item, "was waived; the agent says", why));
			at = paid(at, Number(w.item));
			continue;
		}
		manual.push(`${at.oldName}: the restore of ${w.kind} "${name}" was waived; the agent says: ${why}`);
		const undone = staysUndone(at, w.kind, w.item);
		if (undone !== undefined) manual.push(hidden ? undone.replace(`"${w.item}"`, name) : undone);
		at = waived(at, w.kind, w.item, w.reason, "owner");
	}
	if (faults.length > 0) return refuse(`${faults.join("; ")}.`);

	return { chain: at, things, lines, manual, count };
}
