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
 * The installer's two credential stores (#428): the encrypted `.cred` files and the plaintext secrets
 * file. The store named by the deployed config is the only one that counts, and the other one never
 * supplies a value. A new value goes into the store in force first; a switch is a plain copy of it;
 * a copy in the other store is deleted only if the store in force holds the same value.
 *
 * Three steps, so that every stop comes before the first change: {@link findStores} (which store is in
 * force, asking the one question about the backend), {@link checkStores} (every stop), and
 * {@link runStores} (new values, the copy, the config, the clean-up). Every read and write is passed
 * in, so a test can stop a run after each write.
 */
import { assertSafeCredName } from "./secret-store.ts";
import { rootCommand } from "./root-command.ts";
import { isPlain } from "../core/plain.ts";
import { credentialPlan, type CredentialPlanOptions } from "./credentials.ts";
import { envSecretKey } from "./install-args.ts";

export type Backend = "systemd-creds" | "file";

/** What reading the encrypted credentials gave. `null` is a `.cred` that can't be decrypted. */
export type CredsRead =
	{ state: "missing" } | { state: "unreadable"; code: string } | { state: "ok"; values: Record<string, string | null> };

/** What reading the secrets file gave. `reason` of a broken one is the same as in {@link SecretsFileError}. */
export type FileRead =
	| { state: "missing" }
	| { state: "unreadable"; code: string }
	| { state: "broken"; reason: string }
	| { state: "ok"; values: Record<string, string> };

export interface StoresIo {
	readCreds(): CredsRead;
	readFile(): FileRead;
	/** The names the systemd drop-in lists, or null if there is no drop-in. */
	dropinNames(): string[] | null;
	/** Whether a finished install is deployed (`/opt/gh-broker/dist/index.mjs`). */
	distExists(): boolean;
	/** Whether a test value can be encrypted and decrypted with systemd-creds. */
	cryptWorks(): boolean;
	ensureCredsDir(): void;
	/** Encrypt into a side file and rename it over the `.cred`. */
	writeCred(name: string, value: string): void;
	/** Copy a `.cred` that can't be decrypted to `<name>.cred.lost-<time>` and sync it. */
	keepLostCred(name: string): void;
	removeCred(name: string): void;
	/** Sync the credentials folder. Returns a sentence if that failed. */
	syncCreds(): string | undefined;
	/** Write the whole secrets file. */
	writeFile(values: Record<string, string>): void;
	/** Overwrite and delete the secrets file. */
	removeFile(): void;
	/** Delete the plaintext temp files a stopped write of the secrets file left, also when the file itself isn't there. */
	removeTemps(): void;
	writeDropin(names: string[]): void;
	removeDropin(): void;
	writeConfig(): void;
	log(message: string): void;
}

/**
 * A refusal. It is thrown before anything is changed, except for the read-back of a copy in step 4,
 * which says so in its own text.
 */
export class StoresStop extends Error {
	constructor(message: string) {
		super(message);
		this.name = "StoresStop";
	}
}

/** What the printed commands need to know about this run. */
export interface CommandContext {
	nonInteractive: boolean;
	/** The names of the other flags of this run, without values. */
	otherFlags: string[];
	/** Whether the run came from the global package (not `npx`, not a checkout). */
	fromGlobal: boolean;
}

export interface FindInput {
	io: StoresIo;
	filePath: string;
	credsDir: string;
	/** Whether a deployed config is there. */
	hasConfig: boolean;
	/** `secrets.provider` of the deployed config (anything: it is checked here). */
	deployedProvider: unknown;
	/** The credentials the deployed config uses, and the optional ones among them. */
	deployedNames: string[];
	deployedOptional: string[];
	/** The OTP seed names the deployed config uses. */
	deployedSeeds: string[];
	/** --secrets-provider. */
	provider?: Backend;
	interactive: boolean;
	/** The question about the backend; only asked when nothing says which one. */
	chooseBackend: () => Promise<Backend>;
	log: (message: string) => void;
}

export interface Found {
	input: FindInput;
	reads: { creds: CredsRead; file: FileRead };
	trace: "config" | "dropin" | "dist" | "none";
	/** The store in force. */
	backend: Backend;
	/** The backend the config will name after this run. */
	provider: Backend;
	dropin: string[] | null;
}

const other = (b: Backend): Backend => (b === "file" ? "systemd-creds" : "file");
const strip = (v: string): string => v.replace(/\r?\n$/, "");
const show = (name: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(name) ? name : JSON.stringify(name));
const holdsSomething = (r: CredsRead | FileRead): boolean =>
	r.state === "missing" ? false : r.state === "ok" ? Object.keys(r.values).length > 0 : true;
const isNameSafe = (name: string): boolean => {
	try {
		assertSafeCredName(name);
		return true;
	} catch {
		return false;
	}
};

/** The values of a store that was read: name to value (null can't be decrypted). */
function valuesOf(r: CredsRead | FileRead): Record<string, string | null> {
	return r.state === "ok" ? r.values : {};
}

/** The names a store in force has to hold if it was used before. */
function expectedNames(f: Found, backend: Backend): string[] {
	const i = f.input;
	const required = i.deployedNames.filter((n) => !i.deployedOptional.includes(n));
	if (backend === "file") return f.trace === "none" ? [] : required;
	if (f.dropin) return i.hasConfig ? f.dropin.filter((n) => i.deployedNames.includes(n)) : f.dropin;
	return f.trace === "none" ? [] : required;
}

