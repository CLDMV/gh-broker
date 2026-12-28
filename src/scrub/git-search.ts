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
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { refsOf, type Ref } from "../core/verbs/scrub/refs.ts";
import { escapeText } from "../escape-text.ts";
import { digestOf } from "./approval.ts";
import { shown, wordsIn, type WordList } from "./words.ts";

export type FoundKind = "file" | "path" | "message" | "author" | "committer" | "tag" | "name";
/** One place that holds words: how many different ones, where, and the masked path or ref name. */
export type Found = { kind: FoundKind; path?: string; commit?: string; words: number };
export type Searched = {
	counted: { commits: number; files: number; refs: number };
	/**
	 * Files whose content wasn't searched (binary, large) or isn't all there (lfs); their paths are searched.
	 * `encoding`: texts whose encoding isn't known, where a word with a letter outside ASCII can be missed.
	 * `commits` and `tags`: the large ones, which aren't searched.
	 */
	unread: { binary: number; lfs: number; large: number; encoding: number; commits: number; tags: number };
	found: Found[];
	places: number;
	refs: string;
};

const LARGE = 20 * 1024 * 1024;
const MOST_FOUND = 40;
const MOST_NAME = 500;
/** How much of git's error text is read, and how much of it, masked, is told. */
const MOST_ERROR_KEPT = 65_536;
const MOST_ERROR = 4000;
export const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** Variables that would point git somewhere else, or change what it reads. The `GIT_CONFIG_*` ones stay: they are one
 * way the user hands git its access. */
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
/** One digest of a repo's refs, for the command's clone and for GitHub's own list. */
export const refsDigest = (list: readonly Ref[]): string => digestOf(refsOf(list));
/** What a wiki that answers "not there" counts as: a switched-off wiki of a private repo may still be there. */
export const goneWiki = (isPrivate: boolean, on: boolean): "unsure" | null => (isPrivate && !on ? "unsure" : null);
/** git's traces write ref names and addresses into files. */
const TRACE = "GIT_TRACE";

/** How many different words of the list the readings of one text hold. */
const count = (list: WordList, texts: readonly string[]): number =>
	wordsIn(
		list,
		texts.map((text) => ({ kind: "text", text }))
	)[0]?.words.length ?? 0;

/** A path or ref name as it may leave: replaced where a reading holds a word, and cut. Who prints it escapes it. */
export function masked(list: WordList, name: Buffer): string {
	const texts = readings(name);
	return (count(list, texts) > 0 ? "(a name with a listed word)" : (texts[0] ?? "")).slice(0, MOST_NAME);
}

/** A text from somewhere else as it may be printed: line by line, hidden where it holds a word, and escaped. */
export const printable = (list: WordList | undefined, text: string): string =>
	text
		.split("\n")
		.map((line) => escapeText(shown(list, line, "(a line with a listed word)")))
		.join("\n");

/** One digest over the built files that decide what a search finds, so the broker can tell another version apart. */
export function rulesDigest(): string {
	const extension = extname(fileURLToPath(import.meta.url));
	const files = ["./words", "./git-search", "../cli/search"];
	return digestOf(files.map((file) => readFileSync(new URL(`${file}${extension}`, import.meta.url), "utf8")));
}

