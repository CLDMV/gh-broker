/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-unanswered-delete.test.vitest.mts
 *	@Date: 2026-12-22T00:00:00-08:00 (1797926400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T00:00:00-08:00 (1797926400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** Root's side of an unanswered DELETE (#383): `resolve <chain> delete`, `retire`, and a move with no answer. */

import { describe, it, expect, vi, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, renameSync } from "node:fs";
import { join } from "node:path";
import { scrubCommand, writeScrubFile, type ScrubDeps } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState } from "../src/scrub/types.ts";
import { chainFixture, iso, T0 } from "./scrub-batch-harness.mjs";

const ROOT = join(process.cwd(), "tmp", "scrub-unanswered-delete-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const MINUTE = 60_000;
const HOUR = 3_600_000;
const REPO = "example-org/repo";

function rig(chain: Record<string, unknown>, repo: { id: number } | null = { id: 11 }) {
	const dir = mkdtempSync(join(ROOT, "case-"));
	const statePath = join(dir, "scrub-state.json");
	const state = {
		...emptyScrubState(T0),
		scrubs: { "scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: null, chains: [chain] } }
	};
	writeScrubFile(statePath, state as never, OWNER);
	const logs: string[] = [];
	const deps: ScrubDeps = {
		log: (line) => logs.push(line),
		error: (line) => logs.push(`ERR: ${line}`),
		now: () => T0,
		readStore: (path) => readScrubFile(path),
		writeStore: (path, s, expected) => writeScrubFile(path, s, OWNER, { expected }),
		rename: () => {},
		readArchive: () => {
			throw new Error("not used");
		},
		holdingIssueCount: async () => 0,
		holdingMarkerRead: async () => undefined,
		holdingMarkerWrite: async () => {},
		audit: () => {},
		identity: vi.fn(async () => (repo ? { id: repo.id, fullName: REPO } : undefined))
	};
	const config = { otp: { statePath: join(dir, "otp-state.json") } };
	const chainNow = () => readScrubFile(statePath).state.scrubs["scrub-1"]!.chains[0]!;
	return { dir, statePath, deps, config, logs, chainNow, bytes: () => readFileSync(statePath) };
}

const movedPending = { "pending:node-9": { originalNumber: 4, resolution: "in-holding", createdAt: iso(T0) } };
const LINE = `Issue #4 of ${REPO} was being moved to the holding repo and GitHub never confirmed it. It is in one of these two repos. Look in both before you delete either.`;

describe("resolve <chain> delete", () => {
	it("refuses before a day has passed since the last open entry, changes nothing and lists the pages to look at", async () => {
		const sent = iso(T0 - HOUR);
		const r = rig(chainFixture({ delete: { attempted: sent, confirmed: null }, deleteSent: [sent] }));
		const before = r.bytes();
		await expect(scrubCommand("resolve", [REPO, "delete"], r.config, r.deps)).rejects.toThrow(
			new RegExp(
				`^The last delete without an answer was sent at ${sent}\\. Run this again after ${iso(T0 - HOUR + 24 * HOUR)}\\. Nothing was changed\\. Until then, look on GitHub: .*githubstatus\\.com`
			)
		);
		expect(r.bytes().equals(before)).toBe(true);
	});

	it("a day later, with the repo still there under its old id, saves `deleteCleared` and says what to do next", async () => {
		const sent = iso(T0 - 25 * HOUR);
		const r = rig(chainFixture({ delete: { attempted: sent, confirmed: null }, deleteSent: [sent] }));
		expect(await scrubCommand("resolve", [REPO, "delete"], r.config, r.deps)).toBe(0);
		expect(r.chainNow().deleteCleared).toBe(iso(T0));
		expect(r.logs.join("\n")).toMatch(
			/^Released: the repo at example-org\/repo is there with its old id, as it should be, 25 hours after the last delete without an answer\. Before you go on, look at these pages: .*open a session, then abort\.$/s
		);
	});

	it("before the delete is confirmed, a repo that is gone says to reserve the delete", async () => {
		const sent = iso(T0 - 25 * HOUR);
		const r = rig(chainFixture({ delete: { attempted: sent, confirmed: null }, deleteSent: [sent] }), null);
		await expect(scrubCommand("resolve", [REPO, "delete"], r.config, r.deps)).rejects.toThrow(
			"The repo is gone, so the delete did finish. Reserve the delete, which confirms it. Nothing was changed."
		);
	});

	it("after the delete, a repo at the name is refused", async () => {
		const sent = iso(T0 - 25 * HOUR);
		const r = rig(
			chainFixture({ phase: "deleted", delete: { attempted: sent, confirmed: sent }, deleteSent: [sent, iso(T0 - 26 * HOUR)] }),
			{ id: 42 }
		);
		await expect(scrubCommand("resolve", [REPO, "delete"], r.config, r.deps)).rejects.toThrow(
			`There is a repo at ${REPO} (id 42), but the old one was deleted and the new one isn't created yet. Find out who made it and remove or rename it, then run this again. Nothing was changed.`
		);
	});

	it("after the delete with the repo gone, saves `deleteCleared` and points at repo_create", async () => {
		const sent = iso(T0 - 25 * HOUR);
		const r = rig(
			chainFixture({ phase: "deleted", delete: { attempted: sent, confirmed: sent }, deleteSent: [sent, iso(T0 - 26 * HOUR)] }),
			null
		);
		expect(await scrubCommand("resolve", [REPO, "delete"], r.config, r.deps)).toBe(0);
		expect(r.chainNow().deleteCleared).toBe(iso(T0));
		expect(r.logs.join("\n")).toContain("open a session, then repo_create.");
	});

	it("a chain with nothing open has nothing to release", async () => {
		const r = rig(chainFixture());
		await expect(scrubCommand("resolve", [REPO, "delete"], r.config, r.deps)).rejects.toThrow(
			/No delete of example-org\/repo without an answer is open\. Nothing was changed\./
		);
	});

	it("takes no outcome flag", async () => {
		const r = rig(chainFixture());
		await expect(scrubCommand("resolve", [REPO, "delete", "--not-transferred"], r.config, r.deps)).rejects.toThrow(/takes no outcome flag/);
	});
});

describe("retire waits 10 minutes for a DELETE that may still be on its way", () => {
	it("refuses one minute after a DELETE without an answer, even for a chain with nothing else wrong", async () => {
		const sent = iso(T0 - MINUTE);
		const r = rig(chainFixture({ delete: { attempted: sent, confirmed: null }, deleteSent: [sent] }));
		const before = r.bytes();
		await expect(scrubCommand("retire", [REPO], r.config, r.deps)).rejects.toThrow(
			`A delete of ${REPO} was sent at ${sent} and GitHub didn't confirm it. Run this again after ${iso(T0 - MINUTE + 10 * MINUTE)}. Nothing was changed.`
		);
		expect(r.bytes().equals(before)).toBe(true);
	});

	it("an hour later it retires and writes the line about a late delete to manual.md", async () => {
		const sent = iso(T0 - HOUR);
		const r = rig(chainFixture({ movedOut: {}, delete: { attempted: sent, confirmed: null }, deleteSent: [sent] }));
		// A delete was sent, so retire takes the number of issues left behind.
		expect(await scrubCommand("retire", [REPO, "--strand", "0"], r.config, r.deps)).toBe(0);
		expect(r.chainNow().phase).toBe("aborted");
		const manual = readFileSync(join(r.dir, "manual.md"), "utf8");
		expect(manual).toContain(`A delete of ${REPO} was sent at ${sent} and was never confirmed by its answer.`);
		expect(manual).toContain("Restore it within 90 days under the organization's Settings, Deleted repositories.");
	});

	it("an open move needs --strand, with GitHub unreachable, and is written to manual.md", async () => {
		const r = rig(chainFixture({ movedOut: movedPending, transfers: { "node-9": iso(T0 - MINUTE) } }));
		const unreachable = async (): Promise<never> => {
			throw new Error("GitHub is unreachable");
		};
		r.deps.holdingRepoId = unreachable;
		r.deps.issueNodeById = unreachable;
		const before = r.bytes();
		expect(await scrubCommand("retire", [REPO], r.config, r.deps)).toBe(1);
		expect(r.bytes().equals(before)).toBe(true);
		expect(await scrubCommand("retire", [REPO, "--strand", "1"], r.config, r.deps)).toBe(0);
		expect(r.chainNow().phase).toBe("aborted");
		expect(r.logs).toContain(LINE);
		expect(readFileSync(join(r.dir, "manual.md"), "utf8")).toContain(LINE);
	});
});

describe("resolve --not-transferred of a move with no answer", () => {
	it("takes root's word at once, takes the entry out and says the move could still arrive", async () => {
		const r = rig(chainFixture({ movedOut: movedPending, transfers: { "node-9": iso(T0 - MINUTE) } }));
		r.deps.issueNodeById = vi.fn(async () => ({ nodeId: "node-9", number: 4, repoDatabaseId: 11 })) as never;
		expect(await scrubCommand("resolve", [REPO, "node-9", "--not-transferred"], r.config, r.deps)).toBe(0);
		expect(r.chainNow().movedOut["pending:node-9"]).toBeUndefined();
		expect(r.chainNow().transfers).toBeUndefined();
		expect(r.logs.join("\n")).toContain("The move could still arrive in the holding repo.");
	});
});

describe("33b, 33c, 33g: the edges of the release", () => {
	const at = (before: number) => iso(T0 - before);
	const resolve = (r: ReturnType<typeof rig>, ...more: string[]) => scrubCommand("resolve", [REPO, "delete", ...more], r.config, r.deps);
	const open = (sent: string) => chainFixture({ delete: { attempted: sent, confirmed: null }, deleteSent: [sent] });

	it("33b: at 23:59 after the last open entry it refuses and the file is byte-identical", async () => {
		const r = rig(open(at(24 * HOUR - MINUTE)));
		const before = r.bytes();
		await expect(resolve(r)).rejects.toThrow(/^The last delete without an answer was sent at /);
		expect(r.bytes().equals(before)).toBe(true);
	});

	it("33b: at 24:00 it saves the release", async () => {
		const r = rig(open(at(24 * HOUR)));
		await expect(resolve(r)).resolves.toBe(0);
		expect(r.chainNow().deleteCleared).toBe(iso(T0));
	});

	it("33c: before the delete is confirmed, a repo with another id is refused and nothing changes", async () => {
		const r = rig(open(at(25 * HOUR)), { id: 42 });
		const before = r.bytes();
		await expect(resolve(r)).rejects.toThrow(`There is a repo at ${REPO} (id 42), but the old repo has id 11.`);
		expect(r.bytes().equals(before)).toBe(true);
	});

	it("33c: a failed read is refused and nothing changes", async () => {
		const r = rig(open(at(25 * HOUR)));
		(r.deps.identity as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("read failed"));
		const before = r.bytes();
		await expect(resolve(r)).rejects.toThrow(`The repo at ${REPO} could not be read (read failed). Nothing was changed.`);
		expect(r.bytes().equals(before)).toBe(true);
	});

	it.each([
		["--adopted", ["--adopted", "node-9"]],
		["--not-transferred", ["--not-transferred"]]
	])("33c: %s is refused and nothing changes", async (_flag, args) => {
		const r = rig(open(at(25 * HOUR)));
		const before = r.bytes();
		await expect(resolve(r, ...args)).rejects.toThrow(/takes no outcome flag/);
		expect(r.bytes().equals(before)).toBe(true);
	});

	const pagesFor = (phase: "moved-out" | "deleted", ownerType: "Organization" | "User", sent: string) =>
		rig(
			chainFixture({
				phase,
				ownerType,
				delete: { attempted: sent, confirmed: phase === "deleted" ? sent : null },
				deleteSent: [sent, iso(Date.parse(sent) - HOUR)]
			}),
			phase === "deleted" ? null : { id: 11 }
		);
	const expected = (phase: string, ownerType: string): string[] => [
		`https://github.com/${REPO} must show ${phase === "deleted" ? `"not found"` : "the repo"}.`,
		ownerType === "User"
			? "https://github.com/settings/security-log?q=action:repo.destroy"
			: "https://github.com/organizations/example-org/settings/audit-log?q=action:repo.destroy",
		"https://www.githubstatus.com must show no open incident."
	];
	const cases = [
		["moved-out", "Organization"],
		["moved-out", "User"],
		["deleted", "Organization"],
		["deleted", "User"]
	] as const;

	it.each(cases)("33g: the refusal prints the pages to look at (%s, %s)", async (phase, ownerType) => {
		const r = pagesFor(phase, ownerType, at(HOUR));
		const error = await resolve(r).then(
			() => "",
			(e: Error) => e.message
		);
		for (const page of expected(phase, ownerType)) expect(error).toContain(page);
	});

	it.each(cases)("33g: the release prints them too (%s, %s)", async (phase, ownerType) => {
		const r = pagesFor(phase, ownerType, at(25 * HOUR));
		await resolve(r);
		for (const page of expected(phase, ownerType)) expect(r.logs.join("\n")).toContain(page);
	});
});

describe("40: retire at 9:59 and at 10:00", () => {
	const entries: Array<[string, (sent: string) => Record<string, unknown>]> = [
		["a delete", (sent) => ({ movedOut: {}, delete: { attempted: sent, confirmed: null }, deleteSent: [sent] })]
	];

	it.each(entries)("%s: refused at 9:59, the file byte-identical", async (_name, over) => {
		const r = rig(chainFixture(over(iso(T0 - 10 * MINUTE + 1_000))));
		const before = r.bytes();
		await expect(scrubCommand("retire", [REPO], r.config, r.deps)).rejects.toThrow(/Run this again after /);
		expect(r.bytes().equals(before)).toBe(true);
	});

	it.each(entries)("%s: works at 10:00", async (_name, over) => {
		const r = rig(chainFixture(over(iso(T0 - 10 * MINUTE))));
		expect(await scrubCommand("retire", [REPO, "--strand", "0"], r.config, r.deps)).toBe(0);
		expect(r.chainNow().phase).toBe("aborted");
	});
});

describe("resolve <chain> delete on a chain that has only its snapshot", () => {
	const sent = iso(T0 - 48 * HOUR);
	const taken = () =>
		chainFixture({ phase: "snapshotted", movedOut: {}, delete: { attempted: null, confirmed: null }, deleteSent: [sent] });

	it("releases the entry it took over while the repo is there", async () => {
		const r = rig(taken());
		expect(await scrubCommand("resolve", [REPO, "delete"], r.config, r.deps)).toBe(0);
		expect(r.chainNow().deleteCleared).toBeDefined();
	});

	it("with the repo gone, says an earlier scrub's delete finished and changes nothing", async () => {
		const r = rig(taken(), null);
		const before = r.bytes();
		await expect(scrubCommand("resolve", [REPO, "delete"], r.config, r.deps)).rejects.toThrow(
			/a delete that an earlier scrub of it sent at .* has finished\..* Nothing was changed\.$/
		);
		expect(r.bytes().equals(before)).toBe(true);
	});
});

describe("reset says what it forgets", () => {
	it("warns about an open DELETE and an open transfer", async () => {
		const sent = iso(T0 - MINUTE);
		const r = rig(chainFixture({ deleteSent: [sent], movedOut: movedPending, transfers: { "node-9": sent } }));
		r.deps.rename = (from, to) => renameSync(from, to);
		expect(await scrubCommand("reset", [], r.config, r.deps)).toBe(0);
		const text = r.logs.join("\n");
		expect(text).toContain(`Warning: a delete of ${REPO} was sent at ${sent} and GitHub didn't confirm it.`);
		expect(text).toContain(`Warning: ${LINE} The broker no longer knows of it.`);
	});
});

describe("the audit log to look at after a delete taken over from an earlier scrub", () => {
	it("doesn't ask for exactly one entry", async () => {
		const sent = iso(T0 - 48 * HOUR);
		const confirmed = iso(T0 - 24 * HOUR);
		const r = rig(chainFixture({ phase: "deleted", delete: { attempted: confirmed, confirmed }, deleteSent: [sent] }), null);
		expect(await scrubCommand("resolve", [REPO, "delete"], r.config, r.deps)).toBe(0);
		const text = r.logs.join("\n");
		expect(text).not.toContain("exactly once");
		expect(text).toContain(`since ${sent}`);
	});
});
