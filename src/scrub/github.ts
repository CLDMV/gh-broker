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
	/** The repo's identity by NUMERIC ID (GET /repositories/{id} — the docs' "Get a
	 * repository using the repository ID"), or undefined when there is no repo with that id
	 * (404 — the id is gone, however the names have moved). The response's full_name is the
	 * repo's CURRENT name, renames included. Throws on any other failure. */
	identityById(id: number): Promise<RepoIdentity | undefined>;
	/** The highest issue/PR number (0 when none). Throws on a failed request. */
	maxIssueNumber(fullName: string): Promise<number>;
	/** The destruction set (unread fields stay null). `repoId` selects the org secrets whose
	 * selected-repos list held the repo. Throws on a failed request. */
	destructionSet(fullName: string, repoId: number): Promise<DestructionSet>;
	/** The whole snapshot (§4b): every kind, the per-issue lock/pin state and the org
	 * secret-access lists. Throws on any failed or incomplete read. */
	readSnapshot(fullName: string, repoId: number): Promise<SnapshotRead>;
	/** The issue count over EVERY issue (open and closed — a scrub that leaves closed
	 * issues behind would destroy them), PRs excluded, and the lowest issue's number (a
	 * transfer-out picks it). Throws on a failed or over-cap read. */
	allIssues(fullName: string): Promise<{ count: number; lowest: number | undefined }>;
	/** An issue's node id, its repository's numeric database id and its creation time (the
	 * adoption key). design #291 §4b: the broker reads the node and requires its repository
	 * id = the old id. */
	issueNode(fullName: string, issueNumber: number): Promise<{ nodeId: string; repoId: number; createdAt: string }>;
	/** Transfer an issue to the holding repo (transfer-out always goes to holding) by the
	 * issue's node id — the one the service already checked against the chain's old id —
	 * via the GraphQL `transferIssue` mutation (there is no REST issue transfer); the
	 * response carries the issue's node id and its number THERE. Throws on a failed
	 * request. */
	transferIssueToHolding(issueNodeId: string): Promise<{ nodeId: string; number: number }>;
	/** Where an issue node lives now: node(id) resolved, with the issue's number and its
	 * repository's numeric database id. Undefined when the node does not resolve (GraphQL
	 * errors or no data — the fallback search decides then). Network failures throw. */
	issueNodeById(nodeId: string): Promise<{ nodeId: string; number: number; repoDatabaseId: number } | undefined>;
	/** Transfer an issue BY NODE id back to the chain's old repo, resolved from the OLD
	 * REPO's id: GET /repositories/{oldRepoId} gives the id's current name (a rename
	 * follows, a squatter at the old name does not matter), its node id is resolved from
	 * that, and only then does the mutation run — the transfer can never land on a repo
	 * other than the one the id names. The response carries the issue's number in the
	 * destination and the destination's current full name. Throws on a failed request. */
	transferNode(nodeId: string, oldRepoId: number): Promise<{ number: number; fullName: string }>;
	/** The holding issue a transfer-out left behind, found by the fallback search: the
	 * issue on the holding repo whose timeline carries a TransferredEvent whose
	 * `fromRepository.databaseId` is `repoId` (the docs' TransferredEvent names only the
	 * source REPOSITORY — https://docs.github.com/en/graphql/reference/issues#transferredevent)
	 * and whose createdAt is the transferred issue's original creation time. The docs are
	 * silent on whether a transfer preserves created_at
	 * (https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository),
	 * so a no-match result is a halt-with-reason upstream, never a silent drop. Walks
	 * holding's issues to the END of the list; throws on ambiguity or at the page cap. */
	findTransferredIssue(repoId: number, createdAt: string): Promise<{ nodeId: string; number: number } | undefined>;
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
	/** A repo's facts for the create's adoption (GET /repos/{owner}/{repo} — the docs'
	 * "Get a repository"): the id, the canonical name, private and the creation time.
	 * Undefined when there is no repo (404); other failures throw. */
	repoFacts(fullName: string): Promise<{ id: number; fullName: string; private: boolean; createdAt: string | null } | undefined>;
	/** Disable Actions, Dependabot security updates and vulnerability alerts on the repo —
	 * idempotent, so the create's retry can re-apply the quieting (design #291 §4c). */
	quietRepo(fullName: string): Promise<void>;
	/** Create the repo under `fullName`'s owner with the chain's canonical name, EMPTY and
	 * quiet (design #291 §4c): private, issues on, discussions off, Actions disabled, and
	 * Dependabot security updates and vulnerability alerts off. Returns the created repo's
	 * identity. Throws on a failed request. */
	repoCreate(fullName: string, opts: { description: string | null; homepage: string | null }): Promise<RepoIdentity>;
	/** The labels and milestones a repo has, and create-if-absent for one — by name, so
	 * they serve the pre-walk restore on the recreated repo as well as holding. */
	labels(fullName: string): Promise<unknown[]>;
	milestones(fullName: string): Promise<unknown[]>;
	createLabel(fullName: string, label: { name: string; color?: string; description?: string }): Promise<void>;
	createMilestone(fullName: string, milestone: { title: string; state?: string; due_on?: string; description?: string }): Promise<void>;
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
		identityById: (id) => repoIdentityById(octokit(), id, signal()),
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
		allIssues: (fullName) => {
			const { owner, repo } = split(fullName);
			return allIssuesOf(octokit(), owner, repo, signal());
		},
		issueNode: (fullName, issueNumber) => {
			const { owner, repo } = split(fullName);
			return issueNodeOf(octokit(), owner, repo, issueNumber, signal());
		},
		transferIssueToHolding: (issueNodeId) => transferIssueOf(octokit(), issueNodeId, holding.owner, holding.repo, signal()),
		issueNodeById: (nodeId) => issueNodeByIdOf(octokit(), nodeId, signal()),
		transferNode: (nodeId, oldRepoId) => transferNodeBack(octokit(), nodeId, oldRepoId, signal()),
		findTransferredIssue: (repoId, createdAt) =>
			findTransferredIssueOf(octokit(), holding.owner, holding.repo, repoId, createdAt, signal()),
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
		npmProvenance: (fullName) => npmProvenanceOf(octokit(), fullName, signal()),
		repoFacts: (fullName) => repoFactsOf(octokit(), fullName, signal()),
		quietRepo: (fullName) => quietRepoOf(octokit(), fullName, signal()),
		repoCreate: (fullName, opts) => repoCreateOf(octokit(), fullName, opts, signal()),
		labels: (fullName) => {
			const { owner, repo } = split(fullName);
			return collectList(octokit(), "GET /repos/{owner}/{repo}/labels", { owner, repo }, signal());
		},
		milestones: (fullName) => {
			const { owner, repo } = split(fullName);
			return collectList(octokit(), "GET /repos/{owner}/{repo}/milestones", { owner, repo, state: "all" }, signal());
		},
		createLabel: (fullName, label) => {
			const { owner, repo } = split(fullName);
			return octokit()
				.request("POST /repos/{owner}/{repo}/labels", { owner, repo, ...label, ...signal() })
				.then(() => undefined);
		},
		createMilestone: (fullName, milestone) => {
			const { owner, repo } = split(fullName);
			return octokit()
				.request("POST /repos/{owner}/{repo}/milestones", {
					owner,
					repo,
					title: milestone.title,
					...(milestone.state ? { state: milestone.state as "open" | "closed" } : {}),
					...(milestone.due_on ? { due_on: milestone.due_on } : {}),
					...(milestone.description ? { description: milestone.description } : {}),
					...signal()
				})
				.then(() => undefined);
		}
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

