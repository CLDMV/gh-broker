/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-retake-roles.test.vitest.mts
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

/** A retake keeps the lower role of each, ranked as the settings table reads a role. */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { T0, chainFixture, cleanHarnessDirs, harness, iso } from "./scrub-batch-harness.mts";

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(cleanHarnessDirs);

const snapshot = (kinds: Record<string, unknown>) => ({
	takenAt: iso(T0),
	format: 1,
	kinds: { collaborators: [], teams: [], webhooks: [], ...kinds },
	issueState: {},
	orgSecretAccess: { actions: [], dependabot: [], variables: [] }
});

/** What the chain keeps of `kind` after a retake that reads `now` over a snapshot that held `before`. */
async function retaken(kind: string, before: Record<string, unknown>, now: Record<string, unknown>) {
	const session = {
		openedAt: iso(T0),
		expiresAt: iso(T0 + 4_965_000),
		declared: { snapshot: 2 },
		remaining: { snapshot: 2 },
		globalShare: 500
	};
	const h = harness({ chains: [chainFixture({ snapshot: snapshot({ [kind]: [before] }), sessions: [session] })] });
	vi.mocked(h.github.readSnapshot).mockResolvedValue(snapshot({ [kind]: [now] }) as never);
	const out = await h.call({ action: "settings_snapshot", session: "sess-1", scrubToken: "tok-1" });
	return { out: JSON.stringify(out), kept: h.readState().scrubs!["scrub-1"]!.chains[0]!.snapshot!.kinds[kind] };
}

describe("a retake's lower role", () => {
	it("knows triage_plus as below write", async () => {
		const now = { login: "octo", role_name: "triage_plus" };
		expect((await retaken("collaborators", { login: "octo", role_name: "write" }, now)).kept).toEqual([now]);
	});

	it("says that write over triage_plus is a raise", async () => {
		const before = { login: "octo", role_name: "triage_plus" };
		const got = await retaken("collaborators", before, { login: "octo", role_name: "write" });
		expect(got.out).toContain("octo (raised)");
		expect(got.kept).toEqual([before]);
	});

	it("reads a team's role_name where it has no permission", async () => {
		const now = { slug: "core", role_name: "read" };
		expect((await retaken("teams", { slug: "core", role_name: "admin" }, now)).kept).toEqual([now]);
	});
});
