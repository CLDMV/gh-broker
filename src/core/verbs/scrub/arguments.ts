/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/arguments.ts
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
 * The builders the argument list of the scrub actions is written with, and the help's schema of an entry. Internal: the
 * package's barrel doesn't list this file.
 */

import type { ToolInputSchema } from "../../manifest.ts";
import type { ScrubActionDecl } from "./actions.ts";
import { PACKAGE_NAME_MAX } from "../npm-registry.ts";
import { REPO_NAME_RE, REPO_OWNER_RE, SESSION_RE, isPackageName, isRepoFullName } from "./names.ts";
import { isRecord } from "./rest.ts";

/** A JSON Schema fragment, as the help shows it. */
type JsonSchema = Record<string, unknown>;

/** One argument of a scrub action: how the help shows it, and what a value of it must be. */
export interface Arg<T = unknown> {
	schema: JsonSchema;
	/** What the argument must be, in the words a refusal uses. */
	expected: string;
	optional?: boolean;
	is(value: unknown): value is T;
	/** What a refusal adds after naming the argument as missing, when it is the only one. */
	hint?: string;
	/** The refusal's words for a value `is` turns down, where "must be {expected}" won't do; `item` counts from 0. It never
	 * holds anything of the value. */
	fault?(value: unknown, name: string, item?: number): string;
	/** The arguments of an object's entries: {@link objectOf}. */
	fields?: Args;
	/** What each entry of a list is: {@link listOf}. */
	entry?: Arg;
}

/** Where in a list of objects a refusal is, as it starts it. */
export const inItem = (item: number | undefined): string => (item === undefined ? "" : `item ${item + 1}: `);

/** A refusal's words for a wrong value of `name`. */
export const faultOf = (arg: Arg, value: unknown, name: string, item?: number): string =>
	arg.fault?.(value, name, item) ?? `${inItem(item)}"${name}" must be ${arg.expected}`;

/** Names as a refusal lists them: `"a", "b" and "c"`. */
export const quoted = (names: readonly string[], last = "and"): string => {
	const all = names.map((name) => `"${name}"`);
	return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} ${last} ${all.at(-1)}`;
};

const shown = (schema: JsonSchema, description: string | undefined): JsonSchema =>
	description === undefined ? schema : { ...schema, description };

/** A text. One of only spaces counts as missing, unless the argument may be empty. */
export const text = (description?: string, opts: { empty?: boolean; hint?: string } = {}): Arg<string> => ({
	schema: shown({ type: "string" }, description),
	expected: opts.empty ? "a text" : "a non-empty text",
	...(opts.hint === undefined ? {} : { hint: opts.hint }),
	is: (v): v is string => typeof v === "string" && (opts.empty === true || v.trim() !== "")
});

export const wholeNumber = (description?: string, opts: { min?: number; what?: string } = {}): Arg<number> => {
	const min = opts.min ?? 1;
	const form = min === 1 ? "a whole number above 0" : `a whole number, ${min} or more`;
	return {
		schema: shown({ type: "integer" }, description),
		expected: opts.what === undefined ? form : `${opts.what}, ${form}`,
		...(opts.what === undefined ? {} : { hint: opts.what }),
		is: (v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min
	};
};

export const flag = (description?: string): Arg<boolean> => ({
	schema: shown({ type: "boolean" }, description),
	expected: "true or false",
	is: (v): v is boolean => typeof v === "boolean"
});

/** A session's name, by the grammar every reserve holds it to. */
export const sessionName = (description?: string, opts: { hint?: string } = {}): Arg<string> => ({
	...text(description, opts),
	is: (v): v is string => typeof v === "string" && SESSION_RE.test(v),
	fault: (_value, name, item) => `${inItem(item)}the session name must match [A-Za-z0-9._-]{1,64} ("${name}")`
});

const named = (fits: (value: string) => boolean, expected: string, description: string | undefined): Arg<string> => ({
	...text(description),
	expected,
	is: (v): v is string => typeof v === "string" && fits(v)
});

export const repoOwner = (description?: string): Arg<string> =>
	named((v) => REPO_OWNER_RE.test(v), "a repo owner: letters, digits, - and _", description);

export const repoName = (description?: string): Arg<string> =>
	named((v) => REPO_NAME_RE.test(v), "a repo name without the owner", description);

export const repoFullName = (description?: string): Arg<string> => named(isRepoFullName, "a repo as owner/name", description);

/** A list of npm package names. */
export const packageNames = (description?: string): Arg<string[]> =>
	listOf(
		{
			...text(),
			expected: `a name that must match npm's package-name grammar and be at most ${PACKAGE_NAME_MAX} characters`,
			is: (v): v is string => typeof v === "string" && isPackageName(v)
		},
		description
	);