/** The issue count over EVERY issue (open and closed — closed issues are destroyed just
 * as dead), PRs excluded. Paginates to the END of the list (large repos are in scope — a
 * cap here would make a big repo unscrubbable), so the read only ends on a short page. */
async function allIssuesOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ count: number; lowest: number | undefined }> {
	let count = 0;
	let lowest: number | undefined;
	for (let page = 1; ; page++) {
		const res = await octokit.request("GET /repos/{owner}/{repo}/issues", {
			owner,
			repo,
			state: "all",
			per_page: 100,
			page,
			...(signal ?? {})
		});
		const data = Array.isArray(res.data) ? (res.data as Array<{ number?: unknown; pull_request?: unknown }>) : [];
		for (const item of data) {
			if (typeof item.number !== "number" || item.pull_request !== undefined) continue;
			count++;
			lowest = lowest === undefined ? item.number : Math.min(lowest, item.number);
		}
		if (data.length < 100) return { count, lowest };
	}
}

/** An issue's node id, its repository's numeric database id, and its creation time — one
 * GraphQL query. The docs' Issue.id is the node id (a string); the numeric id is
 * Repository.databaseId (https://docs.github.com/en/graphql/reference/objects#issue). */
async function issueNodeOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	issueNumber: number,
	signal: { signal: AbortSignal } | undefined
): Promise<{ nodeId: string; repoId: number; createdAt: string }> {
	const res = (await octokit.request("POST /graphql", {
		query: `query($owner:String!$repo:String!$number:Int!){repository(owner:$owner name:$repo){databaseId issue(number:$number){id createdAt}}}`,
		variables: { owner, repo, number: issueNumber },
		...(signal ?? {})
	})) as { data?: unknown };
	const data = res.data as
		{ data?: { repository?: { databaseId?: unknown; issue?: { id?: unknown; createdAt?: unknown } } }; errors?: unknown } | undefined;
	const repository = data?.data?.repository;
	const nodeId = repository?.issue?.id;
	const repoId = repository?.databaseId;
	const createdAt = repository?.issue?.createdAt;
	if (data?.errors !== undefined || typeof nodeId !== "string" || typeof repoId !== "number" || typeof createdAt !== "string")
		throw new GraphqlNoDataError(
			`the issue's node could not be read (${JSON.stringify(data?.errors ?? "no data")})`,
			(data?.errors as Array<Record<string, unknown>>) ?? []
		);
	return { nodeId, repoId, createdAt };
}

