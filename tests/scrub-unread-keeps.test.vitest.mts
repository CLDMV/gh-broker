/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-unread-keeps.test.vitest.mts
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

/**
 * A read that fails or comes back incomplete before a code counts refuses, and the approval or the batch item stays.
 * A change that was seen voids or drops as before.
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { scrubGithub, SearchCantTell } from "../src/scrub/github.ts";
import { countLiveSessions } from "../src/scrub/reservations.ts";
import { chainFixture, cleanHarnessDirs, harness, iso, READ_SET, T0 } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const STILL_PENDING = "The reservation is still pending and nothing was spent; give the code again.";
const NOT_DRAWN = "Nothing was drawn; the item stays ready, so draw it again.";
type H = ReturnType<typeof harness>;
type Call = "session_open" | "repo_delete" | "npm_ack" | "batch_approve";

const down = () => Object.assign(new Error("boom"), { status: 502 });
const UNKNOWN_FIELD = READ_SET({ forks: null, unread: { forks: "hit the walk cap" } });
const GROWN = READ_SET({ releases: 3 });

async function reserved(call: Call, chain: Record<string, unknown> = {}, before?: (h: H) => void) {
	const open = call === "session_open";
	const h = harness({ chains: open ? [] : [chainFixture(chain)] });
	before?.(h);
	if (call === "npm_ack") vi.mocked(h.github.npmProvenance).mockResolvedValue({ provenance: true, packages: ["@example/pkg"] });
	const args: Record<string, unknown> =
		call === "batch_approve"
			? { kind: "batch", step: "delete", scrubId: "scrub-1", items: [{ owner: "example-org", repo: "repo" }] }
			: {
					owner: "example-org",
					repo: "repo",
					...(open
						? { kind: "open", scrubId: "scrub-1", budgets: { transfersOut: 10 } }
						: { kind: call === "repo_delete" ? "delete" : "npm_ack", ...(call === "npm_ack" ? { packages: ["@example/pkg"] } : {}) })
				};
	await h.call({ action: "reserve", ...args, ...ARGS });
	const id = h.readState().reservation!.id;
	const consume = () => h.call({ action: call, reservationId: id, otp: "123456", ...ARGS });
	return { h, id, consume };
}

/** A second repo, `clean`, beside the harness's own. */
const both = (h: H) => {
	const ids: Record<string, number> = { "example-org/repo": 11, "example-org/clean": 12 };
	vi.mocked(h.github.identity).mockImplementation(async (name: string) =>
		ids[name] === undefined ? (undefined as never) : ({ id: ids[name], fullName: name } as never)
	);
};
const CLEAN = { oldId: 12, oldName: "example-org/clean", nonce: "nonce-2" };
const ITEMS = [
	{ owner: "example-org", repo: "repo" },
	{ owner: "example-org", repo: "clean" }
];

/** A reserved delete batch whose second item has one open pull request, listed in its snapshot. */
async function twoItems() {
	const snapshot = { ...(chainFixture().snapshot as object), pulls: { "9": "open" } };
	const h = harness({ chains: [chainFixture(), chainFixture({ ...CLEAN, snapshot, movedOut: {} })] });
	both(h);
	vi.mocked(h.github.destructionSet).mockImplementation(
		async (name: string) => READ_SET({ pullRequests: name === "example-org/clean" ? 1 : 0 }) as never
	);
	Object.assign(h.github, { pullStates: vi.fn(async () => ({ "9": "open" })) });
	const items = [ITEMS[0], { ...ITEMS[1], pulls: { saved: 1 } }];
	await h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items, ...ARGS });
	const id = h.readState().reservation!.id;
	const consume = () => h.call({ action: "batch_approve", reservationId: id, otp: "123456", ...ARGS });
	return { h, id, consume };
}

/** Refused with `words`, no code checked and the reservation as it was. */
async function kept(h: H, id: string, consume: () => Promise<unknown>, words: string) {
	await expect(consume()).rejects.toThrow(words);
	expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
	expect(h.readState().reservation).toMatchObject({ id });
	expect(h.readState().reservation!.spentAt).toBeUndefined();
}

