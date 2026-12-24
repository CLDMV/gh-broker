/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/agent-output-rules.test.vitest.mts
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

/**
 * Checks on the sources, with the compiler's own types, of what the compiler doesn't refuse about
 * printed text. Each rule is also run on small samples that break it.
 *
 * What is covered: (1) a Line is made only in clean.ts: no cast to a type that holds a Line, no
 * `x is Line`, and in the four agent files no cast to a type parameter; (2) in the four agent
 * files: no `new Error(`, `new TypeError(` and the like, or `Error(`, no console, `process.stdout`, `process.stderr` or write to
 * descriptor 1 or 2, `.message` neither read nor assigned, no cast to `never`, no `@ts-ignore` or
 * `@ts-expect-error`; (3) no expression of type `any` in those files, except in `parse()` of
 * mcp-config.ts, and in the functions of system.ts and real-deps.ts that print through a Line;
 * (4) `typed` is called once, `arg` twice and `snippet` four times; (5) only the files that import the four
 * agent files today do, by `import`, `export ... from` or `import()`, with the same names.
 *
 * What is not covered: a helper that takes a `{ log(m: string): void }` and is handed the
 * dependencies, a cast to a function type that takes a string, a cast through `unknown`, other ways
 * of reaching a stream (`process["stdout"]`, a destructured `stdout`) and file appends.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { resolve } from "node:path";
import type ts from "typescript";
import {
	AGENT_FILES,
	build,
	callsOf,
	castsToLine,
	importsOfAgentFiles,
	printsOrReads,
	ROOT,
	samplePath,
	sourceFiles,
	usesAny
} from "./helpers/check-source.mts";

const PRELUDE = `import type { Line } from "./clean.ts";
declare const text: string;
declare const err: unknown;
declare const parsed: any;
declare const log: (m: Line) => void;
`;
const SAMPLES: Record<string, string> = {
	"cast-to-line": "export const a = text as Line;",
	"cast-through-an-alias": "type L = Line;\nexport const a = text as L;",
	"cast-with-the-angle-form": "export const a = <Line>text;",
	"cast-to-an-object-with-a-line": "export const a = { reason: text } as { reason: Line };",
	"a-predicate": "export function f(x: string): x is Line {\n\treturn x !== '';\n}",
	"cast-to-a-type-parameter": "export const f = <T,>(x: unknown) => x as T;",
	"new-error": "export const a = new Error('x');",
	"new-type-error": "export const a = new TypeError('x');",
	"console": "console.log('x');",
	"stdout": "process.stdout.write('x');",
	"stderr": "process.stderr.write('x');",
	"message-read": "export const a = (err as Error).message;",
	"message-assigned": "export const f = (e: Error) => {\n\te.message = 'x';\n};",
	"any-to-line": "const l: Line = JSON.parse(text).key;\nlog(l);",
	"any-in-a-field": "const r: { reason: Line } = { reason: parsed.reason };\nlog(r.reason);",
	"any-returned": "const f = (): Line => parsed;\nlog(f());",
	"any-in-a-map": "const m = new Map<string, Line>(parsed);\nlog(m.get('a')!);",
	"any-in-a-tag": "import { line } from './clean.ts';\nlog(line`${parsed}`);",
	"a-parse-typed-by-hand":
		"import { line } from './clean.ts';\nconst q = JSON.parse(text) as { status: 'ok' | 'bad' };\nlog(line`${q.status}`);",
	"an-import": "import { MCP_FILE } from './mcp-config.ts';\nexport const a = MCP_FILE;",
	"cast-to-never": "export const a = text as never;",
	"ts-ignore": "// @ts-ignore\nexport const a: number = text;",
	"ts-expect-error": "// @ts-expect-error\nexport const a: number = text;",
	"error-without-new": "export const f = () => {\n\tthrow Error(text);\n};",
	"type-error": "export const f = () => {\n\tthrow TypeError(text);\n};",
	"write-to-1": "import { writeSync } from 'node:fs';\nwriteSync(1, text);",
	"write-to-2": "import * as fs from 'node:fs';\nfs.writeSync(2, text);",
	"an-export-from": "export { MCP_FILE } from './mcp-config.ts';",
	"an-export-star": "export * from './mcp-config.ts';",
	"a-namespace-import": "import * as m from './mcp-config.ts';\nexport const a = m;",
	"a-dynamic-import": "export const a = import('./mcp-config.ts');"
};
const sample = (name: string): string => `sample-${name}.ts`;

describe("source rules", () => {
	let program: ts.Program;
	let checker: ts.TypeChecker;
	const file = (rel: string): ts.SourceFile => program.getSourceFile(resolve(ROOT, rel))!;
	const all = sourceFiles();
	beforeAll(() => {
		const samples = Object.fromEntries(
			Object.entries(SAMPLES).map(([k, v]) => [sample(k).replace(/^sample-|\.ts$/g, ""), PRELUDE + v + "\n"])
		);
		({ program, checker } = build(all, samples));
	}, 120_000);
	const sampleFile = (name: string): ts.SourceFile => program.getSourceFile(samplePath(name))!;

	describe("1. a Line is made only in clean.ts", () => {
		it("holds in src", () => {
			for (const f of all.filter((f) => f !== "src/cli/clean.ts"))
				expect(castsToLine(checker, file(f), AGENT_FILES.includes(f))).toEqual([]);
		});
		for (const k of ["cast-to-line", "cast-through-an-alias", "cast-with-the-angle-form", "cast-to-an-object-with-a-line", "a-predicate"])
			it(`finds ${k}`, () => expect(castsToLine(checker, sampleFile(k), false).length).toBeGreaterThan(0));
		it("finds a cast to a type parameter in the agent files' strict form only", () => {
			expect(castsToLine(checker, sampleFile("cast-to-a-type-parameter"), true).length).toBeGreaterThan(0);
			expect(castsToLine(checker, sampleFile("cast-to-a-type-parameter"), false)).toEqual([]);
		});
	});

	describe("2. the agent files print and read nothing by hand", () => {
		for (const f of AGENT_FILES) it(`holds in ${f}`, () => expect(printsOrReads(file(f))).toEqual([]));
		for (const k of [
			"new-error",
			"new-type-error",
			"error-without-new",
			"type-error",
			"write-to-1",
			"write-to-2",
			"cast-to-never",
			"ts-ignore",
			"ts-expect-error",
			"console",
			"stdout",
			"stderr",
			"message-read",
			"message-assigned"
		])
			it(`finds ${k}`, () => expect(printsOrReads(sampleFile(k)).length).toBeGreaterThan(0));
	});

	describe("3. no expression has the type any", () => {
		for (const f of [...AGENT_FILES, "src/cli/clean.ts"])
			it(`holds in ${f}`, () => expect(usesAny(checker, file(f), { except: ["parse"] })).toEqual([]));
		it("holds in the functions of system.ts and real-deps.ts that print through a Line", () => {
			expect(usesAny(checker, file("src/cli/system.ts"), { only: ["ensureBrokerNodeLink", "vetNodePath"] })).toEqual([]);
			expect(usesAny(checker, file("src/cli/real-deps.ts"), { only: ["nodeSourceDeps", "startBackground"] })).toEqual([]);
		});
		it("needs its one exception: parse() in mcp-config.ts reads JSON", () => {
			expect(usesAny(checker, file("src/cli/mcp-config.ts")).length).toBeGreaterThan(0);
		});
		for (const k of ["any-to-line", "any-in-a-field", "any-returned", "any-in-a-map", "any-in-a-tag", "a-parse-typed-by-hand"])
			it(`finds ${k}`, () => expect(usesAny(checker, sampleFile(k)).length).toBeGreaterThan(0));
	});

	describe("4. the few uses of typed and snippet", () => {
		const files = (): ts.SourceFile[] => all.map(file);
		it("typed is called once, arg twice and snippet four times", () => {
			expect(callsOf(files(), "typed")).toBe(1);
			expect(callsOf(files(), "arg")).toBe(2);
			expect(callsOf(files(), "snippet")).toBe(4);
		});
		it("counts calls by name", () => {
			expect(callsOf([sampleFile("any-in-a-tag")], "log")).toBe(1);
			expect(callsOf([sampleFile("any-in-a-tag")], "typed")).toBe(0);
		});
	});

	describe("5. who may reach the agent files", () => {
		it("only the files that do today, with the same names", () => {
			expect(importsOfAgentFiles(all.map(file))).toEqual([
				"agent-cli.ts <- mcp-config.ts: FolderIo, MCP_BACKUP, MCP_FILE, McpEntry, Place, SkippedFolder, applyMcpConfig, extraFolders, inFolder, mcpEntry, mcpFileStatus, removeMcpConfig",
				"clean.ts <- mcp-config.ts: McpEntry",
				"cli.ts <- agent-cli.ts: AgentDeps, agentCommand",
				"cli.ts <- reconnect.ts: RECONNECT_HELP, ReconnectDeps, reconnect",
				"install.ts <- agent-cli.ts: configureMcp, smokeAgent",
				"real-deps.ts <- mcp-config.ts: FileOwner",
				"real-deps.ts <- mcp-config.ts: pinner, readOwnedFile, scanConfigFolders, sessionConfigFolders",
				"real-deps.ts <- reconnect.ts: WAIT_UNIT",
				"real-deps.ts <- tmux.ts: tmuxPaneText, tmuxPanes, tmuxSend, tmuxSockets",
				"reconnect.ts <- mcp-config.ts: FolderIo, MCP_FILE, Place, brokerKeyOf, extraFolders, inFolder",
				"reconnect.ts <- tmux.ts: Pane, TmuxServer, TmuxServers, TmuxTimeout",
				"tmux.ts <- mcp-config.ts: MAX_CMDLINE_BYTES, MAX_ENVIRON_BYTES, isClaude, readHead",
				"upgrade.ts <- reconnect.ts: ReconnectDeps, parseWait"
			]);
		});
		it("finds a new file that imports one", () => {
			expect(importsOfAgentFiles([sampleFile("an-import")])).toEqual(["sample-an-import.ts <- mcp-config.ts: MCP_FILE"]);
		});
		for (const [k, names] of [
			["an-export-from", "MCP_FILE"],
			["an-export-star", "*"],
			["a-namespace-import", "*"],
			["a-dynamic-import", "import()"]
		] as const)
			it(`finds ${k}`, () => expect(importsOfAgentFiles([sampleFile(k)])).toEqual([`sample-${k}.ts <- mcp-config.ts: ${names}`]));
	});
});
