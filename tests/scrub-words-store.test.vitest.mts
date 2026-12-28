/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-words-store.test.vitest.mts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** The file a scrub's word list is in (#536). */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OtpGate } from "../src/otp/gate.ts";
import { base32Encode } from "../src/otp/totp.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { createScrub } from "../src/scrub/setup.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { ScrubStore } from "../src/scrub/store.ts";
import { chainFixture, iso, T0 } from "./scrub-batch-harness.mjs";

// A path held in a variable: on a source without the module the rows fail on their own assertions.
const MODULE = "../src/scrub/words-store.ts";
const words: any = await import(/* @vite-ignore */ MODULE).catch(() => undefined);

const LIST = ["example-host", "10.0.0.5"];
/** A name of the store's own form that no chain names. */
const UNNAMED = `${"f".repeat(32)}-11-${"f".repeat(32)}.json`;
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	vi.restoreAllMocks();
});

/** A store with one chain, and the steps the rows take on it. */
function setup(over: Record<string, unknown> = {}) {
	const dir = mkdtempSync(join(tmpdir(), "scrub-words-"));
	dirs.push(dir);
	const path = join(dir, "scrub-state.json");
	const store = new ScrubStore(path, () => T0);
	const state = (): any => {
		const read = store.read();
		if (!read.ok) throw new Error("the state doesn't read");
		return read.state;
	};
	const chains = (list: unknown[]): void => {
		const scrubs = { "scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock: null, chains: list } };
		store.write({ ...state(), scrubs });
	};
	chains([chainFixture(over)]);
	const chain = (): any => state().scrubs["scrub-1"].chains[0];
	const change = (more: Record<string, unknown>): void => chains([{ ...chain(), ...more }]);
	const send = (list: string[], reason?: string): any =>
		words?.takeWords(
			store,
			state(),
			"scrub-1",
			chain(),
			{ words: list, ...(reason ? { reason } : {}) },
			{ now: T0, cooldownUntilMs: T0 + 1 }
		);
	const folder = join(dir, "words");
	const files = (): string[] => (existsSync(folder) ? readdirSync(folder) : []);
	const read = (id: string): any => words?.readList(path, "scrub-1", 11, id);
	/** Approves the list the chain holds, as the delete's code will. */
	const approve = (): void => {
		const held = chain().words;
		change({ words: { ...held, approved: iso(T0), print: words?.listPrint(chain().nonce, read(held.id)) } });
	};
	return { dir, path, store, state, chain, change, send, approve, folder, files, read };
}

/** This chain's own delete, sent and not answered. */
const DELETE_SENT = { deleteSent: [iso(T0)], delete: { attempted: iso(T0), confirmed: null } };
/** An unanswered delete an ended chain of the repo left to this one, which sent none yet. */
const TAKEN_OVER = { deleteSent: [iso(T0 - 1_000)] };

describe("a saved list (#536)", () => {
	it("is a 0600 file in a 0700 folder, and the state holds no word", () => {
		const t = setup();
		t.send(LIST);
		const held = t.chain().words;
		expect(held).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/), count: 2, at: iso(T0), approved: null, print: null });
		expect(statSync(t.folder).mode & 0o777).toBe(0o700);
		expect(t.files()).toHaveLength(1);
		expect(statSync(join(t.folder, t.files()[0]!)).mode & 0o777).toBe(0o600);
		expect(t.files()[0]).toMatch(new RegExp(`^[0-9a-f]{32}-11-${held.id}\\.json$`));
		expect(t.read(held.id)).toEqual({ words: LIST });
		for (const word of LIST) expect(readFileSync(t.path, "utf8")).not.toContain(word);
	});

	it("keeps the reason of an empty list", () => {
		const t = setup();
		t.send([], "only build output is removed");
		expect(t.read(t.chain().words.id)).toEqual({ words: [], reason: "only build output is removed" });
	});

	it("isn't written again for the same words in another order", () => {
		const t = setup();
		t.send(LIST);
		const before = t.chain().words;
		expect(before).toBeDefined();
		t.send([...LIST].reverse());
		expect(t.chain().words).toEqual(before);
	});

	it("replaced before the delete leaves only the new file", () => {
		const t = setup();
		t.send(LIST);
		const before = t.chain().words.id;
		t.send(["other-name"]);
		expect(t.chain().words.id).not.toBe(before);
		expect(t.files()).toHaveLength(1);
		expect(t.read(t.chain().words.id)).toEqual({ words: ["other-name"] });
	});

	it("that doesn't read gives nothing, and no error holds its text", () => {
		const t = setup();
		t.send(LIST);
		writeFileSync(join(t.folder, t.files()[0]!), '{"words":["example-host"');
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(words ? t.read(t.chain().words.id) : "no module").toBeUndefined();
		expect(log).not.toHaveBeenCalled();
	});
});

