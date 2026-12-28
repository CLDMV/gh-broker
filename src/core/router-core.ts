/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/router-core.ts
 *	@Date: 2026-11-14T00:00:00-08:00 (1794643200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-18T17:07:43-08:00 (1797642463)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The library-facing router core (design #175 §1's split row, §2a/§2f): the dispatch
 * layer the daemon's Router wrapper calls — the custom-verb switch, the augmented
 * forwards, and the interfaces they dispatch through. This module is library surface:
 * it must never import the daemon's host modules (secrets.ts, paths.ts, server.ts,
 * index.ts, the audit() sink, the concrete OtpGate/GhcrService classes). Credentials
 * come only through the injected TokenResolver; the wrapper (src/router.ts) owns the
 * allowlist, the OTP gate, the owner resolution and every audit row.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Octokit } from "@octokit/core";
import type { Caller, NpmConfig, OtpAudit, TokenResolver, ToolRule } from "./types.ts";

// The dispatch verbs are imported through the old src/verbs/* re-export shims, not their
// src/core/verbs/ homes, so the suite's module mocks keep intercepting: tests mock the old
// paths (tests/otp-router.test.vitest.mts mocks ../src/verbs/npm_scaffold.ts), and a mock
// only reaches importers of the mocked path. The shims re-export into src/core/ and add no
// host code — the boundary test resolves through them. Slice 6's test re-cut goes direct.

// DEFERRED: link_issue is App-token-only and not wired in — see dispatchCustomVerb's
// commented case (the App-authenticated client stays wrapper-side and would arrive via
// RouteDeps when this is wired).
// import { linkIssue, type LinkIssueInput } from "../verbs/link_issue.ts";
import {
	resolveReviewThread,
	replyReviewThread,
	type ResolveReviewThreadInput,
	type ReplyReviewThreadInput
} from "../verbs/review_thread.ts";
import { reportUnlabeled, type ReportUnlabeledInput } from "../verbs/report_unlabeled.ts";
import { reportDependents, type ReportDependentsInput } from "../verbs/report_dependents.ts";
import { reportCustomProperties, type ReportCustomPropertiesInput } from "./verbs/report_custom_properties.ts";
import { reportSecurityAlerts, type ReportSecurityAlertsInput } from "../verbs/report_security_alerts.ts";
import { reportReleasePrs, type ReportReleasePrsInput } from "../verbs/report_release_prs.ts";
import { reportReleaseChanges, type ReportReleaseChangesInput } from "../verbs/report_release_changes.ts";
import { reportAlertStatus, type ReportAlertStatusInput } from "../verbs/report_alert_status.ts";
import { issueLabels, type IssueLabelsInput } from "../verbs/issue_labels.ts";
import {
	reportCiStatus,
	ciStatusForHeadSha,
	ciStatusForHeads,
	type ReportCiStatusInput,
	type FailedJobLogsFetcher
} from "../verbs/report_ci_status.ts";
import { npmScaffold } from "../verbs/npm_scaffold.ts";
import { contentEditHistory, type ContentEditHistoryInput } from "../verbs/content_edit_history.ts";
import { minimizeComment, type MinimizeCommentInput } from "../verbs/minimize_comment.ts";
import { deleteBranch, type DeleteBranchInput } from "../verbs/delete_branch.ts";
import { dismissAlert, type DismissAlertInput } from "../verbs/dismiss_alert.ts";
import { NpmRegistry } from "../verbs/npm-registry.ts";
import { applyExact, checkExactArgs } from "./verbs/issue-read-exact.ts";
import { MANIFEST } from "./manifest.ts";
import { mergePullRequestWithRecovery, type MergeRecoveryOptions } from "./verbs/merge-recovery.ts";
// The recovery options ride the public seams below (RouteDeps.merge.recovery), so the
// type is part of this module's surface too.
export type { MergeRecoveryOptions };

