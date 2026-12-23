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
import { dirname, join, resolve } from "node:path";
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
	const program = ts.createProgram([...files.map((f) => join(ROOT, f)), ...virtual.keys()], options, host);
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
