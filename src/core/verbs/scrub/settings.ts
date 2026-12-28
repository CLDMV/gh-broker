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
import {
	errMessage,
	errStatus,
	fullList,
	gql,
	isRecord,
	recordsOf,
	req,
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
 * https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator */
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
		items: (saved: unknown) => named(saved).map(({ item }) => item),
		same: (saved: unknown, now: unknown) => form(saved) === form(now),
		write: (at: { fullName: string }, saved: unknown) => write(at, named(saved))
	} satisfies Setting;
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
}

type At = { owner: string; repo: string };

/** A permission of the scrub token, as docs/scrub.md names it. */
export type Permission = "Actions" | "Administration" | "Metadata" | "Pages";

/** What is known of one setting. An empty, off or null value says there is none; a field that is absent says nothing. */
export type Answer = { value: unknown } | { unavailable: "plan" | "visibility" } | { unread: Unread; needs: Permission };

/** An error of GitHub's that is an answer: its status, and how its message starts. */
interface Absent {
	status: number;
	text: string;
	answer: Answer;
}

export interface ReadSetting {
	/** GitHub has it only for repos of this visibility: the other kind isn't asked. */
	only?: "public" | "private";
	needs: Permission;
	absent?: Absent;
	read(at: At, reads: SettingReads): Promise<unknown>;
	/** An entry that writes is a {@link Setting}, in {@link SETTINGS}. */
	write?: never;
}

type Kind = "string" | "number" | "boolean" | "array" | "texts" | "text" | "object";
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
					: kind === "text"
						? got === null || typeof got === "string"
						: typeof got === kind;
		if (!fits) throw new Error(`GitHub's answer has no usable ${field}`);
		picked[field] = got;
	}
	return picked;
}

const byId = { id: (row: Row) => row.id };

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
	| "GET /repos/{owner}/{repo}/immutable-releases";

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

/** Fields of the repo's answer that GitHub's schema calls optional. */
const ofRepo = (may: FieldsOf<Data<"GET /repos/{owner}/{repo}">>): ReadSetting => ({
	needs: "Metadata",
	read: async (_at, reads) => pick(await reads.repo(), {}, may)
});
const ofGraph = (shape: Shape): ReadSetting => ({ needs: "Metadata", read: async (_at, reads) => pick(await reads.graph(), shape) });

/** GitHub answers 422 for a setting the repo's visibility has none of: it changed since the repo was read. */
const otherVisibility = (text: string): Absent => ({ status: 422, text, answer: { unavailable: "visibility" } });

/** By inventory id. Read only: none of them restores. An entry moves to {@link SETTINGS} when it gets a write. */
export const READ_SETTINGS = {
	"repo.topics": ofRepo({ topics: "texts" }),
	"repo.pulls-switch": ofRepo({ has_pull_requests: "boolean" }),
	"repo.forking": ofRepo({ allow_forking: "boolean" }),
	"repo.pulls-policy": {
		needs: "Metadata",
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
	"repo.autolinks": each(
		"Administration",
		"GET /repos/{owner}/{repo}/autolinks",
		{ key_prefix: "string", url_template: "string", is_alphanumeric: "boolean" },
		{},
		{ linkOnly: true }
	),
	"people.invitations": {
		needs: "Administration",
		read: async (at, reads) =>
			(await reads.list("GET /repos/{owner}/{repo}/invitations", at, byId)).rows.map((row) => ({
				// null: the invitation went to an e-mail address.
				login: row.invitee === null ? null : pick(row.invitee, { login: "string" }).login,
				...pick(row, { permissions: "string" }, { expired: "boolean" })
			}))
	},
	"people.deploy-keys": each(
		"Administration",
		"GET /repos/{owner}/{repo}/keys",
		{ title: "string", key: "string", read_only: "boolean" },
		{ enabled: "boolean" }
	),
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
			if (status !== 204) throw new Error(`GitHub answered ${status}, not 204`);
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
	}
} satisfies Readonly<Record<string, ReadSetting>>;

const GRAPH_QUERY = `query($owner:String!$repo:String!){repository(owner:$owner name:$repo){issueCreationPolicy hasSponsorshipsEnabled usesCustomOpenGraphImage openGraphImageUrl}}`;

/** The reads over an Octokit. A list is read whole or throws. */
export function settingReads(octokit: Octokit, at: At, opts: { signal?: AbortSignal } = {}): SettingReads {
	let repo: Promise<Row> | undefined;
	let graph: Promise<Row> | undefined;
	const get: SettingReads["get"] = async (route, params) => {
		const res = await req(octokit, route, { ...params, ...withSignal(opts) });
		return { status: res.status, data: res.data };
	};
	return {
		list: async (route, params, spec) => ({ rows: recordsOf(await fullList(octokit, route, params, spec, opts)) }),
		get,
		repo: () =>
			(repo ??= get("GET /repos/{owner}/{repo}", at).then(({ data }) => {
				if (!isRecord(data)) throw new Error("GitHub's answer is not an object");
				return data;
			})),
		graph: () =>
			(graph ??= gql(octokit, GRAPH_QUERY, at, opts).then((envelope) => {
				const errors = envelope?.errors;
				if (errors !== undefined)
					throw Object.assign(new Error(errors.map((error) => String(error.message)).join("; ")), { graphqlErrors: errors });
				const found = envelope?.data?.repository;
				if (!isRecord(found)) throw new Error("GitHub's answer has no usable repository");
				return found;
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
		const absent = entry.absent;
		if (absent && errStatus(err) === absent.status && errMessage(err).startsWith(absent.text)) return absent.answer;
		const unread = whyUnread(err);
		if (unread.why === "forbidden" || unread.why === "missing" || unread.why === "refused") return { unread, needs: entry.needs };
		throw notRead(id, err, unread.why);
	}
}

/**
 * Reads every setting of {@link READ_SETTINGS}, one after the other. Unread is what GitHub answered with a 4xx or refused
 * in GraphQL; a limit, a 401, a 408, a server error, no answer or a malformed answer throws.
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
