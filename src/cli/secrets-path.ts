/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/secrets-path.ts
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
 * Where the plaintext secrets file goes when a run names another path than the one in force
 * (`--secrets-path`, or `secrets.path` in a `--config` file). The path the new config names is
 * always the one that is written, whole, by the atomic write (a new file by rename), and never
 * skipped because the file "is the same one": a hard link would otherwise keep the old content
 * where the service reads. The installer never moves a secrets file and never deletes an old path;
 * it only says, at the very end of a successful install, what it sees there.
 */
import { readFileSync, statSync, type Stats } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { MissingFolderError, PlaceRuleError, resolveWriteTarget } from "../write-all.ts";
import { placeToBe } from "./places.ts";

export interface DirStat {
	mode: number;
	uid: number;
	gid: number;
}

/** What a look at one path gave. Numbers are bigint: file numbers above 2^53 must not be rounded. */
export type Look =
	{ kind: "missing" } | { kind: "error" } | { kind: "ok"; dev: bigint; ino: bigint; mtime: bigint | undefined; ctime: bigint | undefined };

export interface SecretsPathIo {
	/** Device, file number and times. Only ENOENT and ENOTDIR are "missing"; any other error is "error". */
	look(path: string): Look;
	/** The real place the system means by a path, with no link or `..` left in it. Throws when it can't be worked out. */
	place(path: string, trustedUid?: number): string;
	isDir(path: string): boolean;
	/** What a secrets file holds. A file that can't be read, or isn't a list of entries, is "unreadable". */
	entries(path: string): "entries" | "empty" | "unreadable";
	/** Whether two names are one file (device and file number). An error is "unknown", never "different". */
	sameFile(a: string, b: string): "same" | "different" | "unknown";
	folderExists(path: string): boolean;
	statDir(path: string): DirStat | undefined;
}

/** The stat of a path, or undefined when nothing is there. Any other error is thrown: it is not "not there". */
function statIfThere(path: string): Stats | undefined {
	try {
		return statSync(path);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") return undefined;
		throw new Error(`Couldn't look at ${path} (${code ?? "error"}). No secrets file or config was written.`, { cause: err });
	}
}

export const realSecretsPathIo: SecretsPathIo = {
	look(p) {
		try {
			const st = statSync(p, { bigint: true });
			return { kind: "ok", dev: st.dev, ino: st.ino, mtime: st.mtimeNs, ctime: st.ctimeNs };
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			return code === "ENOENT" || code === "ENOTDIR" ? { kind: "missing" } : { kind: "error" };
		}
	},
	place: (p, trustedUid) => resolveWriteTarget(p, trustedUid),
	isDir: (p) => statIfThere(p)?.isDirectory() ?? false,
	entries(p) {
		try {
			const v = JSON.parse(String(readFileSync(p, "utf8")));
			if (!v || typeof v !== "object" || Array.isArray(v)) return "unreadable";
			// Only non-empty texts are tokens, as readSecretsFile counts them.
			return Object.values(v).some((x) => typeof x === "string" && x.length > 0) ? "entries" : "empty";
		} catch {
			return "unreadable"; // a file that can't be read is not taken for an empty one
		}
	},
	sameFile(a, b) {
		try {
			const x = statSync(a, { bigint: true });
			const y = statSync(b, { bigint: true });
			return x.dev === y.dev && x.ino === y.ino ? "same" : "different";
		} catch {
			return "unknown";
		}
	},
	folderExists: (p) => statIfThere(p)?.isDirectory() ?? false,
	statDir(p) {
		const st = statIfThere(p);
		return st?.isDirectory() ? { mode: st.mode, uid: st.uid, gid: st.gid } : undefined;
	}
};

const PLAIN = /^\/[A-Za-z0-9_./-]+$/;

/** Places the service doesn't see: its unit has PrivateTmp and ProtectHome. */
export const HIDDEN_FROM_SERVICE = ["/tmp", "/var/tmp", "/home", "/root", "/run/user"];

