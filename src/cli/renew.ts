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
import { packagesClient, packagesCredential, refuseFineGrained, requireOwner, Unknown } from "../scrub/packages.ts";
import { limitedClient, parseTimeout } from "../scrub/request-limit.ts";
import { endStamp, renewCommand, TokenEnds, watchScrubClient, type ScrubToken } from "../scrub/token-end.ts";
import { tokenRefused } from "../core/verbs/scrub/token-refused.ts";
import { errStatus } from "../scrub/narrow.ts";
import { credName } from "../secrets.ts";

export interface RenewDeps extends Pick<OtpDeps, "storeSeed" | "restart"> {
	log: (line: string) => void;
	interactive: () => boolean;
	promptHidden: (question: string) => Promise<string>;
	/** Makes clients over the stored scrub credential, which the owner check of the packages token asks with. */
	scrubClients: (config: ConfigLayer) => Promise<() => Octokit>;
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

interface Stored {
	name: string;
	holding: string;
	/** The logins config.ghcr names for the credential, where image uploads share it. */
	usernames: string[];
}

/** The organization or account whose packages the new token has to see, and scrub's clients to ask who owns it. */
interface Owner {
	owner: string;
	ownerType: "Organization" | "User";
	clients: () => Octokit;
}

/** Asked before anything is changed: without scrub's token the new packages token couldn't be checked. */
async function holdingOwner(holding: string, config: ConfigLayer, timeoutMs: number, d: RenewDeps): Promise<Owner> {
	const clients = await d.scrubClients(config);
	const scrub = limitedClient(clients, timeoutMs)();
	let found: Awaited<ReturnType<typeof repoIdentity>>;
	try {
		found = await repoIdentity(scrub, holding);
	} catch (err) {
		throw new Error(`the holding repo couldn't be read (${tokenRefused(err, "scrub") ?? failure(err)}). Nothing was changed.`, {
			cause: err
		});
	}
	if (!found?.ownerType) throw new Error(`GitHub didn't say who owns ${holding}. Nothing was changed.`);
	return { owner: holding.slice(0, holding.indexOf("/")), ownerType: found.ownerType, clients };
}

/** Only a status is ever told of a failure: a request's error may quote what was sent. Without a response there was
 * no answer. */
function failure(err: unknown): string {
	const status = err instanceof Error && "response" in err && err.response !== undefined ? errStatus(err) : undefined;
	return status === undefined ? "GitHub didn't answer" : `GitHub answered ${status}`;
}

/** The stored credential that holds a token, chosen as the broker chooses it when it reads. */
function storedName(token: ScrubToken, config: ConfigLayer): Stored {
	const { scrub } = config;
	if (!scrub?.credential || !scrub.holdingRepo)
		throw new Error("scrub isn't configured (no config.scrub with credential and holdingRepo). Nothing was changed.");
	const holding = scrub.holdingRepo;
	if (token === "scrub") return { name: credName(scrub.credential), holding, usernames: [] };
	const found = packagesCredential(config, holding.slice(0, holding.indexOf("/")), () => true);
	if ("why" in found) throw new Error(`there is no packages token to renew: the broker ${found.why}. Nothing was changed.`);
	const owners = Object.values(config.ghcr?.owners ?? {});
	const usernames = owners.flatMap((o) => (o.credential === found.ref ? [o.username] : []));
	return { name: credName(found.ref), holding, usernames };
}

/** Asks GitHub with the new value what the broker will ask with it, and says what was seen. */
async function tryToken(
	token: ScrubToken,
	value: string,
	stored: Stored,
	owner: Owner | undefined,
	timeoutMs: number,
	d: RenewDeps
): Promise<{ login: string; seen: string; ends: TokenEnds } | { why: string }> {
	const ends = new TokenEnds();
	const fetch = d.githubFetch;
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
		if (owner === undefined) {
			if ((await repoIdentity(octokit, stored.holding)) === undefined) return { why: `it can't see the holding repo ${stored.holding}` };
			return { login, ends, seen: `It can see the holding repo ${stored.holding}.` };
		}
		const other = stored.usernames.find((name) => name.toLowerCase() !== login.toLowerCase());
		if (other !== undefined) return { why: `it belongs to ${login}, and config.ghcr names ${other} for this credential` };
		await requireOwner(octokit, owner.owner, owner.ownerType, { scrubOctokit: owner.clients, timeoutMs });
		return { login, ends, seen: `It has a packages scope and is an owner of ${owner.owner}.` };
	} catch (err) {
		if (err instanceof Unknown) return { why: `the check ${err.message}` };
		return { why: failure(err) };
	}
}

