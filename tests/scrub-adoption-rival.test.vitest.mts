/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-adoption-rival.test.vitest.mts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The broker's own adoption of a lost transfer never takes a recorded issue, or one that can't be told from another
 * (#410).
 */

import { describe, it, expect, afterAll } from "vitest";
import { scrubGithub, type ScrubGithub } from "../src/scrub/github.ts";
import type { ChainRecord } from "../src/scrub/types.ts";
import { T0, actionArgs, chain, cleanRestoreDirs, iso, restoreHarness, scrubFixture } from "./helpers/scrub-restore-harness.mts";

afterAll(() => cleanRestoreDirs());

const AT = iso(T0);
const OLD_ID = 11;
const OTHER_ID = 33;

type Moved = ChainRecord["movedOut"];
type Listed = { nodeId: string; number: number; from: Array<number | null> };
type Node = { nodeId: string; number: number; repoDatabaseId: number } | undefined;

const pending = (originalNumber: number, createdAt: string = AT) => ({ originalNumber, resolution: "in-holding" as const, createdAt });
const listed = (nodeId: string, ...from: Array<number | null>): Listed => ({
	nodeId,
	number: 1,
	from: from.length > 0 ? from : [OLD_ID]
});
/** A chain before any delete, so its issues are still moving out. */
const moving = (movedOut: Moved, over: Partial<ChainRecord> = {}): ChainRecord =>
	chain({
		phase: "moved-out",
		newId: null,
		create: { attempted: null, confirmed: null },
		delete: { attempted: null, confirmed: null },
		movedOut,
		...over
	});
const ended = (movedOut: Moved): ChainRecord =>
	moving(movedOut, { phase: "aborted", abortedAt: AT, nonce: "nonce-2", oldName: "example-org/other" });

const recorded = (originalNumber: number) => ({ originalNumber, resolution: "in-holding" as const, createdAt: AT });

/** The real search over a fake client: holding lists these issues, all of the record's second. */
const holds = (...issues: Listed[]) => {
	const nodes = issues.map((i) => ({
		id: i.nodeId,
		number: i.number,
		createdAt: AT,
		timelineItems: { nodes: i.from.map((id) => ({ fromRepository: id === null ? null : { databaseId: id } })) }
	}));
	const data = { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } };
	const client: any = { request: async () => ({ data: { data } }) };
	const gh = scrubGithub(() => client, "example-org/holding");
	return gh.findTransferredIssue as ScrubGithub["findTransferredIssue"];
};

describe("the adoption search", () => {
	it("leaves out the issues it is told are recorded", async () => {
		const search = holds(listed("node-77"), listed("node-88"));
		await expect(search(OLD_ID, AT, new Set(["node-88"]))).resolves.toEqual({ nodeId: "node-77", number: 1 });
	});

	it.each<[string, Listed[]]>([
		["beside one from the old repo", [listed("node-77"), listed("node-88", null)]],
		["alone", [listed("node-88", null)]]
	])("is ambiguous with an unrecorded issue of a hidden source %s", async (_name, issues) => {
		await expect(holds(...issues)(OLD_ID, AT)).rejects.toThrow(/ambiguous/);
	});
});

/** A transfer-out on a chain with pending records, over the real search. */
function adopting(
	movedOut: Moved,
	issues: Listed[],
	over: { retired?: Moved; oldId?: number; node?: (id: string) => Promise<Node>; action?: string } = {}
) {
	const chains = [moving(movedOut)];
	if (over.retired) chains.unshift({ ...ended(over.retired), ...(over.oldId === undefined ? {} : { oldId: over.oldId }) });
	const h = restoreHarness(scrubFixture(chains), {
		issueNodeById: over.node ?? (async () => undefined),
		findTransferredIssue: holds(...issues),
		// No delete yet: the repo at the name is the original, and it is private.
		identity: async () => ({ id: OLD_ID, fullName: "example-org/repo", private: true })
	});
	// The harness names no repo ids, and the adoption needs the holding repo's.
	Object.assign(h.service, { repoIds: () => ({ holdingId: 22 }) });
	const run = () => h.call(actionArgs({ action: over.action ?? "issue_transfer_out" }));
	const stored = () => h.readState().scrubs["scrub-1"]!.chains.find((c) => c.phase !== "aborted")!.movedOut;
	return { h, run, stored };
}

