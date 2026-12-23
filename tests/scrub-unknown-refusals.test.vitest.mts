/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-unknown-refusals.test.vitest.mts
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

/**
 * @fileoverview What the consuming steps and draws do with an unknown destruction field, and
 * with an issue list the second count contradicts (#382, tests 17 and the unknown reasons).
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { scrubGithub } from "../src/scrub/github.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { chainFixture, cleanHarnessDirs, grantFixture, harness, iso, READ_SET, T0 } from "./scrub-batch-harness.mjs";

afterAll(() => cleanHarnessDirs());

type Params = Record<string, unknown>;
type Mock = ReturnType<typeof vi.fn>;

const ARGS = { session: "sess-1", scrubToken: "tok-1" };
const CONSUME = { otp: "123456", ...ARGS };

/** An Octokit whose issue list is empty while GitHub's own count says 3. */
const contradicting = (): any => ({
	request: vi.fn(async (route: string, ___params: Params) => ({
		data: route === "POST /graphql" ? { data: { repository: { issues: { totalCount: 3 } } } } : [],
		status: 200,
		headers: {},
		url: ""
	}))
});

/** Make the harness's allIssues the real one, read through the contradicting answers. */
const useRealIssues = (h: ReturnType<typeof harness>): void => {
	const real = scrubGithub(() => contradicting(), "example-org/holding");
	(h.github.allIssues as Mock).mockImplementation((fullName: string) => real.allIssues(fullName));
};

const COUNTS_3 = /the issue list is empty but GitHub counts 3 issues/;

describe("an unknown field at the consuming steps, with the reasons (11, 15)", () => {
	const unknownSecrets = () =>
		READ_SET({
			secrets: { repo: null, environment: 0, dependabot: 0, codespaces: 0 },
			unread: { "secrets.repo": "gave a total of 3 and 2 entries" }
		});
	const unknownWiki = () => READ_SET({ unread: { wiki: "got no has_wiki flag from the repository" } });
	const SECRETS = /the destruction read gave a total of 3 and 2 entries — secrets\.repo is unknown, so the set cannot be compared/;
	const WIKI = /the destruction read got no has_wiki flag from the repository — wiki is unknown, so the set cannot be compared/;

	it.each([
		["a total that doesn't match the names", unknownSecrets, SECRETS],
		["a missing wiki flag", unknownWiki, WIKI]
	])("session_open refuses %s and the code is not spent", async (_what, live, text) => {
		const h = harness({ chains: [] });
		await h.call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			scrubId: "scrub-1",
			budgets: { transfersOut: 5 },
			...ARGS
		});
		const reservationId = h.readState().reservation!.id;
		(h.github.destructionSet as Mock).mockResolvedValue(live());
		await expect(h.call({ action: "session_open", reservationId, ...CONSUME })).rejects.toThrow(text);
		expect(h.readState().scrubs!["scrub-1"]!.chains).toHaveLength(0);
	});

	it.each([
		["a total that doesn't match the names", unknownSecrets, SECRETS],
		["a missing wiki flag", unknownWiki, WIKI]
	])("repo_delete refuses %s and deletes nothing", async (_what, live, text) => {
		const h = harness();
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		const reservationId = h.readState().reservation!.id;
		(h.github.destructionSet as Mock).mockResolvedValue(live());
		await expect(h.call({ action: "repo_delete", reservationId, ...CONSUME })).rejects.toThrow(text);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("batch_approve refuses an unknown field, naming the item", async () => {
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "delete",
			scrubId: "scrub-1",
			...ARGS,
			items: [{ owner: "example-org", repo: "repo" }]
		});
		const reservationId = h.readState().reservation!.id;
		(h.github.destructionSet as Mock).mockResolvedValue(unknownSecrets());
		await expect(h.call({ action: "batch_approve", reservationId, ...CONSUME })).rejects.toThrow(
			/item 1 \(example-org\/repo\): the destruction read gave a total of 3 and 2 entries — secrets\.repo is unknown, so the set cannot be compared/
		);
	});

	it("batch_approve of an npm_ack step does not compare the destruction set", async () => {
		const h = harness();
		await h.call({
			action: "reserve",
			kind: "batch",
			step: "npm_ack",
			scrubId: "scrub-1",
			...ARGS,
			items: [{ owner: "example-org", repo: "repo", packages: ["@example/pkg"] }]
		});
		const reservationId = h.readState().reservation!.id;
		(h.github.destructionSet as Mock).mockResolvedValue(unknownSecrets());
		const outcome = await h.call({ action: "batch_approve", reservationId, ...CONSUME }).then(
			() => "",
			(err: Error) => err.message
		);
		expect(outcome).not.toMatch(/destruction read/);
	});

	it.each([
		["a total that doesn't match the names", unknownSecrets, SECRETS],
		["a missing wiki flag", unknownWiki, WIKI]
	])("a delete draw refuses %s, drops the item and deletes nothing", async (_what, live, text) => {
		const h = harness({ grants: [grantFixture()] });
		(h.github.destructionSet as Mock).mockResolvedValue(live());
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			new RegExp(`example-org/repo's ${text.source.replace(/^the /, "")}`)
		);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});
});