/** The issue transfer: the GraphQL `transferIssue` mutation (there is no REST issue
 * transfer — https://docs.github.com/en/graphql/reference/mutations#transferissue). The
 * issue's node id is the one the service already checked (it is NOT re-read by number —
 * a re-read could pick up a different issue), the destination repo's node id is the
 * input's `repositoryId`, and the payload's `issue` is the transferred issue in its new
 * repository, with its node id and number there. */
async function transferIssueOf(
	octokit: Octokit,
	issueNodeId: string,
	targetOwner: string,
	targetRepo: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ nodeId: string; number: number }> {
	const targetRepoNodeId = await repoNodeIdOf(octokit, targetOwner, targetRepo, signal);
	const res = (await octokit.request("POST /graphql", {
		query: `mutation($issueId:ID!$repositoryId:ID!){transferIssue(input:{issueId:$issueId repositoryId:$repositoryId}){issue{id number}}}`,
		variables: { issueId: issueNodeId, repositoryId: targetRepoNodeId },
		...(signal ?? {})
	})) as { data?: unknown };
	const data = res.data as { data?: { transferIssue?: { issue?: { id?: unknown; number?: unknown } } }; errors?: unknown } | undefined;
	const nodeId = data?.data?.transferIssue?.issue?.id;
	const number = data?.data?.transferIssue?.issue?.number;
	if (data?.errors !== undefined || typeof nodeId !== "string" || typeof number !== "number")
		throw new GraphqlNoDataError(
			`the transfer could not be read (${JSON.stringify(data?.errors ?? "no data")})`,
			(data?.errors as Array<Record<string, unknown>>) ?? []
		);
	return { nodeId, number };
}

