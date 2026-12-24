/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/clean.ts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { basename } from "node:path";
import { getSystemErrorMap } from "node:util";
import { isPlain } from "../core/plain.ts";
import type { McpEntry } from "./mcp-config.ts";

declare const checked: unique symbol;

/**
 * A finished line of output. The agent commands print only a `Line`, and a value gets into one
 * as a number, as a constant, or through a function here that decides how it is shown.
 */
export type Line = string & { readonly [checked]: true };

/** A string known at compile time: never `string`, nor a template with a `string` in it. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- the empty object is the probe
type Fixed<S extends string> = {} extends Record<S, 1> ? never : S;
type Part<V> = 0 extends 1 & V ? never : V extends Line | number ? V : V extends string ? Fixed<V> : never;

/** Makes a {@link Line}: `` line`${shown(name)}: ${count} panes` ``. A `string`, or a template with one in it, does not compile. */
export const line = <const V extends readonly unknown[]>(text: TemplateStringsArray, ...values: V & { [K in keyof V]: Part<V[K]> }): Line =>
	text.reduce((all, part, i) => all + String(values[i - 1]) + part) as Line;

/**
 * Text that came from an agent, made fit to print on a terminal: control characters (C0, DEL and C1,
 * where U+009B is CSI on some terminals), the line and paragraph separators, the bidirectional
 * controls and the zero-width and invisible format characters each become "?". Ordinary names,
 * including other scripts, stay as they are.
 */
