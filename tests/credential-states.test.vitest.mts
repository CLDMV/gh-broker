/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/credential-states.test.vitest.mts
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
 * The one function that says where each credential lives and what is open (#428): one row per state, with
 * its whole output. Nothing here touches the disk.
 */
import { describe, it, expect } from "vitest";
import { about, credentialStates, type Held, type StatesInput, type Store } from "../src/cli/stores.ts";
import type { ConfigLayer } from "../src/cli/config-merge.ts";

const owners = { acme: { read: "cred:acme-read", write: "cred:acme-write" } };
const plain: ConfigLayer = { owners };
const withOtp = { owners, otp: { seed: "cred:otp-seed" } } as ConfigLayer;
const withNpm = { owners, npm: { token: "cred:npm-token" } } as ConfigLayer;
const tokens = { "acme-read": "R", "acme-write": "W" };

const store = (names: Record<string, string | Held> = {}, state: Store["state"] = "fine", reason?: string): Store => ({
	state,
	...(reason === undefined ? {} : { reason }),
	names: new Map(Object.entries(names).map(([n, h]) => [n, typeof h === "string" ? { state: "value", value: h } : h]))
});
const run = (creds: Store, file: Store, over: Partial<StatesInput> = {}, config: ConfigLayer = plain) =>
	credentialStates({
		config,
		deployed: config,
		earlier: true,
		named: undefined,
		given: {},
		stores: { "systemd-creds": creds, file },
		answers: new Map(),
		creates: undefined,
		encrypts: true,
		...over
	});

/** An entry with nothing special about it. */
const usual = {
	need: "required",
	choices: [],
	stops: false,
	has: true,
	cantStart: false,
	broken: false,
	badCopy: false,
	deployedKey: false,
	equal: false,
	left: [],
	dates: { s: undefined, o: undefined }
};
const way = (use: string | undefined, menu: boolean, line: boolean, give: string[] = [], otherFile = false) => ({
	use,
	give,
	otherFile,
	menu,
	line
});

describe("each credential", () => {
	const rows: Array<[string, Parameters<typeof run>, string, object]> = [
		[
			"C1: given in this run",
			[store({ "acme-read": "R" }), store(), { given: { "acme-read": "G" } }],
			"acme-read",
			{ state: "C1", source: "given", value: "G", kept: "R" }
		],
		[
			"C1n: the run creates it",
			[store(tokens), store(), { creates: "npm-token" }, withNpm],
			"npm-token",
			{ need: "optional", state: "C1n", source: "to be created", stops: true }
		],
		[
			"C2: readable, no different copy",
			[store(tokens), store(tokens)],
			"acme-read",
			{ state: "C2", source: "S", value: "R", kept: "R", copy: "R", equal: true }
		],
		[
			"C3: missing, with a copy",
			[store(), store(tokens)],
			"acme-read",
			{ state: "C3", source: "none", copy: "R", choices: ["use", "cancel"], stops: true, has: false, cantStart: true }
		],
		["C4: missing everywhere", [store(), store()], "acme-read", { state: "C4", source: "to be typed", stops: true, cantStart: true }],
		[
			"C5: a key of the deployed config is missing",
			[store(tokens), store(), {}, withOtp],
			"otp-seed",
			{ need: "key", state: "C5", source: "none", choices: ["new", "cancel"], stops: true, has: false, deployedKey: true }
		],
		[
			"C6: a key only the new config names",
			[store(tokens), store(), { deployed: plain }, withOtp],
			"otp-seed",
			{ need: "key", state: "C6", source: "to be made" }
		],
		[
			"C7: an optional one, only as a copy",
			[store(tokens), store({ "npm-token": "T" }), {}, withNpm],
			"npm-token",
			{ need: "optional", state: "C7", source: "none", copy: "T", choices: ["use", "delete", "leave"], stops: true, has: false }
		],
		[
			"C8: different, in the storage in use",
			[store(tokens), store({ "acme-read": "X" })],
			"acme-read",
			{ state: "C8", source: "S", value: "R", kept: "R", copy: "X", choices: ["use", "delete", "leave"] }
		],
		[
			"C8m: different, moving",
			[store({ "acme-read": "X" }), store(tokens), { named: "file" }],
			"acme-read",
			{ state: "C8m", source: "S", value: "R", kept: "R", copy: "X", choices: ["use", "keep", "cancel"] }
		],
		[
			"C9: a name the config doesn't use",
			[store({ ...tokens, old: "x" }), store()],
			"old",
			{ need: "unused", state: "C9", source: "none", kept: "x", has: false }
		],
		[
			"F1: a first install",
			[store(), store(), { deployed: null, earlier: false, named: "systemd-creds" }],
			"acme-read",
			{ state: "F1", source: "to be typed", stops: true, cantStart: true }
		]
	];

	it.each(rows)("%s", (_what, input, name, expected) => {
		expect(run(...input).credentials.find((e) => e.name === name)).toEqual({ ...usual, name, ...expected });
	});

	it("an unusable one in the storage of the run is told apart from a missing one", () => {
		const [entry] = run(store({ "acme-read": { state: "unusable" } }), store()).credentials;
		expect(entry).toMatchObject({ state: "C4", broken: true, cantStart: true });
		expect(run(store(tokens), store({ "acme-read": { state: "unusable" } })).credentials[0]).toMatchObject({ state: "C2", badCopy: true });
	});

	it("a copy isn't offered for deletion when it can't go at once", () => {
		const other = store({ "acme-read": "X" });
		expect(run(store(tokens), other, { named: "file" }).credentials[0]!.choices).not.toContain("delete");
		const broken = store({ "acme-read": "X", "acme-write": { state: "not-text" } });
		expect(run(store(tokens), broken).credentials[0]!.choices).toEqual(["use", "leave"]);
	});

	it("an answer counts until one of its two values differs", () => {
		const creds = store();
		const file = store(tokens);
		const stores = { "systemd-creds": creds, file };
		const answers = new Map([["acme-read", { what: "use" as const, value: "R", about: about(stores, "systemd-creds", "acme-read") }]]);
		expect(run(creds, file, { answers }).credentials[0]).toMatchObject({ source: "answer", value: "R", choices: [], has: true });
		expect(run(creds, store({ "acme-read": "Y" }), { answers }).credentials[0]).toMatchObject({
			source: "none",
			choices: ["use", "cancel"]
		});
	});
});

describe("the storage as a whole", () => {
	it("P2: the config is gone", () => {
		const states = run(store(), store(), { deployed: null });
		expect(states.problems[0]).toEqual({
			id: "P2",
			store: "systemd-creds",
			stops: true,
			// neither storage has the tokens: neither line would go on
			ways: [way("systemd-creds", true, false), way("file", true, false), way("systemd-creds", false, true, ["acme-read", "acme-write"])]
		});
		expect(states.inUse).toBeUndefined();
	});

	it("P2, systemd-creds chosen and empty: not P3", () => {
		const states = run(store(), store(), { deployed: null, named: "systemd-creds" }, withOtp);
		expect(states.problems).toEqual([]);
		expect(states.credentials.map((e) => e.state)).toEqual(["C4", "C4", "C5"]);
	});

	it("P3: the storage in use holds no token", () => {
		expect(run(store(), store(tokens)).problems[0]).toEqual({
			id: "P3",
			store: "systemd-creds",
			stops: true,
			ways: [way("file", true, true), way("systemd-creds", false, true, ["acme-read", "acme-write"], true)]
		});
	});

	it("P4: the storage of the run can't be looked at", () => {
		expect(run(store({}, "unreadable", "EACCES"), store(tokens)).problems[0]).toEqual({
			id: "P4",
			store: "systemd-creds",
			reason: "EACCES",
			stops: true,
			ways: [way("file", true, true)]
		});
	});

	it("P5: encrypting fails and something has to be written", () => {
		const states = run(store(tokens), store(), { given: { "acme-read": "G" }, encrypts: false });
		expect(states.problems[0]).toEqual({
			id: "P5",
			store: "systemd-creds",
			stops: true,
			ways: [way("file", true, false), way("file", false, true, ["acme-read", "acme-write"])]
		});
	});

	it("P8: the other storage can't be read", () => {
		expect(run(store(tokens), store({}, "damaged", "not valid JSON")).problems).toEqual([
			{ id: "P8", store: "file", reason: "not valid JSON", stops: false, ways: [] }
		]);
	});

	it("P9: an entry in the other storage isn't a text", () => {
		expect(run(store(tokens), store({ "acme-read": { state: "not-text" } })).problems).toEqual([
			{ id: "P9", store: "file", name: "acme-read", stops: false, ways: [] }
		]);
	});

	it("a first install stops without a terminal only when the secrets file holds something", () => {
		const first = { deployed: null, earlier: false };
		expect(run(store(), store({}, "gone"), first).problems[0]).toMatchObject({ id: "F1", stops: false });
		expect(run(store(), store(), first).problems[0]).toMatchObject({ id: "F1", stops: false });
		expect(run(store(), store(tokens), first).problems[0]).toMatchObject({ id: "F1", stops: true });
	});
});

describe("the ways out of the entries that stop", () => {
	const npmAndOtp = { ...withNpm, otp: { seed: "cred:otp-seed" } } as ConfigLayer;

	it("C1n: only the values in a file; naming a storage alone would stop again", () => {
		const states = run(store(tokens), store(), { creates: "npm-token" }, withNpm);
		expect(states.ways).toEqual([way("systemd-creds", false, true, ["npm-token"])]);
	});

	it("C5 for a key only the new config names: the key goes into the file, and what is left is known", () => {
		const states = run(store({ ...tokens, "otp-seed": { state: "unusable" } }), store(), { deployed: plain }, withOtp);
		expect(states.ways).toEqual([way("systemd-creds", false, true, ["otp-seed"])]);
		expect(states.credentials.find((e) => e.name === "otp-seed")).toMatchObject({ state: "C5", left: ["systemd-creds"] });
	});

	it("C7 beside C4: neither storage alone goes on", () => {
		const states = run(store({ "acme-write": "W" }), store({ "npm-token": "T" }), {}, withNpm);
		expect(states.ways).toEqual([way("systemd-creds", false, true, ["acme-read", "npm-token"])]);
	});

	it("F1: an optional name is typed and can be skipped, a key is made", () => {
		const first = { deployed: null, earlier: false, named: "systemd-creds" as const };
		const states = run(store(), store(), first, npmAndOtp);
		expect(states.credentials.slice(2).map((e) => [e.name, e.state, e.source, e.has, e.stops])).toEqual([
			["npm-token", "F1", "to be typed", false, false],
			["otp-seed", "F1", "to be made", true, false]
		]);
	});

	it("an answer is carried out at once only in the storage the service reads", () => {
		expect(run(store(tokens), store()).atOnce).toBe(true);
		expect(run(store(), store(tokens), { named: "file" }).atOnce).toBe(false);
		expect(run(store(), store(tokens), { moved: true }, { ...plain, secrets: { provider: "file" } }).atOnce).toBe(false);
	});
});

describe("in a move the copy is the one the service uses", () => {
	const inFile: ConfigLayer = { ...plain, secrets: { provider: "file" } };
	const npmInFile: ConfigLayer = { ...withNpm, secrets: { provider: "file" } };
	const withToken = { ...tokens, "npm-token": "T" };
	const rows: Array<[string, Parameters<typeof run>, string, string, string[]]> = [
		[
			"C7, from systemd-creds to the secrets file",
			[store(withToken), store(tokens), { named: "file" }, withNpm],
			"npm-token",
			"C7",
			["use", "leave"]
		],
		[
			"C7, from the secrets file to systemd-creds",
			[store(tokens), store(withToken), { named: "systemd-creds", deployed: npmInFile }, withNpm],
			"npm-token",
			"C7",
			["use", "leave"]
		],
		[
			"C8, to another path of the secrets file",
			[store({ "acme-read": "X" }), store(tokens), { moved: true }, inFile],
			"acme-read",
			"C8",
			["use", "leave"]
		]
	];

	it.each(rows)("%s", (_what, input, name, state, choices) => {
		const entry = run(...input).credentials.find((e) => e.name === name)!;
		expect([entry.state, entry.choices]).toEqual([state, choices]);
	});
});
