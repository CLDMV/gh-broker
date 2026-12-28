/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/words-store.ts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The files of a scrub's word list and of what a search for it found (#536): `words/` beside the state file, 0700,
 * each file 0600 under an id of its own and never changed. The state holds ids, counts and fingerprints, never a word,
 * and no error or log line here holds one. A file no unfinished chain names is removed.
 */

import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { listIfThere } from "../cli/exists.ts";
import { writeFileAtomic } from "../write-all.ts";
import { errnoCode } from "./narrow.ts";
import { chainOver, sameChain, withoutDeleteApprovals } from "./reservations.ts";
import type { ScrubStore } from "./store.ts";
import type { ChainRecord, ChainWords, ReportRef, ScrubState, WordsRef } from "./types.ts";
import { ownDeleteSent } from "./unanswered.ts";

/** The list as it was sent; `reason` says why there is nothing to search for. */
export type WordsFile = { words: string[]; reason?: string };

/** The scrub id as it goes into a file's name: hashed, so no id can reach the filesystem. */
export const scrubKey = (scrubId: string): string => createHash("sha256").update(scrubId).digest("hex").slice(0, 32);

const folder = (statePath: string): string => join(dirname(statePath), "words");
const fileName = (scrubId: string, oldId: number, id: string): string => `${scrubKey(scrubId)}-${oldId}-${id}.json`;

/** Writes one of the store's files. Call it under the state's lock, before the state names the file. */
function writeOwn(statePath: string, name: string, value: unknown): void {
	const dir = folder(statePath);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileAtomic(join(dir, name), `${JSON.stringify(value)}\n`, {}, { syncDir: "must" });
}

/** `state` with these words on the chain. */
function withWords(state: ScrubState, scrubId: string, chain: ChainRecord, words: ChainWords): ScrubState {
	const scrub = state.scrubs[scrubId];
	if (!scrub) throw new Error("the chain of this word list is not on record");
	const chains = scrub.chains.map((c) => (c.oldId === chain.oldId && c.nonce === chain.nonce ? { ...c, words } : c));
	return { ...state, scrubs: { ...state.scrubs, [scrubId]: { ...scrub, chains } } };
}

/** The fingerprint of a list, keyed with the chain's nonce: the same words in any order give the same one. The reason of
 * an empty list is part of it, since the approval prints it. */
export const listPrint = (nonce: string, { words, reason }: WordsFile): string =>
	createHmac("sha256", nonce)
		.update(JSON.stringify([[...words].sort(), words.length === 0 ? (reason ?? null) : null]))
		.digest("hex");

/** The list that counts for a chain: the approved one, or before the chain's own delete the one sent last. */
export function wordsInForce(chain: ChainRecord): WordsRef | undefined {
	const held = chain.words;
	return held && (held.approved !== null || !ownDeleteSent(chain)) ? held : undefined;
}

/** The names the store's files have, a save's temporary file included. Nothing else in the folder is its own. */
const OWN_FILE = /^\.?[0-9a-f]{32}-\d+-[0-9a-f]{32}\.json(\.[0-9a-f]{16}\.tmp)?$/;

/** A saved list, or undefined when its file is gone or isn't one. Nothing of the file's text is passed on. */
export function readList(statePath: string, scrubId: string, oldId: number, id: string): WordsFile | undefined {
	try {
		const list: unknown = JSON.parse(readFileSync(join(folder(statePath), fileName(scrubId, oldId, id)), "utf8"));
		if (typeof list !== "object" || list === null || !("words" in list) || !Array.isArray(list.words)) return undefined;
		if (!list.words.every((word): word is string => typeof word === "string")) return undefined;
		return { words: list.words, ...("reason" in list && typeof list.reason === "string" ? { reason: list.reason } : {}) };
	} catch {
		return undefined;
	}
}

/** The words of the list the chain holds, or undefined when the file is gone or damaged. An approved list's file counts
 * only while it still has what was approved. */
export function savedList(statePath: string, scrubId: string, chain: ChainRecord): WordsFile | undefined {
	const held = chain.words;
	const file = held && readList(statePath, scrubId, chain.oldId, held.id);
	return file && (held.approved === null || listPrint(chain.nonce, file) === held.print) ? file : undefined;
}

/** Removes every file no unfinished chain of `state` names. Run it under the state's lock only: a list is written
 * before the state names it, under the same lock. Never throws. */
export function dropUnusedWords(statePath: string, state: ScrubState): void {
	try {
		const dir = folder(statePath);
		const files = listIfThere(dir, (d) => readdirSync(d));
		if (files.length === 0) return;
		const named = new Set(
			Object.values(state.scrubs).flatMap((scrub) =>
				scrub.chains.flatMap((chain) =>
					chainOver(chain)
						? []
						: [chain.words, chain.words?.proposed, chain.words?.report].flatMap((ref) =>
								ref ? [fileName(scrub.scrubId, chain.oldId, ref.id)] : []
							)
				)
			)
		);
		for (const file of files) {
			if (named.has(file) || !OWN_FILE.test(file)) continue;
			try {
				unlinkSync(join(dir, file));
			} catch (err) {
				notRemoved(err);
			}
		}
	} catch (err) {
		notRemoved(err);
	}
}

