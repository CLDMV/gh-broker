/** The listed words in a clone of a repo, with real git: what is found, what is only counted, and what is refused. */

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Found, Searched } from "../src/scrub/git-search.ts";

const HIDDEN = "(a name with a listed word)";
const REAL_GIT = execFileSync("sh", ["-c", "command -v git"]).toString().trim();

let root = "";
let repo = "";
let clock = 0;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "git-search-test-"));
	repo = join(root, "src");
	clock = 1_700_000_000;
	vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
	vi.stubEnv("GIT_CONFIG_SYSTEM", "/dev/null");
	mkdirSync(repo);
	git("init", "-q", "-b", "main");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

function gitWith(input: string | Buffer, args: string[]): string {
	clock += 60;
	const env = {
		...process.env,
		GIT_AUTHOR_NAME: "Some One",
		GIT_AUTHOR_EMAIL: "some.one@example.com",
		GIT_COMMITTER_NAME: "Some One",
		GIT_COMMITTER_EMAIL: "some.one@example.com",
		GIT_AUTHOR_DATE: `${clock} +0000`,
		GIT_COMMITTER_DATE: `${clock} +0000`
	};
	return execFileSync(REAL_GIT, args, { cwd: repo, env, input, maxBuffer: 1 << 26 })
		.toString()
		.trim();
}
const git = (...args: string[]): string => gitWith("", args);

/** Writes the files, commits everything and gives the commit. */
function commit(files: Record<string, string | Buffer>, message = "change"): string {
	for (const [name, content] of Object.entries(files)) writeFileSync(join(repo, name), content);
	git("add", "-A");
	git("commit", "-q", "--allow-empty", "-m", message);
	return git("rev-parse", "HEAD");
}

function mirror(): string {
	const dir = join(root, "mirror");
	rmSync(dir, { recursive: true, force: true });
	execFileSync(REAL_GIT, ["clone", "-q", "--mirror", repo, dir]);
	return dir;
}

async function search(words: string[], dir = mirror(), onPlace?: (place: Found) => void, signal?: AbortSignal): Promise<Searched> {
	const at = "../src/scrub/git-search.ts";
	const reader: typeof import("../src/scrub/git-search.ts") | undefined = await import(/* @vite-ignore */ at).catch(() => undefined);
	expect(reader, "there is a reader").toBeDefined();
	if (!reader) throw new Error("no reader");
	return reader.searchClone({ dir, list: { id: "l", words }, onPlace, signal });
}

/** A `git` before the real one, which runs `script` for the calls that have `on` among their arguments. */
function fakeGit(on: string, script: string): void {
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(
		join(bin, "git"),
		`#!/bin/sh\nfor a in "$@"; do\n if [ "$a" = ${on} ]; then ${script}\n exit; fi\ndone\nexec ${REAL_GIT} "$@"\n`
	);
	chmodSync(join(bin, "git"), 0o755);
	vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
}

