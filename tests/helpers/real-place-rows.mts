/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/real-place-rows.mts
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
 * The rows of the real-place tests (#438), as plain functions of the modules under test. A row builds its
 * paths as text on real files, runs one step the installer makes, and returns null when everything is as
 * expected, else the first thing that wasn't.
 */
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from "node:fs";
import { dirname, join } from "node:path";

/** The functions a row calls; each is taken from the source under test. */
export interface Mods {
	writeSecretsFile: (path: string, secrets: Record<string, string>, owner: { gid?: number }, io?: any) => void;
	readSecretsFile: (path: string) => Record<string, string>;
	writeConfigFile: (path: string, obj: unknown, group: string, io?: any) => void;
	storeSeed: (o: any) => unknown;
	installPlaces:
		| ((
				paths: { config: string; secrets: string },
				trustedUid?: number
		  ) => { config: string; secrets: string | undefined; secretsFolderMissing?: Error; toBeMade?: string })
		| undefined;
	writeStateAtomic: (path: string, state: any, owner: { uid: number; gid: number }, io?: any) => void;
	resolveWriteTarget: (path: string, trustedUid?: number) => string;
	removeLeftoverTemps: (path: string, trustedUid?: number, place?: string) => void;
	readDeployedConfig: (path: string) => unknown;
	isThere: ((path: string) => boolean) | undefined;
	/** The source folder under test, for the rows that read the installer's own wiring. */
	srcDir: string;
}

export interface Row {
	id: string;
	run: (m: Mods, d: string) => string | null;
}

const ME = process.getuid?.() ?? 0;
const GID = process.getgid?.() ?? 0;
const GROUP = execFileSync("id", ["-gn"], { encoding: "utf8" }).trim();
const OLD: Record<string, string> = { old: "OLD-TOKEN" };
const text = (o: unknown): string => JSON.stringify(o, null, "\t") + "\n";
const put = (p: string, o: unknown): void => {
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, text(o), { mode: 0o600 });
};
const rel = (d: string, p: string): string => p.slice(d.length + 1);

/** Every file under `d` with its content, links shown as what they point to. */
function snapshot(d: string, prefix = ""): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of readdirSync(d).sort()) {
		const p = join(d, name);
		const st = lstatSync(p);
		if (st.isSymbolicLink()) out[prefix + name] = `-> ${readlinkSync(p)}`;
		else if (st.isDirectory()) Object.assign(out, snapshot(p, `${prefix}${name}/`));
		else out[prefix + name] = readFileSync(p, "utf8");
	}
	return out;
}

/** The folders under `d` that hold a temp file of an atomic write. */
function tempFolders(d: string): string[] {
	const found: string[] = [];
	const walk = (dir: string): void => {
		for (const name of readdirSync(dir)) {
			const p = join(dir, name);
			const st = lstatSync(p);
			if (st.isDirectory() && !st.isSymbolicLink()) walk(p);
			else if (/^\..*\.[0-9a-f]{16}\.tmp$/.test(name)) found.push(realpathSync(dir));
		}
	};
	walk(d);
	return found;
}

interface Shape {
	name: string;
	existed: boolean;
	/** Builds the tree under `d`. `path` is the text the config would hold, `real` the file that really is meant. */
	build: (d: string) => { path: string; real: string };
}

