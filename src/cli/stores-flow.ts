/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/stores-flow.ts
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
 * The installer's side of the two storages (#428): the menu, the question round, the stops and the notes.
 * Nothing here decides where a credential lives or what is open: that is {@link credentialStates}.
 */
import { readDeployedConfig, secretsBlock, type ConfigLayer } from "./config-merge.ts";
import type { SecretsConfig } from "../types.ts";
import { askHidden, mintStop, missingStop, appKeyStop, skippedNote } from "./credentials.ts";
import { credFile } from "./cred-files.ts";
import { generateSeed, SeedStoredError } from "./otp.ts";
import { configChanged } from "./store-lock.ts";
import { backendName, Changed, configText, sameValue } from "./store-step.ts";
import { scrubSeedCredName } from "./otp-cli.ts";
import { referencedCredNames, secretsAt } from "./secret-store.ts";
import {
	about,
	credentialStates,
	deployedStates,
	readStores,
	type Answer,
	type Backend,
	type Choice,
	type Decrypt,
	type Entry,
	type Problem,
	type States,
	type StatesInput,
	type StorePlaces,
	type Way
} from "./stores.ts";

export interface SettleInput extends Pick<StatesInput, "deployed" | "earlier" | "named" | "given" | "creates" | "moved"> {
	/** The config of this run; `secrets` is set here. */
	config: ConfigLayer & { secrets?: SecretsConfig };
	/** `secrets.provider` of the `--config` file, when that is what named the storage. */
	fromFile: Backend | undefined;
	paths: StorePlaces & { config: string };
	/** No `-y` and a terminal to answer on. */
	terminal: boolean;
	decrypt: Decrypt;
	testEncrypt: () => void;
	choose: (preselect: Backend) => Promise<Backend>;
	ask: (q: string) => Promise<string>;
	promptHidden: (q: string) => Promise<string>;
	log: (message: string) => void;
	appKeyName: string | undefined;
	/** This run's own line with a storage named (or none) and another `--secrets-file`. */
	line: (provider: Backend | undefined, secretsFile: string | undefined) => string;
	showKey: (seed: string, scrub: boolean) => Promise<void>;
	/** One value into the storage in use. `unchanged` throws when what the answer was about has changed. */
	put: (deployed: ConfigLayer, name: string, value: string, unchanged: () => void, leaveOut: string[]) => void;
	/** One name out of the other storage. */
	drop: (from: Backend, name: string, secrets: string, unchanged: () => void) => void;
	/** The config's text as it was read. */
	seenConfig: string | undefined;
	/** The text for an entry of the secrets file that isn't a text. */
	notText: (name: string) => string;
}

interface Settled {
	states: States;
	seen: { secrets: string; creds: string };
	/** What was carried out already. */
	settled: string[];
	/** The lines that follow a stop after that; empty when nothing was carried out. */
	settledNote: string;
}

const settledLines = (settled: string[], key: boolean): string =>
	settled.length === 0
		? ""
		: `\nSettled: ${settled.join(", ")}. That is stored or deleted already, and the running service goes on.${
				key
					? " The new key is stored and counts from the next start of the service on this storage; until then codes come from the old entry, so keep both."
					: ""
			}`;

/** An install that stopped after answers were carried out: "nothing was changed" wouldn't be true. */
export class SettledStop extends Error {
	constructor(cause: unknown, note: string) {
		super(`${(cause as Error).message}${note}`, { cause });
		this.name = "SettledStop";
	}
}

const storageName = (backend: Backend, paths: StorePlaces): string =>
	backend === "file" ? `${backendName(backend)} ${paths.secrets}` : backendName(backend);

const RETRY = "Try again after a restart, or restore the host key.";

const changed = (date: Date | undefined, backend: Backend): string =>
	date ? `, last changed ${date.toISOString().slice(0, 10)}${backend === "file" ? " (date of the whole file)" : ""}` : "";

/** How to take a name out of a storage by hand. */
const removal = (name: string, backend: Backend, paths: StorePlaces): string =>
	backend === "file" ? `\`sudoedit ${paths.secrets}\`` : `\`sudo rm ${credFile(paths.credsDir, name)}\``;

