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
 * What the compiler can't refuse about printed text, checked on the sources with the compiler's own
 * types: where a Line is made, what is printed or read, where `any` gets in, and who may reach the
 * agent files. Each rule is also run on small samples that break it.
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
	"an-import": "import { MCP_FILE } from './mcp-config.ts';\nexport const a = MCP_FILE;"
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
		for (const k of ["new-error", "console", "stdout", "stderr", "message-read", "message-assigned"])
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
		it("typed is called three times and snippet four", () => {
			expect(callsOf(files(), "typed")).toBe(3);
			expect(callsOf(files(), "snippet")).toBe(4);
		});
		it("counts calls by name", () => {
			expect(callsOf([sampleFile("any-in-a-tag")], "line")).toBe(1);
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
	});
});
