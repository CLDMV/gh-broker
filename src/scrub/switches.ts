/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/switches.ts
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

/** What is kept of the owner's answers about the settings GitHub shows to no program, and how an approval says it. */

import { askText, switchPlace, SWITCHES, type Answers, type AskedRepo, type Switch } from "../core/verbs/scrub/switches.ts";
import { INVENTORY } from "./inventory.ts";
import { chainOver, pacificDay } from "./reservations.ts";
import { asRecord, type ChainRecord, type ScrubRecord, type ScrubState } from "./types.ts";
import { shown } from "./words.ts";
import { savedList } from "./words-store.ts";

/** One repo's answers, resolved at its reserve, as the chain keeps them. A name in none of them was never asked. */
export interface ChainSwitches {
	used: Record<string, { value: string; done?: { at: string; by: "agent" | "root" } }>;
	here: string[];
	unsure: string[];
	/** When the owner said "in no repo of mine". */
	unused: Record<string, string>;
	/** The names whose value holds a word of the list, noted before the list's file goes. */
	listed?: string[];
}
/** As a reservation and a grant item carry them, with what saving the owner's memory needs. */
export interface SwitchAnswers extends ChainSwitches {
	/** The names this call said "unused" of. */
	said: string[];
	/** The names among `used` and `unsure` that stand from the chain, not from this call. */
	kept?: string[];
	/** GitHub's id of the owner, when it gave one. */
	owner?: number;
}
/** Per owner id, the switches the owner said aren't in use: when, and to which version of the question. */
export type OwnerSwitches = Record<string, Record<string, { at: string; version: number }>>;
/** One repo as an approval speaks of it. */
export interface About {
	repo: string;
	ask: Switch[];
	answers: SwitchAnswers;
	/** The values said before, which these answers replace. */
	was?: ChainSwitches["used"];
	/** The names whose value holds a word of the list. */
	listed?: string[];
	/** The chain's "unused" names which the owner's memory no longer holds. */
	alone?: string[];
}

const NONE: ChainSwitches = { used: {}, here: [], unsure: [], unused: {} };
const entryOf = (s: Switch) => INVENTORY.find((entry) => entry.id === s.entry);

/** Which of them a repo has: the only place that says it. Anything not known counts as having it. */
export const switchesFor = (repo: AskedRepo): Switch[] => {
	const lacks = { organization: repo.ownerType === "User", released: repo.releases === 0 };
	return SWITCHES.filter((s) => !s.only?.some((kind) => lacks[kind]) && !(repo.private === true && entryOf(s)?.repo === "public"));
};

/** The owners' memory after these repos: "unused" is kept, and "in use" and "not sure" end it where the call said so. */
export function keptOwners(
	owners: OwnerSwitches,
	repos: ReadonlyArray<Pick<SwitchAnswers, "owner" | "said" | "used" | "unsure" | "kept">>,
	at: string
): OwnerSwitches {
	const out: OwnerSwitches = { ...owners };
	for (const { owner, said } of repos) {
		if (owner === undefined) continue;
		const kept = SWITCHES.filter((s) => said.includes(s.name)).map((s) => [s.name, { at, version: s.version }]);
		out[String(owner)] = { ...out[String(owner)], ...Object.fromEntries(kept) };
	}
	for (const { owner, used, unsure, kept = [] } of repos) {
		if (owner === undefined) continue;
		const ended = [...Object.keys(used), ...unsure].filter((name) => !kept.includes(name));
		const left = Object.entries(out[String(owner)] ?? {}).filter(([name]) => !ended.includes(name));
		out[String(owner)] = Object.fromEntries(left);
	}
	return out;
}

/** What stands for each repo of one reserve: its own answers, else what its chain holds, and what the owner said
 * before or says for another of them. Worked out here once; any doubt leaves a switch out, as never asked. */
