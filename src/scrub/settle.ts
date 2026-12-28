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

import { scrubWords } from "../escape-text.ts";
import { shellQuote } from "../shell-quote.ts";
import { errMessage } from "./narrow.ts";
import { withoutTransfer, type OpenMove } from "./moves.ts";
import { HALT_WAYS, haltsOf, resumeCommand, type ResumeWay } from "./phases.ts";
import { issuesInHolding, recordStandIn, retireWay, standIn } from "./reservations.ts";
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
	waitingEnvironments
} from "./service.ts";
import type { ChainRecord, HaltRecord, RestoreFailure } from "./types.ts";

/** The one failure of an item that counts: the last from trying it, else its read failure. */
function lastFailure(chain: ChainRecord, kind: string, item: string): RestoreFailure | undefined {
	const all = (chain.restoreFailures[kind] ?? []).filter((f) => f.item === item);
	return all.filter((f) => f.kind !== "read").at(-1) ?? all.at(-1);
}

/** What a restore kind's failed read says. */
export const unreadWhy = (kind: string): string => `its ${kind === "default_branch" ? "branch" : "list"} could not be read`;

/** Root's waive of one item as it is typed, with its reason's flag. A dash is looked for before the quoting; the flag
 * goes before a `--`. */
export const waiveWords = (chain: ChainRecord, kind: string, item: string, reason: string): string => {
	const words = scrubWords([chain.oldName, kind, item]).map(shellQuote);
	const args = words[0] === "--" ? [reason, ...words] : [...words, reason];
	return `sudo gh-broker scrub waive ${args.join(" ")}`;
};

/** Who may waive what, for restore_waive and for root's waive: why this caller may not waive the item, or undefined. */
export function waiveRefusal(
	chain: ChainRecord,
	kind: string,
	item: string,
	by: "agent" | "root",
	/** What GitHub says of the repo now. A caller that words the way for a repo that stays private leaves it out. */
	repo: RepoPrivacy = "private"
): string | undefined {
	const what = `"${item}" under ${kind}`;
	const run = `"${waiveWords(chain, kind, item, "--reason <text>")}"`;
	if (item === "actions:off") return `${what} can't be waived: it records that Actions could not be switched back off`;
	if (by === "agent" && kind === "environments" && protectedEnvironments(chain).includes(item))
		return `"${item}" is a protected environment (the snapshot's protection rules are access control) — waiving it needs ROOT: ${run}`;
	// A restored environment of a repo that was public has no protection while the repo is private: root may give it up.
	if (by === "root" && waiveNeedsPrivacy(chain, kind, item)) {
		// Giving up is for a repo that stays private: a public one can simply have it restored.
		if (repo === "public")
			return `${what} is not root-waivable: ${chain.oldName} is public again, ${
				restoredAndWaiting(chain, item)
					? "and it is already restored, so nothing is left to do"
					: "so it can be restored: have the agent run settings_restore for environments"
			}`;
		if (repo !== "private")
			return `${what} is not root-waivable yet: whether ${chain.oldName} is private could not be read (${repo.unread}). Read again: once that is put right, run the command once more`;
		if (restoredAndWaiting(chain, item)) return undefined;
	}
	const seen = lastFailure(chain, kind, item);
	if (!seen)
		return by === "root"
			? `${what} is not root-waivable: the broker has recorded no failure for it`
			: `the "item" given has no recorded 404/422 restore failure of this broker's under ${kind} — only what the broker saw fail can be waived`;
	if (by === "root") return undefined;
	if (kind === "actions" && (chain.restoreFailures.actions ?? []).some((f) => f.item === "actions:off"))
		return `${what} needs ROOT to waive: switching Actions back off failed. Switch it off at ${actionsSettings(chain.oldName)}, then ${run}`;
	if (kind !== "secret_access" && seen.kind === undefined && (seen.status === 404 || seen.status === 422)) return undefined;
	const why = seen.kind === "read" ? unreadWhy(kind) : seen.kind === "mapping" ? "a mapping failure" : "recorded failure";
	return `${what} needs ROOT to waive (${why}: status ${seen.status}) — ${run}`;
}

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
export function waived(chain: ChainRecord, kind: string, item: string, reason: string, by: "agent" | "root"): ChainRecord {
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
export type RepoPrivacy = "private" | "public" | { unread: string };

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

/** What root's waive of an access item or `actions` leaves undone, or undefined for any other kind. */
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
		if ((chain.waivedItems[kind] ?? []).some((w) => w.item === item)) continue;
		if (waiveRefusal(chain, kind, item, by) !== undefined) continue;
		// Until the repo is public such an item is only waiting: giving it up is for a repo that stays private.
		yield { kind, item, onlyIfPrivate: by === "root" && waiveNeedsPrivacy(chain, kind, item) };
	}
}

/** Whether a waive was the word of a person, which alone gives up access control. */
export const byPerson = (w: { by?: string | undefined }): boolean => w.by === "root";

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
	if (!goneFromList(listed))
		throw new Error(
			`${chain.oldName} answers 404, but the recreated repo (id ${id}) ${listed.present ? "is still in the owner's repo list" : "could not be shown gone: the owner's repo list changed between two reads"} — ${consequence}`
		);
}

/** Why a recreated repo that is gone isn't started over although nothing is recorded as moved back: an issue recorded
 * in holding isn't shown to be there. A move back that got no answer may have taken it, and a halt or `resolve claim`
 * drops the only note of that. */
export async function heldRefusal(
	chain: ChainRecord,
	reads: {
		holdingRepoId: () => Promise<number | undefined>;
		issueNodeById: ScrubGithub["issueNodeById"];
	}
): Promise<string | undefined> {
	let holdingId: Promise<number | undefined> | undefined;
	const holding = () => (holdingId ??= reads.holdingRepoId());
	const missing: number[] = [];
	for (const [nodeId, m] of issuesInHolding(chain).filter(([key]) => !key.startsWith("pending:"))) {
		const node = await reads.issueNodeById(nodeId);
		const place = await sourcePlace(node, { oldId: chain.oldId, number: m.originalNumber }, holding);
		if (place.at !== "holding") missing.push(m.originalNumber);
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
	there?: { id: number };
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
