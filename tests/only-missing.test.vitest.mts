// Only "no such file" (ENOENT) means something doesn't exist; every other error stops (#439).
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { join, resolve } from "node:path";

// Real files, with one path at a time made to fail the way a disk or network error does.
const bad = vi.hoisted(() => ({ path: "", code: "EIO", there: false, removed: [] as string[] }));
const spawn = vi.hoisted(() => ({ spawnSync: vi.fn(() => ({ status: 0, stdout: "", stderr: "" })) }));
vi.mock("node:child_process", async (importOriginal) => ({ ...(await importOriginal<typeof import("node:child_process")>()), ...spawn }));
vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const fail = (): never => {
		throw Object.assign(new Error(`${bad.code}: ${bad.path}`), { code: bad.code });
	};
	const DROPIN = "/etc/systemd/system/x.service.d/creds.conf";
	const hooked = {
		existsSync: ((p: string) => (p === bad.path ? false : real.existsSync(p))) as typeof real.existsSync,
		statSync: ((p: string, o?: never) => (p === bad.path ? fail() : real.statSync(p, o))) as typeof real.statSync,
		lstatSync: ((p: string, o?: never) => {
			if (p !== bad.path) return real.lstatSync(p, o);
			return bad.there ? real.lstatSync(".") : fail();
		}) as typeof real.lstatSync,
		rmSync: ((p: string, o?: never) => (p === DROPIN ? void bad.removed.push(p) : real.rmSync(p, o))) as typeof real.rmSync
	};
	return { ...real, ...hooked, default: { ...real, ...hooked } };
});

const { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } = await import("node:fs");
const { storeSeed, SeedStoredError } = await import("../src/cli/otp.ts");
const { otpCommand } = await import("../src/cli/otp-cli.ts");
const { makeDeps, config } = await import("./helpers/cli-deps.mjs");
const { listIfThere } = await import("../src/cli/exists.ts");
const { removeCredsDropin } = await import("../src/cli/system.ts");
const { ensureStoreDirs } = await import("../src/scrub/store.ts");