describe("the broker's own adoption", () => {
	it("doesn't take an issue its chain has recorded", async () => {
		const a = adopting({ "node-88": recorded(2), "pending:node-1": pending(1) }, [listed("node-88")]);
		await expect(a.run()).rejects.toThrow(/could not be adopted.*outcome is unknown/);
		expect(a.stored()).toMatchObject({ "node-88": { originalNumber: 2 }, "pending:node-1": { originalNumber: 1 } });
	});

	it("doesn't take an issue another chain has recorded", async () => {
		const a = adopting({ "pending:node-1": pending(1) }, [listed("node-88")], { retired: { "node-88": recorded(2) } });
		await expect(a.run()).rejects.toThrow(/could not be adopted.*outcome is unknown/);
	});

	it("takes the unrecorded one of two issues of one second", async () => {
		const a = adopting({ "node-88": recorded(2), "pending:node-1": pending(1) }, [listed("node-88"), listed("node-77")]);
		await a.run().catch(() => {});
		expect(a.stored()).toMatchObject({ "node-77": { originalNumber: 1 }, "node-88": { originalNumber: 2 } });
	});

	it("takes neither of two records that one issue would fit", async () => {
		const a = adopting({ "pending:node-1": pending(1), "pending:node-2": pending(2) }, [listed("node-77")]);
		await expect(a.run()).rejects.toThrow(/could not be adopted.*pending:node-2/);
		expect(Object.keys(a.stored())).toEqual(["pending:node-1", "pending:node-2"]);
	});

	it("halts `abort` too, and leaves the recorded issue's record as it was", async () => {
		const a = adopting({ "node-88": recorded(2), "pending:node-1": pending(1) }, [listed("node-88")], { action: "abort" });
		await expect(a.run()).rejects.toThrow(/could not be adopted.*outcome is unknown/);
		expect(a.stored()["node-88"]).toEqual(recorded(2));
		expect(a.stored()["pending:node-1"]).toEqual(pending(1));
	});

	it("counts a record of another repo's chain that the same issue would fit", async () => {
		const a = adopting({ "pending:node-1": pending(1) }, [listed("node-77")], {
			retired: { "pending:node-5": pending(2) },
			oldId: 99
		});
		await expect(a.run()).rejects.toThrow(/could not be adopted.*pending:node-5/);
	});

	it("says to transfer an issue that is in a third repo into the holding repo", async () => {
		const a = adopting({ "pending:node-1": pending(1) }, [], {
			node: async (id) => ({ nodeId: id, number: 1, repoDatabaseId: OTHER_ID })
		});
		await expect(a.run()).rejects.toThrow(/transfer that issue into the holding repo, then run the action again/);
	});

	it("takes it when the other record's issue never left the old repo", async () => {
		const a = adopting({ "pending:node-1": pending(1), "pending:node-2": pending(2) }, [listed("node-77")], {
			node: async (id) => (id === "node-2" ? { nodeId: id, number: 2, repoDatabaseId: OLD_ID } : undefined)
		});
		await a.run().catch(() => {});
		expect(a.stored()["node-77"]).toMatchObject({ originalNumber: 1 });
		expect(a.stored()["pending:node-2"]).toBeUndefined();
	});

	it("takes nothing when the other record's issue leaves the old repo during the search", async () => {
		let reads = 0;
		const a = adopting({ "pending:node-1": pending(1), "pending:node-2": pending(2) }, [listed("node-77")], {
			// The first read finds it in the old repo; by the next one it is gone from under that id.
			node: async (id) => (id === "node-2" && reads++ === 0 ? { nodeId: id, number: 2, repoDatabaseId: OLD_ID } : undefined)
		});
		await expect(a.run()).rejects.toThrow(/could not be adopted.*would fit pending:node-2 as well/);
		expect(Object.keys(a.stored())).toEqual(["pending:node-1", "pending:node-2"]);
	});

	it("saves nothing when the issue was recorded while it was being looked for", async () => {
		const a = adopting({ "pending:node-1": pending(1) }, [listed("node-77")]);
		const search = a.h.github.findTransferredIssue;
		a.h.github.findTransferredIssue = async (...args) => {
			const state = a.h.readState();
			state.scrubs["scrub-1"]!.chains.unshift(ended({ "node-77": recorded(2) }));
			a.h.store.write(state);
			return search(...args);
		};
		await expect(a.run()).rejects.toThrow(/node-77 was recorded/);
		expect(a.stored()["pending:node-1"]).toBeDefined();
	});

	it("saves nothing when the record was settled while its issue was looked for", async () => {
		const a = adopting({ "pending:node-1": pending(1) }, [listed("node-77")]);
		const search = a.h.github.findTransferredIssue;
		a.h.github.findTransferredIssue = async (...args) => {
			const state = a.h.readState();
			delete state.scrubs["scrub-1"]!.chains[0]!.movedOut["pending:node-1"];
			a.h.store.write(state);
			return search(...args);
		};
		await expect(a.run()).rejects.toThrow(/settled while the adoption ran/);
		expect(a.stored()).toEqual({});
	});
});