/** Budgets by name, each 0 or more; `names` are the budgets there are. */
export const budgetsOf = (description: string, names: () => ReadonlySet<string>): Arg<Record<string, number>> => {
	const map = mapOf(wholeNumber(undefined, { min: 0 }), description);
	return {
		...map,
		is: (v): v is Record<string, number> => map.is(v) && Object.keys(v).every((name) => names().has(name)),
		fault: (value, name, item) => {
			const at = inItem(item);
			if (!isRecord(value)) return `${at}"${name}" must be an object, one whole number per budget name`;
			const keys = Object.keys(value);
			if (keys.some((key) => !names().has(key))) return `${at}"${name}" has a name that is not one of this broker's scrub budgets`;
			const wrong = keys.find((key) => !map.is({ [key]: value[key] }));
			return `${at}budget "${wrong}" must be a non-negative integer`;
		}
	};
};

/** A single-use code: six digits, as text or as the number a client makes of them. */
export const code = (description?: string): Arg<string | number> => ({
	schema: shown({ type: "string" }, description),
	expected: "six digits",
	is: (v): v is string | number =>
		typeof v === "number" ? Number.isInteger(v) && v >= 0 && v <= 999_999 : typeof v === "string" && /^[0-9]{6}$/.test(v)
});

export const oneOf = <T extends string>(values: readonly T[], description?: string): Arg<T> => ({
	schema: shown({ type: "string", enum: [...values] }, description),
	expected: `one of ${values.map((v) => `"${v}"`).join(", ")}`,
	is: (v): v is T => values.some((value) => value === v)
});

/** A list with at least one entry. */
export const listOf = <T>(
	item: Arg<T>,
	description?: string,
	opts: { minItems?: number; unique?: boolean; empty?: boolean } = {}
): Arg<T[]> => ({
	schema: shown({ type: "array", ...(opts.minItems === undefined ? {} : { minItems: opts.minItems }), items: item.schema }, description),
	expected: `${opts.empty ? "a list" : "a non-empty list"}, each entry ${item.expected}${opts.unique ? ", each once" : ""}`,
	is: (v): v is T[] =>
		Array.isArray(v) &&
		(opts.empty || v.length > 0) &&
		v.every((entry) => item.is(entry)) &&
		(!opts.unique || new Set(v).size === v.length),
	entry: item,
	fault(value, name, at) {
		const bad = Array.isArray(value) ? value.findIndex((entry) => !item.is(entry)) : -1;
		return bad === -1
			? `${inItem(at)}"${name}" must be ${this.expected}`
			: `${inItem(at)}"${name}" entry ${bad + 1} must be ${item.expected}`;
	}
});

/** An object with free names, or with exactly `keys`. */
export const mapOf = <T>(value: Arg<T>, description?: string, opts: { keys?: readonly string[] } = {}): Arg<Record<string, T>> => ({
	schema: shown({ type: "object" }, description),
	expected: opts.keys
		? `an object with ${opts.keys.map((k) => `"${k}"`).join(", ")}, ${value.expected}`
		: `an object, each value ${value.expected}`,
	is: (v): v is Record<string, T> =>
		isRecord(v) &&
		Object.values(v).every((entry) => value.is(entry)) &&
		(!opts.keys || (Object.keys(v).length === opts.keys.length && opts.keys.every((k) => Object.hasOwn(v, k))))
});

/** The names and forms of an object's arguments. */
export type Args = Readonly<Record<string, Arg>>;

const properties = (args: Args): JsonSchema => Object.fromEntries(Object.entries(args).map(([name, arg]) => [name, arg.schema]));

const requiredNames = (args: Args): string[] => Object.keys(args).filter((name) => !args[name]?.optional);

/** The first kind of thing wrong with an object's arguments: all that are missing, else one that isn't taken, else one of
 * the wrong form. */
export type Fault = { missing: string[] } | { unknown: string } | { wrong: string };

/** An empty text or list counts as missing where the argument's form turns it down. */
const isMissing = (arg: Arg | undefined, value: unknown): boolean =>
	value === undefined ||
	(((typeof value === "string" && value.trim() === "") || (Array.isArray(value) && value.length === 0)) && !arg?.is(value));

/** Holds an object's values against the arguments it may and must have. `undefined` counts as left out. */
export function faultIn(
	args: Args,
	required: readonly string[],
	allowed: readonly string[],
	value: Record<string, unknown>
): Fault | undefined {
	const given = (name: string): unknown => (Object.hasOwn(value, name) ? value[name] : undefined);
	const missing = required.filter((name) => isMissing(args[name], given(name)));
	if (missing.length > 0) return { missing };
	const present = Object.keys(value).filter((name) => given(name) !== undefined);
	const unknown = present.find((name) => !allowed.includes(name));
	if (unknown !== undefined) return { unknown };
	const wrong = present.find((name) => !args[name]?.is(value[name]));
	return wrong === undefined ? undefined : { wrong };
}