/** What the router needs from the upstream (hosted-MCP) client pool. */
export interface Upstream {
	forward(tool: string, args: Record<string, unknown>, token: string, signal?: AbortSignal, timeoutMs?: number): Promise<CallToolResult>;
	/**
	 * Optional: the forward for a write-mode call (issue #326). A write may already have run
	 * on GitHub when the transport throws, so a pooled upstream implements this to resend it
	 * only when the request provably never ran. An upstream without it gets writes through
	 * `forward`, call shape unchanged. An upstream whose `forward` retries internally MUST
	 * implement this too: without it, a write it forwards is not protected from being resent.
	 */
	write?: { forward: Upstream["forward"] };
}

/**
 * The ghcr verbs the Router dispatches for ghcr_push / ghcr_push_status / ghcr_tags
 * (design #175 §2f). The daemon injects its GhcrService (host-only — it owns the
 * background job queue and config.ghcr's credentials, so it never moves into the library);
 * a host may inject any implementation. Whatever a verb returns is JSON-serialized into
 * the tool response by the Router, exactly as today.
 */
export interface GhcrVerbs {
	push(input: unknown): Promise<unknown>;
	status(input: unknown): unknown;
	tags(input: unknown): Promise<unknown>;
}

/**
 * Per-owner merge pacing (issue #322's production data): a merge that starts within a few
 * seconds of the previous merge_pull_request on the same account finishing hangs ~11 s and
 * comes back 502/504. The host injects a pacer — core holds no state and reads no clock of
 * its own — and the merge dispatch waits for its turn before the forward. Without one
 * (the library default), nothing is paced.
 */
export interface MergePacer {
	/**
	 * Wait until the owner's previous merge has been finished for at least the pacing
	 * interval, queueing same-owner merges one at a time in arrival order. Resolves with
	 * the milliseconds actually waited (0 when there was nothing to wait for). The caller
	 * MUST call {@link MergePacer.finish} once the merge has landed or failed for good —
	 * before the recovery's check-suite poll — so the lane is never held through that
	 * window and the next merge is spaced from the merge itself finishing. Rejects at once
	 * when signal fires while waiting, freeing the queue for the merges behind it.
	 */
	wait(owner: string, signal?: AbortSignal): Promise<number>;
	/** Record the merge's finish for owner, releasing the next same-owner waiter. */
	finish(owner: string): void;
}

/**
 * The pacing outcome a merge dispatch hands back to the host's audit row (issue #322):
 * set when the merge waited for the pacer, so a slow batch is explainable afterwards.
 * Per call, never shared state.
 */
export interface MergeDispatchNotes {
	/** Milliseconds the merge waited before its forward; undefined when it didn't wait. */
	paced?: number;
}

/**
 * The scrub tool's dispatcher (design #291 §1): the daemon injects its scrub service, the
 * same way the GhcrVerbs seam works — host-only, since it owns the scrub store. The Router
 * hands the tool over with the `otp` argument intact (scrub runs its own single-use gate,
 * never the generic one) and JSON-serializes whatever the handler returns into the tool
 * response. A Router without one refuses scrub calls fail closed, like the missing ghcr
 * service; a library host has none at all — invoke refuses the tool outright.
 */
/** The scrub audit context a handled call carries (design #291 §8), for the Router's row. */
export interface ScrubAudit {
	action: string;
	scrubId?: string;
	chain?: string;
	session?: string;
	target?: string;
	/** The word list handed out (#536). */
	list?: string;
}

/** What a handled scrub call gives the Router: the tool result, and its audit context. */
export interface ScrubCallOutcome {
	/** The tool result the Router JSON-serializes into the content. */
	result: unknown;
	/** The call's scrub audit context, merged into the Router's row as `scrub`. Per call —
	 * never shared mutable state, so a slow call can't put its context on another's row. */
	audit?: ScrubAudit;
	/** The single-use gate's audit fields on a consuming call (design #291 §2): the success
	 * row keeps `otp: "single-use"`. */
	otp?: OtpAudit;
}

