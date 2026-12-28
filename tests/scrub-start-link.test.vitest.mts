/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-start-link.test.vitest.mts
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

/** A pending reservation across a restart, while another process holds the lock on the scrub state (#396). */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createScrub } from "../src/scrub/setup.ts";
import { ScrubService } from "../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../src/scrub/store.ts";
import type { ScrubGithub } from "../src/scrub/github.ts";
import { OtpGate } from "../src/otp/gate.ts";
import { base32Encode } from "../src/otp/totp.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-start-link-tests");
mkdirSync(ROOT, { recursive: true });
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

/** What a reservation and the start of a broker read. */
const github = () =>
	({
		identity: vi.fn(async (fullName: string) => {
			if (fullName === "example-org/repo") return { id: 11, fullName: "example-org/repo" };
			if (fullName === "example-org/holding") return { id: 2, fullName: "example-org/holding" };
			if (fullName === "example-org/infra") return { id: 1, fullName: "example-org/infra" };
			return undefined;
		}),
		pullCount: vi.fn(async () => 0),
		destructionSet: vi.fn(async () => ({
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
			stars: 2,
			watchers: 2,
			stops: { archived: false, format: "sha1", immutable: [] }
		})),
		holdingIssues: vi.fn(async () => 0),
		holdingMarker: vi.fn(async () => undefined),
		writeHoldingMarker: vi.fn(async () => {}),
		authenticatedLogin: vi.fn(async () => "scrub-bot"),
		ownerRepoList: vi.fn(async () => [{ id: 11, fullName: "example-org/repo" }]),
		npmProvenance: vi.fn(async () => ({ provenance: false, packages: [] })),
		allIssues: vi.fn(async () => ({ count: 0, lowest: undefined })),
		maxIssueNumber: vi.fn(async () => 7)
	}) as unknown as ScrubGithub;

function world() {
	const dir = mkdtempSync(join(ROOT, "case-"));
	const statePath = join(dir, "scrub-state.json");
	const config: any = {
		otp: { seed: "cred:otp-seed", statePath: join(dir, "otp-state.json") },
		scrub: {
			agents: ["repo"],
			credential: "cred:scrub-pat",
			otpSeed: "cred:scrub-seed",
			holdingRepo: "example-org/holding",
			protectedRepos: ["example-org/infra", "example-org/holding"]
		}
	};
	const wire = () =>
		createScrub(config, secrets as any, async (name) => IDS[name], {
			gate: new OtpGate(config, secrets as any),
			github: github(),
			resolveLogin: async () => "repo-scrub"
		});
	return { statePath, wire };
}

type Wiring = Awaited<ReturnType<typeof createScrub>>;
const call = (wiring: Wiring, args: Record<string, unknown>) =>
	wiring.service!.handle(args, { user: "repo", connection: "c1a2b3c4d5e6f7a8" }).then((o) => o.result);

/** A reservation made by the broker of before, ready for a session_open. */
async function reserved(w: ReturnType<typeof world>) {
	const store = new ScrubStore(w.statePath, Date.now, 0);
	const before = new ScrubService(
		store,
		() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
		() => undefined,
		{ github: github(), sleep: async () => {} }
	);
	const made = (await before
		.handle(
			{
				action: "reserve",
				kind: "open",
				owner: "example-org",
				repo: "repo",
				session: "sess-1",
				scrubToken: "tok-1",
				scrubId: "scrub-1",
				budgets: { transfersOut: 10 }
			},
			{ user: "repo", connection: "c1a2b3c4d5e6f7a8" }
		)
		.then((o) => o.result)) as { detail: { reservation: { id: string } } };
	return { action: "session_open", reservationId: made.detail.reservation.id, session: "sess-1", scrubToken: "tok-1", otp: "000000" };
}

describe("a pending reservation while the state is locked", () => {
	it("stays, and says to send the code again, while another process holds the state's lock", async () => {
		const w = world();
		const open = await reserved(w);
		const wiring = await w.wire();
		await wiring.settleIds();
		symlinkSync(`${process.ppid}:other`, `${w.statePath}.lock`);
		await expect(call(wiring, open)).rejects.toThrow(
			/could not be marked as used \(the scrub state could not be saved: another gh-broker process .*\), so the code was not checked\. The reservation stays: send the code again\./
		);
		expect(readScrubFile(w.statePath).state.reservation?.id).toBe(open.reservationId);
		rmSync(`${w.statePath}.lock`);
		await expect(call(wiring, open)).rejects.toThrow(/was not accepted/);
	});
});
