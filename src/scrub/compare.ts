/** How two reads of the same settings are compared. */

import { isDeepStrictEqual } from "node:util";
import { isUnread, type Unread } from "../core/verbs/scrub/rest.ts";
import { isRecord, isRecordArray } from "./narrow.ts";
import { asRecord } from "./types.ts";

export type NotRead = { unread: Unread };
export type Row<T> = { name: string; of: (side: T) => unknown; same: (a: unknown, b: unknown) => boolean };

/** Why a side of a row wasn't read, `undefined` for one that was. A missing value counts, with no reason to give. */
const notRead = (v: unknown): { why?: Unread } | undefined => {
	if (v === undefined) return {};
	return isUnread(v) ? { why: v.unread } : undefined;
};

/** Which rows differ. One that either side couldn't read is `unread`, never `changed` and never left out. */
export function differences<T>(before: T, now: T, rows: Row<T>[]): { changed: string[]; unread: { name: string; why?: Unread }[] } {
	const changed: string[] = [];
	const unread: { name: string; why?: Unread }[] = [];
	for (const row of rows) {
		const sides = [row.of(before), row.of(now)];
		const [failed] = sides.flatMap((side) => notRead(side) ?? []);
		if (failed) unread.push({ name: row.name, ...failed });
		else if (!row.same(sides[0], sides[1])) changed.push(row.name);
	}
	return { changed, unread };
}

const isNothing = (v: unknown): boolean =>
	v === 0 || v === false || (Array.isArray(v) && v.length === 0) || (isRecord(v) && Object.values(v).every(isNothing));

/**
 * Whether what was approved still covers what holds now. `atMost`: a number may not be higher, a flag may not have come
 * on, a list may hold no member the approved one lacks, and in a record each entry counts by itself; anything else has
 * to be the same. `equal`: any difference is "no". What holds now and isn't known is "unread".
 */
export function covers(approved: unknown, now: unknown, how: "atMost" | "equal" = "atMost"): "yes" | "no" | "unread" {
	if (now === undefined || now === null) return "unread";
	if (approved === undefined || approved === null) return "no";
	const answer = (yes: boolean): "yes" | "no" => (yes ? "yes" : "no");
	if (how === "equal") return answer(isDeepStrictEqual(approved, now));
	if (typeof now === "number") return answer(typeof approved === "number" && now <= approved);
	if (typeof now === "boolean") return answer(typeof approved === "boolean" && (!now || approved));
	if (Array.isArray(now)) return answer(Array.isArray(approved) && now.every((member) => approved.includes(member)));
	if (!isRecord(now)) return answer(approved === now);
	if (!isRecord(approved)) return "no";
	const answers = Object.entries(now).map(([name, value]) =>
		Object.hasOwn(approved, name) ? covers(approved[name], value) : answer(isNothing(value))
	);
	if (answers.includes("no")) return "no";
	return answers.includes("unread") ? "unread" : "yes";
}

/** A text GitHub may give as missing, null or "": all the same setting. */
const textOf = (v: unknown): string => String(v ?? "");

/** A label's settings, as the restore and the comparison read them. GitHub's own `default` mark can't be set. */
export const labelForm = (l: Record<string, unknown>) => ({
	name: l.name,
	color: typeof l.color === "string" ? l.color.toLowerCase() : null,
	description: textOf(l.description)
});

/** A webhook's settings, as the restore and the comparison read them; `active` is only compared. */
export const hookForm = (h: Record<string, unknown>) => {
	const config = isRecord(h.config) ? h.config : {};
	return {
		url: textOf(config.url),
		content_type: textOf(config.content_type),
		insecure_ssl: textOf(config.insecure_ssl),
		events: Array.isArray(h.events) ? h.events.map(String).sort() : []
	};
};

/** The protection rules the restore has no setting for, without their ids. */
export const otherRules = (rules: Array<Record<string, unknown>>): string[] =>
	rules
		.filter((r) => !["wait_timer", "required_reviewers", "branch_policy"].includes(String(r.type)))
		.map((r) => JSON.stringify({ ...r, id: undefined, node_id: undefined }))
		.sort();

/** Whether one snapshot kind equals its live read — match or mismatch, never values.
 * Both sides run through the same identity-free projection first: server-assigned ids,
 * node ids, urls and timestamps (and list order) are not the setting, and comparing
 * them raw would report every kind as a mismatch. */
export function sameKind(snapshot: unknown, live: unknown): boolean {
	return JSON.stringify(projectKind(snapshot)) === JSON.stringify(projectKind(live));
}

/** The identity-free shape one kind's value is compared in. The live read and the
 * stored snapshot carry the same raw shapes (the same reader produced both), so one
 * projection covers both sides. */
