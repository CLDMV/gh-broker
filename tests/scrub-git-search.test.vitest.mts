/** The listed words in a clone of a repo, with real git: what is found, what is only counted, and what is refused. */

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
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

async function search(words: string[], dir = mirror(), onPlace?: (place: Found) => void): Promise<Searched> {
	const at = "../src/scrub/git-search.ts";
	const reader: typeof import("../src/scrub/git-search.ts") | undefined = await import(/* @vite-ignore */ at).catch(() => undefined);
	expect(reader, "there is a reader").toBeDefined();
	if (!reader) throw new Error("no reader");
	return reader.searchClone({ dir, list: { id: "l", words }, onPlace });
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

	it("reads a signed tag's text and not the letters of its signature", async () => {
		const at = commit({ "a.txt": "plain\n" });
		const armor = `-----BEGIN PGP SIGNATURE-----\n\n${"q".repeat(30)}quagmire${"q".repeat(30)}\n-----END PGP SIGNATURE-----\n`;
		const text = `object ${at}\ntype commit\ntag v1\ntagger Some One <a@example.com> 1700000000 +0000\n\nfor zebrafish\n${armor}`;
		git("update-ref", "refs/tags/v1", gitWith(text, ["mktag"]));
		const result = await search(["zebrafish", "quagmire"]);
		expect(result.found).toEqual([{ kind: "tag", commit: at, words: 1 }]);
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
		expect(result.unread).toEqual({ binary: 1, lfs: 1, large: 1 });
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
			"[log]\n\tshowSignature = true\n\tmailmap = true\n\tdiffMerges = off\n[diff]\n\trenames = copies\n\tnoprefix = true\n"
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
		["rev-list", "fails", "exit 3", "git rev-list failed (exit 3)"]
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
});