/** Step 1: which store is in force, read, and the one question about the backend. */
export async function findStores(i: FindInput): Promise<Found> {
	const reads = { creds: i.io.readCreds(), file: i.io.readFile() };
	const dropin = i.io.dropinNames();
	const named = i.deployedProvider;
	if (named !== undefined && named !== null && named !== "file" && named !== "systemd-creds")
		throw new StoresStop(
			`the deployed config names the secrets backend ${show(String(named))}, which this installer doesn't know. Nothing was changed.`
		);
	let trace: Found["trace"] = "none";
	let backend: Backend | undefined;
	if (named === "file" || named === "systemd-creds") {
		trace = "config";
		backend = named;
	} else if (dropin !== null) {
		trace = "dropin";
		backend = "systemd-creds";
	} else if (i.hasConfig) {
		// A config that names no backend means systemd-creds, as it does to the daemon (v0.2.x had no `secrets`
		// block). Only a plaintext file that holds something, with nothing encrypted, says otherwise.
		backend = holdsSomething(reads.file) && !holdsSomething(reads.creds) ? "file" : "systemd-creds";
	} else if (i.io.distExists()) {
		trace = "dist";
		backend = "file";
	}
	let provider: Backend;
	const f = { input: i, reads, trace, dropin } as Found;
	if (backend === undefined) {
		// Nothing says which store was used: the one that holds something counts.
		const credsHold = holdsSomething(reads.creds);
		const fileHold = holdsSomething(reads.file);
		if (credsHold && !fileHold) backend = "systemd-creds";
		else if (fileHold && !credsHold) backend = "file";
		else if (credsHold && fileHold) {
			if (i.provider) backend = i.provider;
			else if (i.interactive) backend = await i.chooseBackend();
			else if (reads.creds.state === "ok" && reads.file.state === "ok" && sameValues(reads.creds.values, reads.file.values))
				backend = "systemd-creds";
			else
				throw new StoresStop(
					`Both the encrypted credentials (${i.credsDir}) and the secrets file ${i.filePath} hold values, they differ, and there is no config that names one. Name the backend: add --secrets-provider systemd-creds or --secrets-provider file. Nothing was changed.`
				);
		} else backend = i.provider ?? (await i.chooseBackend());
		provider = i.provider ?? backend;
		// With nothing in the chosen backend and values in the other one, the other one is the store in force.
		if (!holdsSomething(reads[backend === "file" ? "file" : "creds"]) && holdsSomething(reads[backend === "file" ? "creds" : "file"]))
			backend = other(backend);
		return { ...f, backend, provider, dropin };
	}
	provider = i.provider ?? backend;
	return { ...f, backend, provider, dropin };
}

function sameValues(a: Record<string, string | null>, b: Record<string, string | null>): boolean {
	const names = new Set([...Object.keys(a), ...Object.keys(b)]);
	for (const n of names) {
		const x = a[n];
		const y = b[n];
		if (typeof x !== "string" || typeof y !== "string" || strip(x) !== strip(y)) return false;
	}
	return true;
}

type Classified =
	| { kind: "unreadable"; code: string }
	| { kind: "broken"; reason: string }
	| { kind: "empty" }
	| { kind: "whole-lost"; names: string[] }
	| { kind: "ok"; lost: Map<string, "missing" | "undecryptable"> };

/** What state the store in force is in, for the credentials the deployed config uses (and `also`). */
function classify(f: Found, backend: Backend, also: string[], needed: string[] = []): Classified {
	const used = f.trace !== "none";
	const expected = expectedNames(f, backend);
	const r = backend === "file" ? f.reads.file : f.reads.creds;
	if (r.state === "unreadable") return { kind: "unreadable", code: r.code };
	if (r.state === "broken") return { kind: "broken", reason: r.reason };
	if (r.state === "missing") return used ? { kind: "whole-lost", names: expected } : { kind: "empty" };
	const lost = new Map<string, "missing" | "undecryptable">();
	if (backend === "systemd-creds") {
		for (const n of expected) if (r.values[n] === undefined) lost.set(n, "missing");
		for (const n of new Set([...expected, ...needed, ...also]))
			if (r.values[n] === null && (needed.includes(n) || expected.includes(n))) lost.set(n, "undecryptable");
	}
	if (Object.keys(r.values).length === 0 && (backend === "file" || expected.length === 0)) return { kind: "empty" };
	return { kind: "ok", lost };
}

export interface Need {
	/** Every credential the new config uses, and the optional ones among them. */
	needed: string[];
	optional: string[];
	/** The OTP seed names (the main one and the scrub one). They are made when missing. */
	seeds: string[];
	/** Names with a value from this run: --secret, --secrets-file, the environment, a new npm token. */
	given: string[];
	/** The names `--secret` was given for. */
	cliNames: string[];
	/** The name of the App private key, which can't be typed. */
	appKey?: string;
	useCopy: string[];
	deleteCopy: string[];
	replaceLost: boolean;
	command: CommandContext;
	/** The secrets file in use isn't at the default path, so a config without `secrets.path` doesn't lead to it. */
	ownPath?: boolean;
}

