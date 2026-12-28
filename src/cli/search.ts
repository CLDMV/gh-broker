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
 * broker's socket and are only ever in memory. The clones are removed however it ends, unless the process is killed
 * in a way it can't catch.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { constants, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isRepoFullName } from "../core/verbs/scrub/names.ts";
import { isRecord } from "../core/verbs/scrub/rest.ts";
import { escapeText } from "../escape-text.ts";
import { printable, rulesDigest, runGit, searchClone, type Found, type Searched } from "../scrub/git-search.ts";
import type { WordList } from "../scrub/words.ts";
import { agentGroup, DEFAULT_AGENTS_DIR, socketPath } from "./agents.ts";
import { rpcOver } from "./smoke.ts";

export const SEARCH_HELP = `search <owner/repo> --lock <file> [--socket <path>] [--ssh]

Searches a fresh clone of the repo and of its wiki for the words the scrub was approved with, in every file version,
path, commit message, author, tag and ref name, and reports to the broker. --lock is the scrub's lock.json.
What it can't read is counted in the report.
A file version that is at several paths is reported once, with one of its paths.
If it is killed (kill -9, out of memory), delete gh-broker-search-* in your temporary folder yourself.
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
const SENT = {
	before: "\nNothing was sent.",
	sending: "\nThe report was sent, but no usable answer came, so it isn't known whether it was saved. Run the command again.",
	answered: ""
};

const NAMED = { file: "file", path: "path", name: "name of a branch or tag" } as const;
const TEXTS = { message: "commit message", author: "author", committer: "committer", tag: "tag" } as const;

function placeLine({ kind, path, commit, words }: Found): string {
	const what = kind === "file" || kind === "path" || kind === "name" ? NAMED[kind] : TEXTS[kind];
	const named = path === undefined ? "" : ` "${escapeText(path)}"`;
	// A file or path is at more commits than one, and a wrong clock can make this a later one.
	const before = kind === "name" ? "at" : kind === "file" || kind === "path" ? "in a commit, such as" : "in commit";
	const at = commit === undefined ? "" : ` ${before} ${commit.slice(0, 12)}`;
	return `${what}${named}${at}: ${words} of the words`;
}

/** The broker's socket, as a call of the `scrub` tool that gives its answer's text. Losing the socket aborts `stop`. */
async function broker(path: string, user: string, stop: AbortController) {
	const socket = createConnection(path);
	const send = rpcOver(socket);
	const ask = async (pending: Promise<unknown>): Promise<unknown> => {
		const late = AbortSignal.timeout(ANSWER_MS);
		const ended = AbortSignal.any([stop.signal, late]);
		const over = new Promise<never>((_resolve, reject) => {
			const fail = (): void => reject(late.aborted ? new Error("the broker didn't answer in time") : stop.signal.reason);
			if (ended.aborted) fail();
			else ended.addEventListener("abort", fail, { once: true });
		});
		return Promise.race([pending, over]);
	};
	const lost = (): void => stop.abort(new Error("the broker closed the connection"));
	const close = (): void => {
		socket.off("close", lost);
		socket.destroy();
	};
	try {
		await new Promise((resolve, reject) => {
			socket.once("connect", resolve);
			socket.on("error", reject);
		}).catch((err: unknown) => {
			throw new Error(
				`Can't open the broker's socket ${path}. Run this as the agent's user, with its broker group: sg ${agentGroup(user)} -c "…".`,
				{ cause: err }
			);
		});
		socket.once("close", lost);
		await ask(
			send("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "gh-broker-search", version: "1" } })
		);
	} catch (err) {
		close();
		throw err;
	}
	socket.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
	return {
		close,
		async scrub(args: Record<string, unknown>): Promise<{ text: string; refused: boolean }> {
			const answer = await ask(send("tools/call", { name: "scrub", arguments: args }));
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
	if (!isRecord(held) || typeof held.token !== "string" || held.token === "") throw new Error(`the lock file ${file} holds no token.`);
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
		throw new Error("the broker's answer to search_words isn't in the form this command knows.");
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
	const signals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;
	let caught: (typeof signals)[number] | undefined;
	const onSignal = (name: (typeof signals)[number]): void => {
		caught = name;
		stop.abort(new Error(`stopped by ${name}.`));
	};
	for (const name of signals) process.on(name, onSignal);
	let folder: string | undefined;
	let session: Awaited<ReturnType<typeof broker>> | undefined;
	let list: Words | undefined;
	let code = 1;
	/** What the broker may know, for the error's last line. */
	let stage: keyof typeof SENT = "before";
	const remove = (): void => {
		stop.abort();
		if (folder !== undefined) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	};
	// An error nothing catches runs no `finally`.
	process.once("exit", remove);
	try {
		const scrubToken = tokenIn(values.lock);
		const user = userInfo().username;
		session = await broker(values.socket ?? socketPath(DEFAULT_AGENTS_DIR, user), user, stop);
		const asked = await session.scrub({ action: "search_words", scrubToken, repo });
		if (asked.refused)
			throw new Error(
				asked.text.includes("not one of this broker's scrub actions")
					? "This broker has no search_words yet. Update the broker."
					: asked.text
			);
		list = wordsOf(asked.text);
		if (list.words.length === 0) {
			out.log("The list has no words, so there is nothing to search. No report is needed.");
			return (code = 0);
		}
		folder = mkdtempSync(join(tmpdir(), "gh-broker-search-"));
		const found = await search(repo, values.ssh === true, folder, list, stop.signal, out);
		stop.signal.throwIfAborted();
		const report = { list: list.id, rules: rulesDigest(), ...found.repo, wiki: found.wiki };
		stage = "sending";
		const sent = await session.scrub({ action: "search_report", scrubToken, repo, report });
		stage = "answered";
		const reply = parsed(sent.text);
		const said = typeof reply === "string" ? reply : sent.text;
		if (sent.refused) throw new Error(`the broker didn't take the report: ${said}`);
		out.log(summary(found.repo, found.wiki));
		// An error is cleaned where it is printed; this answer is printed here.
		out.log(printable(list, said));
		code = 0;
	} catch (err) {
		// What git and this file say is masked already, or holds nothing from elsewhere.
		// Why it was stopped says more than the error that the stop made.
		const cause: unknown = stop.signal.aborted ? stop.signal.reason : err;
		const why = cause instanceof Error ? cause.message : "it failed";
		out.error(`gh-broker search: ${printable(list, why)}${SENT[stage]}`);
		if (caught) code = 128 + constants.signals[caught];
	} finally {
		session?.close();
		try {
			remove();
		} catch {
			out.error(`gh-broker search: the clone couldn't be removed. Delete it yourself: ${folder}`);
			code = 1;
		}
		process.off("exit", remove);
		// Last: without its handler a second signal would end the process in the middle of the removal.
		for (const name of signals) process.off(name, onSignal);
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
	const clone = async (suffix: string, name: string, label: string, absent?: RegExp): Promise<Searched> => {
		const dir = join(folder, name);
		const url = `${ssh ? "git@github.com:" : "https://github.com/"}${repo}${suffix}`;
		await runGit(["clone", "--mirror", "--quiet", "--template=", "--", url, dir], { list, signal, absent });
		return searchClone({ dir, list, signal, onPlace: (place) => out.log(`Found: ${label}${placeLine(place)}`) });
	};
	const code = await clone(".git", "repo", "");
	try {
		return { repo: code, wiki: await clone(".wiki.git", "wiki", "wiki, ", NOT_THERE) };
	} catch (err) {
		signal.throwIfAborted();
		// A switched-off wiki of a private repo may answer "not there" and still be there.
		if (isRecord(err) && err.absent === true) return { repo: code, wiki: list.private && !list.wiki ? "unsure" : null };
		out.log(`The wiki wasn't read: ${printable(list, err instanceof Error ? err.message : "it failed")}`);
		return { repo: code, wiki: "unread" };
	}
}

const counts = ({ counted, unread, places }: Searched): string =>
	`${counted.commits} commits, ${counted.refs} refs and ${counted.files} file versions, of which ` +
	`${unread.binary} binary and ${unread.large} over 20 MiB weren't read and ${unread.lfs} are LFS pointers. ` +
	`${unread.commits} commits and ${unread.tags} tags over 20 MiB weren't read, nor the file names in a tree such a tag points at. ` +
	`${unread.encoding} texts in an unknown encoding may hide a word. Found in ${places} places.`;

const NO_WIKI = { unsure: "GitHub shows none, but a switched-off one looks the same.", unread: "it couldn't be read." };

function summary(code: Searched, wiki: Wiki): string {
	const also = wiki === null ? "none." : typeof wiki === "string" ? NO_WIKI[wiki] : `searched ${counts(wiki)}`;
	return `Searched ${counts(code)}\nWiki: ${also}\nThe report was sent.`;
}