export type GitCall = {
	list: WordList;
	cwd?: string;
	/** Aborting it kills git and everything it started. */
	signal?: AbortSignal;
	input?: string;
	/** Takes the output as it comes; without it the output is returned. */
	onData?: (chunk: Buffer) => void;
	/** Looked for in git's error text as git wrote it; the error says `absent` when it is there. */
	absent?: RegExp;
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
		// Set and empty, it also keeps git from the other programs it would ask with.
		GIT_ASKPASS: "",
		GCM_INTERACTIVE: "never",
		LC_ALL: "C"
	};
	for (const name of Object.keys(env)) if (NOT_INHERITED.includes(name) || name.startsWith(TRACE)) delete env[name];
	const step = `git ${args[0]}`;
	return new Promise((resolve, reject) => {
		call.signal?.throwIfAborted();
		const child = spawn(
			"git",
			["-c", "core.hooksPath=/dev/null", "-c", "core.askPass=", "-c", "protocol.ext.allow=never", "-c", "safe.bareRepository=all", ...args],
			{
				cwd: call.cwd,
				env,
				detached: true
			}
		);
		const kill = (): void => {
			try {
				if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
			} catch {
				// The group is gone: there is nothing to stop.
			}
		};
		call.signal?.addEventListener("abort", kill, { once: true });
		const out: Buffer[] = [];
		let errors = Buffer.alloc(0);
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
		child.stderr.on("data", (chunk: Buffer) => (errors = Buffer.concat([errors, chunk]).subarray(-MOST_ERROR_KEPT)));
		// A git that ends before it has read its input says why with its exit code.
		child.stdin.on("error", () => {});
		child.stdin.end(call.input ?? "");
		child.on("error", (err) => (failed ??= new Error(`${step} could not be run (${"code" in err ? String(err.code) : "no code"})`)));
		child.on("close", (code, killed) => {
			call.signal?.removeEventListener("abort", kill);
			if (failed !== undefined) return reject(failed);
			if (code === 0) return resolve(Buffer.concat(out));
			const lines = errors.toString("utf8").split(/[\r\n]+/);
			// A first line that lost its start may hold the rest of a word.
			if (errors.length === MOST_ERROR_KEPT) lines.shift();
			const said = lines.filter((line) => line.trim() !== "").map((line) => printable(call.list, line));
			const error = new Error(`${step} failed (${killed ?? `exit ${code}`}): ${said.join(" / ").slice(-MOST_ERROR) || "it said nothing"}`);
			reject(Object.assign(error, { absent: call.absent?.test(errors.toString("utf8")) === true }));
		});
	});
}

/** The bytes as text: as UTF-8, and where they aren't that, byte for byte as Latin-1 too. */
function readings(bytes: Buffer): string[] {
	const utf8 = bytes.toString("utf8");
	return isUtf8(bytes) ? [utf8] : [utf8, bytes.toString("latin1")];
}

/** Whether bytes that name no encoding may be in one that isn't searched. ESC starts the shifts of the 7-bit ones. */
const unclear = (bytes: Buffer): boolean => !isUtf8(bytes) || bytes.includes(27);

/** A commit or a tag in every reading, and whether its encoding is one of them. */
function objectReadings(bytes: Buffer): { texts: string[]; unknown: boolean } {
	const texts = readings(bytes);
	const named = /^encoding (\S+)$/m.exec(texts[0]?.split("\n\n")[0] ?? "")?.[1];
	if (named === undefined) return { texts, unknown: unclear(bytes) };
	try {
		const decoded = new TextDecoder(named).decode(bytes);
		return { texts: [...texts, decoded], unknown: decoded.includes("\ufffd") };
	} catch {
		// An encoding this Node doesn't know: the other readings are searched, and it is counted.
		return { texts, unknown: true };
	}
}

/** The encoding a file's first two bytes name. */
const wide = (bytes: Buffer): string | undefined =>
	bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : undefined;

/** Whether the bytes are one PGP signature packet, one DER structure or one SSH signature, to their last byte. */
function isSignature(bytes: Buffer): boolean {
	const [first = 0, second = 0] = bytes;
	const counted = (at: number, size: number): boolean =>
		bytes.length >= at + size && at + size + bytes.readUIntBE(at, size) === bytes.length;
	if (first >= 0x88 && first <= 0x8a) return counted(1, 1 << (first - 0x88));
	if (first === 0xc2) {
		if (second < 192) return 2 + second === bytes.length;
		if (second === 255) return counted(2, 4);
		return second < 224 && 3 + ((second - 192) << 8) + (bytes[2] ?? 0) + 192 === bytes.length;
	}
	if (first === 0x30) {
		if (second < 0x80) return 2 + second === bytes.length;
		if (second === 0x80) return bytes.length >= 4 && bytes.readUInt16BE(bytes.length - 2) === 0;
		return second <= 0x84 && counted(2, second - 0x80);
	}
	if (bytes.toString("latin1", 0, 6) !== "SSHSIG") return false;
	// The magic and the version, then five fields, each with its length before it.
	let at = 10;
	for (let field = 0; field < 5; field++) {
		if (at + 4 > bytes.length) return false;
		at += 4 + bytes.readUInt32BE(at);
	}
	return at === bytes.length;
}