export interface Checked {
	found: Found;
	need: Need;
	/** The store in force. */
	backend: Backend;
	provider: Backend;
	switching: boolean;
	/** The store in force is gone as a whole, so the new values go to the chosen backend. */
	wholeLost: boolean;
	/** Where the new values of step 3 go. */
	target: Backend;
	/** `--use-copy` values, to join the imported ones. */
	copyValues: Record<string, string>;
	/** What the credential plan sees as the plaintext file, and as the existing `.cred` files. */
	existingFile: Record<string, string>;
	hasCred: (name: string) => boolean;
	/** `.cred` files in force that can't be decrypted. */
	undecryptable: Set<string>;
	notes: string[];
	/** Values typed right after the checks. */
	typed?: Record<string, string>;
}

/** The printed command for a set of flags, or the reason there is none. */
function command(c: Need["command"], provider: Backend | undefined, flags: [string, string][]): { text?: string; reason?: string } {
	const values: Record<string, string> = {};
	let template = "install";
	let i = 0;
	for (const [flag, name] of flags) {
		if (!isNameSafe(name))
			return { reason: `${show(name)}: its name can't be shown in a command; give the value again, or edit the file by hand.` };
		values[`n${i}`] = name;
		template += ` ${flag} <n${i++}>`;
	}
	if (provider) template += ` --secrets-provider ${provider}`;
	if (c.nonInteractive) template += " --non-interactive";
	const text = rootCommand(template, values);
	if (!text)
		return {
			reason: `${flags.map((f) => show(f[1])).join(", ")}: its name can't be shown in a command; give the value again, or edit the file by hand.`
		};
	return { text };
}

/** The lines every printed command is followed by. */
function commandTail(c: CommandContext): string[] {
	const out: string[] = [];
	if (c.otherFlags.length > 0) out.push(`Add the other flags of this run: ${c.otherFlags.join(", ")}.`);
	if (!c.fromGlobal)
		out.push(
			"Start it the same way you started this one (npx or the checkout), with this flag: the global gh-broker command may be older and not know it."
		);
	return out;
}

const storeName = (f: FindInput, b: Backend): string =>
	b === "file" ? `the secrets file ${f.filePath}` : `the encrypted credentials (${f.credsDir})`;