describe("another list (#536)", () => {
	const reservation = (spent: boolean) => ({
		id: "res-1",
		kind: "delete",
		scrubId: "scrub-1",
		session: "sess-1",
		repoId: 11,
		expiresAt: iso(T0 + 600_000),
		...(spent ? { spentAt: iso(T0) } : {})
	});
	const reserve = (t: ReturnType<typeof setup>, spent: boolean): void => {
		t.store.write({ ...t.state(), reservation: reservation(spent) as never });
	};

	it("voids a delete reservation that waits for its code", () => {
		const t = setup();
		t.send(LIST);
		reserve(t, false);
		t.send(["other-name"]);
		expect(t.state().reservation).toBeNull();
		expect(t.state().cooldownUntilMs).toBe(T0 + 1);
	});

	it("is refused while a delete's code is in use, and changes nothing", () => {
		const t = setup();
		t.send(LIST);
		reserve(t, true);
		const before = t.chain().words;
		expect(() => t.send(["other-name"])).toThrow(/in flight/);
		expect(t.chain().words).toEqual(before);
		expect(t.files()).toHaveLength(1);
	});

	it("after the delete is a proposal, and the approved list stays", () => {
		const t = setup();
		t.send(LIST);
		t.approve();
		t.change(DELETE_SENT);
		const approved = t.chain().words;
		t.send([...LIST, "other-name"]);
		expect(t.chain().words).toEqual({ ...approved, proposed: { id: expect.any(String), count: 3, at: iso(T0) } });
		expect(t.read(approved.id)).toEqual({ words: LIST });
		expect(t.read(t.chain().words.proposed.id)).toEqual({ words: [...LIST, "other-name"] });
		expect(t.files()).toHaveLength(2);
	});

	it("after the delete is refused with an approved word missing", () => {
		const t = setup();
		t.send(LIST);
		t.approve();
		t.change(DELETE_SENT);
		const before = t.chain().words;
		let refusal = "";
		try {
			t.send(["example-host", "other-name"]);
		} catch (err) {
			refusal = String(err);
		}
		expect(refusal).toMatch(/every approved word has to stay/);
		for (const word of ["example-host", "other-name", "10.0.0.5"]) expect(refusal).not.toContain(word);
		expect(t.chain().words).toEqual(before);
	});

	it("after a delete without an approved list is the chain's list", () => {
		const t = setup(DELETE_SENT);
		t.send(LIST);
		expect(t.chain().words).toMatchObject({ count: 2, approved: null });
	});
});

describe("an approved list whose file is lost (#536)", () => {
	const lost = () => {
		const t = setup();
		t.send(LIST);
		t.approve();
		rmSync(t.folder, { recursive: true });
		return t;
	};

	it("refuses a shorter one", () => {
		const t = lost();
		expect(() => t.send(["example-host"])).toThrow(/send the approved list again/);
		expect(t.files()).toEqual([]);
	});

	it("takes the same one under the same id", () => {
		const t = lost();
		const held = t.chain().words;
		t.send([...LIST].reverse());
		expect(t.chain().words).toEqual(held);
		expect(t.read(held.id)).toEqual({ words: [...LIST].reverse() });
	});

	it("counts a file with other words as lost", () => {
		const t = setup();
		t.send(LIST);
		t.approve();
		writeFileSync(join(t.folder, t.files()[0]!), JSON.stringify({ words: ["example-host"] }));
		expect(() => t.send(["example-host"])).toThrow(/send the approved list again/);
	});
});