/** An object with these arguments and no others. */
export const objectOf = (args: Args): Arg<Record<string, unknown>> => ({
	schema: { type: "object", additionalProperties: false, properties: properties(args), required: requiredNames(args) },
	expected: `an object with ${requiredNames(args)
		.map((n) => `"${n}"`)
		.join(" and ")}`,
	is: (v): v is Record<string, unknown> => isRecord(v) && faultIn(args, requiredNames(args), Object.keys(args), v) === undefined,
	fields: args
});

/** Any value: the choice that takes it says its form. */
export const anyValue = (description?: string): Arg => ({
	schema: shown({}, description),
	expected: "a value",
	is: (v): v is unknown => v !== undefined && v !== null
});

export const anyObject = (description?: string): Arg<Record<string, unknown>> => ({
	schema: shown({ type: "object" }, description),
	expected: "an object",
	is: isRecord
});

export const optional = <T>(arg: Arg<T>): Arg<T> => ({ ...arg, optional: true });

/** What one value of the choosing argument takes beyond what every call of the action takes. */
export interface Case {
	takes: readonly string[];
	may?: readonly string[];
	/** An argument whose form this case narrows. */
	forms?: Args;
	/** Why this case doesn't take an argument, where naming it isn't enough. */
	refuses?: Readonly<Record<string, string>>;
	/** A choice inside: what the entries of this case's list take. */
	choose?: Choice;
}

export interface Choice {
	by: string;
	cases: Readonly<Record<string, Case>>;
}

/** An action in the list: every argument it has, and which belong together. */
export type ScrubEntry = Omit<ScrubActionDecl, "schema"> & {
	args: Args;
	/** With a choice: what every call takes. */
	common?: readonly string[];
	choose?: Choice;
};

/** The help's rules for a choice: which names each value needs beyond `required`. A last case that needs others than all
 * the rest gets one rule with an `else`, and values that need the same names share a rule. */
function rules({ by, cases }: Choice, required: readonly string[]): JsonSchema[] {
	const extra = Object.entries(cases).map(([value, c]) => ({ value, names: c.takes.filter((name) => !required.includes(name)) }));
	const last = extra.at(-1);
	const rest = extra.slice(0, -1);
	const shared = rest[0]?.names.filter((name) => rest.every((c) => c.names.includes(name))) ?? [];
	const when = (values: string[]): JsonSchema => ({
		properties: { [by]: values.length === 1 ? { const: values[0] } : { enum: values } },
		required: [by]
	});
	const split = last !== undefined && last.names.length > 0 && shared.length > 0;
	const out: JsonSchema[] = [];
	if (split) out.push({ if: when([last.value]), then: { required: last.names }, else: { required: shared } });
	const groups = new Map<string, { values: string[]; names: string[] }>();
	for (const c of split ? rest : extra) {
		const names = split ? c.names.filter((name) => !shared.includes(name)) : c.names;
		if (names.length === 0) continue;
		const key = names.join();
		const group = groups.get(key) ?? { values: [], names };
		group.values.push(c.value);
		groups.set(key, group);
	}
	for (const { values, names } of groups.values()) out.push({ if: when(values), then: { required: names } });
	return out;
}

/** The schema the help shows for an entry. */
export function helpSchema({ args, common, choose }: Pick<ScrubEntry, "args" | "common" | "choose">): ToolInputSchema {
	const required = common ? [...common] : requiredNames(args);
	const allOf = choose ? rules(choose, required) : [];
	return {
		type: "object",
		additionalProperties: false,
		properties: properties(args),
		...(required.length > 0 ? { required } : {}),
		...(allOf.length > 0 ? { allOf } : {})
	};
}

/** A schema without its description: what two arguments of one name are compared by. */
const shape = ({ description: _description, ...rest }: JsonSchema): JsonSchema => rest;

/** One form that takes all of `forms`. */
function anyForm(forms: readonly JsonSchema[]): JsonSchema {
	const distinct = [...new Map(forms.map((form) => [JSON.stringify(shape(form)), shape(form)])).values()];
	const [only, ...more] = distinct;
	return only && more.length === 0 ? only : { anyOf: distinct };
}

/**
 * Every argument of the list once, as the tool is advertised: wider than the check, so that a client which follows it can
 * send every call the check takes. What belongs together stands in the help.
 */
export function advertisedProperties(list: readonly ScrubEntry[]): JsonSchema {
	const uses = new Map<string, { actions: string[]; forms: JsonSchema[] }>();
	for (const { action, args } of list)
		for (const [name, arg] of Object.entries(args)) {
			const use = uses.get(name) ?? { actions: [], forms: [] };
			use.actions.push(action);
			use.forms.push(arg.schema);
			uses.set(name, use);
		}
	return Object.fromEntries(
		[...uses].map(([name, { actions, forms }]) => [name, { ...anyForm(forms), description: `for ${actions.join(", ")}` }])
	);
}