/** Step 2: every stop. Nothing has been changed when this throws. */
export function checkStores(found: Found, need: Need): Checked {
	const i = found.input;
	const { backend, provider } = found;
	const o = other(backend);
	const forceRead = backend === "file" ? found.reads.file : found.reads.creds;
	const otherRead = o === "file" ? found.reads.file : found.reads.creds;
	const cls = classify(found, backend, [], need.needed);
	const fv = valuesOf(forceRead);
	const ov = valuesOf(otherRead);
	const required = need.needed.filter((n) => !need.optional.includes(n));
	const givenSet = new Set([...need.given, ...need.useCopy]);
	const stop = (m: string): never => {
		throw new StoresStop(m);
	};
	const ctxProvider = provider !== backend || !i.hasConfig ? provider : undefined;
	const notes: string[] = [];

	if (cls.kind === "unreadable")
		stop(
			`${storeName(i, backend)} can't be read (${cls.code}). Make it readable, then run the installer again: ${rootCommand("install") ?? ""}. Nothing was changed.`
		);
	if (cls.kind === "broken") {
		const names = required.length > 0 ? required.join(", ") : "the tokens";
		stop(
			`the secrets file ${i.filePath} exists but can't be used (${cls.reason}). Nothing was changed. Restore it from a copy, or move it away and run the installer again with: ${names}. Once it is moved away, this install says how to go on without it.`
		);
	}

	// --use-copy and --delete-copy
	for (const n of need.useCopy)
		if (need.deleteCopy.includes(n)) stop(`${show(n)} is named by --use-copy and by --delete-copy. Pick one. Nothing was changed.`);
	for (const n of [...need.useCopy, ...need.deleteCopy]) {
		const flag = need.useCopy.includes(n) ? "--use-copy" : "--delete-copy";
		if (otherRead.state !== "ok" || ov[n] === undefined)
			stop(
				`${flag} ${show(n)}: there is no copy of ${show(n)} in ${storeName(i, o)}${fv[n] === undefined ? " or in the other store" : ""}. Nothing was changed.`
			);
	}
	for (const n of need.useCopy) {
		if (ov[n] === null) stop(`--use-copy ${show(n)}: the copy in ${storeName(i, o)} can't be decrypted. Nothing was changed.`);
		if (need.given.includes(n))
			stop(`--use-copy ${show(n)}: a value for ${show(n)} is given as well. Give one or the other. Nothing was changed.`);
	}
	for (const n of need.deleteCopy) {
		if (fv[n] === null && !givenSet.has(n))
			stop(
				`--delete-copy ${show(n)}: the copy may be the last good one, since ${show(n)} can't be decrypted in ${storeName(i, backend)}. Give a value for it in the same run. Nothing was changed.`
			);
		if (required.includes(n) && !need.seeds.includes(n) && fv[n] === undefined && !givenSet.has(n))
			stop(
				`--delete-copy ${show(n)}: ${show(n)} isn't in ${storeName(i, backend)} and would be gone. Give the token in the same run. Nothing was changed.`
			);
	}
	for (const n of need.useCopy)
		if (!need.needed.includes(n) && fv[n] !== undefined && fv[n] !== null) notes.push(`${show(n)} is replaced by the copy.`);

	// Lost credentials
	const lost = new Map<string, string>();
	let wholeLost = false;
	if (cls.kind === "whole-lost") {
		wholeLost = true;
		for (const n of cls.names) lost.set(n, "store");
		for (const n of required) lost.set(n, "store");
	} else if (cls.kind === "ok") for (const [n, why] of cls.lost) lost.set(n, why);
	// With `file`, a seed the deployed config names that is in neither store was lost. It isn't made anew by itself.
	if (backend === "file" && !wholeLost && i.hasConfig && (otherRead.state === "ok" || otherRead.state === "missing"))
		for (const n of i.deployedSeeds) if (need.needed.includes(n) && fv[n] === undefined && ov[n] === undefined) lost.set(n, "missing");
	const lostNames = [...lost.keys()];
	if (need.replaceLost && lostNames.length === 0) i.log("  --replace-lost: nothing is lost, so the flag does nothing.");
	if (lostNames.length > 0) {
		const cryptBroken = backend === "systemd-creds" && !i.io.cryptWorks();
		// With systemd-creds broken, the plaintext file asked for takes the place of the whole store.
		const toFile = cryptBroken && provider === "file";
		if (need.replaceLost && cryptBroken && !toFile)
			stop(
				`--replace-lost: systemd-creds doesn't work on this host, so nothing is known to be lost. Repair it, or use --secrets-provider file with all values given. Nothing was changed.`
			);
		const unsettled = lostNames.filter((n) => !givenSet.has(n) && !need.replaceLost);
		if (need.replaceLost && !i.interactive) {
			const tokens = lostNames.filter((n) => required.includes(n) && !need.seeds.includes(n) && !givenSet.has(n));
			if (tokens.length > 0)
				stop(
					`--replace-lost: ${tokens.map(show).join(", ")} ${tokens.length > 1 ? "are" : "is"} lost and there is no terminal to ask for ${tokens.length > 1 ? "them" : "it"}. Give ${tokens.length > 1 ? "them" : "it"} with --secrets-file, --secret or GH_BROKER_SECRET_<NAME>. Nothing was changed.`
				);
		}
		if (unsettled.length > 0) stop(lostMessage(found, need, backend, cls, unsettled, lost, ov, otherRead, cryptBroken, ctxProvider));
		// Values given in the run don't help while systemd-creds is still the store to write them to.
		if (cryptBroken && !toFile) stop(lostMessage(found, need, backend, cls, lostNames, lost, ov, otherRead, cryptBroken, ctxProvider));
		if (toFile) wholeLost = true;
	}

	// A credential that is missing here but lies in the other store
	const missing = required.filter(
		(n) =>
			fv[n] === undefined &&
			!lost.has(n) &&
			!givenSet.has(n) &&
			!need.deleteCopy.includes(n) &&
			(ov[n] !== undefined || otherRead.state === "broken" || otherRead.state === "unreadable")
	);
	if (missing.length > 0) stop(copyOnlyElsewhere(found, need, backend, missing, ov, otherRead, ctxProvider));

	// Names that can't be had at all: every stop for a missing credential comes before the first change.
	const unknown = need.cliNames.filter((n) => !need.needed.includes(n));
	if (unknown.length > 0)
		stop(
			`--secret names no credential this config uses: ${unknown.map(show).join(", ")} (it uses: ${need.needed.map(show).join(", ")}). Nothing was changed.`
		);
	const absent = required.filter((n) => fv[n] === undefined && !givenSet.has(n) && !need.seeds.includes(n) && !lost.has(n));
	const noKey = need.appKey !== undefined && absent.includes(need.appKey) ? need.appKey : undefined;
	if (noKey)
		stop(
			`${show(noKey)} is the App private key and can't be typed. Give it with --secrets-file or ${envSecretKey(noKey)}. Nothing was changed.`
		);
	if (!i.interactive && absent.length > 0)
		stop(
			`${absent.map(show).join(", ")} ${absent.length === 1 ? "is" : "are"} in neither store, and there is no terminal to ask. Give ${absent.length === 1 ? "it" : "them"} with --secrets-file, --secret or GH_BROKER_SECRET_<NAME>. Nothing was changed.`
		);

	// A switch onto a store that holds other values
	const switching = !wholeLost && provider !== backend;
	if (provider !== backend) {
		if (otherRead.state === "unreadable")
			stop(
				`${storeName(i, o)} can't be read (${otherRead.code}), so nothing can be copied into it. Make it readable, then run the installer again. Nothing was changed.`
			);
		if (otherRead.state === "broken")
			stop(
				`the secrets file ${i.filePath} exists but can't be used (${otherRead.reason}), so nothing can be copied into it. Restore it, or move it away, then run the installer again. Nothing was changed.`
			);
		const conflicts = Object.keys(ov).filter((n) => {
			if (givenSet.has(n) || need.deleteCopy.includes(n)) return false;
			const a = fv[n];
			const b = ov[n];
			return !(typeof a === "string" && typeof b === "string" && strip(a) === strip(b));
		});
		if (conflicts.length > 0) {
			const readable = conflicts.filter((n) => ov[n] !== null);
			const unreadable = conflicts.filter((n) => ov[n] === null);
			const cmds = command(
				need.command,
				provider,
				readable.map((n): [string, string] => ["--use-copy", n])
			);
			const dels = command(need.command, provider, [...conflicts.map((n): [string, string] => ["--delete-copy", n])]);
			stop(
				[
					readable.length > 0
						? `${storeName(i, o)} already holds other values for: ${readable.map(show).join(", ")}. A switch would replace them. Nothing was changed.`
						: `${storeName(i, o)} can't be used as it is. Nothing was changed.`,
					...(unreadable.length > 0
						? [
								`${unreadable.map(show).join(", ")} can't be decrypted there; only deleting ${unreadable.length === 1 ? "it" : "them"} helps.`
							]
						: []),
					...(readable.length > 0 ? [cmds.text ? `  take them over: ${cmds.text}` : `  ${cmds.reason}`] : []),
					dels.text ? `  delete them:    ${dels.text}` : `  ${dels.reason}`,
					...(need.replaceLost ? ["Add --replace-lost again."] : []),
					...commandTail(need.command)
				].join("\n")
			);
		}
		if (provider === "systemd-creds" && backend === "file") {
			const bad = Object.keys(fv).filter((n) => !isNameSafe(n));
			if (bad.length > 0)
				stop(
					`the secrets file ${i.filePath} has an entry whose name can't be the name of an encrypted credential: ${bad.map(show).join(", ")}. Remove it from the file, then run the installer again. Nothing was changed.`
				);
		}
	}

	const copyValues: Record<string, string> = {};
	for (const n of need.useCopy) copyValues[n] = ov[n] as string;
	const stored = (n: string): boolean => typeof fv[n] === "string";
	const undecryptable = new Set<string>(backend === "systemd-creds" ? Object.keys(fv).filter((n) => fv[n] === null) : []);
	const fileValues: Record<string, string> = {};
	if (backend === "file" && !wholeLost) for (const [n, v] of Object.entries(fv)) if (typeof v === "string") fileValues[n] = v;
	return {
		found,
		need,
		backend,
		provider,
		switching,
		wholeLost,
		target: wholeLost ? provider : backend,
		copyValues,
		existingFile: fileValues,
		hasCred: (n) => backend === "systemd-creds" && !wholeLost && stored(n),
		undecryptable,
		notes
	};
}

