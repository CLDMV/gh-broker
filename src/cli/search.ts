/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/search.ts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * `gh-broker search owner/repo`: searches a fresh clone of the repo, and of its wiki, for the scrub's approved words
 * and reports to the broker. It runs as the agent's user with that user's own git access. The words come over the
 * broker's socket and are only ever in memory. The clones are removed however it ends.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { constants, tmpdir, userInfo } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isRepoFullName } from "../core/verbs/scrub/names.ts";
import { isRecord } from "../core/verbs/scrub/rest.ts";
import { escapeText } from "../escape-text.ts";
import { digestOf } from "../scrub/approval.ts";
import { runGit, searchClone, type Found, type Searched } from "../scrub/git-search.ts";
import { shown, type WordList } from "../scrub/words.ts";
import { agentGroup, DEFAULT_AGENTS_DIR, socketPath } from "./agents.ts";
import { rpcOver } from "./smoke.ts";

export const SEARCH_HELP = `search <owner/repo> --lock <file> [--socket <path>] [--ssh]

Searches a fresh clone of the repo and of its wiki for the words the scrub was approved with, in every file version,
path, commit message, author, tag and ref name, and reports to the broker. --lock is the scrub's lock.json.
--socket is your broker socket, when it isn't the usual one. --ssh clones over git@github.com instead of HTTPS.
Exits 0 when the report was sent, also with hits.`;

type Out = { log: (m: string) => void; error: (m: string) => void };
/** What `search_words` answers. `wiki` is the repo's `has_wiki`. */
type Words = WordList & { private: boolean; wiki: boolean };
type Wiki = Searched | null | "unsure" | "unread";

/** How long one answer of the broker may take. */
const ANSWER_MS = 60_000;
/** What GitHub says for a repo that isn't there, over HTTPS and SSH. */
const NOT_THERE = /(?:remote|ERROR): Repository not found/;

/** One digest over the built files that decide what a search finds, so the broker can tell another version apart. */
export function rulesDigest(): string {
	const here = fileURLToPath(import.meta.url);
	const files = ["../scrub/words", "../scrub/git-search", "./search"];
	return digestOf(files.map((file) => readFileSync(new URL(`${file}${extname(here)}`, import.meta.url), "utf8")));
}

/** A text from somewhere else as it may be printed: line by line, hidden where it holds a word, and escaped. */
const printable = (list: WordList | undefined, text: string): string =>
	text
		.split("\n")
		.map((line) => escapeText(shown(list, line, "(a line with a listed word)")))
		.join("\n");

const NAMED = { file: "file", path: "path", name: "name of a branch or tag" } as const;
const TEXTS = { message: "commit message", author: "author", committer: "committer", tag: "tag" } as const;

function placeLine({ kind, path, commit, words }: Found): string {
	const what = kind === "file" || kind === "path" || kind === "name" ? NAMED[kind] : TEXTS[kind];
	const named = path === undefined ? "" : ` "${escapeText(path)}"`;
	const at = commit === undefined ? "" : ` ${kind === "name" ? "at" : "in commit"} ${commit.slice(0, 12)}`;
	return `${what}${named}${at}: ${words} of the words`;
}

/** The broker's socket, as a call of the `scrub` tool that gives its answer's text. */
async function broker(path: string, user: string, signal: AbortSignal) {
	const socket = createConnection(path);
	const lost = new Promise<never>((_resolve, reject) => {
		socket.on("error", (err) => reject(new Error(`the broker's socket failed (${"code" in err ? String(err.code) : "no code"})`)));
		socket.once("close", () => reject(new Error("the broker closed the connection")));
		signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
	});
	lost.catch(() => {}); // Each request races against it; without a request there is nobody to tell.
	await Promise.race([new Promise((resolve) => socket.once("connect", resolve)), lost]).catch((err: unknown) => {
		socket.destroy();
		throw new Error(
			`Can't open the broker's socket ${path}. Run this as the agent's user, with its broker group: ` +
				`sg ${agentGroup(user)} -c "…". Nothing was searched.`,
			{ cause: err }
		);
	});
	const send = rpcOver(socket);
	const request = async (method: string, params: unknown): Promise<unknown> => {
		let timer: NodeJS.Timeout | undefined;
		const late = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(new Error("the broker didn't answer in time")), ANSWER_MS);
		});
		try {
			return await Promise.race([send(method, params), lost, late]);
		} finally {
			clearTimeout(timer);
		}
	};
	await request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "gh-broker-search", version: "1" } });
	socket.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
	return {
		close: () => socket.destroy(),
		async scrub(args: Record<string, unknown>): Promise<{ text: string; refused: boolean }> {
			const answer = await request("tools/call", { name: "scrub", arguments: args });
			const content: unknown = isRecord(answer) && Array.isArray(answer.content) ? answer.content[0] : undefined;
			if (!isRecord(answer) || !isRecord(content) || typeof content.text !== "string") throw new Error("the broker's answer has no text");
			return { text: content.text, refused: answer.isError === true };
		}
	};
}

