/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/renew.ts
 *	@Date: 2026-12-28T00:00:00-08:00 (1798444800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-28T00:00:00-08:00 (1798444800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * `sudo gh-broker scrub renew [packages]`: put a new token in place of scrub's own or of the one it reads packages
 * with. The token is regenerated on GitHub, which ends the old one at once, so everything that can stop the command
 * is asked before the person is told to do that. The value is only ever typed at a hidden prompt and is never shown.
 */
import { Octokit } from "@octokit/core";
import type { ConfigLayer } from "./config-merge.ts";
import { SeedStoredError } from "./otp.ts";
import type { OtpDeps } from "./otp-cli.ts";
import { requireNoRunningCall, runningCallProblem } from "./scrub.ts";
import { authenticatedLogin, repoIdentity } from "../core/verbs/scrub/repo-id.ts";
import { scrubStatePath } from "../scrub/paths.ts";
import { packagesClient, packagesCredential, refuseFineGrained, Unknown } from "../scrub/packages.ts";
import { limitedClient, parseTimeout } from "../scrub/request-limit.ts";
import { endStamp, renewCommand, TokenEnds, watchScrubClient, type ScrubToken } from "../scrub/token-end.ts";
import { errStatus } from "../scrub/narrow.ts";
import { credName } from "../secrets.ts";

export interface RenewDeps extends Pick<OtpDeps, "storeSeed" | "restart"> {
	log: (line: string) => void;
	interactive: () => boolean;
	promptHidden: (question: string) => Promise<string>;
	/** Replaces the network (tests). */
	githubFetch?: typeof globalThis.fetch;
}

const RESTART = "sudo systemctl restart gh-broker";
const TRIES = 3;

const PAGES: Record<ScrubToken, { url: string; list: string }> = {
	scrub: { url: "https://github.com/settings/personal-access-tokens", list: "Fine-grained tokens" },
	packages: { url: "https://github.com/settings/tokens", list: "Tokens (classic)" }
};

/** Which token is asked for. What else was typed may be a token, so it isn't repeated. */
function which(rest: string[]): ScrubToken {
	if (rest.length === 0) return "scrub";
	if (rest.length === 1 && rest[0] === "packages") return "packages";
	throw new Error(
		`usage: ${renewCommand("scrub")} [packages]. Nothing else is taken, the token is pasted when asked. If you typed a token here, it is now in the shell's history and sudo's log: regenerate it. Nothing was changed.`
	);
}

/** The stored credential that holds a token, chosen as the broker chooses it when it reads. */
function storedName(token: ScrubToken, config: ConfigLayer): { name: string; holding: string } {
	const { scrub } = config;
	if (!scrub?.credential || !scrub.holdingRepo)
		throw new Error("scrub isn't configured (no config.scrub with credential and holdingRepo). Nothing was changed.");
	const holding = scrub.holdingRepo;
	if (token === "scrub") return { name: credName(scrub.credential), holding };
	const found = packagesCredential(config, holding.slice(0, holding.indexOf("/")), () => true);
	if ("why" in found) throw new Error(`there is no packages token to renew: the broker ${found.why}. Nothing was changed.`);
	return { name: credName(found.ref), holding };
}

/** Asks GitHub with the new value what the broker will ask with it. Only a status is ever told of a failure. */
async function tryToken(
	token: ScrubToken,
	value: string,
	holding: string,
	d: RenewDeps
): Promise<{ login: string; ends: TokenEnds } | { why: string }> {
	const ends = new TokenEnds();
	const fetch = d.githubFetch;
	const timeoutMs = parseTimeout("GH_BROKER_SCRUB_TIMEOUT_MS", process.env.GH_BROKER_SCRUB_TIMEOUT_MS);
	try {
		if (token === "packages") refuseFineGrained(value);
		const quiet = (): void => {};
		const octokit =
			token === "packages"
				? packagesClient(value, {
						timeoutMs,
						...(fetch ? { fetch } : {}),
						seen: (headers, answered) => ends.note(token, headers, answered)
					})
				: limitedClient(
						() =>
							watchScrubClient(
								new Octokit({
									auth: value,
									...(fetch ? { request: { fetch } } : {}),
									log: { debug: quiet, info: quiet, warn: quiet, error: quiet }
								}),
								ends
							),
						timeoutMs
					)();
		const login = await authenticatedLogin(octokit);
		if (login === undefined) return { why: "GitHub named no account for it" };
		if (token === "scrub" && (await repoIdentity(octokit, holding)) === undefined)
			return { why: `it can't see the holding repo ${holding}` };
		return { login, ends };
	} catch (err) {
		if (err instanceof Unknown) return { why: `the check ${err.message}` };
		// Never the error's own text: a request's error may quote what was sent. Without a response there was no answer.
		const status = err instanceof Error && "response" in err && err.response !== undefined ? errStatus(err) : undefined;
		return { why: status === undefined ? "GitHub didn't answer" : `GitHub answered ${status}` };
	}
}

export async function renew(rest: string[], config: ConfigLayer, d: RenewDeps): Promise<number> {
	const token = which(rest);
	const again = `"${renewCommand(token)}"`;
	if (!d.interactive()) throw new Error("renew asks for the token, so it needs a terminal. Nothing was changed.");
	const { name, holding } = storedName(token, config);
	const path = scrubStatePath(config);
	requireNoRunningCall(path);

	d.log(`This puts a new ${token} token in place of the stored one ("${name}"). Before you go on:`);
	d.log("  - GitHub ends the old token the moment the new one is made. The broker can't use it until the new one is pasted here.");
	d.log("  - The service is restarted afterwards, which ends open approvals and grants.");
	if (token === "packages" && !config.scrub?.packages) d.log("  - Image uploads (ghcr_push) use this same token.");
	await d.promptHidden("Press Enter to go on, or Ctrl+C to stop with nothing changed. ");
	const page = PAGES[token];
	d.log(`Open ${page.url} (Settings > Developer settings > Personal access tokens > ${page.list}).`);
	d.log('Open the token, press "Regenerate token" and copy the new value.');
	d.log("If GitHub offers no such button, make a new token there with the same permissions and repositories.");

	const dead = `If you regenerated, GitHub has ended the stored token and the broker can't use it: run ${again} again and paste the value once more, or regenerate again.`;
	let accepted: { value: string; login: string; ends: TokenEnds } | undefined;
	for (let attempt = 1; accepted === undefined; attempt++) {
		let value: string;
		try {
			value = await d.promptHidden(`Paste the new ${token} token (input hidden): `);
		} catch (err) {
			throw new Error(`stopped (${(err as Error).message}). Nothing was stored. ${dead}`, { cause: err });
		}
		const tried = value === "" ? { why: "nothing was pasted" } : await tryToken(token, value, holding, d);
		if ("login" in tried) accepted = { value, ...tried };
		else if (attempt === TRIES) throw new Error(`that value didn't work: ${tried.why}. Nothing was stored. ${dead}`);
		else d.log(`That value didn't work: ${tried.why}. Nothing was stored.`);
	}

	try {
		d.storeSeed(config, name, accepted.value);
	} catch (err) {
		const reason = (err as Error).message;
		if (err instanceof SeedStoredError)
			throw new Error(
				`the new token is stored, but a later step failed (${reason}); the service wasn't restarted and may not get it yet. Run ${again} again and paste the value once more.`,
				{ cause: err }
			);
		throw new Error(`storing the new token failed (${reason}); nothing was restarted. ${dead}`, { cause: err });
	}
	d.log(`Stored. It belongs to ${accepted.login}.`);
	const end = accepted.ends.report(Number.MAX_SAFE_INTEGER)[0];
	d.log(end && "ends" in end ? `It ends ${endStamp(Date.parse(end.ends))}.` : "GitHub didn't say when it ends.");

	// A call that began while the question waited would be cut off by the restart.
	const running = runningCallProblem(path);
	if (running !== undefined) {
		d.log(`The service wasn't restarted: ${running.why}. The new token is stored; when the call is done, run: ${RESTART}`);
		return 1;
	}
	try {
		d.restart();
	} catch (err) {
		throw new Error(`the new token is stored, but the restart failed (${(err as Error).message}). Run: ${RESTART}`, { cause: err });
	}
	d.log("Service restarted. The broker uses the new token.");
	return 0;
}
