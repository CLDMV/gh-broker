/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/git-search.ts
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
 * The listed words in a clone of a repo: every file version and path, commit message, author and committer, tag and
 * ref name. Only git's plumbing is asked, so the user's settings don't change what it says. The repo's content is
 * somebody else's: nothing of it is an option or an argument but a checked object id, and whatever leaves this file
 * is masked. A git call that fails or ends early throws.
 */

import { spawn } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { refsOf, type Ref } from "../core/verbs/scrub/refs.ts";
import { escapeText } from "../escape-text.ts";
import { digestOf } from "./approval.ts";
import { shown, wordsIn, type WordList } from "./words.ts";

export type FoundKind = "file" | "path" | "message" | "author" | "committer" | "tag" | "name";
/** One place that holds words: how many different ones, where, and the masked path or ref name. */
export type Found = { kind: FoundKind; path?: string; commit?: string; words: number };
export type Searched = {
	counted: { commits: number; files: number; refs: number };
	/** Files whose content wasn't searched (binary, large) or isn't all there (lfs). Their paths are searched. */
	unread: { binary: number; lfs: number; large: number };
	found: Found[];
	places: number;
	refs: string;
};

const LARGE = 20 * 1024 * 1024;
const MOST_FOUND = 40;
const MOST_NAME = 500;
/** How much of git's error text is kept. */
const MOST_ERROR = 4000;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** Variables that would point git somewhere else, or change what it reads. */
const NOT_INHERITED = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_COMMON_DIR",
	"GIT_INDEX_FILE",
	"GIT_NAMESPACE",
	"GIT_SHALLOW_FILE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES"
];

/** A path or ref name as it may leave: replaced where a reading holds a word, and cut. Who prints it escapes it. */
export function masked(list: WordList, name: Buffer): string {
	const texts = readings(name);
	const free = texts.every((text) => shown(list, text, "") === text);
	return (free ? (texts[0] ?? "") : "(a name with a listed word)").slice(0, MOST_NAME);
}

export type GitCall = {
	list: WordList;
	cwd?: string;
	/** Aborting it kills git and everything it started. */
	signal?: AbortSignal;
	input?: string;
	/** Takes the output as it comes; without it the output is returned. */
	onData?: (chunk: Buffer) => void;
};

/**
 * One git call. git gets the user's own access but no terminal to ask on (a session of its own), runs no hook and
 * follows no replace ref or graft. A call that doesn't end with 0 throws, its error lines masked and escaped.
 */
export function runGit(args: readonly string[], call: GitCall): Promise<Buffer> {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		GIT_NO_REPLACE_OBJECTS: "1",
		GIT_GRAFT_FILE: "/dev/null",
		GIT_TERMINAL_PROMPT: "0",
		SSH_ASKPASS_REQUIRE: "never",
		LC_ALL: "C"
	};
	for (const name of NOT_INHERITED) delete env[name];
	const step = `git ${args[0]}`;
	return new Promise((resolve, reject) => {
		call.signal?.throwIfAborted();
		const child = spawn("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.askPass=", "-c", "protocol.ext.allow=never", ...args], {
			cwd: call.cwd,
			env,
			detached: true
		});
		const kill = (): void => {
			try {
				if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
			} catch {
				// The group is gone: there is nothing to stop.
			}
		};
		call.signal?.addEventListener("abort", kill, { once: true });
		const out: Buffer[] = [];
		let errors = "";
		let failed: unknown;
		child.stdout.on("data", (chunk: Buffer) => {
			if (failed !== undefined) return;
			try {
				if (call.onData) call.onData(chunk);
				else out.push(chunk);
			} catch (err) {
				failed = err;
				kill();
			}
		});
		child.stderr.on("data", (chunk: Buffer) => (errors = (errors + chunk.toString("utf8")).slice(-MOST_ERROR)));
		// A git that ends before it has read its input says why with its exit code.
		child.stdin.on("error", () => {});
		child.stdin.end(call.input ?? "");
		child.on("error", (err) => (failed ??= new Error(`${step} could not be run (${"code" in err ? String(err.code) : "no code"})`)));
		child.on("close", (code, killed) => {
			call.signal?.removeEventListener("abort", kill);
			if (failed !== undefined) return reject(failed);
			if (code === 0) return resolve(Buffer.concat(out));
			const lines = errors
				.split(/[\r\n]+/)
				.filter((line) => line.trim() !== "")
				.map((line) => escapeText(shown(call.list, line, "(a line with a listed word)")));
			reject(new Error(`${step} failed (${killed ?? `exit ${code}`}): ${lines.join(" / ") || "it said nothing"}`));
		});
	});
}