const notRemoved = (err: unknown): void =>
	console.error(`gh-broker: an old word list could not be removed (${errnoCode(err) ?? "unknown"})`);

/**
 * Saves a list the agent sent for a chain, and says what the chain holds now. Another list replaces the chain's own one,
 * and what waits to delete the repo with the old one is void. After the chain's own delete an approved list may not get
 * shorter: another one is a proposal until a code approves it, and sending the approved one again takes it back. An
 * approved list whose file is lost is only taken back word for word. Call it inside the store's section; a refusal
 * changes nothing.
 */
export function takeWords(
	store: ScrubStore,
	state: ScrubState,
	scrubId: string,
	chain: ChainRecord,
	sent: WordsFile,
	{ now, cooldownUntilMs }: { now: number; cooldownUntilMs: number }
): ChainWords {
	const scrub = state.scrubs[scrubId];
	if (!scrub || !sameChain(state, scrubId, chain)) throw new Error("the chain of this word list is not on record");
	const held = chain.words;
	const print = listPrint(chain.nonce, sent);
	const approved = held?.approved ? held : undefined;
	const saved = (ref: WordsRef | undefined): WordsFile | undefined => ref && readList(store.path, scrubId, chain.oldId, ref.id);
	const same = (list: WordsFile | undefined): boolean => list !== undefined && listPrint(chain.nonce, list) === print;
	const current = savedList(store.path, scrubId, chain);
	/** The chain with these words; `list` is written under the same lock, before the state names it. */
	const save = (from: ScrubState, words: ChainWords, list?: { id: string }): ChainWords => {
		store.write(withWords(from, scrubId, chain, words), undefined, () => {
			if (list) writeOwn(store.path, fileName(scrubId, chain.oldId, list.id), sent);
		});
		return words;
	};
	if (held && current) {
		if (same(current)) {
			if (!held.proposed) return held;
			const { proposed: _taken, ...kept } = held;
			return save(state, kept);
		}
		if (same(saved(held.proposed))) return held;
	}
	const ref: WordsRef = { id: randomBytes(16).toString("hex"), count: sent.words.length, at: new Date(now).toISOString() };
	if (approved && !current) {
		if (print !== approved.print)
			throw new Error(
				"the saved word list of this repo is gone or damaged: send the approved list again, with no word added or left out, and any additions in a second call"
			);
		// The same words under the same id: what was approved with it still holds.
		return save(state, approved, approved);
	}
	if (approved && ownDeleteSent(chain)) {
		const kept = new Set(sent.words);
		if (!current?.words.every((word) => kept.has(word)))
			throw new Error("a delete of this repo was sent, so every approved word has to stay, and at least one is missing");
		return save(state, { ...approved, proposed: ref }, ref);
	}
	const voided =
		chain.delete.confirmed === null
			? withoutDeleteApprovals(state, chain, now, cooldownUntilMs, "the word list of the scrub was changed")
			: state;
	return save(voided, { ...ref, approved: null, print: null }, ref);
}

/**
 * Saves a search's report for a chain's list and says what the chain holds now. A second report of the same state,
 * where a wiki that wasn't read matches any, doesn't take the place of one that names more, so a search that missed
 * something can't hide what an earlier one found. Call it inside the store's section.
 */
export function keepReport(
	store: ScrubStore,
	state: ScrubState,
	scrubId: string,
	chain: ChainRecord & { words: ChainWords },
	{ file, places, seen, now }: { file: unknown; places: number; seen: { state: string; wiki?: string }; now: number }
): ReportRef {
	const old = chain.words.report;
	const there = listIfThere(folder(store.path), (d) => readdirSync(d));
	const same = old?.state === seen.state && (old.wiki === undefined || seen.wiki === undefined || old.wiki === seen.wiki);
	const earlier = old && same && there.includes(fileName(scrubId, chain.oldId, old.id)) ? old : undefined;
	const at = new Date(now).toISOString();
	const kept = earlier && earlier.places > places ? { ...earlier, at, later: places } : undefined;
	const report = kept ?? {
		id: randomBytes(16).toString("hex"),
		at,
		places,
		...seen,
		...(earlier ? { earlier: earlier.places } : {})
	};
	store.write(withWords(state, scrubId, chain, { ...chain.words, report }), undefined, () => {
		if (!kept) writeOwn(store.path, fileName(scrubId, chain.oldId, report.id), file);
	});
	return report;
}