const AT = "2026-11-01T10:00:00Z";
const issue = (id: string, from: number[]) => ({
	id,
	number: 1,
	createdAt: AT,
	timelineItems: { nodes: from.map((databaseId) => ({ fromRepository: { databaseId } })) }
});
/** A client that answers the issue listing of the repo `databaseId`; with `hasNextPage` it never ends. */
const listing = (databaseId: number, nodes: unknown[], hasNextPage: boolean) => {
	const data = { data: { repository: { databaseId, issues: { pageInfo: { hasNextPage, endCursor: hasNextPage ? "c" : null }, nodes } } } };
	return { request: vi.fn(async () => ({ data })) } as never;
};

const identityFails = (h: H) => vi.mocked(h.github.identity).mockRejectedValueOnce(down());
const setFails = (h: H) => vi.mocked(h.github.destructionSet).mockRejectedValueOnce(down());
const npmFails = (h: H) => vi.mocked(h.github.npmProvenance).mockRejectedValueOnce(down());
const listFails = (h: H) => vi.mocked(h.github.ownerRepoList).mockRejectedValue(down());

describe("a failed read before the code", () => {
	it.each<[Call, string, (h: H) => void]>([
		["session_open", "identity", identityFails],
		["session_open", "destruction set", setFails],
		["session_open", "highest number", (h) => vi.mocked(h.github.maxIssueNumber).mockRejectedValueOnce(down())],
		["npm_ack", "identity", identityFails],
		["npm_ack", "destruction set", setFails],
		["npm_ack", "npm provenance", npmFails],
		["batch_approve", "identity", identityFails],
		["batch_approve", "destruction set", setFails],
		["batch_approve", "npm provenance", npmFails]
	])("%s keeps the reservation when the %s can't be read, and the same call then goes through", async (call, _what, fail) => {
		const { h, id, consume } = await reserved(call);
		fail(h);
		await kept(h, id, consume, STILL_PENDING);
		expect(h.readState().cooldownUntilMs).toBe(0);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.github.writeHoldingMarker).not.toHaveBeenCalled();
		await consume();
		expect(h.gate.authorizeOnce).toHaveBeenCalledTimes(1);
	});

	it.each<Call>(["session_open", "npm_ack", "repo_delete", "batch_approve"])("%s keeps it over an unknown field", async (call) => {
		const { h, id, consume } = await reserved(call);
		vi.mocked(h.github.destructionSet).mockResolvedValue(UNKNOWN_FIELD as never);
		await kept(h, id, consume, "forks is unknown, so the set cannot be compared");
	});

	it.each<Call>(["session_open", "npm_ack", "repo_delete", "batch_approve"])(
		"%s voids when something grew beside an unknown field",
		async (call) => {
			const { h, consume } = await reserved(call);
			vi.mocked(h.github.destructionSet).mockResolvedValue({ ...UNKNOWN_FIELD, releases: 3 } as never);
			await expect(consume()).rejects.toThrow(/destruction set (grew|has grown)/);
			expect(h.readState().reservation).toBeNull();
		}
	);

	it.each<Call>(["session_open", "repo_delete", "batch_approve"])("%s voids when something grew beside unreadable stops", async (call) => {
		const { h, consume } = await reserved(call);
		vi.mocked(h.github.destructionSet).mockResolvedValue(READ_SET({ releases: 3, stops: undefined, gap: "THE-GAP" }) as never);
		await expect(consume()).rejects.toThrow(/destruction set (grew|has grown)/);
		expect(h.readState().reservation).toBeNull();
	});

	it.each<"holdingIssues" | "holdingMarker">(["holdingIssues", "holdingMarker"])(
		"session_open without the holding lock keeps the reservation over a failed %s read",
		async (read) => {
			const { h, id, consume } = await reserved("session_open", {}, (made) => {
				const state = made.readState();
				state.scrubs["scrub-1"]!.holdingLock = null;
				made.store.write(state);
			});
			vi.mocked(h.github[read]).mockRejectedValueOnce(down());
			await kept(h, id, consume, STILL_PENDING);
			await consume();
			expect(h.gate.authorizeOnce).toHaveBeenCalledTimes(1);
		}
	);

	it.each(["npm provenance", "list of pull requests"])("batch_approve keeps it when the second item's %s can't be read", async (what) => {
		const { h, id, consume } = await twoItems();
		if (what === "npm provenance")
			vi.mocked(h.github.npmProvenance).mockResolvedValueOnce({ provenance: false, packages: [] }).mockRejectedValueOnce(down());
		else Object.assign(h.github, { pullStates: vi.fn().mockRejectedValueOnce(down()).mockResolvedValue({ "9": "open" }) });
		await kept(h, id, consume, `item 2 (example-org/clean): the ${what} could not be read`);
		await consume();
		expect(h.gate.authorizeOnce).toHaveBeenCalledTimes(1);
	});

	// The check runs again after the code, where "nothing was spent" would be untrue.
	it("voids over a field that turns unknown once the code is used", async () => {
		const { h, consume } = await reserved("session_open");
		const set = READ_SET();
		vi.mocked(h.github.destructionSet).mockResolvedValue(set as never);
		h.gate.authorizeOnce.mockImplementation(() => {
			Object.assign(set, UNKNOWN_FIELD);
			return { otp: "single-use" as const };
		});
		const said = await consume().then(
			() => "",
			(err: Error) => err.message
		);
		expect(said).toContain("forks is unknown");
		expect(said).not.toContain("nothing was spent");
		expect(h.readState().reservation).toBeNull();
	});

	it("voids when the crash check can't read the owner's list, and a new reserve confirms the delete", async () => {
		const { h, consume } = await reserved("repo_delete");
		const state = h.readState();
		state.scrubs["scrub-1"]!.chains[0]!.delete.attempted = iso(T0);
		h.store.write(state);
		// There at the first look, gone at the crash check's.
		vi.mocked(h.github.identity)
			.mockResolvedValueOnce({ id: 11, fullName: "example-org/repo" } as never)
			.mockResolvedValue(undefined);
		listFails(h);
		await expect(consume()).rejects.toThrow("check the original wasn't transferred");
		expect(h.readState().reservation).toBeNull();
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.delete.confirmed).toBeNull();
		vi.mocked(h.github.ownerRepoList).mockResolvedValue([]);
		h.clock.t += 600_000;
		await expect(h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			"the crash recovery confirmed it"
		);
		expect(h.readState().scrubs["scrub-1"]!.chains[0]!.delete.confirmed).not.toBeNull();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it.each<Call>(["session_open", "batch_approve"])("%s finds a change behind a failed read on the next try", async (call) => {
		const { h, id, consume } = await reserved(call);
		identityFails(h);
		vi.mocked(h.github.destructionSet).mockResolvedValue(GROWN as never);
		await kept(h, id, consume, STILL_PENDING);
		await expect(consume()).rejects.toThrow("destruction set");
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().reservation).toBeNull();
	});

	it("npm_ack, which reads what is lost first, finds another repo at the name on the next try", async () => {
		const { h, id, consume } = await reserved("npm_ack");
		vi.mocked(h.github.destructionSet).mockRejectedValueOnce(down());
		vi.mocked(h.github.identity).mockResolvedValue({ id: 99, fullName: "example-org/repo" } as never);
		await kept(h, id, consume, STILL_PENDING);
		await expect(consume()).rejects.toThrow("is id 99, not the reserved id 11");
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().reservation).toBeNull();
	});
});