/** The bytes as text: as UTF-8, and where they aren't that, byte for byte as Latin-1 too. */
function readings(bytes: Buffer): string[] {
	const utf8 = bytes.toString("utf8");
	return isUtf8(bytes) ? [utf8] : [utf8, bytes.toString("latin1")];
}

/** A commit or a tag in every reading, the one its `encoding` header names among them. */
function objectReadings(bytes: Buffer): string[] {
	const texts = readings(bytes);
	const named = /^encoding (\S+)$/m.exec(texts[0]?.split("\n\n")[0] ?? "")?.[1];
	if (named === undefined) return texts;
	try {
		return [...texts, new TextDecoder(named).decode(bytes)];
	} catch {
		// An encoding this Node doesn't know: the other readings are searched.
		return texts;
	}
}

/** The base64 lines of an armored signature, which a short word can stand in by chance. */
const withoutSignature = (text: string): string =>
	text.replace(/-----BEGIN [A-Z ]*(?:SIGNATURE|SIGNED MESSAGE)-----[^]*?-----END [A-Z ]*-----/g, (block) =>
		block.replace(/^ ?[A-Za-z0-9+/]{40,}={0,2}$/gm, "")
	);

/** The headers of a commit or tag by name, continuation lines with them, and the message. */
function parts(text: string): { headers: [string, string][]; message: string } {
	const end = text.indexOf("\n\n");
	const headers: [string, string][] = [];
	for (const line of (end < 0 ? text : text.slice(0, end)).split("\n")) {
		const last = headers.at(-1);
		if (line.startsWith(" ") && last) last[1] += `\n${line}`;
		else {
			const space = line.indexOf(" ");
			headers.push(space < 0 ? [line, ""] : [line.slice(0, space), line.slice(space + 1)]);
		}
	}
	return { headers, message: end < 0 ? "" : text.slice(end + 2) };
}

const person = (value: string): string => value.replace(/ \d+ [+-]\d{4}$/, "");

/** The three places of a commit, or the one of a tag, in one reading. */
function textsOf(type: "commit" | "tag", text: string): [FoundKind, string][] {
	const { headers, message } = parts(text);
	const value = (name: string): string => headers.find(([key]) => key === name)?.[1] ?? "";
	if (type === "tag") return [["tag", withoutSignature(`${value("tag")}\n${person(value("tagger"))}\n${message}`)]];
	const known = ["tree", "parent", "author", "committer", "encoding"];
	const others = headers.filter(([key]) => !known.includes(key)).map(([, held]) => held);
	return [
		["author", person(value("author"))],
		["committer", person(value("committer"))],
		["message", withoutSignature([message, ...others].join("\n"))]
	];
}

/** Cuts a stream at a byte and gives each piece; `end` says whether something was left over. */
function pieces(at: number, take: (piece: Buffer) => void): { push: (chunk: Buffer) => void; rest: () => number } {
	let held: Buffer[] = [];
	return {
		push(chunk) {
			let from = 0;
			for (let end = chunk.indexOf(at); end >= 0; end = chunk.indexOf(at, from)) {
				take(Buffer.concat([...held, chunk.subarray(from, end)]));
				held = [];
				from = end + 1;
			}
			if (from < chunk.length) held.push(chunk.subarray(from));
		},
		rest: () => held.length
	};
}

