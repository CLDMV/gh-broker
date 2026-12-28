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

/** What is kept of the owner's answers about the settings GitHub shows nobody, and how an approval says it. */

import { askText, switchPlace, switchesFor, SWITCHES, type Answers, type Switch } from "../core/verbs/scrub/switches.ts";
import { escapeText } from "../core/escape-text.ts";
import { INVENTORY } from "./inventory.ts";
import { pacificDay } from "./reservations.ts";

/** One repo's answers as a reservation and a grant item carry them. */
export interface SwitchAnswers extends Required<Answers> {
	/** The names this repo is asked about. */
	ask: string[];
	/** GitHub's id of the owner, when it gave one. */
	owner?: number;
}
/** What a chain keeps of them. */
export interface ChainSwitches {
	used: Record<string, string>;
	unsure: string[];
	unasked: string[];
}
/** Per owner id, the switches the owner said aren't in use: when, and to which version of the question. */
export type OwnerSwitches = Record<string, Record<string, { at: string; version: number }>>;

export function switchAnswers(given: Answers, repo: { private?: boolean; ownerId?: number }): SwitchAnswers {
	return {
		used: { ...given.used },
		unused: [...(given.unused ?? [])],
		unsure: [...(given.unsure ?? [])],
		ask: switchesFor(repo.private).map((s) => s.name),
		...(repo.ownerId === undefined ? {} : { owner: repo.ownerId })
	};
}

export type Spoken = { is: "used"; value: string } | { is: "unused"; at: string } | { is: "unsure" } | { is: "unasked" };

/** What stands for one switch of one repo: its own answer first, then what the owner said before. Any doubt is
 * `unasked`. */
export function spokenFor(s: Switch, owners: OwnerSwitches, answers: SwitchAnswers, now: string): Spoken {
	const value = answers.used[s.name];
	if (value !== undefined) return { is: "used", value };
	if (answers.unsure.includes(s.name)) return { is: "unsure" };
	if (answers.unused.includes(s.name)) return { is: "unused", at: now };
	const said = owners[String(answers.owner)]?.[s.name];
	return said && said.version === s.version ? { is: "unused", at: said.at } : { is: "unasked" };
}

/** The owners' answers after these repos': "not in use" is kept, and "in use" ends it. */
export function keptOwners(owners: OwnerSwitches, repos: readonly SwitchAnswers[], at: string): OwnerSwitches {
	const out: OwnerSwitches = { ...owners };
	for (const { owner, unused } of repos) {
		if (owner === undefined) continue;
		const said = Object.fromEntries(SWITCHES.filter((s) => unused.includes(s.name)).map((s) => [s.name, { at, version: s.version }]));
		out[String(owner)] = { ...out[String(owner)], ...said };
	}
	for (const { owner, used } of repos) {
		if (owner === undefined) continue;
		out[String(owner)] = Object.fromEntries(Object.entries(out[String(owner)] ?? {}).filter(([name]) => !Object.hasOwn(used, name)));
	}
	return out;
}

/** The switches of a repo that nobody answered. */
export const unaskedOf = (owners: OwnerSwitches, answers: SwitchAnswers, now: string): Switch[] =>
	SWITCHES.filter((s) => answers.ask.includes(s.name) && spokenFor(s, owners, answers, now).is === "unasked");

export const chainSwitches = (owners: OwnerSwitches, answers: SwitchAnswers, now: string): ChainSwitches => ({
	used: { ...answers.used },
	unsure: [...answers.unsure],
	unasked: unaskedOf(owners, answers, now).map((s) => s.name)
});

/** A batch's answers can't say "in use" for one repo and "not in use" for the whole owner. */
export function switchClash(repos: ReadonlyArray<{ repo: string; answers: SwitchAnswers }>): string | undefined {
	for (const a of repos)
		for (const b of repos) {
			const [owner = ""] = a.repo.split("/");
			const same = owner.toLowerCase() === (b.repo.split("/")[0] ?? "").toLowerCase();
			const name = same && a.answers.unused.find((n) => Object.hasOwn(b.answers.used, n));
			if (name) return `"switches" says ${name} is in use in ${b.repo}, and "unused" at ${a.repo} says no repo of ${owner} uses it.`;
		}
	return undefined;
}

const HEADING = "SETTINGS GITHUB SHOWS NOBODY. What you said; the broker can't check it.";
const CLOSING = "If something here is wrong, don't give the code. Tell the agent.";
const label = (s: Switch): string => INVENTORY.find((entry) => entry.id === s.entry)?.label ?? s.name;

/** The approval's lines about the switches: per repo what is its own, and once for them all the rest. */
export function switchLines(
	owners: OwnerSwitches,
	repos: ReadonlyArray<{ repo: string; answers: SwitchAnswers }>,
	now: number
): { under: string[][]; unused: string[] } {
	const at = new Date(now).toISOString();
	const after = keptOwners(
		owners,
		repos.map((r) => r.answers),
		at
	);
	const unused = new Map<string, Set<string>>();
	const under = repos.map(({ repo, answers }) => {
		const [owner = ""] = repo.split("/");
		const used: string[] = [];
		const unsure: string[] = [];
		const unasked: string[] = [];
		for (const s of SWITCHES) {
			const said = spokenFor(s, after, answers, at);
			if (said.is === "used") used.push(`  ${label(s)}: "${escapeText(said.value)}"`, `  ${switchPlace(s, repo)}`);
			else if (!answers.ask.includes(s.name)) continue;
			else if (said.is === "unused") {
				const head = `Not in use in any repo of ${owner}, as you said on ${pacificDay(Date.parse(said.at))}`;
				unused.set(head, (unused.get(head) ?? new Set()).add(label(s)));
			} else (said.is === "unsure" ? unsure : unasked).push(`  ${label(s)}: ${switchPlace(s, repo)}`);
		}
		return [
			...(used.length > 0 ? ["In use here, to be put back by hand at the end:", ...used] : []),
			...(unsure.length > 0 ? ["Not sure. Look now, or this may be lost:", ...unsure] : []),
			...(unasked.length > 0 ? ["You weren't asked about these. If one is in use, it is lost:", ...unasked] : [])
		];
	});
	return { under, unused: [...unused].map(([head, labels]) => `${head}: ${[...labels].join(", ")}`) };
}

/** One repo's block, and a batch's: the heading and the closing line stand once. */
export const switchBlock = (lines: ReturnType<typeof switchLines>): string[] => [
	HEADING,
	...lines.unused,
	...(lines.under[0] ?? []),
	CLOSING
];
export const switchCommon = (lines: ReturnType<typeof switchLines>): string[] => [HEADING, ...lines.unused, CLOSING];

/** What the reserve's answer tells the agent where a switch was never asked about, or undefined. */
export function switchNote(
	owners: OwnerSwitches,
	repos: ReadonlyArray<{ repo: string; answers: SwitchAnswers }>,
	now: number
): string | undefined {
	const at = new Date(now).toISOString();
	const after = keptOwners(
		owners,
		repos.map((r) => r.answers),
		at
	);
	const open = repos.flatMap(({ repo, answers }) => {
		const switches = unaskedOf(after, answers, at);
		return switches.length > 0 ? [{ repo, switches }] : [];
	});
	if (open.length === 0) return undefined;
	const count = new Set(open.flatMap((o) => o.switches)).size;
	return [
		`The owner wasn't asked about ${count} setting${count === 1 ? "" : "s"}. The reservation stands. To add the answers, cancel it, ask, and reserve again; the slot is free when this reservation would have expired, and a short wait after that.`,
		...open.map((o) => askText(o.repo, o.switches))
	].join("\n\n");
}
