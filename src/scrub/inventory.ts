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
import { READ_SETTINGS, SETTINGS } from "../core/verbs/scrub/settings.ts";
import type { Blocks } from "./reservations.ts";

/** What the entries look at. A source that wasn't read is absent, which never means "none". */
export interface Sources {
	set?: DestructionSet;
	private?: boolean | undefined;
	/** The saved settings' names, from `savedNames`. Absent before the first snapshot. */
	saved?: Record<string, string[]>;
	/** By entry id: why the saved setting gives no names. */
	unsaid?: Record<string, string>;
	/** How many branches and tags the snapshot saved. */
	refs?: number;
	/** How many issues wait in the holding repo. */
	issues?: number;
	/** By setting, the line for each one a delete's reserve names as unread. */
	named?: Record<string, string>;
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
	/** The kind of saved setting it is about. */
	kind?: string;
	/** manual.md gives only the number, as a name may be any text of the repo. */
	numbered?: true;
	/** Has to be done, or noted down, before the code: an approval shows it under DO FIRST. */
	before?: true;
	/** Nothing says it is there: "if any" stands behind its name. */
	maybe?: true;
}

/** `back`: this version puts it back. `later`: GitHub could, this version doesn't yet. `look`: this version doesn't
 * read it. */
export type Entry = Base & ({ result: "first" | "lost" | "hand" | "unknown" | "later"; reason: string } | { result: "back" | "look" });

export type Section = "first" | "lost" | "byHand" | "later" | "unknown" | "back" | "none" | "onlyPublic" | "onlyPrivate";
export interface Line {
	entry: Entry;
	found: Found;
	/** Stands behind the entry: why its saved setting gives no names. */
	unsaid?: string;
}

type More = Pick<Base, "page" | "repo" | "find" | "kind" | "numbered" | "before" | "maybe">;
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
const notRead = plain("look");
/** A setting the table writes comes back; one it only reads is saved and not set again yet; any other isn't read. */
const look = (id: string, row: number, label: string, more?: More): Entry => {
	if (Object.hasOwn(SETTINGS, id)) return back(id, row, label, { ...saved(id), ...more });
	if (Object.hasOwn(READ_SETTINGS, id)) return later(id, row, label, NOT_SET, { ...saved(id), before: true, ...more });
	return notRead(id, row, label, more);
};

type Counted = "stars" | "watchers" | "actionsArtifacts" | "deployKeys" | "pullRequests" | "releases" | "releaseAssets";
const count =
	(key: Counted) =>
	({ set }: Sources): Found =>
		set?.[key] ?? undefined;
/** For an entry whose name isn't what `find` counts: none at 0, and no number otherwise. */
const uncounted =
	(find: (s: Sources) => Found) =>
	(s: Sources): Found =>
		find(s) === 0 ? 0 : undefined;
/** A fork the token can't see is a fork. */
const forks = ({ set }: Sources): Found => (typeof set?.forks === "number" ? set.forks + (set.hidden?.forks ?? 0) : undefined);
/** By name, as far as the token sees them. */
const privateForks = (s: Sources): Found => {
	const names = s.set?.seen?.forks;
	if (!names) return forks(s);
	const more = s.set?.hidden?.forks ?? 0;
	return more > 0 ? [...names, `${more} more that the scrub token can't see`] : names;
};
const unknownFields = ({ set }: Sources): Found => set?.seen?.fields;
const discussions = ({ set }: Sources): Found => (set?.hidden?.discussions ? undefined : (set?.discussions ?? undefined));
/** Off is none. On says nothing about a site. */
const pages = ({ set }: Sources): Found => (set?.pages === false && !set.unread?.pages ? 0 : undefined);
const packages = ({ set }: Sources): Found => (set?.linked?.packages.length === 0 && !set.linked.gaps ? 0 : undefined);
const secrets =
	(scope: keyof NonNullable<DestructionIdentities["secrets"]>) =>
	({ set }: Sources): Found =>
		set?.identities?.secrets?.[scope];