describe("what is found", () => {
	it("finds a word that only an old version of a file has, and names the commit that brought it", async () => {
		const first = commit({ "notes.md": "ask zebrafish\n" });
		commit({ "notes.md": "ask nobody\n" });
		const result = await search(["zebrafish"]);
		expect(result.found).toEqual([{ kind: "file", path: "notes.md", commit: first, words: 1 }]);
		expect(result.counted).toEqual({ commits: 2, files: 2, refs: 1 });
	});

	it("finds the name a file had between two renames, and hides it", async () => {
		commit({ "a.txt": "same content\n" });
		git("mv", "a.txt", "zebrafish.txt");
		const middle = commit({});
		git("mv", "zebrafish.txt", "b.txt");
		commit({});
		const result = await search(["zebrafish"]);
		expect(result.found).toEqual([{ kind: "path", path: HIDDEN, commit: middle, words: 1 }]);
	});

	it("reads the commit that a replace ref stands in front of", async () => {
		const old = commit({ "a.txt": "plain\n" }, "talk to zebrafish");
		const other = git("commit-tree", `${old}^{tree}`, "-m", "talk to nobody");
		git("replace", old, other);
		const result = await search(["zebrafish"]);
		expect(result.found).toEqual([{ kind: "message", commit: old, words: 1 }]);
	});

	it("walks a tree that a tag or a ref points at", async () => {
		commit({ "a.txt": "plain\n" });
		const first = gitWith("ask zebrafish\n", ["hash-object", "-w", "--stdin"]);
		const second = gitWith("ask quagmire\n", ["hash-object", "-w", "--stdin"]);
		git("tag", "-a", "-m", "a tree", "of-tag", gitWith(`100644 blob ${first}\tone.txt\n`, ["mktree"]));
		git("update-ref", "refs/tags/of-ref", gitWith(`100644 blob ${second}\tbellwether.txt\n`, ["mktree"]));
		const result = await search(["zebrafish", "quagmire", "bellwether"]);
		expect(result.found).toContainEqual({ kind: "file", path: "one.txt", words: 1 });
		expect(result.found).toContainEqual({ kind: "file", path: HIDDEN, words: 1 });
		expect(result.found).toContainEqual({ kind: "path", path: HIDDEN, words: 1 });
		expect(result.places).toBe(3);
	});

	it("finds words in the author, the committer and the message", async () => {
		commit({ "a.txt": "plain\n" });
		const tree = git("rev-parse", "HEAD^{tree}");
		const text =
			`tree ${tree}\nauthor Zebrafish <a@example.com> 1700000000 +0000\n` +
			`committer Some One <quagmire@example.com> 1700000000 +0000\n\nfor bellwether\n`;
		const made = gitWith(text, ["hash-object", "-t", "commit", "-w", "--stdin"]);
		git("update-ref", "refs/heads/made", made);
		const result = await search(["zebrafish", "quagmire", "bellwether"]);
		expect(result.found).toEqual([
			{ kind: "author", commit: made, words: 1 },
			{ kind: "committer", commit: made, words: 1 },
			{ kind: "message", commit: made, words: 1 }
		]);
	});

	it.each([
		["an old PGP packet", "PGP SIGNATURE", pgp(NAMED)],
		["a new PGP packet", "PGP SIGNATURE", Buffer.concat([Buffer.from([0xc2, NAMED.length]), NAMED])],
		["a DER signature", "SIGNED MESSAGE", Buffer.concat([Buffer.from([0x30, 0x81, NAMED.length]), NAMED])],
		["a DER signature without a length", "SIGNED MESSAGE", Buffer.concat([Buffer.from([0x30, 0x80]), NAMED, Buffer.alloc(2)])],
		["an SSH signature", "SSH SIGNATURE", ssh(NAMED)]
	])("reads the names inside %s and not the letters it is written in", async (_what, name, bytes) => {
		const at = signedTag(name, wrapped(bytes));
		// The second word is in the base64 letters only.
		const letters = bytes.toString("base64").slice(20, 28);
		expect((await search(["quagmire"])).found).toEqual([{ kind: "tag", commit: at, words: 1 }]);
		expect((await search([letters])).found).toEqual([]);
	});

	it.each([
		["a PGP length that isn't the bytes'", Buffer.concat([Buffer.from([0x89, 0x00, NAMED.length + 5]), NAMED])],
		["a new PGP length that isn't the bytes'", Buffer.concat([Buffer.from([0xc2, NAMED.length - 5]), NAMED])],
		["a DER length that isn't the bytes'", Buffer.concat([Buffer.from([0x30, 0x81, NAMED.length + 5]), NAMED])],
		["a DER signature without its end", Buffer.concat([Buffer.from([0x30, 0x80]), NAMED])],
		["an SSH field that ends early", ssh(NAMED).subarray(0, -2)]
	])("searches a block as written for %s", async (_what, bytes) => {
		const at = signedTag("PGP SIGNATURE", wrapped(bytes));
		const result = await search([bytes.toString("base64").slice(20, 28)]);
		expect(result.found).toEqual([{ kind: "tag", commit: at, words: 1 }]);
	});

	it("searches a block as written whose bytes are written back in other letters", async () => {
		// 64 bytes end in "==": the letter before has four bits nothing reads.
		const exact = pgp(Buffer.concat([NAMED, Buffer.alloc(61 - NAMED.length, 1)])).toString("base64");
		const other = BASE64.charAt(BASE64.indexOf(exact.charAt(exact.length - 3)) ^ 1);
		const at = signedTag("PGP SIGNATURE", `${exact.slice(0, -3)}${other}==`);
		expect((await search([exact.slice(20, 28)])).found).toEqual([{ kind: "tag", commit: at, words: 1 }]);
	});

	it.each([61, 60])("finds a word after a complete signature of %s bytes of text", async (length) => {
		const at = signedTag("PGP SIGNATURE", `${wrapped(pgp(Buffer.alloc(length, 1)))}\nzebrafish`);
		expect((await search(["zebrafish"])).found).toEqual([{ kind: "tag", commit: at, words: 1 }]);
	});

	it("reads the names inside a signature with more text in its block, and that text", async () => {
		const at = signedTag("PGP SIGNATURE", `${wrapped(pgp(NAMED))}\nzebrafish`);
		expect((await search(["quagmire", "zebrafish"])).found).toEqual([{ kind: "tag", commit: at, words: 2 }]);
	});

	it("ends a block after its padding and doesn't keep the signature's letters", async () => {
		const bytes = pgp(Buffer.concat([NAMED, Buffer.alloc(1, 1)]));
		const at = signedTag("PGP SIGNATURE", `${wrapped(bytes)}\nzebrafish`);
		expect((await search(["quagmire", "zebrafish"])).found).toEqual([{ kind: "tag", commit: at, words: 2 }]);
		expect((await search([bytes.toString("base64").slice(20, 28)])).found).toEqual([]);
	});

	it("reads the names inside a packet with a partial length", async () => {
		const at = signedTag("PGP SIGNATURE", wrapped(Buffer.concat([Buffer.from([0xc2, 0xe5]), NAMED])));
		expect((await search(["quagmire"])).found).toEqual([{ kind: "tag", commit: at, words: 1 }]);
	});

	it("reads the names inside a signature with CRLF line ends", async () => {
		const at = signedTag("PGP SIGNATURE", `${wrapped(pgp(NAMED)).replaceAll("\n", "\r\n")}\r`);
		expect((await search(["quagmire"])).found).toEqual([{ kind: "tag", commit: at, words: 1 }]);
	});

	it.each(["internal/zebrafish", "internal\nzebrafish", "wgs/zebrafish", "MIA/zebrafish"])(
		"doesn't take the lines %j for a signature",
		async (lines) => {
			const at = commit({ "a.txt": "plain\n" }, `-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA256\n\n${lines}`);
			expect((await search(["zebrafish"])).found).toEqual([{ kind: "message", commit: at, words: 1 }]);
		}
	);

	it("reads a long line that only looks like base64 as it stands", async () => {
		const path = `srv/data/zebrafish/${"a".repeat(45)}`;
		const at = commit(
			{ "a.txt": "plain\n" },
			`-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA256\n\n${path}\n-----BEGIN PGP SIGNATURE-----\n\nabc\n-----END PGP SIGNATURE-----`
		);
		expect((await search(["zebrafish"])).found).toEqual([{ kind: "message", commit: at, words: 1 }]);
	});

	it("finds a note, a branch name and a commit that only a pull request has", async () => {
		const at = commit({ "a.txt": "plain\n" });
		git("notes", "add", "-m", "ask zebrafish", at);
		git("branch", "quagmire-work");
		const pull = git("commit-tree", `${at}^{tree}`, "-p", at, "-m", "for bellwether");
		git("update-ref", "refs/pull/1/head", pull);
		git("update-ref", "refs/pull/1/merge", pull);
		const result = await search(["zebrafish", "quagmire", "bellwether"]);
		expect(result.found).toContainEqual({ kind: "name", path: HIDDEN, commit: at, words: 1 });
		expect(result.found).toContainEqual({ kind: "message", commit: pull, words: 1 });
		expect(result.found.filter((place) => place.kind === "file")).toHaveLength(1);
		// The pull request's test merge doesn't count.
		expect(result.counted.refs).toBe(4);
		expect(result.refs).toMatch(/^[0-9a-f]{64}$/);
		git("update-ref", "refs/pull/1/merge", at);
		expect((await search(["zebrafish"])).refs).toBe(result.refs);
		git("update-ref", "refs/pull/1/head", at);
		expect((await search(["zebrafish"])).refs).not.toBe(result.refs);
	});

	it("reads text that isn't UTF-8 byte for byte as well", async () => {
		commit({ "old.txt": Buffer.from("ask müller-one\n", "latin1") });
		const tree = git("rev-parse", "HEAD^{tree}");
		const text = Buffer.from(
			`tree ${tree}\nauthor J\u00fcrgen <a@example.com> 1700000000 +0000\ncommitter Some One <a@example.com> 1700000000 +0000\n\nplain\n`,
			"latin1"
		);
		git("update-ref", "refs/heads/made", gitWith(text, ["hash-object", "-t", "commit", "-w", "--stdin"]));
		const blob = gitWith("plain\n", ["hash-object", "-w", "--stdin"]);
		const named = gitWith(Buffer.from(`100644 blob ${blob}\tsm\u00f6rg\u00e5s.txt\0`, "latin1"), ["mktree", "-z"]);
		git("update-ref", "refs/heads/named", git("commit-tree", named, "-m", "a name"));
		const result = await search(["müller-one", "Jürgen", "smörgås"]);
		expect(result.found.map((place) => [place.kind, place.path])).toEqual([
			["author", undefined],
			["file", "old.txt"],
			["path", HIDDEN]
		]);
	});

	it("reads a message in the encoding its commit names", async () => {
		commit({ "a.txt": "plain\n" });
		const tree = git("rev-parse", "HEAD^{tree}");
		const head = `tree ${tree}\nauthor A <a@example.com> 1700000000 +0000\ncommitter A <a@example.com> 1700000000 +0000\n`;
		// A Cyrillic word in ISO-8859-5: neither UTF-8 nor Latin-1 reads it.
		const text = Buffer.concat([Buffer.from(`${head}encoding ISO-8859-5\n\n`), Buffer.from([0xd7, 0xd5, 0xd1, 0xe0, 0xd0, 0x0a])]);
		git("update-ref", "refs/heads/made", gitWith(text, ["hash-object", "-t", "commit", "-w", "--stdin"]));
		const result = await search(["\u0437\u0435\u0431\u0440\u0430"]);
		expect(result.found.map((place) => place.kind)).toEqual(["message"]);
	});

	it("counts binary, LFS and large files and still reads their paths", async () => {
		commit({
			"zebrafish.bin": Buffer.from("zebrafish\0"),
			"quagmire.dat": "version https://git-lfs.github.com/spec/v1\noid sha256:00\nsize 1\n",
			"bellwether.big": Buffer.concat([Buffer.alloc(20 * 1024 * 1024, "a"), Buffer.from("\nzebrafish\n")])
		});
		const result = await search(["zebrafish", "quagmire", "bellwether"]);
		expect(result.unread).toEqual({ binary: 1, lfs: 1, large: 1, encoding: 0, commits: 0, tags: 0 });
		expect(result.found.map((place) => place.kind)).toEqual(["path", "path", "path"]);
	});

	it("gives the report 40 places and everybody else all of them", async () => {
		commit(Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`f${i}.txt`, `zebrafish ${i}\n`])));
		const all: Found[] = [];
		const result = await search(["zebrafish"], mirror(), (place) => all.push(place));
		expect([result.found.length, result.places, all.length]).toEqual([40, 41, 41]);
	});

	it("is not changed by the user's settings, a graft file or a GIT_DIR", async () => {
		const first = commit({ "notes.md": "ask zebrafish\n" });
		const second = commit({ "notes.md": "ask nobody\n" });
		const config = join(root, "config");
		writeFileSync(
			config,
			"[safe]\n\tbareRepository = explicit\n[log]\n\tshowSignature = true\n\tmailmap = true\n\tdiffMerges = off\n[diff]\n\trenames = copies\n\tnoprefix = true\n"
		);
		const grafts = join(root, "grafts");
		writeFileSync(grafts, `${second}\n`);
		const dir = mirror();
		vi.stubEnv("GIT_CONFIG_GLOBAL", config);
		vi.stubEnv("GIT_GRAFT_FILE", grafts);
		vi.stubEnv("GIT_DIR", join(root, "nowhere"));
		const result = await search(["zebrafish"], dir);
		expect(result.found).toEqual([{ kind: "file", path: "notes.md", commit: first, words: 1 }]);
		expect(result.counted.commits).toBe(2);
	});
});

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const NAMED = Buffer.from("name: Quagmire <q@example.com>, and some more bytes of it");
/** An old PGP signature packet: its tag, the body's length in two bytes, the body. */
const pgp = (body: Buffer): Buffer => Buffer.concat([Buffer.from([0x89, body.length >> 8, body.length & 0xff]), body]);
const sized = (body: Buffer): Buffer => Buffer.concat([Buffer.from([0, 0, 0, body.length]), body]);
const ssh = (key: Buffer): Buffer =>
	Buffer.concat([Buffer.from("SSHSIG\0\0\0\x01"), sized(key), ...[1, 2, 3, 4].map(() => sized(Buffer.from("x")))]);
