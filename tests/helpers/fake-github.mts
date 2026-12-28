/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/helpers/fake-github.mts
 *	@Date: 2026-12-02T00:00:00-08:00 (1796198400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-08T23:49:36-08:00 (1796802576)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The fake GitHub (design #291 §9's crash test and e2e): a STATEFUL GitHub API over
 * 127.0.0.1 (inside the pod only — no network), answering the operations the scrub seams
 * make, plus the MCP endpoint the broker's upstream pool speaks. Responses are the docs'
 * shapes (the model supplies the values). A test arms a HOLD (the fake delays one
 * route's answer past any deadline) so the daemon can be killed mid-call.
 *
 * The model is a small GitHub: repos with issues (numbers shared with PRs), comments,
 * labels, milestones, custom properties, variables, environments (with their own
 * variables, secrets and branch policies), webhooks, collaborators, teams, Actions
 * permissions, an org with Actions/Dependabot secrets and org variables, and the GraphQL
 * documents the seams ship (transfer/delete/pin/node/issue reads), dispatched by the
 * document's own operation names.
 */

import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeIssue {
	number: number;
	id: number;
	node_id: string;
	title: string;
	body: string | null;
	state: "open" | "closed";
	created_at: string;
	closed_at: string | null;
	labels: Array<{ name: string; color?: string }>;
	milestone: { number: number; title: string } | null;
	locked: boolean;
	active_lock_reason: string | null;
	pinned: boolean;
	pull_request?: unknown;
	comments: Array<{ id: number; node_id: string; body: string; user: { login: string }; created_at: string }>;
	user_content_edits: number;
	/** The issue's author: the scrub PAT's own issues carry "scrub-bot" (the adoption's
	 * author check reads it); seeded issues default to a foreign author. */
	user?: { login: string };
}

/** The list rows must carry every key the description's `repository` schema requires
 * (round-13 item 5c): the org route's `minimal-repository` requirements are a subset, so
 * one shape serves both routes. The defaults are type-driven and empty; repoShape's own
 * fields override them with meaningful values. */
const REQUIRED_REPO_DEFAULTS: Record<string, unknown> = (() => {
	const spec = JSON.parse(readFileSync(join("node_modules", "@octokit", "openapi", "generated", "api.github.com.json"), "utf8")) as {
		components: {
			schemas: Record<
				string,
				{ required?: string[]; properties: Record<string, { type?: string; anyOf?: Array<{ type?: string; nullable?: boolean }> }> }
			>;
		};
	};
	const schema = spec.components.schemas["repository"];
	const out: Record<string, unknown> = {};
	for (const key of schema.required ?? []) {
		const prop = schema.properties[key] ?? {};
		const t = prop.anyOf?.map((a) => a.type).find(Boolean) ?? prop.type;
		out[key] = t === "number" || t === "integer" ? 0 : t === "boolean" ? false : t === "string" ? "" : null;
	}
	return out;
})();

export interface FakeRepo {
	id: number;
	/** The owner's GitHub type (round-13 item 6): the fake varies it per repo so a test
	 * can record a user-owned repo whose login differs from the token's. */
	ownerType?: "User" | "Organization";
	/** The repository's registered GraphQL node id (stable across reads). */
	node_id: string;
	name: string;
	owner: string;
	private: boolean;
	description: string | null;
	homepage: string | null;
	default_branch: string;
	created_at: string;
	has_discussions: boolean;
	has_issues: boolean;
	has_wiki: boolean;
	has_projects: boolean;
	issues: Map<number, FakeIssue>;
	issueId: number;
	commentId: number;
	labels: Array<{ name: string; color: string; default: boolean }>;
	milestones: Array<{ number: number; title: string; state: string; due_on: string | null; description: string | null }>;
	webhooks: Array<{ id: number; config: Record<string, unknown>; events: string[]; active: boolean }>;
	environments: Array<{
		name: string;
		protection_rules: Array<Record<string, unknown>>;
		deployment_branch_policy: { protected_branches: boolean; custom_branch_policies: boolean } | null;
		variables: Array<{ name: string; value: string }>;
		secrets: number;
		policies: Array<{ name: string; type: string }>;
	}>;
	variables: Array<{ name: string; value: string }>;
	collaborators: Array<{ login: string; role_name: string }>;
	teams: Array<{ slug: string; permission: string }>;
	customProperties: Array<{ property_name: string; value: string }>;
	actionsPerms: { enabled: boolean; allowed_actions?: string; sha_pinning_required?: boolean };
	artifacts: number;
	/** Dependabot security updates and vulnerability alerts (the quieting turns both
	 * off; the adoption's reads check them). */
	securityFixes: boolean;
	vulnerabilityAlerts: boolean;
	/** The repo's commit count (the adoption's emptiness check, round-4 H-B ruling). */
	commits: number;
	repoSecrets: number;
	dependabotSecrets: number;
	codespacesSecrets: number;
	deployKeys: number;
	releases: number;
	releaseAssets: number;
	packages: number;
	pullRequests: number;
	discussions: number;
	pages: boolean;
	wiki: boolean;
	projects: number;
	advisories: number;
	forks: number;
	stars: number;
	watchers: number;
}

/** The fake GitHub: listen() until close(). */
export class FakeGitHub {
	private server!: Server;
	readonly url: { api: string; mcp: string } = { api: "", mcp: "" };
	readonly repos = new Map<string, FakeRepo>();
	/** Round-12 item 3: when set, the org list's Nth page answers 500 — a later page
	 * failing must read as incomplete, never as absent. */
	failOrgListPage: number | undefined = undefined;
	/** Round-15 item 1: when set, the owner list's row at this index is REPLACED with a
	 * shifted-in repo on the ODD walks (1st, 3rd, …) — so two walks carry different id
	 * sets while their lengths agree. The broker's walks then read as unstable
	 * (complete=false), never as confirmed-absent. Round-16 item 3: the odd/even parity
	 * counts from when the knob was ARMED, not from the fake's global walk counter — a
	 * change in how many walks happen earlier cannot silently flip the direction. */
	private shiftRowOddValue: number | undefined = undefined;
	private shiftRowOddBase = 0;
	get shiftRowOnOddWalk(): number | undefined {
		return this.shiftRowOddValue;
	}
	set shiftRowOnOddWalk(v: number | undefined) {
		this.shiftRowOddValue = v;
		if (v !== undefined) this.shiftRowOddBase = this.orgListWalk;
	}
	/** The same, for the EVEN walks (2nd, 4th, …): the mirror direction. */
	private shiftRowEvenValue: number | undefined = undefined;
	private shiftRowEvenBase = 0;
	get shiftRowOnEvenWalk(): number | undefined {
		return this.shiftRowEvenValue;
	}
	set shiftRowOnEvenWalk(v: number | undefined) {
		this.shiftRowEvenValue = v;
		if (v !== undefined) this.shiftRowEvenBase = this.orgListWalk;
	}
	/** Round-15 item 1: how many WALKS a deleted repo stays in the owner lists after its
	 * DELETE (the listing's lag). A repo deleted with this set > 0 appears in the first
	 * walks' rows and disappears after, so a walk pair can disagree about it. */
	listLagWalks = 0;
	private orgListWalk = 0;
	private listGhosts: Array<{ repo: FakeRepo; walksLeft: number }> = [];
	readonly orgSecrets = {
		actions: [] as Array<{ name: string; repos: number[] }>,
		dependabot: [] as Array<{ name: string; repos: number[] }>,
		// An org variable carries `visibility` (all/private/selected — the docs' required
		// detail field; the repositories read answers 409 for a non-selected one).
		variables: [] as Array<{ name: string; repos: number[]; visibility: "all" | "private" | "selected" }>
	};
	/** The org Actions variables are keyed by name with their selected repos. */
	private nextRepoId = 100;
	private nextIssueId = 500;
	private nextNodeId = 9000;
	/** The node-id registry: node_id → what it is. */
	readonly nodes = new Map<string, { kind: "repository" | "issue"; repo: string; number?: number }>();
	/** The armed hold: requests matching it hang until released. */
	private hold: { method: string; path: RegExp; pending: Array<() => void> } | null = null;
	/** The repo file contents (the holding marker, the crash marker). */
	readonly contents = new Map<string, string>();

	/** Start listening on 127.0.0.1 (ephemeral ports). */
	async listen(): Promise<void> {
		await new Promise<void>((resolve) => {
			this.server = createServer((req, res) => void this.serve(req, res));
			this.server.listen(0, "127.0.0.1", () => {
				const addr = this.server.address();
				const port = typeof addr === "object" && addr ? addr.port : 0;
				this.url.api = `http://127.0.0.1:${port}`;
				this.url.mcp = `${this.url.api}/mcp`;
				resolve();
			});
		});
	}

	close(): Promise<void> {
		return new Promise((resolve) => this.server.close(() => resolve()));
	}

	/** Arm a hold: the next matching request hangs until release() is called. */
	armHold(method: string, path: RegExp): { release: () => void; held: () => boolean } {
		this.hold = { method, path, pending: [] };
		return {
			release: () => {
				for (const pending of this.hold?.pending ?? []) pending();
				this.hold = null;
			},
			// Whether a matching request is currently held (the test waits for it instead of
			// guessing a delay).
			held: () => (this.hold?.pending.length ?? 0) > 0
		};
	}

	// ---- The model builders ---------------------------------------------------------------

	/** Round-13 item 7: remove a repo from the fake so an owner list can be walked with
	 * it missing while another repo still shifts in. */
	removeRepo(fullName: string): void {
		this.repos.delete(fullName.toLowerCase());
	}

	repo(fullName: string, over: Partial<FakeRepo> = {}): FakeRepo {
		const [owner, name] = fullName.split("/");
		const repo: FakeRepo = {
			id: this.nextRepoId++,
			node_id: "",
			name,
			owner,
			private: true,
			description: null,
			homepage: null,
			default_branch: "main",
			created_at: "2026-01-01T00:00:00Z",
			has_discussions: false,
			has_issues: true,
			has_wiki: false,
			has_projects: false,
			issues: new Map(),
			issueId: this.nextIssueId,
			commentId: 7000,
			labels: [],
			milestones: [],
			webhooks: [],
			environments: [],
			variables: [],
			collaborators: [],
			teams: [],
			customProperties: [],
			// GitHub's defaults: Actions ON (round-4 H-B ruling — the create can't turn it
			// off, so the broker's own repo starts with it on and the quieting turns it off).
			actionsPerms: { enabled: true },
			artifacts: 0,
			securityFixes: false,
			vulnerabilityAlerts: false,
			commits: 0,
			repoSecrets: 0,
			dependabotSecrets: 0,
			codespacesSecrets: 0,
			deployKeys: 0,
			releases: 0,
			releaseAssets: 0,
			packages: 0,
			pullRequests: 0,
			discussions: 0,
			pages: false,
			wiki: false,
			projects: 0,
			advisories: 0,
			forks: 0,
			stars: 3,
			watchers: 2,
			...over
		};
		this.repos.set(fullName.toLowerCase(), repo);
		repo.node_id = this.nodeIdOf("repository", fullName);
		this.nodes.set(repo.node_id, { kind: "repository", repo: fullName });
		return repo;
	}

	issue(repoFullName: string, over: Partial<FakeIssue> & { number?: number } = {}): FakeIssue {
		const repo = this.repos.get(repoFullName.toLowerCase());
		if (!repo) throw new Error(`fake: no repo ${repoFullName}`);
		const number = over.number ?? Math.max(0, ...[...repo.issues.keys()]) + 1;
		const nodeId = this.nodeIdOf("issue", repoFullName, number);
		const issue: FakeIssue = {
			number,
			id: repo.issueId++,
			node_id: nodeId,
			title: `issue #${number}`,
			body: `body of #${number}`,
			state: "open",
			created_at: "2026-01-01T00:00:00Z",
			closed_at: null,
			labels: [],
			milestone: null,
			locked: false,
			active_lock_reason: null,
			pinned: false,
			user_content_edits: 0,
			comments: [],
			...over
		};
		repo.issues.set(number, issue);
		this.nodes.set(nodeId, { kind: "issue", repo: repoFullName, number });
		// A label on an issue exists as a repo label row too (the snapshot reads the rows).
		for (const l of issue.labels) {
			if (!repo.labels.some((row) => row.name === l.name))
				repo.labels.push({ name: l.name, color: "color" in l ? l.color : "ededed", default: false });
		}
		return issue;
	}

	/** The existing repo (never a replacement — `repo()` would wipe its state). */
	getRepo(fullName: string): FakeRepo | undefined {
		return this.repos.get(fullName.toLowerCase());
	}

	nodeIdOf(kind: "repository" | "issue", repo: string, number?: number): string {
		return `${kind === "repository" ? "R" : "I"}_${repo.replace(/[^a-z0-9]/gi, "_")}${number ?? ""}_${this.nextNodeId++}`;
	}

	// ---- The HTTP layer -------------------------------------------------------------------

	private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
		res.setHeader("x-oauth-scopes", "read:packages");
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk as Buffer);
		const bodyRaw = Buffer.concat(chunks).toString("utf8");
		const url = new URL(req.url ?? "/", this.url.api);
		const method = (req.method ?? "GET").toUpperCase();

		// The armed hold: hang this request until the test releases it.
		if (this.hold && this.hold.method === method && this.hold.path.test(url.pathname)) {
			await new Promise<void>((resolve) => this.hold?.pending.push(resolve));
		}

		try {
			if (url.pathname === "/api/graphql" || url.pathname === "/graphql") {
				return this.graphql(bodyRaw, res);
			}
			// The MCP endpoint: the upstream pool's Streamable-HTTP transport POSTs here.
			if (url.pathname === "/mcp") return this.mcp(bodyRaw, res);
			const out = this.route(method, url.pathname, bodyRaw, url.searchParams);
			if (out.status === 404) this.misses.push(`${method} ${url.pathname}`);
			if (process.env.GH_BROKER_FAKE_TRACE === "1") console.error(`fake: ${method} ${url.pathname} -> ${out.status ?? 200}`);
			this.responses.push(`${method} ${url.pathname} -> ${out.status ?? 200}`.slice(0, 120));
			if (this.responses.length > 400) this.responses.splice(0, this.responses.length - 400);
			res.writeHead(out.status ?? 200, { "content-type": "application/json" });
			res.end(out.status === 204 ? "" : JSON.stringify(out.body ?? {}));
		} catch (err) {
			if (process.env.GH_BROKER_FAKE_TRACE === "1") console.error(`fake: ${method} ${url.pathname} -> 500 ${(err as Error).message}`);
			res.writeHead(500, { "content-type": "application/json" });
			res.end(JSON.stringify({ message: (err as Error).message }));
		}
	}

	/** The MCP endpoint: the upstream pool's Streamable-HTTP server (a minimal one). */
	private mcp(bodyRaw: string, res: ServerResponse): void {
		// A GET is the Streamable-HTTP transport's SSE stream. The fake does not offer one:
		// 405 tells the client so (the spec's answer), and a 202-and-close would make the
		// client reconnect in a hot loop that starves the daemon's other fetches.
		if (!bodyRaw.trim()) {
			res.writeHead(405, { "content-type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method Not Allowed: SSE stream not offered" } }));
			return;
		}
		let msg: { id?: number | string; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } } = {};
		try {
			msg = JSON.parse(bodyRaw);
		} catch {
			/* an unparseable body gets the generic answer below */
		}
		if (msg.method === "initialize") {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					jsonrpc: "2.0",
					id: msg.id,
					result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fake-github", version: "0.0.0" } }
				})
			);
			return;
		}
		if (msg.method === "tools/list") {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					jsonrpc: "2.0",
					id: msg.id,
					result: { tools: [{ name: "fake_write", description: "a write the guard watches", inputSchema: { type: "object" } }] }
				})
			);
			return;
		}
		if (msg.method === "tools/call") {
			// The guard sees the arguments; the fake answers success (the guard's refusals
			// happen in the broker, before any upstream call).
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						content: [{ type: "text", text: JSON.stringify({ ok: true, tool: msg.params?.name, args: msg.params?.arguments ?? {} }) }]
					}
				})
			);
			return;
		}
		res.writeHead(202);
		res.end();
	}

	private graphql(bodyRaw: string, res: ServerResponse): void {
		let body: { query?: string; variables?: Record<string, unknown> } = {};
		try {
			body = JSON.parse(bodyRaw);
		} catch {
			/* an unparseable query gets the error answer below */
		}

		const out = this.graphqlOp(body.query ?? "", body.variables ?? {});
		res.writeHead(out.status ?? 200, { "content-type": "application/json" });
		res.end(JSON.stringify(out.body ?? {}));
	}

	// ---- The REST/GraphQL handlers ---------------------------------------------------------

	private route(method: string, pathname: string, bodyRaw: string, query: URLSearchParams): { status?: number; body?: unknown } {
		this.lastMiss = "";
		const body = bodyRaw ? (JSON.parse(bodyRaw) as Record<string, unknown>) : {};
		// Write requests record the WHOLE body (round-5 M4's L11 bullet): the nonce-scan
		// test asserts no body the broker sends carries the chain's secret nonce, and
		// markers sit at the end of long bodies — a digest would truncate them away.
		const bodyNote = bodyRaw && method !== "GET" ? ` ${JSON.stringify(body)}` : "";
		this.requests.push(`${method} ${pathname}${bodyNote}`);
		if (process.env.GH_BROKER_FAKE_TRACE === "1") console.error(`fake: ${method} ${pathname}`);
		if (this.requests.length > 4000) this.requests.splice(0, this.requests.length - 4000);
		const p = pathname.split("/").filter(Boolean);
		const seg = (i: number): string => decodeURIComponent(p[i] ?? "");
		const repoOf = (i: number): FakeRepo | undefined => this.repos.get(`${seg(i)}/${seg(i + 1)}`.toLowerCase());
		const notFound = { status: 404, body: { message: "Not Found" } };

		// ---- The credential's own identity ------------------------------------------------
		if (p[0] === "user" && p.length === 1 && method === "GET") return { body: { login: "scrub-bot" } };
		if (p[0] === "orgs" && p[2] === "memberships" && p.length === 4 && method === "GET")
			return { body: { role: "admin", state: "active", user: { login: seg(3) } } };
		if ((p[0] === "orgs" || p[0] === "users") && p[2] === "packages" && method === "GET" && (p.length === 3 || p.length === 5)) {
			const rows = [...this.repos.values()]
				.filter((r) => r.owner.toLowerCase() === seg(1).toLowerCase())
				.flatMap((r) =>
					Array.from({ length: r.packages }, (_, i) => ({
						id: r.id * 1000 + i,
						name: `${r.name}-${i}`,
						package_type: "container",
						visibility: "private",
						repository: { id: r.id }
					}))
				);
			if (p.length === 5) {
				const one = rows.find((row) => row.package_type === seg(3) && row.name === seg(4));
				return one ? { body: one } : notFound;
			}
			const page = Number(query.get("page") ?? "1");
			return { body: rows.filter((row) => row.package_type === query.get("package_type")).slice((page - 1) * 100, page * 100) };
		}
		// Pull request 2b.
		if (p[0] === "rate_limit" && method === "GET")
			return { body: { resources: { core: { limit: 5000, remaining: 5000, used: 0, reset: Math.floor(Date.now() / 1000) + 3600 } } } };

		// ---- The owner repo lists (round-DC): the delete confirmation's coverage proof ----
		// The org owner's list: GET /orgs/{org}/repos?type=all, paginated. The repos whose
		// owner is this org — private included (the fake's shape is private by default).
		if (p[0] === "orgs" && p[2] === "repos" && method === "GET") {
			// The broker must send type=all (round-12 item 3): the fake enforces it.
			if (query.get("type") !== "all") return { status: 422, body: { message: "type must be all" } };
			const org = seg(1).toLowerCase();
			const page = Math.max(1, Number(query.get("page") ?? "1") || 1);
			// The requested per_page honoured as-is (up to 100): the broker's walks must see
			// real pages, so a walk over a >100-row list crosses a page boundary.
			const perPage = Math.min(100, Math.max(1, Number(query.get("per_page") ?? "30") || 30));
			const walkStart = page === 1;
			if (walkStart) {
				this.orgListWalk++;
				// A lagging ghost's walk is consumed on the walk's first page.
				for (const ghost of this.listGhosts) if (ghost.walksLeft > 0) ghost.walksLeft--;
			}
			let rows = [...this.repos.values()].filter((r) => r.owner.toLowerCase() === org);
			// The lagging ghosts ride along until their walks run out.
			rows = rows.concat(this.listGhosts.filter((g) => g.walksLeft > 0).map((g) => g.repo));
			// The parity counts from the arm walk (round-16 item 3): the walks of the call
			// under test are 1st, 2nd, … relative to when their knob was set. Each knob has
			// its own base, so arming one cannot disturb the other's parity.
			const relOdd = this.orgListWalk - this.shiftRowOddBase;
			const relEven = this.orgListWalk - this.shiftRowEvenBase;
			const shiftRow =
				this.shiftRowOnOddWalk !== undefined && relOdd % 2 === 1
					? this.shiftRowOnOddWalk
					: this.shiftRowOnEvenWalk !== undefined && relEven % 2 === 0
						? this.shiftRowOnEvenWalk
						: undefined;
			if (shiftRow !== undefined && rows.length > shiftRow) {
				const shifted = [...rows];
				shifted[shiftRow] = { ...shifted[shiftRow]!, id: 99999 + shiftRow, name: `shifted-in-${shiftRow}` };
				rows = shifted;
				if (process.env.GH_BROKER_FAKE_TRACE === "1")
					console.error(`fake: orgList walk ${this.orgListWalk} shifted row ${shiftRow} (page ${page})`);
			}
			if (this.failOrgListPage !== undefined && page === this.failOrgListPage) return { status: 500, body: { message: "boom" } };
			return { body: rows.slice((page - 1) * perPage, page * perPage).map((r) => this.repoShape(r)) };
		}
		// The user owner's list: GET /user/repos?affiliation=owner, paginated. The repos
		// owned by the authenticated login itself.
		if (p[0] === "user" && p[1] === "repos" && method === "GET") {
			// The broker must send affiliation=owner (round-12 item 3): the fake enforces it.
			if (query.get("affiliation") !== "owner") return { status: 422, body: { message: "affiliation must be owner" } };
			const page = Math.max(1, Number(query.get("page") ?? "1") || 1);
			const perPage = Math.max(1, Number(query.get("per_page") ?? "30") || 30);
			const walkStart = page === 1;
			if (walkStart) {
				this.orgListWalk++;
				for (const ghost of this.listGhosts) if (ghost.walksLeft > 0) ghost.walksLeft--;
			}
			let rows = [...this.repos.values()].filter((r) => r.owner.toLowerCase() === "scrub-bot");
			rows = rows.concat(this.listGhosts.filter((g) => g.walksLeft > 0).map((g) => g.repo));
			return { body: rows.slice((page - 1) * perPage, page * perPage).map((r) => this.repoShape(r)) };
		}

		// ---- Repo-level ------------------------------------------------------------------
		if (p[0] === "repos") {
			const repo = repoOf(1);
			if (method === "DELETE" && p.length === 3) {
				if (!repo) return notFound;
				this.repos.delete(`${seg(1)}/${seg(2)}`.toLowerCase());
				// The listing's lag (round-15 item 1): the deleted repo stays in the owner
				// lists for the configured number of walks.
				if (this.listLagWalks > 0) this.listGhosts.push({ repo, walksLeft: this.listLagWalks });
				return { status: 204 };
			}
			if (!repo) return notFound;
			const rest = p.slice(3);
			const head = rest[0] ?? "";

			if (rest.length === 0) {
				if (method === "GET") return { body: this.repoShape(repo) };
				if (method === "PATCH") {
					for (const key of ["description", "homepage"] as const) if (body[key] !== undefined) repo[key] = body[key] as string | null;
					for (const key of ["has_issues", "has_wiki", "has_projects", "has_discussions"] as const)
						if (body[key] !== undefined) repo[key] = body[key] as boolean;
					if (typeof body.default_branch === "string" && body.default_branch) repo.default_branch = body.default_branch;
					return { body: this.repoShape(repo) };
				}
			}
			if (head === "issues") {
				if (rest.length === 1) {
					if (method === "GET") return { body: this.issueList(repo, params(method, pathname, bodyRaw)) };
					if (method === "POST") {
						const number = Math.max(0, ...[...repo.issues.keys()]) + 1;
						// A newly created issue's created_at is NOW (the adoption's
						// created-after-the-attempt check reads it).
						const issue = this.issue(`${repo.owner}/${repo.name}`, {
							number,
							title: String(body.title ?? `issue #${number}`),
							body: typeof body.body === "string" ? body.body : null,
							created_at: new Date().toISOString(),
							user: { login: "scrub-bot" },
							...(body.labels !== undefined
								? {
										labels: (body.labels as Array<string | { name: string }>).map((l) => (typeof l === "string" ? { name: l } : l))
									}
								: {})
						});
						return { body: this.issueShape(issue) };
					}
				}
				const number = Number(rest[1]);
				const issue = repo.issues.get(number);
				if (!issue) return notFound;
				if (rest.length === 2) {
					if (method === "GET") return { body: this.issueShape(issue) };
					if (method === "PATCH") {
						if (typeof body.state === "string") issue.state = body.state as "open" | "closed";
						if (body.labels !== undefined)
							issue.labels = (body.labels as Array<string | { name: string }>).map((l) => (typeof l === "string" ? { name: l } : l));
						if (body.milestone !== undefined)
							issue.milestone = body.milestone === null || body.milestone === "" ? null : { number: Number(body.milestone), title: "" };
						return { body: this.issueShape(issue) };
					}
				}
				if (rest[2] === "comments") {
					if (method === "GET") return { body: issue.comments.map((c) => this.commentShape(c)) };
					if (method === "POST") {
						const comment = {
							id: repo.commentId++,
							node_id: this.nodeIdOf("issue", `${repo.owner}/${repo.name}`, number, `${repo.commentId}`),
							body: String(body.body ?? ""),
							user: { login: "scrub-bot" },
							created_at: "2026-01-01T00:00:00Z"
						};
						issue.comments.push(comment);
						return { body: this.commentShape(comment) };
					}
				}
				if (rest[2] === "lock") {
					if (method === "PUT") {
						issue.locked = true;
						issue.active_lock_reason = typeof body.lock_reason === "string" ? body.lock_reason : null;
						return { status: 204 };
					}
					if (method === "DELETE") {
						issue.locked = false;
						issue.active_lock_reason = null;
						return { status: 204 };
					}
				}
			}
			if (head === "pulls" && rest.length === 1 && method === "GET") {
				// The pulls list (state=all is the default the seam asks for): the repo's
				// issues that carry the pull_request marker, numbered in the shared sequence.
				const state = String(params(method, pathname, bodyRaw).get("state") ?? "open");
				const pulls = [...repo.issues.values()].filter((i) => i.pull_request !== undefined && (state === "all" || i.state === state));
				return { body: pulls.map((i) => ({ number: i.number, state: i.state })) };
			}
			if (head === "issues" && rest[1] === "comments" && rest[2]) {
				const commentId = Number(rest[2]);
				for (const issue of repo.issues.values()) {
					const comment = issue.comments.find((c) => c.id === commentId);
					if (!comment) continue;
					if (method === "GET")
						return {
							body: {
								...this.commentShape(comment),
								issue_url: `https://api.example.com/repos/${repo.owner}/${repo.name}/issues/${issue.number}`
							}
						};
					if (method === "PATCH") {
						comment.body = String(body.body ?? comment.body);
						return { body: this.commentShape(comment) };
					}
				}
				return notFound;
			}
			if (head === "labels") {
				if (method === "GET" && rest.length === 1) return { body: repo.labels };
				if (method === "POST" && rest.length === 1) {
					const label = { name: String(body.name ?? ""), color: String(body.color ?? "ededed"), default: false };
					repo.labels.push(label);
					return { body: label };
				}
			}
			if (head === "milestones") {
				if (method === "GET" && rest.length === 1) return { body: repo.milestones };
				if (method === "POST" && rest.length === 1) {
					const milestone = {
						number: repo.milestones.length + 1,
						title: String(body.title ?? ""),
						state: "open",
						due_on: null,
						description: typeof body.description === "string" ? body.description : null
					};
					repo.milestones.push(milestone);
					return { body: milestone };
				}
			}
			if (head === "collaborators") {
				if (method === "GET" && rest.length === 1)
					return { body: repo.collaborators.map((c) => ({ login: c.login, role_name: c.role_name, permissions: ["read"] })) };
				if (method === "PUT" && rest.length === 2) {
					const login = seg(4);
					const existing = repo.collaborators.find((c) => c.login === login);
					const permission = String(body.permission ?? "pull");
					if (existing) existing.role_name = permission;
					else repo.collaborators.push({ login, role_name: permission });
					return { status: 201, body: { permissions: { [permission]: true } } };
				}
			}
			if (head === "teams") {
				if (method === "GET" && rest.length === 1) return { body: repo.teams.map((t) => ({ slug: t.slug, permission: t.permission })) };
				if (method === "PUT" && rest.length === 3) {
					const slug = seg(4);
					const team = repo.teams.find((t) => t.slug === slug);
					const permission = String(body.permission ?? "push");
					if (team) team.permission = permission;
					else repo.teams.push({ slug, permission });
					return { status: 204 };
				}
			}
			if (head === "properties") {
				if (method === "GET" && rest[1] === "values") return { body: repo.customProperties };
				if (method === "PATCH" && rest[1] === "values") {
					for (const item of body as unknown as Array<Record<string, unknown>>) {
						const name = String(item.property_name ?? "");
						const existing = repo.customProperties.find((c) => c.property_name === name);
						if (existing) existing.value = String(item.value ?? "");
						else repo.customProperties.push({ property_name: name, value: String(item.value ?? "") });
					}
					return { status: 204 };
				}
			}
			if (head === "automated-security-fixes") {
				if (method === "GET") return { body: { enabled: repo.securityFixes, paused: false } };
				if (method === "PUT") {
					repo.securityFixes = true;
					return { status: 204 };
				}
				if (method === "DELETE") {
					repo.securityFixes = false;
					return { status: 204 };
				}
			}
			if (head === "vulnerability-alerts") {
				// The docs' semantics: 204 when enabled, 404 when disabled (the seam reads the
				// STATUS, not a body — https://docs.github.com/en/rest/repos/repos#check-if-vulnerability-alerts-are-enabled-for-a-repository).
				if (method === "GET") return repo.vulnerabilityAlerts ? { status: 204 } : notFound;
				if (method === "PUT") {
					repo.vulnerabilityAlerts = true;
					return { status: 204 };
				}
				if (method === "DELETE") {
					repo.vulnerabilityAlerts = false;
					return { status: 204 };
				}
			}
			if (head === "commits" && method === "GET" && rest.length === 1) {
				// The COMMITS LIST (round-4 H-B ruling): GitHub answers it for an EMPTY repo
				// with 409 Conflict; with commits it lists them (the seam reads one page,
				// per_page 1). Deeper paths (a single ref) fall through to the git routes.
				const count = repo.commits ?? 0;
				if (count === 0) return { status: 409 };
				return {
					body: Array.from({ length: Math.min(count, 1) }, (_, i) => ({ sha: `c${i}`, commit: { message: "m" } }))
				};
			}
			if (head === "actions") {
				if (rest[1] === "artifacts" && method === "GET") return { body: { total_count: repo.artifacts, artifacts: [] } };
				if (rest[1] === "permissions") {
					if (method === "GET" && rest.length === 2)
						return { body: { enabled: repo.actionsPerms.enabled, allowed_actions: repo.actionsPerms.allowed_actions } };
					if (method === "PUT" && rest.length === 2) {
						repo.actionsPerms.enabled = body.enabled === true;
						if (body.allowed_actions !== undefined) repo.actionsPerms.allowed_actions = String(body.allowed_actions);
						if (body.sha_pinning_required !== undefined) repo.actionsPerms.sha_pinning_required = body.sha_pinning_required === true;
						return { status: 204 };
					}
					if (method === "GET" && rest[2] === "selected-actions")
						return {
							body: {
								github_owned_allowed: true,
								verified_allowed: true,
								patterns_allowed: ["cldmv/*"]
							}
						};
					if (method === "PUT" && rest[2] === "selected-actions") return { status: 204 };
				}
				if (rest[1] === "variables") {
					if (method === "GET" && rest.length === 2)
						return {
							body: { total_count: repo.variables.length, variables: repo.variables.map((v) => ({ name: v.name, value: v.value })) }
						};
					if (method === "POST" && rest.length === 2) {
						repo.variables.push({ name: String(body.name ?? ""), value: String(body.value ?? "") });
						return { status: 201 };
					}
					if (rest[2]) {
						const variable = repo.variables.find((v) => v.name === rest[2]);
						if (!variable) return notFound;
						if (method === "PATCH") {
							variable.value = String(body.value ?? variable.value);
							return { status: 204 };
						}
					}
				}
				if (rest[1] === "secrets" && method === "GET")
					return {
						body: {
							total_count: repo.repoSecrets,
							secrets: Array.from({ length: repo.repoSecrets }, (_, i) => ({ name: `REPO_SECRET_${i + 1}` }))
						}
					};
				if (rest[1] === "workflows" && rest[3] === "dispatches" && method === "POST") {
					// The run id rides ONLY on the docs' return_run_details body field; without
					// it the answer is a bare 204 and the run is unbound.
					const runId = this.dispatchedRuns.length + 1;
					this.dispatchedRuns.push({
						repo: `${repo.owner}/${repo.name}`,
						workflow: rest[2] ?? "",
						runId,
						inputs: (body.inputs ?? {}) as Record<string, unknown>
					});
					return body.return_run_details === true ? { status: 200, body: { workflow_run_id: runId } } : { status: 204 };
				}
				if (rest[1] === "runs" && rest[2] && method === "GET") {
					const run = this.dispatchedRuns.find((r) => String(r.runId) === rest[2]);
					if (!run) return notFound;
					return { body: { id: run.runId, status: "completed", conclusion: "success" } };
				}
			}
			if (head === "dependabot" && rest[1] === "secrets" && method === "GET")
				return {
					body: {
						total_count: repo.dependabotSecrets,
						secrets: Array.from({ length: repo.dependabotSecrets }, (_, i) => ({ name: `DEPENDABOT_SECRET_${i + 1}` }))
					}
				};
			if (head === "codespaces" && rest[1] === "secrets" && method === "GET")
				return {
					body: {
						total_count: repo.codespacesSecrets,
						secrets: Array.from({ length: repo.codespacesSecrets }, (_, i) => ({ name: `CODESPACES_SECRET_${i + 1}` }))
					}
				};
			if (head === "keys" && method === "GET")
				return { body: Array.from({ length: repo.deployKeys }, (_, i) => ({ id: i + 1, title: `deploy-key-${i + 1}` })) };
			if (head === "forks" && method === "GET") return { body: [] }; // no forks under test yet (the BR identity reads walk it)
			if (head === "releases" && method === "GET")
				return {
					body: Array.from({ length: repo.releases }, (_, i) => ({
						id: i + 1,
						immutable: false,
						assets: Array.from({ length: repo.releaseAssets }, (_, j) => ({ id: j + 1 }))
					}))
				};
			if (head === "security-advisories" && method === "GET")
				return { body: Array.from({ length: repo.advisories }, (_, i) => ({ id: i + 1, ghsa_id: `GHSA-test-${i + 1}` })) };
			if (head === "projects" && method === "GET") return { body: Array.from({ length: repo.projects }, (_, i) => ({ id: i + 1 })) };
			if (head === "hooks") {
				if (method === "GET" && rest.length === 1)
					return { body: repo.webhooks.map((h) => ({ id: h.id, config: h.config, events: h.events, active: h.active })) };
				if (method === "POST" && rest.length === 1) {
					const hook = {
						id: repo.webhooks.length + 1,
						config: (body.config ?? {}) as Record<string, unknown>,
						events: (body.events ?? []) as string[],
						active: body.active === true
					};
					repo.webhooks.push(hook);
					return { status: 201, body: hook };
				}
				if (rest[1] && method === "PATCH") {
					const hook = repo.webhooks.find((h) => h.id === Number(rest[1]));
					if (!hook) return notFound;
					if (body.active !== undefined) hook.active = body.active === true;
					return { body: hook };
				}
			}
			if (head === "environments") {
				if (method === "GET" && rest.length === 1)
					return { body: { total_count: repo.environments.length, environments: repo.environments.map((e) => ({ name: e.name })) } };
				const env = repo.environments.find((e) => e.name === rest[1]);
				if (!env) {
					if (method === "PUT" && rest.length === 2) {
						const created = {
							name: rest[1],
							protection_rules: [] as Array<Record<string, unknown>>,
							deployment_branch_policy: null,
							variables: [],
							secrets: 0,
							policies: []
						};
						repo.environments.push(created);
						return { body: { name: created.name, protection_rules: [], deployment_branch_policy: null } };
					}
					return notFound;
				}
				if (rest.length === 2) {
					if (method === "GET")
						return {
							body: { name: env.name, protection_rules: env.protection_rules, deployment_branch_policy: env.deployment_branch_policy }
						};
					if (method === "PUT") {
						if (typeof body.wait_timer === "number")
							env.protection_rules = env.protection_rules
								.filter((r) => r.type !== "wait_timer")
								.concat([{ id: 3515, node_id: "MDQ6R2F0ZTM1MTU=", type: "wait_timer", wait_timer: body.wait_timer }]);
						if (body.prevent_self_review !== undefined || body.reviewers !== undefined) {
							const reviewers = (body.reviewers as Array<{ type: string; id: number }> | undefined) ?? [];
							env.protection_rules = env.protection_rules
								.filter((r) => r.type !== "required_reviewers")
								.concat([
									{
										id: 3755,
										node_id: "MDQ6R2F0ZTM3NTU=",
										type: "required_reviewers",
										prevent_self_review: body.prevent_self_review === true,
										reviewers: reviewers.map((r) => ({ type: r.type, reviewer: { id: r.id } }))
									}
								]);
						}
						if (body.deployment_branch_policy !== undefined)
							env.deployment_branch_policy = body.deployment_branch_policy as {
								protected_branches: boolean;
								custom_branch_policies: boolean;
							};
						return {
							body: { name: env.name, protection_rules: env.protection_rules, deployment_branch_policy: env.deployment_branch_policy }
						};
					}
				}
				if (rest[2] === "variables") {
					if (method === "GET") return { body: { total_count: env.variables.length, variables: env.variables } };
					if (method === "POST") {
						env.variables.push({ name: String(body.name ?? ""), value: String(body.value ?? "") });
						return { status: 201 };
					}
				}
				if (rest[2] === "secrets" && method === "GET") return { body: { total_count: env.secrets, secrets: [] } };
				if (rest[2] === "deployment-branch-policies") {
					if (method === "GET")
						return {
							body: { total_count: env.policies.length, branch_policies: env.policies.map((p) => ({ name: p.name, type: p.type })) }
						};
					if (method === "POST") {
						env.policies.push({ name: String(body.name ?? ""), type: String(body.type ?? "branch") });
						return { status: 201, body: { name: String(body.name ?? ""), type: String(body.type ?? "branch") } };
					}
				}
			}
			if (head === "contents" && rest.length === 2) {
				const path = rest[1];
				if (method === "GET") {
					const content = this.contents.get(`${repo.owner}/${repo.name}/${path}`);
					if (!content) return { status: 404, body: { message: "No such path" } };
					return { body: { type: "file", name: path, path, content, encoding: "base64", sha: "marker-sha" } };
				}
				if (method === "PUT") {
					this.contents.set(`${repo.owner}/${repo.name}/${path}`, String(body.content ?? ""));
					return { body: { type: "file", path, sha: "marker-sha" } };
				}
				if (method === "DELETE") {
					this.contents.delete(`${repo.owner}/${repo.name}/${path}`);
					return { status: 204 };
				}
			}
			if (head === "contents" && rest[1] === "package.json" && method === "GET")
				return {
					body: {
						type: "file",
						name: "package.json",
						path: "package.json",
						content: Buffer.from(JSON.stringify({ name: "@example-org/example-repo", workspaces: ["packages/*"] })).toString("base64"),
						encoding: "base64",
						sha: "abc123"
					}
				};
			if (head === "commits" && method === "GET") return { body: { sha: "a".repeat(40) } };
			if (head === "branches" && rest[2] === "protection") return { status: 403, body: { message: "Must have admin rights" } };
			if (head === "git" && rest[1] === "ref") return { status: 404, body: { message: "No such ref" } };
			if (head === "hash-algorithm" && method === "GET") return { body: { hash_algorithm: "sha1" } };
			return notFound;
		}

		// ---- Org-level --------------------------------------------------------------------
		if (p[0] === "orgs") {
			const org = seg(1);
			// The org-secret/variable LIST routes (the snapshot's org walk reads them first).
			if (method === "GET" && p[2] === "actions" && p[3] === "secrets" && p.length === 4)
				return { body: { total_count: this.orgSecrets.actions.length, secrets: this.orgSecrets.actions.map((s) => ({ name: s.name })) } };
			if (method === "GET" && p[2] === "dependabot" && p[3] === "secrets" && p.length === 4)
				return {
					body: { total_count: this.orgSecrets.dependabot.length, secrets: this.orgSecrets.dependabot.map((s) => ({ name: s.name })) }
				};
			if (method === "GET" && p[2] === "actions" && p[3] === "variables" && p.length === 4)
				return {
					body: { total_count: this.orgSecrets.variables.length, variables: this.orgSecrets.variables.map((v) => ({ name: v.name })) }
				};
			if (method === "POST" && p[2] === "repos") {
				const fullName = `${org}/${String(body.name ?? "")}`;
				// A newly created repo's created_at is NOW (the adoption's "created after the
				// attempt" check reads it).
				const repo = this.repo(fullName, {
					description: typeof body.description === "string" ? body.description : null,
					created_at: new Date().toISOString()
				});
				return { status: 201, body: { id: repo.id, full_name: fullName, private: true, created_at: repo.created_at } };
			}
			if (method === "GET" && p[2] === "issue-types") return { body: [] };
			if (p[2] === "actions" && p[3] === "permissions" && method === "GET")
				return { body: { enabled_repositories: [], allowed_actions: "selected" } };
			// The actions-ORG-SECRET detail (the org-variable detail is served below — the
			// real routes both ride under actions/, so this guard must not swallow it).
			if (p[3] === "secrets" && p[2] === "actions" && p[4] && p.length === 5 && method === "GET") {
				const fam = this.orgSecrets.actions.find((s) => s.name === p[4]);
				if (!fam) return notFound;
				return { body: { visibility: "selected", selected_repositories: { repositories: fam.repos.map((id) => ({ id })) } } };
			}
			if (p[3] === "secrets" && p[2] === "dependabot" && p[4] && p.length === 5 && method === "GET") {
				const fam = this.orgSecrets.dependabot.find((s) => s.name === p[4]);
				if (!fam) return notFound;
				return { body: { visibility: "selected", selected_repositories: { repositories: fam.repos.map((id) => ({ id })) } } };
			}
			if (p[2] === "actions" && p[3] === "variables" && p[4] && p.length === 5 && method === "GET") {
				const variable = this.orgSecrets.variables.find((v) => v.name === p[4]);
				if (!variable) return notFound;
				return {
					body: {
						name: variable.name,
						value: "org-value",
						visibility: variable.visibility,
						created_at: "2026-01-01T00:00:00Z",
						updated_at: "2026-01-01T00:00:00Z",
						selected_repositories_url: `${this.url.api}/orgs/${org}/actions/variables/${variable.name}/repositories`
					}
				};
			}
			if (p[2] === "actions" && p[3] === "variables" && p[4] && p[5] === "repositories" && method === "GET") {
				// The docs' behavior: the repositories read answers 409 when the variable's
				// visibility is not "selected".
				const variable = this.orgSecrets.variables.find((v) => v.name === p[4]);
				if (!variable) return notFound;
				if (variable.visibility !== "selected")
					return { status: 409, body: { message: "Cannot list repositories for a non-selected variable" } };
				return { body: { total_count: variable.repos.length, repositories: variable.repos.map((id) => ({ id })) } };
			}
			if (p[2] === "actions" && p[3] === "secrets" && p[4] && p[5] === "repositories" && method === "GET") {
				const fam = this.orgSecrets.actions.find((s) => s.name === p[4]);
				return { body: { total_count: fam?.repos.length ?? 0, repositories: (fam?.repos ?? []).map((id) => ({ id })) } };
			}
			if (p[2] === "dependabot" && p[3] === "secrets" && p[4] && p[5] === "repositories" && method === "GET") {
				const fam = this.orgSecrets.dependabot.find((s) => s.name === p[4]);
				return { body: { total_count: fam?.repos.length ?? 0, repositories: (fam?.repos ?? []).map((id) => ({ id })) } };
			}
			if (p[5] === "repositories" && p[6] && method === "PUT") {
				// The per-item grant: PUT /orgs/{org}/{kind}/{name}/repositories/{id} — for
				// org variables the kind rides under actions/ too (the docs' org-variable
				// route), so the name is always p[4] and the id p[6].
				const fam =
					p[2] === "dependabot" ? this.orgSecrets.dependabot : p[3] === "variables" ? this.orgSecrets.variables : this.orgSecrets.actions;
				const family = fam.find((s) => s.name === p[4]);
				if (!family) return notFound;
				const id = Number(p[6]);
				if (!family.repos.includes(id)) family.repos.push(id);
				return { status: 204 };
			}
			if (p[2] === "teams" && p[3] && p[4] === "repos" && method === "PUT") {
				const repo = this.repos.get(`${p[5]}/${p[6]}`.toLowerCase());
				if (!repo) return notFound;
				const team = repo.teams.find((t) => t.slug === p[3]);
				const permission = String(body.permission ?? "push");
				if (team) team.permission = permission;
				else repo.teams.push({ slug: p[3], permission });
				return { status: 204 };
			}
			return notFound;
		}

		this.lastMiss = `${method} ${pathname}`;
		return notFound;
	}

	/** The GET /issues params the fake honours (only what the seams send). */
	/** The last unmatched route, for the tests' failure messages. */
	lastMiss = "";
	/** Every 404 the fake answered (the tests dump it on a failure). */
	misses: string[] = [];
	/** Every request's method and path, capped — the teardown dump shows where a caller
	 * stopped making progress. */
	requests: string[] = [];
	/** The responses the fake actually sent (method path -> status), capped the same way. */
	responses: string[] = [];
	private issueList(repo: FakeRepo, raw: string): unknown[] {
		void raw;
		const items = [...repo.issues.values()].sort((a, b) => a.number - b.number);
		return items.map((i) => ({
			number: i.number,
			id: i.id,
			node_id: i.node_id,
			title: i.title,
			state: i.state,
			locked: i.locked,
			active_lock_reason: i.active_lock_reason,
			...(i.pull_request !== undefined ? { pull_request: i.pull_request } : {}),
			created_at: i.created_at
		}));
	}

	private issueShape(i: FakeIssue): Record<string, unknown> {
		return {
			id: i.id,
			node_id: i.node_id,
			number: i.number,
			title: i.title,
			body: i.body,
			state: i.state,
			created_at: i.created_at,
			closed_at: i.closed_at,
			labels: i.labels,
			comments: i.comments.length,
			milestone: i.milestone,
			locked: i.locked,
			active_lock_reason: i.active_lock_reason,
			user: { login: i.user?.login ?? "someone" },
			...(i.pull_request !== undefined ? { pull_request: i.pull_request } : {})
		};
	}

	private commentShape(c: {
		id: number;
		node_id: string;
		body: string;
		user: { login: string };
		created_at: string;
	}): Record<string, unknown> {
		return { id: c.id, node_id: c.node_id, body: c.body, user: c.user, created_at: c.created_at };
	}

	private repoShape(repo: FakeRepo): Record<string, unknown> {
		return {
			...REQUIRED_REPO_DEFAULTS,
			id: repo.id,
			name: repo.name,
			full_name: `${repo.owner}/${repo.name}`,
			private: repo.private,
			description: repo.description,
			homepage: repo.homepage,
			default_branch: repo.default_branch,
			created_at: repo.created_at,
			has_issues: repo.has_issues,
			has_wiki: repo.has_wiki,
			has_projects: repo.has_projects,
			has_discussions: repo.has_discussions,
			is_template: false,
			web_commit_signoff_required: false,
			forks_count: repo.forks,
			stargazers_count: repo.stars,
			subscribers_count: repo.watchers,
			owner: { login: repo.owner, type: repo.ownerType ?? "Organization" },
			visibility: repo.private ? "private" : "public",
			security_and_analysis: { secret_scanning: { status: "enabled" } },
			...(repo.packages > 0 ? { packages: repo.packages } : {})
		};
	}

	// ---- The GraphQL dispatcher ---------------------------------------------------------

	/** The workflow dispatches the fake recorded (the finish gate's onboarding check). */
	readonly dispatchedRuns: Array<{ repo: string; workflow: string; runId: number; inputs: Record<string, unknown> }> = [];

	private graphqlOp(query: string, variables: Record<string, unknown>): { status?: number; body?: unknown } {
		// The document's formatting is irrelevant (GitHub's API is formatting-agnostic):
		// the destruction document is written pretty (indented, spaced), so the op must
		// read past the spaces too.
		const op = /(?:query|mutation)\s*(?:\([^)]*\))?\s*\{\s*(\w+)/.exec(query)?.[1] ?? "";
		if (op === "transferIssue") {
			const issueNodeId = String(variables.issueId ?? "");
			const targetRepoNodeId = String(variables.repositoryId ?? "");
			const target = this.nodes.get(targetRepoNodeId);
			const issueNode = this.nodes.get(issueNodeId);
			if (!target || target.kind !== "repository" || !issueNode)
				return { body: { errors: [{ type: "NOT_FOUND", message: "no such node" }] } };
			const issue = this.repos.get(issueNode.repo.toLowerCase())?.issues.get(issueNode.number ?? 0);
			if (!issue) return { body: { errors: [{ type: "NOT_FOUND", message: "no such issue" }] } };
			// The transfer: the issue leaves its repo and lands in the target's list at the
			// target's next number (a transfer does not preserve the number).
			const from = issueNode.repo;
			this.lastFromRepoId = this.repos.get(from.toLowerCase())?.id;
			this.repos.get(from.toLowerCase())?.issues.delete(issue.number);
			this.nodes.delete(issue.node_id);
			const newRepo = this.repos.get(target.repo.toLowerCase())!;
			issue.number = Math.max(0, ...[...newRepo.issues.keys()]) + 1;
			issue.node_id = this.nodeIdOf("issue", target.repo, issue.number);
			newRepo.issues.set(issue.number, issue);
			this.nodes.set(issue.node_id, { kind: "issue", repo: target.repo, number: issue.number });
			return { body: { data: { transferIssue: { issue: { id: issue.node_id, number: issue.number } } } } };
		}
		if (op === "deleteIssue") {
			const issueNodeId = String(variables.issueId ?? "");
			const node = this.nodes.get(issueNodeId);
			if (!node || node.kind !== "issue") return { body: { errors: [{ type: "NOT_FOUND", message: "no such issue" }] } };
			this.repos.get(node.repo.toLowerCase())?.issues.delete(node.number ?? 0);
			this.nodes.delete(issueNodeId);
			return { body: { data: { deleteIssue: { clientMutationId: "m" } } } };
		}
		if (op === "pinIssue" || op === "unpinIssue") {
			const issueNodeId = String(variables.issueId ?? "");
			const node = this.nodes.get(issueNodeId);
			const issue = node && node.kind === "issue" ? this.repos.get(node.repo.toLowerCase())?.issues.get(node.number ?? 0) : undefined;
			if (!issue) return { body: { errors: [{ type: "NOT_FOUND", message: "no such issue" }] } };
			issue.pinned = op === "pinIssue";
			return { body: { data: { [op]: { issue: { id: issue.node_id } } } } };
		}
		if (op === "node") {
			const node = this.nodes.get(String(variables.id ?? ""));
			if (!node) return { body: { data: { node: null } } };
			if (node.kind === "repository") {
				const repo = this.repos.get(node.repo.toLowerCase())!;
				return { body: { data: { node: { __typename: "Repository", owner: { login: repo.owner }, name: repo.name } } } };
			}
			const issue = this.repos.get(node.repo.toLowerCase())?.issues.get(node.number ?? 0);
			if (!issue) return { body: { data: { node: null } } };
			return {
				body: {
					data: {
						node: {
							__typename: "Issue",
							id: issue.node_id,
							number: issue.number,
							labels: { totalCount: issue.labels.length, nodes: issue.labels.map((l) => ({ name: l.name })) },
							milestone: null,
							repository: { databaseId: this.repos.get(node.repo.toLowerCase())!.id }
						}
					}
				}
			};
		}
		if (op === "repository") {
			const repo = this.repos.get(`${String(variables.owner ?? "")}/${String(variables.repo ?? "")}`.toLowerCase());
			if (!repo) return { body: { errors: [{ type: "NOT_FOUND", message: "no such repository" }] } };
			// The shape follows what the document asks for; the fake answers a superset of
			// the fields the seams read (extra fields are ignored by the checked reads).
			const issues = [...repo.issues.values()].sort((a, b) => a.number - b.number);
			// The ISSUE-NODE read (the node id + the repo's databaseId) is the more specific
			// document — check it BEFORE the metadata read (both carry variables.number).
			if (query.includes("databaseId issue(number")) {
				const issue = repo.issues.get(Number(variables.number));
				return {
					body: {
						data: {
							repository: {
								databaseId: repo.id,
								...(issue ? { issue: { id: issue.node_id, createdAt: issue.created_at } } : {})
							}
						}
					}
				};
			}
			if (variables.number !== undefined) {
				const issue = repo.issues.get(Number(variables.number));
				return {
					body: {
						data: {
							repository: {
								id: repo.node_id,
								...(issue
									? {
											issue: {
												id: issue.node_id,
												createdAt: issue.created_at,
												comments: { totalCount: issue.comments.length },
												userContentEdits: { totalCount: issue.user_content_edits }
											}
										}
									: {})
							}
						}
					}
				};
			}
			if (variables.cursor !== undefined || query.includes("issues(first:100")) {
				const after = variables.cursor === undefined ? 0 : issues.findIndex((i) => i.node_id === String(variables.cursor)) + 1;
				const page = issues.slice(after, after + 100);
				return {
					body: {
						data: {
							repository: {
								hasIssuesEnabled: repo.has_issues,
								issues: {
									totalCount: issues.filter((i) => i.pull_request === undefined).length,
									pageInfo: { hasNextPage: after + 100 < issues.length, endCursor: page.at(-1)?.node_id ?? null },
									nodes: page.map((i) => ({
										id: i.node_id,
										number: i.number,
										createdAt: i.created_at,
										timelineItems: { nodes: i.comments.length > 0 ? [{ fromRepository: { databaseId: this.transferredFrom(i) } }] : [] }
									}))
								}
							}
						}
					}
				};
			}
			if (query.includes("pinnedIssues")) {
				const pinned = issues.filter((i) => i.pinned);
				return { body: { data: { repository: { pinnedIssues: { nodes: pinned.map((i) => ({ issue: { number: i.number } })) } } } } };
			}
			if (query.includes("pullRequests")) {
				return {
					body: {
						data: {
							repository: {
								pullRequests: { totalCount: repo.pullRequests },
								discussions: { totalCount: repo.discussions },
								packages: { totalCount: repo.packages }
							}
						}
					}
				};
			}
			if (query.includes("discussions(first:1 ")) {
				return { body: { data: { repository: { discussions: { nodes: [] } } } } };
			}
			return { body: { data: { repository: { id: repo.node_id } } } };
		}
		return { body: { errors: [{ message: `fake-github: no GraphQL handler for ${op}` }] } };
	}

	/** Which repo an issue was transferred FROM (the fake records it on transfer). */
	private transferredFrom(issue: FakeIssue): number | undefined {
		void issue;
		return this.lastFromRepoId;
	}

	private lastFromRepoId: number | undefined = undefined;
}

/** Shaped params the fake reads (only what the seams send). */
function params(method: string, pathname: string, bodyRaw: string): URLSearchParams {
	void method;
	void pathname;
	void bodyRaw;
	return new URLSearchParams();
}
