/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/npm-scaffold.test.vitest.mts
 *	@Date: 2026-11-01T08:04:11+00:00 (1793520251)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:25-08:00 (1795935265)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, it, expect, vi } from "vitest";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import {
	npmScaffold,
	trustExpired,
	placeholderDocument,
	NPM_SCAFFOLD_SCHEMA,
	PLACEHOLDER_VERSION,
	SCAFFOLD_MARKER,
	NPM_STAGE_PLACEHOLDER
} from "../src/verbs/npm_scaffold.ts";
import { NpmRegistry, NpmOtpRequired, NpmHttpError, escapePackageName, type FetchLike } from "../src/verbs/npm-registry.ts";
import { buildTarball, tarballDigests } from "../src/verbs/npm-tarball.ts";

const TOKEN = "npm_SECRETTOKENVALUE";
const OTP = "123456";
const OTP2 = "654321";
const PKG = "@cldmv/new-thing";
const UPKG = "polyfillme";

/** Read the ustar entries back out of a gzipped tarball. */
function untar(tgz: Buffer): Record<string, string> {
	const tar = gunzipSync(tgz);
	const out: Record<string, string> = {};
	for (let off = 0; off + 512 <= tar.length;) {
		const head = tar.subarray(off, off + 512);
		if (head.every((b) => b === 0)) break;
		const name = head.subarray(0, 100).toString("ascii").replace(/\0.*$/, "");
		const size = parseInt(head.subarray(124, 136).toString("ascii").replace(/\0.*$/, ""), 8);
		const stored = parseInt(
			head
				.subarray(148, 156)
				.toString("ascii")
				.replace(/[\0 ].*$/, ""),
			8
		);
		const copy = Buffer.from(head);
		copy.fill(0x20, 148, 156);
		expect(copy.reduce((s, b) => s + b, 0)).toBe(stored);
		out[name] = tar.subarray(off + 512, off + 512 + size).toString("utf8");
		off += 512 + Math.ceil(size / 512) * 512;
	}
	return out;
}

type RegistryOpts = {
	existing?: Record<string, unknown>;
	/** Codes the registry accepts; each works once. */
	otps?: string[];
	/** The PUT answers 200 but the version never appears (what npm did with a -stage placeholder). */
	publishNotLive?: string;
	/** npm's staging: the PUT answers 202; lookups then 404 `notFound` times, show only 0.0.0-stage `stageOnly` times, then show ours next to it. */
	staged?: { notFound?: number; stageOnly?: number };
	trustStatus?: number;
	publishStatus?: number;
	lookupStatus?: number;
	/** Trusted publishers already on the package: a POST then answers 409. */
	existingTrust?: any[];
	/** GET of the trust list wants an OTP (it is behind otplease in the npm CLI). */
	trustListNeedsOtp?: boolean;
	/** POST-trust reply body instead of the created configs (e.g. one without an id). */
	trustCreatedBody?: string;
	/** Raw GET-trust reply instead of the list. */
	trustListReply?: { status: number; body: string };
	/** The package name the registry serves; defaults to the scoped PKG. */
	pkgName?: string;
};