/** JSON's value, or undefined where the text is none. Nothing of the text goes into an error. */
function parsed(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function tokenIn(file: string): string {
	const held = parsed(readFileSync(file, "utf8"));
	if (!isRecord(held) || typeof held.token !== "string" || held.token === "")
		throw new Error(`the lock file ${file} holds no token. Nothing was searched.`);
	return held.token;
}

function wordsOf(text: string): Words {
	const held = parsed(text);
	if (
		!isRecord(held) ||
		typeof held.list !== "string" ||
		!Array.isArray(held.words) ||
		!held.words.every((word): word is string => typeof word === "string") ||
		typeof held.private !== "boolean" ||
		typeof held.wiki !== "boolean"
	)
		throw new Error("the broker's answer to search_words isn't in the form this command knows. Nothing was searched.");
	return { id: held.list, words: held.words, private: held.private, wiki: held.wiki };
}

export async function searchCommand(argv: string[], out: Out): Promise<number> {
	let args;
	try {
		args = parseArgs({
			args: argv,
			allowPositionals: true,
			options: { lock: { type: "string" }, socket: { type: "string" }, ssh: { type: "boolean" }, help: { type: "boolean", short: "h" } }
		});
	} catch (err) {
		out.error(`gh-broker search: ${escapeText(err instanceof Error ? err.message : "wrong arguments")}\n${SEARCH_HELP}`);
		return 2;
	}
	const { values, positionals } = args;
	if (values.help) {
		out.log(SEARCH_HELP);
		return 0;
	}
	const [repo = "", ...more] = positionals;
	if (!isRepoFullName(repo) || more.length > 0 || values.lock === undefined) {
		out.error(`gh-broker search: name one repo as owner/name, and --lock.\n${SEARCH_HELP}`);
		return 2;
	}
	const stop = new AbortController();
	const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
	let caught: (typeof signals)[number] | undefined;
	const onSignal = (name: (typeof signals)[number]): void => {
		caught = name;
		stop.abort();
	};
	for (const name of signals) process.on(name, onSignal);
	let folder: string | undefined;
	let session: Awaited<ReturnType<typeof broker>> | undefined;
	let list: Words | undefined;
	let code = 1;
	try {
		const scrubToken = tokenIn(values.lock);
		const user = userInfo().username;
		session = await broker(values.socket ?? socketPath(DEFAULT_AGENTS_DIR, user), user, stop.signal);
		const asked = await session.scrub({ action: "search_words", scrubToken });
		if (asked.refused)
			throw new Error(
				asked.text.includes("not one of this broker's scrub actions")
					? "This broker has no search_words yet. Update the broker. Nothing was searched."
					: `${printable(undefined, asked.text)}\nNothing was searched.`
			);
		list = wordsOf(asked.text);
		if (list.words.length === 0) {
			out.log("The list has no words, so there is nothing to search. No report is needed.");
			return (code = 0);
		}
		folder = mkdtempSync(join(tmpdir(), "gh-broker-search-"));
		const found = await search(repo, values.ssh === true, folder, list, stop.signal, out);
		stop.signal.throwIfAborted();
		const sent = await session.scrub({
			action: "search_report",
			scrubToken,
			report: { list: list.id, rules: rulesDigest(), ...found.repo, wiki: found.wiki }
		});
		const reply = parsed(sent.text);
		const said = printable(list, typeof reply === "string" ? reply : sent.text);
		if (sent.refused) throw new Error(`the broker didn't take the report: ${said}`);
		out.log(summary(found.repo, found.wiki));
		out.log(said);
		code = 0;
	} catch (err) {
		// What git and this file say is masked already, or holds nothing from elsewhere.
		const why = err instanceof Error ? err.message : "it failed";
		out.error(`gh-broker search: ${caught ? `stopped by ${caught}. Nothing was sent.` : printable(list, why)}`);
		if (caught) code = 128 + constants.signals[caught];
	} finally {
		session?.close();
		for (const name of signals) process.off(name, onSignal);
		if (folder !== undefined)
			try {
				rmSync(folder, { recursive: true, force: true });
			} catch {
				out.error(`gh-broker search: the clone couldn't be removed. Delete it yourself: ${folder}`);
				code = 1;
			}
	}
	return code;
}

/** Clones the repo and its wiki into the folder and searches both. */
async function search(
	repo: string,
	ssh: boolean,
	folder: string,
	list: Words,
	signal: AbortSignal,
	out: Out
): Promise<{ repo: Searched; wiki: Wiki }> {
	const clone = async (suffix: string, name: string, label: string): Promise<Searched> => {
		const dir = join(folder, name);
		const url = `${ssh ? "git@github.com:" : "https://github.com/"}${repo}${suffix}`;
		await runGit(["clone", "--mirror", "--quiet", "--template=", "--", url, dir], { list, signal });
		return searchClone({ dir, list, signal, onPlace: (place) => out.log(`Found: ${label}${placeLine(place)}`) });
	};
	const code = await clone(".git", "repo", "");
	try {
		return { repo: code, wiki: await clone(".wiki.git", "wiki", "wiki, ") };
	} catch (err) {
		signal.throwIfAborted();
		const why = err instanceof Error ? err.message : "it failed";
		// A switched-off wiki of a private repo may answer "not there" and still be there.
		if (NOT_THERE.test(why)) return { repo: code, wiki: list.private && !list.wiki ? "unsure" : null };
		out.log(`The wiki wasn't read: ${printable(list, why)}`);
		return { repo: code, wiki: "unread" };
	}
}

function summary({ counted, unread, places }: Searched, wiki: Wiki): string {
	const also = wiki === null ? "none" : typeof wiki === "string" ? wiki : `searched, found in ${wiki.places} places`;
	return (
		`Searched ${counted.files} file versions, ${counted.commits} commits, ${counted.refs} refs. ` +
		`Not read: ${unread.binary} binary, ${unread.lfs} LFS, ${unread.large} over 20 MiB. ` +
		`Found in ${places} places. Wiki: ${also}. The report was sent.`
	);
}