/* eslint-disable no-control-regex -- blanking control characters is the point */
const UNSAFE = /[\x00-\x1f\x7f\x80-\x9f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
/* eslint-enable no-control-regex */

export const clean = (s: string = ""): string => s.replace(UNSAFE, "?");

/** The longest a line of a plain error's message is printed. */
const MAX_LINE = 500;
/** One line of an error message: cleaned, runs of blanks reduced to one space, at most {@link MAX_LINE} characters. */
const tidy = (s: string): string => {
	const t = clean(s.replace(/[ \t]+/g, " ")).trim();
	return t.length > MAX_LINE ? `${t.slice(0, MAX_LINE)}...` : t;
};

/** What is printed in place of an agent's name that is not shown. */
export const NOT_SHOWN = "(name not shown)" as Line;

/** The longest agent-written name that is shown. */
export const MAX_SHOWN = 200;

/** An agent-written name (session, folder, socket, key) as printed: itself when it is plain and at most {@link MAX_SHOWN} characters, otherwise {@link NOT_SHOWN}. */
export const shown = (s: string = ""): Line => (isPlain(s) && s.length <= MAX_SHOWN ? s : NOT_SHOWN) as Line;

/** What the operator typed on this command line, cleaned. */
export const typed = (s: string): Line => clean(s) as Line;

/** What is printed in place of a command-line argument that is not shown. */
export const ARGUMENT_NOT_SHOWN = "(argument not shown)";

/**
 * How a typed command-line argument is printed, decided here and nowhere else.
 * A flag (it starts with `-`) is named by what comes before its first `=`, and only when that is
 * `--` and lowercase letters and hyphens; its value is never printed, in either form, and a flag
 * of any other shape is not shown. A plain word is quoted as typed with control characters
 * blanked, except that a word with `://` or `@` in it is not shown, and a word with an `=` is
 * shown only up to the `=`, and only when that part is one of `known` (a credential name).
 * Values of options and pairs, including the ones given with `=`, are never passed here as words.
 */
export function argument(arg: string, known: readonly string[] = []): string {
	const eq = arg.indexOf("=");
	const head = eq >= 0 ? arg.slice(0, eq) : arg;
	if (arg.startsWith("-")) return /^--[a-z]+(?:-[a-z]+)*$/.test(head) ? head : ARGUMENT_NOT_SHOWN;
	if (arg === "" || arg.includes("://") || arg.includes("@")) return ARGUMENT_NOT_SHOWN;
	if (eq >= 0) return known.includes(head) ? head : ARGUMENT_NOT_SHOWN;
	return clean(arg);
}

/** {@link argument} as a {@link Line}, for the agent commands. */
export const arg = (s: string): Line => argument(s) as Line;

/** Lines joined with a comma. */
export const list = (lines: readonly Line[]): Line => lines.join(", ") as Line;

/** The JSON to add by hand: only the broker's entry, which root builds from the user name and its own config. */
export const snippet = (entry: McpEntry): Line => JSON.stringify({ github: entry }, null, "\t") as Line;

/** The frame of our own code a thrown error came from, as `file:line`, or undefined. */
const thrownAt = (err: Error): string | undefined => {
	const stack = typeof err.stack === "string" ? err.stack : "";
	// The frames are read from the stack after the message.
	const head = err.message ? `${err.name}: ${err.message}` : err.name;
	if (!stack.startsWith(head)) return undefined;
	for (const row of stack.slice(head.length).split("\n")) {
		const frame = /^\s+at (?:[^(]*\()?(?:file:\/\/)?(\/[^():]*):(\d+):\d+\)?$/.exec(row);
		if (!frame) continue;
		const file = basename(frame[1]!);
		return isPlain(file) ? `${file}:${frame[2]}` : undefined;
	}
	return undefined;
};

/**
 * An error as printed, built from its known fields and never by searching a message. A `Told` is
 * its text; a system error is Node's own text, with its paths through {@link shown}; a plain
 * `Error` is its message, cleaned; any other error is its code or name and where it was thrown,
 * without the message.
 */
export function why(err: unknown): Line {
	if (err instanceof Told) return err.text;
	if (!(err instanceof Error)) return "unknown error" as Line;
	const e = err as NodeJS.ErrnoException & { dest?: unknown };
	if (typeof e.code === "string" && /^[A-Z0-9_]+$/.test(e.code) && typeof e.errno === "number" && typeof e.syscall === "string") {
		const text = getSystemErrorMap().get(e.errno)?.[1];
		const call = e.syscall.split(" ")[0]!;
		const paths = (typeof e.path === "string" ? ` '${shown(e.path)}'` : "") + (typeof e.dest === "string" ? ` -> '${shown(e.dest)}'` : "");
		return `${e.code}${text ? `: ${text}` : ""}${/^\w+$/.test(call) ? `, ${call}` : ""}${paths}` as Line;
	}
	if (err.name === "Error" && !("code" in err)) return tidy(err.message) as Line;
	const kind = typeof e.code === "string" && /^[A-Z0-9_]+$/.test(e.code) ? e.code : /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : "error";
	const at = thrownAt(err);
	return `${kind}${at ? ` at ${at}` : ""}, details not shown` as Line;
}

/** An error whose message is already a {@link Line}: the agent files throw these, so what leaves them is printable. */
export class Told extends Error {
	/** The message, as the {@link Line} it is (read from the message, so a renamed error reads as renamed). */
	get text(): Line {
		return this.message as Line;
	}
	constructor(message: Line, options?: ErrorOptions) {
		super(message, options);
	}
}

/**
 * Turn any error into a {@link Told}, keeping the original as its cause. A plain `Error` from
 * root's own code keeps its line breaks, each line cleaned, so a failed `gpasswd` reads as it
 * did; every other kind is printed by {@link why}.
 */
export function asTold(err: unknown): Told {
	if (err instanceof Told) return err;
	if (err instanceof Error && err.name === "Error" && !("code" in err))
		return new Told(err.message.split("\n").map(tidy).join("\n") as Line, { cause: err });
	return new Told(why(err), { cause: err });
}

/**
 * Make an error that names `from` (a descriptor path) name `to` (the folder) instead: its `path`
 * and `dest` as they are, its message through {@link shown}.
 */
export function renamed(err: unknown, from: string, to: string): void {
	if (!(err instanceof Error)) return;
	const e = err as Error & { path?: unknown; dest?: unknown };
	err.message = err.message.split(from).join(shown(to));
	if (typeof e.path === "string") e.path = e.path.split(from).join(to);
	if (typeof e.dest === "string") e.dest = e.dest.split(from).join(to);
}
