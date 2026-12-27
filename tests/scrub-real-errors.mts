/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: tests/scrub-real-errors.mts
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

/** Errors as a real Octokit client builds them: its `fetch` rejects, times out, aborts or answers with a status. */

import { vi } from "vitest";

/** The error a real Octokit client throws when its `fetch` rejects, or answers with `status`. */
export async function realError(doFetch: () => Promise<Response>): Promise<Error> {
	// The real client, also where the calling file mocks the module.
	const { Octokit } = await vi.importActual<typeof import("@octokit/core")>("@octokit/core");
	const octokit = new Octokit({ request: { fetch: doFetch } });
	try {
		await octokit.request("DELETE /repos/{owner}/{repo}", { owner: "example-org", repo: "repo" });
	} catch (err) {
		return err as Error;
	}
	throw new Error("the client did not throw");
}

/** A `fetch` that answers with `status`. */
export const answerWith = (status: number) => (): Promise<Response> =>
	Promise.resolve(
		new Response(JSON.stringify({ message: `status ${status}` }), { status, headers: { "content-type": "application/json" } })
	);

/** A `fetch` that rejects with `error`. */
export const reject = (error: Error) => (): Promise<Response> => Promise.reject(error);

/** What the client throws when GitHub never answers: a network error (status 500, no response). */
export const noAnswer = (): Promise<Error> =>
	realError(reject(Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ECONNRESET") })));
