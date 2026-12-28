/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/check.ts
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
 * The one look at a scrub call's arguments, before anything else happens (#387): every argument is in the action's entry,
 * taken by this kind, step or field, and of the right form, and nothing required is missing. Nothing is dropped,
 * converted or guessed. It knows no state, config or caller, and a refusal never holds anything of what was sent.
 */

import { SCRUB_ACTION_ARG, SCRUB_LIST } from "./actions.ts";
import { faultIn, faultOf, quoted, type Args, type Case, type Choice, type ScrubEntry } from "./arguments.ts";
import { isRecord } from "./rest.ts";

/** A call that passed: its action, and the arguments as they came. */
export interface ScrubCall {
	action: string;
	args: Record<string, unknown>;
}

/** The call, or the refusal's words; `action` is left out for a call that names no action there is. */
export type ScrubCheck = { ok: true; call: ScrubCall } | { ok: false; action?: string; text: string };

/** No refusal of the list is near it. */
const TEXT_MAX = 1000;
/** A token shorter than this, which the CLI never makes, only counts as a whole value. */
const TOKEN_WHOLE_BELOW = 16;

const HELP = `scrub({ ${SCRUB_ACTION_ARG}: "help" })`;

/** Six digits as a code is compared: a number padded, separators of a text left out. */
const digits = (value: unknown): string | undefined => {
	const read =
		typeof value === "number" && Number.isInteger(value) && value >= 0
			? String(value).padStart(6, "0")
			: typeof value === "string"
				? value.replace(/[\s._-]/g, "")
				: undefined;
	return read !== undefined && /^[0-9]{6}$/.test(read) ? read : undefined;
};

/**
 * Where the call's own token or code stands a second time, in words that hold nothing of the call: the argument's name
 * if the list has it, and the place of an entry in a list. No nesting is too deep for it.
 */
function secretPlace(entry: ScrubEntry, raw: Record<string, unknown>): { place: string; secret: string } | undefined {
	const token = typeof raw.scrubToken === "string" && raw.scrubToken !== "" ? raw.scrubToken : undefined;
	const otp = digits(raw.otp);
	const found = (value: unknown): string | undefined => {
		if (token !== undefined && typeof value === "string" && (token.length < TOKEN_WHOLE_BELOW ? value === token : value.includes(token)))
			return "scrubToken";
		return otp !== undefined && digits(value) === otp ? "otp" : undefined;
	};
	/** What of the call stands anywhere in a value, names of objects included; it walks with a list of its own. */
	const within = (value: unknown): { secret: string; named: boolean } | undefined => {
		const left = [value];
		while (left.length > 0) {
			const at = left.pop();
			const secret = found(at);
			if (secret) return { secret, named: false };
			if (Array.isArray(at)) for (const below of at) left.push(below);
			else if (isRecord(at))
				for (const [key, below] of Object.entries(at)) {
					const inKey = found(key);
					if (inKey) return { secret: inKey, named: true };
					left.push(below);
				}
		}
		return undefined;
	};
	// Each part of the call with the words for its place: an argument, an entry of a list, or a listed field of one.
	for (const [name, value] of Object.entries(raw)) {
		if (name === "scrubToken" || name === "otp") continue;
		const arg = Object.hasOwn(entry.args, name) ? entry.args[name] : undefined;
		const whole = arg ? `"${name}"` : "an argument";
		const fields = arg?.entry?.fields;
		const parts: Array<[string, unknown]> =
			arg && Array.isArray(value)
				? value.flatMap((item, i): Array<[string, unknown]> => {
						if (!fields || !isRecord(item)) return [[`${whole} entry ${i + 1}`, item]];
						return Object.entries(item).map(([field, below]) => [
							`item ${i + 1}${Object.hasOwn(fields, field) ? ` "${field}"` : ""}`,
							{ [field]: below }
						]);
					})
				: [[whole, value]];
		for (const [place, part] of [[whole, { [name]: null }], ...parts] as const) {
			const hit = within(part);
			if (hit) return { place: hit.named ? "the name of an argument" : place, secret: hit.secret };
		}
	}
	return undefined;
}

/** What this call takes: the entry's names, or with a choice what the chosen case adds, and why it doesn't take others. */
interface Taken {
	/** How a refusal calls the action, with its chosen kind, step or field. */
	label: string;
	required: string[];
	allowed: string[];
	forms: Args;
	refuses: Readonly<Record<string, string>>;
	/** The choice inside the chosen case, for the entries of its list. */
	inner?: Choice;
}

const aList = (value: unknown): value is unknown[] => Array.isArray(value) && value.length > 0;

const needsChoice = (label: string, { by, cases }: Choice): string => `${label} needs a "${by}": ${quoted(Object.keys(cases), "or")}`;

/** The case of `choice` the call picked, or undefined. */
const chosen = ({ by, cases }: Choice, raw: Record<string, unknown>): { value: string; picked: Case } | undefined => {
	const value = Object.hasOwn(raw, by) ? raw[by] : undefined;
	const picked = typeof value === "string" && Object.hasOwn(cases, value) ? cases[value] : undefined;
	return typeof value === "string" && picked ? { value, picked } : undefined;
};

