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
	/** Asked unless the repo is known to be private. */
	publicOnly?: true;
	/** Goes up when the question or a new repo's value changes, and the owner is asked again. */
	version: number;
}

const one = (name: string, entry: string, question: string, where: string, more: Partial<Switch> = {}): Switch => ({
	name,
	entry,
	question,
	where,
	page: "settings",
	version: 1,
	...more
});

export const SWITCHES: readonly Switch[] = [
	one(
		"closing",
		"repo.closing-issues",
		'Is "Auto-close issues with merged linked pull requests" switched off? A new repo has it on.',
		"General, Issues"
	),
	one(
		"wiki",
		"repo.wiki-editing",
		'Can everybody edit the wiki ("Restrict editing to collaborators only" is off)? In a new repo only collaborators can.',
		"Features"
	),
	one("lfs", "repo.lfs-downloads", 'Is "Include Git LFS objects in archives" on? A new repo has it off.', "Archives"),
	one(
		"pushes",
		"repo.push-limit",
		'Under "Pushes", is there a limit on how many branches and tags one push may change? A new repo has none.',
		"General, Pushes"
	),
	one("archive", "repo.archive-program", 'Is "Preserve this repository" switched off? A new public repo has it on.', "Features", {
		publicOnly: true
	}),
	one("prebuilds", "repo.prebuilds", 'Under "Codespaces", is a prebuild set up? A new repo has none.', "menu: Codespaces"),
	one(
		"reviews",
		"repo.pull-approvers",
		'Under "Code review limits", may only chosen people approve pull requests? In a new repo everybody may.',
		"menu: Moderation options, Code review limits"
	),
	one(
		"reports",
		"repo.reported-content",
		'Is "Reported content" set to anything other than "Prior contributors and collaborators"? A new repo has that one.',
		"menu: Moderation options, Reported content",
		{ publicOnly: true }
	),
	one(
		"dependabot",
		"repo.dependabot-rules",
		'Under "Dependabot rules", does the repo have a rule of its own? A new repo has none.',
		"menu: Advanced Security, Dependabot rules"
	),
	one(
		"submission",
		"repo.dependency-submission",
		'Is "Automatic dependency submission" on? A new repo has it off.',
		"menu: Advanced Security, Dependency graph"
	),
	one(
		"marketplace",
		"releases.marketplace",
		'Is an action of this repo on the Marketplace (a release with "Publish this action to the GitHub Marketplace" ticked)? A new repo has nothing there.',
		"the pencil beside the release",
		{ page: "releases" }
	)
];

/** What the owner said: the value in the owner's words for one in use, and the names of the others. */
export interface Answers {
	used?: Record<string, string>;
	unused?: string[];
	unsure?: string[];
}

/** The switches a repo is asked about. */
export const switchesFor = (isPrivate: boolean | undefined): Switch[] => SWITCHES.filter((s) => !(s.publicOnly && isPrivate === true));

export const switchPlace = (s: Switch, repo: string): string => `https://github.com/${repo}/${s.page} (${s.where})`;

/** The question for the owner, ready to be passed on. */
export function askText(repo: string, switches: readonly Switch[]): string {
	const [owner = ""] = repo.split("/");
	return [
		`Are any of these in use in ${repo}, or in another repo of ${owner}? GitHub shows them to no program, and the new repo won't have them. Nothing is changed by answering. "In use" means anything other than what a new repo has. For each, say no, not sure, or yes with the value in your words.`,
		...switches.map((s) => `- ${s.name}: ${s.question} ${switchPlace(s, repo)}`)
	].join("\n");
}

const LONGEST = 200;

/** What is wrong with one repo's answers. A refusal names the switch, never a value or a name it doesn't know. */
export function switchFault({ used = {}, unused = [], unsure = [] }: Answers): string | undefined {
	const names = [...Object.keys(used), ...unused, ...unsure];
	const known = SWITCHES.map((s) => s.name);
	if (names.some((name) => !known.includes(name))) return `"switches" takes these names only: ${known.join(", ")}.`;
	const twice = names.find((name, i) => names.indexOf(name) !== i);
	if (twice !== undefined) return `"switches" names ${twice} twice.`;
	for (const [name, value] of Object.entries(used)) {
		if (value.trim() === "") return `The value for ${name} is empty.`;
		if (value.length > LONGEST) return `The value for ${name} is longer than ${LONGEST} characters.`;
		if (escapeText(value) !== value) return `The value for ${name} has a line break or a control character.`;
	}
	return undefined;
}
