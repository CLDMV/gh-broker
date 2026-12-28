/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-approval-reads.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** What a call that uses an approval reads, and what a refusal thrown inside a read does. Nothing here uses the new functions, so the rows hold without them too. */

import { afterAll, describe, expect, it, vi } from "vitest";
import { ScrubRefusal } from "../src/scrub/service.ts";
import { cleanHarnessDirs, chainFixture, harness, READ_SET } from "./scrub-batch-harness.mjs";
import { writeScrubFile } from "../src/cli/scrub.ts";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
type Kind = "open" | "delete" | "npm_ack" | "batch";
const calls = (mock: unknown) => (mock as ReturnType<typeof vi.fn>).mock.calls.length;
const READS = ["identity", "destructionSet", "npmProvenance", "allIssues", "holdingIssues", "maxIssueNumber", "ownerRepoList"] as const;

async function reserved(kind: Kind) {
	const h = harness({ chains: kind === "open" ? [] : [chainFixture()] });
	if (kind === "npm_ack") vi.mocked(h.github.npmProvenance).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
	const args: Record<Kind, Record<string, unknown>> = {
		open: { owner: "example-org", repo: "repo", scrubId: "scrub-1", budgets: { transfersOut: 10 } },
		delete: { owner: "example-org", repo: "repo" },
		npm_ack: { owner: "example-org", repo: "repo", packages: ["@example/pkg"] },
		batch: { step: "delete", scrubId: "scrub-1", items: [{ owner: "example-org", repo: "repo" }] }
	};
	if (kind === "open") {
		// No lock held yet, so the open reads the holding repo too.
		const state = h.readState();
		writeScrubFile(h.statePath, { ...state, scrubs: { "scrub-1": { ...state.scrubs["scrub-1"]!, holdingLock: null } } }, OWNER);
		// A private repo: the approval covers keeping it so, and the session's opening looks once more.
		vi.mocked(h.github.identity).mockResolvedValue({ id: 11, fullName: "example-org/repo", private: true } as never);
	}
	await h.call({ action: "reserve", kind, ...ARGS, ...args[kind] });
	const action = { open: "session_open", delete: "repo_delete", npm_ack: "npm_ack", batch: "batch_approve" }[kind];
	for (const name of READS) vi.mocked(h.github[name]).mockClear();
	const consume = () => h.call({ action, reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
	const counted = () => Object.fromEntries(READS.map((name) => [name, calls(h.github[name])]).filter(([, n]) => n !== 0));
	return { h, consume, counted };
}

describe("an approval's reads", () => {
	it.each<[Kind, Partial<Record<(typeof READS)[number], number>>]>([
		["open", { identity: 2, destructionSet: 1, holdingIssues: 1, maxIssueNumber: 1 }],
		["npm_ack", { identity: 1, destructionSet: 1, npmProvenance: 1 }],
		["batch", { identity: 1, destructionSet: 1, npmProvenance: 1 }],
		["delete", { identity: 3, destructionSet: 1, npmProvenance: 1, allIssues: 2, holdingIssues: 1, maxIssueNumber: 1, ownerRepoList: 2 }]
	])("%s makes this many reads", async (kind, expected) => {
		const { consume, counted } = await reserved(kind);
		await consume();
		expect(counted()).toEqual(expected);
	});

	it("a delete draw makes this many reads", async () => {
		const { h, consume } = await reserved("batch");
		await consume();
		for (const name of READS) vi.mocked(h.github[name]).mockClear();
		const grantId = h.readState().grants[0]!.grantId;
		await h.call({ action: "batch_draw", grantId, owner: "example-org", repo: "repo", ...ARGS });
		expect(Object.fromEntries(READS.map((name) => [name, calls(h.github[name])]))).toEqual({
			identity: 3,
			destructionSet: 1,
			npmProvenance: 1,
			allIssues: 2,
			holdingIssues: 2,
			maxIssueNumber: 1,
			ownerRepoList: 4
		});
	});

	it.each<[Kind, string]>([
		["open", "the destruction set could not be re-read (no)"],
		["npm_ack", "the npm provenance could not be read (no)"],
		["batch", "the destruction set could not be read (no)"]
	])("%s: a refusal thrown inside a read is wrapped and keeps the approval", async (kind, words) => {
		const { h, consume } = await reserved(kind);
		const refusal = new ScrubRefusal("no", { scrub: { action: "reserve" } });
		vi.mocked(kind === "npm_ack" ? h.github.npmProvenance : h.github.destructionSet).mockRejectedValue(refusal);
		await expect(consume()).rejects.toThrow(words);
		expect(h.readState().reservation).not.toBeNull();
	});
});

describe("an ack on its own", () => {
	it("is recorded when only the stops couldn't be read", async () => {
		const { h, consume } = await reserved("npm_ack");
		vi.mocked(h.github.destructionSet).mockResolvedValue(READ_SET({ stops: undefined, gap: "no object format" }) as never);
		await consume();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.npmAck).not.toBeNull();
	});
});

describe("an open", () => {
	it("saves the chain with its session, snapshot and phase", async () => {
		const { h, consume } = await reserved("open");
		await consume();
		const chain = h.readState().scrubs["scrub-1"]!.chains[0]!;
		expect(chain.phase).toBe("snapshotted");
		expect(chain.sessions).toHaveLength(1);
		expect(chain.snapshot).not.toBeNull();
	});
});
