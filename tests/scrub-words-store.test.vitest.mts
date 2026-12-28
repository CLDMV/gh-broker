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

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { withLock } from "../src/lock.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { ScrubStore } from "../src/scrub/store.ts";
import { chainFixture, iso, T0 } from "./scrub-batch-harness.mjs";

// A path held in a variable: on a source without the module the rows fail on their own assertions.
const MODULE = "../src/scrub/words-store.ts";
const words: any = await import(/* @vite-ignore */ MODULE).catch(() => undefined);

const LIST = ["example-host", "10.0.0.5"];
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
		change({ words: { ...held, approved: iso(T0), print: words?.listPrint(chain().nonce, read(held.id).words) } });
	};
	return { dir, path, store, state, chain, change, send, approve, folder, files, read };
}

const DELETE_SENT = { deleteSent: [iso(T0)] };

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

describe("the clean-up of lists (#536)", () => {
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
		writeFileSync(join(t.folder, "not-yet-named"), "x");
		vi.spyOn(console, "error").mockImplementation(() => {});
		withLock(t.path, 0, () => t.store.dropUnusedWords?.());
		expect(t.files()).toContain("not-yet-named");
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