/** A private repo has none that are public; elsewhere an empty list can mean no right to see the drafts. */
const advisories = ({ set, private: isPrivate }: Sources): Found => {
	const list = set?.identities?.securityAdvisories;
	if (list?.length) return list;
	return isPrivate && list ? 0 : undefined;
};
const immutable = ({ set }: Sources): Found => set?.stops?.immutable;
/** An entry over one kind of {@link Sources.saved}. */
const saved = (kind: string): More => ({ kind, find: ({ saved: names }) => names?.[kind] });
const noEnvironments = ({ saved: names }: Sources): Found => (names?.environments?.length === 0 ? 0 : undefined);
const environmentApps = (s: Sources): Found => noEnvironments(s) ?? s.saved?.["rules.environment-apps"];
const environmentSecrets = (s: Sources): Found => noEnvironments(s) ?? secrets("environment")(s);
/** What may be there once `find` counts something: its holder is counted, it isn't. */
const perhaps = (find: (s: Sources) => Found): More => ({ find: uncounted(find), maybe: true });
/** By title where the snapshot has any, else by number. */
const deployKeys = (s: Sources): Found => {
	const titles = s.saved?.["people.deploy-keys"];
	return titles?.length ? titles : count("deployKeys")(s);
};
/** A repo with it is refused. */
const refused = (): Found => 0;

// One reason, one string: an approval puts what shares it on one line.
const NOT_SET = "This version doesn't set these again yet. Note them down before the delete; they can be set again afterwards.";
const NOT_COPIED = "The delete takes them, and this version doesn't save them.";
const VALUE = "GitHub never gives its value out.";
const GITHUBS_OWN = "GitHub writes or sets these itself and takes no old ones.";
const THEMSELVES = "Everybody can only do this again themselves.";
const HISTORY = "They can contain the removed thing, and this version doesn't save them.";
const OLD_COMMITS = "They belong to the old commits and runs, and aren't carried over.";
const NO_CALL = "No call creates or sets these.";
const WEBSITE = "These can only be set on the website.";
const UNREADABLE = "Only on the website, no call reads or sets these.";
const UNCHECKED = "The agent does these, and nothing checks that it did. Look afterwards.";
const ORG_RIGHT = "Setting these again needs a right in the organization that the scrub token lacks.";
const REWRITTEN = "An issue that has to be written again loses these, and this version doesn't set them there yet.";
const UNSAVED =
	"An issue that has to be written again loses these, and this version doesn't save them. Note them down before the delete; they can be set again afterwards.";
const MOVE_MAY_DROP =
	"A move may drop or change these, and this version doesn't save them yet. Note them down before the issues are moved.";
const SWITCHED_OFF = "Scrub switches them off for the move, and this version doesn't switch them on again yet.";
const SECURITY = { page: "settings/security_analysis" };