const SHAPES: Shape[] = [
	{ name: "plain file", existed: true, build: (d) => (put(`${d}/s.json`, OLD), { path: `${d}/s.json`, real: `${d}/s.json` }) },
	{ name: "file not there yet", existed: false, build: (d) => ({ path: `${d}/s.json`, real: `${d}/s.json` }) },
	{
		name: "absolute link",
		existed: true,
		build: (d) => {
			put(`${d}/real/s.json`, OLD);
			symlinkSync(`${d}/real/s.json`, `${d}/s.json`);
			return { path: `${d}/s.json`, real: `${d}/real/s.json` };
		}
	},
	{
		name: "relative link",
		existed: true,
		build: (d) => {
			put(`${d}/real/s.json`, OLD);
			symlinkSync("real/s.json", `${d}/s.json`);
			return { path: `${d}/s.json`, real: `${d}/real/s.json` };
		}
	},
	{
		name: "relative link with ..",
		existed: true,
		build: (d) => {
			put(`${d}/other/s.json`, OLD);
			mkdirSync(`${d}/sub`);
			symlinkSync("../other/s.json", `${d}/sub/s.json`);
			return { path: `${d}/sub/s.json`, real: `${d}/other/s.json` };
		}
	},
	{
		name: "linked folder",
		existed: true,
		build: (d) => {
			put(`${d}/b/c/s.json`, OLD);
			mkdirSync(`${d}/a`);
			symlinkSync(`${d}/b/c`, `${d}/a/link`);
			return { path: `${d}/a/link/s.json`, real: `${d}/b/c/s.json` };
		}
	},
	{
		name: "linked folder + relative link with ..",
		existed: true,
		build: (d) => {
			put(`${d}/b/s.json`, OLD);
			put(`${d}/a/s.json`, { decoy: "DECOY-TOKEN" }); // what a text reading of ../ would hit
			mkdirSync(`${d}/b/c`);
			symlinkSync("../s.json", `${d}/b/c/s.json`);
			symlinkSync(`${d}/b/c`, `${d}/a/link`);
			return { path: `${d}/a/link/s.json`, real: `${d}/b/s.json` };
		}
	},
	{
		name: "chain of two links",
		existed: true,
		build: (d) => {
			put(`${d}/end/s.json`, OLD);
			mkdirSync(`${d}/mid`);
			symlinkSync("../end/s.json", `${d}/mid/s.json`);
			symlinkSync(`${d}/mid/s.json`, `${d}/s.json`);
			return { path: `${d}/s.json`, real: `${d}/end/s.json` };
		}
	},
	{
		name: "installed path with .. (no link)",
		existed: true,
		build: (d) => {
			put(`${d}/s.json`, OLD);
			mkdirSync(`${d}/x`);
			return { path: `${d}/x/../s.json`, real: `${d}/s.json` };
		}
	},
	{
		name: "installed path with .. behind a linked folder",
		existed: true,
		build: (d) => {
			put(`${d}/b/s.json`, OLD);
			put(`${d}/a/s.json`, { decoy: "DECOY-TOKEN" });
			mkdirSync(`${d}/b/c`);
			symlinkSync(`${d}/b/c`, `${d}/a/link`);
			return { path: `${d}/a/link/../s.json`, real: `${d}/b/s.json` };
		}
	},
	{
		name: "link target with .. behind a linked folder",
		existed: true,
		build: (d) => {
			put(`${d}/x/s.json`, OLD);
			mkdirSync(`${d}/x/y`);
			symlinkSync(`${d}/x/y`, `${d}/sub`);
			symlinkSync("sub/../s.json", `${d}/s.json`);
			return { path: `${d}/s.json`, real: `${d}/x/s.json` };
		}
	},
	{
		name: "hard link",
		existed: true,
		build: (d) => {
			put(`${d}/s.json`, OLD);
			linkSync(`${d}/s.json`, `${d}/twin.json`);
			return { path: `${d}/s.json`, real: `${d}/s.json` };
		}
	}
];

interface Op {
	name: string;
	/** What the service reads at the path afterwards. */
	expected: (existed: boolean) => unknown;
	run: (m: Mods, path: string, io: any) => void;
}

const seedOp = (name: string, key: string, seed: string): Op => ({
	name,
	expected: (existed) => ({ ...(existed ? OLD : {}), [key]: seed }),
	// As real-deps.ts does it: one place for the run, read from and handed to the write.
	run: (m, path, io) => {
		const place = m.resolveWriteTarget(path, ME);
		m.storeSeed({
			config: { secrets: { provider: "file" } },
			name: key,
			seed,
			paths: { secrets: path, credsDir: "/nonexistent" },
			io: {
				writeSecretsFile: (p: string, s: Record<string, string>) => m.writeSecretsFile(p, s, { gid: GID }, { ...io, place }),
				readSecretsFile: () => m.readSecretsFile(place)
			}
		});
	}
});

