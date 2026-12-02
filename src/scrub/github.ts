/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/github.ts
 *	@Date: 2026-12-01T00:00:00-08:00 (1796112000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-02T00:00:00-08:00 (1796208000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The scrub service's GitHub reads and writes (design #291 §3b/§4/§4a/§5/§6): the seam the
 * dispatcher works through, and the daemon's implementation over the scrub credential. The
 * seam exists so the service's tests mock the calls outright — the underlying calls are
 * the pure verbs in src/core/verbs/scrub/ (one file per call), built here over an Octokit
 * client made per call from the scrub credential, every request bounded by the timeout.
 */

import type { Octokit } from "@octokit/core";
import type { RepoIdentity } from "../core/verbs/scrub/repo-id.ts";
import { repoIdentity, splitFullName } from "../core/verbs/scrub/repo-id.ts";
import { readDestructionSet } from "../core/verbs/scrub/destruction.ts";
import { readSnapshot, type SnapshotRead } from "../core/verbs/scrub/snapshot.ts";
import { holdingIssueCount, readHoldingMarker, writeHoldingMarker, type HoldingMarker } from "../core/verbs/scrub/holding-lock.ts";
import { maxIssueNumber } from "../core/verbs/scrub/max-number.ts";
import type { DestructionSet } from "./types.ts";

/**
 * The error a GraphQL helper throws when the mutation/query has no usable data: the parsed
 * errors ride along, so the refund check can match on the structured shape (design #291 §3,
 * Q6 — a refund only when every error is RATE_LIMITED, NOT_FOUND or UNPROCESSABLE and the
 * mutation has no data).
 */
export class GraphqlNoDataError extends Error {
	readonly graphqlErrors: Array<Record<string, unknown>>;
	constructor(message: string, graphqlErrors: Array<Record<string, unknown>>) {
		super(message);
		this.name = "GraphqlNoDataError";
		this.graphqlErrors = graphqlErrors;
	}
}

/** The GitHub calls the scrub service needs, by full name (owner/repo) or on the holding repo. */
export interface ScrubGithub {
	/** The repo's identity, or undefined when there is no such repo (404). Throws on any other failure. */
	identity(fullName: string): Promise<RepoIdentity | undefined>;
	/** The highest issue/PR number (0 when none). Throws on a failed request. */
	maxIssueNumber(fullName: string): Promise<number>;
	/** The destruction set (unread fields stay null). `repoId` selects the org secrets whose
	 * selected-repos list held the repo. Throws on a failed request. */
	destructionSet(fullName: string, repoId: number): Promise<DestructionSet>;
	/** The whole snapshot (§4b): every kind, the per-issue lock/pin state and the org
	 * secret-access lists. Throws on any failed or incomplete read. */
	readSnapshot(fullName: string, repoId: number): Promise<SnapshotRead>;
	/** The open, non-PR issue count and the lowest open issue's number (a transfer-out picks
	 * it). Throws on a failed or over-cap read. */
	openIssues(fullName: string): Promise<{ count: number; lowest: number | undefined }>;
	/** An issue's node id and its repository's numeric id (design #291 §4b: the broker GETs
	 * the node and requires its repository id = the old id). */
	issueNode(fullName: string, issueNumber: number): Promise<{ nodeId: string; repoId: number }>;
	/** Transfer an issue to the holding repo (transfer-out always goes to holding); the
	 * response carries the issue's node id and its number there. Throws on a failed request. */
	transferIssueToHolding(fullName: string, issueNumber: number): Promise<{ nodeId: string; number: number }>;
	/** Transfer an issue BY NODE id to `toFullName` (abort's transfer back to the chain's
	 * OLD repo; the holding number is not recorded, so the GraphQL mutation is the only
	 * path). The response carries the issue's number in the destination. */
	transferNode(nodeId: string, toFullName: string): Promise<{ number: number }>;
	/** A repo's node id (abort needs the holding repo's). */
	repoNodeId(fullName: string): Promise<string>;
	/** The holding repo's labels and milestones, and create-if-absent for the snapshot's. */
	holdingLabels(): Promise<unknown[]>;
	holdingMilestones(): Promise<unknown[]>;
	createHoldingLabel(label: { name: string; color?: string; description?: string }): Promise<void>;
	createHoldingMilestone(milestone: { title: string; state?: string; due_on?: string; description?: string }): Promise<void>;
	/** The open, non-PR issue count on the holding repo. Throws on a failed request. */
	holdingIssues(): Promise<number>;
	holdingMarker(): Promise<{ sha: string; content: HoldingMarker } | undefined>;
	writeHoldingMarker(content: HoldingMarker, sha?: string): Promise<void>;
	deleteHoldingMarker(sha: string): Promise<void>;
	/** DELETE the repo (design #291 §5). Throws on a failed request. */
	repoDelete(fullName: string): Promise<void>;
	/** The npm-provenance check (design #291 §6): the repo's root package.json package
	 * against the registry — whether any visible version is provenance-attested, and the
	 * package names the ack list must cover. Workspace members are taken as declared. */
	npmProvenance(fullName: string): Promise<{ provenance: boolean; packages: string[] }>;
}

/** The daemon's implementation: every call gets a fresh Octokit over the scrub credential,
 * bounded by `timeoutMs` (a hung request must not wedge the store mutex other sessions'
 * ops queue behind) — the same bound the id seam carries. */
export function scrubGithub(octokit: () => Octokit, holdingRepo: string, opts: { timeoutMs?: number } = {}): ScrubGithub {
	const split = (fullName: string): { owner: string; repo: string } => {
		const parsed = splitFullName(fullName);
		if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
		return parsed;
	};
	const holding = split(holdingRepo);
	const signal = (): { signal: AbortSignal } | undefined => (opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : undefined);
	return {
		identity: (fullName) => {
			const parsed = split(fullName);
			return repoIdentity(octokit(), `${parsed.owner}/${parsed.repo}`, signal());
		},
		maxIssueNumber: (fullName) => {
			const { owner, repo } = split(fullName);
			return maxIssueNumber(octokit(), owner, repo, signal());
		},
		destructionSet: (fullName, repoId) => {
			const { owner, repo } = split(fullName);
			return readDestructionSet(octokit(), owner, repo, repoId, signal());
		},
		readSnapshot: (fullName, repoId) => {
			const { owner, repo } = split(fullName);
			return readSnapshot(octokit(), owner, repo, repoId, signal());
		},
		openIssues: (fullName) => {
			const { owner, repo } = split(fullName);
			return openIssuesOf(octokit(), owner, repo, signal());
		},
		issueNode: (fullName, issueNumber) => {
			const { owner, repo } = split(fullName);
			return issueNodeOf(octokit(), owner, repo, issueNumber, signal());
		},
		transferIssueToHolding: (fullName, issueNumber) => {
			const { owner, repo } = split(fullName);
			return transferIssueOf(octokit(), owner, repo, issueNumber, holding.repo, signal());
		},
		transferNode: (nodeId, toFullName) => {
			const to = split(toFullName);
			return transferNodeBack(octokit(), nodeId, to.owner, to.repo, signal());
		},
		repoNodeId: (fullName) => {
			const { owner, repo } = split(fullName);
			return repoNodeIdOf(octokit(), owner, repo, signal());
		},
		holdingLabels: () => collectList(octokit(), "GET /repos/{owner}/{repo}/labels", { owner: holding.owner, repo: holding.repo }, signal()),
		holdingMilestones: () =>
			collectList(octokit(), "GET /repos/{owner}/{repo}/milestones", { owner: holding.owner, repo: holding.repo, state: "all" }, signal()),
		createHoldingLabel: (label) =>
			octokit()
				.request("POST /repos/{owner}/{repo}/labels", { owner: holding.owner, repo: holding.repo, ...label, ...signal() })
				.then(() => undefined),
		createHoldingMilestone: (milestone) =>
			octokit()
				.request("POST /repos/{owner}/{repo}/milestones", {
					owner: holding.owner,
					repo: holding.repo,
					title: milestone.title,
					...(milestone.state ? { state: milestone.state as "open" | "closed" } : {}),
					...(milestone.due_on ? { due_on: milestone.due_on } : {}),
					...(milestone.description ? { description: milestone.description } : {}),
					...signal()
				})
				.then(() => undefined),
		holdingIssues: () => holdingIssueCount(octokit(), holding.owner, holding.repo, signal()),
		holdingMarker: () => readHoldingMarker(octokit(), holding.owner, holding.repo, signal()),
		writeHoldingMarker: (content, sha) => writeHoldingMarker(octokit(), holding.owner, holding.repo, content, sha, signal()),
		deleteHoldingMarker: (sha) => deleteHoldingMarkerOf(octokit(), holding.owner, holding.repo, sha, signal()),
		repoDelete: (fullName) => {
			const { owner, repo } = split(fullName);
			return octokit()
				.request("DELETE /repos/{owner}/{repo}", { owner, repo, ...signal() })
				.then(() => undefined);
		},
		npmProvenance: (fullName) => npmProvenanceOf(octokit(), fullName, signal())
	};
}

// ---- The seam's local implementations over the injected client. The pure ones live in
// src/core/verbs/scrub/; these are small enough to stay beside the seam.

async function collectList(
	octokit: Octokit,
	route: string,
	params: Record<string, unknown>,
	signal: { signal: AbortSignal } | undefined,
	pages = 10
): Promise<unknown[]> {
	const items: unknown[] = [];
	for (let page = 1; page <= pages; page++) {
		const res = await octokit.request(route, { ...params, per_page: 100, page, ...(signal ?? {}) });
		const data = res.data as unknown;
		const pageItems = Array.isArray(data)
			? data
			: ((data as { labels?: unknown[]; milestones?: unknown[] })?.labels ?? (data as { milestones?: unknown[] })?.milestones ?? []);
		items.push(...pageItems);
		if (pageItems.length < 100) return items;
	}
	throw new Error(`${route} has more than ${pages * 100} items`);
}

/** The open, non-PR issue count and the lowest open number, paginated to the cap. */
async function openIssuesOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ count: number; lowest: number | undefined }> {
	const items: Array<{ number: number }> = [];
	for (let page = 1; page <= 10; page++) {
		const res = await octokit.request("GET /repos/{owner}/{repo}/issues", {
			owner,
			repo,
			state: "open",
			per_page: 100,
			page,
			...(signal ?? {})
		});
		const data = Array.isArray(res.data) ? (res.data as Array<{ number?: unknown; pull_request?: unknown }>) : [];
		for (const item of data) if (typeof item.number === "number" && item.pull_request === undefined) items.push({ number: item.number });
		if (data.length < 100) break;
		if (page === 10 && data.length === 100) throw new Error("the repo has more than 1000 open issues");
	}
	return { count: items.length, lowest: items.length > 0 ? Math.min(...items.map((i) => i.number)) : undefined };
}

/** An issue's node id and its repository's numeric id, in one GraphQL query. */
async function issueNodeOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	issueNumber: number,
	signal: { signal: AbortSignal } | undefined
): Promise<{ nodeId: string; repoId: number }> {
	const res = (await octokit.request("POST /graphql", {
		query: `query($owner:String!$repo:String!$number:Int!){repository(owner:$owner name:$repo){id issue(number:$number){id repository{id}}}}`,
		variables: { owner, repo, number: issueNumber },
		...(signal ?? {})
	})) as { data?: unknown };
	const data = res.data as
		{ data?: { repository?: { id?: unknown; issue?: { id?: unknown; repository?: { id?: unknown } } } }; errors?: unknown } | undefined;
	const repository = data?.data?.repository;
	const nodeId = repository?.issue?.id;
	const repoId = repository?.issue?.repository?.id;
	if (data?.errors !== undefined || typeof nodeId !== "string" || typeof repoId !== "number")
		throw new GraphqlNoDataError(
			`the issue's node could not be read (${JSON.stringify(data?.errors ?? "no data")})`,
			(data?.errors as Array<Record<string, unknown>>) ?? []
		);
	return { nodeId, repoId };
}

