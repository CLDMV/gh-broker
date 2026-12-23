/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/check-source.mts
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

/** Compile the broker's own sources, plus sample files that are not on disk, with the repo's tsconfig. */

import ts from "typescript";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** A sample's file name: next to the files that import `./clean.ts`. */
export const samplePath = (name: string): string => join(ROOT, "src/cli", `sample-${name}.ts`);

/** The program over `files` and the samples (name -> source), with a checker. */
export function build(files: string[], samples: Record<string, string> = {}): { program: ts.Program; checker: ts.TypeChecker } {
	const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(join(ROOT, "tsconfig.json"), ts.sys.readFile).config, ts.sys, ROOT);
	const options: ts.CompilerOptions = { ...parsed.options, noEmit: true };
	const virtual = new Map(Object.entries(samples).map(([name, text]) => [samplePath(name), text]));
	const host = ts.createCompilerHost(options);
	const { fileExists, readFile, getSourceFile } = host;
	host.fileExists = (f) => virtual.has(f) || fileExists.call(host, f);
	host.readFile = (f) => virtual.get(f) ?? readFile.call(host, f);
	host.getSourceFile = (f, lang, ...rest) => {
		const text = virtual.get(f);
		return text === undefined ? getSourceFile.call(host, f, lang, ...rest) : ts.createSourceFile(f, text, lang);
	};
	const program = ts.createProgram([...files.map((f) => resolve(ROOT, f)), ...virtual.keys()], options, host);
	return { program, checker: program.getTypeChecker() };
}

/** The error messages the compiler gives one file. */
export function errorsIn(program: ts.Program, file: string): string[] {
	const sf = program.getSourceFile(file);
	if (!sf) throw new Error(`not in the program: ${file}`);
	return [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)].map((d) =>
		ts.flattenDiagnosticMessageText(d.messageText, " ")
	);
}

/** Every file under src/, as a path relative to the repo. */
export const sourceFiles = (): string[] => ts.sys.readDirectory(join(ROOT, "src"), [".ts"]).map((f) => f.slice(ROOT.length + 1));

/** The four files whose printing the rules cover. */
export const AGENT_FILES = ["src/cli/agent-cli.ts", "src/cli/reconnect.ts", "src/cli/mcp-config.ts", "src/cli/tmux.ts"];

/** One broken rule: where, and what. */
export type Finding = string;