// One or two lines an entry, which prettier would break into eight.
// prettier-ignore
export const INVENTORY: readonly Entry[] = [
	back("repo.name", 1, "Name and owner"),
	back("repo.settings", 2, "Description, homepage, template switch and sign-off switch", { kind: "meta" }),
	hand("repo.visibility", 3, "Visibility", "The new repo is private. If the old one was public or internal, change it after looking at the result.",
		{ page: "settings" }),
	look("repo.topics", 4, "Topics"),
	back("repo.features", 5, "Which features are on", { kind: "features" }),
	look("repo.pulls-policy", 6, "Who may open pull requests and issues"),
	look("repo.pulls-switch", 6, "Whether pull requests are on"),
	look("repo.forking", 6, "Whether forking is allowed"),
	look("repo.sponsor", 6, "Sponsor button"),
	back("repo.merge", 7, "Merge settings and default merge messages", { repo: "plan", kind: "merge" }),
	back("repo.default-branch", 8, "Default branch", { kind: "default_branch" }),
	back("repo.custom-properties", 9, "Custom property", { ...saved("custom_properties") }),
	look("repo.autolinks", 10, "Automatic link"),
	look("repo.interactions", 11, "Interaction limit", { repo: "public" }),
	look("repo.pull-cap", 12, "Limit on open pull requests", { repo: "public" }),
	hand("repo.social-preview", 13, "Social preview picture", WEBSITE, { page: "settings", ...saved("repo.social-preview") }),
	unknown("repo.closing-issues", 14, "Closing issues when a pull request merges", UNREADABLE, { page: "settings" }),
	unknown("repo.wiki-editing", 14, "Wiki editing for collaborators only", UNREADABLE, { page: "settings" }),
	unknown("repo.lfs-downloads", 14, "LFS files in downloads", UNREADABLE, { page: "settings" }),
	unknown("repo.push-limit", 14, "Limit on refs per push", UNREADABLE, { page: "settings" }),
	unknown("repo.prebuilds", 14, "Codespaces prebuilds", UNREADABLE),
	unknown("repo.pull-approvers", 14, "Who may approve pull requests", UNREADABLE),
	unknown("repo.reported-content", 14, "Reported content", UNREADABLE),
	unknown("repo.archive-program", 14, "Archive Program", UNREADABLE),
	unknown("repo.dependabot-rules", 14, "The repo's own Dependabot rules", UNREADABLE),
	unknown("repo.dependency-submission", 14, "Automatic dependency submission", UNREADABLE),
	lost("repo.created", 15, "Creation date", GITHUBS_OWN),
	lost("repo.internal-id", 15, "Internal id", GITHUBS_OWN),
	lost("repo.origin", 16, "Link to the repo it was forked or generated from",
		"GitHub sets it only when a repo is made from that one, and that would bring its content along."),
	lost("repo.redirects", 17, "Redirects from earlier names", "They belong to the deleted repo, and GitHub has no call to read or make one."),
	lost("repo.stars", 18, "Stars", THEMSELVES, { find: count("stars") }),
	lost("repo.watchers", 19, "Watchers", THEMSELVES, { find: count("watchers") }),
	lost("issues.followers", 19, "Who follows which issue", THEMSELVES),
	lost("repo.public-forks", 20, "Public forks", "They belong to other people and can't be tied to the new repo. They stay and keep the old content.",
		{ repo: "public", find: forks }),
	first("repo.private-fork", 20, "Private fork", "GitHub deletes it together with a private repo. Ask its owner to push open work elsewhere.",
		{ repo: "private", find: privateForks }),
	lost("repo.traffic", 21, "Traffic statistics", GITHUBS_OWN),
	hand("code.refs", 22, "Branches, tags and commits",
		"The agent pushes the branches and tags again from its copy, and nothing checks that it did. Look afterwards.",
		{ page: "branches", find: ({ refs }) => refs }),
	lost("code.commit-ids", 22, "Commit ids and signatures", "The cleaned commits are new ones, and an old signature doesn't fit them."),
	first("code.old-clones", 22, "Old clones",
		"One push from one brings the removed thing back. Ask everybody to push open work now and to delete the clone afterwards."),
	lost("code.unreachable-commits", 22, "Commits no branch, tag or pull request points to", "Git can't fetch them."),
	first("code.lfs", 23, "LFS files", "GitHub deletes them with the repo, and this version doesn't copy them. Fetch all of them first."),
	lost("code.immutable-tags", 24, "Tags of immutable releases", "GitHub never lets such a tag be used again under this repo name.",
		{ find: immutable }),
	first("code.commit-comments", 25, "Comments on commits", `${NOT_COPIED} Copy those that matter.`),
	lost("code.commit-comment-history", 25, "Edit history of comments on commits", HISTORY),
	lost("code.commit-comment-reactions", 25, "Reactions on comments on commits", THEMSELVES),
	lost("code.checks", 26, "Checks on commits", OLD_COMMITS),
	lost("code.statuses", 26, "Statuses on commits", OLD_COMMITS),
	lost("code.deployments", 27, "Deployment history", "A new entry would claim a deployment today that didn't happen."),
	lost("code.attestations", 28, "Signed build attestations", OLD_COMMITS),
	back("issues.all", 29, "Issues", { find: ({ issues }) => issues }),
	back("issues.numbers", 30, "Issue numbers"),
	back("issues.labels", 31, "Label", { ...saved("labels") }),
	back("issues.milestones", 31, "Milestone", { ...saved("milestones") }),
	back("issues.marks", 32, "Labels and milestone of a moved issue"),
	hand("issues.marks-rewritten", 32, "Labels, milestone and closed state of an issue that is written again", UNCHECKED),
	later("issues.assignees", 33, "Assignees of a rebuilt issue", REWRITTEN),
	later("issues.type", 34, "Type of an issue", UNSAVED, { before: true }),
	later("issues.parent", 34, "Parent of an issue that is written again", UNSAVED, { before: true }),
	later("issues.sub-order", 35, "Order of sub-issues", MOVE_MAY_DROP, { before: true }),
	later("issues.blocked-by", 36, "\"Blocked by\" of an issue that is written again", REWRITTEN),
	later("issues.relates-to", 36, "\"Relates to\"", MOVE_MAY_DROP, { before: true }),
	later("issues.fields", 37, "Issue fields of an issue that is written again", REWRITTEN),
	back("issues.locks", 38, "Locked issues"),
	hand("issues.pins", 38, "Pinned issues",
		UNCHECKED),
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
		{ find: uncounted(count("pullRequests")) }),
	lost("pulls.history", 42, "Edit history of pull requests", HISTORY,
		perhaps(count("pullRequests"))),
	lost("pulls.reactions", 42, "Reactions on pull requests", THEMSELVES, perhaps(count("pullRequests"))),
	lost("pulls.timeline", 42, "Timeline of pull requests", GITHUBS_OWN, { find: count("pullRequests") }),
	first("discussions.all", 43, "Discussions", `${NOT_COPIED} Copy those that matter.`, { find: discussions }),
	lost("discussions.history", 43, "Edit history of discussions", HISTORY,
		perhaps(discussions)),
	lost("discussions.reactions", 43, "Reactions in discussions", THEMSELVES, perhaps(discussions)),
	hand("discussions.categories", 44, "Own discussion categories", NO_CALL, perhaps(discussions)),
	hand("discussions.pins", 44, "Pinned discussions", NO_CALL, perhaps(discussions)),
	lost("discussions.polls", 45, "Polls", NO_CALL, perhaps(discussions)),
	lost("discussions.votes", 45, "Votes", THEMSELVES, perhaps(discussions)),
	first("wiki.pages", 46, "Wiki",
		"The delete takes it, and this version doesn't copy it. A wiki that is switched off keeps its pages: switch it on to look, and clone it if it has any."),
	first("releases.notes", 47, "Notes of releases", `${NOT_COPIED} Copy those that matter.`, { find: count("releases") }),
	first("releases.files", 48, "Files attached to releases", `${NOT_COPIED} Download those that matter.`, { find: count("releaseAssets") }),
	lost("releases.dates", 49, "Release dates", GITHUBS_OWN, { find: count("releases") }),
	lost("releases.authors", 49, "Release authors", GITHUBS_OWN, { find: uncounted(count("releases")) }),
	lost("releases.downloads", 49, "Download counts", GITHUBS_OWN, { find: count("releaseAssets") }),
	lost("releases.reactions", 49, "Reactions on releases", THEMSELVES, perhaps(count("releases"))),
	hand("releases.marketplace", 50, "Listing on the Marketplace", WEBSITE, perhaps(count("releases"))),
	hand("packages.linked", 51, "Packages", "GitHub may delete them with the repo or leave them without a link to it. The approval names each one after 'Packages found'.", { find: packages }),
	back("people.collaborators", 52, "Collaborator", { ...saved("collaborators") }),
	back("people.teams", 53, "Team", { ...saved("teams") }),
	look("people.invitations", 54, "Open invitation"),
	hand("people.email-invitations", 55, "Invitation sent to an e-mail address", "GitHub's call takes only an account name, not an address.",
		{ page: "settings/access", kind: "people.invitations.email", find: ({ saved: names }) => names?.["people.invitations.email"]?.length }),
	later("people.deploy-keys", 56, "Deploy key",
		"This version doesn't restore them. Note down title, key and whether it may write, and add them again by hand.",
		{ page: "settings/keys", kind: "people.deploy-keys", find: deployKeys, before: true }),
	back("people.webhooks", 57, "Webhook", { ...saved("webhooks") }),
	hand("people.webhook-unaddressed", 57, "Webhook without a usable address", "This version can't create it again.",
		{ page: "settings/hooks", ...saved("webhooks.unaddressed") }),
	hand("people.webhook-secrets", 58, "Secret of a webhook",
		"GitHub shows only `********`. The webhook stays switched off until it is entered and you switch it on.",
		{ page: "settings/hooks", ...saved("webhooks.secret") }),
	lost("people.deliveries", 59, "Record of webhook deliveries", GITHUBS_OWN),
	hand("people.apps", 60, "An App limited to chosen repos", "GitHub doesn't say whether this repo is one of them."),
	hand("people.tokens", 61, "Other people's tokens limited to this repo", "Only their owners can see and change them."),
	hand("secrets.actions", 62, "Secret of the repo", VALUE, { page: "settings/secrets/actions", find: secrets("repo") }),
	hand("secrets.environment", 62, "Secret of an environment", VALUE, { page: "settings/environments", find: environmentSecrets }),
	hand("secrets.dependabot", 62, "Dependabot secret", VALUE, { page: "settings/secrets/dependabot", find: secrets("dependabot") }),
	hand("secrets.codespaces", 62, "Codespaces secret", VALUE, { page: "settings/secrets/codespaces", find: secrets("codespaces") }),
	hand("secrets.agents", 62, "Secret for agents", VALUE),
	back("secrets.variables", 63, "Variable of the repo", { ...saved("variables") }),
	back("secrets.environment-variables", 63, "Variables of environments"),
	look("secrets.agent-variables", 64, "Variable for agents"),
	back("secrets.org", 65, "Organization secrets and variables for Actions and Dependabot shared with the repo"),
	hand("secrets.org-codespaces", 66, "An organization secret for Codespaces",
		ORG_RIGHT),
	hand("secrets.org-agents", 66, "An organization secret or variable for agents",
		ORG_RIGHT),
	back("rules.environments", 67, "Environment", { repo: "plan", ...saved("environments") }),
	hand("rules.environment-unset", 67, "Part of an environment's protection", "GitHub or this version can't set it back.",
		{ page: "settings/environments", repo: "plan", ...saved("environments.unset") }),
	later("rules.environment-apps", 68, "App's rule on an environment", "This version reads the rule but doesn't add it yet.",
		{ page: "settings/environments", ...saved("rules.environment-apps"), find: environmentApps }),
	hand("rules.admin-bypass", 69, "\"Administrators may bypass\" off", NO_CALL,
		{ page: "settings/environments", ...saved("environments.bypass") }),
	look("rules.environment-pins", 70, "Pinned environments", { find: noEnvironments }),
	look("rules.rulesets", 71, "Ruleset", { repo: "plan", page: "settings/rules" }),
	look("rules.branch-protection", 72, "Branch protection", { repo: "plan", page: "settings/branches", numbered: true }),
	hand("rules.org-rulesets", 73, "An organization ruleset that names this repo", ORG_RIGHT),
	lost("rules.bypass-record", 74, "Record of who bypassed a rule", GITHUBS_OWN),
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
	hand("actions.org-list", 81, "The organization's list for Actions", ORG_RIGHT),
	hand("actions.runner-group", 81, "A runner group", ORG_RIGHT),
	hand("actions.immutable-list", 81, "The organization's list for immutable releases", ORG_RIGHT),
	hand("actions.copilot-list", 81, "The organization's list for the Copilot agent", ORG_RIGHT),
	hand("actions.runners", 82, "A runner of the repo", "The machine itself has to sign in again with a new token.",
		{ page: "settings/actions/runners" }),
	lost("actions.runs", 83, "Workflow runs", GITHUBS_OWN),
	lost("actions.logs", 83, "Logs", HISTORY),
	first("actions.artifacts", 83, "Artifacts", "This version doesn't save them, and they can contain the removed thing. Download those that matter.",
		{ find: count("actionsArtifacts") }),
	lost("actions.caches", 83, "Caches", OLD_COMMITS),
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
	hand("security.copilot-agent", 90, "Copilot coding agent settings", NO_CALL),
	hand("security.org-configuration", 91, "The organization's security configuration",
		ORG_RIGHT, { page: "settings/security_analysis" }),
	lost("security.alerts", 92, "Security alerts", OLD_COMMITS),
	first("security.dismissed-alerts", 93, "Dismissed alerts",
		"A later scan makes new alerts, and GitHub doesn't say which old one each matches. Note down alert, reason and comment."),
	first("security.advisories", 94, "Security advisory", "The delete takes its text, and this version doesn't save it. Copy it.",
		{ find: advisories }),
	first("security.advisory-comments", 94, "Internal comments of an advisory",
		"GitHub doesn't show them to a token that may only read, so scrub can't tell whether there are any. Copy them first.",
		{ find: advisories }),
	first("security.advisory-fork", 94, "Private fork of an advisory",
		"This version doesn't save it, and GitHub doesn't document what a delete does to it. Copy unfinished work first.",
		{ find: advisories }),
	later("pages.site", 95, "Pages", "This version doesn't switch Pages on yet. Do it once the repo is public.",
		{ page: "settings/pages", repo: "plan", find: pages }),
	first("pages.domain", 95, "The Pages domain", "While the site is off, somebody else may be able to claim it. Verify it or take out its DNS entry.",
		{ page: "settings/pages", repo: "plan", find: pages }),
	back("repo.archived", 96, "Archived mark", { find: refused }),
	back("code.sha256", 97, "SHA-256 format", { find: refused }),
	later("issues.close-reason", 98, "Close reason", REWRITTEN),
	later("issues.status", 98, "Status of an issue", MOVE_MAY_DROP, { before: true }),
	later("issues.hidden-comment", 98, "Hidden comment", REWRITTEN),
	unknown("issues.artifacts", 99, "An artifact attached to an issue",
		"GitHub doesn't document whether a move keeps it. It can contain the removed thing."),
	hand("issues.linked-branch", 100, "A branch linked to an issue", "GitHub's call makes a new branch and can't link one that exists."),
	hand("issues.linked-pull", 100, "A pull request linked to an issue", "The link needs the old pull request, which is gone."),
	hand("actions.dependabot-list", 101, "The organization's list of repos Dependabot may read", ORG_RIGHT, { repo: "private" }),
	first("people.codespaces", 102, "Codespaces", "They belong to other people, and GitHub doesn't say whether they survive. Ask people to push first."),
	unknown("repo.field", 0, "Field", "This version doesn't know it, so it can't say what it is or bring it back.",
		{ find: unknownFields })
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