export interface PathPolicy {
	/** The service user, when it exists already. */
	service?: { uid?: number; gid?: number };
	/** The user whose folders count as nobody else's. Root. */
	trustedUid?: number;
	/** The places the service doesn't see. Tests that work in a checkout under /home pass their own list. */
	hidden?: string[];
	/** The config folder, when it doesn't exist yet and this run will make it. */
	toBeMade?: string | undefined;
	/** The config folder: the run sets its group and mode itself, so they aren't judged as found. */
	own?: string;
}

function copyText(inForce: string, next: string, configPath: string, newExists: boolean, deployed: boolean): string {
	const head = `The secrets file is ${inForce}, and this run names ${next}. The installer doesn't touch ${inForce}. To use ${next}:`;
	const step1 =
		PLAIN.test(inForce) && PLAIN.test(next)
			? `  1. sudo cp -np ${inForce} ${next}`
			: `  1. copy it to ${next} by hand, keeping its mode and owner`;
	const exists = newExists
		? `\nA file is already at ${next}, and cp -np leaves an existing file alone: make sure ${next} is the file you want, or use another path.`
		: "";
	const stays = `\n${inForce} stays and may still hold the tokens.`;
	if (!deployed) return `${head}\n${step1}\nthen run the same command again.${exists}${stays}`;
	return `${head}\n${step1}\n  2. set "secrets": { "path": "${next}" } in ${configPath}, and keep the provider\n  3. run the installer again without --secrets-path${exists}${stays}`;
}

/**
 * A path the service can't read, or that others can change, stops the run before anything is
 * written: `--check` runs as root and wouldn't see it.
 */
export function checkServicePath(next: string, io: SecretsPathIo, policy: PathPolicy = {}): void {
	const trusted = policy.trustedUid ?? 0;
	const hidden = (policy.hidden ?? HIDDEN_FROM_SERVICE).find((d) => next === d || next.startsWith(`${d}/`));
	if (hidden)
		throw new Error(
			`${next} is under ${hidden}, which the service doesn't see (its unit has PrivateTmp and ProtectHome). Use another folder. No secrets file or config was written.`
		);
	const folder = dirname(next);
	const isOwn = (dir: string): boolean => policy.own !== undefined && (dir === policy.own || io.sameFile(dir, policy.own) === "same");
	const parts = folder.split("/").filter(Boolean);
	for (let i = 1; i <= parts.length; i++) {
		const dir = "/" + parts.slice(0, i).join("/");
		const st = io.statDir(dir);
		if (!st) break; // a missing folder is its own stop
		const { uid, gid } = policy.service ?? {};
		const searchable =
			(st.mode & 0o001) !== 0 ||
			(gid !== undefined && st.gid === gid && (st.mode & 0o010) !== 0) ||
			(uid !== undefined && st.uid === uid && (st.mode & 0o100) !== 0);
		if (!searchable && !isOwn(dir))
			throw new Error(`the service user can't enter ${dir}, so it couldn't read ${next}. No secrets file or config was written.`);
	}
	const st = io.statDir(folder);
	if (st) {
		const { uid, gid } = policy.service ?? {};
		const ownerOk = st.uid === trusted || (uid !== undefined && st.uid === uid);
		const groupWritableByOthers = (st.mode & 0o020) !== 0 && st.gid !== 0 && (gid === undefined || st.gid !== gid);
		if (!ownerOk || (!isOwn(folder) && ((st.mode & 0o002) !== 0 || groupWritableByOthers)))
			throw new Error(
				`${folder} can be changed by other users, who could replace the secrets file. No secrets file or config was written.`
			);
	}
}

/** The place of a new path that lies in the folder this run will make, else undefined. */
function inTheNewFolder(o: { next: string } & PathPolicy, io: SecretsPathIo): string | undefined {
	if (o.toBeMade === undefined) return undefined;
	try {
		io.place(o.next, o.trustedUid);
	} catch (err) {
		if (!(err instanceof MissingFolderError)) return undefined;
		const planned = placeToBe(o.next);
		if (planned !== undefined && dirname(planned) === o.toBeMade) return planned;
	}
	return undefined;
}

function relativeStop(path: string, where: string): string {
	return `secrets.path must be an absolute path, got "${path}". The service reads it as ${resolve("/", path)}. Write the full path in ${where}, then run this again.`;
}