const where = (node: ts.Node): string => {
	const sf = node.getSourceFile();
	return `${basename(sf.fileName)}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
};

const walk = (node: ts.Node, visit: (n: ts.Node) => void): void => {
	visit(node);
	ts.forEachChild(node, (c) => walk(c, visit));
};

/** Whether a type is, or holds, a `Line`: the brand is a property keyed by the unique symbol `checked`. */
export function holdsLine(checker: ts.TypeChecker, type: ts.Type, depth = 0, seen = new Set<ts.Type>()): boolean {
	if (seen.has(type) || depth > 3) return false;
	seen.add(type);
	if (type.isUnionOrIntersection()) return type.types.some((t) => holdsLine(checker, t, depth, seen));
	if (!(type.flags & ts.TypeFlags.Object)) return false;
	if (checker.getPropertiesOfType(type).some((p) => p.name.startsWith("__@checked"))) return true;
	if (
		(type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference &&
		checker.getTypeArguments(type as ts.TypeReference).some((t) => holdsLine(checker, t, depth + 1, seen))
	)
		return true;
	return checker.getPropertiesOfType(type).some((p) => holdsLine(checker, checker.getTypeOfSymbol(p), depth + 1, seen));
}

/** Rule 1: no cast to a type that is or holds a Line, no `x is Line`; with `strict`, no cast to a type parameter either. */
export function castsToLine(checker: ts.TypeChecker, sf: ts.SourceFile, strict: boolean): Finding[] {
	const found: Finding[] = [];
	walk(sf, (n) => {
		const target = ts.isAsExpression(n) || ts.isTypeAssertionExpression(n) ? n.type : ts.isTypePredicateNode(n) ? n.type : undefined;
		if (!target || ts.isConstTypeReference(target)) return;
		const type = checker.getTypeFromTypeNode(target);
		if (holdsLine(checker, type)) found.push(`${where(n)}: a Line is made by a cast`);
		else if (strict && type.flags & ts.TypeFlags.TypeParameter) found.push(`${where(n)}: a cast to a type parameter`);
	});
	return found;
}

/** Rule 2: no `new Error(`, no console, process.stdout or process.stderr, and `.message` is neither read nor assigned. */
export function printsOrReads(sf: ts.SourceFile): Finding[] {
	const found: Finding[] = [];
	walk(sf, (n) => {
		if (ts.isNewExpression(n) && n.expression.getText() === "Error") found.push(`${where(n)}: new Error`);
		else if (ts.isIdentifier(n) && n.text === "console") found.push(`${where(n)}: console`);
		else if (ts.isPropertyAccessExpression(n) && /^process\.(stdout|stderr)$/.test(n.getText().replace(/\.write.*$/s, "")))
			found.push(`${where(n)}: a stream`);
		else if (ts.isPropertyAccessExpression(n) && n.name.text === "message") found.push(`${where(n)}: .message`);
	});
	return found;
}

/** Whether a type is `any`, or has `any` as an argument or an element. */
const anyIn = (checker: ts.TypeChecker, type: ts.Type, depth = 0): boolean => {
	if (type.flags & ts.TypeFlags.Any) return true;
	if (depth > 3) return false;
	if (type.isUnionOrIntersection()) return type.types.some((t) => anyIn(checker, t, depth + 1));
	if (type.flags & ts.TypeFlags.Object && (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference)
		return checker.getTypeArguments(type as ts.TypeReference).some((t) => anyIn(checker, t, depth + 1));
	return false;
};

/**
 * Rule 3: no expression has the type `any` (or one with `any` in it), except inside a function named
 * in `except`. With `only`, just the functions and members named there are looked at.
 */
export function usesAny(
	checker: ts.TypeChecker,
	sf: ts.SourceFile,
	{ except = [], only }: { except?: string[]; only?: string[] } = {}
): Finding[] {
	const found: Finding[] = [];
	const nameOf = (n: ts.Node): string | undefined =>
		(ts.isFunctionDeclaration(n) || ts.isPropertyAssignment(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name)
			? n.name.text
			: undefined;
	const visit = (n: ts.Node, inScope: boolean): void => {
		if (ts.isImportDeclaration(n) || ts.isTypeNode(n)) return;
		const name = nameOf(n);
		if (name !== undefined && except.includes(name)) return;
		const here = inScope || (name !== undefined && (only?.includes(name) ?? false));
		if (ts.isVariableDeclaration(n)) {
			if (n.initializer) visit(n.initializer, here);
			return;
		}
		if (ts.isBindingElement(n)) {
			if (n.initializer) visit(n.initializer, here);
			return;
		}
		if (here && ts.isExpression(n) && !ts.isOmittedExpression(n) && anyIn(checker, checker.getTypeAtLocation(n))) {
			found.push(`${where(n)}: any`);
			return;
		}
		ts.forEachChild(n, (c) => visit(c, here));
	};
	visit(sf, only === undefined);
	return found;
}

/** How often a function is called by name, over all the given files. */
export function callsOf(files: ts.SourceFile[], name: string): number {
	let count = 0;
	for (const sf of files)
		walk(sf, (n) => {
			if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) count++;
		});
	return count;
}

/** Which names each file imports from the four files: "file <- module: a, b". */
export function importsOfAgentFiles(files: ts.SourceFile[]): string[] {
	const modules = new Set(AGENT_FILES.map((f) => basename(f)));
	const out: string[] = [];
	for (const sf of files) {
		walk(sf, (n) => {
			if (!ts.isImportDeclaration(n) || !ts.isStringLiteral(n.moduleSpecifier)) return;
			const module = basename(n.moduleSpecifier.text);
			if (!modules.has(module)) return;
			const names: string[] = [];
			const bindings = n.importClause?.namedBindings;
			if (n.importClause?.name) names.push("default");
			if (bindings && ts.isNamedImports(bindings)) for (const e of bindings.elements) names.push(e.name.text);
			out.push(`${basename(sf.fileName)} <- ${module}: ${names.sort().join(", ")}`);
		});
	}
	return out.sort();
}