/** In which one section each entry stands. The only place that decides this. */
export function sorted(sources: Sources): Record<Section, Line[]> {
	const sections: Record<Section, Line[]> = {
		first: [],
		lost: [],
		byHand: [],
		later: [],
		unknown: [],
		back: [],
		none: [],
		onlyPublic: [],
		onlyPrivate: []
	};
	for (const entry of INVENTORY) {
		const only = entry.repo === "plan" ? undefined : entry.repo;
		if (only && sources.private === (only === "public")) {
			sections[only === "public" ? "onlyPublic" : "onlyPrivate"].push({ entry, found: undefined });
			continue;
		}
		const found = entry.find?.(sources);
		const unsaid = sources.unsaid?.[entry.id];
		// A named setting has its own line, which says more.
		if (unsaid !== undefined && sources.named?.[entry.id] !== undefined) continue;
		// What isn't known is never none.
		const nothing = unsaid === undefined && (found === 0 || (Array.isArray(found) && found.length === 0));
		sections[nothing ? "none" : SECTION[entry.result]].push({ entry, found, ...(unsaid === undefined ? {} : { unsaid }) });
	}
	return sections;
}

/** `text` with the reason its setting gives no names. */
const noted = ({ unsaid }: Line, text: string): string => (unsaid === undefined ? text : `${text} (${unsaid})`);