const OPS: Op[] = [
	{
		name: "install without flags",
		expected: (existed) => (existed ? OLD : {}),
		run: (m, path, io) => m.writeSecretsFile(path, m.readSecretsFile(path), { gid: GID }, io)
	},
	{
		name: "install with a new token",
		expected: (existed) => ({ ...(existed ? OLD : {}), fresh: "NEW-TOKEN" }),
		run: (m, path, io) => m.writeSecretsFile(path, { ...m.readSecretsFile(path), fresh: "NEW-TOKEN" }, { gid: GID }, io)
	},
	seedOp("otp rotate", "otp-seed", "NEW-SEED"),
	seedOp("otp setup --scrub", "scrub-seed", "SCRUB-SEED"),
	{ name: "config file", expected: () => ({ fresh: 1 }), run: (m, path, io) => m.writeConfigFile(path, { fresh: 1 }, GROUP, io) }
];

function tryRow(f: () => string | null): string | null {
	try {
		return f();
	} catch (err) {
		return `threw: ${(err as Error).message.split("\n")[0]}`;
	}
}

function shapeRow(shape: Shape, op: Op): Row {
	return {
		id: `${shape.name} x ${op.name}`,
		run: (m, d) =>
			tryRow(() => {
				const { path, real } = shape.build(d);
				const before = snapshot(d);
				const inoBefore = shape.existed ? statSync(real).ino : undefined;
				const tempAt: string[][] = [];
				op.run(m, path, { trustedUid: ME, fchown: () => {}, beforeRename: () => tempAt.push(tempFolders(d)) });
				const read = JSON.parse(readFileSync(path, "utf8"));
				if (JSON.stringify(read) !== JSON.stringify(op.expected(shape.existed)))
					return `the service reads ${JSON.stringify(read)}, not what was stored`;
				if (tempAt.length !== 1) return "the write didn't reach its rename once";
				const want = [realpathSync(dirname(real))];
				if (JSON.stringify(tempAt[0]) !== JSON.stringify(want))
					return `the temp file lay in ${tempAt[0]!.map((t) => rel(d, t))}, not in ${rel(d, want[0]!)}`;
				const after = snapshot(d);
				for (const [name, content] of Object.entries(before))
					if (name !== rel(d, real) && after[name] !== content) return `another file changed: ${name}`;
				for (const name of Object.keys(after)) if (!(name in before) && name !== rel(d, real)) return `a new file is left: ${name}`;
				if (shape.existed && statSync(real).ino === inoBefore) return "the real file was not replaced";
				if (!shape.existed && !existsSync(real)) return "the real file was not created";
				return null;
			})
	};
}

/** The OTP state file: the temp file lies in the real folder, a link as the last part is replaced, not followed. */
function stateRow(name: string, build: (d: string) => { path: string; real: string; changed: string; lastLink: boolean }): Row {
	return {
		id: `${name} x state file`,
		run: (m, d) =>
			tryRow(() => {
				const { path, real, changed, lastLink } = build(d);
				const before = snapshot(d);
				const tempAt: string[][] = [];
				m.writeStateAtomic(
					path,
					{ version: 1, lastAcceptedStep: 7, users: {} },
					{ uid: ME, gid: GID },
					{ fchown: () => {}, beforeRename: () => tempAt.push(tempFolders(d)) }
				);
				if (JSON.parse(readFileSync(path, "utf8")).lastAcceptedStep !== 7) return "the service doesn't read what was stored";
				const want = [realpathSync(dirname(real))];
				if (tempAt.length !== 1 || JSON.stringify(tempAt[0]) !== JSON.stringify(want))
					return `the temp file lay in ${(tempAt[0] ?? []).map((t) => rel(d, t))}, not in ${rel(d, want[0]!)}`;
				const after = snapshot(d);
				for (const [n, content] of Object.entries(before)) if (n !== changed && after[n] !== content) return `another file changed: ${n}`;
				if (lastLink && lstatSync(path).isSymbolicLink()) return "the link was followed, not replaced";
				return null;
			})
	};
}