/** A numbered question. Enter takes the last one; anything that isn't one of the numbers asks again. */
async function pick<K extends string>(question: string, options: Array<[K, string]>, o: Pick<SettleInput, "ask" | "log">): Promise<K> {
	o.log(question);
	options.forEach(([, label], n) => o.log(`  ${n + 1}) ${label}`));
	for (;;) {
		const said = (await o.ask(`Choose [${options.length}]: `)).trim();
		const n = said === "" ? options.length : /^\d+$/.test(said) ? Number(said) : 0;
		if (n >= 1 && n <= options.length) return options[n - 1]![0];
	}
}

const WITH_VALUES = (names: string[]): string => `where tokens.json is a file of your own, {"name": "value"}, with: ${names.join(", ")}`;

/** A way as a printed line. */
function printed(way: Way, st: States, o: SettleInput): string {
	const file = way.give.length === 0 ? undefined : way.otherFile ? o.paths.secrets : "tokens.json";
	const label =
		way.use === undefined
			? `keep ${storageName(st.inUse!, o.paths)}`
			: way.give.length
				? `give the values to ${storageName(way.use, o.paths)}`
				: `use ${storageName(way.use, o.paths)}`;
	const note = way.give.length && !way.otherFile ? ` (${WITH_VALUES(way.give)})` : "";
	const fromConfig =
		o.fromFile && way.use !== o.fromFile ? ` (the --config file names ${o.fromFile} in secrets.provider; change it there)` : "";
	return `  ${label}: ${o.line(way.use, file)}${note}${fromConfig}`;
}

/** What a stop says, and after it the lines that go on, when there is one. */
function stopText(text: string, ways: Way[], st: States, o: SettleInput): string {
	const lines = ways.filter((w) => w.line).map((w) => printed(w, st, o));
	return lines.length ? `${text}\nTo go on:\n${lines.join("\n")}` : text;
}

/** What a state of the storage says. */
function problemText(p: Problem, st: States, o: SettleInput, why: string): string {
	const file = o.paths.secrets;
	const unusable = (): string =>
		p.store === "file"
			? `the secrets file ${file} exists but can't be used (${p.reason}).`
			: `couldn't look at ${o.paths.credsDir} (${p.reason}).`;
	const head: Record<Problem["id"], () => string> = {
		F1: () => `the secrets file ${file} holds something and no storage is named.`,
		P2: () => `there is no config ${o.paths.config}, but gh-broker was installed here before. Restore the config, or name the storage.`,
		P3: () =>
			p.reason
				? `${unusable()}${p.store === "file" ? ` To start over, move it away first: \`sudo mv ${file} ${file}.old\`` : ""}`
				: `${storageName(p.store, o.paths)} holds none of the tokens the config needs. Is a disk not mounted?`,
		P4: () => (p.name === undefined ? `${unusable()} Is a disk not mounted?` : o.notText(p.name)),
		P5: () => `systemd-creds can't encrypt here (${why}). The secrets file can keep the credentials instead.`,
		P8: () => `note: ${storageName(p.store, o.paths)} can't be read (${p.reason}).`,
		P9: () => `note: ${o.notText(p.name!)}; nothing is removed from that file until then.`
	};
	return head[p.id]();
}

/** What a run without a terminal says about the entries that stop it. */
function entryText(e: Entry, st: States, o: SettleInput): string {
	const at = storageName(st.store, o.paths);
	const other = storageName(st.other, o.paths);
	const restore = e.broken ? ` It can't be used there. ${RETRY}` : "";
	if (e.state === "C1n") return mintStop(e.name);
	if (e.state === "C7") return `${e.name} is only in ${other}, and no storage is named.`;
	if (e.state === "C3") return `${e.name} is missing in ${at}; there is a copy in ${other}.${restore}`;
	if (e.state !== "C5") return `${missingStop(e.name)}${restore}`;
	const scrub = e.name === scrubSeedCredName(o.config);
	let make = "";
	if (e.deployedKey) {
		if (st.inUse === st.store) make = ` Or make a new one: \`sudo gh-broker otp ${scrub ? "setup --scrub" : "rotate"}\``;
	} else if (e.left.length)
		make = ` Or remove what is left of an earlier one: ${e.left.map((b) => removal(e.name, b, o.paths)).join(" and ")}`;
	return `the key ${e.name} is missing in ${at}.${restore}${make}`;
}