/** An entry's name as a list says it. */
const called = ({ entry, found }: Line): string => (entry.maybe && found !== 0 ? `${entry.label}, if any` : entry.label);

/** An entry's text: a line per name, one for a count, one without either. Without `repo` the page stands in brackets. */
export function lineText(line: Line, repo?: string): string[] {
	const { entry, found } = line;
	const reason = "reason" in entry ? ` — ${entry.reason}` : "";
	let page = "";
	if (entry.page !== undefined) page = repo === undefined ? ` (${entry.page})` : ` https://github.com/${repo}/${entry.page}`;
	const one = found === undefined ? called(line) : `${entry.label}: ${String(found)}`;
	const things = Array.isArray(found) ? found.map((name) => `${entry.label} ${name}`) : [one];
	return things.map((thing) => `${noted(line, thing)}${reason}${page}`);
}

/** An unknown field with no name says nothing. */
const told = ({ entry, found }: Line): boolean => entry.row !== 0 || found !== undefined;
const isLook = ({ entry }: Line): boolean => entry.result === "look";

/** What has no entries of its own to tell, by why it isn't there. */
const ABSENT = {
	none: "CHECKED, AND THERE IS NONE",
	onlyPublic: "ONLY IN PUBLIC REPOS, so not here",
	onlyPrivate: "ONLY IN PRIVATE REPOS, so not here"
} as const;
/** A list's sections, in the order an approval shows them. */
const SHOWN = ["first", "lost", "byHand", "unknown", "back", "none", "onlyPublic", "onlyPrivate"] as const;
type Shown = Record<(typeof SHOWN)[number], Line[]>;
type Headed = Exclude<keyof Shown, keyof typeof ABSENT>;