function taken(entry: ScrubEntry, raw: Record<string, unknown>): Taken | { text: string } {
	const label = `scrub ${entry.action}`;
	const { args, common = [], choose } = entry;
	if (!choose) {
		const names = Object.keys(args);
		return { label, required: names.filter((name) => !args[name]?.optional), allowed: names, forms: args, refuses: {} };
	}
	const pick = chosen(choose, raw);
	if (!pick) return { text: needsChoice(label, choose) };
	const { takes, may = [], forms = {}, refuses = {}, choose: inner } = pick.picked;
	const required = [...common, ...takes];
	return {
		label: `${label} ${choose.by} "${pick.value}"`,
		required,
		allowed: [...required, ...may],
		forms: { ...args, ...forms },
		refuses,
		inner
	};
}

/** The words for names that are missing: one comes with what the list says about it. */
const needs = (label: string, forms: Args, missing: readonly string[]): string => {
	const [only, ...more] = missing;
	const hint = more.length === 0 && only !== undefined ? forms[only]?.hint : undefined;
	return `${label} needs ${quoted(missing)}${hint === undefined ? "" : `: ${hint}`}`;
};

/** One object of a call and how a refusal speaks of it: the call itself, or with `item` an entry of its list. */
interface Held {
	forms: Args;
	required: readonly string[];
	allowed: readonly string[];
	action: string;
	/** The action with the choice made, and that choice alone. */
	label: string;
	chosen: string;
	refuses?: Readonly<Record<string, string>>;
	item?: number;
}

/** The words for the first thing wrong with an object's names and values, or undefined. */
function firstFault(value: Record<string, unknown>, held: Held): string | undefined {
	const { forms, allowed, item, action } = held;
	const at = item === undefined ? held.label : `${action}: item ${item + 1}`;
	const fault = faultIn(forms, held.required, allowed, value);
	if (!fault) return undefined;
	if ("missing" in fault) return needs(at, forms, fault.missing);
	if ("unknown" in fault) {
		const why = held.refuses && Object.hasOwn(held.refuses, fault.unknown) ? held.refuses[fault.unknown] : undefined;
		if (why !== undefined) return `scrub ${why}`;
		return Object.hasOwn(forms, fault.unknown)
			? `${at} doesn't take "${fault.unknown}"${held.chosen}`
			: `${item === undefined ? action : at} doesn't take one of the ${item === undefined ? "arguments" : "fields"} given; it takes ${allowed.length > 0 ? quoted(allowed) : "no arguments"}`;
	}
	const form = forms[fault.wrong];
	return form && `${action}: ${faultOf(form, value[fault.wrong], fault.wrong, item)}`;
}

/** The refusal's words for the call's arguments, without its ending, or undefined when it may run. */
function refusal(entry: ScrubEntry, raw: Record<string, unknown>): string | undefined {
	const action = `scrub ${entry.action}`;
	const second = secretPlace(entry, raw);
	if (second) return `${action}: ${second.place} contains this call's own "${second.secret}"`;
	const what = taken(entry, raw);
	if ("text" in what) return what.text;
	const { label, required, allowed, forms, refuses, inner } = what;
	// A choice inside the case is asked for like the outer one, before anything it decides is held to a form.
	const pick = inner && chosen(inner, raw);
	if (inner && !pick) return needsChoice(label, inner);
	// The entries of a list of objects are held to their own fields after the call's own arguments.
	const objects = inner && Object.keys(forms).find((name) => forms[name]?.entry?.fields);
	const list = objects === undefined ? undefined : forms[objects];
	const shallow: Args = list && objects !== undefined ? { ...forms, [objects]: { ...list, is: aList, fault: undefined } } : forms;
	const { [SCRUB_ACTION_ARG]: _action, ...rest } = raw;
	const said = firstFault(rest, { forms: shallow, required, allowed, action, label, chosen: "", refuses });
	if (said !== undefined || !inner || !pick || objects === undefined) return said;
	const fields = list?.entry?.fields ?? {};
	const needed = [...Object.keys(fields).filter((field) => !fields[field]?.optional), ...pick.picked.takes];
	const allows = [...needed, ...(pick.picked.may ?? [])];
	const each = {
		forms: fields,
		required: needed,
		allowed: allows,
		action,
		label,
		chosen: ` with ${inner.by} "${pick.value}"`
	};
	const items = raw[objects];
	for (const [i, value] of (Array.isArray(items) ? items : []).entries()) {
		if (!isRecord(value)) return `${action}: "${objects}" entry ${i + 1} must be ${list?.entry?.expected}`;
		const of = firstFault(value, { ...each, item: i });
		if (of !== undefined) return of;
	}
	return undefined;
}

/** Holds a whole call against the action list. `help` answers whatever else is in the call. */
export function checkCall(raw: Record<string, unknown>): ScrubCheck {
	const action = raw[SCRUB_ACTION_ARG];
	if (typeof action !== "string")
		return { ok: false, text: `scrub requires "${SCRUB_ACTION_ARG}": call ${HELP} for every action with its schema and budget` };
	const call: ScrubCall = { action, args: raw };
	if (action === "help") return { ok: true, call };
	const entry = SCRUB_LIST.find((e) => e.action === action);
	if (!entry) return { ok: false, text: `this scrub action is not one of this broker's scrub actions; ${HELP} lists them` };
	const said = refusal(entry, raw);
	if (said === undefined) return { ok: true, call };
	const ending = action === "reserve" ? "Nothing was reserved." : "Nothing was run.";
	return { ok: false, action, text: `${said}. ${ending}`.slice(0, TEXT_MAX) };
}
