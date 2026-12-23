/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-approval-text.test.vitest.mts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798041600)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798041600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The text a person reads before giving a code: the wiki and Pages are listed as lost,
 * a further session after the delete has its own text and no loss list, and the batch
 * approval shows its real duration and the latest it can still be running.
 */

import { describe, it, expect } from "vitest";
import { batchResultLines, destructionSummary, durationText, reserveResult } from "../src/scrub/reservations.ts";

const SET = (over: Record<string, unknown> = {}): any => ({
	forks: 0,
	pullRequests: 0,
	discussions: 0,
	wiki: false,
	projects: 0,
	releases: 0,
	releaseAssets: 0,
	packages: 0,
	pages: false,
	actionsArtifacts: 0,
	securityAdvisories: 0,
	secrets: { repo: 0, environment: 0, dependabot: 0, codespaces: 0 },
	deployKeys: 0,
	stars: 0,
	watchers: 0,
	...over
});

describe("the wiki and Pages lines", () => {
	it("say they will be lost when they exist, never kept", () => {
		const line = destructionSummary(SET({ wiki: true, pages: true }));
		expect(line).toContain("wiki will be lost, pages will be lost.");
		expect(line).not.toContain("kept");
	});

	it("say none when they don't exist", () => {
		expect(destructionSummary(SET())).toContain("wiki none, pages none.");
	});
});

describe("the batch approval's duration and end time", () => {
	const lines = (grantSeconds: number) =>
		batchResultLines({
			step: "delete",
			items: [{ name: "example-org/repo", id: 11 }],
			session: "sess-1",
			connectionId: "c1a2",
			reservationId: "r1",
			expiresAt: "2026-12-23T12:00:00.000Z",
			grantSeconds,
			perItem: () => ""
		})[1] ?? "";

	it("prints under an hour in minutes, not 0 h", () => {
		expect(lines(1200)).toContain("for 20 min after this code is spent");
		expect(lines(1200)).not.toContain("0 h");
	});

	it("prints 90 minutes as 1 h 30 min, not 2 h", () => {
		expect(lines(5400)).toContain("for 1 h 30 min after this code is spent");
	});

	it("keeps whole hours as before", () => {
		expect(lines(86400)).toContain("for 24 h after this code is spent");
	});

	it("gives the latest end: the reservation's expiry plus the window", () => {
		// 12:00Z + 90 min = 13:30Z = 5:30 AM Pacific.
		expect(lines(5400)).toMatch(/Latest end: Dec 23, 2026, 5:30:00 AM PST\./);
	});

	it("formats durations", () => {
		expect(durationText(45)).toBe("45 s");
		expect(durationText(3600)).toBe("1 h");
		expect(durationText(3725)).toBe("1 h 2 min 5 s");
	});
});

describe("a further session reserved after the delete", () => {
	const reservation: any = {
		id: "res1",
		kind: "open",
		owner: "example-org",
		repo: "repo",
		repoId: 11,
		agent: "agent",
		connectionId: "c1a2ffff",
		session: "sess-1",
		tokenHash: "h",
		createdAt: "2026-12-23T12:00:00.000Z",
		expiresAt: "2026-12-23T12:15:00.000Z",
		scrubId: "scrub-1",
		budgets: { transfersOut: 10 },
		sessionLengthSeconds: 4965,
		continuation: true,
		globalShare: 500,
		destructionSet: SET({
			forks: null,
			pullRequests: null,
			discussions: null,
			projects: null,
			releases: null,
			releaseAssets: null,
			packages: null,
			actionsArtifacts: null,
			securityAdvisories: null,
			deployKeys: null,
			stars: null,
			watchers: null,
			secrets: { repo: null, environment: null, dependabot: null, codespaces: null }
		})
	};
	const identity = { id: 11, fullName: "example-org/repo" };

	it("has its own text: phase, issues in holding, what the session may do, and no loss list", () => {
		const { summary } = reserveResult({
			reservation,
			identity,
			budgets: reservation.budgets,
			chainPhase: "deleted",
			repoGone: true,
			holding: 3
		});
		expect(summary).toHaveLength(3);
		const line = summary[1] ?? "";
		expect(line).toContain("CONTINUATION of scrub scrub-1");
		expect(line).toContain("already deleted");
		expect(line).toContain("Chain phase: deleted");
		expect(line).toContain("3 issues in holding");
		expect(line).toContain("continues this chain's own remaining steps");
		expect(line).toContain("10 ops");
		expect(line).not.toContain("Lost if the repo is deleted");
		expect(line).not.toContain("Not yet read");
		expect(line).not.toContain("point of no return");
		expect(summary[2]).toMatch(/^Give ONE code/);
	});

	it("says '1 issue' for one", () => {
		const line = reserveResult({ reservation, identity, chainPhase: "deleted", repoGone: true, holding: 1 }).summary[1] ?? "";
		expect(line).toContain("1 issue in holding");
	});

	it("a continuation whose repo still exists keeps the loss list", () => {
		const line = reserveResult({ reservation, identity, chainPhase: "moved-out", repoGone: false, holding: 3 }).summary[1] ?? "";
		expect(line).toContain("Lost if the repo is deleted");
	});

	it("a first open keeps the loss list and its point of no return", () => {
		const first = { ...reservation, continuation: false, destructionSet: SET() };
		const line = reserveResult({ reservation: first, identity, repoGone: false }).summary[1] ?? "";
		expect(line).toContain("Lost if the repo is deleted");
		expect(line).toContain("point of no return");
	});
});