function brokenStop(path: string): string {
	return `The secrets file ${path} exists but can't be used (it isn't a list of names and tokens, or it can't be read). Nothing from it is shown here. Fix it or restore it from a copy, then run this again. No secrets file or config was written.`;
}

function unknownStop(old: string, next: string): string {
	return `Couldn't check ${old} against ${next}: it may be the same file under another name. Look at ${old}, then run this again. No secrets file or config was written.`;
}

/**
 * The path the run writes, or a stop. `deployed` is whether a config is there, `provider` the one it
 * names (systemd-creds when it names none). The result is always the path the new config names;
 * `old` is the path in force when it is another name, for {@link oldFileNote} after the write.
 */
export function planSecretsPath(
	o: {
		inForce: string;
		next: string;
		configPath: string;
		deployed: boolean;
		provider: "file" | "systemd-creds";
	} & PathPolicy,
	io: SecretsPathIo = realSecretsPathIo
): { path: string; old?: string; place?: string } {
	// The same text is the same file, and a path already in force is used as it stands, `..` or not.
	if (o.next === o.inForce) return { path: o.next };
	// A path given anew is checked first, before any stop that prints a command: one the service can't use must
	// never be offered as the place to copy to. Text is never compared: only the device and file number say "same".
	if (o.next.split("/").includes(".."))
		throw new Error(`${o.next} has a .. part; give the path without .. . No secrets file or config was written.`);
	if (io.isDir(o.next)) throw new Error(`${o.next} is a folder; name the file inside it. No secrets file or config was written.`);
	const folder = dirname(o.next);
	const there = io.folderExists(folder);
	const made = there ? undefined : inTheNewFolder(o, io);
	if (!there && made === undefined)
		throw new Error(`the folder ${folder} doesn't exist; the installer doesn't create it. No secrets file or config was written.`);
	// What the system means by the new path is asked once, and every later step uses that place. The service
	// opens the text as it stands, so the place is checked as the text and as the real place both.
	let place: string;
	try {
		place = made ?? io.place(o.next, o.trustedUid);
	} catch (err) {
		if (err instanceof PlaceRuleError) throw err;
		throw new Error(
			`Couldn't look at ${o.next} (${(err as NodeJS.ErrnoException).code ?? "error"}). No secrets file or config was written.`,
			{ cause: err }
		);
	}
	const policy = { ...o, own: dirname(o.configPath) };
	checkServicePath(o.next, io, policy); // first
	if (place !== o.next) checkServicePath(place, io, policy);
	// An error from the system is never "not there".
	const oldLook = io.look(o.inForce);
	const newLook = io.look(o.next);
	for (const [path, l] of [
		[o.inForce, oldLook],
		[o.next, newLook]
	] as const)
		if (l.kind === "error")
			throw new Error(`Couldn't look at ${path}. Look at it, then run this again. No secrets file or config was written.`);
	const oldThere = oldLook.kind === "ok";
	const newThere = newLook.kind === "ok";
	// A file that can't be used is not an empty one, whatever the mode, and it is never gone on from. Nothing of it is printed.
	if (oldThere && io.entries(o.inForce) === "unreadable") throw new Error(brokenStop(o.inForce));
	const cmp = oldThere && newThere ? io.sameFile(o.inForce, o.next) : "different";
	if (oldThere && cmp === "same") {
		// Another name for the file in force: a link, a linked folder, a mount or a hard link. The write replaces
		// the file at the new name; the note at the end says whether the old name still holds the old one.
		return { path: o.next, old: o.inForce, place };
	}
	if (oldThere) {
		if (cmp === "unknown") throw new Error(unknownStop(o.inForce, o.next));
		if (o.deployed) {
			// A file in force holds the tokens the service reads now; the copy is the operator's step.
			if (o.provider === "file") throw new Error(copyText(o.inForce, o.next, o.configPath, newThere, true));
		} else if (io.entries(o.inForce) === "entries") {
			// Without a config, a named file that already holds tokens is the one to go on with.
			const named = newThere ? io.entries(o.next) : "missing";
			if (named === "entries") return { path: o.next, old: o.inForce, place };
			if (newThere)
				throw new Error(
					`The secrets file is ${o.inForce}, and this run names ${o.next}, which holds no tokens. Use another path, or put the right file at ${o.next}. ${o.inForce} stays and may still hold the tokens. No secrets file or config was written.`
				);
			throw new Error(copyText(o.inForce, o.next, o.configPath, false, false));
		} else if (newThere && io.entries(o.next) === "unreadable") {
			// No tokens to keep at the old path, and a named file the run would have to read and can't.
			throw new Error(brokenStop(o.next));
		}
	}
	return { path: o.next, old: o.inForce, place };
}

