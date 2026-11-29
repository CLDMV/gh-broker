/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/secrets.test.vitest.mts
 *	@Date: 2026-08-02T23:28:28-07:00 (1785738508)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:27-08:00 (1795935267)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// secrets.ts reads the JSON secrets file via node:fs.readFileSync.
vi.mock("node:fs", () => ({ readFileSync: vi.fn() }));

import { readFileSync } from "node:fs";
import { loadSecretStore } from "../src/secrets.ts";

const mockRead = vi.mocked(readFileSync);
const SECRETS = "/x/secrets.json";

function config(
	owners: Record<string, unknown> = { cldmv: { read: "cred:cldmv-read", write: "cred:cldmv-write" } },
	extra: Record<string, unknown> = {}
): any {
	return { listen: "unix:/x", upstream: "https://x", tools: [], owners, secrets: { provider: "file", path: SECRETS }, ...extra };
}

/**
 * Serve the secrets file body (object → JSON, or a raw string). fileStore reads
 * exactly one file, so this returns the body unconditionally.
 */
function secretsFile(obj: Record<string, unknown> | string) {
	const body = typeof obj === "string" ? obj : JSON.stringify(obj);
	mockRead.mockReset();
	mockRead.mockReturnValue(body as any);
}

describe("loadSecretStore (file provider)", () => {
	beforeEach(() => mockRead.mockReset());

	it("resolves cred refs from the secrets file", () => {
		secretsFile({ "cldmv-read": "readtok", "cldmv-write": "writetok" });
		const store = loadSecretStore(config());
		expect(store.resolve("cred:cldmv-read")).toBe("readtok");
		expect(store.resolve("cred:cldmv-write")).toBe("writetok");
	});

	it("reads the secrets file once, not per credential", () => {
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		const store = loadSecretStore(config());
		expect(mockRead).toHaveBeenCalledTimes(1);
		store.resolve("cred:cldmv-read");
		store.resolve("cred:cldmv-read");
		expect(mockRead).toHaveBeenCalledTimes(1);
	});

	it("throws when the secrets file is unreadable", () => {
		mockRead.mockReset();
		// Only the fileStore read throws; later reads (e.g. vitest error formatting)
		// must not, or they'd mask the wrapped message under test.
		mockRead.mockImplementationOnce(() => {
			throw new Error("ENOENT");
		});
		expect(() => loadSecretStore(config())).toThrow(/cannot read\/parse secrets file/);
	});

	it("throws when the file is not a JSON object", () => {
		secretsFile("[1,2,3]");
		expect(() => loadSecretStore(config())).toThrow(/must be a JSON object/);
	});

	it("throws (eager) when a referenced credential is missing in the file", () => {
		secretsFile({ "cldmv-write": "w" });
		expect(() => loadSecretStore(config())).toThrow(/credential "cldmv-read" missing or empty/);
	});

	it("throws when a referenced credential is empty", () => {
		secretsFile({ "cldmv-read": "", "cldmv-write": "w" });
		expect(() => loadSecretStore(config())).toThrow(/credential "cldmv-read" missing or empty/);
	});

	it("strips a single trailing newline (matches the systemd-creds provider)", () => {
		secretsFile({ "cldmv-read": "readtok\n", "cldmv-write": "writetok\r\n" });
		const store = loadSecretStore(config());
		expect(store.resolve("cred:cldmv-read")).toBe("readtok");
		expect(store.resolve("cred:cldmv-write")).toBe("writetok");
	});

	it("rejects a credential that is only a newline (empty after normalization)", () => {
		secretsFile({ "cldmv-read": "\n", "cldmv-write": "w" });
		expect(() => loadSecretStore(config())).toThrow(/credential "cldmv-read" missing or empty/);
	});

	it("rejects an owner ref that is not cred:<name>", () => {
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		expect(() => loadSecretStore(config({ cldmv: { read: "plain-ref", write: "cred:cldmv-write" } }))).toThrow(/must be "cred:<name>"/);
	});

	it("rejects a malformed ref at resolve time", () => {
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		const store = loadSecretStore(config());
		expect(() => store.resolve("not-a-cred-ref")).toThrow(/bad credential ref/);
	});

	it("rejects an owner cred name with a path separator (traversal guard)", () => {
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		expect(() => loadSecretStore(config({ cldmv: { read: "cred:../../etc/shadow", write: "cred:cldmv-write" } }))).toThrow(
			/unsafe credential name/
		);
	});

	it("rejects an unsafe cred name at resolve time", () => {
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		const store = loadSecretStore(config());
		expect(() => store.resolve("cred:..")).toThrow(/unsafe credential name/);
		expect(() => store.resolve("cred:a/b")).toThrow(/unsafe credential name/);
	});

	it("rejects an unknown provider", () => {
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		expect(() => loadSecretStore(config(undefined, { secrets: { provider: "vault", path: SECRETS } }))).toThrow(/unknown provider/);
	});

	it("treats the ghcr credentials as optional: startup does not need them, has() reports them", () => {
		const ghcr = {
			dropDir: "/srv/x/y",
			protectReleaseTags: true,
			maxArchiveBytes: 1,
			owners: { cldmv: { username: "u", credential: "cred:cldmv-packages", images: ["hoot"] } }
		};
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		expect(loadSecretStore(config(undefined, { ghcr })).has("cred:cldmv-packages")).toBe(false);
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w", "cldmv-packages": "p" });
		const store = loadSecretStore(config(undefined, { ghcr }));
		expect(store.has("cred:cldmv-packages")).toBe(true);
		expect(store.resolve("cred:cldmv-packages")).toBe("p");
		const bad = { ...ghcr, owners: { cldmv: { ...ghcr.owners.cldmv, credential: "cred:../x" } } };
		expect(() => loadSecretStore(config(undefined, { ghcr: bad }))).toThrow(/unsafe credential name/);
	});

	it("rejects a non-cred config.app.privateKey (would inline a secret in the config)", () => {
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		expect(() => loadSecretStore(config(undefined, { app: { appId: 1, privateKey: "-----BEGIN PRIVATE KEY-----" } }))).toThrow(
			/config.app.privateKey must be a "cred:<name>" ref/
		);
	});

	it("requires a valid config.app.privateKey cred to be stored", () => {
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w", "app-key": "pem" });
		const store = loadSecretStore(config(undefined, { app: { appId: 1, privateKey: "cred:app-key" } }));
		expect(store.resolve("cred:app-key")).toBe("pem");
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		expect(() => loadSecretStore(config(undefined, { app: { appId: 1, privateKey: "cred:app-key" } }))).toThrow(/app-key/);
	});

	it("treats the npm token as optional: has() reports it, startup does not require it", () => {
		const npm = { token: "cred:npm-token", scopes: ["@cldmv"] };
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w", "npm-token": "npm_x" });
		const store = loadSecretStore(config(undefined, { npm }));
		expect(store.has("cred:npm-token")).toBe(true);
		expect(store.resolve("cred:npm-token")).toBe("npm_x");
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		const without = loadSecretStore(config(undefined, { npm }));
		expect(without.has("cred:npm-token")).toBe(false);
		expect(without.has("cred:cldmv-read")).toBe(true);
		expect(() => loadSecretStore(config(undefined, { npm: { ...npm, token: "npm_inline" } }))).toThrow(
			/config.npm.token must be a "cred:<name>" ref/
		);
		expect(() => loadSecretStore(config(undefined, { npm: { ...npm, token: "cred:../x" } }))).toThrow(/unsafe credential name/);
	});

	it("treats the OTP seed as optional: startup does not require it, but its name is checked", () => {
		const otp = { seed: "cred:otp-seed" };
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w" });
		expect(loadSecretStore(config(undefined, { otp })).has("cred:otp-seed")).toBe(false);
		secretsFile({ "cldmv-read": "r", "cldmv-write": "w", "otp-seed": "GEZDGNBV" });
		expect(loadSecretStore(config(undefined, { otp })).resolve("cred:otp-seed")).toBe("GEZDGNBV");
		expect(() => loadSecretStore(config(undefined, { otp: { seed: "cred:../seed" } }))).toThrow(/unsafe credential name/);
		expect(() => loadSecretStore(config(undefined, { otp: { seed: "GEZDGNBV" } }))).toThrow(/bad credential ref/);
	});
});