const wrapped = (bytes: Buffer): string => bytes.toString("base64").replace(/.{64}/g, "$&\n").trimEnd();

/** A tag whose message holds the armored lines, and the commit it is on. */
function signedTag(name: string, lines: string): string {
	const at = commit({ "a.txt": "plain\n" });
	const armor = `-----BEGIN ${name}-----\n\n${lines}\n-----END ${name}-----\n`;
	const text = `object ${at}\ntype commit\ntag v1\ntagger Some One <a@example.com> 1700000000 +0000\n\nplain\n${armor}`;
	git("update-ref", "refs/tags/v1", gitWith(text, ["mktag"]));
	return at;
}

const PEOPLE = "author A <a@example.com> 1700000000 +0000\ncommitter A <a@example.com> 1700000000 +0000\n";
/** An object as written, well formed or not, under a ref. */
function object(type: "commit" | "tag", ref: string, text: string | Buffer): string {
	const id = gitWith(text, ["hash-object", "-t", type, "--literally", "-w", "--stdin"]);
	git("update-ref", ref, id);
	return id;
}
const blob = (content: string | Buffer): string => gitWith(content, ["hash-object", "-w", "--stdin"]);
const tree = (entries: string | Buffer): string => gitWith(entries, ["mktree", "-z"]);

