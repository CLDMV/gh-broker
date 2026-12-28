/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/inventory.ts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Everything a scrub brings back, loses or leaves to be done by hand (#385): one entry per thing, with the row of the
 * design's table it comes from. `docs/scrub.md` shows the same table. Reads nothing and calls no GitHub.
 */

import type { DestructionIdentities, DestructionSet } from "../core/verbs/scrub/destruction.ts";

/** What the entries look at. A source that wasn't read is absent, which never means "none". */
export interface Sources {
	set?: DestructionSet;
	private?: boolean;
	/** The saved settings' names, from `savedNames`. Absent before the first snapshot. */
	saved?: Record<string, string[]>;
	/** How many issues wait in the holding repo. */
	issues?: number;
}

/** Names, or a count. `[]` and 0: there is none. `undefined`: not looked, or not known. */
type Found = string[] | number | undefined;

interface Base {
	/** Group and thing, unique. */
	id: string;
	row: number;
	/** Singular where `find` gives names. */
	label: string;
	/** Below the repo's address. */
	page?: string;
	/** public, private: GitHub has it only there. plan: in a private repo only on some plans. */
	repo?: "public" | "private" | "plan";
	find?: (s: Sources) => Found;
}

/** `back`: this version puts it back. `later`: GitHub could, this version doesn't yet. `look`: this version doesn't
 * read it. */
export type Entry = Base & ({ result: "first" | "lost" | "hand" | "unknown" | "later"; reason: string } | { result: "back" | "look" });

export type Section = "first" | "lost" | "byHand" | "later" | "unknown" | "back" | "none";
export interface Line {
	entry: Entry;
	found: Found;
}

type More = Pick<Base, "page" | "repo" | "find">;
const reasoned =
	(result: "first" | "lost" | "hand" | "unknown" | "later") =>
	(id: string, row: number, label: string, reason: string, more?: More): Entry => ({ id, row, label, result, reason, ...more });
const plain =
	(result: "back" | "look") =>
	(id: string, row: number, label: string, more?: More): Entry => ({ id, row, label, result, ...more });
const first = reasoned("first");
const lost = reasoned("lost");
const hand = reasoned("hand");
const unknown = reasoned("unknown");
const later = reasoned("later");
const back = plain("back");
const look = plain("look");

type Counted = "stars" | "watchers" | "actionsArtifacts" | "deployKeys" | "pullRequests" | "releases" | "releaseAssets";
const count =
	(key: Counted) =>
	({ set }: Sources): Found =>
		set?.[key] ?? undefined;
/** A fork the token can't see is a fork. */
const forks = ({ set }: Sources): Found => (typeof set?.forks === "number" ? set.forks + (set.hidden?.forks ?? 0) : undefined);
const discussions = ({ set }: Sources): Found => (set?.hidden?.discussions ? undefined : (set?.discussions ?? undefined));
/** Off is none. On says nothing about a site. */
const pages = ({ set }: Sources): Found => (set?.pages === false && !set.unread?.pages ? 0 : undefined);
const packages = ({ set }: Sources): Found => (set?.linked?.packages.length === 0 && !set.linked.gaps ? 0 : undefined);
const secrets =
	(scope: keyof NonNullable<DestructionIdentities["secrets"]>) =>
	({ set }: Sources): Found =>
		set?.identities?.secrets?.[scope];
/** An empty list can mean no right to see the drafts. */
const advisories = ({ set }: Sources): Found =>
	set?.identities?.securityAdvisories?.length ? set.identities.securityAdvisories : undefined;
const immutable = ({ set }: Sources): Found => set?.stops?.immutable;
const saved =
	(kind: string) =>
	({ saved: names }: Sources): Found =>
		names?.[kind];
const noEnvironments = ({ saved: names }: Sources): Found => (names?.environments?.length === 0 ? 0 : undefined);
const environmentSecrets = (s: Sources): Found => noEnvironments(s) ?? secrets("environment")(s);
/** A repo with it is refused. */
const refused = (): Found => 0;

const SWITCH = "A switch on the website only, no call reads or sets it.";
const NOT_COPIED = "The delete takes them, and this version doesn't save them.";
const VALUE = "GitHub never gives its value out.";
const REWRITTEN = "An issue that has to be written again loses it, and this version doesn't set it there yet.";
const UNSAVED =
	"An issue that has to be written again loses it, and this version doesn't save it. Note it down before the delete; it can be set again afterwards.";
const lacks = (right: string): string => `Adding the new repo needs the right to ${right}, which the scrub token lacks.`;
const ADMINISTER = lacks("administer the organization");
const NOT_CHECKED = "The agent sets each again with a call of its own, and nothing checks that it did. Look afterwards.";
const SWITCHED_OFF = "Scrub switches them off for the move, and this version doesn't switch them on again yet.";
const SECURITY = { page: "settings/security_analysis" };

// One or two lines an entry, which prettier would break into eight.
// prettier-ignore
export const INVENTORY: readonly Entry[] = [
	back("repo.name", 1, "Name and owner"),
	back("repo.settings", 2, "Description, homepage, template switch and sign-off switch"),
	hand("repo.visibility", 3, "Visibility", "The new repo is private. If the old one was public or internal, change it after looking at the result.",
		{ page: "settings" }),
	look("repo.topics", 4, "Topics"),
	back("repo.features", 5, "Which features are on"),
	look("repo.pulls-policy", 6, "Who may open pull requests and issues"),
	look("repo.pulls-switch", 6, "Whether pull requests are on"),
	look("repo.forking", 6, "Whether forking is allowed"),
	look("repo.sponsor", 6, "Sponsor button"),
	back("repo.merge", 7, "Merge settings and default merge messages", { repo: "plan" }),
	back("repo.default-branch", 8, "Default branch"),
	back("repo.custom-properties", 9, "Custom property", { find: saved("custom_properties") }),
	look("repo.autolinks", 10, "Automatic link"),
	look("repo.interactions", 11, "Interaction limit", { repo: "public" }),
	look("repo.pull-cap", 12, "Limit on open pull requests", { repo: "public" }),
	hand("repo.social-preview", 13, "Social preview picture", "It can only be uploaded on the website.", { page: "settings" }),
	unknown("repo.closing-issues", 14, "Closing issues when a pull request merges", SWITCH, { page: "settings" }),
	unknown("repo.wiki-editing", 14, "Wiki editing for collaborators only", SWITCH, { page: "settings" }),
	unknown("repo.lfs-downloads", 14, "LFS files in downloads", SWITCH, { page: "settings" }),
	unknown("repo.push-limit", 14, "Limit on refs per push", "A field on the website only, no call reads or sets it.", { page: "settings" }),
	unknown("repo.prebuilds", 14, "Codespaces prebuilds", "Set up on the website only, no call reads or sets them."),
	unknown("repo.pull-approvers", 14, "Who may approve pull requests", SWITCH),
	unknown("repo.reported-content", 14, "Reported content", SWITCH),
	unknown("repo.archive-program", 14, "Archive Program", SWITCH),
	unknown("repo.dependabot-rules", 14, "The repo's own Dependabot rules", "Made on the website only, no call reads or sets them."),
	unknown("repo.dependency-submission", 14, "Automatic dependency submission", SWITCH),
	lost("repo.created", 15, "Creation date", "GitHub sets it on the day the new repo is made."),
	lost("repo.internal-id", 15, "Internal id", "GitHub gives every new repo a new one."),
	lost("repo.origin", 16, "Link to the repo it was forked or generated from",
		"GitHub sets it only when a repo is made from that one, and that would bring its content along."),
	lost("repo.redirects", 17, "Redirects from earlier names", "They belong to the deleted repo, and GitHub has no call to read or make one."),
	lost("repo.stars", 18, "Stars", "Only the person who gave a star can give it again.", { find: count("stars") }),
	lost("repo.watchers", 19, "Watchers", "Everybody can only subscribe themselves.", { find: count("watchers") }),
	lost("issues.followers", 19, "Who follows which issue", "Everybody can only follow an issue themselves."),
	lost("repo.public-forks", 20, "Public forks", "They belong to other people and can't be tied to the new repo. They stay and keep the old content.",
		{ repo: "public", find: forks }),
	first("repo.private-fork", 20, "Private fork", "GitHub deletes it together with a private repo. Ask its owner to push open work elsewhere.",
		{ repo: "private" }),
	lost("repo.traffic", 21, "Traffic statistics", "GitHub counts visits itself and takes no old numbers."),
	hand("code.refs", 22, "Branches, tags and commits",
		"The agent pushes the cleaned code, and nothing checks that every branch and tag is there. Look afterwards."),
	lost("code.commit-ids", 22, "Commit ids and signatures", "The cleaned commits are new ones, and an old signature doesn't fit them."),
	first("code.old-clones", 22, "Old clones",
		"One push from one brings the removed thing back. Ask everybody to push open work now and to delete the clone afterwards."),
	lost("code.unreachable-commits", 22, "Commits no branch, tag or pull request points to", "Git can't fetch them."),
	first("code.lfs", 23, "LFS files", "GitHub deletes them with the repo, and this version doesn't copy them. Fetch all of them first."),
	lost("code.immutable-tags", 24, "Tags of immutable releases", "GitHub never lets such a tag be used again under this repo name.",
		{ find: immutable }),
	first("code.commit-comments", 25, "Comments on commits", `${NOT_COPIED} Copy those that matter.`),
	lost("code.commit-comment-history", 25, "Edit history of comments on commits", "It can contain the removed thing, and this version doesn't save it."),
	lost("code.commit-comment-reactions", 25, "Reactions on comments on commits", "Everybody can only react themselves."),
	lost("code.checks", 26, "Checks on commits", "They belong to the old commits, and only the App that wrote a check can write it again."),
	lost("code.statuses", 26, "Statuses on commits", "They belong to the old commits. The workflows write new ones."),
	lost("code.deployments", 27, "Deployment history", "A new entry would claim a deployment today that didn't happen."),
	lost("code.attestations", 28, "Signed build attestations", "This version doesn't save them, and they name the old commits."),
	back("issues.all", 29, "Issues", { find: ({ issues }) => issues }),
	back("issues.numbers", 30, "Issue numbers"),
	back("issues.labels", 31, "Label", { find: saved("labels") }),
	back("issues.milestones", 31, "Milestone", { find: saved("milestones") }),
	back("issues.marks", 32, "Labels and milestone of a moved issue"),
	hand("issues.marks-rewritten", 32, "Labels, milestone and closed state of an issue that is written again", NOT_CHECKED),
	later("issues.assignees", 33, "Assignees of a rebuilt issue", REWRITTEN),
	later("issues.type", 34, "Type of an issue", UNSAVED),
	later("issues.parent", 34, "Parent of an issue that is written again", UNSAVED),
	later("issues.sub-order", 35, "Order of sub-issues", "A move may change it, and this version doesn't save it yet."),
	later("issues.blocked-by", 36, "\"Blocked by\" of an issue that is written again", REWRITTEN),
	later("issues.relates-to", 36, "\"Relates to\"", "A move may drop the link, and this version doesn't save it yet."),
	later("issues.fields", 37, "Issue fields of an issue that is written again", REWRITTEN),
	back("issues.locks", 38, "Locked issues"),
	hand("issues.pins", 38, "Pinned issues",
		"The agent sets each pin again with a call of its own, and nothing checks that it did. Look afterwards."),
	later("issues.pinned-comment", 38, "Pinned comment", REWRITTEN),
	later("issues.board-place", 39, "Place of an issue on a board", REWRITTEN),
	later("issues.board-link", 39, "Board linked to the repo", "The board stays, but this version doesn't link it to the new repo yet."),
	back("issues.reactions", 40, "Reactions on moved issues"),
	lost("issues.rewritten-history", 40, "Author, dates, reactions, edit history and timeline of an issue that is written again",
		"The new issue is in your name and dated today. The old author and date stand there only as text, if they were written into it."),
	hand("issues.history", 40, "Edit history of moved issues", "A move keeps it. An older text with the removed thing can still show there."),
	unknown("issues.timeline", 40, "Timeline of moved issues", "GitHub doesn't document whether a move keeps it."),
	first("issues.attachments", 41, "Pictures and files in texts",
		"This version doesn't save them, and GitHub doesn't document what a delete does to them. They can show the removed thing. Save those that matter."),
	back("pulls.numbers", 42, "Numbers of pull requests", { find: count("pullRequests") }),
	first("pulls.texts", 42, "Texts, comments and reviews of pull requests",
		"The delete takes them. This version puts only a short notice on each number, in a closed issue. Copy those that matter.",
		{ find: count("pullRequests") }),
	lost("pulls.history", 42, "Edit history of pull requests", "It can contain the removed thing, and this version doesn't save it.",
		{ find: count("pullRequests") }),
	lost("pulls.reactions", 42, "Reactions on pull requests", "Everybody can only react themselves.", { find: count("pullRequests") }),
	lost("pulls.timeline", 42, "Timeline of pull requests", "GitHub writes it and takes no old entries.", { find: count("pullRequests") }),
	first("discussions.all", 43, "Discussions", `${NOT_COPIED} Copy those that matter.`, { find: discussions }),
	lost("discussions.history", 43, "Edit history of discussions", "It can contain the removed thing, and this version doesn't save it.",
		{ find: discussions }),
	lost("discussions.reactions", 43, "Reactions in discussions", "Everybody can only react themselves.", { find: discussions }),
	hand("discussions.categories", 44, "Own discussion categories", "No call creates a category.", { find: discussions }),
	hand("discussions.pins", 44, "Pinned discussions", "No call pins a discussion.", { find: discussions }),
	lost("discussions.polls", 45, "Polls", "No call creates a poll.", { find: discussions }),
	lost("discussions.votes", 45, "Votes", "Everybody can only vote themselves.", { find: discussions }),
	first("wiki.pages", 46, "Wiki",
		"The delete takes it, and this version doesn't copy it. A wiki that is switched off keeps its pages: switch it on to look, and clone it if it has any."),
	first("releases.notes", 47, "Notes of releases", `${NOT_COPIED} Copy those that matter.`, { find: count("releases") }),
	first("releases.files", 48, "Files attached to releases", `${NOT_COPIED} Download those that matter.`, { find: count("releaseAssets") }),
	lost("releases.dates", 49, "Release dates", "GitHub sets the date when a release is made.", { find: count("releases") }),
	lost("releases.authors", 49, "Release authors", "GitHub names the account that makes the release.", { find: count("releases") }),
	lost("releases.downloads", 49, "Download counts", "GitHub counts them itself and starts again at 0.", { find: count("releaseAssets") }),
	lost("releases.reactions", 49, "Reactions on releases", "Everybody can only react themselves.", { find: count("releases") }),
	hand("releases.marketplace", 50, "Listing on the Marketplace", "It can only be ticked on the website, on a new release.", { find: count("releases") }),
	hand("packages.linked", 51, "Packages", "What the delete does to each is in the approval of the delete.", { find: packages }),
	back("people.collaborators", 52, "Collaborator", { find: saved("collaborators") }),
	back("people.teams", 53, "Team", { find: saved("teams") }),
	look("people.invitations", 54, "Open invitation"),
	hand("people.email-invitations", 55, "Invitation sent to an e-mail address", "GitHub's call takes only an account name, not an address.",
		{ page: "settings/access" }),
	later("people.deploy-keys", 56, "Deploy key",
		"This version saves only how many there are: deploy keys are not restored yet. Add them again by hand.",
		{ page: "settings/keys", find: count("deployKeys") }),
	back("people.webhooks", 57, "Webhook", { find: saved("webhooks") }),
	hand("people.webhook-unaddressed", 57, "Webhook without a usable address", "This version can't create it again.",
		{ page: "settings/hooks", find: saved("webhooks.unaddressed") }),
	hand("people.webhook-secrets", 58, "Secret of a webhook",
		"GitHub shows only `********`. The webhook stays switched off until it is entered and you switch it on.",
		{ page: "settings/hooks", find: saved("webhooks.secret") }),
	lost("people.deliveries", 59, "Record of webhook deliveries", "GitHub writes it and takes no old entries."),
	hand("people.apps", 60, "An App limited to chosen repos", "GitHub doesn't say whether this repo is one of them."),
	hand("people.tokens", 61, "Other people's tokens limited to this repo", "Only their owners can see and change them."),
	hand("secrets.actions", 62, "Secret of the repo", VALUE, { page: "settings/secrets/actions", find: secrets("repo") }),
	hand("secrets.environment", 62, "Secret of an environment", VALUE, { page: "settings/environments", find: environmentSecrets }),
	hand("secrets.dependabot", 62, "Dependabot secret", VALUE, { page: "settings/secrets/dependabot", find: secrets("dependabot") }),
	hand("secrets.codespaces", 62, "Codespaces secret", VALUE, { page: "settings/secrets/codespaces", find: secrets("codespaces") }),
	hand("secrets.agents", 62, "Secret for agents", VALUE),
	back("secrets.variables", 63, "Variable of the repo", { find: saved("variables") }),
	back("secrets.environment-variables", 63, "Variables of environments"),
	look("secrets.agent-variables", 64, "Variable for agents"),
	back("secrets.org", 65, "Organization secrets and variables for Actions and Dependabot shared with the repo"),
	hand("secrets.org-codespaces", 66, "An organization secret for Codespaces",
		"Sharing it again needs the right to change the organization's Codespaces secrets, which the scrub token lacks."),
	hand("secrets.org-agents", 66, "An organization secret or variable for agents",
		"Sharing it again needs the right to change the organization's agent secrets and variables, which the scrub token lacks."),
	back("rules.environments", 67, "Environment", { repo: "plan", find: saved("environments") }),
	hand("rules.environment-unset", 67, "Part of an environment's protection", "GitHub or this version can't set it back.",
		{ page: "settings/environments", repo: "plan", find: saved("environments.unset") }),
	later("rules.environment-apps", 68, "App's rule on an environment", "This version reads the rule but doesn't add it yet.",
		{ page: "settings/environments", find: saved("environments.apps") }),
	hand("rules.admin-bypass", 69, "\"Administrators may bypass\" off", "GitHub shows this switch but has no call to set it.",
		{ page: "settings/environments", find: saved("environments.bypass") }),
	look("rules.environment-pins", 70, "Pinned environments", { find: noEnvironments }),
	look("rules.rulesets", 71, "Ruleset", { repo: "plan" }),
	look("rules.branch-protection", 72, "Branch protection", { repo: "plan" }),
	hand("rules.org-rulesets", 73, "An organization ruleset that names this repo", ADMINISTER),
	lost("rules.bypass-record", 74, "Record of who bypassed a rule", "GitHub writes it and takes no old entries."),
	back("actions.permissions", 75, "Actions on or off, and allowed actions"),
	look("actions.token", 76, "Rights of the workflow token"),
	look("actions.access", 76, "Access from other repos", { repo: "private" }),
	look("actions.fork-workflows", 76, "Workflows from forks in a private repo", { repo: "private" }),
	look("actions.log-retention", 76, "How long logs are kept"),
	look("actions.fork-approval", 76, "Approval for forks", { repo: "public" }),
	look("actions.policies", 77, "Actions policy", { repo: "plan" }),
	look("actions.oidc", 78, "Name format in cloud sign-in tokens"),
	look("actions.cache-limits", 79, "Cache limits"),
	look("actions.disabled-workflows", 80, "Workflow that was switched off"),
	hand("actions.org-list", 81, "The organization's list for Actions", ADMINISTER),
	hand("actions.runner-group", 81, "A runner group", lacks("change the organization's runners")),
	hand("actions.immutable-list", 81, "The organization's list for immutable releases", ADMINISTER),
	hand("actions.copilot-list", 81, "The organization's list for the Copilot agent", lacks("change the organization's Copilot agent settings")),
	hand("actions.runners", 82, "A runner of the repo", "The machine itself has to sign in again with a new token.",
		{ page: "settings/actions/runners" }),
	lost("actions.runs", 83, "Workflow runs", "No call writes an old run into a repo."),
	lost("actions.logs", 83, "Logs", "They are deleted with the runs, and they can contain the removed thing."),
	first("actions.artifacts", 83, "Artifacts", "This version doesn't save them, and they can contain the removed thing. Download those that matter.",
		{ find: count("actionsArtifacts") }),
	lost("actions.caches", 83, "Caches", "They belong to the old runs. The next runs fill them again."),
	later("security.dependabot-alerts", 84, "Dependabot alerts", SWITCHED_OFF, SECURITY),
	later("security.dependabot-updates", 84, "Dependabot security updates", SWITCHED_OFF, SECURITY),
	later("security.scanning", 85, "Secret scanning, push protection, Advanced Security and Code Security",
		"This version sets it while the new repo is still private, where GitHub offers it only with a paid product. Check it once the repo is public.",
		{ ...SECURITY, repo: "plan" }),
	look("security.patterns", 86, "Own search pattern"),
	look("security.code-scanning", 87, "Code scanning setup", { repo: "plan" }),
	look("security.ai-scan", 87, "AI scan", { repo: "plan" }),
	look("security.code-quality", 87, "Code quality setup", { repo: "plan" }),
	look("security.private-reports", 88, "Private vulnerability reports", { repo: "public" }),
	look("security.immutable-releases", 88, "Immutable releases"),
	look("security.dependabot-runner", 89, "Dependabot runner choice"),
	look("security.copilot-review", 89, "Copilot review settings"),
	hand("security.copilot-agent", 90, "Copilot coding agent settings", "GitHub shows them but has no call to set them."),
	hand("security.org-configuration", 91, "The organization's security configuration",
		"Attaching it needs the right to administer the organization, which the scrub token lacks.", { page: "settings/security_analysis" }),
	lost("security.alerts", 92, "Security alerts", "They point to the old code. Scans write new ones for the new code."),
	first("security.dismissed-alerts", 93, "Dismissed alerts",
		"A later scan makes new alerts, and GitHub doesn't say which old one each matches. Note down alert, reason and comment."),
	first("security.advisories", 94, "Security advisory", "The delete takes its text, and this version doesn't save it. Copy it.",
		{ repo: "public", find: advisories }),
	first("security.advisory-comments", 94, "Internal comments of an advisory",
		"GitHub doesn't show them to a token that may only read, so scrub can't tell whether there are any. Copy them first.",
		{ repo: "public", find: advisories }),
	first("security.advisory-fork", 94, "Private fork of an advisory",
		"This version doesn't save it, and GitHub doesn't document what a delete does to it. Copy unfinished work first.",
		{ repo: "public", find: advisories }),
	later("pages.site", 95, "Pages", "This version doesn't switch Pages on yet. Do it once the repo is public.",
		{ page: "settings/pages", repo: "plan", find: pages }),
	first("pages.domain", 95, "The Pages domain", "While the site is off, somebody else may be able to claim it. Verify it or take out its DNS entry.",
		{ page: "settings/pages", repo: "plan", find: pages }),
	back("repo.archived", 96, "Archived mark", { find: refused }),
	back("code.sha256", 97, "SHA-256 format", { find: refused }),
	later("issues.close-reason", 98, "Close reason", REWRITTEN),
	later("issues.status", 98, "Status of an issue", "A move may drop it, and this version doesn't save it yet."),
	later("issues.hidden-comment", 98, "Hidden comment", REWRITTEN),
	unknown("issues.artifacts", 99, "An artifact attached to an issue",
		"GitHub doesn't document whether a move keeps it. It can contain the removed thing."),
	hand("issues.linked-branch", 100, "A branch linked to an issue", "GitHub's call makes a new branch and can't link one that exists."),
	hand("issues.linked-pull", 100, "A pull request linked to an issue", "The link needs the old pull request, which is gone."),
	hand("actions.dependabot-list", 101, "The organization's list of repos Dependabot may read", ADMINISTER, { repo: "private" }),
	first("people.codespaces", 102, "Codespaces", "They belong to other people, and GitHub doesn't say whether they survive. Ask people to push first."),
	unknown("repo.field", 0, "Field", "This version doesn't know it, so it can't say what it is or bring it back.")
];

const SECTION: Record<Entry["result"], Exclude<Section, "none">> = {
	first: "first",
	look: "first",
	lost: "lost",
	hand: "byHand",
	later: "later",
	unknown: "unknown",
	back: "back"
};
const ONLY = { public: "(public repos only)", private: "(private repos only)" } as const;

/** In which one section each entry stands. The only place that decides this. */
export function sorted(sources: Sources): Record<Section, Line[]> {
	const sections: Record<Section, Line[]> = { first: [], lost: [], byHand: [], later: [], unknown: [], back: [], none: [] };
	for (const entry of INVENTORY) {
		const only = entry.repo === "plan" ? undefined : entry.repo;
		if (only && sources.private === (only === "public")) {
			sections.none.push({ entry: { ...entry, label: `${entry.label} ${ONLY[only]}` }, found: undefined });
			continue;
		}
		const found = entry.find?.(sources);
		const nothing = found === 0 || (Array.isArray(found) && found.length === 0);
		sections[nothing ? "none" : SECTION[entry.result]].push({ entry, found });
	}
	return sections;
}

/** An entry's text: a line per name, one for a count, one without either. Without `repo` the page stands in brackets. */
export function lineText({ entry, found }: Line, repo?: string): string[] {
	const reason = "reason" in entry ? ` — ${entry.reason}` : "";
	let page = "";
	if (entry.page !== undefined) page = repo === undefined ? ` (${entry.page})` : ` https://github.com/${repo}/${entry.page}`;
	const one = found === undefined ? entry.label : `${entry.label}: ${String(found)}`;
	const things = Array.isArray(found) ? found.map((name) => `${entry.label} ${name}`) : [one];
	return things.map((thing) => `${thing}${reason}${page}`);
}

/** The lines for manual.md: what is left to do afterwards, and one line for what this version doesn't read. */
export function handLines(sources: Sources): string[] {
	const sections = sorted(sources);
	// An unknown field with no name says nothing.
	const lines = [...sections.byHand, ...sections.later, ...sections.unknown]
		.filter((line) => line.entry.row !== 0 || line.found !== undefined)
		.flatMap((line) => lineText(line));
	const unread = sections.first.filter((line) => line.entry.result === "look").map((line) => line.entry.label);
	if (unread.length > 0)
		lines.push(`This version doesn't read these, so look at the old repo's settings before the delete: ${unread.join(", ")}.`);
	return lines;
}
