/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/secrets-path.test.vitest.mts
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
 * `--secrets-path` (or `secrets.path` in a `--config` file) on a first install or with a new path
 * (#429): the file goes where the new config says, a file already there is the one in force next,
 * and the installer never moves a secrets file or deletes an old path. Real files in a scratch folder.
 */
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import {
	planSecretsPath,
	realSecretsPathIo,
	checkServicePath,
	planInstallSecretsPath,
	oldFileNote,
	HIDDEN_FROM_SERVICE,
	type SecretsPathIo
} from "../src/cli/secrets-path.ts";

const ROOT = join(process.cwd(), "tmp", "secrets-path-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

let dir = "";
let oldPath = "";
let newPath = "";
const CONFIG = "/etc/example/config.json";
beforeEach(() => {
	dir = realpathSync(mkdtempSync(join(ROOT, "case-")));
	mkdirSync(join(dir, "old"));
	mkdirSync(join(dir, "new"));
	oldPath = join(dir, "old", "secrets.json");
	newPath = join(dir, "new", "secrets.json");
});
const ME = process.getuid?.() ?? 0;
const GID = process.getgid?.() ?? 0;
/**
 * The tests run as a normal user: its own uid is root's here, and the service user too. The scratch
 * folder lies in the checkout, which is under /home on GitHub's runners, so the list of hidden places is empty.
 */
const policy = { service: { uid: ME, gid: GID }, trustedUid: ME, hidden: [] as string[] };
const base = () => ({ inForce: oldPath, next: newPath, configPath: CONFIG, ...policy });

describe("planSecretsPath", () => {
	it("no path named, or the same text: nothing changes", () => {
		expect(planSecretsPath({ ...base(), next: oldPath, deployed: true, provider: "file" })).toEqual({ path: oldPath });
		expect(planSecretsPath({ ...base(), next: oldPath, deployed: false, provider: "file" })).toEqual({ path: oldPath });
	});

	it("a first install: the file goes to the new path", () => {
		expect(planSecretsPath({ ...base(), deployed: false, provider: "file" })).toEqual({ path: newPath, old: oldPath, place: newPath });
	});

	it("a switch from systemd-creds: the new path, and the old name is looked at after the write", () => {
		writeFileSync(oldPath, '{"a": "x"}');
		expect(planSecretsPath({ ...base(), deployed: true, provider: "systemd-creds" })).toEqual({
			path: newPath,
			old: oldPath,
			place: newPath
		});
		rmSync(oldPath);
		expect(planSecretsPath({ ...base(), deployed: true, provider: "systemd-creds" })).toEqual({
			path: newPath,
			old: oldPath,
			place: newPath
		});
	});

	it("a file that is already at the new path is fine when file isn't in force yet", () => {
		writeFileSync(newPath, '{"a": "x"}');
		expect(planSecretsPath({ ...base(), deployed: true, provider: "systemd-creds" })).toEqual({
			path: newPath,
			old: oldPath,
			place: newPath
		});
		expect(planSecretsPath({ ...base(), deployed: false, provider: "file" })).toEqual({ path: newPath, old: oldPath, place: newPath });
	});

	it("a folder that doesn't exist stops the run", () => {
		const next = join(dir, "missing", "secrets.json");
		expect(() => planSecretsPath({ ...base(), next, deployed: false, provider: "file" })).toThrow(
			`the folder ${join(dir, "missing")} doesn't exist; the installer doesn't create it. No secrets file or config was written.`
		);
	});

	it("file in force and another file at the new path: stops, and gives the copy command", () => {
		writeFileSync(oldPath, '{"a": "x"}');
		let msg = "";
		try {
			planSecretsPath({ ...base(), deployed: true, provider: "file" });
		} catch (e) {
			msg = (e as Error).message;
		}
		expect(msg).toBe(
			`The secrets file is ${oldPath}, and this run names ${newPath}. The installer doesn't touch ${oldPath}. To use ${newPath}:\n` +
				`  1. sudo cp -np ${oldPath} ${newPath}\n` +
				`  2. set "secrets": { "path": "${newPath}" } in ${CONFIG}, and keep the provider\n` +
				`  3. run the installer again without --secrets-path\n` +
				`${oldPath} stays and may still hold the tokens.`
		);
	});

	it("file in force and a file already at the new path: the copy command stays, with a line about cp -np", () => {
		writeFileSync(oldPath, '{"a": "x"}');
		writeFileSync(newPath, '{"a": "y"}');
		let msg = "";
		try {
			planSecretsPath({ ...base(), deployed: true, provider: "file" });
		} catch (e) {
			msg = (e as Error).message;
		}
		expect(msg).toContain(`sudo cp -np ${oldPath} ${newPath}`);
		expect(msg).toContain(`A file is already at ${newPath}, and cp -np leaves an existing file alone`);
		expect(msg).toContain(`set "secrets": { "path": "${newPath}" } in ${CONFIG}`);
	});

	it("a path that isn't plain gets no command line", () => {
		const odd = join(dir, "new", "my secrets.json");
		writeFileSync(oldPath, '{"a": "x"}');
		let msg = "";
		try {
			planSecretsPath({ ...base(), next: odd, deployed: true, provider: "file" });
		} catch (e) {
			msg = (e as Error).message;
		}
		expect(msg).not.toContain("sudo cp");
		expect(msg).toContain("copy it to");
		expect(msg).toContain("by hand");
	});

	it("no config, a file with entries at the old path and none at the new one: stops with the copy and the same command", () => {
		writeFileSync(oldPath, '{"a": "x"}');
		let msg = "";
		try {
			planSecretsPath({ ...base(), deployed: false, provider: "file" });
		} catch (e) {
			msg = (e as Error).message;
		}
		expect(msg).toContain(`  1. sudo cp -np ${oldPath} ${newPath}`);
		expect(msg).toContain("run the same command again");
		expect(msg).not.toContain("without --secrets-path");
		expect(msg).not.toContain('set "secrets"');
	});

	it("no config and tokens already in the named file: the run goes on with it", () => {
		writeFileSync(oldPath, '{"a": "x"}');
		writeFileSync(newPath, '{"a": "y"}');
		expect(planSecretsPath({ ...base(), deployed: false, provider: "file" })).toEqual({ path: newPath, old: oldPath, place: newPath });
	});

	it("no config and an empty or unreadable named file: the stop says it holds no tokens, with no cp line", () => {
		writeFileSync(oldPath, '{"a": "x"}');
		for (const body of ["{}", "not json"]) {
			writeFileSync(newPath, body);
			expect(() => planSecretsPath({ ...base(), deployed: false, provider: "file" })).toThrow(`${newPath}, which holds no tokens.`);
		}
	});

	it("no config and an empty file at the old path: goes on", () => {
		writeFileSync(oldPath, "{}");
		expect(planSecretsPath({ ...base(), deployed: false, provider: "file" })).toEqual({ path: newPath, old: oldPath, place: newPath });
	});

	describe("the same file under another name: the path the new config names is the one written", () => {
		it("the old name is a link to the new file", () => {
			writeFileSync(newPath, '{"a": "x"}');
			symlinkSync(newPath, oldPath);
			expect(planSecretsPath({ ...base(), deployed: true, provider: "file" })).toEqual({ path: newPath, old: oldPath, place: newPath });
		});
		it("the new name is a link to the old file: the write follows it", () => {
			writeFileSync(oldPath, '{"a": "x"}');
			symlinkSync(oldPath, newPath);
			expect(planSecretsPath({ ...base(), deployed: true, provider: "file" })).toEqual({ path: newPath, old: oldPath, place: oldPath });
		});
		it("a hard link goes on too: the note after the write tells what happened", () => {
			writeFileSync(newPath, '{"a": "x"}');
			linkSync(newPath, oldPath);
			expect(planSecretsPath({ ...base(), deployed: true, provider: "file" })).toEqual({ path: newPath, old: oldPath, place: newPath });
		});
		it("a folder on the way is a link: the same file, so file in force goes on", () => {
			mkdirSync(join(dir, "real"));
			writeFileSync(join(dir, "real", "secrets.json"), '{"a": "x"}');
			symlinkSync(join(dir, "real"), join(dir, "via"));
			const next = join(dir, "via", "secrets.json");
			expect(planSecretsPath({ ...base(), inForce: join(dir, "real", "secrets.json"), next, deployed: true, provider: "file" })).toEqual({
				path: next,
				old: join(dir, "real", "secrets.json"),
				place: join(dir, "real", "secrets.json")
			});
		});
		it("another spelling of the same path is decided by device and file number, not by text", () => {
			const spelled = `${dir}/old/./secrets.json`;
			expect(spelled).not.toBe(oldPath);
			writeFileSync(oldPath, '{"a": "x"}');
			expect(planSecretsPath({ ...base(), next: spelled, deployed: true, provider: "file" })).toEqual({
				path: spelled,
				old: oldPath,
				place: oldPath
			});
		});
		it("a newly given path with a .. part is refused before anything else, also through a linked folder", () => {
			mkdirSync(join(dir, "real", "sub"), { recursive: true });
			symlinkSync(join(dir, "real", "sub"), join(dir, "link"));
			writeFileSync(join(dir, "secrets.json"), '{"a": "x"}'); // the file in force, as the text resolves
			const next = `${dir}/link/../secrets.json`;
			for (const deployed of [true, false])
				expect(() => planSecretsPath({ ...base(), inForce: join(dir, "secrets.json"), next, deployed, provider: "file" })).toThrow(
					`${next} has a .. part; give the path without .. . No secrets file or config was written.`
				);
			const plain = `${oldPath}/../secrets.json`;
			expect(() => planSecretsPath({ ...base(), next: plain, deployed: false, provider: "file" })).toThrow(/has a \.\. part/);
		});
		it("a path already in force with a .. part is used as it stands", () => {
			const odd = `${dir}/old/../old/secrets.json`;
			writeFileSync(oldPath, '{"a": "x"}');
			expect(planSecretsPath({ ...base(), inForce: odd, next: odd, deployed: true, provider: "file" })).toEqual({ path: odd });
		});
		it("file in force, old file missing: no stop, no move advice", () => {
			expect(planSecretsPath({ ...base(), deployed: true, provider: "file" })).toEqual({ path: newPath, old: oldPath, place: newPath });
		});
		it("the old file can't be compared: it stops without move advice", () => {
			writeFileSync(oldPath, '{"a": "x"}');
			writeFileSync(newPath, '{"a": "y"}');
			const io = { ...realSecretsPathIo, sameFile: () => "unknown" as const };
			let msg = "";
			try {
				planSecretsPath({ ...base(), deployed: true, provider: "file" }, io);
			} catch (e) {
				msg = (e as Error).message;
			}
			expect(msg).toBe(
				`Couldn't check ${oldPath} against ${newPath}: it may be the same file under another name. Look at ${oldPath}, then run this again. No secrets file or config was written.`
			);
			expect(msg).not.toContain("mv");
		});
		it("no config, the old file can't be read: it stops, also when the named file holds tokens, and says which file", () => {
			writeFileSync(oldPath, "not json SECRET-TEXT");
			for (const named of [undefined, '{"a": "x"}']) {
				if (named) writeFileSync(newPath, named);
				let msg = "";
				try {
					planSecretsPath({ ...base(), deployed: false, provider: "file" });
				} catch (e) {
					msg = (e as Error).message;
				}
				expect(msg).toBe(
					`The secrets file ${oldPath} exists but can't be used (it isn't a list of names and tokens, or it can't be read). Nothing from it is shown here. Fix it or restore it from a copy, then run this again. No secrets file or config was written.`
				);
			}
		});
		it("an error looking at either path is never 'not there'", () => {
			writeFileSync(oldPath, '{"a": "x"}');
			for (const bad of [oldPath, newPath]) {
				const io = { ...realSecretsPathIo, look: (p: string) => (p === bad ? ({ kind: "error" } as const) : realSecretsPathIo.look(p)) };
				for (const deployed of [true, false])
					expect(() => planSecretsPath({ ...base(), deployed, provider: "file" }, io)).toThrow(`Couldn't look at ${bad}.`);
			}
		});
		it("a place that can't be worked out stops the run, and a link rule of the write stops it too", () => {
			const io = {
				...realSecretsPathIo,
				place: () => {
					throw Object.assign(new Error("x"), { code: "EACCES" });
				}
			};
			expect(() => planSecretsPath({ ...base(), deployed: true, provider: "systemd-creds" }, io)).toThrow(
				`Couldn't look at ${newPath} (EACCES). No secrets file or config was written.`
			);
			writeFileSync(join(dir, "elsewhere.json"), "{}");
			chmodSync(join(dir, "new"), 0o777);
			symlinkSync(join(dir, "elsewhere.json"), newPath);
			expect(() => planSecretsPath({ ...base(), hidden: [], deployed: true, provider: "systemd-creds" })).toThrow(
				/link in a folder that others can write to/
			);
		});
		describe("the pairs that are one file, in every mode", () => {
			type Shape = "old is a link to new" | "new is a link to old" | "a hard link" | "a linked folder";
			const SHAPES: Shape[] = ["old is a link to new", "new is a link to old", "a hard link", "a linked folder"];
			for (const mode of ["file in force", "systemd-creds in force", "no config"] as const)
				for (const shape of SHAPES) {
					it(`${mode}: ${shape} goes on, writes at the new name, no copy command`, () => {
						let inForce = oldPath;
						let next = newPath;
						if (shape === "old is a link to new") {
							writeFileSync(newPath, '{"a": "x"}');
							symlinkSync(newPath, oldPath);
						} else if (shape === "new is a link to old") {
							writeFileSync(oldPath, '{"a": "x"}');
							symlinkSync(oldPath, newPath);
						} else if (shape === "a hard link") {
							writeFileSync(newPath, '{"a": "x"}');
							linkSync(newPath, oldPath);
						} else {
							mkdirSync(join(dir, "real"));
							writeFileSync(join(dir, "real", "secrets.json"), '{"a": "x"}');
							symlinkSync(join(dir, "real"), join(dir, "via"));
							inForce = join(dir, "real", "secrets.json");
							next = join(dir, "via", "secrets.json");
						}
						expect(
							planSecretsPath({
								...base(),
								inForce,
								next,
								deployed: mode !== "no config",
								provider: mode === "file in force" ? "file" : "systemd-creds"
							})
						).toEqual({
							path: next,
							old: inForce,
							// the file the write replaces: the end of the link, or the name itself
							place: shape === "new is a link to old" ? oldPath : shape === "a linked folder" ? join(dir, "real", "secrets.json") : newPath
						});
					});
				}
			it("a broken file that is one file under two names still stops", () => {
				writeFileSync(newPath, "nope");
				linkSync(newPath, oldPath);
				expect(() => planSecretsPath({ ...base(), deployed: true, provider: "file" })).toThrow("exists but can't be used");
			});
		});
		describe("the real place is asked about, and the text as well", () => {
			it("a linked folder whose relative link goes behind a .. is checked at the file the service opens", () => {
				// next = <dir>/a/link/secrets.json: link -> b/c, and b/c/secrets.json -> ../secrets.json (the real file is b/secrets.json)
				mkdirSync(join(dir, "a"));
				mkdirSync(join(dir, "b", "c"), { recursive: true });
				writeFileSync(join(dir, "b", "secrets.json"), '{"a": "x"}');
				symlinkSync("../secrets.json", join(dir, "b", "c", "secrets.json"));
				symlinkSync(join(dir, "b", "c"), join(dir, "a", "link"));
				const next = join(dir, "a", "link", "secrets.json");
				const io = realSecretsPathIo;
				expect(io.place(next, ME)).toBe(join(dir, "b", "secrets.json"));
				// the real folder is hidden from the service: stops, though the text isn't under a hidden place
				expect(() => planSecretsPath({ ...base(), next, hidden: [join(dir, "b")], deployed: true, provider: "systemd-creds" })).toThrow(
					"which the service doesn't see"
				);
				// the text is hidden, the real place is not: stops as well
				expect(() => planSecretsPath({ ...base(), next, hidden: [join(dir, "a")], deployed: true, provider: "systemd-creds" })).toThrow(
					"which the service doesn't see"
				);
				// the real folder can be changed by others
				chmodSync(join(dir, "b"), 0o777);
				expect(() => planSecretsPath({ ...base(), next, deployed: true, provider: "systemd-creds" })).toThrow(
					"can be changed by other users"
				);
			});
		});
	});

	describe("oldFileNote, asked at the end of a successful install", () => {
		const stub = (over: Partial<SecretsPathIo>): SecretsPathIo => ({ ...realSecretsPathIo, ...over });
		const ok = (dev: bigint, ino: bigint, mtime?: bigint, ctime?: bigint) => ({ kind: "ok" as const, dev, ino, mtime, ctime });
		const THIRD = (old: string, next: string) =>
			`note: The service now reads ${next}. ${old} is still there and may hold tokens. Before you remove it, make sure it isn't the same file under another name.`;
		const wait = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
		it("no old path, or an old file that is missing: nothing", () => {
			expect(oldFileNote(undefined, newPath)).toEqual([]);
			expect(oldFileNote(oldPath, newPath)).toEqual([]);
		});
		it("a folder that isn't one on the old path counts as missing too (ENOTDIR)", () => {
			writeFileSync(join(dir, "plain"), "x");
			expect(realSecretsPathIo.look(join(dir, "plain", "secrets.json"))).toEqual({ kind: "missing" });
			expect(oldFileNote(join(dir, "plain", "secrets.json"), newPath)).toEqual([]);
		});
		it("a hard link: one file until the write, another file after it", () => {
			writeFileSync(newPath, '{"a": "x"}');
			linkSync(newPath, oldPath);
			expect(oldFileNote(oldPath, newPath)).toEqual([]);
			wait(40);
			rmSync(newPath);
			writeFileSync(newPath, '{"a": "y"}'); // what the atomic write does: a new file at the new name
			expect(oldFileNote(oldPath, newPath)).toEqual([THIRD(oldPath, newPath)]);
		});
		it("a link as the file: same file, no note", () => {
			writeFileSync(newPath, '{"a": "x"}');
			symlinkSync(newPath, oldPath);
			expect(oldFileNote(oldPath, newPath)).toEqual([]);
		});
		it("a linked folder on the path: same file, no note", () => {
			mkdirSync(join(dir, "real"));
			writeFileSync(join(dir, "real", "secrets.json"), '{"a": "x"}');
			symlinkSync(join(dir, "real"), join(dir, "via"));
			expect(oldFileNote(join(dir, "real", "secrets.json"), join(dir, "via", "secrets.json"))).toEqual([]);
		});
		it("the same file under another device number with equal times: it looks like the same file", () => {
			writeFileSync(oldPath, '{"a": "x"}');
			writeFileSync(newPath, '{"a": "x"}');
			const io = stub({ look: (p) => (p === oldPath ? ok(1n, 7n, 100n, 200n) : ok(2n, 7n, 100n, 200n)) });
			expect(oldFileNote(oldPath, newPath, io)).toEqual([`note: ${oldPath} looks like the same file under another name. Don't remove it.`]);
		});
		it("a copy made with cp -p: equal modified time, another changed time, so the third text", () => {
			writeFileSync(oldPath, '{"a": "x"}');
			utimesSync(oldPath, new Date(2020, 0, 1), new Date(2020, 0, 1));
			wait(40);
			execFileSync("cp", ["-p", oldPath, newPath]);
			const a = realSecretsPathIo.look(oldPath);
			const b = realSecretsPathIo.look(newPath);
			if (a.kind !== "ok" || b.kind !== "ok") throw new Error("look failed");
			expect(a.mtime).toBe(b.mtime);
			expect(a.ctime).not.toBe(b.ctime);
			expect(oldFileNote(oldPath, newPath)).toEqual([THIRD(oldPath, newPath)]);
		});
		it("times that are missing or odd give the third text, never the second", () => {
			for (const t of [undefined, 0n]) {
				const io = stub({ look: (p) => (p === oldPath ? ok(1n, 7n, t, t) : ok(2n, 8n, t, t)) });
				expect(oldFileNote(oldPath, newPath, io)).toEqual([THIRD(oldPath, newPath)]);
			}
			const half = stub({ look: (p) => (p === oldPath ? ok(1n, 7n, 5n, undefined) : ok(2n, 8n, 5n, undefined)) });
			expect(oldFileNote(oldPath, newPath, half)).toEqual([THIRD(oldPath, newPath)]);
		});
		it("an old path that can't be looked at (not ENOENT or ENOTDIR): the fourth text", () => {
			const io = stub({ look: () => ({ kind: "error" }) });
			expect(oldFileNote(oldPath, newPath, io)).toEqual([
				`note: Couldn't look at ${oldPath}. Before you remove anything there, make sure it isn't the same file under another name.`
			]);
		});
		it("a new path that can't be looked at: no claim about the old one beyond the third text", () => {
			const io = stub({ look: (p) => (p === oldPath ? ok(1n, 7n, 5n, 6n) : { kind: "error" }) });
			expect(oldFileNote(oldPath, newPath, io)).toEqual([THIRD(oldPath, newPath)]);
		});
		it("file numbers above 2^53 are not rounded together", () => {
			const io = stub({ look: (p) => (p === oldPath ? ok(1n, 2n ** 60n, 5n, 6n) : ok(1n, 2n ** 60n + 1n, 9n, 9n)) });
			expect(oldFileNote(oldPath, newPath, io)).toEqual([THIRD(oldPath, newPath)]);
			const same = stub({ look: () => ok(1n, 2n ** 60n + 1n, 9n, 9n) });
			expect(oldFileNote(oldPath, newPath, same)).toEqual([]);
		});
		it("the real look reads bigint numbers", () => {
			writeFileSync(oldPath, "{}");
			const l = realSecretsPathIo.look(oldPath);
			expect(l.kind).toBe("ok");
			if (l.kind === "ok") expect(typeof l.ino).toBe("bigint");
		});
		it("an error comparing the two names is never taken for another file", () => {
			expect(realSecretsPathIo.sameFile(oldPath, join(dir, "missing-file"))).toBe("unknown");
			writeFileSync(oldPath, "{}");
			expect(realSecretsPathIo.sameFile(oldPath, join(dir, "missing-file"))).toBe("unknown");
			writeFileSync(newPath, "{}");
			expect(realSecretsPathIo.sameFile(oldPath, newPath)).toBe("different");
		});
	});

	it("no text of this path asks anyone to remove, delete or move a file beyond the three note sentences", () => {
		const texts: string[] = [];
		const grab = (f: () => unknown): void => {
			try {
				const r = f();
				if (Array.isArray(r)) texts.push(...(r as string[]));
			} catch (e) {
				texts.push((e as Error).message);
			}
		};
		writeFileSync(oldPath, '{"a": "x"}');
		grab(() => planSecretsPath({ ...base(), deployed: true, provider: "file" }));
		grab(() => planSecretsPath({ ...base(), deployed: false, provider: "file" }));
		grab(() => planSecretsPath({ ...base(), next: join(dir, "new", "my secrets.json"), deployed: true, provider: "file" }));
		writeFileSync(newPath, '{"a": "y"}');
		grab(() => planSecretsPath({ ...base(), deployed: true, provider: "file" }));
		grab(() => planSecretsPath({ ...base(), deployed: true, provider: "file" }, { ...realSecretsPathIo, sameFile: () => "unknown" }));
		grab(() => planSecretsPath({ ...base(), next: `${dir}/new`, deployed: true, provider: "file" }));
		grab(() => planSecretsPath({ ...base(), next: join(dir, "nowhere", "s.json"), deployed: false, provider: "file" }));
		writeFileSync(newPath, "{}");
		grab(() => planSecretsPath({ ...base(), deployed: false, provider: "file" }));
		grab(() => planSecretsPath({ ...base(), next: `${dir}/a/../b.json`, deployed: false, provider: "file" }));
		grab(() => checkServicePath("/tmp/x/s.json", realSecretsPathIo, { hidden: HIDDEN_FROM_SERVICE }));
		const ok = (dev: bigint, ino: bigint, m?: bigint, c?: bigint) => ({ kind: "ok" as const, dev, ino, mtime: m, ctime: c });
		grab(() =>
			oldFileNote(oldPath, newPath, { ...realSecretsPathIo, look: (p) => (p === oldPath ? ok(1n, 1n, 5n, 5n) : ok(2n, 2n, 5n, 5n)) })
		);
		grab(() => oldFileNote(oldPath, newPath, { ...realSecretsPathIo, look: (p) => (p === oldPath ? ok(1n, 1n) : ok(2n, 2n)) }));
		grab(() => oldFileNote(oldPath, newPath, { ...realSecretsPathIo, look: () => ({ kind: "error" }) }));
		expect(texts.length).toBeGreaterThanOrEqual(10);
		const allowed = [
			"Don't remove it.",
			"Before you remove it, make sure it isn't the same file under another name.",
			"Before you remove anything there, make sure it isn't the same file under another name."
		];
		for (const t of texts) {
			let rest = t;
			for (const a of allowed) rest = rest.split(a).join("");
			expect(rest, t).not.toMatch(/\b(remove|removing|delete|deleting|move|moving|mv|rm)\b/i);
		}
	});

	it("a folder as the new path says to name the file", () => {
		mkdirSync(newPath);
		expect(() => planSecretsPath({ ...base(), deployed: false, provider: "file" })).toThrow(
			`${newPath} is a folder; name the file inside it. No secrets file or config was written.`
		);
	});

	it("hidden places are refused by default: install.ts passes no list", () => {
		// the looks before the hidden check answer for a folder that needn't be there, or can't be looked at
		const io = { ...realSecretsPathIo, isDir: () => false, folderExists: () => true, place: (p: string) => p };
		for (const d of HIDDEN_FROM_SERVICE)
			expect(() =>
				planInstallSecretsPath({
					current: null,
					merged: { secrets: { path: `${d}/x/secrets.json` } },
					printed: oldPath,
					configPath: CONFIG,
					readExisting: () => ({}),
					placeOf: () => undefined,
					service: { uid: ME, gid: GID },
					io
				})
			).toThrow(`is under ${d}, which the service doesn't see`);
	});

	it("an empty secrets.path in the new config is no path: the one in force is written", () => {
		const planned = planInstallSecretsPath({
			current: null,
			merged: { secrets: { path: "" } },
			printed: oldPath,
			configPath: CONFIG,
			readExisting: () => ({}),
			placeOf: () => oldPath,
			service: { uid: ME, gid: GID },
			trustedUid: ME,
			hidden: []
		});
		expect(planned.path).toBe(oldPath);
		expect(planned.place).toBe(oldPath);
	});

	describe("the place is checked before any stop that prints a command", () => {
		it("file in force, a named path the service can't see: the place stops it, with no cp line", () => {
			writeFileSync(oldPath, '{"a": "x"}');
			const next = join(dir, "new", "secrets.json");
			let msg = "";
			try {
				planSecretsPath({ ...base(), hidden: [join(dir, "new")], next, deployed: true, provider: "file" });
			} catch (e) {
				msg = (e as Error).message;
			}
			expect(msg).toContain("which the service doesn't see");
			expect(msg).not.toContain("cp -np");
		});
		it("no config, a named file with tokens in a folder others can write to: stops", () => {
			writeFileSync(oldPath, '{"a": "x"}');
			writeFileSync(newPath, '{"a": "y"}');
			chmodSync(join(dir, "new"), 0o777);
			expect(() => planSecretsPath({ ...base(), deployed: false, provider: "file" })).toThrow(/can be changed by other users/);
		});
		it("file in force, a folder others can write to: stops with no cp line", () => {
			writeFileSync(oldPath, '{"a": "x"}');
			chmodSync(join(dir, "new"), 0o777);
			expect(() => planSecretsPath({ ...base(), deployed: true, provider: "file" })).toThrow(/can be changed by other users/);
		});
	});

	describe("what counts as tokens: only non-empty texts", () => {
		it.each([
			["a token", '{"a": "x"}', "entries"],
			["an empty text", '{"a": ""}', "empty"],
			["a number", '{"note": 5}', "empty"],
			["no entry", "{}", "empty"],
			["a list", "[1]", "unreadable"],
			["not JSON", "nope", "unreadable"]
		])("%s", (_n, body, want) => {
			writeFileSync(oldPath, body);
			expect(realSecretsPathIo.entries(oldPath)).toBe(want);
		});
		it("no config, a named file with only a number: stops, it holds no tokens", () => {
			writeFileSync(oldPath, '{"a": "x"}');
			writeFileSync(newPath, '{"note": 5}');
			expect(() => planSecretsPath({ ...base(), deployed: false, provider: "file" })).toThrow("which holds no tokens.");
		});
	});

	describe("every pair: the file at the old path, the named path, and what the run is in", () => {
		type Old = "tokens" | "empty" | "broken" | "missing" | "folder";
		type Named = "tokens" | "empty" | "broken" | "missing" | "folder" | "hidden" | "writable" | "no-folder";
		type Mode = "file in force" | "systemd-creds in force" | "no config";
		const OLD: Old[] = ["tokens", "empty", "broken", "missing", "folder"];
		const NAMED: Named[] = ["tokens", "empty", "broken", "missing", "folder", "hidden", "writable", "no-folder"];
		const MODES: Mode[] = ["file in force", "systemd-creds in force", "no config"];
		const GO = "goes on";
		/** The expected result of every pair, by hand. */
		function expected(mode: Mode, old: Old, named: Named): string {
			if (named === "folder") return "is a folder";
			if (named === "no-folder") return "doesn't exist";
			if (named === "hidden") return "which the service doesn't see";
			if (named === "writable") return "can be changed by other users";
			if (old === "missing") return GO;
			// a file that can't be used is not an empty one, in every mode
			if (old === "broken" || old === "folder") return "exists but can't be used";
			if (mode === "systemd-creds in force") return GO;
			if (mode === "file in force") return named === "missing" ? "sudo cp -np" : "already at";
			// no config
			if (old === "empty") return named === "broken" ? "exists but can't be used" : GO;
			return named === "tokens" ? GO : named === "missing" ? "sudo cp -np" : "which holds no tokens";
		}
		const put = (path: string, how: Old | Named): void => {
			if (how === "tokens" || how === "hidden" || how === "writable") writeFileSync(path, '{"a": "x"}');
			else if (how === "empty") writeFileSync(path, "{}");
			else if (how === "broken") writeFileSync(path, "nope");
			else if (how === "folder") mkdirSync(path);
		};
		for (const mode of MODES)
			for (const old of OLD)
				for (const named of NAMED) {
					it(`${mode}: old ${old}, named ${named} -> ${expected(mode, old, named)}`, () => {
						put(oldPath, old);
						let next = newPath;
						let hidden: string[] = [];
						if (named === "no-folder") next = join(dir, "nowhere", "secrets.json");
						else if (named === "hidden") {
							hidden = [join(dir, "new")];
							put(next, "tokens");
						} else if (named === "writable") {
							chmodSync(join(dir, "new"), 0o777);
							put(next, "tokens");
						} else put(next, named);
						const call = () =>
							planSecretsPath({
								...base(),
								next,
								hidden,
								deployed: mode !== "no config",
								provider: mode === "file in force" ? "file" : "systemd-creds"
							});
						const want = expected(mode, old, named);
						if (want === GO) expect(call()).toEqual({ path: next, old: oldPath, place: next });
						else expect(call).toThrow(want);
					});
				}
	});

	describe("a path the service can't read, or that others can change, stops the run", () => {
		it.each(["/tmp", "/var/tmp", "/home", "/root", "/run/user"])("under %s", (d) => {
			// the looks before the hidden check answer for a folder that needn't be there, or can't be looked at
			const io = { ...realSecretsPathIo, isDir: () => false, folderExists: () => true, place: (p: string) => p };
			expect(() =>
				planSecretsPath({ ...base(), hidden: undefined as never, next: `${d}/x/secrets.json`, deployed: false, provider: "file" }, io)
			).toThrow(`is under ${d}, which the service doesn't see`);
		});

		it("a folder others can write to", () => {
			chmodSync(join(dir, "new"), 0o777);
			expect(() => planSecretsPath({ ...base(), deployed: false, provider: "file" })).toThrow(/can be changed by other users/);
		});

		it("a folder of another owner", () => {
			chmodSync(dir, 0o755); // the service user here has no uid, so it enters by the others' bit
			expect(() => planSecretsPath({ ...base(), trustedUid: ME + 1, service: { gid: GID }, deployed: false, provider: "file" })).toThrow(
				/can be changed by other users/
			);
		});

		it("a folder on the way that the service user can't enter", () => {
			const io = {
				...realSecretsPathIo,
				statDir: (p: string) => (p === join(dir, "old") ? { mode: 0o700, uid: ME + 5, gid: GID + 5 } : realSecretsPathIo.statDir(p))
			};
			expect(() => checkServicePath(`${dir}/old/sub/secrets.json`, io, policy)).toThrow(`the service user can't enter ${join(dir, "old")}`);
		});

		it("a folder the service owns or reads through its group is fine", () => {
			expect(() => checkServicePath(newPath, realSecretsPathIo, policy)).not.toThrow();
		});
	});
});

describe("a folder that can't be looked at is not a missing one", () => {
	it("isDir, folderExists and statDir throw on any error but a missing path", () => {
		const loop = join(process.cwd(), "tmp", `secrets-path-loop-${process.pid}`);
		mkdirSync(join(process.cwd(), "tmp"), { recursive: true });
		rmSync(loop, { force: true });
		symlinkSync(loop, loop);
		try {
			for (const f of [realSecretsPathIo.isDir, realSecretsPathIo.folderExists, realSecretsPathIo.statDir])
				expect(() => f(loop)).toThrow(`Couldn't look at ${loop} (ELOOP). No secrets file or config was written.`);
			expect(realSecretsPathIo.look(loop)).toEqual({ kind: "error" });
			expect(realSecretsPathIo.isDir(`${loop}-gone`)).toBe(false);
			expect(realSecretsPathIo.statDir(`${loop}-gone`)).toBeUndefined();
		} finally {
			rmSync(loop, { force: true });
		}
	});
});