describe("which delete is the chain's own (#536)", () => {
	const reservation = (spent: boolean) => ({
		id: "res-1",
		kind: "delete",
		scrubId: "scrub-1",
		session: "sess-1",
		repoId: 11,
		expiresAt: iso(T0 + 600_000),
		...(spent ? { spentAt: iso(T0) } : {})
	});
	const waiting = (over: Record<string, unknown>, spent: boolean, approved: boolean) => {
		const t = setup();
		t.send(LIST);
		if (approved) t.approve();
		t.change(over);
		t.store.write({ ...t.state(), reservation: reservation(spent) as never });
		return t;
	};

	it.each([false, true])("a delete taken over isn't: another list voids what waits (approved: %s)", (approved) => {
		const t = waiting(TAKEN_OVER, false, approved);
		expect(() => t.send(["other-name"])).not.toThrow();
		expect(t.state().reservation).toBeNull();
		expect(t.chain().words).toMatchObject({ count: 1, approved: null });
		expect(t.chain().words.proposed).toBeUndefined();
	});

	it("a delete taken over isn't: another list is refused while a code is used", () => {
		const t = waiting(TAKEN_OVER, true, false);
		expect(() => t.send(["other-name"])).toThrow(/in flight/);
		expect(t.chain().words.count).toBe(2);
	});

	it("its own, without an approved list: another list voids what waits for a further try", () => {
		const t = waiting(DELETE_SENT, false, false);
		t.send(["other-name"]);
		expect(t.state().reservation).toBeNull();
	});
});

describe("the list in force (#536)", () => {
	const inForce = (t: ReturnType<typeof setup>): unknown => words?.wordsInForce(t.chain())?.id;
	const sent = (over: Record<string, unknown> = {}) => {
		const t = setup();
		t.send(LIST);
		t.change(over);
		return t;
	};

	it("is none when none was sent", () => {
		expect(words ? inForce(setup()) : "no module").toBeUndefined();
	});

	it.each([
		["before the delete", {}],
		["beside a delete taken over", TAKEN_OVER]
	])("is the one sent last, %s", (_what, over) => {
		const t = sent(over);
		expect(inForce(t)).toBe(t.chain().words.id);
	});

	it("is the approved one, also with a proposal beside it", () => {
		const t = sent();
		t.approve();
		const approved = t.chain().words.id;
		expect(approved).toBeDefined();
		expect(inForce(t)).toBe(approved);
		t.change(DELETE_SENT);
		t.send([...LIST, "other-name"]);
		expect(inForce(t)).toBe(approved);
	});

	it("is none after the chain's own delete without an approved list", () => {
		expect(words ? inForce(sent(DELETE_SENT)) : "no module").toBeUndefined();
	});
});

describe("an approved list and its proposal (#536)", () => {
	const proposed = () => {
		const t = setup();
		t.send(LIST);
		t.approve();
		t.change(DELETE_SENT);
		t.send([...LIST, "other-name"]);
		return t;
	};

	it("sending the approved list again takes the proposal back", () => {
		const t = proposed();
		t.send(LIST);
		expect(t.chain().words.proposed).toBeUndefined();
		expect(t.files()).toHaveLength(1);
	});

	it("a lost approved file is refused although the proposal's is there", () => {
		const t = proposed();
		rmSync(
			join(
				t.folder,
				t.files().find((f) => f.endsWith(`-${t.chain().words.id}.json`))!
			)
		);
		expect(() => t.send([...LIST, "other-name"])).toThrow(/send the approved list again/);
	});

	it("an empty list with another reason is another list", () => {
		const t = setup();
		t.send([], "only build output is removed");
		t.approve();
		const before = t.chain().words.id;
		t.send([], "nothing personal in it");
		expect(t.chain().words.id).not.toBe(before);
		expect(t.read(t.chain().words.id)).toEqual({ words: [], reason: "nothing personal in it" });
	});

	it("a lost empty list is only taken back with its reason", () => {
		const t = setup();
		t.send([], "only build output is removed");
		t.approve();
		rmSync(t.folder, { recursive: true });
		expect(() => t.send([], "nothing personal in it")).toThrow(/send the approved list again/);
	});

	it("the state doesn't read with a proposal beside a list nobody approved", () => {
		const t = setup();
		t.send(LIST);
		const held = t.chain().words;
		t.change({ words: { ...held, proposed: { id: held.id, count: 2, at: iso(T0) } } });
		expect(new ScrubStore(t.path, () => T0).read().ok).toBe(false);
	});

	it.each(["with its scrub", "from its scrub"])("a chain that is gone %s takes no list", (how) => {
		const t = setup();
		const chain = t.chain();
		const { scrubs } = t.state();
		t.store.write({ ...t.state(), scrubs: how === "with its scrub" ? {} : { "scrub-1": { ...scrubs["scrub-1"], chains: [] } } });
		expect(() => words.takeWords(t.store, t.state(), "scrub-1", chain, { words: LIST }, { now: T0, cooldownUntilMs: T0 })).toThrow(
			/not on record/
		);
	});
});

