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
const token = {
	scrubToken: { type: "string", description: "the scrub token the CLI keeps in <state>/<scrub-id>/lock.json" }
} as const;

/**
 * One schema entry per action, in the order the design's action tables list them. Actions
 * whose argument shapes later slices settle carry the token plus the fields the design
 * names; the help output is the contract those slices refine.
 */
export const SCRUB_ACTIONS: readonly ScrubActionDecl[] = [
	{
		action: "reserve",
		budget: null,
		description:
			'Open the single reservation slot for one consuming call: kind "open" (session_open), "delete" (repo_delete) or "npm_ack" (npm_ack), or kind "batch" for one step over a list of repos (batch_approve). No OTP. The arguments are the user\'s view — the broker reads the destruction set itself, and the result tells the user to give ONE code from the gh-broker SCRUB authenticator entry for this call. Kinds "open", "delete" and "npm_ack" name their one repo in owner and repo; kind "batch" names its repos in items and ignores owner and repo. Beyond kind, session and scrubToken: kind "open" also needs scrubId and budgets; kind "npm_ack" also needs packages; kind "delete" needs nothing more; kind "batch" needs step, scrubId and items. The session name matches [A-Za-z0-9._-]{1,64}.',
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				kind: { type: "string", enum: ["open", "delete", "npm_ack", "batch"], description: "which consuming call this reservation backs" },
				owner: {
					type: "string",
					description:
						'the repo owner as the reservation should show it; required for kinds "open", "delete" and "npm_ack", unused for "batch"'
				},
				repo: {
					type: "string",
					description:
						'the repo name as the reservation should show it; required for kinds "open", "delete" and "npm_ack", unused for "batch"'
				},
				session: {
					type: "string",
					description:
						"this Claude Code session's name, shown to the user as self-reported; letters, digits, dot, underscore and hyphen, 1 to 64 characters"
				},
				...token,
				scrubId: {
					type: "string",
					description:
						'kind "open": the scrub id, required (the CLI generates it); kind "batch": the scrub id the approval opens or extends, required; unused for "delete" and "npm_ack"'
				},
				budgets: {
					type: "object",
					description:
						'kind "open": required; one non-negative integer per budget name, their sum ≤ maxOps (an empty object asks for none); unused for the other kinds'
				},
				continuation: {
					type: "boolean",
					description: 'kind "open": true when this opens a continuation session of an existing chain; a batch refuses it'
				},
				accept: {
					type: "array",
					items: { type: "string", enum: ["release.tags"] },
					description:
						'kinds "open" (not a continuation, which needs none) and "delete": losses the call takes on, shown in the approval. "release.tags": the tags of immutable releases can never be used again under the repo name. A batch names it per item.'
				},
				pulls: {
					type: "object",
					description:
						'kind "delete": needed when the repo has pull requests; { saved: how many you saved }, equal to GitHub\'s count (a batch lists it per item instead)'
				},
				packages: {
					type: "array",
					items: { type: "string" },
					description:
						'kind "npm_ack": required, non-empty; the npm package names the ack covers, and the list must include every package with a provenance-attested version on the registry (a batch lists them per item instead)'
				},
				step: {
					type: "string",
					enum: ["open", "delete", "npm_ack"],
					description: 'kind "batch": the one step type the approval covers, required'
				},
				items: {
					type: "array",
					minItems: 1,
					description:
						'kind "batch": the repos the approval covers, required and non-empty (at most scrub.batchMaxRepos). For step "open" each item may carry budgets (as for kind "open"); for step "npm_ack" each item needs packages.',
					items: {
						type: "object",
						additionalProperties: false,
						properties: {
							owner: { type: "string", description: "the repo owner" },
							repo: { type: "string", description: "the repo name" },
							accept: { type: "array", items: { type: "string", enum: ["release.tags"] }, description: 'as "accept" above' },
							budgets: { type: "object", description: 'step "open": one non-negative integer per budget name, their sum ≤ maxOps' },
							pulls: { type: "object", description: 'step "delete": { saved: n } when the repo has pull requests' },
							packages: {
								type: "array",
								items: { type: "string" },
								description:
									'step "npm_ack": the packages the ack covers, non-empty, including every package with a provenance-attested version on the registry'
							}
						},
						required: ["owner", "repo"]
					}
				}
			},
			required: ["kind", "session", "scrubToken"],
			allOf: [
				{
					if: { properties: { kind: { const: "batch" } }, required: ["kind"] },
					then: { required: ["scrubId", "step", "items"] },
					else: { required: ["owner", "repo"] }
				},
				{
					if: { properties: { kind: { const: "open" } }, required: ["kind"] },
					then: { required: ["scrubId", "budgets"] }
				},
				{
					if: { properties: { kind: { const: "npm_ack" } }, required: ["kind"] },
					then: { required: ["packages"] }
				}
			]
		}
	},
	{
		action: "cancel",
		budget: null,
		description:
			"Withdraw the pending reservation. The slot stays held until the reservation's original expiry, then the cooldown runs — every reservation the user has seen holds the slot that long.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: { reservationId: { type: "string", description: "the id the reserve result showed" }, ...token },
			required: ["reservationId", "scrubToken"]
		}
	},
	{
		action: "batch_approve",
		budget: "reservation",
		description:
			"Consume a batch reservation and approve its step for every listed repo at once, with a single-use code from the gh-broker SCRUB entry. The broker re-checks every repo first; the result carries the grantId that batch_draw and batch_cancel take.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				reservationId: { type: "string", description: "the id the batch reserve result showed" },
				otp: { type: "string", description: "one code from the gh-broker SCRUB entry, only for this call" },
				session: {
					type: "string",
					description: "the exact session name the reserve was made with (the binding is connection + session + token)"
				},
				...token
			},
			required: ["reservationId", "otp", "session", "scrubToken"]
		}
	},
	{
		action: "batch_draw",
		budget: null,
		description:
			"Run an approved batch's step for one repo, with no code. One call per repo; a repo already drawn is not run again. Needs the approving connection, the grant's own session name and the scrub token: a draw from another connection or under another session name ends the whole grant (every repo not yet drawn is dropped, no chain is halted).",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				grantId: { type: "string", description: "the grant batch_approve returned" },
				owner: { type: "string", description: "the owner of the repo to draw, as listed in the batch" },
				repo: { type: "string", description: "the name of the repo to draw, as listed in the batch" },
				session: { type: "string", description: "the session name the batch was approved for" },
				...token
			},
			required: ["grantId", "owner", "repo", "session", "scrubToken"]
		}
	},
	{
		action: "batch_cancel",
		budget: null,
		description:
			"Drop the repos of an approved batch that have not been drawn yet: the named ones, or all of them when items is left out. The grant ends once nothing in it is left to draw. Must come from the approving connection under the approving session name; from another it is refused and the grant stays as it was.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				grantId: { type: "string", description: "the grant batch_approve returned" },
				session: { type: "string", description: "the session name the batch was approved for" },
				items: {
					type: "array",
					items: { type: "string" },
					description: "the repos to drop, as owner/repo names; leave out to drop every repo not yet drawn"
				},
				...token
			},
			required: ["grantId", "session", "scrubToken"]
		}
	},
	{
		action: "session_open",
		budget: "reservation",
		description:
			"Consume an open reservation and open the chain's next session, with a single-use code from the gh-broker SCRUB authenticator entry. The first session of a chain also takes the snapshot.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				reservationId: { type: "string" },
				otp: { type: "string", description: "one code from the gh-broker SCRUB entry, only for this call" },
				session: {
					type: "string",
					description: "the exact session name the reserve was made with (the binding is connection + session + token)"
				},
				...token
			},
			required: ["reservationId", "otp", "session", "scrubToken"]
		}
	},
	{
		action: "repo_delete",
		budget: "reservation",
		description:
			"Consume a delete reservation and delete the chain's source repo, with a single-use code from the gh-broker SCRUB entry. Runs only in the moved-out phase with zero issues.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				reservationId: { type: "string" },
				otp: { type: "string", description: "one code from the gh-broker SCRUB entry, only for this call" },
				session: {
					type: "string",
					description: "the exact session name the reserve was made with (the binding is connection + session + token)"
				},
				...token
			},
			required: ["reservationId", "otp", "session", "scrubToken"]
		}
	},
	{
		action: "npm_ack",
		budget: "reservation",
		description:
			"Consume an npm_ack reservation and record that the repo's npm provenance is acknowledged, with a single-use code from the gh-broker SCRUB entry. Runs only in the moved-out phase.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				reservationId: { type: "string" },
				otp: { type: "string", description: "one code from the gh-broker SCRUB entry, only for this call" },
				session: {
					type: "string",
					description: "the exact session name the reserve was made with (the binding is connection + session + token)"
				},
				...token
			},
			required: ["reservationId", "otp", "session", "scrubToken"]
		}
	},
	{
		action: "session_close",
		budget: null,
		description:
			"Close the caller's live session in this chain, so a continuation doesn't wait out the clock. With several live sessions, name the chain's repo to disambiguate.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				repo: { type: "string", description: "the chain's repo (owner/repo), when several of your chains have live sessions" },
				...token
			},
			required: ["scrubToken"]
		}
	},
	{
		action: "session_status",
		budget: null,
		description:
			"Report the caller's chains: phase, each budget used and remaining, the expiry, nextNumber/maxNumber and the snapshot as counts and kinds only, plus any halts (kind and reason), any unresolved transfer records (transfer records whose outcome isn't settled yet; the next `issue_transfer_out` or `abort` settles them, and refuses, naming root's `resolve`, only if it can't; the delete refuses while any remain; not halts), whether the npm ack is recorded and for which packages, and the recreated repo's id once the create is proven. No OTP, no token; works under the hard lock.",
		schema: { type: "object", additionalProperties: false, properties: {} }
	},
	{
		action: "pending",
		budget: null,
		description:
			"Report the single reservation slot: who holds it and when it expires. With the right scrub token the holder's reservation id comes back, so an agent whose reserve response was lost can cancel it. No OTP; works under the hard lock.",
		schema: { type: "object", additionalProperties: false, properties: { ...token } }
	},
	{
		action: "repo_create",
		budget: "create",
		description:
			"Recreate the chain's canonical name after the delete: private, Actions disabled, discussions off, Dependabot security updates and vulnerability alerts off, issues on. Records the new id and sets nextNumber to 1.",
		schema: { type: "object", additionalProperties: false, properties: { ...token }, required: ["scrubToken"] }
	},
	{
		action: "settings_snapshot",
		budget: "snapshot",
		description:
			"Retake the snapshot, replacing it only on a full success. Also takes the first one for a chain that was opened without it (an open whose snapshot read failed). Refused once a delete is recorded; the access-granting kinds keep the intersection with the open-time snapshot.",
		schema: { type: "object", additionalProperties: false, properties: { ...token }, required: ["scrubToken"] }
	},
	{
		action: "settings_restore",
		budget: "settings",
		description:
			"Apply snapshot kinds, with no values: labels and milestones after the create, default_branch after the push, the access-granting kinds only after the onboarding run concluded success, and actions last.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				kinds: {
					type: "array",
					minItems: 1,
					items: {
						type: "string",
						enum: [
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
						]
					},
					description: "the snapshot kinds to apply, required and non-empty; any other name is refused"
				},
				...token
			},
			required: ["kinds", "scrubToken"]
		}
	},
	{
		action: "settings_diff",
		budget: null,
		description: "Compare the live settings with the snapshot: match or mismatch per kind, never values.",
		schema: { type: "object", additionalProperties: false, properties: { ...token }, required: ["scrubToken"] }
	},
	{
		action: "holding_labels",
		budget: "holdingMeta",
		description:
			"Create the snapshot's labels and milestones that the holding repo lacks. Create-if-absent only, on holding, with the lock held.",
		schema: { type: "object", additionalProperties: false, properties: { ...token }, required: ["scrubToken"] }
	},
	{
		action: "issue_transfer_out",
		budget: "transfersOut",
		description:
			"Transfer the session repo's issues to holding, one per call, recording node id to original number. Moves the chain to moved-out once the repo has zero issues.",
		schema: { type: "object", additionalProperties: false, properties: { ...token }, required: ["scrubToken"] }
	},
	{
		action: "issue_transfer_back",
		budget: "transfersBack",
		description:
			"Transfer one in-holding issue back to the recreated repo, landing on nextNumber. A landed number that doesn't match halts the chain (root resumes it with --accept-shift).",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				originalNumber: { type: "integer", description: "the original number of the issue to transfer back, a positive integer" },
				...token
			},
			required: ["originalNumber", "scrubToken"]
		}
	},
	{
		action: "issue_rebuild",
		budget: "rebuilds",
		description:
			"Recreate one issue as a new issue in the recreated repo (issues with leaks are rebuilt, never transferred back). The broker appends its own hidden marker and checks the landed number.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				original_number: { type: "integer", description: "the original issue number this rebuild recreates, a positive integer" },
				title: { type: "string", description: "the rebuilt issue's title" },
				body: { type: "string", description: "the rebuilt issue's body; the broker appends its own hidden marker" },
				...token
			},
			required: ["original_number", "title", "body", "scrubToken"]
		}
	},
	{
		action: "comment_rebuild",
		budget: "rebuildComments",
		description:
			"Recreate one comment on an issue this chain rebuilt. Each comment carries a hidden marker, so a retry after an uncertain outcome checks for it instead of posting a duplicate.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				issue_number: { type: "integer", description: "the original number of the rebuilt issue, a positive integer" },
				comment: {
					type: "integer",
					description:
						"the original comment's id, a positive integer; the hidden marker keys on it, so a retry finds the comment it already posted"
				},
				body: { type: "string", description: "the comment's text" },
				...token
			},
			required: ["issue_number", "comment", "body", "scrubToken"]
		}
	},
	{
		action: "placeholder_create",
		budget: "placeholders",
		description:
			"Create a placeholder issue so a PR's number isn't reused: only when nextNumber has no moved-out node, and never past the highest number the chain must preserve. Takes no title: the broker writes it. On a pull request's number send kind \"pull\": it makes a closed notice issue that stays, or closes one that is still open.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: { kind: { type: "string", enum: ["pull"], description: "for a number that was a pull request's" }, ...token },
			required: ["scrubToken"]
		}
	},
	{
		action: "placeholder_delete",
		budget: "placeholderDeletes",
		description:
			"Delete one placeholder this chain created (no comments, no user content edits). All placeholders must be gone before the chain reaches walked.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: { node: { type: "string", description: "the placeholder's node id" }, ...token },
			required: ["node", "scrubToken"]
		}
	},
	{
		action: "holding_delete",
		budget: "holdingDeletes",
		description:
			"Delete one rebuilt issue's original from holding, after archiving it (title, body, comments, labels, state, timestamps) into the chain's archive file.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: { node: { type: "string", description: "the original issue's node id in holding" }, ...token },
			required: ["node", "scrubToken"]
		}
	},
	{
		action: "relink",
		budget: "relinks",
		description:
			"Re-apply one relation on a rebuilt or transferred-back issue, named by its original number. sub_issue, issue_type, labels and milestone take a value. state (rebuilt issues only, from the archive), lock and pin (from the snapshot's per-issue state) take none, and lock and pin refuse one.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				original: { type: "integer", description: "the original number of the issue, a positive integer" },
				field: { type: "string", enum: ["sub_issue", "issue_type", "labels", "milestone", "state", "lock", "pin"] },
				value: {
					description:
						"required for sub_issue (the child's original number; original is the parent), issue_type (the type's name), labels (a non-empty array of label names) and milestone (the milestone's title); state, lock and pin take no value, and lock and pin refuse one"
				},
				...token
			},
			required: ["original", "field", "scrubToken"],
			allOf: [
				{
					if: { properties: { field: { enum: ["sub_issue", "issue_type", "labels", "milestone"] } }, required: ["field"] },
					then: { required: ["value"] }
				}
			]
		}
	},
	{
		action: "issue_edit",
		budget: "edits",
		description:
			"Edit a transferred-back issue's or its comment's text, only to swap same-length hex tokens that resolve to commits in the new repo (SHA remapping). Any other change is refused.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				issue: { type: "integer", description: "the original number of the transferred-back issue" },
				comment: {
					type: "integer",
					description:
						"the comment's id in the recreated repo, for a comment edit; it must be a number, and with none the issue's own text is edited"
				},
				body: { type: "string", description: "the new text, the old one with same-length hex tokens swapped" },
				...token
			},
			required: ["issue", "body", "scrubToken"]
		}
	},
	{
		action: "secret_access",
		budget: "secretAccess",
		description:
			"Add the recreated repo's id to the org Actions secrets, org Dependabot secrets and org variables whose selected-repos list held the old id. Never touches values; a gone secret or variable is recorded as done.",
		schema: { type: "object", additionalProperties: false, properties: { ...token }, required: ["scrubToken"] }
	},
	{
		action: "dispatch",
		budget: "dispatches",
		description:
			"Dispatch one configured workflow entry: the repo, workflow and ref (the repo's default branch) are the config's, only the config's allowlisted inputs and values are sent, the input naming the session repo must match it exactly, and only a run id the dispatch returns binds the run. The onboarding run counts only when it is sent with inputs { dry_run: \"false\" }: a dry run, or a dispatch that leaves dry_run out, never does.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				entry: { type: "string", description: "the config.scrub.dispatch entry's workflow" },
				inputs: {
					type: "object",
					description:
						'optional workflow inputs by name, e.g. { "dry_run": "false" }; each name and value must be in the entry\'s allowlist, values are sent as strings, and the input naming the session repo must equal it exactly when sent; left out, the broker fills it in with the session repo'
				},
				...token
			},
			required: ["entry", "scrubToken"]
		}
	},
	{
		action: "restore_waive",
		budget: null,
		description:
			"Waive one snapshot item's restore, per item, and only when the broker itself saw that restore fail with a recorded 404 or 422. Listed in manual.md.",
		schema: {
			type: "object",
			additionalProperties: false,
			properties: {
				kind: { type: "string", description: "the snapshot kind the item belongs to, e.g. labels or environments" },
				item: { type: "string", description: "the item's name as the restore recorded its failure" },
				reason: { type: "string", description: "why the restore is waived; it is written into manual.md" },
				...token
			},
			required: ["kind", "item", "reason", "scrubToken"]
		}
	},
	{
		action: "abort",
		budget: "abortTransfers",
		description:
			"Before any delete is attempted: transfer every in-holding issue back to the source repo and write the manual mapping. Returned issues get new numbers, so #N references break — the open reservation says so.",
		schema: { type: "object", additionalProperties: false, properties: { ...token }, required: ["scrubToken"] }
	},
	{
		action: "finish",
		budget: null,
		description:
			"Close the chain: refused unless every moved-out node is transferred back or rebuilt, no placeholder remains, every restore item is applied or waived, secret_access has run, and the onboarding run concluded success.",
		schema: { type: "object", additionalProperties: false, properties: { ...token }, required: ["scrubToken"] }
	},
	{
		action: "lock_release",
		budget: null,
		description:
			"Release the scrub's lock on the holding repo: refused while holding has issues or any chain of the scrub is unfinished. An abandoned scrub's lock is cleared by root.",
		schema: { type: "object", additionalProperties: false, properties: { ...token }, required: ["scrubToken"] }
	}
];

