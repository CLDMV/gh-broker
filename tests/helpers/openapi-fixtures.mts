/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/openapi-fixtures.mts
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
 * REST fixtures from GitHub's OWN OpenAPI description (the round-3 review, A3): a
 * response fixture is synthesized from each field's documented `example` in the spec —
 * so the shapes are GitHub's, and a test may CHANGE values but never invent, add or
 * rename fields the schema does not carry.
 */

import oapi from "@octokit/openapi";

type Schema = Record<string, unknown>;

const spec = (oapi.schemas as Record<string, Schema>)["api.github.com.deref"];

/** Resolve a $ref into the spec's components. */
const deref = (schema: unknown, depth = 0): unknown => {
	if (depth > 12 || typeof schema !== "object" || schema === null) return schema;
	const ref = (schema as { $ref?: unknown }).$ref;
	if (typeof ref !== "string") return schema;
	const name = ref.split("/").pop()!;
	return deref((spec.components as { schemas?: Record<string, Schema> }).schemas?.[name], depth + 1);
};

/** The branches of an anyOf/oneOf/allOf combinator, in spec order. */
const branchesOf = (schema: Schema): unknown[] => {
	for (const key of ["anyOf", "oneOf", "allOf"]) {
		const branches = schema[key];
		if (Array.isArray(branches) && branches.length > 0) return branches;
	}
	return [];
};

/** Build one value from a schema node, preferring the node's documented example. */
const fromSchema = (node: unknown, depth = 0): unknown => {
	const schema = deref(node, depth) as Schema;
	if (typeof schema !== "object" || schema === null) return null;
	if (schema.example !== undefined) return schema.example;
	const branches = branchesOf(schema);
	if (branches.length > 0) {
		// allOf branches MERGE (every branch's fields apply); anyOf/oneOf branches are
		// alternatives — an array synthesizes ONE ITEM PER BRANCH (bounded), so a unioned
		// items schema (the environment's protection_rules) yields each documented rule.
		if (schema.allOf !== undefined) {
			const out: Record<string, unknown> = {};
			for (const branch of branches) Object.assign(out, fromSchema(branch, depth + 1) as Record<string, unknown>);
			return out;
		}
		return fromSchema(branches[0], depth + 1);
	}
	if (schema.enum !== undefined && Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
	switch (schema.type) {
		case "object": {
			const properties = (schema.properties ?? {}) as Record<string, unknown>;
			const out: Record<string, unknown> = {};
			for (const [name, property] of Object.entries(properties)) out[name] = fromSchema(property, depth + 1);
			return out;
		}
		case "array": {
			const items = (schema.items as Schema | undefined) ?? {};
			const itemBranches = branchesOf(deref(items, depth) as Schema);
			// A unioned items schema yields one synthesized item per branch (up to three),
			// so the fixture shows every documented shape; a plain items schema yields one.
			const shapes = itemBranches.length > 0 ? itemBranches.slice(0, 3) : [items];
			return shapes.map((shape) => fromSchema(shape, depth + 1));
		}
		case "integer":
		case "number":
			return 0;
		case "boolean":
			return false;
		default:
			return "";
	}
};

/**
 * The documented response fixture for one operation: every field and value comes from
 * the spec's own examples (or its schema's defaults where the docs give none).
 */
type Operation = { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> };

export function responseFixture(
	path: string,
	method: "get" | "post" | "put" | "patch" | "delete",
	status: string = "200"
): Record<string, unknown> {
	const paths = spec.paths as Record<string, Record<string, Operation>> | undefined;
	const operation = paths?.[path];
	if (!operation) throw new Error(`no such operation in the OpenAPI spec: ${method} ${path}`);
	const response = operation[method]?.responses?.[status];
	if (!response?.content?.["application/json"]?.schema) throw new Error(`no ${status} JSON schema for ${method} ${path}`);
	return fromSchema(response.content["application/json"].schema) as Record<string, unknown>;
}