/** The abort transfer back, addressed by the OLD REPO's id: GET /repositories/{id} (the
 * docs' "Get a repository using the repository ID") resolves the id's CURRENT name — a
 * rename follows it, a squatter at the old name does not exist here — the destination's
 * node id is resolved from that name, and the mutation names it. A gone id throws 404
 * (refundable). */
async function transferNodeBack(
	octokit: Octokit,
	nodeId: string,
	oldRepoId: number,
	signal: { signal: AbortSignal } | undefined
): Promise<{ number: number; fullName: string }> {
	const dest = await repoIdentityById(octokit, oldRepoId, signal);
	if (!dest)
		throw Object.assign(new Error(`the chain's old repo (id ${oldRepoId}) is gone — the transfer back has nowhere to land`), {
			status: 404
		});
	const destParts = splitFullName(dest.fullName);
	if (!destParts) throw new Error(`"${dest.fullName}" is not an owner/repo name`);
	const targetRepoNodeId = await repoNodeIdOf(octokit, destParts.owner, destParts.repo, signal);
	const res = (await octokit.request("POST /graphql", {
		query: `mutation($issueId:ID!$repositoryId:ID!){transferIssue(input:{issueId:$issueId repositoryId:$repositoryId}){issue{number}}}`,
		variables: { issueId: nodeId, repositoryId: targetRepoNodeId },
		...(signal ?? {})
	})) as { data?: unknown };
	const data = res.data as { data?: { transferIssue?: { issue?: { number?: unknown } } }; errors?: unknown } | undefined;
	const number = data?.data?.transferIssue?.issue?.number;
	if (data?.errors !== undefined || typeof number !== "number")
		throw new GraphqlNoDataError(
			`the transfer back could not be read (${JSON.stringify(data?.errors ?? "no data")})`,
			(data?.errors as Array<Record<string, unknown>>) ?? []
		);
	return { number, fullName: dest.fullName };
}

/** GET a repo by its numeric id (GET /repositories/{id}), or undefined when there is none
 * (404). Any other failure propagates. */
async function repoIdentityById(
	octokit: Octokit,
	id: number,
	signal: { signal: AbortSignal } | undefined
): Promise<RepoIdentity | undefined> {
	try {
		const res = await octokit.request("GET /repositories/{repo_id}", { repo_id: id, ...(signal ?? {}) });
		const data = res.data as { id?: unknown; full_name?: unknown };
		if (typeof data.id !== "number" || typeof data.full_name !== "string") return undefined;
		return { id: data.id, fullName: data.full_name };
	} catch (err) {
		if ((err as { status?: number }).status === 404) return undefined;
		throw err;
	}
}

/** Where an issue node lives now: node(id) resolved
 * (https://docs.github.com/en/graphql/reference/objects#node), with the issue's number
 * and its repository's numeric database id. GraphQL errors or no data return undefined
 * (the caller falls back to the event search); a network failure throws. */
async function issueNodeByIdOf(
	octokit: Octokit,
	nodeId: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ nodeId: string; number: number; repoDatabaseId: number } | undefined> {
	const res = (await octokit.request("POST /graphql", {
		query: `query($id:ID!){node(id:$id){... on Issue{id number repository{databaseId}}}}`,
		variables: { id: nodeId },
		...(signal ?? {})
	})) as { data?: unknown };
	const data = res.data as
		{ data?: { node?: { id?: unknown; number?: unknown; repository?: { databaseId?: unknown } } }; errors?: unknown } | undefined;
	const node = data?.data?.node;
	if (data?.errors !== undefined || !node) return undefined;
	if (typeof node.id !== "string" || typeof node.number !== "number" || typeof node.repository?.databaseId !== "number") return undefined;
	return { nodeId: node.id, number: node.number, repoDatabaseId: node.repository.databaseId };
}