export function resolveSwitches(
	owners: OwnerSwitches,
	repos: ReadonlyArray<{ repo: string; given: Answers; identity: AskedRepo & { ownerId?: number }; had?: ChainSwitches }>,
	now: number
): About[] {
	const at = new Date(now).toISOString();
	const own = repos.map(({ repo, given, identity, had = NONE }) => {
		const named = [...Object.keys(given.used ?? {}), ...(given.here ?? []), ...(given.unused ?? []), ...(given.unsure ?? [])];
		const open = (name: string): boolean => !named.includes(name);
		const kept = [...Object.keys(had.used), ...had.unsure].filter(open);
		return {
			repo,
			ask: switchesFor(identity),
			had,
			answers: {
				used: Object.fromEntries([
					...Object.entries(had.used).filter(([name]) => open(name)),
					...Object.entries(given.used ?? {}).map(([name, value]) => [name, { value }] as const)
				]),
				here: [...had.here.filter(open), ...(given.here ?? [])],
				unsure: [...had.unsure.filter(open), ...(given.unsure ?? [])],
				said: [...(given.unused ?? [])],
				...(kept.length > 0 ? { kept } : {}),
				...(identity.ownerId === undefined ? {} : { owner: identity.ownerId })
			}
		};
	});
	const after = keptOwners(
		owners,
		own.map((r) => r.answers),
		at
	);
	return own.map(({ repo, ask, had, answers }) => {
		const unused: Record<string, string> = {};
		const alone: string[] = [];
		for (const s of SWITCHES) {
			if (Object.hasOwn(answers.used, s.name) || answers.here.includes(s.name) || answers.unsure.includes(s.name)) continue;
			const before = after[String(answers.owner)]?.[s.name];
			const kept = had.unused[s.name];
			if (answers.said.includes(s.name)) unused[s.name] = at;
			else if (kept !== undefined) {
				unused[s.name] = kept;
				if (answers.owner !== undefined && before === undefined) alone.push(s.name);
			} else if (ask.includes(s) && before?.version === s.version) unused[s.name] = before.at;
		}
		return { repo, ask, was: had.used, alone, answers: { ...answers, unused } };
	});
}

export const keptChain = (answers: SwitchAnswers | undefined): ChainSwitches => ({
	used: { ...answers?.used },
	here: [...(answers?.here ?? [])],
	unsure: [...(answers?.unsure ?? [])],
	unused: { ...answers?.unused }
});

/** The state with what a used code said: on each repo's unfinished chain, and in the owner's memory. */
export function keepAnswers(
	state: ScrubState,
	scrubId: string,
	repos: ReadonlyArray<{ id: number; switches?: SwitchAnswers }>,
	at: string
): ScrubState {
	const told = repos.flatMap((r) => (r.switches ? [r.switches] : []));
	const scrub = state.scrubs[scrubId];
	if (told.length === 0 || !scrub) return state;
	const chains = scrub.chains.map((chain) => {
		const said = chainOver(chain) ? undefined : repos.find((r) => r.id === chain.oldId)?.switches;
		return said ? { ...chain, switches: keptChain(said) } : chain;
	});
	return {
		...state,
		switches: keptOwners(state.switches ?? {}, told, at),
		scrubs: { ...state.scrubs, [scrubId]: { ...scrub, chains } }
	};
}

const answered = ({ used, here, unsure, unused }: ChainSwitches): string[] => [...Object.keys({ ...used, ...unused }), ...here, ...unsure];
const unasked = ({ ask, answers }: About): Switch[] => ask.filter((s) => !answered(answers).includes(s.name));
/** The names an approval's block speaks of, which its list so leaves out. */
export const toldNames = ({ ask, answers }: About): string[] => [...ask.map((s) => s.name), ...answered(answers)];
const ownerOf = (repo: string): string => repo.split("/")[0] ?? "";
/** What is said of the switches nobody asked about, with where each is looked at. */
const unaskedLine = (repo: string, open: readonly Switch[]): string => {
	const links = [...new Set(open.map((s) => `https://github.com/${repo}/${s.page}`))];
	return `You weren't asked about these. If one was changed, the change is lost: ${labels(open)} — ${links.join(" ")}`;
};