describe("an empty issue list that GitHub's own count contradicts deletes nothing (17)", () => {
	it("repo_delete: the consume refuses and repoDelete is never called", async () => {
		const h = harness();
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		const reservationId = h.readState().reservation!.id;
		useRealIssues(h);
		await expect(h.call({ action: "repo_delete", reservationId, ...CONSUME })).rejects.toThrow(COUNTS_3);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("the delete reserve is refused with the reason and nothing is reserved", async () => {
		const h = harness();
		useRealIssues(h);
		await expect(h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/scrub reserve: the repo's issues could not be read \(the issue list is empty but GitHub counts 3 issues\)\. Nothing was reserved\./
		);
		expect(h.readState().reservation).toBeNull();
	});

	it("the delete draw refuses, the item stays ready and repoDelete is never called", async () => {
		const h = harness({ grants: [grantFixture()] });
		useRealIssues(h);
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/example-org\/repo: the repo's issues could not be read \(the issue list is empty but GitHub counts 3 issues\)\. Nothing was drawn; the item stays ready, so draw it again\./
		);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
	});

	it("transfer-out does not move the phase", async () => {
		const h = harness({ chains: [chainFixture({ phase: "snapshotted" })] });
		useRealIssues(h);
		await expect(h.call({ action: "issue_transfer_out", scrubToken: "tok-1" })).rejects.toThrow(COUNTS_3);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.phase).toBe("snapshotted");
		expect(h.github.transferIssueToHolding).not.toHaveBeenCalled();
	});
});

describe("a read that fails around a draw (M1, M2)", () => {
	const openItem = () => ({
		id: 11,
		name: "example-org/repo",
		status: "ready",
		destructionSet: READ_SET(),
		npmProvenance: false,
		budgets: { transfersOut: 1 }
	});

	it("the open draw's highest-number read fails: refused, the approved item stays ready, no chain", async () => {
		const h = harness({ chains: [], grants: [grantFixture({ step: "open", items: [openItem()] })] });
		(h.github.maxIssueNumber as Mock).mockRejectedValue(new Error("boom"));
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/the repo's highest number could not be read \(boom\)\. Nothing was drawn; the item stays ready/
		);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
		expect(h.readState().scrubs!["scrub-1"]!.chains).toHaveLength(0);
	});

	it("the delete draw's re-check read fails: nothing is deleted and the text says what to do", async () => {
		const h = harness({ grants: [grantFixture()] });
		// The checks before the CAS read the identity too: it fails only once the attempted write is down.
		(h.github.identity as Mock).mockImplementation(async () => {
			if (h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.attempted !== null) throw new Error("read down");
			return { id: 11, fullName: "example-org/repo" };
		});
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/the TOCTOU re-check: the repo's identity could not be read \(read down\)\. Nothing was deleted and the delete stays recorded as attempted\. Reserve the delete again: the one retry covers it\./
		);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.attempted).not.toBeNull();
	});

	it("the delete reserve's provenance read fails: refused, nothing reserved", async () => {
		const h = harness();
		(h.github.npmProvenance as Mock).mockRejectedValue(new Error("registry down"));
		await expect(h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/scrub reserve: the npm provenance could not be read \(registry down\)\. Nothing was reserved\./
		);
		expect(h.readState().reservation).toBeNull();
	});

	it("lock_release refuses when the marker can't be read, and the store lock stays", async () => {
		const h = harness({ chains: [] });
		(h.github.holdingMarker as Mock).mockRejectedValue(new Error("not a scrub marker"));
		await expect(h.call({ action: "lock_release", scrubToken: "tok-1" })).rejects.toThrow(
			/the holding lock marker could not be read \(not a scrub marker\)\. The lock is not released and nothing changed/
		);
		expect(h.readState().scrubs!["scrub-1"]!.holdingLock).not.toBeNull();
	});
});

