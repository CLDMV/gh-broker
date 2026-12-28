/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/regular-file-targets.test.vitest.mts
 *	@Date: 2026-12-24T00:00:00-08:00 (1798099200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T00:00:00-08:00 (1798099200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

// A write target that exists and isn't a regular file is refused, and a refused link names the setting that fits (#448).
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";

// Only paths under /etc are redirected, to a temp folder, so the host's are never touched.
const h = vi.hoisted(() => ({ etc: "" }));
vi.mock("node:child_process", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:child_process")>();
	return {
		...real,
		spawnSync: (cmd: string, args: string[], options: never) =>
			cmd === "systemctl" ? { status: 0, stdout: "", stderr: "" } : real.spawnSync(cmd, args, options)
	};
});
vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const at = <T,>(p: T): T => (typeof p === "string" && p.startsWith("/etc/") ? ((h.etc + p.slice("/etc".length)) as T) : p);
	const redirect =
		(fn: (...a: any[]) => any) =>
		(...a: any[]) =>
			fn(...a.map(at));
	const hooked: Record<string, unknown> = {
		existsSync: redirect(real.existsSync),
		mkdirSync: redirect(real.mkdirSync),
		chmodSync: redirect(real.chmodSync),
		chownSync: () => {},
		lstatSync: redirect(real.lstatSync),
		readlinkSync: redirect(real.readlinkSync),
		realpathSync: Object.assign(redirect(real.realpathSync), { native: redirect(real.realpathSync.native) }),
		// The redirected folders belong to somebody who isn't root, whoever runs the test.
		statSync: (p: string, options?: never) => {
			const st = real.statSync(at(p), options) as unknown as { uid: number } | undefined;
			if (st && String(at(p)).startsWith(h.etc)) st.uid = 12345;
			return st;
		}
	};
	return { ...real, ...hooked, default: { ...real, ...hooked } };
});

const real = await vi.importActual<typeof import("node:fs")>("node:fs");
const { resolveWriteTarget, writeFileFollowingLink, PlaceRuleError, MissingFolderError } = await import("../src/write-all.ts");
const { installPlaces } = await import("../src/cli/places.ts");
const { writeConfigFile, writeCredsDropin } = await import("../src/cli/system.ts");

const ME = process.getuid?.() ?? 0;
const MY_GROUP = execFileSync("id", ["-gn"], { encoding: "utf8" }).trim();
const ROOT = join(process.cwd(), "tmp", "regular-file-tests");
real.mkdirSync(ROOT, { recursive: true });
afterAll(() => real.rmSync(ROOT, { recursive: true, force: true }));

let dir = "";
let close: (() => void) | undefined;
beforeEach(() => {
	dir = real.realpathSync(real.mkdtempSync(join(ROOT, "c-")));
	h.etc = join(dir, "etc");
});
afterEach(() => {
	close?.();
	close = undefined;
});

const refusal = (run: () => unknown): Error => {
	try {
		run();
	} catch (err) {
		return err as Error;
	}
	throw new Error("nothing was refused");
};

const KINDS: Array<[string, (p: string) => unknown]> = [
	["a folder", (p) => real.mkdirSync(p)],
	["a fifo", (p) => execFileSync("mkfifo", [p])],
	[
		"a socket",
		(p) =>
			new Promise<void>((done) => {
				const server = createServer();
				close = () => void server.close();
				server.listen(p, done);
			})
	]
];

describe("a target that exists and isn't a regular file", () => {
	it.each(KINDS)("%s is refused", async (_kind, make) => {
		const p = join(dir, "s");
		await make(p);
		const err = refusal(() => resolveWriteTarget(p, ME));
		expect(err).toBeInstanceOf(PlaceRuleError);
		expect(err).not.toBeInstanceOf(MissingFolderError);
		expect(err.message).toBe(`${p} isn't a file; nothing was written there.`);
	});

	it.each(KINDS)("a link to %s is refused", async (_kind, make) => {
		const target = join(dir, "s");
		const link = join(dir, "link");
		await make(target);
		real.chmodSync(dir, 0o755);
		real.symlinkSync(target, link);
		expect(refusal(() => resolveWriteTarget(link, ME)).message).toBe(
			`${link} means ${target}, which isn't a file; nothing was written there.`
		);
	});

	// Only the place is asked here: nothing in this file may ever write in /dev.
	it("/dev/null is refused, as it is and through a link", () => {
		expect(() => resolveWriteTarget("/dev/null", ME)).toThrow("/dev/null isn't a file; nothing was written there.");
		const link = join(dir, "link");
		real.chmodSync(dir, 0o755);
		real.symlinkSync("/dev/null", link);
		expect(() => resolveWriteTarget(link, ME)).toThrow(`${link} means /dev/null, which isn't a file`);
	});

	it("a fifo stays a fifo, and no temp file is left", () => {
		const p = join(dir, "s");
		execFileSync("mkfifo", [p]);
		expect(() => writeFileFollowingLink(p, "new", {}, { trustedUid: ME })).toThrow(PlaceRuleError);
		expect(real.lstatSync(p).isFIFO()).toBe(true);
		expect(real.readdirSync(dir)).toEqual(["s"]);
	});

	it("stops the installer's look at its two files", () => {
		const config = join(dir, "config.json");
		const secrets = join(dir, "secrets.json");
		real.mkdirSync(secrets);
		expect(() => installPlaces({ config, secrets }, ME)).toThrow(`${secrets} isn't a file`);
	});
});

describe("a refused link names the setting that fits the file", () => {
	/** A link in a folder that isn't the trusted user's. */
	const link = (name: string): string => {
		const target = join(dir, "target.json");
		real.writeFileSync(target, "{}");
		const path = join(dir, name);
		real.symlinkSync(target, path);
		return path;
	};
	const advice = (setting: string): string => `Put the file itself there, or set ${setting} to the real place.`;

	it("the secrets file: secrets.path", () => {
		const secrets = link("secrets.json");
		expect(() => installPlaces({ config: join(dir, "config.json"), secrets }, ME + 1)).toThrow(advice("secrets.path"));
	});

	it("the config, at the installer's look: GH_BROKER_CONFIG", () => {
		const config = link("config.json");
		expect(() => installPlaces({ config, secrets: join(dir, "secrets.json") }, ME + 1)).toThrow(advice("GH_BROKER_CONFIG"));
	});

	it("the config, at its write: GH_BROKER_CONFIG", () => {
		const config = link("config.json");
		expect(() => writeConfigFile(config, {}, MY_GROUP, { trustedUid: ME + 1 })).toThrow(advice("GH_BROKER_CONFIG"));
	});

	it("the drop-in has no setting", () => {
		const folder = join(h.etc, "systemd", "system", "x.service.d");
		real.mkdirSync(folder, { recursive: true });
		const target = join(dir, "managed.conf");
		real.writeFileSync(target, "old");
		real.symlinkSync(target, join(folder, "creds.conf"));
		const { message } = refusal(() => writeCredsDropin(["a"], "/c", "x.service"));
		expect(message.endsWith("nothing was changed. Put the file itself there.")).toBe(true);
		expect(real.readFileSync(target, "utf8")).toBe("old");
	});
});