function lostMessage(
	f: Found,
	need: Need,
	backend: Backend,
	cls: Classified,
	names: string[],
	lost: Map<string, string>,
	ov: Record<string, string | null>,
	otherRead: CredsRead | FileRead,
	cryptBroken: boolean,
	provider: Backend | undefined
): string {
	const i = f.input;
	const plural = (list: string[], one: string, many: string): string => (list.length === 1 ? one : many);
	const undecryptable = names.filter((n) => lost.get(n) === "undecryptable");
	const missing = names.filter((n) => lost.get(n) !== "undecryptable");
	const credFiles = (list: string[]): string => list.map((n) => `${show(n)}.cred`).join(", ");
	const first: string[] = [];
	if (cls.kind === "whole-lost") {
		// Say what shows that the store was used.
		if (i.hasConfig)
			first.push(
				backend === "file"
					? `the secrets file ${i.filePath} doesn't exist, although the deployed config uses it.`
					: `the deployed config uses systemd-creds, but the folder ${i.credsDir} doesn't exist.`
			);
		else if (f.trace === "dropin")
			first.push(`the systemd drop-in of an earlier install is there, but the folder ${i.credsDir} doesn't exist.`);
		else first.push(`an earlier install is still deployed, but the secrets file ${i.filePath} it used doesn't exist.`);
	} else if (backend === "file")
		first.push(
			`${names.map(show).join(", ")} ${plural(names, "isn't", "aren't")} in the secrets file ${i.filePath}, although the deployed config names ${plural(names, "it", "them")}.`
		);
	else {
		if (undecryptable.length > 0)
			first.push(`${credFiles(undecryptable)} can't be decrypted on this host (another host key, or systemd-creds doesn't work).`);
		if (missing.length > 0)
			first.push(
				`${credFiles(missing)} ${plural(missing, "isn't", "aren't")} there, although the last install used ${plural(missing, "it", "them")}.`
			);
	}
	const lines = [...first, `Lost: ${names.map(show).join(", ")}. Nothing was changed; the installed version keeps running.`];
	if (otherRead.state === "unreadable")
		lines.push(
			`${storeName(i, other(backend))} can't be read (${otherRead.code}), so it may hold a copy. Make it readable, then run this again.`
		);
	if (otherRead.state === "broken")
		lines.push(
			`the secrets file ${i.filePath} can't be used (${otherRead.reason}), so it may hold a copy. Restore it, or move it away, then run this again.`
		);
	if (cryptBroken) {
		const c = command(need.command, "file", []);
		lines.push(
			"systemd-creds doesn't work on this host. Repair it, or go on with the plaintext file, giving up the encrypted credentials:",
			`  ${c.text ?? ""} --replace-lost`,
			"The tokens are asked for (without a terminal, add --secrets-file <file>), and a new OTP key is made and shown.",
			...commandTail(need.command)
		);
		return lines.join("\n");
	}
	if (cls.kind === "whole-lost")
		lines.push("Is it on a disk that isn't mounted, or do you have a backup? Put it back, then run: sudo gh-broker install");
	else if (backend === "file") lines.push("Do you have a backup? Put the entries back, then run: sudo gh-broker install");
	else if (undecryptable.length === 0) lines.push("Do you have a backup? Put the files back, then run: sudo gh-broker install");
	else
		lines.push(
			`Try once more, or restore the host key${missing.length > 0 ? " and the missing files" : ""}, then run: sudo gh-broker install`
		);
	// A switch to systemd-creds that an older version died in: the file is gone, the drop-in is there. Finishing it
	// names every copy there (also those the config doesn't use), or the check before a switch would stop again.
	const unfinished = backend === "file" && cls.kind === "whole-lost" && f.dropin !== null;
	const copies = unfinished ? Object.keys(ov).filter((n) => typeof ov[n] === "string") : names.filter((n) => typeof ov[n] === "string");
	const hasOther = otherRead.state === "ok";
	if (copies.length > 0 && hasOther) {
		const partial = !unfinished && copies.length < names.length;
		const flags: [string, string][] = copies.map((n) => ["--use-copy", n]);
		const c = command(need.command, unfinished ? "systemd-creds" : provider, flags);
		lines.push(
			`  take the copies in ${storeName(i, other(backend))}, which may be older: ${c.text ?? c.reason}${partial && c.text ? " --replace-lost" : ""}`
		);
	}
	const g = command(need.command, provider, []);
	lines.push(`  give them up: ${g.text ?? ""} --replace-lost`);
	lines.push(
		"Giving them up: the tokens are asked for (without a terminal, add --secrets-file <file>), and a new OTP key is made and shown."
	);
	lines.push(...commandTail(need.command));
	return lines.join("\n");
}