describe("a move GitHub can't be asked about", () => {
	const moving = async (createdAt?: string) => {
		const made = await reserved("repo_delete");
		const state = made.h.readState();
		const chain = state.scrubs["scrub-1"]!.chains[0]!;
		chain.movedOut["pending:node-9"] = { originalNumber: 9, resolution: "in-holding", ...(createdAt ? { createdAt } : {}) };
		chain.transfers = { "node-9": "2026-11-01T10:00:00.000Z" };
		made.h.store.write(state);
		return made;
	};

	it("keeps the reservation", async () => {
		const { h, id, consume } = await moving();
		vi.mocked(h.github.issueNodeById).mockRejectedValue(down());
		await kept(h, id, consume, "Issue #9 is being moved and GitHub couldn't be asked where it is");
	});

	it("keeps the reservation when the search for it fails", async () => {
		const { h, id, consume } = await moving("2026-11-01T10:00:00Z");
		vi.mocked(h.github.findTransferredIssue).mockRejectedValue(down());
		await kept(h, id, consume, "GitHub couldn't be asked where it is (boom)");
	});

	it("voids when the search answers and can't tell", async () => {
		const { h, consume } = await moving("2026-11-01T10:00:00Z");
		vi.mocked(h.github.findTransferredIssue).mockRejectedValue(new SearchCantTell("which issue came from repo id 11 is ambiguous"));
		await expect(consume()).rejects.toThrow("transfer record(s) are still unresolved");
		expect(h.readState().reservation).toBeNull();
	});

	it.each<[string, unknown[], boolean]>([
		["stops at its page cap", [issue("I_a", [2])], true],
		["finds a list of transfers full", [issue("I_a", Array<number>(100).fill(2))], false]
	])("of a move back voids when the search %s", async (_name, nodes, hasNextPage) => {
		const { h, consume } = await reserved("repo_delete");
		const state = h.readState();
		const chain = state.scrubs["scrub-1"]!.chains[0]!;
		chain.movedOut["node-9"] = { originalNumber: 9, resolution: "in-holding", createdAt: AT };
		chain.transfers = { "node-9": AT };
		h.store.write(state);
		const real = scrubGithub(() => listing(11, nodes, hasNextPage), "example-org/holding");
		Object.assign(h.github, { issuesAt: vi.fn(real.issuesAt) });
		await expect(consume()).rejects.toThrow("Issue #9 is being moved and GitHub hasn't confirmed it");
		expect(h.github.issuesAt).toHaveBeenCalled();
		expect(h.readState().reservation).toBeNull();
	});

	it("voids when the move is found still open", async () => {
		const { h, consume } = await moving();
		vi.mocked(h.github.issueNodeById).mockResolvedValue({ nodeId: "node-9", repoId: 11, number: 9 } as never);
		await expect(consume()).rejects.toThrow("transfer record(s) are still unresolved");
		expect(h.readState().reservation).toBeNull();
	});
});