export interface ScrubVerbs {
	handle(args: Record<string, unknown>, caller: Caller): Promise<ScrubCallOutcome>;
	/**
	 * The router guard against other tools (design #291 §4c, N2/M4): while a chain is
	 * unfinished, the named non-scrub WRITE is refused when its target resolves to the
	 * chain's name or holding, when it triggers a `scrub.dispatch` workflow, when it forks
	 * from or into a chain's name, or — for node-id writes — when the node resolves (or
	 * cannot be resolved) to a chain's repo or holding. Reads are unaffected. Returns the
	 * refusal message, or null to allow.
	 */
	guardWrite(tool: string, args: Record<string, unknown>): Promise<string | null>;
	/** The caller's scrub sessions for `otp_status` (design §8): the same per-chain view
	 * session_status gives, minus the token's own details. */
	scrubSessionCounts(user: string): unknown;
}

/** What the dispatch layer runs with — today's shapes, nothing invented. */
export interface RouteDeps {
	/** The only credential path (design #175 §2a). */
	resolveToken: TokenResolver;
	upstream: Upstream;
	/**
	 * The call's cancellation signal (design #175 §2b): invoke's ctx.signal combined with
	 * its timeoutMs via AbortSignal.any. It reaches Octokit as request.signal and the MCP
	 * transport as its signal. On the daemon path it is the MCP request's own cancel signal
	 * (issue #329), carried in Router.call's Caller; absent when the Caller has none.
	 */
	signal?: AbortSignal;
	/**
	 * The caller's timeoutMs (design #175 §2b), reaching the MCP transport's callTool
	 * request options so the SDK's own 60 s default can't cap a longer caller timeout.
	 * Absent on the daemon path (which has no per-call timeout). Only meaningful together
	 * with the signal, which carries the AbortSignal.timeout half.
	 */
	timeoutMs?: number;
	/**
	 * The npm integration — npm_scaffold's registry base, scopes and approved unscoped
	 * packages. Availability required it before the tool was served, so the dispatch may
	 * assume it is present there.
	 */
	npm?: NpmConfig;
	/**
	 * merge_pull_request's host-injected extras (issue #322): the per-owner pacer for
	 * back-to-back merges, and the failure-recovery tuning for the post-5xx wait. Both
	 * optional — without a pacer nothing is paced, and without recovery options the
	 * built-in defaults apply (3 s / 5 s polls, 60 s windows, a 10 s read limit). The
	 * recovery options are for tests and direct dispatchCall callers: neither the daemon's
	 * Router (it injects only the pacer) nor invoke passes them today.
	 */
	merge?: { pacing?: MergePacer; recovery?: MergeRecoveryOptions };
}

/**
 * The Octokit client a custom/augmented dispatch runs on, with the call's signal wired
 * (design #175 §2b). Without a signal this is exactly `new Octokit({ auth })` — the
 * daemon path, byte-identical.
 */
function client(deps: RouteDeps, token: string): Octokit {
	return new Octokit({ auth: token, ...(deps.signal ? { request: { signal: deps.signal } } : {}) });
}

/** Build a name→rule index for O(1) allowlist checks. (Moved here from src/config.ts —
 * the invoke surface needs it and config.ts drags the daemon's host imports; re-exported
 * from there so the old import path keeps working.) */
export function indexTools(tools: ToolRule[]): Map<string, ToolRule> {
	return new Map(tools.map((t) => [t.name, t]));
}

/** Tools that create a repo, whose PAT is picked by the org the repo lands in. */
export const REPO_CREATING = new Set(["create_repository", "fork_repository"]);

/**
 * The org a new repo lands in. Upstream creates it in the PAT user's own account when
 * `organization` is left out, so it's required here, and it must be a configured owner. Repos
 * are only created in orgs: upstream sends a configured user-owner's name to the org endpoint,
 * which 404s. For a fork, `owner` is the repo being forked and `organization` is where the
 * fork goes, so the write PAT is the destination's. create_repository also needs `private`
 * said explicitly, so a repo's visibility is never left to a default.
 */