describe("the clean-up of lists (#536)", () => {
	it("leaves a file that isn't one of its own", () => {
		const t = setup();
		t.send(LIST);
		writeFileSync(join(t.folder, "notes.txt"), "x");
		t.send(["other-name"]);
		expect(words ? t.files() : []).toContain("notes.txt");
	});

	it("goes on past one it can't remove", () => {
		const t = setup();
		t.send(LIST);
		// Sorted before the other one, and a folder, which unlink refuses.
		mkdirSync(join(t.folder, `${"0".repeat(32)}-11-${"0".repeat(32)}.json`));
		writeFileSync(join(t.folder, UNNAMED), "x");
		vi.spyOn(console, "error").mockImplementation(() => {});
		t.store.dropUnusedWords?.();
		expect(words ? t.files() : [UNNAMED]).not.toContain(UNNAMED);
	});

	it("removes what a broken save left", () => {
		const t = setup();
		t.send(LIST);
		const left = `.${UNNAMED}.0123456789abcdef.tmp`;
		writeFileSync(join(t.folder, left), "x");
		t.store.dropUnusedWords?.();
		expect(words ? t.files() : [left]).not.toContain(left);
	});

	it.each(["finished", "aborted"])("removes the file when the chain is %s", (phase) => {
		const t = setup();
		t.send(LIST);
		t.change({ phase, finishedAt: iso(T0), abortedAt: iso(T0) });
		expect(words ? t.files() : "no module").toEqual([]);
	});

	it("removes the files of chains a root command took out", () => {
		const t = setup();
		t.send(LIST);
		writeScrubFile(t.path, { ...t.state(), scrubs: {} }, { uid: process.getuid!(), gid: process.getgid!() });
		expect(words ? t.files() : "no module").toEqual([]);
	});

	it("leaves a file written under the lock it can't get, and takes it afterwards", () => {
		const t = setup();
		t.send(LIST);
		writeFileSync(join(t.folder, UNNAMED), "x");
		vi.spyOn(console, "error").mockImplementation(() => {});
		// Held by a process that runs; a lock with this one's own number would count as left behind.
		symlinkSync("1:other", `${t.path}.lock`);
		t.store.dropUnusedWords?.();
		expect(t.files()).toContain(UNNAMED);
		rmSync(`${t.path}.lock`);
		t.store.dropUnusedWords?.();
		expect(t.files()).toHaveLength(words ? 1 : 0);
	});

	it("keeps the old list when the state can't be saved, and takes the new file later", () => {
		const t = setup();
		t.send(LIST);
		const state = t.state();
		const chain = t.chain();
		const before = chain.words.id;
		writeFileSync(t.path, `${readFileSync(t.path, "utf8")}\n`);
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(() => words?.takeWords(t.store, state, "scrub-1", chain, { words: ["other-name"] }, { now: T0, cooldownUntilMs: T0 })).toThrow(
			/changed since it was last read/
		);
		expect(t.chain().words.id).toBe(before);
		expect(t.files()).toHaveLength(2);
		t.store.dropUnusedWords?.();
		expect(t.files()).toHaveLength(1);
		expect(t.read(before)).toEqual({ words: LIST });
	});

	it("removes nothing while the state can't be read", () => {
		const t = setup();
		t.send(LIST);
		writeFileSync(t.path, "{broken");
		vi.spyOn(console, "error").mockImplementation(() => {});
		t.store.dropUnusedWords?.();
		expect(t.files()).toHaveLength(words ? 1 : 0);
	});
});

describe("the clean-up at the daemon's start (#536)", () => {
	it("removes a list no chain names, and keeps the named one", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		const t = setup();
		t.send(LIST);
		const named = t.files();
		// Left by a save that never reached the state, with no save after it.
		writeFileSync(join(t.folder, UNNAMED), "x");
		const config: any = {
			otp: { seed: "cred:otp-seed", statePath: join(t.dir, "otp-state.json") },
			scrub: {
				agents: ["repo"],
				credential: "cred:scrub-pat",
				otpSeed: "cred:scrub-seed",
				holdingRepo: "example-org/holding",
				protectedRepos: ["example-org/holding"]
			}
		};
		const seed = base32Encode(Buffer.from("12345678901234567890", "ascii"));
		const other = base32Encode(Buffer.from("abcdefghijklmnopqrst", "ascii"));
		const secrets: any = { has: () => true, resolve: (ref: string) => (ref === "cred:scrub-seed" ? other : seed) };
		const wiring = await createScrub(config, secrets, async () => 1, { gate: new OtpGate(config, secrets) });
		expect(wiring.problem()).not.toMatch(/seed|OTP|folder/);
		expect(t.files()).toEqual(named);
		expect(words ? t.files() : []).toHaveLength(1);
	});
});
