/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-rest-bridge.test.vitest.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:39-08:00 (1796802579)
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
	 * literal widening with no type claim) and the named cast sites below, each of
	 * which narrows a value TypeScript cannot prove on its own, named by the cast's
	 * own text so a second cast on the same line cannot hide.
	 */
	it("no seam file carries a cast beyond `as const` and the named cast sites (the AST gate)", () => {
		const violations: string[] = [];
		// The named cast sites, by file and by the CAST EXPRESSION'S OWN TEXT (round-3
		// item 6: by text, never by line — a second cast on an allowed line fails). Each
		// exists because TypeScript cannot prove a claim the code makes; the gate names
		// them so the list cannot grow silently, and a site whose cast is gone is pruned.
		const NAMED_SITES: Array<{
			file: string;
			text: string;
			reason: string;
			/** The expected count of casts in this file matching a site (round-5 L1: hard-coded, so a second identical cast in the same file cannot hide behind the derived total). */ count: number;
		}> = [
			{
				file: "src/scrub/narrow.ts",
				text: "Object.keys(value) as Array<keyof T>",
				count: 1,
				reason:
					"keysOf: Object.keys returns string[] and TypeScript cannot prove the keys are keyof T even though they are - the one Object.keys claim, hoisted here with its reason"
			},
			{
				file: "src/core/verbs/scrub/rest.ts",
				text: 'octokit.request as <R2 extends keyof Endpoints>( route: R2, params: Endpoints[R2]["parameters"] & SignalOption ) => Promise<Endpoints[R2]["response"]>',
				count: 1,
				reason:
					"the typed bridge: octokit.request's overload map cannot express the generic (route, params) => response shape this wrapper gives the seams"
			},
			{
				file: "src/core/verbs/scrub/rest.ts",
				text: '{ ...params, per_page: 100 as const, page, ...withSignal(signal) } as Endpoints[R]["parameters"] & SignalOption',
				count: 1,
				reason:
					"the typed bridge's collectList: TypeScript cannot prove a spread of the generic Endpoints[R] parameters still satisfies that same generic type"
			},
			{
				file: "src/core/verbs/scrub/rest.ts",
				text: "res.data as Item[]",
				count: 1,
				reason: "the typed bridge's collectList: the route's data is the item array by the bridge's own list-route contract"
			},
			{
				file: "src/core/verbs/scrub/snapshot.ts",
				text: '{ ...params, per_page: PAGE, page, ...withSignal(opts) } as Endpoints[R]["parameters"] & SignalOption',
				count: 1,
				reason: "the snapshot's collect: the same generic spread as collectList"
			},
			{
				file: "src/core/verbs/scrub/destruction.ts",
				text: '{ ...params, per_page: PAGE, page } as Endpoints[R]["parameters"] & SignalOption',
				count: 1,
				reason: "the destruction walk's collect: the same generic spread as collectList"
			}
		];
		// The cast's EXACT text, whitespace-normalized (round-4 L1): a prefix would exempt a
		// longer cast that only begins with the named one, and the normalization identifies
		// the multi-line sites by their single-line form without pinning the file's formatting.
		const flat = (s: string): string => s.replaceAll(/\s+/g, " ");
		const seamFiles = walk(SEAM_DIRS[0]).concat(walk(SEAM_DIRS[1]));
		for (const file of seamFiles) {
			const rel = relative(process.cwd(), file).replaceAll("\\", "/");
			const source = readFileSync(file, "utf8");
			const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
			// The file's own cast expressions, by text: the named-site check below matches
			// against these, so a site whose cast is gone is visible to the AST.
			const casts: string[] = [];
			const visit = (node: ts.Node): void => {
				if (ts.isAsExpression(node)) {
					// `as const` is the one exception: a TypeReference named `const`.
					const typeNode = node.type;
					const isConst = ts.isTypeReferenceNode(typeNode) && typeNode.typeName.getText() === "const";
					const text = node.getText(sf);
					if (!isConst) casts.push(text);
					const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
					const named = !isConst && NAMED_SITES.find((site) => site.file === rel && flat(text) === flat(site.text));
					if (!isConst && !named)
						violations.push(`${rel}:${line}: as-cast \`${text.slice(0, 80)}\` — not \`as const\` and not a named site`);
				} else if (ts.isTypeAssertionExpression(node)) {
					const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
					violations.push(`${rel}:${line}: angle-bracket assertion \`${node.getText(sf).slice(0, 80)}\` — use \`as\` or, better, a guard`);
				} else if (ts.isNonNullExpression(node)) {
					const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
					const text = node.getText(sf);
					casts.push(text);
					const named = NAMED_SITES.find((site) => site.file === rel && flat(text) === flat(site.text));
					if (!named) violations.push(`${rel}:${line}: non-null assertion \`${text.slice(0, 80)}\` — narrow or throw instead`);
				}
				ts.forEachChild(node, visit);
			};
			visit(sf);
			// Every named site must still exist (the list cannot outlive its casts): the
			// file's own AST must carry a cast with the site's EXACT text, and the expected
			// count per file keeps the list from drifting silently.
			// Round-5 L1: the expected count per site is HARD-CODED on the site, and the
			// file's total of matching casts must equal the sum — a second identical cast in
			// the same file pushes the total above it and fails the gate, and a removed one
			// pulls it below.
			const perFile = new Map<string, number>();
			for (const site of NAMED_SITES.filter((s) => s.file === rel)) perFile.set(site.file, (perFile.get(site.file) ?? 0) + site.count);
			for (const site of NAMED_SITES.filter((s) => s.file === rel)) {
				const present = casts.filter((text) => flat(text) === flat(site.text)).length;
				if (present !== site.count)
					violations.push(
						`${site.file}: the site ${site.text.slice(0, 50)} appears ${present} time(s), expected ${site.count} — ${
							present > site.count ? "name the new cast as its own site" : "prune the site from the gate"
						}`
					);
			}
			for (const [file, expected] of perFile) {
				const total = casts.filter((text) => NAMED_SITES.some((s) => s.file === file && flat(text) === flat(s.text))).length;
				if (total !== expected)
					violations.push(`${file}: ${total} named-site cast(s) present, expected ${expected} — reconcile the sites' counts`);
			}
		}
		expect(violations).toEqual([]);
	});
});
