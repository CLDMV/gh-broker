/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/switches.ts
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
 * The settings GitHub shows to no program (#385): one table, from which the question in the chat, the argument and the
 * approval come. An agent asks the owner and passes what the owner said.
 */

import { escapeText } from "../../escape-text.ts";
import { listOf, mapOf, objectOf, optional, text, type Arg } from "./arguments.ts";

export interface Switch {
	name: string;
	/** Its entry in the inventory, which has the label. */
	entry: string;
	/** A plain question, with GitHub's own words in quotes. "Yes" means: not as a new repo has it. */
	question: string;
	/** Below the repo's address. */
	page: "settings" | "releases";
	/** Where on that page. */
	where: string;
	/** Which repos have it, where not all do: asked unless the repo is known to be another. */
	only?: ReadonlyArray<"public" | "organization" | "released">;
	/** Goes up when the question or a new repo's value changes, and the owner is asked again. */
	version: number;
}

const one = (name: string, entry: string, where: string, question: string, more: Partial<Switch> = {}): Switch => ({
	name,
	entry,
	where,
	question,
	page: "settings",
	version: 1,
	...more
});

// prettier-ignore
export const SWITCHES: readonly Switch[] = [
	one("closing", "repo.closing-issues", "General, Issues",
		'Is "Auto-close issues with merged linked pull requests" switched off? A new repo has it on.'),
	one("wiki", "repo.wiki-editing", "Features",
		'Can everybody edit the wiki ("Restrict editing to collaborators only" is off)? In a new repo only collaborators can (no wiki: no).'),
	one("lfs", "repo.lfs-downloads", "Archives",
		'Is "Include Git LFS objects in archives" on? A new repo has it off.'),
	one("pushes", "repo.push-limit", "General, Pushes",
		'Under "Pushes", is there a limit on how many branches and tags one push may change? A new repo has none.'),
	one("archive", "repo.archive-program", "Features",
		'Is "Preserve this repository" switched off? A new public repo has it on.', { only: ["public"] }),
	one("prebuilds", "repo.prebuilds", "menu: Codespaces",
		'Under "Codespaces", is a prebuild set up? A new repo has none.'),
	one("reviews", "repo.pull-approvers", "menu: Moderation options, Code review limits",
		'Is "Limit to users explicitly granted read or higher access" on (under "Code review limits")? A new repo has it off (not there: no).'),
	one("reports", "repo.reported-content", "menu: Moderation options, Reported content",
		'Is "Reported content" set to anything other than "Prior contributors and collaborators"? A new repo has that one.',
		{ only: ["public", "organization"] }),
	one("dependabot", "repo.dependabot-rules", "menu: Advanced Security, Dependabot rules",
		'Under "Dependabot rules", does the repo have a rule of its own? A new repo has none.'),
	one("submission", "repo.dependency-submission", "menu: Advanced Security, Dependency graph",
		'Is "Automatic dependency submission" on? A new repo has it off.'),
	one("marketplace", "releases.marketplace", "the pencil beside the release",
		'Is an action of this repo on the Marketplace (a release with "Publish this action to the GitHub Marketplace" ticked)? A new repo has nothing there.',
		{ page: "releases", only: ["released"] })
];

/** What the owner said: the value in the owner's words for one in use, and the names of the others. `here` is "not in
 * this repo", `unused` "in no repo of this owner". */
export interface Answers {
	used?: Record<string, string>;
	here?: string[];
	unused?: string[];
	unsure?: string[];
}

export const answersArg = (description?: string): Arg<Answers> => {
	const names = optional(listOf(text(undefined, { empty: true }), undefined, { empty: true }));
	const form = objectOf({ used: optional(mapOf(text(undefined, { empty: true }))), here: names, unused: names, unsure: names });
	return {
		...form,
		schema: { ...form.schema, ...(description === undefined ? {} : { description }) },
		expected: 'an object with "used" (name and value), "here", "unused" and "unsure" (names), each of them optional',
		is: (v): v is Answers => form.is(v)
	};
};

/** What of a repo decides which switches it has. Anything not known counts as having it. */
export interface AskedRepo {
	private?: boolean;
	ownerType?: "User" | "Organization";
	releases?: number | null;
}

export const switchesFor = (repo: AskedRepo): Switch[] => {
	const lacks = { public: repo.private === true, organization: repo.ownerType === "User", released: repo.releases === 0 };
	return SWITCHES.filter((s) => !s.only?.some((kind) => lacks[kind]));
};

export const entriesOf = (names: readonly string[]): string[] => SWITCHES.filter((s) => names.includes(s.name)).map((s) => s.entry);

export const switchPlace = (s: Switch, repo: string): string => `https://github.com/${repo}/${s.page} (${s.where})`;

/** The question for the owner, ready to be passed on: once for the repos of one owner. */
export function askText(repos: readonly string[], switches: readonly Switch[]): string {
	const [first = ""] = repos;
	const [owner = ""] = first.split("/");
	const alone = repos.length === 1;
	return [
		`Are any of these in use in ${new Intl.ListFormat("en-US").format(repos)}, or in another repo of ${owner}? GitHub shows them to no program, and the new repo won't have them. Nothing is changed by answering. "In use" means anything other than what a new repo has. For each, say no (in no repo of ${owner}), not here (not in ${alone ? "this repo" : "these repos"}; you don't know about the others), not sure, or yes with the value in your words${alone ? "" : " and the repo"}.`,
		...switches.map((s) => `- ${s.name}: ${s.question} ${switchPlace(s, alone ? first : "<repo>")}`)
	].join("\n");
}

const LONGEST = 200;

/** What is wrong with one repo's answers. A refusal names the switch, never a value or a name it doesn't know. */
export function switchFault({ used = {}, here = [], unused = [], unsure = [] }: Answers): string | undefined {
	const names = [...Object.keys(used), ...here, ...unused, ...unsure];
	const known = SWITCHES.map((s) => s.name);
	if (names.some((name) => !known.includes(name))) return `"switches" takes these names only: ${known.join(", ")}.`;
	const twice = names.find((name, i) => names.indexOf(name) !== i);
	if (twice !== undefined) return `"switches" names ${twice} twice.`;
	for (const [name, value] of Object.entries(used)) {
		if (value.trim() === "") return `The value for ${name} is empty.`;
		if (value.length > LONGEST) return `The value for ${name} is longer than ${LONGEST} characters.`;
		if (escapeText(value) !== value) return `The value for ${name} has a line break, a control character or an invisible character.`;
	}
	return undefined;
}