/**
 * The holding issue a transfer-out left behind (the adoption's fallback search). The
 * GraphQL TransferredEvent names the source as `fromRepository` (nullable; the docs'
 * TransferredEvent object — https://docs.github.com/en/graphql/reference/issues#transferredevent),
 * and the docs are silent on whether created_at survives the transfer
 * (https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository),
 * so a no-match is a halt upstream, never a silent drop. Walks holding's issues to the
 * END of the list, capped at ADOTION_PAGES full pages — hitting the cap throws (never a
 * "no match" while a page remains).
 */
const ADOPTION_PAGES = 20;
async function findTransferredIssueOf(
	octokit: Octokit,
	owner: string,
	repo: string,
	repoId: number,
	createdAt: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ nodeId: string; number: number } | undefined> {
	const query = `query($owner:String!$repo:String!$cursor:String){repository(owner:$owner name:$repo){issues(first:100 after:$cursor){pageInfo{hasNextPage endCursor} nodes{id number createdAt timelineItems(first:10 itemTypes:[TRANSFERRED_EVENT]){nodes{... on TransferredEvent{fromRepository{databaseId}}}}}}}}`;
	const matches: Array<{ nodeId: string; number: number }> = [];
	let cursor: string | undefined;
	for (let page = 0; page < ADOPTION_PAGES; page++) {
		const res = (await octokit.request("POST /graphql", { query, variables: { owner, repo, cursor }, ...(signal ?? {}) })) as {
			data?: unknown;
		};
		const data = res.data as
			| {
					data?: { repository?: { issues?: { pageInfo?: { hasNextPage?: unknown; endCursor?: unknown }; nodes?: unknown[] } } };
					errors?: unknown;
			  }
			| undefined;
		const conn = data?.data?.repository?.issues;
		if (data?.errors !== undefined || !conn)
			throw new GraphqlNoDataError(
				`holding's issues could not be read (${JSON.stringify(data?.errors ?? "no data")})`,
				(data?.errors as Array<Record<string, unknown>>) ?? []
			);
		for (const node of (conn.nodes ?? []) as Array<Record<string, unknown>>) {
			const id = node.id;
			const number = node.number;
			if (typeof id !== "string" || typeof number !== "number") continue;
			if (node.createdAt !== createdAt) continue;
			const events = ((node.timelineItems as { nodes?: unknown[] })?.nodes ?? []) as Array<Record<string, unknown>>;
			const fromRepo = events.some((e) => (e.fromRepository as { databaseId?: unknown })?.databaseId === repoId);
			if (fromRepo) matches.push({ nodeId: id, number });
		}
		if (conn.pageInfo?.hasNextPage !== true) {
			if (matches.length === 1) return matches[0]!;
			if (matches.length > 1)
				throw new Error(`more than one holding issue came from repo id ${repoId} at ${createdAt} — the adoption is ambiguous`);
			return undefined;
		}
		cursor = typeof conn.pageInfo?.endCursor === "string" ? conn.pageInfo.endCursor : undefined;
		if (cursor === undefined)
			throw new Error(`holding's issue list is longer than the walk could follow (no end cursor) — the adoption is incomplete`);
	}
	throw new Error(`holding has more than ${ADOPTION_PAGES * 100} issues — the adoption search hit its page cap`);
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

/** GET a repo's facts, or undefined when there is none (404). */
async function repoFactsOf(
	octokit: Octokit,
	fullName: string,
	signal: { signal: AbortSignal } | undefined
): Promise<{ id: number; fullName: string; private: boolean; createdAt: string | null } | undefined> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	try {
		const res = await octokit.request("GET /repos/{owner}/{repo}", { owner: parsed.owner, repo: parsed.repo, ...(signal ?? {}) });
		const data = res.data as { id?: unknown; full_name?: unknown; private?: unknown; created_at?: unknown };
		if (typeof data.id !== "number" || typeof data.full_name !== "string") return undefined;
		return {
			id: data.id,
			fullName: data.full_name,
			private: data.private === true,
			createdAt: typeof data.created_at === "string" ? data.created_at : null
		};
	} catch (err) {
		if ((err as { status?: number }).status === 404) return undefined;
		throw err;
	}
}