export async function renew(rest: string[], config: ConfigLayer, d: RenewDeps): Promise<number> {
	const token = which(rest);
	const again = `"${renewCommand(token)}"`;
	if (!d.interactive()) throw new Error("renew asks for the token, so it needs a terminal. Nothing was changed.");
	const stored = storedName(token, config);
	const timeoutMs = parseTimeout("GH_BROKER_SCRUB_TIMEOUT_MS", process.env.GH_BROKER_SCRUB_TIMEOUT_MS);
	const path = scrubStatePath(config);
	requireNoRunningCall(path);
	const owner = token === "packages" ? await holdingOwner(stored.holding, config, timeoutMs, d) : undefined;

	d.log(`This puts a new ${token} token in place of the stored one ("${stored.name}"). Before you go on:`);
	d.log("  - GitHub ends the old token the moment the new one is made. The broker can't use it until the new one is pasted here.");
	d.log("  - The service is restarted afterwards, which ends open approvals and grants.");
	if (stored.usernames.length > 0) d.log("  - Image uploads (ghcr_push) use this same token.");
	await d.promptHidden("Press Enter to go on, or Ctrl+C to stop with nothing changed. ");
	const page = PAGES[token];
	d.log(`Open ${page.url} (Settings > Developer settings > Personal access tokens > ${page.list}).`);
	d.log('Open the token, press "Regenerate token" and copy the new value.');
	d.log("If GitHub offers no such button, make a new token there with the same permissions and repositories.");

	const dead = `If you regenerated, GitHub has ended the stored token and the broker can't use it: run ${again} again and paste the value once more, or regenerate again.`;
	let accepted: { value: string; login: string; seen: string; ends: TokenEnds } | undefined;
	for (let attempt = 1; accepted === undefined; attempt++) {
		let value: string;
		try {
			value = await d.promptHidden(`Paste the new ${token} token (input hidden): `);
		} catch (err) {
			throw new Error(`stopped (${(err as Error).message}). Nothing was stored. ${dead}`, { cause: err });
		}
		const tried = value === "" ? { why: "nothing was pasted" } : await tryToken(token, value, stored, owner, timeoutMs, d);
		if ("login" in tried) accepted = { value, ...tried };
		else if (attempt === TRIES) throw new Error(`that value didn't work: ${tried.why}. Nothing was stored. ${dead}`);
		else d.log(`That value didn't work: ${tried.why}. Nothing was stored.`);
	}

	d.log(`It belongs to ${accepted.login}.`);
	d.log(accepted.seen);
	const end = accepted.ends.report(Number.MAX_SAFE_INTEGER)[0];
	d.log(end ? `It ends ${endStamp(Date.parse(end.ends))}.` : "GitHub gave no end date the broker can read.");
	d.log("Write permissions weren't tested.");
	let answer: string;
	try {
		answer = await d.promptHidden("Press Enter to store it, or Ctrl+C to stop with nothing stored. ");
	} catch (err) {
		throw new Error(`stopped (${(err as Error).message}). Nothing was stored. ${dead}`, { cause: err });
	}
	// What was typed may be a token, so it isn't repeated.
	if (answer !== "") throw new Error(`stopped: only Enter stores it. Nothing was stored. ${dead}`);

	try {
		d.storeSeed(config, stored.name, accepted.value);
	} catch (err) {
		const reason = (err as Error).message;
		if (err instanceof SeedStoredError)
			throw new Error(
				`the new token is stored, but a later step failed (${reason}); the service wasn't restarted and may not get it yet. Run ${again} again and paste the value once more.`,
				{ cause: err }
			);
		throw new Error(`storing the new token failed (${reason}); nothing was restarted. ${dead}`, { cause: err });
	}
	d.log("Stored.");

	// A call that began while the question waited would be cut off by the restart.
	const running = runningCallProblem(path);
	if (running !== undefined) {
		d.log(`The service wasn't restarted: ${running.why}. The new token is stored; when the call is done, run: "${RESTART}"`);
		return 1;
	}
	try {
		d.restart();
	} catch (err) {
		throw new Error(`the new token is stored, but the restart failed (${(err as Error).message}). Run: "${RESTART}"`, { cause: err });
	}
	d.log("Service restarted. The broker uses the new token.");
	return 0;
}
