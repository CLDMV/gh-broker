/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/actions.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T21:41:43-08:00 (1796190103)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub tool's vocabulary (design #291): one MCP tool, `scrub({ action, ... })`, whose
 * actions each carry their own argument schema and budget. This module is pure data — the
 * help action serves {@link SCRUB_ACTIONS} verbatim, the manifest declares the tool from
 * {@link SCRUB_SCHEMA}, and the router + config read {@link SCRUB_TOOL} and
 * {@link SCRUB_LOCK_EXEMPT}. Nothing here runs anything.
 */

import type { ToolInputSchema } from "../../manifest.ts";
import {
	advertisedProperties,
	anyObject,
	anyValue,
	budgetsOf,
	code,
	flag,
	helpSchema,
	listOf,
	mapOf,
	objectOf,
	oneOf,
	optional,
	packageNames,
	quoted,
	repoFullName,
	repoName,
	repoOwner,
	sessionName,
	text,
	wholeNumber,
	type Arg,
	type ScrubEntry
} from "./arguments.ts";
import { isRecord } from "./rest.ts";

/** The scrub tool's single entry in tools/list. */
export const SCRUB_TOOL = "scrub";

/**
 * The scrub actions a hard-locked user can still call, like otp_status (design #291 §1):
 * they report state only, so a locked agent can still see what is pending and what to tell
 * the user. Every other action — help included — is refused while the hard lock holds.
 */
export const SCRUB_LOCK_EXEMPT: ReadonlySet<string> = new Set(["session_status", "pending"]);

/** The argument a scrub call names its action in. */
export const SCRUB_ACTION_ARG = "action";

/** The budget an action spends, or null when it spends none (design #291 §3b/§4). */
export interface ScrubActionDecl {
	action: string;
	budget: string | null;
	/** One-line summary for the help action. */
	description: string;
	schema: ToolInputSchema;
}

/** The token argument every action but help/session_status/pending must present. */
const scrubToken = text("the scrub token the CLI keeps in <state>/<scrub-id>/lock.json");

/** The session a consuming call names. */
const reservedSession = sessionName("the exact session name the reserve was made with (the binding is connection + session + token)", {
	hint: "the exact session name the reserve was made with"
});

/** The losses a call can take on. */
const LOSSES = ["release.tags"] as const;

const ONLY_LOSS = `is a list of names, and the only one is ${quoted(LOSSES)}`;

/** The losses a call takes on; a batch names them per item. */
const losses = (description: string): Arg<string[]> => ({
	// An empty list takes on nothing.
	...listOf(oneOf(LOSSES), description, { empty: true }),
	fault: (_value, name, item) => `${item === undefined ? "" : `items[${item}]: `}"${name}" ${ONLY_LOSS}`
});

/** A dispatch's inputs. Their names are the caller's, so a refusal gives none but the broker's own `dry_run`. */
const inputTexts = (description: string): Arg<Record<string, string>> => ({
	...mapOf(text(undefined, { empty: true }), description),
	fault: (value, name) => {
		if (!isRecord(value)) return `"${name}" must be an object, each value a text`;
		const own = Object.hasOwn(value, "dry_run") && typeof value.dry_run !== "string";
		return `"${name}": ${own ? '"dry_run"' : "each value"} must be a text, for example "false"`;
	}
});

/** The snapshot's kinds. */
const RESTORE_KINDS = [
	"labels",
	"milestones",
	"default_branch",
	"meta",
	"features",
	"merge",
	"custom_properties",
	"variables",
	"environments",
	"webhooks",
	"collaborators",
	"teams",
	"actions"
] as const;

/**
 * The action list: one entry per action, in the order the design's action tables list them. The help is made from it.
 */