/** Disable Actions, Dependabot security updates and vulnerability alerts (idempotent). */
async function quietRepoOf(octokit: Octokit, fullName: string, signal: { signal: AbortSignal } | undefined): Promise<void> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	const { owner, repo } = parsed;
	await octokit.request("PUT /repos/{owner}/{repo}/actions/permissions", { owner, repo, enabled: false, ...(signal ?? {}) });
	await octokit.request("DELETE /repos/{owner}/{repo}/automated-security-fixes", { owner, repo, ...(signal ?? {}) });
	await octokit.request("DELETE /repos/{owner}/{repo}/vulnerability-alerts", { owner, repo, ...(signal ?? {}) });
}

/**
 * Create the chain's repo, EMPTY and quiet (design #291 §4c): POST /orgs/{org}/repos
 * (https://docs.github.com/en/rest/repos/repos#create-an-organization-repository) with
 * private, issues on, discussions off; then disable Actions
 * (PUT /repos/{owner}/{repo}/actions/permissions with `enabled: false`, the sole required
 * field — https://docs.github.com/en/rest/actions/permissions#set-github-actions-permissions-for-a-repository),
 * Dependabot security updates (DELETE /repos/{owner}/{repo}/automated-security-fixes) and
 * vulnerability alerts (DELETE /repos/{owner}/{repo}/vulnerability-alerts)
 * (https://docs.github.com/en/rest/repos/repos — each answers 204).
 */
async function repoCreateOf(
	octokit: Octokit,
	fullName: string,
	opts: { description: string | null; homepage: string | null },
	signal: { signal: AbortSignal } | undefined
): Promise<RepoIdentity> {
	const parsed = splitFullName(fullName);
	if (!parsed) throw new Error(`"${fullName}" is not an owner/repo name`);
	const { owner, repo } = parsed;
	const created = await octokit.request("POST /orgs/{org}/repos", {
		org: owner,
		name: repo,
		private: true,
		has_issues: true,
		has_discussions: false,
		...(opts.description ? { description: opts.description } : {}),
		...(opts.homepage ? { homepage: opts.homepage } : {}),
		...(signal ?? {})
	});
	const data = created.data as { id?: unknown; full_name?: unknown };
	if (typeof data.id !== "number" || typeof data.full_name !== "string")
		throw new Error(`the create response carried no id or full name for ${fullName}`);
	await octokit.request("PUT /repos/{owner}/{repo}/actions/permissions", { owner, repo, enabled: false, ...(signal ?? {}) });
	await octokit.request("DELETE /repos/{owner}/{repo}/automated-security-fixes", { owner, repo, ...(signal ?? {}) });
	await octokit.request("DELETE /repos/{owner}/{repo}/vulnerability-alerts", { owner, repo, ...(signal ?? {}) });
	return { id: data.id, fullName: data.full_name };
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
	// The registry URL form: an unscoped name goes in as-is, a scoped one as
	// `@scope%2fname` — the @ stays literal and the / is percent-encoded
	// (https://docs.npmjs.com/registry-package-format; encodeURIComponent would also
	// encode the @, which the registry answers 404).
	const encoded = manifest.name.includes("@") ? manifest.name.replace("/", "%2F") : encodeURIComponent(manifest.name);
	const packumentRes = await fetch(`https://registry.npmjs.org/${encoded}`, { signal: signal?.signal });
	if (packumentRes.status === 404) return { provenance: false, packages: [] }; // never published: nothing to ack
	if (!packumentRes.ok)
		throw new Error(`the npm registry returned ${packumentRes.status} for ${manifest.name} — the provenance gate cannot read it`);
	const packument = (await packumentRes.json()) as { versions?: Record<string, { dist?: { attestations?: { provenance?: unknown } } }> };
	const versions = packument.versions ?? {};
	const provenance = Object.values(versions).some((v) => v?.dist?.attestations?.provenance != null);
	// Workspace members are taken as declared: only the root package is checked.
	return { provenance, packages: provenance ? [manifest.name] : [] };
}