/** A batch's answers can't say "in use" or "not sure" for one repo and "no" for the whole owner. */
export function switchClash(repos: readonly About[]): string | undefined {
	for (const a of repos)
		for (const b of repos) {
			if (ownerOf(a.repo).toLowerCase() !== ownerOf(b.repo).toLowerCase()) continue;
			const name = a.answers.said.find((n) => Object.hasOwn(b.answers.used, n) || b.answers.unsure.includes(n));
			if (!name) continue;
			const word = Object.hasOwn(b.answers.used, name) ? "in use" : "not sure";
			const none = `"unused" at ${a.repo} says no repo of ${ownerOf(a.repo)} uses it.`;
			if (b.answers.kept?.includes(name))
				return `${name} is saved as ${word} in ${b.repo}, and ${none} An answer for ${b.repo} settles it.`;
			return `"switches" says ${name} is ${word} in ${b.repo}, and ${none}`;
		}
	return undefined;
}

export const SWITCH_TITLE = "SETTINGS GITHUB SHOWS TO NO PROGRAM. What you said; the broker can't check it.";
const CLOSING = "If something here is wrong, don't give the code. Tell the agent.";
const label = (s: Switch): string => entryOf(s)?.label ?? s.name;
const labels = (switches: readonly Switch[]): string => switches.map(label).join(", ");

/** The approval's lines about the switches: per repo what is its own, and once for them all what holds for an owner. */
export function switchLines(repos: readonly About[]): { under: string[][]; every: string[] } {
	const every = new Map<string, Set<Switch>>();
	const under = repos.map((about) => {
		const { repo, answers } = about;
		const used: string[] = [];
		const unsure: string[] = [];
		for (const s of SWITCHES) {
			const value = answers.used[s.name]?.value;
			const since = answers.unused[s.name];
			const mark = about.listed?.includes(s.name) ? " (holds a listed name)" : "";
			if (value !== undefined) used.push(`  ${label(s)}: "${value}"${mark}`, `  ${switchPlace(s, repo)}`);
			else if (answers.unsure.includes(s.name)) unsure.push(`  ${label(s)}: ${switchPlace(s, repo)}`);
			else if (since !== undefined && !about.alone?.includes(s.name)) {
				const head = `As in a new repo, in every repo of ${ownerOf(repo)}, as you said on ${pacificDay(Date.parse(since))}`;
				every.set(head, (every.get(head) ?? new Set()).add(s));
			}
		}
		const here = SWITCHES.filter((s) => answers.here.includes(s.name) || about.alone?.includes(s.name));
		const changed = SWITCHES.flatMap((s) => {
			const old = about.was?.[s.name]?.value;
			const value = answers.used[s.name]?.value;
			if (old === undefined || value === old) return [];
			let now = "not sure";
			if (value !== undefined) now = `"${value}"`;
			else if (answers.here.includes(s.name)) now = "not here";
			else if (answers.unused[s.name] !== undefined) now = `no, in no repo of ${ownerOf(repo)}`;
			return [`${label(s)}: changed from "${old}" to ${now}`];
		});
		const open = unasked(about);
		return [
			...changed,
			...(used.length > 0 ? ["Different from a new repo here, to be put back by hand at the end:", ...used] : []),
			...(unsure.length > 0 ? ["Not sure. Look now, or this may be lost:", ...unsure] : []),
			...(here.length > 0 ? [`As in a new repo, here: ${labels(here)}`] : []),
			...(open.length > 0 ? [unaskedLine(repo, open)] : [])
		];
	});
	return { under, every: [...every].map(([head, switches]) => `${head}: ${labels([...switches])}`) };
}

export const switchBlock = (every: readonly string[], own: readonly string[] = []): string[] => [SWITCH_TITLE, ...every, ...own, CLOSING];

