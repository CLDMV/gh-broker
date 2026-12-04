/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/availability.ts
 *	@Date: 2026-10-31T12:09:43-07:00 (1793473783)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-01T22:21:31-08:00 (1796192491)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Tools that depend on an optional integration. An allowlisted tool whose integration isn't
 * configured, or whose credential isn't stored, is unavailable: the catalog doesn't advertise
 * it and the router refuses it like a tool that isn't allowed. Everything else keeps working.
 * Gated tools (src/otp/policy.ts) are unavailable until OTP is set up, and a tool that's disabled
 * (by default or by its `enabled` flag) is unavailable until enabled. Catalog and router both ask
 * here, so they can never disagree.
 */

import type { Config, ToolRule } from "./types.ts";
import { ghcrCredRefs } from "./verbs/ghcr/config.ts";
import { isGated } from "./otp-policy.ts";
import { SCRUB_TOOL } from "./verbs/scrub/actions.ts";

const GHCR_TOOLS = new Set(["ghcr_push", "ghcr_push_status", "ghcr_tags"]);

/**
 * Shipped but off until a tool entry says `"enabled": true`. Copilot's coding agent writes code
 * into a repo outside `git`, so it's opt-in; once enabled it's also gated by default. The scrub
 * tool is opt-in the same way: it can delete and recreate repos, so it ships dark.
 */
export const DEFAULT_DISABLED: ReadonlySet<string> = new Set([
	"create_pull_request_with_copilot",
	"assign_copilot_to_issue",
	"assign_copilot_to_issue_with_intent",
	SCRUB_TOOL
]);

/** Whether `rule` is served: its own `enabled` flag, else the built-in default. */
export function isEnabled(rule: ToolRule): boolean {
	return rule.enabled ?? !DEFAULT_DISABLED.has(rule.name);
}

/**
 * Why `rule` can't be used on this broker, or undefined when it can.
 *
 * Credentials come through the injected {@link Capability} — the daemon passes
 * `{ has: (ref) => secrets.has(ref), otpProblem: () => otpSetupProblem(config, secrets) }`.
 * Only the config's npm/ghcr sections are read (the npm/ghcr availability checks), so a
 * library host can pass its lib-config half.
 */
/**
 * The host's availability facts (design #175 §2a), folded into one object (parent
 * directive, slice 5): whether a credential reference is stored, and — host knowledge —
 * why the gated tools can't run yet. The library never sees a SecretStore.
 */
export interface Capability {
	/** Whether a credential reference is stored (non-empty) on this host. */
	has: (ref: string) => boolean;
	/**
	 * Why the gated tools can't run yet, or undefined when OTP is ready. Host knowledge:
	 * the daemon's check decodes the stored seed, which a bare `has` cannot do — without
	 * the injection that check would silently lose the invalid-seed case and change which
	 * tools a broker with a corrupt seed advertises. Closed over the host's config, so it
	 * takes no argument.
	 */
	otpProblem?: () => string | undefined;
	/**
	 * Why the scrub tool can't run yet, or undefined when it is ready (design #291 §7).
	 * Host knowledge, like otpProblem: the check decodes the stored scrub seed and
	 * resolves the protected/holding repos to repo ids — GitHub reads a bare `has` cannot
	 * do. Closed over the host's config, so it takes no argument.
	 */
	scrubProblem?: () => string | undefined;
}

export function unavailableReason(
	rule: ToolRule,
	config: Pick<Config, "npm" | "ghcr" | "scrub" | "otp">,
	capability: Capability
): string | undefined {
	if (!isEnabled(rule)) {
		return DEFAULT_DISABLED.has(rule.name) && rule.enabled === undefined
			? `it is disabled by default; set "enabled": true on its entry in config.tools to turn it on`
			: `it is disabled in config.tools ("enabled": false)`;
	}
	if (rule.name === "npm_scaffold") {
		if (!config.npm) return "the npm integration is not configured (enable it with the installer's --npm)";
		if (!capability.has(config.npm.token))
			return `its credential "${config.npm.token.replace(/^cred:/, "")}" is not stored (re-run the installer with --npm)`;
	}
	if (GHCR_TOOLS.has(rule.name)) {
		if (!config.ghcr) return "GHCR pushes are not configured (config.ghcr)";
		const refs = ghcrCredRefs(config.ghcr);
		if (!refs.some((ref) => capability.has(ref))) {
			return `no GHCR credential is stored (${refs.map((r) => `"${r.replace(/^cred:/, "")}"`).join(", ")}; re-run the installer to add one)`;
		}
	}
	// The scrub tool needs config.scrub, its credential and seed stored and decodable, and
	// the protected/holding repos resolvable to ids (design #291 §7) — all host knowledge,
	// so the reason comes from the injected check.
	if (rule.name === SCRUB_TOOL) {
		if (!config.scrub) return 'the scrub integration is not configured (add a "scrub" section to the config)';
		// The scrub tool shares the OTP gate's hard lock (design #291 §1): without the OTP
		// gate there is no lock state to share, so scrub is unavailable like the gated tools.
		if (!config.otp)
			return "scrub shares the OTP gate's hard lock, but OTP is not set up on this broker (no config.otp); set OTP up first (re-run the installer)";
		return capability.scrubProblem?.();
	}
	// A gated tool can only run once OTP is set up; until then it's hidden like the others.
	if (isGated(rule)) return capability.otpProblem?.();
	return undefined;
}