describe("the open draw reads holding last, right before the compare-and-set", () => {
	const openGrant = () =>
		grantFixture({
			step: "open",
			items: [
				{
					id: 11,
					name: "example-org/repo",
					status: "ready",
					destructionSet: READ_SET(),
					npmProvenance: false,
					budgets: { transfersOut: 1 }
				}
			]
		});
	const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
	/** A harness whose scrub does not hold the holding lock yet. */
	const lockFree = () => {
		const h = harness({ chains: [], grants: [openGrant()] });
		const state = h.readState();
		state.scrubs!["scrub-1"]!.holdingLock = null;
		writeScrubFile(h.statePath, state, OWNER);
		h.store.read();
		return h;
	};
	const draw = (h: ReturnType<typeof harness>) =>
		h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS });

	it("an issue put in holding while the destruction set is read is refused", async () => {
		const h = lockFree();
		let after = false;
		(h.github.destructionSet as Mock).mockImplementation(async () => {
			after = true; // the window: the issue appears while this read runs
			return READ_SET();
		});
		(h.github.holdingIssues as Mock).mockImplementation(async () => (after ? 1 : 0));
		await expect(draw(h)).rejects.toThrow(/the holding repo has at least 1 issue\(s\)/);
		expect(h.readState().scrubs!["scrub-1"]!.chains).toHaveLength(0);
		expect(h.readState().scrubs!["scrub-1"]!.holdingLock).toBeNull();
	});

	it("another scrub's marker written while the destruction set is read is refused", async () => {
		const h = lockFree();
		let after = false;
		(h.github.destructionSet as Mock).mockImplementation(async () => {
			after = true;
			return READ_SET();
		});
		(h.github.holdingMarker as Mock).mockImplementation(async () =>
			after ? { sha: "m9", content: { scrubId: "scrub-9", tokenHash: hashToken("tok-9") } } : undefined
		);
		await expect(draw(h)).rejects.toThrow(/another scrub \(scrub-9\) holds the holding lock/);
		expect(h.readState().scrubs!["scrub-1"]!.chains).toHaveLength(0);
	});

	it("a lock that went free after holding was looked at is refused inside the compare-and-set", async () => {
		const h = harness({ chains: [], grants: [openGrant()] }); // the lock is held when the draw looks
		(h.github.destructionSet as Mock).mockImplementation(async () => {
			const state = h.readState();
			state.scrubs!["scrub-1"]!.holdingLock = null; // released while the destruction set is read
			writeScrubFile(h.statePath, state, OWNER);
			h.store.read();
			return READ_SET();
		});
		await expect(draw(h)).rejects.toThrow(
			/the lock became free after the holding repo was looked at, and it was not read\. Nothing was drawn/
		);
		expect(h.readState().grants![0]!.items[0]!.status).toBe("ready");
	});

	it("an unknown field refuses an open draw too", async () => {
		const h = harness({ chains: [], grants: [openGrant()] });
		(h.github.destructionSet as Mock).mockResolvedValue(READ_SET({ unread: { wiki: "got no has_wiki flag from the repository" } }));
		await expect(draw(h)).rejects.toThrow(
			/example-org\/repo's destruction read got no has_wiki flag from the repository — wiki is unknown, so the set cannot be compared/
		);
	});
});