export const SCRUB_LIST: readonly ScrubEntry[] = [
	{
		action: "reserve",
		budget: null,
		description:
			'Open the single reservation slot for one consuming call: kind "open" (session_open), "delete" (repo_delete) or "npm_ack" (npm_ack), or kind "batch" for one step over a list of repos (batch_approve). No OTP. The arguments are the user\'s view — the broker reads the destruction set itself, and the result tells the user to give ONE code from the gh-broker SCRUB authenticator entry for this call. Kinds "open", "delete" and "npm_ack" name their one repo in owner and repo; kind "batch" names its repos in items and doesn\'t take owner and repo. Beyond kind, session and scrubToken: kind "open" also needs scrubId and budgets; kind "npm_ack" also needs packages; kind "delete" needs nothing more; kind "batch" needs step, scrubId and items. The session name matches [A-Za-z0-9._-]{1,64}.',
		args: {
			kind: oneOf(["open", "delete", "npm_ack", "batch"], "which consuming call this reservation backs"),
			owner: optional(
				repoOwner('the repo owner as the reservation should show it; required for kinds "open", "delete" and "npm_ack", unused for "batch"')
			),
			repo: optional(
				repoName('the repo name as the reservation should show it; required for kinds "open", "delete" and "npm_ack", unused for "batch"')
			),
			session: sessionName(
				"this Claude Code session's name, shown to the user as self-reported; letters, digits, dot, underscore and hyphen, 1 to 64 characters"
			),
			scrubToken,
			scrubId: optional(
				text(
					'kind "open": the scrub id, required (the CLI generates it); kind "batch": the scrub id the approval opens or extends, required; unused for "delete" and "npm_ack"'
				)
			),
			budgets: optional(
				budgetsOf(
					'kind "open": required; one non-negative integer per budget name, their sum ≤ maxOps (an empty object asks for none); unused for the other kinds',
					() => SCRUB_BUDGETS
				)
			),
			continuation: optional(flag('kind "open": true when this opens a continuation session of an existing chain; a batch refuses it')),
			accept: optional(
				losses(
					'kinds "open" (not a continuation, which needs none) and "delete": losses the call takes on, shown in the approval. "release.tags": the tags of immutable releases can never be used again under the repo name. A batch names it per item.'
				)
			),
			unread: optional(
				listOf(
					text(),
					'kind "delete": settings GitHub won\'t tell the broker, by the id the refusal gives. Before you name one, ask the owner in the chat to look at its page, and note down what is there. A batch lists them per item.',
					{ empty: true }
				)
			),
			pulls: optional(
				mapOf(
					wholeNumber(undefined, { min: 0 }),
					'kind "delete": needed when the repo has pull requests; { saved: how many you saved }, equal to GitHub\'s count (a batch lists it per item instead)',
					{ keys: ["saved"] }
				)
			),
			packages: optional(
				packageNames(
					'kind "npm_ack": required, non-empty; the npm package names the ack covers, and the list must include every package with a provenance-attested version on the registry (a batch lists them per item instead)'
				)
			),
			step: optional(oneOf(["open", "delete", "npm_ack"], 'kind "batch": the one step type the approval covers, required')),
			items: optional(
				listOf(
					objectOf({
						owner: repoOwner("the repo owner"),
						repo: repoName("the repo name"),
						accept: optional(losses('as "accept" above')),
						unread: optional(listOf(text(), 'step "delete": as "unread" above', { empty: true })),
						budgets: optional(budgetsOf('step "open": one non-negative integer per budget name, their sum ≤ maxOps', () => SCRUB_BUDGETS)),
						pulls: optional(
							mapOf(wholeNumber(undefined, { min: 0 }), 'step "delete": { saved: n } when the repo has pull requests', { keys: ["saved"] })
						),
						packages: optional(
							packageNames(
								'step "npm_ack": the packages the ack covers, non-empty, including every package with a provenance-attested version on the registry'
							)
						)
					}),
					'kind "batch": the repos the approval covers, required and non-empty (at most scrub.batchMaxRepos). For step "open" each item may carry budgets (as for kind "open"); for step "npm_ack" each item needs packages.',
					{ minItems: 1 }
				)
			)
		},
		common: ["kind", "session", "scrubToken"],
		choose: {
			by: "kind",
			cases: {
				open: { takes: ["owner", "repo", "scrubId", "budgets"], may: ["continuation", "accept"] },
				delete: { takes: ["owner", "repo"], may: ["accept", "pulls", "unread"] },
				npm_ack: { takes: ["owner", "repo", "packages"] },
				batch: {
					takes: ["scrubId", "step", "items"],
					refuses: {
						continuation: "reserve: a continuation open is a §3b reservation, not a batch — reserve it without the batch kind",
						accept: 'reserve: "accept" belongs on each item in "items"',
						unread: 'reserve: "unread" belongs on each item in "items"'
					},
					// What an item of the step takes, beyond its owner and repo.
					choose: {
						by: "step",
						cases: {
							open: { takes: [], may: ["budgets", "accept"] },
							delete: { takes: [], may: ["accept", "pulls", "unread"] },
							npm_ack: { takes: ["packages"] }
						}
					}
				}
			}
		}
	},
	{
		action: "cancel",
		budget: null,
		description:
			"Withdraw the pending reservation. The slot stays held until the reservation's original expiry, then the cooldown runs — every reservation the user has seen holds the slot that long.",
		args: { reservationId: text("the id the reserve result showed"), scrubToken }
	},
	{
		action: "batch_approve",
		budget: "reservation",
		description:
			"Consume a batch reservation and approve its step for every listed repo at once, with a single-use code from the gh-broker SCRUB entry. The broker re-checks every repo first; the result carries the grantId that batch_draw and batch_cancel take.",
		args: {
			reservationId: text("the id the batch reserve result showed"),
			session: reservedSession,
			scrubToken,
			otp: code("one code from the gh-broker SCRUB entry, only for this call")
		}
	},
	{
		action: "batch_draw",
		budget: null,
		description:
			"Run an approved batch's step for one repo, with no code. One call per repo; a repo already drawn is not run again. Needs the approving connection, the grant's own session name and the scrub token: a draw from another connection or under another session name ends the whole grant (every repo not yet drawn is dropped, no chain is halted).",
		args: {
			grantId: text("the grant batch_approve returned"),
			owner: repoOwner("the owner of the repo to draw, as listed in the batch"),
			repo: repoName("the name of the repo to draw, as listed in the batch"),
			session: sessionName("the session name the batch was approved for"),
			scrubToken
		}
	},
	{
		action: "batch_cancel",
		budget: null,
		description:
			"Drop the repos of an approved batch that have not been drawn yet: the named ones, or all of them when items is left out. The grant ends once nothing in it is left to draw. Must come from the approving connection under the approving session name; from another it is refused and the grant stays as it was.",
		args: {
			grantId: text("the grant batch_approve returned"),
			session: sessionName("the session name the batch was approved for"),
			items: optional(listOf(repoFullName(), "the repos to drop, as owner/repo names; leave out to drop every repo not yet drawn")),
			scrubToken
		}
	},
	{
		action: "session_open",
		budget: "reservation",
		description:
			"Consume an open reservation and open the chain's next session, with a single-use code from the gh-broker SCRUB authenticator entry. The first session of a chain also takes the snapshot.",
		args: {
			reservationId: text(),
			session: reservedSession,
			scrubToken,
			otp: code("one code from the gh-broker SCRUB entry, only for this call")
		}
	},
	{
		action: "repo_delete",
		budget: "reservation",
		description:
			"Consume a delete reservation and delete the chain's source repo, with a single-use code from the gh-broker SCRUB entry. Runs only in the moved-out phase with zero issues.",
		args: {
			reservationId: text(),
			session: reservedSession,
			scrubToken,
			otp: code("one code from the gh-broker SCRUB entry, only for this call")
		}
	},
	{
		action: "npm_ack",
		budget: "reservation",
		description:
			"Consume an npm_ack reservation and record that the repo's npm provenance is acknowledged, with a single-use code from the gh-broker SCRUB entry. Runs only in the moved-out phase.",
		args: {
			reservationId: text(),
			session: reservedSession,
			scrubToken,
			otp: code("one code from the gh-broker SCRUB entry, only for this call")
		}
	},
	{
		action: "session_close",
		budget: null,
		description:
			"Close the caller's live session in this chain, so a continuation doesn't wait out the clock. With several live sessions, name the chain's repo to disambiguate.",
		args: { repo: optional(text("the chain's repo (owner/repo), when several of your chains have live sessions")), scrubToken }
	},
	{
		action: "session_status",
		budget: null,
		description:
			"Report the caller's chains: phase, each budget used and remaining, the expiry, nextNumber/maxNumber and the snapshot as counts and kinds only, plus any halts (kind and reason), any unresolved transfer records (transfer records whose outcome isn't settled yet; the next `issue_transfer_out` or `abort` settles them, and refuses, naming root's `resolve`, only if it can't; the delete refuses while any remain; not halts), whether the npm ack is recorded and for which packages, and the recreated repo's id once the create is proven. No OTP, no token; works under the hard lock. To take over a scrub whose agent or key is gone, make a key of your own, in a file only you can read: (umask 077; set -C; head -c 32 /dev/urandom | base64 | tr -d '\\n' > ~/.scrub-key). \"sha256sum ~/.scrub-key\" gives its hash. Give the owner this one line to run, and never the key: sudo gh-broker scrub hand-over OWNER/REPO --agent YOUR-USER --key HASH. Then session_status shows the scrub, and a continuation (reserve, kind \"open\", continuation: true) goes on with one code. The key is your scrubToken from then on.",
		args: {}
	},
	{
		action: "pending",
		budget: null,
		description:
			"Report the single reservation slot: who holds it and when it expires. With the right scrub token the holder's reservation id comes back, so an agent whose reserve response was lost can cancel it. No OTP; works under the hard lock.",
		args: { scrubToken: optional(scrubToken) }
	},
	{
		action: "issue_search",
		budget: null,
		description:
			'Search every issue\'s title, text and comments, their earlier versions and earlier titles for the values to be removed, and say by number what holds one. The first call sends "words" (nothing to search for is an empty list with a "reason"); later calls leave them out. It works about a minute a call: call it again until all are searched. No code and no budget.',
		args: {
			words: optional(
				listOf(
					text(undefined, { empty: true }),
					"the values to be removed, one each: at most 100, each of 4 to 100 characters with that many letters or digits",
					{ empty: true }
				)
			),
			reason: optional(text('why there is nothing to search for; only with an empty "words" list')),
			scrubToken
		}
	},
	{
		action: "search_words",
		budget: null,
		description:
			"For the command gh-broker search only: run that, don't call this yourself. The answer holds the listed words, and a call of your own puts them in your transcript.",
		args: { repo: repoFullName(), scrubToken }
	},
	{
		action: "search_report",
		budget: null,
		description: "For the command gh-broker search only, which sends what it found in a fresh clone. Don't write a report by hand.",
		args: { repo: repoFullName(), report: anyObject(), scrubToken }
	},
	{
		action: "repo_create",
		budget: "create",
		description:
			"Recreate the chain's canonical name after the delete: private, Actions disabled, discussions off, Dependabot security updates and vulnerability alerts off, issues on. Records the new id and sets nextNumber to 1.",
		args: { scrubToken }
	},
	{
		action: "settings_snapshot",
		budget: "snapshot",
		description:
			"Retake the snapshot, replacing it only on a full success. Also takes the first one for a chain that was opened without it (an open whose snapshot read failed). It ends an approval of this repo's delete that was given before: reserve the delete again. Refused once a delete is recorded; the access-granting kinds keep the intersection with the open-time snapshot.",
		args: { scrubToken }
	},
	{
		action: "settings_restore",
		budget: "settings",
		description:
			"Apply snapshot kinds, with no values: labels and milestones after the create, default_branch after the push, the access-granting kinds only after the onboarding run concluded success, and actions last.",
		args: {
			kinds: listOf(oneOf(RESTORE_KINDS), "the snapshot kinds to apply, required and non-empty; any other name is refused", {
				minItems: 1,
				unique: true
			}),
			scrubToken
		}
	},
	{
		action: "settings_diff",
		budget: null,
		description:
			"Compare the live settings with the snapshot, never showing a value. `diff`: match or mismatch per kind the restore sets. `settings`: match, differs or unread for each other saved setting; unread means it couldn't be compared, not that it is equal. `hand`: the names of those that differ or are unread, to be checked and set by hand. `refs`: the old repo's branches and tags that the new one lacks, by name only; the commits aren't compared. Changes nothing on GitHub.",
		args: { scrubToken }
	},
	{
		action: "holding_labels",
		budget: "holdingMeta",
		description:
			"Create the snapshot's labels and milestones that the holding repo lacks. Create-if-absent only, on holding, with the lock held.",
		args: { scrubToken }
	},
	{
		action: "issue_transfer_out",
		budget: "transfersOut",
		description:
			"Transfer the session repo's issues to holding, one per call, recording node id to original number. Moves the chain to moved-out once the repo has zero issues.",
		args: { scrubToken }
	},
	{
		action: "issue_transfer_back",
		budget: "transfersBack",
		description:
			"Transfer one in-holding issue back to the recreated repo, landing on nextNumber. A landed number that doesn't match halts the chain (root resumes it with --accept-shift).",
		args: { originalNumber: wholeNumber("the original number of the issue to transfer back, a positive integer"), scrubToken }
	},
	{
		action: "issue_rebuild",
		budget: "rebuilds",
		description:
			"Recreate one issue as a new issue in the recreated repo (issues with leaks are rebuilt, never transferred back). The broker appends its own hidden marker and checks the landed number.",
		args: {
			original_number: wholeNumber("the original issue number this rebuild recreates, a positive integer"),
			title: text("the rebuilt issue's title"),
			body: text("the rebuilt issue's body; the broker appends its own hidden marker", { empty: true }),
			scrubToken
		}
	},
	{
		action: "comment_rebuild",
		budget: "rebuildComments",
		description:
			"Recreate one comment on an issue this chain rebuilt. Each comment carries a hidden marker, so a retry after an uncertain outcome checks for it instead of posting a duplicate.",
		args: {
			issue_number: wholeNumber("the original number of the rebuilt issue, a positive integer"),
			comment: wholeNumber(
				"the original comment's id, a positive integer; the hidden marker keys on it, so a retry finds the comment it already posted",
				{ what: 'the original "comment" id' }
			),
			body: text("the comment's text"),
			scrubToken
		}
	},
	{
		action: "placeholder_create",
		budget: "placeholders",
		description:
			"Create a placeholder issue so a PR's number isn't reused: only when nextNumber has no moved-out node, and never past the highest number the chain must preserve. Takes no title: the broker writes it. On a pull request's number send kind \"pull\": it makes a closed notice issue that stays, or closes one that is still open.",
		args: {
			kind: optional({
				...oneOf(["pull"], "for a number that was a pull request's"),
				fault: (_value, name) => `"${name}" is "pull" or left out`
			}),
			scrubToken
		}
	},
	{
		action: "placeholder_delete",
		budget: "placeholderDeletes",
		description:
			"Delete one placeholder this chain created (no comments, no user content edits). All placeholders must be gone before the chain reaches walked.",
		args: { node: text("the placeholder's node id"), scrubToken }
	},
	{
		action: "holding_delete",
		budget: "holdingDeletes",
		description:
			"Delete one rebuilt issue's original from holding, after archiving it (title, body, comments, labels, state, timestamps) into the chain's archive file.",
		args: { node: text("the original issue's node id in holding"), scrubToken }
	},
	{
		action: "relink",
		budget: "relinks",
		description:
			"Re-apply one relation on a rebuilt or transferred-back issue, named by its original number. sub_issue, issue_type, labels and milestone take a value. state (rebuilt issues only, from the archive), lock and pin (from the snapshot's per-issue state) take none, and lock and pin refuse one.",
		args: {
			original: wholeNumber("the original number of the issue, a positive integer"),
			field: oneOf(["sub_issue", "issue_type", "labels", "milestone", "state", "lock", "pin"]),
			value: optional(
				anyValue(
					"required for sub_issue (the child's original number; original is the parent), issue_type (the type's name), labels (a non-empty array of label names) and milestone (the milestone's title); state, lock and pin take no value, and lock and pin refuse one"
				)
			),
			scrubToken
		},
		common: ["original", "field", "scrubToken"],
		choose: {
			by: "field",
			cases: {
				sub_issue: { takes: ["value"], forms: { value: wholeNumber() } },
				issue_type: { takes: ["value"], forms: { value: text() } },
				labels: { takes: ["value"], forms: { value: listOf(text()) } },
				milestone: { takes: ["value"], forms: { value: text() } },
				state: { takes: [], refuses: { value: "relink state takes no value — the state comes from the archive" } },
				lock: { takes: [], refuses: { value: "relink lock takes no value — the snapshot's per-issue state is the only source" } },
				pin: { takes: [], refuses: { value: "relink pin takes no value — the snapshot's per-issue state is the only source" } }
			}
		}
	},
	{
		action: "issue_edit",
		budget: "edits",
		description:
			"Edit a transferred-back issue's or its comment's text, only to swap same-length hex tokens that resolve to commits in the new repo (SHA remapping). Any other change is refused.",
		args: {
			issue: wholeNumber("the original number of the transferred-back issue"),
			comment: optional(
				wholeNumber(
					"the comment's id in the recreated repo, for a comment edit; it must be a number, and with none the issue's own text is edited",
					{ what: "the comment's id" }
				)
			),
			body: text("the new text, the old one with same-length hex tokens swapped"),
			scrubToken
		}
	},
	{
		action: "secret_access",
		budget: "secretAccess",
		description:
			"Add the recreated repo's id to the org Actions secrets, org Dependabot secrets and org variables whose selected-repos list held the old id. Never touches values; a gone secret or variable is recorded as done.",
		args: { scrubToken }
	},
	{
		action: "dispatch",
		budget: "dispatches",
		description:
			"Dispatch one configured workflow entry: the repo, workflow and ref (the repo's default branch) are the config's, only the config's allowlisted inputs and values are sent, the input naming the session repo must match it exactly, and only a run id the dispatch returns binds the run. The onboarding run counts only when it is sent with inputs { dry_run: \"false\" }: a dry run, or a dispatch that leaves dry_run out, never does.",
		args: {
			entry: text("the config.scrub.dispatch entry's workflow"),
			inputs: optional(
				inputTexts(
					'optional workflow inputs by name, e.g. { "dry_run": "false" }; each name and value must be in the entry\'s allowlist, values are sent as strings, and the input naming the session repo must equal it exactly when sent; left out, the broker fills it in with the session repo'
				)
			),
			scrubToken
		}
	},
	{
		action: "restore_waive",
		budget: null,
		description:
			"Waive one snapshot item's restore, per item, and only when the broker itself saw that restore fail with a recorded 404 or 422. Listed in manual.md.",
		args: {
			kind: oneOf([...RESTORE_KINDS, "secret_access"], "the snapshot kind the item belongs to, e.g. labels or environments"),
			item: text("the item's name as the restore recorded its failure"),
			reason: text("why the restore is waived; it is written into manual.md"),
			scrubToken
		}
	},
	{
		action: "abort",
		budget: "abortTransfers",
		description:
			"Before any delete is attempted: transfer every in-holding issue back to the source repo and write the manual mapping. Returned issues get new numbers, so #N references break — the open reservation says so.",
		args: { scrubToken }
	},
	{
		action: "finish",
		budget: null,
		description:
			"Close the chain: refused unless every moved-out node is transferred back or rebuilt, no placeholder remains, every restore item is applied or waived, secret_access has run, and the onboarding run concluded success. The answer starts with `refs` when branches or tags of the old repo are missing in the new one, or couldn't be compared: push those that weren't left out on purpose. It doesn't stop the finish. `settings` says what the last settings_diff found, or that none ran since the last restore.",
		args: { scrubToken }
	},
	{
		action: "lock_release",
		budget: null,
		description:
			"Release the scrub's lock on the holding repo: refused while holding has issues or any chain of the scrub is unfinished. An abandoned scrub's lock is cleared by root.",
		args: { scrubToken }
	}
];

