/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/scrub-settle-harness.mts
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

/**
 * A service with a code gate, over a halted chain that has walked, and root's `resume` on the same state file: what a
 * settling under a code needs. A test file that uses `root` mocks `@octokit/core`.
 */

import { expect, vi } from "vitest";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../../src/cli/scrub.ts";
import { ScrubService } from "../../src/scrub/service.ts";
import { ScrubStore, readScrubFile } from "../../src/scrub/store.ts";
import type { ScrubGithub } from "../../src/scrub/github.ts";
import type { ChainRecord, HaltRecord, ScrubState } from "../../src/scrub/types.ts";
import { T0, caller, chain, githubMock, iso, scrubFixture } from "./scrub-restore-harness.mts";

export const REPO = "example-org/repo";
export const AT = iso(T0);
const ROOT = mkdtempSync(join(tmpdir(), "gh-broker-scrub-settle-"));
let n = 0;

const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

const READ = {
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
	stops: { archived: false, format: "sha1" as const, immutable: [] },
	watchers: 0
};

export const halt = (kind: HaltRecord["kind"], more: Partial<HaltRecord> = {}): HaltRecord => ({
	at: AT,
	reason: `why ${kind}`,
	kind,
	...more
});
export const foreign = (number = 8): HaltRecord => halt("foreign", { expected: number, nodeId: `node-f${number}` });
export const halted = (...list: HaltRecord[]): Partial<ChainRecord> => ({ halt: list[0] ?? null, haltMore: list.slice(1) });

export function settling(over: Partial<ChainRecord> = {}, gh: Partial<ScrubGithub> = {}) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const statePath = join(dir, "scrub-state.json");
	const clock = { t: T0 };
	const store = new ScrubStore(statePath, () => clock.t, 0);
	const seed: ScrubState = { ...scrubFixture([chain({ movedOut: {}, ...over })]), grants: [] };
	store.write(seed);
	const gate = { authorizeOnce: vi.fn(() => ({ otp: "single-use" as const })), lastScrubStep: vi.fn(() => 4242) };
	const github = githubMock({
		destructionSet: vi.fn(async () => READ),
		issueAt: vi.fn(async () => ({
			gone: false as const,
			nodeId: "node-x",
			id: 1,
			number: 8,
			body: null,
			createdAt: AT,
			author: "someone"
		})),
		issueNodesById: vi.fn(async (ids: string[]) => ids.map((nodeId) => ({ nodeId, number: 1, repoDatabaseId: 2 }))),
		authenticatedLogin: vi.fn(async () => "scrub-bot"),
		ownerRepoList: vi.fn(async () => []),
		...gh
	});
	const service = new ScrubService(
		store,
		() => ({ holdingId: 2, protectedIds: new Set([1, 2]), scrubLogin: "repo-scrub" }),
		() => undefined,
		{
			gate,
			github,
			now: () => clock.t,
			sleep: async (ms: number) => {
				clock.t += ms;
			},
			holdingRepo: "example-org/holding"
		}
	);
	// `session_status` takes no arguments.
	const token = (action: unknown) => (action === "session_status" ? {} : { scrubToken: "tok-1" });
	const call = async (args: Record<string, unknown>) => (await service.handle({ ...token(args.action), ...args }, caller)).result;
	const reserve = (settle: unknown, more: Record<string, unknown> = {}) =>
		call({
			action: "reserve",
			kind: "open",
			owner: "example-org",
			repo: "repo",
			session: "sess-2",
			scrubId: "scrub-1",
			budgets: { transfersBack: 5 },
			continuation: true,
			...(settle === undefined ? {} : { settle }),
			...more
		});
	/** The text of a reservation that is made; one that is refused fails the row on this line. */
	const approval = async (settle: unknown): Promise<string> => {
		const made = reserve(settle);
		await expect(made).resolves.toBeDefined();
		return said(await made);
	};
	const state = (): ScrubState => readScrubFile(statePath).state;
	const stored = (): ChainRecord => state().scrubs["scrub-1"]!.chains[0]!;
	const open = () => call({ action: "session_open", reservationId: state().reservation?.id, otp: "123456", session: "sess-2" });
	/** Root's command on the same state file. Nothing answers at the name unless `at` says so. */
	const root = (flag: string, at?: { id: number; fullName: string }) =>
		scrubCommand(
			"resume",
			[REPO, flag],
			{ otp: { statePath: join(dir, "otp.json") } } as never,
			{
				log: () => {},
				error: () => {},
				now: () => clock.t,
				readStore: (path: string) => readScrubFile(path),
				writeStore: (path: string, next: ScrubState, expected: string) => writeScrubFile(path, next, OWNER, { expected }),
				rename: renameSync,
				audit: () => {},
				identity: async () => at,
				ownerListHas: async () => ({ present: false, complete: true }),
				holdingRepoId: async () => 2,
				issueNodeById: async (nodeId: string) => ({ nodeId, number: 1, repoDatabaseId: 2 })
			} as never
		);
	/** A change to the chain, written as another writer of the state file would. */
	const change = (over: (c: ChainRecord) => Partial<ChainRecord>): void => {
		const now = state();
		const scrub = now.scrubs["scrub-1"]!;
		const c = scrub.chains[0]!;
		store.write({ ...now, scrubs: { "scrub-1": { ...scrub, chains: [{ ...c, ...over(c) }] } } });
	};
	return { dir, clock, store, gate, github, call, reserve, approval, open, root, change, state, stored };
}

/** The text of an approval. */
export const said = (result: unknown): string =>
	typeof result === "object" && result !== null && "summary" in result && Array.isArray(result.summary) ? result.summary.join("\n") : "";

export const cleanSettleDirs = (): void => rmSync(ROOT, { recursive: true, force: true });
