/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/stores.ts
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
 * The two credential storages (#428): the encrypted `.cred` files and the secrets file. {@link readStores}
 * does all the reading. {@link credentialStates} alone says where each credential lives and what is still
 * open; it reads nothing, asks nothing and prints nothing.
 */
import { statSync } from "node:fs";
import { backendOf, namedSecretsFile, startCredNames, tokenFrom } from "../secrets.ts";
import type { Config } from "../types.ts";
import type { ConfigLayer } from "./config-merge.ts";
import { credFile, credNamesIn } from "./cred-files.ts";
import { isThere } from "./exists.ts";
import { seedCredName } from "./otp.ts";
import { scrubSeedCredName } from "./otp-cli.ts";
import { optionalCredNames, referencedCredNames, secretsEntries, SecretsFileError } from "./secret-store.ts";
import { credsSignature, sameValue, secretsSignature } from "./store-step.ts";

export type Backend = "systemd-creds" | "file";

const otherThan = (backend: Backend): Backend => (backend === "file" ? "systemd-creds" : "file");

/** What a storage has under a name; a name that isn't there is missing. */
export type Held = { state: "value"; value: string; date?: Date } | { state: "unusable" | "not-text"; date?: Date };

export interface Store {
	state: "fine" | "gone" | "damaged" | "unreadable";
	reason?: string;
	names: Map<string, Held>;
}
export type Stores = Record<Backend, Store>;

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? "error";

function fileStore(path: string): Store {
	const names = new Map<string, Held>();
	let entries: Record<string, unknown> | undefined;
	try {
		entries = secretsEntries(path);
	} catch (err) {
		if (!(err instanceof SecretsFileError)) throw err;
		const unreadable = err.reason === "unreadable" || /^E[A-Z0-9]+$/.test(err.reason);
		return { state: unreadable ? "unreadable" : "damaged", reason: err.reason, names };
	}
	if (entries === undefined) return { state: "gone", names };
	const date = statSync(path).mtime;
	for (const [name, value] of Object.entries(entries)) {
		if (typeof value !== "string") names.set(name, { state: "not-text", date });
		else if (tokenFrom(value) !== undefined) names.set(name, { state: "value", value, date });
	}
	return { state: "fine", names };
}

/** A `.cred` of a name the config doesn't use is listed, never opened. */
function credStore(dir: string, used: string[], decrypt: Decrypt): Store {
	const names = new Map<string, Held>();
	let listed: string[];
	try {
		if (!isThere(dir)) return { state: "gone", names };
		listed = credNamesIn(dir);
	} catch (err) {
		return { state: "unreadable", reason: codeOf(err), names };
	}
	for (const name of listed) {
		names.set(name, { state: "unusable" });
		if (!used.includes(name)) continue;
		const file = credFile(dir, name);
		try {
			const date = statSync(file).mtime;
			const value = decrypt(name, file);
			names.set(name, value && tokenFrom(value) !== undefined ? { state: "value", value, date } : { state: "unusable", date });
		} catch {
			// it stays unusable: whatever went wrong, it isn't "not there"
		}
	}
	return { state: "fine", names };
}

export type Decrypt = (name: string, file: string) => string | null | undefined;

export interface StorePlaces {
	secrets: string;
	credsDir: string;
}

/** Both storages, with the signatures taken before each was read. */
export function readStores(o: { paths: StorePlaces; used: string[]; decrypt: Decrypt }): {
	stores: Stores;
	seen: { secrets: string; creds: string };
} {
	const secrets = secretsSignature(o.paths.secrets);
	const file = fileStore(o.paths.secrets);
	const creds = credsSignature(o.paths.credsDir, o.used);
	return { stores: { file, "systemd-creds": credStore(o.paths.credsDir, o.used, o.decrypt) }, seen: { secrets, creds } };
}

export type Choice = "use" | "new" | "delete" | "leave" | "keep" | "cancel";

/** An answer, or a typed value, with the two values it was about. It lapses when one of them differs. */
export interface Answer {
	what: "use" | "new" | "typed" | "leave" | "keep";
	value?: string;
	about: string;
}

/** The two values of a name, in the storage of the run and in the other one. */
export const about = (stores: Stores, store: Backend, name: string): string =>
	JSON.stringify([store, otherThan(store)].map((b) => stores[b].names.get(name)).map((h) => h && [h.state, valueOf(h)]));

export interface StatesInput {
	/** The config of this run, and the deployed one (null: none). */
	config: ConfigLayer;
	deployed: ConfigLayer | null;
	/** Parts of an earlier install are there. */
	earlier: boolean;
	/** The run names a path for the secrets file that the service doesn't read yet. */
	moved?: boolean;
	/** The storage the run names: by option, by `--config`, or by the choice in a menu. */
	named: Backend | undefined;
	/** The values given in this run. */
	given: Record<string, string>;
	stores: Stores;
	answers: Map<string, Answer>;
	/** The credential this run creates (the npm token). */
	creates: string | undefined;
	/** False once the encryption test has failed. */
	encrypts: boolean;
}

type Need = "required" | "key" | "optional" | "unused";
export type State = "C1" | "C1n" | "C2" | "C3" | "C4" | "C5" | "C6" | "C7" | "C8" | "C8m" | "C9" | "F1";
export type Source = "given" | "answer" | "S" | "to be made" | "to be created" | "to be typed" | "none";

export interface Entry {
	name: string;
	need: Need;
	state: State;
	source: Source;
	/** What the storage of the run holds under the name. */
	kept?: string;
	/** The value that counts, when there is one already. */
	value?: string;
	/** What is asked at a terminal, the default last; empty: nothing to choose. */
	choices: Choice[];
	/** Whether a run without a terminal stops at this entry. */
	stops: boolean;
	/** The storage of the run has it after the run. */
	has: boolean;
	/** Keeps the service from starting, if every stored name the config uses is handed over. */
	cantStart: boolean;
	/** What the storage of the run has can't be used. */
	broken: boolean;
	/** The copy in the other storage is unusable. */
	badCopy: boolean;
	/** The deployed config names this key. */
	deployedKey: boolean;
	/** What the other storage has under the name. */
	copy?: string;
	/** Both storages have the same value, and the other one's may be deleted once the service has been seen to work. */
	equal: boolean;
	/** For a missing key: where something of an earlier one is left, when both storages can be read. */
	left: Backend[];
	/** The dates, in the storage of the run and in the other one. */
	dates: { s: Date | undefined; o: Date | undefined };
}

/** A way out of a state, as facts. */
export interface Way {
	/** The storage to name; undefined: without the option. */
	use?: Backend | undefined;
	/** The names to give with `--secrets-file`. */
	give: string[];
	/** The other storage's file has them all and no other value that differs: its own path can be given. */
	otherFile: boolean;
	/** A terminal offers it as a choice, a printed message has it as a line. */
	menu: boolean;
	line: boolean;
}

export interface Problem {
	id: "F1" | "P2" | "P3" | "P4" | "P5" | "P8" | "P9";
	/** The storage it is about. */
	store: Backend;
	reason?: string | undefined;
	/** An entry that isn't a text. */
	name?: string | undefined;
	/** A run without a terminal stops. */
	stops: boolean;
	ways: Way[];
}

export interface States {
	inUse: Backend | undefined;
	store: Backend;
	other: Backend;
	/** In the order they are told; the first one that stops counts. */
	problems: Problem[];
	credentials: Entry[];
	/** The ways out of the entries that stop. */
	ways: Way[];
	/** Something will be written to systemd-creds whatever is answered. */
	writes: boolean;
	/** An answer is carried out at once: the storage of the run is the one the service reads, and it is there. */
	atOnce: boolean;
}

const valueOf = (h: Held | undefined): string | undefined => (h?.state === "value" ? h.value : undefined);
const notText = (store: Store): string | undefined => [...store.names].find(([, h]) => h.state === "not-text")?.[0];

export function credentialStates(i: StatesInput): States {
	const inUse = i.deployed ? backendOf(i.deployed) : undefined;
	const store = i.named ?? inUse ?? "systemd-creds";
	const other = otherThan(store);
	const S = i.stores[store];
	const O = i.stores[other];
	const firstInstall = !i.deployed && !i.earlier;
	const atOnce = store === inUse && S.state === "fine" && !(store === "file" && i.moved);

	const used = referencedCredNames(i.config);
	const optional = new Set(optionalCredNames(i.config));
	const keys = new Set([seedCredName(i.config), scrubSeedCredName(i.config)]);
	const deployedKeys = new Set(i.deployed ? [seedCredName(i.deployed), scrubSeedCredName(i.deployed)] : []);
	const startNames = new Set(startCredNames({ owners: {}, ...i.config } as Config));
	const needOf = (name: string): Need =>
		!used.includes(name) ? "unused" : keys.has(name) ? "key" : optional.has(name) ? "optional" : "required";
	/** With a config that is gone, every key the new one names was in use. */
	const wasInUse = (name: string): boolean => (i.deployed ? deployedKeys.has(name) : i.earlier);

	/** What holds for `name` in a run that stores into `where` and names `named`. */
	const look = (name: string, where: Backend, named: Backend | undefined) => {
		const need = needOf(name);
		const s = i.stores[where].names.get(name);
		const O = i.stores[otherThan(where)];
		const o = O.names.get(name);
		const sv = valueOf(s);
		const ov = valueOf(o);
		const deployedKey = need === "key" && wasInUse(name);
		const state: State = ((): State => {
			if (need === "unused") return "C9";
			if (i.given[name] !== undefined) return "C1";
			if (name === i.creates) return "C1n";
			if (sv !== undefined) return firstInstall || ov === undefined || sameValue(sv, ov) ? "C2" : where === inUse ? "C8" : "C8m";
			if (firstInstall) return "F1";
			if (need === "optional") return "C7";
			if (need === "key") return deployedKey || s || o || O.state === "damaged" || O.state === "unreadable" ? "C5" : "C6";
			return ov === undefined ? "C4" : "C3";
		})();
		const stops =
			state === "C1n" ||
			state === "C3" ||
			state === "C4" ||
			state === "C5" ||
			(state === "C7" && ov !== undefined && named === undefined) ||
			(state === "F1" && need === "required");
		return { need, s, o, sv, ov, deployedKey, state, stops };
	};

	const entry = (name: string): Entry => {
		const { need, s, o, sv, ov, deployedKey, state, stops } = look(name, store, i.named);
		const given = i.given[name];
		const kept = need !== "unused" && need !== "optional" && sv === undefined;
		const removable = notText(O) === undefined;
		// only a copy the service doesn't use, and only where it goes at once
		const dropNow = o !== undefined && atOnce && !kept && removable;
		const writable = i.encrypts || store === "file";
		const can = (...choices: Array<Choice | false>): Choice[] =>
			choices.filter((c): c is Choice => c !== false && (writable || (c !== "use" && c !== "new")));

		const answer = i.answers.get(name);
		const said = answer && answer.about === about(i.stores, store, name) ? answer : undefined;
		let source: Source;
		let value: string | undefined;
		let choices: Choice[] = [];
		if (state === "C1") [source, value] = ["given", given];
		else if (state === "C1n") source = "to be created";
		else if (state === "C9") source = "none";
		else if (state === "C2") [source, value] = ["S", sv];
		else if (state === "C6") source = "to be made";
		else if (said?.what === "new") source = "to be made";
		else if (said?.what === "use") [source, value] = ["answer", ov];
		else if (said?.what === "typed") [source, value] = ["answer", said.value];
		else if (state === "C8" || state === "C8m") {
			[source, value] = ["S", sv];
			if (!said) choices = state === "C8" ? can("use", dropNow && "delete", "leave") : can("use", "keep", "cancel");
		} else if (state === "F1") source = need === "key" ? "to be made" : said ? "none" : "to be typed";
		else if (said) source = "none";
		else if (state === "C3") [source, choices] = ["none", can("use", "cancel")];
		else if (state === "C4") source = "to be typed";
		else if (state === "C5") [source, choices] = ["none", can(ov !== undefined && "use", "new", "cancel")];
		else if (ov !== undefined) [source, choices] = ["none", can("use", dropNow && "delete", "leave")];
		else source = "to be typed";

		const readable = [S, O].every((x) => x.state === "fine" || x.state === "gone");
		return {
			name,
			need,
			state,
			source,
			...(sv === undefined ? {} : { kept: sv }),
			...(value === undefined ? {} : { value }),
			...(ov === undefined ? {} : { copy: ov }),
			choices,
			stops,
			has: source !== "none" && !(need === "optional" && source === "to be typed"),
			cantStart:
				need !== "unused" &&
				(s === undefined || s.state === "not-text" ? startNames.has(name) : s.state === "unusable" && store === "systemd-creds"),
			broken: s?.state === "unusable",
			badCopy: need !== "unused" && o?.state === "unusable",
			deployedKey,
			equal: need !== "unused" && sv !== undefined && ov !== undefined && sameValue(sv, ov) && removable,
			left: state === "C5" && readable ? [...(s ? [store] : []), ...(o ? [other] : [])] : [],
			dates: { s: s?.date, o: o?.date }
		};
	};

	const unused = [...new Set([...S.names.keys(), ...O.names.keys()])].filter((n) => !used.includes(n));
	const credentials = [...used, ...unused].map(entry);

	// what a storage has: given values count for every storage
	const has = (where: Backend, name: string): boolean =>
		i.given[name] !== undefined || valueOf(i.stores[where].names.get(name)) !== undefined;
	const required = used.filter((n) => needOf(n) === "required");
	/** Whether a run that stores into `where`, naming `named`, gets past the checks: only then is its line printed. */
	const goes = (where: Backend, named: Backend | undefined): boolean => {
		const s = i.stores[where];
		return (s.state === "fine" || s.state === "gone") && notText(s) === undefined && used.every((n) => !look(n, where, named).stops);
	};
	/** The storage named, with what stops there in one file (all names at once: the option exists once). */
	const giving = (where: Backend): Way => {
		const from = otherThan(where);
		const value = (b: Backend, n: string): string | undefined => valueOf(i.stores[b].names.get(n));
		const give = used.filter((n) => {
			const here = value(where, n);
			const given = i.given[n];
			// this line replaces the run's own --secrets-file, so what that changes goes into the new one
			if (given !== undefined) return here === undefined || !sameValue(here, given);
			return here === undefined && (look(n, where, where).stops || value(from, n) !== undefined);
		});
		const inOtherFile = (n: string): boolean => {
			const there = value(from, n);
			return there !== undefined && (i.given[n] === undefined || sameValue(there, i.given[n]));
		};
		const differs = (n: string): boolean => {
			const [a, b] = [value(where, n), value(from, n)];
			return a !== undefined && b !== undefined && !sameValue(a, b);
		};
		// the run stops at a used name in that file that isn't a text
		const stopsThere = (n: string): boolean => i.stores[from].names.get(n)?.state === "not-text";
		const otherFile = from === "file" && give.every(inOtherFile) && !used.some(stopsThere) && !(where === inUse && used.some(differs));
		return { use: where, give, otherFile, menu: false, line: true };
	};
	const named = (use: Backend | undefined, menu: boolean, line: boolean): Way => ({ use, give: [], otherFile: false, menu, line });
	/** The run named a storage the config doesn't: also without the option, if that run goes on. */
	const unnamed =
		i.named !== undefined && inUse !== undefined && inUse !== i.named && goes(inUse, undefined) ? [named(undefined, false, true)] : [];

	// a needed token or key that still waits for an answer will be written too
	const writes =
		store === "systemd-creds" &&
		(credentials.some((e) => e.has && e.source !== "S") || credentials.some((e) => !e.has && (e.state === "C3" || e.state === "C5")));

	const problems: Problem[] = [];
	const problem = (id: Problem["id"], at: Backend, ways: Way[], stops = true, extra: { reason?: string; name?: string } = {}): void =>
		void problems.push({ id, store: at, ways, stops, reason: extra.reason ?? i.stores[at].reason, name: extra.name });
	if (!i.deployed && i.named === undefined) {
		const either = (["systemd-creds", "file"] as const).map((b) => named(b, true, goes(b, b)));
		const ways = either.some((w) => w.line) ? either : [...either, giving("systemd-creds")];
		if (i.earlier) problem("P2", store, ways);
		else problem("F1", store, ways, i.stores.file.state !== "gone" && (i.stores.file.names.size > 0 || i.stores.file.state !== "fine"));
	}
	const elsewhere = required.some((n) => has(other, n)) ? [named(other, true, goes(other, other)), ...unnamed] : unnamed;
	const entryName = notText(S);
	if (S.state === "unreadable" || entryName !== undefined)
		problem("P4", store, elsewhere, true, entryName === undefined ? {} : { name: entryName });
	const nothing = required.length > 0 && required.every((n) => !S.names.has(n) && i.given[n] === undefined);
	// at a path the service doesn't read yet, nothing there is how it starts
	// a secrets file the config only keeps as `leftover` isn't in use, and one that isn't there stops all the same
	const fromLeftover = store === "file" && !i.moved && S.state === "gone" && namedSecretsFile(i.deployed)?.key === "secrets.leftover";
	if (S.state === "damaged" || (nothing && (fromLeftover || (store === inUse && !(store === "file" && i.moved)))))
		problem("P3", store, [...elsewhere, giving(store)]);
	if (!i.encrypts && writes)
		problem("P5", store, [named("file", true, goes("file", "file")), ...(goes("file", "file") ? [] : [giving("file")]), ...unnamed]);
	if (O.state === "unreadable" || O.state === "damaged") problem("P8", other, [], false);
	const otherName = notText(O);
	if (otherName !== undefined) problem("P9", other, [], false, { name: otherName });

	const ways = credentials.some((e) => e.stops)
		? [
				...(goes(store, store) ? [named(store, false, true)] : []),
				...(goes(other, other) ? [named(other, false, true)] : []),
				giving(store),
				...unnamed
			]
		: [];
	return { inUse, store, other, problems, credentials, ways, writes, atOnce };
}

/** What holds with `config` deployed and nothing given: after an install, and for the `otp` commands. */
export function deployedStates(o: { config: ConfigLayer; paths: StorePlaces; decrypt: Decrypt }): { stores: Stores; states: States } {
	const { stores } = readStores({ paths: o.paths, used: referencedCredNames(o.config), decrypt: o.decrypt });
	const states = credentialStates({
		config: o.config,
		deployed: o.config,
		earlier: true,
		named: undefined,
		given: {},
		stores,
		answers: new Map(),
		creates: undefined,
		encrypts: true
	});
	return { stores, states };
}

/** The names that keep the service from starting with what is stored, for the `otp` commands. */
export function cantStartFrom(o: { config: ConfigLayer; paths: StorePlaces; decrypt: Decrypt }): string[] {
	const { stores, states } = deployedStates(o);
	const at = states.store;
	const { state, reason } = stores[at];
	if (state === "unreadable" || state === "damaged")
		throw new Error(`couldn't look at ${at === "file" ? o.paths.secrets : o.paths.credsDir} (${reason}).`);
	return states.credentials.filter((e) => e.cantStart).map((e) => e.name);
}
