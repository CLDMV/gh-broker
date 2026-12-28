/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-state-fields.test.vitest.mts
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

/** What the scrub state file may hold, field by field: how each is refused, left out and read back. */

import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readScrubFile } from "../src/scrub/store.ts";
import { chain, scrubFixture } from "./helpers/scrub-restore-harness.mts";

const dir = mkdtempSync(join(tmpdir(), "scrub-fields-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Fields = Record<string, unknown>;

const load = (state: unknown) => {
	const path = join(dir, "scrub-state.json");
	writeFileSync(path, JSON.stringify(state));
	return readScrubFile(path);
};

/** Reads the file, writes what was read and reads that: both readings have to be the same. */
const roundTrip = (state: unknown): any => {
	const first = load(state);
	expect(first.why).toBeUndefined();
	expect(first.status).toBe("ok");
	const second = load(first.state);
	expect(second.status).toBe("ok");
	expect(second.state).toStrictEqual(first.state);
	return second.state;
};

const refused = (state: unknown, place: string) => {
	const reading = load(state);
	expect(reading.status).toBe("corrupt");
	expect(reading.why).toBe(`malformed at ${place}`);
};

const WHEN = "2026-01-01T00:00:00.000Z";
const CHAIN = 'scrubs."scrub-1".chains[0]';

const withChain = (over: Fields): unknown => {
	const state = scrubFixture([chain()]);
	Object.assign(state.scrubs["scrub-1"]!.chains[0]!, over);
	return state;
};
const readChain = (over: Fields): Fields => roundTrip(withChain(over)).scrubs["scrub-1"].chains[0];

const lost = { number: 1, node: "node-1", at: WHEN, reason: "gone", unchecked: [] };
const halt = { at: WHEN, reason: "first", kind: "foreign" };

interface ChainRow {
	field: string;
	written: unknown;
	read: unknown;
	wrong: unknown[];
	/** Whether the refusal names the field. */
	named: boolean;
	/** What else the chain needs for the row. */
	beside?: Fields;
}

const same = (field: string, value: unknown, wrong: unknown[], named: boolean, beside?: Fields): ChainRow => ({
	field,
	written: value,
	read: value,
	wrong,
	named,
	...(beside ? { beside } : {})
});

const CHAIN_ROWS: ChainRow[] = [
	same("retry", ["node-1"], ["node-1", [1], null], true),
	same("npmProvenance", true, ["yes", null], false),
	same("ownerType", "User", ["Bot", null], false),
	same(
		"pulls",
		{ "3": { nodeId: "pr-3", number: 3, closed: false, gone: true, more: 1 } },
		[[], { "3": { nodeId: "pr-3", number: -1, closed: false } }, null],
		false
	),
	same("words", { id: "0".repeat(32), count: 1, at: WHEN, approved: null, print: null, more: 1 }, [{ id: "x" }, null], true),
	same("search", { "1": { failed: { node: "node-1", calls: 1 }, more: 1 } }, [{ "1": { failed: { node: 1, calls: 1 } } }, [], null], true),
	{
		field: "switching",
		written: { actions: WHEN, more: 1 },
		read: { actions: WHEN },
		wrong: [{ actions: "later" }, "yes"],
		named: true
	},
	{
		field: "settingsDiff",
		written: { at: WHEN, differs: ["labels"], more: 1 },
		read: { at: WHEN, differs: ["labels"] },
		wrong: [{ at: WHEN, differs: [1] }, { differs: [] }, "none"],
		named: true
	},
	same("deleteSent", [WHEN], [["later"], WHEN, null], false),
	same("deleteCleared", WHEN, ["later", null], false),
	same("transfers", { "node-1": WHEN }, [{ "node-1": "later" }, [], null], false),
	{
		field: "unlocked",
		written: { "1": { reason: null, number: 2, more: 1 }, "3": { reason: "spam" } },
		read: { "1": { reason: null, number: 2 }, "3": { reason: "spam" } },
		wrong: [{ x: { reason: null } }, { "1": { reason: "dull" } }, { "1": { reason: null, number: -1 } }, { "1": null }, [], null],
		named: true
	},
	{
		field: "locks",
		written: { "1": { reason: null, number: 2 } },
		read: { "1": { reason: null } },
		wrong: [{ "1": {} }, { x: { reason: null } }, { "1": null }, [], null],
		named: true
	},
	{
		field: "stranded",
		written: { at: WHEN, count: 1, more: 1 },
		read: { at: WHEN, count: 1 },
		wrong: [{ at: WHEN }, null],
		named: true
	},
	{
		field: "handedOver",
		written: { at: WHEN, from: "one", to: "two", more: 1 },
		read: { at: WHEN, from: "one", to: "two" },
		wrong: [{ at: WHEN, from: "", to: "two" }, null],
		named: true
	},
	same("lost", [{ ...lost, more: 1 }], [[{ number: 1 }], {}, null], true),
	same("confirmed", [{ ...lost, adopted: "node-2", holding: 2, more: 1 }], [[lost], {}, null], true),
	{
		field: "haltMore",
		written: [{ at: WHEN, reason: "second", kind: "squat", more: 1 }],
		read: [{ at: WHEN, reason: "second", kind: "squat" }],
		wrong: ["x", [null], [{ at: WHEN }], null],
		named: false,
		beside: { halt }
	}
];

describe("an optional field of a chain", () => {
	it.each(CHAIN_ROWS)("$field is read back", ({ field, written, read, beside }) => {
		expect(readChain({ ...beside, [field]: written })[field]).toStrictEqual(read);
	});

	it.each(CHAIN_ROWS)("$field may be absent", ({ field, beside }) => {
		expect(Object.keys(readChain({ ...beside }))).not.toContain(field);
	});

	it.each(CHAIN_ROWS)("$field refuses the file when it is wrong", ({ field, wrong, named, beside }) => {
		for (const value of wrong) refused(withChain({ ...beside, [field]: value }), named ? `${CHAIN}.${field}` : CHAIN);
	});

	it.each(["switching", "settingsDiff"])("%s as null is left out", (field) => {
		expect(Object.keys(readChain({ [field]: null }))).not.toContain(field);
	});

	it("is not kept when the table has no such field", () => {
		expect(Object.keys(readChain({ unheardOf: 1 }))).not.toContain("unheardOf");
	});

	it("moves the first further halt up where there is no halt", () => {
		const second = { ...halt, reason: "second" };
		const one = readChain({ halt: null, haltMore: [halt] });
		expect(one.halt).toStrictEqual(halt);
		expect(Object.keys(one)).not.toContain("haltMore");
		expect(readChain({ halt: null, haltMore: [halt, second] })).toMatchObject({ halt, haltMore: [second] });
		expect(readChain({ halt: null, haltMore: [] })).toMatchObject({ halt: null, haltMore: [] });
	});
});

describe("a chain with two wrong parts", () => {
	const create = { attempted: WHEN, confirmed: WHEN, attempts: "x" };
	it.each<[string, Fields, string]>([
		["npmProvenance and retry", { npmProvenance: 1, retry: 1 }, ".retry"],
		["retry and the sessions", { retry: 1, sessions: "x" }, ".retry"],
		["the sessions and words", { sessions: "x", words: 1 }, ""],
		["npmProvenance and words", { npmProvenance: 1, words: 1 }, ""],
		["pulls and words", { pulls: 1, words: 1 }, ""],
		["words and search", { words: 1, search: 1 }, ".words"],
		["words and the destruction set", { words: 1, destructionSet: "x" }, ".words"],
		["the destruction set and switching", { destructionSet: "x", switching: 1 }, ""],
		["switching and settingsDiff", { switching: 1, settingsDiff: 1 }, ".switching"],
		["settingsDiff and the npm ack", { settingsDiff: 1, npmAck: "x" }, ".settingsDiff"],
		["the secret access and unlocked", { secretAccess: "x", unlocked: 1 }, ".secretAccess"],
		["transfers and unlocked", { transfers: 1, unlocked: 1 }, ""],
		["unlocked and locks", { unlocked: 1, locks: 1 }, ".unlocked"],
		["locks and stranded", { locks: 1, stranded: 1 }, ".locks"],
		["the create attempts and stranded", { create, stranded: 1 }, ""],
		["stranded and handedOver", { stranded: 1, handedOver: 1 }, ".stranded"],
		["lost and confirmed", { lost: 1, confirmed: 1 }, ".lost"],
		["confirmed and haltMore", { confirmed: 1, haltMore: 1 }, ".confirmed"]
	])("%s: the refusal is the earlier one's", (_name, over, at) => {
		refused(withChain(over), `${CHAIN}${at}`);
	});
});

const destructionSet = {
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
	watchers: 0
};
const bound = { session: "s", connectionId: "c", tokenHash: "h", createdAt: WHEN, expiresAt: WHEN, agent: "a" };
const item = { id: 1, name: "example-org/repo", destructionSet };
const KINDS: Record<string, Fields> = {
	open: { scrubId: "scrub-1", budgets: { issues: 1 }, sessionLengthSeconds: 10, continuation: false, globalShare: 1.5, destructionSet },
	delete: { issueCount: 0, npmProvenance: false, destructionSet },
	npm_ack: { packages: ["one"], destructionSet },
	batch: { step: "open", scrubId: "scrub-1", items: [item] }
};

const withReservation = (kind: string, over: Fields): unknown => ({
	...scrubFixture([]),
	reservation: { id: "r-1", kind, owner: "example-org", repo: "repo", repoId: 1, ...bound, ...KINDS[kind], ...over }
});
const readReservation = (kind: string, over: Fields): any => roundTrip(withReservation(kind, over)).reservation;

/** The two places an item stands: in a batch's reservation and in the grant. */
const ITEMS: Array<{ where: string; place: string; state: (over: Fields) => unknown; read: (state: any) => Fields }> = [
	{
		where: "a reserved item",
		place: "reservation",
		state: (over) => withReservation("batch", { items: [{ ...item, ...over }] }),
		read: (state) => state.reservation.items[0]
	},
	{
		where: "a granted item",
		place: "grants[0]",
		state: (over) => ({
			...scrubFixture([]),
			grants: [{ grantId: "g-1", step: "open", scrubId: "scrub-1", ...bound, items: [{ ...item, status: "ready", ...over }] }]
		}),
		read: (state) => state.grants[0].items[0]
	}
];

/** An approval's field: what is written, what is read from that, and what refuses the file. */
type ApprovalRow = [field: string, written: unknown, read: unknown, wrong: unknown[]];
const said: ApprovalRow = ["said", { pulls: [1], more: 1 }, { pulls: [1], more: 1 }, [{ pulls: ["1"] }, null]];
const npm: ApprovalRow = ["npm", { note: "n", more: 1 }, { note: "n" }, [{ note: "" }, "n", null]];
const pulls: ApprovalRow = [
	"pulls",
	{ saved: 1, open: [2], more: 1 },
	{ saved: 1, open: [2], more: 1 },
	[{ saved: -1, open: [] }, { saved: 1 }, null]
];
const ITEM_ROWS: ApprovalRow[] = [
	["budgets", { issues: 1 }, { issues: 1 }, [{ issues: -1 }, [], null]],
	["sessionLengthSeconds", 5, 5, [-1, "5", null]],
	["globalShare", 0.5, 0.5, [0, -1, "1", null]],
	["issueCount", 0, 0, [1.5, -1, null]],
	["npmProvenance", true, true, ["true", null]],
	npm,
	pulls,
	["packages", ["one"], ["one"], [[1], "one", null]],
	["takenAt", "2026-12-01T12:00:00.000Z", "2026-12-01T12:00:00.000Z", [1, null]],
	said
];

describe.each(ITEMS)("$where", ({ place, state, read }) => {
	const readItem = (over: Fields): Fields => read(roundTrip(state(over)));

	it.each(ITEM_ROWS)("reads %s back", (field, written, expected) => {
		expect(readItem({ [field]: written })[field]).toStrictEqual(expected);
	});

	it.each(ITEM_ROWS)("may be without %s", (field) => {
		expect(Object.keys(readItem({}))).not.toContain(field);
	});

	it.each(ITEM_ROWS)("refuses the file for a wrong %s", (field, _written, _expected, wrong) => {
		for (const value of wrong) refused(state({ [field]: value }), place);
	});
});

describe("what only one of the two items has", () => {
	const [reserved, granted] = ITEMS;

	it("is a granted item's reason", () => {
		expect(granted!.read(roundTrip(granted!.state({ reason: "halted" })))["reason"]).toBe("halted");
		expect(Object.keys(granted!.read(roundTrip(granted!.state({}))))).not.toContain("reason");
		refused(granted!.state({ reason: 1 }), "grants[0]");
		refused(granted!.state({ reason: null }), "grants[0]");
	});

	it("is not looked at in a reserved item", () => {
		const read = reserved!.read(roundTrip(reserved!.state({ reason: 1, status: 1 })));
		expect(Object.keys(read)).not.toContain("reason");
		expect(Object.keys(read)).not.toContain("status");
	});
});

/** Each kind's optional fields: all have `spentAt` and `said`, a delete two more. */
const spentAt: ApprovalRow = ["spentAt", WHEN, WHEN, ["later", null]];
const RESERVATION_ROWS: Array<[string, ...ApprovalRow]> = [
	...Object.keys(KINDS).flatMap((kind): Array<[string, ...ApprovalRow]> => [
		[kind, ...spentAt],
		[kind, ...said]
	]),
	["delete", ...npm],
	["delete", ...pulls]
];

describe("an optional field of a reservation", () => {
	it.each(RESERVATION_ROWS)("of %s: %s is read back", (kind, field, written, expected) => {
		expect(readReservation(kind, { [field]: written })[field]).toStrictEqual(expected);
	});

	it.each(RESERVATION_ROWS)("of %s: %s may be absent", (kind, field) => {
		expect(Object.keys(readReservation(kind, {}))).not.toContain(field);
	});

	it.each(RESERVATION_ROWS)("of %s: a wrong %s refuses the file", (kind, field, _written, _expected, wrong) => {
		for (const value of wrong) refused(withReservation(kind, { [field]: value }), "reservation");
	});

	it.each(["open", "npm_ack", "batch"])("of a delete is not looked at for %s", (kind) => {
		const read = readReservation(kind, { npm: 1, pulls: 1, issueCount: "x", npmProvenance: "x" });
		for (const field of ["npm", "pulls", "issueCount", "npmProvenance"]) expect(Object.keys(read)).not.toContain(field);
	});
});

describe("a field a reservation's kind demands", () => {
	it.each<[string, string, unknown]>([
		["open", "budgets", { issues: -1 }],
		["open", "sessionLengthSeconds", -1],
		["open", "globalShare", 0],
		["delete", "issueCount", -1],
		["delete", "npmProvenance", "no"],
		["npm_ack", "packages", [1]]
	])("%s refuses the file without %s or with a wrong one", (kind, field, wrong) => {
		expect(readReservation(kind, {})[field]).toStrictEqual(KINDS[kind]![field]);
		// JSON leaves out a field that is undefined.
		refused(withReservation(kind, { [field]: undefined }), "reservation");
		refused(withReservation(kind, { [field]: wrong }), "reservation");
	});
});