/** The REST issue transfer; the response is the issue in the target repo. */
async function transferIssueOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	issueNumber: number,
	targetRepo: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ nodeId: string; number: number }> {
	const res = await octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/transfer", {
		owner,
		repo,
		issue_number: issueNumber,
		repository: targetRepo,
		...(signal ?? {})
	});
	const data = res.data as { node_id?: unknown; number?: unknown };
	if (typeof data.node_id !== "string" || typeof data.number !== "number")
		throw new Error("the transfer response carried no node id or number");
	return { nodeId: data.node_id, number: data.number };
}

/** The GraphQL transfer by node id (abort's transfer back); the holding repo's node id is
 * resolved here, where the holding repo's name lives. */
async function transferNodeBack(
	octokit: Octokit,
	nodeId: string,
	owner: string,
	repo: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ number: number }> {
	const targetRepoNodeId = await repoNodeIdOf(octokit, owner, repo, signal);
	const res = (await octokit.request("POST /graphql", {
		query: `mutation($issueId:ID!$repositoryId:ID!){transferIssue(input:{issueId:$issueId repositoryId:$repositoryId}){issue{number}}}`,
		variables: { issueId: nodeId, repositoryId: targetRepoNodeId },
		...(signal ?? {})
	})) as { data?: unknown };
	const data = res.data as { data?: { transferIssue?: { issue?: { number?: unknown } } }; errors?: unknown } | undefined;
	const number = data?.data?.transferIssue?.issue?.number;
	if (data?.errors !== undefined || typeof number !== "number")
		throw new Error(`the transfer back could not be read (${JSON.stringify(data?.errors ?? "no data")})`);
	return { number };
}