/**
 * The text with the base64 lines of every armored signature replaced by the bytes they stand for, where the names of a
 * certificate are plain. Lines that aren't a signature from end to end stay, and what they decode to is read as well.
 */
function unarmored(text: string): string {
	const out: string[] = [];
	let block: string[] | undefined;
	const flush = (): void => {
		if (!block?.length) return;
		const letters = block.map((line) => line.trim()).join("");
		const bytes = Buffer.from(letters, "base64");
		const whole = bytes.toString("base64") === letters && isSignature(bytes);
		out.push(...(whole ? [] : block), ...readings(bytes));
		block = [];
	};
	for (const line of text.split("\n")) {
		if (block && /^ *[A-Za-z0-9+/]+={0,2}\r?$/.test(line)) {
			block.push(line);
			// Padding ends what was encoded.
			if (line.trimEnd().endsWith("=")) flush();
			continue;
		}
		flush();
		out.push(line);
		const marker = /-----(BEGIN|END) [A-Z0-9 ]*(?:SIGNATURE|SIGNED MESSAGE)-----/.exec(line)?.[1];
		if (marker) block = marker === "BEGIN" ? [] : undefined;
	}
	flush();
	return out.join("\n");
}

const person = (value: string): string => value.replace(/ \d+ [+-]\d{4}$/, "");

/**
 * The places of a commit or a tag in one reading. Only what is known to hold no text is left out; a commit's first
 * author and committer are places of their own.
 */
function textsOf(type: "commit" | "tag", text: string): [FoundKind, string][] {
	const end = text.indexOf("\n\n");
	const people = new Map<string, string>();
	const headers = (end < 0 ? text : text.slice(0, end)).split("\n").filter((line) => {
		if (/^(?:(?:tree|parent|object) [0-9a-f]{40,64}|type (?:commit|tree|blob|tag))$/.test(line)) return false;
		const [, name, value] = /^(author|committer) (.*)$/.exec(line) ?? [];
		if (type === "tag" || name === undefined || value === undefined || people.has(name)) return true;
		people.set(name, person(value));
		return false;
	});
	const others = unarmored([...headers, end < 0 ? "" : text.slice(end + 2)].join("\n"));
	if (type === "tag") return [["tag", others]];
	return [
		["author", people.get("author") ?? ""],
		["committer", people.get("committer") ?? ""],
		["message", others]
	];
}

/** Cuts a stream at a byte and gives each piece; `end` throws where the stream stopped inside one. */
function pieces(step: string, at: number, take: (piece: Buffer) => void): { push: (chunk: Buffer) => void; end: () => void } {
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
		end() {
			if (held.length > 0) throw new Error(`git ${step} ended inside an entry`);
		}
	};
}

type Obj = { oid: string; type: string; size: number; body?: Buffer };