/** The list as the help action serves it. */
export const SCRUB_ACTIONS: readonly ScrubActionDecl[] = SCRUB_LIST.map((entry) => ({
	action: entry.action,
	budget: entry.budget,
	description: entry.description,
	schema: helpSchema(entry)
}));

/** The action names in {@link SCRUB_ACTIONS}, for the dispatcher and config checks. */
export const SCRUB_ACTION_NAMES: ReadonlySet<string> = new Set(SCRUB_ACTIONS.map((a) => a.action));

/**
 * The budget vocabulary (design #291 §4): every budget an action spends. A reserve's
 * budgets must name exactly these — an unknown name is a plan the broker can't check.
 */
export const SCRUB_BUDGETS: ReadonlySet<string> = new Set(
	SCRUB_ACTIONS.map((a) => a.budget).filter((b): b is string => b !== null && b !== "reservation")
);

/** The scrub tool's own schema: one flat object with every argument of the list, only `action` required. */
export const SCRUB_SCHEMA: ToolInputSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		[SCRUB_ACTION_ARG]: {
			type: "string",
			enum: [...SCRUB_LIST.map((entry) => entry.action), "help"],
			description: 'the scrub action to run; scrub({ action: "help" }) lists every action with its schema and budget'
		},
		...advertisedProperties(SCRUB_LIST)
	},
	required: [SCRUB_ACTION_ARG]
};

export const SCRUB_DESCRIPTION =
	"Run one repo-scrub step — the broker's only path to moving a repo's issues into holding, deleting and recreating the repo, and restoring it. One action per call; help lists every action with its schema and budget. The risky steps each carry their own single-use code from the gh-broker SCRUB authenticator entry, bound to a reservation the user can see; the user gives one code per reserve call, only in reply to it. Served only on the sockets of the users config.scrub.agents lists.";