describe("what the delete draw and repo_delete say and spend when a read fails", () => {
	it("a spent retry is named: the way on is root's", async () => {
		const h = harness({
			chains: [chainFixture({ delete: { attempted: null, confirmed: null, retries: 1 } })],
			grants: [grantFixture()]
		});
		(h.github.identity as Mock).mockImplementation(async () => {
			if (h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.attempted !== null) throw new Error("read down");
			return { id: 11, fullName: "example-org/repo" };
		});
		await expect(h.call({ action: "batch_draw", grantId: "grant-1", owner: "example-org", repo: "repo", ...ARGS })).rejects.toThrow(
			/The one retry is already spent, so the way on is root's: check the repo at example-org\/repo, then `sudo gh-broker scrub retire example-org\/repo`/
		);
	});

	it("repo_delete: a failed provenance read keeps the reservation pending and spends nothing", async () => {
		const h = harness();
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		const reservationId = h.readState().reservation!.id;
		(h.github.npmProvenance as Mock).mockRejectedValue(new Error("registry down"));
		await expect(h.call({ action: "repo_delete", reservationId, ...CONSUME })).rejects.toThrow(
			/repo_delete: the npm provenance could not be read \(registry down\)\. The reservation is still pending and nothing was spent/
		);
		expect(h.readState().reservation?.id).toBe(reservationId);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
	});

	it("repo_delete's crash path: a failed identity read keeps the reservation and the one retry", async () => {
		const h = harness({ chains: [chainFixture({ delete: { attempted: iso(T0), confirmed: null } })] });
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		const reservationId = h.readState().reservation!.id;
		const retries = h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.retries;
		// The first identity read (the reserved id) answers; the crash check's read is the one that fails.
		const live = await (h.github.identity as Mock)("example-org/repo");
		(h.github.identity as Mock).mockReset().mockResolvedValueOnce(live).mockRejectedValue(new Error("read down"));
		await expect(h.call({ action: "repo_delete", reservationId, ...CONSUME })).rejects.toThrow(
			/repo_delete: the crash check's read of example-org\/repo could not be read \(read down\)\. The reservation is still pending and nothing was spent/
		);
		expect(h.readState().reservation?.id).toBe(reservationId);
		expect(h.readState().scrubs!["scrub-1"]!.chains[0]!.delete.retries).toBe(retries);
	});

	it.each([
		["identity", "the repo's identity"],
		["allIssues", "the issue count"],
		["destructionSet", "the destruction set"]
	])("repo_delete: a failed %s read before the code keeps the reservation", async (verb, what) => {
		const h = harness();
		await h.call({ action: "reserve", kind: "delete", owner: "example-org", repo: "repo", ...ARGS });
		const reservationId = h.readState().reservation!.id;
		(h.github[verb as "identity"] as Mock).mockRejectedValueOnce(new Error("read down"));
		await expect(h.call({ action: "repo_delete", reservationId, ...CONSUME })).rejects.toThrow(
			new RegExp(`repo_delete: ${what} could not be read \\(read down\\)\\. The reservation is still pending and nothing was spent`)
		);
		expect(h.readState().reservation?.id).toBe(reservationId);
		expect(h.github.repoDelete).not.toHaveBeenCalled();
		expect(h.gate.authorizeOnce).not.toHaveBeenCalled();
		// The same call again, with the same reservation, goes through, and the code is spent once.
		await expect(h.call({ action: "repo_delete", reservationId, ...CONSUME })).resolves.toBeTruthy();
		expect(h.gate.authorizeOnce).toHaveBeenCalledTimes(1);
		expect(h.github.repoDelete).toHaveBeenCalledTimes(1);
	});

	it("lock_release's refusal names root's lock-clear", async () => {
		const h = harness({ chains: [] });
		(h.github.holdingMarker as Mock).mockRejectedValue(new Error("not a scrub marker"));
		await expect(h.call({ action: "lock_release", scrubToken: "tok-1" })).rejects.toThrow(/sudo gh-broker scrub lock-clear scrub-1/);
	});
});