const LABELS = (e: Entry, st: States, o: SettleInput): Record<Choice, string> => ({
	use:
		e.state !== "C8m"
			? "use the copy"
			: `use the one in ${storageName(st.other, o.paths)}${st.inUse === st.other ? " (the one the service has now)" : ""}`,
	new: "make a new key (you add it to your authenticator)",
	delete: "delete the copy",
	leave: e.state === "C7" ? "leave it and go on without" : `leave both; ${storageName(st.store, o.paths)} goes on being used`,
	keep: `use the one in ${storageName(st.store, o.paths)}`,
	cancel: e.state === "C3" ? "cancel (to give another value, use --secrets-file)" : "cancel"
});

function question(e: Entry, st: States, o: SettleInput): string {
	const at = storageName(st.store, o.paths);
	const other = storageName(st.other, o.paths);
	if (e.state === "C8" || e.state === "C8m") {
		const head = `${e.name} is different in the two storages.`;
		const here = `${at}${changed(e.dates.s, st.store)}`;
		const there = `${other}${changed(e.dates.o, st.other)}`;
		if (st.inUse === st.store) return `${head}\n  in use:    ${here}\n  copy:      ${there}`;
		if (st.inUse === st.other) return `${head}\n  in use:    ${there}\n  moving to: ${here}`;
		return `${head}\n  ${here}\n  ${there}`;
	}
	const first = e.broken ? `${RETRY} ` : "";
	const copy = e.copy !== undefined ? ` There is a copy in ${other}${changed(e.dates.o, st.other)}.` : " There is no copy.";
	return `${first}${e.name} is missing in ${at}.${copy}`;
}

/** Throws when the config or either value of `name` is no longer what was read. */
function unchangedCheck(
	o: { paths: SettleInput["paths"]; decrypt: Decrypt },
	store: Backend,
	name: string,
	was: string,
	seenConfig: string | undefined
): () => void {
	return () => {
		if (configChanged(o.paths.config, seenConfig, configText)) throw new Changed(`the config ${o.paths.config}`);
		const now = readStores({ paths: o.paths, used: [name], decrypt: o.decrypt }).stores;
		if (about(now, store, name) !== was) throw new Changed(name);
	};
}