export function creationOwner(
	tool: string,
	args: Record<string, unknown>,
	owners: { [owner: string]: { read: string; write: string } }
): string {
	if (typeof args.organization !== "string" || !args.organization) {
		throw new Error(
			`tool "${tool}": "organization" is required (the org the repo is created in); gh-broker doesn't create repos in a personal account`
		);
	}
	const org = args.organization.toLowerCase();
	if (!Object.hasOwn(owners, org)) throw new Error(`no credentials configured for owner "${org}" — add it to config.owners + creds`);
	if (tool === "create_repository" && typeof args.private !== "boolean") {
		throw new Error('tool "create_repository": "private" is required, true or false; a repo\'s visibility is never left to a default');
	}
	return org;
}

/**
 * actions_run_trigger's delete_workflow_run_logs method removes a run's logs, which are the
 * record of what a run did. The other methods (dispatch, re-run, cancel) stay, behind the gate.
 */
export function refuseLogDeletion(args: Record<string, unknown>): void {
	if (args.method === "delete_workflow_run_logs")
		throw new Error('tool "actions_run_trigger": method "delete_workflow_run_logs" is not allowed in gh-broker; a run\'s logs are kept');
}

/** Derive the repo owner from a tool call's arguments, so we pick the right PAT. */
export function extractOwner(args: Record<string, unknown>): string | undefined {
	if (typeof args.owner === "string" && args.owner) return args.owner.toLowerCase();
	// Many org-scoped tools (list_org_repository_security_advisories, get_team_members, …)
	// name the org as `org` rather than `owner`; for routing, org === owner.
	if (typeof args.org === "string" && args.org) return args.org.toLowerCase();
	if (typeof args.query === "string") {
		const m = args.query.match(/\brepo:([^/\s]+)\/[^\s]+|\b(?:org|user):([^\s]+)/i);
		const hit = m?.[1] ?? m?.[2];
		if (hit) return hit.toLowerCase();
	}
	if (typeof args.repository === "string" && args.repository.includes("/")) {
		return args.repository.split("/")[0]?.toLowerCase();
	}
	return undefined;
}

/**
 * The dispatch decision the Router and invoke share (design #175 §1's split row): a
 * custom rule runs the local verb, an augment rule the post-processed forward, anything
 * else a plain forward to the hosted MCP.
 */
export async function dispatchCall(
	deps: RouteDeps,
	rule: ToolRule,
	tool: string,
	args: Record<string, unknown>,
	owner: string,
	token: string,
	person: string,
	notes?: MergeDispatchNotes
): Promise<CallToolResult> {
	// Issue #326: a write-mode forward goes through the upstream's write forward, so the pool
	// never resends it after the request may have reached GitHub. The manifest's own mode
	// counts too, so a write tool configured as read still gets the protection.
	const write = rule.mode === "write" || MANIFEST[tool]?.mode === "write";
	if (tool === "merge_pull_request" && !rule.custom && !rule.augment) {
		// Issue #322: this one forwarded tool recovers from a 5xx / "merge already in
		// progress" failure GitHub completes anyway. The forward itself is the exact
		// plain-forward shape below; the recovery only ever reads (the merge is never
		// retried — the one-time approval code was spent on the first call).
		// Before the forward, the merge waits out the owner's pacing interval (the host's
		// per-owner pacer; issue #322's data: back-to-back merges hang ~11 s and come back
		// 502/504). It sits here — after the OTP gate, which the Router checks before
		// dispatchCall, so a waiting call never spends its 300 s window. The lane is
		// released as soon as the merge has landed or failed for good — the recovery's
		// onLanded callback, so the check-suite poll never holds the lane — and the
		// finally covers the exits before the recovery ran. The call-once guard keeps
		// those two from finishing the lane twice.
		const pacer = deps.merge?.pacing;
		let paced = 0;
		let laneReleased = false;
		const releaseLane = (): void => {
			if (laneReleased) return;
			laneReleased = true;
			pacer?.finish(owner);
		};
		if (pacer) paced = await pacer.wait(owner, deps.signal);
		try {
			return await mergePullRequestWithRecovery(
				() => forwardCall(deps.upstream, tool, args, token, deps.signal, deps.timeoutMs, write),
				() => client(deps, token),
				args,
				deps.signal,
				deps.merge?.recovery,
				releaseLane
			);
		} finally {
			releaseLane();
			if (paced > 0 && notes) notes.paced = paced;
		}
	}
	if (tool === "issue_read" && !rule.custom && !rule.augment && args.exact !== undefined && args.exact !== false) {
		// Without augment the option would go upstream and come back as cleaned text with no error.
		throw new Error(
			'issue_read: "exact" is not enabled on this broker; set "augment": true on the issue_read entry in config.tools (config.example.json shows it) and restart gh-broker; `sudo gh-broker upgrade` adds the setting without a hand edit'
		);
	}
	return rule.custom
		? dispatchCustom(deps, tool, args, owner, token, person)
		: rule.augment
			? dispatchAugmented(deps, tool, args, owner, token, write)
			: forwardCall(deps.upstream, tool, args, token, deps.signal, deps.timeoutMs, write);
}

