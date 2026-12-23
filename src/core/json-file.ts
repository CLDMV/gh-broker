/** Names the line of a JSON file that doesn't parse, and the code of one that can't be read. */

import { readFileSync } from "node:fs";

/** The 1-based line of the offset in the text. */
const lineAt = (text: string, offset: number): number => {
	let line = 1;
	for (let i = 0; i < offset && i < text.length; i++) if (text[i] === "\n") line++;
	return line;
};

/**
 * The line a parse error stopped on, when it can be worked out: from the position or the
 * `line N` Node reports, else from where the quoted context sits in the text. Undefined when it
 * can't be told apart (the context isn't found, or the offsets that fit are on different lines).
 */
export function errorLine(text: string, err: unknown): number | undefined {
	const msg = err instanceof Error ? err.message : "";
	const reported = /\(line (\d+) column \d+\)/.exec(msg);
	if (reported) return Number(reported[1]);
	const at = /at position (\d+)/.exec(msg);
	if (at) return lineAt(text, Number(at[1]));
	// "Unexpected token 'g', ..."<context>"... is not valid JSON": the bad character is the
	// eleventh of the context when it starts mid-file, else one of the first eleven.
	const quoted = /^Unexpected token '([\s\S])', (\.\.\.)?"([\s\S]*?)"(\.\.\.)? is not valid JSON$/.exec(msg);
	if (!quoted) return undefined;
	const [, token, lead, context] = quoted;
	const start = lead ? text.indexOf(context!) : 0;
	if (start < 0 || (lead && text.indexOf(context!, start + 1) >= 0)) return undefined; // not found, or found twice
	const offsets = lead ? [start + 10] : [...Array(Math.min(11, context!.length)).keys()].filter((i) => text[i] === token);
	const lines = new Set(offsets.map((o) => lineAt(text, o)));
	return lines.size === 1 ? [...lines][0] : undefined;
}

/** What to say about a file that didn't parse: "not valid JSON", with the line when known. */
export function jsonProblem(text: string, err: unknown): string {
	const line = errorLine(text, err);
	return line === undefined ? "not valid JSON" : `not valid JSON (line ${line})`;
}

/** What to say about a file that couldn't be read: the error's code (from the property, else the one a system error's message starts with). */
export function readProblem(err: unknown): string {
	const code = (err as { code?: unknown } | null)?.code;
	if (typeof code === "string" && /^[A-Z0-9_]+$/.test(code)) return code;
	const lead = err instanceof Error ? /^(E[A-Z0-9]+):/.exec(err.message) : null;
	return lead ? lead[1]! : "could not be read";
}

/**
 * Read and parse a JSON file. On a problem it throws an error whose message says only what went
 * wrong: the code of a read error, or "not valid JSON" with the line when it can be told.
 */
export function readJsonFile(path: string, read: (path: string, encoding: "utf8") => string = readFileSync): unknown {
	let text = "";
	let problem: string | undefined;
	try {
		text = read(path, "utf8");
	} catch (err) {
		problem = readProblem(err);
	}
	let value: unknown;
	if (problem === undefined) {
		try {
			value = JSON.parse(text);
		} catch (err) {
			problem = jsonProblem(text, err);
		}
	}
	if (problem !== undefined) throw new Error(problem);
	return value;
}