function copyOnlyElsewhere(
	f: Found,
	need: Need,
	backend: Backend,
	names: string[],
	ov: Record<string, string | null>,
	otherRead: CredsRead | FileRead,
	provider: Backend | undefined
): string {
	const i = f.input;
	const o = other(backend);
	const lines: string[] = [];
	if (otherRead.state === "broken" || otherRead.state === "unreadable") {
		const why = otherRead.state === "broken" ? `can't be used (${otherRead.reason})` : `can't be read (${otherRead.code})`;
		lines.push(
			`${names.map(show).join(", ")} ${names.length === 1 ? "is" : "are"} missing in ${storeName(i, backend)}, which this install uses, and ${storeName(i, o)} ${why}, so it may hold ${names.length === 1 ? "it" : "them"}.`,
			`Nothing was changed; the installed version keeps running. ${otherRead.state === "broken" ? "Restore it from a copy, or move it away" : "Make it readable"} and run the installer again.`
		);
		return lines.join("\n");
	}
	lines.push(
		`${names.map(show).join(", ")} ${names.length === 1 ? "is" : "are"} missing in ${storeName(i, backend)}, which this install uses.`,
		`A copy that isn't used was found in ${storeName(i, o)}. It may be older. Nothing was changed; the installed version keeps running.`
	);
	const takeable = names.filter((n) => typeof ov[n] === "string");
	if (takeable.length > 0) {
		const t = command(
			need.command,
			provider,
			takeable.map((n): [string, string] => ["--use-copy", n])
		);
		lines.push(`  take it over: ${t.text ?? t.reason}`);
	}
	const d = command(
		need.command,
		provider,
		names.map((n): [string, string] => ["--delete-copy", n])
	);
	// A token has to be given in the run that deletes its only copy.
	const file = names.some((n) => !need.seeds.includes(n)) ? " --secrets-file <file>" : "";
	lines.push(`  delete it:    ${d.text ? `${d.text}${file}` : d.reason}`);
	const seeds = names.filter((n) => need.seeds.includes(n));
	if (seeds.length > 0)
		lines.push("Take it over only if your authenticator still has this key. If you delete it, a new key is made and shown.");
	if (names.some((n) => !need.seeds.includes(n)))
		lines.push("For a token: if you delete the copy, give the token in the same run; <file> is a file that holds it.");
	lines.push(...commandTail(need.command));
	return lines.join("\n");
}

/** The effects of the credential plan that step 3 drives. */
export interface StorePlan {
	storeSystemd(io: { exists: (name: string) => boolean; encrypt: (name: string, value: string) => void }): Promise<string[]>;
	storeFile(): Promise<Record<string, string>>;
}

/**
 * Steps 3 to 8. New values go to the store in force; on a switch every credential is copied, read back and
 * compared; the drop-in and the config follow; then the copies that are now equal go. Returns the notes
 * for the copies that stay, which the caller prints before the service is restarted.
 */
