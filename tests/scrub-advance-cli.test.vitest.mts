/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-advance-cli.test.vitest.mts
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
 * The root's `waive` moves the phase the way the agent's waive does: waiving Actions on a restored chain moves it to actions-on.
 */

import { describe, it, expect, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../src/cli/cli.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";

const ROOT = join(process.cwd(), "tmp", "scrub-advance-cli-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const REPO = "example-org/repo";

const chain = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	oldId: 11,
	oldName: REPO,
	newId: 42,
	maxNumber: 0,
	agent: "repo",
	phase: "restored",
	nextNumber: 1,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [],
	snapshot: { takenAt: new Date(T0).toISOString(), kinds: { actions: { permissions: { enabled: true } } }, issueState: {} },
	destructionSet: null,
	npmAck: null,
	delete: { attempted: null, confirmed: null },
	create: { attempted: null, confirmed: null },
	movedOut: {},
	rebuilt: {},
	placeholders: [],
	restoreKinds: {},
	restoreFailures: { actions: [{ item: "actions", status: 403 }] },
	waivedItems: {},
	stepsAccepted: [],
	...over
});

/** A store holding one chain, and the CLI's dependencies on it. */
const storeWith = (given: Record<string, unknown>) => {
	const dir = mkdtempSync(join(ROOT, "case-"));
	const statePath = join(dir, "scrub-state.json");
	const state = {
		...emptyScrubState(T0),
		scrubs: { "scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: null, chains: [given] } },
		grants: []
	} as unknown as ScrubState;
	writeScrubFile(statePath, state, OWNER);
	const { d } = makeDeps({
		readConfig: () => ({ otp: { statePath: join(dir, "otp-state.json") } }),
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, s: ScrubState, expected: string) => writeScrubFile(path, s, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		readArchive: () => "",
		identity: async (name: string) => (name === REPO ? { id: 42, fullName: REPO } : undefined),
		actionsEnabled: async () => false
	});
	return { d, statePath };
};
const storedPhase = (statePath: string): string => readScrubFile(statePath).state.scrubs["scrub-1"]!.chains[0]!.phase;

describe("root's waive", () => {
	it("moves a restored chain to actions-on once actions is waived", async () => {
		const { d, statePath } = storeWith(chain());
		expect(await runCli(["scrub", "waive", REPO, "actions", "actions", "--reason", "owner confirmed"], d)).toBe(0);
		expect(storedPhase(statePath)).toBe("actions-on");
	});
});

describe("root's resume", () => {
	const halt = { at: new Date(T0).toISOString(), reason: "a deleted issue holds number 1", kind: "gone", expected: 1 };

	for (const [from, to] of [
		["created", "walked"],
		["restored", "restored"]
	] as const) {
		it(`--accept-shift leaves a ${from} chain whose walk is complete in ${to}`, async () => {
			const { d, statePath } = storeWith(chain({ phase: from, halt }));
			expect(await runCli(["scrub", "resume", REPO, "--accept-shift"], d)).toBe(0);
			expect(storedPhase(statePath)).toBe(to);
		});
	}
});
