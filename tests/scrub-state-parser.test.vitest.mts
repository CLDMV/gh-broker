/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-state-parser.test.vitest.mts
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

/** The scrub state parser refuses a malformed part and says where it is, and a read that fails once isn't remembered (issue #396). */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The file whose next read fails. */
const fault = vi.hoisted(() => ({ read: null as string | null, code: "EIO" }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const readFileSync = ((path: any, ...rest: any[]): any => {
		if (fault.read !== null && String(path) === fault.read) {
			fault.read = null;
			throw Object.assign(new Error(`${fault.code}: failed`), { code: fault.code });
		}
		return (real.readFileSync as any)(path, ...rest);
	}) as typeof real.readFileSync;
	return { ...real, readFileSync, default: { ...real, readFileSync } };
});

const { ScrubStore, readScrubFile } = await import("../src/scrub/store.ts");
const { ScrubService } = await import("../src/scrub/service.ts");
const { createScrub } = await import("../src/scrub/setup.ts");
const { scrubCommand } = await import("../src/cli/scrub.ts");
const { harness, chainFixture, cleanHarnessDirs } = await import("./scrub-batch-harness.mts");

const ROOT = join(process.cwd(), "tmp", "scrub-state-parser-tests");
mkdirSync(ROOT, { recursive: true });
let n = 0;
const casePath = (): string => join(mkdtempSync(join(ROOT, `case-${n++}-`)), "scrub-state.json");