/** Whose approval the list is in, and whether it gives numbers for the names that come back. */
export interface How {
	step: "open" | "delete";
	counted?: boolean;
}

/** {@link sorted} as an approval shows it: what only a later version brings back is done by hand, and what has to be
 * done or noted down before the code, or isn't read, stands first. */
function shown(sources: Sources): Shown {
	const s = sorted(sources);
	const hand = [...s.byHand, ...s.later];
	return {
		first: [...s.first.filter((line) => !isLook(line)), ...hand.filter(({ entry }) => entry.before), ...s.first.filter(isLook)],
		lost: s.lost,
		byHand: hand.filter(({ entry }) => !entry.before),
		unknown: s.unknown.filter(told),
		back: s.back,
		none: s.none,
		onlyPublic: s.onlyPublic,
		onlyPrivate: s.onlyPrivate
	};
}

/** An entry, with its count or names inside `around`. */
const item = (line: Line, [open, close]: readonly [string, string], separator = "; "): string => {
	const { entry, found } = line;
	const named = found === undefined ? called(line) : `${entry.label}${open}${Array.isArray(found) ? found.join(separator) : found}${close}`;
	return noted(line, named);
};
const BRACKETS = [" (", ")"] as const;
const COLON = [": ", ""] as const;

/** A line for each reason: the reason, then every entry it holds for. A link they all share stands once, at the end.
 * `headed` is the page the section's heading links already. */