/** What the reserve's answer tells the agent where a switch was never asked about, or undefined. */
export function switchNote(repos: readonly About[]): string | undefined {
	const owners = new Map<string, { repos: string[]; open: Set<Switch> }>();
	for (const about of repos) {
		const open = unasked(about);
		if (open.length === 0) continue;
		const owner = owners.get(ownerOf(about.repo)) ?? { repos: [], open: new Set<Switch>() };
		owners.set(ownerOf(about.repo), { repos: [...owner.repos, about.repo], open: new Set([...owner.open, ...open]) });
	}
	if (owners.size === 0) return undefined;
	const count = new Set([...owners.values()].flatMap((o) => [...o.open])).size;
	const questions = [...owners.values()].map(({ repos: named, open }) => {
		const theirs = SWITCHES.filter((s) => open.has(s));
		return askText(named, theirs);
	});
	return [
		`The owner wasn't asked about ${count} setting${count === 1 ? "" : "s"}. The reservation stands. To add the answers, cancel it, ask, and reserve again; the slot is free when this reservation would have expired, and a short wait after that.`,
		...questions
	].join("\n\n");
}

const LISTED = "the value holds a listed name, so it isn't shown here; it stands in the approval it was given in";
const UNREAD = "the word list can't be read, so the value isn't shown here; it stands in the approval it was given in";

/** The names among `used` whose value holds a word of the chain's list, or undefined when that list can't be read. */
export function listedNames(statePath: string, scrubId: string, chain: ChainRecord, used: ChainSwitches["used"]): string[] | undefined {
	const held = chain.words;
	if (!held) return [];
	const file = savedList(statePath, scrubId, chain);
	const list = file && { id: held.id, words: file.words };
	return list && Object.keys(used).filter((name) => shown(list, used[name]?.value ?? "", "") === "");
}

/** The chain with the listed names noted, while the list's file is still there: it goes with the chain's end. */
export function noteListed(statePath: string, scrubId: string, chain: ChainRecord): ChainRecord {
	const listed = chain.switches && listedNames(statePath, scrubId, chain, chain.switches.used);
	return chain.switches && listed ? { ...chain, switches: { ...chain.switches, listed } } : chain;
}

/** Which values a text other than an approval leaves out, and what it says in their place. */
export function hiddenValues(statePath: string, scrubId: string, chain: ChainRecord): { names: string[]; why: string } {
	const used = chain.switches?.used ?? {};
	const found = listedNames(statePath, scrubId, chain, used) ?? chain.switches?.listed;
	return found ? { names: found, why: LISTED } : { names: Object.keys(used), why: UNREAD };
}

/** The new repo is there: it has the old one's name, so the links are the same. */
const newRepoThere = (chain: ChainRecord): boolean => chain.newId !== null && chain.create.confirmed !== null;

/** A line of the list. A value stands apart, so that a log can leave it out. */
export interface PutLine {
	line: string;
	value?: string;
}
export const putText = (lines: readonly PutLine[]): string[] => lines.map((l) => (l.value === undefined ? l.line : `${l.line} ${l.value}`));

