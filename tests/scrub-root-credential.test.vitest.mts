/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-root-credential.test.vitest.mts
 *	@Date: 2026-12-22T00:00:00-08:00 (1797926400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T00:00:00-08:00 (1797926400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The root scrub commands that read GitHub (lock-clear, resume --after-squat and
 * --after-batch, waive) get the scrub PAT with both secret backends (#351). They run
 * through runCli with the real GitHub-facing deps (realDeps), under `sudo`, where systemd
 * has not set $CREDENTIALS_DIRECTORY. Only the Octokit client and the systemd-creds
 * decrypt are faked, so the credential-reading path is the real one.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const fake = vi.hoisted(() => ({
	auths: [] as unknown[],
	identity: undefined as { id: number; fullName: string } | undefined,
	writeMarker: undefined as unknown
}));

vi.mock("@octokit/core", () => ({
	Octokit: class {
		constructor(opts: { auth?: unknown }) {
			fake.auths.push(opts.auth);
		}
	}
}));

vi.mock("../src/scrub/github.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/scrub/github.ts")>();
	return {
		...actual,
		scrubGithub: (client: () => unknown) => {
			client(); // builds the client with the credential, as the real one does on its first call
			return {
				holdingIssues: async () => 0,
				holdingMarker: async () => undefined,
				writeHoldingMarker: fake.writeMarker,
				identity: async () => fake.identity
			};
		}
	};
});

const decrypt = vi.hoisted(() => vi.fn());
vi.mock("../src/cli/system.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/cli/system.ts")>();
	return { ...actual, trySystemdCredDecrypt: decrypt };
});

import { runCli } from "../src/cli/cli.ts";
import { realDeps } from "../src/cli/real-deps.ts";
import { writeScrubFile } from "../src/cli/scrub.ts";
import { readScrubFile } from "../src/scrub/store.ts";
import { hashToken } from "../src/scrub/reservations.ts";
import { emptyScrubState, type ScrubState } from "../src/scrub/types.ts";
import { makeDeps } from "./helpers/cli-deps.mjs";

const ROOT = join(process.cwd(), "tmp", "scrub-root-credential-tests");
mkdirSync(ROOT, { recursive: true });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const OWNER = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const iso = (ms: number): string => new Date(ms).toISOString();
const REPO = "example-org/repo";
const TOKEN = "scrub-token-value-0123";
let n = 0;

const emptySet = {
	forks: 0,
	pullRequests: null,
	discussions: null,
	wiki: false,
	projects: 0,
	releases: null,
	releaseAssets: null,
	packages: null,
	pages: false,
	actionsArtifacts: null,
	securityAdvisories: null,
	secrets: { repo: null, environment: null, dependabot: null, codespaces: null },
	deployKeys: null,
	stars: null,
	watchers: null
};

const chain = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	oldId: 11,
	oldName: REPO,
	newId: null,
	maxNumber: 7,
	agent: "repo",
	phase: "moved-out",
	nextNumber: 1,
	offset: 0,
	halt: null,
	nonce: "nonce-1",
	sessions: [],
	snapshot: null,
	destructionSet: emptySet,
	npmAck: null,
	delete: { attempted: null, confirmed: null },
	create: { attempted: null, confirmed: null },
	movedOut: {},
	rebuilt: {},
	placeholders: [],
	restoreKinds: {},
	stepsAccepted: [],
	...over
});

const stateOf = (chains: Array<Record<string, unknown>>, holdingLock: unknown = null): ScrubState =>
	({
		...emptyScrubState(T0),
		scrubs: { "scrub-1": { scrubId: "scrub-1", tokenHash: hashToken("tok-1"), holdingLock, chains } },
		grants: []
	}) as unknown as ScrubState;

type Backend = "systemd-creds" | "file";

/** The CLI deps a root shell gets: real GitHub-facing deps, a real scrub store in a scratch folder. */
function harness(backend: Backend, state: ScrubState) {
	const dir = mkdtempSync(join(ROOT, `case-${n++}-`));
	const configPath = join(dir, "config.json");
	const secretsPath = join(dir, "secrets.json");
	const config = {
		listen: "agents:/run/gh-broker/agents",
		otp: { seed: "cred:otp-seed", statePath: join(dir, "otp-state.json") },
		owners: { "example-org": { read: "cred:gh-read", write: "cred:gh-write" } },
		scrub: { credential: "cred:scrub-pat", holdingRepo: "example-org/holding", otpSeed: "cred:scrub-seed" },
		secrets: backend === "file" ? { provider: "file", path: secretsPath } : { provider: "systemd-creds" }
	};
	writeFileSync(configPath, JSON.stringify(config));
	writeFileSync(secretsPath, JSON.stringify({ "gh-read": "r", "gh-write": "w", "scrub-pat": TOKEN }), { mode: 0o600 });
	process.env.GH_BROKER_CONFIG = configPath;
	delete process.env.CREDENTIALS_DIRECTORY; // a sudo shell: systemd only sets it for the service
	decrypt.mockImplementation((name: string) => (name === "scrub-pat" ? TOKEN : null));
	const statePath = join(dir, "scrub-state.json");
	writeScrubFile(statePath, state, OWNER);
	const real = realDeps();
	const { d, out, err } = makeDeps({
		readConfig: () => config,
		now: () => T0,
		readStore: (path: string) => readScrubFile(path),
		writeStore: (path: string, s: ScrubState, expected: string) => writeScrubFile(path, s, OWNER, { expected }),
		rename: (from: string, to: string) => renameSync(from, to),
		audit: vi.fn(),
		holdingIssueCount: real.holdingIssueCount,
		holdingMarkerRead: real.holdingMarkerRead,
		holdingMarkerWrite: real.holdingMarkerWrite,
		identity: real.identity
	});
	return { d, out, err, dir, read: () => readScrubFile(statePath).state, text: () => [...out, ...err].join("\n") };
}

