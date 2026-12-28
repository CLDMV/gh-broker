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

/** The settings a scrub brings back: one entry each, with how it is read, named, compared and written. */

import { recordsOf, type Endpoints, type ListSpec } from "./rest.ts";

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