const ROOT = join(process.cwd(), "tmp", "only-missing-tests");
mkdirSync(ROOT, { recursive: true });
const dir = (): string => mkdtempSync(join(ROOT, "case-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
beforeEach(() => {
	bad.path = "";
	bad.code = "EIO";
	bad.there = false;
	bad.removed.length = 0;
});

const seedIo = (listCreds: (d: string) => string[]) => {
	const calls: string[] = [];
	return {
		calls,
		io: {
			writeSecretsFile: () => {},
			readSecretsFile: () => ({}),
			removeFile: () => void calls.push("remove"),
			encrypt: () => void calls.push("encrypt"),
			rename: () => void calls.push("rename"),
			listCreds: (d: string) => {
				calls.push("list");
				return listCreds(d);
			},
			writeDropin: (names: string[]) => void calls.push(`dropin ${names.join(",")}`)
		}
	};
};
const store = (credsDir: string, io: ReturnType<typeof seedIo>["io"]) =>
	storeSeed({ config: {}, name: "otp-seed", seed: "SEED", paths: { secrets: "/nonexistent", credsDir }, io });

describe("storing a seed with systemd-creds", () => {
	it("stops before the encrypt when the creds folder can't be listed", () => {
		const t = seedIo(() => {
			throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
		});
		expect(() => store("/c/creds", t.io)).toThrow("EIO");
		expect(t.calls).toEqual(["list"]);
	});

	it("lists the folder before it encrypts and renames", () => {
		const t = seedIo(() => ["a"]);
		store("/c/creds", t.io);
		expect(t.calls).toEqual(["list", "remove", "encrypt", "rename", "dropin a,otp-seed"]);
	});

	it("gives only the new name for a creds folder that doesn't exist", () => {
		const t = seedIo(listIfThere);
		store(join(dir(), "nope"), t.io);
		expect(t.calls.at(-1)).toBe("dropin otp-seed");
	});
});

describe("a failure after the new seed is stored", () => {
	it("is thrown as SeedStoredError when the drop-in can't be written", () => {
		const t = seedIo(() => []);
		t.io.writeDropin = () => {
			throw new Error("disk full");
		};
		expect(() => store("/c/creds", t.io)).toThrow(SeedStoredError);
		expect(t.calls).toEqual(["list", "remove", "encrypt", "rename"]);
	});

	it.each(["listCreds", "removeFile", "encrypt", "rename"] as const)("a failure at %s is not a SeedStoredError", (step) => {
		const t = seedIo(() => []);
		t.io[step] = () => {
			throw new Error("disk full");
		};
		let thrown: unknown;
		try {
			store("/c/creds", t.io);
		} catch (err) {
			thrown = err;
		}
		expect((thrown as Error).message).toBe("disk full");
		expect(thrown).not.toBeInstanceOf(SeedStoredError);
	});

	const cfg = { ...config, scrub: { otpSeed: "cred:scrub-seed" } };
	const AGAIN = "That shows another new key, which then replaces this one";
	const run = async (command: string, rest: string[], error: Error) => {
		const { d, out } = makeDeps({
			storeSeed: () => {
				throw error;
			}
		});
		const message = await otpCommand(command, rest, cfg, d).then(
			() => "",
			(err: Error) => err.message
		);
		expect(out.join("\n")).toContain("key: ");
		expect(d.restart).not.toHaveBeenCalled();
		return message;
	};

	it("otp rotate says to keep the key that was shown", async () => {
		expect(await run("rotate", [], new SeedStoredError(new Error("disk full")))).toBe(
			`the new seed is stored, but a later step failed (disk full); keep the key above, it is the one in use from the next start of the service. The service wasn't restarted; run "sudo gh-broker otp rotate" again. ${AGAIN}`
		);
	});

	it("otp setup --scrub says the service may not get the new seed yet", async () => {
		expect(await run("setup", ["--scrub"], new SeedStoredError(new Error("disk full")))).toBe(
			`the new SCRUB seed is stored, but a later step failed (disk full); keep the key above. The service wasn't restarted and may not get the new seed yet; run "sudo gh-broker otp setup --scrub" again. ${AGAIN}`
		);
	});

	it("otp setup --scrub says the old seed is still stored after any other failure", async () => {
		expect(await run("setup", ["--scrub"], new Error("disk full"))).toBe(
			'storing the new SCRUB seed failed (disk full); the key above is not in use and the old seed is still the stored one. Nothing was restarted; run "sudo gh-broker otp setup --scrub" again'
		);
	});
});

describe("listIfThere", () => {
	it("lists a folder, has nothing for a missing one, and throws any other error", () => {
		const d = dir();
		writeFileSync(join(d, "a.cred"), "x");
		expect(listIfThere(d)).toEqual(["a.cred"]);
		expect(listIfThere(join(d, "nope"))).toEqual([]);
		expect(() => listIfThere(join(d, "a.cred"))).toThrow("ENOTDIR");
	});
});

describe("ensureStoreDirs", () => {
	it("changes nothing on a folder it couldn't look at", () => {
		const d = join(dir(), "state");
		mkdirSync(d);
		chmodSync(d, 0o755);
		bad.path = d;
		expect(() => ensureStoreDirs(join(d, "scrub.json"))).toThrow("EIO");
		bad.path = "";
		expect(statSync(d).mode & 0o777).toBe(0o755);
		expect(readdirSync(d)).toEqual([]);
	});
});

describe("removing the creds drop-in", () => {
	const DROPIN = "/etc/systemd/system/x.service.d/creds.conf";

	it("stops when the drop-in can't be looked at", () => {
		bad.path = DROPIN;
		expect(() => removeCredsDropin("x.service")).toThrow("EIO");
		expect(bad.removed).toEqual([]);
	});

	it("does nothing for a drop-in that doesn't exist, and removes one that is there", () => {
		bad.path = DROPIN;
		bad.code = "ENOENT";
		removeCredsDropin("x.service");
		expect(bad.removed).toEqual([]);
		bad.there = true;
		removeCredsDropin("x.service");
		expect(bad.removed).toEqual([DROPIN]);
	});
});

describe("source", () => {
	const src = resolve(import.meta.dirname, "../src");
	const read = (file: string): string => readFileSync(join(src, file), "utf8");
	// The installer, the otp commands and the scrub store, with the files they go through.
	const files = [
		...(readdirSync(join(src, "cli"), { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => `cli/${f}`),
		"scrub/store.ts",
		"write-all.ts",
		"lock.ts",
		"append-owned.ts",
		"index.ts",
		"otp/state.ts"
	].sort();
	/** The number of lines of each file that match, comment lines left out. */
	const count = (match: RegExp, skip: RegExp = /(?!)/): Record<string, number> => {
		const out: Record<string, number> = {};
		for (const file of files) {
			const n = read(file)
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => !/^(\/\/|\*|\/\*)/.test(line) && match.test(line) && !skip.test(line)).length;
			if (n > 0) out[file] = n;
		}
		return out;
	};

	it("has no new existsSync: use isThere or listIfThere", () => {
		// Plain imports are left out; an import under another name counts.
		expect(count(/\bexistsSync\b/, /^existsSync,$|^import (?!.*existsSync as )/)).toEqual({
			"cli/install.ts": 1,
			"cli/real-deps.ts": 2,
			"cli/secret-store.ts": 1,
			"cli/system.ts": 5
		});
		expect(count(/\bexistsSync as /)).toEqual({});
	});

	it("has no new catch that drops the error: a new one is named here", () => {
		expect(count(/catch \{|\.catch\(\(\) =>/)).toEqual({
			"cli/connect.ts": 1,
			"cli/install.ts": 1,
			"cli/mcp-config.ts": 4,
			"cli/npm-setup.ts": 2,
			"cli/otp.ts": 1,
			"cli/real-deps.ts": 5,
			"cli/reconnect.ts": 1,
			"cli/scrub.ts": 1,
			"cli/secret-store.ts": 2,
			"cli/secrets-path.ts": 2,
			"cli/smoke.ts": 1,
			"cli/stores-real.ts": 2,
			"cli/stores.ts": 1,
			"cli/system.ts": 4,
			"cli/tmux.ts": 11,
			"index.ts": 1,
			"lock.ts": 7,
			"otp/state.ts": 2,
			"scrub/store.ts": 5
		});
	});

	it("lists the .cred files with listIfThere, in the installer and for the otp commands", () => {
		expect(read("cli/stores-real.ts")).toContain('return code === "ENOENT" ? { state: "missing" } : { state: "unreadable", code };');
		expect(read("cli/real-deps.ts")).toMatch(/listCreds: \(dir\) =>\s+listIfThere\(dir\)/);
	});
});