describe("loadSecretStore (systemd-creds provider, the default)", () => {
	const CREDS = "/run/creds";
	const original = process.env.CREDENTIALS_DIRECTORY;
	function scConfig(): any {
		return {
			listen: "unix:/x",
			upstream: "https://x",
			tools: [],
			owners: { cldmv: { read: "cred:cldmv-read", write: "cred:cldmv-write" } },
			secrets: { provider: "systemd-creds" }
		};
	}

	beforeEach(() => {
		mockRead.mockReset();
		process.env.CREDENTIALS_DIRECTORY = CREDS;
	});
	afterEach(() => {
		if (original === undefined) delete process.env.CREDENTIALS_DIRECTORY;
		else process.env.CREDENTIALS_DIRECTORY = original;
	});

	it("throws when $CREDENTIALS_DIRECTORY is unset", () => {
		delete process.env.CREDENTIALS_DIRECTORY;
		expect(() => loadSecretStore(scConfig())).toThrow(/\$CREDENTIALS_DIRECTORY unset/);
	});

	it("resolves creds from $CREDENTIALS_DIRECTORY, stripping a trailing newline", () => {
		mockRead.mockImplementation((p: any) => {
			if (String(p).endsWith("cldmv-read")) return "rtok\n" as any;
			if (String(p).endsWith("cldmv-write")) return "wtok" as any;
			throw new Error(`ENOENT: ${p}`);
		});
		const store = loadSecretStore(scConfig());
		expect(store.resolve("cred:cldmv-read")).toBe("rtok");
		expect(store.resolve("cred:cldmv-write")).toBe("wtok");
	});

	it("defaults to systemd-creds when config.secrets is absent", () => {
		mockRead.mockReturnValue("tok" as any);
		const cfg = scConfig();
		delete cfg.secrets;
		expect(loadSecretStore(cfg).resolve("cred:cldmv-read")).toBe("tok");
	});

	it("fails startup when a required credential cannot be read", () => {
		mockRead.mockImplementation(() => {
			throw new Error("ENOENT");
		});
		expect(() => loadSecretStore(scConfig())).toThrow(/credential "cldmv-read" not available: ENOENT/);
	});

	it("fails startup when a required credential is empty", () => {
		mockRead.mockReturnValue("\n" as any);
		expect(() => loadSecretStore(scConfig())).toThrow(/credential "cldmv-read" is empty/);
	});
});