type Obj = { oid: string; type: string; size: number; body?: Buffer };

/**
 * Reads what `cat-file --batch` answers to the ids asked for, one object at a time and in their order. A large file
 * is passed over as it comes, never held.
 */
function batch(ids: readonly string[], take: (object: Obj) => void): { push: (chunk: Buffer) => void; done: () => void } {
	let next = 0;
	let head: Buffer[] = [];
	let object: (Obj & { left: number; held: Buffer[] }) | undefined;
	const wrong = (): Error => new Error("git cat-file answered something else than the objects asked for");
	return {
		push(chunk) {
			let at = 0;
			while (at < chunk.length) {
				if (!object) {
					const end = chunk.indexOf(10, at);
					head.push(chunk.subarray(at, end < 0 ? chunk.length : end));
					if (end < 0) return;
					at = end + 1;
					const [oid = "", type = "", size = ""] = Buffer.concat(head).toString("latin1").split(" ");
					head = [];
					if (oid !== ids[next] || !/^\d+$/.test(size)) throw wrong();
					object = { oid, type, size: Number(size), left: Number(size) + 1, held: [] };
					continue;
				}
				const some = chunk.subarray(at, at + object.left);
				at += some.length;
				object.left -= some.length;
				if (object.type !== "tree" && (object.type !== "blob" || object.size <= LARGE)) object.held.push(some);
				if (object.left > 0) return;
				const { held, left: ___left, ...rest } = object;
				object = undefined;
				next++;
				take(held.length > 0 || rest.size === 0 ? { ...rest, body: Buffer.concat(held).subarray(0, rest.size) } : rest);
			}
		},
		done() {
			if (object || head.length > 0 || next !== ids.length) throw new Error("git cat-file ended before all objects were read");
		}
	};
}

