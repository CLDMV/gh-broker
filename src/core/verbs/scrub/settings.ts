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

/** The client calls the entries write with. */
export interface SettingWriter {
	addCollaborator(fullName: string, username: string, permission: string): Promise<void>;
	addTeam(org: string, slug: string, owner: string, repo: string, permission: string): Promise<void>;
}

/** One item to write, or why it can't be. */
export type Write = { item: string; send: (gh: SettingWriter) => Promise<unknown> } | { item: string; refused: string };

export interface Setting {
	/** The snapshot kind. */
	id: string;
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
const LADDER: ReadonlyMap<string, string> = new Map(
	(
		[
			["pull", "pull"],
			["read", "pull"],
			["triage", "triage"],
			["triage_plus", "triage_plus"],
			["push", "push"],
			["write", "push"],
			["maintain", "maintain"],
			["admin", "admin"]
		] as const
	).map(([role, permission]) => [role, permission])
);

/** A list's names and grants, without ids or order. What isn't a list is compared as it is. */
function sameRows(name: string, grant: string): Setting["same"] {
	const form = (value: unknown): string =>
		JSON.stringify(
			Array.isArray(value)
				? recordsOf(value)
						.map((row) => ({ [name]: row[name] ?? null, [grant]: row[grant] ?? null }))
						.sort((a, b) => String(a[name] ?? "").localeCompare(String(b[name] ?? "")))
				: value
		);
	return (saved, now) => form(saved) === form(now);
}

const namesOf =
	(kind: string, name: string): Setting["items"] =>
	(saved) =>
		snapshotRows(kind, saved, name).map((row) => String(row[name]));

const collaborators = {
	id: "collaborators",
	read: async ({ owner, repo }, reads) =>
		(await reads.list("GET /repos/{owner}/{repo}/collaborators", { owner, repo, affiliation: "direct" }, { id: (row) => row.login })).rows,
	items: namesOf("collaborators", "login"),
	same: sameRows("login", "role_name"),
	write: ({ fullName }, saved) =>
		snapshotRows("collaborators", saved).flatMap((row): Write[] => {
			const login = String(row.login ?? "");
			if (!login) return [];
			// A custom repository role passes through as the permission itself; a missing one is never defaulted.
			const role = String(row.role_name ?? "");
			const permission = LADDER.get(role) ?? (role || undefined);
			if (!permission) return [{ item: login, refused: "missing role_name" }];
			return [{ item: login, send: (gh) => gh.addCollaborator(fullName, login, permission) }];
		})
} satisfies Setting;

const teams = {
	id: "teams",
	read: async ({ owner, repo }, reads) =>
		(await reads.list("GET /repos/{owner}/{repo}/teams", { owner, repo }, { id: (row) => row.slug })).rows,
	items: namesOf("teams", "slug"),
	same: sameRows("slug", "permission"),
	write: ({ fullName }, saved) => {
		const [owner, repo] = fullName.split("/");
		if (!owner || !repo) return [{ item: "teams", refused: "the chain's name is not owner/repo" }];
		return snapshotRows("teams", saved).flatMap((row): Write[] => {
			const slug = String(row.slug ?? "");
			if (!slug) return [];
			const given = String(row.permission ?? row.role_name ?? "");
			const permission = LADDER.get(given);
			if (!permission) return [{ item: slug, refused: `unknown permission "${given}"` }];
			return [{ item: slug, send: (gh) => gh.addTeam(owner, slug, owner, repo, permission) }];
		});
	}
} satisfies Setting;

export const SETTINGS = { collaborators, teams } satisfies Record<string, Setting>;

const BY_KIND: ReadonlyMap<string, Setting> = new Map(Object.values(SETTINGS).map((setting) => [setting.id, setting]));

/** The entry of a snapshot kind, for the kinds that have one. */
export const settingOf = (kind: string): Setting | undefined => BY_KIND.get(kind);
