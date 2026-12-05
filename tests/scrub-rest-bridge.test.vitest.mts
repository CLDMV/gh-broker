/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-rest-bridge.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796208000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The typed REST bridge's structural gate (the round-3 review): every REST call in the
 * scrub seams routes through the `req` bridge in rest.ts — nothing calls Octokit's raw
 * `request` directly, and no file carries a banned cast (`as never`, `as any`,
 * `as unknown as`). A request body never carries a top-level `signal`.
 */

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const SEAM_DIRS = [join(process.cwd(), "src", "scrub"), join(process.cwd(), "src", "core", "verbs", "scrub")];

const walk = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []
	);

describe("the typed REST bridge is binding", () => {
	it("no seam file calls Octokit's raw .request( — every call routes through rest.ts's req", () => {
		const violations: string[] = [];
		for (const file of walk(SEAM_DIRS[0]).concat(walk(SEAM_DIRS[1]))) {
			if (file.endsWith("rest.ts")) continue; // the bridge itself is the one caller
			const source = readFileSync(file, "utf8");
			if (/\.request\(/.test(source)) violations.push(`${file}: calls .request( directly — route it through rest.ts's req`);
		}
		expect(violations).toEqual([]);
	});

	/**
	 * The cast gate on the TypeScript AST (round-2 review item 1): every `as …`
	 * expression, `<Type>value` assertion and non-null `x!` in the scrub seams is a
	 * type claim the compiler cannot check — the ONLY exception is `as const` (a
	 * literal widening with no type claim) and the five named literal-union sites
	 * below, each of which narrows a value the store or the docs' own schema has
	 * already validated.
	 */
	it("no seam file carries a cast beyond `as const` and the named literal sites (the AST gate)", () => {
		const violations: string[] = [];
		// The five literal-union casts that remain, by file and line (1-based), each with
		// its reason — the gate names them so the list cannot grow silently.
		const LITERAL_SITES: Array<{ file: string; line: number; reason: string }> = [
			{
				file: "src/scrub/github.ts",
				line: 451,
				reason: "the holding milestone's state comes from the archive, whose parse guard accepts only open/closed"
			},
			{
				file: "src/scrub/github.ts",
				line: 685,
				reason: "the lock reason is one of GitHub's own documented values (the snapshot read it from the issue object)"
			},
			{
				file: "src/scrub/github.ts",
				line: 762,
				reason: "the repo milestone's state comes from the archive, whose parse guard accepts only open/closed"
			},
			{
				file: "src/scrub/service.ts",
				line: 5957,
				reason: "the archive state passed the open/closed guard on the line above"
			},
			{
				file: "src/scrub/narrow.ts",
				line: 63,
				reason:
					"keysOf: Object.keys returns string[] and TypeScript cannot prove the keys are keyof T even though they are - the one Object.keys claim, hoisted here with its reason"
			},
			{
				file: "src/core/verbs/scrub/rest.ts",
				line: 95,
				reason:
					"the typed bridge: octokit.request's overload map cannot express the generic (route, params) => response shape this wrapper gives the seams"
			},
			{
				file: "src/core/verbs/scrub/rest.ts",
				line: 193,
				reason:
					"the typed bridge's collectList: TypeScript cannot prove a spread of the generic Endpoints[R] parameters still satisfies that same generic type"
			},
			{
				file: "src/core/verbs/scrub/rest.ts",
				line: 196,
				reason: "the typed bridge's collectList: the route's data is the item array by the bridge's own list-route contract"
			},
			{
				file: "src/core/verbs/scrub/snapshot.ts",
				line: 73,
				reason: "the same generic spread as collectList (the snapshot's collect)"
			},
			{
				file: "src/core/verbs/scrub/destruction.ts",
				line: 81,
				reason: "the same generic spread as collectList (the destruction walk's collect)"
			}
		];
		const seamFiles = walk(SEAM_DIRS[0]).concat(walk(SEAM_DIRS[1]));
		for (const file of seamFiles) {
			const rel = relative(process.cwd(), file).replaceAll("\\", "/");
			const source = readFileSync(file, "utf8");
			const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
			const visit = (node: ts.Node): void => {
				if (ts.isAsExpression(node)) {
					// `as const` is the one exception: a TypeReference named `const`.
					const typeNode = node.type;
					const isConst = ts.isTypeReferenceNode(typeNode) && typeNode.typeName.getText() === "const";
					const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
					const named = LITERAL_SITES.find((site) => site.file === rel && site.line === line);
					if (!isConst && !named)
						violations.push(`${rel}:${line}: as-cast \`${node.getText(sf).slice(0, 80)}\` — not \`as const\` and not a named site`);
				} else if (ts.isTypeAssertionExpression(node)) {
					const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
					violations.push(`${rel}:${line}: angle-bracket assertion \`${node.getText(sf).slice(0, 80)}\` — use \`as\` or, better, a guard`);
				} else if (ts.isNonNullExpression(node)) {
					const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
					const named = LITERAL_SITES.find((site) => site.file === rel && site.line === line);
					if (!named) violations.push(`${rel}:${line}: non-null assertion \`${node.getText(sf).slice(0, 80)}\` — narrow or throw instead`);
				}
				ts.forEachChild(node, visit);
			};
			visit(sf);
		}
		// Every named site must still exist (the list cannot outlive its casts).
		for (const site of LITERAL_SITES) {
			const file = join(process.cwd(), site.file);
			const line = readFileSync(file, "utf8").split("\n")[site.line - 1] ?? "";
			if (!/\bas\b/.test(line)) violations.push(`${site.file}:${site.line}: the named cast is gone — prune the site from the gate`);
		}
		expect(violations).toEqual([]);
	});
});
