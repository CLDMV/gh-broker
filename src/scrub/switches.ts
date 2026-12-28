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

import { askText, switchPlace, switchesFor, SWITCHES, type Answers, type AskedRepo, type Switch } from "../core/verbs/scrub/switches.ts";
import { INVENTORY } from "./inventory.ts";
import { pacificDay } from "./reservations.ts";

/** One repo's answers, resolved at its reserve, as the chain keeps them. A name in none of them was never asked. */
export interface ChainSwitches {
	used: Record<string, { value: string }>;
	here: string[];
	unsure: string[];
	/** When the owner said "in no repo of mine". */
	unused: Record<string, string>;
}
/** As a reservation and a grant item carry them, with what saving the owner's memory needs. */
export interface SwitchAnswers extends ChainSwitches {
	/** The names this call said "unused" of. */
	said: string[];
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
}

/** The owners' memory after these repos: "unused" is kept, and "in use" and "not sure" end it. */
export function keptOwners(
	owners: OwnerSwitches,
	repos: ReadonlyArray<Pick<SwitchAnswers, "owner" | "said" | "used" | "unsure">>,
	at: string
): OwnerSwitches {
	const out: OwnerSwitches = { ...owners };
	for (const { owner, said } of repos) {
		if (owner === undefined) continue;
		const kept = SWITCHES.filter((s) => said.includes(s.name)).map((s) => [s.name, { at, version: s.version }]);
		out[String(owner)] = { ...out[String(owner)], ...Object.fromEntries(kept) };
	}
	for (const { owner, used, unsure } of repos) {
		if (owner === undefined) continue;
		const left = Object.entries(out[String(owner)] ?? {}).filter(([name]) => !Object.hasOwn(used, name) && !unsure.includes(name));
		out[String(owner)] = Object.fromEntries(left);
	}
	return out;
}

/** What stands for each repo of one reserve: its own answers, and what the owner said before or says for another of
 * them. Worked out here once; any doubt leaves a switch out, as never asked. */
export function resolveSwitches(
	owners: OwnerSwitches,
	repos: ReadonlyArray<{ repo: string; given: Answers; identity: AskedRepo & { ownerId?: number } }>,
	now: number
): About[] {
	const at = new Date(now).toISOString();
	const own = repos.map(({ repo, given, identity }) => ({
		repo,
		ask: switchesFor(identity),
		answers: {
			used: Object.fromEntries(Object.entries(given.used ?? {}).map(([name, value]) => [name, { value }])),
			here: [...(given.here ?? [])],
			unsure: [...(given.unsure ?? [])],
			said: [...(given.unused ?? [])],
			...(identity.ownerId === undefined ? {} : { owner: identity.ownerId })
		}
	}));
	const mine = own.map((r) => r.answers);
	const after = keptOwners(owners, mine, at);
	return own.map(({ repo, ask, answers }) => {
		const unused: Record<string, string> = {};
		for (const s of SWITCHES) {
			if (Object.hasOwn(answers.used, s.name) || answers.here.includes(s.name) || answers.unsure.includes(s.name)) continue;
			const before = after[String(answers.owner)]?.[s.name];
			if (answers.said.includes(s.name)) unused[s.name] = at;
			else if (ask.includes(s) && before?.version === s.version) unused[s.name] = before.at;
		}
		return { repo, ask, answers: { ...answers, unused } };
	});
}

export const keptChain = (answers: SwitchAnswers | undefined): ChainSwitches => ({
	used: { ...answers?.used },
	here: [...(answers?.here ?? [])],
	unsure: [...(answers?.unsure ?? [])],
	unused: { ...answers?.unused }
});

const answered = ({ used, here, unsure, unused }: ChainSwitches): string[] => [...Object.keys({ ...used, ...unused }), ...here, ...unsure];
const unasked = ({ ask, answers }: About): Switch[] => ask.filter((s) => !answered(answers).includes(s.name));
/** The names an approval's block speaks of, which its list so leaves out. */
export const toldNames = ({ ask, answers }: About): string[] => [...ask.map((s) => s.name), ...answered(answers)];
const ownerOf = (repo: string): string => repo.split("/")[0] ?? "";

/** A batch's answers can't say "in use" or "not sure" for one repo and "no" for the whole owner. */
export function switchClash(repos: readonly About[]): string | undefined {
	for (const a of repos)
		for (const b of repos) {
			if (ownerOf(a.repo).toLowerCase() !== ownerOf(b.repo).toLowerCase()) continue;
			const name = a.answers.said.find((n) => Object.hasOwn(b.answers.used, n) || b.answers.unsure.includes(n));
			if (name)
				return `"switches" says ${name} is ${Object.hasOwn(b.answers.used, name) ? "in use" : "not sure"} in ${b.repo}, and "unused" at ${a.repo} says no repo of ${ownerOf(a.repo)} uses it.`;
		}
	return undefined;
}

export const SWITCH_TITLE = "SETTINGS GITHUB SHOWS TO NO PROGRAM. What you said; the broker can't check it.";
const CLOSING = "If something here is wrong, don't give the code. Tell the agent.";
const label = (s: Switch): string => INVENTORY.find((entry) => entry.id === s.entry)?.label ?? s.name;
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
			if (value !== undefined) used.push(`  ${label(s)}: "${value}"`, `  ${switchPlace(s, repo)}`);
			else if (answers.unsure.includes(s.name)) unsure.push(`  ${label(s)}: ${switchPlace(s, repo)}`);
			else if (since !== undefined) {
				const head = `As in a new repo, in every repo of ${ownerOf(repo)}, as you said on ${pacificDay(Date.parse(since))}`;
				every.set(head, (every.get(head) ?? new Set()).add(s));
			}
		}
		const here = SWITCHES.filter((s) => answers.here.includes(s.name));
		const open = unasked(about);
		const links = [...new Set(open.map((s) => `https://github.com/${repo}/${s.page}`))];
		return [
			...(used.length > 0 ? ["Different from a new repo here, to be put back by hand at the end:", ...used] : []),
			...(unsure.length > 0 ? ["Not sure. Look now, or this may be lost:", ...unsure] : []),
			...(here.length > 0 ? [`As in a new repo, here: ${labels(here)}`] : []),
			...(open.length > 0
				? [`You weren't asked about these. If one was changed, the change is lost: ${labels(open)} — ${links.join(" ")}`]
				: [])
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