function projectKind(value: unknown): unknown {
	// The checked field reader over unknown values (the shared asRecord, imported).
	const at = (v: unknown, key: string): unknown => asRecord(v)?.[key];
	const list = (v: unknown): Array<Record<string, unknown>> =>
		Array.isArray(v) ? v.filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null) : [];
	const sorted = (items: Array<Record<string, unknown>>, key: string): Array<Record<string, unknown>> =>
		[...items].sort((a, b) => String(a[key] ?? "").localeCompare(String(b[key] ?? "")));
	if (Array.isArray(value)) {
		// The array kinds: project each item to its identity-free fields.
		const items = list(value);
		if (items.length > 0 && items.every((i) => typeof i.property_name === "string"))
			return sorted(
				items.map((p) => ({ property_name: p.property_name, value: p.value ?? null })),
				"property_name"
			);
		if (items.length > 0 && items.every((i) => typeof i.slug === "string"))
			return sorted(
				items.map((t) => ({ slug: t.slug ?? null, permission: t.permission ?? null })),
				"slug"
			);
		if (items.length > 0 && items.every((i) => typeof i.login === "string"))
			return sorted(
				items.map((c) => ({ login: c.login ?? null, role_name: c.role_name ?? null })),
				"login"
			);
		if (items.length > 0 && items.every((i) => typeof i.config === "object"))
			return sorted(
				items.map((h) => ({ ...hookForm(h), active: h.active })),
				"url"
			);
		if (items.length > 0 && items.every((i) => typeof i.title === "string"))
			return sorted(
				items.map((m) => ({ title: m.title, state: m.state ?? null, due_on: m.due_on ?? null, description: textOf(m.description) })),
				"title"
			);
		if (items.length > 0 && items.every((i) => typeof i.name === "string" && i.color !== undefined))
			return sorted(items.map(labelForm), "name");
		if (items.length > 0 && items.every((i) => typeof i.name === "string" && (i.detail !== undefined || i.variables !== undefined)))
			return sorted(
				items.map((e) => {
					const detail = isRecord(e.detail) ? e.detail : {};
					// The SAME correctly-read fields the restore applies: the wait timer and
					// the reviewers come from protection_rules[], the branch policies keep
					// their type, and the secrets are a count only.
					const rules = Array.isArray(detail.protection_rules)
						? isRecordArray(detail.protection_rules)
							? detail.protection_rules
							: []
						: [];
					// The SAME correctly-read fields the restore applies: the wait timer in
					// minutes from the wait_timer rule, and the reviewers mapped from
					// reviewers[{type, reviewer:{id}}] to the body's {type, id} shape.
					let waitTimer: unknown = null;
					let preventSelfReview = false;
					let reviewers: unknown = null;
					for (const rule of rules) {
						if (rule.type === "wait_timer" && typeof rule.wait_timer === "number") waitTimer = rule.wait_timer;
						if (rule.type === "required_reviewers") {
							// prevent_self_review rides the required_reviewers rule (the docs' GET
							// shape) — the SAME field the restore applies.
							if (rule.prevent_self_review === true) preventSelfReview = true;
							if (Array.isArray(rule.reviewers))
								reviewers = rule.reviewers.flatMap((r) => {
									const reviewer = isRecord(r) && isRecord(r.reviewer) ? r.reviewer : undefined;
									// One without an id can't be mapped: it stays in, so it shows as a difference.
									const id = typeof reviewer?.id === "number" ? reviewer.id : null;
									return [{ type: isRecord(r) && r.type === "Team" ? "Team" : "User", id }];
								});
						}
					}
					const vars = list(at(e.variables, "variables")).map((v) => ({ name: at(v, "name") ?? null, value: at(v, "value") ?? null }));
					const policies = e.branchPolicies
						? list(at(e.branchPolicies, "branch_policies"))
								.map((p) => ({ name: at(p, "name") ?? null, type: at(p, "type") ?? null }))
								.sort((a, b) => String(a.name).localeCompare(String(b.name)))
						: undefined;
					return {
						name: e.name,
						wait_timer: waitTimer,
						prevent_self_review: preventSelfReview,
						reviewers,
						deployment_branch_policy: detail.deployment_branch_policy ?? null,
						can_admins_bypass: detail.can_admins_bypass !== false,
						other_rules: otherRules(rules),
						variables: vars.sort((a, b) => String(a.name).localeCompare(String(b.name))),
						secretCount: e.secretCount ?? null,
						branchPolicies: policies
					};
				}),
				"name"
			);
		return items;
	}
	if (typeof value === "object" && value !== null) {
		const v = isRecord(value) ? value : {};
		if ("total_count" in v && "variables" in v)
			return {
				variables: list(v.variables)
					.map((x) => ({ name: at(x, "name") ?? null, value: at(x, "value") ?? null }))
					.sort((a, b) => String(a.name).localeCompare(String(b.name)))
			};
		if ("permissions" in v || "selected_actions" in v) {
			const permissions = isRecord(v.permissions) ? v.permissions : {};
			const out: Record<string, unknown> = {
				permissions: {
					enabled: permissions.enabled ?? null,
					allowed_actions: permissions.allowed_actions ?? null,
					sha_pinning_required: permissions.sha_pinning_required === true
				}
			};
			if (v.selected_actions !== undefined) {
				const selected = isRecord(v.selected_actions) ? v.selected_actions : {};
				out.selected_actions = {
					github_owned_allowed: selected.github_owned_allowed === true,
					verified_allowed: selected.verified_allowed === true,
					patterns_allowed: Array.isArray(selected.patterns_allowed) ? selected.patterns_allowed.map(String).sort() : []
				};
			}
			return out;
		}
		// meta / features: their known keys, in a fixed shape. `private` and `visibility` are never restored.
		const keys = [
			"description",
			"homepage",
			"has_issues",
			"is_template",
			"web_commit_signoff_required",
			"has_wiki",
			"has_projects",
			"has_discussions"
		];
		if (keys.some((k) => k in v)) {
			const out: Record<string, unknown> = {};
			for (const k of keys) if (k in v) out[k] = k === "description" || k === "homepage" ? textOf(v[k]) : (v[k] ?? null);
			return out;
		}
		return v;
	}
	return value; // default_branch: a string
}