/** The question round: read, ask about the first open entry, carry out or remember, start again. */
export async function settle(o: SettleInput): Promise<Settled> {
	const settled: string[] = [];
	let storedKey = false;
	try {
		const answers = new Map<string, Answer>();
		const used = referencedCredNames(o.config);
		const asked = new Set<string>();
		const noted = new Set<string>();
		let named = o.named;
		let encrypts = true;
		let tested = false;
		let askedForAll = false;
		const block = o.config.secrets;
		let why = "";
		for (;;) {
			const read = readStores({ paths: o.paths, used, decrypt: o.decrypt });
			const input: StatesInput = { ...o, named, stores: read.stores, answers, encrypts };
			const st = credentialStates(input);
			const open = st.credentials.find((e) => e.choices.length > 0);
			const hidden = st.credentials.some((e) => e.source === "to be typed");
			const problem = st.problems.find((p) => p.stops || (p.id === "F1" && o.terminal));
			const writing = st.writes || (o.terminal && (open !== undefined || hidden));
			if (!tested && st.store === "systemd-creds" && writing && (problem === undefined || problem.id === "P5")) {
				tested = true;
				try {
					o.testEncrypt();
				} catch (err) {
					encrypts = false;
					why = (err as Error).message;
					continue;
				}
			}
			if (!encrypts && !problem && st.store === "systemd-creds" && !noted.has("encrypt")) {
				noted.add("encrypt");
				o.log(`  systemd-creds can't encrypt here (${why}); choices that would store a value are left out.`);
			}
			for (const p of st.problems.filter((x) => !x.stops && x.id !== "F1")) {
				if (noted.has(p.id)) continue;
				noted.add(p.id);
				o.log(`  ${problemText(p, st, o, why)}`);
			}
			if (problem) {
				if (problem.id === "F1" && o.terminal) {
					named = await o.choose(st.store);
					continue;
				}
				const menu = problem.ways.filter((w) => w.menu);
				if (o.terminal && menu.length > 0 && !asked.has(problem.id) && settled.length === 0) {
					asked.add(problem.id);
					const chosen = await pick<Backend | "cancel">(
						problemText(problem, st, o, why),
						[...menu.map((w): [Backend, string] => [w.use!, `use ${storageName(w.use!, o.paths)}`]), ["cancel", "cancel"]],
						o
					);
					if (chosen === "cancel") throw new Error("Cancelled.");
					named = chosen;
					continue;
				}
				throw new Error(stopText(problemText(problem, st, o, why), problem.ways, st, o));
			}
			o.config.secrets = secretsBlock(st.store, block, o.deployed?.secrets);
			// the last copy there is gone: the config doesn't keep the path any more
			if (o.config.secrets.leftover && secretsAt(o.config.secrets.leftover) === "empty") delete o.config.secrets.leftover;
			const appKey = st.credentials.find((e) => e.name === o.appKeyName && e.source === "to be typed");
			if (appKey) throw new Error(appKeyStop(appKey.name));
			if (!o.terminal) {
				const stopping = st.credentials.filter((e) => e.stops);
				if (stopping.length) throw new Error(stopText(stopping.map((e) => entryText(e, st, o)).join("\n"), st.ways, st, o));
				for (const e of st.credentials)
					if (e.need === "optional" && !e.has) {
						const reason = e.broken
							? `what ${storageName(st.store, o.paths)} has can't be used`
							: e.copy === undefined
								? "not stored"
								: `only in ${storageName(st.other, o.paths)} (--secrets-file takes it)`;
						o.log(`  ${e.name}: ${reason}; going on without it`);
					}
			}
			// in a move, one question for everything that can be copied, when a needed one is among it
			const copies = st.credentials.filter((e) => e.choices.includes("use") && e.state !== "C8m");
			if (o.terminal && !askedForAll && st.inUse !== undefined && st.inUse !== st.store && copies.some((e) => e.need !== "optional")) {
				askedForAll = true;
				const said = await pick(
					`Missing in ${storageName(st.store, o.paths)}, with a copy in ${storageName(st.other, o.paths)}: ${copies.map((e) => e.name).join(", ")}.\ncopy the missing ones from the storage used until now?`,
					[
						["yes", "copy them"],
						["no", "no, ask for each one"],
						["cancel", "cancel"]
					],
					o
				);
				if (said === "cancel") throw new Error("Cancelled.");
				if (said === "yes") for (const { name } of copies) answers.set(name, { what: "use", about: about(read.stores, st.store, name) });
				continue;
			}
			if (o.terminal && open) {
				const labels = LABELS(open, st, o);
				const choice = await pick(
					question(open, st, o),
					open.choices.map((c): [Choice, string] => [c, labels[c]]),
					o
				);
				if (choice === "cancel") throw new Error("Cancelled.");
				const was = about(read.stores, st.store, open.name);
				const unchanged = unchangedCheck(o, st.store, open.name, was, o.seenConfig);
				if (choice === "delete") {
					o.drop(st.other, open.name, o.paths.secrets, unchanged);
					settled.push(open.name);
					o.log(`  ${open.name}: the copy is deleted.`);
				} else if ((choice === "use" || choice === "new") && st.atOnce) {
					unchanged();
					const made = choice === "new";
					const value = made ? generateSeed() : open.copy!;
					if (made) await o.showKey(value, open.name === scrubSeedCredName(o.config));
					// an optional one that can't be used stays out of what the service is handed
					const leaveOut = st.credentials.filter((e) => e.broken && e.need !== "required" && e.name !== open.name);
					try {
						o.put(
							o.deployed!,
							open.name,
							value,
							unchanged,
							leaveOut.map((e) => e.name)
						);
						const back = readStores({ paths: o.paths, used: [open.name], decrypt: o.decrypt }).stores[st.store].names.get(open.name);
						if (back?.state !== "value" || !sameValue(back.value, value))
							throw new SeedStoredError(new Error(`${open.name} couldn't be read back after it was stored.`));
					} catch (err) {
						const { message } = err as Error;
						if (err instanceof SeedStoredError) {
							settled.push(open.name);
							storedKey ||= made;
							throw new Error(`${message} ${open.name} is stored all the same.`, { cause: err });
						}
						if (!made) throw err;
						throw new Error(`${message} The key above is not in use.`, { cause: err });
					}
					storedKey ||= made;
					settled.push(open.name);
					o.log(`  ${open.name}: stored in ${storageName(st.store, o.paths)}.`);
				} else answers.set(open.name, { what: choice, about: was });
				continue;
			}
			const type = st.credentials.filter((e) => e.source === "to be typed");
			if (type.length && o.terminal) {
				for (const { name, need } of type) {
					const value = await askHidden(name, {
						optional: need === "optional",
						appKeyName: o.appKeyName,
						promptHidden: o.promptHidden
					});
					if (value === undefined) o.log(skippedNote(name));
					const was = about(read.stores, st.store, name);
					answers.set(name, value === undefined ? { what: "leave", about: was } : { what: "typed", about: was, value });
				}
				continue;
			}
			return { states: st, seen: read.seen, settled, settledNote: settledLines(settled, storedKey) };
		}
	} catch (err) {
		if (settled.length === 0) throw err;
		throw new SettledStop(err, settledLines(settled, storedKey));
	}
}