/** The words of the list in the clone at `dir`. `onPlace` gets every place, `found` the first 40. */
export async function searchClone({
	dir,
	list,
	signal,
	onPlace
}: {
	dir: string;
	list: WordList;
	signal?: AbortSignal;
	onPlace?: (place: Found) => void;
}): Promise<Searched> {
	const git = (args: readonly string[], more: Partial<GitCall> = {}): Promise<Buffer> => runGit(args, { list, cwd: dir, signal, ...more });
	if (String(await git(["rev-parse", "--is-shallow-repository"])).trim() !== "false")
		throw new Error("the clone is shallow: it doesn't hold the whole history");
	await git(["fsck", "--connectivity-only", "--no-dangling"]);

	const found: Found[] = [];
	let places = 0;
	const add = (place: Found): void => {
		places++;
		if (found.length < MOST_FOUND) found.push(place);
		onPlace?.(place);
	};
	const count = (texts: readonly string[]): number =>
		wordsIn(
			list,
			texts.map((text) => ({ kind: "text", text }))
		)[0]?.words.length ?? 0;

	const refs: Ref[] = [];
	const trees = new Set<string>();
	const named = pieces(10, (line) => {
		const [oid = "", type = "", ...name] = line.toString("latin1").split(" ");
		const bytes = Buffer.from(name.join(" "), "latin1");
		const ref = bytes.toString("utf8");
		refs.push({ ref, sha: oid });
		if (type === "tree") trees.add(oid);
		const words = count(readings(bytes));
		if (words > 0) add({ kind: "name", path: masked(list, bytes), commit: oid, words });
	});
	named.push(await git(["for-each-ref", "--format=%(objectname) %(objecttype) %(refname)"]));

	const ids = String(await git(["rev-list", "--objects", "--all", "--no-object-names"]))
		.split("\n")
		.filter((id) => id !== "");
	const commits: string[] = [];
	/** The files that hold a word, until a path names them. */
	const hits = new Map<string, { words: number; path?: Buffer; commit?: string }>();
	const unread = { binary: 0, lfs: 0, large: 0 };
	let files = 0;
	const objects = batch(ids, ({ oid, type, size, body }) => {
		if (type === "blob") {
			files++;
			if (size > LARGE || !body) unread.large++;
			else if (body.subarray(0, 8000).includes(0)) unread.binary++;
			else {
				if (body.toString("latin1", 0, 42) === "version https://git-lfs.github.com/spec/v1") unread.lfs++;
				const words = count(readings(body));
				if (words > 0) hits.set(oid, { words });
			}
			return;
		}
		if ((type !== "commit" && type !== "tag") || !body) return;
		if (type === "commit") commits.push(oid);
		const texts = objectReadings(body);
		const [target, targetType] = texts[0]?.split("\n", 2).map((line) => line.split(" ")[1]) ?? [];
		if (type === "tag" && targetType === "tree" && target !== undefined) trees.add(target);
		const fields = new Map<FoundKind, string[]>();
		for (const text of texts) for (const [kind, held] of textsOf(type, text)) fields.set(kind, [...(fields.get(kind) ?? []), held]);
		const commit = type === "commit" ? oid : targetType === "commit" ? target : undefined;
		for (const [kind, held] of fields) {
			const words = count(held);
			if (words > 0) add({ kind, ...(commit === undefined ? {} : { commit }), words });
		}
	});
	if (ids.length > 0) await git(["cat-file", "--batch"], { input: `${ids.join("\n")}\n`, onData: objects.push });
	objects.done();

	const paths = new Map<string, { words: number; commit?: string; path: Buffer }>();
	const see = (path: Buffer, oid: string, commit: string | undefined): void => {
		const key = path.toString("latin1");
		let place = paths.get(key);
		if (!place) paths.set(key, (place = { words: count(readings(path)), path }));
		const hit = hits.get(oid);
		// The commits come newest first, so the last one to name it stays: the oldest.
		if (commit !== undefined) {
			place.commit = commit;
			if (hit) Object.assign(hit, { path, commit });
		} else if (hit) hit.path ??= path;
	};

	const seen = new Set<string>();
	let commit = "";
	let entry: string | undefined;
	const changes = pieces(0, (piece) => {
		if (entry !== undefined) {
			see(piece, entry, commit);
			entry = undefined;
			return;
		}
		const token = piece.toString("latin1").replace(/^\n/, "");
		if (token.startsWith(":")) entry = token.split(" ")[3];
		else if (OID.test(token)) seen.add((commit = token));
		else if (token !== "") throw new Error("git diff-tree answered something that is neither a commit nor a change");
	});
	if (commits.length > 0) {
		const args = ["diff-tree", "--stdin", "--root", "-r", "-m", "--always", "--no-renames", "--no-abbrev", "-z", "--format=%H"];
		await git(args, { input: `${commits.join("\n")}\n`, onData: changes.push });
	}
	if (changes.rest() > 0 || entry !== undefined || seen.size !== commits.length)
		throw new Error(`git diff-tree named ${seen.size} of ${commits.length} commits`);

	for (const tree of trees) {
		if (!OID.test(tree)) throw new Error("a tag names something that is no object id");
		const walk = pieces(0, (piece) => {
			const tab = piece.indexOf(9);
			see(piece.subarray(tab + 1), piece.toString("latin1", 0, tab).split(" ")[2] ?? "", undefined);
		});
		await git(["ls-tree", "-r", "-t", "-z", "--full-tree", tree], { onData: walk.push });
		if (walk.rest() > 0) throw new Error("git ls-tree ended inside an entry");
	}

	const where = (path: Buffer | undefined, at: string | undefined): { path?: string; commit?: string } => ({
		...(path && { path: masked(list, path) }),
		...(at !== undefined && { commit: at })
	});
	for (const { words, path, commit: at } of hits.values()) add({ kind: "file", ...where(path, at), words });
	for (const { words, path, commit: at } of paths.values()) if (words > 0) add({ kind: "path", ...where(path, at), words });

	const counting = refsOf(refs);
	return {
		counted: { commits: commits.length, files, refs: counting.length },
		unread,
		found,
		places,
		refs: digestOf(counting)
	};
}