describe("a draw", () => {
	const drawing = async (step: "delete" | "open") => {
		const h = harness({ chains: step === "open" ? [] : [chainFixture()] });
		const items = [{ owner: "example-org", repo: "repo" }];
		await h.call({ action: "reserve", kind: "batch", step, scrubId: "scrub-1", items, ...ARGS });
		await h.call({ action: "batch_approve", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		const grantId = h.readState().grants[0]!.grantId;
		const draw = () => h.call({ action: "batch_draw", grantId, owner: "example-org", repo: "repo", ...ARGS });
		const left = () => ({
			status: h.readState().grants[0]!.items[0]!.status,
			halt: h.readState().scrubs["scrub-1"]!.chains[0]?.halt ?? null
		});
		return { h, draw, left };
	};

	it.each<"delete" | "open">(["delete", "open"])("of a %s leaves the item ready over a failed identity read", async (step) => {
		const { h, draw, left } = await drawing(step);
		identityFails(h);
		await expect(draw()).rejects.toThrow(NOT_DRAWN);
		expect(left()).toEqual({ status: "ready", halt: null });
		await draw();
		expect(left().status).toBe("drawn");
	});

	it("of a delete leaves the item ready over an unknown field, and the next draw goes", async () => {
		const { h, draw, left } = await drawing("delete");
		vi.mocked(h.github.destructionSet).mockResolvedValueOnce(UNKNOWN_FIELD as never);
		await expect(draw()).rejects.toThrow(NOT_DRAWN);
		expect(left()).toEqual({ status: "ready", halt: null });
		await draw();
		expect(left().status).toBe("drawn");
	});

	it("of a delete leaves the item ready while the owner's repo list can't be read", async () => {
		const { h, draw, left } = await drawing("delete");
		listFails(h);
		await expect(draw()).rejects.toThrow("the owner's repo list could not be read");
		expect(left()).toEqual({ status: "ready", halt: null });
	});

	it("of a delete leaves both items drawable when the two repo lists differ", async () => {
		const h = harness({ chains: [chainFixture(), chainFixture({ ...CLEAN, movedOut: {} })] });
		both(h);
		await h.call({ action: "reserve", kind: "batch", step: "delete", scrubId: "scrub-1", items: ITEMS, ...ARGS });
		await h.call({ action: "batch_approve", reservationId: h.readState().reservation!.id, otp: "123456", ...ARGS });
		const grantId = h.readState().grants[0]!.grantId;
		const draw = (repo: string) => h.call({ action: "batch_draw", grantId, owner: "example-org", repo, ...ARGS });
		vi.mocked(h.github.ownerRepoList)
			.mockResolvedValueOnce([{ id: 11, fullName: "example-org/repo" }] as never)
			.mockResolvedValueOnce([] as never);
		await expect(draw("repo")).rejects.toThrow("changed between two reads");
		expect(h.readState().grants[0]!.items.map((item) => item.status)).toEqual(["ready", "ready"]);
		await draw("clean");
		expect(h.readState().grants[0]!.items[1]!.status).toBe("drawn");
	});

	it("of a delete drops the item when something grew beside unreadable stops", async () => {
		const { h, draw, left } = await drawing("delete");
		vi.mocked(h.github.destructionSet).mockResolvedValue(READ_SET({ releases: 3, stops: undefined, gap: "THE-GAP" }) as never);
		await expect(draw()).rejects.toThrow("has grown since the reserve");
		expect(left().status).toBe("dropped");
	});

	it("of a delete drops the item and halts when something grew", async () => {
		const { h, draw, left } = await drawing("delete");
		vi.mocked(h.github.destructionSet).mockResolvedValue(GROWN as never);
		await expect(draw()).rejects.toThrow("has grown since the reserve");
		expect(left().status).toBe("dropped");
		expect(left().halt).not.toBeNull();
	});

	// Discussions that were on and can't be counted now are unknown, not more.
	it("of a delete leaves the item ready when it can't be told whether discussions are hidden", async () => {
		const { h, draw, left } = await drawing("delete");
		vi.mocked(h.github.destructionSet).mockResolvedValue(READ_SET({ hidden: { discussions: "unknown" } }) as never);
		await expect(draw()).rejects.toThrow("couldn't tell about discussions");
		expect(left()).toEqual({ status: "ready", halt: null });
	});
});

describe("what a kept approval doesn't outlive", () => {
	it("ends at its time while a read keeps failing, frees the slot, and the session it kept alive ends with it", async () => {
		const session = { openedAt: iso(T0), expiresAt: iso(T0 + 60_000), declared: {}, remaining: {}, globalShare: 500 };
		const { h, id, consume } = await reserved("repo_delete", { sessions: [session] });
		vi.mocked(h.github.identity).mockRejectedValue(down());
		await kept(h, id, consume, STILL_PENDING);
		const ends = Date.parse(h.readState().reservation!.expiresAt);
		expect(countLiveSessions(h.readState(), ends - 1)).toBe(1);
		h.clock.t = ends + 1;
		await expect(consume()).rejects.toThrow("expired");
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		expect(h.readState().reservation).toBeNull();
		expect(countLiveSessions(h.readState(), ends)).toBe(0);
		h.clock.t += 600_000; // past the pause after an approval
		vi.mocked(h.github.identity).mockResolvedValue({ id: 11, fullName: "example-org/repo" } as never);
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		expect(h.readState().reservation).toMatchObject({ kind: "delete" });
	});

	it("is voided by a failed read after the code, which says the code was used", async () => {
		const { h, consume } = await reserved("repo_delete");
		h.gate.authorizeOnce.mockImplementation(() => {
			vi.mocked(h.github.identity).mockRejectedValue(down());
			return { otp: "single-use" as const };
		});
		await expect(consume()).rejects.toThrow("The code was used");
		expect(h.readState().reservation).toBeNull();
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});

describe("the search in holding", () => {
	const search = (nodes: unknown[], createdAt = AT, hasNextPage = false) =>
		scrubGithub(() => listing(22, nodes, hasNextPage), "example-org/holding").findTransferredIssue(11, createdAt);

	it.each<[string, () => Promise<unknown>, string]>([
		["stops at its page cap", () => search([issue("I_a", [99])], undefined, true), "page cap"],
		["finds two that fit", () => search([issue("I_a", [11]), issue("I_b", [11])]), "ambiguous"],
		["has no creation time to look up by", () => search([], ""), "is not a time"],
		["finds a list of transfers full", () => search([issue("I_a", Array<number>(100).fill(11))]), "may be more"]
	])("says it can't tell when it %s", async (_name, run, words) => {
		const err = await run().then(
			() => undefined,
			(e: unknown) => e
		);
		expect(err).toBeInstanceOf(SearchCantTell);
		expect(String(err)).toContain(words);
	});
});