async function repoNodeIdOf(octokit: Octokit, owner: string, repo: string, signal: { signal: AbortSignal } | undefined): Promise<string> {
	const res = (await octokit.request("POST /graphql", {
		query: `query($owner:String!$repo:String!){repository(owner:$owner name:$repo){id}}`,
		variables: { owner, repo },
		...(signal ?? {})
	})) as {
		data?: unknown;
	};
	const data = res.data as { data?: { repository?: { id?: unknown } }; errors?: unknown } | undefined;
	const id = data?.data?.repository?.id;
	if (data?.errors !== undefined || typeof id !== "string")
		throw new Error(`the repo's node id could not be read (${JSON.stringify(data?.errors ?? "no data")})`);
	return id;
}

async function deleteHoldingMarkerOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	sha: string,
	signal: { signal: AbortSignal } | undefined
): Promise<void> {
	await octokit.request("DELETE /repos/{owner}/{repo}/contents/{path}", {
		owner,
		repo,
		path: "SCRUB-LOCK.json",
		message: "repo-scrub: release the holding lock",
		sha,
		...(signal ?? {})
	});
}

/** The npm-provenance check: the repo's root package.json against the registry. */
async function npmProvenanceOf(
	octokit: Octokit,
	fullName: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ provenance: boolean; packages: string[] }> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	const { owner, repo } = parsed;
	let manifest: { name?: unknown; workspaces?: unknown };
	try {
		const res = await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", {
			owner,
			repo,
			path: "package.json",
			...(signal ?? {})
		});
		const raw = (res.data as { content?: unknown; encoding?: unknown }).content;
		if (typeof raw !== "string") return { provenance: false, packages: [] };
		manifest = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as { name?: unknown; workspaces?: unknown };
	} catch (err) {
		if ((err as { status?: number }).status === 404) return { provenance: false, packages: [] }; // no package.json: nothing to ack
		throw err;
	}
	if (typeof manifest.name !== "string" || !manifest.name) return { provenance: false, packages: [] };
	// The registry is public; a plain fetch (the signal still bounds it).
	const packumentRes = await fetch(`https://registry.npmjs.org/${encodeURIComponent(manifest.name)}`, { signal: signal?.signal });
	if (packumentRes.status === 404) return { provenance: false, packages: [] }; // never published: nothing to ack
	if (!packumentRes.ok)
		throw new Error(`the npm registry returned ${packumentRes.status} for ${manifest.name} — the provenance gate cannot read it`);
	const packument = (await packumentRes.json()) as { versions?: Record<string, { dist?: { attestations?: { provenance?: unknown } } }> };
	const versions = packument.versions ?? {};
	const provenance = Object.values(versions).some((v) => v?.dist?.attestations?.provenance != null);
	// Workspace members are taken as declared: only the root package is checked.
	return { provenance, packages: provenance ? [manifest.name] : [] };
}
