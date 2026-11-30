/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: scripts/build.mjs
 *	@Date: 2026-11-28T10:52:20-08:00 (1795891940)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T10:55:07-08:00 (1795892107)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Builds dist/, bin/ and types/ from src/: one output file per source module, in the same layout.
 *
 *   1. tsc compiles src/**\/*.ts into a staging folder, rewriting every relative import to the output file it will
 *      land in: src/x.ts → dist/x.mjs, and src/bin/x.ts → bin/x.mjs, so bin/gh-broker.mjs imports the CLI from
 *      dist/ instead of carrying its own copy. Imports of files outside src/ (../package.json) keep pointing at them.
 *   2. esbuild minifies each staged file to its place, keeping names (stack traces, fn.name) and chaining the source
 *      maps back to src/. Nothing is bundled: every module exists once, and the package's dependencies are resolved
 *      from node_modules at run time.
 *   3. Hand-written CommonJS files (src/**\/*.cjs, the require() shim) are copied verbatim to the same path in dist/.
 *   4. tsc emits the library's declarations (src/core/index.ts and what it imports) to types/, one .d.ts per module.
 *
 * Type errors are `npm run types:check`'s job; this script only emits.
 */
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const root = fileURLToPath(new URL("..", import.meta.url));
const src = join(root, "src");
const staging = join(root, "node_modules", ".cache", "gh-broker-build");
const outputs = { dist: join(root, "dist"), bin: join(root, "bin"), types: join(root, "types") };

/** Where a source file's build output lands, without the extension. */
const outBase = (file) => {
	const rel = relative(src, file).replace(/\.ts$/, "");
	return rel.startsWith(`bin${sep}`) ? join(outputs.bin, rel.slice(4)) : join(outputs.dist, rel);
};

/** The import specifier a built file uses for `spec`, imported from the source file `from`. */
const rewrite = (from, spec) => {
	if (!spec.startsWith("./") && !spec.startsWith("../")) return spec;
	const target = resolve(dirname(from), spec.replace(/\.(js|ts)$/, ".ts"));
	if (!target.startsWith(src + sep) || !target.endsWith(".ts")) return spec;
	const rel = relative(dirname(outBase(from)), `${outBase(target)}.mjs`)
		.split(sep)
		.join("/");
	return rel.startsWith(".") ? rel : `./${rel}`;
};

/** A transformer that applies `rewrite` to every static and dynamic relative import of the file being emitted. */
const relink = (context) => (sourceFile) => {
	const f = context.factory;
	const literal = (node) => f.createStringLiteral(rewrite(sourceFile.fileName, node.text));
	const visit = (node) => {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier))
			return f.updateImportDeclaration(node, node.modifiers, node.importClause, literal(node.moduleSpecifier), node.attributes);
		if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
			return f.updateExportDeclaration(
				node,
				node.modifiers,
				node.isTypeOnly,
				node.exportClause,
				literal(node.moduleSpecifier),
				node.attributes
			);
		if (
			ts.isCallExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ImportKeyword &&
			node.arguments[0] &&
			ts.isStringLiteral(node.arguments[0])
		)
			return f.updateCallExpression(node, node.expression, node.typeArguments, [literal(node.arguments[0]), ...node.arguments.slice(1)]);
		return ts.visitEachChild(node, visit, context);
	};
	return ts.visitNode(sourceFile, visit);
};

/**
 * The declaration-side transformer: a relative `./x.ts` import in a .d.ts becomes `./x.js`, which TypeScript resolves
 * to the x.d.ts next to it for any consumer (a `.ts` specifier would need allowImportingTsExtensions on their side).
 */
const relinkTypes = (context) => (sourceFile) => {
	const f = context.factory;
	const fix = (text) => (text.startsWith(".") ? text.replace(/\.ts$/, ".js") : text);
	const visit = (node) => {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier))
			return f.updateImportDeclaration(
				node,
				node.modifiers,
				node.importClause,
				f.createStringLiteral(fix(node.moduleSpecifier.text)),
				node.attributes
			);
		if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
			return f.updateExportDeclaration(
				node,
				node.modifiers,
				node.isTypeOnly,
				node.exportClause,
				f.createStringLiteral(fix(node.moduleSpecifier.text)),
				node.attributes
			);
		if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal))
			return f.updateImportTypeNode(
				node,
				f.createLiteralTypeNode(f.createStringLiteral(fix(node.argument.literal.text))),
				node.attributes,
				node.qualifier,
				node.typeArguments,
				node.isTypeOf
			);
		return ts.visitEachChild(node, visit, context);
	};
	return ts.visitNode(sourceFile, visit);
};

/** Runs one tsc emit; only files under `outDir` are written (tsc would also copy ../package.json). */
const emit = (rootNames, options, transformers) => {
	const program = ts.createProgram({ rootNames, options: { ...options, noCheck: true, noEmit: false } });
	const result = program.emit(
		undefined,
		(file, text) => {
			if (!resolve(file).startsWith(resolve(options.outDir) + sep) || file.endsWith(".json")) return;
			mkdirSync(dirname(file), { recursive: true });
			ts.sys.writeFile(file, text);
		},
		undefined,
		undefined,
		transformers
	);
	const errors = result.diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error);
	if (errors.length) {
		console.error(
			ts.formatDiagnostics(errors, { getCanonicalFileName: (f) => f, getCurrentDirectory: () => root, getNewLine: () => "\n" })
		);
		process.exit(1);
	}
};

const config = ts.getParsedCommandLineOfConfigFile(
	join(root, "tsconfig.json"),
	{},
	{
		...ts.sys,
		onUnRecoverableConfigFileDiagnostic: (d) => {
			throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
		}
	}
);

for (const dir of [staging, ...Object.values(outputs)]) rmSync(dir, { recursive: true, force: true });

emit(
	config.fileNames,
	{ ...config.options, rootDir: src, outDir: staging, sourceMap: true, inlineSources: false, declaration: false },
	{ after: [relink] }
);

const staged = config.fileNames.map((file) => ({
	in: join(staging, `${relative(src, file).replace(/\.ts$/, "")}.js`),
	out: relative(root, outBase(file))
}));
await build({
	entryPoints: staged,
	outdir: root,
	outExtension: { ".js": ".mjs" },
	bundle: false,
	format: "esm",
	platform: "node",
	target: "node22",
	minify: true,
	keepNames: true,
	sourcemap: true,
	logLevel: "warning"
});
rmSync(staging, { recursive: true, force: true });

for (const file of readdirSync(src, { recursive: true })
	.map(String)
	.filter((f) => f.endsWith(".cjs"))) {
	mkdirSync(dirname(join(outputs.dist, file)), { recursive: true });
	copyFileSync(join(src, file), join(outputs.dist, file));
}

emit(
	[join(src, "core", "index.ts")],
	{
		...config.options,
		rootDir: src,
		outDir: outputs.types,
		declaration: true,
		emitDeclarationOnly: true,
		sourceMap: false,
		declarationMap: false
	},
	{ afterDeclarations: [relinkTypes] }
);