/**
 * A plain forward, with the call's signal when there is one (design #175 §2b). Without a
 * signal this is the exact three-argument call — the library default when a host passes no
 * signal. The daemon always passes its MCP request's cancel signal (issue #329), so its
 * forwards are the four-argument shape.
 */
export function forwardCall(
	upstream: Upstream,
	tool: string,
	args: Record<string, unknown>,
	token: string,
	signal?: AbortSignal,
	timeoutMs?: number,
	write?: boolean
): Promise<CallToolResult> {
	// A write goes through the upstream's write forward when it has one (issue #326); the call
	// shape is the same either way.
	const target = write && upstream.write ? upstream.write : upstream;
	// Each optional argument appears only when set — a signal-only call stays today's exact
	// four-argument shape, and a call with neither set stays at three (the library default).
	if (signal !== undefined && timeoutMs !== undefined) return target.forward(tool, args, token, signal, timeoutMs);
	if (signal !== undefined) return target.forward(tool, args, token, signal);
	if (timeoutMs !== undefined) return target.forward(tool, args, token, undefined, timeoutMs);
	return target.forward(tool, args, token);
}

/**
 * The locally dispatched custom verbs. `token` is the call's already-resolved
 * (owner, mode) PAT; the npm_scaffold case resolves its two extra credentials itself
 * through the resolver. Everything here is injected — no store, no fs, no clock.
 */