/**
 * The keys whose codes now come from the other one. A failed smoke test prints these too: the next run can't
 * tell, because the config names the new storage by then.
 */
export function keyNotes(before: States, paths: StorePlaces): string[] {
	return before.credentials
		.filter((e) => e.state === "C8m" && e.need === "key" && e.source === "S")
		.map((e) => {
			const older = e.dates.s && e.dates.o && e.dates.s < e.dates.o ? "older " : "";
			return `${e.name}: the codes now come from the ${older}key, the one in ${storageName(before.store, paths)}${changed(e.dates.s, before.store)}.`;
		});
}

/**
 * The lines after the install: what is left in the other storage, and keys that are older than before.
 * `before` is the answer the install worked with. A stop here is told as a note.
 */
export function storeNotes(o: { config: ConfigLayer; paths: StorePlaces; decrypt: Decrypt; before: States }): string[] {
	try {
		const { stores, states: st } = deployedStates(o);
		const other = storageName(st.other, o.paths);
		const notes: string[] = [];
		for (const e of st.credentials) {
			if (e.state === "C8" || e.state === "C8m")
				notes.push(
					`${e.name} is different in ${other}${changed(e.dates.o, st.other)}. To use or delete that copy: sudo gh-broker install, in a terminal.`
				);
			if (e.state === "C9" && stores[st.other].names.has(e.name))
				notes.push(`nothing uses ${e.name} in ${other}; to remove it: ${removal(e.name, st.other, o.paths)}`);
			if (e.badCopy) notes.push(`the copy of ${e.name} in ${other} can't be used; to remove it: ${removal(e.name, st.other, o.paths)}`);
		}
		const old = o.config.secrets?.leftover;
		if (old && secretsAt(old) === "nothing") notes.push(`nothing is at ${old}, which secrets.leftover names. Is a disk not mounted?`);
		notes.push(...keyNotes(o.before, o.paths));
		return notes;
	} catch (err) {
		return [`the storages couldn't be looked at for notes (${(err as Error).message}).`];
	}
}

/**
 * The last step, once the service has been seen to work: what the other storage has equal to what is in use
 * is deleted, each one compared right before. A read that fails deletes nothing.
 */
export function dropEqualCopies(o: {
	paths: SettleInput["paths"];
	decrypt: Decrypt;
	drop: SettleInput["drop"];
	/** Takes `secrets.leftover` out of the config. */
	forget: () => void;
	log: (message: string) => void;
}): void {
	try {
		const seenConfig = configText(o.paths.config);
		const config = readDeployedConfig(o.paths.config);
		if (!config) return;
		const { stores, states: st } = deployedStates({ config, paths: o.paths, decrypt: o.decrypt });
		for (const e of st.credentials) {
			if (!e.equal) continue;
			const unchanged = unchangedCheck(o, st.store, e.name, about(stores, st.store, e.name), seenConfig);
			o.drop(st.other, e.name, o.paths.secrets, unchanged);
			o.log(`  ${e.name}: the equal copy in ${storageName(st.other, o.paths)} is deleted.`);
		}
		const old = config.secrets?.leftover;
		if (old && secretsAt(old) === "empty") {
			try {
				o.forget();
				o.log(`  secrets.leftover is taken out of the config: nothing is left in ${old}.`);
			} catch (err) {
				o.log(`  note: secrets.leftover couldn't be taken out of the config (${(err as Error).message}). The next install does it.`);
			}
		}
	} catch (err) {
		o.log(`  note: not every equal copy was deleted (${(err as Error).message}). The next install does the rest.`);
	}
}