describe("what could be passed over", () => {
	it("counts text in an encoding nobody can name, when a word has a letter outside ASCII", async () => {
		// "zebra" in Cyrillic, as windows-1251 writes it.
		const cyrillic = Buffer.from([0xe7, 0xe5, 0xe1, 0xf0, 0xe0]);
		const named = tree(Buffer.concat([Buffer.from(`100644 blob ${blob(cyrillic)}\t`), cyrillic, Buffer.from("\0")]));
		object("commit", "refs/heads/main", `tree ${named}\n${PEOPLE}\nplain\n`);
		object("commit", "refs/heads/other", `tree ${named}\n${PEOPLE}encoding CP932\n\nplain\n`);
		const result = await search(["\u0437\u0435\u0431\u0440\u0430"]);
		expect(result.places).toBe(0);
		// The file, its path and the commit whose encoding isn't known.
		expect(result.unread.encoding).toBe(3);
		expect((await search(["zebrafish"])).unread.encoding).toBe(0);
	});

	it.each(["le", "be"])("reads a UTF-16 %s file that starts with its mark", async (order) => {
		const wide = Buffer.from("\ufeffask zebrafish\n", "utf16le");
		commit({ "wide.txt": order === "le" ? wide : wide.swap16() });
		const result = await search(["zebrafish"]);
		expect([result.places, result.unread.binary]).toEqual([1, 0]);
	});

	it("takes a file with a NUL far in for binary, and an old LFS pointer for LFS", async () => {
		commit({
			"late.pdf": `${"a".repeat(9000)}\0zebrafish`,
			"old.dat": "version https://hawser.github.com/spec/v1\noid sha256:00\nsize 1\n"
		});
		expect((await search(["zebrafish"])).unread).toMatchObject({ binary: 1, lfs: 1 });
	});

	it.each([
		["a second author", "author Zebrafish <z@example.com> 1700000000 +0000\n"],
		["a header nobody knows", "x-note zebrafish\n"],
		["a header's name", "zebrafish 1\n"],
		["a mergetag", "mergetag object 0000000000000000000000000000000000000000\n type commit\n tag zebrafish\n"],
		["a gpgsig", "gpgsig -----BEGIN PGP SIGNATURE-----\n Comment: zebrafish\n -----END PGP SIGNATURE-----\n"]
	])("reads %s of a commit", async (_what, header) => {
		commit({ "a.txt": "plain\n" });
		const id = object("commit", "refs/heads/made", `tree ${git("rev-parse", "HEAD^{tree}")}\n${PEOPLE}${header}\nplain\n`);
		expect((await search(["zebrafish"])).found).toEqual([{ kind: "message", commit: id, words: 1 }]);
	});

	it("reads a header of a tag that nobody knows", async () => {
		const at = commit({ "a.txt": "plain\n" });
		object("tag", "refs/tags/v1", `object ${at}\ntype commit\ntag v1\nx-note zebrafish\n\nplain\n`);
		expect((await search(["zebrafish"])).found).toEqual([{ kind: "tag", commit: at, words: 1 }]);
	});

	it("names a folder that holds no file", async () => {
		const empty = tree("");
		const id = git("commit-tree", tree(`040000 tree ${empty}\tzebrafish\0`), "-m", "plain");
		git("update-ref", "refs/heads/main", id);
		expect((await search(["zebrafish"])).found).toEqual([{ kind: "path", path: HIDDEN, commit: id, words: 1 }]);
	});

	it("finds what only a merge brought in", async () => {
		const one = commit({ "a.txt": "one\n" });
		const two = git("commit-tree", `${one}^{tree}`, "-p", one, "-m", "side");
		const both = tree(`100644 blob ${blob("ask zebrafish\n")}\tquagmire.txt\0`);
		const merge = git("commit-tree", both, "-p", one, "-p", two, "-m", "merge");
		git("update-ref", "refs/heads/main", merge);
		const result = await search(["zebrafish", "quagmire"]);
		expect(result.found).toEqual([
			{ kind: "file", path: HIDDEN, commit: merge, words: 1 },
			{ kind: "path", path: HIDDEN, commit: merge, words: 1 }
		]);
	});

	it("reads a submodule's path, a symlink's target and names with a line break or a colon", async () => {
		const at = commit({ "a\nzebrafish": "1\n", ":quagmire": "2\n" });
		symlinkSync("bellwether-target", join(repo, "link"));
		git("update-index", "--add", "--cacheinfo", `160000,${at},marmalade`);
		git("add", "link");
		git("commit", "-q", "-m", "more");
		const result = await search(["zebrafish", "quagmire", "bellwether", "marmalade"]);
		expect(result.found.map((place) => place.kind).sort()).toEqual(["file", "path", "path", "path"]);
	});

	it("reads a tag of a tag and a tag on a blob", async () => {
		commit({ "a.txt": "plain\n" });
		git("tag", "-a", "-m", "for zebrafish", "inner", "HEAD");
		git("tag", "-a", "-m", "outer", "outer", "inner");
		git("tag", "-d", "inner");
		git("tag", "-a", "-m", "a file", "on-blob", blob("ask quagmire\n"));
		const result = await search(["zebrafish", "quagmire"]);
		expect(result.found.map((place) => place.kind).sort()).toEqual(["file", "tag"]);
	});

	it("reads a file just under the limit to its end", async () => {
		commit({ "big.txt": `${`${"a".repeat(99)}\n`.repeat(209_714)}zebrafish\n` });
		const result = await search(["zebrafish"]);
		expect([result.places, result.unread.large]).toEqual([1, 0]);
	}, 120_000);

	it("counts a decomposed letter as one outside ASCII", async () => {
		commit({ "a.txt": Buffer.from([0xe7, 0xe5, 0x0a]) });
		expect((await search(["mu\u0308ller"])).unread.encoding).toBe(1);
	});

	it("counts a text whose named encoding doesn't fit it", async () => {
		commit({ "a.txt": "plain\n" });
		const head = `tree ${git("rev-parse", "HEAD^{tree}")}\n${PEOPLE}encoding UTF-8\n\n`;
		object("commit", "refs/heads/made", Buffer.concat([Buffer.from(head), Buffer.from([0xe7, 0xe5, 0x0a])]));
		expect((await search(["müller"])).unread.encoding).toBe(1);
	});

	it("searches and counts a file that only starts like UTF-16", async () => {
		commit({ "a.txt": Buffer.concat([Buffer.from([0xff, 0xfe, 0x00, 0xd8]), Buffer.from("zebrafish\n")]) });
		const result = await search(["zebrafish", "müller"]);
		expect([result.places, result.unread.encoding, result.unread.binary]).toEqual([1, 1, 0]);
	});

	it("counts text with escape sequences and no named encoding", async () => {
		commit({ "a.txt": "\x1b$B%<\x1b(B\n" }, "\x1b$B%<\x1b(B");
		expect((await search(["müller"])).unread.encoding).toBe(2);
		expect((await search(["zebrafish"])).unread.encoding).toBe(0);
	});

	it("counts a commit and a tag over 20 MiB and doesn't read them", async () => {
		const at = commit({ "a.txt": "plain\n" });
		const long = `${`${"a".repeat(99)}\n`.repeat(209_716)}zebrafish\n`;
		object("commit", "refs/heads/made", `tree ${git("rev-parse", "HEAD^{tree}")}\n${PEOPLE}\n${long}`);
		object("tag", "refs/tags/v1", `object ${at}\ntype commit\ntag v1\n\n${long}`);
		const result = await search(["zebrafish"]);
		expect(result.found).toEqual([]);
		expect(result.unread).toMatchObject({ commits: 1, tags: 1, large: 0 });
		expect(result.counted.commits).toBe(2);
	}, 120_000);
});