export async function dispatchCustom(
	deps: RouteDeps,
	tool: string,
	args: Record<string, unknown>,
	owner: string,
	token: string,
	person: string
): Promise<CallToolResult> {
	switch (tool) {
		case "scrub":
			// Excluded from the library dispatch (design #291 §1): the daemon's Router intercepts
			// scrub before dispatchCall and hands it to the injected ScrubVerbs; only a host that
			// somehow reaches this case with no scrub service lands here. Fail closed, named.
			throw new Error(`custom verb "${tool}" runs on the daemon's scrub service; it is not dispatched here`);
		// DEFERRED: link_issue (App-token-only addClosingIssueReference) is not wired in — see docs.
		// Re-enable by restoring this case + the import above + the catalog block, adding a
		// link_issue allowlist entry to config, and configuring config.app + owner installationId.
		// The App-authenticated client is wrapper-side (src/router.ts's appAuth) and would
		// arrive via RouteDeps; the rest of the case needs only the resolved token.
		// case "link_issue": {
		// 	const octokit = <the App octokit for owner, from deps>;
		// 	if (!octokit) {
		// 		throw new Error(`link_issue needs a GitHub App for "${owner}": set config.app + owners.${owner}.installationId + the app key cred (addClosingIssueReference is App-token-only — not available to fine-grained PATs)`);
		// 	}
		// 	const out = await linkIssue(octokit, args as unknown as LinkIssueInput);
		// 	return { content: [{ type: "text", text: `linked: PR ${out.pullRequestId} → issue ${out.issueId}` }] };
		// }
		case "resolve_review_thread": {
			// PAT-usable (Pull requests: write) — run on the resolved write PAT, not the App token.
			const octokit = client(deps, token);
			const out = await resolveReviewThread(octokit, args as unknown as ResolveReviewThreadInput);
			return { content: [{ type: "text", text: `thread ${out.threadId}: isResolved=${out.isResolved}` }] };
		}
		case "reply_review_thread": {
			const octokit = client(deps, token);
			const out = await replyReviewThread(octokit, args as unknown as ReplyReviewThreadInput);
			return { content: [{ type: "text", text: `replied: ${out.url}` }] };
		}
		case "issue_labels": {
			// Per-label REST endpoints (Issues: write) on the resolved write PAT.
			const octokit = client(deps, token);
			const out = await issueLabels(octokit, args as unknown as IssueLabelsInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "report_unlabeled": {
			const octokit = client(deps, token);
			const out = await reportUnlabeled(octokit, args as unknown as ReportUnlabeledInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "report_security_alerts": {
			const octokit = client(deps, token);
			const out = await reportSecurityAlerts(octokit, args as unknown as ReportSecurityAlertsInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "report_dependents": {
			const octokit = client(deps, token);
			const out = await reportDependents(octokit, args as unknown as ReportDependentsInput, {
				...(deps.npm?.registry ? { registry: deps.npm.registry } : {}),
				...(deps.signal ? { signal: deps.signal } : {})
			});
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "report_custom_properties": {
			const octokit = client(deps, token);
			const out = await reportCustomProperties(octokit, args as unknown as ReportCustomPropertiesInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "report_release_prs": {
			const octokit = client(deps, token);
			const out = await reportReleasePrs(octokit, args as unknown as ReportReleasePrsInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "report_release_changes": {
			const octokit = client(deps, token);
			const out = await reportReleaseChanges(octokit, args as unknown as ReportReleaseChangesInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "report_alert_status": {
			const octokit = client(deps, token);
			const out = await reportAlertStatus(octokit, args as unknown as ReportAlertStatusInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "report_ci_status": {
			const octokit = client(deps, token);
			const reportArgs = args as unknown as ReportCiStatusInput;
			const out = await reportCiStatus(octokit, reportArgs, makeJobLogsFetcher(deps.upstream, owner, reportArgs.repo, token, deps.signal));
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "content_edit_history": {
			const out = await contentEditHistory(client(deps, token), args as unknown as ContentEditHistoryInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "npm_scaffold": {
			const npm = deps.npm!; // availability already required it
			// The GitHub side only reads (repo metadata, package.json, workflow file), so it
			// runs on the read PAT even though the verb is a write — both credentials come
			// from the resolver (design §2a). The npm token is not mode-scoped; the request
			// carries the verb's mode.
			// A resolver may return null (no access) — §2a says the caller turns that into the
			// typed no-access error rather than handing null to a client. Unreachable on the
			// daemon (config validation guarantees both refs; npm_scaffold is only served when
			// the npm token is stored), but invoke's foreign resolvers make it reachable.
			const githubToken = await deps.resolveToken({ person, owner, mode: "read", kind: "github", signal: deps.signal });
			if (!githubToken) throw new Error(`no credentials configured for owner "${owner}" — add it to config.owners + creds`);
			const npmToken = await deps.resolveToken({ person, owner, mode: "write", kind: "npm", signal: deps.signal });
			if (!npmToken) throw new Error(`no npm token configured — add npm.token to the config`);
			const octokit = client(deps, githubToken);
			const registry = new NpmRegistry({ token: npmToken, signal: deps.signal, ...(npm.registry ? { registry: npm.registry } : {}) });
			const out = await npmScaffold(args, { octokit, registry, scopes: npm.scopes, ...(npm.packages ? { packages: npm.packages } : {}) });
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "minimize_comment": {
			const out = await minimizeComment(client(deps, token), args as unknown as MinimizeCommentInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "delete_branch": {
			const out = await deleteBranch(client(deps, token), args as unknown as DeleteBranchInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		case "dismiss_alert": {
			const out = await dismissAlert(client(deps, token), args as unknown as DismissAlertInput);
			return { content: [{ type: "text", text: JSON.stringify(out) }] };
		}
		default:
			throw new Error(`custom verb "${tool}" not implemented`);
	}
}

/**
 * A failing-run's job logs, via the hosted MCP's own `get_job_logs` tool
 * (`failed_only: true` fetches every failing job in the run in one call) rather
 * than a hand-rolled REST call — see report_ci_status.ts's FailedJobLogsFetcher
 * doc comment for why. Best-effort: any failure here (bad shape, upstream error)
 * just yields an empty map — report_ci_status treats a lookup miss as "no
 * logTail for this job", never a hard failure of the whole report.
 */
function makeJobLogsFetcher(upstream: Upstream, owner: string, repo: string, token: string, signal?: AbortSignal): FailedJobLogsFetcher {
	return async (runId, tailLines) => {
		const map = new Map<number, string>();
		try {
			const result = await forwardCall(
				upstream,
				"get_job_logs",
				{ owner, repo, run_id: runId, failed_only: true, return_content: true, tail_lines: tailLines },
				token,
				signal
			);
			const textBlock = result.content?.find((c) => (c as { type?: string }).type === "text") as { text?: string } | undefined;
			if (!textBlock?.text) return map;
			const parsed = JSON.parse(textBlock.text) as { logs?: Array<{ job_id?: unknown; logs_content?: unknown }> };
			for (const entry of parsed.logs ?? []) {
				if (typeof entry.job_id === "number" && typeof entry.logs_content === "string") map.set(entry.job_id, entry.logs_content);
			}
		} catch {
			/* best-effort — see doc comment */
		}
		return map;
	};
}

/**
 * Forwards to the hosted MCP like a plain proxy, then post-processes the result.
 * gh-broker presents its own MCP contract — a proxied tool's response is not
 * required to match the hosted MCP's shape verbatim (see [[broker-owns-its-mcp-contract]]
 * in project memory). `ciVerbosity`/`logLines` (and `issue_read`'s `exact`) are
 * gh-broker's own extension params, stripped before forwarding since the upstream
 * schema doesn't know them.
 *
 * Opt-in only: with no `ciVerbosity`, this is byte-identical to a plain forward —
 * augmenting every `pull_request_read` call by default would add an unrequested
 * API call (and cost) to every ordinary PR read.
 *
 * Best-effort: if the upstream response isn't the JSON-text shape expected (a
 * format this broker doesn't control), the original result is returned unmodified
 * rather than thrown — a shape mismatch should degrade to "no CI data added," not
 * break an otherwise-successful PR read.
 */
export async function dispatchAugmented(
	deps: RouteDeps,
	tool: string,
	args: Record<string, unknown>,
	owner: string,
	token: string,
	write?: boolean
): Promise<CallToolResult> {
	switch (tool) {
		case "issue_read": {
			// The opt-in "exact" option (issue #362): exact title/body/comment text from the REST
			// API in place of the hosted MCP's cleaned text. Without it (or false) this is a
			// plain forward with no extra call. Refusals happen before anything is forwarded.
			const { exact, ...upstreamArgs } = args;
			if (exact === undefined || exact === false)
				return forwardCall(deps.upstream, tool, upstreamArgs, token, deps.signal, deps.timeoutMs, write);
			const issueNumber = checkExactArgs(upstreamArgs, exact);
			const result = await forwardCall(deps.upstream, tool, upstreamArgs, token, deps.signal, deps.timeoutMs, write);
			return applyExact(client(deps, token), owner, String(upstreamArgs.repo), issueNumber, String(upstreamArgs.method), result);
		}
		case "pull_request_read": {
			const { ciVerbosity, logLines, ...upstreamArgs } = args as Record<string, unknown> & { ciVerbosity?: number; logLines?: number };
			const result = await forwardCall(deps.upstream, tool, upstreamArgs, token, deps.signal, deps.timeoutMs, write);
			if (ciVerbosity === undefined) return result;
			if ((upstreamArgs.method ?? "get") !== "get") return result; // only the single-PR "get" shape is augmentable

			const textBlock = result.content?.find((c) => (c as { type?: string }).type === "text") as { text?: string } | undefined;
			if (!textBlock?.text) return result;
			let pr: unknown;
			try {
				pr = JSON.parse(textBlock.text);
			} catch {
				return result;
			}
			const p = pr as { number?: unknown; head?: { sha?: unknown } };
			if (typeof p.number !== "number" || typeof p.head?.sha !== "string") return result;

			const repo = String(upstreamArgs.repo ?? "");
			const octokit = client(deps, token);
			const ci = await ciStatusForHeadSha(octokit, owner, repo, p.number, p.head.sha, {
				verbosity: Number(ciVerbosity),
				logLines: logLines !== undefined ? Number(logLines) : undefined,
				fetchFailedJobLogs: makeJobLogsFetcher(deps.upstream, owner, repo, token, deps.signal)
			});
			textBlock.text = JSON.stringify({ ...(pr as object), ci });
			return result;
		}
		case "list_pull_requests": {
			// Same opt-in contract as pull_request_read, applied to each item of the list.
			// Detail is capped by maxDetail; see ciStatusForHeads for the shared budget.
			const { ciVerbosity, logLines, maxDetail, ...upstreamArgs } = args as Record<string, unknown> & {
				ciVerbosity?: number;
				logLines?: number;
				maxDetail?: number;
			};
			const result = await forwardCall(deps.upstream, tool, upstreamArgs, token, deps.signal, deps.timeoutMs, write);
			if (ciVerbosity === undefined) return result;

			const textBlock = result.content?.find((c) => (c as { type?: string }).type === "text") as { text?: string } | undefined;
			if (!textBlock?.text) return result;
			let list: unknown;
			try {
				list = JSON.parse(textBlock.text);
			} catch {
				return result;
			}
			if (!Array.isArray(list)) return result;
			const heads: Array<{ number: number; sha: string }> = [];
			for (const item of list as Array<{ number?: unknown; head?: { sha?: unknown } }>) {
				if (typeof item?.number === "number" && typeof item.head?.sha === "string") heads.push({ number: item.number, sha: item.head.sha });
			}
			if (heads.length === 0) return result;

			const repo = String(upstreamArgs.repo ?? "");
			const octokit = client(deps, token);
			const cis = await ciStatusForHeads(octokit, owner, repo, heads, {
				verbosity: Number(ciVerbosity),
				logLines: logLines !== undefined ? Number(logLines) : undefined,
				maxDetail: maxDetail !== undefined ? Number(maxDetail) : undefined,
				fetchFailedJobLogs: makeJobLogsFetcher(deps.upstream, owner, repo, token, deps.signal)
			});
			const byNumber = new Map(cis.map((c) => [c.pull, c]));
			textBlock.text = JSON.stringify(
				(list as Array<{ number?: unknown }>).map((item) =>
					typeof item?.number === "number" && byNumber.has(item.number) ? { ...item, ci: byNumber.get(item.number) } : item
				)
			);
			return result;
		}
		default:
			return forwardCall(deps.upstream, tool, args, token, deps.signal, deps.timeoutMs, write);
	}
}