function byReason(lines: Line[], repo: string, headed: string | undefined): string[] {
	const groups = new Map<string, Line[]>();
	for (const line of lines) {
		const reason = "reason" in line.entry ? line.entry.reason : "";
		groups.set(reason, [...(groups.get(reason) ?? []), line]);
	}
	const page = ({ entry }: Line): string =>
		entry.page === undefined || entry.page === headed ? "" : `https://github.com/${repo}/${entry.page}`;
	return [...groups].map(([reason, group]) => {
		const [shared = "", ...others] = new Set(group.map(page));
		const once = others.length === 0;
		const items = group.map((line) => {
			const text = item(line, BRACKETS, ", ");
			return once || !page(line) ? text : `${text} ${page(line)}`;
		});
		return `${reason.replace(/\.$/, "")}: ${items.join("; ")}${once && shared ? ` — ${shared}` : ""}`;
	});
}

/** A line with names, below a repo's line in a batch and under COMES BACK. */
const namesLine = (line: Line, counted: boolean): string =>
	counted && Array.isArray(line.found) ? `${line.entry.label}: ${line.found.length}, by name in the detail` : item(line, COLON);

const heading = (name: Headed, repo: string, { step }: How): string =>
	({
		first:
			step === "open"
				? "DO FIRST, before the issues are moved and the repo is deleted"
				: "DO FIRST, before you give the code. Afterwards it is too late",
		lost: "LOST, and why",
		byHand: "BY HAND, and why",
		unknown: `GITHUB DOESN'T SAY. Look yourself: https://github.com/${repo}/settings`,
		back: "COMES BACK"
	})[name];

/** One section's lines. What is to be done first is a line each; what has to be noted down, and the rest, is a line for
 * each reason; what this version doesn't read, and what comes back without names, is one line. */
function entryLines(name: Headed, lines: Line[], repo: string, { counted = false }: How): string[] {
	if (name === "back") {
		const listed = lines.filter((line) => Array.isArray(line.found));
		const rest = lines.filter((line) => !Array.isArray(line.found));
		return [
			...listed.map((line) => namesLine(line, counted)),
			...(rest.length > 0 ? [rest.map((line) => item(line, COLON)).join("; ")] : [])
		];
	}
	const unread = lines.filter(isLook).map((line) => item(line, COLON));
	const look = `This version doesn't read these. Look before you give the code, and note down what is there: ${unread.join("; ")}`;
	const read = lines.filter((line) => !isLook(line));
	const each = name === "first" ? read.filter(({ entry }) => !entry.before) : [];
	return [
		...each.flatMap((line) => lineText(line, repo)),
		...byReason(
			read.filter((line) => !each.includes(line)),
			repo,
			name === "unknown" ? "settings" : undefined
		),
		...(unread.length > 0 ? [look] : [])
	];
}