describe("what is refused", () => {
	it("refuses a shallow clone", async () => {
		commit({ "a.txt": "one\n" });
		commit({ "a.txt": "two\n" });
		const dir = join(root, "shallow");
		execFileSync(REAL_GIT, ["clone", "-q", "--mirror", "--depth", "1", `file://${repo}`, dir]);
		await expect(search(["zebrafish"], dir)).rejects.toMatchObject({ message: expect.stringContaining("shallow") });
	});

	it("refuses a clone that lacks an object", async () => {
		commit({ "a.txt": "one\n" });
		const blob = git("rev-parse", "HEAD:a.txt");
		unlinkSync(join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
		await expect(search(["zebrafish"], repo)).rejects.toMatchObject({ message: expect.stringContaining("git fsck failed") });
	});

	it.each([
		["cat-file", "stops inside an object", `${REAL_GIT} "$@" | head -c 60`, "ended before all objects"],
		["cat-file", "answers nothing and ends well", "exit 0", "ended before all objects"],
		["diff-tree", "names no commit and ends well", "exit 0", "named 0 of 1 commits"],
		["diff-tree", "fails", "exit 3", "git diff-tree failed (exit 3)"],
		["rev-list", "fails", "exit 3", "git rev-list failed (exit 3)"],
		["rev-list", "names nothing and ends well", "exit 0", "a ref's object wasn't read"],
		["for-each-ref", "stops inside a line", `${REAL_GIT} "$@" | head -c 20`, "git for-each-ref ended inside"]
	])("fails when git %s %s", async (call, _what, script, said) => {
		commit({ "a.txt": "one\n" });
		const dir = mirror();
		fakeGit(call, script);
		await expect(search(["zebrafish"], dir)).rejects.toMatchObject({ message: expect.stringContaining(said) });
	});

	it("escapes git's error lines and hides the one with a word", async () => {
		commit({ "a.txt": "one\n" });
		const dir = mirror();
		fakeGit("fsck", `printf 'error: \\033[31mred\\nfatal: refs/heads/zebrafish is broken\\n' >&2; exit 1`);
		await expect(search(["zebrafish"], dir)).rejects.toMatchObject({
			message: "git fsck failed (exit 1): error: \\u001b[31mred / (a line with a listed word)"
		});
	});

	it("hides the word where git's long error text is cut", async () => {
		commit({ "a.txt": "one\n" });
		const dir = mirror();
		// 10 bytes and ten lines of 6,553: the last 65,536 bytes begin 4 bytes into the first word.
		const lines = `for i in 0 1 2 3 4 5 6 7 8 9; do printf zebrafish; head -c 6543 /dev/zero | tr '\\0' x; echo; done`;
		fakeGit("fsck", `{ echo zebrafish; ${lines}; } >&2; exit 1`);
		const said = await search(["zebrafish"], dir).catch((err: Error) => err.message);
		expect(said).toContain("(a line with a listed word)");
		expect(said).not.toContain("afish");
	});

	it("gives git no program to ask for a password with", async () => {
		commit({ "a.txt": "one\n" });
		const dir = mirror();
		const noted = join(root, "env");
		vi.stubEnv("GIT_ASKPASS", "/usr/bin/true");
		fakeGit("fsck", `echo "[$GIT_ASKPASS|$GCM_INTERACTIVE]" > ${noted}`);
		await search(["zebrafish"], dir);
		expect(readFileSync(noted, "utf8")).toBe("[|never]\n");
	});

	it("stops git and throws when it is aborted", async () => {
		commit({ "a.txt": "one\n" });
		const dir = mirror();
		const mark = join(root, "running");
		fakeGit("diff-tree", `touch ${mark}; sleep 60`);
		const stop = new AbortController();
		const running = search(["zebrafish"], dir, undefined, stop.signal);
		const failed = expect(running).rejects.toMatchObject({ message: expect.stringContaining("git diff-tree failed") });
		while (!existsSync(mark)) await new Promise((resolve) => setTimeout(resolve, 20));
		stop.abort();
		await failed;
	});
});