function fakeRegistry(opts: RegistryOpts = {}) {
	const PKG = opts.pkgName ?? "@cldmv/new-thing";
	const packages = new Map<string, any>(Object.entries(opts.existing ?? {}));
	const valid = [...(opts.otps ?? [OTP])];
	const trust: any[] = [...(opts.existingTrust ?? [])];
	let notFound = 0;
	let stageOnly = 0;
	const calls: Array<{ method: string; url: string; headers: Record<string, string>; body?: any }> = [];
	const otpRefused = () => ({
		status: 401,
		headers: { get: (n: string) => (n === "www-authenticate" ? "OTP" : null) },
		text: async () => '{"error":"You must provide a one-time pass."}'
	});
	const reply = (status: number, body: unknown) => ({
		status,
		headers: { get: () => null },
		text: async () => (typeof body === "string" ? body : JSON.stringify(body))
	});
	const fetch = vi.fn<FetchLike>(async (url, init) => {
		calls.push({ method: init.method, url, headers: init.headers, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
		expect(init.headers.authorization).toBe(`Bearer ${TOKEN}`);
		const path = new URL(url).pathname;
		const useOtp = () => {
			const code = init.headers["npm-otp"];
			const at = code ? valid.indexOf(code) : -1;
			if (at === -1) return false;
			valid.splice(at, 1);
			return true;
		};
		if (init.method === "GET" && path === `/${escapePackageName(PKG)}`) {
			// Read from the primary, not a cache, as npm does before a write.
			expect(new URL(url).searchParams.get("write")).toBe("true");
			if (opts.lookupStatus) return reply(opts.lookupStatus, { error: "boom" });
			const p = packages.get(PKG);
			if (p && notFound > 0) {
				notFound--;
				return reply(404, { error: "Not found" });
			}
			if (p && stageOnly > 0) {
				stageOnly--;
				return reply(200, { name: PKG, versions: { [NPM_STAGE_PLACEHOLDER]: { name: PKG } } });
			}
			return p ? reply(200, p) : reply(404, { error: "Not found" });
		}
		if (init.method === "PUT" && path === `/${escapePackageName(PKG)}`) {
			if (!useOtp()) return otpRefused();
			if (opts.publishStatus) return reply(opts.publishStatus, { error: "You do not have permission to publish" });
			if (opts.publishNotLive !== undefined) return reply(200, opts.publishNotLive);
			const doc = JSON.parse(init.body!);
			packages.set(PKG, {
				name: doc.name,
				versions: { ...(opts.staged ? { [NPM_STAGE_PLACEHOLDER]: { name: PKG } } : {}), ...doc.versions },
				"dist-tags": doc["dist-tags"]
			});
			if (opts.staged) {
				notFound = opts.staged.notFound ?? 0;
				stageOnly = opts.staged.stageOnly ?? 0;
				return reply(202, { success: true });
			}
			return reply(200, { ok: true });
		}
		if (init.method === "POST" && path === `/-/package/${escapePackageName(PKG)}/trust`) {
			if (!useOtp()) return otpRefused();
			if (opts.trustStatus) return reply(opts.trustStatus, { error: "bad request" });
			if (trust.length) return reply(409, { error: "a trusted publisher already exists" });
			const body = JSON.parse(init.body!);
			trust.push(...body);
			if (opts.trustCreatedBody !== undefined) return reply(201, opts.trustCreatedBody);
			return reply(
				201,
				body.map((b: any, i: number) => ({ ...b, id: `trust-${i + 1}` }))
			);
		}
		if (init.method === "GET" && path === `/-/package/${escapePackageName(PKG)}/trust`) {
			if (opts.trustListNeedsOtp && !useOtp()) return otpRefused();
			if (opts.trustListReply) return reply(opts.trustListReply.status, opts.trustListReply.body);
			return reply(200, trust);
		}
		throw new Error(`unexpected ${init.method} ${url}`);
	});
	return { registry: new NpmRegistry({ token: TOKEN, fetch }), fetch, calls, packages, trust };
}

type RepoOpts = {
	private?: boolean;
	archived?: boolean;
	pkg?: unknown;
	pkgRaw?: string;
	workflow?: boolean;
	missing?: boolean;
	pkgIsDir?: boolean;
	plainEncoding?: boolean;
	bareRepo?: boolean;
	pkgPath?: string;
	branches?: string[];
	readRef?: string;
};

function fakeGitHub(o: RepoOpts = {}) {
	const notFound = () => Object.assign(new Error("Not Found"), { status: 404 });
	const file = (s: string) =>
		o.plainEncoding
			? { data: { type: "file", encoding: "utf-8", content: s } }
			: { data: { type: "file", encoding: "base64", content: Buffer.from(s).toString("base64") } };
	const request = vi.fn(async (route: string, p: any) => {
		if (route === "GET /repos/{owner}/{repo}") {
			if (o.missing) throw notFound();
			if (o.bareRepo) return { data: { private: false } };
			return {
				data: { full_name: "CLDMV/new-thing", private: o.private ?? false, archived: o.archived ?? false, default_branch: "master" }
			};
		}
		if (route === "GET /repos/{owner}/{repo}/branches/{branch}") {
			if ((o.branches ?? ["master", "next"]).includes(p.branch)) return { data: { name: p.branch } };
			throw notFound();
		}
		if (route === "GET /repos/{owner}/{repo}/contents/{path}") {
			expect(p.ref).toBe(o.readRef ?? (o.bareRepo ? "HEAD" : "master"));
			if (p.path === (o.pkgPath ?? "package.json")) {
				if (o.pkgIsDir) return { data: [{ type: "file", name: "x" }] };
				if (o.pkg === undefined && o.pkgRaw === undefined)
					return file(JSON.stringify({ name: PKG, license: "Apache-2.0", description: "A new thing." }));
				if (o.pkg === null) throw notFound();
				return file(o.pkgRaw ?? JSON.stringify(o.pkg));
			}
			if (p.path === ".github/workflows/publish.yml" || p.path === ".github/workflows/release.yaml") {
				if (o.workflow === false) throw notFound();
				return file("name: publish\n");
			}
			throw notFound();
		}
		throw new Error(`unexpected route ${route}`);
	});
	return { octokit: { request } as any, request };
}

const args = (extra: Record<string, unknown> = {}) => ({ owner: "cldmv", repo: "new-thing", package: PKG, npm_otp: OTP, ...extra });
const sleeps: number[] = [];
const deps = (gh: ReturnType<typeof fakeGitHub>, reg: ReturnType<typeof fakeRegistry>, scopes = ["@cldmv"], packages: string[] = []) => ({
	octokit: gh.octokit,
	registry: reg.registry,
	scopes,
	packages,
	sleep: async (ms: number) => void sleeps.push(ms)
});

describe("buildTarball", () => {
	it("writes package/-prefixed ustar entries with valid checksums, gzipped", () => {
		const files = untar(
			buildTarball([
				{ path: "package.json", content: '{"name":"x"}' },
				{ path: "README.md", content: "# x\n".repeat(200) }
			])
		);
		expect(Object.keys(files)).toEqual(["package/package.json", "package/README.md"]);
		expect(files["package/package.json"]).toBe('{"name":"x"}');
		expect(files["package/README.md"]).toBe("# x\n".repeat(200));
	});

	it("is reproducible (fixed mtime)", () => {
		const f = [{ path: "a.txt", content: "a" }];
		expect(buildTarball(f).equals(buildTarball(f))).toBe(true);
	});

	it("refuses paths it cannot store", () => {
		expect(() => buildTarball([{ path: "x".repeat(100), content: "" }])).toThrow(/unsupported path/);
		expect(() => buildTarball([{ path: "naïve.txt", content: "" }])).toThrow(/unsupported path/);
	});

	it("computes the sha512 integrity and sha1 shasum of the tarball", () => {
		const tgz = buildTarball([{ path: "a", content: "a" }]);
		const d = tarballDigests(tgz);
		expect(d.integrity).toBe(`sha512-${createHash("sha512").update(tgz).digest("base64")}`);
		expect(d.shasum).toBe(createHash("sha1").update(tgz).digest("hex"));
	});
});

describe("placeholderDocument", () => {
	it("builds the first-publish document with a marked placeholder manifest and matching tarball", () => {
		const doc = placeholderDocument(
			PKG,
			{ repository: "CLDMV/new-thing", isPrivate: false, license: "Apache-2.0" },
			"public",
			"https://registry.npmjs.org"
		);
		expect(doc["dist-tags"]).toEqual({ latest: PLACEHOLDER_VERSION });
		expect(doc.access).toBe("public");
		const v = doc.versions[PLACEHOLDER_VERSION]!;
		expect(v.scaffoldedBy).toBe(SCAFFOLD_MARKER);
		expect(v.license).toBe("Apache-2.0");
		expect(v.repository).toEqual({ type: "git", url: "git+https://github.com/CLDMV/new-thing.git" });
		expect(v.dist.tarball).toBe(`https://registry.npmjs.org/${PKG}/-/new-thing-${PLACEHOLDER_VERSION}.tgz`);
		const att = doc._attachments[`${PKG}-${PLACEHOLDER_VERSION}.tgz`]!;
		const tgz = Buffer.from(att.data, "base64");
		expect(att.length).toBe(tgz.length);
		expect(v.dist.integrity).toBe(tarballDigests(tgz).integrity);
		const files = untar(tgz);
		expect(JSON.parse(files["package/package.json"]!)).toMatchObject({
			name: PKG,
			version: PLACEHOLDER_VERSION,
			scaffoldedBy: SCAFFOLD_MARKER
		});
		expect(files["package/README.md"]).toContain("https://github.com/CLDMV/new-thing");
		// Only the two broker-built files: nothing else ships.
		expect(Object.keys(files)).toEqual(["package/package.json", "package/README.md"]);
	});

	it("falls back to UNLICENSED when the repo names no license", () => {
		const doc = placeholderDocument(PKG, { repository: "CLDMV/new-thing", isPrivate: true }, "restricted", "https://registry.npmjs.org");
		expect(doc.versions[PLACEHOLDER_VERSION]!.license).toBe("UNLICENSED");
		expect(doc.access).toBe("restricted");
	});

	it("builds the right document for an unscoped name (#313)", () => {
		const doc = placeholderDocument(
			"polyfillme",
			{ repository: "CLDMV/polyfillme", isPrivate: false, license: "Apache-2.0" },
			"public",
			"https://registry.npmjs.org"
		);
		expect(doc._id).toBe("polyfillme");
		expect(doc.name).toBe("polyfillme");
		const v = doc.versions[PLACEHOLDER_VERSION]!;
		expect(v._id).toBe(`polyfillme@${PLACEHOLDER_VERSION}`);
		expect(v.dist.tarball).toBe(`https://registry.npmjs.org/polyfillme/-/polyfillme-${PLACEHOLDER_VERSION}.tgz`);
		const att = doc._attachments[`polyfillme-${PLACEHOLDER_VERSION}.tgz`]!;
		expect(att.length).toBe(Buffer.from(att.data, "base64").length);
	});
});

describe("npm_scaffold", () => {
	it("advertises a strict schema", () => {
		expect(NPM_SCAFFOLD_SCHEMA.required).toEqual(["owner", "repo", "package", "npm_otp"]);
		expect(NPM_SCAFFOLD_SCHEMA.additionalProperties).toBe(false);
	});

	it("publishes the placeholder, then adds the trusted publisher on a second call with the next code", async () => {
		const reg = fakeRegistry({ otps: [OTP, OTP2] });
		const first = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(first).toMatchObject({
			status: "needs_otp",
			done: ["publish"],
			remaining: ["trust"],
			access: "public",
			repository: "CLDMV/new-thing",
			version: PLACEHOLDER_VERSION
		});
		expect(first.message).toMatch(/needs its own one-time password/);
		// The spent code is never sent again: no trust request on the first call.
		expect(reg.calls.filter((c) => c.url.endsWith("/trust"))).toHaveLength(0);
		const put = reg.calls.find((c) => c.method === "PUT")!;
		expect(put.headers["npm-otp"]).toBe(OTP);
		expect(put.body.access).toBe("public");

		const second = await npmScaffold(args({ npm_otp: OTP2 }), deps(fakeGitHub(), reg));
		expect(second).toMatchObject({ status: "done", done: ["trust"], skipped: ["publish"], workflow: "publish.yml", trustId: "trust-1" });
		expect(second.url).toBe(`https://www.npmjs.com/package/${PKG}`);
		expect(reg.trust).toEqual([
			{ type: "github", claims: { repository: "CLDMV/new-thing", workflow_ref: { file: "publish.yml" } }, permissions: ["createPackage"] }
		]);
		expect(reg.calls.find((c) => c.url.endsWith("/trust"))!.headers["npm-otp"]).toBe(OTP2);
		expect(reg.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
	});

	it("uses restricted access for a private repo", async () => {
		const reg = fakeRegistry({ otps: [OTP] });
		const out = await npmScaffold(args(), deps(fakeGitHub({ private: true }), reg));
		expect(out.access).toBe("restricted");
		expect(reg.calls.find((c) => c.method === "PUT")!.body.access).toBe("restricted");
	});

	it("returns needs_otp when the trust code is refused, and finishes with a new one", async () => {
		const reg = fakeRegistry({ otps: [OTP, OTP2] });
		await npmScaffold(args(), deps(fakeGitHub(), reg));
		const refused = await npmScaffold(args({ npm_otp: "999999" }), deps(fakeGitHub(), reg));
		expect(refused).toMatchObject({ status: "needs_otp", done: [], skipped: ["publish"], remaining: ["trust"] });
		expect(refused.message).toMatch(/refused the one-time password for the trusted publisher/);
		const done = await npmScaffold(args({ npm_otp: OTP2 }), deps(fakeGitHub(), reg));
		expect(done).toMatchObject({ status: "done", done: ["trust"] });
	});

	it("returns needs_otp with nothing written when the code is refused before publishing", async () => {
		const reg = fakeRegistry({ otps: [] });
		const out = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(out).toMatchObject({ status: "needs_otp", done: [], remaining: ["publish", "trust"] });
		expect(reg.packages.size).toBe(0);
	});

	const placeholderFor = (repository: string) => ({
		name: PKG,
		versions: placeholderDocument(PKG, { repository, isPrivate: false }, "public", "https://registry.npmjs.org").versions
	});
	const trustFor = (repository: string, file = "publish.yml") => ({
		id: "t-old",
		type: "github",
		claims: { repository, workflow_ref: { file } },
		permissions: ["createPackage"]
	});

	it("treats the same trusted publisher already being configured as done", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: placeholderFor("CLDMV/new-thing") }, existingTrust: [trustFor("cldmv/NEW-thing")] });
		const out = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(out).toMatchObject({ status: "done", done: [], skipped: ["publish", "trust"], trustId: "t-old" });
		// The list was read without sending the code again.
		expect(reg.calls.find((c) => c.method === "GET" && c.url.endsWith("/trust"))!.headers["npm-otp"]).toBeUndefined();
	});

	it("warns about npm's 2-day window when the existing trusted publisher shows no expiry", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: placeholderFor("CLDMV/new-thing") }, existingTrust: [trustFor("CLDMV/new-thing")] });
		const out = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(out.status).toBe("done");
		expect(out.message).toMatch(/No release has used it yet: npm expires a trusted publisher that hasn't published within 2 days/);
		expect(out.message).toContain("https://www.npmjs.com/package/@cldmv/new-thing/access");
	});

	it("warns about npm's 2-day window when it adds the trusted publisher", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: placeholderFor("CLDMV/new-thing") } });
		const out = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(out).toMatchObject({ status: "done", done: ["trust"] });
		expect(out.message).toMatch(/npm expires a trusted publisher that hasn't published within 2 days of being added/);
		expect(out.message).not.toMatch(/No release has used it yet/);
	});

	const NOW = Date.parse("2026-11-21T12:00:00Z");
	it.each([
		["a status", { status: "Expired" }],
		["a flag", { expired: true }],
		["an expiry time in the past", { expires_at: "2026-11-20T00:00:00Z" }],
		["a creation time over 2 days ago", { createdAt: "2026-11-19T11:59:59Z" }]
	])("reports an expired trusted publisher for this repo as expired (%s), writing nothing", async (_, extra) => {
		const reg = fakeRegistry({
			existing: { [PKG]: placeholderFor("CLDMV/new-thing") },
			existingTrust: [{ ...trustFor("CLDMV/new-thing"), ...extra }]
		});
		const out = await npmScaffold(args(), { ...deps(fakeGitHub(), reg), now: () => NOW });
		expect(out).toMatchObject({ status: "expired", done: [], remaining: ["trust"], skipped: ["publish"], trustId: "t-old" });
		expect(out.message).toMatch(
			/expired: npm drops one that hasn't published within 2 days.*Delete it at https:\/\/www\.npmjs\.com\/package\/@cldmv\/new-thing\/access/
		);
		expect(reg.calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
	});

	it("leaves the expired result's trust id out when npm's entry has none", async () => {
		const { id: _id, ...noId } = trustFor("CLDMV/new-thing");
		const reg = fakeRegistry({ existing: { [PKG]: placeholderFor("CLDMV/new-thing") }, existingTrust: [{ ...noId, expired: true }] });
		const out = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(out.status).toBe("expired");
		expect(out).not.toHaveProperty("trustId");
	});

	describe("trustExpired", () => {
		it.each([
			[{}, false],
			[{ status: "valid" }, false],
			[{ state: "EXPIRED" }, true],
			[{ status: 3 }, false],
			[{ expiresAt: NOW + 1 }, false],
			[{ expires: NOW }, true],
			[{ expires_at: "not a date" }, false],
			[{ created_at: NOW - 47 * 3600_000 }, false],
			[{ created: new Date(NOW - 48 * 3600_000).toISOString() }, true]
		])("%j → %s", (config, expected) => {
			expect(trustExpired(config as Record<string, unknown>, NOW)).toBe(expected);
		});
	});

	it.each([
		["another repo", trustFor("CLDMV/other")],
		["another workflow", trustFor("CLDMV/new-thing", "release.yml")],
		["another provider", { ...trustFor("CLDMV/new-thing"), type: "gitlab" }]
	])("refuses when a different trusted publisher exists (%s)", async (_, existing) => {
		const reg = fakeRegistry({ existing: { [PKG]: placeholderFor("CLDMV/new-thing") }, existingTrust: [existing] });
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(
			/already has a different trusted publisher: .*Change it at https:\/\/www\.npmjs\.com\/package\/@cldmv\/new-thing\/access/
		);
	});

	it("describes an existing trust entry that has no claims", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: placeholderFor("CLDMV/new-thing") }, existingTrust: [{ id: "t", type: "github" }] });
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(
			/different trusted publisher: github undefined \(undefined\)/
		);
	});

	it("finishes without a trust id when npm's reply carries none", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: placeholderFor("CLDMV/new-thing") }, trustCreatedBody: "[{}]" });
		const out = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(out).toMatchObject({ status: "done", done: ["trust"] });
		expect(out).not.toHaveProperty("trustId");
	});

	it("refuses when npm wants another code to show the existing trusted publisher", async () => {
		const reg = fakeRegistry({
			existing: { [PKG]: placeholderFor("CLDMV/new-thing") },
			existingTrust: [trustFor("CLDMV/new-thing")],
			trustListNeedsOtp: true
		});
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(
			/already has a trusted publisher, and npm needs another one-time password to show which/
		);
	});

	it("passes a trust-list failure other than an OTP request through", async () => {
		const reg = fakeRegistry({
			existing: { [PKG]: placeholderFor("CLDMV/new-thing") },
			existingTrust: [trustFor("CLDMV/new-thing")],
			trustListReply: { status: 500, body: "" }
		});
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(/trusted publisher lookup failed \(HTTP 500\)/);
	});

	it("names an unreadable existing configuration rather than failing obscurely", async () => {
		const reg = fakeRegistry({
			existing: { [PKG]: placeholderFor("CLDMV/new-thing") },
			existingTrust: [trustFor("x")],
			trustListReply: { status: 200, body: "[]" }
		});
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(/already has a different trusted publisher: unreadable/);
	});

	it("refuses to add a trusted publisher for a different repo than the placeholder was made for", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: placeholderFor("CLDMV/other-repo") } });
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(
			/placeholder was published for git\+https:\/\/github\.com\/CLDMV\/other-repo\.git, not CLDMV\/new-thing/
		);
		expect(reg.calls.some((c) => c.url.endsWith("/trust"))).toBe(false);
	});

	it("refuses a placeholder with no recorded repository", async () => {
		const doc = placeholderFor("CLDMV/new-thing");
		delete (doc.versions[PLACEHOLDER_VERSION] as any).repository;
		await expect(npmScaffold(args(), deps(fakeGitHub(), fakeRegistry({ existing: { [PKG]: doc } })))).rejects.toThrow(
			/published for an unrecorded repository/
		);
	});

	it("refuses a repo that GitHub redirects to another owner or name", async () => {
		const gh = fakeGitHub();
		const real = gh.request.getMockImplementation()!;
		gh.request.mockImplementation(async (r: string, p: any) =>
			r === "GET /repos/{owner}/{repo}"
				? { data: { full_name: "someone/new-thing", private: false, default_branch: "master" } }
				: real(r, p)
		);
		const reg = fakeRegistry();
		await expect(npmScaffold(args(), deps(gh, reg))).rejects.toThrow(
			/cldmv\/new-thing redirects to someone\/new-thing \(renamed or transferred\)/
		);
		expect(reg.fetch).not.toHaveBeenCalled();
	});

	it("refuses a package that already exists and was not created by npm_scaffold", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: { name: PKG, versions: { "1.0.0": {}, "1.1.0": {} } } } });
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(
			/already exists on the registry \(2 version\(s\)\) and was not created by npm_scaffold/
		);
		expect(reg.calls.every((c) => c.method === "GET")).toBe(true);
	});

	it("returns pending, not an error, when a 2xx publish still isn't live after the wait", async () => {
		sleeps.length = 0;
		const reg = fakeRegistry({ publishNotLive: '{"message":"staged"}' });
		const out = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(out).toMatchObject({ status: "pending", done: ["publish"], remaining: ["trust"] });
		expect(out.message).toMatch(/isn't on the registry yet/);
		expect(out.message).toContain("HTTP 200: staged");
		expect(out.message).not.toMatch(/staged packages/);
		expect(sleeps).toHaveLength(24);
		expect(sleeps.every((ms) => ms === 5000)).toBe(true);
		expect(reg.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
		expect(reg.calls.filter((c) => c.method === "POST")).toHaveLength(0);
	});

	it("leaves the HTTP detail out of the pending message when the 2xx had no message", async () => {
		const reg = fakeRegistry({ publishNotLive: "" });
		const out = await npmScaffold(args(), { ...deps(fakeGitHub(), reg), liveWaitMs: 0 });
		expect(out.status).toBe("pending");
		expect(out.message).toContain("(npm answered HTTP 200.)");
	});

	it("waits until the staged package shows up (202, then 404s) and asks for the next code", async () => {
		sleeps.length = 0;
		const reg = fakeRegistry({ staged: { notFound: 3 }, otps: [OTP, OTP2] });
		const out = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(out).toMatchObject({ status: "needs_otp", done: ["publish"], remaining: ["trust"] });
		expect(sleeps).toEqual([5000, 5000, 5000]);
		// The spent code is never sent again.
		expect(reg.calls.filter((c) => c.method === "POST")).toHaveLength(0);
		// The next call, with a fresh code, finishes next to npm's 0.0.0-stage.
		const second = await npmScaffold(args({ npm_otp: OTP2 }), deps(fakeGitHub(), reg));
		expect(second.status).toBe("done");
	});

	it("counts npm's 0.0.0-stage as the package existing: needs_otp at once, then the trust step without a second publish", async () => {
		sleeps.length = 0;
		const reg = fakeRegistry({ staged: { stageOnly: 100 }, otps: [OTP, OTP2] });
		const first = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(first).toMatchObject({ status: "needs_otp", done: ["publish"], remaining: ["trust"] });
		expect(sleeps).toEqual([]);
		const second = await npmScaffold(args({ npm_otp: OTP2 }), deps(fakeGitHub(), reg));
		expect(second).toMatchObject({ status: "done", done: ["trust"], skipped: ["publish"] });
		expect(reg.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
		expect(reg.trust).toEqual([
			expect.objectContaining({ type: "github", claims: { repository: "CLDMV/new-thing", workflow_ref: { file: "publish.yml" } } })
		]);
	});

	it("returns pending when nothing shows up within the wait, and a later call goes on to the trust step", async () => {
		// Two 404s fill a 1 ms wait (one look, one sleep, one more look); then only npm's stage shows.
		const reg = fakeRegistry({ staged: { notFound: 2, stageOnly: 5 }, otps: [OTP, OTP2] });
		const first = await npmScaffold(args(), { ...deps(fakeGitHub(), reg), liveWaitMs: 1 });
		expect(first).toMatchObject({ status: "pending", done: ["publish"], remaining: ["trust"] });
		expect(first.message).toMatch(/isn't on the registry yet/);
		expect(first.message).not.toMatch(/staged packages/);
		const again = await npmScaffold(args({ npm_otp: OTP2 }), deps(fakeGitHub(), reg));
		expect(again).toMatchObject({ status: "done", done: ["trust"], skipped: ["publish"] });
		expect(reg.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
	});

	it("uses a real timer when no sleep is injected", async () => {
		const reg = fakeRegistry({ staged: { notFound: 1 } });
		const { sleep: _unused, ...plain } = deps(fakeGitHub(), reg);
		const out = await npmScaffold(args(), { ...plain, livePollMs: 1 });
		expect(out.status).toBe("needs_otp");
	});

	it("refuses an existing single 0.0.1-placeholder version that lacks the scaffold marker", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: { name: PKG, versions: { [PLACEHOLDER_VERSION]: { name: PKG } } } } });
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(/was not created by npm_scaffold/);
	});

	it("resumes when an earlier staged placeholder went live next to npm's 0.0.0-stage", async () => {
		const doc = placeholderFor("CLDMV/new-thing");
		const ours = { ...doc.versions[PLACEHOLDER_VERSION], version: "0.0.1-stage" };
		const reg = fakeRegistry({
			existing: {
				[PKG]: {
					name: PKG,
					versions: {
						[NPM_STAGE_PLACEHOLDER]: { name: PKG, description: "Temporary package placeholder for staged publishing" },
						"0.0.1-stage": ours
					}
				}
			}
		});
		const out = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(out.status).toBe("done");
		expect(reg.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
		expect(reg.calls.some((c) => c.url.endsWith("/trust"))).toBe(true);
		expect(out.version).toBe("0.0.0-stage, 0.0.1-stage"); // what's on the registry, not the PLACEHOLDER_VERSION constant (#198)
	});

	it.each([
		["a real release next to our placeholder", true, { "1.0.0": { name: PKG } }],
		["a marked version that isn't a placeholder version", true, { "1.0.0": { name: PKG, scaffoldedBy: SCAFFOLD_MARKER } }]
	])("refuses a package with %s", async (_, withOurs, extra) => {
		const versions = { ...(withOurs ? placeholderFor("CLDMV/new-thing").versions : {}), ...extra };
		const reg = fakeRegistry({ existing: { [PKG]: { name: PKG, versions } } });
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(/was not created by npm_scaffold/);
	});

	it("goes to the trust step, never a second publish, when the package holds only npm's 0.0.0-stage", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: { name: PKG, versions: { [NPM_STAGE_PLACEHOLDER]: { name: PKG } } } } });
		const out = await npmScaffold(args(), deps(fakeGitHub(), reg));
		expect(out).toMatchObject({ status: "done", done: ["trust"], skipped: ["publish"], version: NPM_STAGE_PLACEHOLDER });
		expect(reg.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
	});

	it("refuses a package with no versions at all", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: { name: PKG, versions: {} } } });
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(/already exists on the registry \(0 version\(s\)\)/);
	});

	it("refuses when any of several placeholders was made for another repo", async () => {
		const mine = placeholderFor("CLDMV/new-thing").versions[PLACEHOLDER_VERSION];
		const other = { ...placeholderFor("CLDMV/other-repo").versions[PLACEHOLDER_VERSION], version: "0.0.1-stage" };
		const reg = fakeRegistry({ existing: { [PKG]: { name: PKG, versions: { [PLACEHOLDER_VERSION]: mine, "0.0.1-stage": other } } } });
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(
			/published for git\+https:\/\/github\.com\/CLDMV\/other-repo\.git/
		);
	});

	it("refuses a scope that is not configured, before any request", async () => {
		const gh = fakeGitHub();
		const reg = fakeRegistry();
		await expect(npmScaffold(args({ package: "@other/new-thing" }), deps(gh, reg))).rejects.toThrow(
			/scope @other is not in config\.npm\.scopes/
		);
		expect(gh.request).not.toHaveBeenCalled();
		expect(reg.fetch).not.toHaveBeenCalled();
	});

	it("scaffolds an approved unscoped name through the full two-call flow (#313)", async () => {
		const reg = fakeRegistry({ otps: [OTP, OTP2], pkgName: UPKG });
		const gh = fakeGitHub({ pkg: { name: UPKG, license: "Apache-2.0", description: "A package." } });
		const first = await npmScaffold(args({ package: UPKG }), deps(gh, reg, ["@cldmv"], [UPKG]));
		expect(first).toMatchObject({ status: "needs_otp", done: ["publish"], remaining: ["trust"], repository: "CLDMV/new-thing" });
		const put = reg.calls.find((c) => c.method === "PUT")!;
		expect(put.body._id).toBe(UPKG);
		expect(put.body.name).toBe(UPKG);
		expect(Object.keys(put.body._attachments)).toEqual([`${UPKG}-${PLACEHOLDER_VERSION}.tgz`]);
		expect(put.body.versions[PLACEHOLDER_VERSION].dist.tarball).toBe(
			`https://registry.npmjs.org/${UPKG}/-/${UPKG}-${PLACEHOLDER_VERSION}.tgz`
		);
		const second = await npmScaffold(args({ package: UPKG, npm_otp: OTP2 }), deps(gh, reg, ["@cldmv"], [UPKG]));
		expect(second).toMatchObject({ status: "done", done: ["trust"], skipped: ["publish"] });
		expect(reg.trust).toEqual([
			{ type: "github", claims: { repository: "CLDMV/new-thing", workflow_ref: { file: "publish.yml" } }, permissions: ["createPackage"] }
		]);
	});

	it("refuses an unscoped name that is not approved, before any npm write (#313)", async () => {
		const gh = fakeGitHub();
		const reg = fakeRegistry();
		await expect(npmScaffold(args({ package: "other-name" }), deps(gh, reg))).rejects.toThrow(
			/package other-name is not in config\.npm\.packages/
		);
		expect(gh.request).not.toHaveBeenCalled();
		expect(reg.fetch).not.toHaveBeenCalled();
	});

	it("renders the refusal's allowed list only when one exists (#313)", async () => {
		const gh = fakeGitHub();
		const reg = fakeRegistry();
		// A packages-only config: empty scopes and an empty packages list must not render "()".
		await expect(npmScaffold(args({ package: "@other/thing" }), deps(gh, reg, [], []))).rejects.toThrow(
			/^npm_scaffold: scope @other is not in config\.npm\.scopes$/
		);
		await expect(npmScaffold(args({ package: "other-name" }), deps(gh, reg, [], []))).rejects.toThrow(
			/^npm_scaffold: package other-name is not in config\.npm\.packages$/
		);
		await expect(npmScaffold(args({ package: "other-name" }), deps(gh, reg, [], ["polyfillme"]))).rejects.toThrow(
			/^npm_scaffold: package other-name is not in config\.npm\.packages \(polyfillme\)$/
		);
		expect(gh.request).not.toHaveBeenCalled();
		expect(reg.fetch).not.toHaveBeenCalled();
	});

	it("refuses an unscoped name for a private repo, before any npm write (#313)", async () => {
		const gh = fakeGitHub({ private: true, pkg: { name: UPKG, license: "Apache-2.0" } });
		const reg = fakeRegistry({ pkgName: UPKG });
		await expect(npmScaffold(args({ package: UPKG }), deps(gh, reg, ["@cldmv"], [UPKG]))).rejects.toThrow(
			/unscoped npm packages are always public, but CLDMV\/new-thing is private — use a scoped name/
		);
		expect(reg.fetch).not.toHaveBeenCalled();
	});

	it.each([
		[{ missing: true }, /repository cldmv\/new-thing not found/],
		[{ archived: true }, /is archived/],
		[{ pkg: null }, /has no package\.json on master/],
		[{ pkgRaw: "{nope" }, /is not valid JSON/],
		[{ pkg: { name: "@cldmv/other" } }, /names "@cldmv\/other", not "@cldmv\/new-thing"/],
		[{ pkg: { name: PKG, private: true } }, /marked "private": true/],
		[{ workflow: false }, /has no \.github\/workflows\/publish\.yml/]
	] as Array<[RepoOpts, RegExp]>)("refuses when the repo does not match (%o) without touching npm", async (repo, msg) => {
		const reg = fakeRegistry();
		await expect(npmScaffold(args(), deps(fakeGitHub(repo), reg))).rejects.toThrow(msg);
		expect(reg.fetch).not.toHaveBeenCalled();
	});

	it("treats a package.json that is not a file as missing", async () => {
		await expect(npmScaffold(args(), deps(fakeGitHub({ pkgIsDir: true }), fakeRegistry()))).rejects.toThrow(/has no package\.json/);
	});

	it("reads repo files that are not base64-encoded", async () => {
		const out = await npmScaffold(args(), deps(fakeGitHub({ plainEncoding: true }), fakeRegistry()));
		expect(out).toMatchObject({ status: "needs_otp", done: ["publish"] });
	});

	it("falls back to owner/repo and HEAD when GitHub omits full_name and default_branch, and to no license or description", async () => {
		const reg = fakeRegistry();
		const gh = fakeGitHub({ bareRepo: true, pkg: { name: PKG } });
		const out = await npmScaffold(args(), deps(gh, reg));
		expect(out.repository).toBe("cldmv/new-thing");
		const v = reg.calls.find((c) => c.method === "PUT")!.body.versions[PLACEHOLDER_VERSION];
		expect(v.license).toBe("UNLICENSED");
		expect(v.readme).not.toContain("undefined");
	});

	it("refuses an existing package document that lists no versions", async () => {
		const reg = fakeRegistry({ existing: { [PKG]: { name: PKG } } });
		await expect(npmScaffold(args(), deps(fakeGitHub(), reg))).rejects.toThrow(/\(0 version\(s\)\) and was not created by npm_scaffold/);
	});

	it("reads a package.json in a subfolder on another branch, and the workflow from that branch", async () => {
		const reg = fakeRegistry({ otps: [OTP] });
		const gh = fakeGitHub({ pkgPath: "packaging/new-thing/package.json", readRef: "next" });
		const out = await npmScaffold(args({ path: "packaging/new-thing/package.json", ref: "next" }), deps(gh, reg));
		expect(out).toMatchObject({ status: "needs_otp", done: ["publish"], repository: "CLDMV/new-thing" });
		const paths = gh.request.mock.calls.filter(([r]) => r === "GET /repos/{owner}/{repo}/contents/{path}").map(([, p]) => [p.path, p.ref]);
		expect(paths).toEqual([
			["packaging/new-thing/package.json", "next"],
			[".github/workflows/publish.yml", "next"]
		]);
		expect(gh.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/branches/{branch}", {
			owner: "cldmv",
			repo: "new-thing",
			branch: "next"
		});
	});

	it("reads a subfolder package.json on the default branch when no ref is given", async () => {
		const gh = fakeGitHub({ pkgPath: "packaging/new-thing/package.json" });
		await expect(npmScaffold(args({ path: "packaging/new-thing/package.json" }), deps(gh, fakeRegistry()))).resolves.toMatchObject({
			done: ["publish"]
		});
		expect(gh.request.mock.calls.some(([r]) => r === "GET /repos/{owner}/{repo}/branches/{branch}")).toBe(false);
	});

	it("refuses a ref that is not a branch of the repo, before any npm call", async () => {
		const reg = fakeRegistry();
		await expect(npmScaffold(args({ ref: "v1.0.0" }), deps(fakeGitHub(), reg))).rejects.toThrow(
			/CLDMV\/new-thing has no branch "v1\.0\.0"/
		);
		expect(reg.calls).toHaveLength(0);
	});

	it("names the path and branch when the package.json there is missing, names another package, or is private", async () => {
		const at = { path: "packaging/x/package.json", ref: "next" };
		await expect(npmScaffold(args(at), deps(fakeGitHub({ readRef: "next" }), fakeRegistry()))).rejects.toThrow(
			/has no packaging\/x\/package\.json on next/
		);
		await expect(
			npmScaffold(args(at), deps(fakeGitHub({ readRef: "next", pkgPath: at.path, pkg: { name: "@cldmv/other" } }), fakeRegistry()))
		).rejects.toThrow(/packaging\/x\/package\.json on next names "@cldmv\/other"/);
		await expect(
			npmScaffold(args(at), deps(fakeGitHub({ readRef: "next", pkgPath: at.path, pkg: { name: PKG, private: true } }), fakeRegistry()))
		).rejects.toThrow(/packaging\/x\/package\.json on next is marked "private": true/);
	});

	it("refuses when the workflow file is missing on the given branch", async () => {
		await expect(
			npmScaffold(args({ ref: "next" }), deps(fakeGitHub({ readRef: "next", workflow: false }), fakeRegistry()))
		).rejects.toThrow(/has no \.github\/workflows\/publish\.yml on next/);
	});

	it("passes a GitHub error other than 404 from the branch lookup through unchanged", async () => {
		const boom = Object.assign(new Error("rate limited"), { status: 403 });
		const gh = fakeGitHub();
		const real = gh.request.getMockImplementation()!;
		gh.request.mockImplementation(async (r: string, p: any) => {
			if (r === "GET /repos/{owner}/{repo}/branches/{branch}") throw boom;
			return real(r, p);
		});
		await expect(npmScaffold(args({ ref: "next" }), deps(gh, fakeRegistry()))).rejects.toBe(boom);
	});

	it("honours a custom workflow file name", async () => {
		const reg = fakeRegistry({ otps: [OTP, OTP2] });
		await npmScaffold(args({ workflow: "release.yaml" }), deps(fakeGitHub(), reg));
		const out = await npmScaffold(args({ workflow: "release.yaml", npm_otp: OTP2 }), deps(fakeGitHub(), reg));
		expect(out.workflow).toBe("release.yaml");
		expect(reg.trust[0].claims.workflow_ref.file).toBe("release.yaml");
	});

	it.each([
		[null, /arguments must be an object/],
		[{ ...args(), extra: 1 }, /unknown argument\(s\): extra/],
		[{ ...args(), owner: "bad/owner" }, /"owner"/],
		[{ ...args(), repo: "../x" }, /"repo"/],
		[{ ...args(), package: "bad/name" }, /"package"/],
		[{ ...args(), package: "Polyfill!" }, /"package"/],
		[{ ...args(), package: "@CLDMV/Upper" }, /"package"/],
		[{ ...args(), npm_otp: "12ab56" }, /"npm_otp"/],
		[{ ...args(), npm_otp: 123456 }, /"npm_otp"/],
		[{ ...args(), workflow: "../publish.yml" }, /"workflow"/],
		[{ ...args(), workflow: "publish.sh" }, /"workflow"/],
		[{ ...args(), path: "/package.json" }, /"path"/],
		[{ ...args(), path: "../other/package.json" }, /"path"/],
		[{ ...args(), path: "packaging/../package.json" }, /"path"/],
		[{ ...args(), path: "packaging/./package.json" }, /"path"/],
		[{ ...args(), path: "packaging//package.json" }, /"path"/],
		[{ ...args(), path: "packaging/thing/notpackage.json" }, /"path"/],
		[{ ...args(), path: "packaging/thing" }, /"path"/],
		[{ ...args(), path: "packaging\\package.json" }, /"path"/],
		[{ ...args(), path: 7 }, /"path"/],
		[{ ...args(), ref: "../master" }, /"ref"/],
		[{ ...args(), ref: "-next" }, /"ref"/],
		[{ ...args(), ref: "next.lock" }, /"ref"/],
		[{ ...args(), ref: "feat//x" }, /"ref"/],
		[{ ...args(), ref: "a b" }, /"ref"/],
		[{ ...args(), ref: "" }, /"ref"/]
	] as Array<[unknown, RegExp]>)("validates arguments strictly (%#)", async (input, msg) => {
		const gh = fakeGitHub();
		await expect(npmScaffold(input, deps(gh, fakeRegistry()))).rejects.toThrow(msg);
		expect(gh.request).not.toHaveBeenCalled();
	});

	it("never puts the OTP or the token in a result or an error", async () => {
		const ok = await npmScaffold(args(), deps(fakeGitHub(), fakeRegistry({ otps: [OTP] })));
		const needs = await npmScaffold(args(), deps(fakeGitHub(), fakeRegistry({ otps: [] })));
		const errors: string[] = [];
		for (const reg of [fakeRegistry({ publishStatus: 403 }), fakeRegistry({ lookupStatus: 500 })]) {
			await npmScaffold(args(), deps(fakeGitHub(), reg)).catch((e: Error) => errors.push(e.message));
		}
		await npmScaffold({ ...args(), npm_otp: "12345x" }, deps(fakeGitHub(), fakeRegistry())).catch((e: Error) => errors.push(e.message));
		expect(errors).toHaveLength(3);
		for (const text of [JSON.stringify(ok), JSON.stringify(needs), ...errors]) {
			expect(text).not.toContain(OTP);
			expect(text).not.toContain("12345x");
			expect(text).not.toContain(TOKEN);
		}
	});

	it("passes GitHub errors other than 404 through unchanged", async () => {
		const boom = Object.assign(new Error("rate limited"), { status: 403 });
		for (const route of ["GET /repos/{owner}/{repo}", "GET /repos/{owner}/{repo}/contents/{path}"]) {
			const gh = fakeGitHub();
			const real = gh.request.getMockImplementation()!;
			gh.request.mockImplementation(async (r: string, p: any) => {
				if (r === route) throw boom;
				return real(r, p);
			});
			await expect(npmScaffold(args(), deps(gh, fakeRegistry()))).rejects.toBe(boom);
		}
	});

	it("passes a trust failure that is not an OTP refusal through, after the publish", async () => {
		const reg = fakeRegistry({ otps: [OTP, OTP2], trustStatus: 400 });
		await npmScaffold(args(), deps(fakeGitHub(), reg));
		await expect(npmScaffold(args({ npm_otp: OTP2 }), deps(fakeGitHub(), reg))).rejects.toThrow(
			/trusted publisher setup failed \(HTTP 400\)/
		);
		expect(reg.packages.has(PKG)).toBe(true);
	});

	it("surfaces a registry refusal as an HTTP error with npm's message", async () => {
		await expect(npmScaffold(args(), deps(fakeGitHub(), fakeRegistry({ publishStatus: 403 })))).rejects.toThrow(
			/npm: publish failed \(HTTP 403\): You do not have permission to publish/
		);
	});
});