export async function runStores(c: Checked, plan: StorePlan, hooks: { beforeConfig?: () => void } = {}): Promise<string[]> {
	const { io } = c.found.input;
	const i = c.found.input;
	const need = c.need;
	let syncError: string | undefined;
	const sync = (): void => {
		const e = io.syncCreds();
		if (e) {
			syncError = e;
			io.log(`  ${e}`);
		}
	};

	// What every later read has to give again: what the checks read, and what step 3 writes.
	const expected = new Map<string, string>();
	if (!c.wholeLost)
		for (const [n, v] of Object.entries(valuesOf(c.backend === "file" ? c.found.reads.file : c.found.reads.creds)))
			if (typeof v === "string") expected.set(n, v);
	/** Read a store again. Anything but a clean read stops: it is never taken for an empty store. */
	const again = (b: Backend): Record<string, string | null> => {
		const r = b === "file" ? io.readFile() : io.readCreds();
		if (r.state === "ok") return r.values;
		const why = r.state === "unreadable" ? r.code : r.state === "broken" ? r.reason : "it isn't there";
		throw new StoresStop(
			`${storeName(i, b)} can't be read again (${why}). Nothing was removed, and the config is unchanged. Run the installer again.`
		);
	};
	const gives = (values: Record<string, string | null>, n: string): boolean => {
		const v = values[n];
		return typeof v === "string" && strip(v) === strip(expected.get(n)!);
	};

	// Step 3: new values, into the store in force
	const kept = new Set<string>();
	if (c.target === "systemd-creds") {
		io.ensureCredsDir();
		const write = (name: string, value: string): void => {
			io.writeCred(name, value);
			expected.set(name, value);
		};
		await plan.storeSystemd({
			exists: (name) => c.hasCred(name),
			encrypt: (name, value) => {
				if (c.undecryptable.has(name) && !kept.has(name)) {
					io.keepLostCred(name);
					kept.add(name);
				}
				write(name, value);
			}
		});
		for (const [name, value] of Object.entries(c.copyValues)) if (!need.needed.includes(name)) write(name, value);
		if (c.wholeLost && need.deleteCopy.length > 0) {
			const there = again("systemd-creds");
			for (const n of need.deleteCopy)
				if (!need.needed.includes(n) && n in there) {
					io.removeCred(n);
					expected.delete(n);
				}
		}
		sync();
	} else {
		const tokens = await plan.storeFile();
		if (c.wholeLost) for (const n of need.deleteCopy) delete tokens[n];
		for (const [name, value] of Object.entries(c.copyValues)) if (!need.needed.includes(name)) tokens[name] = value;
		io.writeFile(tokens);
		for (const [name, value] of Object.entries(tokens)) expected.set(name, value);
	}

	// Step 4: a switch is a plain copy of the store in force
	if (c.switching) {
		if (expected.size > 0) {
			const now = again(c.backend);
			for (const n of expected.keys())
				if (!gives(now, n))
					throw new StoresStop(
						`${show(n)} in ${storeName(i, c.backend)} no longer reads as it did earlier in this run. Nothing was removed, and the config is unchanged. Run the installer again.`
					);
		}
		if (c.provider === "systemd-creds") {
			io.ensureCredsDir();
			const there = again("systemd-creds");
			for (const [n, v] of expected) if (!gives(there, n)) io.writeCred(n, v);
			for (const n of need.deleteCopy) if (!expected.has(n) && n in there) io.removeCred(n);
			sync();
			const back = again("systemd-creds");
			for (const n of expected.keys())
				if (!gives(back, n))
					throw new StoresStop(
						`the encrypted credential ${show(n)} doesn't decrypt to the value that was copied. Nothing was removed, and the config is unchanged. Run the installer again.`
					);
		} else {
			io.writeFile(Object.fromEntries(expected));
			const back = again("file");
			for (const n of expected.keys())
				if (!gives(back, n))
					throw new StoresStop(
						`the secrets file ${i.filePath} doesn't hold the value that was copied for ${show(n)}. Nothing was removed, and the config is unchanged. Run the installer again.`
					);
		}
	}

	// Step 5: files and folders, and the drop-in with what the config uses and the store holds
	if (c.provider === "systemd-creds") {
		const names = need.needed.filter((n) => expected.has(n));
		const have = names.length > 0 ? again("systemd-creds") : {};
		for (const n of names)
			if (typeof have[n] !== "string")
				throw new StoresStop(
					`the encrypted credential ${show(n)} can't be decrypted now, although it could be earlier in this run. The drop-in and the config are unchanged. Run the installer again.`
				);
		io.writeDropin(names);
		// A credential given up with --replace-lost and not replaced (an optional one): its `.cred` can't be
		// decrypted and the drop-in no longer names it, so it goes aside, and the next run doesn't take it for lost.
		if (need.replaceLost && c.backend === "systemd-creds")
			for (const n of c.undecryptable)
				if (need.needed.includes(n) && !kept.has(n)) {
					io.keepLostCred(n);
					io.removeCred(n);
				}
	}

	// Step 6: the config. From here on the new store counts.
	if (c.provider === "systemd-creds" && syncError === undefined) {
		// Said only when every entry of the file is going to be deleted at the end; otherwise the file stays and a note says why.
		const oldFile = io.readFile();
		const mine = valuesOf(io.readCreds());
		const all =
			oldFile.state === "broken"
				? oldFile.reason === "only zeros"
				: oldFile.state === "ok" &&
					Object.entries(oldFile.values).every(
						([n, v]) => need.deleteCopy.includes(n) || (typeof mine[n] === "string" && strip(mine[n]) === strip(v))
					);
		if (all)
			io.log(
				`  Once the config names systemd-creds, ${i.filePath} isn't used any more. This run deletes it at the end; if it stops after the config was written, run the installer again, or delete the file.`
			);
	}
	hooks.beforeConfig?.();
	io.writeConfig();

	// Step 7: the drop-in goes before any `.cred` does
	if (c.provider === "file") io.removeDropin();

	// Step 8: the copies that are now equal
	return cleanUp(c, io, syncError !== undefined);
}