beforeEach(() => {
	fault.read = null;
	fault.code = "EIO";
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
afterAll(cleanHarnessDirs);

const AT = "2026-12-01T12:00:00.000Z";
const HIDE = "value-that-stays-hidden";

/** A chain with every part the parser checks here filled in. */
const chain = (): Record<string, any> => ({
	oldId: 11,
	oldName: "example-org/repo",
	newId: 42,
	maxNumber: 7,
	agent: "repo",
	phase: "created",
	nextNumber: 1,
	offset: 0,
	sessions: [],
	snapshot: null,
	destructionSet: null,
	npmAck: null,
	delete: { attempted: AT, confirmed: AT },
	create: { attempted: AT, confirmed: AT },
	movedOut: {},
	halt: {
		at: AT,
		reason: "a batch item was refused",
		kind: "batch-refused",
		grantId: "grant-1",
		item: "example-org/repo (id 11)"
	},
	claim: null,
	nonce: "nonce-1",
	rebuilt: {},
	placeholders: ["I_placeholder"],
	foreign: [],
	restoreKinds: {},
	waivedItems: { labels: [{ item: "bug", reason: "gone", by: "root" }] },
	restoreFailures: { labels: [{ item: "bug", status: 404, kind: "mapping" }] },
	secretAccess: { at: AT, done: [{ kind: "actions", name: "NAME", gone: false }] },
	onboarding: { workflow: "onboard.yml", repo: "example-org/infra", runId: null, bound: false, dispatchedAt: AT },
	dispatches: [],
	settingsDiffAt: AT,
	finishedAt: null,
	abortedAt: null,
	stepsAccepted: []
});

const file = (): Record<string, any> => ({
	version: 1,
	clockFloorMs: 1000,
	cooldownUntilMs: 0,
	reservation: null,
	grants: [],
	scrubs: {
		"scrub-1": {
			scrubId: "scrub-1",
			tokenHash: "hash",
			holdingLock: { scrubId: "scrub-1", acquiredAt: AT, user: "repo" },
			chains: [chain()]
		}
	}
});

const saved = (content: unknown): string => {
	const path = casePath();
	writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
	return path;
};

const CHAIN = 'scrubs."scrub-1".chains[0]';

describe("a malformed part rejects the file and is named with its place", () => {
	const rows: Array<[string, (c: Record<string, any>) => void, string]> = [
		["waived items that are no map", (c) => (c.waivedItems = HIDE), "waivedItems"],
		["a waived kind that is no list", (c) => (c.waivedItems = { labels: HIDE }), "waivedItems.labels"],
		["a waived item without a reason", (c) => (c.waivedItems = { labels: [{ item: HIDE }] }), "waivedItems.labels[0]"],
		["a wrong by", (c) => (c.waivedItems.labels[0].by = HIDE), "waivedItems.labels[0].by"],
		["restore failures that are no map", (c) => (c.restoreFailures = HIDE), "restoreFailures"],
		["a restore failure without a status", (c) => (c.restoreFailures.labels = [{ item: HIDE }]), "restoreFailures.labels[0]"],
		["a wrong kind", (c) => (c.restoreFailures.labels[0].kind = HIDE), "restoreFailures.labels[0].kind"],
		["a long key", (c) => (c.restoreFailures = { [HIDE.repeat(3)]: HIDE }), "restoreFailures.?"],
		["a malformed secret access", (c) => (c.secretAccess = { at: AT, done: HIDE }), "secretAccess"],
		["a gone that is no boolean", (c) => (c.secretAccess.done[0].gone = HIDE), "secretAccess.done[0]"],
		["a malformed onboarding", (c) => (c.onboarding = { workflow: HIDE }), "onboarding"],
		["a placeholder that is no text", (c) => c.placeholders.push({ id: HIDE }), "placeholders[1]"],
		["a settings diff time that is no text", (c) => (c.settingsDiffAt = 1), "settingsDiffAt"],
		["a finish time that is no text", (c) => (c.finishedAt = 1), "finishedAt"],
		["an abort time that is no text", (c) => (c.abortedAt = 1), "abortedAt"]
	];
	it.each(rows)("%s", (_name, break_, place) => {
		const content = file();
		break_(content.scrubs["scrub-1"].chains[0]);
		const reading = readScrubFile(saved(content));
		expect(reading.status).toBe("corrupt");
		expect(reading.why).toBe(`malformed at ${CHAIN}.${place}`);
	});

	it.each([
		["a chain", (f: Record<string, any>) => (f.scrubs["scrub-1"].chains[0].nonce = ""), CHAIN],
		["a scrub", (f: Record<string, any>) => (f.scrubs["scrub-1"].tokenHash = 1), 'scrubs."scrub-1"'],
		["a reservation", (f: Record<string, any>) => (f.reservation = { id: HIDE }), "reservation"],
		["a grant", (f: Record<string, any>) => (f.grants = [{ grantId: HIDE }]), "grants[0]"],
		["a queued line", (f: Record<string, any>) => (f.manual = [{ line: HIDE }]), "manual[0]"]
	])("names %s the older checks refuse", (_name, break_, place) => {
		const content = file();
		break_(content);
		expect(readScrubFile(saved(content)).why).toBe(`malformed at ${place}`);
	});

	it("never quotes a file that is not JSON", () => {
		expect(readScrubFile(saved(HIDE)).why).toBe("not JSON");
	});

	it("says the place in the log and in import's refusal", async () => {
		const content = file();
		content.scrubs["scrub-1"].chains[0].finishedAt = 1;
		const path = saved(content);
		new ScrubStore(path).read();
		expect(
			vi
				.mocked(console.error)
				.mock.calls.map((c) => String(c[0]))
				.join("\n")
		).toContain(`malformed at ${CHAIN}.finishedAt`);
		const deps = { log: () => {}, error: () => {}, now: () => 1000, readStore: (p: string) => readScrubFile(p) };
		const config = { otp: { statePath: join(dirname(casePath()), "otp-state.json") } };
		await expect(scrubCommand("import", [path], config as never, deps as never)).rejects.toThrow(`It is malformed at ${CHAIN}.finishedAt.`);
	});

	it("loads a file without the optional parts", () => {
		const content = file();
		const c = content.scrubs["scrub-1"].chains[0];
		for (const key of ["waivedItems", "restoreFailures", "secretAccess", "onboarding", "settingsDiffAt", "finishedAt", "abortedAt"])
			delete c[key];
		delete content.scrubs["scrub-1"].holdingLock.user;
		expect(readScrubFile(saved(content)).status).toBe("ok");
	});
});

describe("what is written is read back", () => {
	it("keeps the halt's grant and item and the lock's user, and every other part", () => {
		const reading = readScrubFile(saved(file()));
		expect(reading.status).toBe("ok");
		expect(reading.state.scrubs["scrub-1"]).toEqual(file().scrubs["scrub-1"]);
	});
});

describe("a state file that can't be read right now", () => {
	it("is refused without the reset advice, and read again on the next call", async () => {
		const path = saved(file());
		const service = new ScrubService(new ScrubStore(path));
		const ask = (): Promise<unknown> => service.handle({ action: "help" }, { user: "repo" });
		fault.read = path;
		const message = await ask().then(
			() => "",
			(err: Error) => err.message
		);
		expect(message).toBe("scrub is unavailable: its state file could not be read just now (EIO). Nothing was run; try again.");
		await expect(ask()).resolves.toBeTruthy();
	});

	it("is not written over by a state read before", () => {
		const path = saved(file());
		const store = new ScrubStore(path);
		const read = store.read();
		if (!read.ok) throw new Error("no state");
		writeFileSync(path, JSON.stringify({ ...file(), cooldownUntilMs: 99 }));
		fault.read = path;
		expect(store.read().ok).toBe(false);
		expect(() => store.write(read.state)).toThrow(/changed since it was last read/);
		expect(readScrubFile(path).state.cooldownUntilMs).toBe(99);
	});

	it("leaves scrub up at start, and the first call that reads ends the grants from before", async () => {
		const grant = {
			grantId: "grant-1",
			step: "delete",
			scrubId: "scrub-1",
			session: "sess-1",
			connectionId: "c1a2b3c4d5e6f7a8",
			tokenHash: "hash",
			createdAt: AT,
			expiresAt: "2030-01-01T00:00:00.000Z",
			agent: "repo",
			items: []
		};
		const path = saved({ ...file(), grants: [grant] });
		fault.read = path;
		const config = {
			scrub: {
				agents: ["repo"],
				credential: "cred:scrub-pat",
				otpSeed: "cred:scrub-seed",
				holdingRepo: "example-org/scrub-holding",
				protectedRepos: ["example-org/scrub-holding"]
			},
			otp: { seed: "cred:otp-seed", statePath: join(dirname(path), "otp-state.json") }
		};
		const secrets = { has: () => true, resolve: (ref: string) => (ref === "cred:otp-seed" ? "B" : "A").repeat(32) };
		const wiring = await createScrub(config as never, secrets as never, (async () => 1) as never, {
			resolveLogin: async () => "repo-scrub"
		});
		await wiring.settleIds();
		await wiring.service!.handle({ action: "session_status" }, { user: "repo" });
		expect(readScrubFile(path).state.grants[0]!.revoked).toBe("connection");
	});
});

describe("a place and a reason for every refusal", () => {
	it.each([
		["version", 2],
		["clockFloorMs", HIDE],
		["cooldownUntilMs", -1],
		["scrubs", []],
		["grants", {}],
		["manual", {}]
	] as Array<[string, unknown]>)("names %s at the top level", (name, value) => {
		expect(readScrubFile(saved({ ...file(), [name]: value })).why).toBe(`malformed at ${name}`);
	});

	it("tells two scrubs with long ids apart by their position", () => {
		const content = file();
		const long = HIDE.repeat(3);
		content.scrubs = { ...content.scrubs, [long]: { scrubId: long } };
		expect(readScrubFile(saved(content)).why).toBe("malformed at scrubs[1]");
	});

	it("says that a file without permission is not readable", () => {
		const path = saved(file());
		fault.read = path;
		fault.code = "EACCES";
		expect(readScrubFile(path).why).toBe("not readable (EACCES)");
	});
});

describe("a read that fails", () => {
	const lines = (): string[] =>
		vi
			.mocked(console.error)
			.mock.calls.map((c) => String(c[0]))
			.filter((l) => /could not be read \(EIO\)/.test(l));

	it("is logged once, and again after a read that worked", () => {
		const path = saved(file());
		const store = new ScrubStore(path);
		for (let i = 0; i < 2; i++) {
			fault.read = path;
			store.read();
		}
		expect(lines()).toHaveLength(1);
		expect(lines()[0]).toContain(path);
		expect(store.read().ok).toBe(true);
		writeFileSync(path, `${JSON.stringify(file())}\n`);
		fault.read = path;
		store.read();
		expect(lines()).toHaveLength(2);
	});

	it("is not taken for an empty state when the file was moved away between the look and the read", () => {
		const path = saved(file());
		const store = new ScrubStore(path);
		fault.read = path;
		fault.code = "ENOENT";
		expect(store.read()).toMatchObject({ ok: false, busy: "ENOENT" });
		expect(store.read().ok).toBe(true);
	});

	it("after GitHub did the work says that the result was not saved", async () => {
		const h = harness({ chains: [chainFixture()] });
		let looks = 0;
		h.github.allIssues = vi.fn(async () => (looks++ === 0 ? { count: 1, lowest: 4 } : { count: 0, lowest: undefined }));
		h.github.transferIssueToHolding = vi.fn(async () => {
			writeFileSync(h.statePath, `${readFileSync(h.statePath, "utf8")}\n`);
			fault.read = h.statePath;
			return { nodeId: "n", number: 4 };
		});
		const message = await h.call({ action: "issue_transfer_out", scrubToken: "tok-1" }).then(
			() => "ran",
			(err: Error) => err.message
		);
		expect(message).toBe(
			"scrub: its state file could not be read just now (EIO). This call's result was not saved. If it had already sent something to GitHub, that stands; look at session_status before trying again."
		);
	});

	it("is logged again after the file was moved away", () => {
		const path = saved(file());
		const store = new ScrubStore(path);
		fault.read = path;
		store.read();
		rmSync(path);
		expect(store.read().ok).toBe(true);
		writeFileSync(path, JSON.stringify(file()));
		fault.read = path;
		store.read();
		expect(lines()).toHaveLength(2);
	});

	it("refuses a guarded write without advising a reset, and lets the next one pass", async () => {
		const path = saved(file());
		const service = new ScrubService(new ScrubStore(path));
		const write = (): Promise<string | null> => service.guardWrite("create_repository", { name: "unrelated" });
		fault.read = path;
		expect(await write()).toBe("scrub guard: its state file could not be read just now (EIO). Nothing was run; try again.");
		expect(await write()).toBeNull();
	});

	it("says for a file that is malformed after GitHub did the work that the result was not saved", async () => {
		const h = harness({ chains: [chainFixture()] });
		let looks = 0;
		h.github.allIssues = vi.fn(async () => (looks++ === 0 ? { count: 1, lowest: 4 } : { count: 0, lowest: undefined }));
		h.github.transferIssueToHolding = vi.fn(async () => {
			writeFileSync(h.statePath, "{");
			return { nodeId: "n", number: 4 };
		});
		const message = await h.call({ action: "issue_transfer_out", scrubToken: "tok-1" }).then(
			() => "ran",
			(err: Error) => err.message
		);
		expect(message).toContain("This call's result was not saved. If it had already sent something to GitHub, that stands.");
		expect(message).toContain("sudo gh-broker scrub reset");
		expect(message).not.toContain("Nothing was run");
	});
});