const STATE_ROWS: Row[] = [
	stateRow(
		"plain path",
		(d) => (
			put(`${d}/state.json`, { old: 1 }),
			{ path: `${d}/state.json`, real: `${d}/state.json`, changed: "state.json", lastLink: false }
		)
	),
	stateRow("installed path with .. behind a linked folder", (d) => {
		put(`${d}/b/state.json`, { old: 1 });
		put(`${d}/a/state.json`, { decoy: 1 });
		mkdirSync(`${d}/b/c`);
		symlinkSync(`${d}/b/c`, `${d}/a/link`);
		return { path: `${d}/a/link/../state.json`, real: `${d}/b/state.json`, changed: "b/state.json", lastLink: false };
	}),
	stateRow("link as the last part", (d) => {
		put(`${d}/elsewhere/state.json`, { old: 1 });
		symlinkSync(`${d}/elsewhere/state.json`, `${d}/state.json`);
		return { path: `${d}/state.json`, real: `${d}/state.json`, changed: "state.json", lastLink: true };
	})
];

const throwsWith = (f: () => unknown, re: RegExp): string | null => {
	try {
		f();
	} catch (err) {
		return re.test(`${(err as Error).name}: ${(err as Error).message}`)
			? null
			: `threw ${(err as Error).name}: ${(err as Error).message.split("\n")[0]}`;
	}
	return "didn't throw";
};
/** Whether this process can still look into a folder with no mode (root can). */
const canLookIntoClosed = (folder: string): boolean => {
	try {
		readdirSync(folder);
		return true;
	} catch {
		return false;
	}
};
const own = { trustedUid: ME, fchown: (): void => {} };

