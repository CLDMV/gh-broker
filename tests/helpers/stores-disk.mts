/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/stores-disk.mts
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
 * A small model of the disk for the credential-store tests (#428), and one install run on it: the
 * same calls in the same order as `install.ts` makes (`findStores`, the seed decision, `checkStores`,
 * `stagePlan`, `runStores`). Every write is an event; a run can be stopped after the k-th one.
 */
import {
	runStores,
	stagePlan,
	StoresStop,
	type Backend,
	type StoresIo,
	type CredsRead,
	type FileRead,
	type Found,
	type Checked,
	type CommandContext
} from "../../src/cli/stores.ts";
import { parseArgs } from "../../src/cli/install-args.ts";
import { checkBeforeChanges, seedsToMake, type FlowInput } from "../../src/cli/stores-flow.ts";

export const TOKENS = ["owner-read", "owner-write"];
export const SEEDS = ["otp-seed", "scrub-seed"];
export const NEEDED = [...TOKENS, ...SEEDS];
export const FILE_PATH = "/etc/example/secrets.json";
export const CREDS_DIR = "/etc/example/creds";

export type Disk = {
	/** a deployed config is there */
	config: boolean;
	/** `secrets.provider` of that config; undefined: it names none */
	provider?: string;
	/** `secrets.path` of that config */
	path?: string;
	/** the creds folder: null is missing; a null value is a `.cred` that can't be decrypted */
	creds: Record<string, string | null> | null;
	credsError?: string;
	file: Record<string, string> | null | "broken" | "zeros";
	fileError?: string;
	dropin: string[] | null;
	dist: boolean;
	crypt: boolean;
	syncFails?: boolean;
	/** a `.cred` written reads back as another value */
	corrupt?: boolean;
	/** plaintext temp files of an interrupted write of the secrets file */
	temps?: boolean;
	/** copies kept under `.lost-<time>` */
	lostCopies: string[];
	/** what the n-th read (from 1) of a store gives, when it isn't what is on the disk */
	readAs?: (store: "creds" | "file", n: number, read: CredsRead | FileRead) => CredsRead | FileRead;
	/** the drop-in is written in place: a full disk leaves only its first line */
	dropinCut?: boolean;
};

export const values = (extra: Record<string, string | null> = {}): Record<string, string | null> => ({
	"owner-read": "R1",
	"owner-write": "W1",
	"otp-seed": "S1",
	"scrub-seed": "C1",
	...extra
});

/** systemd-creds in force, as an install leaves it. */
export const credsDisk = (over: Partial<Disk> = {}): Disk => ({
	config: true,
	provider: "systemd-creds",
	creds: values(),
	file: null,
	dropin: [...NEEDED],
	dist: true,
	crypt: true,
	lostCopies: [],
	...over
});

/** `file` in force, as an install leaves it. */
export const fileDisk = (over: Partial<Disk> = {}): Disk => ({
	config: true,
	provider: "file",
	creds: null,
	file: values() as Record<string, string>,
	dropin: null,
	dist: true,
	crypt: true,
	lostCopies: [],
	...over
});

export type Events = string[];

export function makeIo(disk: Disk, ev: Events, o: { failAt?: number; provider: () => Backend }): StoresIo {
	let writes = 0;
	const reads = { creds: 0, file: 0 };
	const tick = (what: string): void => {
		ev.push(what);
		if (++writes >= (o.failAt ?? Infinity)) throw new Error(`stopped at write ${writes} (${what})`);
	};
	const given = <T extends CredsRead | FileRead>(store: "creds" | "file", read: T): T =>
		(disk.readAs?.(store, ++reads[store], read) as T | undefined) ?? read;
	const readCreds = (): CredsRead => {
		if (disk.credsError) return { state: "unreadable", code: disk.credsError };
		if (disk.creds === null) return { state: "missing" };
		// decrypting strips the last line break, as trySystemdCredDecrypt does
		return {
			state: "ok",
			values: Object.fromEntries(Object.entries(disk.creds).map(([n, v]) => [n, v === null ? null : v.replace(/\n$/, "")]))
		};
	};
	const readFile = (): FileRead => {
		if (disk.fileError) return { state: "unreadable", code: disk.fileError };
		if (disk.file === null) return { state: "missing" };
		if (disk.file === "broken") return { state: "broken", reason: "not valid JSON" };
		if (disk.file === "zeros") return { state: "broken", reason: "only zeros" };
		// only non-empty texts are entries, as readSecretsFile reads them
		return { state: "ok", values: Object.fromEntries(Object.entries(disk.file).filter(([, v]) => typeof v === "string" && v)) };
	};
	return {
		readCreds: () => given("creds", readCreds()),
		readFile: () => given("file", readFile()),
		dropinNames: () => (disk.dropin ? [...disk.dropin] : null),
		distExists: () => disk.dist,
		cryptWorks: () => disk.crypt,
		ensureCredsDir: () => {
			disk.creds ??= {};
		},
		writeCred: (n, v) => {
			if (!disk.crypt) throw new Error("systemd-creds encrypt failed");
			disk.creds ??= {};
			disk.creds[n] = disk.corrupt ? `${v}!` : v;
			tick(`writeCred:${n}`);
		},
		keepLostCred: (n) => {
			disk.lostCopies.push(n);
			tick(`keepLostCred:${n}`);
		},
		removeCred: (n) => {
			if (disk.creds) delete disk.creds[n];
			tick(`removeCred:${n}`);
		},
		syncCreds: () => {
			ev.push("syncCreds"); // not a write: a run is never stopped after it
			return disk.syncFails ? "couldn't sync the folder" : undefined;
		},
		writeFile: (v) => {
			disk.file = { ...v };
			tick("writeFile");
		},
		removeFile: () => {
			disk.file = null;
			tick("removeFile");
		},
		removeTemps: () => {
			disk.temps = false;
			tick("removeTemps");
		},
		writeDropin: (names) => {
			if (disk.dropinCut) {
				disk.dropin = names.slice(0, 1);
				throw new Error("ENOSPC: the drop-in is cut off");
			}
			disk.dropin = [...names];
			tick("writeDropin");
		},
		removeDropin: () => {
			disk.dropin = null;
			tick("removeDropin");
		},
		writeConfig: () => {
			disk.config = true;
			disk.provider = o.provider();
			tick("writeConfig");
		},
		log: (m) => {
			ev.push(`log:${m}`);
		}
	};
}

export type Run = {
	/** the installer's flags */
	argv?: string[];
	/** stop after this many writes */
	failAt?: number;
	/** a terminal */
	interactive?: boolean;
	/** the names the deployed config uses (default: all of NEEDED) */
	deployed?: string[];
	/** names that may be missing */
	optional?: string[];
	/** the answer to the question about the backend */
	answer?: Backend;
	command?: Partial<CommandContext>;
	/** tokens from --secrets-file, and the environment */
	imported?: Record<string, unknown>;
	env?: Record<string, string | undefined>;
	/** the name of an App private key the config uses */
	app?: string;
	/** the `secrets` block of the config this run starts from (a --config file, say); default: the deployed one */
	secrets?: { provider?: string; path?: string };
	/** what is typed at the prompt for a name (default: just Enter) */
	typed?: Record<string, string>;
	/** the name of an npm token this run creates */
	npm?: string;
	/** where the secrets file is without a `secrets.path` (default: {@link FILE_PATH}) */
	defaultPath?: string;
	/** override the io (a real file store, say) */
	io?: (disk: Disk, ev: Events, o: { failAt?: number; provider: () => Backend }) => StoresIo;
};

export type Result = {
	/** a refusal of the stores */
	stopped?: string;
	/** any other error, such as the stop after the k-th write */
	error?: Error;
	found?: Found;
	/** the answers `choose` was offered as the preselected one */
	asked: Backend[];
	/** the config this run would write, with its `secrets` block */
	merged?: Record<string, unknown>;
	checked?: Checked;
	notes: string[];
	/** the seeds that were made */
	seeds: string[];
	events: Events;
	/** the writes only */
	writes: string[];
	logs: string[];
	/** everything the run said, as one text */
	text: string;
};

/** A config that uses these credentials: the tokens as owner and GHCR credentials, the seeds as OTP seeds. */
export function configFor(names: string[], optional: string[], secrets?: { provider?: string; path?: string }, app?: string): never {
	const ref = (n: string): string => `cred:${n}`;
	const required = TOKENS.filter((n) => names.includes(n) && !optional.includes(n));
	const config: Record<string, unknown> = {};
	if (required.length > 0)
		config["owners"] = { o: { ...(required[0] ? { read: ref(required[0]) } : {}), ...(required[1] ? { write: ref(required[1]) } : {}) } };
	else config["owners"] = {};
	const opt = names.filter((n) => optional.includes(n));
	if (opt.length > 0) config["ghcr"] = { owners: Object.fromEntries(opt.map((n) => [`g-${n}`, { credential: ref(n) }])) };
	if (names.includes("otp-seed")) config["otp"] = { seed: ref("otp-seed") };
	if (names.includes("scrub-seed")) config["scrub"] = { otpSeed: ref("scrub-seed") };
	if (app) config["app"] = { privateKey: ref(app) };
	if (secrets) config["secrets"] = { ...secrets };
	return config as never;
}

/** One install run on the disk, as install.ts runs it: the same functions, with the merged config going in. */
export async function drive(disk: Disk, run: Run = {}): Promise<Result> {
	const interactive = run.interactive ?? false;
	const opts = parseArgs([...(interactive ? [] : ["-y"]), ...(run.argv ?? [])]);
	const ev: Events = [];
	let provider: Backend = "systemd-creds";
	const io = (run.io ?? makeIo)(disk, ev, { ...(run.failAt !== undefined ? { failAt: run.failAt } : {}), provider: () => provider });
	const result: Result = { asked: [], notes: [], seeds: [], events: ev, writes: [], logs: [], text: "" };
	const finish = (): Result => {
		result.writes = ev.filter((e) => !e.startsWith("log:") && !e.startsWith("prompt:") && e !== "syncCreds");
		result.logs = ev.filter((e) => e.startsWith("log:")).map((e) => e.slice(4));
		result.text = [result.stopped ?? "", ...result.logs, ...result.notes].join("\n");
		return result;
	};
	const log = (m: string): void => void ev.push(`log:${m}`);
	const optional = run.optional ?? [];
	const deployedSecrets =
		disk.provider || disk.path
			? { ...(disk.provider ? { provider: disk.provider } : {}), ...(disk.path ? { path: disk.path } : {}) }
			: undefined;
	const current = disk.config ? configFor(run.deployed ?? NEEDED, optional, deployedSecrets, run.app) : null;
	const merged = configFor(NEEDED, optional, run.secrets ?? deployedSecrets, run.app) as Record<string, unknown>;
	if (opts.provider) merged["secrets"] = { ...(merged["secrets"] as object), provider: opts.provider };
	if (opts.secretsPath) merged["secrets"] = { ...(merged["secrets"] as object), path: opts.secretsPath };
	const flow: FlowInput = {
		io,
		filePath: FILE_PATH,
		defaultPath: run.defaultPath ?? FILE_PATH,
		credsDir: CREDS_DIR,
		current,
		merged: merged as never,
		opts,
		imported: run.imported ?? {},
		env: run.env ?? {},
		flagNames: run.command?.otherFlags ?? [],
		fromGlobal: run.command?.fromGlobal ?? true,
		choose: async (pre) => {
			result.asked.push(pre);
			return run.answer ?? pre;
		},
		log
	};
	try {
		const promptHidden = async (q: string): Promise<string> => {
			const name = q.trim().split(" ")[0]!;
			ev.push(`prompt:${name}`);
			return run.typed?.[name] ?? "";
		};
		const { found, checked } = await checkBeforeChanges(flow, { promptHidden, ...(run.npm ? { npm: async () => run.npm } : {}) });
		result.found = found;
		result.merged = merged;
		result.checked = checked;
		provider = found.provider;
		const generated: Record<string, string> = {};
		const make = seedsToMake(checked, flow);
		for (const s of [make.seed, make.scrub])
			if (s) {
				generated[s] = `NEW-${s}`;
				result.seeds.push(s);
			}
		const plan = stagePlan(checked, {
			cliSecrets: opts.cliSecrets,
			imported: { ...flow.imported, ...generated },
			env: flow.env,
			mints: () => false,
			mint: async () => "",
			appKeyName: run.app,
			nonInteractive: !interactive,
			promptHidden,
			log
		});
		result.notes = await runStores(checked, plan);
	} catch (err) {
		if (err instanceof StoresStop) result.stopped = err.message;
		else result.error = err as Error;
	}
	return finish();
}

/** Every needed credential can be had from the store the config on disk names. */
export function usable(disk: Disk, names: string[] = NEEDED): boolean {
	const source = disk.provider === "file" ? disk.file : disk.creds;
	if (!source || typeof source !== "object") return false;
	return names.every((n) => typeof source[n] === "string" && (source[n] as string).length > 0);
}

/** The value of one credential in the store the config on disk names. */
export function valueInForce(disk: Disk, name: string): string | null | undefined {
	const source = disk.provider === "file" ? disk.file : disk.creds;
	return source && typeof source === "object" ? source[name] : undefined;
}
