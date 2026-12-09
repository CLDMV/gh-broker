/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-graphql-schema.test.vitest.mts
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
 * Every GraphQL query the scrub seams send is validated against GitHub's published
 * schema (the slice-5 review's structural fix): a field the schema does not know fails
 * the gate, so a renamed upstream field can never sail past mocks that agree with the
 * code. The queries are extracted from the seam sources as written — the documents the
 * code actually ships.
 */

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { validate } from "@octokit/graphql-schema";

const SEAM_DIRS = [join(process.cwd(), "src", "scrub"), join(process.cwd(), "src", "core", "verbs", "scrub")];

/** Recursively collect every .ts file under a directory. */
const walk = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []
	);

/** Extract every GraphQL document from the TEMPLATE LITERALS of a source file: any
 * literal CONTAINING `query`/`mutation`/`fragment` as a keyword is a document (a nested
 * fragment on a query, or a document built by hand), not only ones that START with the
 * keyword. Subdirectories are scanned recursively. */
const graphqlDocuments = (source: string): string[] => {
	const documents: string[] = [];
	for (const m of source.matchAll(/`([^`]*)`/g)) {
		const literal = m[1]!.trim();
		if (/\b(query|mutation|fragment)\b/.test(literal) && /\{/.test(literal)) documents.push(literal);
	}
	return documents;
};

describe("the scrub seams' GraphQL documents", () => {
	it("every query and mutation validates against GitHub's published schema", () => {
		const files: string[] = walk(SEAM_DIRS[0]).concat(walk(SEAM_DIRS[1]));
		expect(files.length).toBeGreaterThan(0); // the seams were actually scanned
		const checked: Array<{ file: string; index: number; errors: string[] }> = [];
		let total = 0;
		for (const file of files) {
			const source = readFileSync(file, "utf8");
			for (const [index, document] of graphqlDocuments(source).entries()) {
				total++;
				const errors = validate(document);
				if (errors.length > 0) checked.push({ file, index, errors: errors.map((e) => e.message) });
			}
		}
		expect(total).toBeGreaterThan(0); // documents were found and validated
		expect(checked).toEqual([]); // every one of them is schema-valid
	});

	it("a document with an unknown field is rejected by the validator (the gate works)", () => {
		// The negative control: the same validation would have caught a renamed field.
		expect(validate("query($id:ID!){node(id:$id){noSuchField}}").length).toBeGreaterThan(0);
	});
});