beforeEach(() => {
	fake.auths.length = 0;
	fake.identity = undefined;
	fake.writeMarker = vi.fn(async () => {});
	decrypt.mockReset();
});
afterEach(() => {
	delete process.env.GH_BROKER_CONFIG;
});

describe.each<Backend>(["systemd-creds", "file"])("root scrub commands read the scrub PAT with the %s backend (#351)", (backend) => {
	it("lock-clear reads the live holding count", async () => {
		const h = harness(backend, stateOf([chain()], { scrubId: "scrub-1", acquiredAt: iso(T0) }));
		expect(await runCli(["scrub", "lock-clear", "scrub-1"], h.d)).toBe(0);
		expect(h.err).toEqual([]);
		expect(h.read().scrubs["scrub-1"]!.holdingLock).toBeNull();
		expect(fake.auths).toEqual([TOKEN]);
		expect(h.text()).not.toContain(TOKEN);
	});

	it("decrypts the .cred file under the config folder's creds/, only with the systemd-creds backend", async () => {
		const h = harness(backend, stateOf([chain()], { scrubId: "scrub-1", acquiredAt: iso(T0) }));
		expect(await runCli(["scrub", "lock-clear", "scrub-1"], h.d)).toBe(0);
		if (backend === "systemd-creds") expect(decrypt.mock.calls).toEqual([["scrub-pat", join(h.dir, "creds", "scrub-pat.cred")]]);
		else expect(decrypt).not.toHaveBeenCalled();
	});

	it("resume --after-squat checks the name is free", async () => {
		const halt = { at: iso(T0), reason: "a squatter", kind: "squat" };
		const h = harness(backend, stateOf([chain({ halt })]));
		expect(await runCli(["scrub", "resume", REPO, "--after-squat"], h.d)).toBe(0);
		expect(h.read().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
		expect(fake.auths).toEqual([TOKEN]);
		expect(h.text()).not.toContain(TOKEN);
	});

	it("resume --after-batch re-reads the repo for a batch-identity halt", async () => {
		fake.identity = { id: 11, fullName: REPO };
		const halt = {
			at: iso(T0),
			reason: "the repo moved (batch-identity)",
			kind: "batch-identity",
			grantId: "grant-1",
			item: `${REPO} (id 11)`
		};
		const h = harness(backend, stateOf([chain({ halt })]));
		expect(await runCli(["scrub", "resume", REPO, "--after-batch"], h.d)).toBe(0);
		expect(h.read().scrubs["scrub-1"]!.chains[0]!.halt).toBeNull();
		expect(fake.auths).toEqual([TOKEN]);
	});

	it("waive that completes the restore saves its change AND updates the marker", async () => {
		const snapshot = { takenAt: iso(T0), kinds: {}, issueState: {} };
		const failed = { restoreFailures: { variables: [{ item: "TOKEN_A", status: 403 }] } };
		const h = harness(backend, stateOf([chain({ phase: "walked", snapshot, ...failed })]));
		expect(await runCli(["scrub", "waive", REPO, "variables", "TOKEN_A", "--reason", "owner confirmed"], h.d)).toBe(0);
		expect(h.err).toEqual([]);
		const saved = h.read().scrubs["scrub-1"]!.chains[0]!;
		expect(saved.phase).toBe("restored");
		expect(fake.writeMarker).toHaveBeenCalledTimes(1);
		expect(fake.auths).toContain(TOKEN);
		expect(h.text()).not.toContain(TOKEN);
	});
});

describe("a scrub credential that can't be read", () => {
	it("fails the command by name, without the secret, when the encrypted credential can't be decrypted", async () => {
		const h = harness("systemd-creds", stateOf([chain()], { scrubId: "scrub-1", acquiredAt: iso(T0) }));
		decrypt.mockReturnValue(null);
		expect(await runCli(["scrub", "lock-clear", "scrub-1"], h.d)).toBe(1);
		expect(h.err.join("\n")).toMatch(/scrub-pat/);
		expect(h.text()).not.toContain(TOKEN);
		expect(h.read().scrubs["scrub-1"]!.holdingLock).not.toBeNull();
	});
});