const absent = (name: string): name is keyof typeof ABSENT => Object.hasOwn(ABSENT, name);

/** The headed blocks of a list; a section without a line is left out. */
function headed(sections: Shown, repo: string, how: How, named: string[] = []): Blocks {
	const blocks: Blocks = {};
	for (const name of SHOWN) {
		const lines = sections[name];
		// What GitHub doesn't say of this repo starts with what the call named.
		const extra = name === "unknown" ? named : [];
		if (lines.length === 0 && extra.length === 0) continue;
		if (absent(name)) blocks[name] = [`${ABSENT[name]}: ${lines.map((line) => line.entry.label).join("; ")}`];
		else blocks[name] = [heading(name, repo, how), ...[...extra, ...entryLines(name, lines, repo, how)].map((line) => `- ${line}`)];
	}
	return blocks;
}

const UNLOOKED = "What couldn't be looked at is listed too, whether the repo has it or not.";
const UNSAVED_YET = " The settings are saved when the session opens, so their names aren't here yet.";

/** The list in one repo's approval. */
export function listBlocks(repo: string, sources: Sources, how: How): Blocks {
	const head = `The list. ${UNLOOKED}${sources.saved ? "" : UNSAVED_YET}`;
	return { head: [head], ...headed(shown(sources), repo, how, Object.values(sources.named ?? {})) };
}

/** The list in a batch's approval: below each repo's line what has names in that repo, and once for all of them every
 * entry with its reason, in the first section any repo gives it. */
export function batchList(all: Sources[], how: How): { under: Blocks[]; common: string[] } {
	const repos = all.map(shown);
	const under = repos.map((repo, i) => ({
		head: [
			...Object.values(all[i]?.named ?? {}).map((line) => `- ${line}`),
			...SHOWN.flatMap((name) =>
				repo[name]
					.filter(
						({ entry, found, unsaid }) =>
							unsaid !== undefined ||
							(Array.isArray(found) && found.length > 0) ||
							(entry.id === "code.refs" && typeof found === "number" && found > 0)
					)
					.map((line) => `- ${namesLine(line, name === "back" && how.counted === true)}`)
			)
		]
	}));
	const once: Shown = { first: [], lost: [], byHand: [], unknown: [], back: [], none: [], onlyPublic: [], onlyPrivate: [] };
	const placed = new Set<string>();
	for (const name of SHOWN)
		for (const repo of repos)
			for (const { entry } of repo[name]) {
				if (placed.has(entry.id)) continue;
				placed.add(entry.id);
				once[name].push({ entry, found: undefined });
			}
	const blocks = headed(once, "<repo>", how);
	const unsaved = all.every((sources) => sources.saved) ? "" : UNSAVED_YET;
	const common = ["For the repos above, each as far as it has them:", `${UNLOOKED}${unsaved}`];
	return { under, common: [...common, ...SHOWN.flatMap((name) => blocks[name] ?? [])] };
}

/** The names that come back, by what they are: an approval's detail has them when its text only has their number. */
export const comesBack = (sources: Sources): Record<string, string[]> =>
	Object.fromEntries(sorted(sources).back.flatMap(({ entry, found }) => (Array.isArray(found) ? [[entry.label, found]] : [])));

/** A saved setting as `<kind>:<name>`, in the table's words. */
export function savedWord(saved: string): string {
	const at = saved.indexOf(":");
	const kind = saved.slice(0, at);
	return `${INVENTORY.find((entry) => entry.kind === kind)?.label ?? kind} ${saved.slice(at + 1)}`;
}

/** A line whose entry is {@link More.numbered} with the number for its names. */
const numbered = (line: Line): Line =>
	line.entry.numbered && Array.isArray(line.found)
		? { ...line, found: line.found.length, unsaid: "`scrub show-snapshot` lists them" }
		: line;

/** The lines for manual.md: what is left to do afterwards, and one line for what this version doesn't read. */
export function handLines(sources: Sources): string[] {
	const sections = sorted(sources);
	const lines = [...sections.byHand, ...sections.later, ...sections.unknown].filter(told).flatMap((line) => lineText(numbered(line)));
	const unread = sections.first.filter(isLook).map((line) => line.entry.label);
	if (unread.length > 0)
		lines.push(`This version doesn't read these, so look at the old repo's settings before the delete: ${unread.join(", ")}.`);
	return lines;
}
