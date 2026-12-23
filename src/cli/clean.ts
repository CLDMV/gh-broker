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

/** What is printed in place of an agent's name that is not shown. */
export const NOT_SHOWN = "(name not shown)";

/** The longest agent-written name that is shown. */
export const MAX_SHOWN = 200;

/** An agent-written name (session, folder, socket, key) as printed: itself when it is plain and at most {@link MAX_SHOWN} characters, otherwise {@link NOT_SHOWN}. */
export const shown = (s: string = ""): string => (isPlain(s) && s.length <= MAX_SHOWN ? s : NOT_SHOWN);

/** The frame of our own code a thrown error came from, as `file:line`, or undefined. */
const thrownAt = (err: Error): string | undefined => {
	const stack = typeof err.stack === "string" ? err.stack : "";
	// The frames come after the message, so a message can't put a frame of its own in front of them.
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
 * An error as printed, built from its known fields and never by searching a message. A system
 * error becomes Node's own text, with its paths through {@link shown}; a plain `Error` is its
 * message, cleaned; any other error is its code or name and where it was thrown, without the
 * message, which can quote a file an agent wrote.
 */
export function why(err: unknown): string {
	if (!(err instanceof Error)) return "unknown error";
	const e = err as NodeJS.ErrnoException & { dest?: unknown };
	if (typeof e.code === "string" && /^[A-Z0-9_]+$/.test(e.code) && typeof e.errno === "number" && typeof e.syscall === "string") {
		const text = getSystemErrorMap().get(e.errno)?.[1];
		const call = e.syscall.split(" ")[0]!;
		const shownPaths =
			(typeof e.path === "string" ? ` '${shown(e.path)}'` : "") + (typeof e.dest === "string" ? ` -> '${shown(e.dest)}'` : "");
		return `${e.code}${text ? `: ${text}` : ""}${/^\w+$/.test(call) ? `, ${call}` : ""}${shownPaths}`;
	}
	if (err.name === "Error" && !("code" in err)) return clean(err.message);
	const kind = typeof e.code === "string" && /^[A-Z0-9_]+$/.test(e.code) ? e.code : /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : "error";
	const at = thrownAt(err);
	return `${kind}${at ? ` at ${at}` : ""}, details not shown`;
}