function cleanUp(c: Checked, io: StoresIo, syncFailed: boolean): string[] {
	const i = c.found.input;
	const need = c.need;
	const notes: string[] = [];
	const o = other(c.provider);
	const ctxProvider = undefined;
	const forceNow = c.provider === "file" ? io.readFile() : io.readCreds();
	const fv = valuesOf(forceNow);
	const deleting = new Set(need.deleteCopy);

	const flagsFor = (flag: string, names: string[]): string => {
		const r = command(
			need.command,
			ctxProvider,
			names.map((n): [string, string] => [flag, n])
		);
		return r.text ?? r.reason ?? "";
	};
	const copyNote = (name: string, kind: "differs" | "only" | "bad", where: string): void => {
		const take = flagsFor("--use-copy", [name]);
		const del = flagsFor("--delete-copy", [name]);
		if (kind === "bad") {
			notes.push(`note: ${show(name)} in ${where} can't be decrypted and isn't used.\n  delete it:    ${del}`);
			return;
		}
		const head =
			kind === "differs"
				? `note: ${show(name)} has another value in ${where}. This install uses ${storeName(i, c.provider)}.`
				: `note: ${show(name)} is only in ${where} and isn't used.`;
		const tail =
			kind === "differs" ? "Taking it over replaces the value in use, which is then gone." : "Deleting it removes the only copy.";
		notes.push(`${head}\n  take it over: ${take}\n  delete it:    ${del}\n${tail}`);
	};

	if (o === "file") io.removeTemps();
	if (syncFailed) {
		const left = o === "file" ? io.readFile() : io.readCreds();
		if (holdsSomething(left)) {
			if (o === "file" && need.ownPath)
				notes.push(
					`note: syncing the new store failed, so the secrets file ${i.filePath} was not touched: it is still there with its entries. The config no longer names it, so running the installer again doesn't remove it. Check that the service works, then delete it by hand${isPlain(i.filePath) ? `: sudo shred -u ${i.filePath}` : "."}`
				);
			else
				notes.push(`note: syncing the new store failed, so what is left in ${storeName(i, o)} was not touched. Run the installer again.`);
		}
	}
	if (!syncFailed) {
		if (o === "file") {
			const f = io.readFile();
			if (f.state === "ok") {
				const remaining: Record<string, string> = {};
				for (const [n, v] of Object.entries(f.values)) {
					const mine = fv[n];
					if (typeof mine === "string" && strip(mine) === strip(v)) continue;
					if (deleting.has(n)) continue;
					remaining[n] = v;
				}
				const left = Object.keys(remaining);
				if (left.length === 0) io.removeFile();
				else if (left.length < Object.keys(f.values).length) io.writeFile(remaining);
				for (const n of left) {
					const mine = fv[n];
					copyNote(n, typeof mine === "string" ? "differs" : "only", `the secrets file ${i.filePath}`);
				}
			} else if (f.state === "broken") {
				if (f.reason === "only zeros") io.removeFile();
				else notes.push(`note: ${i.filePath} can't be read and isn't used. Look at it, then delete it.`);
			} else if (f.state === "unreadable")
				notes.push(`note: ${i.filePath} can't be read (${f.code}) and isn't used. Look at it, then delete it.`);
		} else {
			const cr = io.readCreds();
			if (cr.state === "ok") {
				let removed = false;
				for (const [n, v] of Object.entries(cr.values)) {
					const mine = fv[n];
					if (v === null) {
						if (deleting.has(n)) {
							io.removeCred(n);
							removed = true;
						} else copyNote(n, "bad", storeName(i, "systemd-creds"));
						continue;
					}
					if ((typeof mine === "string" && strip(mine) === strip(v)) || deleting.has(n)) {
						io.removeCred(n);
						removed = true;
						continue;
					}
					copyNote(n, typeof mine === "string" ? "differs" : "only", storeName(i, "systemd-creds"));
				}
				if (removed) {
					const e = io.syncCreds();
					if (e) io.log(`  ${e}`);
				}
			} else if (cr.state === "unreadable")
				notes.push(`note: ${storeName(i, "systemd-creds")} can't be read (${cr.code}) and isn't used. Look at it.`);
		}
	}
	if (c.provider === "systemd-creds") {
		const used = new Set(need.needed);
		for (const [n, v] of Object.entries(fv))
			if (v === null && !used.has(n))
				notes.push(`note: ${show(n)}.cred can't be decrypted and the config doesn't use it. It stays where it is.`);
	}
	for (const n of c.notes) notes.push(`note: ${n}`);
	for (const t of notes) io.log(t);
	if (notes.length > 0) {
		const tail = commandTail(need.command);
		for (const t of tail) io.log(t);
	}
	return notes;
}

/** What a seed or plan needs of the run: the values given to it. */
export interface GivenValues {
	cliSecrets: Record<string, string>;
	imported: Record<string, unknown>;
	env: Record<string, string | undefined>;
}

/**
 * Whether a new OTP seed is made for `name`: none is given (a `--use-copy` value counts as given) and
 * the store in force has none that decrypts. Only the store in force is asked.
 */
export function needsSeed(c: Checked, name: string | undefined, g: GivenValues): boolean {
	if (!name) return false;
	const given = g.cliSecrets[name] || g.imported[name] || c.copyValues[name] || g.env[envSecretKey(name)];
	const stored = Boolean(c.existingFile[name]) || c.hasCred(name);
	return !given && !stored;
}

/**
 * The credential plan for this run. It sees only the store in force: with systemd-creds no plaintext
 * entries, with `file` no `.cred` to decrypt. A `--use-copy` value joins the imported ones.
 */
export function stagePlan(c: Checked, o: Omit<CredentialPlanOptions, "existingFile" | "decrypt" | "needed" | "optional">): StorePlan {
	return credentialPlan({
		...o,
		needed: c.need.needed,
		optional: new Set(c.need.optional),
		imported: { ...o.imported, ...c.copyValues, ...c.typed },
		existingFile: c.existingFile,
		decrypt: () => null,
		// Everything that is typed was asked for right after the checks; a name left out there stays left out.
		promptHidden: async () => ""
	});
}
