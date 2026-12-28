/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/settings.ts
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

/** The settings of a repo, one entry each: those a scrub brings back, and those it so far only reads. */

import type { Octokit } from "@octokit/core";
import { branchesAndTags, readRefs } from "./refs.ts";
import {
	errMessage,
	errStatus,
	fullList,
	gql,
	gqlEntries,
	gqlObject,
	isRecord,
	recordsOf,
	req,
	UnknownForm,
	TooLong,
	isTextForJson,
	variableId,
	VARIABLE_PAGES,
	whyUnread,
	withSignal,
	type Endpoints,
	type ListSpec,
	type RowOf,
	type Unread
} from "./rest.ts";

/** What an entry reads with. */
export interface Reads {
	/** A whole list, or a throw. */
	list<R extends keyof Endpoints>(
		route: R,
		params: Endpoints[R]["parameters"],
		spec: ListSpec
	): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/** The client calls the entries write with. `ScrubGithub` has them by extending this. */
export interface SettingWriter {
	addCollaborator(fullName: string, username: string, permission: string): Promise<void>;
	addTeam(org: string, slug: string, owner: string, repo: string, permission: string): Promise<void>;
}

/** One item to write, or why it can't be. The reason isn't saved yet: a failure is recorded with item and status only. */
export type Write = { item: string; send: (gh: SettingWriter) => Promise<unknown> } | { item: string; refused: string };

export interface Setting {
	read(at: { owner: string; repo: string }, reads: Reads): Promise<unknown>;
	/** The item names of a saved value. Throws when it can't be read. */
	items(saved: unknown): string[];
	/** Whether two values of the whole kind are the same setting. */
	same(saved: unknown, now: unknown): boolean;
	write(at: { fullName: string }, saved: unknown): Write[];
}

/** The rows one snapshot kind holds. A kind or an inner list that is absent is empty. One that
 * is present but is not a list of objects, or has a row without its name (`nameKey`), makes the
 * snapshot unreadable: it throws, so a malformed kind can never be counted as an empty one and
 * the restore reported complete over it. */
export function snapshotRows(kind: string, value: unknown, nameKey?: string): Array<Record<string, unknown>> {
	if (value === undefined) return [];
	const rows = recordsOf(value);
	const whole = Array.isArray(value) && rows.length === value.length;
	if (!whole || (nameKey !== undefined && !rows.every((row) => typeof row[nameKey] === "string" && row[nameKey] !== "")))
		throw new Error(`the snapshot's ${kind} cannot be read — nothing is counted as restored`);
	return rows;
}

/** GitHub's `role_name` and `permission` words as the two grant calls take them:
 * https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator
 * The order is the roles' height, lowest first: {@link LEVELS} takes it from here. */
const LADDER: ReadonlyMap<string, string> = new Map<string, string>([
	["pull", "pull"],
	["read", "pull"],
	["triage", "triage"],
	["triage_plus", "triage_plus"],
	["push", "push"],
	["write", "push"],
	["maintain", "maintain"],
	["admin", "admin"]
]);

type Row = Record<string, unknown>;

/** GitHub's standard roles, lowest first. */
const LEVELS: readonly string[] = [...new Set(LADDER.values())];

/**
 * An entry for a list of who has access. Only for lists where a name and a right are the whole setting: any other field
 * that differs counts as the same. The name is taken from `name` and the right from `right`, here only, so the comparison
 * and the writing can't answer either differently.
 */
function accessEntry(
	kind: string,
	name: string,
	right: (row: Row) => unknown,
	read: (at: { owner: string; repo: string }, reads: Reads) => Promise<Row[]>,
	write: (at: { fullName: string }, rows: Array<{ item: string; right: string }>) => Write[]
) {
	const named = (saved: unknown) =>
		snapshotRows(kind, saved, name).map((row) => ({ item: String(row[name]), right: String(right(row) ?? "") }));
	// Names and rights, without ids or order. What isn't a list is compared as it is.
	const form = (value: unknown): string =>
		JSON.stringify(
			Array.isArray(value)
				? recordsOf(value)
						.map((row) => ({ name: row[name] ?? null, right: right(row) ?? null }))
						.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")))
				: value
		);
	return {
		read,
		/** The field that names a row. */
		key: name,
		/** A row's role, as GitHub words it. */
		role: right,
		/** How high a row's role stands; `undefined` for one that isn't a standard role. */
		level: (row: Row): number | undefined => {
			const word = right(row);
			const standard = typeof word === "string" ? LADDER.get(word.toLowerCase()) : undefined;
			return standard === undefined ? undefined : LEVELS.indexOf(standard);
		},
		items: (saved: unknown) => named(saved).map(({ item }) => item),
		same: (saved: unknown, now: unknown) => form(saved) === form(now),
		// The rights that are no word of GitHub's ladder.
		custom: (saved: unknown) =>
			recordsOf(saved)
				.map(right)
				.filter((role): role is string => typeof role === "string" && role !== "" && !LADDER.has(role)),
		write: (at: { fullName: string }, saved: unknown) => write(at, named(saved))
	} satisfies Setting & {
		custom(saved: unknown): string[];
		key: string;
		role(row: Row): unknown;
		level(row: Row): number | undefined;
	};
}

const collaborators = accessEntry(
	"collaborators",
	"login",
	(row) => row.role_name,
	async ({ owner, repo }, reads) =>
		(await reads.list("GET /repos/{owner}/{repo}/collaborators", { owner, repo, affiliation: "direct" }, { id: (row) => row.login })).rows,
	({ fullName }, rows) =>
		rows.map(({ item, right }) => {
			// A custom repository role passes through as the permission itself; a missing one is never defaulted.
			const permission = LADDER.get(right) ?? (right || undefined);
			if (!permission) return { item, refused: "missing role_name" };
			return { item, send: (gh) => gh.addCollaborator(fullName, item, permission) };
		})
);

const teams = accessEntry(
	"teams",
	"slug",
	(row) => row.permission ?? row.role_name,
	async ({ owner, repo }, reads) => (await reads.list("GET /repos/{owner}/{repo}/teams", { owner, repo }, { id: (row) => row.slug })).rows,
	({ fullName }, rows) => {
		const [owner, repo] = fullName.split("/");
		if (!owner || !repo) return [{ item: "teams", refused: "the chain's name is not owner/repo" }];
		return rows.map(({ item, right }) => {
			const permission = LADDER.get(right);
			if (!permission) return { item, refused: `unknown permission "${right}"` };
			return { item, send: (gh) => gh.addTeam(owner, item, owner, repo, permission) };
		});
	}
);

/** The custom roles the saved lists of who has access name, each once. */
export const customRoles = (kinds: Record<string, unknown>): string[] => [
	...new Set([...collaborators.custom(kinds.collaborators), ...teams.custom(kinds.teams)])
];

/** By snapshot kind. */
export const SETTINGS = { collaborators, teams } satisfies Record<string, Setting>;

const BY_KIND = new Map<string, Setting>(Object.entries(SETTINGS));

/** The entry of a snapshot kind, for the kinds that have one. */
export const settingOf = (kind: string): Setting | undefined => BY_KIND.get(kind);

/** What the entries that are only read read with. */
export interface SettingReads extends Reads {
	get<R extends keyof Endpoints>(route: R, params: Endpoints[R]["parameters"]): Promise<{ status: number; data: unknown }>;
	/** The repo's own answer, read once. */
	repo(): Promise<Row>;
	/** What only GraphQL says about the repo, read once. */
	graph(): Promise<Row>;
	/** The data of a GraphQL query without any error. */
	query(query: string, variables: Record<string, unknown>): Promise<Row>;
}

type At = { owner: string; repo: string };

/** A permission of the scrub token, as docs/scrub.md names it. */
export type Permission =
	| "Actions"
	| "Administration"
	| "Administration: read and write"
	| "Agent variables"
	| "Code scanning alerts"
	| "Contents"
	| "Metadata"
	| "Pages";

/** What is known of one setting. An empty, off or null value says there is none; a field that is absent says nothing. */
export type Answer = { value: unknown } | { unavailable: "plan" | "visibility" } | { unread: Unread; needs?: Permission };

/** An error of GitHub's that is an answer: its status, and how its message starts. */
interface Absent {
	status: number;
	text: string;
	/** It says so only of a private repo. */
	private?: true;
	answer: Answer;
}

const isAnswerOf = (err: unknown, { status, text }: Absent): boolean => errStatus(err) === status && errMessage(err).startsWith(text);

export interface ReadSetting {
	/** GitHub has it only for repos of this visibility: the other kind isn't asked. */
	only?: "public" | "private";
	needs: Permission;
	/** Fields of the value without which GitHub didn't say. */
	required?: readonly string[];
	absent?: Absent;
	read(at: At, reads: SettingReads): Promise<unknown>;
	/** The kinds of place in a value that hold somebody GitHub doesn't name. */
	unnamed?(value: unknown): string[];
	/** The names a saved value holds, for an entry that has names. Never a value of the setting. */
	items?(value: unknown): string[];
	/** An entry that writes is a {@link Setting}, in {@link SETTINGS}. */
	write?: never;
}

type Kind = "string" | "number" | "boolean" | "array" | "texts" | "texts-or-null" | "text" | "object";
type Shape<Field extends string = string> = Partial<Record<Field, Kind>>;
/** Fields of one of GitHub's answers, so that a name it hasn't doesn't compile. */
type FieldsOf<Answered> = Shape<Extract<keyof Answered, string>>;
type Data<R extends keyof Endpoints> = Endpoints[R]["response"]["data"];

const isTexts = (value: unknown): boolean => Array.isArray(value) && value.every((member) => typeof member === "string");

/**
 * The named fields of an answer (`text` may be null). One of `must` that is missing throws. One of `may`, which GitHub's
 * schema calls optional, is left out of the value when GitHub left it out: it is unsaid, never "no". One of another type
 * throws.
 */
function pick(value: unknown, must: Shape, may: Shape = {}): Row {
	const picked: Row = {};
	for (const [field, kind] of Object.entries({ ...must, ...may })) {
		const got = isRecord(value) ? value[field] : undefined;
		if (got === undefined && field in may) continue;
		const fits =
			kind === "array"
				? Array.isArray(got)
				: kind === "texts"
					? isTexts(got)
					: kind === "texts-or-null"
						? got === null || isTexts(got)
						: kind === "text"
							? got === null || typeof got === "string"
							: typeof got === kind;
		if (!fits) throw new UnknownForm(`GitHub's answer has no usable ${field}`);
		picked[field] = got;
	}
	return picked;
}

const byId = { id: (row: Row) => row.id };

/** The `field` of every saved row of an entry. */
const rowNames = (id: string, field: string) => (value: unknown) => snapshotRows(id, value, field).map((row) => String(row[field]));

/** The routes an entry reads with the repo's name alone. */
type OneRoute =
	| "GET /repos/{owner}/{repo}/actions/permissions/workflow"
	| "GET /repos/{owner}/{repo}/actions/permissions/artifact-and-log-retention"
	| "GET /repos/{owner}/{repo}/actions/permissions/access"
	| "GET /repos/{owner}/{repo}/actions/permissions/fork-pr-workflows-private-repos"
	| "GET /repos/{owner}/{repo}/actions/permissions/fork-pr-contributor-approval"
	| "GET /repos/{owner}/{repo}/actions/oidc/customization/sub"
	| "GET /repos/{owner}/{repo}/automated-security-fixes"
	| "GET /repos/{owner}/{repo}/private-vulnerability-reporting"
	| "GET /repos/{owner}/{repo}/immutable-releases"
	| "GET /repos/{owner}/{repo}/dependabot/runner-settings";

/** One answer's fields. */
const one = <R extends OneRoute>(needs: Permission, route: R, must: FieldsOf<Data<R>>, may: FieldsOf<Data<R>> = {}): ReadSetting => ({
	needs,
	read: async (at, reads) => pick((await reads.get(route, at)).data, must, may)
});

/** The same fields of every row of a list. */
const each = <R extends "GET /repos/{owner}/{repo}/autolinks" | "GET /repos/{owner}/{repo}/keys">(
	needs: Permission,
	route: R,
	must: FieldsOf<RowOf<R>>,
	may: FieldsOf<RowOf<R>> = {},
	spec: Partial<ListSpec> = {}
): ReadSetting => ({
	needs,
	read: async (at, reads) => (await reads.list(route, at, { ...byId, ...spec })).rows.map((row) => pick(row, must, may))
});

/** Fields of the repo's answer that GitHub's schema calls optional. One that is left out keeps the entry from counting as read. */
const ofRepo = (may: FieldsOf<Data<"GET /repos/{owner}/{repo}">>): ReadSetting => ({
	needs: "Metadata",
	required: Object.keys(may),
	read: async (_at, reads) => pick(await reads.repo(), {}, may)
});
const ofGraph = (shape: Shape): ReadSetting => ({ needs: "Metadata", read: async (_at, reads) => pick(await reads.graph(), shape) });

/** GitHub answers 405 in a private repo for what only public repos have. */
const PUBLIC_ONLY: Absent = { status: 405, text: "Server Error", answer: { unavailable: "visibility" } };

const NO_PAYMENT: Absent = { status: 402, text: "Please ensure your account has a valid payment method", answer: { unavailable: "plan" } };

/** A scanning setup. One that isn't configured keeps only that: GitHub still lists the languages it finds, which a push changes. */
function setupOf(data: unknown, may: Shape): Row {
	const state = pick(data, {}, { state: "string" });
	return state.state === "not-configured" ? state : { ...state, ...pick(data, {}, may) };
}

/** GitHub answers 422 for a setting the repo's visibility has none of: it changed since the repo was read. */
const otherVisibility = (text: string): Absent => ({ status: 422, text, answer: { unavailable: "visibility" } });

/** An entry's answer that isn't a value. */
class Told extends Error {
	constructor(readonly answer: Answer) {
		super("the setting has an answer, not a value");
	}
}

/** GitHub answered, and the answer doesn't settle the question. */
/** `found`: GitHub showed that there is one. */
const unsure = (text: string, needs?: Permission, found?: true): Answer => ({
	unread: { why: "unsure", text, ...(found ? { found } : {}) },
	...(needs ? { needs } : {})
});

const RULE_FLAGS = [
	"allowsDeletions",
	"allowsForcePushes",
	"blocksCreations",
	"dismissesStaleReviews",
	"isAdminEnforced",
	"lockAllowsFetchAndMerge",
	"lockBranch",
	"requireLastPushApproval",
	"requiresApprovingReviews",
	"requiresCodeOwnerReviews",
	"requiresCommitSignatures",
	"requiresConversationResolution",
	"requiresDeployments",
	"requiresLinearHistory",
	"requiresStatusChecks",
	"requiresStrictStatusChecks",
	"restrictsPushes",
	"restrictsReviewDismissals"
];
const RULE: Shape = { pattern: "string", ...Object.fromEntries(RULE_FLAGS.map((flag) => [flag, "boolean" as const])) };

/** A rule's lists of who is excepted, each with the variable that pages it and what it lets somebody do. */
const EXCEPTED = {
	bypassForcePushAllowances: { cursor: "force", kind: "bypass" },
	bypassPullRequestAllowances: { cursor: "pulls", kind: "bypass" },
	pushAllowances: { cursor: "push", kind: "push access" },
	reviewDismissalAllowances: { cursor: "dismiss", kind: "review dismissal" }
};

/** The kinds of list in the branch protection rules that hold an actor GitHub doesn't name. */
function unnamedExceptions(value: unknown): string[] {
	const rules = snapshotRows("rules.branch-protection", value, "pattern");
	const unnamed = (entry: unknown): boolean => isRecord(entry) && Object.keys(entry).length === 0;
	const kinds = Object.entries(EXCEPTED).flatMap(([list, { kind }]) =>
		rules.some((rule) => {
			const entries = rule[list];
			return Array.isArray(entries) && entries.some(unnamed);
		})
			? [kind]
			: []
	);
	return [...new Set(kinds)];
}

const RULES_QUERY = `query($owner:String!$repo:String!$after:String){repository(owner:$owner name:$repo){branchProtectionRules(first:50 after:$after){totalCount pageInfo{hasNextPage endCursor}nodes{id pattern allowsDeletions allowsForcePushes blocksCreations dismissesStaleReviews isAdminEnforced lockAllowsFetchAndMerge lockBranch requireLastPushApproval requiresApprovingReviews requiresCodeOwnerReviews requiresCommitSignatures requiresConversationResolution requiresDeployments requiresLinearHistory requiresStatusChecks requiresStrictStatusChecks restrictsPushes restrictsReviewDismissals requiredApprovingReviewCount requiredDeploymentEnvironments requiredStatusChecks{context app{id slug}}}}}}`;

const EXCEPTED_QUERY = `query($id:ID!$force:String$pulls:String$push:String$dismiss:String){node(id:$id){...on BranchProtectionRule{
bypassForcePushAllowances(first:100 after:$force){totalCount pageInfo{hasNextPage endCursor}nodes{id actor{__typename ...on User{id login}...on Team{id slug}...on App{id slug}}}}
bypassPullRequestAllowances(first:100 after:$pulls){totalCount pageInfo{hasNextPage endCursor}nodes{id actor{__typename ...on User{id login}...on Team{id slug}...on App{id slug}}}}
pushAllowances(first:100 after:$push){totalCount pageInfo{hasNextPage endCursor}nodes{id actor{__typename ...on User{id login}...on Team{id slug}...on App{id slug}}}}
reviewDismissalAllowances(first:100 after:$dismiss){totalCount pageInfo{hasNextPage endCursor}nodes{id actor{__typename ...on User{id login}...on Team{id slug}...on App{id slug}}}}}}}`;

/** One allowance's actor; `{}` where GitHub doesn't say who. */
const actorOf = (allowance: Row): Row => {
	const actor = isRecord(allowance.actor) ? allowance.actor : undefined;
	return actor ? { ...pick(actor, { id: "string" }), type: actor.__typename, name: actor.login ?? actor.slug } : {};
};

/** Every branch protection rule, with all its settings and who is excepted from it. */
async function branchRules(at: At, reads: SettingReads): Promise<Row[]> {
	const listed = await gqlEntries(undefined, ["totalCount"], async (after) => {
		const { repository } = await reads.query(RULES_QUERY, { ...at, after });
		return gqlObject(repository, "repository").branchProtectionRules;
	});
	const rules: Row[] = [];
	for (const node of listed) {
		pick(node, RULE);
		const { id: _, ...rule } = node;
		const ask = async (cursors: Row) => gqlObject((await reads.query(EXCEPTED_QUERY, { id: node.id, ...cursors })).node, "node");
		const first = await ask({});
		for (const [list, { cursor }] of Object.entries(EXCEPTED)) {
			const entries = await gqlEntries(first[list], ["totalCount"], async (after) => (await ask({ [cursor]: after }))[list]);
			rule[list] = entries.map(actorOf);
		}
		rules.push(rule);
	}
	return rules;
}

/**
 * What a repo's branch protection is. A token without the right is refused the list, so an empty one is an answer, but a
 * private repo whose plan has no protection gets it too: the default branch's own answer tells the two apart.
 */
export async function protectionOf(at: At, reads: SettingReads): Promise<Answer> {
	const repo = await reads.repo();
	const { private: isPrivate } = pick(repo, { private: "boolean" });
	const rules = await branchRules(at, reads);
	if (rules.length > 0) return { value: rules };
	const branch = repo.default_branch;
	// A private repo without a default branch can't be asked about its plan.
	if (typeof branch !== "string" || branch === "")
		return isPrivate
			? unsure("GitHub listed no branch protection rule, which in a private repo doesn't show that there is none")
			: { value: [] };
	try {
		await reads.get("GET /repos/{owner}/{repo}/branches/{branch}/protection", { ...at, branch });
	} catch (err) {
		if (isPrivate && errStatus(err) === 403 && errMessage(err).startsWith("Upgrade to GitHub Pro")) return { unavailable: "plan" };
		// Octokit puts the documentation's address behind GitHub's message. An empty repo has no default branch to find.
		const said = errMessage(err).replace(/ - https:\/\/\S+$/, "");
		if (errStatus(err) !== 404 || (said !== "Branch not protected" && said !== "Branch not found")) throw err;
		return { value: [] };
	}
	return unsure("GitHub listed no branch protection rule, yet the default branch answers as protected", undefined, true);
}

const PINS_QUERY = `query($owner:String!$repo:String!$after:String){repository(owner:$owner name:$repo){pinnedEnvironments(first:100 after:$after){totalCount pageInfo{hasNextPage endCursor}nodes{id position environment{name}}}}}`;

/** The fields of the Copilot coding agent's configuration. */
const AGENT: Shape = {
	enabled_tools: "object",
	require_actions_workflow_approval: "boolean",
	is_firewall_enabled: "boolean",
	is_firewall_recommended_allowlist_enabled: "boolean",
	custom_allowlist: "texts",
	is_automations_enabled: "boolean",
	require_write_access_for_automation_triggers: "boolean",
	// null: no MCP server is configured.
	mcp_configuration: "object"
};

/** Whether a security configuration's state says it is on the repo. GitHub changes between those of one side by itself. */
const ATTACHED: ReadonlyMap<string, boolean> = new Map([
	["attached", true],
	["attaching", true],
	["updating", true],
	["enforced", true],
	["enterprise_enforced", true],
	["failed", true],
	["detached", false],
	["removed", false],
	["removed_by_enterprise", false]
]);

function attachedBy(status: unknown): boolean {
	const attached = typeof status === "string" ? ATTACHED.get(status) : undefined;
	if (attached === undefined) throw new UnknownForm("GitHub's answer has no usable status");
	return attached;
}

/** By inventory id. Read only: none of them restores. An entry moves to {@link SETTINGS} when it gets a write. */
export const READ_SETTINGS = {
	"repo.topics": {
		...ofRepo({ topics: "texts" }),
		items: (value: unknown) => {
			if (isRecord(value) && Array.isArray(value.topics)) return value.topics.map(String);
			throw new Error("the snapshot's repo.topics cannot be read");
		}
	},
	"repo.pulls-switch": ofRepo({ has_pull_requests: "boolean" }),
	"repo.forking": ofRepo({ allow_forking: "boolean" }),
	"repo.pulls-policy": {
		needs: "Metadata",
		required: ["pulls"],
		read: async (_at, reads) => {
			const { pull_request_creation_policy: pulls } = pick(await reads.repo(), {}, { pull_request_creation_policy: "string" });
			const { issueCreationPolicy: issues } = pick(await reads.graph(), { issueCreationPolicy: "text" });
			// null doesn't say who may open issues: GitHub has ALL for anyone.
			return { ...(pulls === undefined ? {} : { pulls }), ...(issues === null ? {} : { issues }) };
		}
	},
	"repo.sponsor": ofGraph({ hasSponsorshipsEnabled: "boolean" }),
	"repo.social-preview": {
		needs: "Metadata",
		read: async (_at, reads) => {
			const card = pick(await reads.graph(), { usesCustomOpenGraphImage: "boolean", openGraphImageUrl: "string" });
			return card.usesCustomOpenGraphImage ? { url: card.openGraphImageUrl } : null;
		}
	},
	"repo.autolinks": {
		...each(
			"Administration",
			"GET /repos/{owner}/{repo}/autolinks",
			{ key_prefix: "string", url_template: "string", is_alphanumeric: "boolean" },
			{},
			{ linkOnly: true }
		),
		items: rowNames("repo.autolinks", "key_prefix")
	},
	"repo.interactions": {
		needs: "Administration",
		only: "public",
		absent: PUBLIC_ONLY,
		read: async (at, reads) => {
			const { data } = await reads.get("GET /repos/{owner}/{repo}/interaction-limits", at);
			// An empty object is GitHub's "no limit".
			if (isRecord(data) && Object.keys(data).length === 0) return null;
			return pick(data, { limit: "string", origin: "string", expires_at: "string" });
		}
	},
	"repo.pull-cap": {
		needs: "Administration",
		only: "public",
		absent: PUBLIC_ONLY,
		items: (value: unknown) => {
			if (!isRecord(value) || !Array.isArray(value.exempt)) throw new Error("the snapshot's repo.pull-cap cannot be read");
			const limit = value.enabled ? [`${String(value.max_open_pull_requests)} per person`] : [];
			return [...limit, ...value.exempt.map((login) => `exempt: ${String(login)}`)];
		},
		read: async (at, reads) => {
			const { data } = await reads.get("GET /repos/{owner}/{repo}/interaction-limits/pulls/creation-cap", at);
			// `include_drafts` is in the description of @octokit/openapi 24, not yet in the types of @octokit/openapi-types.
			const cap = pick(data, { enabled: "boolean", max_open_pull_requests: "number" }, { include_drafts: "boolean" });
			const spec = { ...byId, linkOnly: true };
			const exempt = await reads.list("GET /repos/{owner}/{repo}/interaction-limits/pulls/bypass-list", at, spec);
			return { ...cap, exempt: exempt.rows.map((row) => pick(row, { login: "string" }).login) };
		}
	},
	"people.invitations": {
		needs: "Administration",
		read: async (at, reads) =>
			(await reads.list("GET /repos/{owner}/{repo}/invitations", at, byId)).rows.map((row) => ({
				// null: the invitation went to an e-mail address.
				login: row.invitee === null ? null : pick(row.invitee, { login: "string" }).login,
				...pick(row, { permissions: "string" }, { expired: "boolean" })
			})),
		// An invitation to an e-mail address has no login: it is counted apart, as nothing can send it again.
		items: (value: unknown) =>
			snapshotRows("people.invitations", value).flatMap((row) => (typeof row.login === "string" ? [row.login] : []))
	},
	"people.deploy-keys": {
		...each(
			"Administration",
			"GET /repos/{owner}/{repo}/keys",
			{ title: "string", key: "string", read_only: "boolean" },
			{ enabled: "boolean" }
		),
		items: (value: unknown) =>
			snapshotRows("people.deploy-keys", value).map(({ title }, index) => {
				if (typeof title !== "string") throw new Error("the snapshot's people.deploy-keys cannot be read");
				return title || `key ${index + 1}, without a title`;
			})
	},
	"actions.token": one("Administration", "GET /repos/{owner}/{repo}/actions/permissions/workflow", {
		default_workflow_permissions: "string",
		can_approve_pull_request_reviews: "boolean"
	}),
	"actions.log-retention": one("Administration", "GET /repos/{owner}/{repo}/actions/permissions/artifact-and-log-retention", {
		days: "number"
	}),
	"actions.access": {
		...one("Administration", "GET /repos/{owner}/{repo}/actions/permissions/access", { access_level: "string" }),
		only: "private",
		absent: otherVisibility("Access policy only applies to")
	},
	"actions.fork-workflows": {
		...one("Administration", "GET /repos/{owner}/{repo}/actions/permissions/fork-pr-workflows-private-repos", {
			run_workflows_from_fork_pull_requests: "boolean",
			send_write_tokens_to_workflows: "boolean",
			send_secrets_and_variables: "boolean",
			require_approval_for_fork_pr_workflows: "boolean"
		}),
		only: "private",
		absent: otherVisibility("Fork PR workflow settings is not allowed")
	},
	"actions.fork-approval": {
		...one("Administration", "GET /repos/{owner}/{repo}/actions/permissions/fork-pr-contributor-approval", { approval_policy: "string" }),
		only: "public",
		absent: otherVisibility("Validation Failed")
	},
	// No policy has been seen in a real answer yet. Whether the list carries the rules isn't known, so each is read by itself.
	"actions.policies": {
		needs: "Administration",
		items: rowNames("actions.policies", "name"),
		read: async (at, reads) => {
			const spec = { key: "policies", ...byId };
			const listed = await reads.list("GET /repos/{owner}/{repo}/actions/policies", { ...at, has_parents: false }, spec);
			const policies: Row[] = [];
			for (const { id } of listed.rows) {
				const params = { ...at, policy_id: Number(id) };
				const { data } = await reads.get("GET /repos/{owner}/{repo}/actions/policies/{policy_id}", params);
				policies.push(pick(data, { name: "string", target: "string", enforcement: "string" }, { rules: "array", conditions: "object" }));
			}
			return policies;
		}
	},
	// The claim's prefix is left out: it holds the repo's id, so it differs after every recreate.
	"actions.oidc": one(
		"Actions",
		"GET /repos/{owner}/{repo}/actions/oidc/customization/sub",
		{ use_default: "boolean" },
		{ use_immutable_subject: "boolean", include_claim_keys: "texts" }
	),
	"actions.disabled-workflows": {
		needs: "Actions",
		items: rowNames("actions.disabled-workflows", "path"),
		read: async (at, reads) =>
			(await reads.list("GET /repos/{owner}/{repo}/actions/workflows", at, { key: "workflows", ...byId })).rows
				.map((row) => pick(row, { path: "string", state: "string" }))
				.filter((workflow) => String(workflow.state).startsWith("disabled"))
	},
	"security.dependabot-alerts": {
		needs: "Administration",
		absent: { status: 404, text: "Vulnerability alerts are disabled", answer: { value: { enabled: false } } },
		read: async (at, reads) => {
			const { status } = await reads.get("GET /repos/{owner}/{repo}/vulnerability-alerts", at);
			if (status !== 204) throw new UnknownForm(`GitHub answered ${status}, not 204`);
			return { enabled: true };
		}
	},
	"security.dependabot-updates": one("Administration", "GET /repos/{owner}/{repo}/automated-security-fixes", {
		enabled: "boolean",
		paused: "boolean"
	}),
	"security.private-reports": {
		...one("Metadata", "GET /repos/{owner}/{repo}/private-vulnerability-reporting", { enabled: "boolean" }),
		only: "public"
	},
	// With enforced_by_owner on, the setting is the organization's.
	"security.immutable-releases": one("Administration", "GET /repos/{owner}/{repo}/immutable-releases", {
		enabled: "boolean",
		enforced_by_owner: "boolean"
	}),
	"secrets.agent-variables": {
		needs: "Agent variables",
		items: rowNames("secrets.agent-variables", "name"),
		read: async (at, reads) => {
			const spec = { key: "variables", id: variableId, pages: VARIABLE_PAGES };
			const listed = await reads.list("GET /repos/{owner}/{repo}/agents/variables", at, spec);
			return listed.rows.map((row) => pick(row, { name: "string", value: "string" }));
		}
	},
	"rules.environment-pins": {
		needs: "Actions",
		// In GitHub's order: the saved list keeps each one's place in `position`.
		items: (value: unknown) =>
			snapshotRows("rules.environment-pins", value, "name")
				.sort((a, b) => Number(a.position) - Number(b.position))
				.map(({ name }) => String(name)),
		read: async (at, reads) => {
			const pins = await gqlEntries(undefined, ["totalCount"], async (after) => {
				const { repository } = await reads.query(PINS_QUERY, { ...at, after });
				return gqlObject(repository, "repository").pinnedEnvironments;
			});
			return pins.map((pin) => ({ ...pick(pin.environment, { name: "string" }), ...pick(pin, { position: "number" }) }));
		}
	},
	"actions.cache-limits": {
		needs: "Administration",
		required: ["max_cache_retention_days", "max_cache_size_gb"],
		absent: NO_PAYMENT,
		read: async (at, reads) => {
			const { data } = await reads.get("GET /repos/{owner}/{repo}/actions/cache/retention-limit", at);
			const days = pick(data, {}, { max_cache_retention_days: "number" });
			try {
				const size = await reads.get("GET /repos/{owner}/{repo}/actions/cache/storage-limit", at);
				return { ...days, ...pick(size.data, {}, { max_cache_size_gb: "number" }) };
			} catch (err) {
				// The days were read, so the plan has the limits: only the size is left unsaid.
				if (!isAnswerOf(err, NO_PAYMENT)) throw err;
				return days;
			}
		}
	},
	"security.patterns": {
		needs: "Administration",
		items: rowNames("security.patterns", "name"),
		absent: { status: 404, text: "Feature not available", answer: { unavailable: "plan" } },
		read: async (at, reads) => {
			// One page: a repo has no more patterns. GitHub describes both a page number and a cursor; neither was tried.
			const spec = { ...byId, linkOnly: true };
			const listed = await reads.list("GET /repos/{owner}/{repo}/secret-scanning/custom-patterns", at, spec);
			return listed.rows.map((row) =>
				pick(
					row,
					{ name: "string", pattern: "string", state: "string", push_protection_enabled: "boolean" },
					{ start_delimiter: "text", end_delimiter: "text", must_match: "texts-or-null", must_not_match: "texts-or-null" }
				)
			);
		}
	},
	"security.code-scanning": {
		needs: "Administration",
		required: ["state"],
		absent: { status: 403, text: "Advanced Security must be enabled", answer: { unavailable: "plan" } },
		read: async (at, reads) =>
			setupOf((await reads.get("GET /repos/{owner}/{repo}/code-scanning/default-setup", at)).data, {
				languages: "texts",
				query_suite: "string",
				threat_model: "string",
				schedule: "text",
				runner_type: "text",
				runner_label: "text"
			})
	},
	"security.ai-scan": {
		needs: "Code scanning alerts",
		// A private repo without the plan answers 404. In a public repo that says nothing.
		absent: { status: 404, text: "Not Found", private: true, answer: { unavailable: "plan" } },
		read: async (at, reads) => pick((await reads.get("GET /repos/{owner}/{repo}/code-scanning/ai-scan", at)).data, { pr_scan: "string" })
	},
	"security.code-quality": {
		needs: "Administration",
		required: ["state"],
		read: async (at, reads) =>
			setupOf((await reads.get("GET /repos/{owner}/{repo}/code-quality/setup", at)).data, {
				languages: "texts",
				schedule: "text",
				runner_type: "text",
				runner_label: "text",
				ai_findings_option: "text"
			})
	},
	"security.dependabot-runner": one(
		"Administration",
		"GET /repos/{owner}/{repo}/dependabot/runner-settings",
		{ runner_type: "string" },
		{ runner_labels: "texts", runner_group: "text" }
	),
	"security.copilot-review": {
		needs: "Administration",
		read: async (at, reads) => {
			const { data } = await reads.get("GET /repos/{owner}/{repo}/copilot/code-review/settings", at);
			// What the repo has set, not what is in effect: the organization can change that by itself.
			const effort = isRecord(data) && data.review_effort !== undefined ? pick(data.review_effort, {}, { configured: "text" }) : {};
			const switches = pick(
				data,
				{},
				{ severity_filter: "text", custom_instructions_enabled: "boolean", mcp_enabled: "boolean", cross_repo_context_enabled: "boolean" }
			);
			return { ...effort, ...switches };
		}
	},
	"security.copilot-agent": {
		needs: "Administration",
		required: Object.keys(AGENT),
		read: async (at, reads) => pick((await reads.get("GET /repos/{owner}/{repo}/copilot/cloud-agent/configuration", at)).data, {}, AGENT)
	},
	"security.org-configuration": {
		needs: "Administration",
		required: ["attached"],
		// One that was taken off is nothing to set again.
		items: (value: unknown) => {
			if (!isRecord(value)) throw new Error("the snapshot's security.org-configuration cannot be read");
			return value.attached ? [String(value.name)] : [];
		},
		read: async (at, reads) => {
			const { status, data } = await reads.get("GET /repos/{owner}/{repo}/code-security-configuration", at);
			if (status === 204) return null;
			if (status !== 200 || !isRecord(data)) throw new UnknownForm(`GitHub answered ${status} without a configuration`);
			const state = pick(data, {}, { status: "string" });
			if (state.status === undefined) return {};
			const attached = attachedBy(state.status);
			// The name is only needed of one that is on the repo: it is what there is to set again.
			const { name } = isRecord(data.configuration) ? data.configuration : {};
			if (!attached) return { name: typeof name === "string" ? name : null, attached };
			return { ...pick(data.configuration, {}, { name: "string" }), attached };
		}
	},
	"pages.site": {
		needs: "Pages",
		read: async (at, reads) => {
			// A missing right answers 404 in a public repo too: it is "no site" only when the repo says so.
			const { has_pages } = pick(await reads.repo(), { has_pages: "boolean" });
			if (!has_pages) return null;
			const { data } = await reads.get("GET /repos/{owner}/{repo}/pages", at);
			const site = pick(data, { cname: "text", public: "boolean" }, { build_type: "text", https_enforced: "boolean" });
			const source = isRecord(data) ? data.source : undefined;
			return source === undefined ? site : { ...site, source: pick(source, { branch: "string", path: "string" }) };
		}
	},
	"rules.environment-apps": {
		needs: "Actions",
		items: (value: unknown) =>
			snapshotRows("rules.environment-apps", value, "environment").flatMap(({ environment, apps }) =>
				snapshotRows("rules.environment-apps", apps, "slug").map(({ slug }) => `${String(environment)} (${String(slug)})`)
			),
		read: async (at, reads) => {
			const spec = { key: "environments", id: (row: Row) => row.name };
			const listed: Row[] = [];
			for (const { name } of (await reads.list("GET /repos/{owner}/{repo}/environments", at, spec)).rows) {
				const rules = await reads.list(
					"GET /repos/{owner}/{repo}/environments/{environment_name}/deployment_protection_rules",
					{ ...at, environment_name: String(name) },
					{ key: "custom_deployment_protection_rules", linkOnly: true, ...byId }
				);
				const apps = rules.rows.map((row) => ({
					...pick(row.app, { id: "number", slug: "string" }),
					...pick(row, { enabled: "boolean" })
				}));
				if (apps.length > 0) listed.push({ environment: name, apps });
			}
			return listed;
		}
	},
	"rules.rulesets": {
		needs: "Administration",
		items: rowNames("rules.rulesets", "name"),
		absent: { status: 403, text: "Upgrade to GitHub Pro", answer: { unavailable: "plan" } },
		read: async (at, reads) => {
			const listed = await reads.list("GET /repos/{owner}/{repo}/rulesets", { ...at, includes_parents: false }, byId);
			const rulesets: Row[] = [];
			for (const { id } of listed.rows) {
				const params = { ...at, ruleset_id: Number(id) };
				const { data } = await reads.get("GET /repos/{owner}/{repo}/rulesets/{ruleset_id}", params);
				const may: Shape = { target: "string", bypass_actors: "array", conditions: "object", rules: "array" };
				const ruleset = pick(data, { name: "string", enforcement: "string" }, may);
				// GitHub leaves the list out for a token that may not write: that is never "nobody".
				if (ruleset.bypass_actors === undefined)
					throw new Told(
						unsure(
							"GitHub didn't say who may bypass a ruleset; that takes Administration: read and write",
							"Administration: read and write",
							true
						)
					);
				rulesets.push(ruleset);
			}
			return rulesets;
		}
	},
	"rules.branch-protection": {
		unnamed: unnamedExceptions,
		needs: "Administration",
		items: rowNames("rules.branch-protection", "pattern"),
		read: async (at, reads) => {
			const answer = await protectionOf(at, reads);
			if (!("value" in answer)) throw new Told(answer);
			return answer.value;
		}
	}
} satisfies Readonly<Record<string, ReadSetting>>;

const GRAPH_QUERY = `query($owner:String!$repo:String!){repository(owner:$owner name:$repo){issueCreationPolicy hasSponsorshipsEnabled usesCustomOpenGraphImage openGraphImageUrl}}`;

/** The reads over an Octokit. A list is read whole or throws. */
export function settingReads(octokit: Octokit, at: At, opts: { signal?: AbortSignal } = {}): SettingReads {
	let repo: Promise<Row> | undefined;
	let graph: Promise<Row> | undefined;
	const query: SettingReads["query"] = async (text, variables) => {
		const envelope = await gql(octokit, text, variables, opts);
		if (isTextForJson(envelope)) throw new Error("GitHub's answer is not JSON");
		const errors = envelope?.errors;
		if (errors !== undefined)
			throw Object.assign(new Error(errors.map((error) => String(error.message)).join("; ")), { graphqlErrors: errors });
		const data = envelope?.data;
		if (!isRecord(data)) throw new UnknownForm("GitHub's answer has no usable data");
		return data;
	};
	const get: SettingReads["get"] = async (route, params) => {
		const res = await req(octokit, route, { ...params, ...withSignal(opts) });
		// A 204 has no body, and Octokit gives that as an empty text.
		if (res.status !== 204 && isTextForJson(res.data)) throw new Error("GitHub's answer is not JSON");
		return { status: res.status, data: res.data };
	};
	return {
		list: async (route, params, spec) => ({ rows: recordsOf(await fullList(octokit, route, params, spec, opts)) }),
		get,
		repo: () =>
			(repo ??= get("GET /repos/{owner}/{repo}", at).then(({ data }) => {
				if (!isRecord(data)) throw new UnknownForm("GitHub's answer is not an object");
				return data;
			})),
		query,
		graph: () =>
			(graph ??= query(GRAPH_QUERY, at).then(({ repository }) => {
				if (!isRecord(repository)) throw new UnknownForm("GitHub's answer has no usable repository");
				return repository;
			}))
	};
}

/** The error for a read that says nothing about the setting. It keeps GitHub's status for `whyUnread`. */
function notRead(what: string, err: unknown, why: Unread["why"]): Error {
	const said = why === "limit" ? "GitHub's rate limit was reached" : why === "token" ? "GitHub refused the token" : errMessage(err);
	const github = isRecord(err) ? { status: err.status, response: err.response, graphqlErrors: err.graphqlErrors } : {};
	return Object.assign(new Error(`${what} was not read: ${said}. The call can be repeated.`, { cause: err }), github);
}

async function answerOf(id: string, entry: ReadSetting, at: At, reads: SettingReads): Promise<Answer> {
	try {
		return { value: await entry.read(at, reads) };
	} catch (err) {
		if (err instanceof Told) return err.answer;
		// The one place that says so: what GitHub answers in another form is unread, so it can be named and is never none.
		// The message names the field or the route, never a value.
		if (err instanceof UnknownForm) return { unread: { why: "form", text: err.message } };
		if (err instanceof TooLong) return { unread: { why: "long", text: err.message } };
		const absent = entry.absent;
		if (absent && isAnswerOf(err, absent) && (!absent.private || (await reads.repo()).private === true)) return absent.answer;
		const unread = whyUnread(err);
		if (unread.why === "forbidden" || unread.why === "missing" || unread.why === "refused") return { unread, needs: entry.needs };
		throw notRead(id, err, unread.why);
	}
}

/**
 * Reads every setting of {@link READ_SETTINGS}, one after the other. Unread is what GitHub answered with a 4xx or refused
 * in GraphQL, and an answer in a form this version doesn't know; a limit, a 401, a 408, a server error or no answer throws.
 */
export async function readSettings(at: At, reads: SettingReads): Promise<Record<string, Answer>> {
	let isPrivate: unknown;
	try {
		isPrivate = pick(await reads.repo(), { private: "boolean" }).private;
	} catch (err) {
		throw notRead("the repo", err, whyUnread(err).why);
	}
	const answers: Record<string, Answer> = {};
	for (const [id, entry] of Object.entries<ReadSetting>(READ_SETTINGS)) {
		const skipped = entry.only !== undefined && (entry.only === "private") !== isPrivate;
		answers[id] = skipped ? { unavailable: "visibility" } : await answerOf(id, entry, at, reads);
	}
	return answers;
}

/** The names of the branches and tags, read like a setting: no entry of the table, a restore never writes them. */
const REF_NAMES: ReadSetting = {
	needs: "Contents",
	read: async (at, reads) => branchesAndTags(await readRefs(at, reads)).map(({ ref }) => ref)
};

/** The names of the branches and tags alone, as {@link savedSettings} has them under `code.refs`. */
export const refsAnswer = (at: At, reads: SettingReads): Promise<Answer> => answerOf("code.refs", REF_NAMES, at, reads);

/** The branch protection alone, as {@link savedSettings} has it under `rules.branch-protection`. */
export const protectionAnswer = (at: At, reads: SettingReads): Promise<Answer> =>
	answerOf("rules.branch-protection", READ_SETTINGS["rules.branch-protection"], at, reads);

/** Everything a snapshot saves to compare: {@link readSettings} and, as `code.refs`, the names of branches and tags. */
export async function savedSettings(at: At, reads: SettingReads): Promise<Record<string, Answer>> {
	const answers = await readSettings(at, reads);
	answers["code.refs"] = await refsAnswer(at, reads);
	return answers;
}
