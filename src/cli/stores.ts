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
import { backendOf, startCredNames, tokenFrom } from "../secrets.ts";
import type { Config } from "../types.ts";
import type { ConfigLayer } from "./config-merge.ts";
import { credFile, credNamesIn } from "./cred-files.ts";
import { isThere } from "./exists.ts";
import { seedCredName } from "./otp.ts";
import { scrubSeedCredName } from "./otp-cli.ts";
import { optionalCredNames, referencedCredNames, secretsEntries, SecretsFileError } from "./secret-store.ts";
import { credsSignature, secretsSignature } from "./store-step.ts";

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
		} catch (err) {
			// it stays unusable: whatever went wrong, it isn't "not there"
			if (!codeOf(err)) throw err;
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

export type Need = "required" | "key" | "optional" | "unused";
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
}

const bare = (value: string): string => value.replace(/[\r\n]+$/, "");
const valueOf = (h: Held | undefined): string | undefined => (h?.state === "value" ? h.value : undefined);
const notText = (store: Store): string | undefined => [...store.names].find(([, h]) => h.state === "not-text")?.[0];

export function credentialStates(i: StatesInput): States {
	const inUse = i.deployed ? backendOf(i.deployed) : undefined;
	const store = i.named ?? inUse ?? "systemd-creds";
	const other = otherThan(store);
	const S = i.stores[store];
	const O = i.stores[other];
	const firstInstall = !i.deployed && !i.earlier;

	const used = referencedCredNames(i.config);
	const optional = new Set(optionalCredNames(i.config));
	const keys = new Set([seedCredName(i.config), scrubSeedCredName(i.config)]);
	const deployedKeys = new Set(i.deployed ? [seedCredName(i.deployed), scrubSeedCredName(i.deployed)] : []);
	const startNames = new Set(startCredNames({ owners: {}, ...i.config } as Config));
	const needOf = (name: string): Need =>
		!used.includes(name) ? "unused" : keys.has(name) ? "key" : optional.has(name) ? "optional" : "required";

	const entry = (name: string): Entry => {
		const need = needOf(name);
		const s = S.names.get(name);
		const o = O.names.get(name);
		const sv = valueOf(s);
		const ov = valueOf(o);
		const given = i.given[name];
		// with a config that is gone, every key the new one names was in use
		const deployedKey = need === "key" && (i.deployed ? deployedKeys.has(name) : i.earlier);
		const state: State = ((): State => {
			if (need === "unused") return "C9";
			if (given !== undefined) return "C1";
			if (name === i.creates) return "C1n";
			if (sv !== undefined) return firstInstall || ov === undefined || bare(ov) === bare(sv) ? "C2" : store === inUse ? "C8" : "C8m";
			if (firstInstall) return "F1";
			if (need === "optional") return "C7";
			if (need === "key") return deployedKey || s || o || O.state === "damaged" || O.state === "unreadable" ? "C5" : "C6";
			return ov === undefined ? "C4" : "C3";
		})();
		const kept = need !== "unused" && need !== "optional" && sv === undefined;
		// only a copy the service doesn't use, and only where it goes at once
		const dropNow = o !== undefined && store === inUse && !kept && notText(O) === undefined;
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

		const stops =
			state === "C1n" ||
			state === "C3" ||
			state === "C4" ||
			state === "C5" ||
			(state === "C7" && ov !== undefined && i.named === undefined) ||
			(state === "F1" && need === "required");
		return {
			name,
			need,
			state,
			source,
			...(sv === undefined ? {} : { kept: sv }),
			...(value === undefined ? {} : { value }),
			choices,
			stops,
			has: source !== "none" && !(need === "optional" && source === "to be typed"),
			cantStart:
				need !== "unused" &&
				(s === undefined || s.state === "not-text" ? startNames.has(name) : s.state === "unusable" && store === "systemd-creds"),
			broken: s?.state === "unusable",
			badCopy: need !== "unused" && o?.state === "unusable",
			deployedKey,
			dates: { s: s?.date, o: o?.date }
		};
	};

	const unused = [...new Set([...S.names.keys(), ...O.names.keys()])].filter((n) => !used.includes(n));
	const credentials = [...used, ...unused].map(entry);

	// what a storage has: given values count for every storage
	const has = (where: Backend, name: string): boolean =>
		i.given[name] !== undefined || valueOf(i.stores[where].names.get(name)) !== undefined;
	const required = used.filter((n) => needOf(n) === "required");
	const needed = used.filter((n) => required.includes(n) || (needOf(n) === "key" && (i.deployed ? deployedKeys.has(n) : i.earlier)));
	const everything = (where: Backend): boolean => needed.every((n) => has(where, n));
	/** The storage named, with what it lacks in one file (all names at once: the option exists once). */
	const giving = (where: Backend): Way => {
		const from = otherThan(where);
		const value = (b: Backend, n: string): string | undefined => valueOf(i.stores[b].names.get(n));
		const give = used.filter((n) => value(where, n) === undefined && (needed.includes(n) || value(from, n) !== undefined));
		const differs = (n: string): boolean => {
			const [a, b] = [value(where, n), value(from, n)];
			return a !== undefined && b !== undefined && bare(a) !== bare(b);
		};
		const otherFile = from === "file" && give.every((n) => value(from, n) !== undefined) && !(where === inUse && used.some(differs));
		return { use: where, give, otherFile, menu: false, line: true };
	};
	const named = (use: Backend | undefined, menu: boolean, line: boolean): Way => ({ use, give: [], otherFile: false, menu, line });
	/** The run named a storage the config doesn't, and the config's has everything: also without the option. */
	const unnamed =
		i.named !== undefined && inUse !== undefined && inUse !== i.named && everything(inUse) ? [named(undefined, false, true)] : [];

	const writes =
		store === "systemd-creds" && credentials.some((e) => (e.source !== "S" && e.source !== "none") || ["C3", "C4", "C5"].includes(e.state));

	const problems: Problem[] = [];
	const problem = (id: Problem["id"], at: Backend, ways: Way[], stops = true, extra: { reason?: string; name?: string } = {}): void =>
		void problems.push({ id, store: at, ways, stops, reason: extra.reason ?? i.stores[at].reason, name: extra.name });
	const either = [named("systemd-creds", true, true), named("file", true, true)];
	if (!i.deployed && i.named === undefined) {
		if (i.earlier) problem("P2", store, either);
		else problem("F1", store, either, i.stores.file.state !== "gone" && (i.stores.file.names.size > 0 || i.stores.file.state !== "fine"));
	}
	const elsewhere = required.some((n) => has(other, n)) ? [named(other, true, everything(other)), ...unnamed] : unnamed;
	const entryName = notText(S);
	if (S.state === "unreadable" || entryName !== undefined)
		problem("P4", store, elsewhere, true, entryName === undefined ? {} : { name: entryName });
	const nothing = required.length > 0 && required.every((n) => !S.names.has(n) && i.given[n] === undefined);
	if (S.state === "damaged" || (store === inUse && nothing)) problem("P3", store, [...elsewhere, giving(store)]);
	if (!i.encrypts && writes)
		problem("P5", store, [named("file", true, everything("file")), ...(everything("file") ? [] : [giving("file")]), ...unnamed]);
	if (O.state === "unreadable" || O.state === "damaged") problem("P8", other, [], false);
	const otherName = notText(O);
	if (otherName !== undefined) problem("P9", other, [], false, { name: otherName });

	const stopping = credentials.filter((e) => e.stops);
	const ways = stopping.length
		? [
				...(stopping.some((e) => e.state === "C7") ? [named(store, false, true)] : []),
				...(required.length > 0 && everything(other) && stopping.some((e) => e.state !== "C7") ? [named(other, false, true)] : []),
				giving(store),
				...unnamed
			]
		: [];
	return { inUse, store, other, problems, credentials, ways, writes };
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