/**
 * Reads what `cat-file --batch` answers to the ids asked for, one object at a time and in their order. A large object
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
				if (object.type !== "tree" && object.size <= LARGE) object.held.push(some);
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
	const unread = { binary: 0, lfs: 0, large: 0, encoding: 0, commits: 0, tags: 0 };
	const foreign = list.words.some((word) => /\P{ASCII}/u.test(word));
	const miss = (unknown: boolean): void => {
		if (unknown && foreign) unread.encoding++;
	};

	const refs: Ref[] = [];
	const trees = new Set<string>();
	const named = pieces("for-each-ref", 10, (line) => {
		const [oid = "", type = "", ...name] = line.toString("latin1").split(" ");
		const bytes = Buffer.from(name.join(" "), "latin1");
		const ref = bytes.toString("utf8");
		refs.push({ ref, sha: oid });
		if (type === "tree") trees.add(oid);
		miss(!isUtf8(bytes));
		const words = count(list, readings(bytes));
		if (words > 0) add({ kind: "name", path: masked(list, bytes), commit: oid, words });
	});
	named.push(await git(["for-each-ref", "--format=%(objectname) %(objecttype) %(refname)"]));
	named.end();

	const ids = String(await git(["rev-list", "--objects", "--all", "--no-object-names"]))
		.split("\n")
		.filter((id) => id !== "");
	const listed = new Set(ids);
	if (!refs.every(({ sha }) => listed.has(sha))) throw new Error("git rev-list ended early: a ref's object wasn't read");
	const commits: string[] = [];
	/** The files that hold a word, until a path names them. */
	const hits = new Map<string, { words: number; path?: Buffer; commit?: string }>();
	let files = 0;
	const objects = batch(ids, ({ oid, type, size, body }) => {
		if (type === "blob") {
			files++;
			if (size > LARGE || !body) {
				unread.large++;
				return;
			}
			const mark = wide(body);
			const decoded = mark && new TextDecoder(mark).decode(body);
			// Bytes that only start like UTF-16 are searched as they stand too.
			const odd = decoded?.includes("\ufffd") === true;
			const texts = decoded === undefined ? readings(body) : [decoded, ...(odd ? readings(body) : [])];
			if (decoded === undefined ? body.includes(0) : decoded.includes("\0")) {
				unread.binary++;
				return;
			}
			if (/^version https:\/\/(?:git-lfs|hawser)\.github\.com\/spec\//.test(body.toString("latin1", 0, 48))) unread.lfs++;
			miss(decoded === undefined ? unclear(body) : odd);
			const words = count(list, texts);
			if (words > 0) hits.set(oid, { words });
			return;
		}
		if (type !== "commit" && type !== "tag") return;
		if (type === "commit") commits.push(oid);
		if (!body) {
			unread[type === "commit" ? "commits" : "tags"]++;
			return;
		}
		const { texts, unknown } = objectReadings(body);
		miss(unknown);
		const [target, targetType] = texts[0]?.split("\n", 2).map((line) => line.split(" ")[1]) ?? [];
		if (type === "tag" && targetType === "tree" && target !== undefined) trees.add(target);
		const fields = new Map<FoundKind, string[]>();
		for (const text of texts) for (const [kind, held] of textsOf(type, text)) fields.set(kind, [...(fields.get(kind) ?? []), held]);
		const commit = type === "commit" ? oid : targetType === "commit" ? target : undefined;
		for (const [kind, held] of fields) {
			const words = count(list, held);
			if (words > 0) add({ kind, ...(commit === undefined ? {} : { commit }), words });
		}
	});
	if (ids.length > 0) await git(["cat-file", "--batch"], { input: `${ids.join("\n")}\n`, onData: objects.push });
	objects.done();

	const paths = new Map<string, { words: number; commit?: string; path: Buffer }>();
	const see = (path: Buffer, oid: string, commit: string | undefined): void => {
		const key = path.toString("latin1");
		let place = paths.get(key);
		if (!place) {
			miss(unclear(path));
			paths.set(key, (place = { words: count(list, readings(path)), path }));
		}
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
	const changes = pieces("diff-tree", 0, (piece) => {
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
		const args = [
			"diff-tree",
			"--stdin",
			"--root",
			"-r",
			"-t",
			"--ignore-submodules=none",
			"-m",
			"--always",
			"--no-renames",
			"--no-abbrev",
			"-z",
			"--format=%H"
		];
		await git(args, { input: `${commits.join("\n")}\n`, onData: changes.push });
	}
	changes.end();
	if (entry !== undefined || seen.size !== commits.length) throw new Error(`git diff-tree named ${seen.size} of ${commits.length} commits`);

	for (const tree of trees) {
		if (!OID.test(tree)) throw new Error("a tag names something that is no object id");
		const walk = pieces("ls-tree", 0, (piece) => {
			const tab = piece.indexOf(9);
			see(piece.subarray(tab + 1), piece.toString("latin1", 0, tab).split(" ")[2] ?? "", undefined);
		});
		await git(["ls-tree", "-r", "-t", "-z", "--full-tree", tree], { onData: walk.push });
		walk.end();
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
		refs: refsDigest(refs)
	};
}
