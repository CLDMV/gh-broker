/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-set-back.test.vitest.mts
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
 * `import` names a scrub it sets back to an earlier step (#487): its name, the step before, the step now, and that what
 * was done since is to be compared with GitHub.
 */

import { describe, it, expect, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";

const ROOT = join(process.cwd(), "tmp", "scrub-set-back-tests");
mkdirSync(ROOT, { recursive: true });
const OWNER = { uid: process.getuid!(), gid: process.getgid!() };
const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const ADVICE = "compare with GitHub before going on";

afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const emptySet = {
	forks: 0,
	pullRequests: null,
	discussions: null,
	wiki: false,
	projects: 0,
	releases: null,
	releaseAssets: null,
	packages: null,
	pages: false,
	actionsArtifacts: null,
	securityAdvisories: null,
	secrets: { repo: null, environment: null, dependabot: null, codespaces: null },
	deployKeys: null,
	stars: null,
	watchers: null
};

const chain = (phase: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
	oldId: 11,
	oldName: "example-org/repo",
	newId: null,
	maxNumber: 7,
	agent: "repo",
	phase,
	nextNumber: 1,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [],
	snapshot: null,
	destructionSet: emptySet,
	npmAck: null,
	delete: { attempted: null, confirmed: null },
	create: { attempted: null, confirmed: null },
	movedOut: {},
	rebuilt: {},
	placeholders: [],
	restoreKinds: {},
	stepsAccepted: [],
	...over
});

const state = (...chains: Array<Record<string, unknown>>): ScrubState =>
	({
		...emptyScrubState(T0),
		scrubs: { "scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: null, chains } }
	}) as unknown as ScrubState;

/** Imports `from` over `before`. Returns what the command said. */
async function imported(before: ScrubState, from: ScrubState): Promise<string> {
	const dir = mkdtempSync(join(ROOT, "case-"));
	const statePath = join(dir, "scrub-state.json");
	const source = join(dir, "from.json");
	writeScrubFile(statePath, before, OWNER);
	writeScrubFile(source, from, OWNER);
	const logs: string[] = [];
	const deps: any = {
		log: (line: string) => logs.push(line),
		error: () => {},
		now: () => T0 + 1000,
		rename: renameSync,
		readStore: (p: string) => readScrubFile(p),
		writeStore: (p: string, next: ScrubState, expected: string) => writeScrubFile(p, next, OWNER, { expected })
	};
	const config: any = { scrub: { holdingRepo: "example-org/holding", protectedRepos: [] } };
	await scrubCommand("import", [source], config, deps);
	return logs.join("\n");
}

describe("an import that sets a scrub back", () => {
	it("names it with both steps, says to compare with GitHub and how to undo", async () => {
		const said = await imported(state(chain("deleted")), state(chain("moved-out")));
		expect(said).toContain("set back: example-org/repo, scrub scrub-1, was at phase deleted, now at phase moved-out");
		expect(said).toContain(ADVICE);
		expect(said).toMatch(/To undo: sudo gh-broker scrub import \S+\.bak/);
	});

	it("names a finished one that is open again", async () => {
		const said = await imported(state(chain("finished")), state(chain("walked")));
		expect(said).toContain("was at phase finished, now at phase walked");
	});

	it("says one undo line when another scrub is gone too", async () => {
		const other = chain("open", { oldId: 12, oldName: "example-org/other", nonce: "nonce-2" });
		const said = await imported(state(chain("created"), other), state(chain("open")));
		expect(said).toContain("not in the new state: example-org/other, scrub scrub-1, phase open");
		expect(said).toContain("set back: example-org/repo");
		expect(said.match(/To undo:/g)).toHaveLength(1);
	});

	it.each([
		["at the same step", "deleted", "deleted"],
		["further on", "moved-out", "deleted"],
		["aborted now", "deleted", "aborted"],
		["finished now", "aborted", "finished"]
	])("says nothing about one %s", async (_name, was, now) => {
		const said = await imported(state(chain(was)), state(chain(now)));
		expect(said).not.toContain("set back:");
		expect(said).not.toContain(ADVICE);
		expect(said).not.toContain("To undo:");
	});
});
