/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-holding-protected.test.vitest.mts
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
 * The holding repo is always protected (#491): a config that doesn't list it among the protected repos still makes scrub
 * available, and refuses to scrub the holding repo.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createScrub } from "../src/scrub/setup.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { emptyScrubState } from "../src/scrub/types.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { OtpGate } from "../src/otp/gate.ts";
import { base32Encode } from "../src/otp/totp.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-holding-protected-tests");
mkdirSync(ROOT, { recursive: true });
const OWNER = { uid: process.getuid!(), gid: process.getgid!() };
const SEEDS: Record<string, string> = {
	"cred:scrub-pat": "token",
	"cred:otp-seed": base32Encode(Buffer.from("12345678901234567890", "ascii")),
	"cred:scrub-seed": base32Encode(Buffer.from("abcdefghijklmnopqrst", "ascii"))
};
const secrets = { has: (ref: string) => ref in SEEDS, resolve: (ref: string) => SEEDS[ref]! };
const IDS: Record<string, number> = { "example-org/infra": 1, "example-org/holding": 2 };

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** A wired broker whose config doesn't list the holding repo as protected. */
async function wired() {
	const statePath = join(mkdtempSync(join(ROOT, "case-")), "scrub-state.json");
	writeScrubFile(statePath, emptyScrubState(Date.now()), OWNER);
	const config: any = {
		otp: { seed: "cred:otp-seed", statePath: join(statePath, "..", "otp-state.json") },
		scrub: {
			agents: ["repo"],
			credential: "cred:scrub-pat",
			otpSeed: "cred:scrub-seed",
			holdingRepo: "example-org/holding",
			protectedRepos: ["example-org/infra"]
		}
	};
	const github = {
		identity: vi.fn(async (fullName: string) => ({ id: IDS[fullName]!, fullName })),
		holdingMarker: vi.fn(async () => undefined),
		writeHoldingMarker: vi.fn(async () => {})
	} as unknown as ScrubGithub;
	const wiring = await createScrub(config, secrets as any, async (name) => IDS[name], {
		gate: new OtpGate(config, secrets as any),
		github,
		resolveLogin: async () => "repo-scrub"
	});
	await wiring.settleIds();
	const call = (args: Record<string, unknown>) =>
		wiring.service!.handle(args, { user: "repo", connection: "c1a2b3c4d5e6f7a8" }).then((o) => o.result);
	return { wiring, call };
}

const reserve = (repo: string) => ({
	action: "reserve",
	kind: "open",
	owner: "example-org",
	repo,
	session: "sess-1",
	scrubToken: "tok-1",
	scrubId: "scrub-1",
	budgets: { transfersOut: 10 }
});

describe("a config that doesn't list the holding repo as protected", () => {
	it("makes scrub available", async () => {
		const w = await wired();
		expect(w.wiring.problem()).toBeUndefined();
		await expect(w.call({ action: "session_status" })).resolves.toMatchObject({ chains: [] });
	});

	it.each(["holding", "infra"])("refuses to scrub %s", async (repo) => {
		const w = await wired();
		await expect(w.call(reserve(repo))).rejects.toThrow(/is the holding repo or a protected repo — it is never scrubbed/);
	});
});
