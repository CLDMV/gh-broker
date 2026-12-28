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
}

const shown = (schema: JsonSchema, description: string | undefined): JsonSchema =>
	description === undefined ? schema : { ...schema, description };

/** A text. One of only spaces counts as missing, unless the argument may be empty. */
export const text = (description?: string, opts: { empty?: boolean } = {}): Arg<string> => ({
	schema: shown({ type: "string" }, description),
	expected: opts.empty ? "a text" : "a non-empty text",
	is: (v): v is string => typeof v === "string" && (opts.empty === true || v.trim() !== "")
});

export const wholeNumber = (description?: string, opts: { min?: number } = {}): Arg<number> => {
	const min = opts.min ?? 1;
	return {
		schema: shown({ type: "integer" }, description),
		expected: min === 1 ? "a whole number above 0" : `a whole number, ${min} or more`,
		is: (v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min
	};
};

export const flag = (description?: string): Arg<boolean> => ({
	schema: shown({ type: "boolean" }, description),
	expected: "true or false",
	is: (v): v is boolean => typeof v === "boolean"
});

/** A single-use code. The gate judges the digits; here only its type is looked at. */
export const code = (description?: string): Arg<string | number> => ({
	schema: shown({ type: "string" }, description),
	expected: "six digits",
	is: (v): v is string | number =>
		typeof v === "number" ? Number.isInteger(v) && v >= 0 && v <= 999_999 : typeof v === "string" && v.trim() !== ""
});

export const oneOf = <T extends string>(values: readonly T[], description?: string): Arg<T> => ({
	schema: shown({ type: "string", enum: [...values] }, description),
	expected: `one of ${values.map((v) => `"${v}"`).join(", ")}`,
	is: (v): v is T => values.some((value) => value === v)
});

/** A list with at least one entry. */
export const listOf = <T>(item: Arg<T>, description?: string, opts: { minItems?: number; unique?: boolean } = {}): Arg<T[]> => ({
	schema: shown({ type: "array", ...(opts.minItems === undefined ? {} : { minItems: opts.minItems }), items: item.schema }, description),
	expected: `a non-empty list, each entry ${item.expected}${opts.unique ? ", each once" : ""}`,
	is: (v): v is T[] =>
		Array.isArray(v) && v.length > 0 && v.every((entry) => item.is(entry)) && (!opts.unique || new Set(v).size === v.length)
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

/** An object with these arguments and no others. */
export const objectOf = (args: Args): Arg<Record<string, unknown>> => ({
	schema: { type: "object", additionalProperties: false, properties: properties(args), required: requiredNames(args) },
	expected: `an object with ${requiredNames(args)
		.map((n) => `"${n}"`)
		.join(" and ")}`,
	is: (v): v is Record<string, unknown> =>
		isRecord(v) &&
		Object.keys(v).every((name) => Object.hasOwn(args, name)) &&
		Object.entries(args).every(([name, arg]) => (Object.hasOwn(v, name) ? arg.is(v[name]) : arg.optional === true))
});

/** Any value: the choice that takes it says its form. */
export const anyValue = (description?: string): Arg => ({
	schema: shown({}, description),
	expected: "a value",
	is: (v): v is unknown => v !== undefined && v !== null
});

export const optional = <T>(arg: Arg<T>): Arg<T> => ({ ...arg, optional: true });

/** What one value of the choosing argument takes beyond what every call of the action takes. */
export interface Case {
	takes: readonly string[];
	may?: readonly string[];
	/** An argument whose form this case narrows. */
	forms?: Args;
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