describe("NpmRegistry", () => {
	const res = (status: number, body: string, headers: Record<string, string> = {}) => ({
		status,
		headers: { get: (n: string) => headers[n] ?? null },
		text: async () => body
	});

	it("detects an OTP refusal from the body when the header does not say so", async () => {
		const reg = new NpmRegistry({ token: TOKEN, fetch: async () => res(401, "This operation requires a one-time password") });
		await expect(reg.publish({}, PKG, OTP)).rejects.toBeInstanceOf(NpmOtpRequired);
	});

	it("treats a plain 401 as an HTTP error, not an OTP request", async () => {
		const reg = new NpmRegistry({ token: TOKEN, fetch: async () => res(401, '{"error":"bad token"}') });
		await expect(reg.publish({}, PKG, OTP)).rejects.toBeInstanceOf(NpmHttpError);
	});

	it("trims a trailing slash from the registry and reports a non-JSON error body", async () => {
		const seen: string[] = [];
		const reg = new NpmRegistry({
			token: TOKEN,
			registry: "https://npm.example.test/",
			fetch: async (url) => (seen.push(url), res(502, "Bad Gateway"))
		});
		await expect(reg.packument(PKG)).rejects.toThrow(/package lookup failed \(HTTP 502\): Bad Gateway/);
		expect(seen).toEqual([`https://npm.example.test/${escapePackageName(PKG)}?write=true`]);
		expect(reg.registry).toBe("https://npm.example.test");
	});

	it("reads a trust list that is a single object, and refuses one that is not JSON", async () => {
		const one = new NpmRegistry({ token: TOKEN, fetch: async () => res(200, '{"id":"t1","type":"github"}') });
		await expect(one.listTrust(PKG, OTP)).resolves.toEqual([{ id: "t1", type: "github" }]);
		const bad = new NpmRegistry({ token: TOKEN, fetch: async () => res(200, "<html>") });
		await expect(bad.listTrust(PKG)).rejects.toThrow(/trusted publisher lookup failed \(HTTP 200\): response is not JSON/);
	});

	it("accepts a trust response that is not JSON", async () => {
		const reg = new NpmRegistry({ token: TOKEN, fetch: async () => res(204, "") });
		await expect(reg.addGithubTrust(PKG, { repository: "CLDMV/x", file: "publish.yml" }, OTP)).resolves.toEqual({ conflict: false });
	});

	it("reports an HTTP error with an empty body by status alone", async () => {
		const reg = new NpmRegistry({ token: TOKEN, fetch: async () => res(500, "") });
		await expect(reg.packument(PKG)).rejects.toThrow(/^npm: package lookup failed \(HTTP 500\)$/);
	});

	it("takes the trust config from an object response, and none from an empty or non-object one", async () => {
		const claims = { repository: "CLDMV/x", file: "publish.yml" };
		const one = new NpmRegistry({ token: TOKEN, fetch: async () => res(201, '{"id":"t-9","type":"github"}') });
		await expect(one.addGithubTrust(PKG, claims, OTP)).resolves.toEqual({ config: { id: "t-9", type: "github" }, conflict: false });
		for (const body of ["[]", '"ok"']) {
			const reg = new NpmRegistry({ token: TOKEN, fetch: async () => res(201, body) });
			await expect(reg.addGithubTrust(PKG, claims, OTP)).resolves.toEqual({ config: undefined, conflict: false });
		}
	});

	it("fails a trust setup the registry rejects", async () => {
		const reg = new NpmRegistry({ token: TOKEN, fetch: async () => res(400, '{"message":"workflow not found"}') });
		await expect(reg.addGithubTrust(PKG, { repository: "CLDMV/x", file: "publish.yml" }, OTP)).rejects.toThrow(
			/trusted publisher setup failed \(HTTP 400\): workflow not found/
		);
	});
});
