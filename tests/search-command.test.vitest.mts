/** `gh-broker search` with real git and a real socket: what it sends and prints, and that nothing is left behind. */

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli/cli.ts";
import { makeDeps } from "./helpers/cli-deps.mts";

const WORD = "zebrafish";
const TOKEN = "0123456789abcdef0123456789abcdef";
const REAL_GIT = execFileSync("sh", ["-c", "command -v git"]).toString().trim();
const BIN = fileURLToPath(new URL("../bin/gh-broker.mjs", import.meta.url));
const NOT_THERE = `echo 'remote: Repository not found.' >&2; exit 128`;

let root = "";
let server: Server;
let calls: Array<Record<string, any>> = [];
let words: Record<string, unknown> = {};
let refusal: Record<string, string> = {};
/** What the broker does on a call or `initialize` instead of answering; true when it has done it. */
let instead: (what: string, connection: Socket) => boolean = () => false;

const socket = (): string => join(root, "s");
const lock = (): string => join(root, "lock.json");

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "search-"));
	mkdirSync(join(root, "tmp"));
	writeFileSync(lock(), JSON.stringify({ version: 1, token: TOKEN }));
	writeFileSync(
		join(root, "config"),
		`[url "file://${root}/remote/"]\n\tinsteadOf = https://github.com/example-org/\n` +
			`[url "file://${root}/over-ssh/"]\n\tinsteadOf = git@github.com:example-org/\n`
	);
	vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "config"));
	vi.stubEnv("GIT_CONFIG_SYSTEM", "/dev/null");
	vi.stubEnv("TMPDIR", join(root, "tmp"));
	calls = [];
	refusal = {};
	instead = () => false;
	words = { list: "list-1", words: [WORD], private: true, wiki: true };
	server = createServer((connection) => {
		let held = "";
		connection.on("error", () => {});
		connection.on("data", (chunk) => {
			held += String(chunk);
			for (let end = held.indexOf("\n"); end >= 0; end = held.indexOf("\n")) {
				const { id, method, params } = JSON.parse(held.slice(0, end));
				held = held.slice(end + 1);
				if (id === undefined) continue;
				if (instead(method === "tools/call" ? params.arguments.action : method, connection)) {
					if (method === "tools/call") calls.push(params.arguments);
					continue;
				}
				let result: unknown = {};
				if (method === "tools/call") {
					calls.push(params.arguments);
					const action: string = params.arguments.action;
					const text = refusal[action] ?? JSON.stringify(action === "search_words" ? words : "The report is saved.");
					result = { content: [{ type: "text", text }], isError: action in refusal };
				}
				connection.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
			}
		});
	});
	await new Promise<void>((resolve) => server.listen(socket(), resolve));
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await new Promise((resolve) => server.close(resolve));
	rmSync(root, { recursive: true, force: true });
});

/** A bare repo at root/`at` with one commit of the files. */
function remote(at: string, files: Record<string, string>): void {
	const work = join(root, "work", at);
	mkdirSync(work, { recursive: true });
	const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" };
	const git = (...args: string[]): Buffer =>
		execFileSync(REAL_GIT, ["-c", "user.name=Some One", "-c", "user.email=a@example.com", ...args], { cwd: work, env });
	git("init", "-q", "-b", "main");
	for (const [name, content] of Object.entries(files)) writeFileSync(join(work, name), content);
	git("add", "-A");
	git("commit", "-q", "--allow-empty", "-m", "start");
	git("clone", "-q", "--bare", work, join(root, at));
}
const repo = (files: Record<string, string> = { "notes.md": `ask ${WORD}\n` }): void => remote("remote/repo.git", files);

/** A `git` before the real one: notes what it was called with, and runs `script` where `on` is an argument. */
function fakeGit(on = "nothing", script = ""): void {
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(
		join(bin, "git"),
		`#!/bin/sh\n{ echo "$@"; env; } >> ${root}/git.log\nfor a in "$@"; do\n if [ "$a" = '${on}' ]; then\n ${script || ":"}\n fi\ndone\nexec ${REAL_GIT} "$@"\n`
	);
	chmodSync(join(bin, "git"), 0o755);
	vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
}

async function run(...args: string[]): Promise<{ code: number; text: string }> {
	const { d, out, err } = makeDeps();
	const code = await runCli(["search", "example-org/repo", "--lock", lock(), "--socket", socket(), ...args], d);
	return { code, text: [...out, ...err].join("\n") };
}
const report = (): any => calls.find((call) => call.action === "search_report")?.report;
const leftOver = (): string[] => readdirSync(join(root, "tmp"));

