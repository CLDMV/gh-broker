/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-issue-nodes.test.vitest.mts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The read of many issues by their ids: an issue is absent only when GitHub says so of it. */

import { describe, it, expect } from "vitest";
import { scrubGithub } from "../src/scrub/github.ts";

/** The real read over a fake client that answers this. */
const read = (answer: Record<string, unknown>) => {
	const client: any = { request: async () => ({ data: answer }) };
	return scrubGithub(() => client, "example-org/holding").issueNodesById(["node-1", "node-2"]);
};
const node = (id: string, number: number) => ({ id, number, repository: { databaseId: 2 } });
const notFound = (at: number) => ({ type: "NOT_FOUND", path: ["nodes", at], message: "Could not resolve to a node" });
const UNSETTLED = "the read of the issues by their ids gave an unsettled outcome (outcome unknown)";

describe("the issues by their ids", () => {
	it("gives each issue's place, in the order asked", async () => {
		await expect(read({ data: { nodes: [node("node-1", 1), node("node-2", 2)] } })).resolves.toEqual([
			{ nodeId: "node-1", number: 1, repoDatabaseId: 2 },
			{ nodeId: "node-2", number: 2, repoDatabaseId: 2 }
		]);
	});

	it("a node GitHub says is not found is absent", async () => {
		await expect(read({ data: { nodes: [node("node-1", 1), null] }, errors: [notFound(1)] })).resolves.toEqual([
			{ nodeId: "node-1", number: 1, repoDatabaseId: 2 },
			undefined
		]);
	});

	it("another error settles nothing", async () => {
		await expect(read({ data: { nodes: [node("node-1", 1), null] }, errors: [{ type: "FORBIDDEN", path: ["nodes", 1] }] })).rejects.toThrow(
			UNSETTLED
		);
	});

	it("a short answer settles nothing", async () => {
		await expect(read({ data: { nodes: [node("node-1", 1)] } })).rejects.toThrow(UNSETTLED);
	});

	it("a node that is no issue is not taken for one", async () => {
		await expect(read({ data: { nodes: [node("node-1", 1), {}] } })).rejects.toThrow(/node/);
	});
});