/** The action names in {@link SCRUB_ACTIONS}, for the dispatcher and config checks. */
export const SCRUB_ACTION_NAMES: ReadonlySet<string> = new Set(SCRUB_ACTIONS.map((a) => a.action));

/**
 * The budget vocabulary (design #291 §4): every budget an action spends. A reserve's
 * budgets must name exactly these — an unknown name is a plan the broker can't check.
 */
export const SCRUB_BUDGETS: ReadonlySet<string> = new Set(
	SCRUB_ACTIONS.map((a) => a.budget).filter((b): b is string => b !== null && b !== "reservation")
);

/** The scrub tool's own schema: every action names itself in `action`. */
export const SCRUB_SCHEMA: ToolInputSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		[SCRUB_ACTION_ARG]: {
			type: "string",
			description: 'the scrub action to run; scrub({ action: "help" }) lists every action with its schema and budget'
		}
	},
	required: [SCRUB_ACTION_ARG]
};

export const SCRUB_DESCRIPTION =
	"Run one repo-scrub step — the broker's only path to moving a repo's issues into holding, deleting and recreating the repo, and restoring it. One action per call; help lists every action with its schema and budget. The risky steps each carry their own single-use code from the gh-broker SCRUB authenticator entry, bound to a reservation the user can see; the user gives one code per reserve call, only in reply to it. Served only on the sockets of the users config.scrub.agents lists.";