/**
 * What to say about the old path, asked once the install has finished without an error. A name that
 * is gone, or the same device and file number, gets no note. Equal modified and changed times only
 * choose the text; they never prove another file. The texts give no advice to remove anything.
 */
export function oldFileNote(old: string | undefined, next: string, io: SecretsPathIo = realSecretsPathIo): string[] {
	if (!old) return [];
	const o = io.look(old);
	if (o.kind === "missing") return [];
	if (o.kind === "error")
		return [`note: Couldn't look at ${old}. Before you remove anything there, make sure it isn't the same file under another name.`];
	const n = io.look(next);
	if (n.kind === "ok" && n.dev === o.dev && n.ino === o.ino) return [];
	const times = (t: bigint | undefined): t is bigint => typeof t === "bigint" && t > 0n;
	if (n.kind === "ok" && times(o.mtime) && times(o.ctime) && o.mtime === n.mtime && o.ctime === n.ctime)
		return [`note: ${old} looks like the same file under another name. Don't remove it.`];
	return [
		`note: The service now reads ${next}. ${old} is still there and may hold tokens. Before you remove it, make sure it isn't the same file under another name.`
	];
}

/**
 * The secrets path in force: the deployed config's own, else the one the daemon printed. The daemon prints the
 * default for a config its loader refuses, so the deployed config is asked first. A relative path in it stops the
 * run, whatever the run names: the service reads it from `/`, so nothing is looked at under the text as written.
 */
export function secretsPathInForce(current: { secrets?: { path?: string } } | null, printed: string, configPath: string): string {
	const own = current?.secrets?.path;
	if (typeof own !== "string" || own === "") return printed;
	if (!isAbsolute(own)) throw new Error(relativeStop(own, configPath));
	return own;
}

/**
 * What the installer does about the secrets file's path, in one function so a test can drive it:
 * the path in force (the deployed config's own, else the one the daemon printed), the path the new
 * config names, the stop or the plan, the real place of the path that will be written, and the file
 * read again from there so tokens already in it are kept. `after` is called once the file is written.
 */
export function planInstallSecretsPath(
	o: {
		current: { secrets?: { path?: string; provider?: string } } | null;
		merged: { secrets?: { path?: string } };
		printed: string;
		configPath: string;
		readExisting: (path: string) => Record<string, string>;
		/** The config folder, when this run will make it. */
		toBeMade?: string | undefined;
		/** The real place of the path the run writes; a new path's own is worked out by {@link planSecretsPath}. */
		placeOf: () => string | undefined;
		io?: SecretsPathIo;
	} & PathPolicy
): { path: string; place: string | undefined; existingFile: Record<string, string>; after: () => string[] } {
	const inForce = secretsPathInForce(o.current, o.printed, o.configPath);
	// An empty path is no path, as before.
	const next = o.merged.secrets?.path || inForce;
	if (!isAbsolute(next)) throw new Error(relativeStop(next, "the --config file, or give --secrets-path"));
	const io = o.io ?? realSecretsPathIo;
	const planned = planSecretsPath(
		{
			inForce,
			next,
			configPath: o.configPath,
			deployed: o.current !== null,
			provider: o.current?.secrets?.provider === "file" ? "file" : "systemd-creds",
			...(o.service ? { service: o.service } : {}),
			...(o.trustedUid !== undefined ? { trustedUid: o.trustedUid } : {}),
			...(o.hidden ? { hidden: o.hidden } : {}),
			toBeMade: o.toBeMade
		},
		io
	);
	// Worked out once: here only for a path planSecretsPath didn't look up (the one already in force).
	const place = planned.place ?? o.placeOf();
	return { path: planned.path, place, existingFile: o.readExisting(planned.path), after: () => oldFileNote(planned.old, planned.path, io) };
}