/** What is to be put back by hand on the new repo, ticked or open: the one list, for every place that shows it. */
export function putBack(chain: ChainRecord, hidden: { names: string[]; why: string }): PutLine[] {
	if (!newRepoThere(chain)) return [];
	const repo = chain.oldName;
	const answers = chain.switches ?? NONE;
	const isPrivate = asRecord(chain.snapshot?.kinds.meta)?.private === true;
	const open = unasked({
		repo,
		ask: switchesFor({ private: isPrivate, ownerType: chain.ownerType, releases: chain.destructionSet?.releases }),
		answers: { ...answers, said: [] }
	});
	const used = SWITCHES.filter((s) => answers.used[s.name] !== undefined);
	const unsure = SWITCHES.filter((s) => answers.unsure.includes(s.name));
	const body: PutLine[] = [];
	if (used.length > 0) body.push({ line: "Different from a new repo here, to be put back by hand at the end:" });
	for (const s of used) {
		const { value = "", done } = answers.used[s.name] ?? {};
		const head = `  [${done ? "x" : " "}] ${label(s)} (${s.name}):`;
		const tick = done ? `, ticked on ${pacificDay(Date.parse(done.at))} by ${done.by === "root" ? "root" : "the agent"}` : "";
		if (hidden.names.includes(s.name)) body.push({ line: `${head} ${hidden.why}${tick}` });
		else body.push({ line: head, value: `"${value}"${tick}` });
		body.push({ line: `      ${switchPlace(s, repo)}` });
	}
	if (unsure.length > 0)
		body.push({ line: "Not sure, so look at these:" }, ...unsure.map((s) => ({ line: `  ${label(s)}: ${switchPlace(s, repo)}` })));
	if (open.length > 0) body.push({ line: unaskedLine(repo, open) });
	if (body.length === 0) return [];
	const head =
		used.length > 0
			? `PUT BACK BY HAND in ${repo}: ${openSwitches(chain).length} of ${used.length} still open. The broker can't check this; a tick only records that somebody said so.`
			: `SETTINGS GITHUB SHOWS TO NO PROGRAM, in ${repo}:`;
	return [{ line: head }, ...body];
}

const openSwitches = (chain: ChainRecord): string[] =>
	SWITCHES.filter((s) => chain.switches?.used[s.name] && !chain.switches.used[s.name]?.done).map((s) => s.name);

/** Ticks one off on the newest chain of the repo that has its new repo, finished or not: the state to save and what
 * to say, or why nothing was ticked. */
export function tickSwitch(
	state: ScrubState,
	a: { repo: string; name: string; by: "agent" | "root"; at: string; mine: (scrub: ScrubRecord, chain: ChainRecord) => boolean }
): { why: string } | { state: ScrubState; scrubId: string; chain: ChainRecord; said: string } {
	const theirs = Object.values(state.scrubs).flatMap((scrub) =>
		scrub.chains
			.filter((chain) => chain.oldName.toLowerCase() === a.repo.toLowerCase() && a.mine(scrub, chain))
			.map((chain) => ({ scrub, chain }))
	);
	if (theirs.length === 0) return { why: a.by === "agent" ? `No scrub of yours has a chain for ${a.repo}.` : `No chain for ${a.repo}.` };
	const began = (chain: ChainRecord): string => chain.sessions[0]?.openedAt ?? "";
	const [found] = theirs.filter(({ chain }) => newRepoThere(chain)).sort((x, y) => began(y.chain).localeCompare(began(x.chain)));
	if (!found) return { why: `${a.repo} isn't created yet, so there is nothing to tick off.` };
	const { scrub, chain } = found;
	const open = openSwitches(chain);
	const answers = chain.switches;
	const entry = answers?.used[a.name];
	if (!answers || !entry || !open.includes(a.name)) {
		const what = SWITCHES.some((s) => s.name === a.name) ? `"${a.name}" isn't open` : "That name isn't open";
		return { why: `${what} in ${chain.oldName}. ${open.length > 0 ? `Open there: ${open.join(", ")}.` : "Nothing is open there."}` };
	}
	const used = { ...answers.used, [a.name]: { ...entry, done: { at: a.at, by: a.by } } };
	const ticked = { ...chain, switches: { ...answers, used } };
	const chains = scrub.chains.map((c) => (c === chain ? ticked : c));
	const rest = open.filter((name) => name !== a.name);
	return {
		state: { ...state, scrubs: { ...state.scrubs, [scrub.scrubId]: { ...scrub, chains } } },
		scrubId: scrub.scrubId,
		chain: ticked,
		said: `Ticked ${a.name} in ${chain.oldName} (scrub ${scrub.scrubId}). ${rest.length > 0 ? `Still open: ${rest.join(", ")}.` : "Nothing is left open."}`
	};
}