const EXTRA_ROWS: Row[] = [
	{
		id: "a path ending in / is refused",
		run: (m, d) => (put(`${d}/s.json`, OLD), throwsWith(() => m.resolveWriteTarget(`${d}/s.json/`, ME), /doesn't name a file/))
	},
	{
		id: "a link target ending in / is refused",
		run: (m, d) => {
			put(`${d}/real/s.json`, OLD);
			symlinkSync(`${d}/real/s.json/`, `${d}/s.json`);
			return throwsWith(() => m.resolveWriteTarget(`${d}/s.json`, ME), /doesn't name a file/);
		}
	},
	{
		id: "otp rotate with a path ending in / keeps every token",
		run: (m, d) => {
			put(`${d}/s.json`, { a: "A-TOKEN", b: "B-TOKEN" });
			const before = snapshot(d);
			const threw = tryRow(() => {
				seedOp("otp rotate", "otp-seed", "S").run(m, `${d}/s.json/`, own);
				return null;
			});
			if (threw === null) return "it went on";
			return JSON.stringify(snapshot(d)) === JSON.stringify(before) ? null : "the file or its folder changed";
		}
	},
	{
		id: "a missing folder is told by name",
		run: (m, d) =>
			throwsWith(
				() => m.resolveWriteTarget(`${d}/nope/s.json`, ME),
				/^MissingFolderError: the folder .* doesn't exist; nothing was changed/
			)
	},
	{
		id: "a folder that is a file is not 'missing'",
		run: (m, d) => (
			writeFileSync(`${d}/file`, "x"),
			throwsWith(() => m.resolveWriteTarget(`${d}/file/s.json`, ME), /^(?!MissingFolderError).*ENOTDIR/)
		)
	},
	{
		id: "a folder that can't be entered stops the place and the temp look",
		run: (m, d) => {
			put(`${d}/closed/s.json`, OLD);
			chmodSync(`${d}/closed`, 0o000);
			try {
				if (canLookIntoClosed(`${d}/closed`)) return null; // root: a closed folder is open
				return (
					throwsWith(() => m.resolveWriteTarget(`${d}/closed/s.json`, ME), /EACCES/) ??
					throwsWith(() => m.removeLeftoverTemps(`${d}/closed/s.json`, ME), /EACCES/)
				);
			} finally {
				chmodSync(`${d}/closed`, 0o700);
			}
		}
	},
	{
		id: "a folder that can be entered but not listed stops the temp look",
		run: (m, d) => {
			mkdirSync(`${d}/dark`);
			chmodSync(`${d}/dark`, 0o300);
			try {
				if (canLookIntoClosed(`${d}/dark`)) return null;
				return throwsWith(() => m.removeLeftoverTemps(`${d}/dark/s.json`, ME), /EACCES/);
			} finally {
				chmodSync(`${d}/dark`, 0o700);
			}
		}
	},
	{
		id: "a link changed before the rename: nothing is written",
		run: (m, d) => {
			put(`${d}/one/s.json`, OLD);
			put(`${d}/two/s.json`, { two: "TWO" });
			symlinkSync(`${d}/one/s.json`, `${d}/s.json`);
			const before = snapshot(d);
			const r = throwsWith(
				() =>
					m.writeSecretsFile(
						`${d}/s.json`,
						{ a: "b" },
						{},
						{
							...own,
							beforeRename: () => {
								rmSync(`${d}/s.json`);
								symlinkSync(`${d}/two/s.json`, `${d}/s.json`);
							}
						}
					),
				/now means another file/
			);
			if (r) return r;
			const after = snapshot(d);
			return after["one/s.json"] === before["one/s.json"] &&
				after["two/s.json"] === before["two/s.json"] &&
				!Object.keys(after).some((n) => n.endsWith(".tmp"))
				? null
				: "a file changed or a temp file is left";
		}
	},
	{
		id: "a place handed to the write is kept, and a link moved after it stops the write",
		run: (m, d) => {
			put(`${d}/one/s.json`, OLD);
			put(`${d}/two/s.json`, { two: "TWO" });
			symlinkSync(`${d}/one/s.json`, `${d}/s.json`);
			const place = m.resolveWriteTarget(`${d}/s.json`, ME);
			rmSync(`${d}/s.json`);
			symlinkSync(`${d}/two/s.json`, `${d}/s.json`);
			const before = snapshot(d);
			const r = throwsWith(() => m.writeSecretsFile(`${d}/s.json`, { a: "b" }, {}, { ...own, place }), /now means another file/);
			if (r) return r;
			return JSON.stringify(snapshot(d)) === JSON.stringify(before) ? null : "a file changed or a temp file is left";
		}
	},
	{
		id: "readSecretsFile: only ENOENT is absent",
		run: (m, d) => {
			writeFileSync(`${d}/file`, "x");
			if (JSON.stringify(m.readSecretsFile(`${d}/none.json`)) !== "{}") return "an absent file isn't {}";
			return throwsWith(() => m.readSecretsFile(`${d}/file/x`), /can't be used \(ENOTDIR\)/);
		}
	},
	{
		id: "readDeployedConfig and isThere: only ENOENT is absent",
		run: (m, d) => {
			writeFileSync(`${d}/file`, "x");
			if (!m.isThere) return "isThere doesn't exist";
			if (m.isThere(`${d}/none`) !== false || m.isThere(`${d}/file`) !== true) return "isThere is wrong for a present and an absent path";
			if (m.readDeployedConfig(`${d}/none.json`) !== null) return "an absent config isn't a first install";
			return throwsWith(() => m.isThere!(`${d}/file/x`), /ENOTDIR/) ?? throwsWith(() => m.readDeployedConfig(`${d}/file/x`), /ENOTDIR/);
		}
	},
	{
		id: "a leftover temp file beside the handed place is removed, though the link moved",
		run: (m, d) => {
			put(`${d}/one/s.json`, OLD);
			put(`${d}/two/s.json`, { two: "TWO" });
			symlinkSync(`${d}/one/s.json`, `${d}/s.json`);
			const place = m.resolveWriteTarget(`${d}/s.json`, ME);
			rmSync(`${d}/s.json`);
			symlinkSync(`${d}/two/s.json`, `${d}/s.json`);
			const leftover = (n: string): string => `${d}/one/.s.json.${n}.tmp`;
			writeFileSync(leftover("0123456789abcdef"), "plaintext");
			m.removeLeftoverTemps(`${d}/s.json`, ME, place);
			if (existsSync(leftover("0123456789abcdef"))) return "removeLeftoverTemps looked somewhere else than the handed place";
			writeFileSync(leftover("fedcba9876543210"), "plaintext");
			const r = throwsWith(() => m.writeSecretsFile(`${d}/s.json`, { a: "b" }, {}, { ...own, place }), /now means another file/);
			if (r) return r;
			return existsSync(leftover("fedcba9876543210")) ? "a write with a handed place didn't clear the leftovers beside it" : null;
		}
	},
	{
		id: "installPlaces gives the real place of each of the two files",
		run: (m, d) => {
			put(`${d}/cfg/config.json`, OLD);
			put(`${d}/b/c/s.json`, OLD);
			mkdirSync(`${d}/a`);
			symlinkSync(`${d}/b/c`, `${d}/a/link`);
			if (!m.installPlaces) return "installPlaces doesn't exist";
			const got = m.installPlaces({ config: `${d}/cfg/config.json`, secrets: `${d}/a/link/s.json` }, ME);
			const want = { config: `${realpathSync(d)}/cfg/config.json`, secrets: `${realpathSync(d)}/b/c/s.json` };
			return got.config === want.config && got.secrets === want.secrets && got.secretsFolderMissing === undefined
				? null
				: `got ${JSON.stringify({ config: rel(d, got.config), secrets: got.secrets && rel(d, got.secrets) })}`;
		}
	},
	{
		id: "installPlaces: a folder that is simply missing is told, every other error throws",
		run: (m, d) => {
			put(`${d}/cfg/config.json`, OLD);
			writeFileSync(`${d}/file`, "x");
			if (!m.installPlaces) return "installPlaces doesn't exist";
			const config = `${d}/cfg/config.json`;
			const gone = m.installPlaces({ config, secrets: `${d}/nope/s.json` }, ME);
			if (gone.secrets !== undefined || gone.secretsFolderMissing?.name !== "MissingFolderError")
				return "a missing secrets folder isn't told";
			return (
				throwsWith(() => m.installPlaces!({ config, secrets: `${d}/file/s.json` }, ME), /ENOTDIR/) ??
				(m.installPlaces({ config: `${d}/nope/config.json`, secrets: `${d}/cfg/s.json` }, ME).toBeMade === `${realpathSync(d)}/nope`
					? null
					: "a config folder that is simply missing isn't told")
			);
		}
	},
	{
		id: "a state file whose folder can't be worked out: the write stops and no temp file is made",
		run: (m, d) => {
			mkdirSync(`${d}/a`);
			symlinkSync(`${d}/b/nope`, `${d}/a/link`);
			let reached = 0;
			const r = throwsWith(
				() =>
					m.writeStateAtomic(
						`${d}/a/link/../st.json`,
						{ version: 1, lastAcceptedStep: 0, users: {} },
						{ uid: ME, gid: GID },
						{
							fchown: () => {},
							beforeRename: () => reached++
						}
					),
				/ENOENT/
			);
			return r ?? (reached === 0 ? null : "a temp file was made before it stopped");
		}
	},
	{
		id: "the installer works its places out once and hands them on",
		run: (m) => {
			const src = readFileSync(`${m.srcDir}/cli/install.ts`, "utf8");
			const pre = readFileSync(`${m.srcDir}/cli/preflight.ts`, "utf8");
			const flow = readFileSync(`${m.srcDir}/cli/stores-flow.ts`, "utf8");
			for (const n of ["filePlace: secretsPlace,", "o.writeConfig(merged, configPlace)", "folderMissing: secretsFolderMissing,"])
				if (!pre.includes(n)) return `preflight.ts lacks: ${n}`;
			if (!src.includes("{ place }")) return "install.ts doesn't hand the config's place to the write";
			if (!flow.includes('if (found.provider === "file" && o.folderMissing) throw o.folderMissing;'))
				return "a missing secrets folder doesn't stop the file backend";
			// the store step writes and looks for leftover temp files at that place
			const stores = readFileSync(`${m.srcDir}/cli/stores-real.ts`, "utf8");
			for (const n of ["{ place: o.filePlace }", "removeLeftoverTemps(o.filePath, ov.trustedUid, o.filePlace)"])
				if (!stores.includes(n)) return `stores-real.ts lacks: ${n}`;
			const calls = (text: string): number => (text.match(/\binstallPlaces\(/g) ?? []).length;
			if (calls(pre) !== 1 || calls(src) !== 0 || /\bresolveWriteTarget\(/.test(src + pre))
				return "the places are worked out other than once, through installPlaces";
			if (/existsSync\(join\(credsDir/.test(src)) return "install.ts takes an error on a .cred file for 'not there'";
			return null;
		}
	},
	{
		id: "otp rotate and otp setup --scrub work one place out for the run",
		run: (m) => {
			const src = readFileSync(`${m.srcDir}/cli/real-deps.ts`, "utf8");
			const need = [
				'const place = cfg.secrets?.provider === "file" ? resolveWriteTarget(secrets) : undefined;',
				"readSecretsFile: (p) => readSecretsFile(place ?? p)",
				"place === undefined ? {} : { place }"
			];
			for (const n of need) if (!src.includes(n)) return `real-deps.ts lacks: ${n}`;
			return (src.match(/\bresolveWriteTarget\(/g) ?? []).length === 1 ? null : "more than one place is worked out for the run";
		}
	},
	{
		id: "a link in a folder others can write to is refused",
		run: (m, d) => {
			put(`${d}/real/s.json`, OLD);
			chmodSync(d, 0o755);
			symlinkSync(`${d}/real/s.json`, `${d}/s.json`);
			return throwsWith(
				() => m.writeSecretsFile(`${d}/s.json`, { a: "b" }, {}, { ...own, trustedUid: ME + 1 }),
				/is a link in a folder that others can write to/
			);
		}
	},
	{
		id: "a link that points nowhere is refused",
		run: (m, d) => {
			symlinkSync(`${d}/gone.json`, `${d}/s.json`);
			return throwsWith(() => m.writeSecretsFile(`${d}/s.json`, { a: "b" }, {}, own), /doesn't exist; nothing was changed/);
		}
	}
];

/*
 * Every shape the secrets path can have, against every state of the file it means. The installer goes on
 * with "place" (both backends) and with "missing" (systemd-creds only; the file backend stops). Everything
 * else stops it for both.
 */
type Outcome = "place" | "missing" | "refused" | "unreadable";
type Kind = "file" | "link" | "link to a link" | "folder link";
type State =
	"target there" | "target gone" | "target's folder gone" | "folder unreadable" | "trailing slash" | "trailing slash on the target";

function expected(kind: Kind, state: State): Outcome {
	const byLink = kind !== "file";
	switch (state) {
		case "target there":
			return "place";
		case "target gone":
			return kind === "link" || kind === "link to a link" ? "refused" : "place";
		case "target's folder gone":
			return byLink ? "refused" : "missing";
		case "folder unreadable":
			return "unreadable";
		default:
			return "refused";
	}
}

/** Builds one shape in one state under `d`; `path` is the text the config would hold, `file` the file meant. */
function buildCell(d: string, kind: Kind, state: State): { path: string; file: string; closed?: string } {
	const folder = `${d}/t/sub`;
	const file = `${folder}/s.json`;
	if (state !== "target's folder gone") mkdirSync(folder, { recursive: true });
	if (state !== "target's folder gone" && state !== "target gone") put(file, OLD);
	const target = state === "trailing slash on the target" ? `${file}/` : file;
	let path = file;
	if (kind === "link") symlinkSync(target, (path = `${d}/top.json`));
	if (kind === "link to a link") {
		symlinkSync(target, `${d}/mid.json`);
		symlinkSync(`${d}/mid.json`, (path = `${d}/top.json`));
	}
	if (kind === "folder link") {
		symlinkSync(folder, `${d}/fl`);
		path = `${d}/fl/s.json`;
	}
	if (state === "trailing slash") path += "/";
	if (state !== "folder unreadable") return { path, file };
	chmodSync(folder, 0);
	return { path, file, closed: folder };
}

function outcome(m: Mods, d: string, path: string, file: string): string {
	if (!m.installPlaces) return "installPlaces doesn't exist";
	put(`${d}/cfg/config.json`, OLD);
	try {
		const got = m.installPlaces({ config: `${d}/cfg/config.json`, secrets: path }, ME);
		if (got.secretsFolderMissing?.name === "MissingFolderError" && got.secrets === undefined) return "missing";
		return got.secrets === `${realpathSync(d)}/${rel(d, file)}` ? "place" : `another place: ${got.secrets}`;
	} catch (err) {
		const e = err as NodeJS.ErrnoException;
		if (e.code === "EACCES") return "unreadable";
		return e.name === "PlaceRuleError" ? "refused" : `${e.name}: ${e.message}`;
	}
}

const MATRIX_ROWS: Row[] = (["file", "link", "link to a link", "folder link"] as const).flatMap((kind) =>
	(["target there", "target gone", "target's folder gone", "folder unreadable", "trailing slash", "trailing slash on the target"] as const)
		.filter((state) => state !== "trailing slash on the target" || kind === "link" || kind === "link to a link")
		.map((state) => ({
			id: `matrix: ${kind}, ${state}: ${expected(kind, state)}`,
			run: (m: Mods, d: string): string | null => {
				const cell = buildCell(d, kind, state);
				try {
					// root looks into a closed folder, so there is nothing to see there
					if (cell.closed && canLookIntoClosed(cell.closed)) return null;
					const got = outcome(m, d, cell.path, cell.file);
					return got === expected(kind, state) ? null : `got ${got}`;
				} finally {
					if (cell.closed) chmodSync(cell.closed, 0o700);
				}
			}
		}))
);

const LINK_ROWS: Row[] = [
	{
		id: "a link into a missing folder is a link to nowhere, not a missing folder",
		run: (m, d) => {
			symlinkSync(`${d}/gone/s.json`, `${d}/s.json`);
			symlinkSync(`${d}/s.json`, `${d}/top.json`);
			const refusal = /^PlaceRuleError: .* is a link to .*, which doesn't exist/;
			return (
				throwsWith(() => m.resolveWriteTarget(`${d}/s.json`, ME), refusal) ??
				throwsWith(() => m.resolveWriteTarget(`${d}/top.json`, ME), refusal)
			);
		}
	},
	{
		id: "a folder missing behind a linked folder is refused too",
		run: (m, d) => {
			mkdirSync(`${d}/mnt`);
			symlinkSync(`${d}/mnt`, `${d}/disk`);
			symlinkSync(`${d}/nowhere`, `${d}/dead`);
			const refusal = /^PlaceRuleError: the folder of .* is behind a link and doesn't exist/;
			return (
				throwsWith(() => m.resolveWriteTarget(`${d}/disk/sub/s.json`, ME), refusal) ??
				throwsWith(() => m.resolveWriteTarget(`${d}/dead/s.json`, ME), refusal)
			);
		}
	},
	{
		id: "installPlaces stops on a secrets link into a missing folder",
		run: (m, d) => {
			put(`${d}/cfg/config.json`, OLD);
			symlinkSync(`${d}/gone/s.json`, `${d}/s.json`);
			if (!m.installPlaces) return "installPlaces doesn't exist";
			return throwsWith(
				() => m.installPlaces!({ config: `${d}/cfg/config.json`, secrets: `${d}/s.json` }, ME),
				/^PlaceRuleError: .*doesn't exist/
			);
		}
	},
	{
		id: "a state path with a trailing slash is not written",
		run: (m, d) => {
			const state = { version: 1, lastAcceptedStep: 0, users: {} };
			const r = throwsWith(
				() => m.writeStateAtomic(`${d}/st.json/`, state, { uid: ME, gid: GID }, { fchown: () => {} }),
				/doesn't name a file/
			);
			return r ?? (readdirSync(d).length === 0 ? null : "something was written");
		}
	}
];

export function allRows(): Row[] {
	const rows: Row[] = [];
	for (const shape of SHAPES) for (const op of OPS) rows.push(shapeRow(shape, op));
	return [...rows, ...STATE_ROWS, ...EXTRA_ROWS, ...MATRIX_ROWS, ...LINK_ROWS];
}