describe("a search that is reported", () => {
	it("sends what it found, prints the places and leaves no word and no clone behind", async () => {
		repo();
		fakeGit();
		const { code, text } = await run();
		expect(code, text).toBe(0);
		expect(calls.map((call) => [call.action, call.scrubToken, call.repo])).toEqual([
			["search_words", TOKEN, "example-org/repo"],
			["search_report", TOKEN, "example-org/repo"]
		]);
		expect(report()).toMatchObject({
			list: "list-1",
			rules: expect.stringMatching(/^[0-9a-f]{64}$/),
			refs: expect.stringMatching(/^[0-9a-f]{64}$/),
			counted: { commits: 1, files: 1, refs: 1 },
			unread: { binary: 0, lfs: 0, large: 0 },
			places: 1,
			found: [{ kind: "file", path: "notes.md", words: 1 }],
			wiki: "unread"
		});
		expect(text).toMatch(/Found: file "notes.md" in a commit, such as [0-9a-f]{12}: 1 of the words/);
		expect(text).toContain("0 commits and 0 tags over 20 MiB weren't read, nor the file names in a tree such a tag points at.");
		expect(text).toContain("The report is saved.");
		expect(text + readFileSync(join(root, "git.log"), "utf8")).not.toContain(WORD);
		expect(text).not.toContain(TOKEN);
		expect(leftOver()).toEqual([]);
	});

	it("clones over SSH when asked", async () => {
		remote("over-ssh/repo.git", { "ssh.md": `ask ${WORD}\n` });
		const { code, text } = await run("--ssh");
		expect(code, text).toBe(0);
		expect(report().found).toMatchObject([{ path: "ssh.md" }]);
	});

	it("searches the wiki the same way", async () => {
		repo({ "a.md": "plain\n" });
		remote("remote/repo.wiki.git", { "Home.md": `ask ${WORD}\n` });
		const { code, text } = await run();
		expect(code, text).toBe(0);
		expect(report().wiki).toMatchObject({ places: 1, found: [{ kind: "file", path: "Home.md" }] });
		expect(text).toContain('Found: wiki, file "Home.md"');
	});

	it("says what the wiki's search passed over", async () => {
		repo({ "a.md": "plain\n" });
		remote("remote/repo.wiki.git", { "picture.bin": "\0\u0001" });
		const { code, text } = await run();
		expect(code, text).toBe(0);
		expect(text).toMatch(/Wiki: searched 1 commits, 1 refs and 1 file versions, of which 1 binary/);
	});

	it.each([
		[true, true, null, "Wiki: none."],
		[true, false, "unsure", "Wiki: GitHub shows none, but a switched-off one looks the same."],
		[false, false, null, "Wiki: none."]
	])("reads a wiki that isn't there, private %s and has_wiki %s, as %s", async (isPrivate, wiki, said, printed) => {
		repo();
		words = { ...words, private: isPrivate, wiki };
		fakeGit("https://github.com/example-org/repo.wiki.git", NOT_THERE);
		const { code, text } = await run();
		expect(code, text).toBe(0);
		expect(report().wiki).toBe(said);
		expect(text).toContain(printed);
	});

	it("knows a wiki that isn't there over SSH", async () => {
		remote("over-ssh/repo.git", { "a.md": "plain\n" });
		fakeGit("git@github.com:example-org/repo.wiki.git", "echo 'ERROR: Repository not found.' >&2; exit 128");
		const { code, text } = await run("--ssh");
		expect(code, text).toBe(0);
		expect(report().wiki).toBe(null);
	});

	it("knows a wiki that isn't there when a listed word is in git's answer", async () => {
		repo({ "a.md": "plain\n" });
		words = { ...words, words: ["repository"] };
		fakeGit("https://github.com/example-org/repo.wiki.git", NOT_THERE);
		const { code, text } = await run();
		expect(code, text).toBe(0);
		expect(report().wiki).toBe(null);
	});

	it("says that a wiki couldn't be read", async () => {
		repo();
		const { code, text } = await run();
		expect(code, text).toBe(0);
		expect(text).toContain("Wiki: it couldn't be read.");
	});

	it("lets git write no trace", async () => {
		repo();
		vi.stubEnv("GIT_TRACE_PACKET", join(root, "trace"));
		const { code, text } = await run();
		expect(code, text).toBe(0);
		expect(existsSync(join(root, "trace"))).toBe(false);
	});

	it("prints the answer to a taken report with its words hidden and escaped", async () => {
		repo();
		instead = (what, connection) => {
			if (what !== "search_report") return false;
			const content = [{ type: "text", text: JSON.stringify(`saved\u001b[31m\n${WORD} moved`) }];
			return connection.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, result: { content } })}\n`);
		};
		const { code, text } = await run();
		expect(code, text).toBe(0);
		expect(text).toContain("saved\\u001b[31m");
		expect(text).toContain("(a line with a listed word)");
		expect(text).not.toContain("\u001b");
		expect(text).not.toContain(WORD);
	});

	it("escapes what the repo and the broker say", async () => {
		repo({ "a\u001b[31m.md": `ask ${WORD}\n` });
		refusal = { search_report: `no\u001b[31m\n${WORD} moved` };
		const { code, text } = await run();
		expect(code, text).toBe(1);
		expect(text).toContain("a\\u001b[31m.md");
		expect(text).toContain("didn't take the report: no\\u001b[31m");
		expect(text).toContain("(a line with a listed word)");
		expect(text).not.toContain("\u001b");
		expect(text).not.toContain(WORD);
		expect(leftOver()).toEqual([]);
	});
});

describe("a search that ends early", () => {
	it("says in its help that a version at several paths is reported once", async () => {
		const { text } = await run("--help");
		expect(text).toContain("A file version that is at several paths is reported once, with one of its paths.");
		expect(text).toContain("delete gh-broker-search-* in your temporary folder yourself");
		expect(text).toContain("What it can't read is counted in the report.");
	});

	it("has nothing to do with an empty list", async () => {
		words = { ...words, words: [] };
		fakeGit();
		const { code, text } = await run();
		expect(code, text).toBe(0);
		expect(text).toContain("there is nothing to search");
		expect(calls).toHaveLength(1);
		expect(existsSync(join(root, "git.log"))).toBe(false);
	});

	it.each([
		["a broker without the action", "this scrub action is not one of this broker's scrub actions", "no search_words yet"],
		["a refusal", "the scrub token is wrong", "the scrub token is wrong\nNothing was sent."]
	])("says so for %s", async (_what, refused, said) => {
		refusal = { search_words: refused };
		const { code, text } = await run();
		expect(code, text).toBe(1);
		expect(text).toContain(said);
	});

	it("doesn't quote an answer it can't read", async () => {
		words = { words: [WORD] };
		const { code, text } = await run();
		expect(code, text).toBe(1);
		expect(text).toContain("isn't in the form this command knows");
		expect(text).not.toContain(WORD);
	});

	it("removes the folder when the clone fails, and sends nothing", async () => {
		const { code, text } = await run();
		expect(code, text).toBe(1);
		expect(text).toContain("git clone failed");
		expect(calls).toHaveLength(1);
		expect(leftOver()).toEqual([]);
	});

	it.each(["{}", `${WORD} is no JSON`])("refuses the lock file %s without quoting it", async (held) => {
		writeFileSync(lock(), held);
		const { code, text } = await run();
		expect(code, text).toBe(1);
		expect(text).toContain("holds no token");
		expect(text).not.toContain(WORD);
		expect(calls).toEqual([]);
	});

	it("says how to reach the socket when it can't", async () => {
		const { code, text } = await run("--socket", join(root, "none"));
		expect(code, text).toBe(1);
		expect(text).toContain("sg gh-broker-agent-");
	});

	it.each([[["-x"]], [["--depth", "1"]], [["example-org/other"]]])("takes no argument %j", async (more) => {
		const { code, text } = await run(...more);
		expect(code, text).toBe(2);
		expect(text).toContain("gh-broker search:");
		expect(calls).toEqual([]);
	});

	it.each([
		["SIGINT", 130],
		["SIGTERM", 143],
		["SIGHUP", 129],
		["SIGQUIT", 131]
	] as const)("stops git and removes the clone on %s", async (signal, status) => {
		repo();
		fakeGit("clone", SLEEP());
		const { child, ended } = start();
		await gitRuns(ended);
		child.kill(signal);
		expect(await ended).toMatchObject({ status, text: expect.stringContaining(`stopped by ${signal}.\nNothing was sent.`) });
		expect(leftOver()).toEqual([]);
	});

	it("removes the clone when a second signal comes while it does", async () => {
		repo();
		fakeGit("clone", SLEEP());
		const { child, ended } = start(
			preload(`import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const real = fs.rmSync;
fs.rmSync = (...args) => {
	fs.writeFileSync(${JSON.stringify(join(root, "took"))}, "");
	process.kill(process.pid, "SIGTERM");
	return real(...args);
};
syncBuiltinESMExports();`)
		);
		await gitRuns(ended);
		child.kill("SIGINT");
		expect((await ended).status).toBe(130);
		// The replacement was the one that ran.
		expect(existsSync(join(root, "took"))).toBe(true);
		expect(leftOver()).toEqual([]);
	});

	it("stops git and removes the clone on an error nothing catches", async () => {
		repo();
		fakeGit("clone", SLEEP());
		const { ended } = start(
			preload(`import { existsSync } from "node:fs";
const timer = setInterval(() => {
	if (!existsSync(${JSON.stringify(join(root, "pid"))})) return;
	clearInterval(timer);
	throw new Error("thrown from an event");
}, 20);
timer.unref();`)
		);
		expect((await ended).status).not.toBe(0);
		expect(leftOver()).toEqual([]);
		const pid = readFileSync(join(root, "pid"), "utf8").trim();
		await vi.waitFor(() => expect(running(pid)).toBe(false));
	});

	it("stops at once when the broker goes away during the clone", async () => {
		repo();
		fakeGit("clone", SLEEP());
		let held: Socket | undefined;
		instead = (_what, connection) => {
			held = connection;
			return false;
		};
		const running = run();
		await vi.waitFor(() => expect(existsSync(join(root, "pid"))).toBe(true), { timeout: 10_000 });
		held?.destroy();
		const { code, text } = await running;
		expect(code, text).toBe(1);
		expect(text).toContain("the broker closed the connection\nNothing was sent.");
		expect(leftOver()).toEqual([]);
	});

	const UNKNOWN = "The report was sent, but no usable answer came, so it isn't known whether it was saved. Run the command again.";

	it("doesn't say nothing was sent when the broker goes away with the report", async () => {
		repo();
		instead = (what, connection) => what === "search_report" && Boolean(connection.destroy());
		const { code, text } = await run();
		expect(code, text).toBe(1);
		expect(text).toContain(`the broker closed the connection\n${UNKNOWN}`);
	});

	it("doesn't say nothing was sent when a signal comes after the report", async () => {
		repo();
		instead = (what) => what === "search_report";
		const { child, ended } = start();
		await vi.waitFor(() => expect(report()).toBeDefined(), { timeout: 10_000 });
		child.kill("SIGINT");
		expect(await ended).toMatchObject({ status: 130, text: expect.stringContaining(`stopped by SIGINT.\n${UNKNOWN}`) });
	});

	it.each([
		["an error", { error: { message: "not now" } }],
		["an answer without text", { result: {} }]
	])("doesn't say nothing was sent when the report gets %s", async (_what, answer) => {
		repo();
		instead = (what, connection) =>
			what === "search_report" && connection.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, ...answer })}\n`);
		const { code, text } = await run();
		expect(code, text).toBe(1);
		expect(text).toContain(UNKNOWN);
	});

	it("ends when the broker refuses to begin", async () => {
		instead = (what, connection) =>
			what === "initialize" && connection.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "not now" } })}\n`);
		const { ended } = start();
		expect(await ended).toMatchObject({ status: 1, text: expect.stringContaining("not now") });
	});
});

const SLEEP = (): string => `echo $$ > ${root}/pid; sleep 60`;

/** The command as a process of its own. */
function start(before: string[] = []): { child: ChildProcess; ended: Promise<{ status: number | null; text: string }> } {
	const child = spawn(process.execPath, [...before, BIN, "search", "example-org/repo", "--lock", lock(), "--socket", socket()]);
	let text = "";
	for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk) => (text += String(chunk)));
	const ended = new Promise<{ status: number | null; text: string }>((resolve) => child.on("close", (status) => resolve({ status, text })));
	return { child, ended };
}

/** Node's arguments that load `code` before the command. */
function preload(code: string): string[] {
	writeFileSync(join(root, "preload.mjs"), code);
	return ["--import", pathToFileURL(join(root, "preload.mjs")).href];
}

/** Waits until the faked git is in its sleep, or the command has ended. */
async function gitRuns(ended: Promise<unknown>): Promise<void> {
	let done = false;
	void ended.then(() => (done = true));
	while (!done && !(existsSync(join(root, "pid")) && readFileSync(join(root, "pid"), "utf8").endsWith("\n")))
		await new Promise((resolve) => setTimeout(resolve, 20));
}

/** Whether the process is there and not only waiting to be collected. */
function running(pid: string): boolean {
	try {
		return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
	} catch {
		return false;
	}
}
